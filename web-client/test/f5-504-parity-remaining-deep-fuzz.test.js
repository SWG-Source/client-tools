import test from 'node:test';
import assert from 'node:assert/strict';

import { LoginError, opcode } from '../lib/login.js';
import * as ctrl1 from '../lib/parity/controller-messages.js';
import * as ctrl2 from '../lib/parity/controller-wave2.js';
import * as ctrl3 from '../lib/parity/controller-wave3.js';
import * as ctrl7 from '../lib/parity/controller-wave7.js';
import * as combat from '../lib/parity/combat-messages.js';
import * as baselinesExt from '../lib/parity/object-baselines-ext.js';
import * as clientReq from '../lib/parity/client-request-messages.js';
import * as mailMisc from '../lib/parity/mail-misc-messages.js';
import * as loginCentral from '../lib/parity/login-central-messages.js';
import * as craftingBuff from '../lib/parity/crafting-buff-messages.js';

const BAD_OBJECTS = [null, undefined, 0, 1, NaN, 'str', true, [], Symbol('x'), () => {}];
const BAD_IDS = [
  true,
  false,
  '',
  '   ',
  '0x10',
  '9'.repeat(100000),
  '-' + '9'.repeat(100000),
  [],
  [1],
  { valueOf: () => 1 },
  Symbol('id'),
  NaN,
  Infinity,
  -Infinity,
  1.5,
  null,
  undefined,
  '9223372036854775808',
  '-9223372036854775809',
];

function assertLoginError(fn, expectedCode, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === expectedCode,
    `Expected LoginError('${expectedCode}') for ${label}`,
  );
}

function offsetSlice(buf, offset = 7, padAfter = 5) {
  const backing = new Uint8Array(offset + buf.length + padAfter);
  backing.fill(0xa5);
  backing.set(buf, offset);
  const view = backing.subarray(offset, offset + buf.length);
  assert.equal(Buffer.isBuffer(view), false);
  assert.equal(view.byteOffset, offset);
  return view;
}

function makeFakeViews(buf) {
  return [
    { buffer: buf.buffer, byteOffset: buf.byteOffset, byteLength: buf.byteLength, length: buf.length },
    new DataView(buf.buffer, buf.byteOffset, buf.byteLength),
    new Uint16Array(8),
    new Int32Array(4),
    new ArrayBuffer(16),
    'bytes',
    null,
    undefined,
    42,
    [],
  ];
}

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

function assertProtoClean() {
  for (const key of ['polluted', 'effectName', 'pwned', 'isAdmin']) {
    assert.equal(Object.hasOwn(Object.prototype, key), false);
  }
}

test('F5-504 controller-messages: non-object encode, BigInt DoS, f32 overflow, rawPayload, offset views', () => {
  const encoders = Object.entries(ctrl1).filter(([k, v]) => k.startsWith('encode') && typeof v === 'function');
  assert.ok(encoders.length >= 25);
  for (const [name, fn] of encoders) {
    if (name === 'encodeControllerPayload') {
      for (const bad of BAD_OBJECTS) {
        assertLoginError(() => fn(ctrl1.CM_CODES.CM_teleportAck, bad), 'invalidMessage', `${name}(${String(bad)})`);
      }
      continue;
    }
    for (const bad of BAD_OBJECTS) {
      assertLoginError(() => fn(bad), 'invalidMessage', `${name}(${String(bad)})`);
    }
  }

  for (const badId of BAD_IDS) {
    assertLoginError(() => ctrl1.encodeTeleportAck({ sequenceId: badId }), 'invalidMessage', 'seq');
    assertLoginError(() => ctrl1.encodeBuffBuilderStart({ bufferId: badId, recipientId: '1' }), 'invalidMessage', `id=${String(badId)}`);
  }

  // Float32 overflow must not silently encode Infinity.
  for (const badF32 of [1e300, -1e300, NaN, Infinity, -Infinity]) {
    assertLoginError(() => ctrl1.encodeCommandQueueRemove({ sequenceId: 1, waitTime: badF32, status: 0, statusDetail: 0 }), 'invalidMessage', `f32=${badF32}`);
    assertLoginError(() => ctrl1.encodeObjControllerMessage({ code: ctrl1.CM_CODES.CM_teleportAck, target: '1', value: badF32, payload: { sequenceId: 1 } }), 'invalidMessage', `envelope f32=${badF32}`);
  }

  // Nested array element and times/spamMessage/stringId guards.
  assertLoginError(() => ctrl1.encodeObjectMenuRequest({ targetId: '1', requestorId: '2', entries: [null], sequence: 0 }), 'invalidMessage', 'menu entry null');
  assertLoginError(() => ctrl1.encodeBuffBuilderChange({ bufferId: '1', recipientId: '2', startingTime: 0, bufferRequiredCredits: 0, accepted: false, origin: 0, components: [null] }), 'invalidMessage', 'buff component null');
  assertLoginError(() => ctrl1.encodeCommandTimer({ sequenceId: 1, commandNameCrc: 2, times: null }), 'invalidMessage', 'times null');
  assertLoginError(() => ctrl1.encodeCommandTimer({ sequenceId: 1, commandNameCrc: 2, times: [] }), 'invalidMessage', 'times array');
  assertLoginError(() => ctrl1.encodeCommandTimer({ sequenceId: 1, commandNameCrc: 2, flags: 1, times: { warmup: null } }), 'invalidMessage', 'warmup null');
  assertLoginError(() => ctrl1.encodeCombatSpam({ attacker: '1', attackerPosition: { x: 0, y: 0, z: 0 }, defender: '2', defenderPosition: { x: 0, y: 0, z: 0 }, spamMessage: ['x'] }), 'invalidMessage', 'spamMessage array');
  assertLoginError(() => ctrl1.encodeShowFlyText({ emitterId: '1', outputTextId: 42, outputTextOOB: '', scale: 1, r: 0, g: 0, b: 0, flags: 0 }), 'invalidMessage', 'stringId primitive');
  assertLoginError(() => ctrl1.encodeShowFlyText({ emitterId: '1', outputTextId: [], outputTextOOB: '', scale: 1, r: 0, g: 0, b: 0, flags: 0 }), 'invalidMessage', 'stringId array');

  // rawPayload must be Uint8Array (offset subarray ok; fakes rejected).
  const rawAck = ctrl1.encodeTeleportAck({ sequenceId: 42 });
  for (const fake of ['abc', [1, 2, 3], { buffer: rawAck.buffer, byteLength: rawAck.length }, new DataView(rawAck.buffer)]) {
    assertLoginError(() => ctrl1.encodeObjControllerMessage({ code: ctrl1.CM_CODES.CM_teleportAck, target: '7', rawPayload: fake }), 'invalidMessage', 'rawPayload fake');
  }
  const pkt = ctrl1.encodeObjControllerMessage({ code: ctrl1.CM_CODES.CM_teleportAck, target: '7', rawPayload: offsetSlice(rawAck) });
  const parsed = ctrl1.parseObjControllerMessage(offsetSlice(pkt));
  assert.equal(parsed.payload.sequenceId, 42);
  for (const fake of makeFakeViews(pkt)) {
    assertLoginError(() => ctrl1.parseObjControllerMessage(fake), 'protocol', 'ctrl1 fake view');
  }
});

test('F5-504 client-request-messages: non-object encode, BigInt DoS, offset views', () => {
  const encoders = Object.entries(clientReq).filter(([k, v]) => k.startsWith('encode') && typeof v === 'function');
  assert.equal(encoders.length, 15);
  for (const [name, fn] of encoders) {
    for (const bad of BAD_OBJECTS) {
      assertLoginError(() => fn(bad), 'invalid', `${name}(${String(bad)})`);
    }
  }
  for (const badId of BAD_IDS) {
    assertLoginError(() => clientReq.encodeAcceptAuctionMessage({ itemId: badId }), 'invalid', `encId(${String(badId)})`);
  }
  const pkt = clientReq.encodeAcceptAuctionMessage({ itemId: '12345' });
  const parsed = clientReq.parseClientRequestMessage(offsetSlice(pkt));
  assert.equal(parsed.itemId, '12345');
  for (const fake of makeFakeViews(pkt)) {
    assertLoginError(() => clientReq.parseClientRequestMessage(fake), 'protocol', 'clientReq fake view');
  }
});

test('F5-504 mail-misc-messages: non-object encode, BigInt coercion/DoS, avatar array, offset views', () => {
  const encoders = Object.entries(mailMisc).filter(([k, v]) => k.startsWith('encode') && typeof v === 'function');
  assert.equal(encoders.length, 8);
  for (const [name, fn] of encoders) {
    for (const bad of BAD_OBJECTS) {
      assertLoginError(() => fn(bad), 'invalid', `${name}(${String(bad)})`);
    }
  }
  for (const badId of BAD_IDS) {
    assertLoginError(() => mailMisc.encodeVoiceChatRequestPersonalChannel({ owner: badId, createIt: false }), 'invalid', `writeNetworkId(${String(badId)})`);
  }
  assertLoginError(() => mailMisc.encodeChatInstantMessageToCharacter({ sequence: 1, characterName: [], message: 'hi' }), 'invalid', 'avatar array');
  const pkt = mailMisc.encodeVoiceChatRequestPersonalChannel({ owner: '9876543210', createIt: true });
  const parsed = mailMisc.parseMailMiscMessage(offsetSlice(pkt));
  assert.equal(parsed.owner, '9876543210');
  assert.equal(parsed.createIt, true);
  for (const fake of makeFakeViews(pkt)) {
    assertLoginError(() => mailMisc.parseMailMiscMessage(fake), 'protocol', 'mailMisc fake view');
  }
});

test('F5-504 login-central-messages: non-object encode, BigInt DoS, stringId array, offset views', () => {
  const encoders = Object.entries(loginCentral)
    .filter(([k, v]) => k.startsWith('encode') && k !== 'encodeRefreshCharacterList' && typeof v === 'function');
  assert.equal(encoders.length, 15);
  for (const [name, fn] of encoders) {
    for (const bad of BAD_OBJECTS) {
      assertLoginError(() => fn(bad), 'invalid', `${name}(${String(bad)})`);
    }
  }
  for (const badId of BAD_IDS) {
    assertLoginError(() => loginCentral.encodeSelectCharacter({ id: badId }), 'invalid', `parseInt64Value(${String(badId)})`);
  }
  assertLoginError(() => loginCentral.encodeClientCreateCharacterFailed({ name: 'a', errorMessage: [] }), 'invalid', 'stringId array');
  const token = offsetSlice(Buffer.from([1, 2, 3, 4]));
  const pkt = loginCentral.encodeClientIdMsg({ gameBitsToClear: 0, token, version: 'v1' });
  const parsed = loginCentral.parseLoginCentralMessage(offsetSlice(pkt));
  assert.deepEqual([...parsed.token], [1, 2, 3, 4]);
  assertLoginError(() => loginCentral.encodeClientIdMsg({ gameBitsToClear: 0, token: { buffer: token.buffer, byteLength: 4 }, version: 'v1' }), 'invalid', 'token fake');
  for (const fake of makeFakeViews(pkt)) {
    assertLoginError(() => loginCentral.parseLoginCentralMessage(fake), 'protocol', 'loginCentral fake view');
  }
});

test('F5-504 combat-messages: tracker constructor cap, malformed nested clone, non-string keys, __proto__ skip', () => {
  for (const bad of [null, 42, 'x', []]) {
    assert.throws(() => new combat.CombatEffectTracker(bad), RangeError);
  }
  assert.throws(() => new combat.CombatEffectTracker({ maxEffects: 10_000_000 }), RangeError);
  assert.throws(() => new combat.CombatEffectTracker({ maxProjectiles: Number.MAX_SAFE_INTEGER }), RangeError);

  const tracker = new combat.CombatEffectTracker({ maxEffects: 4, maxProjectiles: 4, maxSlowDowns: 4 });
  // Malformed nested transform and non-object vectors must not throw.
  tracker.apply({ type: 'PlayClientEffectObjectTransformMessage', objectId: '1', label: 't', transform: { rotation: null, position: null } });
  assert.equal(tracker.getObjectEffect('1', 't').transform, null);
  tracker.apply({ type: 'CreateClientProjectileMessage', startLocation: 42, endLocation: 'bad', expiration: 5 });
  assert.equal(tracker.getActiveProjectiles()[0].startLocation, null);
  assert.equal(tracker.getActiveProjectiles()[0].endLocation, null);

  // Non-string label / musicName / cutSceneName and non-primitive objectId are ignored safely.
  tracker.apply({ type: 'PlayClientEffectObjectMessage', objectId: {}, label: 'fx' });
  tracker.apply({ type: 'PlayClientEffectObjectMessage', objectId: '1', label: Symbol('lbl') });
  tracker.apply({ type: 'PlayClientEffectLocMessage', label: { bad: true } });
  assert.equal(tracker.apply({ type: 'StopClientEffectObjectByLabelMessage', objectId: Symbol('o'), label: 'fx' }).stopped, false);
  tracker.apply({ type: 'PlayMusicMessage', musicName: { bad: 1 } });
  assert.equal(tracker.getActiveMusic(), null);
  tracker.apply({ type: 'PlayCutSceneMessage', cutSceneName: Symbol('cs') });
  assert.equal(tracker.getActiveCutscene(), null);

  // Own __proto__ key from JSON.parse must be stripped and never pollute Object.prototype.
  const hostile = JSON.parse('{"type":"PlayClientEventObjectMessage","__proto__":{"polluted":true},"eventName":"e","objectId":"1"}');
  tracker.apply(hostile);
  assert.equal(Object.hasOwn(tracker.getSnapshot().lastEvent, '__proto__'), false);
  assertProtoClean();
});

test('F5-504 crafting-buff-messages: non-object encode, BigInt DoS, avatar array, offset views', () => {
  const encoders = Object.entries(craftingBuff).filter(([k, v]) => k.startsWith('encode') && typeof v === 'function');
  assert.equal(encoders.length, 16);
  for (const [name, fn] of encoders) {
    for (const bad of BAD_OBJECTS) {
      assertLoginError(() => fn(bad), 'invalidMessage', `${name}(${String(bad)})`);
    }
  }
  for (const badId of BAD_IDS) {
    assertLoginError(() => craftingBuff.encodeAddMapLocationResponseMessage({ locationId: badId }), 'invalidMessage', `networkId(${String(badId)})`);
  }
  assertLoginError(() => craftingBuff.encodeChatAddFriend({ characterName: [], sequence: 1 }), 'invalidMessage', 'avatar array');
  const pkt = craftingBuff.encodeAddMapLocationResponseMessage({ locationId: '4242' });
  const parsed = craftingBuff.parseCraftingBuffMessage(offsetSlice(pkt));
  assert.equal(parsed.locationId, '4242');
  for (const fake of makeFakeViews(pkt)) {
    assertLoginError(() => craftingBuff.parseCraftingBuffMessage(fake), 'protocol', 'craftingBuff fake view');
  }
});

test('F5-504 object-baselines-ext: proto-tag safety, delta count fast-fail, offset views', () => {
  function makeEnvelope(msgName, wireTag, packageId, payload) {
    const hdr = Buffer.alloc(6 + 8 + 4 + 1 + 4);
    hdr.writeUInt16LE(5, 0);
    hdr.writeUInt32LE(opcode(msgName), 2);
    hdr.writeBigInt64LE(1n, 6);
    hdr.write(wireTag, 14, 4, 'ascii');
    hdr.writeUInt8(packageId, 18);
    hdr.writeUInt32LE(payload.length, 19);
    return Buffer.concat([hdr, payload]);
  }

  // Huge delta count (65535) in tiny payload fails fast with LoginError('protocol').
  const tinyDelta = Buffer.alloc(2);
  tinyDelta.writeUInt16LE(65535, 0);
  const badDeltaPkt = makeEnvelope('DeltasMessage', 'OIUB', 3, tinyDelta);
  assertLoginError(() => baselinesExt.parseExtDeltasMessage(badDeltaPkt), 'protocol', 'delta count 65535');

  // Unknown tag / prototype-ish 4-byte tag returns supported=false cleanly.
  const unknown = baselinesExt.parseExtObjectMessage(offsetSlice(makeEnvelope('BaselinesMessage', 'ZZZZ', 3, Buffer.alloc(0))));
  assert.equal(unknown.supported, false);
  assert.equal(unknown.fields, null);
  assert.equal(unknown.tagName, null);

  for (const fake of makeFakeViews(badDeltaPkt)) {
    assertLoginError(() => baselinesExt.parseExtObjectMessage(fake), 'protocol', 'baselinesExt fake view');
  }
  assertProtoClean();
});

test('F5-504 controller-wave2/3/7: non-object encode, nested nulls, f32 overflow, reject DataView/TypedArray', () => {
  for (const [label, mod, errCode] of [
    ['wave2', ctrl2, 'invalid'],
    ['wave3', ctrl3, 'invalid'],
  ]) {
    const encoders = Object.entries(mod).filter(([k, v]) => k.startsWith('encode') && typeof v === 'function');
    for (const [name, fn] of encoders) {
      for (const bad of BAD_OBJECTS) {
        assertLoginError(() => fn(bad), errCode, `${label}.${name}(${String(bad)})`);
      }
    }
  }
  // Wave 7 non-empty encoders (skip packNothing and re-exported wave4 encodeIncubatorCancel).
  const wave7Empty = new Set([
    'encodeNpcConversationSelect', 'encodeDisconnect', 'encodeEmergencyDismountForRider',
    'encodeDetachRiderForMount', 'encodeObjectMenuDirty', 'encodeAttributesDirty',
    'encodePlayerTransitioningOut', 'encodePlayerTransitioningIn', 'encodeLockPlayerShipInput',
    'encodeUnlockPlayerShipInput', 'encodeRemoveSlowDownEffect', 'encodeJump',
    'encodeIncubatorCancel',
  ]);
  for (const [name, fn] of Object.entries(ctrl7).filter(([k, v]) => k.startsWith('encode') && typeof v === 'function')) {
    if (wave7Empty.has(name)) continue;
    for (const bad of BAD_OBJECTS) {
      assertLoginError(() => fn(bad), 'invalid', `wave7.${name}(${String(bad)})`);
    }
  }

  // Nested null elements.
  assertLoginError(() => ctrl2.encodeMissionListResponse({ sequenceId: 0, bountyTerminal: false, entries: [null] }), 'invalid', 'w2 mission entry');
  assertLoginError(() => ctrl2.encodeDraftSchematics({ toolId: '1', stationId: '2', schematics: [null] }), 'invalid', 'w2 schematic');
  assertLoginError(() => ctrl2.encodeCraftExperiment({ sequenceId: 0, experiments: [null], coreLevel: 1 }), 'invalid', 'w2 experiment');
  assertLoginError(() => ctrl2.encodeImageDesignChange({
    designerId: '1', recipientId: '2', terminalId: '3', newHairSet: false,
    newHairAsset: '', hairCustomizationData: '', designType: 0, startingTime: 0,
    designerRequiredCredits: 0, recipientPaidCredits: 0, accepted: false, origin: 0,
    bodySkillMod: 0, faceSkillMod: 0, markingsSkillMod: 0, hairSkillMod: 0,
    morphChanges: [null], indexChanges: [], holoEmote: '',
  }), 'invalid', 'w2 morph null');
  assertLoginError(() => ctrl3.encodeHarvesterResourceData({ harvesterId: '1', resources: [null] }), 'invalid', 'w3 resource');
  assertLoginError(() => ctrl3.encodeCraftIngredients({ ingredients: [null] }), 'invalid', 'w3 ingredient');
  assertLoginError(() => ctrl3.encodeCraftCustomization({ name: 'a', appearance: 0, itemCount: 1, customizations: [null] }), 'invalid', 'w3 customization');
  assertLoginError(() => ctrl7.encodeStartingLocations({ locations: [{ location: null, available: true }] }), 'invalid', 'w7 location null');
  assertLoginError(() => ctrl7.encodeServerAsteroidDebugData({ spheres: [null] }), 'invalid', 'w7 sphere null');
  assertLoginError(() => ctrl7.encodeCharacterMatchRetrieved({ matchingCharacterData: [null], matchingCharacterBiography: [], matchingCharacterGroup: [], hasMoreMatches: false }), 'invalid', 'w7 char data null');

  // Float32 overflow in wave2 & wave3.
  const z = { x: 0, y: 0, z: 0 };
  assertLoginError(() => ctrl2.encodeShipHit({ up_w: z, hitLocation_o: z, hitType: 0, integrity: 1e300, previousIntegrity: 0 }), 'invalid', 'w2 f32 overflow');
  assertLoginError(() => ctrl3.encodeUpdateShipOnCollision({ deltaToMove: z, newVelocity: z, clampedStrengthOfImpact: -1e300 }), 'invalid', 'w3 f32 overflow');

  // DataView & non-Uint8Array TypedArrays must be rejected; offset Uint8Array accepted.
  const w2Pkt = ctrl2.encodeCraftRequestSession({ stationId: '1', sequenceId: 2 });
  const w3Pkt = ctrl3.encodeHarvesterActivate({ id: '9' });
  const w7Pkt = ctrl7.encodeGetTokenForObject({ id: '11' });
  assert.equal(ctrl2.parseCraftRequestSession(offsetSlice(w2Pkt)).stationId, '1');
  assert.equal(ctrl3.parseHarvesterActivate(offsetSlice(w3Pkt)).id, '9');
  assert.equal(ctrl7.parseGetTokenForObject(offsetSlice(w7Pkt)).id, '11');
  for (const fake of makeFakeViews(w2Pkt)) {
    assertLoginError(() => ctrl2.parseCraftRequestSession(fake), 'protocol', 'w2 fake view');
    assertLoginError(() => ctrl3.parseHarvesterActivate(fake), 'protocol', 'w3 fake view');
    assertLoginError(() => ctrl7.parseGetTokenForObject(fake), 'protocol', 'w7 fake view');
  }
});

test('F5-504 deterministic mutation fuzzing across all 10 dispatchers never leaks non-LoginError', () => {
  const rng = makeRng(0x504f0055);
  const dispatchers = [
    (b) => ctrl1.parseObjControllerMessage(b),
    (b) => clientReq.parseClientRequestMessage(b),
    (b) => mailMisc.parseMailMiscMessage(b),
    (b) => loginCentral.parseLoginCentralMessage(b),
    (b) => combat.parseCombatMessage(b),
    (b) => craftingBuff.parseCraftingBuffMessage(b),
    (b) => baselinesExt.parseExtObjectMessage(b),
    (b) => ctrl2.parseControllerWave2Payload(258, b),
    (b) => ctrl3.parseControllerWave3Payload(259, b),
    (b) => ctrl7.parseControllerWave7Payload(487, b),
  ];

  for (let i = 0; i < 1500; i += 1) {
    const len = rng() % 96;
    const buf = Buffer.alloc(len);
    for (let j = 0; j < len; j += 1) buf[j] = rng() & 0xff;
    const fn = dispatchers[rng() % dispatchers.length];
    try {
      fn(i % 2 === 0 ? offsetSlice(buf) : buf);
    } catch (err) {
      assert.ok(err instanceof LoginError, `Non-LoginError leaked: ${err?.constructor?.name}: ${err?.message}`);
    }
  }
  assertProtoClean();
});
