import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { MAX_RANGE } from '../lib/native-app.js';

const sha = buf => createHash('sha256').update(buf).digest('hex');
const HEX32 = /^[0-9a-f]{32}$/;

function loadOwnMjsRoutes() {
  const src = readFileSync(new URL('../lib/native-app.js', import.meta.url), 'utf8');
  const match = src.match(/const OWN = new Map\(\[([\s\S]*?)\]\);/);
  assert.ok(match, 'failed to locate OWN route map in lib/native-app.js');
  const routes = [];
  const entryRe = /\[\s*'([^']+)'\s*,\s*\[\s*'([^']+)'\s*,\s*'([^']+)'\s*\]\s*\]/g;
  for (const [, name, relFile, type] of match[1].matchAll(entryRe)) {
    if (/^native-[a-z0-9-]+\.mjs$/.test(name)) {
      const bytes = readFileSync(new URL(`../public/${relFile}`, import.meta.url));
      routes.push({ path: `/native/${name}`, name, type, bytes, sha256: sha(bytes) });
    }
  }
  assert.ok(routes.length >= 9, `expected >= 9 OWN native-*.mjs routes, got ${routes.length}`);
  return routes;
}

const OWN_MJS_ROUTES = loadOwnMjsRoutes();

function makeDeterministicBuffer(length, seed) {
  const buf = Buffer.allocUnsafe(length);
  let x = (seed >>> 0) || 1;
  for (let i = 0; i < length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    buf[i] = x & 0xff;
  }
  return buf;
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

function makeFixture(t, { withLoose = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-native-concurrency-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  const game = join(root, 'game');
  mkdirSync(app);
  mkdirSync(game);

  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(app, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));

  const toc = tableHeader(makeDeterministicBuffer(2048, 0x10203041), 'data_00.tre');
  const tre = makeDeterministicBuffer(4096 + MAX_RANGE, 0x51a7b3c9);
  const srcTre = makeDeterministicBuffer(4096, 0x22446688);
  for (const [data, start] of [[tre, 4096], [srcTre, 1024]]) {
    data.write('EERT5000', 0, 'latin1');
    data.writeUInt32LE(start, 12);
    data.writeUInt32LE(100, 20);
    data.writeUInt32LE(28, 28);
  }
  const sourceTre = makeDeterministicBuffer(8192, 0x99aabbcc);

  const archives = new Map([
    ['sku0_client.toc', toc],
    ['data_00.tre', tre],
    ['swgsource_3.0.tre', srcTre],
    ['swgsource_2.0.tre', sourceTre],
  ]);
  for (const [name, buf] of archives) writeFileSync(join(game, name), buf);

  const cfgs = new Map([
    ['client.cfg', Buffer.from('.include "login.cfg"\n[SharedFile]\nmaxSearchPriority=20\nsearchTOC_00_0=sku0_client.toc\nsearchTree_00_1=data_00.tre\nsearchTree_00_20=swgsource_3.0.tre\n')],
    ['login.cfg', Buffer.from('[ClientGame]\nloginServerAddress0=127.0.0.1\n')],
    ['custom.cfg', Buffer.from('[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n')],
    ['unlisted.cfg', Buffer.from('[ClientGraphics]\nscreenWidth=1280\nscreenHeight=720\n')],
    ['ignored.cfg', Buffer.from('[Unused]\nenabled=1\n')],
  ]);
  for (const [name, buf] of cfgs) writeFileSync(join(game, name), buf);

  const pins = [
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha(toc) },
    {
      name: 'data_00.tre',
      role: 'stock',
      priority: null,
      bytes: tre.length,
      head: 36,
      sha256: sha(tre.subarray(0, 36)),
      indexHash: sha(tre.subarray(4096, 4096 + 128)),
    },
    { name: 'swgsource_3.0.tre', role: 'source', priority: 20, bytes: srcTre.length, head: 36, sha256: sha(srcTre.subarray(0, 36)) },
    { name: 'swgsource_2.0.tre', role: 'source', priority: 60, bytes: sourceTre.length, head: 36, sha256: sha(sourceTre.subarray(0, 36)) },
  ];
  writeFileSync(join(app, 'indices.json'), JSON.stringify(pins));

  if (withLoose) {
    const defaultLights = makeDeterministicBuffer(24, 0x0f1e2d3c);
    const uiFile = makeDeterministicBuffer(1024, 0x778899aa);
    mkdirSync(join(game, 'ui'), { recursive: true });
    writeFileSync(join(game, 'defaultLights.iff'), defaultLights);
    writeFileSync(join(game, 'ui/ui_load_test.ui'), uiFile);
    archives.set('defaultLights.iff', defaultLights);
    archives.set('ui/ui_load_test.ui', uiFile);
  }

  return { root, app, game, archives, cfgs };
}

function assertNativeHeaders(headers) {
  const get = name => (typeof headers.get === 'function' ? headers.get(name) : headers[name]);
  assert.equal(get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(get('cross-origin-embedder-policy'), 'require-corp');
  assert.equal(get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(get('cache-control'), 'private, no-store');
}

async function startGateway(t, f, { edition = 'historical', sharedGpu = false } = {}) {
  const state = { ready: true, folder: f.game, edition };
  const game = { requireAssets: async () => ({ edition: state.edition }), status: async () => state };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir: f.app, sharedGpu, followGame: edition === 'source' } });
  let closed = false;
  server.once('close', () => { closed = true; });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    if (!closed) {
      server.closeAllConnections();
      server.close();
    }
  });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const reqFetch = async (path, headers = {}) => {
    const res = await fetch(origin + path, { headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', ...headers } });
    assert.ok(res.status < 500, `${path}: unexpected 5xx status ${res.status}`);
    assertNativeHeaders(res.headers);
    const body = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, body };
  };
  return { server, port, origin, reqFetch };
}

async function closeCleanly(server, { idleSweep = true, timeoutMs = 3000 } = {}) {
  if (idleSweep) server.closeIdleConnections();
  let timer;
  try {
    await Promise.race([
      new Promise((resolve, reject) => server.close(err => (err ? reject(err) : resolve()))),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`server.close() timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function getClose(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: 'GET',
        agent: false,
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
          'Sec-Fetch-Site': 'same-origin',
          Connection: 'close',
          ...headers,
        },
      },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function rangeSlicesFor(buf) {
  const len = buf.length;
  const maxEnd = Math.min(len - 1, MAX_RANGE - 1);
  const mid = Math.floor(len / 2);
  const candidates = [
    [0, 0],
    [0, Math.min(len - 1, 255)],
    [Math.min(137, len - 1), Math.min(len - 1, 4095)],
    [Math.min(mid, len - 1), Math.min(len - 1, mid + Math.min(8191, MAX_RANGE - 1))],
    [Math.max(0, len - 512), len - 1],
    [len - 1, len - 1],
  ];
  if (len >= MAX_RANGE) candidates.push([0, maxEnd]);
  return candidates.filter(([a, b]) => a <= b && b < len && b - a < MAX_RANGE);
}

function assertExactBytes(label, actual, expected) {
  assert.equal(actual.length, expected.length, `${label}: length ${actual.length} != ${expected.length}`);
  assert.equal(sha(actual), sha(expected), `${label}: sha256 mismatch`);
}

function buildArchiveJobs(manifest, archives) {
  const rows = [...manifest.files, ...(manifest.playerFiles ?? [])];
  const jobs = [];
  for (const row of rows) {
    const src = archives.get(row.name);
    assert.ok(src, `missing fixture buffer for ${row.name}`);
    assert.equal(row.bytes, src.length, `${row.name}: manifest length mismatch`);
    for (const [a, b] of rangeSlicesFor(src)) {
      jobs.push({
        name: row.name,
        path: `/native/archive/${row.id}`,
        a,
        b,
        total: src.length,
        expected: src.subarray(a, b + 1),
      });
    }
  }
  return jobs;
}

// Exercise both the standalone and the dedicated gateway. Only the
// dedicated one should serve the five registered shared graphics modules.
const gpuNames = new Set([
  'native-multi-host.mjs', 'native-shared-gl.mjs', 'native-shared-gl-state.mjs',
  'native-shared-gl-pool.mjs', 'native-shared-gl-storage.mjs',
]);
assert.equal(OWN_MJS_ROUTES.filter(r => gpuNames.has(r.name)).length, gpuNames.size);

for (const sharedGpu of [false, true]) {
const mode = sharedGpu ? 'shared: ' : 'standalone: ';
const unavailable = route => !sharedGpu && gpuNames.has(route.name);
const denied = r => {
  assert.equal(r.status, 404);
  assert.deepEqual(JSON.parse(r.body.toString('utf8')), { error: 'missing' });
};

test(mode + 'historical: parallel storm across all native routes preserves bytes, bootId, zero 5xx, and closes cleanly', async t => {
  const f = makeFixture(t);
  const { server, reqFetch } = await startGateway(t, f, { sharedGpu, edition: 'historical' });

  // Cold-start parallel burst on /native/config.json must stabilize to one bootId.
  const coldConfigs = await Promise.all(Array.from({ length: 12 }, () => reqFetch('/native/config.json')));
  const bootIds = new Set();
  for (const r of coldConfigs) {
    assert.equal(r.status, 200);
    const parsed = JSON.parse(r.body.toString('utf8'));
    assert.equal(parsed.ready, true);
    assert.equal(parsed.edition, 'historical');
    assert.match(parsed.bootId, HEX32);
    bootIds.add(parsed.bootId);
  }
  assert.equal(bootIds.size, 1, `cold-start bootId diverged: ${[...bootIds].join(', ')}`);
  const bootId = [...bootIds][0];

  const firstCfg = JSON.parse(coldConfigs[0].body.toString('utf8'));
  const cfgNames = firstCfg.cfgs;
  assert.ok(cfgNames.includes('historical.cfg'));
  const cfgExpected = new Map();
  for (const name of cfgNames) {
    const r = await reqFetch(`/native/cfg/${name}`, { 'X-SWG-Boot': bootId });
    assert.equal(r.status, 200);
    cfgExpected.set(name, r.body);
  }

  const manifestRes = await reqFetch('/native/archive/manifest', { 'X-SWG-Archive': 'range-v1', 'X-SWG-Boot': bootId });
  assert.equal(manifestRes.status, 200);
  const manifest = JSON.parse(manifestRes.body.toString('utf8'));
  assert.equal(manifest.edition, 'historical');
  assert.equal(manifest.playerFiles, undefined);
  const manifestCanonical = manifestRes.body;
  const archiveJobs = buildArchiveJobs(manifest, f.archives);

  // Mixed concurrent storm covering every target route class.
  const tasks = [
    ...Array.from({ length: 16 }, () => async () => {
      const r = await reqFetch('/native/config.json');
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('content-type'), 'application/json');
      assert.equal(JSON.parse(r.body.toString('utf8')).bootId, bootId);
    }),
    ...Array.from({ length: 16 }, () => async () => {
      const r = await reqFetch('/native/status.json');
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('content-type'), 'application/json');
      const status = JSON.parse(r.body.toString('utf8'));
      assert.equal(status.ready, true);
      assert.equal(status.edition, 'historical');
      assert.equal('bootId' in status, false);
    }),
    ...Array.from({ length: 16 }, () => async () => {
      const r = await reqFetch('/native/udp-stats.json');
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('content-type'), 'application/json');
      const stats = JSON.parse(r.body.toString('utf8'));
      assert.deepStrictEqual(Object.keys(stats).sort(), [
        'activeSessions', 'bytesIn', 'bytesOut', 'droppedPackets', 'packetsIn', 'packetsOut', 'rejectedOrigins',
      ]);
    }),
    ...Array.from({ length: 12 }, () => async () => {
      const r = await reqFetch('/native/archive/manifest', { 'X-SWG-Archive': 'range-v1', 'X-SWG-Boot': bootId });
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('content-type'), 'application/json');
      assertExactBytes('/native/archive/manifest', r.body, manifestCanonical);
    }),
    ...archiveJobs.flatMap(job => [0, 1].map(() => async () => {
      const r = await reqFetch(job.path, { 'X-SWG-Archive': 'range-v1', Range: `bytes=${job.a}-${job.b}` });
      assert.equal(r.status, 206);
      assert.equal(r.headers.get('content-type'), 'application/octet-stream');
      assert.equal(r.headers.get('accept-ranges'), 'bytes');
      assert.equal(r.headers.get('content-range'), `bytes ${job.a}-${job.b}/${job.total}`);
      assert.equal(Number(r.headers.get('content-length')), job.expected.length);
      assertExactBytes(`${job.name}[${job.a}-${job.b}]`, r.body, job.expected);
    })),
    ...cfgNames.flatMap(name => {
      const full = cfgExpected.get(name);
      const end = Math.min(full.length - 1, 7);
      return [
        async () => {
          const r = await reqFetch(`/native/cfg/${name}`, { 'X-SWG-Boot': bootId });
          assert.equal(r.status, 200);
          assert.equal(r.headers.get('accept-ranges'), 'bytes');
          assertExactBytes(`/native/cfg/${name}`, r.body, full);
        },
        async () => {
          const r = await reqFetch(`/native/cfg/${name}`, { 'X-SWG-Boot': bootId, Range: `bytes=0-${end}` });
          assert.equal(r.status, 206);
          assert.equal(r.headers.get('content-range'), `bytes 0-${end}/${full.length}`);
          assertExactBytes(`/native/cfg/${name}[0-${end}]`, r.body, full.subarray(0, end + 1));
        },
      ];
    }),
    ...OWN_MJS_ROUTES.flatMap(route => [0, 1, 2].map(() => async () => {
      const r = await reqFetch(route.path);
      if (unavailable(route)) return denied(r);
      assert.equal(r.status, 200, route.path);
      assert.equal(r.headers.get('content-type'), route.type, route.path);
      assert.equal(Number(r.headers.get('content-length')), route.bytes.length, route.path);
      assertExactBytes(route.path, r.body, route.bytes);
    })),
  ];

  await Promise.all(tasks.map(fn => fn()));
  await closeCleanly(server);
});

test(mode + 'with separate game files: parallel multi-wave storm keeps bytes, bootId, and server.close() clean', async t => {
  const f = makeFixture(t, { withLoose: true });
  const { server, reqFetch } = await startGateway(t, f, { sharedGpu, edition: 'source' });

  const cfgRes = await reqFetch('/native/config.json');
  assert.equal(cfgRes.status, 200);
  const cfg = JSON.parse(cfgRes.body.toString('utf8'));
  assert.equal(cfg.edition, 'source');
  assert.match(cfg.bootId, HEX32);
  const { bootId, cfgs: cfgNames } = cfg;
  for (const name of ['client.cfg', 'login.cfg']) {
    assert.ok(cfgNames.includes(name), `expected ${name} in cfgs`);
  }

  const manifestRes = await reqFetch('/native/archive/manifest', { 'X-SWG-Archive': 'range-v1', 'X-SWG-Boot': bootId });
  assert.equal(manifestRes.status, 200);
  const manifest = JSON.parse(manifestRes.body.toString('utf8'));
  assert.equal(manifest.edition, 'source');
  assert.deepEqual(manifest.files.map(row => row.name), ['sku0_client.toc', 'data_00.tre', 'swgsource_3.0.tre']);
  assert.deepEqual(manifest.playerFiles.map(row => [row.name, row.bytes]), [
    ['defaultLights.iff', 24], ['ui/ui_load_test.ui', 1024],
  ]);
  const archiveJobs = buildArchiveJobs(manifest, f.archives);

  for (let wave = 0; wave < 2; wave++) {
    const tasks = [
      ...Array.from({ length: 8 }, () => async () => {
        const r = await reqFetch('/native/config.json');
        assert.equal(r.status, 200);
        assert.equal(JSON.parse(r.body.toString('utf8')).bootId, bootId);
      }),
      ...Array.from({ length: 8 }, () => async () => {
        const r = await reqFetch('/native/status.json');
        assert.equal(r.status, 200);
        assert.equal(JSON.parse(r.body.toString('utf8')).edition, 'source');
      }),
      ...Array.from({ length: 8 }, () => async () => {
        const r = await reqFetch('/native/udp-stats.json');
        assert.equal(r.status, 200);
      }),
      ...Array.from({ length: 6 }, () => async () => {
        const r = await reqFetch('/native/archive/manifest', { 'X-SWG-Archive': 'range-v1', 'X-SWG-Boot': bootId });
        assert.equal(r.status, 200);
        assertExactBytes('/native/archive/manifest', r.body, manifestRes.body);
      }),
      ...archiveJobs.map(job => async () => {
        const r = await reqFetch(job.path, { 'X-SWG-Archive': 'range-v1', Range: `bytes=${job.a}-${job.b}` });
        assert.equal(r.status, 206);
        assert.equal(r.headers.get('content-range'), `bytes ${job.a}-${job.b}/${job.total}`);
        assertExactBytes(`${job.name}[${job.a}-${job.b}]`, r.body, job.expected);
      }),
      ...cfgNames.map(name => async () => {
        const expected = f.cfgs.get(name);
        const r = await reqFetch(`/native/cfg/${name}`, { 'X-SWG-Boot': bootId });
        assert.equal(r.status, 200);
        assertExactBytes(`/native/cfg/${name}`, r.body, expected);
      }),
      ...OWN_MJS_ROUTES.map(route => async () => {
        const r = await reqFetch(route.path);
        if (unavailable(route)) return denied(r);
        assert.equal(r.status, 200, route.path);
        assertExactBytes(route.path, r.body, route.bytes);
      }),
    ];
    await Promise.all(tasks.map(fn => fn()));
  }

  await closeCleanly(server);
});

test(mode + 'mixed valid and invalid concurrent requests yield zero 5xx and zero leaked sockets on close', async t => {
  const f = makeFixture(t);
  const { server, port } = await startGateway(t, f, { sharedGpu, edition: 'historical' });

  const cfgRes = await getClose(port, '/native/config.json');
  assert.equal(cfgRes.status, 200);
  const { bootId } = JSON.parse(cfgRes.body.toString('utf8'));
  const manifestRes = await getClose(port, '/native/archive/manifest', { 'X-SWG-Archive': 'range-v1' });
  assert.equal(manifestRes.status, 200);
  const manifest = JSON.parse(manifestRes.body.toString('utf8'));
  const treRow = manifest.files.find(r => r.name === 'data_00.tre');
  const treBuf = f.archives.get('data_00.tre');

  const requests = [
    ...Array.from({ length: 6 }, () => ({ path: '/native/config.json', status: 200, check: r => assert.equal(JSON.parse(r.body).bootId, bootId) })),
    ...Array.from({ length: 6 }, () => ({ path: '/native/status.json', status: 200 })),
    ...Array.from({ length: 6 }, () => ({ path: '/native/udp-stats.json', status: 200 })),
    ...Array.from({ length: 4 }, () => ({
      path: '/native/archive/manifest',
      headers: { 'X-SWG-Archive': 'range-v1', 'X-SWG-Boot': '0'.repeat(32) },
      status: 409,
    })),
    ...Array.from({ length: 4 }, () => ({
      path: `/native/archive/${treRow.id}`,
      headers: { 'X-SWG-Archive': 'range-v1', Range: `bytes=0-${MAX_RANGE}` },
      status: 416,
    })),
    ...Array.from({ length: 4 }, () => ({
      path: `/native/archive/${treRow.id}`,
      headers: { Range: 'bytes=0-15' },
      status: 403,
    })),
    ...Array.from({ length: 4 }, () => ({
      path: '/native/archive/' + 'f'.repeat(32),
      headers: { 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-15' },
      status: 404,
    })),
    ...Array.from({ length: 4 }, () => ({
      path: '/native/cfg/client.cfg',
      headers: { Range: 'bytes=9999-10000' },
      status: 416,
    })),
    ...Array.from({ length: 4 }, () => ({
      path: `/native/archive/${treRow.id}`,
      headers: { 'X-SWG-Archive': 'range-v1', Range: 'bytes=4096-8191' },
      status: 206,
      check: r => assertExactBytes('tre-slice', r.body, treBuf.subarray(4096, 8192)),
    })),
    ...OWN_MJS_ROUTES.map(route => ({
      path: route.path,
      status: unavailable(route) ? 404 : 200,
      check: unavailable(route) ? denied : r => assertExactBytes(route.path, r.body, route.bytes),
    })),
  ];

  const results = await Promise.all(requests.map(async spec => {
    const res = await getClose(port, spec.path, spec.headers);
    assert.ok(res.status < 500, `${spec.path}: unexpected 5xx status ${res.status}`);
    assertNativeHeaders(res.headers);
    assert.equal(res.status, spec.status, `${spec.path}: expected ${spec.status}, got ${res.status}`);
    if (spec.check) spec.check(res);
    return res;
  }));
  assert.equal(results.length, requests.length);

  // Without calling closeIdleConnections(), Connection: close must leave zero open sockets.
  await closeCleanly(server, { idleSweep: false });
});

}
