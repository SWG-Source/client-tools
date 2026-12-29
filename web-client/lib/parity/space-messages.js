// SWG space GameNetworkMessage wire codecs and pure SpaceFlightTracker.
// Browser/Node-safe ESM; follows little-endian GameNetworkMessage framing:
//   u16 memberCount (1 + number of AutoByteStream variables)
//   u32 opcode(messageName) (non-reflected CRC32 via login.js opcode())
//   ...fields in exact Archive::put/get order.
//
// C++ references (under native/source/engine/shared/library/):
//   sharedNetworkMessages/src/shared/clientGameServer/HyperspaceMessage.{h,cpp}
//   sharedNetworkMessages/src/shared/clientGameServer/ShipUpdateTransformMessage.{h,cpp}
//   sharedNetworkMessages/src/shared/clientGameServer/ShipUpdateTransformCollisionMessage.{h,cpp}
//   sharedNetworkMessages/src/shared/clientGameServer/CreateMissileMessage.{h,cpp}
//   sharedNetworkMessages/src/shared/clientGameServer/UpdateMissileMessage.{h,cpp}
//   sharedNetworkMessages/src/shared/clientGameServer/CreateNebulaLightningMessage.{h,cpp}
//   sharedNetworkMessages/src/shared/clientGameServer/NebulaLightningData.{h,cpp}
//   sharedNetworkMessages/src/shared/clientGameServer/DestroyShipMessage.{h,cpp}
//   sharedNetworkMessages/src/shared/clientGameServer/DestroyShipComponentMessage.{h,cpp}
//   sharedUtility/src/shared/PackedTransform.h
//   sharedUtility/src/shared/PackedQuaternion.h
//   sharedUtility/src/shared/PackedPosition.h
//   sharedUtility/src/shared/PackedVelocity.h
//   sharedUtility/src/shared/PackedUnitVector.h
//   sharedUtility/src/shared/PackedRotationRate.h
//   sharedMathArchive/src/shared/TransformArchive.h
//   sharedMathArchive/src/shared/QuaternionArchive.h
//   sharedMathArchive/src/shared/VectorArchive.h
//   sharedFoundation/src/shared/NetworkIdArchive.cpp
//   sharedFoundation/src/shared/FloatMath.h

import { opcode, Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encI8,
  encI16LE,
  encU16LE,
  encU32LE,
  readI8,
  readI16LE,
} from './_bytes.js';

// Match FloatMath.h single-precision PI_OVER_2 = PI / 2.0f.
const PI_OVER_2 = Math.fround(3.14159265358979323846 / 2.0);
const POSITION_RANGE = 8000.0;
const VELOCITY_RANGE = 512.0;
const INT16_MAX = 32767.0;
const INT8_MAX = 127.0;

// PackedUnitVector bit layout (PackedUnitVector.h:25-33).
const UNIT_VEC_X_SIGN = 0x8000;
const UNIT_VEC_Y_SIGN = 0x4000;
const UNIT_VEC_Z_SIGN = 0x2000;
const UNIT_VEC_COMP_MASK = 0x003f;
const UNIT_VEC_COMP_BITS = 6;

const DEFAULT_MAX_LIGHTNING_EVENTS = 256;
const DEFAULT_MAX_TRACKED_ENTRIES = 8192;
const MAX_CLONE_DEPTH = 16;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ALLOWED_VIEW_CONSTRUCTORS = new Set([
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
  DataView,
]);

function setBoundedMap(map, key, value, maxEntries) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

function cloneValue(value, depth = 0, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_CLONE_DEPTH) return null;
  if (seen.has(value)) return null;
  if (value instanceof Uint8Array) {
    try {
      return asBytes(value, { copy: true });
    } catch {
      return null;
    }
  }
  if (ArrayBuffer.isView(value)) {
    try {
      const Ctor = value.constructor;
      if (!ALLOWED_VIEW_CONSTRUCTORS.has(Ctor)) return null;
      const backing = value.buffer;
      if (!backing || backing.detached) return null;
      const offset = value.byteOffset;
      const length = value.byteLength;
      const copied = ArrayBuffer.prototype.slice.call(backing, offset, offset + length);
      return Ctor === DataView ? new DataView(copied) : new Ctor(copied);
    } catch {
      return null;
    }
  }
  if (value instanceof Date) return new Date(value.getTime());
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out = new Array(value.length);
      for (let i = 0; i < value.length; i += 1) {
        if (Object.hasOwn(value, i)) out[i] = cloneValue(value[i], depth + 1, seen);
      }
      return out;
    }
    if (value instanceof Map) {
      const out = new Map();
      for (const [k, v] of value.entries()) {
        out.set(cloneValue(k, depth + 1, seen), cloneValue(v, depth + 1, seen));
      }
      return out;
    }
    if (value instanceof Set) {
      const out = new Set();
      for (const item of value.values()) {
        out.add(cloneValue(item, depth + 1, seen));
      }
      return out;
    }
    const out = {};
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      Object.defineProperty(out, key, {
        value: cloneValue(value[key], depth + 1, seen),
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

export const SPACE_MESSAGE_NAMES = Object.freeze([
  'HyperspaceMessage',
  'ShipUpdateTransformMessage',
  'ShipUpdateTransformCollisionMessage',
  'CreateMissileMessage',
  'UpdateMissileMessage',
  'CreateNebulaLightningMessage',
  'DestroyShipMessage',
  'DestroyShipComponentMessage',
]);

export const SPACE_MESSAGE_OPCODES = Object.freeze(
  Object.fromEntries(SPACE_MESSAGE_NAMES.map((name) => [name, opcode(name)])),
);

const OPCODE_TO_NAME = new Map(
  SPACE_MESSAGE_NAMES.map((name) => [SPACE_MESSAGE_OPCODES[name], name]),
);

// UpdateMissileMessage::UpdateType (UpdateMissileMessage.h:29).
export const MISSILE_UPDATE_TYPES = Object.freeze({
  0: 'miss',
  1: 'hit',
  2: 'countermeasured',
  3: 'countermeasureFailed',
});

const TERMINAL_MISSILE_UPDATES = new Set([0, 1, 2]);

// RFC 1982 signed 32-bit difference for wrapping uint32 sync stamps.
// Returns true if candidate is strictly newer than previous (or previous is null/undefined).
export function isNewerSyncStamp(previous, candidate) {
  if (
    typeof candidate !== 'number' ||
    !Number.isInteger(candidate) ||
    candidate < 0 ||
    candidate > 0xffffffff
  ) {
    return false;
  }
  if (previous === null || previous === undefined) return true;
  if (
    typeof previous !== 'number' ||
    !Number.isInteger(previous) ||
    previous < 0 ||
    previous > 0xffffffff
  ) {
    return false;
  }
  const diff = (candidate - previous) | 0;
  return diff > 0;
}

function clamp(lo, value, hi) {
  if (value < lo) return lo;
  if (value > hi) return hi;
  return value;
}

function assertFinite(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new LoginError('protocol');
  }
  return value;
}

function toBytes(packet) {
  try {
    return asBytes(packet);
  } catch {
    throw new LoginError('protocol');
  }
}

function readInt8(r) {
  return readI8(r.take(1), 0);
}

function readInt16(r) {
  return readI16LE(r.take(2), 0);
}

function readHeader(packet, expectedName, expectedMembers) {
  const buf = toBytes(packet);
  const r = new Reader(buf);
  const members = r.u16();
  const cmd = r.u32();
  if (members !== expectedMembers || cmd !== SPACE_MESSAGE_OPCODES[expectedName]) {
    throw new LoginError('protocol');
  }
  return { r, buf };
}

function finishMessage(r, buf, result) {
  if (r.pos !== buf.length) throw new LoginError('protocol');
  return result;
}

function readVector(r) {
  return { x: r.float(), y: r.float(), z: r.float() };
}

// QuaternionArchive.h serializes x, y, z, w as float32 LE (w LAST).
// Note: Reader.float() strictly rejects NaN/Infinity rather than silently
// resetting NaN components to identity like C++ QuaternionArchive::get().
function readUnpackedQuaternion(r) {
  const x = r.float();
  const y = r.float();
  const z = r.float();
  const w = r.float();
  return { w, x, y, z };
}

function readUnpackedTransform(r) {
  const rotation = readUnpackedQuaternion(r);
  const position = readVector(r);
  return { rotation, position };
}

// PackedQuaternion.h serializes m_qw, m_qx, m_qy, m_qz as int8 (w FIRST).
export function decodePackedQuaternion(r) {
  const w = readInt8(r) / INT8_MAX;
  const x = readInt8(r) / INT8_MAX;
  const y = readInt8(r) / INT8_MAX;
  const z = readInt8(r) / INT8_MAX;
  const magSq = w * w + x * x + y * y + z * z;
  if (magSq === 0 || !Number.isFinite(magSq)) {
    throw new LoginError('protocol');
  }
  const invMag = 1.0 / Math.sqrt(magSq);
  return {
    w: w * invMag,
    x: x * invMag,
    y: y * invMag,
    z: z * invMag,
  };
}

export function encodePackedQuaternion(q) {
  if (!q || typeof q !== 'object') throw new LoginError('invalid');
  const w = assertFinite(q.w);
  const x = assertFinite(q.x);
  const y = assertFinite(q.y);
  const z = assertFinite(q.z);
  if (w * w + x * x + y * y + z * z === 0) throw new LoginError('invalid');
  const qw = Math.trunc(clamp(-1.0, w, 1.0) * INT8_MAX);
  const qx = Math.trunc(clamp(-1.0, x, 1.0) * INT8_MAX);
  const qy = Math.trunc(clamp(-1.0, y, 1.0) * INT8_MAX);
  const qz = Math.trunc(clamp(-1.0, z, 1.0) * INT8_MAX);
  if (qw === 0 && qx === 0 && qy === 0 && qz === 0) throw new LoginError('invalid');
  return concatBytes([encI8(qw), encI8(qx), encI8(qy), encI8(qz)]);
}

// PackedPosition.h serializes m_px, m_py, m_pz as int16 LE in [-8000, 8000].
export function decodePackedPosition(r) {
  const scale = POSITION_RANGE / INT16_MAX;
  return {
    x: readInt16(r) * scale,
    y: readInt16(r) * scale,
    z: readInt16(r) * scale,
  };
}

export function encodePackedPosition(p) {
  if (!p || typeof p !== 'object') throw new LoginError('invalid');
  const x = assertFinite(p.x);
  const y = assertFinite(p.y);
  const z = assertFinite(p.z);
  const invScale = INT16_MAX / POSITION_RANGE;
  return concatBytes([
    encI16LE(Math.trunc(clamp(-POSITION_RANGE, x, POSITION_RANGE) * invScale)),
    encI16LE(Math.trunc(clamp(-POSITION_RANGE, y, POSITION_RANGE) * invScale)),
    encI16LE(Math.trunc(clamp(-POSITION_RANGE, z, POSITION_RANGE) * invScale)),
  ]);
}

// PackedTransform.h serializes PackedQuaternion (4B) then PackedPosition (6B).
export function decodePackedTransform(r) {
  const rotation = decodePackedQuaternion(r);
  const position = decodePackedPosition(r);
  return { rotation, position };
}

export function encodePackedTransform(transform) {
  if (!transform || typeof transform !== 'object') throw new LoginError('invalid');
  return concatBytes([
    encodePackedQuaternion(transform.rotation),
    encodePackedPosition(transform.position),
  ]);
}

// PackedUnitVector.h: uint16 LE with 3 sign bits + two 6-bit L1-normalized components.
// Note C++ asymmetry preserved verbatim:
//   set() scales by (cs_componentMask - 1) / (|x| + |y| + |z|) = 62 / L1
//   get() reconstructs z = cs_componentMask - x - y = 63 - x - y, then normalizes.
export function decodePackedUnitVector(value) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new LoginError('protocol');
  }
  let x = (value >> UNIT_VEC_COMP_BITS) & UNIT_VEC_COMP_MASK;
  let y = value & UNIT_VEC_COMP_MASK;
  if (x + y > UNIT_VEC_COMP_MASK) throw new LoginError('protocol');
  let z = UNIT_VEC_COMP_MASK - x - y;
  if (value & UNIT_VEC_X_SIGN) x = -x;
  if (value & UNIT_VEC_Y_SIGN) y = -y;
  if (value & UNIT_VEC_Z_SIGN) z = -z;
  const mag = Math.sqrt(x * x + y * y + z * z);
  if (mag === 0 || !Number.isFinite(mag)) throw new LoginError('protocol');
  return { x: x / mag, y: y / mag, z: z / mag };
}

export function encodePackedUnitVector(v) {
  if (!v || typeof v !== 'object') throw new LoginError('invalid');
  let x = assertFinite(v.x);
  let y = assertFinite(v.y);
  let z = assertFinite(v.z);
  let packed = 0;
  if (x < 0) { x = -x; packed |= UNIT_VEC_X_SIGN; }
  if (y < 0) { y = -y; packed |= UNIT_VEC_Y_SIGN; }
  if (z < 0) { z = -z; packed |= UNIT_VEC_Z_SIGN; }
  const scale = Math.max(x, y, z);
  if (scale === 0) {
    // Callers pass unitZ for zero velocity; guard direct callers too.
    return 0;
  }
  x /= scale;
  y /= scale;
  z /= scale;
  const sum = x + y + z;
  const w = (UNIT_VEC_COMP_MASK - 1) / sum;
  packed |= (Math.trunc(x * w) & UNIT_VEC_COMP_MASK) << UNIT_VEC_COMP_BITS;
  packed |= Math.trunc(y * w) & UNIT_VEC_COMP_MASK;
  return packed & 0xffff;
}

// PackedVelocity.h: int16 LE m_speed in [-512, 512] + PackedUnitVector (uint16 LE).
export function decodePackedVelocity(r) {
  const speed = readInt16(r) * (VELOCITY_RANGE / INT16_MAX);
  const dir = decodePackedUnitVector(r.u16());
  return { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed };
}

export function encodePackedVelocity(v) {
  if (!v || typeof v !== 'object') throw new LoginError('invalid');
  const x = assertFinite(v.x);
  const y = assertFinite(v.y);
  const z = assertFinite(v.z);
  const scale = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  const dir = scale > 0 ? { x: x / scale, y: y / scale, z: z / scale } : { x: 0, y: 0, z: 1 };
  const mag = scale > 0 ? scale * Math.hypot(dir.x, dir.y, dir.z) : 0;
  const speed = Math.trunc(clamp(-VELOCITY_RANGE, mag, VELOCITY_RANGE) * (INT16_MAX / VELOCITY_RANGE));
  return concatBytes([
    encI16LE(speed),
    encU16LE(encodePackedUnitVector(dir)),
  ]);
}

// PackedRotationRate.h: int8 in [-PI_OVER_2, PI_OVER_2].
export function decodePackedRotationRate(r) {
  return readInt8(r) * (PI_OVER_2 / INT8_MAX);
}

export function encodePackedRotationRate(rate) {
  const value = assertFinite(rate);
  return encI8(Math.trunc(clamp(-PI_OVER_2, value, PI_OVER_2) * (INT8_MAX / PI_OVER_2)));
}

// 1. HyperspaceMessage (memberCount = 2, 14 bytes total).
export function parseHyperspaceMessage(packet) {
  const { r, buf } = readHeader(packet, 'HyperspaceMessage', 2);
  const ownerId = r.id();
  return finishMessage(r, buf, {
    type: 'HyperspaceMessage',
    ownerId,
  });
}

// 2. ShipUpdateTransformMessage (memberCount = 8, 29 bytes total).
export function parseShipUpdateTransformMessage(packet) {
  const { r, buf } = readHeader(packet, 'ShipUpdateTransformMessage', 8);
  const shipId = r.u16();
  const transform = decodePackedTransform(r);
  const velocity = decodePackedVelocity(r);
  const yawRate = decodePackedRotationRate(r);
  const pitchRate = decodePackedRotationRate(r);
  const rollRate = decodePackedRotationRate(r);
  const syncStampLong = r.u32();
  return finishMessage(r, buf, {
    type: 'ShipUpdateTransformMessage',
    shipId,
    transform,
    velocity,
    yawRate,
    pitchRate,
    rollRate,
    syncStampLong,
  });
}

// Client-sent ShipUpdateTransformMessage encoder (29 bytes total).
export function encodeShipUpdateTransformMessage({
  shipId,
  transform,
  velocity,
  yawRate,
  pitchRate,
  rollRate,
  syncStampLong,
} = {}) {
  if (!Number.isInteger(shipId) || shipId < 0 || shipId > 0xffff) {
    throw new LoginError('invalid');
  }
  if (!Number.isInteger(syncStampLong) || syncStampLong < 0 || syncStampLong > 0xffffffff) {
    throw new LoginError('invalid');
  }
  return concatBytes([
    encU16LE(8), // cmd + 7 AutoVariables
    encU32LE(SPACE_MESSAGE_OPCODES.ShipUpdateTransformMessage),
    encU16LE(shipId),
    encodePackedTransform(transform),
    encodePackedVelocity(velocity),
    encodePackedRotationRate(yawRate),
    encodePackedRotationRate(pitchRate),
    encodePackedRotationRate(rollRate),
    encU32LE(syncStampLong >>> 0),
  ]);
}

// 3. ShipUpdateTransformCollisionMessage (memberCount = 5, 58 bytes total).
export function parseShipUpdateTransformCollisionMessage(packet) {
  const { r, buf } = readHeader(packet, 'ShipUpdateTransformCollisionMessage', 5);
  const networkId = r.id();
  const transform = readUnpackedTransform(r);
  const velocity = readVector(r);
  const syncStampLong = r.u32();
  return finishMessage(r, buf, {
    type: 'ShipUpdateTransformCollisionMessage',
    networkId,
    transform,
    velocity,
    syncStampLong,
  });
}

// 4. CreateMissileMessage (memberCount = 10, 66 bytes total).
export function parseCreateMissileMessage(packet) {
  const { r, buf } = readHeader(packet, 'CreateMissileMessage', 10);
  const missileId = r.int();
  const source = r.id();
  const target = r.id();
  const sourceLocation = readVector(r);
  const targetLocation = readVector(r);
  const impactTime = r.int();
  const missileTypeId = r.int();
  const weaponId = r.int();
  const targetComponent = r.int();
  return finishMessage(r, buf, {
    type: 'CreateMissileMessage',
    missileId,
    source,
    target,
    sourceLocation,
    targetLocation,
    impactTime,
    missileTypeId,
    weaponId,
    targetComponent,
  });
}

// 5. UpdateMissileMessage (memberCount = 5, 26 bytes total).
export function parseUpdateMissileMessage(packet) {
  const { r, buf } = readHeader(packet, 'UpdateMissileMessage', 5);
  const missileId = r.int();
  const shipId = r.id();
  const countermeasureType = r.int();
  const updateType = r.int();
  const updateTypeName = MISSILE_UPDATE_TYPES[updateType];
  if (!updateTypeName) throw new LoginError('protocol');
  return finishMessage(r, buf, {
    type: 'UpdateMissileMessage',
    missileId,
    shipId,
    countermeasureType,
    updateType,
    updateTypeName,
  });
}

// 6. CreateNebulaLightningMessage (memberCount = 2, 44 bytes total).
// Member count is 2 (cmd + m_nebulaLightningData), not 7.
export function parseCreateNebulaLightningMessage(packet) {
  const { r, buf } = readHeader(packet, 'CreateNebulaLightningMessage', 2);
  const lightningId = r.u16();
  const nebulaId = r.int();
  const syncStampStart = r.u32();
  const syncStampEnd = r.u32();
  const endpoint0 = readVector(r);
  const endpoint1 = readVector(r);
  return finishMessage(r, buf, {
    type: 'CreateNebulaLightningMessage',
    lightningId,
    nebulaId,
    syncStampStart,
    syncStampEnd,
    endpoint0,
    endpoint1,
  });
}

// 7. DestroyShipMessage (memberCount = 3, 18 bytes total).
export function parseDestroyShipMessage(packet) {
  const { r, buf } = readHeader(packet, 'DestroyShipMessage', 3);
  const shipId = r.id();
  const severity = r.float();
  return finishMessage(r, buf, {
    type: 'DestroyShipMessage',
    shipId,
    severity,
  });
}

// 8. DestroyShipComponentMessage (memberCount = 4, 22 bytes total).
export function parseDestroyShipComponentMessage(packet) {
  const { r, buf } = readHeader(packet, 'DestroyShipComponentMessage', 4);
  const shipId = r.id();
  const chassisSlot = r.int();
  const severity = r.float();
  return finishMessage(r, buf, {
    type: 'DestroyShipComponentMessage',
    shipId,
    chassisSlot,
    severity,
  });
}

const PARSERS = {
  HyperspaceMessage: parseHyperspaceMessage,
  ShipUpdateTransformMessage: parseShipUpdateTransformMessage,
  ShipUpdateTransformCollisionMessage: parseShipUpdateTransformCollisionMessage,
  CreateMissileMessage: parseCreateMissileMessage,
  UpdateMissileMessage: parseUpdateMissileMessage,
  CreateNebulaLightningMessage: parseCreateNebulaLightningMessage,
  DestroyShipMessage: parseDestroyShipMessage,
  DestroyShipComponentMessage: parseDestroyShipComponentMessage,
};

// Dispatch a raw GameNetworkMessage packet to the matching space message parser.
// Returns null for unrecognized opcodes; throws LoginError('protocol') on short
// headers or malformed payloads for known space opcodes.
export function parseSpaceMessage(packet) {
  const buf = toBytes(packet);
  const r = new Reader(buf);
  r.u16(); // memberCount checked by the target parser
  const cmd = r.u32();
  const name = OPCODE_TO_NAME.get(cmd);
  if (!name) return null;
  return PARSERS[name](buf);
}

// Pure in-memory state tracker for decoded space messages.
export class SpaceFlightTracker {
  #shipTransforms = new Map();
  #collisionTransforms = new Map();
  #activeMissiles = new Map();
  #resolvedMissiles = new Map();
  #lightningEvents = [];
  #destroyedShips = new Map();
  #destroyedComponents = new Map();
  #hyperspace = new Map();
  #maxLightningEvents;
  #maxEntries;
  #stats = { applied: 0, staleTransforms: 0, ignored: 0 };

  constructor({
    maxLightningEvents = DEFAULT_MAX_LIGHTNING_EVENTS,
    maxEntries = DEFAULT_MAX_TRACKED_ENTRIES,
  } = {}) {
    if (!Number.isInteger(maxLightningEvents) || maxLightningEvents < 1) {
      throw new LoginError('invalid');
    }
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new LoginError('invalid');
    }
    this.#maxLightningEvents = maxLightningEvents;
    this.#maxEntries = maxEntries;
  }

  applyPacket(packet) {
    const msg = parseSpaceMessage(packet);
    return msg ? this.apply(msg) : false;
  }

  apply(msg) {
    if (!msg || typeof msg !== 'object') {
      this.#stats.ignored += 1;
      return false;
    }

    switch (msg.type) {
      case 'ShipUpdateTransformMessage': {
        if (!Number.isInteger(msg.syncStampLong) || msg.syncStampLong < 0 || msg.syncStampLong > 0xffffffff) {
          this.#stats.ignored += 1;
          return false;
        }
        const prev = this.#shipTransforms.get(msg.shipId);
        if (!isNewerSyncStamp(prev?.syncStampLong, msg.syncStampLong)) {
          this.#stats.staleTransforms += 1;
          return false;
        }
        setBoundedMap(this.#shipTransforms, msg.shipId, {
          shipId: cloneValue(msg.shipId),
          transform: cloneValue(msg.transform),
          velocity: cloneValue(msg.velocity),
          yawRate: msg.yawRate,
          pitchRate: msg.pitchRate,
          rollRate: msg.rollRate,
          syncStampLong: msg.syncStampLong,
        }, this.#maxEntries);
        this.#stats.applied += 1;
        return true;
      }

      case 'ShipUpdateTransformCollisionMessage': {
        if (!Number.isInteger(msg.syncStampLong) || msg.syncStampLong < 0 || msg.syncStampLong > 0xffffffff) {
          this.#stats.ignored += 1;
          return false;
        }
        const networkKey = String(msg.networkId);
        const prev = this.#collisionTransforms.get(networkKey);
        if (!isNewerSyncStamp(prev?.syncStampLong, msg.syncStampLong)) {
          this.#stats.staleTransforms += 1;
          return false;
        }
        setBoundedMap(this.#collisionTransforms, networkKey, {
          networkId: cloneValue(networkKey),
          transform: cloneValue(msg.transform),
          velocity: cloneValue(msg.velocity),
          syncStampLong: msg.syncStampLong,
        }, this.#maxEntries);
        this.#stats.applied += 1;
        return true;
      }

      case 'CreateMissileMessage': {
        this.#resolvedMissiles.delete(msg.missileId);
        setBoundedMap(this.#activeMissiles, msg.missileId, {
          missileId: msg.missileId,
          source: cloneValue(msg.source),
          target: cloneValue(msg.target),
          sourceLocation: cloneValue(msg.sourceLocation),
          targetLocation: cloneValue(msg.targetLocation),
          impactTime: msg.impactTime,
          missileTypeId: msg.missileTypeId,
          weaponId: msg.weaponId,
          targetComponent: msg.targetComponent,
          status: 'active',
          lastUpdate: null,
        }, this.#maxEntries);
        this.#stats.applied += 1;
        return true;
      }

      case 'UpdateMissileMessage': {
        const update = {
          missileId: msg.missileId,
          shipId: cloneValue(msg.shipId),
          countermeasureType: msg.countermeasureType,
          updateType: msg.updateType,
          updateTypeName: msg.updateTypeName,
        };
        const active = this.#activeMissiles.get(msg.missileId);
        const resolved = this.#resolvedMissiles.get(msg.missileId);
        if (TERMINAL_MISSILE_UPDATES.has(msg.updateType)) {
          this.#activeMissiles.delete(msg.missileId);
          setBoundedMap(this.#resolvedMissiles, msg.missileId, {
            ...(active ? cloneValue(active) : resolved ? cloneValue(resolved) : { missileId: msg.missileId }),
            status: msg.updateTypeName,
            lastUpdate: update,
          }, this.#maxEntries);
        } else if (active) {
          active.lastUpdate = update;
        } else if (resolved) {
          // Out-of-order non-terminal update after terminal resolution; ignore.
          this.#stats.ignored += 1;
          return false;
        } else {
          // Non-terminal update arrived before CreateMissileMessage; track stub.
          setBoundedMap(this.#activeMissiles, msg.missileId, {
            missileId: msg.missileId,
            status: 'active',
            lastUpdate: update,
          }, this.#maxEntries);
        }
        this.#stats.applied += 1;
        return true;
      }

      case 'CreateNebulaLightningMessage': {
        this.#lightningEvents.push({
          lightningId: msg.lightningId,
          nebulaId: msg.nebulaId,
          syncStampStart: msg.syncStampStart,
          syncStampEnd: msg.syncStampEnd,
          endpoint0: cloneValue(msg.endpoint0),
          endpoint1: cloneValue(msg.endpoint1),
        });
        if (this.#lightningEvents.length > this.#maxLightningEvents) {
          this.#lightningEvents.shift();
        }
        this.#stats.applied += 1;
        return true;
      }

      case 'DestroyShipMessage': {
        const shipKey = String(msg.shipId);
        setBoundedMap(this.#destroyedShips, shipKey, {
          shipId: shipKey,
          severity: msg.severity,
        }, this.#maxEntries);
        this.#hyperspace.delete(shipKey);
        this.#stats.applied += 1;
        return true;
      }

      case 'DestroyShipComponentMessage': {
        const shipKey = String(msg.shipId);
        let slots = this.#destroyedComponents.get(shipKey);
        if (!slots) {
          slots = new Map();
        }
        setBoundedMap(this.#destroyedComponents, shipKey, slots, this.#maxEntries);
        setBoundedMap(slots, msg.chassisSlot, {
          shipId: shipKey,
          chassisSlot: msg.chassisSlot,
          severity: msg.severity,
        }, this.#maxEntries);
        this.#stats.applied += 1;
        return true;
      }

      case 'HyperspaceMessage': {
        const ownerKey = String(msg.ownerId);
        const prev = this.#hyperspace.get(ownerKey);
        setBoundedMap(this.#hyperspace, ownerKey, {
          ownerId: ownerKey,
          active: true,
          count: (prev?.count ?? 0) + 1,
        }, this.#maxEntries);
        this.#stats.applied += 1;
        return true;
      }

      default:
        this.#stats.ignored += 1;
        return false;
    }
  }

  clearHyperspace(ownerId) {
    return this.#hyperspace.delete(String(ownerId));
  }

  getShipTransform(shipId) {
    const rec = this.#shipTransforms.get(shipId);
    return rec ? cloneValue(rec) : null;
  }

  getCollisionTransform(networkId) {
    const rec = this.#collisionTransforms.get(String(networkId));
    return rec ? cloneValue(rec) : null;
  }

  getActiveMissiles() {
    return Array.from(this.#activeMissiles.values(), (rec) => cloneValue(rec));
  }

  getResolvedMissile(missileId) {
    const rec = this.#resolvedMissiles.get(missileId);
    return rec ? cloneValue(rec) : null;
  }

  getLightningEvents() {
    return this.#lightningEvents.map((rec) => cloneValue(rec));
  }

  isShipDestroyed(shipId) {
    return this.#destroyedShips.has(String(shipId));
  }

  getDestroyedShip(shipId) {
    const rec = this.#destroyedShips.get(String(shipId));
    return rec ? cloneValue(rec) : null;
  }

  isComponentDestroyed(shipId, chassisSlot) {
    return this.#destroyedComponents.get(String(shipId))?.has(chassisSlot) ?? false;
  }

  getDestroyedComponents(shipId) {
    const slots = this.#destroyedComponents.get(String(shipId));
    return slots ? Array.from(slots.values(), (rec) => cloneValue(rec)) : [];
  }

  isInHyperspace(ownerId) {
    return this.#hyperspace.get(String(ownerId))?.active === true;
  }

  getHyperspaceState(ownerId) {
    const rec = this.#hyperspace.get(String(ownerId));
    return rec ? cloneValue(rec) : null;
  }

  getStats() {
    return { ...this.#stats };
  }

  snapshot() {
    const destroyedComponents = {};
    for (const [shipId, slots] of this.#destroyedComponents.entries()) {
      Object.defineProperty(destroyedComponents, shipId, {
        value: Array.from(slots.values(), (rec) => cloneValue(rec)),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return {
      shipTransforms: Array.from(this.#shipTransforms.values(), (rec) => cloneValue(rec)),
      collisionTransforms: Array.from(this.#collisionTransforms.values(), (rec) => cloneValue(rec)),
      activeMissiles: Array.from(this.#activeMissiles.values(), (rec) => cloneValue(rec)),
      resolvedMissiles: Array.from(this.#resolvedMissiles.values(), (rec) => cloneValue(rec)),
      lightningEvents: this.#lightningEvents.map((rec) => cloneValue(rec)),
      destroyedShips: Array.from(this.#destroyedShips.values(), (rec) => cloneValue(rec)),
      destroyedComponents,
      hyperspace: Array.from(this.#hyperspace.values(), (rec) => cloneValue(rec)),
      stats: { ...this.#stats },
    };
  }

  reset() {
    this.#shipTransforms.clear();
    this.#collisionTransforms.clear();
    this.#activeMissiles.clear();
    this.#resolvedMissiles.clear();
    this.#lightningEvents = [];
    this.#destroyedShips.clear();
    this.#destroyedComponents.clear();
    this.#hyperspace.clear();
    this.#stats = { applied: 0, staleTransforms: 0, ignored: 0 };
  }
}
