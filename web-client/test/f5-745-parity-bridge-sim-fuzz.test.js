import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, Reader, opcode } from '../lib/login.js';
import {
  PARITY_CM_CODEC_CODES,
  PARITY_WIRE_MESSAGE_NAMES,
  getParityControllerOwner,
  getParityWireOwner,
  parseParityControllerPayload,
  parseParityMessage,
  parseParityObjectMessage,
} from '../lib/parity/index.js';
import {
  BRIDGE_STORE_NAMES,
  ParityWorldSession,
} from '../lib/parity/world-bridge.js';
import {
  SCENARIO_BUILDERS,
  buildAllScenarios,
  buildTradeScenario,
  listScenarios,
  runScenarioRoundTrip,
} from '../lib/parity/protocol-simulator.js';
import { CM_CODES, encodeObjControllerMessage } from '../lib/parity/controller-messages.js';
import { encodeServerTimeMessage } from '../lib/parity/environment-messages.js';
import { encodeVoiceChatInvite } from '../lib/parity/chat-voice-messages.js';
import { encodeHeartBeat } from '../lib/parity/client-misc-messages.js';

function makeDetachedView(bytes = new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0])) {
  const ab = new ArrayBuffer(bytes.byteLength);
  const view = new Uint8Array(ab);
  view.set(bytes);
  ab.transfer();
  return view;
}

function makeSubarray(bytes, padBefore = 7, padAfter = 5) {
  const backing = new Uint8Array(bytes.byteLength + padBefore + padAfter);
  backing.fill(0xee);
  backing.set(bytes, padBefore);
  return backing.subarray(padBefore, padBefore + bytes.byteLength);
}

function buildRawObjController({
  members = 5,
  flags = 0xffffffff,
  code = -2147483648,
  target = 100n,
  value = 0,
  payload = new Uint8Array(0),
} = {}) {
  const out = new Uint8Array(26 + payload.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, members, true);
  dv.setUint32(2, opcode('ObjControllerMessage'), true);
  dv.setUint32(6, flags >>> 0, true);
  dv.setInt32(10, code | 0, true);
  dv.setBigInt64(14, BigInt(target), true);
  dv.setFloat32(22, value, true);
  out.set(payload, 26);
  return out;
}

function buildRawObjectEnvelope({
  msgName = 'BaselinesMessage',
  members = 5,
  target = 123n,
  tagBytes = [0x80, 0xff, 0xfe, 0x81],
  packageId = 3,
  declaredLength = 0xffffffff,
} = {}) {
  const out = new Uint8Array(23);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, members, true);
  dv.setUint32(2, opcode(msgName), true);
  dv.setBigInt64(6, BigInt(target), true);
  out[14] = tagBytes[0];
  out[15] = tagBytes[1];
  out[16] = tagBytes[2];
  out[17] = tagBytes[3];
  out[18] = packageId & 0xff;
  dv.setUint32(19, declaredLength >>> 0, true);
  return out;
}

function assertNoForbiddenKeys(value, path = 'root') {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoForbiddenKeys(value[i], `${path}[${i}]`);
    }
    return;
  }
  for (const key of Object.keys(value)) {
    assert.equal(
      key === '__proto__' || key === 'constructor' || key === 'prototype',
      false,
      `Forbidden key "${key}" found at ${path}`,
    );
    assertNoForbiddenKeys(value[key], `${path}.${key}`);
  }
}

function mutateDeep(value) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) mutateDeep(item);
    value.push('MUTATED');
    return;
  }
  for (const key of Object.keys(value)) {
    if (typeof value[key] === 'number') value[key] = -99999;
    else if (typeof value[key] === 'string') value[key] = 'MUTATED';
    else if (typeof value[key] === 'boolean') value[key] = !value[key];
    else mutateDeep(value[key]);
  }
  value.mutatedMarker = true;
}

function stripMonotonicEntityLife(snapshot) {
  const copy = JSON.parse(JSON.stringify(snapshot));
  copy.stores.entities.lastLife = 0;
  return copy;
}

test('index & bridge handle truncated, oversized, zero-length, high-bit, NaN/Inf, detached, non-zero byteOffset, and non-view inputs', () => {
  const nonViews = [
    null,
    undefined,
    true,
    false,
    0,
    42,
    NaN,
    Infinity,
    -Infinity,
    1n,
    'not-bytes',
    Symbol('pkt'),
    {},
    [],
    new ArrayBuffer(32),
    new DataView(new ArrayBuffer(32)),
    new Int8Array(32),
    new Uint16Array(16),
    new Float32Array(8),
  ];

  const isLoginErr = (err) => err instanceof LoginError;
  for (const bad of nonViews) {
    assert.throws(() => parseParityMessage(bad), isLoginErr);
    assert.throws(() => parseParityObjectMessage(bad), isLoginErr);
    assert.throws(() => parseParityControllerPayload(CM_CODES.CM_setPosture, bad), isLoginErr);
  }

  for (const code of PARITY_CM_CODEC_CODES) {
    for (const bad of [null, undefined, 42, 'str', new ArrayBuffer(8), new DataView(new ArrayBuffer(8))]) {
      let threwValid = false;
      try {
        const res = parseParityControllerPayload(code, bad);
        assert.equal(res === undefined || res === null, true, `CM ${code} accepted non-view input`);
      } catch (err) {
        threwValid = err instanceof LoginError || err instanceof RangeError;
        assert.equal(threwValid, true, `CM ${code} threw unexpected ${err?.constructor?.name}: ${err?.message}`);
      }
    }
  }

  for (const weird of [null, undefined, NaN, Infinity, -Infinity, -0, -1, 0x80000000, 0x100000000, '__proto__', 'constructor', 'prototype', 'toString', Symbol('s'), {}, []]) {
    assert.equal(getParityWireOwner(weird), null);
    assert.equal(getParityControllerOwner(weird), null);
  }

  // Detached ArrayBuffer views and Reader backed by a detached ArrayBuffer.
  const detached = makeDetachedView();
  assert.equal(detached.buffer.detached, true);
  assert.throws(() => parseParityMessage(detached), isLoginErr);
  assert.throws(() => parseParityObjectMessage(detached), isLoginErr);
  assert.throws(() => parseParityControllerPayload(CM_CODES.CM_setPosture, detached), isLoginErr);
  assert.equal(parseParityControllerPayload(999999, detached), undefined);

  const abForReader = new ArrayBuffer(16);
  const reader = new Reader(new Uint8Array(abForReader));
  abForReader.transfer();
  assert.throws(() => parseParityControllerPayload(CM_CODES.CM_setPosture, reader), isLoginErr);

  // High-bit opcodes and tags, truncated/zero-length buffers, and oversized packets.
  const session = new ParityWorldSession({ maxPacketBytes: 64 });
  assert.equal(session.ingestRaw(new Uint8Array(0)).ok, false);
  assert.equal(session.ingestRaw(new Uint8Array(new ArrayBuffer(10), 4, 0)).ok, false);
  assert.equal(session.ingestRaw(new Uint8Array(65)).ok, false);
  assert.equal(session.ingestRaw(detached).ok, false);
  for (const bad of nonViews) {
    assert.equal(session.ingestRaw(bad).ok, false);
  }

  // Exact maxPacketBytes boundary with non-zero byteOffset HeartBeat succeeds.
  const boundarySession = new ParityWorldSession({ maxPacketBytes: 6 });
  const hbSub = makeSubarray(encodeHeartBeat(), 9, 3);
  const hbRes = boundarySession.ingestRaw(hbSub);
  assert.equal(hbRes.ok, true);
  assert.equal(hbRes.name, 'HeartBeat');
  assert.equal(boundarySession.ingestRaw(new Uint8Array(7)).ok, false);

  // Throwing buffer getter on Uint8Array must not escape parseParityMessage or ingestRaw.
  const evilBuf = new Uint8Array(8);
  Object.defineProperty(evilBuf, 'buffer', {
    get() {
      throw new Error('buffer getter boom');
    },
  });
  assert.throws(() => parseParityMessage(evilBuf), isLoginErr);
  assert.equal(session.ingestRaw(evilBuf).ok, false);

  // High-bit BaselinesMessage / DeltasMessage wireTags & INT32_MIN / NaN / Infinity ObjControllerMessage.
  for (const msgName of ['BaselinesMessage', 'DeltasMessage']) {
    const highTag = buildRawObjectEnvelope({ msgName, tagBytes: [0x80, 0xff, 0xfe, 0x81], declaredLength: 0xffffffff });
    assert.equal(parseParityObjectMessage(highTag), undefined);
    const res = session.ingestRaw(makeSubarray(highTag, 5, 4));
    assert.equal(res.ok, true);
    assert.deepEqual(res.routed, []);
  }
  const ctrlNaN = buildRawObjController({ value: NaN });
  const ctrlInf = buildRawObjController({ value: Infinity });
  const ctrlMinCode = buildRawObjController({ code: -2147483648, flags: 0xffffffff, value: 0 });
  assert.equal(session.ingestRaw(ctrlNaN).ok, false);
  assert.equal(session.ingestRaw(ctrlInf).ok, false);
  const minRes = session.ingestRaw(makeSubarray(ctrlMinCode, 3, 7));
  assert.equal(minRes.ok, true);
  assert.equal(minRes.message.code, -2147483648);
  assert.equal(minRes.message.flags, 0xffffffff);

  // All registered wire opcodes with truncated/0xff bodies never throw unexpected error types.
  for (const name of PARITY_WIRE_MESSAGE_NAMES) {
    const pkt = new Uint8Array(12).fill(0xff);
    const dv = new DataView(pkt.buffer);
    dv.setUint16(0, 0xffff, true);
    dv.setUint32(2, opcode(name), true);
    try {
      parseParityMessage(pkt);
    } catch (err) {
      assert.equal(
        err instanceof LoginError || err instanceof RangeError,
        true,
        `${name} threw unexpected ${err?.constructor?.name}: ${err?.message}`,
      );
    }
  }

  // NaN / Infinity / huge BigInt in decoded environment/entity messages stay finite in snapshots.
  const envSession = new ParityWorldSession();
  for (const msg of [
    { type: 'ServerTimeMessage', timeSeconds: NaN },
    { type: 'ServerTimeMessage', timeSeconds: Infinity },
    { type: 'ServerTimeMessage', timeSeconds: 10n ** 400n },
    { type: 'ServerNowEpochTime', epoch: -Infinity },
    { type: 'ServerNowEpochTime', epoch: 10n ** 400n },
    { type: 'ServerWeatherMessage', index: NaN, windVelocity: { x: NaN, y: Infinity, z: -Infinity } },
    { type: 'CmdStartScene', objectId: '1', sceneName: 't', templateName: 'x', timeSeconds: NaN, serverEpoch: Infinity },
  ]) {
    const r = envSession.ingestDecoded(msg);
    assert.equal(r.ok, false);
  }
  const envSnap = envSession.getSnapshot();
  assert.equal(envSnap.stores.environment.hasServerTime, false);
  assert.equal(JSON.stringify(envSnap).includes('NaN'), false);
  assert.equal(JSON.stringify(envSnap).includes('Infinity'), false);

  // Non-zero byteOffset subarray routed cleanly through ingestRaw and runScenarioRoundTrip.
  const timeRes = session.ingestRaw(makeSubarray(encodeServerTimeMessage('3600'), 13, 7));
  assert.equal(timeRes.ok, true);
  assert.deepEqual(timeRes.routed, ['environment']);

  const ctrlSub = makeSubarray(
    encodeObjControllerMessage({
      code: CM_CODES.CM_setPosture,
      target: '100',
      payload: { posture: 1, isClientImmediate: true },
    }),
    5,
    6,
  );
  const rtCtrl = runScenarioRoundTrip({
    name: 'ctrl-subarray',
    packets: [{ name: 'ObjControllerMessage', opcode: opcode('ObjControllerMessage'), bytes: ctrlSub }],
  });
  assert.equal(rtCtrl.failed, 0);
  assert.equal(rtCtrl.decoded, 1);

  // ingestBatch never throws on strings or hostile iterables.
  assert.deepEqual(session.ingestBatch('abc'), { count: 0, ok: 0, errors: 0, handled: 0, unhandled: 0 });
  const throwingIter = {
    [Symbol.iterator]() {
      let yielded = false;
      return {
        next() {
          if (!yielded) {
            yielded = true;
            return { value: encodeHeartBeat(), done: false };
          }
          throw new Error('iterator boom');
        },
      };
    },
  };
  const throwSummary = session.ingestBatch(throwingIter);
  assert.equal(throwSummary.count, 1);
  assert.equal(throwSummary.ok, 1);
  assert.equal(throwSummary.errors, 1);
  const throwingGetter = {};
  Object.defineProperty(throwingGetter, Symbol.iterator, {
    get() {
      throw new Error('symbol iterator boom');
    },
  });
  assert.deepEqual(session.ingestBatch(throwingGetter), { count: 0, ok: 0, errors: 1, handled: 0, unhandled: 0 });

  // Stats accounting invariant holds after all adversarial inputs.
  const stats = session.getSnapshot().stats;
  assert.equal(stats.received, stats.handled + stats.unhandled + stats.errors);
});

test('cross-scenario replay across all 7 scenarios + trade-abort: reset determinism and snapshot JSON isolation', () => {
  const scenarios = [...buildAllScenarios(), buildTradeScenario({ abort: true })];
  assert.equal(scenarios.length, 8);
  assert.deepEqual(
    scenarios.slice(0, 7).map((s) => s.name),
    listScenarios(),
  );

  // Verify runScenarioRoundTrip accepts padded non-zero byteOffset views for every scenario.
  for (const sc of scenarios) {
    const padded = {
      ...sc,
      packets: sc.packets.map((p, i) => ({
        ...p,
        bytes: makeSubarray(p.bytes, (i % 7) + 1, (i % 5) + 1),
      })),
    };
    const report = runScenarioRoundTrip(padded);
    assert.equal(report.failed, 0, `${sc.name} failed round-trip: ${JSON.stringify(report.errors)}`);
    assert.equal(report.decoded, sc.packets.length);
  }

  const session = new ParityWorldSession({ trade: { selfId: '3000001' } });
  const replay = (sc) => {
    for (const pkt of sc.packets) {
      if (sc.name === 'trade' && pkt.name === 'BeginVerificationMessage') {
        session.trade.accept();
      }
      const res = session.ingestRaw(pkt.bytes);
      assert.equal(res.ok, true, `${sc.name}/${pkt.name} failed: ${res.error}`);
      if (sc.name === 'trade' && pkt.name === 'BeginVerificationMessage') {
        session.trade.verify();
      }
    }
    return session.getSnapshot();
  };

  for (const sc of scenarios) {
    session.reset();
    const first = replay(sc);
    const firstLife = first.stores.entities.lastLife;
    const firstActive = first.stores.entities.activeCount;
    assert.equal(Object.keys(first.stores).length, BRIDGE_STORE_NAMES.length);

    session.reset();
    const second = replay(sc);
    const secondLife = second.stores.entities.lastLife;

    // Everything except monotonic entities.lastLife (including combatEffects seq/id) must be identical.
    assert.deepEqual(
      stripMonotonicEntityLife(second),
      stripMonotonicEntityLife(first),
      `${sc.name} replay diverged after reset()`,
    );
    if (firstActive > 0) {
      assert.ok(secondLife > firstLife, `${sc.name} expected monotonic entity lastLife across reset`);
    }
  }

  // Verify combatEffects projectile/effect IDs reset deterministically across session.reset().
  const fxRun = () => {
    session.ingestDecoded({
      type: 'CreateProjectileMessage',
      weaponId: '1',
      ammoCrc: 123,
      targetId: '2',
      speed: 10,
      startPosition: { x: 0, y: 0, z: 0 },
      direction: { x: 0, y: 0, z: 1 },
    });
    session.ingestDecoded({
      type: 'PlayClientEffectObjectMessage',
      effectName: 'clienteffect/hit.cef',
      hardpoint: 'chest',
      objectId: '2',
      label: 'hit_fx',
    });
    return session.getSnapshot().stores.combatEffects;
  };
  session.reset();
  const fx1 = fxRun();
  session.reset();
  const fx2 = fxRun();
  assert.equal(fx1.projectiles[0].id, 1);
  assert.equal(fx2.projectiles[0].id, 1);
  assert.equal(fx1.effects[0].seq, 1);
  assert.equal(fx2.effects[0].seq, 1);

  // Full cross-scenario pass + JSON round-trip + deep mutation isolation check.
  session.reset();
  for (const name of listScenarios()) {
    replay(SCENARIO_BUILDERS[name]());
  }
  session.ingestRaw(encodeVoiceChatInvite({
    requester: '1',
    channelName: 'cantina',
    inviteeId: '2',
    inviteeName: 'bob',
    channelUri: 'sip:cantina@example.invalid',
  }));
  const snap1 = session.getSnapshot();
  const snap1Json = JSON.stringify(snap1);
  assert.equal(JSON.stringify(JSON.parse(snap1Json)), snap1Json);
  assertNoForbiddenKeys(snap1);

  mutateDeep(snap1);
  const snap2Json = JSON.stringify(session.getSnapshot());
  assert.equal(snap2Json, snap1Json, 'Mutating snapshot leaked into live session state');
});

test('full 2-party trade commit flow with client accept()/verify() reaches completed terminal state', () => {
  const session = new ParityWorldSession({ trade: { selfId: '3000001' } });
  const commit = buildTradeScenario({ abort: false });
  const states = [];

  for (const pkt of commit.packets) {
    if (pkt.name === 'BeginVerificationMessage') {
      const acceptPkt = session.trade.accept();
      assert.ok(acceptPkt instanceof Uint8Array);
      assert.equal(session.trade.state, 'negotiating');
      states.push('client:accept');
    }
    const res = session.ingestRaw(makeSubarray(pkt.bytes, 4, 3));
    assert.equal(res.ok, true, `${pkt.name} failed: ${res.error}`);
    states.push(`${pkt.name}:${session.trade.state}`);
    if (pkt.name === 'BeginVerificationMessage') {
      const verifyPkt = session.trade.verify();
      assert.ok(verifyPkt instanceof Uint8Array);
      assert.equal(session.trade.state, 'verifying');
      states.push('client:verify');
    }
  }

  assert.deepEqual(states, [
    'BeginTradeMessage:negotiating',
    'AddItemMessage:negotiating',
    'GiveMoneyMessage:negotiating',
    'ObjControllerMessage:negotiating',
    'AcceptTransactionMessage:negotiating',
    'client:accept',
    'BeginVerificationMessage:verifying',
    'client:verify',
    'VerifyTradeMessage:verifying',
    'TradeCompleteMessage:completed',
  ]);
  assert.deepEqual(session.trade.snapshot(), {
    state: 'completed',
    selfId: '3000001',
    otherId: '3000002',
    selfItems: [],
    otherItems: ['3000010'],
    selfMoney: 0,
    otherMoney: 4500,
    selfAccepted: true,
    otherAccepted: true,
    selfVerified: true,
    otherVerified: true,
  });

  // Also confirm trade-abort reaches terminal aborted state and clears offers.
  session.reset();
  const abort = buildTradeScenario({ abort: true });
  for (const pkt of abort.packets) {
    const res = session.ingestRaw(pkt.bytes);
    assert.equal(res.ok, true, `${pkt.name} failed: ${res.error}`);
  }
  const abortSnap = session.trade.snapshot();
  assert.equal(abortSnap.state, 'aborted');
  assert.deepEqual(abortSnap.otherItems, []);
  assert.equal(abortSnap.otherMoney, 0);
});

test('__proto__/constructor/prototype safety across options, decoded messages, baselines, stats, and snapshots', () => {
  const evilOpts = JSON.parse(
    '{"__proto__":{"f5745Opts":true},"constructor":{"prototype":{"f5745Ctor":true}},"entities":{"__proto__":{"f5745Ent":true}}}',
  );
  const session = new ParityWorldSession(evilOpts);

  for (const forbidden of ['__proto__', 'constructor', 'prototype']) {
    const r = session.ingestDecoded({ type: forbidden, opcode: 1234 });
    assert.equal(r.ok, true);
    assert.deepEqual(r.routed, []);
    const b = session.ingestDecoded({
      type: 'BaselinesMessage',
      target: '999',
      wireTag: forbidden,
      packageId: 3,
      fields: { bad: true },
    });
    assert.equal(b.ok, true);
    assert.deepEqual(b.routed, []);
  }

  const circular = {};
  circular.self = circular;
  const evilFields = JSON.parse(
    '{"__proto__":{"f5745Field":true},"constructor":{"bad":1},"prototype":{"bad":2},"safe":7}',
  );
  assert.equal(
    session.ingestDecoded({
      type: 'BaselinesMessage',
      target: '999',
      wireTag: 'OERC',
      packageId: 3,
      fields: evilFields,
    }).ok,
    true,
  );
  assert.equal(
    session.ingestDecoded({
      type: 'DeltasMessage',
      target: '999',
      wireTag: 'OERC',
      packageId: 3,
      fields: {
        circular,
        big: 12345678901234567890n,
        bytes: new Uint8Array([1, 2, 3]),
        map: new Map([
          ['__proto__', 1],
          ['constructor', 2],
          ['prototype', 3],
          ['ok', 4],
        ]),
      },
    }).ok,
    true,
  );

  // Confirm throwing getters inside decoded messages are contained cleanly.
  const throwType = {};
  Object.defineProperty(throwType, 'type', { get() { throw new Error('type boom'); } });
  const throwOpcode = { type: 'HeartBeat' };
  Object.defineProperty(throwOpcode, 'opcode', { get() { throw new Error('opcode boom'); } });
  assert.equal(session.ingestDecoded(throwType).ok, false);
  assert.equal(session.ingestDecoded(throwOpcode).ok, false);

  assert.equal(({}).f5745Opts, undefined);
  assert.equal(({}).f5745Ctor, undefined);
  assert.equal(({}).f5745Ent, undefined);
  assert.equal(({}).f5745Field, undefined);

  const snap = session.getSnapshot();
  assertNoForbiddenKeys(snap);
  assert.equal(snap.stores.entities.activeCount, 1);
  assert.equal(typeof JSON.stringify(snap), 'string');
});

test('multi-hundred-packet burst ingestion respects opcode/slot caps and finishes within budget', () => {
  const session = new ParityWorldSession({ trade: { selfId: '3000001' } });
  const pool = listScenarios().flatMap((name) => SCENARIO_BUILDERS[name]().packets.map((p) => p.bytes));
  const burst = [];
  for (let i = 0; i < 600; i += 1) {
    burst.push(pool[i % pool.length]);
  }

  const t0 = performance.now();
  const summary = session.ingestBatch(burst);
  const snap = session.getSnapshot();
  const elapsedMs = performance.now() - t0;

  assert.equal(summary.count, 600);
  assert.equal(summary.ok + summary.errors, 600);
  assert.equal(snap.stats.received, 600);
  assert.equal(snap.stats.handled + snap.stats.unhandled + snap.stats.errors, 600);
  assert.ok(elapsedMs < 2000, `600-packet burst took ${elapsedMs.toFixed(1)} ms`);

  // Verify MAX_TRACKED_OPCODES (1024) and MAX_BASELINE_SLOTS_PER_ENTITY (128) caps.
  const capSession = new ParityWorldSession();
  const uniqueOpPackets = [];
  for (let i = 0; i < 1200; i += 1) {
    const b = new Uint8Array(6);
    const dv = new DataView(b.buffer);
    dv.setUint16(0, 1, true);
    dv.setUint32(2, 0x90000000 + i, true);
    uniqueOpPackets.push(b);
  }
  capSession.ingestBatch(uniqueOpPackets);
  assert.equal(Object.keys(capSession.getSnapshot().stats.byOpcode).length, 1024);

  for (let pkg = 0; pkg < 150; pkg += 1) {
    capSession.ingestDecoded({
      type: 'BaselinesMessage',
      target: '555',
      wireTag: 'OERC',
      packageId: pkg,
      fields: { pkg },
    });
  }
  assert.equal(Object.keys(capSession.entities.getSubsystem('555', 'baselines')).length, 128);
});
