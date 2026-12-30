// Extended Shared Object BaselinesMessage & DeltasMessage decoders for:
//   - BUIO (OIUB): BuildingObject 3/6
//   - GILD (DLIG): GuildObject 3/6
//   - WAYP (PYAW): ClientWaypointObject 3/6
//   - WEAO (OAEW): WeaponObject 3/6
//   - MISO (OSIM): ClientMissionObject 3/6
//   - INSO (OSNI): InstallationObject 3/6 + ClientInstallationSynchronizedUi (7)
//   - MSCO (OCSM): ManufactureSchematicObject 3/6 + ClientManufactureSchematicSynchronizedUi (7)
//
// Omitted (documented):
//   - HINO (ONIH): ServerHarvesterInstallationObjectTemplate exists in sharedTemplate,
//     but there is no HarvesterInstallationObject class under clientGame/src/shared/object/.
//     Its client mapping cannot be verified solely from native/source/.
//
// C++ references (relative to repository root):
//   - native/source/engine/client/library/clientGame/src/shared/object/
//       BuildingObject.{h,cpp}, GuildObject.{h,cpp}, ClientWaypointObject.{h,cpp},
//       WeaponObject.{h,cpp}, ClientMissionObject.{h,cpp}, InstallationObject.{h,cpp},
//       ManufactureSchematicObject.{h,cpp}, IntangibleObject.{h,cpp},
//       ClientObject.{h,cpp}, TangibleObject.{h,cpp}
//   - native/source/engine/client/library/clientGame/src/shared/synchronizedUi/
//       ClientInstallationSynchronizedUi.{h,cpp}, ClientManufactureSchematicSynchronizedUi.{h,cpp}
//   - native/source/engine/shared/library/sharedUtility/src/shared/LocationArchive.cpp
//   - native/source/engine/shared/library/sharedGame/src/shared/object/Waypoint.cpp

import { LoginError, Reader, opcode } from '../login.js';
import { asBytes, readI8 } from './_bytes.js';
import {
  BASELINE_PACKAGE_IDS,
  OBJECT_TAGS,
  WIRE_TAG_TO_NAME,
  decodeAutoDeltaMap,
  decodeAutoDeltaSet,
  decodeAutoDeltaVector,
} from './object-baselines.js';

const OPCODE_BASELINES = opcode('BaselinesMessage');
const OPCODE_DELTAS = opcode('DeltasMessage');
const MAX_LIST_LENGTH = 4096;

export const OMITTED_EXT_OBJECTS = Object.freeze({
  HINO: 'No HarvesterInstallationObject class exists under clientGame/src/shared/object/.',
});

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

// LocationArchive.cpp:20-25
function readLocation(r) {
  return {
    coordinates: readVector3(r),
    cell: r.id(),
    sceneIdCrc: r.u32(),
  };
}

// Waypoint.cpp:90-105
function readWaypoint(r) {
  return {
    appearanceNameCrc: r.u32(),
    location: readLocation(r),
    name: r.wide(),
    networkId: r.id(),
    color: r.byte(),
    active: readBool(r),
  };
}

function readStdVector(r, minItemBytes, readItem) {
  const count = r.int();
  if (count < 0 || count > MAX_LIST_LENGTH || count * minItemBytes > remaining(r)) {
    throw protocolError();
  }
  const out = new Array(count);
  for (let i = 0; i < count; i += 1) out[i] = readItem(r);
  return out;
}

function readStringIntPair(r) {
  return { key: r.text(), value: r.int() };
}

function readStringPair(r) {
  return { first: r.text(), second: r.text() };
}

function readEffectEntry(r) {
  return {
    effectName: r.text(),
    hardpoint: r.text(),
    offset: readVector3(r),
    scale: r.float(),
  };
}

function readHopperElement(r) {
  return { resourceId: r.id(), quantity: r.float() };
}

// --- Shared base package tables (mirroring ClientObject/IntangibleObject/TangibleObject) ---

const CLIENT_SHARED = [
  ['complexity', (r) => r.float()],
  ['nameStringId', readStringId],
  ['objectName', (r) => r.wide()],
  ['volume', (r) => r.int()],
];

const CLIENT_SHARED_NP = [
  ['authServerProcessId', (r) => r.u32()],
  ['descriptionStringId', readStringId],
];

const INTANGIBLE_SHARED = [
  ...CLIENT_SHARED,
  ['count', (r) => r.int()], // IntangibleObject.cpp:36
];

const TANGIBLE_SHARED = [
  ...CLIENT_SHARED,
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

const TANGIBLE_SHARED_NP = [
  ...CLIENT_SHARED_NP,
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

// --- Extended object schemas verified directly from C++ addSharedVariable / addToUiPackage ---

// BuildingObject.cpp adds zero additional variables beyond TangibleObject.
const BUIO_SHARED = TANGIBLE_SHARED;
const BUIO_SHARED_NP = TANGIBLE_SHARED_NP;

// GuildObject.cpp:65-71 (inherits UniverseObject -> ClientObject)
const GILD_SHARED = [
  ...CLIENT_SHARED,
  ['abbrevs', (r, d) => decodeAutoDeltaSet(r, d, (x) => x.text(), { minItemBytes: 2 })],
];

const stringIntPairKey = (p) => JSON.stringify([p.key, p.value]);
const stringPairKey = (p) => JSON.stringify([p.first, p.second]);
const stringIdKey = (sid) => JSON.stringify([sid.table, sid.key]);

const GILD_SHARED_NP = [
  ...CLIENT_SHARED_NP,
  [
    'gcwImperialScorePercentileThisGalaxy',
    (r, d) => decodeAutoDeltaMap(r, d, (x) => x.text(), (x) => x.int(), { minEntryBytes: 7 }),
  ],
  [
    'gcwGroupImperialScorePercentileThisGalaxy',
    (r, d) => decodeAutoDeltaMap(r, d, (x) => x.text(), (x) => x.int(), { minEntryBytes: 7 }),
  ],
  [
    'gcwImperialScorePercentileHistoryThisGalaxy',
    (r, d) => decodeAutoDeltaMap(r, d, readStringIntPair, (x) => x.int(), { minEntryBytes: 11, keyOf: stringIntPairKey }),
  ],
  [
    'gcwGroupImperialScorePercentileHistoryThisGalaxy',
    (r, d) => decodeAutoDeltaMap(r, d, readStringIntPair, (x) => x.int(), { minEntryBytes: 11, keyOf: stringIntPairKey }),
  ],
  [
    'gcwImperialScorePercentileOtherGalaxies',
    (r, d) => decodeAutoDeltaMap(r, d, readStringPair, (x) => x.int(), { minEntryBytes: 9, keyOf: stringPairKey }),
  ],
  [
    'gcwGroupImperialScorePercentileOtherGalaxies',
    (r, d) => decodeAutoDeltaMap(r, d, readStringPair, (x) => x.int(), { minEntryBytes: 9, keyOf: stringPairKey }),
  ],
];

// ClientWaypointObject.cpp:384-390 (note: location is first on wire, before active/cell)
const WAYP_SHARED = [
  ...INTANGIBLE_SHARED,
  ['location', readVector3],
  ['waypointActive', readBool],
  ['cell', (r) => r.id()],
  ['planetName', (r) => r.text()],
  ['regionName', (r) => r.wide()],
  ['waypointVisible', readBool],
  ['waypointColor', (r) => r.text()],
];

// WeaponObject.cpp:92-99
const WEAO_SHARED = [
  ...TANGIBLE_SHARED,
  ['attackSpeed', (r) => r.float()],
  ['accuracy', (r) => r.int()],
  ['minRange', (r) => r.float()],
  ['maxRange', (r) => r.float()],
  ['damageType', (r) => r.int()],
  ['elementalType', (r) => r.int()],
  ['elementalValue', (r) => r.int()],
];

const WEAO_SHARED_NP = [
  ...TANGIBLE_SHARED_NP,
  ['weaponType', (r) => r.int()],
];

// ClientMissionObject.cpp:109-120 (exact addSharedVariable order, different from .h)
const MISO_SHARED = [
  ...INTANGIBLE_SHARED,
  ['difficulty', (r) => r.int()],
  ['endLocation', readLocation],
  ['missionCreator', (r) => r.wide()],
  ['reward', (r) => r.int()],
  ['startLocation', readLocation],
  ['targetAppearanceCrc', (r) => r.u32()],
  ['description', readStringId],
  ['title', readStringId],
  ['status', (r) => r.int()],
  ['missionType', (r) => r.u32()],
  ['targetName', (r) => r.text()],
  ['waypoint', readWaypoint],
];

// InstallationObject.cpp:30-32
const INSO_SHARED = [
  ...TANGIBLE_SHARED,
  ['activated', readBool],
  ['power', (r) => r.float()],
  ['powerRate', (r) => r.float()],
];

// ClientInstallationSynchronizedUi.cpp:61-75 (package 7 / UI)
// Note: extractionRate order is max (int), cur (float), installed (float).
const INSO_UI = [
  ['resourcePoolsModified', (r) => r.byte()],
  ['resourcePools', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.id(), { minItemBytes: 8 })],
  ['resourceTypesId', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.id(), { minItemBytes: 8 })],
  ['resourceTypesName', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.text(), { minItemBytes: 2 })],
  ['resourceTypesParent', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.text(), { minItemBytes: 2 })],
  ['resourcePoolId', (r) => r.id()],
  ['active', (r) => r.byte()],
  ['extractionRateMax', (r) => r.int()],
  ['extractionRateCur', (r) => r.float()],
  ['extractionRateInstalled', (r) => r.float()],
  ['hopperContentsCur', (r) => r.float()],
  ['hopperContentsMax', (r) => r.int()],
  ['hopperContentsModified', (r) => r.byte()],
  ['hopperContents', (r, d) => decodeAutoDeltaVector(r, d, readHopperElement, { minItemBytes: 12 })],
  ['condition', readInt8],
];

// ManufactureSchematicObject.cpp:81-89 (exact addSharedVariable order)
const MSCO_SHARED = [
  ...INTANGIBLE_SHARED,
  ['attributes', (r, d) => decodeAutoDeltaMap(r, d, readStringId, (x) => x.float(), { minEntryBytes: 13, keyOf: stringIdKey })],
  ['itemsPerContainer', (r) => r.int()],
  ['manufactureTime', (r) => r.float()],
];

const MSCO_SHARED_NP = [
  ...CLIENT_SHARED_NP,
  ['appearanceData', (r) => r.text()],
  ['customAppearance', (r) => r.text()],
  ['draftSchematicSharedTemplate', (r) => r.u32()],
  ['isCrafting', readBool],
  ['schematicChangedSignal', (r) => r.byte()],
];

// ClientManufactureSchematicSynchronizedUi.cpp:51-71 (package 7 / UI)
const MSCO_UI = [
  ['slotName', (r, d) => decodeAutoDeltaVector(r, d, readStringId, { minItemBytes: 8 })],
  ['slotType', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.int(), { minItemBytes: 4 })],
  [
    'slotIngredient',
    (r, d) => decodeAutoDeltaVector(r, d, (x) => readStdVector(x, 8, (y) => y.id()), { minItemBytes: 4 }),
  ],
  [
    'slotIngredientCount',
    (r, d) => decodeAutoDeltaVector(r, d, (x) => readStdVector(x, 4, (y) => y.int()), { minItemBytes: 4 }),
  ],
  ['slotComplexity', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.float(), { minItemBytes: 4 })],
  ['slotDraftOption', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.int(), { minItemBytes: 4 })],
  ['slotDraftIndex', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.int(), { minItemBytes: 4 })],
  ['slotIngredientsChanged', (r) => r.byte()],
  ['attributeName', (r, d) => decodeAutoDeltaVector(r, d, readStringId, { minItemBytes: 8 })],
  ['attributeValue', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.float(), { minItemBytes: 4 })],
  ['minAttribute', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.float(), { minItemBytes: 4 })],
  ['maxAttribute', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.float(), { minItemBytes: 4 })],
  ['resourceMaxAttribute', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.float(), { minItemBytes: 4 })],
  ['customName', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.text(), { minItemBytes: 2 })],
  ['customIndex', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.int(), { minItemBytes: 4 })],
  ['customMinIndex', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.int(), { minItemBytes: 4 })],
  ['customMaxIndex', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.int(), { minItemBytes: 4 })],
  ['customChanged', (r) => r.byte()],
  ['experimentMod', (r) => r.float()],
  ['appearance', (r, d) => decodeAutoDeltaVector(r, d, (x) => x.text(), { minItemBytes: 2 })],
  ['ready', readBool],
];

export const EXT_OBJECT_SCHEMAS = Object.freeze({
  [OBJECT_TAGS.BUIO]: Object.freeze({
    [BASELINE_PACKAGE_IDS.SHARED]: BUIO_SHARED,
    [BASELINE_PACKAGE_IDS.SHARED_NP]: BUIO_SHARED_NP,
  }),
  [OBJECT_TAGS.GILD]: Object.freeze({
    [BASELINE_PACKAGE_IDS.SHARED]: GILD_SHARED,
    [BASELINE_PACKAGE_IDS.SHARED_NP]: GILD_SHARED_NP,
  }),
  [OBJECT_TAGS.WAYP]: Object.freeze({
    [BASELINE_PACKAGE_IDS.SHARED]: WAYP_SHARED,
    [BASELINE_PACKAGE_IDS.SHARED_NP]: CLIENT_SHARED_NP,
  }),
  [OBJECT_TAGS.WEAO]: Object.freeze({
    [BASELINE_PACKAGE_IDS.SHARED]: WEAO_SHARED,
    [BASELINE_PACKAGE_IDS.SHARED_NP]: WEAO_SHARED_NP,
  }),
  [OBJECT_TAGS.MISO]: Object.freeze({
    [BASELINE_PACKAGE_IDS.SHARED]: MISO_SHARED,
    [BASELINE_PACKAGE_IDS.SHARED_NP]: CLIENT_SHARED_NP,
  }),
  [OBJECT_TAGS.INSO]: Object.freeze({
    [BASELINE_PACKAGE_IDS.SHARED]: INSO_SHARED,
    [BASELINE_PACKAGE_IDS.SHARED_NP]: TANGIBLE_SHARED_NP,
    [BASELINE_PACKAGE_IDS.UI]: INSO_UI,
  }),
  [OBJECT_TAGS.MSCO]: Object.freeze({
    [BASELINE_PACKAGE_IDS.SHARED]: MSCO_SHARED,
    [BASELINE_PACKAGE_IDS.SHARED_NP]: MSCO_SHARED_NP,
    [BASELINE_PACKAGE_IDS.UI]: MSCO_UI,
  }),
});

function decodePackagePayload(wireTag, packageId, payloadBytes, delta) {
  if (!Object.hasOwn(EXT_OBJECT_SCHEMAS, wireTag)) return null;
  const tagSchemas = EXT_OBJECT_SCHEMAS[wireTag];
  if (!Object.hasOwn(tagSchemas, packageId)) return null;
  const schema = tagSchemas[packageId];

  const r = new Reader(payloadBytes);
  const count = r.u16();
  const fields = new Map();

  if (!delta) {
    if (count > schema.length) throw protocolError();
    for (let i = 0; i < count; i += 1) {
      const [name, readerFn] = schema[i];
      fields.set(name, readerFn(r, false));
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
    const value = readerFn(r, true);
    fields.set(name, value);
    updates.push({ fieldIndex, name, value });
  }
  if (r.pos !== payloadBytes.length) throw protocolError();
  return { fields: Object.fromEntries(fields), updates };
}

function parseEnvelope(packet, expectedCmd, delta) {
  const r = createReader(packet);
  const memberCount = r.u16();
  const cmd = r.u32();
  if (memberCount !== 5 || cmd !== expectedCmd) throw protocolError();
  const target = r.id();
  const tagBytes = r.take(4);
  const wireTag = String.fromCharCode(tagBytes[0], tagBytes[1], tagBytes[2], tagBytes[3]);
  const packageId = r.byte();
  const payloadLength = r.u32();
  const payloadBytes = r.take(payloadLength);
  if (r.pos !== r.packet.length) throw protocolError();
  const decoded = decodePackagePayload(wireTag, packageId, payloadBytes, delta);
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

export function parseExtBaselinesMessage(packet) {
  return parseEnvelope(packet, OPCODE_BASELINES, false);
}

export function parseExtDeltasMessage(packet) {
  return parseEnvelope(packet, OPCODE_DELTAS, true);
}

export function parseExtObjectMessage(packet) {
  const r = createReader(packet);
  r.u16();
  const cmd = r.u32();
  if (cmd === OPCODE_BASELINES) return parseExtBaselinesMessage(r.packet);
  if (cmd === OPCODE_DELTAS) return parseExtDeltasMessage(r.packet);
  return null;
}
