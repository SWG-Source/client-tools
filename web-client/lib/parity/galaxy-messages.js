// Galaxy, map, travel, mission, guild, GCW, who, cell-permission, region, and
// loop-time GameNetworkMessage decoders plus a pure GalaxyMapTravelModel.
//
// Wire layout follows native GameNetworkMessage (little-endian):
//   u16 memberCount (includes command CRC as member 1)
//   u32 opcode(wireMessageName)
//   ...fields in exact AutoByteStream::addVariable / Archive::get order.
//
// C++ references are relative to the repository root:
//   - native/source/engine/shared/library/sharedNetworkMessages/src/shared/clientGameServer/
//   - native/source/engine/shared/library/sharedNetworkMessages/src/shared/common/GenericValueTypeMessage.h
//   - native/source/engine/client/library/clientGame/src/shared/core/PlanetMapManagerClient.cpp
//   - native/source/engine/client/library/clientGame/src/shared/network/GameNetwork.cpp
//   - native/source/external/ours/library/archive/src/shared/Archive.h
//   - native/source/external/ours/library/archive/src/shared/AutoByteStream.h
//   - native/source/engine/shared/library/sharedMathArchive/src/shared/VectorArchive.h

import { LoginError, Reader, opcode } from '../login.js';
import { asBytes } from './_bytes.js';

export const GALAXY_MESSAGE_NAMES = Object.freeze([
  'GetMapLocationsResponseMessage',
  'GetSpecificMapLocationsResponseMessage',
  'PopulateMissionBrowserMessage',
  'EnterTicketPurchaseModeMessage',
  'PlanetTravelPointListResponse',
  'GuildResponseMessage',
  'GcwRegionsRsp',
  'GcwGroupsRsp',
  'WhoListMessage::MESSAGE_TYPE',
  'UpdateCellPermissionMessage',
  'MessageRegionListCircleResponse',
  'MessageRegionListRectResponse',
  'GalaxyLoopTimesResponse',
]);

// MapLocation::Flags (MapLocation.h:19-23).
export const MAP_LOCATION_FLAGS = Object.freeze({
  inactive: 0x01,
  active: 0x02,
});

const MAX_COLLECTION_LENGTH = 16384;
const MAX_TOTAL_MAP_ENTRIES = 65536;
const MIN_MAP_LOCATION_BYTES = 23; // id(8) + wideLen(4) + x(4) + y(4) + cat(1) + sub(1) + flags(1)
const MIN_STRING_BYTES = 2;
const MIN_WIDE_BYTES = 4;
const MIN_VECTOR_BYTES = 12; // 3 x float32
const MIN_INT_BYTES = 4;
const MIN_ID_BYTES = 8;
const MIN_BOOL_BYTES = 1;

const OPCODES = Object.freeze(
  Object.fromEntries(GALAXY_MESSAGE_NAMES.map((name) => [name, opcode(name)])),
);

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

function readHeader(packet, expectedName, expectedMembers) {
  const r = createReader(packet);
  const memberCount = r.u16();
  const cmd = r.u32();
  if (cmd !== OPCODES[expectedName] || memberCount !== expectedMembers) {
    throw protocolError();
  }
  return r;
}

function assertEnd(r) {
  if (r.pos !== r.packet.length) throw protocolError();
}

function remaining(r) {
  return r.packet.length - r.pos;
}

function readBool(r) {
  const b = r.byte();
  if (b !== 0 && b !== 1) throw protocolError();
  return b === 1;
}

function readCounted(r, count, minItemBytes, readItem, maxCount = MAX_COLLECTION_LENGTH) {
  if (!Number.isInteger(count) || count < 0 || count > maxCount) throw protocolError();
  if (count * minItemBytes > remaining(r)) throw protocolError();
  const out = new Array(count);
  for (let i = 0; i < count; i += 1) out[i] = readItem(r);
  return out;
}

// Archive::AutoArray<T> packs uint32 size (AutoByteStream.h:458-503).
function readAutoArray(r, minItemBytes, readItem, maxCount = MAX_COLLECTION_LENGTH) {
  return readCounted(r, r.u32(), minItemBytes, readItem, maxCount);
}

// Archive::get(std::vector<T>) packs int32 length (Archive.h:155-166).
function readStdVector(r, minItemBytes, readItem, maxCount = MAX_COLLECTION_LENGTH) {
  return readCounted(r, r.int(), minItemBytes, readItem, maxCount);
}

// Archive::get(std::map<K, V>) packs uint32 numKeys (Archive.h:216-229).
// Uses Map to avoid prototype-pollution issues with arbitrary wire keys.
function readStdMap(r, minEntryBytes, readKey, readValue, maxCount = MAX_COLLECTION_LENGTH) {
  const count = r.u32();
  if (count > maxCount || count * minEntryBytes > remaining(r)) throw protocolError();
  const map = new Map();
  for (let i = 0; i < count; i += 1) {
    const key = readKey(r);
    const value = readValue(r);
    map.set(key, value); // Archive::get(std::map) assigns target[k] = v (last wins).
  }
  return map;
}

// VectorArchive.h:38-43: 3 little-endian floats (x, y, z).
function readVector3(r) {
  return { x: r.float(), y: r.float(), z: r.float() };
}

// MapLocationArchive.cpp:21-30.
// Note: MapLocation::m_size exists on the C++ class (MapLocation.h:49) but is
// NOT serialized by Archive::get/put in MapLocationArchive.cpp.
function readMapLocation(r) {
  const locationId = r.id();
  const locationName = r.wide();
  const x = r.float();
  const y = r.float();
  const category = r.byte();
  const subCategory = r.byte();
  const flags = r.byte();
  return {
    locationId,
    locationName,
    x,
    y,
    category,
    subCategory,
    flags,
    inactive: (flags & MAP_LOCATION_FLAGS.inactive) !== 0,
    active: (flags & MAP_LOCATION_FLAGS.active) !== 0,
  };
}

function isDenseArray(value) {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) return false;
  }
  return true;
}

function isDenseObjectArray(value) {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i) || !value[i] || typeof value[i] !== 'object') return false;
  }
  return true;
}

function cloneMapLocation(loc) {
  return { ...loc };
}

// 1. GetMapLocationsResponseMessage.{h,cpp}
// Members (8): cmd, planetName, static[], dynamic[], persist[], versionStatic, versionDynamic, versionPersist.
export function parseGetMapLocationsResponseMessage(packet) {
  const r = readHeader(packet, 'GetMapLocationsResponseMessage', 8);
  const planetName = r.text();
  const mapLocationsStatic = readAutoArray(r, MIN_MAP_LOCATION_BYTES, readMapLocation);
  const mapLocationsDynamic = readAutoArray(r, MIN_MAP_LOCATION_BYTES, readMapLocation);
  const mapLocationsPersist = readAutoArray(r, MIN_MAP_LOCATION_BYTES, readMapLocation);
  const versionStatic = r.int();
  const versionDynamic = r.int();
  const versionPersist = r.int();
  assertEnd(r);
  return {
    type: 'GetMapLocationsResponseMessage',
    planetName,
    mapLocationsStatic,
    mapLocationsDynamic,
    mapLocationsPersist,
    versionStatic,
    versionDynamic,
    versionPersist,
  };
}

// 2. GetSpecificMapLocationsResponseMessage (PlanetMapManagerClient.cpp:132-138)
// GenericValueTypeMessage<std::vector<std::pair<std::string, MapLocation>>>
export function parseGetSpecificMapLocationsResponseMessage(packet) {
  const r = readHeader(packet, 'GetSpecificMapLocationsResponseMessage', 2);
  const entries = readStdVector(r, MIN_STRING_BYTES + MIN_MAP_LOCATION_BYTES, (reader) => ({
    planetName: reader.text(),
    location: readMapLocation(reader),
  }));
  assertEnd(r);
  return {
    type: 'GetSpecificMapLocationsResponseMessage',
    entries,
  };
}

// 3. PopulateMissionBrowserMessage.{h,cpp}
// Members (2): cmd, AutoArray<NetworkId>.
export function parsePopulateMissionBrowserMessage(packet) {
  const r = readHeader(packet, 'PopulateMissionBrowserMessage', 2);
  const missions = readAutoArray(r, MIN_ID_BYTES, (reader) => reader.id());
  assertEnd(r);
  return {
    type: 'PopulateMissionBrowserMessage',
    missions,
  };
}

// 4. EnterTicketPurchaseModeMessage.{h,cpp}
// Members (4): cmd, planetName, travelPointName, instantTravel (bool).
export function parseEnterTicketPurchaseModeMessage(packet) {
  const r = readHeader(packet, 'EnterTicketPurchaseModeMessage', 4);
  const planetName = r.text();
  const travelPointName = r.text();
  const instantTravel = readBool(r);
  assertEnd(r);
  return {
    type: 'EnterTicketPurchaseModeMessage',
    planetName,
    travelPointName,
    instantTravel,
  };
}

// 5. PlanetTravelPointListResponse.{h,cpp}
// Members (6): cmd, planetName, name[], point[](Vector), cost[](int), interplanetary[](bool).
// Note: m_sequenceId is declared in the header but commented out in addVariable() (cpp:38,57).
export function parsePlanetTravelPointListResponse(packet) {
  const r = readHeader(packet, 'PlanetTravelPointListResponse', 6);
  const planetName = r.text();
  const travelPointNameList = readAutoArray(r, MIN_STRING_BYTES, (reader) => reader.text());
  const travelPointPointList = readAutoArray(r, MIN_VECTOR_BYTES, readVector3);
  const travelPointCostList = readAutoArray(r, MIN_INT_BYTES, (reader) => reader.int());
  const travelPointInterplanetaryList = readAutoArray(r, MIN_BOOL_BYTES, readBool);
  assertEnd(r);

  const count = travelPointNameList.length;
  if (
    travelPointPointList.length !== count ||
    travelPointCostList.length !== count ||
    travelPointInterplanetaryList.length !== count
  ) {
    throw protocolError();
  }

  return {
    type: 'PlanetTravelPointListResponse',
    planetName,
    travelPointNameList,
    travelPointPointList,
    travelPointCostList,
    travelPointInterplanetaryList,
  };
}

// 6. GuildResponseMessage.{h,cpp}
// Members (4): cmd, targetId (NetworkId), guildName, memberTitle.
export function parseGuildResponseMessage(packet) {
  const r = readHeader(packet, 'GuildResponseMessage', 4);
  const targetId = r.id();
  const guildName = r.text();
  const memberTitle = r.text();
  assertEnd(r);
  return {
    type: 'GuildResponseMessage',
    targetId,
    guildName,
    memberTitle,
  };
}

// 7. GcwRegionsRsp (GameNetwork.cpp:232-237)
// GenericValueTypeMessage<std::map<std::string, std::map<std::string, std::pair<std::pair<float, float>, float>>>>
// Outer key: planet name; inner key: region name; value: ((x, z), size).
export function parseGcwRegionsRsp(packet) {
  const r = readHeader(packet, 'GcwRegionsRsp', 2);
  let totalEntries = 0;
  const regions = readStdMap(
    r,
    MIN_STRING_BYTES + 4,
    (reader) => reader.text(),
    (reader) =>
      readStdMap(
        reader,
        MIN_STRING_BYTES + 12,
        (inR) => {
          totalEntries += 1;
          if (totalEntries > MAX_TOTAL_MAP_ENTRIES) throw protocolError();
          return inR.text();
        },
        (inR) => ({
          x: inR.float(),
          z: inR.float(),
          size: inR.float(),
        }),
      ),
  );
  assertEnd(r);
  return {
    type: 'GcwRegionsRsp',
    regions,
  };
}

// 8. GcwGroupsRsp (GameNetwork.cpp:238-243)
// GenericValueTypeMessage<std::map<std::string, std::map<std::string, int>>>
export function parseGcwGroupsRsp(packet) {
  const r = readHeader(packet, 'GcwGroupsRsp', 2);
  let totalEntries = 0;
  const groups = readStdMap(
    r,
    MIN_STRING_BYTES + 4,
    (reader) => reader.text(),
    (reader) =>
      readStdMap(
        reader,
        MIN_STRING_BYTES + MIN_INT_BYTES,
        (inR) => {
          totalEntries += 1;
          if (totalEntries > MAX_TOTAL_MAP_ENTRIES) throw protocolError();
          return inR.text();
        },
        (inR) => inR.int(),
      ),
  );
  assertEnd(r);
  return {
    type: 'GcwGroupsRsp',
    groups,
  };
}

// 9. WhoListMessage.{h,cpp}
// Wire opcode name is literally "WhoListMessage::MESSAGE_TYPE" (WhoListMessage.cpp:15).
// Members (2): cmd, AutoArray<Unicode::String>.
export function parseWhoListMessage(packet) {
  const r = readHeader(packet, 'WhoListMessage::MESSAGE_TYPE', 2);
  const data = readAutoArray(r, MIN_WIDE_BYTES, (reader) => reader.wide());
  assertEnd(r);
  return {
    type: 'WhoListMessage::MESSAGE_TYPE',
    data,
  };
}

// 10. UpdateCellPermissionMessage.{h,cpp}
// Members (3): cmd, allowed (bool), target (NetworkId).
// Note: wire order is (allowed, target), reversed from ctor args (sourceObject, allowed).
export function parseUpdateCellPermissionMessage(packet) {
  const r = readHeader(packet, 'UpdateCellPermissionMessage', 3);
  const allowed = readBool(r);
  const target = r.id();
  assertEnd(r);
  return {
    type: 'UpdateCellPermissionMessage',
    allowed,
    target,
  };
}

// 11. MessageRegionListCircleResponse.{h,cpp}
// Members (14): cmd, name(wide), planet(str), worldX, worldZ, pvp, buildable,
// spawnable, mission, municipal, geographical, minDifficulty, maxDifficulty, radius.
export function parseMessageRegionListCircleResponse(packet) {
  const r = readHeader(packet, 'MessageRegionListCircleResponse', 14);
  const name = r.wide();
  const planet = r.text();
  const worldX = r.float();
  const worldZ = r.float();
  const pvp = r.int();
  const buildable = r.int();
  const spawnable = r.int();
  const mission = r.int();
  const municipal = r.int();
  const geographical = r.int();
  const minDifficulty = r.int();
  const maxDifficulty = r.int();
  const radius = r.float();
  assertEnd(r);
  return {
    type: 'MessageRegionListCircleResponse',
    shape: 'circle',
    name,
    planet,
    worldX,
    worldZ,
    pvp,
    buildable,
    spawnable,
    mission,
    municipal,
    geographical,
    minDifficulty,
    maxDifficulty,
    radius,
  };
}

// 12. MessageRegionListRectResponse.{h,cpp}
// Members (16): cmd, name(wide), planet(str), worldX, worldZ, pvp, buildable,
// spawnable, mission, municipal, geographical, minDifficulty, maxDifficulty,
// radius(float — present on wire per cpp:40,76 despite no getter), urWorldX, urWorldZ.
export function parseMessageRegionListRectResponse(packet) {
  const r = readHeader(packet, 'MessageRegionListRectResponse', 16);
  const name = r.wide();
  const planet = r.text();
  const worldX = r.float();
  const worldZ = r.float();
  const pvp = r.int();
  const buildable = r.int();
  const spawnable = r.int();
  const mission = r.int();
  const municipal = r.int();
  const geographical = r.int();
  const minDifficulty = r.int();
  const maxDifficulty = r.int();
  const radius = r.float();
  const urWorldX = r.float();
  const urWorldZ = r.float();
  assertEnd(r);
  return {
    type: 'MessageRegionListRectResponse',
    shape: 'rect',
    name,
    planet,
    worldX,
    worldZ,
    pvp,
    buildable,
    spawnable,
    mission,
    municipal,
    geographical,
    minDifficulty,
    maxDifficulty,
    radius,
    urWorldX,
    urWorldZ,
  };
}

// 13. GalaxyLoopTimesResponse.{h,cpp}
// Members (3): cmd, currentFrameMilliseconds (u32), lastFrameMilliseconds (u32).
// Note: wire order is (current, last), reversed from ctor args (last, current).
// unsigned long is 4 bytes on the wire (Archive.h:35-47).
export function parseGalaxyLoopTimesResponse(packet) {
  const r = readHeader(packet, 'GalaxyLoopTimesResponse', 3);
  const currentFrameMilliseconds = r.u32();
  const lastFrameMilliseconds = r.u32();
  assertEnd(r);
  return {
    type: 'GalaxyLoopTimesResponse',
    currentFrameMilliseconds,
    lastFrameMilliseconds,
  };
}

const PARSERS_BY_OPCODE = new Map([
  [OPCODES.GetMapLocationsResponseMessage, parseGetMapLocationsResponseMessage],
  [OPCODES.GetSpecificMapLocationsResponseMessage, parseGetSpecificMapLocationsResponseMessage],
  [OPCODES.PopulateMissionBrowserMessage, parsePopulateMissionBrowserMessage],
  [OPCODES.EnterTicketPurchaseModeMessage, parseEnterTicketPurchaseModeMessage],
  [OPCODES.PlanetTravelPointListResponse, parsePlanetTravelPointListResponse],
  [OPCODES.GuildResponseMessage, parseGuildResponseMessage],
  [OPCODES.GcwRegionsRsp, parseGcwRegionsRsp],
  [OPCODES.GcwGroupsRsp, parseGcwGroupsRsp],
  [OPCODES['WhoListMessage::MESSAGE_TYPE'], parseWhoListMessage],
  [OPCODES.UpdateCellPermissionMessage, parseUpdateCellPermissionMessage],
  [OPCODES.MessageRegionListCircleResponse, parseMessageRegionListCircleResponse],
  [OPCODES.MessageRegionListRectResponse, parseMessageRegionListRectResponse],
  [OPCODES.GalaxyLoopTimesResponse, parseGalaxyLoopTimesResponse],
]);

export function parseGalaxyMessage(packet) {
  const r = createReader(packet);
  r.u16(); // memberCount checked by target parser
  const cmd = r.u32();
  const parser = PARSERS_BY_OPCODE.get(cmd);
  if (!parser) return null;
  return parser(r.packet);
}

function toKey(id) {
  if (typeof id === 'string' || typeof id === 'number' || typeof id === 'bigint') {
    return String(id);
  }
  return null;
}

function clampLimit(value, fallback, max = 65536) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(Math.floor(value), max));
}

function setBounded(map, key, value, maxSize) {
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

function pointInRegion(region, x, z) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
  if (region.shape === 'circle') {
    if (
      !Number.isFinite(region.radius) ||
      region.radius < 0 ||
      !Number.isFinite(region.worldX) ||
      !Number.isFinite(region.worldZ)
    ) {
      return false;
    }
    const dx = x - region.worldX;
    const dz = z - region.worldZ;
    return Math.hypot(dx, dz) <= region.radius;
  }
  if (region.shape === 'rect') {
    if (
      !Number.isFinite(region.worldX) ||
      !Number.isFinite(region.urWorldX) ||
      !Number.isFinite(region.worldZ) ||
      !Number.isFinite(region.urWorldZ)
    ) {
      return false;
    }
    const minX = Math.min(region.worldX, region.urWorldX);
    const maxX = Math.max(region.worldX, region.urWorldX);
    const minZ = Math.min(region.worldZ, region.urWorldZ);
    const maxZ = Math.max(region.worldZ, region.urWorldZ);
    return x >= minX && x <= maxX && z >= minZ && z <= maxZ;
  }
  return false;
}

function rebuildCategoryIndex(planetState) {
  const byCategory = new Map();
  for (const [layer, list] of [
    ['static', planetState.staticLocations],
    ['dynamic', planetState.dynamicLocations],
    ['persist', planetState.persistLocations],
  ]) {
    for (const loc of list) {
      let bucket = byCategory.get(loc.category);
      if (!bucket) {
        bucket = [];
        byCategory.set(loc.category, bucket);
      }
      bucket.push({ ...loc, layer });
    }
  }
  planetState.byCategory = byCategory;
}

function clonePlainValue(value, depth = 0, seen = new Set()) {
  if (value === null || typeof value !== 'object') return value;
  if (depth > 16 || seen.has(value)) return null;
  if (value instanceof Uint8Array) {
    try {
      return asBytes(value, { copy: true });
    } catch {
      throw new LoginError('invalid');
    }
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out = new Array(value.length);
      for (let i = 0; i < value.length; i += 1) {
        if (Object.hasOwn(value, i)) out[i] = clonePlainValue(value[i], depth + 1, seen);
      }
      return out;
    }
    if (value instanceof Map) {
      const m = new Map();
      for (const [k, v] of value) m.set(clonePlainValue(k, depth + 1, seen), clonePlainValue(v, depth + 1, seen));
      return m;
    }
    if (value instanceof Set) {
      return new Set([...value].map((item) => clonePlainValue(item, depth + 1, seen)));
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      Object.defineProperty(out, k, {
        value: clonePlainValue(v, depth + 1, seen),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function cloneNestedMap(outerMap, cloneLeaf) {
  const copy = new Map();
  for (const [outerKey, innerMap] of outerMap) {
    const innerCopy = new Map();
    for (const [innerKey, value] of innerMap) {
      innerCopy.set(innerKey, cloneLeaf(value));
    }
    copy.set(outerKey, innerCopy);
  }
  return copy;
}

// Pure client-side projection model for the 13 Tier-6 galaxy messages.
// Uses Maps internally so arbitrary wire strings cannot pollute Object.prototype.
export class GalaxyMapTravelModel {
  #maxEntries;
  #planets = new Map();
  #specificLocations = new Map();
  #travelPoints = new Map();
  #ticketPurchaseMode = null;
  #missions = [];
  #guilds = new Map();
  #gcwRegions = new Map();
  #gcwGroups = new Map();
  #whoList = [];
  #cellPermissions = new Map();
  #regions = new Map();
  #loopTimes = null;

  constructor(options) {
    const { maxEntries = 4096 } = options && typeof options === 'object' ? options : {};
    this.#maxEntries = clampLimit(maxEntries, 4096);
  }

  receive(packet) {
    const message = parseGalaxyMessage(packet);
    if (message) this.apply(message);
    return message;
  }

  apply(message) {
    if (!message || typeof message !== 'object') return false;
    switch (message.type) {
      case 'GetMapLocationsResponseMessage': {
        const existing = this.#planets.get(message.planetName);
        const state = existing ?? {
          staticLocations: [],
          dynamicLocations: [],
          persistLocations: [],
          versionStatic: null,
          versionDynamic: null,
          versionPersist: null,
          byCategory: new Map(),
        };
        let changed = !existing;
        const needStatic =
          !existing ||
          message.versionStatic === 0 ||
          message.versionStatic !== state.versionStatic;
        const needDynamic =
          !existing ||
          message.versionDynamic === 0 ||
          message.versionDynamic !== state.versionDynamic;
        const needPersist =
          !existing ||
          message.versionPersist === 0 ||
          message.versionPersist !== state.versionPersist;
        if (
          (needStatic && !isDenseObjectArray(message.mapLocationsStatic)) ||
          (needDynamic && !isDenseObjectArray(message.mapLocationsDynamic)) ||
          (needPersist && !isDenseObjectArray(message.mapLocationsPersist))
        ) {
          return false;
        }
        // PlanetMapManagerClient.cpp:79: version 0 forces an update.
        if (needStatic) {
          state.staticLocations = message.mapLocationsStatic.map(cloneMapLocation);
          state.versionStatic = message.versionStatic;
          changed = true;
        }
        if (needDynamic) {
          state.dynamicLocations = message.mapLocationsDynamic.map(cloneMapLocation);
          state.versionDynamic = message.versionDynamic;
          changed = true;
        }
        if (needPersist) {
          state.persistLocations = message.mapLocationsPersist.map(cloneMapLocation);
          state.versionPersist = message.versionPersist;
          changed = true;
        }
        if (changed) {
          rebuildCategoryIndex(state);
          setBounded(this.#planets, message.planetName, state, this.#maxEntries);
        }
        return true;
      }
      case 'GetSpecificMapLocationsResponseMessage': {
        if (!Array.isArray(message.entries)) return false;
        // PlanetMapManagerClient::receiveGcwEntries clears before inserting.
        const next = new Map();
        for (let i = 0; i < message.entries.length; i += 1) {
          if (!Object.hasOwn(message.entries, i)) return false;
          const entry = message.entries[i];
          if (!entry || typeof entry !== 'object' || !entry.location || typeof entry.location !== 'object') {
            return false;
          }
          next.set(entry.planetName, cloneMapLocation(entry.location));
        }
        this.#specificLocations = next;
        return true;
      }
      case 'PopulateMissionBrowserMessage': {
        if (!isDenseArray(message.missions)) return false;
        this.#missions = [...message.missions];
        return true;
      }
      case 'EnterTicketPurchaseModeMessage': {
        this.#ticketPurchaseMode = {
          planetName: message.planetName,
          travelPointName: message.travelPointName,
          instantTravel: Boolean(message.instantTravel),
        };
        return true;
      }
      case 'PlanetTravelPointListResponse': {
        if (
          !isDenseArray(message.travelPointNameList) ||
          !isDenseArray(message.travelPointPointList) ||
          !isDenseArray(message.travelPointCostList) ||
          !isDenseArray(message.travelPointInterplanetaryList)
        ) {
          return false;
        }
        const n = message.travelPointNameList.length;
        if (
          message.travelPointPointList.length !== n ||
          message.travelPointCostList.length !== n ||
          message.travelPointInterplanetaryList.length !== n
        ) {
          return false;
        }
        const points = message.travelPointNameList.map((name, i) => ({
          name,
          position: clonePlainValue(message.travelPointPointList[i]),
          cost: message.travelPointCostList[i],
          interplanetary: Boolean(message.travelPointInterplanetaryList[i]),
        }));
        setBounded(this.#travelPoints, message.planetName, points, this.#maxEntries);
        return true;
      }
      case 'GuildResponseMessage': {
        setBounded(
          this.#guilds,
          message.targetId,
          {
            targetId: message.targetId,
            guildName: message.guildName,
            memberTitle: message.memberTitle,
          },
          this.#maxEntries,
        );
        return true;
      }
      case 'GcwRegionsRsp': {
        if (!(message.regions instanceof Map)) return false;
        this.#gcwRegions = cloneNestedMap(message.regions, (value) => clonePlainValue(value));
        return true;
      }
      case 'GcwGroupsRsp': {
        if (!(message.groups instanceof Map)) return false;
        this.#gcwGroups = cloneNestedMap(message.groups, (value) => clonePlainValue(value));
        return true;
      }
      case 'WhoListMessage::MESSAGE_TYPE': {
        if (!isDenseArray(message.data)) return false;
        this.#whoList = [...message.data];
        return true;
      }
      case 'UpdateCellPermissionMessage': {
        setBounded(this.#cellPermissions, message.target, Boolean(message.allowed), this.#maxEntries);
        return true;
      }
      case 'MessageRegionListCircleResponse':
      case 'MessageRegionListRectResponse': {
        const key = `${message.planet}\0${message.shape}\0${message.name}`;
        setBounded(this.#regions, key, clonePlainValue(message), this.#maxEntries);
        return true;
      }
      case 'GalaxyLoopTimesResponse': {
        this.#loopTimes = {
          currentFrameMilliseconds: message.currentFrameMilliseconds,
          lastFrameMilliseconds: message.lastFrameMilliseconds,
        };
        return true;
      }
      default:
        return false;
    }
  }

  getMapLocations(planetName, category) {
    const state = this.#planets.get(planetName);
    if (!state) return [];
    if (category !== undefined) {
      const bucket = state.byCategory.get(category);
      return bucket ? bucket.map(cloneMapLocation) : [];
    }
    const all = [];
    for (const bucket of state.byCategory.values()) {
      for (const loc of bucket) all.push(cloneMapLocation(loc));
    }
    return all;
  }

  getMapVersions(planetName) {
    const state = this.#planets.get(planetName);
    if (!state) return null;
    return {
      versionStatic: state.versionStatic,
      versionDynamic: state.versionDynamic,
      versionPersist: state.versionPersist,
    };
  }

  getSpecificMapLocation(planetName) {
    const loc = this.#specificLocations.get(planetName);
    return loc ? cloneMapLocation(loc) : null;
  }

  getTravelPoints(planetName) {
    const points = this.#travelPoints.get(planetName);
    return points ? points.map((p) => ({ ...p, position: clonePlainValue(p.position) })) : [];
  }

  findTravelPoint(planetName, travelPointName) {
    const points = this.#travelPoints.get(planetName);
    if (!points) return null;
    const hit = points.find((p) => p.name === travelPointName);
    return hit ? { ...hit, position: clonePlainValue(hit.position) } : null;
  }

  getTicketPurchaseMode() {
    return this.#ticketPurchaseMode ? { ...this.#ticketPurchaseMode } : null;
  }

  getMissions() {
    return [...this.#missions];
  }

  getGuild(targetId) {
    const key = toKey(targetId);
    if (key === null) return null;
    const entry = this.#guilds.get(key);
    return entry ? { ...entry } : null;
  }

  getGcwRegions(planetName) {
    if (planetName !== undefined) {
      const planetMap = this.#gcwRegions.get(planetName);
      if (!planetMap) return [];
      const out = [];
      for (const [name, value] of planetMap) {
        out.push({ name, ...clonePlainValue(value) });
      }
      return out;
    }
    return cloneNestedMap(this.#gcwRegions, (value) => clonePlainValue(value));
  }

  gcwRegionsContaining(planetName, x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return [];
    const planetMap = this.#gcwRegions.get(planetName);
    if (!planetMap) return [];
    const hits = [];
    for (const [name, value] of planetMap) {
      if (
        !Number.isFinite(value.size) ||
        value.size < 0 ||
        !Number.isFinite(value.x) ||
        !Number.isFinite(value.z)
      ) {
        continue;
      }
      const dx = x - value.x;
      const dz = z - value.z;
      if (Math.hypot(dx, dz) <= value.size) {
        hits.push({ name, ...clonePlainValue(value) });
      }
    }
    return hits;
  }

  getGcwGroups(groupName) {
    if (groupName !== undefined) {
      const inner = this.#gcwGroups.get(groupName);
      if (!inner) return new Map();
      const copy = new Map();
      for (const [k, v] of inner) copy.set(clonePlainValue(k), clonePlainValue(v));
      return copy;
    }
    return cloneNestedMap(this.#gcwGroups, (value) => clonePlainValue(value));
  }

  getWhoList() {
    return [...this.#whoList];
  }

  getCellPermission(targetId) {
    const key = toKey(targetId);
    if (key === null) return null;
    return this.#cellPermissions.has(key) ? this.#cellPermissions.get(key) : null;
  }

  getRegions(planetName) {
    const out = [];
    for (const region of this.#regions.values()) {
      if (planetName === undefined || region.planet === planetName) {
        out.push(clonePlainValue(region));
      }
    }
    return out;
  }

  regionsContaining(planetName, x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return [];
    const hits = [];
    for (const region of this.#regions.values()) {
      if (region.planet === planetName && pointInRegion(region, x, z)) {
        hits.push(clonePlainValue(region));
      }
    }
    return hits;
  }

  getLoopTimes() {
    return this.#loopTimes ? { ...this.#loopTimes } : null;
  }

  snapshot() {
    return {
      planets: [...this.#planets.keys()],
      specificLocationsCount: this.#specificLocations.size,
      travelPlanets: [...this.#travelPoints.keys()],
      ticketPurchaseMode: this.getTicketPurchaseMode(),
      missionCount: this.#missions.length,
      guildCount: this.#guilds.size,
      gcwRegionPlanets: [...this.#gcwRegions.keys()],
      gcwGroupKeys: [...this.#gcwGroups.keys()],
      whoCount: this.#whoList.length,
      cellPermissionCount: this.#cellPermissions.size,
      regionCount: this.#regions.size,
      loopTimes: this.getLoopTimes(),
    };
  }
}
