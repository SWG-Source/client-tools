import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import { attachUdpRelay } from '../lib/udp-relay.js';

const WINSOCK_UNREACH_RE = /^SWG-ICMP\/1 unreach (\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}) (\d{1,5})$/;
const STAT_KEYS = [
  'activeSessions',
  'bytesIn',
  'bytesOut',
  'droppedPackets',
  'packetsIn',
  'packetsOut',
  'rejectedOrigins',
];

function addrHeader(ip, port) {
  const head = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => { head[i] = Number(n); });
  head.writeUInt16BE(port, 4);
  return head;
}

function waitFor(fn, { timeoutMs = 2000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = () => {
      if (fn()) return resolve();
      if (Date.now() >= deadline) return reject(new Error('Timed out waiting for condition'));
      setTimeout(check, intervalMs);
    };
    check();
  });
}

function countUdpHandles() {
  if (typeof process.getActiveResourcesInfo !== 'function') return null;
  return process.getActiveResourcesInfo().filter(name => name === 'UDPWrap' || name === 'UDPSocketWrap').length;
}

async function getClosedLoopbackPort() {
  const tmp = createSocket('udp4');
  await new Promise(r => tmp.bind(0, '127.0.0.1', r));
  const port = tmp.address().port;
  await new Promise(r => tmp.close(r));
  return port;
}

async function openClient(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/udp`, { headers: { origin: `http://127.0.0.1:${port}` } });
  ws.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  const queue = [];
  const waiters = [];
  ws.onmessage = e => {
    const buf = Buffer.from(e.data);
    const w = waiters.shift();
    if (w) w.resolve(buf);
    else queue.push(buf);
  };
  const nextFrame = (timeoutMs = 2000) => {
    if (queue.length) return Promise.resolve(queue.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = waiters.indexOf(entry);
        if (i !== -1) waiters.splice(i, 1);
        reject(new Error('Timed out waiting for WS frame'));
      }, timeoutMs);
      const entry = {
        resolve: f => { clearTimeout(timer); resolve(f); },
        reject: e => { clearTimeout(timer); reject(e); },
      };
      waiters.push(entry);
    });
  };
  const close = () => ws.readyState === WebSocket.CLOSED
    ? Promise.resolve()
    : new Promise(resolve => { ws.addEventListener('close', resolve, { once: true }); ws.close(); });
  return { ws, nextFrame, close };
}

test('NET-05: closed primary loopback UDP port emits exact SWG-ICMP/1 unreach control frame and keeps session alive', async t => {
  const closedPort = await getClosedLoopbackPort();
  const echo = createSocket('udp4');
  await new Promise(r => echo.bind(0, '127.0.0.1', r));
  echo.on('message', (msg, rinfo) => echo.send(Buffer.concat([Buffer.from('ok:'), msg]), rinfo.port, rinfo.address));

  const server = createServer();
  const relay = attachUdpRelay(server);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  t.after(async () => {
    try { echo.close(); } catch {}
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  });

  const baseUdp = countUdpHandles();
  const client = await openClient(port);
  await waitFor(() => relay.stats().activeSessions === 1);

  const expectedText = `SWG-ICMP/1 unreach 127.0.0.1 ${closedPort}`;
  const expectedFrame = Buffer.concat([addrHeader('0.0.0.0', 0), Buffer.from(expectedText)]);

  // First send to closed primary peer emits exact control frame.
  client.ws.send(Buffer.concat([addrHeader('127.0.0.1', closedPort), Buffer.from('hello')]));
  const frame1 = await client.nextFrame();
  assert.deepEqual(frame1, expectedFrame);
  assert.match(frame1.subarray(6).toString('ascii'), WINSOCK_UNREACH_RE);
  assert.equal(relay.stats().activeSessions, 1);

  // Repeated send still emits control frame without tearing down session.
  // macOS reports about one refusal per 100 ms on a socket.
  if (process.platform === 'darwin') await new Promise(r => setTimeout(r, 150));
  client.ws.send(Buffer.concat([addrHeader('127.0.0.1', closedPort), Buffer.from('again')]));
  const frame2 = await client.nextFrame();
  assert.deepEqual(frame2, expectedFrame);
  assert.equal(relay.stats().activeSessions, 1);

  // Control frames do not falsely inflate packetsOut/bytesOut.
  assert.equal(relay.stats().packetsOut, 0);
  assert.equal(relay.stats().bytesOut, 0);

  // Session remains healthy and can talk to a live echo server.
  client.ws.send(Buffer.concat([addrHeader('127.0.0.1', echo.address().port), Buffer.from('ping')]));
  const reply = await client.nextFrame();
  assert.deepEqual([...reply.subarray(0, 4)], [127, 0, 0, 1]);
  assert.equal(reply.readUInt16BE(4), echo.address().port);
  assert.deepEqual(reply.subarray(6), Buffer.from('ok:ping'));
  assert.equal(relay.stats().packetsOut, 1);
  assert.equal(relay.stats().bytesOut, 7);
  assert.deepEqual(Object.keys(relay.stats()).sort(), STAT_KEYS);

  await client.close();
  await waitFor(() => relay.stats().activeSessions === 0);
  if (baseUdp !== null) {
    await waitFor(() => countUdpHandles() <= baseUdp);
  }
});

test('NET-05: closed secondary loopback UDP port emits exact SWG-ICMP/1 unreach after live primary peer', async t => {
  const closedPort = await getClosedLoopbackPort();
  const echo = createSocket('udp4');
  await new Promise(r => echo.bind(0, '127.0.0.1', r));
  echo.on('message', (msg, rinfo) => echo.send(Buffer.concat([Buffer.from('echo:'), msg]), rinfo.port, rinfo.address));

  const server = createServer();
  const relay = attachUdpRelay(server);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  t.after(async () => {
    try { echo.close(); } catch {}
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  });

  const baseUdp = countUdpHandles();
  const client = await openClient(port);
  await waitFor(() => relay.stats().activeSessions === 1);

  // Establish live primary peer first (so primary udp socket connects, receives reply, and disconnects).
  client.ws.send(Buffer.concat([addrHeader('127.0.0.1', echo.address().port), Buffer.from('first')]));
  const reply1 = await client.nextFrame();
  assert.deepEqual(reply1.subarray(6), Buffer.from('echo:first'));

  // Now send to a closed secondary loopback UDP port on the same WebSocket session.
  const expectedText = `SWG-ICMP/1 unreach 127.0.0.1 ${closedPort}`;
  const expectedFrame = Buffer.concat([addrHeader('0.0.0.0', 0), Buffer.from(expectedText)]);
  client.ws.send(Buffer.concat([addrHeader('127.0.0.1', closedPort), Buffer.from('probe')]));
  const unreachFrame = await client.nextFrame();
  assert.deepEqual(unreachFrame, expectedFrame);
  assert.match(unreachFrame.subarray(6).toString('ascii'), WINSOCK_UNREACH_RE);
  assert.equal(relay.stats().activeSessions, 1);

  // Primary echo peer continues working on the same session.
  client.ws.send(Buffer.concat([addrHeader('127.0.0.1', echo.address().port), Buffer.from('second')]));
  const reply2 = await client.nextFrame();
  assert.deepEqual(reply2.subarray(6), Buffer.from('echo:second'));
  assert.equal(relay.stats().packetsOut, 2);

  await client.close();
  await waitFor(() => relay.stats().activeSessions === 0);
  if (baseUdp !== null) {
    await waitFor(() => countUdpHandles() <= baseUdp);
  }
});

test('NET-05: suppresses SWG-ICMP/1 unreach when custom allow revokes the IP', async t => {
  const closedPort = await getClosedLoopbackPort();
  let allowed = true;
  const server = createServer();
  const relay = attachUdpRelay(server, { allow: ip => allowed && ip === '127.0.0.1' });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  });

  const client = await openClient(port);
  await waitFor(() => relay.stats().activeSessions === 1);

  // Confirm it works while allowed.
  client.ws.send(Buffer.concat([addrHeader('127.0.0.1', closedPort), Buffer.from('one')]));
  const frame1 = await client.nextFrame();
  assert.equal(frame1.subarray(6).toString('ascii'), `SWG-ICMP/1 unreach 127.0.0.1 ${closedPort}`);

  // Revoke allow and send again -> no control frame should be emitted.
  allowed = false;
  client.ws.send(Buffer.concat([addrHeader('127.0.0.1', closedPort), Buffer.from('two')]));
  await assert.rejects(() => client.nextFrame(150), /Timed out/);
  await waitFor(() => relay.stats().droppedPackets >= 1);

  await client.close();
  await waitFor(() => relay.stats().activeSessions === 0);
});
