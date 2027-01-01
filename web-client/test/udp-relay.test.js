import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import { attachUdpRelay, relayAllowed, FrameReader, encodeFrame } from '../lib/udp-relay.js';

test('relay only allows loopback and private IPv4', () => {
  for (const ip of ['127.0.0.3', '10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.1.1']) assert.equal(relayAllowed(ip), true, ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '169.254.1.1', '0.0.0.0x', '1.2.3']) assert.equal(relayAllowed(ip), false, ip);
});

test('frame reader unmasks, joins fragments, and handles extended lengths', () => {
  const mask = Buffer.from([1, 2, 3, 4]);
  const masked = (fin, op, payload) => {
    const m = Buffer.from(payload.map((b, i) => b ^ mask[i & 3]));
    const len = payload.length;
    const head = len < 126 ? Buffer.from([fin | op, 0x80 | len]) : Buffer.from([fin | op, 0x80 | 126, len >> 8, len & 255]);
    return Buffer.concat([head, mask, m]);
  };
  const r = new FrameReader();
  const big = [...Array(300).keys()].map(i => i & 255);
  const all = Buffer.concat([masked(0, 2, [9, 8]), masked(0x80, 0, [7]), masked(0x80, 2, big)]);
  const got = [...r.push(all.subarray(0, 5)), ...r.push(all.subarray(5))];
  assert.deepEqual(got.map(f => [...f.data]), [[9, 8, 7], big]);
  assert.equal(encodeFrame(Buffer.alloc(200))[1], 126);
});

test('relays datagrams both ways with sendto/recvfrom addressing', async t => {
  const echo = createSocket('udp4');
  t.after(() => { try { echo.close(); } catch {} });
  await new Promise(r => echo.bind(0, '127.0.0.1', r));
  echo.on('message', (msg, rinfo) => echo.send(Buffer.concat([Buffer.from('re:'), msg]), rinfo.port, rinfo.address));
  const server = createServer();
  t.after(() => { server.closeAllConnections?.(); try { server.close(); } catch {} });
  attachUdpRelay(server);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/udp`, { headers: { origin: `http://127.0.0.1:${port}` } });
  t.after(() => { if (ws.readyState < WebSocket.CLOSING) ws.close(); });
  ws.binaryType = 'arraybuffer';
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const reply = new Promise(r => { ws.onmessage = e => r(Buffer.from(e.data)); });
  const head = Buffer.from([127, 0, 0, 1, 0, 0]); head.writeUInt16BE(echo.address().port, 4);
  ws.send(Buffer.concat([head, Buffer.from([0x00, 0x01, 0xAB])]));
  const got = await reply;
  assert.deepEqual([...got.subarray(0, 4)], [127, 0, 0, 1]);
  assert.equal(got.readUInt16BE(4), echo.address().port);
  assert.deepEqual([...got.subarray(6)], [...Buffer.from('re:'), 0x00, 0x01, 0xAB]);
});

test('rejects a foreign origin', async t => {
  const server = createServer();
  t.after(() => { server.closeAllConnections?.(); try { server.close(); } catch {} });
  attachUdpRelay(server);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/udp`, { headers: { origin: 'http://evil.example' } });
  t.after(() => { if (ws.readyState < WebSocket.CLOSING) ws.close(); });
  await new Promise(r => { ws.onerror = r; ws.onclose = r; });
  assert.notEqual(ws.readyState, WebSocket.OPEN);
});
