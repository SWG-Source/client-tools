import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { attachUdpRelay } from '../lib/udp-relay.js';

function addrHeader(ip, port) {
  const head = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => { head[i] = Number(n); });
  head.writeUInt16BE(port, 4);
  return head;
}

function makeClientFrame(payload, { opcode = 2, fin = true, mask = Buffer.from([0x37, 0xfa, 0x21, 0x3d]) } = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = data.length;
  const head = len < 126
    ? Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | len])
    : Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | 126, len >> 8, len & 0xff]);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, masked]);
}

function waitFor(fn, { timeoutMs = 1500, intervalMs = 10, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = () => {
      if (fn()) return resolve();
      if (Date.now() >= deadline) return reject(new Error(`Timed out waiting for ${label}`));
      setTimeout(check, intervalMs);
    };
    check();
  });
}

function countResources(name) {
  if (typeof process.getActiveResourcesInfo !== 'function') return null;
  return process.getActiveResourcesInfo().filter(r => r === name).length;
}

function countUdpHandles() {
  if (typeof process.getActiveResourcesInfo !== 'function') return null;
  return process.getActiveResourcesInfo().filter(r => r === 'UDPWrap' || r === 'UDPSocketWrap').length;
}

async function startRelayServer() {
  const server = createServer();
  const relay = attachUdpRelay(server);
  const serverSockets = new Set();
  server.on('upgrade', (_req, sock) => {
    serverSockets.add(sock);
    sock.once('close', () => serverSockets.delete(sock));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, relay, port: server.address().port, serverSockets };
}

async function closeServer(server, serverSockets) {
  if (serverSockets) {
    for (const sock of serverSockets) {
      if (!sock.destroyed) sock.destroy();
    }
  }
  if (!server.listening) return;
  await new Promise(resolve => server.close(resolve));
}

async function startEchoSocket() {
  const echo = createSocket('udp4');
  await new Promise(resolve => echo.bind(0, '127.0.0.1', resolve));
  echo.on('message', (msg, rinfo) => echo.send(msg, rinfo.port, rinfo.address));
  return { echo, port: echo.address().port };
}

async function closeEchoSocket(echo) {
  await new Promise(resolve => {
    try { echo.close(resolve); } catch { resolve(); }
  });
}

async function openRawWs(port) {
  const socket = connect(port, '127.0.0.1');
  socket.on('error', () => {});
  let closed = false;
  const closePromise = new Promise(resolve => {
    socket.once('close', () => { closed = true; resolve(); });
  });
  await new Promise(resolve => socket.once('connect', resolve));

  const req = [
    'GET /udp HTTP/1.1',
    `Host: 127.0.0.1:${port}`,
    `Origin: http://127.0.0.1:${port}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
    'Sec-WebSocket-Version: 13',
    '',
    '',
  ].join('\r\n');

  let headerBuf = Buffer.alloc(0);
  let restBuf = Buffer.alloc(0);
  const frameWaiters = [];
  const checkFrames = () => {
    while (frameWaiters.length > 0 && restBuf.length >= 2) {
      const opcode = restBuf[0] & 0x0f;
      let len = restBuf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (restBuf.length < 4) return;
        len = restBuf.readUInt16BE(2);
        off = 4;
      }
      if (restBuf.length < off + len) return;
      const data = Buffer.from(restBuf.subarray(off, off + len));
      restBuf = restBuf.subarray(off + len);
      frameWaiters.shift().resolve({ opcode, data });
    }
  };

  await new Promise((resolve, reject) => {
    const onData = chunk => {
      headerBuf = Buffer.concat([headerBuf, chunk]);
      const idx = headerBuf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      socket.off('data', onData);
      const head = headerBuf.subarray(0, idx).toString('latin1');
      if (!head.startsWith('HTTP/1.1 101 ')) return reject(new Error(`Unexpected upgrade response: ${head.split('\r\n')[0]}`));
      restBuf = headerBuf.subarray(idx + 4);
      socket.on('data', more => {
        restBuf = Buffer.concat([restBuf, more]);
        checkFrames();
      });
      resolve();
    };
    socket.on('data', onData);
    socket.write(req);
  });

  return {
    socket,
    isClosed: () => closed,
    waitClose: (timeoutMs = 1500) => Promise.race([
      closePromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out waiting for socket close')), timeoutMs).unref()),
    ]),
    nextFrame: (timeoutMs = 1500) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for frame')), timeoutMs);
      timer.unref();
      frameWaiters.push({
        resolve: frame => { clearTimeout(timer); resolve(frame); },
      });
      checkFrames();
    }),
  };
}

async function rawUpgradeReject(port, { path = '/udp', origin, key = 'dGhlIHNhbXBsZSBub25jZQ==', upgrade = 'websocket' } = {}) {
  const socket = connect(port, '127.0.0.1');
  socket.on('error', () => {});
  await new Promise(resolve => socket.once('connect', resolve));

  const lines = [
    `GET ${path} HTTP/1.1`,
    `Host: 127.0.0.1:${port}`,
    ...(origin !== null && origin !== undefined ? [`Origin: ${origin}`] : []),
    ...(upgrade !== null && upgrade !== undefined ? [`Upgrade: ${upgrade}`] : []),
    'Connection: Upgrade',
    ...(key !== null && key !== undefined ? [`Sec-WebSocket-Key: ${key}`] : []),
    'Sec-WebSocket-Version: 13',
    '',
    '',
  ];

  const status = await new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const onData = chunk => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf('\r\n');
      if (idx === -1) return;
      socket.off('data', onData);
      const line = buf.subarray(0, idx).toString('latin1');
      const m = /^HTTP\/1\.1 (\d{3})\b/.exec(line);
      if (!m) return reject(new Error(`Unexpected status line: ${line}`));
      resolve(Number(m[1]));
    };
    socket.on('data', onData);
    socket.once('close', () => reject(new Error('Socket closed before HTTP status line')));
    socket.write(lines.join('\r\n'));
  });

  return { socket, status };
}

test('bare TCP FIN on idle upgraded socket cleans up activeSessions, UDPWrap, and TCPSocketWrap immediately', async () => {
  const { server, relay, port, serverSockets } = await startRelayServer();
  const baselineUdp = countUdpHandles();
  const baselineTcp = countResources('TCPSocketWrap');
  let client = null;

  try {
    client = await openRawWs(port);
    await waitFor(() => relay.stats().activeSessions === 1, { label: 'activeSessions === 1' });
    const openUdp = countUdpHandles();
    if (openUdp !== null && baselineUdp !== null) {
      // Relay sockets are intentionally unref'd so idle sessions do not pin the event loop.
      assert.ok(openUdp >= baselineUdp, `expected UDPWrap count >= baseline (${baselineUdp}), got ${openUdp}`);
    }

    // Half-close with a bare TCP FIN (no WebSocket Close frame).
    // Under Node's HTTP allowHalfOpen: true default, missing socket.on('end', close) leaks forever.
    client.socket.end();

    await client.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0, { label: 'activeSessions === 0 after bare FIN' });
    if (baselineUdp !== null && openUdp !== null) {
      const targetUdp = openUdp > baselineUdp ? Math.min(baselineUdp, openUdp - 1) : baselineUdp;
      await waitFor(() => countUdpHandles() <= targetUdp, { label: `UDPWrap <= ${targetUdp} after bare FIN` });
    }
    if (baselineTcp !== null) {
      await waitFor(() => countResources('TCPSocketWrap') <= baselineTcp, { label: 'TCPSocketWrap return to baseline after bare FIN' });
    }
    assert.equal(relay.stats().activeSessions, 0);
  } finally {
    if (client && !client.isClosed()) client.socket.destroy();
    await closeServer(server, serverSockets);
  }
});

test('bare TCP FIN after UDP echo, truncated frame, and concurrent burst reclaims all handles with exact stats', async () => {
  const { echo, port: echoPort } = await startEchoSocket();
  const { server, relay, port, serverSockets } = await startRelayServer();
  const baselineUdp = countUdpHandles();
  const baselineTcp = countResources('TCPSocketWrap');
  const openClients = [];

  try {
    // 1. After live UDP echo round-trip.
    const ws1 = await openRawWs(port);
    openClients.push(ws1);
    await waitFor(() => relay.stats().activeSessions === 1, { label: 'ws1 active' });
    const payload = Buffer.from('fin-after-echo');
    ws1.socket.write(makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', echoPort), payload])));
    const reply = await ws1.nextFrame();
    assert.deepEqual(reply.data.subarray(6), payload);
    ws1.socket.end();
    await ws1.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0, { label: 'activeSessions === 0 after ws1 FIN' });

    // 2. After truncated masked frame header followed by bare TCP FIN.
    const ws2 = await openRawWs(port);
    openClients.push(ws2);
    await waitFor(() => relay.stats().activeSessions === 1, { label: 'ws2 active' });
    ws2.socket.write(Buffer.from([0x82, 0x90, 0x01, 0x02]));
    ws2.socket.end();
    await ws2.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0, { label: 'activeSessions === 0 after ws2 FIN' });

    // 3. Burst of 3 concurrent sessions all disconnecting via bare TCP FIN.
    const burst = await Promise.all([openRawWs(port), openRawWs(port), openRawWs(port)]);
    openClients.push(...burst);
    await waitFor(() => relay.stats().activeSessions === 3, { label: 'burst activeSessions === 3' });
    for (const c of burst) c.socket.end();
    await Promise.all(burst.map(c => c.waitClose()));
    await waitFor(() => relay.stats().activeSessions === 0, { label: 'activeSessions === 0 after burst FIN' });

    assert.deepEqual(relay.stats(), {
      activeSessions: 0,
      packetsIn: 1,
      packetsOut: 1,
      bytesIn: payload.length,
      bytesOut: payload.length,
      droppedPackets: 0,
      rejectedOrigins: 0,
    });
    if (baselineUdp !== null) {
      await waitFor(() => countUdpHandles() <= baselineUdp, { label: 'UDPWrap baseline after FIN scenarios' });
      assert.ok(countUdpHandles() <= baselineUdp, `UDPWrap leak: ${countUdpHandles()} > ${baselineUdp}`);
    }
    if (baselineTcp !== null) {
      await waitFor(() => countResources('TCPSocketWrap') <= baselineTcp, { label: 'TCPSocketWrap baseline after FIN scenarios' });
      assert.ok(countResources('TCPSocketWrap') <= baselineTcp, `TCPSocketWrap leak: ${countResources('TCPSocketWrap')} > ${baselineTcp}`);
    }
  } finally {
    for (const c of openClients) {
      if (!c.isClosed()) c.socket.destroy();
    }
    await closeEchoSocket(echo);
    await closeServer(server, serverSockets);
  }
});

test('WS Close followed by bare TCP FIN is idempotent and subsequent session remains healthy', async () => {
  const { echo, port: echoPort } = await startEchoSocket();
  const { server, relay, port, serverSockets } = await startRelayServer();
  const baselineUdp = countUdpHandles();
  const openClients = [];

  try {
    const ws1 = await openRawWs(port);
    openClients.push(ws1);
    await waitFor(() => relay.stats().activeSessions === 1, { label: 'ws1 active' });
    ws1.socket.write(makeClientFrame(Buffer.from([0x03, 0xe8]), { opcode: 8 }));
    ws1.socket.end();
    await ws1.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0, { label: 'ws1 closed to 0' });
    assert.equal(relay.stats().activeSessions, 0);

    // Follow with a healthy session to ensure server continues serving normally.
    const ws2 = await openRawWs(port);
    openClients.push(ws2);
    await waitFor(() => relay.stats().activeSessions === 1, { label: 'ws2 active' });
    const msg = Buffer.from('still-alive');
    ws2.socket.write(makeClientFrame(Buffer.concat([addrHeader('127.0.0.1', echoPort), msg])));
    const r = await ws2.nextFrame();
    assert.deepEqual(r.data.subarray(6), msg);
    ws2.socket.end();
    await ws2.waitClose();
    await waitFor(() => relay.stats().activeSessions === 0, { label: 'ws2 closed to 0' });

    if (baselineUdp !== null) {
      await waitFor(() => countUdpHandles() <= baselineUdp, { label: 'UDPWrap baseline after close+FIN' });
      assert.ok(countUdpHandles() <= baselineUdp, `UDPWrap leak: ${countUdpHandles()} > ${baselineUdp}`);
    }
  } finally {
    for (const c of openClients) {
      if (!c.isClosed()) c.socket.destroy();
    }
    await closeEchoSocket(echo);
    await closeServer(server, serverSockets);
  }
});

test('pre-upgrade reject (403, 404, 400) tolerates immediate TCP RST with zero uncaught ECONNRESET errors', async () => {
  const { server, relay, port, serverSockets } = await startRelayServer();
  const baselineUdp = countUdpHandles();
  const baselineTcp = countResources('TCPSocketWrap');

  // Observe server upgrade socket error listener count synchronously after attachUdpRelay's handler runs.
  const errorListenerCounts = [];
  server.on('upgrade', (_req, sock) => {
    errorListenerCounts.push(sock.listenerCount('error'));
  });

  const uncaught = [];
  const onUncaught = err => { uncaught.push(err); };
  process.on('uncaughtException', onUncaught);

  try {
    // Deterministic post-status TCP RST for each reject() path: 403, 404, 400.
    const cases = [
      { expected: 403, opts: { origin: 'http://evil.example' } },
      { expected: 404, opts: { path: '/wrong-path', origin: `http://127.0.0.1:${port}` } },
      { expected: 400, opts: { origin: `http://127.0.0.1:${port}`, key: null } },
    ];

    for (const { expected, opts } of cases) {
      const res = await rawUpgradeReject(port, opts);
      assert.equal(res.status, expected);
      res.socket.resetAndDestroy();
    }

    await waitFor(
      () => errorListenerCounts.length === 3 && relay.stats().rejectedOrigins === 1 && relay.stats().activeSessions === 0 && serverSockets.size === 0,
      { label: 'pre-upgrade reject handlers and relay stats to settle' },
    );

    assert.equal(errorListenerCounts.length, 3);
    assert.ok(
      errorListenerCounts.every(n => n >= 1),
      `reject() must attach socket error listener before end(); observed listenerCounts: ${JSON.stringify(errorListenerCounts)}`,
    );
    assert.deepEqual(
      uncaught.map(e => e.code || e.message),
      [],
      `unexpected uncaught error(s) on rejected upgrade RST: ${uncaught.map(e => e.code || e.message).join(', ')}`,
    );
    assert.equal(relay.stats().rejectedOrigins, 1);
    assert.equal(relay.stats().activeSessions, 0);

    // Tight burst: write 403/404/400 requests and RST immediately to race socket.end().
    const raceRequests = [
      `GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://evil.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
      `GET /nope HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
      `GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`,
    ];
    for (let i = 0; i < 9; i++) {
      const sock = connect(port, '127.0.0.1');
      sock.on('error', () => {});
      await new Promise(resolve => sock.once('connect', resolve));
      sock.write(raceRequests[i % raceRequests.length]);
      sock.resetAndDestroy();
    }

    await waitFor(
      () => relay.stats().activeSessions === 0 && serverSockets.size === 0 && (baselineTcp === null || countResources('TCPSocketWrap') <= baselineTcp),
      { label: 'RST race burst relay stats and sockets to settle' },
    );

    assert.deepEqual(
      uncaught.map(e => e.code || e.message),
      [],
      `unexpected uncaught error(s) during RST race burst: ${uncaught.map(e => e.code || e.message).join(', ')}`,
    );
    assert.equal(relay.stats().activeSessions, 0);
    if (baselineUdp !== null) {
      await waitFor(() => countUdpHandles() <= baselineUdp, { label: 'UDPWrap baseline after RST rejects' });
      assert.ok(countUdpHandles() <= baselineUdp);
    }
    if (baselineTcp !== null) {
      await waitFor(() => countResources('TCPSocketWrap') <= baselineTcp, { label: 'TCPSocketWrap baseline after RST rejects' });
      assert.ok(countResources('TCPSocketWrap') <= baselineTcp);
    }
  } finally {
    process.removeListener('uncaughtException', onUncaught);
    await closeServer(server, serverSockets);
  }
});
