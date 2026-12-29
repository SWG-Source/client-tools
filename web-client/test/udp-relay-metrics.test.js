import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import { attachUdpRelay } from '../lib/udp-relay.js';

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

async function openClient(port, origin = `http://127.0.0.1:${port}`) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/udp`, { headers: { origin } });
  ws.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  return ws;
}

async function closeClient(ws) {
  if (ws.readyState === WebSocket.CLOSED) return;
  await new Promise(resolve => {
    ws.addEventListener('close', resolve, { once: true });
    ws.close();
  });
}

test('stats starts zeroed and returns a detached snapshot', () => {
  const server = createServer();
  const relay = attachUdpRelay(server);
  const s = relay.stats();
  assert.deepEqual(s, {
    activeSessions: 0,
    packetsIn: 0,
    packetsOut: 0,
    bytesIn: 0,
    bytesOut: 0,
    droppedPackets: 0,
    rejectedOrigins: 0,
  });
  s.packetsIn = 999;
  s.activeSessions = 42;
  assert.equal(relay.stats().packetsIn, 0);
  assert.equal(relay.stats().activeSessions, 0);
});

test('tracks live UDP echo counters, dropped packets, and session cleanup', async () => {
  const echo = createSocket('udp4');
  await new Promise(r => echo.bind(0, '127.0.0.1', r));
  const echoPrefix = Buffer.from('echo:');
  echo.on('message', (msg, rinfo) => {
    echo.send(Buffer.concat([echoPrefix, msg]), rinfo.port, rinfo.address);
  });

  const server = createServer();
  const relay = attachUdpRelay(server);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    const ws = await openClient(port);
    await waitFor(() => relay.stats().activeSessions === 1);

    const payload1 = Buffer.from([0x00, 0x01, 0xAA, 0xBB, 0xCC]);
    const payload2 = Buffer.from('hello-swg-relay');
    const replies = [];
    const twoReplies = new Promise(resolve => {
      ws.onmessage = e => {
        replies.push(Buffer.from(e.data));
        if (replies.length === 2) resolve();
      };
    });

    const head = addrHeader('127.0.0.1', echo.address().port);
    ws.send(Buffer.concat([head, payload1]));
    ws.send(Buffer.concat([head, payload2]));

    // Disallowed public IP and port 0 and truncated frame should increment droppedPackets.
    ws.send(Buffer.concat([addrHeader('8.8.8.8', 1234), Buffer.from('nope')]));
    ws.send(Buffer.concat([addrHeader('127.0.0.1', 0), Buffer.from('zero')]));
    ws.send(Buffer.from([127, 0, 0]));

    await twoReplies;

    // Verify framing is unchanged.
    assert.deepEqual([...replies[0].subarray(0, 4)], [127, 0, 0, 1]);
    assert.equal(replies[0].readUInt16BE(4), echo.address().port);
    assert.deepEqual(replies[0].subarray(6), Buffer.concat([echoPrefix, payload1]));
    assert.deepEqual(replies[1].subarray(6), Buffer.concat([echoPrefix, payload2]));

    await waitFor(() => relay.stats().droppedPackets === 3);

    const expectedInBytes = payload1.length + payload2.length;
    const expectedOutBytes = expectedInBytes + echoPrefix.length * 2;
    assert.deepEqual(relay.stats(), {
      activeSessions: 1,
      packetsIn: 2,
      packetsOut: 2,
      bytesIn: expectedInBytes,
      bytesOut: expectedOutBytes,
      droppedPackets: 3,
      rejectedOrigins: 0,
    });

    await closeClient(ws);
    await waitFor(() => relay.stats().activeSessions === 0);

    assert.equal(relay.stats().activeSessions, 0);
    assert.equal(relay.stats().packetsIn, 2);
    assert.equal(relay.stats().packetsOut, 2);
    assert.equal(relay.stats().bytesIn, expectedInBytes);
    assert.equal(relay.stats().bytesOut, expectedOutBytes);
    assert.equal(relay.stats().droppedPackets, 3);
    assert.equal(relay.stats().rejectedOrigins, 0);
  } finally {
    echo.close();
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  }
});

test('tracks rejectedOrigins without affecting activeSessions or 404/400 rejections', async () => {
  const server = createServer();
  const relay = attachUdpRelay(server);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    // Two foreign origins -> rejectedOrigins === 2.
    for (const origin of ['http://evil.example', 'https://127.0.0.1:' + port]) {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/udp`, { headers: { origin } });
      await new Promise(resolve => { ws.onerror = resolve; ws.onclose = resolve; });
      assert.notEqual(ws.readyState, WebSocket.OPEN);
    }

    // Wrong path -> 404, must NOT increment rejectedOrigins.
    const wrongPath = new WebSocket(`ws://127.0.0.1:${port}/other`, { headers: { origin: `http://127.0.0.1:${port}` } });
    await new Promise(resolve => { wrongPath.onerror = resolve; wrongPath.onclose = resolve; });

    assert.equal(relay.stats().rejectedOrigins, 2);
    assert.equal(relay.stats().activeSessions, 0);
    assert.equal(relay.stats().packetsIn, 0);
    assert.equal(relay.stats().packetsOut, 0);
    assert.equal(relay.stats().droppedPackets, 0);
  } finally {
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  }
});

test('tracks concurrent sessions and cleans all back to zero', async () => {
  const server = createServer();
  const relay = attachUdpRelay(server);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    const ws1 = await openClient(port);
    const ws2 = await openClient(port);
    await waitFor(() => relay.stats().activeSessions === 2);

    await closeClient(ws1);
    await waitFor(() => relay.stats().activeSessions === 1);

    await closeClient(ws2);
    await waitFor(() => relay.stats().activeSessions === 0);
    assert.equal(relay.stats().activeSessions, 0);
  } finally {
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  }
});
