import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { LoginError } from '../lib/login.js';
import {
  classifyConLevel,
  checkPostureTransition,
  canTransitionPosture,
  decodeStateBitmask,
  decodePvpFlags,
  computeHamPoolState,
  POSTURES,
} from '../lib/parity/combat-state-rules.js';
import {
  SUI_COMMAND_TYPES,
  SuiPageState,
  SuiPageRegistry,
  isWithinRange,
} from '../lib/parity/sui-page-model.js';
import {
  escapeHtml,
  RADIAL_MENU_FLAGS,
  RADIAL_MENU_TYPES,
  RadialMenuTree,
  parseNumericStat,
  ExamineAttributeModel,
  SlotArrangementValidator,
  WaypointManagerModel,
} from '../lib/parity/radial-examine-models.js';
import {
  encodeUpdatePostureMessage,
  encodeUpdatePvpStatusMessage,
  encodeClientMfdStatusUpdateMessage,
  encodeParametersMessage,
  encodeClientNotificationBoxMessage,
  encodeConGenericMessage,
  encodeExecuteConsoleCommand,
  encodeCommPlayerPayload,
  encodeCommandTimerPayload,
  parseClientNotificationBoxMessage,
  parseHudControllerMessage,
  parseHudMessage,
} from '../lib/parity/hud-messages.js';
import {
  encodeServerTimeMessage,
  encodeServerWeatherMessage,
  encodeServerNowEpochTime,
  parseServerTimeMessage,
  parseServerWeatherMessage,
  parseServerNowEpochTime,
  parseEnvironmentMessage,
} from '../lib/parity/environment-messages.js';
import {
  ArchiveReader,
  ArchiveWriter,
  AUTO_DELTA_VECTOR_CMD,
  encodeArchiveString,
  decodeArchiveString,
  encodeUnicodeString,
  decodeUnicodeString,
  writeUnicodeString,
  readUnicodeString,
  encodeNetworkId,
  decodeNetworkId,
  encodeVector,
  encodeQuaternion,
  decodeQuaternion,
  readQuaternion,
  encodeTransform,
  decodeTransform,
  encodeBitArray,
  decodeBitArray,
  readBitArray,
  encodeAutoArray,
  decodeAutoArray,
  encodeAutoDeltaVectorBaseline,
  decodeAutoDeltaVectorBaseline,
  encodeAutoDeltaVectorDelta,
  decodeAutoDeltaVectorDelta,
} from '../lib/parity/swg-archive-codecs.js';

const sym = Symbol('f5-521');
const nullProto = Object.create(null);
const hugeDigits = '9'.repeat(2_000_000);
const hugeNegZeros = '-' + '0'.repeat(2_000_000);
const f32Overflow = 3.4028236e38;

function assertLoginError(fn, code, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === code,
    label,
  );
}

function makeOffsetView(bytes, padBefore = 5, padAfter = 7) {
  const backing = new Uint8Array(padBefore + bytes.byteLength + padAfter);
  backing.fill(0xaa);
  backing.set(bytes, padBefore);
  return backing.subarray(padBefore, padBefore + bytes.byteLength);
}

test('combat-state-rules: classifyConLevel guards Symbol/BigInt/NaN thresholds and primitive tierNames', () => {
  for (const badThreshold of [sym, 1n, NaN, Infinity, -Infinity, null, '5', nullProto]) {
    const res = classifyConLevel(10, 10, {
      conTable: [{ playerLevel: 10, thresholds: [1, badThreshold, 999] }],
    });
    assert.equal(res.source, 'table');
    assert.equal(res.conIndex, 1, `bad threshold ${String(typeof badThreshold)} must stop scan`);
  }

  // Primitive string tierNames must fall back to DEFAULT_TIER_BY_INDEX instead of indexing characters ('abcdefg'[1] === 'b').
  const strTier = classifyConLevel(10, 10, {
    conTable: [{ playerLevel: 10, thresholds: [1] }],
    tierNames: 'abcdefg',
  });
  assert.equal(strTier.tier, 'gray');

  // Null-prototype tierNames object works cleanly and prototype properties never leak.
  const customTiers = Object.create(null);
  customTiers[1] = 'custom_gray';
  assert.equal(
    classifyConLevel(10, 10, {
      conTable: [{ playerLevel: 10, thresholds: [1] }],
      tierNames: customTiers,
    }).tier,
    'custom_gray',
  );
  assert.equal(
    classifyConLevel(10, 10, {
      conTable: [{ playerLevel: 10, thresholds: [1] }],
      tierNames: Object.create({ 1: 'inherited_proto' }),
    }).tier,
    'unknown',
  );

  // Null options, Symbol states, and extreme finite HAM pool values remain safe.
  assert.equal(canTransitionPosture(POSTURES.Upright, POSTURES.Crouched, 0n, null), true);
  assert.equal(checkPostureTransition(POSTURES.Upright, POSTURES.Crouched, sym, null).reason, 'invalid_states');
  assert.throws(() => decodeStateBitmask(sym), RangeError);
  assert.throws(() => decodePvpFlags(sym), RangeError);
  const ham = computeHamPoolState(1e308, 1e308, 1e308);
  assert.equal(ham.valid, true);
  assert.equal(ham.effectiveMax, 0);
  assert.equal(ham.incapacitated, true);
  assert.equal(computeHamPoolState(sym, 100, 0).valid, false);
});

test('sui-page-model: null options, Symbol/null-proto coercion, proto keys, and distance3 overflow', () => {
  const pageData = {
    pageId: 1,
    pageName: 'TestPage',
    associatedObjectId: '12345',
    associatedLocation: { x: 0, y: 0, z: 0 },
    maxRangeFromObject: 10,
    commands: [
      { type: SUI_COMMAND_TYPES.SCT_addChildWidget, parametersNarrow: ['root', nullProto, 'child'] },
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersNarrow: ['__proto__', 'constructor'], parametersWide: [nullProto] },
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersNarrow: ['a', nullProto], parametersWide: [sym] },
      { type: SUI_COMMAND_TYPES.SCT_addDataItem, parametersNarrow: ['d', nullProto], parametersWide: [nullProto] },
      { type: SUI_COMMAND_TYPES.SCT_addDataSourceContainer, parametersNarrow: ['c', nullProto], parametersWide: [nullProto] },
      { type: SUI_COMMAND_TYPES.SCT_addDataSource, parametersNarrow: ['s', nullProto], parametersWide: [nullProto] },
      { type: SUI_COMMAND_TYPES.SCT_subscribeToEvent, parametersNarrow: ['btn', '1', nullProto, nullProto, nullProto] },
      { type: nullProto },
      { type: sym },
    ],
  };

  // None of the null option forms may throw TypeError.
  const registry = new SuiPageRegistry(null);
  assert.equal(registry.maxPages, 64);
  assert.deepEqual(registry.apply({ type: 'SuiCreatePageMessage', pageData }, null), {
    applied: true,
    type: 'SuiCreatePageMessage',
    pageId: 1,
  });
  const page = new SuiPageState(pageData, null);
  assert.doesNotThrow(() => new SuiPageState(pageData, { limits: null }));
  assert.doesNotThrow(() => page.applyPageData(pageData, null));
  assert.equal(isWithinRange({ x: 0, y: 0, z: 0 }, pageData, null), true);
  assert.equal(registry.isWithinRange(1, { x: 0, y: 0, z: 0 }, null), true);

  // Prototype stays clean.
  assert.equal(({}).constructor, Object);
  assert.equal(page.getProperty('__proto__', 'constructor'), '');
  assert.equal(page.getProperty('a', ''), 'Symbol(f5-521)');

  // buildEventResponse rejects Symbol/null-proto index with RangeError (not TypeError),
  // and handles null-proto resolver return safely.
  assert.throws(() => page.buildEventResponse(sym), RangeError);
  assert.throws(() => page.buildEventResponse(nullProto), RangeError);
  assert.deepEqual(page.buildEventResponse(0, () => nullProto).values, ['']);

  // distance3 uses Math.hypot so 1e200 does not overflow to Infinity.
  const farPage = {
    maxRangeFromObject: 1e201,
    associatedLocation: { x: 0, y: 0, z: 0 },
  };
  assert.equal(isWithinRange({ x: 1e200, y: 0, z: 0 }, farPage), true);
  assert.equal(isWithinRange({ x: 1e200, y: 0, z: 0 }, { ...farPage, maxRangeFromObject: 1e199 }), false);
});

test('radial-examine-models: null options, Symbol/BigInt/NaN caps, null-proto, normalizeId, wp.y', () => {
  assert.equal(escapeHtml(nullProto), '');
  assert.equal(escapeHtml(sym), 'Symbol(f5-521)');

  // RadialMenuTree: null options, bad flags, NaN caps, Symbol/NaN range.
  assert.equal(RadialMenuTree.build([], null).size, 0);
  for (const badFlags of [sym, 1n, nullProto, 1.5, NaN, Infinity]) {
    const t = RadialMenuTree.build([{ id: 1, flags: badFlags }]);
    assert.ok(t.rejectedReasons.includes('invalidFlags'));
    assert.equal(t.size, 0);
  }
  const tenEntries = Array.from({ length: 260 }, (_, i) => ({ id: (i % 255) + 1, flags: 1 }));
  assert.ok(RadialMenuTree.build(tenEntries, { maxEntries: NaN }).rejectedReasons.includes('tooManyEntries'));
  const deepChain = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, parent: i, flags: 1 }));
  assert.ok(RadialMenuTree.build(deepChain, { maxDepth: NaN }).rejectedReasons.includes('maxDepthExceeded'));
  const symRange = RadialMenuTree.build(
    [{ id: 1, type: RADIAL_MENU_TYPES.CONVERSE_START, flags: RADIAL_MENU_FLAGS.F_enabled }],
    { targetCategory: 'Creature', range: sym, maxRange: NaN },
  );
  assert.equal(symRange.findById(1).action, null);
  assert.equal(symRange.findById(1).reason, 'Move within 6 m');
  const nanRange = RadialMenuTree.build(
    [{ id: 1, type: RADIAL_MENU_TYPES.CONVERSE_START, flags: RADIAL_MENU_FLAGS.F_enabled }],
    { targetCategory: 'Creature', range: NaN },
  );
  assert.equal(nanRange.findById(1).action, null);
  assert.equal(nanRange.findById(1).reason, 'Move within 6 m');

  // parseNumericStat ratio overflow stays finite.
  const overflowRatio = parseNumericStat('9'.repeat(308) + '/0.' + '0'.repeat(300) + '1');
  assert.equal(overflowRatio.kind, 'ratio');
  assert.equal(overflowRatio.ratio, 0);
  assert.equal(Number.isFinite(overflowRatio.ratio), true);

  // ExamineAttributeModel: null options, Symbol/null caps, null-proto rows, '00'/'-0' IDs.
  assert.doesNotThrow(() => new ExamineAttributeModel(null));
  assert.doesNotThrow(() => new ExamineAttributeModel({ maxObjects: sym, maxRows: nullProto }));
  const exNullCap = new ExamineAttributeModel({ maxObjects: null });
  exNullCap.update({ objectId: '1', rows: [['a', '1']] });
  exNullCap.update({ objectId: '2', rows: [['a', '2']] });
  assert.equal(exNullCap.size, 2); // null falls back to 128, not 1
  assert.equal(exNullCap.update(null).ok, false);
  assert.equal(exNullCap.update({ objectId: '00', rows: [] }).reason, 'invalidObjectId');
  assert.equal(exNullCap.update({ objectId: '-0', rows: [] }).reason, 'invalidObjectId');
  const nullProtoRow = exNullCap.update({ objectId: '3', rows: [[nullProto, nullProto], ['k', nullProto]] });
  assert.equal(nullProtoRow.ok, true);
  assert.equal(nullProtoRow.rowCount, 1);
  assert.equal(exNullCap.get('3').rows[0].value, '');

  // SlotArrangementValidator: null options, null cap fallback.
  assert.doesNotThrow(() => new SlotArrangementValidator(null));
  const slotNullCap = new SlotArrangementValidator({ maxItems: null, maxSlotsPerItem: sym });
  assert.equal(slotNullCap.assign({ itemId: '1', arrangement: ['hat'] }).ok, true);
  assert.equal(slotNullCap.assign({ itemId: '2', arrangement: ['shirt'] }).ok, true);
  assert.equal(slotNullCap.checkAssign(null).ok, false);
  assert.equal(slotNullCap.assign(null).ok, false);

  // WaypointManagerModel: null options, null cap fallback, missing wp.y in distanceAndBearing.
  assert.doesNotThrow(() => new WaypointManagerModel(null));
  const wpNullCap = new WaypointManagerModel({ maxWaypoints: null });
  assert.equal(wpNullCap.add({ id: '1', planet: 'tat', x: 0, z: 0 }).ok, true);
  assert.equal(wpNullCap.add({ id: '2', planet: 'tat', x: 1, z: 1 }).ok, true);
  assert.equal(wpNullCap.add(null).ok, false);
  assert.deepEqual(wpNullCap.list(null).length, 2);
  const db = wpNullCap.distanceAndBearing(
    { planet: 'tatooine', x: 0, y: 0, z: 0 },
    { planet: 'tatooine', x: 3, z: 4 },
  );
  assert.equal(db.distance2d, 5);
  assert.equal(db.distance3d, 5);
});

test('hud-messages: fast BigInt string rejection, f32 overflow, Symbol/null safety, offset views, surrogates', () => {
  const t0 = performance.now();
  assertLoginError(() => encodeUpdatePostureMessage({ posture: 0, target: hugeDigits }), 'invalid', 'hugeDigits');
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 250, `expected fast rejection (<250ms), took ${elapsed.toFixed(1)}ms`);

  // Leading-zero negative zero encodes as 0n cleanly.
  const zeroPkt = encodeUpdatePostureMessage({ posture: 2, target: hugeNegZeros });
  assert.deepEqual(parseHudMessage(makeOffsetView(zeroPkt)), {
    type: 'UpdatePostureMessage',
    posture: 2,
    target: '0',
  });

  // Float32 overflow rejected across float-bearing encoders.
  assertLoginError(
    () => encodeClientMfdStatusUpdateMessage({ sceneName: 'tat', sourceId: '1', worldCoordinates: { x: f32Overflow, y: 0, z: 0 } }),
    'invalid',
    'MFD f32 overflow',
  );
  assertLoginError(
    () => encodeClientNotificationBoxMessage({
      sequenceId: 1, player: '1', contents: 'hi', useNotificationIcon: false,
      iconStyle: 0, timeout: f32Overflow, channel: 0, sound: '',
    }),
    'invalid',
    'NotificationBox timeout f32 overflow',
  );
  assertLoginError(
    () => encodeCommandTimerPayload({ flags: 1, sequenceId: 1, commandNameCrc: 1, timers: { warmup: { current: f32Overflow, max: 1 } } }),
    'invalid',
    'CommandTimer f32 overflow',
  );

  // Symbol/null inputs reject cleanly.
  for (const bad of [null, undefined, sym, nullProto]) {
    assertLoginError(() => encodeUpdatePostureMessage(bad), 'invalid', 'UpdatePosture bad');
    assertLoginError(() => encodeUpdatePvpStatusMessage(bad), 'invalid', 'UpdatePvpStatus bad');
    assertLoginError(() => encodeParametersMessage(bad), 'invalid', 'Parameters bad');
    assertLoginError(() => encodeConGenericMessage(bad), 'invalid', 'ConGeneric bad');
    assertLoginError(() => encodeExecuteConsoleCommand(bad), 'invalid', 'ExecuteConsoleCommand bad');
    assertLoginError(() => encodeCommPlayerPayload(bad), 'invalid', 'CommPlayer bad');
    assertLoginError(() => encodeCommandTimerPayload(bad), 'invalid', 'CommandTimer bad');
  }
  assert.equal(parseHudControllerMessage(sym, new Uint8Array(0)), undefined);

  // Offset Uint8Array view & lone surrogate round-trip behavior.
  const nb = encodeClientNotificationBoxMessage({
    sequenceId: 7, player: '99', contents: 'a\u{1F680}b', useNotificationIcon: true,
    iconStyle: 1, timeout: 5.5, channel: 0, sound: 'ui',
  });
  const parsedNb = parseClientNotificationBoxMessage(makeOffsetView(nb, 9, 5));
  assert.equal(parsedNb.contents, 'a\u{1F680}b');
  assert.equal(parsedNb.player, '99');
});

test('environment-messages: null input, fast BigInt string rejection, f32 overflow, offset views', () => {
  assertLoginError(() => encodeServerWeatherMessage(null), 'invalid', 'weather null');
  assertLoginError(() => encodeServerWeatherMessage(sym), 'invalid', 'weather sym');
  assertLoginError(() => encodeServerTimeMessage(sym), 'invalid', 'time sym');
  assertLoginError(() => encodeServerNowEpochTime(sym), 'invalid', 'epoch sym');

  const t0 = performance.now();
  assertLoginError(() => encodeServerTimeMessage(hugeDigits), 'invalid', 'time hugeDigits');
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 250, `expected fast rejection (<250ms), took ${elapsed.toFixed(1)}ms`);

  const zeroTime = encodeServerTimeMessage(hugeNegZeros);
  assert.equal(parseServerTimeMessage(makeOffsetView(zeroTime)).timeSeconds, '0');

  assertLoginError(
    () => encodeServerWeatherMessage({ index: 0, windVelocity: { x: f32Overflow, y: 0, z: 0 } }),
    'invalid',
    'weather f32 overflow',
  );

  const weatherPkt = encodeServerWeatherMessage({ index: 2, windVelocity: { x: 1, y: -2, z: 3.5 } });
  assert.deepEqual(parseServerWeatherMessage(makeOffsetView(weatherPkt, 3, 11)), {
    type: 'ServerWeatherMessage',
    index: 2,
    windVelocity: { x: 1, y: -2, z: 3.5 },
  });
  const epochPkt = encodeServerNowEpochTime(123456);
  assert.deepEqual(parseServerNowEpochTime(makeOffsetView(epochPkt, 1, 4)), {
    type: 'ServerNowEpochTime',
    epoch: 123456,
  });
  assert.equal(parseEnvironmentMessage(makeOffsetView(epochPkt, 6, 2)).epoch, 123456);
});

test('swg-archive-codecs: null options, fast BigInt string rejection, cap validation, offset views, UTF-8/surrogates', () => {
  // Null options do not throw TypeError.
  const w = new ArchiveWriter();
  writeUnicodeString(w, 'ok', null);
  assert.equal(readUnicodeString(new ArchiveReader(w.toUint8Array()), null), 'ok');
  assert.equal(decodeUnicodeString(encodeUnicodeString('ok', null), null), 'ok');

  const qBytes = encodeQuaternion({ x: 0, y: 0, z: 0, w: 1 });
  assert.deepEqual(readQuaternion(new ArchiveReader(qBytes), null), { x: 0, y: 0, z: 0, w: 1 });
  assert.deepEqual(decodeQuaternion(makeOffsetView(qBytes), null), { x: 0, y: 0, z: 0, w: 1 });

  const tBytes = encodeTransform({ rotation: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 1, y: 2, z: 3 } });
  assert.equal(decodeTransform(makeOffsetView(tBytes), null).position.z, 3);

  const baBytes = encodeBitArray({ bytes: new Uint8Array([0x55]), numBits: 8 });
  assert.equal(readBitArray(new ArchiveReader(baBytes), null).numBytes, 1);
  assert.equal(decodeBitArray(makeOffsetView(baBytes), null).numBits, 8);

  const arrBytes = encodeAutoArray((wr, v) => wr.u8(v), [1, 2, 3]);
  assert.deepEqual(decodeAutoArray(makeOffsetView(arrBytes), (r) => r.u8(), null), [1, 2, 3]);

  const baseBytes = encodeAutoDeltaVectorBaseline((wr, v) => wr.u8(v), [4, 5]);
  assert.deepEqual(decodeAutoDeltaVectorBaseline(makeOffsetView(baseBytes), (r) => r.u8(), null).items, [4, 5]);

  const deltaBytes = encodeAutoDeltaVectorDelta((wr, v) => wr.u8(v), [{ cmd: AUTO_DELTA_VECTOR_CMD.CLEAR }]);
  assert.equal(decodeAutoDeltaVectorDelta(makeOffsetView(deltaBytes), (r) => r.u8(), null).commands.length, 1);

  // Fast BigInt string rejection.
  const t0 = performance.now();
  assertLoginError(() => encodeNetworkId(hugeDigits), 'invalid', 'networkId hugeDigits');
  assertLoginError(() => new ArchiveWriter().i64(hugeDigits), 'invalid', 'ArchiveWriter.i64 hugeDigits');
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 250, `expected fast rejection (<250ms), took ${elapsed.toFixed(1)}ms`);
  assert.equal(decodeNetworkId(encodeNetworkId(hugeNegZeros)), '0');

  // Non-integer / NaN / Infinity / Symbol / negative cap options reject with LoginError('invalid').
  for (const badCap of [NaN, Infinity, -Infinity, -1, 1.5, sym, nullProto, '10']) {
    assertLoginError(() => decodeBitArray(baBytes, { maxBytes: badCap }), 'invalid', 'bitArray maxBytes');
    assertLoginError(() => decodeAutoArray(arrBytes, (r) => r.u8(), { maxCount: badCap }), 'invalid', 'autoArray maxCount');
    assertLoginError(() => decodeAutoArray(arrBytes, (r) => r.u8(), { minItemBytes: badCap }), 'invalid', 'autoArray minItemBytes');
    assertLoginError(() => decodeAutoDeltaVectorBaseline(baseBytes, (r) => r.u8(), { maxCount: badCap }), 'invalid', 'baseline maxCount');
    assertLoginError(() => decodeAutoDeltaVectorDelta(deltaBytes, (r) => r.u8(), { maxCount: badCap }), 'invalid', 'delta maxCount');
  }

  // Float32 overflow & UTF-8 / surrogate invariants preserved.
  assertLoginError(() => encodeVector({ x: f32Overflow, y: 0, z: 0 }), 'invalid', 'vector f32 overflow');
  const badUtf8 = new Uint8Array([2, 0, 0xc0, 0xaf]);
  assert.equal(decodeArchiveString(makeOffsetView(badUtf8)), '\uFFFD\uFFFD');
  const roundUtf8 = 'SWG \u{1F680} test';
  assert.equal(decodeArchiveString(makeOffsetView(encodeArchiveString(roundUtf8))), roundUtf8);
  assertLoginError(() => encodeUnicodeString('\uDC00\uD800', { strictSurrogates: true }), 'invalid', 'swapped surrogate encode');
  assertLoginError(() => decodeUnicodeString(encodeUnicodeString('\uD800'), { strictSurrogates: true }), 'protocol', 'lone surrogate decode');
});
