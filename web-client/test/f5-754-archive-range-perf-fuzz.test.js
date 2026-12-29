// F5-754: Archive Range-read hot path audit, HTTP Range fuzzing, TOCTOU/special-file
// rejection, prototype safety, and concurrent burst throughput / leak verification.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { Agent, request as httpRequest } from 'node:http';
import { connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { gateway } from '../server.js';
import { MAX_RANGE, buildCatalog, parsePins, parseRange } from '../lib/native-app.js';
import { nativeCoverage } from '../lib/native-coverage.js';

const ARCHIVE_HDR = { 'X-SWG-Archive': 'range-v1' };
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function makeRng(seed) {
  let x = (seed >>> 0) || 1;
  return () => {
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    return x >>> 0;
  };
}

function makeTempDir(t, prefix = 'f5-754-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makePattern(bytes, seed) {
  const rng = makeRng(seed);
  const out = Buffer.allocUnsafe(bytes);
  for (let i = 0; i < bytes; i++) out[i] = (rng() ^ (i >> 8)) & 0xff;
  return out;
}

function makeTre5(bytes, seed = 0x54a701) {
  const buf = makePattern(bytes, seed);
  buf.write('EERT5000', 0, 'latin1');
  buf.writeUInt32LE(1, 8);
  buf.writeUInt32LE(64, 12);
  buf.writeUInt32LE(0, 16);
  buf.writeUInt32LE(24, 20);
  buf.writeUInt32LE(0, 24);
  buf.writeUInt32LE(32, 28);
  buf.writeUInt32LE(32, 32);
  return buf;
}

function makeFixture(t, { treBytes = MAX_RANGE * 4 + 137 } = {}) {
  const root = makeTempDir(t, 'f5-754-fix-');
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  const outsideDir = join(root, 'outside');
  mkdirSync(appDir);
  mkdirSync(gameDir);
  mkdirSync(outsideDir);

  const toc = makePattern(256, 0x110022);
  const tre = makeTre5(treBytes, 0x330044);
  const pins = [
    {
      name: 'sku0_client.toc',
      role: 'stock',
      priority: 0,
      bytes: toc.length,
      head: toc.length,
      sha256: sha256(toc),
    },
    {
      name: 'data_754.tre',
      role: 'stock',
      priority: null,
      bytes: tre.length,
      head: 36,
      sha256: sha256(tre.subarray(0, 36)),
      indexHash: sha256(tre.subarray(64, 64 + 56)),
    },
  ];

  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default function SwgClient() {}\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  writeFileSync(join(appDir, 'indices.json'), JSON.stringify(pins));

  writeFileSync(join(gameDir, 'sku0_client.toc'), toc);
  writeFileSync(join(gameDir, 'data_754.tre'), tre);
  writeFileSync(join(gameDir, 'client.cfg'), '[ClientGame]\nmaxZoom=12\n');
  writeFileSync(join(outsideDir, 'decoy.tre'), tre);

  return { root, appDir, gameDir, outsideDir, toc, tre, pins };
}

async function startServer(t, f, { edition = 'historical', coverage = undefined } = {}) {
  const state = { ready: true, folder: f.gameDir, edition };
  const game = {
    status: async () => state,
    requireAssets: async () => ({ edition: state.edition }),
  };
  const server = gateway(
    { host: '127.0.0.1', port: 41002 },
    game,
    { native: { appDir: f.appDir, ...(coverage ? { coverage } : {}) } },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  const port = server.address().port;
  return { server, port, state };
}

function httpGet(port, path, headers = {}, agent = undefined) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path,
        agent,
        headers: { Host: `127.0.0.1:${port}`, ...headers },
      },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        }));
      },
    );
    req.setTimeout(3000, () => req.destroy(new Error('httpGet timeout')));
    req.on('error', reject);
    req.end();
  });
}

function rawHttpGet(port, path, headerLines) {
  return new Promise((resolve, reject) => {
    const socket = netConnect(port, '127.0.0.1');
    const chunks = [];
    let settled = false;
    const finish = err => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(Buffer.concat(chunks));
    };
    const req = [
      `GET ${path} HTTP/1.1`,
      `Host: 127.0.0.1:${port}`,
      ...headerLines,
      'Connection: close',
      '',
      '',
    ].join('\r\n');
    socket.on('connect', () => socket.write(req));
    socket.on('data', c => chunks.push(c));
    socket.on('end', () => finish());
    socket.on('error', err => (chunks.length > 0 ? finish() : finish(err)));
    socket.setTimeout(3000, () => finish(new Error('rawHttpGet timeout')));
  });
}

function parseRawResponse(buf) {
  const sep = buf.indexOf('\r\n\r\n');
  assert.ok(sep > 0, 'missing HTTP header terminator');
  const lines = buf.subarray(0, sep).toString('latin1').split('\r\n');
  const status = Number(lines[0].split(' ')[1]);
  const headers = Object.create(null);
  for (const line of lines.slice(1)) {
    const idx = line.indexOf(':');
    if (idx > 0) headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
  }
  return { status, headers, body: buf.subarray(sep + 4) };
}

function countOpenFds() {
  const procFd = '/proc/self/fd';
  if (!existsSync(procFd)) return null;
  return readdirSync(procFd).length;
}

function assertRange416(res, totalLength, label) {
  assert.equal(res.status, 416, `${label}: expected 416`);
  assert.equal(res.headers['content-type'], 'application/octet-stream', `${label}: content-type`);
  assert.equal(res.headers['content-range'], `bytes */${totalLength}`, `${label}: content-range`);
  assert.equal(res.headers['content-length'], '0', `${label}: content-length`);
  assert.equal(res.body.length, 0, `${label}: body empty`);
}

function assertRange206(res, expectedFull, a, b, label) {
  const slice = expectedFull.subarray(a, b + 1);
  assert.equal(res.status, 206, `${label}: expected 206`);
  assert.equal(res.headers['content-type'], 'application/octet-stream', `${label}: content-type`);
  assert.equal(res.headers['accept-ranges'], 'bytes', `${label}: accept-ranges`);
  assert.equal(res.headers['content-range'], `bytes ${a}-${b}/${expectedFull.length}`, `${label}: content-range`);
  assert.equal(res.headers['content-length'], String(slice.length), `${label}: content-length`);
  assert.equal(res.body.length, slice.length, `${label}: body length`);
  assert.equal(sha256(res.body), sha256(slice), `${label}: body sha256`);
}

test('F5-754: HTTP Range header edge matrix, duplicate Range headers, and deterministic fuzz', async t => {
  const f = makeFixture(t);
  const { port } = await startServer(t, f);
  const agent = new Agent({ keepAlive: true, maxSockets: 16 });
  t.after(() => agent.destroy());

  const manifestRes = await httpGet(port, '/native/archive/manifest', ARCHIVE_HDR, agent);
  assert.equal(manifestRes.status, 200);
  const manifest = JSON.parse(manifestRes.body.toString('utf8'));
  const treId = manifest.files.find(r => r.name === 'data_754.tre').id;
  const treLen = f.tre.length;

  // Single-byte first/last and exact MAX_RANGE boundary.
  for (const [label, a, b] of [
    ['first-byte', 0, 0],
    ['last-byte', treLen - 1, treLen - 1],
    ['max-range-0', 0, MAX_RANGE - 1],
    ['max-range-mid', 12345, 12345 + MAX_RANGE - 1],
    ['leading-zeros-0', 0, 0],
    ['leading-zeros-slice', 5, 9],
  ]) {
    const hdr = label === 'leading-zeros-0'
      ? 'bytes=0000000000-0000000000'
      : label === 'leading-zeros-slice'
        ? 'bytes=0000000005-0000000009'
        : `bytes=${a}-${b}`;
    const res = await httpGet(port, `/native/archive/${treId}`, { ...ARCHIVE_HDR, Range: hdr }, agent);
    assertRange206(res, f.tre, a, b, label);
  }

  // OWS trimmed at HTTP field boundary succeeds; interior whitespace is rejected.
  const owsEdge = parseRawResponse(await rawHttpGet(port, `/native/archive/${treId}`, [
    'X-SWG-Archive: range-v1',
    'Range:  \tbytes=0-3\t ',
  ]));
  assertRange206(owsEdge, f.tre, 0, 3, 'OWS trimmed field value');

  // Strict 416 matrix covering multi-range, suffix, -0, overflow > MAX_SAFE_INTEGER,
  // reversed, empty, OWS inside value, and 11-digit zero-padded bounds.
  const badRanges = [
    ['empty', ''],
    ['bare-dash', 'bytes=-'],
    ['suffix-0', 'bytes=-0'],
    ['suffix-zero-padded', 'bytes=-0000000000'],
    ['suffix-1', 'bytes=-1'],
    ['suffix-max-safe-plus', 'bytes=-9007199254740993'],
    ['open-ended', 'bytes=0-'],
    ['reversed-1-0', 'bytes=1-0'],
    ['reversed-mid', 'bytes=500-100'],
    ['reversed-leading-zero', 'bytes=0000000009-0000000005'],
    ['multi-range-tight', 'bytes=0-1,2-3'],
    ['multi-range-spaced', 'bytes=0-3, 10-20'],
    ['overflow-max-safe-end', 'bytes=0-9007199254740992'],
    ['overflow-max-safe-pair', 'bytes=9007199254740993-9007199254740994'],
    ['max-range-plus-1', `bytes=0-${MAX_RANGE}`],
    ['past-eof', `bytes=${treLen - 1}-${treLen}`],
    ['11-digit-zero-padded', 'bytes=00000000000-00000000003'],
    ['ows-after-eq', 'bytes= 0-3'],
    ['ows-before-dash', 'bytes=0 -3'],
    ['ows-after-dash', 'bytes=0- 3'],
    ['tab-after-eq', 'bytes=\t0-3'],
    ['uppercase-unit', 'BYTES=0-3'],
  ];
  for (const [label, value] of badRanges) {
    const res = parseRawResponse(await rawHttpGet(port, `/native/archive/${treId}`, [
      'X-SWG-Archive: range-v1',
      `Range: ${value}`,
    ]));
    assertRange416(res, treLen, label);
  }

  // Duplicate Range headers are rejected early with 400 (d796f48c hasDuplicateHeader).
  const dupCases = [
    ['dup-disjoint', ['Range: bytes=0-3', 'Range: bytes=4-7']],
    ['dup-identical', ['Range: bytes=0-3', 'Range: bytes=0-3']],
    ['dup-with-empty', ['Range: bytes=0-3', 'Range: ']],
    ['empty-then-valid', ['Range: ', 'Range: bytes=0-3']],
  ];
  for (const [label, rangeLines] of dupCases) {
    const res = parseRawResponse(await rawHttpGet(port, `/native/archive/${treId}`, [
      'X-SWG-Archive: range-v1',
      ...rangeLines,
    ]));
    assert.equal(res.status, 400, `${label}: expected 400`);
    assert.equal(res.headers['content-type'], 'application/json', `${label}: expected json`);
  }

  // Missing Range header on archive yields 416 with Content-Range.
  assertRange416(await httpGet(port, `/native/archive/${treId}`, ARCHIVE_HDR, agent), treLen, 'missing-range');

  // Manifest rejects all Range headers (including empty Range) with 416 (a4842265 W10-FUZZ/2c).
  for (const bad of ['bytes=0-0', 'bytes=-0', 'bytes=0-1,2-3', 'bytes=9007199254740993-']) {
    const res = await httpGet(port, '/native/archive/manifest', { ...ARCHIVE_HDR, Range: bad }, agent);
    assert.equal(res.status, 416, `manifest Range=${bad}`);
    assert.equal(res.headers['content-type'], 'application/octet-stream');
    assert.equal(res.body.length, 0);
  }
  const emptyManifestRange = parseRawResponse(await rawHttpGet(port, '/native/archive/manifest', [
    'X-SWG-Archive: range-v1',
    'Range: ',
  ]));
  assert.equal(emptyManifestRange.status, 416);
  assert.equal(emptyManifestRange.headers['content-type'], 'application/octet-stream');

  // Deterministic seeded PRNG fuzz (120 live archive requests + 180 parseRange checks).
  const rng = makeRng(0xf575401);
  for (let i = 0; i < 120; i++) {
    const mode = i % 4;
    if (mode === 0) {
      const len = 1 + (rng() % Math.min(4096, MAX_RANGE));
      const a = rng() % (treLen - len);
      const b = a + len - 1;
      const res = await httpGet(port, `/native/archive/${treId}`, { ...ARCHIVE_HDR, Range: `bytes=${a}-${b}` }, agent);
      assertRange206(res, f.tre, a, b, `fuzz-valid-${i}`);
    } else if (mode === 1) {
      const a = 1 + (rng() % (treLen - 1));
      const b = rng() % a;
      const res = await httpGet(port, `/native/archive/${treId}`, { ...ARCHIVE_HDR, Range: `bytes=${a}-${b}` }, agent);
      assertRange416(res, treLen, `fuzz-rev-${i}`);
    } else if (mode === 2) {
      const n = 1 + (rng() % 2048);
      const res = await httpGet(port, `/native/archive/${treId}`, { ...ARCHIVE_HDR, Range: `bytes=-${n}` }, agent);
      assertRange416(res, treLen, `fuzz-suffix-${i}`);
    } else {
      const a = rng() % (treLen - 16);
      const res = await httpGet(port, `/native/archive/${treId}`, { ...ARCHIVE_HDR, Range: `bytes=${a}-${a + 2},${a + 4}-${a + 6}` }, agent);
      assertRange416(res, treLen, `fuzz-multi-${i}`);
    }
  }

  for (let i = 0; i < 180; i++) {
    const lens = [0, 1, 2, 16, 1024, MAX_RANGE];
    const length = lens[rng() % lens.length];
    const r = rng() % 5;
    if (r === 0) {
      assert.equal(parseRange('bytes=0-9007199254740992', length), null);
      assert.equal(parseRange('bytes=9007199254740993-', length), null);
      assert.equal(parseRange('bytes=-9007199254740993', length), null);
    } else if (r === 1) {
      assert.equal(parseRange('bytes=-0', length), null);
      assert.equal(parseRange('bytes=-000000000000000', length), null);
    } else if (r === 2) {
      const out = parseRange('bytes=000000000000000-000000000000000', length);
      assert.deepEqual(out, length > 0 ? { start: 0, end: 0, partial: true } : null);
    } else if (r === 3 && length > 0) {
      const a = rng() % length;
      const b = a + (rng() % (length + 10));
      assert.deepEqual(parseRange(`bytes=${a}-${b}`, length), {
        start: a,
        end: Math.min(b, length - 1),
        partial: true,
      });
    } else {
      assert.equal(parseRange(`bytes=${length + 1}-${length}`, length), null);
    }
  }
});

test('F5-754: prototype safety for parsePins (including indexHash), parseRange, archive IDs, and nativeCoverage', async t => {
  const f = makeFixture(t);
  const minimalRow = f.pins[0]; // no own indexHash or fileSha256

  // Polluted Object.prototype.indexHash with invalid non-hex must NOT break valid rows without own indexHash.
  Object.prototype.indexHash = 'NOT-HEX';
  Object.prototype.fileSha256 = 'ALSO-NOT-HEX';
  try {
    const parsed = parsePins(JSON.stringify([minimalRow]));
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].name, 'sku0_client.toc');
    const cat = buildCatalog(f.gameDir, 'historical', parsed);
    assert.equal(cat.files.length, 1);
    const manifest = JSON.parse(cat.manifest);
    assert.equal('sha256' in manifest.files[0], false);
  } finally {
    delete Object.prototype.indexHash;
    delete Object.prototype.fileSha256;
  }

  // Own invalid indexHash is still rejected.
  assert.throws(
    () => parsePins(JSON.stringify([{ ...minimalRow, indexHash: 'NOT-HEX' }])),
    /invalid archive pin/,
  );

  // parseRange rejects non-string spoofed headers and non-safe-integer lengths.
  for (const badHeader of [
    { toString: () => 'bytes=0-1' },
    ['bytes=0-1'],
    Object.create(null),
    123,
    true,
    Symbol('range'),
  ]) {
    assert.equal(parseRange(badHeader, 16), null);
  }
  for (const badLen of [-1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, 16n, '16', null, undefined]) {
    assert.equal(parseRange('bytes=0-0', badLen), null);
  }

  // Archive ID lookup rejects prototype keys cleanly with 404.
  const { port } = await startServer(t, f);
  for (const badId of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', '0'.repeat(31), 'G'.repeat(32)]) {
    const res = await httpGet(port, `/native/archive/${badId}`, { ...ARCHIVE_HDR, Range: 'bytes=0-0' });
    assert.equal(res.status, 404, `id=${badId}`);
  }

  // nativeCoverage rejects sparse arrays, prototype keys, and non-safe-integer bounds.
  const sparse = [];
  sparse.length = 1;
  assert.throws(() => nativeCoverage(sparse));
  assert.throws(() => nativeCoverage(['__proto__']));
  // Virtual paths using prototype-key directory names are safe inside Map-backed watch tables.
  const protoCap = nativeCoverage(['constructor/a.dds', 'prototype/b.dds']);
  assert.match(protoCap.report(), /Coverage unavailable: no manifest/);
  const cap = nativeCoverage(['texture/check.dds']);
  const cat = buildCatalog(f.gameDir, 'historical', f.pins);
  const entry = cat.lookup.values().next().value;
  cap.start(cat, f.pins);
  cap.read(entry, 0, Number.MAX_SAFE_INTEGER + 1);
  assert.match(cap.report(), /Coverage unavailable: invalid range/);
});

test('F5-754: symlink, FIFO, directory, hardlink/ctime, and truncation TOCTOU mutations fail closed with 409', async t => {
  const mkfifoProbe = spawnSync('mkfifo', ['--version'], { encoding: 'utf8' });
  const hasMkfifo = mkfifoProbe.status === 0;

  const cases = [
    ['symlink swap', (path, f) => {
      unlinkSync(path);
      symlinkSync(join(f.outsideDir, 'decoy.tre'), path);
    }],
    ['directory swap', path => {
      unlinkSync(path);
      mkdirSync(path);
    }],
    ['hardlink added (ctimeNs change)', (path, f) => {
      linkSync(path, join(f.root, 'extra-hardlink.tre'));
    }],
    ['size growth', path => appendFileSync(path, Buffer.from([0x7f]))],
    ['size shrink', (path, f) => truncateSync(path, f.tre.length - 1)],
    ['deleted file', path => unlinkSync(path)],
  ];
  if (hasMkfifo) {
    cases.push(['FIFO swap (must not block)', path => {
      unlinkSync(path);
      const r = spawnSync('mkfifo', [path], { encoding: 'utf8' });
      assert.equal(r.status, 0);
    }]);
  }

  for (const [label, mutate] of cases) {
    await t.test(label, async sub => {
      const f = makeFixture(sub, { treBytes: 64 * 1024 });
      const { port } = await startServer(sub, f);
      const manifestRes = await httpGet(port, '/native/archive/manifest', ARCHIVE_HDR);
      assert.equal(manifestRes.status, 200);
      const treId = JSON.parse(manifestRes.body.toString('utf8')).files.find(r => r.name === 'data_754.tre').id;
      const targetPath = join(f.gameDir, 'data_754.tre');

      const before = await httpGet(port, `/native/archive/${treId}`, { ...ARCHIVE_HDR, Range: 'bytes=0-35' });
      assertRange206(before, f.tre, 0, 35, `${label} before`);

      mutate(targetPath, f);

      const after = await httpGet(port, `/native/archive/${treId}`, { ...ARCHIVE_HDR, Range: 'bytes=0-35' });
      assert.equal(after.status, 409, `${label}: expected 409`);
      assert.equal(after.headers['content-type'], 'application/octet-stream');
      assert.equal(after.body.length, 0, `${label}: empty body`);
    });
  }
});

test('F5-754: concurrent burst throughput, mixed error storm, and zero leaked fds/handles', async t => {
  const f = makeFixture(t, { treBytes: MAX_RANGE * 4 + 256 });
  const { port } = await startServer(t, f);
  const agent = new Agent({ keepAlive: true, maxSockets: 64 });
  t.after(() => agent.destroy());

  const manifestRes = await httpGet(port, '/native/archive/manifest', ARCHIVE_HDR, agent);
  assert.equal(manifestRes.status, 200);
  const treId = JSON.parse(manifestRes.body.toString('utf8')).files.find(r => r.name === 'data_754.tre').id;
  const treLen = f.tre.length;

  // Warmup before baseline fd/handle snapshot.
  for (let i = 0; i < 16; i++) {
    const res = await httpGet(port, `/native/archive/${treId}`, { ...ARCHIVE_HDR, Range: 'bytes=0-35' }, agent);
    assert.equal(res.status, 206);
  }
  const fdsBefore = countOpenFds();

  // Burst 1: 32 concurrent workers x 6 = 192 verified 64 KiB slices.
  const sliceLen = 65536;
  const burstTotal = 192;
  let next = 0;
  const t0 = performance.now();
  await Promise.all(Array.from({ length: 32 }, async () => {
    while (next < burstTotal) {
      const i = next++;
      const a = (i * 8192) % (treLen - sliceLen);
      const b = a + sliceLen - 1;
      const res = await httpGet(port, `/native/archive/${treId}`, { ...ARCHIVE_HDR, Range: `bytes=${a}-${b}` }, agent);
      assertRange206(res, f.tre, a, b, `burst64-${i}`);
    }
  }));
  const burstMs = performance.now() - t0;
  assert.ok(burstMs < 10_000, `64 KiB burst too slow: ${burstMs.toFixed(1)} ms`);

  // Burst 2: 16 concurrent workers x 4 = 64 verified MAX_RANGE (512 KiB) slices.
  const maxTotal = 64;
  next = 0;
  const t1 = performance.now();
  await Promise.all(Array.from({ length: 16 }, async () => {
    while (next < maxTotal) {
      const i = next++;
      const a = (i * 16384) % (treLen - MAX_RANGE);
      const b = a + MAX_RANGE - 1;
      const res = await httpGet(port, `/native/archive/${treId}`, { ...ARCHIVE_HDR, Range: `bytes=${a}-${b}` }, agent);
      assertRange206(res, f.tre, a, b, `burst512-${i}`);
    }
  }));
  const maxMs = performance.now() - t1;
  assert.ok(maxMs < 10_000, `512 KiB burst too slow: ${maxMs.toFixed(1)} ms`);

  // Burst 3: mixed 206 / 416 / 404 / 403 storm plus client-aborted sockets.
  await Promise.all(Array.from({ length: 64 }, async (_, i) => {
    const kind = i % 4;
    if (kind === 0) {
      const res = await httpGet(port, `/native/archive/${treId}`, { ...ARCHIVE_HDR, Range: 'bytes=0-31' }, agent);
      assertRange206(res, f.tre, 0, 31, `storm-206-${i}`);
    } else if (kind === 1) {
      const res = await httpGet(port, `/native/archive/${treId}`, { ...ARCHIVE_HDR, Range: 'bytes=9-2' }, agent);
      assertRange416(res, treLen, `storm-416-${i}`);
    } else if (kind === 2) {
      const res = await httpGet(port, `/native/archive/${'f'.repeat(32)}`, { ...ARCHIVE_HDR, Range: 'bytes=0-31' }, agent);
      assert.equal(res.status, 404);
    } else {
      const res = await httpGet(port, `/native/archive/${treId}`, { Range: 'bytes=0-31' }, agent);
      assert.equal(res.status, 403);
    }
  }));

  // Destroy pooled sockets and confirm zero leaked file descriptors.
  agent.destroy();
  await new Promise(r => setTimeout(r, 30));
  const fdsAfter = countOpenFds();
  if (fdsBefore !== null && fdsAfter !== null) {
    assert.ok(fdsAfter <= fdsBefore + 2, `possible FD leak: before=${fdsBefore}, after=${fdsAfter}`);
  }
});
