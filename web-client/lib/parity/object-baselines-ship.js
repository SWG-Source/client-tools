// Self-contained BaselinesMessage & DeltasMessage decoders for SWG Ship,
// ResourceContainer, Factory, Vehicle, and Static objects.
//
// All package schemas, field orders, container encodings, and TAGs verified
// directly against native/source/:
//   - BaselinesMessage.cpp:120-124, DeltasMessage.cpp:45-49
//   - AutoDeltaMap.h:350-430, 511-532; AutoDeltaPackedMap.h:83-94
//   - AutoDeltaSet.h:297-338; BitArray.cpp:344-392; StringIdArchive.cpp:24-39
//   - ClientObject.{h,cpp}:233-242, 278-295
//   - TangibleObject.{h,cpp}:298-312, 259-300
//   - ShipObject.{h,cpp}:416-495, 510-624 (TAG(S,H,I,P) -> wire 'PIHS')
//   - ResourceContainerObject.{h,cpp}:48-54, 61-71 (TAG(R,C,N,O) -> wire 'ONCR')
//   - FactoryObject.h:22 (inherits TangibleObject; TAG(F,C,Y,T) -> wire 'TYCF')
//   - VehicleObject.h:19 (inherits TangibleObject; TAG(V,E,H,O) -> wire 'OHEV')
//   - StaticObject.h:25 (inherits ClientObject; TAG(S,T,A,O) -> wire 'OATS')
//
// Note: FactoryCrate and UniverseObject (UNIO/OINU) have no add*Variable
// baseline registrations in clientGame/src/shared/object/.
import { opcode, Reader, LoginError } from '../login.js';
import { asBytes, readU32LE, readUtf8, readUtf16LE } from './_bytes.js';

export const SHIP_OBJECT_TAGS = Object.freeze({
  SHIP: 'PIHS', // ServerShipObjectTemplate_tag = TAG(S,H,I,P)
  RCNO: 'ONCR', // ServerResourceContainerObjectTemplate_tag = TAG(R,C,N,O)
  FCYT: 'TYCF', // ServerFactoryObjectTemplate_tag = TAG(F,C,Y,T)
  VEHO: 'OHEV', // ServerVehicleObjectTemplate_tag = TAG(V,E,H,O)
  STAO: 'OATS', // ServerStaticObjectTemplate_tag = TAG(S,T,A,O)
});

export const WIRE_TAG_TO_SHIP_OBJECT = Object.freeze(
  Object.fromEntries(Object.entries(SHIP_OBJECT_TAGS).map(([k, v]) => [v, k])),
);

export const BASELINE_PACKAGE_IDS = Object.freeze({
  CLIENT_SERVER: 1,
  SHARED: 3,
  CLIENT_SERVER_NP: 4,
  SHARED_NP: 6,
});

export const MAP_DELTA_CMDS = Object.freeze({
  ADD: 0,
  ERASE: 1,
  SET: 2,
});

export const SET_DELTA_CMDS = Object.freeze({
  ERASE: 0,
  INSERT: 1,
  CLEAR: 2,
});

const OPCODE_BASELINES = opcode('BaselinesMessage');
const OPCODE_DELTAS = opcode('DeltasMessage');
const MAX_CONTAINER_LENGTH = 4096;

function protocolError() {
  return new LoginError('protocol');
}

function toBytes(packet) {
  try {
    return asBytes(packet);
  } catch {
    throw protocolError();
  }
}

function remaining(r) {
  return r.packet.length - r.pos;
}

function readBoundedString(r) {
  const n = r.u16();
  const len = n === 65535 ? r.u32() : n;
  if (len > remaining(r)) throw protocolError();
  return readUtf8(r.take(len));
}

function readBoundedWide(r) {
  const chars = r.u32();
  const byteLen = chars * 2;
  if (byteLen > remaining(r)) throw protocolError();
  return readUtf16LE(r.take(byteLen));
}

// WasmWin32Types.h:49: typedef unsigned char boolean;
function readBoolean(r) {
  const b = r.byte();
  if (b !== 0 && b !== 1) throw protocolError();
  return b === 1;
}

function readVector3(r) {
  return { x: r.float(), y: r.float(), z: r.float() };
}

// StringIdArchive.cpp:24-39 (resets textIndex to 0, exposes wireTextIndex)
function readStringId(r) {
  const table = readBoundedString(r);
  const wireTextIndex = r.u32();
  const text = readBoundedString(r);
  return { table, textIndex: 0, wireTextIndex, text };
}

// BitArray.cpp:344-392
function readBitArray(r) {
  const numBytes = r.int();
  const numBits = r.int();
  if (numBytes < 0 || numBits < 0 || numBytes > MAX_CONTAINER_LENGTH) {
    throw protocolError();
  }
  if (numBytes === 0 || numBits === 0) {
    return { numBytes: 0, numBits: 0, bytes: new Uint8Array(0) };
  }
  if (numBytes < Math.ceil(numBits / 8) || numBytes > remaining(r)) {
    throw protocolError();
  }
  return { numBytes, numBits, bytes: Uint8Array.from(r.take(numBytes)) };
}

function readPair(readFirst, readSecond) {
  return (r) => ({ first: readFirst(r), second: readSecond(r) });
}

// AutoDeltaSet.h:297-338
function makeSetField(readValue, minItemBytes = 1) {
  return {
    kind: 'set',
    readBaseline(r) {
      const count = r.u32();
      const baselineCommandCount = r.u32();
      if (count > MAX_CONTAINER_LENGTH || count * minItemBytes > remaining(r)) {
        throw protocolError();
      }
      const items = new Array(count);
      for (let i = 0; i < count; i += 1) items[i] = readValue(r);
      return { baselineCommandCount, items };
    },
    readDelta(r) {
      const cmdCount = r.u32();
      const baselineCommandCount = r.u32();
      if (cmdCount > MAX_CONTAINER_LENGTH || cmdCount > remaining(r)) {
        throw protocolError();
      }
      const commands = new Array(cmdCount);
      for (let i = 0; i < cmdCount; i += 1) {
        const cmd = r.byte();
        if (cmd === SET_DELTA_CMDS.ERASE || cmd === SET_DELTA_CMDS.INSERT) {
          commands[i] = { cmd, value: readValue(r) };
        } else if (cmd === SET_DELTA_CMDS.CLEAR) {
          commands[i] = { cmd };
        } else {
          throw protocolError();
        }
      }
      return { baselineCommandCount, commands };
    },
  };
}

// AutoDeltaMap.h:350-430, 511-532
function makeMapField(readKey, readValue, minEntryBytes = 1) {
  return {
    kind: 'map',
    readBaseline(r) {
      const count = r.u32();
      const baselineCommandCount = r.u32();
      if (count > MAX_CONTAINER_LENGTH || count * (1 + minEntryBytes) > remaining(r)) {
        throw protocolError();
      }
      const entries = new Array(count);
      for (let i = 0; i < count; i += 1) {
        const cmd = r.byte();
        if (cmd !== MAP_DELTA_CMDS.ADD) throw protocolError();
        entries[i] = { key: readKey(r), value: readValue(r) };
      }
      return { baselineCommandCount, entries };
    },
    readDelta(r) {
      const cmdCount = r.u32();
      const baselineCommandCount = r.u32();
      if (cmdCount > MAX_CONTAINER_LENGTH || cmdCount * (1 + minEntryBytes) > remaining(r)) {
        throw protocolError();
      }
      const commands = new Array(cmdCount);
      for (let i = 0; i < cmdCount; i += 1) {
        const cmd = r.byte();
        if (
          cmd !== MAP_DELTA_CMDS.ADD &&
          cmd !== MAP_DELTA_CMDS.ERASE &&
          cmd !== MAP_DELTA_CMDS.SET
        ) {
          throw protocolError();
        }
        commands[i] = { cmd, key: readKey(r), value: readValue(r) };
      }
      return { baselineCommandCount, commands };
    },
  };
}

// AutoDeltaPackedMap.h:83-94: BOTH baseline and delta call AutoDeltaMap::pack/unpack
// (full map replacement, cmd MUST be ADD=0).
function makePackedMapField(readKey, readValue, minEntryBytes = 1) {
  const inner = makeMapField(readKey, readValue, minEntryBytes);
  return {
    kind: 'packedMap',
    readBaseline: inner.readBaseline,
    readDelta: inner.readBaseline,
  };
}

function makeScalarField(readValue, kind = 'scalar') {
  return { kind, readBaseline: readValue, readDelta: readValue };
}

const F = {
  u16: makeScalarField((r) => r.u16(), 'u16'),
  u32: makeScalarField((r) => r.u32(), 'u32'),
  i32: makeScalarField((r) => r.int(), 'i32'),
  f32: makeScalarField((r) => r.float(), 'f32'),
  boolean: makeScalarField(readBoolean, 'boolean'),
  id: makeScalarField((r) => r.id(), 'NetworkId'),
  string: makeScalarField(readBoundedString, 'string'),
  unicode: makeScalarField(readBoundedWide, 'Unicode'),
  stringId: makeScalarField(readStringId, 'StringId'),
  bitArray: makeScalarField(readBitArray, 'BitArray'),
};

const readTangibleEffect = readPair(
  readBoundedString,
  readPair(
    readBoundedString,
    readPair(readVector3, (r) => r.float()),
  ),
);

const readResourceTypeInfoPair = readPair(readBoundedWide, readBoundedString);

const field = (name, spec) => Object.freeze({ name, ...spec });

// ClientObject.cpp:233-242
const CLIENT_OBJECT_PKG_1 = [
  field('bankBalance', F.i32),
  field('cashBalance', F.i32),
];
const CLIENT_OBJECT_PKG_3 = [
  field('complexity', F.f32),
  field('nameStringId', F.stringId),
  field('objectName', F.unicode),
  field('volume', F.i32),
];
const CLIENT_OBJECT_PKG_4 = [];
const CLIENT_OBJECT_PKG_6 = [
  field('authServerProcessId', F.u32),
  field('descriptionStringId', F.stringId),
];

// TangibleObject.cpp:298-312
const TANGIBLE_OBJECT_PKG_1 = [...CLIENT_OBJECT_PKG_1];
const TANGIBLE_OBJECT_PKG_3 = [
  ...CLIENT_OBJECT_PKG_3,
  field('pvpFactionId', F.u32),
  field('pvpType', F.i32),
  field('appearanceData', F.string),
  field('components', makeSetField((r) => r.int(), 4)),
  field('condition', F.i32),
  field('count', F.i32),
  field('damageTaken', F.i32),
  field('maxHitPoints', F.i32),
  field('visible', F.boolean),
];
const TANGIBLE_OBJECT_PKG_4 = [...CLIENT_OBJECT_PKG_4];
const TANGIBLE_OBJECT_PKG_6 = [
  ...CLIENT_OBJECT_PKG_6,
  field('inCombat', F.boolean),
  field('passiveRevealPlayerCharacter', makeSetField((r) => r.id(), 8)),
  field('mapColorOverride', F.u32),
  field('accessList', makeSetField((r) => r.id(), 8)),
  field('guildAccessList', makeSetField((r) => r.int(), 4)),
  field('effectsMap', makeMapField(readBoundedString, readTangibleEffect, 20)),
];

const packedIntFloat = () => makePackedMapField((r) => r.int(), (r) => r.float(), 8);
const packedIntInt = () => makePackedMapField((r) => r.int(), (r) => r.int(), 8);
const packedIntU32 = () => makePackedMapField((r) => r.int(), (r) => r.u32(), 8);
const packedIntWide = () => makePackedMapField((r) => r.int(), readBoundedWide, 8);
const packedIntId = () => makePackedMapField((r) => r.int(), (r) => r.id(), 12);
const packedIdInt = () => makePackedMapField((r) => r.id(), (r) => r.int(), 12);

// ShipObject.cpp:416-495 & ShipObject.h:510-624
const SHIP_PKG_1 = [
  ...TANGIBLE_OBJECT_PKG_1,
  field('componentEfficiencyGeneral', packedIntFloat()),
  field('componentEfficiencyEnergy', packedIntFloat()),
  field('componentEnergyMaintenanceRequirement', packedIntFloat()),
  field('componentMass', packedIntFloat()),
  field('componentNames', packedIntWide()),
  field('componentCreators', packedIntId()),
  field('weaponDamageMaximum', packedIntFloat()),
  field('weaponDamageMinimum', packedIntFloat()),
  field('weaponEffectivenessShields', packedIntFloat()),
  field('weaponEffectivenessArmor', packedIntFloat()),
  field('weaponEnergyPerShot', packedIntFloat()),
  field('weaponRefireRate', packedIntFloat()),
  field('weaponAmmoCurrent', packedIntInt()),
  field('weaponAmmoMaximum', packedIntInt()),
  field('weaponAmmoType', packedIntU32()),
  field('chassisComponentMassMaximum', F.f32),
  field('shieldRechargeRate', F.f32),
  field('capacitorEnergyMaximum', F.f32),
  field('capacitorEnergyRechargeRate', F.f32),
  field('engineAccelerationRate', F.f32),
  field('engineDecelerationRate', F.f32),
  field('enginePitchAccelerationRate', F.f32),
  field('engineYawAccelerationRate', F.f32),
  field('engineRollAccelerationRate', F.f32),
  field('enginePitchRateMaximum', F.f32),
  field('engineYawRateMaximum', F.f32),
  field('engineRollRateMaximum', F.f32),
  field('engineSpeedMaximum', F.f32),
  field('reactorEnergyGenerationRate', F.f32),
  field('boosterEnergyMaximum', F.f32),
  field('boosterEnergyRechargeRate', F.f32),
  field('boosterEnergyConsumptionRate', F.f32),
  field('boosterAcceleration', F.f32),
  field('boosterSpeedMaximum', F.f32),
  field('droidInterfaceCommandSpeed', F.f32),
  field('installedDroidControlDevice', F.id),
  field('cargoHoldContentsMaximum', F.i32),
  field('cargoHoldContentsCurrent', F.i32),
  field('cargoHoldContents', packedIdInt()),
];

const SHIP_PKG_3 = [
  ...TANGIBLE_OBJECT_PKG_3,
  field('slideDampener', F.f32),
  field('currentChassisHitPoints', F.f32),
  field('maximumChassisHitPoints', F.f32),
  field('chassisType', F.u32),
  field('componentArmorHitpointsMaximum', packedIntFloat()),
  field('componentArmorHitpointsCurrent', packedIntFloat()),
  field('componentHitpointsCurrent', packedIntFloat()),
  field('componentHitpointsMaximum', packedIntFloat()),
  field('componentFlags', packedIntInt()),
  field('shieldHitpointsFrontMaximum', F.f32),
  field('shieldHitpointsBackMaximum', F.f32),
];

const SHIP_PKG_4 = [
  ...TANGIBLE_OBJECT_PKG_4,
  field('chassisComponentMassCurrent', F.f32),
  field('chassisSpeedMaximumModifier', F.f32),
  field('capacitorEnergyCurrent', F.f32),
  field('boosterEnergyCurrent', F.f32),
  field('weaponEfficiencyRefireRate', packedIntFloat()),
  field('cargoHoldContentsResourceTypeInfo', makeMapField((r) => r.id(), readResourceTypeInfoPair, 14)),
];

const SHIP_PKG_6 = [
  ...TANGIBLE_OBJECT_PKG_6,
  field('shipId', F.u16),
  field('shipActualAccelerationRate', F.f32),
  field('shipActualDecelerationRate', F.f32),
  field('shipActualPitchAccelerationRate', F.f32),
  field('shipActualYawAccelerationRate', F.f32),
  field('shipActualRollAccelerationRate', F.f32),
  field('shipActualPitchRateMaximum', F.f32),
  field('shipActualYawRateMaximum', F.f32),
  field('shipActualRollRateMaximum', F.f32),
  field('shipActualSpeedMaximum', F.f32),
  field('pilotLookAtTarget', F.id),
  field('pilotLookAtTargetSlot', F.i32),
  field('targetableSlotBitfield', F.bitArray),
  field('componentCrc', makeMapField((r) => r.int(), (r) => r.u32(), 8)),
  field('wingName', F.string),
  field('typeName', F.string),
  field('difficulty', F.string),
  field('faction', F.string),
  field('shieldHitpointsFrontCurrent', F.f32),
  field('shieldHitpointsBackCurrent', F.f32),
  field('guildId', F.i32),
];

// ResourceContainerObject.cpp:48-54 & ResourceContainerObject.h:61-71
const RCNO_PKG_3 = [
  ...TANGIBLE_OBJECT_PKG_3,
  field('quantity', F.i32),
  field('resourceType', F.id),
];

const RCNO_PKG_6 = [
  ...TANGIBLE_OBJECT_PKG_6,
  field('maxQuantity', F.i32),
  field('parentName', F.string),
  field('resourceName', F.unicode),
  field('resourceNameId', F.stringId),
];

export const SHIP_OBJECT_SCHEMAS = Object.freeze({
  SHIP: Object.freeze({
    1: Object.freeze(SHIP_PKG_1),
    3: Object.freeze(SHIP_PKG_3),
    4: Object.freeze(SHIP_PKG_4),
    6: Object.freeze(SHIP_PKG_6),
  }),
  RCNO: Object.freeze({
    1: Object.freeze(TANGIBLE_OBJECT_PKG_1),
    3: Object.freeze(RCNO_PKG_3),
    4: Object.freeze(TANGIBLE_OBJECT_PKG_4),
    6: Object.freeze(RCNO_PKG_6),
  }),
  FCYT: Object.freeze({
    1: Object.freeze(TANGIBLE_OBJECT_PKG_1),
    3: Object.freeze(TANGIBLE_OBJECT_PKG_3),
    4: Object.freeze(TANGIBLE_OBJECT_PKG_4),
    6: Object.freeze(TANGIBLE_OBJECT_PKG_6),
  }),
  VEHO: Object.freeze({
    1: Object.freeze(TANGIBLE_OBJECT_PKG_1),
    3: Object.freeze(TANGIBLE_OBJECT_PKG_3),
    4: Object.freeze(TANGIBLE_OBJECT_PKG_4),
    6: Object.freeze(TANGIBLE_OBJECT_PKG_6),
  }),
  STAO: Object.freeze({
    1: Object.freeze(CLIENT_OBJECT_PKG_1),
    3: Object.freeze(CLIENT_OBJECT_PKG_3),
    4: Object.freeze(CLIENT_OBJECT_PKG_4),
    6: Object.freeze(CLIENT_OBJECT_PKG_6),
  }),
});

function readEnvelope(packet, expectedOpcode) {
  const buf = toBytes(packet);
  const r = new Reader(buf);
  const memberCount = r.u16();
  const cmd = r.u32();
  if (cmd !== expectedOpcode || memberCount !== 5) throw protocolError();
  const target = r.id();
  const tagBytes = r.take(4);
  const wireTag = String.fromCharCode(tagBytes[0], tagBytes[1], tagBytes[2], tagBytes[3]);
  const packageId = r.byte();
  const payloadLen = r.u32();
  if (payloadLen > remaining(r)) throw protocolError();
  const payload = r.take(payloadLen);
  if (r.pos !== buf.length) throw protocolError();
  const objectType = Object.hasOwn(WIRE_TAG_TO_SHIP_OBJECT, wireTag) ? WIRE_TAG_TO_SHIP_OBJECT[wireTag] : null;
  return { target, wireTag, objectType, packageId, payload };
}

function getShipSchema(objectType, packageId) {
  if (!objectType || !Object.hasOwn(SHIP_OBJECT_SCHEMAS, objectType)) return null;
  const tagSchemas = SHIP_OBJECT_SCHEMAS[objectType];
  return Object.hasOwn(tagSchemas, packageId) ? tagSchemas[packageId] : null;
}

export function parseShipBaselinesMessage(packet) {
  const env = readEnvelope(packet, OPCODE_BASELINES);
  const schema = getShipSchema(env.objectType, env.packageId);
  if (!schema) {
    return { type: 'BaselinesMessage', ...env, decoded: false, fields: null };
  }
  const pr = new Reader(env.payload);
  const fieldCount = pr.u16();
  if (fieldCount > schema.length || (fieldCount === 0 && env.objectType === 'SHIP')) throw protocolError();
  const fields = Object.create(null);
  for (let i = 0; i < fieldCount; i += 1) {
    fields[schema[i].name] = schema[i].readBaseline(pr);
  }
  if (pr.pos !== env.payload.length) throw protocolError();
  return {
    type: 'BaselinesMessage',
    ...env,
    decoded: true,
    fieldCount,
    fields,
  };
}

export function parseShipDeltasMessage(packet) {
  const env = readEnvelope(packet, OPCODE_DELTAS);
  const schema = getShipSchema(env.objectType, env.packageId);
  if (!schema) {
    return { type: 'DeltasMessage', ...env, decoded: false, updates: null };
  }
  const pr = new Reader(env.payload);
  const updateCount = pr.u16();
  if (updateCount * 2 > env.payload.length - 2) throw protocolError();
  const updates = [];
  for (let i = 0; i < updateCount; i += 1) {
    const index = pr.u16();
    if (index >= schema.length) throw protocolError();
    const spec = schema[index];
    updates.push({ index, name: spec.name, kind: spec.kind, value: spec.readDelta(pr) });
  }
  if (pr.pos !== env.payload.length) throw protocolError();
  return {
    type: 'DeltasMessage',
    ...env,
    decoded: true,
    updateCount,
    updates,
  };
}

export function parseShipObjectMessage(packet) {
  const buf = toBytes(packet);
  if (buf.length < 6) throw protocolError();
  const cmd = readU32LE(buf, 2);
  if (cmd === OPCODE_BASELINES) return parseShipBaselinesMessage(buf);
  if (cmd === OPCODE_DELTAS) return parseShipDeltasMessage(buf);
  return null;
}
