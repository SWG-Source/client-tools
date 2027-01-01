import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createServer, request } from 'node:http';
import { registerHooks } from 'node:module';
import {
  cpSync,
  appendFileSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { buildCatalog, MAX_RANGE, parsePins, parseRange } from '../lib/native-app.js';

const sha = buf => createHash('sha256').update(buf).digest('hex');

function pattern(length, seed) {
  const buf = Buffer.allocUnsafe(length);
  let x = (seed >>> 0) || 1;
  for (let i = 0; i < length; i++) {
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    buf[i] = (x + i * 29) & 0xff;
  }
  return buf;
}

function makeTre(length, seed) {
  const tre = pattern(length, seed);
  tre.writeUInt32LE(4096, 12);
  tre.writeUInt32LE(200, 20);
  tre.writeUInt32LE(56, 28);
  return tre;
}

// The header of an archive table with one member, over the first bytes of made-up data.
function tableHeader(buf, member) {
  buf.fill(0, 0, 36);
  buf.write(' COT1000', 0, 'latin1');
  buf.writeUInt32LE(1, 28);
  buf.writeUInt32LE(member.length + 1, 32);
  buf.write(member + '\0', 36, 'latin1');
  return buf;
}

function makeFixture(t, { withLoose = false, withSource = false, missingOptionalRoles = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-archive-edge-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  const game = join(root, 'game');
  mkdirSync(app);
  mkdirSync(game);

  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(app, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));

  const toc = tableHeader(pattern(4096, 0x1a2b3c4d), 'data_00.tre');
  const tre = makeTre(MAX_RANGE + 4096, 0x51a7c3d9);
  const src = pattern(8192, 0x7f4a7c15);
  const extra = pattern(MAX_RANGE + 17, 0x9e3779b9);
  for (const data of [tre, src, extra]) {
    data.fill(0, 0, 36);
    data.write('EERT5000', 0, 'latin1');
    data.writeUInt32LE(4096, 12);
    data.writeUInt32LE(200, 20);
    data.writeUInt32LE(56, 28);
  }

  writeFileSync(join(game, 'sku0_client.toc'), toc);
  writeFileSync(join(game, 'data_00.tre'), tre);
  if (withSource && !missingOptionalRoles) writeFileSync(join(game, 'swgsource_2.0.tre'), src);
  if (!missingOptionalRoles) writeFileSync(join(game, 'swgsource_3.0.tre'), extra);
  writeFileSync(join(game, 'client.cfg'), '[SharedFile]\nmaxSearchPriority=99\nsearchTOC_00_0=sku0_client.toc\nsearchTree_00_1=swgsource_2.0.tre\nsearchTree_00_99=swgsource_3.0.tre\n');
  writeFileSync(join(game, 'custom.cfg'), '[Client]\nmaxFps=60\n');

  const pins = [
    { name: 'data_00.tre', role: 'stock', priority: null, bytes: tre.length, head: 36, sha256: sha(tre.subarray(0, 36)), indexHash: sha(tre.subarray(4096, 4096 + 256)) },
    { name: 'swgsource_3.0.tre', role: 'source', priority: 99, bytes: extra.length, head: 36, sha256: sha(extra.subarray(0, 36)) },
    ...(withSource
      ? [{ name: 'swgsource_2.0.tre', role: 'source', priority: 1, bytes: src.length, head: 36, sha256: sha(src.subarray(0, 36)) }]
      : []),
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha(toc) },
  ];
  writeFileSync(join(app, 'indices.json'), JSON.stringify(pins));

  const looseData = new Map();
  if (withLoose) {
    const specs = [
      ['defaultLights.iff', 24, 0x85a308d3],
      ['ui/ui_edge_panel.ui', 512, 0x03707344],
    ];
    for (const [name, bytes, seed] of specs) {
      if (name.includes('/')) mkdirSync(join(game, ...name.split('/').slice(0, -1)), { recursive: true });
      const data = pattern(bytes, seed);
      writeFileSync(join(game, name), data);
      looseData.set(name, data);
    }
  }

  return { root, app, game, toc, tre, src, extra, pins, looseData };
}

async function start(t, { appDir, folder, edition = 'historical', ready = true, createApp = null }) {
  const state = { ready, folder, edition };
  const game = { requireAssets: async () => ({ edition: state.edition }), status: async () => state };
  const server = createApp
    ? (() => {
        const route = createApp({ appDir, game });
        t.after(() => route.close());   // it keeps archives open for the next read
        return createServer(async (req, res) => {
          if (!await route(req, res)) {
            res.writeHead(404);
            res.end();
          }
        });
      })()
    : gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir, followGame: edition === 'source' } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const archive = (id, headers = {}) =>
    fetch(origin + '/native/archive/' + id, { headers: { 'X-SWG-Archive': 'range-v1', ...headers } });
  return { state, port, origin, archive };
}

// Raw HTTP avoids fetch() normalizing or rejecting unusual header whitespace/values.
function rawGet(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method: 'GET', headers: { Host: `127.0.0.1:${port}`, ...headers } },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function assertIsolationHeaders(headers, port, label) {
  const get = name => (headers instanceof Headers ? headers.get(name) : headers[name.toLowerCase()]);
  assert.equal(get('cross-origin-opener-policy'), 'same-origin', `${label}: COOP`);
  assert.equal(get('cross-origin-embedder-policy'), 'require-corp', `${label}: COEP`);
  assert.equal(get('cross-origin-resource-policy'), 'same-origin', `${label}: CORP`);
  assert.equal(get('x-content-type-options'), 'nosniff', `${label}: nosniff`);
  assert.equal(get('referrer-policy'), 'no-referrer', `${label}: referrer-policy`);
  assert.equal(get('cache-control'), 'private, no-store', `${label}: cache-control`);
  const csp = get('content-security-policy');
  assert.match(csp, new RegExp(`connect-src 'self' ws://127\\.0\\.0\\.1:${port} wss://127\\.0\\.0\\.1:${port}`), `${label}: CSP`);
}

function assert416(res, body, totalLength, label) {
  const status = res.status ?? res.statusCode;
  const get = name => (res.headers instanceof Headers ? res.headers.get(name) : res.headers[name.toLowerCase()]);
  assert.equal(status, 416, `${label}: status`);
  assert.equal(get('content-type'), 'application/octet-stream', `${label}: content-type`);
  assert.equal(get('content-range'), `bytes */${totalLength}`, `${label}: content-range`);
  assert.equal(get('content-length'), '0', `${label}: content-length`);
  assert.equal(body.length, 0, `${label}: empty body`);
}

function assert206(res, body, full, a, b, label) {
  const status = res.status ?? res.statusCode;
  const get = name => (res.headers instanceof Headers ? res.headers.get(name) : res.headers[name.toLowerCase()]);
  const slice = full.subarray(a, b + 1);
  assert.equal(status, 206, `${label}: status`);
  assert.equal(get('content-type'), 'application/octet-stream', `${label}: content-type`);
  assert.equal(get('accept-ranges'), 'bytes', `${label}: accept-ranges`);
  assert.equal(get('content-range'), `bytes ${a}-${b}/${full.length}`, `${label}: content-range`);
  assert.equal(get('content-length'), String(slice.length), `${label}: content-length`);
  assert.equal(body.length, slice.length, `${label}: body length`);
  assert.equal(sha(body), sha(slice), `${label}: sha256`);
}

test('Range edge matrix: MAX_RANGE boundary, no EOF clamp, inverted, multi, suffix, open-ended, units, whitespace, and leading zeros', async t => {
  assert.equal(MAX_RANGE, 524288);
  const f = makeFixture(t);
  const { port, archive } = await start(t, { appDir: f.app, folder: f.game, edition: 'historical' });
  const manifest = await (await archive('manifest')).json();
  const treId = manifest.files.find(x => x.name === 'data_00.tre').id;
  const size = f.tre.length;

  // Exact MAX_RANGE (524288 B) boundary from offset 0 and offset 1.
  const maxOk0 = await rawGet(port, `/native/archive/${treId}`, { 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-524287' });
  assert206(maxOk0, maxOk0.body, f.tre, 0, 524287, 'bytes=0-524287');
  assertIsolationHeaders(maxOk0.headers, port, 'bytes=0-524287');

  const maxFail0 = await rawGet(port, `/native/archive/${treId}`, { 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-524288' });
  assert416(maxFail0, maxFail0.body, size, 'bytes=0-524288');

  const maxOk1 = await rawGet(port, `/native/archive/${treId}`, { 'X-SWG-Archive': 'range-v1', Range: 'bytes=1-524288' });
  assert206(maxOk1, maxOk1.body, f.tre, 1, 524288, 'bytes=1-524288');

  const maxFail1 = await rawGet(port, `/native/archive/${treId}`, { 'X-SWG-Archive': 'range-v1', Range: 'bytes=1-524289' });
  assert416(maxFail1, maxFail1.body, size, 'bytes=1-524289');

  // Strict 416 cases: no EOF clamp (unlike cfg parseRange), inverted, multi-range, suffix,
  // open-ended, missing/empty, wrong unit, signs/floats/hex, interior whitespace, >10 digits.
  const rejected = [
    ['eof-clamp-straddle', `bytes=${size - 10}-${size + 99}`],
    ['eof-clamp-plus-1', `bytes=${size - 1}-${size}`],
    ['eof-clamp-full-plus-1', `bytes=0-${size}`],
    ['inverted-small', 'bytes=10-5'],
    ['inverted-1-0', 'bytes=1-0'],
    ['inverted-max', 'bytes=524287-0'],
    ['inverted-tail', `bytes=${size - 1}-${size - 2}`],
    ['inverted-leading-zero', 'bytes=0000000005-0000000002'],
    ['multi-range-tight', 'bytes=0-1,2-3'],
    ['multi-range-spaced', 'bytes=0-0, 1-1'],
    ['multi-range-disjoint', 'bytes=0-10,20-30'],
    ['suffix-10', 'bytes=-10'],
    ['suffix-1', 'bytes=-1'],
    ['suffix-0', 'bytes=-0'],
    ['open-ended-0', 'bytes=0-'],
    ['open-ended-10', 'bytes=10-'],
    ['open-ended-last', `bytes=${size - 1}-`],
    ['bare-dash', 'bytes=-'],
    ['empty-range', ''],
    ['wrong-unit-chars', 'chars=0-1'],
    ['uppercase-unit-BYTES', 'BYTES=0-1'],
    ['mixed-case-unit-Bytes', 'Bytes=0-1'],
    ['trailing-param', 'bytes=0-1;x=1'],
    ['plus-sign', 'bytes=+0-1'],
    ['negative-start', 'bytes=-0-1'],
    ['float-bounds', 'bytes=0.0-1.0'],
    ['hex-bounds', 'bytes=0x0-0x1'],
    ['alpha-bounds', 'bytes=abc-def'],
    ['space-after-eq', 'bytes= 0-1'],
    ['space-before-dash', 'bytes=0 -1'],
    ['space-after-dash', 'bytes=0- 1'],
    ['tab-after-eq', 'bytes=\t0-1'],
    ['11-digit-start', 'bytes=00000000000-00000000001'],
    ['11-digit-end', 'bytes=0-00000000001'],
  ];

  for (const [label, rangeValue] of rejected) {
    const res = await rawGet(port, `/native/archive/${treId}`, { 'X-SWG-Archive': 'range-v1', Range: rangeValue });
    assert416(res, res.body, size, label);
    assertIsolationHeaders(res.headers, port, label);
  }

  // Omitted Range header also yields 416 on archive reads.
  const omitted = await rawGet(port, `/native/archive/${treId}`, { 'X-SWG-Archive': 'range-v1' });
  assert416(omitted, omitted.body, size, 'omitted Range');

  // Contrast with cfg helper parseRange: parseRange clamps EOF and accepts open/suffix ranges.
  assert.deepEqual(parseRange(`bytes=${size - 10}-${size + 99}`, size), { start: size - 10, end: size - 1, partial: true });
  assert.deepEqual(parseRange('bytes=-10', size), { start: size - 10, end: size - 1, partial: true });
  assert.deepEqual(parseRange('bytes=0-', size), { start: 0, end: size - 1, partial: true });

  // Leading-zero anomalies within \d{1,10} are accepted and canonicalized in Content-Range.
  const acceptedLeadingZeros = [
    ['bytes=00-01', 0, 1],
    ['bytes=0000000000-0000000001', 0, 1],
    ['bytes=0-0000000001', 0, 1],
    ['bytes=0000000010-0000000025', 10, 25],
  ];
  for (const [rangeValue, a, b] of acceptedLeadingZeros) {
    const res = await rawGet(port, `/native/archive/${treId}`, { 'X-SWG-Archive': 'range-v1', Range: rangeValue });
    assert206(res, res.body, f.tre, a, b, rangeValue);
  }

  // HTTP/1.1 OWS (leading/trailing spaces) are trimmed by Node's HTTP parser before nativeRoute.
  const trailingOws = await rawGet(port, `/native/archive/${treId}`, { 'X-SWG-Archive': 'range-v1', Range: ' bytes=0-1 ' });
  assert206(trailingOws, trailingOws.body, f.tre, 0, 1, 'HTTP OWS trimmed Range');

  // Manifest rejects any non-empty Range header with 416 (application/octet-stream, no Content-Range).
  for (const badManifestRange of ['bytes=0-0', 'bytes=0-524287', 'invalid']) {
    const res = await rawGet(port, '/native/archive/manifest', { 'X-SWG-Archive': 'range-v1', Range: badManifestRange });
    assert.equal(res.status, 416, `manifest Range=${badManifestRange}: status`);
    assert.equal(res.headers['content-type'], 'application/octet-stream');
    assert.equal(res.headers['content-range'], undefined, `manifest Range=${badManifestRange}: no content-range`);
    assert.equal(res.headers['content-length'], '0');
    assert.equal(res.body.length, 0);
  }

  // Empty Range header ('') is rejected with 416 on /native/archive/manifest (matches /native/cfg/*).
  const emptyManifestRange = await rawGet(port, '/native/archive/manifest', { 'X-SWG-Archive': 'range-v1', Range: '' });
  assert.equal(emptyManifestRange.status, 416, 'manifest empty Range header');
  assert.equal(emptyManifestRange.headers['content-type'], 'application/octet-stream');
});

test('X-SWG-Archive header gate enforces exact range-v1 value on manifest and archive routes', async t => {
  const f = makeFixture(t);
  const { port, archive } = await start(t, { appDir: f.app, folder: f.game, edition: 'historical' });
  const manifest = await (await archive('manifest')).json();
  const treId = manifest.files.find(x => x.name === 'data_00.tre').id;

  const badHeaders = [
    ['missing', {}],
    ['empty', { 'X-SWG-Archive': '' }],
    ['range-v0', { 'X-SWG-Archive': 'range-v0' }],
    ['range-v2', { 'X-SWG-Archive': 'range-v2' }],
    ['uppercase-RANGE-V1', { 'X-SWG-Archive': 'RANGE-V1' }],
    ['mixed-Range-V1', { 'X-SWG-Archive': 'Range-V1' }],
    ['duplicate-comma', { 'X-SWG-Archive': 'range-v1, range-v1' }],
    ['extra-param', { 'X-SWG-Archive': 'range-v1;extra=1' }],
    ['numeric-1', { 'X-SWG-Archive': '1' }],
    ['literal-true', { 'X-SWG-Archive': 'true' }],
  ];

  for (const [label, extra] of badHeaders) {
    for (const [routeLabel, path, reqHeaders] of [
      ['manifest', '/native/archive/manifest', extra],
      ['archive', `/native/archive/${treId}`, { Range: 'bytes=0-15', ...extra }],
      ['unknown-id-gate-first', `/native/archive/${'0'.repeat(32)}`, { Range: 'bytes=0-15', ...extra }],
    ]) {
      const res = await rawGet(port, path, reqHeaders);
      assert.equal(res.status, 403, `${routeLabel} ${label}: status`);
      assert.equal(res.headers['content-type'], 'application/octet-stream', `${routeLabel} ${label}: content-type`);
      assert.equal(res.headers['content-length'], '0', `${routeLabel} ${label}: content-length`);
      assert.equal(res.body.length, 0, `${routeLabel} ${label}: empty body`);
      assertIsolationHeaders(res.headers, port, `${routeLabel} ${label}`);
    }
  }

  // HTTP header names are case-insensitive; exact lowercase value range-v1 succeeds.
  const lowerManifest = await rawGet(port, '/native/archive/manifest', { 'x-swg-archive': 'range-v1' });
  assert.equal(lowerManifest.status, 200);
  const mixedArchive = await rawGet(port, `/native/archive/${treId}`, { 'X-Swg-Archive': 'range-v1', Range: 'bytes=0-15' });
  assert206(mixedArchive, mixedArchive.body, f.tre, 0, 15, 'case-insensitive header name');
});

test('opaque random IDs are unique, non-predictable, path-free, and reject malformed lookups', async t => {
  const f = makeFixture(t, { withLoose: true, withSource: true });
  const a = await start(t, { appDir: f.app, folder: f.game, edition: 'source' });
  const b = await start(t, { appDir: f.app, folder: f.game, edition: 'source' });

  const manifestResA = await a.archive('manifest');
  const manifestTextA = await manifestResA.text();
  const manifestA = JSON.parse(manifestTextA);
  const manifestB = await (await b.archive('manifest')).json();

  // Manifest JSON never leaks local filesystem paths.
  for (const secretPath of [f.root, f.app, f.game]) {
    assert.ok(!manifestTextA.includes(secretPath), `manifest must not leak ${secretPath}`);
  }

  const allA = [...manifestA.files, ...manifestA.playerFiles];
  const allB = [...manifestB.files, ...manifestB.playerFiles];
  for (const manifest of [manifestA, manifestB]) {
    assert.deepEqual(manifest.files.map(row => row.name), ['sku0_client.toc', 'data_00.tre', 'swgsource_2.0.tre', 'swgsource_3.0.tre']);
    assert.deepEqual(manifest.playerFiles.map(row => [row.name, row.bytes]), [
      ['defaultLights.iff', 24], ['ui/ui_edge_panel.ui', 512],
    ]);
  }
  assert.equal(allA.length, 6);

  const idsA = allA.map(r => r.id);
  const idsB = allB.map(r => r.id);
  assert.equal(new Set(idsA).size, idsA.length, 'all IDs within manifest A are unique');
  assert.equal(new Set(idsB).size, idsB.length, 'all IDs within manifest B are unique');

  // IDs are freshly randomized per instance (no deterministic content/name derivation).
  for (const id of idsA) {
    assert.match(id, /^[0-9a-f]{32}$/, 'opaque 32-char lowercase hex ID');
    assert.ok(!idsB.includes(id), 'ID must not repeat across independent catalog builds');
  }

  // Non-predictability: no filename stem, extension, or pin digest substring appears in any ID.
  for (const row of allA) {
    const tokens = row.name.toLowerCase().split(/[/.\\_-]+/).filter(tok => tok.length >= 4);
    for (const tok of tokens) {
      assert.ok(!row.id.includes(tok), `ID ${row.id} leaks token ${tok} from ${row.name}`);
    }
    const pin = f.pins.find(p => p.name === row.name);
    if (pin) {
      assert.ok(!row.id.includes(pin.sha256.slice(0, 8)), `ID leaks sha256 prefix for ${row.name}`);
    }
  }

  // Malformed IDs return 404 (application/octet-stream, empty body).
  const validId = manifestA.files[0].id;
  const badIds = [
    validId.toUpperCase(),
    validId.slice(0, 31),
    validId + '0',
    'g' + validId.slice(1),
    validId + '/',
    'manifest/extra',
    '../manifest',
    '%2e%2e/manifest',
    'sku0_client.toc',
    ...f.looseData.keys(),
  ];
  for (const badId of badIds) {
    const res = await rawGet(a.port, `/native/archive/${badId}`, { 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-0' });
    assert.equal(res.status, 404, `bad id ${badId}: status`);
    assert.equal(res.headers['content-type'], 'application/octet-stream');
    assert.equal(res.headers['content-length'], '0');
    assert.equal(res.body.length, 0);
  }

  // Query string is stripped before matching manifest or archive ID.
  const qManifest = await rawGet(a.port, '/native/archive/manifest?v=1', { 'X-SWG-Archive': 'range-v1' });
  assert.equal(qManifest.status, 200);
  const qArchive = await rawGet(a.port, `/native/archive/${validId}?t=99`, { 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-7' });
  assert.equal(qArchive.status, 206);
});

test('X-SWG-Boot staleness returns 409 on manifest and rotates IDs on a folder switch', async t => {
  const f = makeFixture(t, { withLoose: true, withSource: true });
  const { state, port, origin, archive } = await start(t, { appDir: f.app, folder: f.game, edition: 'historical' });

  // Before config.json commits packet, any X-SWG-Boot header returns 409 on manifest.
  for (const bootHeader of ['0'.repeat(32), 'a'.repeat(32), '']) {
    const res = await rawGet(port, '/native/archive/manifest', {
      'X-SWG-Archive': 'range-v1',
      'X-SWG-Boot': bootHeader,
    });
    assert.equal(res.status, 409, `pre-boot X-SWG-Boot=${JSON.stringify(bootHeader)}`);
    assert.equal(res.headers['content-type'], 'application/octet-stream');
    assert.equal(res.body.length, 0);
  }

  // status.json uses commit:false and must not commit a bootId.
  const status1 = await (await fetch(`${origin}/native/status.json`)).json();
  assert.equal(status1.bootId, undefined);
  const stillPreBoot = await rawGet(port, '/native/archive/manifest', {
    'X-SWG-Archive': 'range-v1',
    'X-SWG-Boot': '0'.repeat(32),
  });
  assert.equal(stillPreBoot.status, 409);

  // config.json commits bootId1.
  const cfg1 = await (await fetch(`${origin}/native/config.json`)).json();
  assert.match(cfg1.bootId, /^[0-9a-f]{32}$/);

  // Matching bootId1 succeeds; stale/uppercase/short bootId returns 409.
  const m1Res = await archive('manifest', { 'X-SWG-Boot': cfg1.bootId });
  assert.equal(m1Res.status, 200);
  const m1 = await m1Res.json();
  const m1Ids = new Set(m1.files.map(x => x.id));
  for (const stale of [cfg1.bootId.toUpperCase(), cfg1.bootId.slice(0, 31), 'f'.repeat(32)]) {
    const res = await archive('manifest', { 'X-SWG-Boot': stale });
    assert.equal(res.status, 409, `stale bootId ${stale}`);
    assert.equal(res.headers.get('content-type'), 'application/octet-stream');
    assert.equal((await res.arrayBuffer()).byteLength, 0);
  }

  // Cfg-only change rotates bootId1 -> bootId2 (stale bootId1 returns 409 on manifest),
  // while existing catalog IDs stay valid because the folder did not change.
  // Note: historicalFiles strips comment-only lines, so change a real display setting.
  writeFileSync(join(f.game, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n;changed\n');
  const cfgCommentOnly = await (await fetch(`${origin}/native/config.json`)).json();
  assert.equal(cfgCommentOnly.bootId, cfg1.bootId, 'comment-only cfg edit keeps historical fingerprint');

  writeFileSync(join(f.game, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n[ClientGraphics]\nscreenWidth=1920\n');
  const cfg2 = await (await fetch(`${origin}/native/config.json`)).json();
  assert.notEqual(cfg2.bootId, cfg1.bootId);
  assert.equal((await archive('manifest', { 'X-SWG-Boot': cfg1.bootId })).status, 409);
  const m2 = await (await archive('manifest', { 'X-SWG-Boot': cfg2.bootId })).json();
  assert.deepEqual(m2.files.map(x => x.id), m1.files.map(x => x.id));

  // Documented contract: X-SWG-Boot is not checked on /native/archive/<id> range reads.
  const tocId1 = m1.files.find(x => x.name === 'sku0_client.toc').id;
  const rangeWithOldBoot = await archive(tocId1, { Range: 'bytes=0-15', 'X-SWG-Boot': cfg1.bootId });
  assert206(rangeWithOldBoot, Buffer.from(await rangeWithOldBoot.arrayBuffer()), f.toc, 0, 15, 'range ignores X-SWG-Boot');

  // Another folder clears BOTH packet and catalog:
  // old bootId2 -> 409, new bootId3 -> 200, brand-new IDs, old IDs -> 404.
  state.folder = join(f.root, 'second');
  cpSync(f.game, state.folder, { recursive: true });
  const cfg3 = await (await fetch(`${origin}/native/config.json`)).json();
  assert.notEqual(cfg3.bootId, cfg2.bootId);
  assert.equal((await archive('manifest', { 'X-SWG-Boot': cfg2.bootId })).status, 409);
  const m3 = await (await archive('manifest', { 'X-SWG-Boot': cfg3.bootId })).json();
  assert.equal(m3.edition, 'historical');
  assert.equal(m3.files.length, 2);
  for (const row of m3.files) {
    assert.ok(!m1Ids.has(row.id), `another folder must mint new ID for ${row.name}`);
  }
  const oldIdAfterRotation = await archive(tocId1, { Range: 'bytes=0-15' });
  assert.equal(oldIdAfterRotation.status, 206);
  assert.deepEqual(Buffer.from(await oldIdAfterRotation.arrayBuffer()), f.toc.subarray(0, 16));

  // Ready -> not-ready clears catalog and packet; returning to ready rotates again.
  state.ready = false;
  assert.equal((await archive('manifest')).status, 409);
  assert.equal((await archive(m3.files[0].id, { Range: 'bytes=0-7' })).status, 409);
  state.ready = true;
  const cfg4 = await (await fetch(`${origin}/native/config.json`)).json();
  assert.notEqual(cfg4.bootId, cfg3.bootId);
  assert.equal((await archive('manifest', { 'X-SWG-Boot': cfg3.bootId })).status, 409);
  const m4 = await (await archive('manifest', { 'X-SWG-Boot': cfg4.bootId })).json();
  for (const row of m4.files) {
    assert.ok(!m3.files.some(old => old.id === row.id), `re-ready must mint new ID for ${row.name}`);
  }
});

test('priority ordering, stock and source role filtering, and manifest schema across editions', async t => {
  const f = makeFixture(t, { withLoose: true, withSource: true });

  // Direct buildCatalog honors the roles and preserves input order (no priority sorting).
  const hist = buildCatalog(f.game, 'historical', f.pins);
  const histJson = JSON.parse(hist.manifest.toString('utf8'));
  assert.equal(histJson.version, 1);
  assert.equal(histJson.edition, 'historical');
  assert.deepEqual(histJson.files.map(x => [x.name, x.priority]), [
    ['data_00.tre', null],
    ['sku0_client.toc', 0],
  ]);
  assert.equal('playerFiles' in histJson, false);

  const source = buildCatalog(f.game, 'source', f.pins);
  const sourceJson = JSON.parse(source.manifest.toString('utf8'));
  assert.equal(sourceJson.edition, 'source');
  assert.deepEqual(sourceJson.files.map(x => [x.name, x.priority]), [
    ['data_00.tre', null],
    ['swgsource_3.0.tre', 99],
    ['swgsource_2.0.tre', 1],
    ['sku0_client.toc', 0],
  ]);
  assert.equal('playerFiles' in sourceJson, false);

  // Manifest rows expose only the public schema (no role, head, sha256, indexHash).
  for (const row of sourceJson.files) {
    assert.deepEqual(Object.keys(row).sort(), ['bytes', 'id', 'name', 'priority']);
  }

  // buildCatalog rejects invalid editions.
  assert.throws(() => buildCatalog(f.game, 'retail', f.pins));
  assert.throws(() => buildCatalog(f.game, 'extra', f.pins));

  // parsePins rejects invalid role and out-of-range priority values.
  const basePin = { name: 'a.tre', role: 'stock', priority: 0, bytes: 36, head: 36, sha256: '0'.repeat(64) };
  for (const badRole of ['patch', 'EXTRA', '', null, 1]) {
    assert.throws(() => parsePins(JSON.stringify([{ ...basePin, role: badRole }])), `role=${badRole}`);
  }
  for (const badPriority of [-1, 100, 1.5, '0', true]) {
    assert.throws(() => parsePins(JSON.stringify([{ ...basePin, priority: badPriority }])), `priority=${badPriority}`);
  }
  assert.doesNotThrow(() => parsePins(JSON.stringify([
    { ...basePin, name: 'a.tre', priority: null },
    { ...basePin, name: 'b.tre', role: 'source', priority: 0 },
    { ...basePin, name: 'c.tre', role: 'source', priority: 99 },
  ])));

  // What a folder's status says about an edition changes nothing.
  const srv = await start(t, { appDir: f.app, folder: f.game });
  srv.state.edition = 'extra';
  const httpSource = await (await srv.archive('manifest')).json();
  assert.equal(httpSource.edition, 'historical');
  assert.deepEqual(httpSource.files.map(x => x.name), ['data_00.tre', 'sku0_client.toc']);

  // Missing files of other roles do not block historical admission.
  const partial = makeFixture(t, { withSource: true, missingOptionalRoles: true });
  const partialSrv = await start(t, { appDir: partial.app, folder: partial.game, edition: 'historical' });
  const partialHist = await partialSrv.archive('manifest');
  assert.equal(partialHist.status, 200);
  assert.deepEqual((await partialHist.json()).files.map(x => x.name), ['data_00.tre', 'sku0_client.toc']);
});

test('modified-file mid-read detection returns 409 empty body with zero partial data and closes fd', async t => {
  const cases = [
    [
      'size growth during readAt',
      path => appendFileSync(path, Buffer.from([0xee])),
    ],
    [
      'mtime change during readAt',
      path => {
        const shifted = new Date(Date.now() - 120_000);
        utimesSync(path, shifted, shifted);
      },
    ],
    [
      'in-place same-size overwrite during readAt',
      path => {
        const fd = openSync(path, 'r+');
        try {
          writeSync(fd, Buffer.alloc(16, 0xaa), 0, 16, 0);
        } finally {
          closeSync(fd);
        }
      },
    ],
    [
      'unlink and symlink swap during readAt',
      (path, root) => {
        const copy = join(root, 'swapped.tre');
        writeFileSync(copy, readFileSync(path));
        unlinkSync(path);
        symlinkSync(copy, path);
      },
    ],
    [
      'truncate to zero before read returns bytesRead=0',
      path => truncateSync(path, 0),
      'beforeRead',
    ],
  ];

  // Shared hook state toggled per subtest so readAt's FileHandle.read deterministically
  // mutates the target file mid-read and tracks close() calls.
  let activeHook = null;
  const hookId = 'swg-midread-hook';
  const mockFsUrl = 'data:text/javascript,' + encodeURIComponent(`
    import { lstat, open as realOpen, readFile, realpath } from 'node:fs/promises';
    export { lstat, readFile, realpath };
    export async function open(path, flags) {
      const fh = await realOpen(path, flags);
      const hook = globalThis.__swgMidReadHook;
      if (!hook || !String(path).endsWith(hook.targetSuffix)) return fh;
      hook.opens++;
      return {
        stat: (...args) => fh.stat(...args),
        async read(...args) {
          if (!hook.fired && hook.when === 'beforeRead') {
            hook.fired = true;
            hook.mutate();
          }
          const result = await fh.read(...args);
          if (!hook.fired && hook.when === 'afterRead') {
            hook.fired = true;
            hook.mutate();
          }
          return result;
        },
        close() {
          hook.closes++;
          return fh.close();
        },
      };
    }
  `);

  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'node:fs/promises' && context.parentURL?.includes(hookId)) {
        return { shortCircuit: true, url: mockFsUrl };
      }
      return next(specifier, context);
    },
  });
  t.after(() => {
    delete globalThis.__swgMidReadHook;
    hooks.deregister();
  });

  const { createNativeApp: createHookedApp } = await import(`../lib/native-app.js?${hookId}=1`);

  for (const [label, mutate, when = 'afterRead'] of cases) {
    await t.test(label, async sub => {
      const f = makeFixture(sub);
      const { archive } = await start(sub, {
        appDir: f.app,
        folder: f.game,
        edition: 'historical',
        createApp: createHookedApp,
      });
      const manifest = await (await archive('manifest')).json();
      const treId = manifest.files.find(x => x.name === 'data_00.tre').id;
      const tocId = manifest.files.find(x => x.name === 'sku0_client.toc').id;
      const targetPath = join(f.game, 'data_00.tre');

      activeHook = {
        targetSuffix: 'data_00.tre',
        when,
        fired: false,
        opens: 0,
        closes: 0,
        mutate: () => mutate(targetPath, f.root),
      };
      globalThis.__swgMidReadHook = activeHook;

      const res = await archive(treId, { Range: `bytes=0-${MAX_RANGE - 1}` });
      const body = Buffer.from(await res.arrayBuffer());
      assert.equal(activeHook.fired, true, `${label}: mutation fired mid-read`);
      assert.equal(activeHook.opens, 1, `${label}: file opened once`);
      assert.equal(activeHook.closes, 1, `${label}: file handle closed on failure`);
      assert.equal(res.status, 409, `${label}: status 409`);
      assert.equal(res.headers.get('content-type'), 'application/octet-stream');
      assert.equal(res.headers.get('content-length'), '0');
      assert.equal(body.length, 0, `${label}: zero partial bytes`);

      // Sibling file continues serving exact bytes.
      const sib = await archive(tocId, { Range: 'bytes=0-31' });
      assert206(sib, Buffer.from(await sib.arrayBuffer()), f.toc, 0, 31, `${label}: sibling intact`);
    });
  }
});

test('post-admission deletion, directory replacement, and dangling symlink return 409 without affecting siblings', async t => {
  const cases = [
    ['deleted archive (ENOENT)', path => unlinkSync(path)],
    ['replaced with directory', path => { unlinkSync(path); mkdirSync(path); }],
    ['replaced with dangling symlink', (path, root) => { unlinkSync(path); symlinkSync(join(root, 'nope.tre'), path); }],
    [
      'in-place same-size byte overwrite',
      path => {
        const fd = openSync(path, 'r+');
        try { writeSync(fd, Buffer.alloc(32, 0x5c), 0, 32, 0); }
        finally { closeSync(fd); }
      },
    ],
  ];

  for (const [label, mutate] of cases) {
    await t.test(label, async sub => {
      const f = makeFixture(sub);
      const { archive } = await start(sub, { appDir: f.app, folder: f.game, edition: 'historical' });
      const manifest = await (await archive('manifest')).json();
      const treId = manifest.files.find(x => x.name === 'data_00.tre').id;
      const tocId = manifest.files.find(x => x.name === 'sku0_client.toc').id;

      const before = await archive(treId, { Range: 'bytes=0-31' });
      assert206(before, Buffer.from(await before.arrayBuffer()), f.tre, 0, 31, `${label}: before`);

      mutate(join(f.game, 'data_00.tre'), f.root);

      const after = await archive(treId, { Range: 'bytes=0-31' });
      const body = Buffer.from(await after.arrayBuffer());
      assert.equal(after.status, 409, `${label}: 409`);
      assert.equal(after.headers.get('content-type'), 'application/octet-stream');
      assert.equal(after.headers.get('content-length'), '0');
      assert.equal(body.length, 0);

      const sib = await archive(tocId, { Range: 'bytes=0-15' });
      assert206(sib, Buffer.from(await sib.arrayBuffer()), f.toc, 0, 15, `${label}: sibling`);
    });
  }
});
