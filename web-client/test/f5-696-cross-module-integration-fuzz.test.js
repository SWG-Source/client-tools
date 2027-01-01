import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createSocket } from 'node:dgram';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateway } from '../server.js';
import { parseRange } from '../lib/native-app.js';
import { nativeCoverage } from '../lib/native-coverage.js';
import { historicalFiles } from '../lib/native-historical.js';
import { attachUdpRelay, encodeFrame, FrameReader } from '../lib/udp-relay.js';
import { boot } from '../public/native/boot.mjs';
import { filterStockConfig, mapStockRestore, stockLines } from '../public/native/stock.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeTempDir(t, prefix = 'f5-696-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function encodeUleb128(value) {
  const bytes = [];
  let n = value >>> 0;
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    bytes.push(b);
  } while (n);
  return Buffer.from(bytes);
}

function makeMemory64Module() {
  const header = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  const importPayload = Buffer.concat([
    Buffer.from([1, 3]), Buffer.from('env'),
    Buffer.from([6]), Buffer.from('memory'),
    Buffer.from([2, 7, 1, 4]),
  ]);
  const importSection = Buffer.concat([
    Buffer.from([2]), encodeUleb128(importPayload.length), importPayload,
  ]);
  return Buffer.concat([header, importSection]);
}

function makeClientFrame(payload, opcode = 2, fin = true, mask = Buffer.from([0x12, 0x34, 0x56, 0x78]), lenMode = 0) {
  const n = payload.length;
  const b0 = (fin ? 0x80 : 0) | opcode;
  let head;
  if (lenMode === 0 && n < 126) {
    head = Buffer.from([b0, 0x80 | n]);
  } else if (lenMode <= 1 && n < 65536) {
    head = Buffer.alloc(4);
    head[0] = b0;
    head[1] = 0x80 | 126;
    head.writeUInt16BE(n, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = b0;
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  const masked = Buffer.from(payload);
  for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
  return Buffer.concat([head, mask, masked]);
}

function makeFixture(t) {
  const dir = makeTempDir(t);
  const appDir = join(dir, 'app');
  const gameDir = join(dir, 'game');
  mkdirSync(appDir, { recursive: true });
  mkdirSync(gameDir, { recursive: true });

  const stockTre = Buffer.alloc(64, 0x41);
  stockTre.write('EERT', 0, 'latin1');
  const sourceTre = Buffer.alloc(64, 0x42);
  sourceTre.write('EERT', 0, 'latin1');
  writeFileSync(join(gameDir, 'patch_00.tre'), stockTre);
  writeFileSync(join(gameDir, 'swgsource_3.0.tre'), sourceTre);
  writeFileSync(
    join(gameDir, 'client.cfg'),
    '[SharedFile]\nsearchTree_00_0=patch_00.tre\n[ClientGraphics]\nscreenWidth=1024\n[UnknownSection]\nenabled=1\n',
  );
  writeFileSync(join(gameDir, 'custom.cfg'), '[ClientGraphics]\nscreenWidth=3840\nscreenHeight=2160\n');
  writeFileSync(join(gameDir, 'unlisted.cfg'), '[ClientGraphics]\nscreenHeight=1080\n');

  const wasmBytes = makeMemory64Module();
  writeFileSync(join(appDir, 'SwgClient.wasm'), wasmBytes);
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async () => ({});\n');
  writeFileSync(
    join(appDir, 'indices.json'),
    JSON.stringify([
      {
        name: 'patch_00.tre',
        role: 'stock',
        priority: 0,
        bytes: stockTre.length,
        head: 32,
        sha256: sha256(stockTre.subarray(0, 32)),
      },
      {
        name: 'swgsource_3.0.tre',
        role: 'source',   // not used for the retail-only index
        priority: 60,
        bytes: sourceTre.length,
        head: 32,
        sha256: sha256(sourceTre.subarray(0, 32)),
      },
    ]),
  );
  return { dir, appDir, gameDir, stockTre, wasmBytes };
}

function makeFakeDoc(hash = '') {
  const mkEl = (id) => {
    const listeners = new Map();
    return {
      id,
      hidden: false,
      disabled: false,
      textContent: '',
      returnValue: '',
      onclick: null,
      classList: {
        toggle() {},
      },
      focus() {},
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      showModal() {},
      close(val) {
        this.returnValue = val;
        const list = [...(listeners.get('close') ?? [])];
        listeners.delete('close');
        for (const fn of list) fn();
      },
    };
  };
  const els = new Map([
    ['status', mkEl('status')],
    ['canvas', mkEl('canvas')],
    ['draw', mkEl('draw')],
    ['graphics', mkEl('graphics')],
    ['terrain-current', mkEl('terrain-current')],
    ['graphics-note', mkEl('graphics-note')],
  ]);
  return {
    title: 'SWG native client',
    location: { hash },
    getElementById(id) {
      return els.get(id) ?? null;
    },
  };
}

function rawHttpGet(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      path,
      method: 'GET',
      headers,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('F5-696: stock.mjs mapStockRestore strips interleaved trailing dots/invisibles in O(N) without stateful regexes', () => {
  const src = readFileSync(join(REPO_ROOT, 'public/native/stock.mjs'), 'utf8');
  assert.doesNotMatch(src, /\/(?:\\.|[^/\\\r\n])+\/[a-z]*[gy][a-z]*/, 'stock.mjs must not contain /g or /y regexes');

  const dirty = Buffer.from('[UnknownSection]\nsecret=1\n[ClientGraphics]\nscreenWidth=1024\n', 'latin1');
  for (const path of [
    'client.cfg',
    'CLIENT.CFG',
    'sub/../client.cfg',
    './client.cfg...',
    'client.cfg. .',
    'client.cfg . ',
    'client.cfg\u200b.',
    'client.cfg.\u200b',
    'client.cfg\xe2\x80\x8b.',
    'client.cfg\xef\xbb\xbf.',
    'client.cfg\xc2\xa0.',
    'client.cfg\xe2\x81\xa0.',
    'client.cfg.\u3000.',
    'a\\b\\..\\..\\client.cfg. \u2060.\xc2\xa0.',
    '\xef\xbb\xbfUSER.CFG\u200b. ',
  ]) {
    const out = Buffer.from(mapStockRestore(path, dirty)).toString('latin1');
    assert.equal(out.includes('secret=1'), false, `bypass not filtered for path ${JSON.stringify(path)}`);
    assert.equal(out.includes('screenWidth=1024'), true, `expected valid setting preserved for ${JSON.stringify(path)}`);
  }

  // Non-startup and traversal-escaping paths remain untouched.
  assert.equal(mapStockRestore('client.cfg.a', dirty), dirty);
  assert.equal(mapStockRestore('../client.cfg', dirty), dirty);
  assert.equal(mapStockRestore('profiles/user.cfg', dirty), dirty);

  // Linear worst-case latency on adversarial dot/invisible segments.
  for (const evil of [
    '.'.repeat(50_000) + 'a',
    'a' + '. '.repeat(25_000),
    'a' + '.\xe2\x80\x8b'.repeat(25_000),
    '.'.repeat(50_000),
  ]) {
    const t0 = performance.now();
    mapStockRestore(evil, Uint8Array.of(97));
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 150, `mapStockRestore took ${elapsedMs.toFixed(1)} ms on adversarial segment`);
  }
});

test('F5-696: cross-boundary stock.mjs + native-historical.js deterministic fuzzing preserves isolation and idempotence', () => {
  const rng = mulberry32(0xf569601);
  const pick = arr => arr[Math.floor(rng() * arr.length)];
  const tokens = [
    '', ' ', '\t', '\r', '\n', '\r\n', '\x00', '\x85', '\xa0', '\ufeff',
    '\u200b', '\u200c', '\u200d', '\u2060', '\u1680', '\u3000',
    '\xef\xbb\xbf', '\xe2\x80\x8b', '\xe2\x80\x8c', '\xe2\x80\x8d', '\xe2\x81\xa0', '\xc2\x85', '\xc2\xa0',
    '[', ']', '//', '#', ';', '=', '&', '"', "'", '.', '..', '\\', '/', ':',
    'SharedFile', 'ClientGraphics', 'ClientUserInterface', 'ClientAudio', 'ClientTerrain',
    'UnknownSection', 'ThirdParty', 'PostProcessing', 'screenWidth', 'screenHeight', 'windowed',
    'uiScalingFactor', 'searchTree_00_0', 'searchTOC_00_1', 'searchPath', 'maxSearchPriority',
    'farTerrainRadius', 'soundDll', 'audioHost', 'uploadBudget',
    'bottom.tre', 'sku0_client.toc', '1920', '1080', '1.5', 'true', '0', 'evil.tre',
    '.include "login.cfg"', 'C:\\alt', '/etc/passwd', '../secret',
  ];
  const pins = [
    { name: 'bottom.tre', role: 'stock', priority: 0, bytes: 100, head: 32, sha256: '0'.repeat(64) },
    { name: 'sku0_client.toc', role: 'stock', priority: 1, bytes: 100, head: 32, sha256: '0'.repeat(64) },
  ];

  let okCount = 0;
  for (let i = 0; i < 1500; i++) {
    const mk = lines => Array.from({ length: lines }, () =>
      Array.from({ length: 1 + Math.floor(rng() * 8) }, () => pick(tokens)).join(''),
    ).join(pick(['\n', '\r\n', '\r']));
    const prefix = rng() < 0.8 ? '[SharedFile]\nsearchTree_00_0=bottom.tre\n' : '';
    const cliBuf = Buffer.from(prefix + mk(1 + Math.floor(rng() * 6)), 'latin1');
    const custBuf = Buffer.from(mk(Math.floor(rng() * 4)), 'latin1');
    const remBuf = Buffer.from(mk(Math.floor(rng() * 3)), 'latin1');
    const inputs = new Map([
      ['client.cfg', cliBuf],
      ['custom.cfg', custBuf],
      ['unlisted.cfg', remBuf],
    ]);
    let out;
    try {
      out = historicalFiles(inputs, pins);
    } catch (err) {
      assert.match(err.message, /SKU|Conflicting|priority/i);
      continue;
    }
    okCount++;
    assert.equal(out.has('custom.cfg'), false);
    assert.equal(out.has('unlisted.cfg'), false);
    assert.equal(out.has('ignored.cfg'), false);

    const outCli = out.get('client.cfg').toString('latin1');
    const outHist = out.get('historical.cfg')?.toString('latin1') ?? '';
    for (const line of stockLines(outCli)) {
      if (line.includes('=')) {
        assert.doesNotMatch(line, /^(?:search(?:Path|Tree|TOC|Absolute|Cache)|maxSearchPriority)\b/i);
      }
    }
    assert.equal(outHist.includes('evil.tre'), false);
    assert.equal(outHist.includes('UnknownSection'), false);
    assert.equal(outHist.includes('ThirdParty'), false);
    assert.equal(outHist.includes('..'), false);

    const restored = Buffer.from(mapStockRestore('client.cfg. \u200b.', out.get('client.cfg'))).toString('latin1');
    assert.equal(restored, outCli, `mapStockRestore must be idempotent on iteration ${i}`);
  }
  assert.ok(okCount > 100, `expected substantial valid historicalFiles runs, got ${okCount}`);
  assert.equal(filterStockConfig('client.cfg', '[ClientGraphics]\nfoo=1\n'), '[ClientGraphics]\nfoo=1\n');
});

test('F5-696: server.js + native-app.js + native-coverage.js + boot.mjs end-to-end integration', async (t) => {
  const fx = makeFixture(t);
  const second = fx.gameDir + '-second';
  cpSync(fx.gameDir, second, { recursive: true });
  let folder = fx.gameDir;
  const game = {
    status: async () => ({ ready: true, folder }),
    requireAssets: async () => ({}),
    close() {},
  };
  const coverage = nativeCoverage(['object/shared/test.iff']);
  const server = gateway({ host: '', port: '' }, game, {
    native: { appDir: fx.appDir, present: 'canvas', coverage },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  // Headers and origin/host checks across /native/* routes.
  const redir = await rawHttpGet(port, '/native');
  assert.equal(redir.status, 308);
  assert.equal(redir.headers.location, '/native/');
  assert.equal(redir.headers['cross-origin-embedder-policy'], 'require-corp');
  assert.equal(redir.headers['cross-origin-opener-policy'], 'same-origin');

  const badOrigin = await rawHttpGet(port, '/native/config.json', { Origin: 'http://evil.example.com' });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.headers['cross-origin-embedder-policy'], 'require-corp');

  const dupHost = await new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      path: '/native/config.json',
      method: 'GET',
      headers: [['Host', `127.0.0.1:${port}`], ['Host', 'evil.example.org']],
    }, res => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(dupHost.status, 400);
  assert.equal(dupHost.headers['cross-origin-embedder-policy'], 'require-corp');

  // mem64 launch + manifest + range + coverage.
  const cfg = await (await fetch(`${base}/native/config.json`)).json();
  assert.equal(cfg.edition, 'historical');
  assert.equal(cfg.memory64, true);

  const manifestRes = await fetch(`${base}/native/archive/manifest`, {
    headers: { 'X-SWG-Archive': 'range-v1', 'X-SWG-Boot': cfg.bootId },
  });
  assert.equal(manifestRes.status, 200);
  const manifest = await manifestRes.json();
  assert.equal(manifest.files.length, 1);

  const staleManifest = await fetch(`${base}/native/archive/manifest`, {
    headers: { 'X-SWG-Archive': 'range-v1', 'X-SWG-Boot': '0'.repeat(32) },
  });
  assert.equal(staleManifest.status, 409);
  assert.equal(staleManifest.headers.get('content-type'), 'application/octet-stream');

  const rangeRes = await fetch(`${base}/native/archive/${manifest.files[0].id}`, {
    headers: { 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-15' },
  });
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('content-range'), `bytes 0-15/${fx.stockTre.length}`);
  assert.equal((await rangeRes.arrayBuffer()).byteLength, 16);

  // parseRange invariants across edge inputs.
  for (const len of [0, 1, 36, 1024]) {
    for (const h of [null, undefined, '', 'bytes=-', 'bytes=0-', 'bytes=-0', 'bytes=-1', 'bytes=0-0', `bytes=${len}-${len}`, 'bytes=5-2', 'bytes=0-1,2-3', 'bytes= 0-1']) {
      const r = parseRange(h, len);
      if (r !== null && len > 0) {
        assert.ok(r.start >= 0 && r.end >= r.start && r.end < len, `bad range ${JSON.stringify(r)} for ${h}`);
      }
    }
  }

  // Another folder invalidates the prior bootId.
  folder = second;
  const afterSwitch = await fetch(`${base}/native/cfg/client.cfg`, { headers: { 'X-SWG-Boot': cfg.bootId } });
  assert.equal(afterSwitch.status, 409);

  const histCfg = await (await fetch(`${base}/native/config.json`)).json();
  assert.equal(histCfg.edition, 'historical');
  assert.deepEqual(histCfg.cfgs, ['client.cfg', 'historical.cfg']);
  assert.deepEqual(histCfg.args, ['--', '@historical.cfg']);

  const cliText = await (await fetch(`${base}/native/cfg/client.cfg`, { headers: { 'X-SWG-Boot': histCfg.bootId } })).text();
  assert.equal(cliText.includes('searchTree'), false);
  assert.equal(cliText.includes('UnknownSection'), false);
  assert.equal(cliText.includes('screenWidth=1024'), false);

  const histText = await (await fetch(`${base}/native/cfg/historical.cfg`, { headers: { 'X-SWG-Boot': histCfg.bootId } })).text();
  assert.equal(histText.includes('searchTree_00_0=patch_00.tre'), true);
  assert.equal(histText.includes('screenWidth=3840'), true);
  assert.equal(histText.includes('screenHeight=2160'), true);
  assert.equal(histText.includes('screenHeight=1080'), false);
  assert.equal((await fetch(base + '/native/cfg/unlisted.cfg', { headers: { 'X-SWG-Boot': histCfg.bootId } })).status, 404);

  // Superseded boot.mjs returns null silently when a newer boot starts mid-flight.
  const origFetch = globalThis.fetch;
  const origCOI = globalThis.crossOriginIsolated;
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  let calls = 0;
  try {
    Object.defineProperty(globalThis, 'crossOriginIsolated', { configurable: true, value: true });
    globalThis.fetch = async (url, init) => {
      calls++;
      if (calls === 1) {
        await firstGate;
        return new Response(JSON.stringify({ ready: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return origFetch(url.startsWith('/') ? `${base}${url}` : url, init);
    };
    const p1 = boot(makeFakeDoc());
    const p2 = boot(makeFakeDoc());
    releaseFirst();
    const r1 = await p1;
    assert.equal(r1, null, 'superseded boot() must resolve silently to null');
    await assert.rejects(() => p2);
  } finally {
    globalThis.fetch = origFetch;
    if (origCOI === undefined) delete globalThis.crossOriginIsolated;
    else Object.defineProperty(globalThis, 'crossOriginIsolated', { configurable: true, value: origCOI });
  }

  // Coverage sink handles incomplete TOC/TRE without throwing.
  const report = coverage.report();
  assert.equal(typeof report, 'string');
  assert.match(report, /^Coverage unavailable:/);
});

test('F5-696: udp-relay WS_KEY_RE, fakeSocket contract, FrameReader views, and server.js /native/udp-stats.json parity', async (t) => {
  // Verify WS_KEY_RE accepts strictly canonical padding bits (AQgw) at char 22.
  const fakeSrv = new EventEmitter();
  fakeSrv.address = () => ({ port: 12345 });
  const relay = attachUdpRelay(fakeSrv);
  const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const accepted = [];
  for (const ch of b64) {
    const req = {
      method: 'GET',
      url: '/udp',
      httpVersionMajor: 1,
      httpVersionMinor: 1,
      socket: { remoteAddress: '127.0.0.1' },
      headers: {
        host: '127.0.0.1:12345',
        origin: 'http://127.0.0.1:12345',
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'A'.repeat(21) + ch + '==',
      },
      rawHeaders: ['Host', '127.0.0.1:12345'],
    };
    const sock = new EventEmitter();
    sock.writable = true;
    sock.destroyed = false;
    sock.writableLength = 0;
    sock.setNoDelay = () => {};
    let is101 = false;
    sock.write = data => {
      if (String(data).startsWith('HTTP/1.1 101')) {
        is101 = true;
        accepted.push(ch);
      }
    };
    sock.end = () => {
      if (!sock.destroyed) {
        sock.destroyed = true;
        sock.emit('close');
      }
    };
    sock.destroy = () => {
      if (!sock.destroyed) {
        sock.destroyed = true;
        sock.emit('close');
      }
    };
    fakeSrv.emit('upgrade', req, sock);
    if (is101) sock.destroy();
  }
  assert.equal(accepted.join(''), 'AQgw');
  assert.equal(relay.stats().activeSessions, 0);

  // FrameReader handles fragmented binary + interleaved ping + non-zero byteOffset Uint8Array views.
  const rng = mulberry32(0xf569602);
  for (let i = 0; i < 400; i++) {
    const reader = new FrameReader();
    const payload = Buffer.alloc(1 + Math.floor(rng() * 400), i & 0xff);
    const frame = makeClientFrame(payload, 2, true, Buffer.from([i & 255, 0x33, 0x55, 0xaa]), i % 3);
    const out = [];
    for (let pos = 0; pos < frame.length;) {
      const step = 1 + Math.floor(rng() * 19);
      const slice = frame.subarray(pos, Math.min(frame.length, pos + step));
      const padded = new Uint8Array(slice.length + 11);
      padded.set(slice, 5);
      out.push(...reader.push(padded.subarray(5, 5 + slice.length)));
      pos += step;
    }
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].data, payload);
  }
  assert.equal(encodeFrame(Buffer.from('ok'), 10)[0], 0x8a);

  // End-to-end gateway() /udp WS <-> real UDP echo server <-> /native/udp-stats.json parity.
  const fx = makeFixture(t);
  const game = {
    status: async () => ({ ready: true, folder: fx.gameDir, edition: 'historical' }),
    requireAssets: async () => ({ edition: 'historical' }),
    close() {},
  };
  const server = gateway({ host: '', port: '' }, game, { native: { appDir: fx.appDir } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;

  const udpEcho = createSocket('udp4');
  await new Promise(resolve => udpEcho.bind(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => udpEcho.close(resolve)));
  udpEcho.on('message', (msg, rinfo) => udpEcho.send(msg, rinfo.port, rinfo.address));
  const echoPort = udpEcho.address().port;

  const wsKey = Buffer.alloc(16, 0x24).toString('base64');
  const wsReq = httpRequest({
    hostname: '127.0.0.1',
    port,
    path: '/udp',
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      Origin: `http://127.0.0.1:${port}`,
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': wsKey,
    },
  });
  const wsSock = await new Promise((resolve, reject) => {
    wsReq.on('upgrade', (_res, socket) => resolve(socket));
    wsReq.on('error', reject);
    wsReq.end();
  });
  t.after(() => { if (!wsSock.destroyed) wsSock.destroy(); });

  const echoed = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('UDP echo timeout')), 2000);
    wsSock.on('data', chunk => {
      if (chunk.length >= 2 && (chunk[0] & 0x0f) === 2) {
        clearTimeout(timer);
        resolve(chunk.subarray(2));
      }
    });
  });

  const head = Buffer.alloc(6);
  head[0] = 127; head[1] = 0; head[2] = 0; head[3] = 1;
  head.writeUInt16BE(echoPort, 4);
  const msg = Buffer.from('f5-696-ping');
  wsSock.write(makeClientFrame(Buffer.concat([head, msg])));
  const reply = await echoed;
  assert.deepEqual(reply.subarray(6), msg);

  const statsActive = await (await fetch(`http://127.0.0.1:${port}/native/udp-stats.json`)).json();
  assert.equal(statsActive.activeSessions, 1);
  assert.equal(statsActive.packetsIn, 1);
  assert.equal(statsActive.packetsOut, 1);
  assert.equal(statsActive.bytesIn, msg.length);
  assert.equal(statsActive.bytesOut, msg.length);

  wsSock.destroy();
  await new Promise(resolve => setTimeout(resolve, 30));
  const statsClosed = await (await fetch(`http://127.0.0.1:${port}/native/udp-stats.json`)).json();
  assert.equal(statsClosed.activeSessions, 0);
});
