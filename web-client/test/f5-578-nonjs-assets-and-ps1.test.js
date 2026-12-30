import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const utf8Fatal = new TextDecoder('utf-8', { fatal: true });

const readUtf8 = (rel) => utf8Fatal.decode(readFileSync(join(repoRoot, rel)));

const HYGIENE_PATTERNS = [
  ['host_path_home', /\/home\//],
  ['host_path_mnt', /\/mnt\//],
  ['host_path_tmp', /\/tmp\//],
  ['host_path_users', /\/Users\//],
  ['email', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/],
  ['token_ghp', /\bghp_/],
  ['token_github_pat', /\bgithub_pat_/],
  ['token_sk', /\bsk-/],
  ['token_akia', /\bAKIA/],
];

test('ChooseGameFolder.ps1 is static, injection-free, disposes WinForms objects, and emits UTF-8 without BOM', () => {
  const src = readUtf8('ChooseGameFolder.ps1');
  assert.doesNotMatch(src, /\bparam\s*\(/i, 'must not accept parameters');
  assert.doesNotMatch(src, /\bInvoke-Expression\b|\biex\b|\b\$env:/i, 'must not invoke dynamic expressions or env vars');
  assert.match(src, /\$ErrorActionPreference\s*=\s*'Stop'/);
  assert.match(src, /\[Console\]::OutputEncoding\s*=\s*\[Text\.UTF8Encoding\]::new\(\$false\)/);
  assert.match(src, /finally\s*\{[\s\S]*?\$picker\.Dispose\(\)[\s\S]*?\$owner\.Dispose\(\)/);
});

test('WebClient.ps1 validates -ClientPath as a directory and disables HTTP redirects on loopback probe', () => {
  const src = readUtf8('WebClient.ps1');
  assert.match(src, /\$ErrorActionPreference\s*=\s*'Stop'/);
  assert.match(src, /if\s*\(\$port\s*-lt\s*1\s*-or\s*\$port\s*-gt\s*65535\)/);
  assert.match(src, /Test-Path\s+-LiteralPath\s+\$ClientPath\s+-PathType\s+Container/);
  assert.match(src, /Invoke-RestMethod\s+-Uri\s+\(\$url\s*\+\s*'api\/target'\)\s+-TimeoutSec\s+2\s+-MaximumRedirection\s+0/);
  assert.doesNotMatch(src, /\bInvoke-Expression\b|\biex\b/i);
});

test('host/PackageClient.ps1 packages lib/terrain, public/native, and .mjs files needed at startup', () => {
  const src = readUtf8('host/PackageClient.ps1');
  const folderMatch = /foreach\s*\(\s*\$folder\s+in\s+([^)]+)\)/.exec(src);
  assert.ok(folderMatch, 'expected folder loop in PackageClient.ps1');
  for (const required of ["'lib'", "'lib/terrain'", "'public'", "'public/native'"]) {
    assert.ok(folderMatch[1].includes(required), `PackageClient.ps1 missing folder ${required}`);
  }
  assert.match(src, /\$item\.Extension\s+-c?in\s+[^\n]*'\.mjs'/);
  assert.match(src, /\$item\.Extension\s+-c?in\s+[^\n]*'\.js'/);
  assert.match(src, /\$item\.Extension\s+-c?in\s+[^\n]*'\.css'/);
  assert.match(src, /\$item\.Extension\s+-c?in\s+[^\n]*'\.html'/);
  assert.match(src, /\$item\.Extension\s+-c?in\s+[^\n]*'\.svg'/);
  assert.doesNotMatch(src, /\bInvoke-Expression\b|\biex\b/i);

  // Confirm all static subdir imports from top-level server/lib/public files are covered.
  const packagedDirs = new Set(['lib', 'lib/parity', 'lib/terrain', 'public', 'public/native']);
  const topFiles = [
    'server.js',
    'check.js',
    ...readdirSync(join(repoRoot, 'lib')).filter((f) => f.endsWith('.js')).map((f) => `lib/${f}`),
    ...readdirSync(join(repoRoot, 'public')).filter((f) => f.endsWith('.js')).map((f) => `public/${f}`),
  ];
  const uncovered = [];
  for (const rel of topFiles) {
    const abs = join(repoRoot, rel);
    const code = readUtf8(rel);
    for (const m of code.matchAll(/(?:from|import\s*\()\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = resolve(dirname(abs), m[1]);
      const relTarget = relative(repoRoot, target).replaceAll('\\', '/');
      if (relTarget.startsWith('node_modules/') || relTarget === 'package.json') continue;
      const dir = dirname(relTarget).replaceAll('\\', '/');
      if (dir !== '.' && !packagedDirs.has(dir)) {
        uncovered.push(`${rel} -> ${relTarget}`);
      }
    }
  }
  assert.deepEqual(uncovered, []);
});

test('Windows launcher .cmd wrappers disable delayed expansion and propagate exit codes', () => {
  for (const rel of ['Start Web Client.cmd', 'Start Web Client Direct.cmd', 'Stop Web Client.cmd', 'Set Game Folder.cmd']) {
    const src = readUtf8(rel);
    assert.match(src, /setlocal\s+DisableDelayedExpansion/i, `${rel} missing DisableDelayedExpansion`);
    assert.match(src, /exit\s+\/b\s+%RESULT%/i, `${rel} missing exit code propagation`);
  }
});

test('public HTML assets have unique IDs, valid SVG/ARIA/label refs, and zero external or inline CSP risks', () => {
  for (const rel of ['public/index.html', 'public/native/index.html']) {
    const html = readUtf8(rel);
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    const dupIds = ids.filter((id, i) => ids.indexOf(id) !== i);
    assert.deepEqual(dupIds, [], `${rel} duplicate IDs`);

    const symbols = new Set([...html.matchAll(/<symbol[^>]*\bid="([^"]+)"/g)].map((m) => m[1]));
    const uses = [...html.matchAll(/<use[^>]*\bhref="#([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(uses.filter((u) => !symbols.has(u)), [], `${rel} missing SVG symbols`);

    for (const m of html.matchAll(/\bfor="([^"]+)"/g)) {
      assert.ok(ids.includes(m[1]), `${rel} dangling label for="${m[1]}"`);
    }
    for (const m of html.matchAll(/\b(?:aria-labelledby|aria-describedby)="([^"]+)"/g)) {
      for (const ref of m[1].split(/\s+/)) {
        assert.ok(ids.includes(ref), `${rel} dangling ARIA ref "${ref}"`);
      }
    }

    assert.doesNotMatch(html, /\bon[a-z]+\s*=/i, `${rel} inline event handler`);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, `${rel} inline script`);
    assert.doesNotMatch(html, /\bstyle\s*=/i, `${rel} inline style`);
    assert.doesNotMatch(html, /\b(?:src|href)="(?:https?:|\/\/|data:|javascript:)/i, `${rel} external/unsafe URL`);
  }
});

test('public CSS stylesheets have balanced braces, no unsafe directives, and valid same-origin asset URLs', () => {
  const cssFiles = [
    'public/style.css',
    'public/world.css',
    'public/interactions.css',
    'public/panels.css',
    'public/inventory.css',
    'public/native/native.css',
  ];
  for (const rel of cssFiles) {
    const css = readUtf8(rel);
    const opens = (css.match(/\{/g) || []).length;
    const closes = (css.match(/\}/g) || []).length;
    assert.equal(opens, closes, `${rel} unbalanced braces`);
    assert.doesNotMatch(css, /@import\b/i, `${rel} unexpected @import`);
    assert.doesNotMatch(css, /expression\s*\(|javascript:|data:/i, `${rel} unsafe CSS value`);
    for (const m of css.matchAll(/url\(\s*([^)]+)\s*\)/gi)) {
      const raw = m[1].trim().replace(/^['"]|['"]$/g, '');
      assert.doesNotMatch(raw, /^(?:https?:|\/\/)/i, `${rel} external url(${raw})`);
      if (raw.startsWith('/')) {
        assert.ok(existsSync(join(repoRoot, 'public', raw.slice(1))), `${rel} missing url(${raw})`);
      }
    }
  }
});

test('public/mark.svg contains no scripts, event handlers, foreignObject, or external references', () => {
  const svg = readUtf8('public/mark.svg');
  assert.doesNotMatch(svg, /<script|foreignObject|\bon[a-z]+\s*=|(?:xlink:)?href\s*=|<style|\bstyle\s*=|data:/i);
  const urls = [...svg.matchAll(/https?:\/\/[^\s"'<>]+/gi)].map((m) => m[0]);
  assert.deepEqual(urls, ['http://www.w3.org/2000/svg']);
});

test('package.json and package-lock.json satisfy integrity and schema checks', () => {
  const pkg = JSON.parse(readUtf8('package.json'));
  const lock = JSON.parse(readUtf8('package-lock.json'));
  assert.equal(lock.lockfileVersion, 3);
  assert.equal(lock.version, pkg.version);
  assert.deepEqual(lock.packages[''].dependencies, pkg.dependencies);
  for (const [name, entry] of Object.entries(lock.packages)) {
    assert.ok(!entry.hasInstallScript, `unexpected install script in ${name}`);
    if (entry.resolved) {
      assert.match(entry.resolved, /^https:\/\/registry\.npmjs\.org\//, `unexpected registry for ${name}`);
    }
    if (name) {
      assert.ok(typeof entry.integrity === 'string' && entry.integrity.startsWith('sha512-'), `missing integrity for ${name}`);
    }
  }
});

test('TOOLS-CLI-REFERENCE.md, SECURITY-ISOLATION.md and TESTING-AND-BENCH.md reflect validators, flags, and OWN helpers', () => {
  const nativeModules = readdirSync(join(repoRoot, 'public/native')).filter((f) => f.endsWith('.mjs'));
  assert.ok(nativeModules.includes('opfs-import.mjs'));

  const cli = readUtf8('docs/TOOLS-CLI-REFERENCE.md');
  const validators = /\b(?:calls|runs) `validateGraphV3\(\)` (?:and|\/) `validateGraphV4\(\)` when (?:exported|a module exports them)\b/;
  const moduleOptions = cli.split('### Browser module audit')[1]?.split(/^#/m)[0];
  assert.ok(moduleOptions, 'expected module audit instructions');
  assert.match(moduleOptions, validators);
  assert.match(cli, /`--base-indices <file>`/);

  const sec = readUtf8('docs/SECURITY-ISOLATION.md');
  assert.ok(sec.includes('`/native/native-stock.mjs`'));
  assert.ok(sec.includes('`/native/native-opfs-import.mjs`'));

  const tb = readUtf8('docs/TESTING-AND-BENCH.md');
  const moduleStep = tb.split('\n').find(line => line.includes('`npm run native:modules`'));
  assert.ok(moduleStep, 'expected a test step for native:modules');
  assert.match(moduleStep, validators);
});

test('all audited non-JS repo assets contain zero host paths, emails, or credential prefixes', () => {
  const files = [
    'ChooseGameFolder.ps1',
    'WebClient.ps1',
    'host/PackageClient.ps1',
    'host/Portable.txt',
    'Check Server.cmd',
    'Set Game Folder.cmd',
    'Start Web Client.cmd',
    'Start Web Client Direct.cmd',
    'Stop Web Client.cmd',
    'THIRD-PARTY-NOTICES.txt',
    'package.json',
    'README.md',
    'native/README.md',
    'native/HELD.md',
    'native/graphics/webgl/README.md',
    'public/index.html',
    'public/native/index.html',
    'public/mark.svg',
    'public/style.css',
    'public/world.css',
    'public/interactions.css',
    'public/panels.css',
    'public/inventory.css',
    'public/native/native.css',
    ...readdirSync(join(repoRoot, 'docs'), { recursive: true }).filter((f) => f.endsWith('.md')).sort().map((f) => `docs/${f}`),
  ];
  const failures = [];
  for (const rel of files) {
    const abs = join(repoRoot, rel);
    if (!statSync(abs).isFile()) continue;
    const text = readUtf8(rel);
    for (const [rule, re] of HYGIENE_PATTERNS) {
      if (re.test(text)) failures.push(`${rel}: matched ${rule}`);
    }
  }
  assert.deepEqual(failures, []);
});
