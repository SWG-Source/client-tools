import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as stockMod from '../public/native/stock.mjs';
import { filterStockConfig, mapStockRestore, stockLines } from '../public/native/stock.mjs';
import { historicalFiles } from '../lib/native-historical.js';
import { createNativeApp } from '../lib/native-app.js';
import { activityGraphic } from '../tools/activity-graphic.mjs';
import { parseChanges, summarize } from '../tools/flywheel-activity.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const toLatin1Bytes = s => Uint8Array.from(s, ch => ch.charCodeAt(0) & 0xff);
const fromLatin1Bytes = b => {
  let out = '';
  for (let i = 0; i < b.length; i++) out += String.fromCharCode(b[i]);
  return out;
};

function makeActivityReport() {
  const raw = '\x00' + 'a'.repeat(40) + '\x001797810218\x00\n10\t2\tsrc/app.js\x00';
  return { base: '0'.repeat(40), tip: '1'.repeat(40), ...summarize(parseChanges(raw)) };
}

test('F5-528 STOCK-1: hasUnsafePathValue blocks raw UTF-8 BOM and UTF-16 BOM path bypasses', () => {
  const blocked = [
    '[ClientGame]\npath="\xef\xbb\xbf../secret"\nkeep=1\n',
    '[ClientGame]\npath="  \xef\xbb\xbf  /etc/passwd"\nkeep=1\n',
    '[ClientGame]\npath="\xef\xbb\xbfC:\\secret"\nkeep=1\n',
    '[ClientGame]\npath=\xef\xbb\xbf../secret\nkeep=1\n',
    '[ClientGame]\npath=\xef\xbb\xbfC:\\secret\nkeep=1\n',
    '[ClientGame]\npath= \xef\xbb\xbf/etc/passwd\nkeep=1\n',
    '[ClientGame]\npath="foo/\xef\xbb\xbf../secret"\nkeep=1\n',
    '[ClientGame]\npath="C\xef\xbb\xbf:\\secret"\nkeep=1\n',
    '[ClientGame]\npath="\xef\xbb\xbf\xef\xbb\xbf../secret"\nkeep=1\n',
    '[ClientGame]\npath=a // \xef\xbb\xbf../secret\nkeep=1\n',
    '[ClientGame]\r\npath="\xef\xbb\xbf\\\\server\\share"\r\nkeep=1\r\n',
  ];
  for (const input of blocked) {
    assert.equal(filterStockConfig('user.cfg', input), '[ClientGame]\nkeep=1\n', JSON.stringify(input));
    const restored = mapStockRestore('user.cfg', toLatin1Bytes(input));
    assert.equal(fromLatin1Bytes(restored), '[ClientGame]\nkeep=1\n', 'mapStockRestore: ' + JSON.stringify(input));
    const hist = historicalFiles(new Map([['user.cfg', Buffer.from(input, 'latin1')]]), []);
    assert.equal(hist.get('user.cfg').toString('latin1'), '[ClientGame]\nkeep=1\n', 'historicalFiles: ' + JSON.stringify(input));
  }

  // UTF-16 BOM (\ufeff) cannot be represented in Latin-1 bytes, so test directly via filterStockConfig.
  for (const input of [
    '[ClientGame]\npath="\ufeff\xef\xbb\xbf../secret"\nkeep=1\n',
    '[ClientGame]\npath="\ufeff../secret"\nkeep=1\n',
    '[ClientGame]\npath="foo/\ufeff../secret"\nkeep=1\n',
  ]) {
    assert.equal(filterStockConfig('user.cfg', input), '[ClientGame]\nkeep=1\n', JSON.stringify(input));
  }

  // Safe relative paths (including CRLF/CR/LF and unchanged Latin-1) remain intact.
  const safe = '[ClientGame]\r\npath="relative/sample.dds"\rkeep=1\n';
  assert.equal(filterStockConfig('user.cfg', safe), safe);
  const safeBytes = toLatin1Bytes(safe);
  assert.equal(mapStockRestore('user.cfg', safeBytes), safeBytes);
});

test('F5-528 STOCK-2: exports, arity, no /g or /y regexes, BOM/NUL/CRLF and prototype-pollution resistance', () => {
  assert.deepEqual(Object.keys(stockMod).sort(), ['filterStockConfig', 'mapStockRestore', 'stockLines']);
  assert.equal(stockLines.length, 1);
  assert.equal(filterStockConfig.length, 3);
  assert.equal(mapStockRestore.length, 2);

  const src = readFileSync(join(ROOT, 'public', 'native', 'stock.mjs'), 'utf8');
  assert.doesNotMatch(src, /\/(?:\\.|[^/\\\r\n])+\/[a-z]*[gy][a-z]*/, 'stock.mjs must not use stateful /g or /y regexes');

  const lines = stockLines('\xef\xbb\xbf\ufeff  [ClientGame]\r\n\xef\xbb\xbf// note\rfoo=1\n# hash\r\n; semi\nbar=2');
  assert.deepEqual(lines, ['[ClientGame]', 'foo=1', 'bar=2']);

  assert.equal(filterStockConfig('user.cfg', '[ClientGame]\nfoo=1\0bar\nkeep=2\n'), '[ClientGame]\nkeep=2\n');

  const protoInput = '[__proto__]\nconstructor=1\nprototype=2\ntoString=3\nhasOwnProperty=4\n';
  assert.equal(filterStockConfig('user.cfg', protoInput), '');
  const inGame = protoInput.replace('__proto__', 'ClientGame');
  assert.equal(filterStockConfig('user.cfg', inGame), inGame);
  assert.equal(({}).constructor, Object);
  assert.equal(Object.prototype.polluted, undefined);
});

test('F5-528 OWN-1: lib/native-app.js OWN map registers native-stock.mjs uniquely and prevents app-dir shadowing', async t => {
  const nativeAppSrc = readFileSync(join(ROOT, 'lib', 'native-app.js'), 'utf8');
  const serverSrc = readFileSync(join(ROOT, 'server.js'), 'utf8');
  const bootSrc = readFileSync(join(ROOT, 'public', 'native', 'boot.mjs'), 'utf8');

  assert.doesNotMatch(serverSrc, /\bconst\s+OWN\s*=/);
  assert.doesNotMatch(serverSrc, /native-stock\.mjs/);
  assert.match(bootSrc, /native-stock\.mjs/);

  const match = /const\s+OWN\s*=\s*new\s+Map\s*\(\s*\[([\s\S]*?)\]\s*\)\s*;/.exec(nativeAppSrc);
  assert.ok(match, 'OWN map must exist in lib/native-app.js');
  const entries = [...match[1].matchAll(/\[\s*'([^']+)'\s*,\s*\[\s*'([^']+)'\s*,\s*'([^']+)'\s*\]\s*\]/g)]
    .map(m => ({ route: m[1], target: m[2], mime: m[3] }));

  assert.equal(new Set(entries.map(e => e.route)).size, entries.length, 'OWN routes must be unique');
  assert.equal(new Set(entries.map(e => e.target)).size, entries.length, 'OWN targets must be unique');
  const stockEntry = entries.find(e => e.route === 'native-stock.mjs');
  assert.deepEqual(stockEntry, { route: 'native-stock.mjs', target: 'native/stock.mjs', mime: 'text/javascript' });
  for (const e of entries) {
    assert.ok(existsSync(join(ROOT, 'public', e.target)), `Missing OWN target public/${e.target}`);
  }

  // Runtime anti-shadowing check: a file named native-stock.mjs in SWG_NATIVE_APP must never be served.
  const tmp = mkdtempSync(join(tmpdir(), 'f5-528-own-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const appDir = join(tmp, 'app');
  const gameDir = join(tmp, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default () => ({});\n');
  writeFileSync(join(appDir, 'native-stock.mjs'), 'export const shadowed = true;\n');

  const route = createNativeApp({
    appDir,
    game: { status: async () => ({ ready: false, edition: null, folder: gameDir }) },
  });
  const server = createServer(async (req, res) => {
    if (!await route(req, res)) res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));

  const port = server.address().port;
  const res = await fetch(`http://127.0.0.1:${port}/native/native-stock.mjs`);
  assert.equal(res.status, 200);
  const body = await res.text();
  const expected = readFileSync(join(ROOT, 'public', 'native', 'stock.mjs'), 'utf8');
  assert.equal(body, expected);
  assert.doesNotMatch(body, /shadowed/);
});

test('F5-528 ACTIVITY-1: activityGraphic rejects sparse/holey bins arrays cleanly', () => {
  const report = makeActivityReport();
  const allHoles = new Array(5);
  assert.throws(() => activityGraphic({ ...report, bins: allHoles }), /^Error: Invalid activity bins\.$/);

  const partialHoles = [report.bins[0], , report.bins[0]];
  assert.throws(() => activityGraphic({ ...report, bins: partialHoles }), /^Error: Invalid activity bins\.$/);

  // Valid dense report still renders escaped SVG cleanly.
  const svg = activityGraphic(report);
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('Code &amp; other'));
});

