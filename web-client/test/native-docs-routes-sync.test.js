import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const utf8Fatal = new TextDecoder('utf-8', { fatal: true });

const NATIVE_MODULES_DOC = 'docs/NATIVE-MODULES.md';
const ARCH_64BIT_DOC = 'docs/ARCHITECTURE-64BIT.md';
const DOC_FILES = [NATIVE_MODULES_DOC, ARCH_64BIT_DOC];

const OWN_BLOCK_RE = /const\s+OWN\s*=\s*new\s+Map\(\s*\[([\s\S]*?)\]\s*\)\s*;/;
const OWN_ENTRY_RE = /\[\s*(['"])([^'"]+)\1\s*,\s*\[\s*(['"])([^'"]+)\3\s*,\s*(['"])([^'"]+)\5\s*,?\s*\]\s*,?\s*\]/g;
const DOC_TABLE_ROW_RE = /^\|\s*`(public\/native\/[^`\s]+)`\s*\|\s*`(\/native\/[^`\s]+)`\s*\|/gm;
const DOC_HEADING_RE = /^###\s+`(public\/native\/[^`\s]+)`\s+[—-]\s+`(\/native\/[^`\s]+)`\s*$/gm;

const readUtf8 = (filePath) => utf8Fatal.decode(readFileSync(filePath));
const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasExactToken = (text, token) =>
  new RegExp(`(?<![A-Za-z0-9._/-])${escapeRegExp(token)}(?![A-Za-z0-9._-])`).test(text);

function parseOwnMap(source) {
  const block = OWN_BLOCK_RE.exec(source);
  assert.ok(block, 'could not locate const OWN = new Map([...]); in lib/native-app.js');
  const stripped = block[1].replace(
    /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (m) => (m.startsWith('/') ? '' : m),
  );
  const entries = [];
  const residual = stripped.replace(OWN_ENTRY_RE, (_, _q1, routeName, _q2, relFile, _q3, mime) => {
    entries.push({ routeName, relFile, mime, route: `/native/${routeName}`, sourceFile: `public/${relFile}` });
    return '';
  });
  assert.equal(residual.replace(/[\s,]/g, ''), '', `unexpected unparsed syntax in OWN map: ${residual.trim()}`);
  assert.ok(entries.length > 0, 'OWN map must register at least one /native/* asset');
  const seen = new Set();
  for (const { routeName, relFile } of entries) {
    assert.equal(seen.has(routeName), false, `duplicate OWN route name: ${routeName}`);
    seen.add(routeName);
    assert.ok(routeName && !routeName.includes('/') && !routeName.includes('\\') && !routeName.includes('..'),
      `invalid OWN route name: ${routeName}`);
    assert.ok(relFile && !relFile.startsWith('/') && !relFile.includes('\\') && !relFile.includes('..'),
      `invalid OWN file path: ${relFile}`);
  }
  return entries;
}

function parseDocPairs(text, regex) {
  const pairs = [];
  const seenSources = new Set();
  const seenRoutes = new Set();
  const duplicates = [];
  regex.lastIndex = 0;
  let match;
  while ((match = regex.exec(text)) !== null) {
    const [, sourceFile, route] = match;
    if (seenSources.has(sourceFile) || seenRoutes.has(route)) duplicates.push(`${sourceFile} -> ${route}`);
    seenSources.add(sourceFile);
    seenRoutes.add(route);
    pairs.push({ sourceFile, route });
  }
  return { pairs, duplicates };
}

function collectRoutesSync(rootDir) {
  const ownEntries = parseOwnMap(readUtf8(join(rootDir, 'lib/native-app.js')));
  const ownBySource = new Map(ownEntries.map((e) => [e.sourceFile, e]));
  const ownMjs = ownEntries.filter((e) => e.relFile.endsWith('.mjs'));

  const diskMjs = readdirSync(join(rootDir, 'public/native'), { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.mjs'))
    .map((d) => `public/native/${d.name}`)
    .sort();

  const missingPublicFiles = ownEntries
    .filter((e) => !existsSync(join(rootDir, e.sourceFile)))
    .map((e) => e.sourceFile)
    .sort();

  const unregisteredDiskMjs = diskMjs.filter((f) => !ownBySource.has(f));
  const diskMjsBadRoute = diskMjs
    .map((f) => {
      const entry = ownBySource.get(f);
      if (!entry) return null;
      const expectedRoute = `/native/native-${f.slice('public/native/'.length)}`;
      if (entry.route !== expectedRoute || entry.mime !== 'text/javascript') {
        return `${f} -> ${entry.route} (${entry.mime}), expected ${expectedRoute} (text/javascript)`;
      }
      return null;
    })
    .filter(Boolean);

  const missingOwnRoutesByDoc = {};
  const missingOwnSourcesByDoc = {};
  const tableMismatchesByDoc = {};
  const duplicateRowsByDoc = {};
  let headingIssues = [];

  for (const relDoc of DOC_FILES) {
    const text = readUtf8(join(rootDir, relDoc));
    missingOwnRoutesByDoc[relDoc] = ownEntries.filter((e) => !hasExactToken(text, e.route)).map((e) => e.route).sort();
    missingOwnSourcesByDoc[relDoc] = ownEntries
      .filter((e) => !hasExactToken(text, e.sourceFile))
      .map((e) => e.sourceFile)
      .sort();

    const table = parseDocPairs(text, DOC_TABLE_ROW_RE);
    duplicateRowsByDoc[relDoc] = table.duplicates.sort();
    const docMap = new Map(table.pairs.map((p) => [p.sourceFile, p.route]));
    const issues = [];
    for (const entry of ownMjs) {
      const docRoute = docMap.get(entry.sourceFile);
      if (!docRoute) issues.push(`missing row: ${entry.sourceFile} -> ${entry.route}`);
      else if (docRoute !== entry.route) issues.push(`route mismatch: ${entry.sourceFile} doc=${docRoute} own=${entry.route}`);
    }
    for (const { sourceFile, route } of table.pairs) {
      if (!ownBySource.has(sourceFile)) issues.push(`stale row (not in OWN): ${sourceFile} -> ${route}`);
    }
    tableMismatchesByDoc[relDoc] = [...new Set(issues)].sort();

    if (relDoc === NATIVE_MODULES_DOC) {
      const headings = parseDocPairs(text, DOC_HEADING_RE);
      const hMap = new Map(headings.pairs.map((p) => [p.sourceFile, p.route]));
      const hIssues = headings.duplicates.map((d) => `duplicate heading: ${d}`);
      for (const entry of ownMjs) {
        const hRoute = hMap.get(entry.sourceFile);
        if (!hRoute) hIssues.push(`missing heading: ${entry.sourceFile} — ${entry.route}`);
        else if (hRoute !== entry.route) hIssues.push(`heading mismatch: ${entry.sourceFile} doc=${hRoute} own=${entry.route}`);
      }
      for (const { sourceFile, route } of headings.pairs) {
        if (!ownBySource.has(sourceFile)) hIssues.push(`stale heading (not in OWN): ${sourceFile} — ${route}`);
      }
      headingIssues = [...new Set(hIssues)].sort();
    }
  }

  return {
    ownEntries,
    ownMjs,
    diskMjs,
    missingPublicFiles,
    unregisteredDiskMjs,
    diskMjsBadRoute,
    missingOwnRoutesByDoc,
    missingOwnSourcesByDoc,
    tableMismatchesByDoc,
    duplicateRowsByDoc,
    headingIssues,
  };
}

test('every OWN route from lib/native-app.js is documented in both NATIVE-MODULES.md and ARCHITECTURE-64BIT.md', () => {
  const res = collectRoutesSync(repoRoot);
  assert.ok(res.ownEntries.length > 0, 'Expected at least one OWN entry in lib/native-app.js');
  assert.deepEqual(res.missingPublicFiles, [], `OWN entries missing under public/: ${res.missingPublicFiles.join(', ')}`);
  for (const relDoc of DOC_FILES) {
    assert.deepEqual(res.missingOwnRoutesByDoc[relDoc], [],
      `OWN routes missing from ${relDoc}: ${res.missingOwnRoutesByDoc[relDoc].join(', ')}`);
    assert.deepEqual(res.missingOwnSourcesByDoc[relDoc], [],
      `OWN source paths missing from ${relDoc}: ${res.missingOwnSourcesByDoc[relDoc].join(', ')}`);
  }
});

test('every public/native/*.mjs module matches its OWN entry and documented route in both docs', () => {
  const res = collectRoutesSync(repoRoot);
  assert.ok(res.diskMjs.length > 0, 'Expected at least one public/native/*.mjs module');
  assert.deepEqual(res.unregisteredDiskMjs, [], `Unregistered public/native/*.mjs: ${res.unregisteredDiskMjs.join(', ')}`);
  assert.deepEqual(res.diskMjsBadRoute, [], `Unexpected OWN route/MIME:\n  ${res.diskMjsBadRoute.join('\n  ')}`);
  for (const relDoc of DOC_FILES) {
    assert.deepEqual(res.duplicateRowsByDoc[relDoc], [],
      `Duplicate module table rows in ${relDoc}: ${res.duplicateRowsByDoc[relDoc].join(', ')}`);
    assert.deepEqual(res.tableMismatchesByDoc[relDoc], [],
      `Module route table drift in ${relDoc}:\n  ${res.tableMismatchesByDoc[relDoc].join('\n  ')}`);
  }
  assert.deepEqual(res.headingIssues, [],
    `Module heading drift in ${NATIVE_MODULES_DOC}:\n  ${res.headingIssues.join('\n  ')}`);
});

test('docs-routes sync check catches missing routes, unregistered modules, mismatched pairs, and stale entries', () => {
  const root = mkdtempSync(join(tmpdir(), 'swg-docs-routes-sync-'));
  try {
    mkdirSync(join(root, 'lib'), { recursive: true });
    mkdirSync(join(root, 'public/native'), { recursive: true });
    mkdirSync(join(root, 'docs'), { recursive: true });

    writeFileSync(join(root, 'lib/native-app.js'), [
      'const OWN = new Map([',
      "  ['native-alpha.mjs', ['native/alpha.mjs', 'text/javascript']],",
      "  ['native-beta.mjs', ['native/beta.mjs', 'text/javascript']],",
      "  ['native.css', ['native/native.css', 'text/css']],",
      ']);',
    ].join('\n'), 'utf8');

    writeFileSync(join(root, 'public/native/alpha.mjs'), 'export const a = 1;\n', 'utf8');
    writeFileSync(join(root, 'public/native/beta.mjs'), 'export const b = 2;\n', 'utf8');
    writeFileSync(join(root, 'public/native/unregistered.mjs'), 'export const u = 3;\n', 'utf8');
    writeFileSync(join(root, 'public/native/index.html'), '<!doctype html>\n', 'utf8');
    writeFileSync(join(root, 'public/native/native.css'), 'body{}\n', 'utf8');

    writeFileSync(join(root, NATIVE_MODULES_DOC), [
      '| Source file | Route |',
      '|---|---|',
      '| `public/native/alpha.mjs` | `/native/native-alpha.mjs` |',
      '| `public/native/beta.mjs` | `/native/wrong-beta.mjs` |',
      '| `public/native/ghost.mjs` | `/native/native-ghost.mjs` |',
      '- `public/native/native.css` at `/native/native.css`',
      '### `public/native/alpha.mjs` — `/native/native-alpha.mjs`',
      '### `public/native/ghost.mjs` — `/native/native-ghost.mjs`',
    ].join('\n'), 'utf8');

    writeFileSync(join(root, ARCH_64BIT_DOC), [
      '| Source file | Route |',
      '| --- | --- |',
      '| `public/native/alpha.mjs` | `/native/native-alpha.mjs` |',
      '- `public/native/native.css` served at `/native/native.css-extra`',
    ].join('\n'), 'utf8');

    const res = collectRoutesSync(root);
    assert.deepEqual(res.unregisteredDiskMjs, ['public/native/unregistered.mjs']);
    assert.deepEqual(res.missingOwnRoutesByDoc[NATIVE_MODULES_DOC], ['/native/native-beta.mjs']);
    assert.deepEqual(res.missingOwnRoutesByDoc[ARCH_64BIT_DOC], ['/native/native-beta.mjs', '/native/native.css']);
    assert.deepEqual(res.tableMismatchesByDoc[NATIVE_MODULES_DOC], [
      'route mismatch: public/native/beta.mjs doc=/native/wrong-beta.mjs own=/native/native-beta.mjs',
      'stale row (not in OWN): public/native/ghost.mjs -> /native/native-ghost.mjs',
    ]);
    assert.deepEqual(res.tableMismatchesByDoc[ARCH_64BIT_DOC], [
      'missing row: public/native/beta.mjs -> /native/native-beta.mjs',
    ]);
    assert.deepEqual(res.headingIssues, [
      'missing heading: public/native/beta.mjs — /native/native-beta.mjs',
      'stale heading (not in OWN): public/native/ghost.mjs — /native/native-ghost.mjs',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
