import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { auditNativeModules, parseOwnMap } from '../tools/native-modules-check.mjs';
import { summarizeRepo } from '../tools/native-repo-summary.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const utf8Fatal = new TextDecoder('utf-8', { fatal: true });
const readUtf8 = (rel) => utf8Fatal.decode(readFileSync(join(REPO_ROOT, rel)));

const WINDOWS_LAUNCHERS = [
  'Check Server.cmd',
  'Set Game Folder.cmd',
  'Start Web Client.cmd',
  'Start Web Client Direct.cmd',
  'Stop Web Client.cmd',
  'ChooseGameFolder.ps1',
  'WebClient.ps1',
];

function extractOwnTableRoutes(markdown, headingAnchor) {
  const start = markdown.indexOf(headingAnchor);
  assert.notEqual(start, -1, `missing heading anchor: ${headingAnchor}`);
  const section = markdown.slice(start);
  const routes = [];
  let inTable = false;
  for (const line of section.split('\n')) {
    const m = /^\|\s*`(\/native\/[^`\s]+)`\s*\|/.exec(line);
    if (m) {
      inTable = true;
      routes.push(m[1]);
    } else if (inTable) {
      break;
    }
  }
  return routes;
}

test('F5-749: PackageClient.ps1 and Windows launchers cover opfs-import.mjs without stale module lists', () => {
  const ps1 = readUtf8('host/PackageClient.ps1');
  const folderLoop = /foreach\s*\(\s*\$folder\s+in\s+([^)]+)\)/.exec(ps1);
  assert.ok(folderLoop, 'expected folder enumeration loop in host/PackageClient.ps1');
  assert.ok(folderLoop[1].includes("'public/native'"), 'PackageClient.ps1 must package public/native');
  assert.match(ps1, /\$item\.Extension\s+-c?in\s+[^\n]*'\.mjs'/, 'PackageClient.ps1 must include .mjs files');
  assert.ok(existsSync(join(REPO_ROOT, 'public/native/opfs-import.mjs')));

  for (const rel of WINDOWS_LAUNCHERS) {
    const src = readUtf8(rel);
    assert.doesNotMatch(src, /native-(?:boot|haptics|audio-zones|stock|screenshots)\.mjs/i,
      `${rel} must not hardcode a subset of OWN .mjs routes`);
    assert.doesNotMatch(src, /opfs-import\.mjs/i,
      `${rel} should stay decoupled from individual public/native/*.mjs modules`);
  }
});

test('F5-749: native-modules-check and native-repo-summary dynamically match disk and OWN map counts', async () => {
  const diskMjs = readdirSync(join(REPO_ROOT, 'public/native'), { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.mjs'))
    .map((d) => d.name)
    .sort();
  assert.ok(diskMjs.includes('opfs-import.mjs'));

  const ownMap = parseOwnMap(readUtf8('lib/native-app.js'));
  const ownOpfs = ownMap.entries.find((e) => e.route === 'native-opfs-import.mjs');
  assert.deepEqual(ownOpfs, {
    route: 'native-opfs-import.mjs',
    target: 'native/opfs-import.mjs',
    mimeType: 'text/javascript',
  });

  const audit = await auditNativeModules({ root: REPO_ROOT, strict: true });
  assert.equal(audit.ok, true);
  assert.equal(audit.moduleCount, diskMjs.length);
  assert.equal(audit.passedCount, diskMjs.length);
  assert.equal(audit.failedCount, 0);
  assert.deepEqual(audit.orphanOwnRoutes, []);

  const opfsAudit = audit.modules.find((m) => m.file === 'opfs-import.mjs');
  assert.ok(opfsAudit, 'expected opfs-import.mjs in audit report');
  assert.equal(opfsAudit.registered, true);
  assert.equal(opfsAudit.route, 'native-opfs-import.mjs');
  assert.equal(opfsAudit.mimeType, 'text/javascript');
  assert.deepEqual(opfsAudit.nodeOnlyFindings, []);
  assert.deepEqual(opfsAudit.exports, ['attachArchiveCache', 'importArchives']);
  assert.equal(opfsAudit.bytes, statSync(join(REPO_ROOT, 'public/native/opfs-import.mjs')).size);

  const summary = summarizeRepo(REPO_ROOT);
  // Check non-mirror summary invariants; native/ C++ mirror parity is owned by
  // test/native-audio-mirror-parity.test.js and test/native-repo-summary.test.js.
  assert.equal(summary.docs.present, true);
  assert.equal(summary.docs.symlinkCount ?? 0, 0);
  assert.equal(summary.ownRoutes.present, true);
  assert.ok(summary.ownRoutes.count > 0);
  assert.equal(summary.counts.publicNativeModules, diskMjs.length);
  assert.equal(summary.counts.ownRoutes, ownMap.entries.length);
  assert.equal(summary.counts.brokenDocLinks, 0);
  assert.deepEqual(summary.ownRoutes.missingTargets, []);
  assert.ok(summary.publicNativeModules.files.includes('opfs-import.mjs'));
  assert.ok(summary.ownRoutes.routes.some((r) => r.route === 'native-opfs-import.mjs' && r.exists));
});

test('F5-749: module count, OWN table order, opfs-import exports, and fileSha256 contract match across docs', async () => {
  const diskMjs = readdirSync(join(REPO_ROOT, 'public/native'), { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.mjs'))
    .map((d) => d.name)
    .sort();
  const moduleCount = diskMjs.length;
  const ownMap = parseOwnMap(readUtf8('lib/native-app.js'));
  const ownCount = ownMap.entries.length;
  const expectedOwnRoutes = ownMap.entries.map((e) => `/native/${e.route}`).sort();

  // docs/ARCHITECTURE-64BIT.md
  const arch = readUtf8('docs/ARCHITECTURE-64BIT.md');
  assert.ok(arch.includes(`All **${moduleCount}** \`.mjs\` modules`));
  assert.ok(arch.includes(`(${ownCount} \`OWN\` entries`));
  assert.ok(arch.includes(`Audit all \`${moduleCount}\` \`public/native/*.mjs\` modules`));
  assert.ok(arch.includes('## Security isolation contract'), 'expected Security isolation contract anchor');
  const opfsSize = statSync(join(REPO_ROOT, 'public/native/opfs-import.mjs')).size.toLocaleString('en-US');
  const opfsArchRow = arch.split('\n').find((line) => line.includes('`public/native/opfs-import.mjs` |'));
  assert.ok(opfsArchRow, 'expected opfs-import.mjs row in docs/ARCHITECTURE-64BIT.md');
  assert.ok(opfsArchRow.includes(`${opfsSize} B`), `expected ${opfsSize} B in ${opfsArchRow}`);
  assert.ok(opfsArchRow.includes('| 2 |'), `expected 2 exports in ${opfsArchRow}`);

  // docs/TESTING-AND-BENCH.md
  const tb = readUtf8('docs/TESTING-AND-BENCH.md');
  assert.doesNotMatch(tb, /\b10-module\b/);
  const audit = tb.split('## Source tree checks')[1]?.split(/^#/m)[0];
  assert.ok(audit, 'expected browser module audit results');
  const result = audit.split('\n').find(line => line.includes('](NATIVE-MODULES.md)'));
  assert.ok(result, 'expected a link to the module inventory');
  assert.ok(result.includes('`public/native/`'));
  assert.match(result, new RegExp(`\\b${moduleCount} (?:browser )?modules\\b`));
  assert.ok(result.includes(`\`${moduleCount}/${moduleCount}\``));

  // docs/NATIVE-HTTP-API.md
  const httpDoc = readUtf8('docs/NATIVE-HTTP-API.md');
  const httpRoutes = extractOwnTableRoutes(httpDoc, '## Built-in assets (`OWN`)');
  assert.deepEqual(httpRoutes, expectedOwnRoutes, 'NATIVE-HTTP-API.md OWN table must match lib/native-app.js in sorted order');
  assert.match(httpDoc, /optional `sha256`.*`fileSha256`/);
  assert.match(httpDoc, /optional `fileSha256` 64 lowercase hex/);

  // docs/SECURITY-ISOLATION.md
  const secDoc = readUtf8('docs/SECURITY-ISOLATION.md');
  assert.ok(secDoc.includes(`The \`OWN\` map reserves ${ownCount} routes`));
  const secRoutes = extractOwnTableRoutes(secDoc, '### `OWN` built-in route map (`lib/native-app.js`)');
  assert.deepEqual(secRoutes, expectedOwnRoutes, 'SECURITY-ISOLATION.md OWN table must match lib/native-app.js in sorted order');
  assert.match(secDoc, /Manifest projection.*optional `sha256` from validated `fileSha256`/);

  // docs/NATIVE-MODULES.md: every module section lists exact structured export count
  const modsDoc = readUtf8('docs/NATIVE-MODULES.md');
  assert.ok(modsDoc.includes('[whole-file digests](ARCHITECTURE-64BIT.md#security-isolation-contract)'));
  assert.doesNotMatch(modsDoc, /ARCHITECTURE-64BIT\.md#route-map/);
  const sections = modsDoc.split(/^### `/m).slice(1);
  assert.equal(sections.length, moduleCount);
  for (const file of diskMjs) {
    const mod = await import(pathToFileURL(join(REPO_ROOT, 'public/native', file)).href);
    const exportsList = Object.keys(mod).sort();
    const sec = sections.find((s) => s.startsWith(`public/native/${file}\``));
    assert.ok(sec, `missing section for public/native/${file} in docs/NATIVE-MODULES.md`);
    assert.ok(sec.includes(`- **Exports (${exportsList.length}):**`),
      `expected "- **Exports (${exportsList.length}):**" in ${file} section of docs/NATIVE-MODULES.md`);
    for (const sym of exportsList) {
      assert.ok(sec.includes(`\`${sym}\``), `missing export ${sym} in ${file} section of docs/NATIVE-MODULES.md`);
    }
    assert.ok(sec.includes('- **Tests:**'), `expected "- **Tests:**" in ${file} section of docs/NATIVE-MODULES.md`);
  }
});
