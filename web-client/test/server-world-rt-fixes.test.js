import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import { createSocket } from 'node:dgram';
import { gateway } from '../server.js';
import { World } from '../lib/world.js';
import { opcode } from '../lib/login.js';
import { mergePool, statusOf } from '../lib/status.js';
import {
  encodeCmdStartScene,
  encodeSceneEndBaselines,
} from '../lib/parity/core-world-messages.js';
import { encodeServerWeatherMessage } from '../lib/parity/environment-messages.js';

const host = '127.0.0.1';
const actor = { name: 'Pilot Ray', id: '9007199254740993', galaxyId: 7 };
const cat = (...args) => Buffer.concat(args);
const le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const short = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const id = (n) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const str = (s) => cat(short(Buffer.byteLength(s)), Buffer.from(s));
const wide = (s) => cat(le(s.length), Buffer.from(s, 'utf16le'));
const msg = (name, ...fields) => cat(short(fields.length + 1), le(opcode(name)), ...fields);
const avatar = (name, game = '', galaxy = '') => cat(str(game), str(galaxy), str(name));

const fakeAssets = {
  file: () => undefined,
  template: () => undefined,
  object: () => undefined,
  resource: async () => undefined,
};

async function startUdpService(t, handle) {
  const socket = createSocket('udp4');
  socket.bind(0, host);
  await once(socket, 'listening');
  t.after(() => socket.close());
  let seq = 0;
  socket.on('message', (wire, info) => {
    const send = (bytes) => socket.send(bytes, info.port, info.address);
    if (wire[1] === 1) {
      seq = 0;
      send(cat(Buffer.of(0, 2), wire.subarray(6, 10), Buffer.from('12345678000000000001f0', 'hex')));
    } else if (wire[1] === 9) {
      send(Buffer.of(0, 21, wire[2], wire[3]));
      handle(wire.subarray(4), (packet) => send(cat(Buffer.of(0, 9, 0, seq++), packet)));
    }
  });
  return { port: socket.address().port };
}

function rawRequest(port, method, path, headers = {}, body = undefined) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, method, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function startLoginFixture(t) {
  const game = await startUdpService(t, (packet, send) => {
    if (packet.readUInt32LE(2) === opcode('ClientIdMsg')) {
      send(msg('ClientPermissionsMessage', Buffer.of(1), Buffer.of(1), Buffer.of(0), Buffer.of(1)));
    }
  });
  const login = await startUdpService(t, (_, send) => {
    send(msg('LoginClientToken', cat(le(6), Buffer.from('opaque')), le(1), str('Pilot')));
    send(msg('LoginEnumCluster', cat(le(1), le(7), str('Nebula'), le(-8)), le(8)));
    send(msg('LoginClusterStatus', cat(le(1), le(7), str('example.invalid'), short(game.port), short(49153),
      le(-1), le(0), le(8), le(0), le(2), Buffer.of(0), le(100), le(10))));
    send(msg('EnumerateCharacterId', cat(le(1), wide(actor.name), le(0x060e51d5), id(actor.id), le(7), le(1))));
  });
  const server = gateway(
    { host, port: login.port, gamePort: game.port },
    { assets: fakeAssets, requireAssets: () => fakeAssets },
  );
  server.listen(0, host);
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  return { port, origin: `http://${host}:${port}` };
}

function createFakeWorld(t) {
  const events = [];
  const packets = [];
  const ended = [];
  let peer;
  const world = new World(
    { character: actor, token: Buffer.from('tok') },
    (ev) => events.push(ev),
    (reason) => ended.push(reason),
  );
  world.start({}, class {
    constructor(_target, callbacks) { peer = callbacks; }
    send(bytes) { packets.push(bytes); }
    close() {}
  });
  t.after(() => world.close());
  peer.open();
  return { world, events, packets, ended, receive: peer.receive };
}

test('RT-16-03 & RT-17-08: streamWorld ignores sync-closed World and serializes BigInt events', async (t) => {
  const { port, origin } = await startLoginFixture(t);
  const origStart = World.prototype.start;
  try {
    // Synchronous close without throwing must not wedge `active` with a dead World.
    World.prototype.start = function () {
      this.close(9007199254740993n);
    };
    const enterBody = JSON.stringify({ username: 'Pilot', id: actor.id, galaxyId: actor.galaxyId });
    const first = await rawRequest(
      port,
      'POST',
      '/api/enter',
      { Origin: origin, 'Content-Type': 'application/json' },
      enterBody,
    );
    assert.equal(first.status, 200);
    // RT-17-08: BigInt value in emitted event is stringified instead of destroying the stream.
    const lines = first.body.trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines, [{ type: 'end', reason: '9007199254740993' }]);

    // RT-16-03: Next /api/enter must NOT fail with 409 inWorld.
    const second = await rawRequest(
      port,
      'POST',
      '/api/enter',
      { Origin: origin, 'Content-Type': 'application/json' },
      enterBody,
    );
    assert.equal(second.status, 200);
    const secondLines = second.body.trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(secondLines, [{ type: 'end', reason: '9007199254740993' }]);
  } finally {
    World.prototype.start = origStart;
  }
});

test('RT-17-01 / RT-29-05 / RT-29-15: /api/parity blocks internal lifecycle actions and normalizes content-type', async (t) => {
  const { port, origin } = await startLoginFixture(t);
  const enterRes = await new Promise((resolve, reject) => {
    const req = http.request({
      host,
      port,
      method: 'POST',
      path: '/api/enter',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
    }, (res) => {
      resolve({ status: res.statusCode, headers: res.headers, res });
    });
    req.on('error', reject);
    req.end(JSON.stringify({ username: 'Pilot', id: actor.id, galaxyId: actor.galaxyId }));
  });
  assert.equal(enterRes.status, 200);
  const key = enterRes.headers['x-world-session'];
  assert.ok(key);
  t.after(() => enterRes.res.destroy());

  const forbidden = [
    'applyMessage',
    'applyPacket',
    'reset',
    'subscribe',
    'getSnapshot',
    'ingestPacket',
    'tick',
    'dispose',
    'destroy',
  ];
  for (const action of forbidden) {
    const res = await rawRequest(
      port,
      'POST',
      '/api/parity',
      { Origin: origin, 'Content-Type': 'application/json', 'X-World-Session': key },
      JSON.stringify({ kind: 'dispatch', tier: 'combat', action, args: [] }),
    );
    assert.equal(res.status, 400, `expected 400 for forbidden action ${action}`);
    assert.deepEqual(JSON.parse(res.body), { error: 'invalid' });
  }

  // Case/whitespace-insensitive Content-Type accepted on /api/parity.
  for (const ct of ['Application/JSON', 'application/json ; charset=utf-8', '  APPLICATION/JSON ; charset=UTF-8']) {
    const res = await rawRequest(
      port,
      'POST',
      '/api/parity',
      { Origin: origin, 'Content-Type': ct, 'X-World-Session': key },
      JSON.stringify({ kind: 'snapshot' }),
    );
    assert.equal(res.status, 200, `expected 200 for Content-Type ${JSON.stringify(ct)}`);
  }
});

test('RT-17-02 / RT-29-03 / RT-29-04: World routes bridge packets via orchestrator and forwards runtime-only opcodes', (t) => {
  const { world, receive } = createFakeWorld(t);

  const scene = encodeCmdStartScene({
    disableWorldSnapshot: false,
    objectId: actor.id,
    sceneName: 'tatooine',
    startPosition: { x: 0, y: 0, z: 0 },
    startYaw: 0,
    templateName: 'object/creature/player/shared_human_male.iff',
    timeSeconds: '100',
    serverEpoch: 1700000000,
  });
  const weather = encodeServerWeatherMessage({ index: 2, windVelocity: { x: 1, y: 0, z: 0 } });
  const endBaselines = encodeSceneEndBaselines(actor.id);

  // Bridge-supported packets go through orchestrator.ingestPacket() so stats advance.
  receive(msg('ClientPermissionsMessage', Buffer.of(1), Buffer.of(1), Buffer.of(0), Buffer.of(1)));
  receive(scene);
  receive(weather);
  receive(endBaselines);

  // Runtime-only wire packets (missing from BRIDGE_SUPPORTED_OPCODES) still reach runtimes.
  const chatRoom = msg('ChatRoomMessage', avatar('Nova'), le(71), wide('Hello room'), wide(''));
  receive(msg('CmdSceneReady'));
  receive(chatRoom);

  const bridgeSnap = world.parityBridgeSnapshot();
  assert.equal(bridgeSnap.stats.packetsIngested, 3);
  assert.equal(bridgeSnap.session.stats.received, 3);
  assert.equal(bridgeSnap.tiers.worldEnv.weather?.index ?? bridgeSnap.session.stores.environment.weatherIndex, 2);
  // Galaxy runtime should have received ChatRoomMessage even though it's not in BRIDGE_SUPPORTED_OPCODES.
  const galaxySnap = bridgeSnap.tiers.galaxy;
  assert.equal(galaxySnap.chat.messages.length, 1);
  assert.equal(galaxySnap.chat.messages[0].roomId, 71);
  assert.equal(galaxySnap.chat.messages[0].sender, 'Nova');
  assert.equal(galaxySnap.chat.messages[0].text, 'Hello room');

  // sendParityPacket updates session and fans out to runtimes without double-counting session.stats.received.
  const beforeReceived = world.paritySnapshot().stats.received;
  const direct = world.sendParityPacket(encodeServerWeatherMessage({ index: 5, windVelocity: { x: 0, y: 0, z: 1 } }));
  assert.equal(direct.ok, true);
  assert.equal(world.paritySnapshot().stats.received, beforeReceived + 1);
  assert.equal(world.paritySnapshot().stores.environment.weatherIndex, 5);
});

test('RT-14-03: World rejects chunks > 16 and accepts valid chunks <= 16 up to busy check', (t) => {
  const { world, receive } = createFakeWorld(t);
  receive(msg('ClientPermissionsMessage', Buffer.of(1), Buffer.of(1), Buffer.of(0), Buffer.of(1)));
  receive(msg('CmdStartScene', Buffer.of(0), id(actor.id), str('terrain/sample.trn'), Buffer.alloc(12), le(0)));
  receive(msg('SceneEndBaselines', id(actor.id)));
  receive(msg('CmdSceneReady'));
  world.tick(performance.now() + 2000);

  for (const badChunks of [0, -1, 17, 32, 64, 1.5, NaN]) {
    assert.throws(
      () => world.action({ kind: 'world', x: 0, z: 0, chunks: badChunks }),
      { code: 'invalidMessage' },
      `expected invalidMessage for chunks=${badChunks}`,
    );
  }
  // chunks: 16 passes validation and hits `busy` (terrain not loaded).
  assert.throws(
    () => world.action({ kind: 'world', x: 0, z: 0, chunks: 16 }),
    { code: 'busy' },
  );
});

test('World records terrainError and fails fast with gameFiles instead of spinning on busy', async (t) => {
  const err = new Error('corrupt trn');
  let failAssets = true;
  const slowAssets = {
    file(path) {
      if (path === 'terrain/bad.trn' && failAssets) throw err;
      if (path === 'terrain/slow.trn') return undefined;
      return undefined;
    },
    template: () => undefined,
    object: () => undefined,
    resource: async () => undefined,
  };
  let peer;
  const world = new World(
    { character: actor, token: Buffer.from('tok') },
    () => {},
    () => {},
    slowAssets,
  );
  world.start({}, class {
    constructor(_target, callbacks) { peer = callbacks; }
    send() {}
    close() {}
  });
  t.after(() => world.close());
  peer.open();
  peer.receive(msg('ClientPermissionsMessage', Buffer.of(1), Buffer.of(1), Buffer.of(0), Buffer.of(1)));
  peer.receive(msg('CmdStartScene', Buffer.of(0), id(actor.id), str('terrain/bad.trn'), Buffer.alloc(12), le(0)));
  peer.receive(msg('SceneEndBaselines', id(actor.id)));
  peer.receive(msg('CmdSceneReady'));
  world.tick(performance.now() + 2000);

  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(world.terrain, undefined);
  assert.equal(world.terrainError, err);
  assert.throws(
    () => world.action({ kind: 'world', x: 0, z: 0, chunks: 1 }),
    { code: 'gameFiles' },
  );

  // Starting a new scene clears terrainError back to undefined.
  failAssets = false;
  peer.receive(msg('CmdStartScene', Buffer.of(0), id(actor.id), str('terrain/slow.trn'), Buffer.alloc(12), le(0)));
  assert.equal(world.terrainError, undefined);
  // Let the missing-file load settle (also fails fast with gameFiles).
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.ok(world.terrainError instanceof Error);
  assert.notEqual(world.terrainError, err);
});

test('RT-14-11: status.js rejects negative/overflow state masks and non-integer mergePool values', () => {
  // Reject negative and >64-bit state masks cleanly.
  for (const bad of ['-1', '-12345', -1, -1n, 1n << 64n, (1n << 64n) + 1n]) {
    assert.deepEqual(statusOf({ states: bad }).active, [], `expected empty active for ${String(bad)}`);
  }
  // Preserve legacy bit-4 label & HAM pool names.
  assert.deepEqual(statusOf({ states: 1n << 4n }).active, ['Meditating']);
  assert.deepEqual(
    statusOf({}).pools.map((p) => p.name),
    ['Health', 'Action', 'Mind'],
  );

  // mergePool rejects NaN / non-integer values across baseline and delta ops.
  const cur = { revision: 1, values: [10, 20, 30] };
  assert.equal(mergePool(cur, { revision: 2, values: [1, NaN, 3] }), cur);
  assert.equal(mergePool(cur, { revision: 2, values: [1, 2.5, 3] }), cur);
  assert.equal(mergePool(cur, { revision: 2, values: new Array(33).fill(1) }), cur);

  for (const badValue of [NaN, Infinity, -Infinity, 1.5, '5', null, undefined, {}]) {
    const insertRes = mergePool(cur, {
      revision: 2,
      count: 1,
      changes: [{ at: 0, code: 1, index: 0, value: badValue }],
    });
    assert.equal(insertRes.values, undefined, `code=1 should reject ${String(badValue)}`);

    const updateRes = mergePool(cur, {
      revision: 2,
      count: 1,
      changes: [{ at: 0, code: 2, index: 0, value: badValue }],
    });
    assert.equal(updateRes.values, undefined, `code=2 should reject ${String(badValue)}`);

    const replaceRes = mergePool(cur, {
      revision: 2,
      count: 1,
      changes: [{ at: 0, code: 3, index: 0, values: [1, badValue] }],
    });
    assert.equal(replaceRes.values, undefined, `code=3 should reject ${String(badValue)}`);
  }
  // Valid integer delta still succeeds.
  assert.deepEqual(
    mergePool(cur, {
      revision: 2,
      count: 1,
      changes: [{ at: 0, code: 2, index: 1, value: 99 }],
    }),
    { revision: 2, values: [10, 99, 30] },
  );
});

test('review 69041397: the world stream line cap leaves room for the largest building view', () => {
  // Measured on the stock archives: the floors alone of the largest view (cave cell r6 + 3 links) are
  // 769,303 bytes of JSON; props, 80 nearby objects and inventory come on top. A cap near 1 MiB
  // ends a valid session there (res.destroy()).
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const m = /const STREAM_MAX_LINE_BYTES = (\d+) \* 1024 \* 1024;/.exec(src);
  assert.ok(m, 'STREAM_MAX_LINE_BYTES is set in MiB');
  assert.ok(Number(m[1]) * 1024 * 1024 >= 4 * 769303, 'at least four times the largest measured floor set');
});
