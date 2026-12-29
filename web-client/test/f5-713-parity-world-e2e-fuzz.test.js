import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, opcode } from '../lib/login.js';
import {
  PARITY_CM_CODEC_CODES,
  PARITY_OBJECT_TAGS,
  PARITY_WIRE_MESSAGE_NAMES,
  getParityControllerOwner,
  getParityCoverageSummary,
  getParityWireOwner,
  parseParityControllerPayload,
  parseParityMessage,
  parseParityObjectMessage,
} from '../lib/parity/index.js';
import {
  buildAllScenarios,
  buildTradeScenario,
  listScenarios,
  runScenarioRoundTrip,
} from '../lib/parity/protocol-simulator.js';
import { ParityWorldSession } from '../lib/parity/world-bridge.js';
import { EntityIndex } from '../lib/entities.js';
import { World } from '../lib/world.js';
import { Scene } from '../lib/scene.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSubarray(bytes, padBefore = 9, padAfter = 7) {
  const backing = new Uint8Array(bytes.byteLength + padBefore + padAfter);
  backing.fill(0xa5);
  backing.set(bytes, padBefore);
  return backing.subarray(padBefore, padBefore + bytes.byteLength);
}

function makeDetachedUint8(size = 32) {
  const ab = new ArrayBuffer(size);
  const view = new Uint8Array(ab);
  view.fill(0x5a);
  structuredClone(ab, { transfer: [ab] });
  return view;
}

function makeDetachedBuffer(size = 32) {
  const ab = new ArrayBuffer(size);
  const buf = Buffer.from(ab);
  buf.fill(0x41);
  structuredClone(ab, { transfer: [ab] });
  return buf;
}

const cat = (...parts) => Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p) : p)));
const u16le = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64le = (n) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const f32le = (n) => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const wirePkt = (name, ...parts) => cat(u16le(parts.length + 1), u32le(opcode(name)), ...parts);
const objCtrlPkt = (code, target, ...payload) =>
  cat(u16le(5), u32le(opcode('ObjControllerMessage')), u32le(0), u32le(code), u64le(target), f32le(0), ...payload);

test('F5-713: all protocol-simulator scenarios round-trip deterministically across index and world-bridge', () => {
  const runA = [...buildAllScenarios(), buildTradeScenario({ abort: true })];
  const runB = [...buildAllScenarios(), buildTradeScenario({ abort: true })];
  assert.equal(runA.length, listScenarios().length + 1);

  for (let i = 0; i < runA.length; i += 1) {
    const scA = runA[i];
    const scB = runB[i];
    assert.equal(scA.name, scB.name);
    assert.equal(scA.packets.length, scB.packets.length);

    const rtA = runScenarioRoundTrip(scA);
    assert.equal(rtA.failed, 0, `${scA.name} round-trip failed: ${JSON.stringify(rtA.errors)}`);
    assert.equal(rtA.decoded, scA.packets.length);

    // Non-zero byteOffset subarrays must produce identical round-trip counts.
    const shifted = {
      name: `${scA.name}-shifted`,
      packets: scA.packets.map((pkt) => ({ ...pkt, bytes: makeSubarray(pkt.bytes) })),
    };
    const rtShifted = runScenarioRoundTrip(shifted);
    assert.equal(rtShifted.failed, 0);
    assert.equal(rtShifted.decoded, scA.packets.length);

    const bridgeOpts = {
      trade: { selfId: scA.expected?.initiatorId ?? '1' },
      combatSpam: { playerId: scA.expected?.attackerId ?? '1' },
    };
    const sessionA = new ParityWorldSession(bridgeOpts);
    const sessionB = new ParityWorldSession(bridgeOpts);

    for (let p = 0; p < scA.packets.length; p += 1) {
      assert.deepEqual(scA.packets[p].bytes, scB.packets[p].bytes, `nondeterministic packet ${p} in ${scA.name}`);
      const rA = sessionA.ingestRaw(scA.packets[p].bytes, { nowSec: 100 + p });
      const rB = sessionB.ingestRaw(makeSubarray(scB.packets[p].bytes), { nowSec: 100 + p });
      assert.equal(rA.ok, rB.ok);
      assert.deepEqual(rA.routed, rB.routed);
      assert.equal(rA.opcode, rB.opcode);
      assert.equal(rA.name, rB.name);
    }

    const snapA = sessionA.getSnapshot();
    const snapB = sessionB.getSnapshot();
    assert.deepEqual(snapA, snapB, `bridge snapshot diverged for ${scA.name}`);
    assert.equal(typeof JSON.stringify(snapA), 'string');
    assert.equal(snapA.stats.received, scA.packets.length);
    assert.equal(snapA.stats.decoded, scA.packets.length);

    if (scA.name !== 'trade') {
      assert.equal(snapA.stats.errors, 0, `unexpected bridge errors in ${scA.name}`);
    } else {
      // trade scenario sends partner Accept without local accept before verification.
      assert.equal(snapA.stats.errors, 3);
    }

    if (scA.name === 'outdoor-world') {
      assert.equal(snapA.stores.environment.weatherIndex, scA.expected.weatherIndex);
      assert.equal(sessionA.entities.snapshotEntity(scA.expected.vehicleId), null);
      assert.ok(sessionA.entities.snapshotEntity(scA.expected.waypointId));
    }
    if (scA.name === 'combat') {
      assert.equal(sessionA.entities.snapshotEntity(scA.expected.defenderId), null);
      assert.equal(snapA.stores.commandQueue.size, 1);
      assert.equal(snapA.stores.combatSpam.size, 2);
    }
    if (scA.name === 'space-flight') {
      assert.equal(snapA.stores.space.stats.applied, 7);
      assert.equal(snapA.stores.space.stats.ignored, 0);
      assert.equal(snapA.stores.space.resolvedMissiles[0].status, 'hit');
    }
    if (scA.name === 'trade-abort') {
      assert.equal(snapA.stores.trade.state, 'aborted');
    }
    if (scA.name === 'chat-social') {
      assert.equal(snapA.stores.chatRooms.roomCount, 0);
      assert.equal(snapA.stores.sui.length, 0);
      assert.equal(snapA.stores.tutorial.holocron.open, false);
    }
  }
});

test('F5-713: lib/parity/index.js rejects detached buffers and hostile getters with LoginError', () => {
  const summary = getParityCoverageSummary();
  assert.equal(summary.wireMessages, PARITY_WIRE_MESSAGE_NAMES.length);
  assert.equal(summary.controllerCodecs, PARITY_CM_CODEC_CODES.length);
  assert.equal(summary.objectTags, PARITY_OBJECT_TAGS.length);

  for (const name of PARITY_WIRE_MESSAGE_NAMES) {
    const owner = getParityWireOwner(name);
    assert.ok(owner);
    assert.equal(getParityWireOwner(opcode(name)), owner);
  }
  for (const code of PARITY_CM_CODEC_CODES) {
    assert.ok(getParityControllerOwner(code));
  }

  for (const badBuf of [makeDetachedUint8(32), makeDetachedBuffer(32)]) {
    assert.throws(
      () => parseParityMessage(badBuf),
      (err) => err instanceof LoginError && err.code === 'protocol',
    );
    assert.throws(
      () => parseParityObjectMessage(badBuf),
      (err) => err instanceof LoginError && err.code === 'protocol',
    );
    for (const code of PARITY_CM_CODEC_CODES) {
      assert.throws(
        () => parseParityControllerPayload(code, badBuf),
        (err) => err instanceof LoginError && err.code === 'protocol',
      );
    }
  }

  class EvilUint8Array extends Uint8Array {
    get byteLength() {
      throw new Error('evil-length');
    }
  }
  const evil = new EvilUint8Array(16);
  assert.throws(() => parseParityMessage(evil), (err) => err instanceof LoginError && err.code === 'protocol');
  assert.throws(() => parseParityObjectMessage(evil), (err) => err instanceof LoginError && err.code === 'protocol');
  assert.throws(() => parseParityControllerPayload(PARITY_CM_CODEC_CODES[0], evil), (err) => err instanceof LoginError && err.code === 'protocol');
});

test('F5-713: world-bridge only routes space messages that SpaceFlightTracker actually applies', () => {
  const session = new ParityWorldSession();

  const invalidTransform = session.ingestDecoded({
    type: 'ShipUpdateTransformMessage',
    shipId: 1,
    syncStampLong: -5,
  });
  assert.equal(invalidTransform.ok, true);
  assert.deepEqual(invalidTransform.routed, []);
  assert.equal(session.getSnapshot().stats.handled, 0);
  assert.equal(session.getSnapshot().stats.unhandled, 1);

  const validMsg = {
    type: 'ShipUpdateTransformMessage',
    shipId: 1,
    transform: { rotation: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 1, y: 2, z: 3 } },
    velocity: { x: 0, y: 0, z: 1 },
    yawRate: 0,
    pitchRate: 0,
    rollRate: 0,
    syncStampLong: 100,
  };
  const validRes = session.ingestDecoded(validMsg);
  assert.deepEqual(validRes.routed, ['space']);
  assert.equal(session.getSnapshot().stats.handled, 1);

  const staleRes = session.ingestDecoded({ ...validMsg, syncStampLong: 50 });
  assert.deepEqual(staleRes.routed, []);
  assert.equal(session.getSnapshot().stats.handled, 1);
  assert.equal(session.getSnapshot().stats.unhandled, 2);

  const badCollision = session.ingestDecoded({
    type: 'ShipUpdateTransformCollisionMessage',
    networkId: '1',
    syncStampLong: -1,
  });
  assert.deepEqual(badCollision.routed, []);
  assert.equal(session.space.snapshot().stats.applied, 1);
  assert.equal(session.space.snapshot().stats.staleTransforms, 1);
  assert.equal(session.space.snapshot().stats.ignored, 2);
});

test('F5-713: EntityIndex.apply is atomic on rejection and preserves graph invariants under fuzz', () => {
  // Explicit targeted regressions for the three partial-mutation bugs.
  const idx0 = new EntityIndex();
  assert.equal(idx0.apply({ type: 'object', id: '1', present: true, position: [1, 2, 3], template: 'object/a.iff' }, 10), true);
  const origLife = idx0.get('1').life;
  assert.equal(idx0.apply({ type: 'object', id: '1', present: true, position: [NaN, 0, 0], template: 'object/b.iff' }, 20), false);
  assert.equal(idx0.size, 1);
  assert.equal(idx0.get('1').life, origLife);
  assert.equal(idx0.get('1').template, 'object/a.iff');
  assert.deepEqual(idx0.get('1').position, [1, 2, 3]);

  assert.equal(idx0.apply({ type: 'object', id: '1', present: true, position: [4, 5, 6], rotation: [0, Infinity, 0, 1], template: 'object/c.iff' }, 21), false);
  assert.equal(idx0.size, 1);
  assert.equal(idx0.get('1').life, origLife);

  assert.equal(idx0.apply({ type: 'motion', id: '99', sequence: -1, position: [0, 0, 0] }, 30), false);
  assert.equal(idx0.get('99'), undefined);

  assert.equal(idx0.apply({ type: 'details', id: '98', fields: null }, 31), false);
  assert.equal(idx0.get('98'), undefined);

  assert.equal(idx0.apply({ type: 'details', id: '1', position: [9, 9, 9], parent: '55', fields: ['bad'] }, 32), false);
  assert.deepEqual(idx0.get('1').position, [1, 2, 3]);
  assert.equal(idx0.get('1').parent, '0');

  // Property-based state-machine fuzz with Mulberry32.
  const rng = mulberry32(0x713e2e);
  const idx = new EntityIndex((v) => v);
  const ids = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'];

  for (let i = 0; i < 5000; i += 1) {
    const id = ids[Math.floor(rng() * ids.length)];
    const kind = Math.floor(rng() * 8);
    let ev;
    if (kind === 0) {
      ev = {
        type: 'object',
        id,
        present: true,
        template: 'object/tangible/item.iff',
        position: [rng() < 0.15 ? NaN : i, 0, 0],
        rotation: rng() < 0.15 ? [0, Infinity, 0, 1] : [0, 0, 0, 1],
      };
    } else if (kind === 1) {
      ev = { type: 'object', id, present: false };
    } else if (kind === 2) {
      ev = {
        type: 'transform',
        id,
        sequence: rng() < 0.15 ? -1 : i,
        position: [rng() < 0.15 ? Infinity : 1, 2, 3],
        rotation: [0, 0, 0, 1],
      };
    } else if (kind === 3) {
      ev = {
        type: 'motion',
        id,
        sequence: rng() < 0.2 ? -3 : (0xfffffffd + i) >>> 0,
        speed: rng() * 10,
        position: [1, 2, 3],
      };
    } else if (kind === 4) {
      ev = {
        type: 'parent',
        id,
        parent: rng() < 0.1 ? '0' : ids[Math.floor(rng() * ids.length)],
        arrangement: Math.floor(rng() * 5) - 1,
      };
    } else if (kind === 5) {
      ev = {
        type: 'details',
        id,
        fields: rng() < 0.25 ? null : { name: `e${i}`, level: i % 90, __proto__: { f713Polluted: true } },
      };
    } else if (kind === 6) {
      ev = { type: 'baselines', id };
    } else {
      ev = { type: 'cell', id, index: (i % 5) + 1 };
    }

    const prevItem = idx.get(id);
    const prevSnapshot = prevItem ? { ...prevItem, position: prevItem.position && [...prevItem.position] } : null;
    const prevSize = idx.size;
    const applied = idx.apply(ev, i);

    if (!applied) {
      assert.equal(idx.size, prevSize, `rejected apply changed size at step ${i}`);
      const afterItem = idx.get(id);
      if (prevSnapshot === null) {
        assert.equal(afterItem, undefined, `rejected apply inserted ghost for ${id} at step ${i}`);
      } else {
        assert.ok(afterItem, `rejected apply deleted existing entity ${id} at step ${i}`);
        assert.equal(afterItem.life, prevSnapshot.life, `rejected apply changed life at step ${i}`);
        assert.equal(afterItem.present, prevSnapshot.present, `rejected apply changed present at step ${i}`);
        assert.equal(afterItem.parent, prevSnapshot.parent, `rejected apply changed parent at step ${i}`);
        assert.deepEqual(afterItem.position, prevSnapshot.position, `rejected apply changed position at step ${i}`);
      }
    }

    let presentCount = 0;
    for (const item of idx.values()) {
      if (item.present) presentCount += 1;
      if (item.parent && item.parent !== '0') {
        assert.ok([...idx.children(item.parent)].includes(item), `parent/children desync for ${item.id}`);
      }
    }
    assert.equal(presentCount, idx.size);
    assert.equal(({}).f713Polluted, undefined);
  }
});

test('F5-713: World, Scene, EntityIndex, and ParityWorldSession survive deterministic fuzz sequences', () => {
  const rng = mulberry32(0x713abc);

  // 1. Cross-module World + Scene + EntityIndex lifecycle & zone-change fuzz.
  let handlers;
  const sent = [];
  const events = [];
  const ended = [];
  class FakePeer {
    constructor(_target, h) {
      handlers = h;
      this.stamp = 1000;
    }
    send(pkt) { sent.push(pkt); }
    close() {}
  }
  const tri = [0, 0, 0, 12, 0, 0, 0, 0, 12];
  const rooms = [
    null,
    { index: 1, name: 'hall_1', links: [2], triangles: [tri], props: [] },
    { index: 2, name: 'hall_2', links: [1], triangles: [tri], props: [] },
  ];
  const assets = {
    template: (v) => v,
    building: () => rooms,
    object: () => 'model_ref',
    character: () => 'char_ref',
    file: () => undefined,
  };

  const actorId = '1001';
  const world = new World(
    { character: { id: actorId, name: 'Fuzzer' }, token: Buffer.from('session-token') },
    (ev) => events.push(ev),
    (reason) => ended.push(reason),
    assets,
  );
  world.start({ host: '127.0.0.1', gamePort: 1 }, FakePeer);
  handlers.open();
  handlers.receive(wirePkt('ClientPermissionsMessage', Buffer.of(1)));
  handlers.receive(wirePkt('CmdStartScene', Buffer.of(0), u64le(actorId), u16le(8), Buffer.from('dungeon1'), f32le(1), f32le(0), f32le(1), f32le(0)));
  handlers.receive(wirePkt('SceneEndBaselines', u64le(actorId)));
  handlers.receive(wirePkt('CmdSceneReady'));
  const baseNow = performance.now();
  world.tick(baseNow + 1500);

  let latestPhase = events.findLast((e) => e.type === 'state')?.phase;
  assert.equal(latestPhase, 'ready');

  // Pending command cap (12) + timeout drain + zone-change reset.
  for (let i = 0; i < 12; i += 1) {
    assert.equal(typeof world.action({ kind: 'command', target: null, text: `/say ${i}` }).sequence, 'number');
  }
  assert.throws(() => world.action({ kind: 'command', target: null, text: '/say overflow' }), (e) => e instanceof LoginError && e.code === 'busy');
  world.tick(baseNow + 25000);

  // Send a mix of valid teleports, zone changes, and random actions.
  for (let step = 0; step < 80; step += 1) {
    const choice = Math.floor(rng() * 6);
    if (choice === 0) {
      // Negative/positive actor resync must be acknowledged.
      const seq = rng() < 0.5 ? -step - 1 : step + 1;
      const before = sent.length;
      handlers.receive(objCtrlPkt(0x71, actorId, u32le(1), u32le(seq), f32le(0), f32le(0), f32le(0), f32le(1), f32le(2), f32le(0), f32le(2), f32le(0), f32le(0), Buffer.of(0)));
      assert.ok(sent.length > before);
    } else if (choice === 1) {
      handlers.receive(wirePkt('CmdStartScene', Buffer.of(0), u64le(actorId), u16le(7), Buffer.from('naboo_1'), f32le(0), f32le(0), f32le(0), f32le(0)));
      latestPhase = events.findLast((e) => e.type === 'state')?.phase;
      assert.equal(latestPhase, 'loading');
      // Must NOT become ready before fresh baselines + serverReady.
      world.tick(baseNow + 30000 + step * 100);
      assert.equal(events.findLast((e) => e.type === 'state')?.phase, 'loading');
      handlers.receive(wirePkt('SceneEndBaselines', u64le(actorId)));
      handlers.receive(wirePkt('CmdSceneReady'));
      world.tick(baseNow + 32000 + step * 100);
      assert.equal(events.findLast((e) => e.type === 'state')?.phase, 'ready');
    } else if (choice === 2) {
      try { world.action({ kind: 'move', forward: 0, right: 0, yaw: (rng() - 0.5) * 4, run: false }); } catch (e) { assert.ok(e instanceof LoginError); }
    } else if (choice === 3) {
      try { world.action({ kind: 'world', x: NaN, z: 0 }); } catch (e) { assert.ok(e instanceof LoginError && e.code === 'invalidMessage'); }
    } else if (choice === 4) {
      try { world.action({ kind: 'command', target: null, text: `/emote wave` }); } catch (e) { assert.ok(e instanceof LoginError); }
    } else {
      world.tick(baseNow + 33000 + step * 100);
    }
  }

  world.action({ kind: 'leave' });
  assert.equal(events.findLast((e) => e.type === 'state')?.phase, 'leaving');
  world.close('done');
  world.close('duplicate');
  assert.deepEqual(ended, ['done']);

  // 2. Standalone Scene fuzz: cycle-safe owned(), bad timestamps, bad coordinates.
  const idx = new EntityIndex();
  idx.apply({ type: 'object', id: 'A', present: true, parent: 'B', template: 'object/tangible/a.iff' });
  idx.apply({ type: 'baselines', id: 'A' });
  idx.apply({ type: 'object', id: 'B', present: true, parent: 'A', template: 'object/tangible/b.iff' });
  idx.apply({ type: 'object', id: actorId, present: true, parent: '0', position: [0, 0, 0], template: 'object/creature/player/shared_human_male.iff' });
  const scene = new Scene(assets, { id: actorId, name: 'Fuzzer' }, () => {}, { stamp: 1, send() {} }, { scene: 'tatooine', position: [0, 0, 0], yaw: 0 }, () => 1, idx);
  scene.start();
  assert.equal(scene.owned(idx.get('A').life), undefined);
  assert.equal(scene.locationRange(null), Infinity);
  assert.equal(scene.locationRange([0, 0, 0]), 0);
  scene.receive({ type: 'object', id: 'badAt', present: true }, NaN);
  assert.equal(idx.get('badAt'), undefined);
  scene.tick(NaN);
  scene.tick(Infinity);

  // 3. Interleaved ParityWorldSession fuzz across simulator packets, resets, and random frames.
  const session = new ParityWorldSession({ maxPacketBytes: 4096 });
  const pool = [...buildAllScenarios(), buildTradeScenario({ abort: true })].flatMap((s) => s.packets);
  for (let i = 0; i < 600; i += 1) {
    const r = rng();
    if (r < 0.05) {
      session.reset();
    } else if (r < 0.65) {
      const pkt = pool[Math.floor(rng() * pool.length)];
      const res = session.ingestRaw(makeSubarray(pkt.bytes, Math.floor(rng() * 8), Math.floor(rng() * 6)), { nowSec: i });
      assert.equal(typeof res.ok, 'boolean');
    } else if (r < 0.85) {
      const len = Math.floor(rng() * 96);
      const noise = new Uint8Array(len);
      for (let j = 0; j < len; j += 1) noise[j] = Math.floor(rng() * 256);
      const res = session.ingestRaw(noise, { nowSec: rng() < 0.1 ? Infinity : i });
      assert.equal(typeof res.ok, 'boolean');
    } else {
      const batch = session.ingestBatch([pool[0].bytes, new Uint8Array(2), makeDetachedUint8(16)]);
      assert.equal(batch.count, 3);
      assert.equal(batch.ok + batch.errors, 3);
    }
  }
  const finalSnap = session.getSnapshot();
  assert.equal(typeof JSON.stringify(finalSnap), 'string');
  assert.ok(Object.keys(finalSnap.stats.byOpcode).length <= 1024);
});
