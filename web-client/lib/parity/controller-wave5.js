// SWG ObjControllerMessage Wave 5 domain payload codecs (24 verified CM_* codes).
// Disjoint from Waves 1-4 (controller-messages, controller-wave2/3/4).
// Covers harvester listening, animation, crafting session lifecycle, waypoints,
// targeting, music flourish, biography, incubator start, space terminals,
// droid command programming, group space-launch & lottery, skills/professions,
// and customization window. Every enum comes from GameControllerMessage.def;
// every field layout comes from its C++ MessageQueue* / Archive::put/get source.
import { Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encI32LE,
  encI64LE,
  encU8,
  encU16LE,
  encU32LE,
  writeUtf8,
  writeUtf16LE,
} from './_bytes.js';

export const CONTROLLER_WAVE5_CODES = Object.freeze({
  CM_clientResourceHarvesterListen: 231,
  CM_clientResourceHarvesterStopListening: 232,
  CM_clientResourceHarvesterGetResourceData: 233,
  CM_animationAction: 242,
  CM_cancelCraftingSession: 272,
  CM_restartCraftingSession: 273,
  CM_getWaypointForObject: 284,
  CM_clientLookAtTarget: 294,
  CM_musicFlourish: 358,
  CM_craftingSessionEnded: 450,
  CM_biographyRetrieved: 475,
  CM_incubatorStart: 605,
  CM_clientLookAtTargetComponent: 1018,
  CM_spaceTerminalRequest: 1052,
  CM_spaceTerminalResponse: 1053,
  CM_droidCommandProgramming: 1078,
  CM_askGroupMemberToLaunchIntoSpace: 1080,
  CM_relayGroupMemberInvitationToLaunchAnswer: 1082,
  CM_groupOpenLotteryWindowOnClient: 1085,
  CM_groupCloseLotteryWindowOnClient: 1086,
  CM_groupLotteryWindowHeartbeat: 1087,
  CM_setCurrentWorkingSkill: 1115,
  CM_setProfessionTemplate: 1116,
  CM_openCustomizationWindow: 1226,
});

export const CONTROLLER_WAVE5_NAMES_BY_CODE = Object.freeze(
  Object.fromEntries(Object.entries(CONTROLLER_WAVE5_CODES).map(([k, v]) => [v, k])),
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

function readCount(r, signed = false) {
  const count = signed ? r.int() : r.u32();
  if (count < 0 || count > MAX_ARRAY) throw new LoginError('protocol');
  return count;
}

// Shared helpers for registered wire shapes.
const decodeNetworkId = (input, code, type) =>
  withReader(input, r => ({ code, type, id: r.id() }));
const encodeNetworkId = msg => i64(requireObject(msg).id);

const decodeGenericSeq = (input, code, type) =>
  withReader(input, r => ({ code, type, sequenceId: r.byte() }));
const encodeGenericSeq = msg => u8(requireObject(msg).sequenceId);

const decodeInt = (input, code, type) =>
  withReader(input, r => ({ code, type, value: r.int() }));
const encodeInt = msg => i32(requireObject(msg).value);

const decodeBool = (input, code, type) =>
  withReader(input, r => ({ code, type, value: readBool(r) }));
const encodeBool = msg => boolByte(requireObject(msg).value);

const decodeString = (input, code, type) =>
  withReader(input, r => ({ code, type, text: r.text() }));
const encodeString = msg => encodeText(requireObject(msg).text);

// 1-3. Harvester NetworkId requests — MessageQueueNetworkId.cpp:29-31
export const parseHarvesterListen = input => decodeNetworkId(input, 231, 'CM_clientResourceHarvesterListen');
export const encodeHarvesterListen = encodeNetworkId;

export const parseHarvesterStopListening = input => decodeNetworkId(input, 232, 'CM_clientResourceHarvesterStopListening');
export const encodeHarvesterStopListening = encodeNetworkId;

export const parseHarvesterGetResourceData = input => decodeNetworkId(input, 233, 'CM_clientResourceHarvesterGetResourceData');
export const encodeHarvesterGetResourceData = encodeNetworkId;

// 4. CM_animationAction (242) — MessageQueueString.cpp:26
export const parseAnimationAction = input => decodeString(input, 242, 'CM_animationAction');
export const encodeAnimationAction = encodeString;

// 5-6. Crafting session generic sequence — MessageQueueGeneric.cpp:25-26
export const parseCancelCraftingSession = input => decodeGenericSeq(input, 272, 'CM_cancelCraftingSession');
export const encodeCancelCraftingSession = encodeGenericSeq;

export const parseRestartCraftingSession = input => decodeGenericSeq(input, 273, 'CM_restartCraftingSession');
export const encodeRestartCraftingSession = encodeGenericSeq;

// 7-8. Waypoint & LookAt — MessageQueueNetworkId.cpp:26,34
export const parseGetWaypointForObject = input => decodeNetworkId(input, 284, 'CM_getWaypointForObject');
export const encodeGetWaypointForObject = encodeNetworkId;

export const parseClientLookAtTarget = input => decodeNetworkId(input, 294, 'CM_clientLookAtTarget');
export const encodeClientLookAtTarget = encodeNetworkId;

// 9. CM_musicFlourish (358) — SetupSwgSharedNetworkMessages.cpp:619
export const parseMusicFlourish = input => decodeInt(input, 358, 'CM_musicFlourish');
export const encodeMusicFlourish = encodeInt;

// 10. CM_craftingSessionEnded (450) — SetupSwgSharedNetworkMessages.cpp:621
export const parseCraftingSessionEnded = input => decodeBool(input, 450, 'CM_craftingSessionEnded');
export const encodeCraftingSessionEnded = encodeBool;

// 11. CM_biographyRetrieved (475) — SetupSwgSharedNetworkMessages.cpp:284-290,622
export const parseBiographyRetrieved = input => withReader(input, r => ({
  code: 475,
  type: 'CM_biographyRetrieved',
  characterId: r.id(),
  biography: readWide(r),
}));

export const encodeBiographyRetrieved = msg => {
  const { characterId, biography } = requireObject(msg);
  return concatBytes([i64(characterId), encodeWide(biography)]);
};

// 12. CM_incubatorStart (605) — IncubatorStartMessage.cpp:21,61-120
export const parseIncubatorStart = input => withReader(input, r => ({
  code: 605,
  type: 'CM_incubatorStart',
  sessionNumber: r.int(),
  playerId: r.id(),
  terminalId: r.id(),
  powerGauge: r.int(),
  initialPointsSurvival: r.int(),
  initialPointsBeastialResilience: r.int(),
  initialPointsCunning: r.int(),
  initialPointsIntelligence: r.int(),
  initialPointsAggression: r.int(),
  initialPointsHuntersInstinct: r.int(),
  temperatureGauge: r.int(),
  nutrientGauge: r.int(),
  initialCreatureColorIndex: r.int(),
  creatureTemplateName: r.text(),
}));

export const encodeIncubatorStart = msg => {
  const m = requireObject(msg);
  return concatBytes([
    i32(m.sessionNumber),
    i64(m.playerId),
    i64(m.terminalId),
    i32(m.powerGauge),
    i32(m.initialPointsSurvival),
    i32(m.initialPointsBeastialResilience),
    i32(m.initialPointsCunning),
    i32(m.initialPointsIntelligence),
    i32(m.initialPointsAggression),
    i32(m.initialPointsHuntersInstinct),
    i32(m.temperatureGauge),
    i32(m.nutrientGauge),
    i32(m.initialCreatureColorIndex),
    encodeText(m.creatureTemplateName),
  ]);
};

// 13. CM_clientLookAtTargetComponent (1018) — SetupSwgSharedNetworkMessages.cpp:632
export const parseClientLookAtTargetComponent = input => decodeInt(input, 1018, 'CM_clientLookAtTargetComponent');
export const encodeClientLookAtTargetComponent = encodeInt;

// 14. CM_spaceTerminalRequest (1052) — SetupSwgSharedNetworkMessages.cpp:638
export const parseSpaceTerminalRequest = input => decodeNetworkId(input, 1052, 'CM_spaceTerminalRequest');
export const encodeSpaceTerminalRequest = encodeNetworkId;

// 15. CM_spaceTerminalResponse (1053) — SetupSwgSharedNetworkMessages.cpp:382-390,639
//     Typedef is std::vector<std::pair<NetworkId, std::string>> (NetworkId FIRST).
export const parseSpaceTerminalResponse = input => withReader(input, r => {
  const count = readCount(r, true);
  if (count > Math.floor(remaining(r) / 10)) throw new LoginError('protocol');
  const terminals = Array.from({ length: count }, () => ({
    id: r.id(),
    name: r.text(),
  }));
  return { code: 1053, type: 'CM_spaceTerminalResponse', terminals };
});

export const encodeSpaceTerminalResponse = msg => {
  const { terminals } = requireObject(msg);
  const list = checkArray(terminals);
  const parts = [i32(list.length)];
  for (let i = 0; i < list.length; i += 1) {
    const t = requireObject(list[i]);
    parts.push(i64(t.id), encodeText(t.name));
  }
  return concatBytes(parts);
};

// 16. CM_droidCommandProgramming (1078) — DroidCommandProgrammingMessage.cpp:19,49-124
export const parseDroidCommandProgramming = input => withReader(input, r => {
  const cmdCount = readCount(r, true);
  if (cmdCount > Math.floor(remaining(r) / 2)) throw new LoginError('protocol');
  const commands = Array.from({ length: cmdCount }, () => r.text());
  const addCount = readCount(r, true);
  if (addCount > Math.floor(remaining(r) / 8)) throw new LoginError('protocol');
  const chipsToAdd = Array.from({ length: addCount }, () => r.id());
  const removeCount = readCount(r, true);
  if (removeCount > Math.floor(remaining(r) / 8)) throw new LoginError('protocol');
  const chipsToRemove = Array.from({ length: removeCount }, () => r.id());
  const droidControlDevice = r.id();
  return {
    code: 1078,
    type: 'CM_droidCommandProgramming',
    commands,
    chipsToAdd,
    chipsToRemove,
    droidControlDevice,
  };
});

export const encodeDroidCommandProgramming = msg => {
  const m = requireObject(msg);
  const cmds = checkArray(m.commands);
  const add = checkArray(m.chipsToAdd);
  const rem = checkArray(m.chipsToRemove);
  return concatBytes([
    i32(cmds.length), ...Array.from(cmds, encodeText),
    i32(add.length), ...Array.from(add, i64),
    i32(rem.length), ...Array.from(rem, i64),
    i64(m.droidControlDevice),
  ]);
};

// 17-18. Group space launch — SetupSwgSharedNetworkMessages.cpp:644,646
export const parseAskGroupMemberToLaunchIntoSpace = input =>
  decodeNetworkId(input, 1080, 'CM_askGroupMemberToLaunchIntoSpace');
export const encodeAskGroupMemberToLaunchIntoSpace = encodeNetworkId;

export const parseRelayGroupLaunchAnswer = input => withReader(input, r => ({
  code: 1082,
  type: 'CM_relayGroupMemberInvitationToLaunchAnswer',
  memberId: r.id(),
  accepted: readBool(r),
}));

export const encodeRelayGroupLaunchAnswer = msg => {
  const { memberId, accepted } = requireObject(msg);
  return concatBytes([i64(memberId), boolByte(accepted)]);
};

// 19-21. Group lottery lifecycle — SetupSwgSharedNetworkMessages.cpp:647-649
export const parseGroupOpenLotteryWindow = input =>
  decodeNetworkId(input, 1085, 'CM_groupOpenLotteryWindowOnClient');
export const encodeGroupOpenLotteryWindow = encodeNetworkId;

export const parseGroupCloseLotteryWindow = input =>
  decodeNetworkId(input, 1086, 'CM_groupCloseLotteryWindowOnClient');
export const encodeGroupCloseLotteryWindow = encodeNetworkId;

export const parseGroupLotteryWindowHeartbeat = input =>
  decodeNetworkId(input, 1087, 'CM_groupLotteryWindowHeartbeat');
export const encodeGroupLotteryWindowHeartbeat = encodeNetworkId;

// 22. CM_setCurrentWorkingSkill (1115) — MessageQueueSelectCurrentWorkingSkill.cpp:20,37-55
export const parseSetCurrentWorkingSkill = input => decodeString(input, 1115, 'CM_setCurrentWorkingSkill');
export const encodeSetCurrentWorkingSkill = encodeString;

// 23. CM_setProfessionTemplate (1116) — MessageQueueSelectProfessionTemplate.cpp:20,37-55
export const parseSetProfessionTemplate = input => decodeString(input, 1116, 'CM_setProfessionTemplate');
export const encodeSetProfessionTemplate = encodeString;

// 24. CM_openCustomizationWindow (1226) — SetupSharedNetworkMessages.cpp:411
export const parseOpenCustomizationWindow = input => withReader(input, r => ({
  code: 1226,
  type: 'CM_openCustomizationWindow',
  targetId: r.id(),
  paletteName: r.text(),
}));

export const encodeOpenCustomizationWindow = msg => {
  const { targetId, paletteName } = requireObject(msg);
  return concatBytes([i64(targetId), encodeText(paletteName)]);
};

const PARSERS_BY_CODE = new Map([
  [231, parseHarvesterListen],
  [232, parseHarvesterStopListening],
  [233, parseHarvesterGetResourceData],
  [242, parseAnimationAction],
  [272, parseCancelCraftingSession],
  [273, parseRestartCraftingSession],
  [284, parseGetWaypointForObject],
  [294, parseClientLookAtTarget],
  [358, parseMusicFlourish],
  [450, parseCraftingSessionEnded],
  [475, parseBiographyRetrieved],
  [605, parseIncubatorStart],
  [1018, parseClientLookAtTargetComponent],
  [1052, parseSpaceTerminalRequest],
  [1053, parseSpaceTerminalResponse],
  [1078, parseDroidCommandProgramming],
  [1080, parseAskGroupMemberToLaunchIntoSpace],
  [1082, parseRelayGroupLaunchAnswer],
  [1085, parseGroupOpenLotteryWindow],
  [1086, parseGroupCloseLotteryWindow],
  [1087, parseGroupLotteryWindowHeartbeat],
  [1115, parseSetCurrentWorkingSkill],
  [1116, parseSetProfessionTemplate],
  [1226, parseOpenCustomizationWindow],
]);

// Dispatch a controller payload by numeric CM_* code. Returns null for unknown codes;
// accepts either a standalone Buffer/Uint8Array (strict full-consume) or a Reader.
export function parseControllerWave5Payload(code, readerOrBuf) {
  const parser = PARSERS_BY_CODE.get(code);
  if (!parser) return null;
  return parser(readerOrBuf);
}
