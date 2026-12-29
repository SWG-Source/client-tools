// F5-725: Rebased contract-safe security fixes from F5-712 onto HEAD (5b0e9058),
// preserving F5-478's single unstarted continuation frame contract in lib/udp-relay.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { EventEmitter, once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { LoginError } from '../lib/login.js';
import { MAX_RANGE, nativeHeaders, parsePins, parseRange, readConfinedFile } from '../lib/native-app.js';
import {
  FrameReader,
  attachUdpRelay,
  encodeFrame,
  relayAllowed,
} from '../lib/udp-relay.js';

const WS_KEY = Buffer.alloc(16, 0x37).toString('base64');
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const WS_ACCEPT = createHash('sha1').update(WS_KEY + WS_GUID).digest('base64');
const ARCHIVE_HDR = { 'X-SWG-Archive': 'range-v1' };
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function makeTempDir(t, prefix = 'f5-725-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeNativeFixture(t) {
  const root = makeTempDir(t, 'f5-725-native-');
  const app = join(root, 'app');
  const game = join(root, 'game');
  const outside = join(root, 'outside');
  mkdirSync(app);
  mkdirSync(game);
  mkdirSync(outside);

  const toc = Buffer.alloc(128, 0x41);
  toc.write('TOCS', 0);
  const pin = {
    name: 'sku0_client.toc',
    role: 'stock',
    priority: 0,
    bytes: toc.length,
    head: toc.length,
    sha256: sha256(toc),
  };

  writeFileSync(join(app, 'SwgClient.mjs'), 'export default function SwgClient() {}\n');
  writeFileSync(join(app, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  writeFileSync(join(app, 'indices.json'), JSON.stringify([pin]));

  writeFileSync(join(game, 'sku0_client.toc'), toc);
  writeFileSync(join(game, 'client.cfg'), '[ClientGame]\nmaxZoom=12\n');
  writeFileSync(join(outside, 'secret.txt'), 'OUTSIDE_CANARY_725');

  return { root, app, game, outside, toc, pin };
}

function makeGameStub(stateRef, { onStatus, onRequireAssets, onResource } = {}) {
  return {
    status: async () => (onStatus ? onStatus() : stateRef),
    requireAssets: async () => (onRequireAssets ? onRequireAssets() : { edition: stateRef.edition }),
    assets: { resource: async (key) => (onResource ? onResource(key) : null) },
  };
}

async function startGateway(t, { defaults = { host: '127.0.0.1', port: 41002 }, game, options = {} } = {}) {
  const server = gateway(defaults, game, options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  const port = server.address().port;
  return { server, port, origin: `http://127.0.0.1:${port}` };
}

function rawHttpRequest(port, rawRequest) {
  return new Promise((resolve, reject) => {
    const socket = netConnect(port, '127.0.0.1');
    const chunks = [];
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(Buffer.concat(chunks).toString('latin1'));
    };
    socket.on('connect', () => socket.write(rawRequest));
    socket.on('data', (c) => chunks.push(c));
    socket.on('end', () => finish());
    socket.on('error', (err) => {
      if (chunks.length > 0) finish();
      else finish(err);
    });
    socket.setTimeout(3000, () => finish(new Error('rawHttpRequest timeout')));
  });
}

function splitHttpResponse(raw) {
  const idx = raw.indexOf('\r\n\r\n');
  if (idx === -1) return { statusLine: '', status: 0, headers: {}, body: raw };
  const head = raw.slice(0, idx).split('\r\n');
  const statusLine = head[0];
  const status = Number(statusLine.split(' ')[1] || 0);
  const headers = {};
  for (const line of head.slice(1)) {
    const colon = line.indexOf(':');
    if (colon > 0) {
      headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }
  }
  return { statusLine, status, headers, body: raw.slice(idx + 4) };
}

function httpCall(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      method,
      path,
      headers: { Host: `127.0.0.1:${port}`, ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function makeClientFrame(payload, { opcode = 2, fin = true, masked = true, mask = Buffer.from([0x12, 0x34, 0x56, 0x78]) } = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const first = (fin ? 0x80 : 0) | (opcode & 0x0f);
  const mb = masked ? 0x80 : 0;
  let head;
  if (data.length < 126) head = Buffer.from([first, mb | data.length]);
  else if (data.length < 65536) {
    head = Buffer.alloc(4);
    head[0] = first;
    head[1] = mb | 126;
    head.writeUInt16BE(data.length, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = first;
    head[1] = mb | 127;
    head.writeBigUInt64BE(BigInt(data.length), 2);
  }
  if (!masked) return Buffer.concat([head, data]);
  const out = Buffer.from(data);
  for (let i = 0; i < out.length; i++) out[i] ^= mask[i & 3];
  return Buffer.concat([head, mask, out]);
}

function openWsUpgrade(port, path = '/udp', extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const socket = netConnect(port, '127.0.0.1');
    const hdrs = {
      Host: `127.0.0.1:${port}`,
      Origin: `http://127.0.0.1:${port}`,
      Upgrade: 'websocket',
      Connection: 'Upgrade',
      'Sec-WebSocket-Key': WS_KEY,
      'Sec-WebSocket-Version': '13',
      ...extraHeaders,
    };
    let buf = Buffer.alloc(0);
    let settled = false;
    const done = (res) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    socket.on('connect', () => {
      const lines = [`GET ${path} HTTP/1.1`];
      for (const [k, v] of Object.entries(hdrs)) {
        if (v !== undefined) lines.push(`${k}: ${v}`);
      }
      socket.write(lines.join('\r\n') + '\r\n\r\n');
    });
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const sep = buf.indexOf('\r\n\r\n');
      if (sep !== -1) {
        const parsed = splitHttpResponse(buf.subarray(0, sep + 4).toString('latin1'));
        done({ ...parsed, socket, rest: buf.subarray(sep + 4) });
      }
    });
    socket.on('end', () => {
      if (!settled) done({ ...splitHttpResponse(buf.toString('latin1')), socket, rest: Buffer.alloc(0) });
    });
    socket.on('error', (err) => {
      if (!settled) reject(err);
    });
  });
}

function parseServerFrame(buf) {
  if (buf.length < 2) return null;
  const opcode = buf[0] & 0x0f;
  let len = buf[1] & 0x7f;
  let off = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    off = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    len = Number(buf.readBigUInt64BE(2));
    off = 10;
  }
  if (buf.length < off + len) return null;
  return { opcode, payload: buf.subarray(off, off + len), total: off + len };
}

test('F5-725: server.js ERROR_STATUS Map handles prototype-key LoginError codes and preserves known statuses', async (t) => {
  const cases = [
    ['constructor', 502],
    ['toString', 502],
    ['valueOf', 502],
    ['hasOwnProperty', 502],
    ['__proto__', 502],
    ['unknownCode', 502],
    ['gameFiles', 409],
    ['invalid', 400],
    ['character', 403],
    ['rejected', 401],
    ['offline', 504],
    ['internal', 500],
  ];
  let nextCode = cases[0][0];
  const game = makeGameStub(
    { ready: true, folder: '', edition: 'historical' },
    {
      onResource: async () => {
        const err = new LoginError(typeof nextCode === 'symbol' ? 'invalid' : nextCode);
        err.code = nextCode;
        err.message = `CANARY_SECRET_${String(nextCode)}`;
        throw err;
      },
    },
  );
  const { port, origin } = await startGateway(t, { game });

  for (const [code, expectedStatus] of cases) {
    nextCode = code;
    const res = await httpCall(port, {
      method: 'POST',
      path: '/api/visual',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'same-origin',
      },
      body: JSON.stringify({ key: 'any' }),
    });
    assert.equal(res.status, expectedStatus, `expected ${expectedStatus} for LoginError(${code})`);
    const text = res.body.toString('utf8');
    assert.equal(text.includes('CANARY_SECRET_'), false);
    assert.equal(text.includes('server.js'), false);
    assert.deepEqual(JSON.parse(text), { error: code });
  }

  nextCode = Symbol('proto_sym');
  const symRes = await httpCall(port, {
    method: 'POST',
    path: '/api/visual',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      'Sec-Fetch-Site': 'same-origin',
    },
    body: JSON.stringify({ key: 'sym' }),
  });
  assert.equal(symRes.status, 502);
  assert.equal(symRes.body.toString('utf8').includes('CANARY_SECRET_'), false);
});

test('F5-725: lib/native-app.js guards nativeHeaders(port) and readAt() safe-integer bounds', async (t) => {
  for (const badPort of [0, -1, 65536, 1.5, NaN, Infinity, -Infinity, '8080', '8080\r\nX-Injected: 1', null, undefined, {}]) {
    assert.throws(() => nativeHeaders(badPort), RangeError, `expected RangeError for port=${String(badPort)}`);
  }
  for (const okPort of [1, 8080, 65535]) {
    const h = nativeHeaders(okPort);
    assert.match(h['Content-Security-Policy'], new RegExp(`ws://127\\.0\\.0\\.1:${okPort} wss://127\\.0\\.0\\.1:${okPort}`));
    assert.equal(h['Cross-Origin-Opener-Policy'], 'same-origin');
    assert.equal(h['Cross-Origin-Embedder-Policy'], 'require-corp');
    assert.equal(h['Cross-Origin-Resource-Policy'], 'same-origin');
  }

  const nativeAppSrc = readFileSync(new URL('../lib/native-app.js', import.meta.url), 'utf8');
  const readAtBlock = nativeAppSrc.slice(
    nativeAppSrc.indexOf('async function readAt('),
    nativeAppSrc.indexOf('async function readAt(') + 320,
  );
  assert.match(readAtBlock, /Number\.isSafeInteger\(offset \+ bytes\)/);

  const f = makeNativeFixture(t);
  const escapeLink = join(f.game, 'escape.txt');
  symlinkSync(join(f.outside, 'secret.txt'), escapeLink);
  for (const rel of ['', '\0', '../outside/secret.txt', '/etc/passwd', 'escape.txt']) {
    await assert.rejects(() => readConfinedFile(f.game, rel), /static asset|ENOENT/);
  }
  assert.match((await readConfinedFile(f.game, 'client.cfg')).toString('utf8'), /maxZoom=12/);

  const state = { ready: true, folder: f.game, edition: 'historical' };
  const { port } = await startGateway(t, { game: makeGameStub(state), options: { native: { appDir: f.app } } });
  const cfgRes = await httpCall(port, { path: '/native/config.json' });
  assert.equal(cfgRes.status, 200);
  const { bootId } = JSON.parse(cfgRes.body.toString('utf8'));
  const manifestRes = await httpCall(port, {
    path: '/native/archive/manifest',
    headers: { ...ARCHIVE_HDR, 'X-SWG-Boot': bootId },
  });
  assert.equal(manifestRes.status, 200);
  const archiveId = JSON.parse(manifestRes.body.toString('utf8')).files[0].id;
  const okSlice = await httpCall(port, {
    path: `/native/archive/${archiveId}`,
    headers: { ...ARCHIVE_HDR, Range: 'bytes=0-3' },
  });
  assert.equal(okSlice.status, 206);
  assert.equal(okSlice.body.toString('ascii'), 'TOCS');
  assert.equal(parseRange('bytes=9007199254740990-9007199254740995', f.toc.length), null);
  assert.ok(parsePins(JSON.stringify([f.pin])).length === 1);
  assert.ok(MAX_RANGE > 0);
});

test('F5-725: lib/udp-relay.js enforces address.port bounds and Sec-Fetch-Site while incrementing rejectedOrigins', async (t) => {
  const makeFakeSocket = () => {
    const written = [];
    const sock = new EventEmitter();
    sock.destroyed = false;
    sock.writable = true;
    sock.remoteAddress = '127.0.0.1';
    sock.end = (data) => { written.push(data); sock.destroyed = true; };
    sock.destroy = () => { sock.destroyed = true; };
    return { sock, written };
  };

  for (const badPort of [0, -1, 65536, 1.5, NaN, Infinity, '41002', null, undefined]) {
    const fakeServer = new EventEmitter();
    fakeServer.address = () => ({ port: badPort });
    const relay = attachUdpRelay(fakeServer);
    const { sock, written } = makeFakeSocket();
    fakeServer.emit('upgrade', { url: '/udp', headers: {}, rawHeaders: [], socket: sock }, sock);
    assert.match(written[0] ?? '', /^HTTP\/1\.1 400 /, `expected 400 for badPort=${String(badPort)}`);
    assert.equal(relay.stats().rejectedOrigins, 0);
  }

  const fakeServer = new EventEmitter();
  fakeServer.address = () => ({ port: 41002 });
  const relay = attachUdpRelay(fakeServer);
  const badSites = ['cross-site', 'same-site', 'none', 'same-origin, cross-site', 'same-origin, same-origin', ''];
  for (let i = 0; i < badSites.length; i++) {
    const { sock, written } = makeFakeSocket();
    fakeServer.emit('upgrade', {
      url: '/udp',
      headers: {
        host: '127.0.0.1:41002',
        origin: 'http://127.0.0.1:41002',
        'sec-fetch-site': badSites[i],
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': WS_KEY,
      },
      rawHeaders: [],
      socket: sock,
    }, sock);
    assert.match(written[0] ?? '', /^HTTP\/1\.1 403 /, `expected 403 for Sec-Fetch-Site=${JSON.stringify(badSites[i])}`);
    assert.equal(relay.stats().rejectedOrigins, i + 1);
  }

  const { port } = await startGateway(t, { game: makeGameStub({ ready: false, folder: '', edition: 'historical' }) });
  for (const badSite of ['cross-site', 'same-site', 'none', 'same-origin, cross-site']) {
    const res = await openWsUpgrade(port, '/udp', { 'Sec-Fetch-Site': badSite });
    res.socket.destroy();
    assert.equal(res.status, 403, `expected 403 for live Sec-Fetch-Site=${badSite}`);
  }
  const dupHost = splitHttpResponse(await rawHttpRequest(
    port,
    `GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${WS_KEY}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  ));
  assert.equal(dupHost.status, 400);

  // Absent Sec-Fetch-Site remains permitted for non-browser local clients.
  const noSite = await openWsUpgrade(port, '/udp');
  assert.equal(noSite.status, 101);
  assert.equal(noSite.headers['sec-websocket-accept'], WS_ACCEPT);
  noSite.socket.destroy();

  // Explicit same-origin Sec-Fetch-Site also succeeds.
  const sameOrigin = await openWsUpgrade(port, '/udp', { 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(sameOrigin.status, 101);
  assert.equal(sameOrigin.headers['sec-websocket-accept'], WS_ACCEPT);
  sameOrigin.socket.destroy();
});

test('F5-725: lib/udp-relay.js preserves F5-478 single unstarted continuation frame contract', async (t) => {
  // Single unstarted continuation (opcode=0, fin=1) is rejected with 1002 per RFC 6455 §5.4 (RT-09-10).
  const reader = new FrameReader();
  assert.throws(
    () => reader.push(makeClientFrame(Buffer.alloc(0), { opcode: 0, fin: true })),
    (err) => err?.closeCode === 1002,
  );

  // Unstarted continuation with fin=0 is rejected immediately with 1002 per RFC 6455 §5.4 (RT-09-10).
  const smuggleReader = new FrameReader();
  assert.throws(
    () => smuggleReader.push(makeClientFrame(Buffer.from([127, 0, 0, 1, 0x10, 0x00]), { opcode: 0, fin: false })),
    (err) => err?.closeCode === 1002,
  );

  // Normal fragmented binary message with interleaved Ping still reassembles intact.
  const fragReader = new FrameReader();
  const interleaved = Buffer.concat([
    makeClientFrame(Buffer.from('ab'), { opcode: 2, fin: false }),
    makeClientFrame(Buffer.from('p'), { opcode: 9, fin: true }),
    makeClientFrame(Buffer.from('cd'), { opcode: 0, fin: true }),
  ]);
  assert.deepEqual(fragReader.push(interleaved).map((f) => [f.opcode, f.data.toString('utf8')]), [
    [9, 'p'],
    [2, 'abcd'],
  ]);

  // Live relay accepts same-origin upgrade and enforces 1002 on smuggled non-continuation frame.
  const udpTarget = createSocket('udp4');
  udpTarget.bind(0, '127.0.0.1');
  await once(udpTarget, 'listening');
  t.after(() => udpTarget.close());
  const udpPort = udpTarget.address().port;
  let receivedDatagrams = 0;
  udpTarget.on('message', () => { receivedDatagrams++; });

  const { port } = await startGateway(t, { game: makeGameStub({ ready: false, folder: '', edition: 'historical' }) });
  const ws = await openWsUpgrade(port, '/udp', { 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(ws.status, 101);
  const closeFrame = await new Promise((resolve, reject) => {
    let acc = ws.rest;
    const check = () => {
      const parsed = parseServerFrame(acc);
      if (parsed) resolve(parsed);
    };
    ws.socket.on('data', (c) => { acc = Buffer.concat([acc, c]); check(); });
    ws.socket.on('error', reject);
    ws.socket.setTimeout(3000, () => reject(new Error('WS close frame timeout')));
    const hdr = Buffer.from([127, 0, 0, 1, udpPort >> 8, udpPort & 0xff]);
    ws.socket.write(makeClientFrame(hdr, { opcode: 0, fin: false }));
    ws.socket.write(makeClientFrame(Buffer.from([0xde, 0xad]), { opcode: 2, fin: true }));
    check();
  });
  ws.socket.destroy();
  assert.equal(closeFrame.opcode, 8);
  assert.equal(closeFrame.payload.readUInt16BE(0), 1002);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(receivedDatagrams, 0);

  assert.equal(relayAllowed('127.0.0.1'), true);
  assert.equal(relayAllowed('169.254.169.254'), false);
  assert.equal(encodeFrame(Buffer.alloc(125)).length, 127);
  assert.equal(encodeFrame(Buffer.alloc(126)).length, 130);
});
