import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const utf8Fatal = new TextDecoder('utf-8', { fatal: true });

const HYGIENE_RULES = [
  { name: 'host_path_home', re: /\/home\// },
  { name: 'host_path_mnt', re: /\/mnt\// },
  { name: 'host_path_tmp', re: /\/tmp\// },
  { name: 'host_path_users', re: /\/Users\// },
  { name: 'email', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
  { name: 'credential_ghp', re: /\bghp_/ },
  { name: 'credential_github_pat', re: /\bgithub_pat_/ },
  { name: 'credential_sk', re: /\bsk-/ },
  { name: 'credential_akia', re: /\bAKIA/ },
];

const INLINE_LINK_RE = /!?\[[^\]\n]*\]\(([^)\n]*)\)/g;
const IGNORED_SCHEME_RE = /^(?:https?:\/\/|mailto:)/i;

function listMarkdownDocs(rootDir) {
  const docsDir = join(rootDir, 'docs');
  assert.ok(existsSync(docsDir), `Missing docs directory: ${docsDir}`);
  const files = readdirSync(docsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name)
    .sort();
  assert.ok(files.length > 0, `Expected at least one markdown file in ${docsDir}`);
  return { docsDir, files };
}

function stripCodePreservingLines(text) {
  const lines = text.split(/\r?\n/);
  let fence = null;
  return lines.map((line) => {
    const trimmed = line.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fence === null) {
      if (fenceMatch) {
        fence = fenceMatch[1];
        return '';
      }
      return line.replace(/(`+)[^\n]*?\1/g, '');
    }
    if (
      fenceMatch &&
      fenceMatch[1][0] === fence[0] &&
      fenceMatch[1].length >= fence.length &&
      trimmed.slice(fenceMatch[1].length).trim() === ''
    ) {
      fence = null;
    }
    return '';
  });
}

function parseLinkTarget(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('<')) {
    const closeIdx = trimmed.indexOf('>');
    return closeIdx === -1 ? trimmed : trimmed.slice(1, closeIdx).trim();
  }
  return trimmed.split(/\s+/, 1)[0];
}

function checkUtf8AndNonEmpty(rootDir) {
  const { docsDir, files } = listMarkdownDocs(rootDir);
  const failures = [];
  for (const name of files) {
    const buf = readFileSync(join(docsDir, name));
    if (buf.length === 0) {
      failures.push(`docs/${name}: empty file`);
      continue;
    }
    let text;
    try {
      text = utf8Fatal.decode(buf);
    } catch {
      failures.push(`docs/${name}: invalid UTF-8`);
      continue;
    }
    if (text.trim().length === 0) {
      failures.push(`docs/${name}: whitespace-only file`);
    }
  }
  return { checked: files.length, failures };
}

function checkRelativeLinks(rootDir) {
  const { docsDir, files } = listMarkdownDocs(rootDir);
  const failures = [];
  let checked = 0;
  for (const name of files) {
    const text = utf8Fatal.decode(readFileSync(join(docsDir, name)));
    const lines = stripCodePreservingLines(text);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      INLINE_LINK_RE.lastIndex = 0;
      let match;
      while ((match = INLINE_LINK_RE.exec(line)) !== null) {
        const target = parseLinkTarget(match[1]);
        if (IGNORED_SCHEME_RE.test(target) || target.startsWith('#')) {
          continue;
        }
        checked += 1;
        if (!target) {
          failures.push(`docs/${name}:${i + 1}: empty markdown link target`);
          continue;
        }
        const relPath = target.split('#', 1)[0].split('?', 1)[0];
        let decoded;
        try {
          decoded = decodeURIComponent(relPath);
        } catch {
          failures.push(`docs/${name}:${i + 1}: invalid URI encoding in '${target}'`);
          continue;
        }
        const resolved = resolve(docsDir, decoded);
        const relFromRoot = relative(rootDir, resolved);
        if (relFromRoot.startsWith('..') || isAbsolute(relFromRoot)) {
          failures.push(`docs/${name}:${i + 1}: link escapes repository root '${target}'`);
          continue;
        }
        if (!existsSync(resolved)) {
          failures.push(`docs/${name}:${i + 1}: broken relative link '${target}'`);
        }
      }
    }
  }
  return { checked, failures };
}

function checkHygiene(rootDir) {
  const { docsDir, files } = listMarkdownDocs(rootDir);
  const failures = [];
  for (const name of files) {
    const lines = utf8Fatal.decode(readFileSync(join(docsDir, name))).split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      for (const rule of HYGIENE_RULES) {
        if (rule.re.test(lines[i])) {
          failures.push(`docs/${name}:${i + 1}: matched ${rule.name}`);
        }
      }
    }
  }
  return { checked: files.length, failures };
}

test('all docs/*.md files are valid non-empty UTF-8', () => {
  const res = checkUtf8AndNonEmpty(repoRoot);
  assert.deepEqual(res.failures, [], `UTF-8/empty failures:\n${res.failures.join('\n')}`);
});

test('all docs/*.md files have zero broken relative markdown links', () => {
  const res = checkRelativeLinks(repoRoot);
  assert.ok(res.checked > 0, 'Expected at least one relative markdown link in docs/*.md');
  assert.deepEqual(res.failures, [], `Broken links:\n${res.failures.join('\n')}`);
});

test('all docs/*.md files have zero leaked host paths, emails, or credential prefixes', () => {
  const res = checkHygiene(repoRoot);
  assert.deepEqual(res.failures, [], `Hygiene failures:\n${res.failures.join('\n')}`);
});

test('hygiene and link checks catch synthetic violations and ignore allowed links', () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), 'swg-docs-hygiene-'));
  try {
    const tmpDocs = join(tmpRoot, 'docs');
    mkdirSync(tmpDocs, { recursive: true });
    writeFileSync(join(tmpRoot, 'README.md'), '# root\n', 'utf8');
    writeFileSync(
      join(tmpDocs, 'sample.md'),
      [
        '# Sample',
        '[ok](other.md)',
        '[ok-up](../README.md#root)',
        '[ext](https://example.com/path)',
        '[ext-http](http://example.com)',
        '[mail](mailto:user@example.invalid)',
        '[anchor](#sample)',
        '`[ignored-inline](missing-inline.md)`',
        '```md',
        '[ignored-fence](missing-fence.md)',
        '```',
        '[bad-rel](missing.md)',
        '[bad-up](../nope.md)',
        '[bad-escape](../../outside.md)',
        'Path A: ' + '/ho' + 'me/alice/file',
        'Path B: ' + '/mn' + 't/data',
        'Path C: ' + '/tm' + 'p/scratch',
        'Path D: ' + '/Us' + 'ers/bob',
        'Contact: ' + 'alice' + '@' + 'example.org',
        'Tok 1: ' + 'gh' + 'p_redacted',
        'Tok 2: ' + 'github_' + 'pat_redacted',
        'Tok 3: ' + 's' + 'k-redacted',
        'Tok 4: ' + 'AK' + 'IA0000000000000000',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(join(tmpDocs, 'other.md'), '# Other\n', 'utf8');
    writeFileSync(join(tmpDocs, 'empty.md'), '', 'utf8');
    writeFileSync(join(tmpDocs, 'bad-utf8.md'), Buffer.from([0xff, 0xfe, 0x61]));

    const utf8Res = checkUtf8AndNonEmpty(tmpRoot);
    assert.ok(utf8Res.failures.some((f) => f.includes('empty.md: empty file')));
    assert.ok(utf8Res.failures.some((f) => f.includes('bad-utf8.md: invalid UTF-8')));

    // Verify link check ignores external/anchor/code links and catches broken ones.
    rmSync(join(tmpDocs, 'bad-utf8.md'));
    const linkRes = checkRelativeLinks(tmpRoot);
    assert.equal(linkRes.failures.length, 3, `Unexpected link failures: ${linkRes.failures.join('; ')}`);
    assert.ok(linkRes.failures.some((f) => f.includes("'missing.md'")));
    assert.ok(linkRes.failures.some((f) => f.includes("'../nope.md'")));
    assert.ok(linkRes.failures.some((f) => f.includes("'../../outside.md'")));

    const hygieneRes = checkHygiene(tmpRoot);
    const expectedRules = [
      'host_path_home',
      'host_path_mnt',
      'host_path_tmp',
      'host_path_users',
      'email',
      'credential_ghp',
      'credential_github_pat',
      'credential_sk',
      'credential_akia',
    ];
    for (const rule of expectedRules) {
      assert.ok(
        hygieneRes.failures.some((f) => f.endsWith(`matched ${rule}`)),
        `Expected rule ${rule} to match`,
      );
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});
