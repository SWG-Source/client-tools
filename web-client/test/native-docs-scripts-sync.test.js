import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const utf8Fatal = new TextDecoder('utf-8', { fatal: true });

const DOC_FILES = [
  'docs/TESTING-AND-BENCH.md',
  'docs/TOOLS-CLI-REFERENCE.md',
];

const TARGET_SCRIPT_RE = /^(?:flywheel|native:)/;
const DOC_NPM_RUN_RE = /(?:^|[^A-Za-z0-9_-])npm\s+run\s+((?:flywheel(?:[a-z:-]*[a-z])?|native:[a-z:-]*[a-z]))/g;

function readUtf8(filePath) {
  return utf8Fatal.decode(readFileSync(filePath));
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function collectDocsScriptsSync(rootDir) {
  const pkgPath = join(rootDir, 'package.json');
  const pkg = JSON.parse(readUtf8(pkgPath));
  assert.ok(
    pkg && typeof pkg === 'object' && pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts),
    'package.json must contain a scripts object',
  );

  const scripts = pkg.scripts;
  const definedScripts = Object.keys(scripts)
    .filter((name) => TARGET_SCRIPT_RE.test(name))
    .sort();

  const documented = new Map();
  const docStats = [];

  for (const relDoc of DOC_FILES) {
    const docPath = join(rootDir, relDoc);
    const text = readUtf8(docPath);
    assert.ok(text.trim().length > 0, `${relDoc} must be non-empty`);

    let docMentions = 0;
    DOC_NPM_RUN_RE.lastIndex = 0;
    let match;
    while ((match = DOC_NPM_RUN_RE.exec(text)) !== null) {
      const script = match[1];
      const tokenOffset = match.index + match[0].indexOf('npm');
      const line = lineNumberAt(text, tokenOffset);
      if (!documented.has(script)) documented.set(script, []);
      documented.get(script).push({ file: relDoc, line });
      docMentions += 1;
    }
    docStats.push({ file: relDoc, mentions: docMentions });
  }

  const undocumented = definedScripts.filter((name) => !documented.has(name));

  const unknownDocumented = [];
  for (const [script, locations] of documented.entries()) {
    if (!Object.hasOwn(scripts, script)) {
      for (const loc of locations) {
        unknownDocumented.push({ script, file: loc.file, line: loc.line });
      }
    }
  }
  unknownDocumented.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.script.localeCompare(b.script),
  );

  return {
    definedScripts,
    documented,
    docStats,
    undocumented,
    unknownDocumented,
  };
}

test('document all native commands and exclude private repository helpers', () => {
  const res = collectDocsScriptsSync(repoRoot);
  assert.ok(res.definedScripts.some(name => name.startsWith('native:')));
  assert.deepEqual(res.undocumented, []);
  assert.deepEqual(res.definedScripts.filter(name => name.startsWith('flywheel')), []);
});

test('every documented npm run (flywheel|native:)[a-z:-]* exists in package.json', () => {
  const res = collectDocsScriptsSync(repoRoot);
  const totalMentions = res.docStats.reduce((sum, entry) => sum + entry.mentions, 0);
  assert.ok(totalMentions > 0, 'Expected at least one documented npm run flywheel*/native:* command');
  assert.deepEqual(
    res.unknownDocumented,
    [],
    `Documented scripts missing from package.json:\n${res.unknownDocumented
      .map((u) => `  ${u.file}:${u.line} -> npm run ${u.script}`)
      .join('\n')}`,
  );
});

test('docs-scripts sync check catches drift, handles wrapped lines, and ignores non-target scripts', () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), 'swg-docs-scripts-sync-'));
  try {
    mkdirSync(join(tmpRoot, 'docs'), { recursive: true });
    writeFileSync(
      join(tmpRoot, 'package.json'),
      JSON.stringify(
        {
          name: 'fixture',
          scripts: {
            start: 'node server.js',
            pins: 'node tools/pins.mjs',
            flywheel: 'node tools/flywheel.mjs',
            'flywheel:new': 'node tools/flywheel-new.mjs',
            'native:ok': 'node tools/ok.mjs',
            'native:wrapped-ok': 'node tools/wrapped.mjs',
            'native:orphan': 'node tools/orphan.mjs',
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    writeFileSync(
      join(tmpRoot, 'docs/TESTING-AND-BENCH.md'),
      [
        '# Testing',
        'Run `npm run flywheel`:',
        'Also `npm run native:ok`, `npm run native:ok -- --json`, and npm run native:ok.',
        'Wrapped valid `npm run',
        'native:wrapped-ok` works.',
        'Ignored non-target: `npm run pins` and `npm run missing-other`.',
        'Prefixed non-match: `my-npm run native:ignored`.',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      join(tmpRoot, 'docs/TOOLS-CLI-REFERENCE.md'),
      [
        '# Tools',
        '- `npm run flywheel:ghost`',
        '- `npm run flywheel-hyphen`',
        '- `npm run native:bogus`',
        '- wrapped `npm run',
        'native:missing-wrap`',
      ].join('\n'),
      'utf8',
    );

    const res = collectDocsScriptsSync(tmpRoot);
    assert.deepEqual(res.definedScripts, [
      'flywheel',
      'flywheel:new',
      'native:ok',
      'native:orphan',
      'native:wrapped-ok',
    ]);
    assert.deepEqual(res.undocumented, ['flywheel:new', 'native:orphan']);
    assert.deepEqual(
      res.unknownDocumented.map((u) => `${u.file}:${u.line}:${u.script}`),
      [
        'docs/TOOLS-CLI-REFERENCE.md:2:flywheel:ghost',
        'docs/TOOLS-CLI-REFERENCE.md:3:flywheel-hyphen',
        'docs/TOOLS-CLI-REFERENCE.md:4:native:bogus',
        'docs/TOOLS-CLI-REFERENCE.md:5:native:missing-wrap',
      ],
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});
