import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateway } from '../server.js';
import { CFG_NAMES, MAX_RANGE, NATIVE_ARGS, STOCK_CFG_NAMES, createNativeApp } from '../lib/native-app.js';
import { historicalFiles } from '../lib/native-historical.js';
import { checkLaunch, sameLaunch } from '../public/native/boot.mjs';
import { filterStockConfig, mapStockRestore, stockLines } from '../public/native/stock.mjs';
import { collectDiagnostics } from '../tools/native-diag.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const sha = buf => createHash('sha256').update(buf).digest('hex');

function makeTemp(t, prefix = 'swg-f513-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function rawHttp({ port, method = 'GET', path = '/native/status.json', headers = [] }) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, method, path, setHost: false, headers },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function makeNativeFixture(t, { withPins = true } = {}) {
  const root = makeTemp(t);
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);

  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  const toc = Buffer.alloc(64, 0x41);
  writeFileSync(join(gameDir, 'sku0_client.toc'), toc);
  writeFileSync(join(gameDir, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n');
  writeFileSync(join(gameDir, 'custom.cfg'), '[ClientGraphics]\nscreenWidth=1280\n');
  writeFileSync(join(gameDir, 'unlisted.cfg'), '[ClientGraphics]\nscreenHeight=720\n');
  if (withPins) {
    writeFileSync(
      join(appDir, 'indices.json'),
      JSON.stringify([
        {
          name: 'sku0_client.toc',
          role: 'stock',
          priority: 0,
          bytes: toc.length,
          head: toc.length,
          sha256: sha(toc),
        },
      ]),
    );
  }
  return { root, appDir, gameDir, toc };
}

test('F5-513/1: /native/* JSON errors, outer guards, Allow, Content-Length, Content-Type, and nosniff agree', async t => {
  const f = makeNativeFixture(t, { withPins: false });
  const state = { ready: true, folder: f.gameDir, edition: 'historical' };
  const game = { status: async () => state, requireAssets: async () => ({ edition: state.edition }) };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir: f.appDir } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  const port = server.address().port;
  const host = `127.0.0.1:${port}`;
  const origin = `http://${host}`;

  const assertJsonContract = (res, expectedStatus, expectedError) => {
    assert.equal(res.status, expectedStatus);
    assert.equal(res.headers['content-type'], 'application/json');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['cross-origin-embedder-policy'], 'require-corp');
    assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(res.headers['cross-origin-resource-policy'], 'same-origin');
    assert.equal(res.headers['content-length'], String(res.body.length), `missing/wrong Content-Length on ${expectedStatus}`);
    assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: expectedError });
  };

  // Outer-guard 400 (duplicate Host) must carry explicit Content-Length and nosniff.
  const dupHost = await rawHttp({
    port,
    path: '/native/status.json',
    headers: ['Host', host, 'Host', host],
  });
  assertJsonContract(dupHost, 400, 'invalid');

  // Outer-guard 403 (bad Host) must carry explicit Content-Length and nosniff.
  const badHost = await rawHttp({
    port,
    path: '/native/status.json',
    headers: ['Host', 'evil.example:80'],
  });
  assertJsonContract(badHost, 403, 'origin');

  // 405 on non-GET with Allow: GET.
  const badMethod = await rawHttp({
    port,
    method: 'POST',
    path: '/native/status.json',
    headers: ['Host', host, 'Origin', origin, 'Sec-Fetch-Site', 'same-origin'],
  });
  assertJsonContract(badMethod, 405, 'method');
  assert.equal(badMethod.headers.allow, 'GET');

  // 404 JSON on unknown route.
  const missing = await rawHttp({
    port,
    path: '/native/does-not-exist.txt',
    headers: ['Host', host],
  });
  assertJsonContract(missing, 404, 'missing');

  // 503 JSON when indices.json is absent.
  const noCat = await rawHttp({
    port,
    path: '/native/archive/manifest',
    headers: ['Host', host, 'X-SWG-Archive', 'range-v1'],
  });
  assertJsonContract(noCat, 503, 'noCatalog');

  // 403 binary when X-SWG-Archive is missing.
  const noArchHdr = await rawHttp({
    port,
    path: '/native/archive/manifest',
    headers: ['Host', host],
  });
  assert.equal(noArchHdr.status, 403);
  assert.equal(noArchHdr.headers['content-type'], 'application/octet-stream');
  assert.equal(noArchHdr.headers['x-content-type-options'], 'nosniff');
  assert.equal(noArchHdr.headers['content-length'], '0');
  assert.equal(noArchHdr.body.length, 0);

  // 200 status.json + udp-stats.json pass native-diag strict validation.
  const diag = await collectDiagnostics(origin);
  assert.equal(diag.ok, true);
  assert.equal(diag.status.httpStatus, 200);
  assert.equal(diag.udpStats.httpStatus, 200);
});

test('F5-513/2: createNativeApp validates entry identically to boot.mjs checkLaunch', async t => {
  const f = makeNativeFixture(t, { withPins: true });
  writeFileSync(join(f.appDir, 'a..b.mjs'), 'export default function(){}\n');
  const game = { status: async () => ({ ready: true, folder: f.gameDir, edition: 'historical' }) };

  for (const badEntry of ['SwgClient.wasm', 'a..b.mjs', '', null, 42, '../SwgClient.mjs']) {
    assert.throws(
      () => createNativeApp({ appDir: f.appDir, game, entry: badEntry }),
      /Invalid native entry module/,
      `expected createNativeApp to reject entry=${JSON.stringify(badEntry)}`,
    );
  }

  // Valid launch metadata passes boot.mjs checkLaunch() and sameLaunch() cleanly.
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir: f.appDir } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  const port = server.address().port;
  const r = await fetch(`http://127.0.0.1:${port}/native/config.json`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-length'), String((await r.clone().arrayBuffer()).byteLength));
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  const cfg = await r.json();
  assert.doesNotThrow(() => checkLaunch(cfg));
  assert.equal(sameLaunch(cfg, { ...cfg }), true);
  assert.equal(sameLaunch(cfg, { ...cfg, bootId: '0'.repeat(32) }), false);
  assert.equal(sameLaunch(cfg, { ...cfg, memory64: true }), false);
  assert.deepEqual(CFG_NAMES, [...STOCK_CFG_NAMES, 'custom.cfg']);
  assert.deepEqual(NATIVE_ARGS, ['--']);
  assert.equal(MAX_RANGE, 524288);
});

test('F5-513/3: stock.mjs and native-historical.js close BOM/NUL/slash-header/unclosed-section edge cases', () => {
  // Raw UTF-8 BOM (Latin-1 decoded) and UTF-16 BOM inside section headers must not bypass filters.
  assert.equal(filterStockConfig('client.cfg', '[\xef\xbb\xbfNextGen]\nfoo=1\n'), '');
  assert.equal(filterStockConfig('client.cfg', '[\ufeffNextGen]\nfoo=1\n'), '');
  assert.equal(filterStockConfig('client.cfg', '[ClientGraphics\xef\xbb\xbf]\nsquarePixelWorldCamera=1\nkeep=2\n'), '[ClientGraphics\xef\xbb\xbf]\nkeep=2\n');

  // Slash-prefixed headers with UTF-16 or Latin-1 BOM must switch/reset section consistently.
  assert.equal(filterStockConfig('client.cfg', '//\xef\xbb\xbf[NextGen]\nfoo=1\n'), '');
  assert.equal(filterStockConfig('client.cfg', '//\ufeff[NextGen]\nfoo=1\n'), '');
  assert.equal(filterStockConfig('client.cfg', '[ClientGraphics]\n//\xef\xbb\xbf[unclosed\nfoo=1\n'), '[ClientGraphics]\n');
  assert.equal(filterStockConfig('client.cfg', '[ClientGraphics]\n//\ufeff[unclosed\nfoo=1\n'), '[ClientGraphics]\n');

  // Unclosed and NUL-corrupted headers must invalidate the prior section.
  assert.equal(
    filterStockConfig('client.cfg', '[ClientGraphics]\n[unclosed\nscreenWidth=800\n[ClientUserInterface]\nuiScalingFactor=1\n'),
    '[ClientGraphics]\n[ClientUserInterface]\nuiScalingFactor=1\n',
  );
  assert.equal(filterStockConfig('client.cfg', '[ClientGraphics\0]\nscreenWidth=800\n'), '');
  assert.equal(filterStockConfig('client.cfg', '[ClientGraphics\0\nscreenWidth=800\n'), '');

  // mapStockRestore preserves unchanged Latin-1 bytes 0x80..0x9F and filters restored BOM headers.
  const unchanged = new Uint8Array([0x5b, 0x43, 0x6c, 0x69, 0x65, 0x6e, 0x74, 0x5d, 0x0a, 0x61, 0x3d, 0x81, 0x9f, 0x0a]);
  assert.strictEqual(mapStockRestore('user.cfg', unchanged), unchanged);

  const bomHeader = Buffer.from('[\xef\xbb\xbfNextGen]\nfoo=1\n', 'latin1');
  assert.equal(mapStockRestore('sub/../CLIENT.CFG', bomHeader).length, 0);

  // historicalFiles() applies the exact same BOM-hardened filter.
  const out = historicalFiles(new Map([
    ['client.cfg', Buffer.from('[\xef\xbb\xbfNextGen]\nfoo=1\n//\xef\xbb\xbf[ThirdParty]\nbar=2\n', 'latin1')],
  ]));
  assert.equal(out.get('client.cfg').length, 0);

  assert.deepEqual(stockLines('\xef\xbb\xbf[ClientGraphics]\n\t\ufeff\xef\xbb\xbfscreenWidth=800\n'), [
    '[ClientGraphics]',
    'screenWidth=800',
  ]);
});

test('F5-513/5: docs/ARCHITECTURE-64BIT.md and docs/NATIVE-HTTP-API.md match actual sizes and contracts', () => {
  const arch = readFileSync(join(repoRoot, 'docs/ARCHITECTURE-64BIT.md'), 'utf8');
  const httpDoc = readFileSync(join(repoRoot, 'docs/NATIVE-HTTP-API.md'), 'utf8');

  // Every public/native/*.mjs size in docs/ARCHITECTURE-64BIT.md matches the file on disk.
  const rowRe = /^\|\s*`(public\/native\/[^`]+\.mjs)`\s*\|\s*`\/native\/native-[^`]+\.mjs`\s*\|\s*([0-9,]+)\s*B\s*\|/gm;
  const checked = [];
  for (let m; (m = rowRe.exec(arch)) !== null; ) {
    const rel = m[1];
    const docBytes = Number(m[2].replaceAll(',', ''));
    const actualBytes = readFileSync(join(repoRoot, rel)).byteLength;
    assert.equal(docBytes, actualBytes, `${rel}: doc=${docBytes} actual=${actualBytes}`);
    checked.push(rel);
  }
  const shipped = readdirSync(join(repoRoot, 'public/native'))
    .filter(name => name.endsWith('.mjs')).map(name => 'public/native/' + name);
  assert.ok(shipped.includes('public/native/opfs-import.mjs'));
  assert.deepEqual(checked.sort(), shipped.sort());

  // /native/archive/<id> row documents 403 as well as 206/416/409/404.
  const archiveRow = arch.split('\n').find(l => l.startsWith('| `/native/archive/<id>` |'));
  assert.ok(archiveRow, 'missing /native/archive/<id> row');
  for (const code of ['206', '403', '416', '409', '404']) {
    assert.ok(archiveRow.includes(`\`${code}\``), `missing status ${code} in archive/<id> row`);
  }

  // config.json fingerprint formula matches lib/native-app.js (uses wasmStamp, not memory64).
  assert.ok(httpDoc.includes('[profileNamespace, args, wasmStamp,'));
});
