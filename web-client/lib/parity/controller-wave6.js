// SWG ObjControllerMessage Wave 6 domain payload codecs (24 verified CM_* codes).
// Disjoint from Waves 1-5 (controller-messages, controller-wave2/3/4/5).
// Covers cell transfer (Quaternion+Vector Transform), script attach/detach,
// attributes, mental states, locomotion, combat flags/hitpoints, spawn queue,
// hyperspace orientation, intersect ignore lists, group space-launch invite,
// loot box, and saga rating window. Every enum comes from GameControllerMessage.def;
// every field layout comes from its C++ MessageQueue* / Archive::put/get source.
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
} from './_bytes.js';

export const CONTROLLER_WAVE6_CODES = Object.freeze({
  CM_transferObjectToCell: 301,
  CM_attachScript: 313,
  CM_detachScript: 314,
  CM_setAttribute: 329,
  CM_setMaxAttribute: 330,
  CM_setMentalState: 331,
  CM_setMentalStateToward: 332,
  CM_setCover: 333,
  CM_setMaxMentalState: 335,
  CM_setLocomotion: 337,
  CM_setAutoAttack: 338,
  CM_setMaxHitPoints: 340,
  CM_setInvulnerable: 342,
  CM_setCombatAttitude: 343,
  CM_addPlayerToSpawnQueue: 344,
  CM_removePlayerFromSpawnQueue: 345,
  CM_aboutToHyperspace: 1022,
  CM_addIgnoreIntersect: 1042,
  CM_removeIgnoreIntersect: 1043,
  CM_hyperspaceOrientShipToPointAndLockPlayerInput: 1069,
  CM_inviteOtherGroupMembersToLaunchIntoSpace: 1079,
  CM_showLootBox: 1212,
  CM_openRatingWindow: 1245,
  CM_ratingFinished: 1246,
});

export const CONTROLLER_WAVE6_NAMES_BY_CODE = Object.freeze(
  Object.fromEntries(Object.entries(CONTROLLER_WAVE6_CODES).map(([k, v]) => [v, k])),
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

function encodeVector(vec) {
  const { x, y, z } = requireObject(vec);
  return concatBytes([f32(x), f32(y), f32(z)]);
}

function encodeQuaternion(q) {
  const { x, y, z, w } = requireObject(q);
  return concatBytes([f32(x), f32(y), f32(z), f32(w)]);
}

function checkArray(value, max = MAX_ARRAY) {
  if (!Array.isArray(value) || value.length > max) throw new LoginError('invalid');
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) throw new LoginError('invalid');
  }
  return value;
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

function readQuaternion(r) {
  return { x: r.float(), y: r.float(), z: r.float(), w: r.float() };
}

// Shared helpers for registered wire shapes.
const decodeNetworkId = (input, code, type) =>
  withReader(input, r => ({ code, type, id: r.id() }));
const encodeNetworkId = msg => i64(requireObject(msg).id);

const decodeInt = (input, code, type) =>
  withReader(input, r => ({ code, type, value: r.int() }));
const encodeInt = msg => i32(requireObject(msg).value);

const decodeBool = (input, code, type) =>
  withReader(input, r => ({ code, type, value: readBool(r) }));
const encodeBool = msg => boolByte(requireObject(msg).value);

const decodeString = (input, code, type) =>
  withReader(input, r => ({ code, type, text: r.text() }));
const encodeString = msg => encodeText(requireObject(msg).text);

const decodeAttributePair = (input, code, type) =>
  withReader(input, r => ({ code, type, attribute: r.int(), value: r.int() }));
const encodeAttributePair = msg => {
  const { attribute, value } = requireObject(msg);
  return concatBytes([i32(attribute), i32(value)]);
};

const decodeMentalStatePair = (input, code, type) =>
  withReader(input, r => ({ code, type, mentalState: r.int(), value: r.float() }));
const encodeMentalStatePair = msg => {
  const { mentalState, value } = requireObject(msg);
  return concatBytes([i32(mentalState), f32(value)]);
};

const decodeStringVectorPair = (input, code, type) =>
  withReader(input, r => ({ code, type, sceneName: r.text(), position: readVector(r) }));
const encodeStringVectorPair = msg => {
  const { sceneName, position } = requireObject(msg);
  return concatBytes([encodeText(sceneName), encodeVector(position)]);
};

// 1. CM_transferObjectToCell (301) — MessageQueueNetworkIdAndTransform.cpp:24,45-66
//    TransformArchive.h:44-55 & QuaternionArchive.h:39-44 (quat x,y,z,w then vec x,y,z)
export const parseTransferObjectToCell = input => withReader(input, r => ({
  code: 301,
  type: 'CM_transferObjectToCell',
  cellId: r.id(),
  rotation: readQuaternion(r),
  position: readVector(r),
}));

export const encodeTransferObjectToCell = msg => {
  const { cellId, rotation, position } = requireObject(msg);
  return concatBytes([i64(cellId), encodeQuaternion(rotation), encodeVector(position)]);
};

// 2-3. Script attach/detach — MessageQueueString.cpp:24-25
export const parseAttachScript = input => decodeString(input, 313, 'CM_attachScript');
export const encodeAttachScript = encodeString;

export const parseDetachScript = input => decodeString(input, 314, 'CM_detachScript');
export const encodeDetachScript = encodeString;

// 4-5. Attributes — SetupSwgSharedNetworkMessages.cpp:48-54,603-604, Attributes.def:23-24
export const parseSetAttribute = input => decodeAttributePair(input, 329, 'CM_setAttribute');
export const encodeSetAttribute = encodeAttributePair;

export const parseSetMaxAttribute = input => decodeAttributePair(input, 330, 'CM_setMaxAttribute');
export const encodeSetMaxAttribute = encodeAttributePair;

// 6-7,9. Mental states — SetupSwgSharedNetworkMessages.cpp:65-87,605-607, MentalStates.def:29-30
export const parseSetMentalState = input => decodeMentalStatePair(input, 331, 'CM_setMentalState');
export const encodeSetMentalState = encodeMentalStatePair;

export const parseSetMentalStateToward = input => withReader(input, r => ({
  code: 332,
  type: 'CM_setMentalStateToward',
  targetId: r.id(),
  mentalState: r.int(),
  value: r.float(),
}));

export const encodeSetMentalStateToward = msg => {
  const { targetId, mentalState, value } = requireObject(msg);
  return concatBytes([i64(targetId), i32(mentalState), f32(value)]);
};

export const parseSetMaxMentalState = input => decodeMentalStatePair(input, 335, 'CM_setMaxMentalState');
export const encodeSetMaxMentalState = encodeMentalStatePair;

// 8. CM_setCover (333) — SetupSwgSharedNetworkMessages.cpp:608
export const parseSetCover = input => decodeInt(input, 333, 'CM_setCover');
export const encodeSetCover = encodeInt;

// 10. CM_setLocomotion (337) — SetupSwgSharedNetworkMessages.cpp:185-190,615, Locomotions.def:40
export const parseSetLocomotion = input => withReader(input, r => ({
  code: 337,
  type: 'CM_setLocomotion',
  locomotion: readInt8(r),
}));

export const encodeSetLocomotion = msg => i8(requireObject(msg).locomotion);

// 11. CM_setAutoAttack (338) — SetupSwgSharedNetworkMessages.cpp:611
export const parseSetAutoAttack = input => decodeBool(input, 338, 'CM_setAutoAttack');
export const encodeSetAutoAttack = encodeBool;

// 12. CM_setMaxHitPoints (340) — SetupSwgSharedNetworkMessages.cpp:609
export const parseSetMaxHitPoints = input => decodeInt(input, 340, 'CM_setMaxHitPoints');
export const encodeSetMaxHitPoints = encodeInt;

// 13. CM_setInvulnerable (342) — SetupSwgSharedNetworkMessages.cpp:612
export const parseSetInvulnerable = input => decodeBool(input, 342, 'CM_setInvulnerable');
export const encodeSetInvulnerable = encodeBool;

// 14. CM_setCombatAttitude (343) — SetupSwgSharedNetworkMessages.cpp:610
export const parseSetCombatAttitude = input => decodeInt(input, 343, 'CM_setCombatAttitude');
export const encodeSetCombatAttitude = encodeInt;

// 15-16. Spawn queue — SetupSwgSharedNetworkMessages.cpp:201-207,616-617
export const parseAddPlayerToSpawnQueue = input => withReader(input, r => ({
  code: 344,
  type: 'CM_addPlayerToSpawnQueue',
  playerId: r.id(),
  spawnTime: r.u32(),
}));

export const encodeAddPlayerToSpawnQueue = msg => {
  const { playerId, spawnTime } = requireObject(msg);
  return concatBytes([i64(playerId), u32(spawnTime)]);
};

export const parseRemovePlayerFromSpawnQueue = input =>
  decodeNetworkId(input, 345, 'CM_removePlayerFromSpawnQueue');
export const encodeRemovePlayerFromSpawnQueue = encodeNetworkId;

// 17. CM_aboutToHyperspace (1022) — SetupSwgSharedNetworkMessages.cpp:250-256,633
export const parseAboutToHyperspace = input =>
  decodeStringVectorPair(input, 1022, 'CM_aboutToHyperspace');
export const encodeAboutToHyperspace = encodeStringVectorPair;

// 18-19. Ignore intersect — SetupSwgSharedNetworkMessages.cpp:636-637
export const parseAddIgnoreIntersect = input => decodeNetworkId(input, 1042, 'CM_addIgnoreIntersect');
export const encodeAddIgnoreIntersect = encodeNetworkId;

export const parseRemoveIgnoreIntersect = input => decodeNetworkId(input, 1043, 'CM_removeIgnoreIntersect');
export const encodeRemoveIgnoreIntersect = encodeNetworkId;

// 20. CM_hyperspaceOrientShipToPointAndLockPlayerInput (1069) — SetupSwgSharedNetworkMessages.cpp:250-256,640
export const parseHyperspaceOrientAndLock = input =>
  decodeStringVectorPair(input, 1069, 'CM_hyperspaceOrientShipToPointAndLockPlayerInput');
export const encodeHyperspaceOrientAndLock = encodeStringVectorPair;

// 21. CM_inviteOtherGroupMembersToLaunchIntoSpace (1079) — SetupSwgSharedNetworkMessages.cpp:643
export const parseInviteGroupToLaunchSpace = input =>
  decodeNetworkId(input, 1079, 'CM_inviteOtherGroupMembersToLaunchIntoSpace');
export const encodeInviteGroupToLaunchSpace = encodeNetworkId;

// 22. CM_showLootBox (1212) — SetupSwgSharedNetworkMessages.cpp:468-475,655, Archive.h:155-166
export const parseShowLootBox = input => withReader(input, r => {
  const count = readCount(r, true);
  if (count > Math.floor(remaining(r) / 8)) throw new LoginError('protocol');
  const items = Array.from({ length: count }, () => r.id());
  return { code: 1212, type: 'CM_showLootBox', items };
});

export const encodeShowLootBox = msg => {
  const { items } = requireObject(msg);
  const list = checkArray(items);
  return concatBytes([i32(list.length), ...Array.from(list, i64)]);
};

// 23-24. Rating window — SetupSharedNetworkMessages.cpp:248-254,267-272,418-419
export const parseOpenRatingWindow = input => withReader(input, r => ({
  code: 1245,
  type: 'CM_openRatingWindow',
  title: r.text(),
  description: r.text(),
}));

export const encodeOpenRatingWindow = msg => {
  const { title, description } = requireObject(msg);
  return concatBytes([encodeText(title), encodeText(description)]);
};

export const parseRatingFinished = input => decodeInt(input, 1246, 'CM_ratingFinished');
export const encodeRatingFinished = encodeInt;

const PARSERS_BY_CODE = new Map([
  [301, parseTransferObjectToCell],
  [313, parseAttachScript],
  [314, parseDetachScript],
  [329, parseSetAttribute],
  [330, parseSetMaxAttribute],
  [331, parseSetMentalState],
  [332, parseSetMentalStateToward],
  [333, parseSetCover],
  [335, parseSetMaxMentalState],
  [337, parseSetLocomotion],
  [338, parseSetAutoAttack],
  [340, parseSetMaxHitPoints],
  [342, parseSetInvulnerable],
  [343, parseSetCombatAttitude],
  [344, parseAddPlayerToSpawnQueue],
  [345, parseRemovePlayerFromSpawnQueue],
  [1022, parseAboutToHyperspace],
  [1042, parseAddIgnoreIntersect],
  [1043, parseRemoveIgnoreIntersect],
  [1069, parseHyperspaceOrientAndLock],
  [1079, parseInviteGroupToLaunchSpace],
  [1212, parseShowLootBox],
  [1245, parseOpenRatingWindow],
  [1246, parseRatingFinished],
]);

// Dispatch a controller payload by numeric CM_* code. Returns null for unknown codes;
// accepts either a standalone Buffer/Uint8Array (strict full-consume) or a Reader.
export function parseControllerWave6Payload(code, readerOrBuf) {
  const parser = PARSERS_BY_CODE.get(code);
  if (!parser) return null;
  return parser(readerOrBuf);
}
