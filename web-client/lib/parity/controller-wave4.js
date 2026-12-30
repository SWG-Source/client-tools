// SWG ObjControllerMessage Wave 4 domain payload codecs (22 verified CM_* codes).
// Disjoint from Wave 1 (controller-messages.js), Wave 2 (controller-wave2.js),
// and Wave 3 (controller-wave3.js). Covers combat action/damage, opponent info,
// missions, crafting results, incubator, ship damage/lightning/env hits,
// space launch invite, slowdown effect, effects/mining open, and static loot.
// Every enum value comes from GameControllerMessage.def; every field layout comes
// from its C++ MessageQueue* / Archive::put/get source.
import { Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encF32LE,
  encI8,
  encI32LE,
  encI64LE,
  encU8,
  encU16LE,
  encU32LE,
  readI8,
  writeUtf8,
  writeUtf16LE,
} from './_bytes.js';

export const CONTROLLER_WAVE4_CODES = Object.freeze({
  CM_combatAction: 204,
  CM_combatDamage: 205,
  CM_opponentInfo: 227,
  CM_missionRemoveRequest: 251,
  CM_missionRemoveResponse: 252,
  CM_missionCreateResponse: 256,
  CM_nextStageReady: 269,
  CM_experimentResult: 275,
  CM_nextCraftingStageResult: 446,
  CM_modData: 553,
  CM_cancelMod: 554,
  CM_setCurrentQuest: 579,
  CM_incubatorCommit: 606,
  CM_shipDamageMessage: 1013,
  CM_lightningHitShip: 1016,
  CM_environmentHitShip: 1017,
  CM_uiPlayEffect: 1025,
  CM_groupMemberInvitationToLaunchIntoSpaceResponse: 1081,
  CM_slowDownEffect: 1093,
  CM_shipStopFiring: 1200,
  CM_spaceMiningSaleOpen: 1204,
  CM_staticLootItemData: 1211,
});

export const CONTROLLER_WAVE4_NAMES_BY_CODE = Object.freeze(
  Object.fromEntries(Object.entries(CONTROLLER_WAVE4_CODES).map(([k, v]) => [v, k])),
);

const MAX_ARRAY = 1024;
const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;
const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;
const UINT32_MAX = 0xffffffff;

function asBuffer(input) {
  try {
    return asBytes(input);
  } catch {
    throw new LoginError('protocol');
  }
}

function requireObject(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    throw new LoginError('invalid');
  }
  return msg;
}

const remaining = r => r.packet.length - r.pos;

function withReader(readerOrBuf, fn) {
  if (readerOrBuf instanceof Reader) return fn(readerOrBuf);
  const buf = asBuffer(readerOrBuf);
  const r = new Reader(buf);
  const value = fn(r);
  if (r.pos !== buf.length) throw new LoginError('protocol');
  return value;
}

const u8 = v => {
  if (!Number.isInteger(v) || v < 0 || v > 255) throw new LoginError('invalid');
  return encU8(v);
};

const i8 = v => {
  if (!Number.isInteger(v) || v < -128 || v > 127) throw new LoginError('invalid');
  return encI8(v);
};

const u16 = v => {
  if (!Number.isInteger(v) || v < 0 || v > 0xffff) throw new LoginError('invalid');
  return encU16LE(v);
};

const u32 = v => {
  if (!Number.isInteger(v) || v < 0 || v > UINT32_MAX) throw new LoginError('invalid');
  return encU32LE(v);
};

const i32 = v => {
  if (!Number.isInteger(v) || v < INT32_MIN || v > INT32_MAX) throw new LoginError('invalid');
  return encI32LE(v);
};

const f32 = v => {
  if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isFinite(Math.fround(v))) {
    throw new LoginError('invalid');
  }
  return encF32LE(v);
};

const boolByte = v => {
  if (typeof v !== 'boolean') throw new LoginError('invalid');
  return encU8(v ? 1 : 0);
};

function parseNetworkId(value) {
  let n;
  if (typeof value === 'bigint') {
    n = value;
  } else if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new LoginError('invalid');
    n = BigInt(value);
  } else if (typeof value === 'string') {
    if (!/^(?:0|-?[1-9]\d{0,18})$/.test(value)) throw new LoginError('invalid');
    n = BigInt(value);
  } else {
    throw new LoginError('invalid');
  }
  if (n < INT64_MIN || n > INT64_MAX) throw new LoginError('invalid');
  return n;
}

const i64 = value => encI64LE(parseNetworkId(value));

function encodeText(value) {
  if (typeof value !== 'string' || !value.isWellFormed()) throw new LoginError('invalid');
  const body = writeUtf8(value);
  if (body.length < 65535) return concatBytes([u16(body.length), body]);
  return concatBytes([u16(65535), u32(body.length), body]);
}

function encodeWide(value) {
  if (typeof value !== 'string' || !value.isWellFormed()) throw new LoginError('invalid');
  return concatBytes([u32(value.length), writeUtf16LE(value)]);
}

function encodeVector(vec) {
  const { x, y, z } = requireObject(vec);
  return concatBytes([f32(x), f32(y), f32(z)]);
}

function checkArray(value, max = MAX_ARRAY) {
  if (!Array.isArray(value) || value.length > max) throw new LoginError('invalid');
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) throw new LoginError('invalid');
  }
  return value;
}

function readWide(r) {
  const s = r.wide();
  if (!s.isWellFormed()) throw new LoginError('protocol');
  return s;
}

function readBool(r) {
  const v = r.byte();
  if (v > 1) throw new LoginError('protocol');
  return v === 1;
}

function readInt8(r) {
  return readI8(r.take(1), 0);
}

function readCount(r, signed = false) {
  const count = signed ? r.int() : r.u32();
  if (count < 0 || count > MAX_ARRAY) throw new LoginError('protocol');
  return count;
}

function readVector(r) {
  return { x: r.float(), y: r.float(), z: r.float() };
}

// Shared helpers for registered generic wire shapes.
const decodeMissionGenericResponse = (input, code, type) =>
  withReader(input, r => ({ code, type, missionObjectId: r.id(), success: readBool(r), sequenceId: r.byte() }));
const encodeMissionGenericResponse = msg => {
  const { missionObjectId, success, sequenceId } = requireObject(msg);
  return concatBytes([i64(missionObjectId), boolByte(success), u8(sequenceId)]);
};

const decodeGenericIntResponse = (input, code, type) =>
  withReader(input, r => ({ code, type, requestId: r.int(), response: r.int(), sequenceId: r.byte() }));
const encodeGenericIntResponse = msg => {
  const { requestId, response, sequenceId } = requireObject(msg);
  return concatBytes([i32(requestId), i32(response), u8(sequenceId)]);
};

const decodeUint32 = (input, code, type) =>
  withReader(input, r => ({ code, type, value: r.u32() }));
const encodeUint32 = msg => u32(requireObject(msg).value);

const decodeNetworkIdString = (input, code, type) =>
  withReader(input, r => ({ code, type, id: r.id(), text: r.text() }));
const encodeNetworkIdString = msg => {
  const { id, text } = requireObject(msg);
  return concatBytes([i64(id), encodeText(text)]);
};

// ---------------------------------------------------------------------------
// 1. CM_combatAction (204) — MessageQueueCombatAction.cpp:414-520, Postures.def:50
// ---------------------------------------------------------------------------
export const parseCombatAction = input => withReader(input, r => {
  const actionId = r.u32();
  const attackerId = r.id();
  const weaponId = r.id();
  const endPosture = readInt8(r);
  const trailBits = r.byte();
  const clientEffectId = r.byte();
  const actionNameCrc = r.int();
  const useLocation = readBool(r);
  const targetLocation = useLocation ? readVector(r) : null;
  const targetCell = useLocation ? r.id() : null;
  const count = r.u16();
  if (count > MAX_ARRAY || count > Math.floor(remaining(r) / 14)) throw new LoginError('protocol');
  const defenders = Array.from({ length: count }, () => ({
    id: r.id(),
    endPosture: readInt8(r),
    defense: r.byte(),
    clientEffectId: r.byte(),
    hitLocation: r.byte(),
    damageAmount: r.u16(),
  }));
  return {
    code: 204,
    type: 'CM_combatAction',
    actionId,
    attacker: {
      id: attackerId,
      weapon: weaponId,
      endPosture,
      trailBits,
      clientEffectId,
      actionNameCrc,
      useLocation,
      targetLocation,
      targetCell,
    },
    defenders,
  };
});

export const encodeCombatAction = msg => {
  const { actionId, attacker, defenders } = requireObject(msg);
  requireObject(attacker);
  const list = checkArray(defenders);
  const parts = [
    u32(actionId),
    i64(attacker.id),
    i64(attacker.weapon),
    i8(attacker.endPosture),
    u8(attacker.trailBits),
    u8(attacker.clientEffectId),
    i32(attacker.actionNameCrc),
    boolByte(attacker.useLocation),
  ];
  if (attacker.useLocation) {
    parts.push(encodeVector(attacker.targetLocation), i64(attacker.targetCell));
  }
  parts.push(u16(list.length));
  for (let i = 0; i < list.length; i += 1) {
    const d = requireObject(list[i]);
    parts.push(i64(d.id), i8(d.endPosture), u8(d.defense), u8(d.clientEffectId), u8(d.hitLocation), u16(d.damageAmount));
  }
  return concatBytes(parts);
};

// ---------------------------------------------------------------------------
// 2. CM_combatDamage (205) — MessageQueueCombatDamage.cpp:59-111, Attributes.def:23-24
// ---------------------------------------------------------------------------
export const parseCombatDamage = input => withReader(input, r => {
  const actionId = r.u16();
  const defenderId = r.id();
  const count = r.u16();
  if (count > MAX_ARRAY || count > Math.floor(remaining(r) / 8)) throw new LoginError('protocol');
  const attributes = Array.from({ length: count }, () => ({
    attribute: r.int(),
    value: r.int(),
  }));
  return { code: 205, type: 'CM_combatDamage', actionId, defenderId, attributes };
});

export const encodeCombatDamage = msg => {
  const { actionId, defenderId, attributes } = requireObject(msg);
  const list = checkArray(attributes);
  const parts = [u16(actionId), i64(defenderId), u16(list.length)];
  for (let i = 0; i < list.length; i += 1) {
    const a = requireObject(list[i]);
    parts.push(i32(a.attribute), i32(a.value));
  }
  return concatBytes(parts);
};

// ---------------------------------------------------------------------------
// 3. CM_opponentInfo (227) — MessageQueueOpponentInfo.cpp:32-66
// ---------------------------------------------------------------------------
export const parseOpponentInfo = input => withReader(input, r => ({
  code: 227,
  type: 'CM_opponentInfo',
  opponentId: r.id(),
  health: r.u16(),
  action: r.u16(),
  mind: r.u16(),
}));

export const encodeOpponentInfo = msg => {
  const { opponentId, health, action, mind } = requireObject(msg);
  return concatBytes([i64(opponentId), u16(health), u16(action), u16(mind)]);
};

// ---------------------------------------------------------------------------
// 4. CM_missionRemoveRequest (251) — MessageQueueMissionGenericRequest.cpp:25
// ---------------------------------------------------------------------------
export const parseMissionRemoveRequest = input => withReader(input, r => ({
  code: 251,
  type: 'CM_missionRemoveRequest',
  missionObjectId: r.id(),
  terminalId: r.id(),
  sequenceId: r.byte(),
}));

export const encodeMissionRemoveRequest = msg => {
  const { missionObjectId, terminalId, sequenceId } = requireObject(msg);
  return concatBytes([i64(missionObjectId), i64(terminalId), u8(sequenceId)]);
};

// ---------------------------------------------------------------------------
// 5. CM_missionRemoveResponse (252) — MessageQueueMissionGenericResponse.cpp:25
// ---------------------------------------------------------------------------
export const parseMissionRemoveResponse = input =>
  decodeMissionGenericResponse(input, 252, 'CM_missionRemoveResponse');
export const encodeMissionRemoveResponse = encodeMissionGenericResponse;

// ---------------------------------------------------------------------------
// 6. CM_missionCreateResponse (256) — MessageQueueMissionGenericResponse.cpp:26
// ---------------------------------------------------------------------------
export const parseMissionCreateResponse = input =>
  decodeMissionGenericResponse(input, 256, 'CM_missionCreateResponse');
export const encodeMissionCreateResponse = encodeMissionGenericResponse;

// ---------------------------------------------------------------------------
// 7. CM_nextStageReady (269) — MessageQueueGenericResponse.cpp:24
// ---------------------------------------------------------------------------
export const parseNextStageReady = input => withReader(input, r => ({
  code: 269,
  type: 'CM_nextStageReady',
  requestId: r.int(),
  success: readBool(r),
  sequenceId: r.byte(),
}));

export const encodeNextStageReady = msg => {
  const { requestId, success, sequenceId } = requireObject(msg);
  return concatBytes([i32(requestId), boolByte(success), u8(sequenceId)]);
};

// ---------------------------------------------------------------------------
// 8. CM_experimentResult (275) — MessageQueueGenericIntResponse.cpp:25
// ---------------------------------------------------------------------------
export const parseExperimentResult = input =>
  decodeGenericIntResponse(input, 275, 'CM_experimentResult');
export const encodeExperimentResult = encodeGenericIntResponse;

// ---------------------------------------------------------------------------
// 9. CM_nextCraftingStageResult (446) — MessageQueueGenericIntResponse.cpp:24
// ---------------------------------------------------------------------------
export const parseNextCraftingStageResult = input =>
  decodeGenericIntResponse(input, 446, 'CM_nextCraftingStageResult');
export const encodeNextCraftingStageResult = encodeGenericIntResponse;

// ---------------------------------------------------------------------------
// 10. CM_modData (553) — SetupSharedNetworkMessages.cpp:120-132,383
// ---------------------------------------------------------------------------
export const parseModData = input => withReader(input, r => ({
  code: 553,
  type: 'CM_modData',
  modCrc: r.u32(),
  value: r.float(),
}));

export const encodeModData = msg => {
  const { modCrc, value } = requireObject(msg);
  return concatBytes([u32(modCrc), f32(value)]);
};

// ---------------------------------------------------------------------------
// 11. CM_cancelMod (554) — SetupSharedNetworkMessages.cpp:384
// ---------------------------------------------------------------------------
export const parseCancelMod = input => decodeUint32(input, 554, 'CM_cancelMod');
export const encodeCancelMod = encodeUint32;

// ---------------------------------------------------------------------------
// 12. CM_setCurrentQuest (579) — SetupSharedNetworkMessages.cpp:407
// ---------------------------------------------------------------------------
export const parseSetCurrentQuest = input => decodeUint32(input, 579, 'CM_setCurrentQuest');
export const encodeSetCurrentQuest = encodeUint32;

// ---------------------------------------------------------------------------
// 13. CM_incubatorCommit (606) — IncubatorCommitMessage.cpp:250-348
// ---------------------------------------------------------------------------
export const parseIncubatorCommit = input => withReader(input, r => ({
  code: 606,
  type: 'CM_incubatorCommit',
  committed: readBool(r),
  terminalId: r.id(),
  slot1Id: r.id(),
  slot2Id: r.id(),
  slot3Id: r.id(),
  slot4Id: r.id(),
  initialPointsSurvival: r.int(),
  initialPointsBeastialResilience: r.int(),
  initialPointsCunning: r.int(),
  initialPointsIntelligence: r.int(),
  initialPointsAggression: r.int(),
  initialPointsHuntersInstinct: r.int(),
  totalPointsSurvival: r.int(),
  totalPointsBeastialResilience: r.int(),
  totalPointsCunning: r.int(),
  totalPointsIntelligence: r.int(),
  totalPointsAggression: r.int(),
  totalPointsHuntersInstinct: r.int(),
  temperatureGauge: r.int(),
  nutrientGauge: r.int(),
  newCreatureColorIndex: r.int(),
}));

export const encodeIncubatorCommit = msg => {
  const m = requireObject(msg);
  return concatBytes([
    boolByte(m.committed),
    i64(m.terminalId),
    i64(m.slot1Id),
    i64(m.slot2Id),
    i64(m.slot3Id),
    i64(m.slot4Id),
    i32(m.initialPointsSurvival),
    i32(m.initialPointsBeastialResilience),
    i32(m.initialPointsCunning),
    i32(m.initialPointsIntelligence),
    i32(m.initialPointsAggression),
    i32(m.initialPointsHuntersInstinct),
    i32(m.totalPointsSurvival),
    i32(m.totalPointsBeastialResilience),
    i32(m.totalPointsCunning),
    i32(m.totalPointsIntelligence),
    i32(m.totalPointsAggression),
    i32(m.totalPointsHuntersInstinct),
    i32(m.temperatureGauge),
    i32(m.nutrientGauge),
    i32(m.newCreatureColorIndex),
  ]);
};

// ---------------------------------------------------------------------------
// 14. CM_shipDamageMessage (1013) — SetupSharedNetworkMessages.cpp:394
//     & ShipDamageMessage.cpp:92-107 (m_isLocal is NOT serialized on wire)
// ---------------------------------------------------------------------------
export const parseShipDamageMessage = input => withReader(input, r => ({
  code: 1013,
  type: 'CM_shipDamageMessage',
  attackerNetworkId: r.id(),
  attackerPosition: readVector(r),
  damageTotal: r.float(),
}));

export const encodeShipDamageMessage = msg => {
  const { attackerNetworkId, attackerPosition, damageTotal } = requireObject(msg);
  return concatBytes([i64(attackerNetworkId), encodeVector(attackerPosition), f32(damageTotal)]);
};

// ---------------------------------------------------------------------------
// 15. CM_lightningHitShip (1016) — SetupSharedNetworkMessages.cpp:396
//     & NebulaLightningHitData.cpp:33-47
// ---------------------------------------------------------------------------
export const parseLightningHitShip = input => withReader(input, r => ({
  code: 1016,
  type: 'CM_lightningHitShip',
  lightningId: r.u16(),
  side: readInt8(r),
  damage: r.float(),
}));

export const encodeLightningHitShip = msg => {
  const { lightningId, side, damage } = requireObject(msg);
  return concatBytes([u16(lightningId), i8(side), f32(damage)]);
};

// ---------------------------------------------------------------------------
// 16. CM_environmentHitShip (1017) — SetupSharedNetworkMessages.cpp:398
//     & EnvironmentalHitData.cpp:33-47
// ---------------------------------------------------------------------------
export const parseEnvironmentHitShip = input => withReader(input, r => ({
  code: 1017,
  type: 'CM_environmentHitShip',
  nebulaId: r.int(),
  side: readInt8(r),
  damage: r.float(),
}));

export const encodeEnvironmentHitShip = msg => {
  const { nebulaId, side, damage } = requireObject(msg);
  return concatBytes([i32(nebulaId), i8(side), f32(damage)]);
};

// ---------------------------------------------------------------------------
// 17. CM_uiPlayEffect (1025) — SetupSharedNetworkMessages.cpp:202-216,400
// ---------------------------------------------------------------------------
export const parseUiPlayEffect = input => decodeNetworkIdString(input, 1025, 'CM_uiPlayEffect');
export const encodeUiPlayEffect = encodeNetworkIdString;

// ---------------------------------------------------------------------------
// 18. CM_groupMemberInvitationToLaunchIntoSpaceResponse (1081)
//     SetupSwgSharedNetworkMessages.cpp:424-431,645
// ---------------------------------------------------------------------------
export const parseGroupLaunchInviteResponse = input => withReader(input, r => ({
  code: 1081,
  type: 'CM_groupMemberInvitationToLaunchIntoSpaceResponse',
  memberId: r.id(),
  accepted: readBool(r),
}));

export const encodeGroupLaunchInviteResponse = msg => {
  const { memberId, accepted } = requireObject(msg);
  return concatBytes([i64(memberId), boolByte(accepted)]);
};

// ---------------------------------------------------------------------------
// 19. CM_slowDownEffect (1093) — MessageQueueSlowDownEffect.cpp:50-80
// ---------------------------------------------------------------------------
export const parseSlowDownEffect = input => withReader(input, r => ({
  code: 1093,
  type: 'CM_slowDownEffect',
  targetId: r.id(),
  coneLength: r.float(),
  coneAngle: r.float(),
  slopeAngle: r.float(),
  expireTime: r.u32(),
}));

export const encodeSlowDownEffect = msg => {
  const { targetId, coneLength, coneAngle, slopeAngle, expireTime } = requireObject(msg);
  return concatBytes([i64(targetId), f32(coneLength), f32(coneAngle), f32(slopeAngle), u32(expireTime)]);
};

// ---------------------------------------------------------------------------
// 20. CM_shipStopFiring (1200) — SetupSharedNetworkMessages.cpp:237-254,404
// ---------------------------------------------------------------------------
export const parseShipStopFiring = input => withReader(input, r => ({
  code: 1200,
  type: 'CM_shipStopFiring',
  weaponIndex: r.int(),
}));

export const encodeShipStopFiring = msg => i32(requireObject(msg).weaponIndex);

// ---------------------------------------------------------------------------
// 21. CM_spaceMiningSaleOpen (1204) — SetupSharedNetworkMessages.cpp:406
// ---------------------------------------------------------------------------
export const parseSpaceMiningSaleOpen = input => decodeNetworkIdString(input, 1204, 'CM_spaceMiningSaleOpen');
export const encodeSpaceMiningSaleOpen = encodeNetworkIdString;

// ---------------------------------------------------------------------------
// 22. CM_staticLootItemData (1211) — SetupSwgSharedNetworkMessages.cpp:301-307,654
//     Archive::get(std::vector<Unicode::String>) uses signed int32 count (Archive.h:155-166)
// ---------------------------------------------------------------------------
export const parseStaticLootItemData = input => withReader(input, r => {
  const count = readCount(r, true);
  if (count > Math.floor(remaining(r) / 4)) throw new LoginError('protocol');
  const items = Array.from({ length: count }, () => readWide(r));
  return { code: 1211, type: 'CM_staticLootItemData', items };
});

export const encodeStaticLootItemData = msg => {
  const { items } = requireObject(msg);
  const list = checkArray(items);
  return concatBytes([i32(list.length), ...Array.from(list, encodeWide)]);
};

const PARSERS_BY_CODE = new Map([
  [204, parseCombatAction],
  [205, parseCombatDamage],
  [227, parseOpponentInfo],
  [251, parseMissionRemoveRequest],
  [252, parseMissionRemoveResponse],
  [256, parseMissionCreateResponse],
  [269, parseNextStageReady],
  [275, parseExperimentResult],
  [446, parseNextCraftingStageResult],
  [553, parseModData],
  [554, parseCancelMod],
  [579, parseSetCurrentQuest],
  [606, parseIncubatorCommit],
  [1013, parseShipDamageMessage],
  [1016, parseLightningHitShip],
  [1017, parseEnvironmentHitShip],
  [1025, parseUiPlayEffect],
  [1081, parseGroupLaunchInviteResponse],
  [1093, parseSlowDownEffect],
  [1200, parseShipStopFiring],
  [1204, parseSpaceMiningSaleOpen],
  [1211, parseStaticLootItemData],
]);

// Dispatch a controller payload by numeric CM_* code. Returns null for unknown codes;
// accepts either a standalone Buffer/Uint8Array (strict full-consume) or a Reader.
export function parseControllerWave4Payload(code, readerOrBuf) {
  const parser = PARSERS_BY_CODE.get(code);
  if (!parser) return null;
  return parser(readerOrBuf);
}
