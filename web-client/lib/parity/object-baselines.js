// Shared Object BaselinesMessage & DeltasMessage decoders, AutoDelta container
// delta codecs/mergers, and a pure ObjectDeltaAccumulator.
//
// C++ references (relative to repository root):
//   - native/source/engine/shared/library/sharedNetworkMessages/src/shared/common/{BaselinesMessage,DeltasMessage}.{h,cpp}
//   - native/source/external/ours/library/archive/src/shared/{AutoDeltaByteStream.cpp,AutoDeltaVector.h,AutoDeltaMap.h,AutoDeltaSet.h}
//   - native/source/engine/shared/library/sharedTemplate/src/shared/template/Server*ObjectTemplate.h
//   - native/source/engine/client/library/clientGame/src/shared/object/{ClientObject,TangibleObject,CreatureObject,IntangibleObject,PlayerObject,CellObject,GroupObject}.{h,cpp}
//   - native/source/engine/shared/library/sharedGame/src/shared/{core/WearableEntry,object/Buff,object/MatchMakingId}.{h,cpp}
//   - native/source/engine/shared/library/sharedFoundation/src/shared/BitArray.cpp
//   - native/source/engine/shared/library/sharedSkillSystem/src/shared/SkillObjectArchive.cpp
//   - native/source/external/ours/library/localizationArchive/src/shared/StringIdArchive.cpp

import { LoginError, Reader, opcode } from '../login.js';
import { asBytes, readI8, readI16LE, readI64LE, readU64LE } from './_bytes.js';

// Verified against Server*ObjectTemplate_tag = TAG(A,B,C,D).
// On the wire, Tag is a little-endian uint32 so TAG(A,B,C,D) encodes as ASCII "DCBA".
export const OBJECT_TAGS = Object.freeze({
  CREO: 'OERC', // ServerCreatureObjectTemplate_tag = TAG(C,R,E,O)
  TANO: 'ONAT', // ServerTangibleObjectTemplate_tag = TAG(T,A,N,O)
  PLAY: 'YALP', // ServerPlayerObjectTemplate_tag = TAG(P,L,A,Y)
  SCLT: 'TLCS', // ServerCellObjectTemplate_tag = TAG(S,C,L,T) (note: PortalProperty uses TAG(C,E,L,L))
  BUIO: 'OIUB', // ServerBuildingObjectTemplate_tag = TAG(B,U,I,O)
  GRUP: 'PURG', // ServerGroupObjectTemplate_tag = TAG(G,R,U,P)
  GILD: 'DLIG', // ServerGuildObjectTemplate_tag = TAG(G,I,L,D)
  WAYP: 'PYAW', // ServerWaypointObjectTemplate_tag = TAG(W,A,Y,P)
  MSCO: 'OCSM', // ServerManufactureSchematicObjectTemplate_tag = TAG(M,S,C,O)
  HINO: 'ONIH', // ServerHarvesterInstallationObjectTemplate_tag = TAG(H,I,N,O)
  INSO: 'OSNI', // ServerInstallationObjectTemplate_tag = TAG(I,N,S,O)
  WEAO: 'OAEW', // ServerWeaponObjectTemplate_tag = TAG(W,E,A,O)
  MISO: 'OSIM', // ServerMissionObjectTemplate_tag = TAG(M,I,S,O)
});

export const WIRE_TAG_TO_NAME = Object.freeze(
  Object.fromEntries(Object.entries(OBJECT_TAGS).map(([name, wire]) => [wire, name])),
);

// BaselinesMessage.h:50-62
export const BASELINE_PACKAGE_IDS = Object.freeze({
  CLIENT_ONLY: 0,
  CLIENT_SERVER: 1,
  SERVER: 2,
  SHARED: 3,
  CLIENT_SERVER_NP: 4,
  SERVER_NP: 5,
  SHARED_NP: 6,
  UI: 7,
  FIRST_PARENT_CLIENT_SERVER: 8,
  FIRST_PARENT_CLIENT_SERVER_NP: 9,
});

// AutoDeltaVector.h:31-35
export const VECTOR_DELTA_CMDS = Object.freeze({
  ERASE: 0,
  INSERT: 1,
  SET: 2,
  SETALL: 3,
  CLEAR: 4,
});

// AutoDeltaMap.h:36-41
export const MAP_DELTA_CMDS = Object.freeze({
  ADD: 0,
  ERASE: 1,
  SET: 2,
});

// AutoDeltaSet.h:38-40
export const SET_DELTA_CMDS = Object.freeze({
  ERASE: 0,
  INSERT: 1,
  CLEAR: 2,
});

const OPCODE_BASELINES = opcode('BaselinesMessage');
const OPCODE_DELTAS = opcode('DeltasMessage');
const MAX_CONTAINER_LENGTH = 4096;
const MAX_NESTED_DEPTH = 2;

function protocolError() {
  return new LoginError('protocol');
}

function createReader(packet) {
  try {
    return new Reader(asBytes(packet));
  } catch {
    throw protocolError();
  }
}

function remaining(r) {
  return r.packet.length - r.pos;
}

function readBool(r) {
  const b = r.byte();
  if (b !== 0 && b !== 1) throw protocolError();
  return b === 1;
}

function readInt8(r) {
  return readI8(r.take(1), 0);
}

function readInt16(r) {
  return readI16LE(r.take(2), 0);
}

function readUint64String(r) {
  return readU64LE(r.take(8), 0).toString();
}

function readInt64String(r) {
  return readI64LE(r.take(8), 0).toString();
}

function readVector3(r) {
  return { x: r.float(), y: r.float(), z: r.float() };
}

// StringIdArchive.cpp:24-39 (resets index to 0, preserves wireIndex)
function readStringId(r) {
  const table = r.text();
  const wireIndex = r.u32();
  const key = r.text();
  return { table, index: 0, wireIndex, key };
}

// BitArray.cpp:344-382
function readBitArray(r) {
  const numInUseBytes = r.int();
  const numInUseBits = r.int();
  if (numInUseBytes < 0 || numInUseBits < 0 || numInUseBytes > MAX_CONTAINER_LENGTH) {
    throw protocolError();
  }
  if (numInUseBits === 0 || numInUseBytes === 0) {
    return { numInUseBytes: 0, numInUseBits: 0, bytes: new Uint8Array(0) };
  }
  if (numInUseBytes < Math.ceil(numInUseBits / 8) || numInUseBytes > remaining(r)) {
    throw protocolError();
  }
  const raw = r.take(numInUseBytes);
  return { numInUseBytes, numInUseBits, bytes: Uint8Array.from(raw) };
}

// MatchMakingId.cpp:36-49 (Archive::get on std::vector<int32>)
function readMatchMakingId(r) {
  const count = r.int();
  if (count < 0 || count > 64 || count * 4 > remaining(r)) throw protocolError();
  const ints = new Array(count);
  for (let i = 0; i < count; i += 1) ints[i] = r.int();
  return ints;
}

// Buff.cpp:130-137 & Buff.h:20-27
function readPackedBuff(r) {
  return {
    endtime: r.u32(),
    value: r.float(),
    duration: r.u32(),
    caster: r.id(),
    stackCount: r.u32(),
  };
}

// WearableEntry.cpp:83-97
function readWearableEntry(r, depth) {
  const appearanceString = r.text();
  const arrangement = r.int();
  const networkId = r.id();
  const objectTemplate = r.int();
  const isWeapon = readBool(r);
  if (!isWeapon) {
    return { appearanceString, arrangement, networkId, objectTemplate, isWeapon: false };
  }
  if (depth >= MAX_NESTED_DEPTH) throw protocolError();
  const weaponSharedBaselines = parseBaselinesFromReader(r, depth + 1);
  const weaponSharedNpBaselines = parseBaselinesFromReader(r, depth + 1);
  return {
    appearanceString,
    arrangement,
    networkId,
    objectTemplate,
    isWeapon: true,
    weaponSharedBaselines,
    weaponSharedNpBaselines,
  };
}

// GroupObject.h:30,32
function readGroupMember(r) {
  return { networkId: r.id(), name: r.text() };
}

function readGroupShipMember(r) {
  return { shipId: r.id(), formationSlot: r.int() };
}

// PlayerObject.h:626-627: pair<string, pair<bool, bool>>
function readGcwDefenderRegion(r) {
  return { regionName: r.text(), valid: readBool(r), active: readBool(r) };
}

// GroupObject.h:192: pair<int32, int32>
function readIntPair(r) {
  return [r.int(), r.int()];
}

// GroupObject.h:195: pair<string, Vector>
function readPickupLocation(r) {
  return { planet: r.text(), position: readVector3(r) };
}

// CreatureObject.h:75: pair<pair<NetworkId, string>, NetworkId>
function readPlayerAndShipPair(r) {
  return { playerId: r.id(), playerName: r.text(), shipId: r.id() };
}

// TangibleObject.h:300: pair<string, pair<string, pair<Vector, float>>>
function readEffectEntry(r) {
  return {
    effectName: r.text(),
    hardpoint: r.text(),
    offset: readVector3(r),
    scale: r.float(),
  };
}

// --- AutoDelta container baseline/delta decoders & mergers ---

export function decodeAutoDeltaVector(r, delta, readItem, { minItemBytes = 1, maxCount = MAX_CONTAINER_LENGTH } = {}) {
  if (!Number.isInteger(maxCount) || maxCount < 0) throw protocolError();
  const count = r.u32();
  const revision = r.u32();
  if (count > maxCount) throw protocolError();
  if (!delta) {
    if (count * minItemBytes > remaining(r)) throw protocolError();
    const values = new Array(count);
    for (let i = 0; i < count; i += 1) values[i] = readItem(r);
    return { kind: 'vector', delta: false, revision, values };
  }
  if (minItemBytes >= 1 && count > remaining(r)) throw protocolError();
  const changes = [];
  for (let i = 0; i < count; i += 1) {
    const cmd = r.byte();
    if (cmd > VECTOR_DELTA_CMDS.CLEAR) throw protocolError();
    if (cmd === VECTOR_DELTA_CMDS.CLEAR) {
      changes.push({ cmd, at: i });
    } else if (cmd === VECTOR_DELTA_CMDS.ERASE) {
      changes.push({ cmd, index: r.u16(), at: i });
    } else if (cmd === VECTOR_DELTA_CMDS.INSERT || cmd === VECTOR_DELTA_CMDS.SET) {
      changes.push({ cmd, index: r.u16(), value: readItem(r), at: i });
    } else if (cmd === VECTOR_DELTA_CMDS.SETALL) {
      const size = r.u16();
      if (size > maxCount || i + size >= count || size * minItemBytes > remaining(r)) {
        throw protocolError();
      }
      const values = new Array(size);
      for (let j = 0; j < size; j += 1) {
        i += 1;
        values[j] = readItem(r);
      }
      changes.push({ cmd, size, values, at: i - size });
    }
  }
  return { kind: 'vector', delta: true, revision, count, changes };
}

export function mergeAutoDeltaVector(current, update, { maxCount = MAX_CONTAINER_LENGTH } = {}) {
  const cap = Number.isInteger(maxCount) && maxCount > 0 ? maxCount : MAX_CONTAINER_LENGTH;
  if (!update.delta) {
    return {
      revision: update.revision,
      values: update.values.slice(0, cap).map((v) => cloneValue(v)),
      gap: false,
      stale: false,
    };
  }
  const { revision, count, changes } = update;
  const ahead = current ? (revision - current.revision) >>> 0 : count;
  if (current && (ahead === 0 || ahead > 0x7fffffff)) {
    return {
      revision: current.revision,
      values: current.values ? current.values.map((v) => cloneValue(v)) : undefined,
      gap: false,
      stale: true,
    };
  }
  const gap = Boolean(!current || ahead > count);
  const skipCount = current && !gap ? (count - ahead) >>> 0 : 0;
  let values = current && !gap && current.values ? current.values.map((v) => cloneValue(v)) : undefined;
  let desynced = values === undefined;

  for (const change of changes) {
    const endAt = change.cmd === VECTOR_DELTA_CMDS.SETALL ? change.at + change.size : change.at;
    if (endAt < skipCount && current) continue;
    switch (change.cmd) {
      case VECTOR_DELTA_CMDS.SETALL:
        values = change.values.slice(0, cap).map((v) => cloneValue(v));
        desynced = false;
        break;
      case VECTOR_DELTA_CMDS.CLEAR:
        values = [];
        desynced = false;
        break;
      case VECTOR_DELTA_CMDS.ERASE:
        if (!values || change.index >= values.length) {
          values = undefined;
          desynced = true;
        } else {
          values.splice(change.index, 1);
        }
        break;
      case VECTOR_DELTA_CMDS.INSERT:
        if (!values || change.index > values.length || values.length >= cap) {
          values = undefined;
          desynced = true;
        } else {
          values.splice(change.index, 0, cloneValue(change.value));
        }
        break;
      case VECTOR_DELTA_CMDS.SET:
        if (!values || change.index >= values.length) {
          values = undefined;
          desynced = true;
        } else {
          values[change.index] = cloneValue(change.value);
        }
        break;
    }
  }
  return { revision, values, gap: gap || desynced, stale: false };
}

function canonicalMapKey(key, depth = 0, seen = new Set()) {
  if (key === null || typeof key !== 'object') return key;
  if (depth > MAX_CLONE_DEPTH || seen.has(key)) return '__cycle__';
  seen.add(key);
  try {
    if (Array.isArray(key)) {
      return JSON.stringify(key.map((item) => canonicalMapKey(item, depth + 1, seen)));
    }
    const sorted = {};
    for (const k of Object.keys(key).sort()) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      Object.defineProperty(sorted, k, {
        value: canonicalMapKey(key[k], depth + 1, seen),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return JSON.stringify(sorted);
  } finally {
    seen.delete(key);
  }
}

// AutoDeltaMap.h:350-363 (baseline entries include leading cmd byte = ADD) & 604-628 (delta ERASE reads key AND value).
export function decodeAutoDeltaMap(
  r,
  delta,
  readKey,
  readValue,
  { minEntryBytes = 3, maxCount = MAX_CONTAINER_LENGTH, keyOf } = {},
) {
  if (!Number.isInteger(maxCount) || maxCount < 0) throw protocolError();
  const count = r.u32();
  const revision = r.u32();
  if (count > maxCount || count * minEntryBytes > remaining(r)) throw protocolError();
  let result;
  if (!delta) {
    const entries = new Array(count);
    for (let i = 0; i < count; i += 1) {
      const cmd = r.byte();
      if (cmd !== MAP_DELTA_CMDS.ADD) throw protocolError();
      entries[i] = { cmd, key: readKey(r), value: readValue(r) };
    }
    result = { kind: 'map', delta: false, revision, entries };
  } else {
    const changes = new Array(count);
    for (let i = 0; i < count; i += 1) {
      const cmd = r.byte();
      if (cmd > MAP_DELTA_CMDS.SET) throw protocolError();
      const key = readKey(r);
      const value = readValue(r); // ERASE includes value on the wire per AutoDeltaMap.h:617-621
      changes[i] = { cmd, key, value, at: i };
    }
    result = { kind: 'map', delta: true, revision, count, changes };
  }
  if (typeof keyOf === 'function') {
    Object.defineProperty(result, 'keyOf', {
      value: keyOf,
      enumerable: false,
      configurable: true,
    });
  }
  return result;
}

export function mergeAutoDeltaMap(current, update, { maxCount = MAX_CONTAINER_LENGTH, keyOf } = {}) {
  const cap = Number.isInteger(maxCount) && maxCount > 0 ? maxCount : MAX_CONTAINER_LENGTH;
  const resolveKey = typeof keyOf === 'function'
    ? keyOf
    : typeof update.keyOf === 'function'
      ? update.keyOf
      : canonicalMapKey;
  if (!update.delta) {
    const map = new Map();
    const keyIndex = new Map();
    for (const entry of update.entries) {
      const canon = resolveKey(entry.key);
      if (keyIndex.has(canon)) {
        map.set(keyIndex.get(canon), cloneValue(entry.value));
      } else if (map.size < cap) {
        const clonedKey = cloneValue(entry.key);
        keyIndex.set(canon, clonedKey);
        map.set(clonedKey, cloneValue(entry.value));
      } else {
        break;
      }
    }
    return { revision: update.revision, map, gap: false, stale: false };
  }
  const { revision, count, changes } = update;
  if (!current) {
    return { revision, map: undefined, gap: true, stale: false };
  }
  const ahead = (revision - current.revision) >>> 0;
  if (ahead === 0 || ahead > 0x7fffffff) {
    let clonedMap;
    if (current.map) {
      clonedMap = new Map();
      for (const [k, v] of current.map) clonedMap.set(cloneValue(k), cloneValue(v));
    }
    return {
      revision: current.revision,
      map: clonedMap,
      gap: false,
      stale: true,
    };
  }
  if (ahead > count || !current.map) {
    return { revision, map: undefined, gap: true, stale: false };
  }
  const skipCount = (count - ahead) >>> 0;
  const map = new Map();
  const keyIndex = new Map();
  for (const [k, v] of current.map) {
    const clonedKey = cloneValue(k);
    keyIndex.set(resolveKey(k), clonedKey);
    map.set(clonedKey, cloneValue(v));
  }
  for (const change of changes) {
    if (change.at < skipCount) continue;
    const canon = resolveKey(change.key);
    if (change.cmd === MAP_DELTA_CMDS.ADD || change.cmd === MAP_DELTA_CMDS.SET) {
      if (keyIndex.has(canon)) {
        map.set(keyIndex.get(canon), cloneValue(change.value));
      } else if (map.size < cap) {
        const clonedKey = cloneValue(change.key);
        keyIndex.set(canon, clonedKey);
        map.set(clonedKey, cloneValue(change.value));
      }
    } else if (change.cmd === MAP_DELTA_CMDS.ERASE) {
      if (keyIndex.has(canon)) {
        map.delete(keyIndex.get(canon));
        keyIndex.delete(canon);
      }
    }
  }
  return { revision, map, gap: false, stale: false };
}

// AutoDeltaSet.h:297-303 & 480-529
export function decodeAutoDeltaSet(r, delta, readItem, { minItemBytes = 1, maxCount = MAX_CONTAINER_LENGTH } = {}) {
  if (!Number.isInteger(maxCount) || maxCount < 0) throw protocolError();
  const count = r.u32();
  const revision = r.u32();
  if (count > maxCount) throw protocolError();
  if (!delta) {
    if (count * minItemBytes > remaining(r)) throw protocolError();
    const values = new Array(count);
    for (let i = 0; i < count; i += 1) values[i] = readItem(r);
    return { kind: 'set', delta: false, revision, values };
  }
  if (count > remaining(r)) throw protocolError();
  const changes = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const cmd = r.byte();
    if (cmd > SET_DELTA_CMDS.CLEAR) throw protocolError();
    if (cmd === SET_DELTA_CMDS.CLEAR) changes[i] = { cmd, at: i };
    else changes[i] = { cmd, value: readItem(r), at: i };
  }
  return { kind: 'set', delta: true, revision, count, changes };
}

export function mergeAutoDeltaSet(current, update, { maxCount = MAX_CONTAINER_LENGTH } = {}) {
  const cap = Number.isInteger(maxCount) && maxCount > 0 ? maxCount : MAX_CONTAINER_LENGTH;
  if (!update.delta) {
    const set = new Set();
    for (const value of update.values) {
      if (set.size >= cap && !set.has(value)) break;
      set.add(cloneValue(value));
    }
    return { revision: update.revision, set, gap: false, stale: false };
  }
  const { revision, count, changes } = update;
  if (!current) {
    return { revision, set: undefined, gap: true, stale: false };
  }
  const ahead = (revision - current.revision) >>> 0;
  if (ahead === 0 || ahead > 0x7fffffff) {
    return {
      revision: current.revision,
      set: current.set ? new Set([...current.set].map((v) => cloneValue(v))) : undefined,
      gap: false,
      stale: true,
    };
  }
  if (ahead > count) {
    return { revision, set: undefined, gap: true, stale: false };
  }
  const skipCount = (count - ahead) >>> 0;
  let set = current.set ? new Set([...current.set].map((v) => cloneValue(v))) : undefined;
  for (const change of changes) {
    if (change.at < skipCount) continue;
    if (change.cmd === SET_DELTA_CMDS.CLEAR) {
      set = new Set();
    } else if (!set) {
      continue;
    } else if (change.cmd === SET_DELTA_CMDS.INSERT) {
      if (set.size < cap || set.has(change.value)) set.add(cloneValue(change.value));
    } else if (change.cmd === SET_DELTA_CMDS.ERASE) {
      set.delete(change.value);
    }
  }
  return { revision, set, gap: !set, stale: false };
}

// --- Schema tables verified directly from ClientObject/TangibleObject/CreatureObject/PlayerObject/CellObject/GroupObject ---

const CLIENT_SHARED_FIELDS = [
  ['complexity', (r) => r.float()],
  ['nameStringId', readStringId],
  ['objectName', (r) => r.wide()],
  ['volume', (r) => r.int()],
];

const CLIENT_SHARED_NP_FIELDS = [
  ['authServerProcessId', (r) => r.u32()],
  ['descriptionStringId', readStringId],
];

const TANGIBLE_SHARED_FIELDS = [
  ...CLIENT_SHARED_FIELDS,
  ['pvpFactionId', (r) => r.u32()],
  ['pvpType', (r) => r.int()],
  ['appearanceData', (r) => r.text()],
  ['components', (r, d) => decodeAutoDeltaSet(r, d, (x) => x.int(), { minItemBytes: 4 })],
  ['condition', (r) => r.int()],
  ['count', (r) => r.int()],
  ['damageTaken', (r) => r.int()],
  ['maxHitPoints', (r) => r.int()],
  ['visible', readBool],
];

const TANGIBLE_SHARED_NP_FIELDS = [
  ...CLIENT_SHARED_NP_FIELDS,
  ['inCombat', readBool],
  ['passiveRevealPlayerCharacter', (r, d) => decodeAutoDeltaSet(r, d, (x) => x.id(), { minItemBytes: 8 })],
  ['mapColorOverride', (r) => r.u32()],
  ['accessList', (r, d) => decodeAutoDeltaSet(r, d, (x) => x.id(), { minItemBytes: 8 })],
  ['guildAccessList', (r, d) => decodeAutoDeltaSet(r, d, (x) => x.int(), { minItemBytes: 4 })],
  [
    'effectsMap',
    (r, d) => decodeAutoDeltaMap(r, d, (x) => x.text(), readEffectEntry, { minEntryBytes: 23 }),
  ],
];

const CREATURE_CS_FIELDS = [
  ['bankBalance', (r) => r.int()],
  ['cashBalance', (r) => r.int()],
  ['unmodifiedMaxAttributes', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.int(), { minItemBytes: 4 })],
  ['skills', (r, d) => decodeAutoDeltaSet(r, d, (x) => x.text(), { minItemBytes: 2 })],
];

const CREATURE_SHARED_FIELDS = [
  ...TANGIBLE_SHARED_FIELDS,
  ['serverPosture', readInt8],
  ['rank', (r) => r.byte()],
  ['masterId', (r) => r.id()],
  ['scaleFactor', (r) => r.float()],
  ['shockWounds', (r) => r.int()],
  ['states', readUint64String],
];

const CREATURE_SHARED_NP_FIELDS = [
  ...TANGIBLE_SHARED_NP_FIELDS,
  ['level', readInt16],
  ['levelHealthGranted', (r) => r.int()],
  ['animatingSkillData', (r) => r.text()],
  ['animationMood', (r) => r.text()],
  ['currentWeapon', (r) => r.id()],
  ['group', (r) => r.id()],
  ['groupInviter', readPlayerAndShipPair],
  ['guildId', (r) => r.int()],
  ['lookAtTarget', (r) => r.id()],
  ['intendedTarget', (r) => r.id()],
  ['mood', (r) => r.byte()],
  ['performanceStartTime', (r) => r.int()],
  ['performanceType', (r) => r.int()],
  ['attributes', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.int(), { minItemBytes: 4 })],
  ['maxAttributes', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.int(), { minItemBytes: 4 })],
  ['wearableData', (r, d, depth) => decodeAutoDeltaVector(r, d, (x) => readWearableEntry(x, depth), { minItemBytes: 19 })],
  ['alternateAppearanceSharedObjectTemplateName', (r) => r.text()],
  ['coverVisibility', readBool],
  ['buffs', (r, d) => decodeAutoDeltaMap(r, d, (x) => x.u32(), readPackedBuff, { minEntryBytes: 29 })],
  ['clientUsesAnimationLocomotion', readBool],
  ['difficulty', (r) => r.byte()],
  ['hologramType', (r) => r.int()],
  ['visibleOnMapAndRadar', readBool],
  ['isBeast', readBool],
  ['forceShowHam', readBool],
  ['wearableAppearanceData', (r, d, depth) => decodeAutoDeltaVector(r, d, (x) => readWearableEntry(x, depth), { minItemBytes: 19 })],
  ['decoyOrigin', (r) => r.id()],
];

const PLAYER_SHARED_FIELDS = [
  ...CLIENT_SHARED_FIELDS,
  ['count', (r) => r.int()], // IntangibleObject.cpp:36
  ['matchMakingCharacterProfileId', readMatchMakingId],
  ['matchMakingPersonalProfileId', readMatchMakingId],
  ['skillTitle', (r) => r.text()],
  ['bornDate', (r) => r.int()],
  ['playedTime', (r) => r.u32()],
  ['roleIconChoice', (r) => r.int()],
  ['skillTemplate', (r) => r.text()],
  ['currentGcwPoints', (r) => r.int()],
  ['currentPvpKills', (r) => r.int()],
  ['lifetimeGcwPoints', readInt64String],
  ['lifetimePvpKills', (r) => r.int()],
  ['collections', readBitArray],
  ['collections2', readBitArray],
  ['showBackpack', readBool],
  ['showHelmet', readBool],
];

const PLAYER_SHARED_NP_FIELDS = [
  ...CLIENT_SHARED_NP_FIELDS,
  ['privledgedTitle', readInt8],
  ['currentGcwRank', (r) => r.int()],
  ['currentGcwRankProgress', (r) => r.float()],
  ['maxGcwImperialRank', (r) => r.int()],
  ['maxGcwRebelRank', (r) => r.int()],
  ['gcwRatingActualCalcTimeServerEpoch', (r) => r.int()],
  ['citizenshipCity', (r) => r.text()],
  ['citizenshipType', readInt8],
  ['cityGcwDefenderRegion', readGcwDefenderRegion],
  ['guildGcwDefenderRegion', readGcwDefenderRegion],
  ['squelchedById', (r) => r.id()],
  ['squelchedByName', (r) => r.text()],
  ['squelchExpireTimeServerEpoch', (r) => r.int()],
  ['environmentFlags', (r) => r.int()],
  ['defaultAttackOverride', (r) => r.text()],
];

const CELL_SHARED_FIELDS = [
  ...CLIENT_SHARED_FIELDS,
  ['isPublic', readBool],
  ['cellNumber', (r) => r.int()],
];

const CELL_SHARED_NP_FIELDS = [
  ...CLIENT_SHARED_NP_FIELDS,
  ['cellLabel', (r) => r.wide()],
  ['labelLocationOffset', readVector3],
];

const GROUP_SHARED_NP_FIELDS = [
  ...CLIENT_SHARED_NP_FIELDS,
  ['groupMembers', (r, d) => decodeAutoDeltaVector(r, d, readGroupMember, { minItemBytes: 10 })],
  ['groupShipFormationMembers', (r, d) => decodeAutoDeltaVector(r, d, readGroupShipMember, { minItemBytes: 12 })],
  ['groupName', (r) => r.text()],
  ['groupLevel', readInt16],
  ['formationNameCrc', (r) => r.u32()],
  ['lootMaster', (r) => r.id()],
  ['lootRule', (r) => r.u32()],
  ['groupPickupTimerServerEpoch', readIntPair],
  ['groupPickupLocation', readPickupLocation],
];

const PACKAGE_SCHEMAS = Object.freeze({
  [OBJECT_TAGS.CREO]: {
    [BASELINE_PACKAGE_IDS.CLIENT_SERVER]: CREATURE_CS_FIELDS,
    [BASELINE_PACKAGE_IDS.SHARED]: CREATURE_SHARED_FIELDS,
    [BASELINE_PACKAGE_IDS.SHARED_NP]: CREATURE_SHARED_NP_FIELDS,
  },
  [OBJECT_TAGS.TANO]: {
    [BASELINE_PACKAGE_IDS.SHARED]: TANGIBLE_SHARED_FIELDS,
    [BASELINE_PACKAGE_IDS.SHARED_NP]: TANGIBLE_SHARED_NP_FIELDS,
  },
  [OBJECT_TAGS.PLAY]: {
    [BASELINE_PACKAGE_IDS.SHARED]: PLAYER_SHARED_FIELDS,
    [BASELINE_PACKAGE_IDS.SHARED_NP]: PLAYER_SHARED_NP_FIELDS,
  },
  [OBJECT_TAGS.SCLT]: {
    [BASELINE_PACKAGE_IDS.SHARED]: CELL_SHARED_FIELDS,
    [BASELINE_PACKAGE_IDS.SHARED_NP]: CELL_SHARED_NP_FIELDS,
  },
  [OBJECT_TAGS.GRUP]: {
    [BASELINE_PACKAGE_IDS.SHARED]: CLIENT_SHARED_FIELDS,
    [BASELINE_PACKAGE_IDS.SHARED_NP]: GROUP_SHARED_NP_FIELDS,
  },
});

function decodePackagePayload(wireTag, packageId, payloadBytes, delta, depth) {
  if (!Object.hasOwn(PACKAGE_SCHEMAS, wireTag)) return null;
  const tagSchemas = PACKAGE_SCHEMAS[wireTag];
  if (!Object.hasOwn(tagSchemas, packageId)) return null;
  const schema = tagSchemas[packageId];

  const r = new Reader(payloadBytes);
  const count = r.u16();
  const fields = new Map();

  if (!delta) {
    if (count > schema.length) throw protocolError();
    for (let i = 0; i < count; i += 1) {
      const [name, readerFn] = schema[i];
      fields.set(name, readerFn(r, false, depth));
    }
    if (r.pos !== payloadBytes.length) throw protocolError();
    return { fields: Object.fromEntries(fields), updates: null };
  }
  if (count > Math.floor(remaining(r) / 2)) throw protocolError();
  const updates = [];
  for (let i = 0; i < count; i += 1) {
    const fieldIndex = r.u16();
    if (fieldIndex >= schema.length) throw protocolError();
    const [name, readerFn] = schema[fieldIndex];
    const value = readerFn(r, true, depth);
    fields.set(name, value);
    updates.push({ fieldIndex, name, value });
  }
  if (r.pos !== payloadBytes.length) throw protocolError();
  return { fields: Object.fromEntries(fields), updates };
}

function parseEnvelope(r, expectedCmd, delta, depth) {
  const memberCount = r.u16();
  const cmd = r.u32();
  if (memberCount !== 5 || cmd !== expectedCmd) throw protocolError();
  const target = r.id();
  const tagBytes = r.take(4);
  const wireTag = String.fromCharCode(tagBytes[0], tagBytes[1], tagBytes[2], tagBytes[3]);
  const packageId = r.byte();
  const payloadLength = r.u32();
  const payloadBytes = r.take(payloadLength);
  const decoded = decodePackagePayload(wireTag, packageId, payloadBytes, delta, depth);
  const msg = {
    type: delta ? 'DeltasMessage' : 'BaselinesMessage',
    target,
    wireTag,
    tagName: Object.hasOwn(WIRE_TAG_TO_NAME, wireTag) ? WIRE_TAG_TO_NAME[wireTag] : null,
    packageId,
    supported: decoded !== null,
    fields: decoded ? decoded.fields : null,
  };
  if (decoded && decoded.updates !== null) {
    msg.updates = decoded.updates;
  }
  return msg;
}

function parseBaselinesFromReader(r, depth) {
  return parseEnvelope(r, OPCODE_BASELINES, false, depth);
}

export function parseBaselinesMessage(packet) {
  const r = createReader(packet);
  const msg = parseBaselinesFromReader(r, 0);
  if (r.pos !== r.packet.length) throw protocolError();
  return msg;
}

export function parseDeltasMessage(packet) {
  const r = createReader(packet);
  const msg = parseEnvelope(r, OPCODE_DELTAS, true, 0);
  if (r.pos !== r.packet.length) throw protocolError();
  return msg;
}

export function parseObjectMessage(packet) {
  const r = createReader(packet);
  r.u16();
  const cmd = r.u32();
  if (cmd === OPCODE_BASELINES) return parseBaselinesMessage(r.packet);
  if (cmd === OPCODE_DELTAS) return parseDeltasMessage(r.packet);
  return null;
}

const MAX_CLONE_DEPTH = 32;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function toIdKey(id) {
  if (typeof id === 'string' || typeof id === 'number' || typeof id === 'bigint') {
    return String(id);
  }
  return null;
}

function cloneValue(val, depth = 0, seen = new Set()) {
  if (val === null || typeof val !== 'object') return val;
  if (depth > MAX_CLONE_DEPTH || seen.has(val)) return null;
  if (val instanceof Uint8Array) return Uint8Array.from(val);
  seen.add(val);
  try {
    if (val instanceof Map) {
      const m = new Map();
      for (const [k, v] of val) m.set(cloneValue(k, depth + 1, seen), cloneValue(v, depth + 1, seen));
      return m;
    }
    if (val instanceof Set) {
      return new Set([...val].map((item) => cloneValue(item, depth + 1, seen)));
    }
    if (Array.isArray(val)) {
      const out = new Array(val.length);
      for (let i = 0; i < val.length; i += 1) {
        out[i] = Object.hasOwn(val, i) ? cloneValue(val[i], depth + 1, seen) : undefined;
      }
      return out;
    }
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      Object.defineProperty(out, k, {
        value: cloneValue(v, depth + 1, seen),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  } finally {
    seen.delete(val);
  }
}

function isContainerUpdate(val) {
  return (
    val !== null &&
    typeof val === 'object' &&
    (val.kind === 'vector' || val.kind === 'map' || val.kind === 'set')
  );
}

// Pure accumulator applying sequential BaselinesMessage and DeltasMessage updates
// per object NetworkId with detached snapshots and revision gap tracking.
export class ObjectDeltaAccumulator {
  #objects = new Map();
  #maxObjects;
  #maxGaps;

  constructor({ maxObjects = MAX_CONTAINER_LENGTH, maxGaps = 256 } = {}) {
    this.#maxObjects = Number.isInteger(maxObjects) && maxObjects > 0 ? maxObjects : MAX_CONTAINER_LENGTH;
    this.#maxGaps = Number.isInteger(maxGaps) && maxGaps > 0 ? maxGaps : 256;
  }

  receive(packet) {
    const message = parseObjectMessage(packet);
    if (message) this.apply(message);
    return message;
  }

  apply(message) {
    if (!message || !message.supported || !message.fields || typeof message.fields !== 'object' || Array.isArray(message.fields)) {
      return false;
    }
    const targetKey = toIdKey(message.target);
    if (targetKey === null) return false;
    let record = this.#objects.get(targetKey);
    if (!record) {
      record = {
        id: targetKey,
        wireTag: message.wireTag,
        tagName: message.tagName,
        fields: new Map(),
        packages: new Map(),
        gaps: [],
      };
      this.#objects.set(targetKey, record);
      while (this.#objects.size > this.#maxObjects) {
        const oldestKey = this.#objects.keys().next().value;
        this.#objects.delete(oldestKey);
      }
    } else if (record.wireTag !== message.wireTag) {
      return false;
    }

    const pkgId = Number.isInteger(message.packageId) ? message.packageId : null;
    let pkgFields = null;
    if (pkgId !== null) {
      pkgFields = record.packages.get(pkgId);
      if (!pkgFields) {
        pkgFields = new Map();
        record.packages.set(pkgId, pkgFields);
      }
    }

    const entries = [];
    if (Array.isArray(message.updates)) {
      for (let i = 0; i < message.updates.length; i += 1) {
        if (!Object.hasOwn(message.updates, i)) continue;
        const u = message.updates[i];
        if (!u || typeof u !== 'object' || typeof u.name !== 'string') continue;
        entries.push([u.name, u.value]);
      }
    } else {
      for (const pair of Object.entries(message.fields)) entries.push(pair);
    }

    for (const [fieldName, value] of entries) {
      if (FORBIDDEN_KEYS.has(fieldName)) continue;
      if (isContainerUpdate(value)) {
        const current = pkgFields ? pkgFields.get(fieldName) : record.fields.get(fieldName);
        let merged;
        if (value.kind === 'vector') merged = mergeAutoDeltaVector(current, value);
        else if (value.kind === 'map') merged = mergeAutoDeltaMap(current, value);
        else merged = mergeAutoDeltaSet(current, value);

        if (merged.gap) {
          record.gaps.push({
            packageId: message.packageId,
            fieldName,
            expectedAfter: current?.revision ?? 0,
            received: value.revision,
          });
          if (record.gaps.length > this.#maxGaps) {
            record.gaps.splice(0, record.gaps.length - this.#maxGaps);
          }
        }
        const cloned = cloneValue(merged);
        if (pkgFields) pkgFields.set(fieldName, cloned);
        record.fields.set(fieldName, cloneValue(merged));
      } else {
        const cloned = cloneValue(value);
        if (pkgFields) pkgFields.set(fieldName, cloned);
        record.fields.set(fieldName, cloneValue(value));
      }
    }
    return true;
  }

  getObject(id) {
    const key = toIdKey(id);
    if (key === null) return null;
    const record = this.#objects.get(key);
    if (!record) return null;
    const fields = {};
    for (const [name, value] of record.fields) {
      if (FORBIDDEN_KEYS.has(name)) continue;
      Object.defineProperty(fields, name, {
        value: cloneValue(value),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    const packages = {};
    for (const [pkgId, pkgMap] of record.packages) {
      const pkgObj = {};
      for (const [name, value] of pkgMap) {
        if (FORBIDDEN_KEYS.has(name)) continue;
        Object.defineProperty(pkgObj, name, {
          value: cloneValue(value),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      Object.defineProperty(packages, String(pkgId), {
        value: pkgObj,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return {
      id: record.id,
      wireTag: record.wireTag,
      tagName: record.tagName,
      fields,
      packages,
      gaps: record.gaps.map((g) => ({ ...g })),
    };
  }

  listObjectIds() {
    return [...this.#objects.keys()];
  }

  removeObject(id) {
    const key = toIdKey(id);
    if (key === null) return false;
    return this.#objects.delete(key);
  }
}
