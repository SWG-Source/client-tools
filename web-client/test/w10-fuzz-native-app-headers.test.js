import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateway } from '../server.js';
import {
  CFG_NAMES,
  createNativeApp,
  hasDuplicateHeader,
  hasDuplicateHost,
} from '../lib/native-app.js';
import { historicalFiles } from '../lib/native-historical.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const PUBLIC_NATIVE_DIR = join(REPO_ROOT, 'public', 'native');

const OWN_ENTRIES = [
  ['native-audio-zones.mjs', 'audio-zones.mjs', 'text/javascript'],
  ['native-boot.mjs', 'boot.mjs', 'text/javascript'],
  ['native-stock.mjs', 'stock.mjs', 'text/javascript'],
  ['native-frustum-hiz-cull.mjs', 'frustum-hiz-cull.mjs', 'text/javascript'],
  ['native-haptics.mjs', 'haptics.mjs', 'text/javascript'],
  ['native-opfs-import.mjs', 'opfs-import.mjs', 'text/javascript'],
  ['native-profile-import.mjs', 'profile-import.mjs', 'text/javascript'],
  ['native-render-graph-slots.mjs', 'render-graph-slots.mjs', 'text/javascript'],
  ['native-render-graph-v3.mjs', 'render-graph-v3.mjs', 'text/javascript'],
  ['native-render-graph-v4.mjs', 'render-graph-v4.mjs', 'text/javascript'],
  ['native-screenshots.mjs', 'screenshots.mjs', 'text/javascript'],
  ['native-user-files.mjs', 'user-files.mjs', 'text/javascript'],
  ['native.css', 'native.css', 'text/css'],
];

const sha = buf => createHash('sha256').update(buf).digest('hex');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function pick(rng, list) {
  return list[randInt(rng, 0, list.length - 1)];
}

function randHex(rng, len) {
  const chars = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < len; i++) out += chars[randInt(rng, 0, 15)];
  return out;
}

function randomCase(rng, str) {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    out += rng() < 0.5 ? ch.toLowerCase() : ch.toUpperCase();
  }
  return out;
}

function makeMemory64Wasm() {
  const header = [0, 97, 115, 109, 1, 0, 0, 0];
  const item = [3, ...Buffer.from('env'), 6, ...Buffer.from('memory'), 2, 7, 1, 8];
  const section = [2, item.length + 1, 1, ...item];
  return Uint8Array.from([...header, ...section]);
}

function makeFixture(t, { withPins = true, memory64 = false, poisonOwn = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-w10-fuzz-hdr-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);

  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){return "REAL_APP";}\n');
  writeFileSync(join(appDir, 'helper.mjs'), 'export const helper = "HELPER_OK";\n');
  writeFileSync(join(appDir, 'extra.js'), 'window.__extra = "EXTRA_OK";\n');
  writeFileSync(
    join(appDir, 'SwgClient.wasm'),
    memory64 ? makeMemory64Wasm() : Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]),
  );

  const poisonSentinels = new Map();
  if (poisonOwn) {
    for (const [routeName] of OWN_ENTRIES) {
      const sentinel = `POISONED_APPDIR_SHADOW::${routeName}::DO_NOT_SERVE\n`;
      poisonSentinels.set(routeName, sentinel);
      writeFileSync(join(appDir, routeName), sentinel);
    }
  }

  const archive = 'data_000.tre';
  const names = Buffer.from('texture/surface.dds\0');
  const toc = Buffer.alloc(36 + archive.length + 1 + 24 + names.length);
  const at = 36 + archive.length + 1;
  toc.write(' COT1000');
  toc.writeUInt32LE(1, 12);
  toc.writeUInt32LE(at - 36, 32);
  toc.write(archive, 36);
  toc.writeUInt32LE(36, at + 12);
  toc.writeUInt32LE(40, at + 16);
  names.copy(toc, at + 24);
  const tre = Buffer.alloc(76);
  for (let i = 0; i < tre.length; i++) tre[i] = (i * 13 + 7) & 0xff;

  writeFileSync(join(gameDir, 'sku0_client.toc'), toc);
  writeFileSync(join(gameDir, archive), tre);
  writeFileSync(join(gameDir, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n[Client]\nmaxFps=60\n');
  writeFileSync(join(gameDir, 'login.cfg'), '[ClientGame]\nloginServerAddress0=127.0.0.1\n');
  writeFileSync(join(gameDir, 'custom.cfg'), '[ClientGraphics]\nscreenWidth=1280\n');
  writeFileSync(join(gameDir, 'unlisted.cfg'), '[ClientGraphics]\nscreenHeight=720\n');
  writeFileSync(join(gameDir, 'ignored.cfg'), '[Unused]\nvalue=1\n');

  const pins = [
    {
      name: 'sku0_client.toc',
      role: 'stock',
      priority: 0,
      bytes: toc.length,
      head: toc.length,
      sha256: sha(toc),
    },
    {
      name: archive,
      role: 'stock',
      priority: null,
      bytes: tre.length,
      head: 36,
      sha256: sha(tre.subarray(0, 36)),
    },
  ];
  if (withPins) {
    writeFileSync(join(appDir, 'indices.json'), JSON.stringify(pins));
  }
  return { root, appDir, gameDir, toc, tre, pins, poisonSentinels };
}

function rawHttp(port, path, { method = 'GET', headers = [] } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, method, path, setHost: false, headers },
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
    req.on('error', reject);
    req.end();
  });
}

function assertNativeSecurityHeaders(headers, context = '') {
  assert.equal(headers['cross-origin-opener-policy'], 'same-origin', `${context}: COOP`);
  assert.equal(headers['cross-origin-embedder-policy'], 'require-corp', `${context}: COEP`);
  assert.equal(headers['cross-origin-resource-policy'], 'same-origin', `${context}: CORP`);
  assert.equal(headers['x-content-type-options'], 'nosniff', `${context}: nosniff`);
  assert.equal(headers['referrer-policy'], 'no-referrer', `${context}: referrer-policy`);
  assert.equal(headers['cache-control'], 'private, no-store', `${context}: cache-control`);
  assert.match(String(headers['content-security-policy'] ?? ''), /default-src 'none'/, `${context}: CSP`);
}

async function startServer(t, { appDir, gameDir, edition = 'historical', ready = true, coverage } = {}) {
  const state = { ready, folder: gameDir, edition };
  let statusCalls = 0;
  const game = {
    requireAssets: async () => ({ edition: state.edition }),
    status: async () => { statusCalls++; return state; },
  };
  const server = gateway(
    { host: '127.0.0.1', port: 41002 },
    game,
    { native: { appDir, coverage } },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  const port = server.address().port;
  return {
    state,
    port,
    host: `127.0.0.1:${port}`,
    origin: `http://127.0.0.1:${port}`,
    getStatusCalls: () => statusCalls,
    resetStatusCalls: () => { statusCalls = 0; },
  };
}

function makeMockReqRes({ url, port = 8787, headers = {}, rawHeaders, method = 'GET', destroyed = false } = {}) {
  let writeHeadCalls = 0;
  let endCalls = 0;
  let status = null;
  let resHeaders = {};
  const chunks = [];
  const res = new EventEmitter();
  res.destroyed = destroyed;
  res.headersSent = false;
  res.writableEnded = false;
  res.writeHead = (code, h = {}) => {
    writeHeadCalls++;
    status = code;
    res.headersSent = true;
    resHeaders = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v)]));
  };
  res.end = data => {
    endCalls++;
    res.writableEnded = true;
    if (data !== undefined) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
    res.emit('finish');
  };
  res.destroy = () => { res.destroyed = true; };
  const builtRaw = rawHeaders ?? [
    'Host', `127.0.0.1:${port}`,
    ...Object.entries(headers).flatMap(([k, v]) => [k, String(v)]),
  ];
  const req = {
    url,
    method,
    socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: port },
    headers: { host: `127.0.0.1:${port}`, ...headers },
    rawHeaders: builtRaw,
    complete: true,
  };
  return {
    req,
    res,
    get writeHeadCalls() { return writeHeadCalls; },
    get endCalls() { return endCalls; },
    get status() { return status; },
    get resHeaders() { return resHeaders; },
    get body() { return Buffer.concat(chunks); },
  };
}

function refCountHeader(rawHeaders, target) {
  if (!Array.isArray(rawHeaders) || typeof target !== 'string') return false;
  const lower = target.toLowerCase();
  let count = 0;
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (typeof rawHeaders[i] === 'string' && rawHeaders[i].toLowerCase() === lower) {
      count++;
      if (count > 1) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// 1. hasDuplicateHeader / hasDuplicateHost unit + HTTP wire fuzzing
// ---------------------------------------------------------------------------

test('W10-FUZZ/1a: Mulberry32 unit oracle fuzz on hasDuplicateHeader & hasDuplicateHost (600 trials)', () => {
  const rng = mulberry32(0x10c10001);
  const pool = [
    'host', 'x-swg-boot', 'x-swg-archive', 'range', 'origin', 'sec-fetch-site',
    'accept', 'content-length', '__proto__', 'constructor', 'toString', 'hasOwnProperty',
    '', 'x-swg-boot ', ' x-swg-boot', '\u017f', 'x-\u017fwg-boot',
  ];
  const nonStrings = [null, undefined, 0, 42, {}, [], true, Symbol('hdr')];

  for (let trial = 0; trial < 600; trial++) {
    const mode = randInt(rng, 0, 12);
    let raw;
    if (mode === 0) {
      raw = pick(rng, [null, undefined, 'host', 123, { length: 4, 0: 'host', 2: 'host' }]);
    } else {
      const pairs = randInt(rng, 0, 14);
      raw = [];
      for (let i = 0; i < pairs; i++) {
        const key = rng() < 0.15 ? pick(rng, nonStrings) : randomCase(rng, pick(rng, pool));
        const val = rng() < 0.1 ? pick(rng, nonStrings) : randHex(rng, randInt(rng, 0, 8));
        raw.push(key, val);
      }
      // Occasionally append dangling odd key with no value.
      if (rng() < 0.25) raw.push(randomCase(rng, pick(rng, pool)));
      // Occasionally punch sparse hole.
      if (raw.length >= 2 && rng() < 0.2) delete raw[randInt(rng, 0, raw.length - 1)];
    }

    const target = rng() < 0.12 ? pick(rng, nonStrings) : randomCase(rng, pick(rng, pool));
    const expected = refCountHeader(raw, target);
    const actual = hasDuplicateHeader({ rawHeaders: raw }, target);
    assert.equal(actual, expected, `trial ${trial}: target=${String(target)}`);

    assert.equal(
      hasDuplicateHost({ rawHeaders: raw }),
      refCountHeader(raw, 'host'),
      `trial ${trial}: hasDuplicateHost mismatch`,
    );
  }
});

test('W10-FUZZ/1b: Mulberry32 HTTP wire fuzz on duplicate header rejection and precedence (180 requests)', async t => {
  const rng = mulberry32(0x10c10002);
  const f = makeFixture(t, { withPins: true });
  const { port, host } = await startServer(t, { appDir: f.appDir, gameDir: f.gameDir });

  // Commit a real bootId & manifest id so valid non-duplicate requests can reach handlers.
  const cfgRes = await rawHttp(port, '/native/config.json', { headers: ['Host', host] });
  assert.equal(cfgRes.status, 200);
  const bootId = JSON.parse(cfgRes.body.toString('utf8')).bootId;

  const manifestRes = await rawHttp(port, '/native/archive/manifest', {
    headers: ['Host', host, 'X-SWG-Archive', 'range-v1', 'X-SWG-Boot', bootId],
  });
  assert.equal(manifestRes.status, 200);
  const fileId = JSON.parse(manifestRes.body.toString('utf8')).files[0].id;

  const paths = [
    '/native/',
    '/native/config.json',
    '/native/status.json',
    '/native/udp-stats.json',
    '/native/native-profile-import.mjs',
    '/native/native-user-files.mjs',
    '/native/terrain.cfg',
    '/native/materials.cfg',
    '/native/cfg/client.cfg',
    '/native/archive/manifest',
    `/native/archive/${fileId}`,
  ];
  const guarded = ['x-swg-boot', 'x-swg-archive', 'range'];
  const badMethods = ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'];

  for (let i = 0; i < 180; i++) {
    const path = pick(rng, paths);
    const scenario = randInt(rng, 0, 5);
    const headers = ['Host', host];
    let method = 'GET';
    let expectStatus = null;

    if (scenario === 0) {
      // Duplicate one or more guarded headers with randomized casing.
      const dupCount = randInt(rng, 1, 3);
      for (let d = 0; d < dupCount; d++) {
        const h = pick(rng, guarded);
        const v1 = h === 'x-swg-archive' ? 'range-v1' : h === 'range' ? 'bytes=0-1' : bootId;
        const v2 = h === 'x-swg-archive' ? 'range-v1' : h === 'range' ? 'bytes=0-2' : randHex(rng, 32);
        headers.push(randomCase(rng, h), v1, randomCase(rng, h), v2);
      }
      expectStatus = 400;
    } else if (scenario === 1) {
      // Duplicate Host header -> 400 invalid.
      headers.push(randomCase(rng, 'host'), host);
      expectStatus = 400;
    } else if (scenario === 2) {
      // Precedence: 403 origin beats duplicate headers.
      headers.push('Sec-Fetch-Site', 'cross-site');
      const h = pick(rng, guarded);
      headers.push(randomCase(rng, h), 'a', randomCase(rng, h), 'b');
      expectStatus = 403;
    } else if (scenario === 3) {
      // Precedence: 405 method beats duplicate guarded headers.
      method = pick(rng, badMethods);
      const h = pick(rng, guarded);
      headers.push(randomCase(rng, h), 'a', randomCase(rng, h), 'b');
      expectStatus = 405;
    } else if (scenario === 4) {
      // Duplicate Host beats bad Origin/Method? Let's verify exact line order in nativeRoute:
      // hasDuplicateHost (515) < host/origin/site check (516-518) < method check (519).
      method = pick(rng, badMethods);
      headers.push(randomCase(rng, 'host'), host);
      expectStatus = 400;
    } else {
      // Single valid headers only -> must never produce 400.
      if (rng() < 0.7) headers.push(randomCase(rng, 'x-swg-boot'), bootId);
      if (rng() < 0.7) headers.push(randomCase(rng, 'x-swg-archive'), 'range-v1');
      if (rng() < 0.5 && path !== '/native/archive/manifest') headers.push(randomCase(rng, 'range'), 'bytes=0-0');
    }

    const res = await rawHttp(port, path, { method, headers });
    assertNativeSecurityHeaders(res.headers, `req#${i} ${method} ${path} scen=${scenario}`);
    if (expectStatus !== null) {
      assert.equal(res.status, expectStatus, `req#${i} ${method} ${path} scen=${scenario}`);
      if (expectStatus === 400) {
        assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'invalid' });
      }
    } else {
      assert.notEqual(res.status, 400, `req#${i} single headers must not trigger 400 on ${path}`);
    }
  }
});

// ---------------------------------------------------------------------------
// 2. x-swg-boot probe semantics on /native/config.json & /native/archive/manifest
// ---------------------------------------------------------------------------

test('W10-FUZZ/2a: Mulberry32 stateful fuzz on x-swg-boot probes for config.json, status.json, and manifest (240 ops)', async t => {
  const rng = mulberry32(0x10c10003);
  const f = makeFixture(t, { withPins: true, memory64: true });
  const srv = await startServer(t, { appDir: f.appDir, gameDir: f.gameDir, edition: 'historical' });

  let committedBootId = null;
  let committedFolder = null;
  let committedClientCfg = null;
  let staleBootIds = [];
  let clientVersion = 0;

  const currentClientText = () =>
    `[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n[Client]\nmaxFps=${60 + clientVersion}\n`;
  const other = f.gameDir + '-other';
  cpSync(f.gameDir, other, { recursive: true });
  t.after(() => rmSync(other, { recursive: true, force: true }));
  const writeClient = () => { for (const folder of [f.gameDir, other]) writeFileSync(join(folder, 'client.cfg'), currentClientText()); };
  writeClient();

  const makeProbeValue = () => {
    const kind = randInt(rng, 0, 8);
    if (kind === 0 && committedBootId) return committedBootId;
    if (kind === 1 && committedBootId) return committedBootId.toUpperCase();
    // RFC 9110: Node's HTTP parser trims leading/trailing OWS on header values,
    // so test embedded whitespace instead (which is never trimmed on the wire).
    if (kind === 2 && committedBootId) return `${committedBootId.slice(0, 16)} ${committedBootId.slice(16)}`;
    if (kind === 3 && staleBootIds.length) return pick(rng, staleBootIds);
    if (kind === 4) return '';
    if (kind === 5) return 'undefined';
    if (kind === 6) return 'null';
    if (kind === 7 && committedBootId) return `${committedBootId},${committedBootId}`;
    return randHex(rng, pick(rng, [8, 31, 32, 33, 64]));
  };

  for (let step = 0; step < 240; step++) {
    const op = randInt(rng, 0, 7);

    if (op === 0) {
      // Unheadered config.json: commits or rotates iff snapshot changed.
      const res = await rawHttp(srv.port, '/native/config.json', { headers: ['Host', srv.host] });
      assert.equal(res.status, 200);
      const body = JSON.parse(res.body.toString('utf8'));
      if (!srv.state.ready) {
        assert.deepEqual(body, { ready: false, edition: null, profileNamespace: null });
        committedBootId = null;
        committedFolder = null;
        committedClientCfg = null;
      } else {
        assert.equal(body.ready, true);
        assert.equal(body.edition, 'historical');
        assert.match(body.bootId, /^[a-f0-9]{32}$/);
        assert.equal(body.memory64, true);
        const sameSnap = committedFolder === srv.state.folder && committedClientCfg === currentClientText();
        if (sameSnap && committedBootId) {
          assert.equal(body.bootId, committedBootId, `step ${step}: identical snapshot must keep bootId`);
        } else if (committedBootId && body.bootId !== committedBootId) {
          staleBootIds.push(committedBootId);
        }
        committedBootId = body.bootId;
        committedFolder = srv.state.folder;
        committedClientCfg = currentClientText();
      }
    } else if (op === 1 || op === 2) {
      // Headered config.json probe: MUST never mint or rotate bootId.
      const probe = makeProbeValue();
      const res = await rawHttp(srv.port, '/native/config.json', {
        headers: ['Host', srv.host, randomCase(rng, 'x-swg-boot'), probe],
      });
      assert.equal(res.status, 200);
      const body = JSON.parse(res.body.toString('utf8'));
      if (!srv.state.ready) {
        assert.deepEqual(body, { ready: false, edition: null, profileNamespace: null });
        committedBootId = null;
        committedFolder = null;
        committedClientCfg = null;
      } else {
        assert.equal(body.ready, true);
        assert.equal(body.edition, 'historical');
        const folderChanged = committedFolder !== null && committedFolder !== srv.state.folder;
        if (folderChanged) {
          // selection() cleared packet when the folder changes.
          committedBootId = null;
          committedFolder = null;
          committedClientCfg = null;
        }
        const shouldMatch =
          committedBootId !== null &&
          probe === committedBootId &&
          committedFolder === srv.state.folder &&
          committedClientCfg === currentClientText();
        if (shouldMatch) {
          assert.equal(body.bootId, committedBootId, `step ${step}: exact probe should echo bootId`);
          assert.equal(body.memory64, true, `step ${step}: exact probe should echo memory64`);
        } else {
          assert.equal('bootId' in body, false, `step ${step}: mismatched probe (${probe}) leaked bootId`);
          assert.equal('memory64' in body, false, `step ${step}: mismatched probe (${probe}) leaked memory64`);
        }
      }
    } else if (op === 3) {
      // status.json with x-swg-boot must never mint, rotate, or leak bootId.
      const probe = makeProbeValue();
      const res = await rawHttp(srv.port, '/native/status.json', {
        headers: ['Host', srv.host, randomCase(rng, 'x-swg-boot'), probe],
      });
      assert.equal(res.status, 200);
      const body = JSON.parse(res.body.toString('utf8'));
      assert.equal('bootId' in body, false, `step ${step}: status.json must never include bootId`);
      assert.equal('memory64' in body, false, `step ${step}: status.json must never include memory64`);
      if (!srv.state.ready || (committedFolder && committedFolder !== srv.state.folder)) {
        committedBootId = null;
        committedFolder = null;
        committedClientCfg = null;
      }
    } else if (op === 4) {
      // archive/manifest with x-swg-boot: mismatch must return binary 409 with zero status calls.
      const probe = makeProbeValue();
      srv.resetStatusCalls();
      const res = await rawHttp(srv.port, '/native/archive/manifest', {
        headers: [
          'Host', srv.host,
          'X-SWG-Archive', 'range-v1',
          randomCase(rng, 'x-swg-boot'), probe,
        ],
      });
      const exactMatch = committedBootId !== null && probe === committedBootId;
      if (!exactMatch) {
        assert.equal(res.status, 409, `step ${step}: manifest mismatch (${probe}) must 409`);
        assert.equal(res.headers['content-type'], 'application/octet-stream');
        assert.equal(res.body.length, 0);
        assert.equal(srv.getStatusCalls(), 0, `step ${step}: currentCatalog() must not run on mismatch`);
      } else {
        if (!srv.state.ready || committedFolder !== srv.state.folder) {
          assert.equal(res.status, 409);
          assert.equal(res.headers['content-type'], 'application/octet-stream');
          committedBootId = null;
          committedFolder = null;
          committedClientCfg = null;
        } else {
          assert.equal(res.status, 200);
          assert.equal(JSON.parse(res.body.toString('utf8')).edition, 'historical');
        }
      }
    } else if (op === 5) {
      // Mutate client.cfg on disk.
      clientVersion++;
      writeClient();
    } else if (op === 6) {
      // Choose the other folder.
      srv.state.folder = srv.state.folder === other ? f.gameDir : other;
    } else {
      // Toggle ready.
      srv.state.ready = rng() > 0.2;
    }
  }
});

test('W10-FUZZ/2b: archive manifest without pins rejects mismatched x-swg-boot before currentCatalog() & checks Range', async t => {
  const rng = mulberry32(0x10c10004);
  const f = makeFixture(t, { withPins: false });
  const srv = await startServer(t, { appDir: f.appDir, gameDir: f.gameDir });

  const probes = ['', 'undefined', 'null', '0'.repeat(32), 'f'.repeat(32), 'A'.repeat(32), 'not-hex'];
  for (let i = 0; i < 40; i++) {
    const probe = i < probes.length ? probes[i] : randHex(rng, randInt(rng, 0, 48));
    srv.resetStatusCalls();
    const res = await rawHttp(srv.port, '/native/archive/manifest', {
      headers: ['Host', srv.host, 'X-SWG-Archive', 'range-v1', randomCase(rng, 'x-swg-boot'), probe],
    });
    assert.equal(res.status, 409, `probe=${JSON.stringify(probe)}`);
    assert.equal(res.headers['content-type'], 'application/octet-stream');
    assert.equal(res.body.length, 0);
    assert.equal(srv.getStatusCalls(), 0, `currentCatalog() called for probe=${JSON.stringify(probe)}`);
  }

  // Missing X-SWG-Archive -> 403 binary before x-swg-boot check.
  srv.resetStatusCalls();
  const noArch = await rawHttp(srv.port, '/native/archive/manifest', {
    headers: ['Host', srv.host, 'X-SWG-Boot', '0'.repeat(32)],
  });
  assert.equal(noArch.status, 403);
  assert.equal(noArch.headers['content-type'], 'application/octet-stream');
  assert.equal(srv.getStatusCalls(), 0);

  // Non-empty Range header on manifest -> 416 binary before currentCatalog().
  for (const r of ['bytes=0-0', 'bytes=0-1', 'bytes=-1', 'invalid']) {
    srv.resetStatusCalls();
    const res = await rawHttp(srv.port, '/native/archive/manifest', {
      headers: ['Host', srv.host, 'X-SWG-Archive', 'range-v1', 'Range', r],
    });
    assert.equal(res.status, 416, `Range: ${r}`);
    assert.equal(res.headers['content-type'], 'application/octet-stream');
    assert.equal(srv.getStatusCalls(), 0);
  }
});

test('W10-FUZZ/2c: empty Range header on /native/archive/manifest returns 416', async t => {
  const f = makeFixture(t, { withPins: true });
  const srv = await startServer(t, { appDir: f.appDir, gameDir: f.gameDir });
  const res = await rawHttp(srv.port, '/native/archive/manifest', {
    headers: ['Host', srv.host, 'X-SWG-Archive', 'range-v1', 'Range', ''],
  });
  assert.equal(res.status, 416, `expected 416 for empty Range header, got ${res.status}`);
});

test('W10-FUZZ/2d: Mulberry32 async race fuzz on manifest post-catalog bootId rechecks (30 trials)', async t => {
  const rng = mulberry32(0x10c10005);
  for (let trial = 0; trial < 30; trial++) {
    const f = makeFixture(t, { withPins: true, memory64: true });
    const other = f.gameDir + '-other';
    cpSync(f.gameDir, other, { recursive: true });
    t.after(() => rmSync(other, { recursive: true, force: true }));
    const raceMode = pick(rng, ['none', 'folder', 'client.cfg', 'gone']);
    let left = Infinity;   // answers until the change
    let coverageStarts = 0;
    let lastCoverageManifest = null;
    const coverage = {
      start(_c, _r, manifest) { coverageStarts++; lastCoverageManifest = manifest; },
      read() {},
      report() { return ''; },
    };
    const route = createNativeApp({
      appDir: f.appDir,
      game: {
        status: async () => {
          if (left-- > 0) return { ready: true, folder: f.gameDir };
          if (raceMode === 'client.cfg') {
            left = Infinity;
            writeFileSync(join(f.gameDir, 'client.cfg'), `[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n;r=${trial}\n`);
            const rot = makeMockReqRes({ url: '/native/config.json' });
            await route(rot.req, rot.res);
            return { ready: true, folder: f.gameDir };
          }
          return raceMode === 'gone' ? { ready: false } : { ready: true, folder: other };
        },
      },
      coverage,
    });
    t.after(() => route.close());   // it keeps archives open for the next read

    const cfg = makeMockReqRes({ url: '/native/config.json' });
    await route(cfg.req, cfg.res);
    assert.equal(cfg.status, 200);
    const { bootId } = JSON.parse(cfg.body.toString('utf8'));

    if (raceMode !== 'none') left = 0;
    const m = makeMockReqRes({
      url: '/native/archive/manifest',
      headers: { 'x-swg-archive': 'range-v1', 'x-swg-boot': bootId },
    });
    await route(m.req, m.res);

    if (raceMode === 'none') {
      assert.equal(m.status, 200, `trial ${trial}: expected 200`);
      assert.equal(coverageStarts, 1, `trial ${trial}: coverage.start must fire once`);
      assert.ok(Buffer.isBuffer(lastCoverageManifest) && lastCoverageManifest.equals(m.body));
    } else {
      assert.equal(m.status, 409, `trial ${trial} (${raceMode}): expected 409`);
      assert.match(m.resHeaders['content-type'], /^application\/(json|octet-stream)$/);
      assert.equal(coverageStarts, 0, `trial ${trial} (${raceMode}): coverage.start must not fire on race 409`);
    }
  }
});

// ---------------------------------------------------------------------------
// 3. Unheadered /native/cfg/* never mints or rotates packet.bootId
// ---------------------------------------------------------------------------

test('W10-FUZZ/3: Mulberry32 stateful fuzz on unheadered /native/cfg/* non-rotation (220 ops)', async t => {
  const rng = mulberry32(0x10c10006);
  const f = makeFixture(t, { withPins: true });
  const srv = await startServer(t, { appDir: f.appDir, gameDir: f.gameDir, edition: 'historical' });

  const cfgPath = name => join(f.gameDir, name);
  const makeCfgText = (name, ver) =>
    name === 'client.cfg'
      ? `[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n[Client]\nver=${ver}\n`
      : `[Section]\nkey=${name}:${ver}\n`;

  let diskVer = 1;
  writeFileSync(cfgPath('client.cfg'), makeCfgText('client.cfg', diskVer));
  writeFileSync(cfgPath('login.cfg'), makeCfgText('login.cfg', diskVer));

  const mutableNames = ['client.cfg', 'login.cfg', 'options.cfg', 'user.cfg'];
  const sourceExcludedNames = ['custom.cfg', 'unlisted.cfg', 'ignored.cfg'];
  const fixedDisplayInputs = new Map([
    ['custom.cfg', readFileSync(cfgPath('custom.cfg'))],
    ['unlisted.cfg', readFileSync(cfgPath('unlisted.cfg'))],
    ['ignored.cfg', readFileSync(cfgPath('ignored.cfg'))],
  ]);
  const diskContents = new Map([
    ['client.cfg', Buffer.from(makeCfgText('client.cfg', diskVer))],
    ['login.cfg', Buffer.from(makeCfgText('login.cfg', diskVer))],
  ]);
  const expectedFiles = rawMap => historicalFiles(new Map([...fixedDisplayInputs, ...rawMap]), f.pins);

  const makeRange = len => {
    const mode = randInt(rng, 0, 7);
    if (mode === 0) return { header: null, valid: true, start: 0, end: len - 1, partial: false };
    // Filtering a config can leave zero bytes. No byte range can cover that file.
    if (len === 0) return { header: 'bytes=0-', valid: false };
    if (mode === 1) {
      const a = randInt(rng, 0, Math.max(0, len - 1));
      const b = randInt(rng, a, Math.max(0, len - 1));
      return { header: `bytes=${a}-${b}`, valid: true, start: a, end: b, partial: true };
    }
    if (mode === 2) {
      const a = randInt(rng, 0, Math.max(0, len - 1));
      return { header: `bytes=${a}-`, valid: true, start: a, end: len - 1, partial: true };
    }
    if (mode === 3) {
      const n = randInt(rng, 1, len + 5);
      return { header: `bytes=-${n}`, valid: true, start: Math.max(0, len - n), end: len - 1, partial: true };
    }
    if (mode === 4) return { header: 'bytes=-0', valid: false };
    if (mode === 5) return { header: `bytes=${len + 10}-${len + 20}`, valid: false };
    if (mode === 6) return { header: '', valid: false };
    return { header: 'bytes=5-2', valid: false };
  };

  // Phase A: pre-commit unheadered reads must NEVER mint packet.
  const preExpected = expectedFiles(diskContents);
  for (let i = 0; i < 40; i++) {
    const name = pick(rng, [...CFG_NAMES, 'historical.cfg']);
    const headers = ['Host', srv.host];
    const expected = preExpected.get(name);
    const range = expected ? makeRange(expected.length) : { header: null, valid: true };
    if (range.header !== null) headers.push(randomCase(rng, 'range'), range.header);

    const res = await rawHttp(srv.port, `/native/cfg/${name}`, { headers });
    if (!expected) {
      assert.equal(res.status, 404, `pre-commit missing ${name}`);
    } else if (!range.valid) {
      assert.equal(res.status, 416, `pre-commit invalid range ${range.header}`);
    } else {
      assert.equal(res.status, range.partial ? 206 : 200);
      assert.ok(res.body.equals(expected.subarray(range.start, range.end + 1)));
    }
  }
  const probePre = await rawHttp(srv.port, '/native/config.json', {
    headers: ['Host', srv.host, 'X-SWG-Boot', 'a'.repeat(32)],
  });
  assert.equal('bootId' in JSON.parse(probePre.body.toString('utf8')), false, 'unheadered cfg reads must not mint packet');

  // Phase B: commit bootId and snapshot expected historicalFiles output.
  const commit = await rawHttp(srv.port, '/native/config.json', { headers: ['Host', srv.host] });
  const { bootId } = JSON.parse(commit.body.toString('utf8'));
  const frozenSnapshot = expectedFiles(diskContents);

  for (let step = 0; step < 180; step++) {
    const op = randInt(rng, 0, 5);
    if (op === 0) {
      // Mutate a cfg on disk.
      const name = pick(rng, mutableNames);
      diskVer++;
      const buf = Buffer.from(makeCfgText(name, diskVer));
      writeFileSync(cfgPath(name), buf);
      diskContents.set(name, buf);
    } else if (op === 1) {
      // Delete an optional cfg on disk.
      const name = pick(rng, ['options.cfg', 'user.cfg']);
      if (diskContents.has(name)) {
        unlinkSync(cfgPath(name));
        diskContents.delete(name);
      }
    } else if (op === 2 || op === 3) {
      // Unheadered GET /native/cfg/*: serves live disk snapshot, MUST NOT rotate packet.
      const name = pick(rng, [...mutableNames, ...sourceExcludedNames, 'historical.cfg']);
      const live = expectedFiles(diskContents).get(name);
      const headers = ['Host', srv.host];
      const range = live ? makeRange(live.length) : { header: null, valid: true };
      if (range.header !== null) headers.push(randomCase(rng, 'range'), range.header);
      const res = await rawHttp(srv.port, `/native/cfg/${name}`, { headers });
      if (!live) {
        assert.equal(res.status, 404, `step ${step}: missing live ${name}`);
      } else if (!range.valid) {
        assert.equal(res.status, 416, `step ${step}: invalid live range ${range.header}`);
      } else {
        assert.equal(res.status, range.partial ? 206 : 200);
        assert.ok(res.body.equals(live.subarray(range.start, range.end + 1)), `step ${step}: live mismatch ${name}`);
      }
    } else if (op === 4) {
      // Headered GET /native/cfg/* with original bootId: MUST still serve frozen snapshot!
      const name = pick(rng, [...mutableNames, 'historical.cfg']);
      const frozen = frozenSnapshot.get(name);
      const headers = ['Host', srv.host, randomCase(rng, 'x-swg-boot'), bootId];
      const range = frozen ? makeRange(frozen.length) : { header: null, valid: true };
      if (range.header !== null) headers.push(randomCase(rng, 'range'), range.header);
      const res = await rawHttp(srv.port, `/native/cfg/${name}`, { headers });
      if (!frozen) {
        assert.equal(res.status, 404, `step ${step}: frozen missing ${name}`);
      } else if (!range.valid) {
        assert.equal(res.status, 416, `step ${step}: frozen invalid range`);
      } else {
        assert.equal(res.status, range.partial ? 206 : 200);
        assert.ok(res.body.equals(frozen.subarray(range.start, range.end + 1)), `step ${step}: frozen snapshot rotated!`);
      }
    } else {
      // Headered GET with wrong/empty bootId -> 409, does not rotate packet.
      const bad = pick(rng, ['', 'undefined', bootId.toUpperCase(), randHex(rng, 32)]);
      const res = await rawHttp(srv.port, '/native/cfg/client.cfg', {
        headers: ['Host', srv.host, 'X-SWG-Boot', bad],
      });
      assert.equal(res.status, 409, `step ${step}: bad bootId ${bad}`);
      assert.deepEqual(JSON.parse(res.body.toString('utf8')), { error: 'selection' });
    }
  }

  // Bad cfg paths always return 404.
  for (const badPath of ['/native/cfg/../config.json', '/native/cfg/indices.json', '/native/cfg/unknown.cfg', '/native/cfg/client.cfg%00']) {
    const res = await rawHttp(srv.port, badPath, { headers: ['Host', srv.host] });
    assert.equal(res.status, 404, badPath);
  }
});

// ---------------------------------------------------------------------------
// 4. AbortSignal pre-abort, pre-destroyed, and mid-flight cancellation fuzzing
// ---------------------------------------------------------------------------

test('W10-FUZZ/4a: Mulberry32 AbortSignal pre-aborted & pre-destroyed fuzz across all routes (120 trials)', async t => {
  const rng = mulberry32(0x10c10007);
  const f = makeFixture(t, { withPins: true, memory64: true });
  let statusCalls = 0;
  const route = createNativeApp({
    appDir: f.appDir,
    game: {
      status: async () => { statusCalls++; return { ready: true, folder: f.gameDir, edition: 'historical' }; },
    },
  });
  t.after(() => route.close());

  const allUrls = [
    ['/native', {}],
    ['/native/', {}],
    ...OWN_ENTRIES.map(([r]) => [`/native/${r}`, {}]),
    ['/native/config.json', {}],
    ['/native/config.json', { 'x-swg-boot': 'a'.repeat(32) }],
    ['/native/status.json', {}],
    ['/native/udp-stats.json', {}],
    ['/native/SwgClient.mjs', {}],
    ['/native/SwgClient.wasm', {}],
    ['/native/terrain.cfg', { 'x-swg-boot': 'a'.repeat(32) }],
    ['/native/materials.cfg', { 'x-swg-boot': 'a'.repeat(32) }],
    ['/native/cfg/client.cfg', {}],
    ['/native/cfg/client.cfg', { 'x-swg-boot': 'a'.repeat(32) }],
    ['/native/archive/manifest', { 'x-swg-archive': 'range-v1' }],
    ['/native/archive/manifest', { 'x-swg-archive': 'range-v1', 'x-swg-boot': 'a'.repeat(32) }],
    ['/native/archive/' + '0'.repeat(32), { 'x-swg-archive': 'range-v1', range: 'bytes=0-1' }],
  ];

  for (let i = 0; i < 120; i++) {
    const [url, headers] = i < allUrls.length ? allUrls[i] : pick(rng, allUrls);
    const useDestroyed = rng() < 0.35;
    const ac = new AbortController();
    if (!useDestroyed) ac.abort();
    const m = makeMockReqRes({ url, headers, destroyed: useDestroyed });
    const handled = await route(m.req, m.res, useDestroyed ? undefined : ac.signal);
    assert.equal(handled, true, `trial ${i}: ${url}`);
    assert.equal(m.writeHeadCalls, 0, `trial ${i}: writeHead on ${url}`);
    assert.equal(m.endCalls, 0, `trial ${i}: end on ${url}`);
  }
  assert.equal(statusCalls, 0, 'game.status must never be called when pre-aborted or pre-destroyed');
});

test('W10-FUZZ/4b: Mulberry32 mid-flight AbortSignal fuzz across async suspension points (90 trials)', async t => {
  const rng = mulberry32(0x10c10008);
  const f = makeFixture(t, { withPins: true, memory64: true });
  let releaseStatus = null;
  let holdStatus = false;
  let statusCalls = 0;
  let coverageStarts = 0;
  let coverageReads = 0;

  const route = createNativeApp({
    appDir: f.appDir,
    game: {
      status: async () => {
        statusCalls++;
        if (holdStatus) await new Promise(resolve => { releaseStatus = resolve; });
        return { ready: true, folder: f.gameDir, edition: 'historical' };
      },
    },
    coverage: {
      start() { coverageStarts++; },
      read() { coverageReads++; },
      report() { return ''; },
    },
  });
  t.after(() => route.close());

  // Prime bootId & archive catalog.
  const cfg = makeMockReqRes({ url: '/native/config.json' });
  await route(cfg.req, cfg.res);
  const { bootId } = JSON.parse(cfg.body.toString('utf8'));
  const man = makeMockReqRes({
    url: '/native/archive/manifest',
    headers: { 'x-swg-archive': 'range-v1', 'x-swg-boot': bootId },
  });
  await route(man.req, man.res);
  const fileId = JSON.parse(man.body.toString('utf8')).files[0].id;
  coverageStarts = 0;

  const cases = [
    { kind: 'status', url: '/native/config.json', headers: { 'x-swg-boot': bootId } },
    { kind: 'status', url: '/native/config.json', headers: {} },
    { kind: 'status', url: '/native/status.json', headers: {} },
    { kind: 'status', url: '/native/cfg/client.cfg', headers: {} },
    { kind: 'status', url: '/native/cfg/client.cfg', headers: { 'x-swg-boot': bootId } },
    { kind: 'status', url: '/native/archive/manifest', headers: { 'x-swg-archive': 'range-v1', 'x-swg-boot': bootId } },
    { kind: 'status', url: `/native/archive/${fileId}`, headers: { 'x-swg-archive': 'range-v1', range: 'bytes=0-3' } },
  ];

  for (let i = 0; i < 90; i++) {
    const c = pick(rng, cases);
    const ac = new AbortController();
    const useDestroyed = rng() < 0.25;
    const beforeCalls = statusCalls;
    holdStatus = c.kind === 'status';
    releaseStatus = null;

    const m = makeMockReqRes({ url: c.url, headers: c.headers });
    const pending = route(m.req, m.res, useDestroyed ? undefined : ac.signal);
    await new Promise(resolve => setImmediate(resolve));

    if (c.kind === 'status') assert.ok(releaseStatus, `trial ${i}: expected hold on status for ${c.url}`);

    if (useDestroyed) m.res.destroyed = true;
    else ac.abort();

    if (releaseStatus) releaseStatus();

    const handled = await pending;
    assert.equal(handled, true, `trial ${i}: ${c.url}`);
    assert.equal(m.writeHeadCalls, 0, `trial ${i}: writeHead after mid-flight abort on ${c.url}`);
    assert.equal(m.endCalls, 0, `trial ${i}: end after mid-flight abort on ${c.url}`);
    assert.equal(statusCalls - beforeCalls, 1, `trial ${i}: must not re-enter status after abort on ${c.url}`);
  }

  assert.equal(coverageStarts, 0, 'aborted manifests must never trigger coverage.start');
  assert.equal(coverageReads, 0, 'aborted archive reads must never trigger coverage.read');

  // Verify healthy operation resumes normally after 90 aborted requests.
  holdStatus = false;
  const ok = makeMockReqRes({
    url: `/native/archive/${fileId}`,
    headers: { 'x-swg-archive': 'range-v1', range: 'bytes=0-3' },
  });
  await route(ok.req, ok.res);
  assert.equal(ok.status, 206);
  assert.equal(coverageReads, 1);
});

test('W10-FUZZ/4c: mid-readLaunch abort on unheadered config.json does not rotate packet.bootId', async t => {
  const f = makeFixture(t, { withPins: true });
  let statusCall = 0;
  let releaseSecond = null;
  let notifyPaused = null;
  const paused = new Promise(resolve => { notifyPaused = resolve; });
  let holdSecond = false;
  const route = createNativeApp({
    appDir: f.appDir,
    game: {
      status: async () => {
        statusCall++;
        if (holdSecond && statusCall === 2) {
          notifyPaused();
          await new Promise(resolve => { releaseSecond = resolve; });
        }
        return { ready: true, folder: f.gameDir, edition: 'historical' };
      },
    },
  });
  t.after(() => route.close());

  // Initial commit.
  const first = makeMockReqRes({ url: '/native/config.json' });
  await route(first.req, first.res);
  const initialBootId = JSON.parse(first.body.toString('utf8')).bootId;

  // Mutate cfg so startup() would rotate bootId, then abort during readLaunch's trailing selection().
  writeFileSync(join(f.gameDir, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n[Client]\nmaxFps=99\n');
  statusCall = 0;
  holdSecond = true;
  const ac = new AbortController();
  const abortedReq = makeMockReqRes({ url: '/native/config.json' });
  const pending = route(abortedReq.req, abortedReq.res, ac.signal);
  await paused;
  assert.ok(releaseSecond, 'expected pause at readLaunch trailing selection()');
  ac.abort();
  releaseSecond();
  await pending;
  assert.equal(abortedReq.writeHeadCalls, 0);

  // Check whether original bootId is still active.
  holdSecond = false;
  const check = makeMockReqRes({
    url: '/native/cfg/client.cfg',
    headers: { 'x-swg-boot': initialBootId },
  });
  await route(check.req, check.res);
  assert.equal(check.status, 200, `aborted config.json rotated packet.bootId (got ${check.status})`);
});

// ---------------------------------------------------------------------------
// 5. OWN 13-route protection against appDir shadowing (incl. profile-import & user-files)
// ---------------------------------------------------------------------------

test('W10-FUZZ/5: OWN 13-route shadowing protection for native-profile-import.mjs, native-user-files.mjs & all OWN entries (220 requests)', async t => {
  const rng = mulberry32(0x10c10009);
  const f = makeFixture(t, { withPins: true, poisonOwn: true });
  assert.equal(OWN_ENTRIES.length, 13);
  assert.equal(f.poisonSentinels.size, 13);

  const game = { status: async () => ({ ready: true, folder: f.gameDir, edition: 'historical' }) };

  // None of the 12 .mjs OWN routes may be accepted as entry modules even when present in appDir.
  for (const [routeName] of OWN_ENTRIES) {
    if (routeName.endsWith('.css')) {
      assert.throws(() => createNativeApp({ appDir: f.appDir, game, entry: routeName }), /Invalid native entry module/);
    } else {
      assert.throws(
        () => createNativeApp({ appDir: f.appDir, game, entry: routeName }),
        new RegExp(`SWG_NATIVE_APP has no ${routeName.replace('.', '\\.')}`),
        `OWN entry ${routeName} must not be loadable from appDir`,
      );
    }
  }

  const srv = await startServer(t, { appDir: f.appDir, gameDir: f.gameDir });
  const expectedByRoute = new Map(
    OWN_ENTRIES.map(([routeName, pubRel, mime]) => [
      routeName,
      { bytes: readFileSync(join(PUBLIC_NATIVE_DIR, pubRel)), mime },
    ]),
  );

  // Explicit guaranteed checks for the two newly promoted FILES-07/19 modules.
  for (const critical of ['native-profile-import.mjs', 'native-user-files.mjs']) {
    const res = await rawHttp(srv.port, `/native/${critical}`, { headers: ['Host', srv.host] });
    assert.equal(res.status, 200, critical);
    assert.equal(res.headers['content-type'], 'text/javascript', critical);
    assertNativeSecurityHeaders(res.headers, critical);
    assert.ok(res.body.equals(expectedByRoute.get(critical).bytes), `${critical} must serve public/native bytes`);
    assert.doesNotMatch(res.body.toString('utf8'), /POISONED_APPDIR_SHADOW/, `${critical} leaked appDir shadow`);
  }

  const encodedLookalikes = [
    '/native/native%2dprofile%2dimport.mjs',
    '/native/native%2Duser%2Dfiles.mjs',
    '/native/./native-profile-import.mjs',
    '/native/./native-user-files.mjs',
    '/native//native-profile-import.mjs',
    '/native//native-user-files.mjs',
    '/native/NATIVE-PROFILE-IMPORT.MJS',
    '/native/NATIVE-USER-FILES.MJS',
    '/native/native-profile-import.mjs/',
    '/native/native-user-files.mjs/',
    '/native/native-profile-import.mjs%00.js',
    '/native/native-user-files.mjs%20',
  ];

  // Deterministic fuzz across all 13 OWN routes, encoded lookalikes, and valid app files.
  for (let i = 0; i < 220; i++) {
    const mode = randInt(rng, 0, 5);
    if (mode <= 2) {
      const [routeName] = pick(rng, OWN_ENTRIES);
      const query = rng() < 0.6 ? `?v=${randInt(rng, 0, 9999)}&shadow=${routeName}` : '';
      const headers = ['Host', srv.host];
      if (rng() < 0.4) headers.push(randomCase(rng, 'x-swg-boot'), randHex(rng, 32));
      if (rng() < 0.3) headers.push(randomCase(rng, 'x-swg-archive'), 'range-v1');
      if (rng() < 0.3) headers.push(randomCase(rng, 'range'), 'bytes=0-10');

      const res = await rawHttp(srv.port, `/native/${routeName}${query}`, { headers });
      assert.equal(res.status, 200, `req#${i} ${routeName}${query}`);
      const expected = expectedByRoute.get(routeName);
      assert.equal(res.headers['content-type'], expected.mime, `req#${i} mime ${routeName}`);
      assertNativeSecurityHeaders(res.headers, `req#${i} ${routeName}`);
      assert.ok(res.body.equals(expected.bytes), `req#${i} bytes mismatch for ${routeName}`);
      assert.ok(!res.body.includes(Buffer.from('POISONED_APPDIR_SHADOW')), `req#${i} shadowed ${routeName}`);
    } else if (mode === 3 || mode === 4) {
      const bad = pick(rng, encodedLookalikes);
      const res = await rawHttp(srv.port, bad, { headers: ['Host', srv.host] });
      assert.equal(res.status, 404, `req#${i} lookalike ${bad}`);
      assert.ok(!res.body.includes(Buffer.from('POISONED_APPDIR_SHADOW')), `req#${i} lookalike leaked shadow ${bad}`);
    } else {
      const appFile = pick(rng, ['SwgClient.mjs', 'helper.mjs', 'extra.js']);
      const res = await rawHttp(srv.port, `/native/${appFile}`, { headers: ['Host', srv.host] });
      assert.equal(res.status, 200, `req#${i} app file ${appFile}`);
      assert.equal(res.headers['content-type'], 'text/javascript');
      assert.ok(!res.body.includes(Buffer.from('POISONED_APPDIR_SHADOW')));
    }
  }
});
