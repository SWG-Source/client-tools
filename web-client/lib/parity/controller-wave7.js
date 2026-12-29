// SWG ObjControllerMessage Wave 7 domain payload codecs (the 36 remaining registered CM_* handlers).
// Disjoint from Waves 1-6 (controller-messages, controller-wave2/3/4/5/6).
// Completes 100% coverage of registered handlers in SetupSharedNetworkMessages.cpp,
// SetupSwgSharedNetworkMessages.cpp, and MessageQueue*.cpp.
// Every enum value comes from GameControllerMessage.def; every field layout comes
// from its C++ Archive::put/get source.
import { Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encF32LE,
  encI16LE,
  encI32LE,
  encI64LE,
  encU8,
  encU16LE,
  encU32LE,
  readI16LE,
  writeUtf8,
  writeUtf16LE,
} from './_bytes.js';
import { parseImageDesignChange, encodeImageDesignChange } from './controller-wave2.js';
import { parseIncubatorCommit, encodeIncubatorCommit } from './controller-wave4.js';

export const CONTROLLER_WAVE7_CODES = Object.freeze({
  CM_npcConversationSelect: 225,
  CM_getTokenForObject: 276,
  CM_combatAimToClient: 295,
  CM_setMentalStateTowardClampBehavior: 334,
  CM_setMentalStateDecay: 336,
  CM_setOwnerId: 339,
  CM_forwardNpcConversationMessage: 357,
  CM_characterMatchRetrieved: 487,
  CM_startingLocations: 508,
  CM_startingLocationSelectionResult: 509,
  CM_disconnect: 517,
  CM_emergencyDismountForRider: 540,
  CM_detachRiderForMount: 541,
  CM_objectMenuDirty: 555,
  CM_attributesDirty: 556,
  CM_imageDesignerCancel: 569,
  CM_incubatorCancel: 607,
  CM_formDataForEdit: 1000,
  CM_serverAsteroidDebugData: 1014,
  CM_commPlayer: 1015,
  CM_playerTransitioningOut: 1023,
  CM_playerTransitioningIn: 1024,
  CM_lockPlayerShipInputOnClient: 1070,
  CM_unlockPlayerShipInputOnClient: 1071,
  CM_removeSlowDownEffect: 1094,
  CM_requestActivateQuest: 1207,
  CM_requestCompleteQuest: 1208,
  CM_forceActivateQuest: 1214,
  CM_jump: 1215,
  CM_clientIntendedTarget: 1221,
  CM_customizeFinished: 1225,
  CM_clientMinigameOpen: 1241,
  CM_clientMinigameClose: 1242,
  CM_clientMinigameResult: 1243,
  CM_abandonPlayerQuest: 1247,
  CM_openRecipe: 1248,
});

export const CONTROLLER_WAVE7_NAMES_BY_CODE = Object.freeze(
  Object.fromEntries(Object.entries(CONTROLLER_WAVE7_CODES).map(([k, v]) => [v, k])),
);

const MAX_ARRAY = 1024;
const MAX_BIT_BYTES = 1024;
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

const i16 = v => {
  if (!Number.isInteger(v) || v < -0x8000 || v > 0x7fff) throw new LoginError('invalid');
  return encI16LE(v);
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

function encodeStringId(sid) {
  if (!sid || typeof sid !== 'object') throw new LoginError('invalid');
  return concatBytes([encodeText(sid.table), u32(sid.index), encodeText(sid.name)]);
}

function encodeProseParticipant(p) {
  if (!p || typeof p !== 'object') throw new LoginError('invalid');
  return concatBytes([i64(p.id), encodeStringId(p.stringId), encodeWide(p.str)]);
}

function encodeProsePackage(pp) {
  if (!pp || typeof pp !== 'object') throw new LoginError('invalid');
  return concatBytes([
    encodeStringId(pp.stringId),
    encodeProseParticipant(pp.actor),
    encodeProseParticipant(pp.target),
    encodeProseParticipant(pp.other),
    i32(pp.digitInteger),
    f32(pp.digitFloat),
    boolByte(pp.complexGrammar),
  ]);
}

function encodeVector(vec) {
  if (!vec || typeof vec !== 'object') throw new LoginError('invalid');
  return concatBytes([f32(vec.x), f32(vec.y), f32(vec.z)]);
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

function readInt16(r) {
  return readI16LE(r.take(2), 0);
}

function readCount(r, signed = false) {
  const count = signed ? r.int() : r.u32();
  if (count < 0 || count > MAX_ARRAY) throw new LoginError('protocol');
  return count;
}

function readStringId(r) {
  return { table: r.text(), index: r.u32(), name: r.text() };
}

function readProseParticipant(r) {
  return { id: r.id(), stringId: readStringId(r), str: r.wide() };
}

function readProsePackage(r) {
  return {
    stringId: readStringId(r),
    actor: readProseParticipant(r),
    target: readProseParticipant(r),
    other: readProseParticipant(r),
    digitInteger: r.int(),
    digitFloat: r.float(),
    complexGrammar: readBool(r),
  };
}

function readVector(r) {
  return { x: r.float(), y: r.float(), z: r.float() };
}

// BitArray.cpp:344-392
function readBitArray(r) {
  const numInUseBytes = r.int();
  const numInUseBits = r.int();
  if (numInUseBytes < 0 || numInUseBytes > MAX_BIT_BYTES || numInUseBits < 0) {
    throw new LoginError('protocol');
  }
  // BitArray.cpp:353-357 clears mismatched zero byte/bit counts to empty.
  if (numInUseBits === 0 || numInUseBytes === 0) {
    return { numInUseBytes: 0, numInUseBits: 0, bytes: [] };
  }
  if (numInUseBytes < Math.ceil(numInUseBits / 8)) {
    throw new LoginError('protocol');
  }
  const bytes = Array.from(r.take(numInUseBytes));
  return { numInUseBytes, numInUseBits, bytes };
}

function encodeBitArray(ba) {
  if (!ba || typeof ba !== 'object') throw new LoginError('invalid');
  if (!Number.isInteger(ba.numInUseBytes) || ba.numInUseBytes < 0 || ba.numInUseBytes > MAX_BIT_BYTES ||
      !Number.isInteger(ba.numInUseBits) || ba.numInUseBits < 0) {
    throw new LoginError('invalid');
  }
  const bytes = checkArray(ba.bytes, MAX_BIT_BYTES);
  if (ba.numInUseBytes === 0 || ba.numInUseBits === 0) {
    if (ba.numInUseBytes !== 0 || ba.numInUseBits !== 0) throw new LoginError('invalid');
    return concatBytes([i32(0), i32(0)]);
  }
  if (ba.numInUseBytes < Math.ceil(ba.numInUseBits / 8)) throw new LoginError('invalid');
  if (bytes.length !== ba.numInUseBytes) throw new LoginError('invalid');
  return concatBytes([i32(ba.numInUseBytes), i32(ba.numInUseBits), new Uint8Array(bytes.map(b => {
    if (!Number.isInteger(b) || b < 0 || b > 255) throw new LoginError('invalid');
    return b;
  }))]);
}

// ValueDictionaryArchive.cpp:25-97 & ValueType*.cpp ms_type strings
function readValueDictionary(r) {
  const count = readCount(r, true);
  return Array.from({ length: count }, () => {
    const name = r.text();
    const type = r.text();
    let value;
    switch (type) {
      case 'bool': value = readBool(r); break;
      case 'float': value = r.float(); break;
      case 'object id': value = r.id(); break;
      case 'signed int': value = r.int(); break;
      case 'string': value = r.text(); break;
      default: throw new LoginError('protocol');
    }
    return { name, type, value };
  });
}

function encodeValueDictionary(entries) {
  const list = checkArray(entries);
  return concatBytes([
    i32(list.length),
    ...list.map(e => {
      if (!e || typeof e !== 'object') throw new LoginError('invalid');
      let valBuf;
      switch (e.type) {
        case 'bool': valBuf = boolByte(e.value); break;
        case 'float': valBuf = f32(e.value); break;
        case 'object id': valBuf = i64(e.value); break;
        case 'signed int': valBuf = i32(e.value); break;
        case 'string': valBuf = encodeText(e.value); break;
        default: throw new LoginError('invalid');
      }
      return concatBytes([encodeText(e.name), encodeText(e.type), valBuf]);
    }),
  ]);
}

// Shared helpers for registered wire shapes.
const decodeEmpty = (input, code, type) => withReader(input, () => ({ code, type }));
const encodeEmpty = () => new Uint8Array(0);

const decodeNetworkId = (input, code, type) =>
  withReader(input, r => ({ code, type, id: r.id() }));
const encodeNetworkId = msg => i64(requireObject(msg).id);

const decodeInt = (input, code, type) =>
  withReader(input, r => ({ code, type, value: r.int() }));
const encodeInt = msg => i32(requireObject(msg).value);

const decodeNetworkIdWide = (input, code, type) =>
  withReader(input, r => ({ code, type, id: r.id(), text: r.wide() }));
const encodeNetworkIdWide = msg => {
  const { id, text } = requireObject(msg);
  return concatBytes([i64(id), encodeWide(text)]);
};

const decodeValueDictionary = (input, code, type) =>
  withReader(input, r => ({ code, type, entries: readValueDictionary(r) }));
const encodeMinigame = msg => encodeValueDictionary(requireObject(msg).entries);

// Empty (packNothing) messages — 12 total
export const parseNpcConversationSelect = input => decodeEmpty(input, 225, 'CM_npcConversationSelect');
export const encodeNpcConversationSelect = encodeEmpty;
export const parseDisconnect = input => decodeEmpty(input, 517, 'CM_disconnect');
export const encodeDisconnect = encodeEmpty;
export const parseEmergencyDismountForRider = input => decodeEmpty(input, 540, 'CM_emergencyDismountForRider');
export const encodeEmergencyDismountForRider = encodeEmpty;
export const parseDetachRiderForMount = input => decodeEmpty(input, 541, 'CM_detachRiderForMount');
export const encodeDetachRiderForMount = encodeEmpty;
export const parseObjectMenuDirty = input => decodeEmpty(input, 555, 'CM_objectMenuDirty');
export const encodeObjectMenuDirty = encodeEmpty;
export const parseAttributesDirty = input => decodeEmpty(input, 556, 'CM_attributesDirty');
export const encodeAttributesDirty = encodeEmpty;
export const parsePlayerTransitioningOut = input => decodeEmpty(input, 1023, 'CM_playerTransitioningOut');
export const encodePlayerTransitioningOut = encodeEmpty;
export const parsePlayerTransitioningIn = input => decodeEmpty(input, 1024, 'CM_playerTransitioningIn');
export const encodePlayerTransitioningIn = encodeEmpty;
export const parseLockPlayerShipInput = input => decodeEmpty(input, 1070, 'CM_lockPlayerShipInputOnClient');
export const encodeLockPlayerShipInput = encodeEmpty;
export const parseUnlockPlayerShipInput = input => decodeEmpty(input, 1071, 'CM_unlockPlayerShipInputOnClient');
export const encodeUnlockPlayerShipInput = encodeEmpty;
export const parseRemoveSlowDownEffect = input => decodeEmpty(input, 1094, 'CM_removeSlowDownEffect');
export const encodeRemoveSlowDownEffect = encodeEmpty;
export const parseJump = input => decodeEmpty(input, 1215, 'CM_jump');
export const encodeJump = encodeEmpty;

// NetworkId messages — MessageQueueNetworkId.cpp & SetupShared/SwgSharedNetworkMessages.cpp
export const parseGetTokenForObject = input => decodeNetworkId(input, 276, 'CM_getTokenForObject');
export const encodeGetTokenForObject = encodeNetworkId;
export const parseCombatAimToClient = input => decodeNetworkId(input, 295, 'CM_combatAimToClient');
export const encodeCombatAimToClient = encodeNetworkId;
export const parseSetOwnerId = input => decodeNetworkId(input, 339, 'CM_setOwnerId');
export const encodeSetOwnerId = encodeNetworkId;
export const parseClientIntendedTarget = input => decodeNetworkId(input, 1221, 'CM_clientIntendedTarget');
export const encodeClientIntendedTarget = encodeNetworkId;
export const parseAbandonPlayerQuest = input => decodeNetworkId(input, 1247, 'CM_abandonPlayerQuest');
export const encodeAbandonPlayerQuest = encodeNetworkId;
export const parseOpenRecipe = input => decodeNetworkId(input, 1248, 'CM_openRecipe');
export const encodeOpenRecipe = encodeNetworkId;

// Mental states — SetupSwgSharedNetworkMessages.cpp:149-173,613-614
export const parseSetMentalStateTowardClampBehavior = input => withReader(input, r => ({
  code: 334,
  type: 'CM_setMentalStateTowardClampBehavior',
  targetId: r.id(),
  mentalState: r.int(),
  value: r.float(),
  behavior: r.int(),
}));

export const encodeSetMentalStateTowardClampBehavior = msg => {
  const { targetId, mentalState, value, behavior } = requireObject(msg);
  return concatBytes([i64(targetId), i32(mentalState), f32(value), i32(behavior)]);
};

export const parseSetMentalStateDecay = input => withReader(input, r => ({
  code: 336,
  type: 'CM_setMentalStateDecay',
  mentalState: r.int(),
  decay: r.float(),
}));

export const encodeSetMentalStateDecay = msg => {
  const { mentalState, decay } = requireObject(msg);
  return concatBytes([i32(mentalState), f32(decay)]);
};

// CM_forwardNpcConversationMessage (357) — SetupSwgSharedNetworkMessages.cpp:258-273,618
export const parseForwardNpcConversationMessage = input => withReader(input, r => ({
  code: 357,
  type: 'CM_forwardNpcConversationMessage',
  stringId: readStringId(r),
  prosePackage: readProsePackage(r),
  text: r.wide(),
}));

export const encodeForwardNpcConversationMessage = msg => {
  const { stringId, prosePackage, text } = requireObject(msg);
  return concatBytes([encodeStringId(stringId), encodeProsePackage(prosePackage), encodeWide(text)]);
};

// CM_characterMatchRetrieved (487) — MatchMakingCharacterResult.cpp:38-74, LfgCharacterData.cpp:414-450
export const parseCharacterMatchRetrieved = input => withReader(input, r => {
  const MAX_TOTAL_ENTRIES = 4096;
  let totalEntries = 0;
  const dataCount = readCount(r, true);
  if (dataCount > Math.floor((r.packet.length - r.pos) / 51)) throw new LoginError('protocol');
  totalEntries += dataCount;
  if (totalEntries > MAX_TOTAL_ENTRIES) throw new LoginError('protocol');
  const matchingCharacterData = Array.from({ length: dataCount }, () => {
    const characterId = r.id();
    const characterName = r.wide();
    const species = r.u16();
    const profession = r.byte();
    const level = readInt16(r);
    const faction = r.u32();
    const guildName = r.text();
    const guildAbbrev = r.text();
    const groupId = r.id();
    const locationPlanet = r.text();
    const locationRegion = r.text();
    const locationPlayerCity = r.text();
    const galaxyCount = readCount(r, true);
    if (galaxyCount > Math.floor((r.packet.length - r.pos) / 2)) throw new LoginError('protocol');
    totalEntries += galaxyCount;
    if (totalEntries > MAX_TOTAL_ENTRIES) throw new LoginError('protocol');
    const ctsSourceGalaxy = Array.from({ length: galaxyCount }, () => r.text());
    const characterInterests = readBitArray(r);
    return {
      characterId, characterName, species, profession, level, faction,
      guildName, guildAbbrev, groupId, locationPlanet, locationRegion,
      locationPlayerCity, ctsSourceGalaxy, characterInterests,
    };
  });
  const bioCount = readCount(r, false);
  if (bioCount > Math.floor((r.packet.length - r.pos) / 12)) throw new LoginError('protocol');
  totalEntries += bioCount;
  if (totalEntries > MAX_TOTAL_ENTRIES) throw new LoginError('protocol');
  const matchingCharacterBiography = Array.from({ length: bioCount }, () => ({
    characterId: r.id(),
    biography: r.wide(),
  }));
  const groupCount = readCount(r, false);
  if (groupCount > Math.floor((r.packet.length - r.pos) / 12)) throw new LoginError('protocol');
  totalEntries += groupCount;
  if (totalEntries > MAX_TOTAL_ENTRIES) throw new LoginError('protocol');
  const matchingCharacterGroup = Array.from({ length: groupCount }, () => {
    const leaderOrCharId = r.id();
    const memberCount = readCount(r, true);
    if (memberCount > Math.floor((r.packet.length - r.pos) / 15)) throw new LoginError('protocol');
    totalEntries += memberCount;
    if (totalEntries > MAX_TOTAL_ENTRIES) throw new LoginError('protocol');
    const members = Array.from({ length: memberCount }, () => ({
      groupMemberId: r.id(),
      groupMemberName: r.text(),
      groupMemberLevel: r.int(),
      groupMemberProfession: r.byte(),
    }));
    return { characterId: leaderOrCharId, members };
  });
  const hasMoreMatches = readBool(r);
  return {
    code: 487,
    type: 'CM_characterMatchRetrieved',
    matchingCharacterData,
    matchingCharacterBiography,
    matchingCharacterGroup,
    hasMoreMatches,
  };
});

export const encodeCharacterMatchRetrieved = msg => {
  requireObject(msg);
  const data = checkArray(msg.matchingCharacterData);
  const bios = checkArray(msg.matchingCharacterBiography);
  const groups = checkArray(msg.matchingCharacterGroup);
  return concatBytes([
    i32(data.length),
    ...data.map(d => {
      requireObject(d);
      const galaxies = checkArray(d.ctsSourceGalaxy);
      return concatBytes([
        i64(d.characterId), encodeWide(d.characterName), u16(d.species), u8(d.profession),
        i16(d.level), u32(d.faction), encodeText(d.guildName), encodeText(d.guildAbbrev),
        i64(d.groupId), encodeText(d.locationPlanet), encodeText(d.locationRegion),
        encodeText(d.locationPlayerCity), i32(galaxies.length), ...galaxies.map(encodeText),
        encodeBitArray(d.characterInterests),
      ]);
    }),
    u32(bios.length),
    ...bios.map(b => {
      requireObject(b);
      return concatBytes([i64(b.characterId), encodeWide(b.biography)]);
    }),
    u32(groups.length),
    ...groups.map(g => {
      requireObject(g);
      const members = checkArray(g.members);
      return concatBytes([
        i64(g.characterId),
        i32(members.length),
        ...members.map(m => {
          requireObject(m);
          return concatBytes([
            i64(m.groupMemberId), encodeText(m.groupMemberName), i32(m.groupMemberLevel), u8(m.groupMemberProfession),
          ]);
        }),
      ]);
    }),
    boolByte(msg.hasMoreMatches),
  ]);
};

// CM_startingLocations (508) — SetupSwgSharedNetworkMessages.cpp:352-369,624
// StartingLocationDataArchive.cpp:21-43 (NOTE: y is NOT serialized on wire)
export const parseStartingLocations = input => withReader(input, r => {
  const count = readCount(r, true);
  const locations = Array.from({ length: count }, () => ({
    location: {
      name: r.text(),
      planet: r.text(),
      x: r.float(),
      z: r.float(),
      cellId: r.text(),
      image: r.text(),
      descriptionId: r.text(),
    },
    available: readBool(r),
  }));
  return { code: 508, type: 'CM_startingLocations', locations };
});

export const encodeStartingLocations = msg => {
  const list = checkArray(requireObject(msg).locations);
  return concatBytes([
    i32(list.length),
    ...list.map(e => {
      requireObject(e);
      requireObject(e.location);
      return concatBytes([
        encodeText(e.location.name), encodeText(e.location.planet),
        f32(e.location.x), f32(e.location.z),
        encodeText(e.location.cellId), encodeText(e.location.image),
        encodeText(e.location.descriptionId), boolByte(e.available),
      ]);
    }),
  ]);
};

// CM_startingLocationSelectionResult (509) — SetupSwgSharedNetworkMessages.cpp:341-348,625
export const parseStartingLocationSelectionResult = input => withReader(input, r => ({
  code: 509,
  type: 'CM_startingLocationSelectionResult',
  locationName: r.text(),
  accepted: readBool(r),
}));

export const encodeStartingLocationSelectionResult = msg => {
  const { locationName, accepted } = requireObject(msg);
  return concatBytes([encodeText(locationName), boolByte(accepted)]);
};

// CM_imageDesignerCancel (569) — SetupSharedNetworkMessages.cpp:388 (reuses ImageDesignChangeMessage)
export const parseImageDesignerCancel = input => ({
  ...parseImageDesignChange(input),
  code: 569,
  type: 'CM_imageDesignerCancel',
});
export const encodeImageDesignerCancel = encodeImageDesignChange;

// CM_incubatorCancel (607) — SetupSharedNetworkMessages.cpp:392 (reuses IncubatorCommitMessage)
export const parseIncubatorCancel = input => ({
  ...parseIncubatorCommit(input),
  code: 607,
  type: 'CM_incubatorCancel',
});
export const encodeIncubatorCancel = encodeIncubatorCommit;

// CM_formDataForEdit (1000) & CM_commPlayer (1015) — SetupSwgSharedNetworkMessages.cpp:284-290,629,631
export const parseFormDataForEdit = input => decodeNetworkIdWide(input, 1000, 'CM_formDataForEdit');
export const encodeFormDataForEdit = encodeNetworkIdWide;

export const parseCommPlayer = input => decodeNetworkIdWide(input, 1015, 'CM_commPlayer');
export const encodeCommPlayer = encodeNetworkIdWide;

// CM_serverAsteroidDebugData (1014) — SetupSwgSharedNetworkMessages.cpp:403-409,630, SphereArchive.h:18-34
export const parseServerAsteroidDebugData = input => withReader(input, r => {
  const count = readCount(r, true);
  const spheres = Array.from({ length: count }, () => ({
    center: readVector(r),
    radius: r.float(),
  }));
  return { code: 1014, type: 'CM_serverAsteroidDebugData', spheres };
});

export const encodeServerAsteroidDebugData = msg => {
  const list = checkArray(requireObject(msg).spheres);
  return concatBytes([
    i32(list.length),
    ...list.map(s => {
      requireObject(s);
      return concatBytes([encodeVector(s.center), f32(s.radius)]);
    }),
  ]);
};

// Quest int requests — SetupSwgSharedNetworkMessages.cpp:652-653,656
export const parseRequestActivateQuest = input => decodeInt(input, 1207, 'CM_requestActivateQuest');
export const encodeRequestActivateQuest = encodeInt;
export const parseRequestCompleteQuest = input => decodeInt(input, 1208, 'CM_requestCompleteQuest');
export const encodeRequestCompleteQuest = encodeInt;
export const parseForceActivateQuest = input => decodeInt(input, 1214, 'CM_forceActivateQuest');
export const encodeForceActivateQuest = encodeInt;

// CM_customizeFinished (1225) — SetupSharedNetworkMessages.cpp:412
export const parseCustomizeFinished = input => withReader(input, r => ({
  code: 1225,
  type: 'CM_customizeFinished',
  targetId: r.id(),
  paletteName: r.text(),
}));

export const encodeCustomizeFinished = msg => {
  const { targetId, paletteName } = requireObject(msg);
  return concatBytes([i64(targetId), encodeText(paletteName)]);
};

// Minigame ValueDictionary messages — SetupSharedNetworkMessages.cpp:414-416
export const parseClientMinigameOpen = input => decodeValueDictionary(input, 1241, 'CM_clientMinigameOpen');
export const encodeClientMinigameOpen = encodeMinigame;
export const parseClientMinigameClose = input => decodeValueDictionary(input, 1242, 'CM_clientMinigameClose');
export const encodeClientMinigameClose = encodeMinigame;
export const parseClientMinigameResult = input => decodeValueDictionary(input, 1243, 'CM_clientMinigameResult');
export const encodeClientMinigameResult = encodeMinigame;

const PARSERS_BY_CODE = new Map([
  [225, parseNpcConversationSelect],
  [276, parseGetTokenForObject],
  [295, parseCombatAimToClient],
  [334, parseSetMentalStateTowardClampBehavior],
  [336, parseSetMentalStateDecay],
  [339, parseSetOwnerId],
  [357, parseForwardNpcConversationMessage],
  [487, parseCharacterMatchRetrieved],
  [508, parseStartingLocations],
  [509, parseStartingLocationSelectionResult],
  [517, parseDisconnect],
  [540, parseEmergencyDismountForRider],
  [541, parseDetachRiderForMount],
  [555, parseObjectMenuDirty],
  [556, parseAttributesDirty],
  [569, parseImageDesignerCancel],
  [607, parseIncubatorCancel],
  [1000, parseFormDataForEdit],
  [1014, parseServerAsteroidDebugData],
  [1015, parseCommPlayer],
  [1023, parsePlayerTransitioningOut],
  [1024, parsePlayerTransitioningIn],
  [1070, parseLockPlayerShipInput],
  [1071, parseUnlockPlayerShipInput],
  [1094, parseRemoveSlowDownEffect],
  [1207, parseRequestActivateQuest],
  [1208, parseRequestCompleteQuest],
  [1214, parseForceActivateQuest],
  [1215, parseJump],
  [1221, parseClientIntendedTarget],
  [1225, parseCustomizeFinished],
  [1241, parseClientMinigameOpen],
  [1242, parseClientMinigameClose],
  [1243, parseClientMinigameResult],
  [1247, parseAbandonPlayerQuest],
  [1248, parseOpenRecipe],
]);

// Dispatch a controller payload by numeric CM_* code. Returns null for unknown codes;
// accepts either a standalone Buffer/Uint8Array (strict full-consume) or a Reader.
export function parseControllerWave7Payload(code, readerOrBuf) {
  const parser = PARSERS_BY_CODE.get(code);
  if (!parser) return null;
  return parser(readerOrBuf);
}
