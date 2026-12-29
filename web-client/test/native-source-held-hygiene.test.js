import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const MAX_SOURCE_FILE_BYTES = 5 * 1024 * 1024;
const MAGIC_SCAN_BYTES = 8192;
const GIT_MAX_BUFFER = 32 * 1024 * 1024;

const BINARY_EXTENSIONS = new Set([
  '.wasm',
  '.a',
  '.so',
  '.o',
  '.obj',
  '.lib',
  '.exe',
  '.dll',
  '.dylib',
  '.pdb',
  '.spv',
  '.pyc',
  '.node',
]);

const BINARY_MAGICS = [
  { name: 'ELF', bytes: Buffer.from([0x7f, 0x45, 0x4c, 0x46]) },
  { name: 'WASM', bytes: Buffer.from([0x00, 0x61, 0x73, 0x6d]) },
  { name: 'AR', bytes: Buffer.from('!<arch>\n', 'ascii') },
  { name: 'MACHO_32BE', bytes: Buffer.from([0xfe, 0xed, 0xfa, 0xce]) },
  { name: 'MACHO_64BE', bytes: Buffer.from([0xfe, 0xed, 0xfa, 0xcf]) },
  { name: 'MACHO_32LE', bytes: Buffer.from([0xce, 0xfa, 0xed, 0xfe]) },
  { name: 'MACHO_64LE', bytes: Buffer.from([0xcf, 0xfa, 0xed, 0xfe]) },
  { name: 'SPIRV_LE', bytes: Buffer.from([0x03, 0x02, 0x23, 0x07]) },
  { name: 'SPIRV_BE', bytes: Buffer.from([0x07, 0x23, 0x02, 0x03]) },
];

const PATCH_LEFTOVER_RE = /(?:\.orig|\.rej|~)$/i;
const URL_RE = /(?:https?|ftp):\/\/\S+/gi;

// Dynamically assemble forbidden patterns so this test never self-matches
// repository hygiene scanners.
const cat = (...parts) => parts.join('');

// Note: the generic OS scratch dir prefix is intentionally excluded here
// because native/ scripts and upstream C/C++ tests legitimately use it;
// host-specific user/mount/lab prefixes and Windows user dirs are enforced.
const HOST_PATH_RULES = [
  { name: 'host_path_home', re: new RegExp(cat('/', 'ho', 'me/')) },
  { name: 'host_path_mnt', re: new RegExp(cat('/', 'mn', 't/')) },
  { name: 'host_path_swg_lab', re: new RegExp(cat('swg', '-', 'lab/')) },
  { name: 'host_path_win_users', re: new RegExp(cat('C:', '\\\\+', 'Us', 'ers', '\\\\+'), 'i') },
  { name: 'host_path_users', re: new RegExp(cat('/', 'Us', 'ers/')), stripUrls: true },
];

const CREDENTIAL_RULES = [
  { name: 'credential_ghp', re: new RegExp(cat('\\b', 'gh', 'p_')) },
  { name: 'credential_gho', re: new RegExp(cat('\\b', 'gh', 'o_')) },
  { name: 'credential_ghu', re: new RegExp(cat('\\b', 'gh', 'u_')) },
  { name: 'credential_ghs', re: new RegExp(cat('\\b', 'gh', 's_')) },
  { name: 'credential_ghr', re: new RegExp(cat('\\b', 'gh', 'r_')) },
  { name: 'credential_github_pat', re: new RegExp(cat('\\b', 'github', '_', 'pat_')) },
  { name: 'credential_sk', re: new RegExp(cat('\\b', 's', 'k-')) },
  { name: 'credential_akia', re: new RegExp(cat('\\b', 'AK', 'IA')) },
  { name: 'credential_aiza', re: new RegExp(cat('\\b', 'AI', 'za')) },
  { name: 'credential_xox', re: new RegExp(cat('\\b', 'xox', '[baprs]-')) },
  { name: 'credential_private_key', re: new RegExp(cat('BEGIN ', '[A-Z ]*', 'PRIVATE KEY')) },
];

const CONTENT_RULES = [...HOST_PATH_RULES, ...CREDENTIAL_RULES];

function assertSafeRelativeManifestPath(rawPath, label) {
  assert.equal(typeof rawPath, 'string', `${label}: expected string path`);
  assert.ok(rawPath.length > 0, `${label}: empty path`);
  assert.ok(!rawPath.startsWith('/'), `${label}: absolute path not allowed: ${rawPath}`);
  assert.ok(!rawPath.includes('\\'), `${label}: backslash not allowed: ${rawPath}`);
  assert.ok(!rawPath.includes('\0'), `${label}: NUL byte not allowed: ${rawPath}`);
  const segments = rawPath.split('/');
  assert.ok(!segments.includes('..'), `${label}: parent traversal not allowed: ${rawPath}`);
  assert.ok(!segments.includes('.'), `${label}: dot segment not allowed: ${rawPath}`);
  return rawPath.replace(/\/+$/, '');
}

function parseHeldManifest(heldText) {
  assert.equal(typeof heldText, 'string', 'HELD.md content must be a string');
  assert.ok(heldText.trim().length > 0, 'HELD.md must be non-empty');

  const lines = heldText.split(/\r?\n/);
  let section = null;
  let sawSdkHeader = false;
  let sawFilesHeader = false;
  let declaredHeldFiles = null;
  const sdkDirs = [];
  const heldFiles = [];

  for (const line of lines) {
    if (line.startsWith('## Third-party SDK directories')) {
      sawSdkHeader = true;
      section = 'sdk';
      continue;
    }
    if (line.startsWith('## Files held')) {
      sawFilesHeader = true;
      const countMatch = /\((\d+)\)/.exec(line);
      assert.ok(countMatch, `HELD.md "Files held" heading missing count: ${line}`);
      declaredHeldFiles = Number.parseInt(countMatch[1], 10);
      assert.ok(Number.isInteger(declaredHeldFiles) && declaredHeldFiles > 0, 'HELD.md declared held count must be > 0');
      section = 'files';
      continue;
    }
    if (line.startsWith('## ')) {
      section = null;
      continue;
    }
    if (section === 'sdk') {
      const m = /^-\s*`([^`]+)`\s*$/.exec(line);
      if (m) {
        sdkDirs.push(assertSafeRelativeManifestPath(m[1], 'HELD.md SDK dir'));
      }
    } else if (section === 'files') {
      const m = /^\|\s*`([^`]+)`\s*\|\s*[^|]+?\|$/.exec(line);
      if (m) {
        heldFiles.push(assertSafeRelativeManifestPath(m[1], 'HELD.md held file'));
      }
    }
  }

  assert.ok(sawSdkHeader, 'HELD.md missing "## Third-party SDK directories" section');
  assert.ok(sdkDirs.length > 0, 'HELD.md parsed zero third-party SDK directories');
  assert.ok(sawFilesHeader, 'HELD.md missing "## Files held (N)" section');
  assert.equal(
    heldFiles.length,
    declaredHeldFiles,
    `HELD.md held file row count (${heldFiles.length}) != declared count (${declaredHeldFiles})`,
  );

  return { sdkDirs, heldFiles };
}

function walkNativeDirFallback(rootDir) {
  const nativeAbs = join(rootDir, 'native');
  assert.ok(existsSync(nativeAbs), `Missing native directory: ${nativeAbs}`);
  const entries = [];
  const walk = (absDir, relDir) => {
    const names = readdirSync(absDir).sort();
    for (const name of names) {
      const absChild = join(absDir, name);
      const relChild = posix.join(relDir, name);
      const lst = lstatSync(absChild);
      if (lst.isSymbolicLink()) {
        entries.push({ path: relChild, mode: '120000', isSymlink: true, isGitlink: false });
        continue;
      }
      if (lst.isDirectory()) {
        if (name.toLowerCase() === '.git') {
          entries.push({ path: relChild, mode: '040000', isSymlink: false, isGitlink: false });
          continue;
        }
        walk(absChild, relChild);
        continue;
      }
      if (lst.isFile()) {
        entries.push({ path: relChild, mode: '100644', isSymlink: false, isGitlink: false });
      }
    }
  };
  walk(nativeAbs, 'native');
  return { source: 'walk', entries };
}

function listNativeEntries(rootDir) {
  const nativeAbs = join(rootDir, 'native');
  assert.ok(existsSync(nativeAbs), `Missing native directory: ${nativeAbs}`);

  if (existsSync(join(rootDir, '.git'))) {
    try {
      const raw = execFileSync('git', ['-C', rootDir, 'ls-files', '-s', '-z', 'native/'], {
        encoding: 'utf8',
        maxBuffer: GIT_MAX_BUFFER,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const entries = [];
      for (const record of raw.split('\0')) {
        if (!record) continue;
        const tabIdx = record.indexOf('\t');
        if (tabIdx === -1) continue;
        const mode = record.slice(0, record.indexOf(' '));
        const relPath = record.slice(tabIdx + 1);
        entries.push({
          path: relPath,
          mode,
          isSymlink: mode === '120000',
          isGitlink: mode === '160000',
        });
      }
      if (entries.length > 0) {
        return { source: 'git', entries };
      }
    } catch {
      // Fall back to filesystem walk when git metadata is unavailable or unusable.
    }
  }

  return walkNativeDirFallback(rootDir);
}

function checkPatchLeftovers(entries) {
  const failures = [];
  for (const entry of entries) {
    if (PATCH_LEFTOVER_RE.test(entry.path)) {
      failures.push(`${entry.path}: stray patch/backup leftover`);
    }
  }
  return failures;
}

function checkSymlinksAndEmbeddedGit(entries) {
  const failures = [];
  for (const entry of entries) {
    if (entry.isSymlink) {
      failures.push(`${entry.path}: symlink not allowed under native/`);
      continue;
    }
    if (entry.isGitlink) {
      failures.push(`${entry.path}: embedded gitlink/submodule not allowed under native/`);
      continue;
    }
    const segments = entry.path.split('/');
    if (segments.some((seg) => seg.toLowerCase() === '.git')) {
      failures.push(`${entry.path}: embedded .git path not allowed under native/`);
    }
  }
  return failures;
}

function checkHeldEntries(entries, manifest) {
  const sdkPrefixes = [];
  for (const sdkDir of manifest.sdkDirs) {
    const lower = sdkDir.toLowerCase();
    sdkPrefixes.push(`native/${lower}`);
    sdkPrefixes.push(`native/source/${lower}`);
  }
  const heldFileSet = new Set(manifest.heldFiles.map((f) => `native/${f.toLowerCase()}`));
  const failures = [];

  for (const entry of entries) {
    const lower = entry.path.toLowerCase();
    if (heldFileSet.has(lower)) {
      failures.push(`${entry.path}: matches HELD.md held file`);
      continue;
    }
    for (const prefix of sdkPrefixes) {
      if (lower === prefix || lower.startsWith(`${prefix}/`)) {
        failures.push(`${entry.path}: inside HELD.md excluded SDK dir`);
        break;
      }
    }
  }
  return failures;
}

function detectBinaryMagicOrNul(buf) {
  const head = buf.length > MAGIC_SCAN_BYTES ? buf.subarray(0, MAGIC_SCAN_BYTES) : buf;
  if (head.includes(0)) {
    return 'NUL byte in header';
  }
  for (const magic of BINARY_MAGICS) {
    if (head.length >= magic.bytes.length && head.subarray(0, magic.bytes.length).equals(magic.bytes)) {
      return `binary magic ${magic.name}`;
    }
  }
  return null;
}

function checkSourceBinariesAndSize(rootDir, entries) {
  const failures = [];
  let checked = 0;
  for (const entry of entries) {
    if (!entry.path.startsWith('native/source/')) continue;
    if (entry.isSymlink || entry.isGitlink) continue;
    checked += 1;

    const ext = extname(entry.path).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) {
      failures.push(`${entry.path}: forbidden binary extension ${ext}`);
    }

    const absPath = join(rootDir, entry.path);
    let st;
    try {
      st = statSync(absPath);
    } catch {
      failures.push(`${entry.path}: missing file on disk`);
      continue;
    }
    if (!st.isFile()) continue;

    if (st.size > MAX_SOURCE_FILE_BYTES) {
      failures.push(`${entry.path}: exceeds 5 MiB limit (${st.size} bytes)`);
    }

    const sample = readFileSync(absPath);
    const magicHit = detectBinaryMagicOrNul(sample);
    if (magicHit) {
      failures.push(`${entry.path}: ${magicHit}`);
    }
  }
  return { checked, failures };
}

function checkContentHygiene(rootDir, entries, rules = CONTENT_RULES) {
  const failures = [];
  let checked = 0;
  for (const entry of entries) {
    if (entry.isSymlink || entry.isGitlink) continue;
    const segments = entry.path.split('/');
    if (segments.some((seg) => seg.toLowerCase() === '.git')) continue;

    const absPath = join(rootDir, entry.path);
    let st;
    try {
      st = statSync(absPath);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;

    checked += 1;
    const text = readFileSync(absPath, 'utf8');

    let matchedAny = false;
    for (const rule of rules) {
      if (rule.re.test(text)) {
        matchedAny = true;
        break;
      }
    }
    if (!matchedAny) continue;

    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const rule of rules) {
        const candidate = rule.stripUrls ? line.replace(URL_RE, '') : line;
        if (rule.re.test(candidate)) {
          failures.push(`${entry.path}:${i + 1}: matched ${rule.name}`);
        }
      }
    }
  }
  return { checked, failures };
}

function loadRepoNativeContext() {
  const heldPath = join(repoRoot, 'native', 'HELD.md');
  assert.ok(existsSync(heldPath), `Missing ${heldPath}`);
  const manifest = parseHeldManifest(readFileSync(heldPath, 'utf8'));
  const inventory = listNativeEntries(repoRoot);
  assert.ok(inventory.entries.length > 0, 'Expected tracked/present files under native/');
  const sourceCount = inventory.entries.filter((e) => e.path.startsWith('native/source/')).length;
  assert.ok(sourceCount > 0, 'Expected tracked/present files under native/source/');
  return { manifest, inventory };
}

let cachedContext = null;
function getRepoContext() {
  if (!cachedContext) cachedContext = loadRepoNativeContext();
  return cachedContext;
}

test('native/ has zero stray patch leftovers, symlinks, or embedded .git dirs', () => {
  const { inventory } = getRepoContext();
  const leftovers = checkPatchLeftovers(inventory.entries);
  const linksOrGit = checkSymlinksAndEmbeddedGit(inventory.entries);
  assert.deepEqual(leftovers, [], `Patch leftovers under native/:\n${leftovers.join('\n')}`);
  assert.deepEqual(linksOrGit, [], `Symlinks or embedded .git under native/:\n${linksOrGit.join('\n')}`);
});

test('native/ contains zero HELD.md excluded SDK directories or held files', () => {
  const { manifest, inventory } = getRepoContext();
  const leaks = checkHeldEntries(inventory.entries, manifest);
  assert.deepEqual(leaks, [], `HELD.md leaks under native/:\n${leaks.join('\n')}`);
});

test('native/source/ contains zero binaries or files over 5 MiB', () => {
  const { inventory } = getRepoContext();
  const res = checkSourceBinariesAndSize(repoRoot, inventory.entries);
  assert.ok(res.checked > 0, 'Expected at least one file under native/source/');
  assert.deepEqual(res.failures, [], `Binary/size failures under native/source/:\n${res.failures.join('\n')}`);
});

test('native/ contains zero leaked local host paths or credential prefixes', () => {
  const { inventory } = getRepoContext();
  const res = checkContentHygiene(repoRoot, inventory.entries);
  assert.ok(res.checked > 0, 'Expected at least one scanned file under native/');
  assert.deepEqual(res.failures, [], `Hygiene leaks under native/:\n${res.failures.join('\n')}`);
});

test('held-hygiene predicates catch every failure class and guard HELD.md parsing', () => {
  assert.throws(() => parseHeldManifest(''), /non-empty/);
  assert.throws(() => parseHeldManifest('# Held\n\n## Files held (1)\n| `a` | r |\n'), /SDK directories/);
  assert.throws(
    () =>
      parseHeldManifest(
        [
          '# Held',
          '## Third-party SDK directories (not staged)',
          '- `external/3rd/library/vendorSdk`',
          '## Files held (2)',
          '| Path | Why held |',
          '|---|---|',
          '| `source/foo/bar.png` | binary |',
        ].join('\n'),
      ),
    /count/,
  );
  assert.throws(
    () =>
      parseHeldManifest(
        [
          '# Held',
          '## Third-party SDK directories (not staged)',
          '- `../escapeSdk`',
          '## Files held (1)',
          '| Path | Why held |',
          '|---|---|',
          '| `source/foo/bar.png` | binary |',
        ].join('\n'),
      ),
    /traversal/,
  );

  const tmpRoot = mkdtempSync(join(tmpdir(), 'swg-native-held-hygiene-'));
  try {
    const heldMd = [
      '# Held',
      '## Third-party SDK directories (not staged)',
      '- `external/3rd/library/VendorSdk`',
      '',
      '## Files held (1)',
      '| Path | Why held |',
      '|---|---|',
      '| `source/engine/held_file.cpp` | undecided QA control |',
    ].join('\n');
    const manifest = parseHeldManifest(heldMd);
    assert.deepEqual(manifest.sdkDirs, ['external/3rd/library/VendorSdk']);
    assert.deepEqual(manifest.heldFiles, ['source/engine/held_file.cpp']);

    mkdirSync(join(tmpRoot, 'native/source/external/3rd/library/vendorsdk'), { recursive: true });
    mkdirSync(join(tmpRoot, 'native/source/engine'), { recursive: true });
    mkdirSync(join(tmpRoot, 'native/source/bin'), { recursive: true });
    mkdirSync(join(tmpRoot, 'native/source/big'), { recursive: true });
    mkdirSync(join(tmpRoot, 'native/source/sub/.git'), { recursive: true });
    mkdirSync(join(tmpRoot, 'native/platform'), { recursive: true });

    writeFileSync(join(tmpRoot, 'native/HELD.md'), heldMd, 'utf8');
    writeFileSync(join(tmpRoot, 'native/platform/a.cpp.orig'), 'orig\n', 'utf8');
    writeFileSync(join(tmpRoot, 'native/platform/b.cpp.rej'), 'rej\n', 'utf8');
    writeFileSync(join(tmpRoot, 'native/platform/c.cpp~'), 'tilde\n', 'utf8');
    writeFileSync(join(tmpRoot, 'native/source/external/3rd/library/vendorsdk/sdk.h'), '// held\n', 'utf8');
    writeFileSync(join(tmpRoot, 'native/source/engine/held_file.cpp'), '// held file\n', 'utf8');
    writeFileSync(join(tmpRoot, 'native/source/bin/libfoo.a'), '!<arch>\n', 'ascii');
    writeFileSync(join(tmpRoot, 'native/source/bin/noext_elf'), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02]));
    writeFileSync(join(tmpRoot, 'native/source/bin/noext_nul'), Buffer.from([0x61, 0x00, 0x62]));
    writeFileSync(join(tmpRoot, 'native/source/big/huge.txt'), Buffer.alloc(MAX_SOURCE_FILE_BYTES + 1, 0x61));
    writeFileSync(join(tmpRoot, 'native/source/sub/.git/config'), '[core]\n', 'utf8');
    symlinkSync('a.cpp.orig', join(tmpRoot, 'native/platform/link.cpp'));

    writeFileSync(
      join(tmpRoot, 'native/platform/leaks.txt'),
      [
        cat('/', 'ho', 'me/alice/repo'),
        cat('/', 'mn', 't/drive/data'),
        cat('swg', '-', 'lab/source'),
        cat('C:', '\\', 'Us', 'ers\\bob\\file'),
        cat('/', 'Us', 'ers/carol/work'),
        cat('ftp://example.invalid/pub/', 'Us', 'ers/haible/gnu/'),
        cat('ftp://example.invalid/pub/', 'Us', 'ers/ok/ and ', '/', 'Us', 'ers/bad/local'),
        cat('gh', 'p_redacted'),
        cat('gh', 'o_redacted'),
        cat('gh', 'u_redacted'),
        cat('gh', 's_redacted'),
        cat('gh', 'r_redacted'),
        cat('github', '_', 'pat_redacted'),
        cat('s', 'k-redacted'),
        cat('AK', 'IA0000000000000000'),
        cat('AI', 'zaSyFakeKeyForTest'),
        cat('xox', 'b-000000-fake'),
        cat('-----BEGIN ', 'RSA ', 'PRIVATE KEY-----'),
      ].join('\n'),
      'utf8',
    );

    const inv = walkNativeDirFallback(tmpRoot);
    assert.equal(inv.source, 'walk');

    const leftovers = checkPatchLeftovers(inv.entries);
    assert.equal(leftovers.length, 3, `Expected 3 leftovers, got: ${leftovers.join('; ')}`);

    const linksOrGit = checkSymlinksAndEmbeddedGit(inv.entries);
    assert.ok(linksOrGit.some((f) => f.includes('link.cpp: symlink')));
    assert.ok(linksOrGit.some((f) => f.includes('sub/.git: embedded .git')));

    const heldLeaks = checkHeldEntries(inv.entries, manifest);
    assert.equal(heldLeaks.length, 2, `Expected 2 held leaks, got: ${heldLeaks.join('; ')}`);
    assert.ok(heldLeaks.some((f) => f.includes('vendorsdk/sdk.h')));
    assert.ok(heldLeaks.some((f) => f.includes('held_file.cpp')));

    const binSize = checkSourceBinariesAndSize(tmpRoot, inv.entries);
    assert.ok(binSize.failures.some((f) => f.includes('libfoo.a: forbidden binary extension .a')));
    assert.ok(binSize.failures.some((f) => f.includes('libfoo.a: binary magic AR')));
    assert.ok(binSize.failures.some((f) => f.includes('noext_elf: binary magic ELF')));
    assert.ok(binSize.failures.some((f) => f.includes('noext_nul: NUL byte')));
    assert.ok(binSize.failures.some((f) => f.includes('huge.txt: exceeds 5 MiB')));

    const content = checkContentHygiene(tmpRoot, inv.entries);
    for (const rule of CONTENT_RULES) {
      assert.ok(
        content.failures.some((f) => f.startsWith('native/platform/leaks.txt:') && f.endsWith(`matched ${rule.name}`)),
        `Expected ${rule.name} to match leaks.txt; got: ${content.failures.join('; ')}`,
      );
    }
    // Pure URL line (line 6) must not trip host_path_users, while mixed line (line 7) must trip.
    assert.ok(!content.failures.some((f) => f.startsWith('native/platform/leaks.txt:6:')));
    assert.ok(content.failures.some((f) => f === 'native/platform/leaks.txt:7: matched host_path_users'));
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});
