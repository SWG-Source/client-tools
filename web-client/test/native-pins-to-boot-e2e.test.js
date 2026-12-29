import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateway } from '../server.js';
import { attachArchiveCache, importArchives } from '../public/native/opfs-import.mjs';
import { MAX_RANGE, parsePins } from '../lib/native-app.js';
import { SERVER_TABLE } from '../lib/player-archives.js';
import { bindArchives, hasArchiveExports } from '../public/native/boot.mjs';

const PIN_TOOL = fileURLToPath(new URL('../tools/generate-native-pins.mjs', import.meta.url));
const HEAD_BYTES = 36;
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

const UDP_STAT_KEYS = [
  'activeSessions',
  'bytesIn',
  'bytesOut',
  'droppedPackets',
  'packetsIn',
  'packetsOut',
  'rejectedOrigins',
];

const ZERO_UDP_STATS = {
  activeSessions: 0,
  packetsIn: 0,
  packetsOut: 0,
  bytesIn: 0,
  bytesOut: 0,
  droppedPackets: 0,
  rejectedOrigins: 0,
};

// Minimal valid TREE 0005 archive with one uncompressed member and deterministic payload.
function makeTre5(memberKey, { payloadBytes = 256, seed = 1 } = {}) {
  const nameBlock = Buffer.from(`${memberKey}\0`, 'latin1');
  const payload = Buffer.alloc(payloadBytes);
  for (let i = 0; i < payloadBytes; i++) payload[i] = (seed * 41 + i * 17 + (i >> 8)) & 0xff;
  const indexOffset = HEAD_BYTES + payloadBytes;
  const sizeA = 24;
  const sizeB = nameBlock.length;
  const buf = Buffer.alloc(indexOffset + sizeA + sizeB);
  buf.write('EERT5000', 0, 'latin1');
  buf.writeUInt32LE(1, 8);
  buf.writeUInt32LE(indexOffset, 12);
  buf.writeUInt32LE(0, 16);
  buf.writeUInt32LE(sizeA, 20);
  buf.writeUInt32LE(0, 24);
  buf.writeUInt32LE(sizeB, 28);
  buf.writeUInt32LE(sizeB, 32);
  payload.copy(buf, HEAD_BYTES);
  // Single TOC entry referencing the uncompressed payload.
  buf.writeUInt32LE(0, indexOffset);
  buf.writeUInt32LE(payloadBytes, indexOffset + 4);
  buf.writeUInt32LE(HEAD_BYTES, indexOffset + 8);
  buf.writeUInt32LE(0, indexOffset + 12);
  buf.writeUInt32LE(payloadBytes, indexOffset + 16);
  buf.writeUInt32LE(0, indexOffset + 20);
  nameBlock.copy(buf, indexOffset + sizeA);
  return {
    buf,
    bytes: buf.length,
    indexOffset,
    indexSize: sizeA + sizeB,
    headHash: sha256(buf.subarray(0, HEAD_BYTES)),
    indexHash: sha256(buf.subarray(indexOffset, indexOffset + sizeA + sizeB)),
  };
}

function makePipelineFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-pins-e2e-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  for (const d of [appDir, gameDir]) mkdirSync(d);

  // Minimal trusted native app directory.
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));

  // Two retail members, one custom server archive and one unreferenced file.
  const wallName = 'data_00.tre';
  const floorName = 'data_01.tre';
  const serverName = 'galaxy-custom.3.tre';
  writeFileSync(join(gameDir, 'client.cfg'), '[SharedFile]\nmaxSearchPriority=20\nsearchTOC_00_0=sku0_client.toc\n' +
    `searchTree_00_5=${wallName}\nsearchTree_00_8=${floorName}\nsearchTree_00_9=${serverName}\n`);
  const members = Buffer.from(wallName + '\0' + floorName + '\0', 'latin1');
  const tocBuf = Buffer.concat([Buffer.alloc(HEAD_BYTES), members]);
  tocBuf.write(' COT1000', 0, 'latin1');
  tocBuf.writeUInt32LE(2, 28);
  tocBuf.writeUInt32LE(members.length, 32);
  const wallTre = makeTre5('texture/wall_albedo.dds', { payloadBytes: 2048, seed: 11 });
  const floorTre = makeTre5('texture/floor.dds', { payloadBytes: MAX_RANGE + 1536, seed: 29 });
  const serverTre = makeTre5(SERVER_TABLE, { payloadBytes: 512, seed: 7 });

  writeFileSync(join(gameDir, 'sku0_client.toc'), tocBuf);
  writeFileSync(join(gameDir, wallName), wallTre.buf);
  writeFileSync(join(gameDir, serverName), serverTre.buf);
  writeFileSync(join(gameDir, floorName), floorTre.buf);
  writeFileSync(join(gameDir, 'unused.tre'), makeTre5('texture/unused.dds').buf);

  const lights = Buffer.from(Array.from({ length: 24 }, (_, i) => i));
  writeFileSync(join(gameDir, 'defaultLights.iff'), lights);

  const indicesPath = join(appDir, 'indices.json');

  return {
    root,
    appDir,
    gameDir,
    indicesPath,
    tocBuf,
    wallName,
    wallTre,
    floorName,
    floorTre,
    serverName,
    serverTre,
    lights,
  };
}

function runPinGenerator(f) {
  const res = spawnSync(process.execPath, [
    PIN_TOOL,
    '--stock-dir', f.gameDir,
    '--out-indices', f.indicesPath,
  ], { encoding: 'utf8' });
  assert.equal(res.status, 0, `generate-native-pins failed:\n${res.stderr || res.stdout}`);
  return res;
}

async function startGateway(t, f, { edition = 'source', present = 'draw' } = {}) {
  const state = { ready: true, folder: f.gameDir, edition };
  const game = {
    requireAssets: async () => ({ edition: state.edition }),
    status: async () => state,
  };
  const server = gateway(
    { host: '127.0.0.1', port: 41002 },
    game,
    { native: { appDir: f.appDir, present, followGame: edition === 'source' } },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const get = (path, headers = {}) => fetch(origin + path, {
    headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', ...headers },
  });
  return { server, port, origin, state, get };
}

// Memory64 mock runtime retaining high 64-bit BigInt pointers (> 4 GiB) without multi-GiB allocation.
// Also replaces HEAPU8 after each registration to confirm bindArchives never holds a stale view.
function createMemory64Runtime(basePtr, expectedStagingBytes) {
  const decoder = new TextDecoder();
  const registered = [];
  const calls = [];
  const freed = [];
  const pending = { name: null, id: null };
  let generation = 0;

  const module = {
    calls,
    freed,
    registered,
    get HEAPU8() {
      const currentGen = generation;
      return {
        byteLength: Number(basePtr) + expectedStagingBytes,
        set(bytes, offset) {
          assert.equal(currentGen, generation, 'bindArchives wrote through a stale HEAPU8 view');
          const nul = bytes.indexOf(0);
          const text = decoder.decode(nul >= 0 ? bytes.subarray(0, nul) : bytes);
          if (offset === Number(basePtr)) pending.name = text;
          else if (offset === Number(basePtr) + (expectedStagingBytes - 36)) pending.id = text;
          else assert.fail(`unexpected HEAPU8 write offset: ${offset}`);
        },
      };
    },
    _malloc(size) {
      assert.equal(size, expectedStagingBytes, 'unexpected staging buffer size');
      return basePtr;
    },
    _free(ptr) {
      assert.equal(typeof ptr, 'bigint');
      freed.push(ptr);
    },
    _swg_archive_count: () => registered.length,
    _swg_archive_add(namePtr, idPtr, bytes) {
      assert.equal(typeof namePtr, 'bigint');
      assert.equal(typeof idPtr, 'bigint');
      assert.equal(namePtr, basePtr);
      assert.equal(idPtr, basePtr + BigInt(expectedStagingBytes - 36));
      assert.ok(pending.name !== null && pending.id !== null, 'name/id not staged before add');
      calls.push([namePtr, idPtr, bytes]);
      registered.push({ name: pending.name, id: pending.id, bytes });
      pending.name = null;
      pending.id = null;
      generation++;
      return 1;
    },
    _swg_archive_seal: () => registered.length,
  };

  assert.equal(hasArchiveExports(module), true);
  return module;
}

function assertNoHostPaths(bodyText, f) {
  for (const fragment of [f.root, f.appDir, f.gameDir, '/tmp', '/home', '/mnt', '\\']) {
    assert.equal(bodyText.includes(fragment), false, `response leaked host path fragment: ${fragment}`);
  }
}

test('full 64-bit pipeline: synthesize -> generate pins -> gateway boot -> Range slices -> Memory64 bindArchives', async t => {
  const f = makePipelineFixture(t);

  // 1 & 2. Run tools/generate-native-pins.mjs to produce indices.json.
  const pinRun = runPinGenerator(f);
  assert.match(pinRun.stdout, /indices: wrote 4 validated rows/);
  assert.equal(pinRun.stderr, '');

  const pins = parsePins(readFileSync(f.indicesPath, 'utf8'));
  assert.equal(pins.length, 4);
  assert.deepEqual(pins.map(r => [r.name, r.role, r.priority]), [
    ['sku0_client.toc', 'stock', 0],
    [f.wallName, 'stock', 5],
    [f.floorName, 'stock', 8],
    [f.serverName, 'source', 9],
  ]);

  // 3. Boot real gateway() wired to createNativeApp.
  const gw = await startGateway(t, f, { edition: 'source', present: 'draw' });

  // Direct file requests cannot read the pin list or the game's startup files.
  assert.equal((await gw.get('/native/indices.json')).status, 404);
  assert.equal((await gw.get('/native/client.cfg')).status, 404);

  // /native/config.json
  const configRes = await gw.get('/native/config.json');
  assert.equal(configRes.status, 200);
  assert.equal(configRes.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(configRes.headers.get('cross-origin-embedder-policy'), 'require-corp');
  assert.equal(configRes.headers.get('cross-origin-resource-policy'), 'same-origin');
  const configText = await configRes.text();
  assertNoHostPaths(configText, f);
  const config = JSON.parse(configText);
  assert.equal(config.ready, true);
  assert.equal(config.edition, 'source');
  assert.equal(config.entry, 'SwgClient.mjs');
  assert.equal(config.present, 'draw');
  assert.equal(config.archives, true);
  assert.equal(config.udp, `ws://127.0.0.1:${gw.port}/udp`);
  assert.match(config.profileNamespace, /^swg-v1-source-[0-9a-f]{12}$/);
  assert.match(config.bootId, /^[0-9a-f]{32}$/);
  assert.deepEqual(config.args, ['--']);
  assert.deepEqual(config.cfgs, ['client.cfg']);
  const snapshot = await gw.get('/native/cfg/client.cfg', { 'X-SWG-Boot': config.bootId });
  assert.equal(snapshot.status, 200);
  assert.equal(await snapshot.text(), readFileSync(join(f.gameDir, 'client.cfg'), 'utf8'));

  // /native/status.json (read-only snapshot, no bootId).
  const statusRes = await gw.get('/native/status.json');
  assert.equal(statusRes.status, 200);
  const statusText = await statusRes.text();
  assertNoHostPaths(statusText, f);
  const status = JSON.parse(statusText);
  assert.equal(status.ready, true);
  assert.equal(status.edition, 'source');
  assert.equal(status.archivesConfigured, true);
  assert.equal(status.profileNamespace, config.profileNamespace);
  assert.deepEqual(status.args, config.args);
  assert.deepEqual(status.cfgs, config.cfgs);
  assert.equal(status.udp, config.udp);
  assert.equal('bootId' in status, false);

  // /native/udp-stats.json
  const udpRes = await gw.get('/native/udp-stats.json');
  assert.equal(udpRes.status, 200);
  const udpText = await udpRes.text();
  assertNoHostPaths(udpText, f);
  const udpStats = JSON.parse(udpText);
  assert.deepEqual(Object.keys(udpStats).sort(), UDP_STAT_KEYS);
  assert.deepEqual(udpStats, ZERO_UDP_STATS);

  // /native/archive/manifest
  const manifestRes = await gw.get('/native/archive/manifest', {
    'X-SWG-Archive': 'range-v1',
    'X-SWG-Boot': config.bootId,
  });
  assert.equal(manifestRes.status, 200);
  assert.equal(manifestRes.headers.get('content-type'), 'application/json');
  const manifestText = await manifestRes.text();
  assertNoHostPaths(manifestText, f);
  const liveManifest = JSON.parse(manifestText);
  assert.equal(liveManifest.version, 1);
  assert.equal(liveManifest.edition, 'source');
  assert.equal(liveManifest.files.length, 4);
  assert.equal(liveManifest.playerFiles.length, 1);
  assert.deepEqual(liveManifest.files.map(r => r.name).sort(), ['sku0_client.toc', f.wallName, f.floorName, f.serverName].sort());
  assert.deepEqual(liveManifest.playerFiles.map(r => [r.name, r.bytes]), [['defaultLights.iff', 24]]);

  const byArchiveName = new Map(liveManifest.files.map(r => [r.name, r]));

  // Range slices for a TREE archive (header + index region).
  const wallEntry = byArchiveName.get(f.wallName);
  assert.equal(wallEntry.bytes, f.wallTre.bytes);
  const wallHeadSlice = await gw.get(`/native/archive/${wallEntry.id}`, {
    'X-SWG-Archive': 'range-v1',
    Range: `bytes=0-${HEAD_BYTES - 1}`,
  });
  assert.equal(wallHeadSlice.status, 206);
  assert.equal(wallHeadSlice.headers.get('accept-ranges'), 'bytes');
  assert.equal(wallHeadSlice.headers.get('content-range'), `bytes 0-${HEAD_BYTES - 1}/${f.wallTre.bytes}`);
  assert.deepEqual(Buffer.from(await wallHeadSlice.arrayBuffer()), f.wallTre.buf.subarray(0, HEAD_BYTES));

  const wallIdxStart = f.wallTre.indexOffset;
  const wallIdxEnd = f.wallTre.indexOffset + f.wallTre.indexSize - 1;
  const wallIdxSlice = await gw.get(`/native/archive/${wallEntry.id}`, {
    'X-SWG-Archive': 'range-v1',
    Range: `bytes=${wallIdxStart}-${wallIdxEnd}`,
  });
  assert.equal(wallIdxSlice.status, 206);
  assert.equal(wallIdxSlice.headers.get('content-range'), `bytes ${wallIdxStart}-${wallIdxEnd}/${f.wallTre.bytes}`);
  assert.deepEqual(Buffer.from(await wallIdxSlice.arrayBuffer()), f.wallTre.buf.subarray(wallIdxStart, wallIdxEnd + 1));

  // Range slice for the payload of another archive.
  const floorEntry = byArchiveName.get(f.floorName);
  assert.equal(floorEntry.bytes, f.floorTre.bytes);
  const floorSlice = await gw.get(`/native/archive/${floorEntry.id}`, {
    'X-SWG-Archive': 'range-v1',
    Range: 'bytes=36-547',
  });
  assert.equal(floorSlice.status, 206);
  assert.equal(floorSlice.headers.get('content-range'), `bytes 36-547/${f.floorTre.bytes}`);
  assert.deepEqual(Buffer.from(await floorSlice.arrayBuffer()), f.floorTre.buf.subarray(36, 548));

  // Read the complete retail root file.
  const [lightsEntry] = liveManifest.playerFiles;
  const lightsBuf = f.lights;
  const lightsSlice = await gw.get(`/native/archive/${lightsEntry.id}`, {
    'X-SWG-Archive': 'range-v1',
    Range: `bytes=0-${lightsBuf.length - 1}`,
  });
  assert.equal(lightsSlice.status, 206);
  assert.equal(lightsSlice.headers.get('content-range'), `bytes 0-${lightsBuf.length - 1}/${lightsBuf.length}`);
  assert.deepEqual(Buffer.from(await lightsSlice.arrayBuffer()), lightsBuf);

  // A short range may begin beyond MAX_RANGE and extend through the TRE index.
  const tailStart = MAX_RANGE + HEAD_BYTES, tailEnd = floorEntry.bytes - 1;
  assert.ok(tailStart > MAX_RANGE && tailEnd - tailStart < MAX_RANGE);
  const tail = await gw.get(`/native/archive/${floorEntry.id}`, {
    'X-SWG-Archive': 'range-v1',
    Range: `bytes=${tailStart}-${tailEnd}`,
  });
  assert.equal(tail.status, 206);
  assert.equal(tail.headers.get('content-range'), `bytes ${tailStart}-${tailEnd}/${floorEntry.bytes}`);
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), f.floorTre.buf.subarray(tailStart));

  // 4. Bind the live manifest into bindArchives() using Memory64 BigInt pointers (> 4 GiB).
  const basePtr = 0x100000080n;
  const wasm64 = createMemory64Runtime(basePtr, 296); // 260-byte name + 36-byte id with separate files present
  let telemetry = null;
  const mounts = bindArchives(wasm64, liveManifest, info => { telemetry = info; });

  assert.deepEqual(mounts, [
    { name: 'sku0_client.toc', priority: 0 },
    { name: f.wallName, priority: 5 },
    { name: f.floorName, priority: 8 },
    { name: f.serverName, priority: 9 },
  ]);
  for (let i = 1; i < mounts.length; i++) {
    assert.ok(mounts[i - 1].priority < mounts[i].priority, 'mounts must be strictly sorted by priority');
  }
  assert.deepEqual(telemetry, { memory64: true, archiveCount: 5 });
  assert.equal(wasm64.registered.length, 5);
  assert.deepEqual(
    wasm64.registered.map(r => [r.name, r.id, r.bytes]),
    [...liveManifest.files, ...liveManifest.playerFiles].map(r => [r.name, r.id, r.bytes]),
  );
  assert.deepEqual(wasm64.freed, [basePtr]);
});

test('historical edition excludes server archives and separate files and enforces archive protocol guards', async t => {
  const f = makePipelineFixture(t);
  runPinGenerator(f);
  const gw = await startGateway(t, f, { edition: 'historical', present: 'canvas' });

  // Missing X-SWG-Archive header is rejected with 403.
  assert.equal((await gw.get('/native/archive/manifest')).status, 403);

  const manifestRes = await gw.get('/native/archive/manifest', { 'X-SWG-Archive': 'range-v1' });
  assert.equal(manifestRes.status, 200);
  const liveManifest = await manifestRes.json();
  assert.equal(liveManifest.edition, 'historical');
  assert.deepEqual(liveManifest.files.map(r => r.name).sort(), [f.wallName, f.floorName, 'sku0_client.toc']);
  assert.equal('playerFiles' in liveManifest, false);

  // Both ranges fit within this TRE. Only the longer one exceeds the protocol limit.
  const floor = liveManifest.files.find(r => r.name === f.floorName);
  assert.ok(floor.bytes > MAX_RANGE);
  const exact = await gw.get(`/native/archive/${floor.id}`, {
    'X-SWG-Archive': 'range-v1',
    Range: `bytes=0-${MAX_RANGE - 1}`,
  });
  assert.equal(exact.status, 206);
  assert.deepEqual(Buffer.from(await exact.arrayBuffer()), f.floorTre.buf.subarray(0, MAX_RANGE));
  const tooWide = await gw.get(`/native/archive/${floor.id}`, {
    'X-SWG-Archive': 'range-v1',
    Range: `bytes=0-${MAX_RANGE}`,
  });
  assert.equal(tooWide.status, 416);
  assert.equal(tooWide.headers.get('content-range'), `bytes */${floor.bytes}`);

  // Without separate files, bindArchives allocates the compact 132-byte staging buffer (96 + 36).
  const basePtr = 0x100000100n;
  const wasm64 = createMemory64Runtime(basePtr, 132);
  let telemetry = null;
  const mounts = bindArchives(wasm64, liveManifest, info => { telemetry = info; });
  assert.deepEqual(mounts.map(m => m.priority), [0, 5, 8]);
  assert.deepEqual(telemetry, { memory64: true, archiveCount: 3 });
  assert.deepEqual(wasm64.freed, [basePtr]);
});

test('tampering a pinned archive before or after the list is served fails closed with 409', async t => {
  const f = makePipelineFixture(t);
  runPinGenerator(f);

  // Another header than the pinned one: no list is served.
  const changed = Buffer.from(f.wallTre.buf);
  changed[8] ^= 0x01;
  writeFileSync(join(f.gameDir, f.wallName), changed);
  const gwBad = await startGateway(t, f, { edition: 'historical' });
  const badManifest = await gwBad.get('/native/archive/manifest', { 'X-SWG-Archive': 'range-v1' });
  assert.equal(badManifest.status, 409);
  assert.deepEqual(await badManifest.json(), { error: 'archives' });

  // The right file again: served, then one byte changes and the next slice fails closed.
  writeFileSync(join(f.gameDir, f.wallName), f.wallTre.buf);
  const gwOk = await startGateway(t, f, { edition: 'historical' });
  const okManifestRes = await gwOk.get('/native/archive/manifest', { 'X-SWG-Archive': 'range-v1' });
  assert.equal(okManifestRes.status, 200);
  const okManifest = await okManifestRes.json();
  const wallId = okManifest.files.find(r => r.name === f.wallName).id;

  const tamperedTre = Buffer.from(f.wallTre.buf);
  tamperedTre[HEAD_BYTES] ^= 0xff;
  writeFileSync(join(f.gameDir, f.wallName), tamperedTre);

  const badSlice = await gwOk.get(`/native/archive/${wallId}`, {
    'X-SWG-Archive': 'range-v1',
    Range: 'bytes=0-63',
  });
  assert.equal(badSlice.status, 409);
});

test('whole-file pins cross chunk boundaries and expose only the served rows to the browser', async t => {
  const f = makePipelineFixture(t);
  const large = makeTre5('texture/long.dds', { payloadBytes: 1048576 - HEAD_BYTES - 7 });
  writeFileSync(join(f.gameDir, f.wallName), large.buf);
  runPinGenerator(f);
  const existing = parsePins(readFileSync(f.indicesPath, 'utf8'));
  assert.ok(existing.every(row => !Object.hasOwn(row, 'fileSha256')));
  const hash = (source = f.indicesPath, out = f.indicesPath) => spawnSync(process.execPath, [
    PIN_TOOL, '--base-indices', source, '--hash-dir', f.gameDir, '--out-indices', out,
  ], { encoding: 'utf8' });
  const generated = hash();
  assert.equal(generated.status, 0, generated.stderr);
  const text = readFileSync(f.indicesPath, 'utf8');
  const pinned = parsePins(text);
  assert.deepEqual(pinned.map(({ fileSha256, ...row }) => row), existing);
  const expected = new Map([
    ['sku0_client.toc', sha256(f.tocBuf)], [f.wallName, sha256(large.buf)], [f.floorName, sha256(f.floorTre.buf)], [f.serverName, sha256(f.serverTre.buf)],
  ]);
  for (const row of pinned) assert.equal(row.fileSha256, expected.get(row.name));
  assert.notEqual(pinned.find(row => row.name === f.wallName).fileSha256, large.headHash);

  const gw = await startGateway(t, f, { edition: 'historical' });
  const response = await gw.get('/native/archive/manifest', { 'X-SWG-Archive': 'range-v1' });
  assert.equal(response.status, 200);
  const catalog = await response.json();
  assert.equal(catalog.files.length, 3);
  for (const row of catalog.files) {
    assert.notEqual(row.name, f.serverName);
    assert.equal(row.sha256, expected.get(row.name));
    assert.equal('fileSha256' in row, false);
  }

  for (const bad of ['', '0'.repeat(63), 'A'.repeat(64), null, 1, ['a'.repeat(64)]]) {
    assert.throws(() => parsePins(JSON.stringify([{ ...existing[0], fileSha256: bad }])), /invalid archive pin/);
  }
  const file = join(f.gameDir, f.wallName);
  assert.match(hash(f.indicesPath, file).stderr, /overwrite a pinned archive/);
  assert.deepEqual(readFileSync(file), large.buf);
  const clean = join(f.appDir, 'unhashed.json');
  writeFileSync(clean, JSON.stringify(existing));
  for (const [at, source] of [[7, clean], [large.indexOffset + 9, clean], [HEAD_BYTES + 17, f.indicesPath]]) {
    const damaged = Buffer.from(large.buf);
    damaged[at] ^= 1;
    writeFileSync(file, damaged);
    const result = hash(source);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /differs from existing pin/);
    assert.equal(readFileSync(f.indicesPath, 'utf8'), text);
  }
  writeFileSync(file, large.buf.subarray(1));
  assert.match(hash().stderr, /Invalid archive for whole-file pin/);
  assert.equal(readFileSync(f.indicesPath, 'utf8'), text);
});

// Sync access handles can complete fewer bytes than requested. The test store
// forces this on every large request and refuses to publish an open file.
function browserStore({ available = 1e9, step = 32771, stuck = '' } = {}) {
  const files = new Map();
  const active = new Set();
  const published = [];
  const dir = {
    async getFileHandle(name, { create = false } = {}) {
      assert.match(name, /^v1-[0-9a-f]{64}(\.part)?$/);
      if (!files.has(name) && !create) throw Object.assign(Error('missing'), { name: 'NotFoundError' });
      if (!files.has(name)) files.set(name, Buffer.alloc(0));
      return {
        async createSyncAccessHandle({ mode } = {}) {
          assert.equal(active.has(name), false);
          active.add(name);
          const writable = () => {
            assert.notEqual(mode, 'read-only');
            assert.match(name, /\.part$/);
            assert.ok(active.has(name));
          };
          return {
            read(out, { at }) {
              assert.ok(active.has(name));
              if (stuck === 'read') return 0;
              return files.get(name).copy(out, 0, at, at + Math.min(step, out.length));
            },
            write(data, { at }) {
              writable();
              if (stuck === 'write') return 0;
              const bytes = data.subarray(0, step);
              assert.equal(at, files.get(name).length);
              files.set(name, Buffer.concat([files.get(name), bytes]));
              return bytes.length;
            },
            getSize: () => files.get(name).length,
            truncate(n) { writable(); files.set(name, files.get(name).subarray(0, n)); },
            flush() { writable(); if (stuck === 'flush') throw Error('flush'); },
            close() { assert.ok(active.delete(name)); },
          };
        },
        async move(key) {
          assert.ok(!active.has(name));
          assert.equal(name, key + '.part');
          if (stuck === 'move') throw Error('move');
          published.push(key);
          files.set(key, files.get(name));
          files.delete(name);
        },
      };
    },
  };
  const storage = {
    getDirectory: async () => ({
      async getDirectoryHandle(name, opts) {
        assert.equal(name, 'swg-archives');
        assert.deepEqual(opts, { create: true });
        return dir;
      },
    }),
    estimate: async () => ({ quota: available, usage: 0 }),
  };
  return { storage, files, active, published };
}

test('the dedicated worker reads validated slices from the real gateway and skips separate and duplicate files', async t => {
  const f = makePipelineFixture(t);
  const large = makeTre5('texture/room.dds', { payloadBytes: MAX_RANGE + 701 });
  writeFileSync(join(f.gameDir, f.wallName), large.buf);
  runPinGenerator(f);
  const rows = parsePins(readFileSync(f.indicesPath, 'utf8'));
  for (const row of rows) row.fileSha256 = sha256(readFileSync(join(f.gameDir, row.name)));
  writeFileSync(f.indicesPath, JSON.stringify(rows));
  const gw = await startGateway(t, f, { edition: 'historical' });
  const script = await gw.get('/native/native-opfs-import.mjs');
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /text\/javascript/);
  assert.match(await script.text(), /async function importArchives/);
  const res = await gw.get('/native/archive/manifest', { 'X-SWG-Archive': 'range-v1' });
  const { files } = await res.json();
  const store = browserStore();
  const slices = [];
  const request = async (path, init) => {
    assert.match(path, /^\/native\/archive\/[0-9a-f]{32}$/);
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.mode, 'same-origin');
    assert.equal(init.cache, 'no-store');
    slices.push(init.headers.Range);
    return gw.get(path, init.headers);
  };
  const own = { name: 'defaultLights.iff', bytes: 24, id: 'a'.repeat(32) };
  await assert.rejects(importArchives([...files, own], store.storage, request), /Bad archive record/);
  const records = [...files, { ...files[0], name: 'sku1_client.toc', id: 'b'.repeat(32) }];
  assert.equal(await importArchives(records, store.storage, request), 3);
  assert.equal(slices.length, 5);
  assert.ok(slices.includes(`bytes=${MAX_RANGE}-${f.floorTre.bytes - 1}`));
  assert.ok(slices.includes(`bytes=${MAX_RANGE}-${large.bytes - 1}`));
  assert.equal(store.active.size, 0);
  for (const row of files)
    assert.deepEqual(store.files.get('v1-' + row.sha256), readFileSync(join(f.gameDir, row.name)));
  assert.equal(await importArchives(records, store.storage, assert.fail), 3);
  assert.equal(store.published.length, 3);
  assert.equal(store.active.size, 0);
});

function archiveSource(bytes) {
  const sha = sha256(bytes);
  const row = { name: 'data_00.tre', bytes: bytes.length, id: 'a'.repeat(32), sha256: sha };
  const key = 'v1-' + sha;
  const request = async (_, { headers: { Range } }) => {
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(Range);
    return new Response(bytes.subarray(+from, +to + 1), {
      status: 206, headers: {
        'Content-Length': String(to - from + 1),
        'Content-Range': `bytes ${from}-${to}/${bytes.length}`,
      },
    });
  };
  return { row, key, request };
}

test('resuming charges only remaining bytes and checks both the prefix and persisted suffix before rename', async () => {
  const source = Buffer.alloc(MAX_RANGE + 37, 24);
  const { row, key, request } = archiveSource(source);
  const part = key + '.part';
  const store = browserStore({ available: 37 });
  store.files.set(part, source.subarray(0, MAX_RANGE));
  const resume = async (path, init) => {
    assert.equal(init.headers.Range, `bytes=${MAX_RANGE}-${MAX_RANGE + 36}`);
    return request(path, init);
  };
  await assert.rejects(importArchives([row], store.storage, async () => { throw Error('interrupted'); }), /interrupted/);
  assert.equal(store.active.size, 0);
  assert.equal(store.files.get(part).length, MAX_RANGE);
  await importArchives([row], store.storage, resume);
  assert.deepEqual(store.files.get(key), source);
  const other = archiveSource(Buffer.alloc(source.length, 33));
  store.files.set(other.key + '.part', source.subarray(0, MAX_RANGE));
  await assert.rejects(importArchives([other.row], store.storage, other.request), /did not match/);
  assert.equal(store.files.get(other.key + '.part').length, 0);
  assert.equal(store.files.get(key).length, source.length);
  await assert.rejects(importArchives([other.row], store.storage, assert.fail), /Insufficient/);
  assert.deepEqual(store.published, [key]);
  assert.equal(store.active.size, 0);
});

test('archive copy rejects incomplete responses, stalled handles and unverified same-size data', async () => {
  const data = Buffer.from(Array.from({ length: 127 }, (_, i) => i));
  const { row, key, request } = archiveSource(data);
  for (const bad of [
    { ...row, id: '../file' }, { ...row, name: '../file.tre' }, { ...row, name: 'custom.cfg' },
    { ...row, sha256: 'f'.repeat(63) }, { ...row, sha256: null }, { ...row, bytes: -1 },
  ]) await assert.rejects(importArchives([bad], null, assert.fail), /Bad archive/);
  const missing = { ...row, sha256: undefined };
  assert.equal(await importArchives([missing], null, assert.fail), 0);
  for (const stuck of ['read', 'write', 'move', 'flush']) {
    const s = browserStore({ stuck });
    await assert.rejects(importArchives([row], s.storage, request), /stalled|flush|move/);
    assert.equal(s.active.size, 0);
    assert.equal(s.files.has(key), false);
  }
  const headers = { 'Content-Range': 'bytes 0-126/127', 'Content-Length': '127' };
  for (const [status, changes, body] of [
    [200, {}, data], [409, {}, data], [206, { 'Content-Length': '128' }, data],
    [206, { 'Content-Range': 'bytes 0-126/128' }, data], [206, { 'Content-Encoding': 'gzip' }, data],
    [206, {}, data.subarray(0, 126)], [206, {}, Buffer.alloc(127)],
  ]) {
    const s = browserStore();
    const bad = async () => new Response(body, { status, headers: { ...headers, ...changes } });
    await assert.rejects(importArchives([row], s.storage, bad), /slice|did not match/);
    assert.equal(s.active.size, 0);
    assert.equal(s.files.has(key), false);
  }
  for (const size of [36, 55, 56, 63, 64, 65, 120, 127, 128, 129, 257]) {
    const s = browserStore({ step: 11 });
    const payload = Buffer.alloc(size, size & 255);
    const asset = archiveSource(payload);
    s.files.set(asset.key, Buffer.alloc(size));
    s.files.set(asset.key + '.part', Buffer.alloc(size + 1));
    await importArchives([asset.row], s.storage, asset.request);
    assert.deepEqual(s.files.get(asset.key), payload);
    assert.equal(s.active.size, 0);
  }
});

test('Memory64 cache passes a full-width i64 to raw Wasm pins with either malloc ABI', async () => {
  // (func (export "pin") (param i32 i64) (result i32)
  //   local.get 1 i64.const 4294967313 i64.eq)
  const { pin } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.of(
    0, 97, 115, 109, 1, 0, 0, 0,
    1, 7, 1, 0x60, 2, 0x7f, 0x7e, 1, 0x7f,
    3, 2, 1, 0,
    7, 7, 1, 3, 112, 105, 110, 0, 0,
    10, 13, 1, 11, 0, 0x20, 1, 0x42, 0x91, 0x80, 0x80, 0x80, 0x10, 0x51, 0x0b,
  ))).exports;
  const pointer = 0x100000011;
  assert.throws(() => pin(0, pointer), TypeError);
  assert.equal(pin(0, 17n), 0);
  const rows = [{ id: 'a'.repeat(32), name: 'data_00.tre', bytes: 90, sha256: 'b'.repeat(64) }];
  for (const address of [pointer, BigInt(pointer)]) {
    for (const invoke of [pin, (slot, p) => pin(slot, BigInt(p))]) {
      const calls = [];
      const m = {
        _malloc(n) { assert.equal(n, 65); return address; },
        _free(p) { assert.equal(p, address); calls.push('free'); },
        HEAPU8: { byteLength: pointer + 65, set(view, offset) {
          assert.equal(offset, pointer);
          assert.equal(new TextDecoder().decode(view), rows[0].sha256 + '\0');
          calls.push('write');
        } },
        _swg_archive_opfs_pin: invoke,
        _swg_archive_opfs_enable() { calls.push('enable'); return 1; },
      };
      assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), true);
      assert.deepEqual(calls, ['write', 'free', 'enable']);
      calls.length = 0;
      for (const bad of [0, 0n, -1, -1n, 1.1, NaN, Infinity, Number.MAX_SAFE_INTEGER, 1n << 61n, '12']) {
        const invalid = { ...m, _malloc: () => bad, _free() {}, _swg_archive_opfs_pin: assert.fail };
        assert.equal(await attachArchiveCache(invalid, rows, { mode: '1' }), false);
      }
      assert.deepEqual(calls, []);
    }
  }
});

test('Memory64 cache pins preserve catalog indices across heap growth, cancellation and refused pin calls', async () => {
  const pointer = 0x100000011n;
  const records = [0, 1, 2].map(i => ({
    id: String(i).repeat(32), name: `data_${i}.tre`, priority: 2 - i, bytes: 80,
    ...(i === 1 ? {} : { sha256: String(i).repeat(64) }),
  }));
  let epoch = 0, freed = 0, starts = 0, rejectAt = -1;
  const writes = [], pins = [];
  const m = {
    _malloc(size) { assert.equal(size, 65); return pointer; },
    _free(p) { assert.equal(p, pointer); freed++; },
    get HEAPU8() {
      const before = epoch;
      return { byteLength: Number(pointer) + 65, set(bytes, at) {
        assert.equal(epoch, before);
        assert.equal(at, Number(pointer));
        writes.push(new TextDecoder().decode(bytes));
      } };
    },
    _swg_archive_opfs_pin(i, p) {
      assert.equal(p, pointer);
      assert.equal(writes.at(-1), records[i].sha256 + '\0');
      pins.push(i);
      epoch++;
      return rejectAt === i ? 0 : 1;
    },
    _swg_archive_opfs_enable() { starts++; return 1; },
  };
  for (const mode of [undefined, '0', 'true', 'other'])
    assert.equal(await attachArchiveCache(m, records, { mode }), false);
  assert.equal(await attachArchiveCache({ ...m, _swg_archive_opfs_pin: undefined }, records, { mode: '1' }), false);
  assert.equal(await attachArchiveCache(m, [records[1]], { mode: '1' }), false);
  assert.equal(await attachArchiveCache(m, records, { mode: 'import', consent: () => false }), false);
  assert.deepEqual(pins, []);
  assert.equal(await attachArchiveCache(m, records, { mode: '1' }), true);
  assert.deepEqual(pins, [0, 2]);
  assert.equal(freed, 1);
  rejectAt = 2;
  assert.equal(await attachArchiveCache(m, records, { mode: '1' }), false);
  assert.equal(freed, 2);
  assert.equal(starts, 1);
  rejectAt = -1;
  for (const stop of ['ready', 'abort', 'error', 'post', 'decode', 'changed']) {
    const ctl = new AbortController();
    let ended = 0;
    class WorkerTest {
      constructor(url, opts) {
        assert.match(url, /opfs-import\.mjs$/);
        assert.deepEqual(opts, { type: 'module', name: 'native-archive-import' });
      }
      postMessage(rows) {
        assert.deepEqual(rows.map(r => r.index), [0, 2]);
        if (stop === 'post') throw Error('no worker');
        if (stop === 'abort') return ctl.abort();
        if (stop === 'decode') return this.onmessageerror();
        this.onmessage({ data: { type: stop === 'error' ? 'error' : 'ready' } });
      }
      terminate() { ended++; }
    }
    const opt = { mode: 'import', WorkerClass: WorkerTest, signal: ctl.signal,
      consent: bytes => bytes === 160, beforeEnable: () => { if (stop === 'changed') ctl.abort(); } };
    const result = attachArchiveCache(m, records, opt);
    if (['ready', 'changed'].includes(stop)) assert.equal(await result, stop === 'ready');
    else await assert.rejects(result, /interrupted/);
    assert.equal(ended, 1);
  }
  assert.equal(starts, 2);
  assert.equal(freed, 3);
  assert.equal(writes.length, 6);
});

test('fit skips over-budget archives, resumes partials and reuses verified copies without a fresh quota', async () => {
  const store = browserStore();
  const files = [100, 200, 80, 42].map((size, i) => {
    const source = archiveSource(Buffer.alloc(size, 8 + i));
    source.row.id = String(i).repeat(32);
    source.row.name = 'data_' + i + '.tre';
    return source;
  });
  store.files.set(files[1].key, Buffer.alloc(200, 9));
  store.files.set(files[2].key + '.part', Buffer.alloc(60, 10));
  store.storage.estimate = async () => ({
    quota: 322, usage: [...store.files.values()].reduce((s, f) => s + f.length, 0),
  });
  const seen = [], rows = files.map(f => f.row);
  const request = (url, opts) => {
    const file = files.find(f => url.endsWith('/' + f.row.id));
    seen.push([file.row.name, opts.headers.Range]);
    return file.request(url, opts);
  };
  let ready;
  const options = { fit: true, verified: hashes => { ready = hashes; } };
  assert.equal(await importArchives(rows, store.storage, request, undefined, options), 3);
  assert.deepEqual(seen, [['data_2.tre', 'bytes=60-79'], ['data_3.tre', 'bytes=0-41']]);
  assert.deepEqual(ready, rows.slice(1).map(row => row.sha256));
  assert.equal(store.active.size, 0);
  assert.equal(store.files.size, 3);
  assert.equal(await importArchives(rows, store.storage, assert.fail, undefined, options), 3);
  await assert.rejects(importArchives(rows, store.storage, assert.fail), /Insufficient/);
  assert.equal(store.files.size, 3);
  // A wrong digest is never downgraded to a capacity issue.
  const other = browserStore();
  const wrong = { ...rows[0], sha256: '0'.repeat(64) };
  await assert.rejects(importArchives([wrong], other.storage, request, undefined,
    { fit: true, verified: assert.fail }), /did not match/);
  assert.deepEqual(other.published, []);
  assert.equal(other.active.size, 0);
});

test('fit preserves native slots, requires consent and rejects unauthenticated worker selections', async () => {
  const a = 'a'.repeat(64), b = 'b'.repeat(64);
  const files = [a, undefined, b, a].map((sha256, i) => ({
    id: String(i).repeat(32), name: 'patch_' + i + '.tre', bytes: 512, sha256,
  }));
  const calls = [], selection = [];
  const m = {
    HEAPU8: new Uint8Array(100), _malloc: () => 1n, _free() {},
    _swg_archive_opfs_pin(i) { calls.push(i); return 1; },
    _swg_archive_opfs_enable() { calls.push('start'); return 1; },
  };
  let reply, end = 0;
  class Worker {
    postMessage({ mode, rows }) {
      assert.equal(mode, 'fit');
      assert.deepEqual(rows.map(r => r.index), [0, 2, 3]);
      this.onmessage({ data: { type: 'ready', verified: reply } });
    }
    terminate() { end++; }
  }
  const opts = { mode: 'fit', WorkerClass: Worker, onSelection: s => selection.push(s) };
  assert.equal(await attachArchiveCache(m, files, opts), false);
  assert.equal(end, 0);
  opts.consent = bytes => bytes === 1024;
  for (reply of [null, undefined, [a, a], [a, 'X'], { 0: b }, [b, , a]]) {
    await assert.rejects(attachArchiveCache(m, files, opts), /interrupted/);
  }
  assert.equal(end, 6);
  reply = [];
  assert.equal(await attachArchiveCache(m, files, opts), false);
  assert.deepEqual(calls, []);
  reply = [a];
  assert.equal(await attachArchiveCache(m, files, opts), true);
  assert.deepEqual(calls, [0, 3, 'start']);
  assert.deepEqual(selection, [{ eligible: 3, selected: 0 }, { eligible: 3, selected: 2 }]);
  const ctl = new AbortController();
  assert.equal(await attachArchiveCache(m, files, { ...opts, signal: ctl.signal,
    beforeEnable: () => ctl.abort() }), false);
  assert.deepEqual(calls, [0, 3, 'start']);
});
