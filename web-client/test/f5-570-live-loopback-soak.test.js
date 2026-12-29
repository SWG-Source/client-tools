import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, request as httpRequest } from 'node:http';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = process.env.SWG_WEB_CLIENT_DIR
  ? resolve(process.env.SWG_WEB_CLIENT_DIR)
  : resolve(fileURLToPath(new URL('..', import.meta.url)));

const { gateway } = await import(pathToFileURL(join(REPO_ROOT, 'server.js')).href);
const { MAX_RANGE } = await import(pathToFileURL(join(REPO_ROOT, 'lib/native-app.js')).href);

const ARCHIVE_HDR = { 'X-SWG-Archive': 'range-v1' };
const DEFAULT_TARGET = { host: '127.0.0.1', port: 41002 };
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_DATAGRAM = 65507;

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-f5-570-soak-'));
  const app = join(root, 'app');
  const game = join(root, 'game');
  mkdirSync(app);
  mkdirSync(game);
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // 1 MiB mock archive with deterministic contents so ranged reads can be verified.
  const toc = Buffer.alloc(1024 * 1024);
  toc.write('TOCS', 0);
  for (let i = 4; i < toc.length; i += 4) toc.writeUInt32LE((i * 2654435761) >>> 0, i);

  const pin = {
    name: 'sku0_client.toc',
    role: 'stock',
    priority: null,
    bytes: toc.length,
    head: toc.length,
    sha256: sha256(toc),
  };

  // 256 KiB mock wasm to exercise multi-chunk FileHandle streaming and aborts.
  const wasm = Buffer.alloc(256 * 1024, 0x42);
  Buffer.from('\0asm\x01\0\0\0').copy(wasm, 0);
  for (let i = 8; i < wasm.length; i += 4096) wasm.writeUInt32LE(i >>> 0, i);
  const wasmSha = sha256(wasm);

  const clientMjs = Buffer.from('export const soak = "f5-570";\n');
  const clientCfg = Buffer.from('[ClientGame]\nsoak=1\n');

  writeFileSync(join(app, 'SwgClient.mjs'), clientMjs);
  writeFileSync(join(app, 'SwgClient.wasm'), wasm);
  writeFileSync(join(app, 'indices.json'), JSON.stringify([pin]));
  writeFileSync(join(game, 'sku0_client.toc'), toc);
  writeFileSync(join(game, 'client.cfg'), clientCfg);

  return { root, app, game, toc, wasm, wasmSha, clientMjs, clientCfg };
}

function makeMockGame(folder) {
  return {
    status: async () => ({ ready: true, folder, edition: 'historical' }),
    requireAssets: async () => ({ edition: 'historical' }),
    assets: { resource: async () => null },
    close: () => {},
  };
}

function countResources() {
  const counts = new Map();
  for (const name of process.getActiveResourcesInfo()) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

function resourceDelta(before, after) {
  const delta = {};
  for (const [name, count] of after) {
    const diff = count - (before.get(name) ?? 0);
    if (diff > 0) delta[name] = diff;
  }
  return delta;
}

function fdCount() {
  try { return readdirSync('/proc/self/fd').length; }
  catch { return null; }
}

function httpCall(port, path, { method = 'GET', headers = {}, body, agent } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      method,
      headers,
      agent,
      timeout: 4000,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`timeout on ${method} ${path}`)));
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function rawHttp(port, wire) {
  return new Promise(resolve => {
    const sock = createConnection({ host: '127.0.0.1', port });
    const chunks = [];
    const timer = setTimeout(() => { sock.destroy(); resolve(Buffer.concat(chunks)); }, 2000);
    timer.unref?.();
    sock.on('connect', () => sock.write(wire));
    sock.on('data', c => chunks.push(c));
    sock.on('close', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
    sock.on('error', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
  });
}

function abortMidResponse(port, path, headers = {}, { onHeadersOnly = false } = {}) {
  return new Promise(resolve => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      method: 'GET',
      headers,
      agent: false,
    }, res => {
      if (onHeadersOnly) {
        req.destroy();
        resolve({ aborted: true, status: res.statusCode });
        return;
      }
      let settled = false;
      const done = () => {
        if (!settled) { settled = true; resolve({ aborted: true, status: res.statusCode }); }
      };
      res.once('data', () => { req.destroy(); done(); });
      res.once('end', done);
      res.once('error', done);
      res.once('close', done);
    });
    req.on('error', () => resolve({ aborted: true, status: 0 }));
    req.end();
  });
}

function abortMidBodyPost(port, host, path) {
  return new Promise(resolve => {
    const sock = createConnection({ host: '127.0.0.1', port });
    sock.on('error', () => resolve({ aborted: true }));
    sock.on('close', () => resolve({ aborted: true }));
    sock.on('connect', () => {
      sock.write(
        `POST ${path} HTTP/1.1\r\n` +
        `Host: ${host}\r\n` +
        `Origin: http://${host}\r\n` +
        `Content-Type: application/json\r\n` +
        `Content-Length: 512\r\n` +
        `Connection: close\r\n\r\n` +
        `{"action":"status"`,
      );
      setImmediate(() => sock.destroy());
    });
  });
}

function chunkedOversizedPost(port, host, path) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      method: 'POST',
      agent: false,
      headers: {
        Host: host,
        Origin: `http://${host}`,
        'Content-Type': 'application/json',
        'Transfer-Encoding': 'chunked',
      },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', err => {
      if (err.code === 'ECONNRESET' || err.code === 'EPIPE') resolve({ status: 400, reset: true });
      else reject(err);
    });
    req.write('{"action":"status","pad":"');
    req.write('x'.repeat(3000));
    req.end('"}');
  });
}

function makeWsKey() {
  return randomBytes(16).toString('base64');
}

function encodeClientFrame(payload, opcode = 2, { fin = true, masked = true, force64Len } = {}) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = force64Len ?? buf.length;
  const maskBit = masked ? 0x80 : 0x00;
  let head;
  if (force64Len !== undefined) {
    head = Buffer.alloc(10);
    head[0] = (fin ? 0x80 : 0x00) | opcode;
    head[1] = maskBit | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  } else if (len < 126) {
    head = Buffer.from([(fin ? 0x80 : 0x00) | opcode, maskBit | len]);
  } else if (len < 65536) {
    head = Buffer.from([(fin ? 0x80 : 0x00) | opcode, maskBit | 126, len >> 8, len & 255]);
  } else {
    head = Buffer.alloc(10);
    head[0] = (fin ? 0x80 : 0x00) | opcode;
    head[1] = maskBit | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  if (!masked) return Buffer.concat([head, buf]);
  const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  const out = Buffer.allocUnsafe(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = buf[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, out]);
}

function decodeServerFrames(buf) {
  const frames = [];
  let off = 0;
  while (off + 2 <= buf.length) {
    const opcode = buf[off] & 0x0f;
    let len = buf[off + 1] & 0x7f;
    let h = 2;
    if (len === 126) {
      if (off + 4 > buf.length) break;
      len = buf.readUInt16BE(off + 2);
      h = 4;
    } else if (len === 127) {
      if (off + 10 > buf.length) break;
      len = Number(buf.readBigUInt64BE(off + 2));
      h = 10;
    }
    if (off + h + len > buf.length) break;
    frames.push({ opcode, data: buf.subarray(off + h, off + h + len) });
    off += h + len;
  }
  return { frames, rest: buf.subarray(off) };
}

function openRawWs(port, { host, origin, key = makeWsKey() } = {}) {
  return new Promise((resolve, reject) => {
    const sock = createConnection({ host: '127.0.0.1', port });
    let raw = Buffer.alloc(0);
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('ws handshake timeout')); }, 3000);
    timer.unref?.();
    const fail = err => { clearTimeout(timer); sock.destroy(); reject(err); };
    sock.on('error', fail);
    sock.on('connect', () => {
      const req = [
        'GET /udp HTTP/1.1',
        `Host: ${host}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        ...(origin !== undefined ? [`Origin: ${origin}`] : []),
        '',
        '',
      ].join('\r\n');
      sock.write(req);
    });
    const onData = chunk => {
      raw = Buffer.concat([raw, chunk]);
      const idx = raw.indexOf('\r\n\r\n');
      if (idx === -1) return;
      clearTimeout(timer);
      sock.off('data', onData);
      sock.off('error', fail);
      const headerText = raw.subarray(0, idx).toString('latin1');
      const rest = raw.subarray(idx + 4);
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(headerText)?.[1] ?? 0);
      resolve({ sock, status, headerText, rest, key });
    };
    sock.on('data', onData);
  });
}

async function waitWsFrames(sock, initial, predicate, timeoutMs = 2000) {
  let buf = initial;
  const frames = [];
  const collect = chunk => {
    if (chunk) buf = Buffer.concat([buf, chunk]);
    const parsed = decodeServerFrames(buf);
    buf = parsed.rest;
    frames.push(...parsed.frames);
  };
  collect();
  if (predicate(frames)) return frames;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timed out waiting for WS frame (got ${frames.length})`));
    }, timeoutMs);
    timer.unref?.();
    const onData = chunk => {
      collect(chunk);
      if (predicate(frames)) { cleanup(); resolve(frames); }
    };
    const onEnd = () => { cleanup(); resolve(frames); };
    const cleanup = () => {
      clearTimeout(timer);
      sock.off('data', onData);
      sock.off('end', onEnd);
      sock.off('close', onEnd);
      sock.off('error', onEnd);
    };
    sock.on('data', onData);
    sock.on('end', onEnd);
    sock.on('close', onEnd);
    sock.on('error', onEnd);
  });
}

function waitClose(sock, timeoutMs = 2000) {
  if (sock.closed) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(() => { sock.destroy(); resolve(); }, timeoutMs);
    timer.unref?.();
    sock.once('close', () => { clearTimeout(timer); resolve(); });
  });
}

test('F5-570 live loopback soak: 200 concurrent HTTP + 30 WS /udp sessions with clean resource teardown', async t => {
  const startedAt = performance.now();
  const unhandledRejections = [];
  const uncaughtExceptions = [];
  const warnings = [];
  const onRejection = err => unhandledRejections.push(err);
  const onException = err => uncaughtExceptions.push(err);
  const onWarning = w => warnings.push(w);
  process.on('unhandledRejection', onRejection);
  process.on('uncaughtException', onException);
  process.on('warning', onWarning);
  t.after(() => {
    process.off('unhandledRejection', onRejection);
    process.off('uncaughtException', onException);
    process.off('warning', onWarning);
  });

  const f = makeFixture(t);
  const echo = createSocket('udp4');
  let echoClosed = false;
  const closeEcho = () => { if (!echoClosed) { echoClosed = true; try { echo.close(); } catch {} } };
  t.after(closeEcho);
  echo.on('message', (msg, rinfo) => {
    if (!echoClosed) echo.send(Buffer.concat([Buffer.from('echo:'), msg]), rinfo.port, rinfo.address);
  });
  echo.bind(0, '127.0.0.1');
  await once(echo, 'listening');
  const echoPort = echo.address().port;

  // Baseline after UDP echo server is created? No, measure server + soak delta directly:
  const server = gateway(DEFAULT_TARGET, makeMockGame(f.game), { native: { appDir: f.app } });
  let serverClosed = false;
  t.after(() => {
    if (!serverClosed) {
      server.closeAllConnections?.();
      try { server.close(); } catch {}
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const host = `127.0.0.1:${port}`;
  const origin = `http://${host}`;

  // Prime catalog / manifest once and capture baseline resource state.
  const cfgRes = await httpCall(port, '/native/config.json', { headers: { Host: host } });
  assert.equal(cfgRes.status, 200);
  const cfg = JSON.parse(cfgRes.body.toString('utf8'));
  assert.equal(cfg.ready, true);
  assert.ok(cfg.bootId);

  const manRes = await httpCall(port, '/native/archive/manifest', {
    headers: { Host: host, ...ARCHIVE_HDR, 'X-SWG-Boot': cfg.bootId },
  });
  assert.equal(manRes.status, 200);
  const manifest = JSON.parse(manRes.body.toString('utf8'));
  const archiveId = manifest.files[0].id;

  // Snapshot baseline active resources and open FD count AFTER idle listening server is up.
  await new Promise(r => setImmediate(r));
  const baselineResources = countResources();
  const baselineFds = fdCount();

  // ---- 1) Burst 200 concurrent HTTP requests ----
  const agent = new Agent({ keepAlive: false, maxSockets: 256 });
  t.after(() => agent.destroy());

  const httpTasks = [];
  const counts = {
    nativeAssets: 0,
    rangedArchive: 0,
    method405: 0,
    forbidden403: 0,
    bad400: 0,
    aborts: 0,
    statusCalls: 0,
  };

  for (let i = 0; i < 200; i++) {
    // macOS caps the listen backlog at 128 (kern.ipc.somaxconn) and resets the overflow.
    if (process.platform === 'darwin' && i === 100) await Promise.allSettled(httpTasks);
    const slot = i % 20;
    if (slot < 4) {
      // Valid /native/* assets (HTML, OWN mjs, app mjs, 256 KiB wasm stream).
      counts.nativeAssets++;
      const paths = ['/native/', '/native/native-boot.mjs', '/native/SwgClient.mjs', '/native/SwgClient.wasm'];
      const p = paths[slot];
      httpTasks.push(httpCall(port, p, { headers: { Host: host }, agent }).then(r => {
        assert.equal(r.status, 200, `asset ${p}`);
        if (p === '/native/SwgClient.wasm') {
          assert.equal(r.body.length, f.wasm.length);
          assert.equal(sha256(r.body), f.wasmSha);
        }
        return 'asset';
      }));
    } else if (slot < 8) {
      // Ranged /native/archive/<id> (including max-range and edge offsets).
      counts.rangedArchive++;
      const ranges = [
        [0, 1023],
        [4096, 69631],
        [524288, 524288 + MAX_RANGE - 1],
        [f.toc.length - 4096, f.toc.length - 1],
      ];
      const [a, b] = ranges[slot - 4];
      httpTasks.push(httpCall(port, `/native/archive/${archiveId}`, {
        headers: { Host: host, ...ARCHIVE_HDR, Range: `bytes=${a}-${b}` },
        agent,
      }).then(r => {
        assert.equal(r.status, 206, `range ${a}-${b}`);
        assert.equal(r.headers['content-range'], `bytes ${a}-${b}/${f.toc.length}`);
        assert.deepEqual(r.body, f.toc.subarray(a, b + 1));
        return 'range';
      }));
    } else if (slot < 10) {
      // 405 POST/PUT on /native/* routes.
      counts.method405++;
      const method = slot === 8 ? 'POST' : 'PUT';
      const p = i % 40 < 20 ? '/native/SwgClient.mjs' : '/native/archive/manifest';
      httpTasks.push(httpCall(port, p, {
        method,
        headers: { Host: host, Origin: origin, ...ARCHIVE_HDR, 'Content-Type': 'application/json' },
        body: '{}',
        agent,
      }).then(r => {
        assert.equal(r.status, 405, `${method} ${p}`);
        assert.equal(r.headers.allow, 'GET');
        return '405';
      }));
    } else if (slot < 13) {
      // 403 bad Origin / Sec-Fetch-Site.
      counts.forbidden403++;
      if (slot === 10) {
        httpTasks.push(httpCall(port, '/native/config.json', {
          headers: { Host: host, Origin: 'http://evil.example' },
          agent,
        }).then(r => { assert.equal(r.status, 403); return '403'; }));
      } else if (slot === 11) {
        httpTasks.push(httpCall(port, '/native/SwgClient.wasm', {
          headers: { Host: host, 'Sec-Fetch-Site': 'cross-site' },
          agent,
        }).then(r => { assert.equal(r.status, 403); return '403'; }));
      } else {
        httpTasks.push(httpCall(port, '/api/game-files', {
          method: 'POST',
          headers: { Host: host, Origin: origin, 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' },
          body: '{"action":"status"}',
          agent,
        }).then(r => { assert.equal(r.status, 403); return '403'; }));
      }
    } else if (slot < 15) {
      // 400 oversized bodies (declared Content-Length AND chunked) + duplicate Host.
      counts.bad400++;
      if (slot === 13) {
        const big = JSON.stringify({ action: 'status', pad: 'z'.repeat(3000) });
        httpTasks.push(httpCall(port, '/api/game-files', {
          method: 'POST',
          headers: { Host: host, Origin: origin, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(big) },
          body: big,
          agent,
        }).then(r => { assert.equal(r.status, 400); return '400'; }));
      } else if (i % 40 < 20) {
        httpTasks.push(chunkedOversizedPost(port, host, '/api/game-files').then(r => {
          assert.equal(r.status, 400);
          return '400';
        }));
      } else {
        httpTasks.push(rawHttp(port,
          `GET /native/status.json HTTP/1.1\r\nHost: ${host}\r\nHost: ${host}\r\nConnection: close\r\n\r\n`,
        ).then(buf => {
          assert.match(buf.toString('latin1'), /^HTTP\/1\.1 400 /);
          return '400';
        }));
      }
    } else if (slot < 18) {
      // Mid-body & mid-stream client aborts.
      counts.aborts++;
      if (slot === 15) {
        httpTasks.push(abortMidBodyPost(port, host, '/api/game-files').then(() => 'abort'));
      } else if (slot === 16) {
        httpTasks.push(abortMidResponse(port, '/native/SwgClient.wasm', { Host: host }, { onHeadersOnly: i % 2 === 0 }).then(() => 'abort'));
      } else {
        httpTasks.push(abortMidResponse(port, `/native/archive/${archiveId}`, {
          Host: host, ...ARCHIVE_HDR, Range: `bytes=0-${MAX_RANGE - 1}`,
        }).then(() => 'abort'));
      }
    } else {
      // Status calls: /api/status (404), /native/status.json (200), /api/game-files status (200), /native/udp-stats.json (200).
      counts.statusCalls++;
      const sub = (Math.floor(i / 20) + (slot - 18)) % 4;
      if (sub === 0) {
        httpTasks.push(httpCall(port, '/api/status', { headers: { Host: host }, agent }).then(r => {
          assert.equal(r.status, 404);
          return 'status';
        }));
      } else if (sub === 1) {
        httpTasks.push(httpCall(port, '/native/status.json', { headers: { Host: host }, agent }).then(r => {
          assert.equal(r.status, 200);
          const body = JSON.parse(r.body.toString('utf8'));
          assert.equal(body.ready, true);
          return 'status';
        }));
      } else if (sub === 2) {
        httpTasks.push(httpCall(port, '/api/game-files', {
          method: 'POST',
          headers: { Host: host, Origin: origin, 'Content-Type': 'application/json' },
          body: '{"action":"status"}',
          agent,
        }).then(r => {
          assert.equal(r.status, 200);
          const body = JSON.parse(r.body.toString('utf8'));
          assert.equal(body.ready, true);
          return 'status';
        }));
      } else {
        httpTasks.push(httpCall(port, '/native/udp-stats.json', { headers: { Host: host }, agent }).then(r => {
          assert.equal(r.status, 200);
          return 'status';
        }));
      }
    }
  }

  assert.equal(httpTasks.length, 200);
  const httpResults = await Promise.all(httpTasks);
  assert.equal(httpResults.length, 200);

  // ---- 2) Burst 30 concurrent WebSocket /udp relay sessions ----
  const wsCounts = { echo: 0, destroy: 0, badOrigin: 0, oversized: 0, protocolErr: 0 };
  const wsTasks = [];

  for (let i = 0; i < 30; i++) {
    if (i < 10) {
      // Connect, bidirectional echo + ping/pong, clean close.
      wsCounts.echo++;
      const payload = Buffer.from(`f5-570-echo-${i}`);
      const hdr = Buffer.from([127, 0, 0, 1, 0, 0]);
      hdr.writeUInt16BE(echoPort, 4);
      wsTasks.push((async () => {
        const { sock, status, headerText, rest, key } = await openRawWs(port, { host, origin });
        assert.equal(status, 101);
        const expectedAccept = createHash('sha1').update(key + WS_GUID).digest('base64');
        assert.match(headerText, new RegExp(`Sec-WebSocket-Accept: ${expectedAccept.replace(/[+/=]/g, '\\$&')}`, 'i'));
        sock.write(encodeClientFrame(Buffer.concat([hdr, payload]), 2));
        sock.write(encodeClientFrame(Buffer.from('pg'), 9));
        const frames = await waitWsFrames(sock, rest, fs => fs.some(x => x.opcode === 2) && fs.some(x => x.opcode === 10));
        const bin = frames.find(x => x.opcode === 2);
        assert.ok(bin, `echo session ${i} missing binary frame`);
        assert.deepEqual([...bin.data.subarray(0, 4)], [127, 0, 0, 1]);
        assert.equal(bin.data.readUInt16BE(4), echoPort);
        assert.deepEqual(bin.data.subarray(6), Buffer.concat([Buffer.from('echo:'), payload]));
        const pong = frames.find(x => x.opcode === 10);
        assert.ok(pong && pong.data.equals(Buffer.from('pg')));
        sock.end(encodeClientFrame(Buffer.from([0x03, 0xe8]), 8));
        await waitClose(sock);
      })());
    } else if (i < 16) {
      // Abrupt TCP destroy immediately after sending a datagram (or partial frame).
      wsCounts.destroy++;
      const hdr = Buffer.from([127, 0, 0, 1, 0, 0]);
      hdr.writeUInt16BE(echoPort, 4);
      wsTasks.push((async () => {
        const { sock, status } = await openRawWs(port, { host, origin });
        assert.equal(status, 101);
        if (i % 2 === 0) {
          sock.write(encodeClientFrame(Buffer.concat([hdr, Buffer.from(`drop-${i}`)]), 2));
        } else {
          // Send truncated masked frame header then destroy TCP immediately.
          sock.write(Buffer.from([0x82, 0x8a, 0x01, 0x02]));
        }
        sock.destroy();
        await waitClose(sock);
      })());
    } else if (i < 21) {
      // Invalid origin rejected with 403.
      wsCounts.badOrigin++;
      wsTasks.push((async () => {
        const badOrigin = i % 2 === 0 ? 'http://evil.example' : undefined;
        const { sock, status } = await openRawWs(port, { host, origin: badOrigin });
        assert.equal(status, 403);
        await waitClose(sock);
      })());
    } else if (i < 27) {
      // Oversized frame (64-bit length > MAX_DATAGRAM + 6 OR fragmented > MAX_DATAGRAM + 6) -> close 1009.
      wsCounts.oversized++;
      wsTasks.push((async () => {
        const { sock, status, rest } = await openRawWs(port, { host, origin });
        assert.equal(status, 101);
        if (i < 25) {
          sock.write(encodeClientFrame(Buffer.alloc(0), 2, { force64Len: MAX_DATAGRAM + 64 }));
        } else {
          // Two fragments exceeding MAX_DATAGRAM + 6.
          sock.write(encodeClientFrame(Buffer.alloc(40000, 0x41), 2, { fin: false }));
          sock.write(encodeClientFrame(Buffer.alloc(30000, 0x42), 0, { fin: true }));
        }
        const frames = await waitWsFrames(sock, rest, fs => fs.some(x => x.opcode === 8));
        const closeFrame = frames.find(x => x.opcode === 8);
        assert.ok(closeFrame && closeFrame.data.length >= 2, `oversized session ${i} missing close frame`);
        assert.equal(closeFrame.data.readUInt16BE(0), 1009);
        await waitClose(sock);
      })());
    } else {
      // Unmasked / protocol error -> close 1002.
      wsCounts.protocolErr++;
      wsTasks.push((async () => {
        const { sock, status, rest } = await openRawWs(port, { host, origin });
        assert.equal(status, 101);
        sock.write(encodeClientFrame(Buffer.from('bad'), 2, { masked: false }));
        const frames = await waitWsFrames(sock, rest, fs => fs.some(x => x.opcode === 8));
        const closeFrame = frames.find(x => x.opcode === 8);
        assert.ok(closeFrame && closeFrame.data.length >= 2);
        assert.equal(closeFrame.data.readUInt16BE(0), 1002);
        await waitClose(sock);
      })());
    }
  }

  assert.equal(wsTasks.length, 30);
  await Promise.all(wsTasks);

  // Brief settle so server-side close handlers finish updating counters and closing UDP sockets.
  await new Promise(r => setTimeout(r, 80));

  const statsRes = await httpCall(port, '/native/udp-stats.json', { headers: { Host: host }, agent });
  assert.equal(statsRes.status, 200);
  const stats = JSON.parse(statsRes.body.toString('utf8'));
  assert.equal(stats.activeSessions, 0, `expected 0 activeSessions, got ${stats.activeSessions}`);
  assert.ok(stats.packetsIn >= wsCounts.echo, `packetsIn=${stats.packetsIn}`);
  assert.ok(stats.packetsOut >= wsCounts.echo, `packetsOut=${stats.packetsOut}`);
  assert.equal(stats.rejectedOrigins, wsCounts.badOrigin, `rejectedOrigins=${stats.rejectedOrigins}`);

  // ---- 3) Clean shutdown within 1s & leak/error verification ----
  agent.destroy();
  const closeStart = performance.now();
  const closePromise = once(server, 'close');
  server.close();
  // Keep-alive idle sockets from priming/stats should not block close beyond 1s.
  let closeTimer;
  await Promise.race([
    closePromise,
    new Promise((_, reject) => {
      closeTimer = setTimeout(() => reject(new Error('server.close() exceeded 1000ms')), 1000);
      closeTimer.unref?.();
    }),
  ]);
  clearTimeout(closeTimer);
  serverClosed = true;
  const closeMs = performance.now() - closeStart;
  assert.ok(closeMs <= 1000, `server closed in ${closeMs.toFixed(1)}ms (>1000ms)`);

  // Allow libuv close callbacks for TCP/UDP/FileHandle handles to finalize.
  await new Promise(r => setTimeout(r, 60));

  const afterResources = countResources();
  const afterFds = fdCount();

  // Compare against baseline (subtract the listening TCPServerWrap that we intentionally closed).
  const expectedBaseline = new Map(baselineResources);
  const delta = resourceDelta(expectedBaseline, afterResources);
  const leakedHandles = Object.entries(delta).filter(([k]) =>
    /TCPWrap|TCPSocketWrap|UDPWrap|FSReqCallback|FileHandle|Timeout|Immediate|PipeWrap/.test(k),
  );
  assert.deepEqual(leakedHandles, [], `dangling resources detected: ${JSON.stringify(delta)}`);

  if (baselineFds !== null && afterFds !== null) {
    assert.ok(afterFds <= baselineFds, `FD count grew: before=${baselineFds} after=${afterFds}`);
  }

  assert.equal(unhandledRejections.length, 0, `unhandledRejections: ${unhandledRejections.map(String).join('; ')}`);
  assert.equal(uncaughtExceptions.length, 0, `uncaughtExceptions: ${uncaughtExceptions.map(String).join('; ')}`);
  const errInvalidStateWarnings = warnings.filter(w =>
    String(w?.code ?? w?.message ?? w).includes('ERR_INVALID_STATE') ||
    /FileHandle/i.test(String(w?.message ?? w)),
  );
  assert.deepEqual(errInvalidStateWarnings, [], `FileHandle warnings: ${errInvalidStateWarnings.map(String).join('; ')}`);

  const elapsedMs = performance.now() - startedAt;
  assert.ok(elapsedMs <= 5000, `soak test took ${elapsedMs.toFixed(1)}ms (>5000ms)`);

  t.diagnostic(JSON.stringify({
    elapsedMs: Number(elapsedMs.toFixed(1)),
    closeMs: Number(closeMs.toFixed(1)),
    httpCounts: counts,
    wsCounts,
    udpStats: stats,
    fdDelta: baselineFds !== null && afterFds !== null ? afterFds - baselineFds : null,
    resourceDelta: delta,
  }));
});

test('F5-570 udp-relay: null server.address() on upgrade rejects cleanly without throwing', async () => {
  const { createServer } = await import('node:http');
  const { attachUdpRelay } = await import(pathToFileURL(join(REPO_ROOT, 'lib/udp-relay.js')).href);

  const s = createServer();
  attachUdpRelay(s);
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const port = s.address().port;
  const host = `127.0.0.1:${port}`;
  s.close();
  await once(s, 'close');
  let ended = false;
  let destroyed = false;
  const fakeReq = {
    url: '/udp',
    socket: { remoteAddress: '127.0.0.1' },
    headers: {
      host,
      origin: `http://${host}`,
      upgrade: 'websocket',
      'sec-websocket-version': '13',
      'sec-websocket-key': makeWsKey(),
    },
  };
  const fakeSock = {
    destroyed: false,
    writable: true,
    on() {},
    once() {},
    end() { ended = true; },
    write() {},
    setNoDelay() {},
    destroy() { destroyed = true; this.destroyed = true; },
  };
  assert.doesNotThrow(() => s.emit('upgrade', fakeReq, fakeSock));
  assert.ok(ended || destroyed, 'expected socket to be ended or destroyed when server.address() is null');
});

test('F5-570 udp-relay: half-open rejected 403 upgrade drains and allows server.close() <= 1s', async t => {
  const { createServer } = await import('node:http');
  const { attachUdpRelay } = await import(pathToFileURL(join(REPO_ROOT, 'lib/udp-relay.js')).href);

  const s = createServer();
  const relay = attachUdpRelay(s);
  t.after(() => { s.closeAllConnections?.(); try { s.close(); } catch {} });
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const port = s.address().port;
  const sock = createConnection({ host: '127.0.0.1', port, allowHalfOpen: true });
  t.after(() => sock.destroy());
  await once(sock, 'connect');
  sock.write(
    `GET /udp HTTP/1.1\r\n` +
    `Host: 127.0.0.1:${port}\r\n` +
    `Upgrade: websocket\r\n` +
    `Connection: Upgrade\r\n` +
    `Sec-WebSocket-Key: ${makeWsKey()}\r\n` +
    `Sec-WebSocket-Version: 13\r\n` +
    `Origin: http://evil.example\r\n\r\n`,
  );
  const [resp] = await once(sock, 'data');
  assert.match(resp.toString('latin1'), /^HTTP\/1\.1 403 /);
  assert.equal(relay.stats().rejectedOrigins, 1);

  const t0 = performance.now();
  let timer;
  const closePromise = once(s, 'close');
  s.close();
  await Promise.race([
    closePromise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        s.closeAllConnections?.();
        reject(new Error('server.close() hung after half-open 403 upgrade'));
      }, 1000);
      timer.unref?.();
    }),
  ]);
  clearTimeout(timer);
  assert.ok(performance.now() - t0 <= 1000);
  assert.equal(relay.stats().activeSessions, 0);
});
