import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, opcode } from '../lib/login.js';
import {
  buildAllScenarios,
  buildIndoorDungeonScenario,
  buildTradeScenario,
  listScenarios,
  runScenarioRoundTrip,
} from '../lib/parity/protocol-simulator.js';
import { ParityWorldSession } from '../lib/parity/world-bridge.js';
import { CM_CODES } from '../lib/parity/controller-messages.js';
import {
  encodeSceneCreateObjectByName,
  encodeSuiCreatePageMessage,
} from '../lib/parity/core-world-messages.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSubarray(bytes, padBefore = 7, padAfter = 5) {
  const backing = new Uint8Array(bytes.byteLength + padBefore + padAfter);
  backing.fill(0xcc);
  backing.set(bytes, padBefore);
  return backing.subarray(padBefore, padBefore + bytes.byteLength);
}

test('world-bridge never throws on detached ArrayBuffers or throwing getters', () => {
  const session = new ParityWorldSession();

  const ab = new ArrayBuffer(16);
  const detached = new Uint8Array(ab);
  structuredClone(ab, { transfer: [ab] });
  const rDetached = session.ingestRaw(detached);
  assert.equal(rDetached.ok, false);
  assert.equal(typeof rDetached.error, 'string');

  class EvilUint8Array extends Uint8Array {
    get byteLength() {
      throw new Error('boom-byteLength');
    }
  }
  const rEvilBuf = session.ingestRaw(new EvilUint8Array(16));
  assert.equal(rEvilBuf.ok, false);
  assert.match(rEvilBuf.error, /boom-byteLength/);

  const evilType = Object.defineProperty({}, 'type', {
    get() {
      throw new Error('boom-type');
    },
  });
  const rEvilType = session.ingestDecoded(evilType);
  assert.equal(rEvilType.ok, false);
  assert.match(rEvilType.error, /boom-type/);

  const evilOpcode = Object.defineProperty({ type: 'LogoutMessage' }, 'opcode', {
    get() {
      throw new Error('boom-opcode');
    },
  });
  const rEvilOp = session.ingestDecoded(evilOpcode);
  assert.equal(rEvilOp.ok, false);
  assert.match(rEvilOp.error, /boom-opcode/);

  assert.equal(session.getSnapshot().stats.errors, 4);
});

test('world-bridge isolates constructor options across reset and snapshot mutations', () => {
  const opts = {
    trade: { selfId: '100' },
    combatSpam: { playerId: '100' },
    maxPacketBytes: 1024,
  };
  const session = new ParityWorldSession(opts);
  assert.equal(session.trade.snapshot().selfId, '100');

  opts.trade.selfId = '999999';
  opts.combatSpam.playerId = '888888';
  opts.maxPacketBytes = 6;
  session.reset();

  assert.equal(session.trade.snapshot().selfId, '100');
  assert.equal(session.ingestRaw(new Uint8Array(10)).error, undefined);

  // Input buffer clobber after ingestRaw and decoded mutation after ingestDecoded must not leak.
  const pkt = encodeSceneCreateObjectByName({
    networkId: '800',
    transform: { rotation: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 1, y: 2, z: 3 } },
    templateName: 'object/foo.iff',
    hyperspace: false,
  });
  const copy = new Uint8Array(pkt);
  assert.equal(session.ingestRaw(copy).ok, true);
  copy.fill(0xff);
  assert.equal(session.entities.snapshotEntity('800').template, 'object/foo.iff');

  const dec = {
    type: 'BaselinesMessage',
    target: '801',
    wireTag: 'CREO',
    packageId: 3,
    fields: { nested: { v: 1 } },
  };
  assert.equal(session.ingestDecoded(dec).ok, true);
  dec.fields.nested.v = 999;
  assert.equal(session.entities.getSubsystem('801', 'baselines')['CREO:3'].fields.nested.v, 1);

  const snap = session.getSnapshot();
  snap.stats.byOpcode['999'] = 42;
  assert.equal(session.getSnapshot().stats.byOpcode['999'], undefined);
});

test('world-bridge prevents #nowMs Infinity poisoning, normalizes -0, and handles BigInt in snapshots', () => {
  const session = new ParityWorldSession();
  let capturedCtx = null;
  const origApply = session.sui.apply.bind(session.sui);
  session.sui.apply = (msg, ctx) => {
    capturedCtx = ctx;
    return origApply(msg, ctx);
  };

  session.ingestDecoded({ type: 'LogoutMessage' }, { nowSec: 1e308 });
  const rSui = session.ingestRaw(
    encodeSuiCreatePageMessage({
      pageId: 1,
      pageName: 'Script.messageBox',
      commands: [],
      associatedObjectId: '100',
      associatedLocation: { x: 0, y: 0, z: 0 },
      maxRangeFromObject: 32,
    }),
  );
  assert.equal(rSui.ok, true);
  assert.equal(Number.isFinite(capturedCtx.nowMs), true);

  // -0 normalized to +0 in environment seconds and resolved time.
  session.ingestDecoded({ type: 'ServerTimeMessage', timeSeconds: -0 }, { nowSec: -0, nowMs: -0 });
  assert.equal(Object.is(session.environment.sample().timeSeconds, -0), false);
  assert.equal(session.environment.sample().timeSeconds, 0);
  assert.equal(Object.is(capturedCtx.nowMs, -0), false);

  // Out-of-range BigInt / NaN / Infinity are rejected without throwing.
  assert.equal(session.ingestDecoded({ type: 'ServerTimeMessage', timeSeconds: 10n ** 400n }).ok, false);
  assert.equal(session.ingestDecoded({ type: 'ServerTimeMessage', timeSeconds: Number.NaN }).ok, false);
  assert.equal(session.ingestDecoded({ type: 'ServerTimeMessage', timeSeconds: Number.POSITIVE_INFINITY }).ok, false);
  assert.equal(session.ingestDecoded({ type: 'ServerNowEpochTime', epoch: 10n ** 400n }).ok, false);

  // BigInt stored in character money must still yield JSON-serializable getSnapshot().
  const moneyRes = session.ingestDecoded({ type: 'PlayerMoneyResponse', cash: 10n, bank: 20n });
  assert.equal(moneyRes.ok, true);
  const parsed = JSON.parse(JSON.stringify(session.getSnapshot()));
  assert.deepEqual(parsed.stores.character.money, { cash: '10', bank: '20' });
});

test('world-bridge bounds #byOpcode and per-entity baseline slots and defends against prototype pollution', () => {
  const session = new ParityWorldSession();
  const buf = new Uint8Array(6);
  const view = new DataView(buf.buffer);
  view.setUint16(0, 1, true);
  for (let i = 0; i < 2500; i += 1) {
    view.setUint32(2, (0x10000000 + i) >>> 0, true);
    session.ingestRaw(buf);
  }
  const opKeys = Object.keys(session.getSnapshot().stats.byOpcode);
  assert.equal(opKeys.length, 1024);

  // Prototype keys on wireTag / target / type / nested Map are rejected or stripped.
  assert.deepEqual(
    session.ingestDecoded({
      type: 'BaselinesMessage',
      target: '100',
      wireTag: '__proto__',
      packageId: 3,
      fields: { ok: 1 },
    }).routed,
    [],
  );
  assert.deepEqual(
    session.ingestDecoded({
      type: 'BaselinesMessage',
      target: '100',
      wireTag: 'constructor',
      packageId: 3,
      fields: { ok: 1 },
    }).routed,
    [],
  );
  assert.deepEqual(
    session.ingestDecoded({
      type: 'BaselinesMessage',
      target: '101',
      wireTag: 'CREO',
      packageId: 3,
      fields: new Map([
        ['__proto__', { polluted: true }],
        ['safe', 1],
      ]),
    }).routed,
    ['entities'],
  );
  assert.equal(({}).polluted, undefined);

  // Baseline slot cap prevents unbounded growth on a single entity.
  for (let i = 0; i < 300; i += 1) {
    session.ingestDecoded({
      type: 'BaselinesMessage',
      target: '200',
      wireTag: `T${String(i).padStart(3, '0')}`,
      packageId: i,
      fields: { x: i },
    });
  }
  const slotCount = Object.keys(session.entities.getSubsystem('200', 'baselines')).length;
  assert.equal(slotCount, 128);

  // Existing slot updates still succeed at the cap.
  const upd = session.ingestDecoded({
    type: 'DeltasMessage',
    target: '200',
    wireTag: 'T000',
    packageId: 0,
    fields: { y: 2 },
  });
  assert.deepEqual(upd.routed, ['entities']);
  assert.deepEqual(session.entities.getSubsystem('200', 'baselines')['T000:0'].fields, { x: 0, y: 2 });

  // DeltasMessage must not spread an Array baseline into a plain object with numeric string keys.
  assert.deepEqual(
    session.ingestDecoded({
      type: 'BaselinesMessage',
      target: '201',
      wireTag: 'OERC',
      packageId: 3,
      fields: ['a', 'b', 'c'],
    }).routed,
    ['entities'],
  );
  assert.deepEqual(
    session.ingestDecoded({
      type: 'DeltasMessage',
      target: '201',
      wireTag: 'OERC',
      packageId: 3,
      fields: { 0: 'z' },
    }).routed,
    ['entities'],
  );
  assert.deepEqual(session.entities.getSubsystem('201', 'baselines')['OERC:3'].fields, { 0: 'z' });
});

test('protocol-simulator resists option pollution, isolates builds, and handles hostile Uint8Array getters', () => {
  const polluted = JSON.parse('{"__proto__":{"abort":true}}');
  const all = buildAllScenarios(polluted);
  assert.equal(all.length, listScenarios().length);
  assert.equal(all.find((s) => s.name === 'trade')?.expected.aborted, false);
  assert.equal(({}).abort, undefined);

  const nullProto = Object.create(null);
  nullProto.trade = { abort: true };
  assert.equal(buildAllScenarios(nullProto).find((s) => s.name === 'trade-abort')?.expected.aborted, true);
  assert.throws(() => buildAllScenarios({ trade: null }), (err) => err instanceof LoginError && err.code === 'invalid');

  // Mutating a returned scenario does not leak into future builds.
  const first = buildIndoorDungeonScenario();
  const second = buildIndoorDungeonScenario();
  first.packets[0].bytes.fill(0);
  first.expected.sceneName = 'tampered';
  assert.equal(second.expected.sceneName, 'dungeon1');
  assert.notEqual(second.packets[0].bytes[0], 0);

  // Shifted byteOffset subarrays round-trip cleanly.
  const shifted = second.packets.map((p) => ({ ...p, bytes: makeSubarray(p.bytes, 7, 5) }));
  const shiftedReport = runScenarioRoundTrip({ name: 'shifted', packets: shifted });
  assert.equal(shiftedReport.failed, 0);
  assert.equal(shiftedReport.decoded, second.packets.length);

  // Hostile Uint8Array subclass getter is captured in errors instead of throwing.
  class EvilUint8Array extends Uint8Array {
    get byteLength() {
      throw new Error('boom-sim-len');
    }
  }
  const hostile = runScenarioRoundTrip({
    name: 'hostile',
    packets: [{ name: 'Evil', opcode: 0, bytes: new EvilUint8Array(12) }],
  });
  assert.equal(hostile.total, 1);
  assert.equal(hostile.decoded, 0);
  assert.equal(hostile.failed, 1);
  assert.match(hostile.errors[0].error, /boom-sim-len/);
});

test('deterministic Mulberry32 fuzz of simulator packets and raw wire frames never crashes', () => {
  const rng = mulberry32(0x618f5);
  const scenarios = [...buildAllScenarios(), buildTradeScenario({ abort: true })];
  const allPackets = scenarios.flatMap((s) => s.packets);

  // 1. Out-of-order replay + mutations through ParityWorldSession.
  const session = new ParityWorldSession({
    trade: { selfId: '3000001' },
    combatSpam: { playerId: '4000001' },
    maxPacketBytes: 4096,
  });

  const shuffled = [...allPackets, ...allPackets];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  for (const pkt of shuffled) {
    const res = session.ingestRaw(pkt.bytes, { nowSec: Math.floor(rng() * 500) });
    assert.equal(typeof res.ok, 'boolean');
  }

  // Truncations and bit-flips through both runScenarioRoundTrip and ParityWorldSession.
  const mutated = [];
  for (const pkt of allPackets) {
    if (pkt.bytes.byteLength > 2) {
      mutated.push({ ...pkt, bytes: pkt.bytes.subarray(0, pkt.bytes.byteLength - 1) });
      mutated.push({ ...pkt, bytes: pkt.bytes.subarray(0, Math.floor(pkt.bytes.byteLength / 2)) });
    }
    for (let k = 0; k < 3; k += 1) {
      const flipped = new Uint8Array(pkt.bytes);
      const pos = Math.floor(rng() * flipped.byteLength);
      flipped[pos] ^= 1 << Math.floor(rng() * 8);
      mutated.push({ ...pkt, bytes: flipped });
    }
    // Trailing extra byte must be rejected by strict decoders.
    const trailing = new Uint8Array(pkt.bytes.byteLength + 1);
    trailing.set(pkt.bytes, 0);
    trailing[trailing.byteLength - 1] = 0x7f;
    const trailRep = runScenarioRoundTrip({ name: 'trail', packets: [{ ...pkt, bytes: trailing }] });
    assert.equal(trailRep.failed, 1, `trailing byte accepted on ${pkt.name}`);
  }

  const mutReport = runScenarioRoundTrip({ name: 'mutated', packets: mutated });
  assert.equal(mutReport.total, mutReport.decoded + mutReport.failed);

  for (const pkt of mutated) {
    const res = session.ingestRaw(pkt.bytes);
    assert.equal(typeof res.ok, 'boolean');
  }

  // 2. Random frames targeting known opcodes.
  const targetOpcodes = [
    opcode('BaselinesMessage'),
    opcode('DeltasMessage'),
    opcode('ObjControllerMessage'),
    opcode('CmdStartScene'),
    opcode('SceneCreateObjectByName'),
    opcode('SceneCreateObjectByCrc'),
    opcode('UpdateContainmentMessage'),
    opcode('AttributeListMessage'),
    opcode('ServerTimeMessage'),
    opcode('ServerWeatherMessage'),
    opcode('SuiCreatePageMessage'),
    opcode('ChatOnCreateRoom'),
    CM_CODES.CM_setPosture,
  ];
  for (let i = 0; i < 2000; i += 1) {
    const len = Math.floor(rng() * 128);
    const frame = new Uint8Array(len);
    for (let j = 0; j < len; j += 1) frame[j] = Math.floor(rng() * 256);
    if (len >= 6 && rng() < 0.75) {
      const view = new DataView(frame.buffer);
      view.setUint16(0, rng() < 0.5 ? 5 : Math.floor(rng() * 8), true);
      view.setUint32(2, targetOpcodes[Math.floor(rng() * targetOpcodes.length)], true);
    }
    const res = session.ingestRaw(frame);
    assert.equal(typeof res.ok, 'boolean');
  }

  const snap = session.getSnapshot();
  assert.equal(typeof JSON.stringify(snap), 'string');
  assert.ok(Object.keys(snap.stats.byOpcode).length <= 1024);
  assert.equal(({}).polluted, undefined);
});
