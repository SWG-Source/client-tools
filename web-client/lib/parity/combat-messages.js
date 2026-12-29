// Byte-accurate decoders and pure state tracker for SWG combat, projectile,
// client-effect, client-event, music, and cutscene GameNetworkMessages.
// Wire layouts match the C++ Archive::put/get (AutoByteStream::addVariable)
// order under sharedNetworkMessages/src/shared/clientGameServer/.
// All fields are little-endian. Callers pass a Uint8Array (or compatible view
// accepted by login.js Reader).
import { opcode, Reader, LoginError } from '../login.js';
import { asBytes, readI8 as readInt8, readI16LE } from './_bytes.js';

export const COMBAT_MESSAGE_NAMES = Object.freeze([
  'CreateProjectileMessage',
  'CreateClientProjectileMessage',
  'CreateClientProjectileObjectToObjectMessage',
  'CreateClientProjectileObjectToLocationMessage',
  'CreateClientProjectileLocationToObjectMessage',
  'SlowDownEffectMessage',
  'PlayClientEffectObjectMessage',
  'PlayClientEffectLocMessage',
  'PlayClientEffectObjectTransformMessage',
  'StopClientEffectObjectByLabelMessage',
  'PlayClientEventObjectMessage',
  'PlayClientEventLocMessage',
  'PlayMusicMessage',
  'PlayCutSceneMessage',
]);

// PackedPosition.h: static_cast<int16>(clamp(-8000, p, 8000) * (32767 / 8000))
// unpacked as m_p * (8000.f / 32767.f).
const PACKED_POSITION_SCALE = Math.fround(8000 / 32767);

function protocolError() {
  return new LoginError('protocol');
}

function asReader(packet) {
  try {
    return new Reader(asBytes(packet));
  } catch {
    throw protocolError();
  }
}

function readHeader(packet, expectedName, expectedMembers) {
  const r = asReader(packet);
  const members = r.u16();
  const cmd = r.u32();
  if (members !== expectedMembers || cmd !== opcodes[expectedName]) {
    throw protocolError();
  }
  return r;
}

function finish(r) {
  if (r.pos !== r.packet.length) throw protocolError();
}

function readI8(r) {
  return readInt8(r.take(1), 0);
}

function readI16(r) {
  return readI16LE(r.take(2), 0);
}

function readBool(r) {
  const value = r.byte();
  if (value > 1) throw protocolError();
  return value === 1;
}

function readVector(r) {
  return { x: r.float(), y: r.float(), z: r.float() };
}

function readQuaternion(r) {
  return { x: r.float(), y: r.float(), z: r.float(), w: r.float() };
}

// TransformArchive.h: Quaternion(x, y, z, w) followed by Vector(x, y, z).
function readTransform(r) {
  const rotation = readQuaternion(r);
  const position = readVector(r);
  return { rotation, position };
}

// PackedPosition.h: three int16 coordinates scaled by (8000.f / 32767.f).
function readPackedPosition(r) {
  const px = readI16(r);
  const py = readI16(r);
  const pz = readI16(r);
  return {
    x: Math.fround(px * PACKED_POSITION_SCALE),
    y: Math.fround(py * PACKED_POSITION_SCALE),
    z: Math.fround(pz * PACKED_POSITION_SCALE),
  };
}

const opcodes = Object.fromEntries(COMBAT_MESSAGE_NAMES.map((name) => [name, opcode(name)]));

// CreateProjectileMessage.h/.cpp (addVariable: 7 fields + cmd = 8)
export function parseCreateProjectileMessage(packet) {
  const r = readHeader(packet, 'CreateProjectileMessage', 8);
  const shipId = r.u16();
  const weaponIndex = readI8(r);
  const projectileIndex = readI8(r);
  const targetedComponent = readI8(r);
  const startPosition = readPackedPosition(r);
  const direction = readPackedPosition(r);
  const syncStampLong = r.u32();
  finish(r);
  return {
    type: 'CreateProjectileMessage',
    shipId,
    weaponIndex,
    projectileIndex,
    targetedComponent,
    startPosition,
    direction,
    syncStampLong,
  };
}

// ClientEffectMessages.h/.cpp: CreateClientProjectileMessage (12 fields + cmd = 13)
export function parseCreateClientProjectileMessage(packet) {
  const r = readHeader(packet, 'CreateClientProjectileMessage', 13);
  const weaponObjectTemplateName = r.text();
  const startLocation = readVector(r);
  const startCell = r.id();
  const endLocation = readVector(r);
  const speed = r.float();
  const expiration = r.float();
  const trail = readBool(r);
  const trailArgb = r.u32();
  finish(r);
  return {
    type: 'CreateClientProjectileMessage',
    weaponObjectTemplateName,
    startLocation,
    startCell,
    endLocation,
    speed,
    expiration,
    trail,
    trailArgb,
  };
}

// ClientEffectMessages.h/.cpp: CreateClientProjectileObjectToObjectMessage (10 fields + cmd = 11)
// Note addVariable order in .cpp: targetId & targetHardpoint precede startCell.
export function parseCreateClientProjectileObjectToObjectMessage(packet) {
  const r = readHeader(packet, 'CreateClientProjectileObjectToObjectMessage', 11);
  const weaponObjectTemplateName = r.text();
  const sourceId = r.id();
  const sourceHardpoint = r.text();
  const targetId = r.id();
  const targetHardpoint = r.text();
  const startCell = r.id();
  const speed = r.float();
  const expiration = r.float();
  const trail = readBool(r);
  const trailArgb = r.u32();
  finish(r);
  return {
    type: 'CreateClientProjectileObjectToObjectMessage',
    weaponObjectTemplateName,
    sourceId,
    sourceHardpoint,
    targetId,
    targetHardpoint,
    startCell,
    speed,
    expiration,
    trail,
    trailArgb,
  };
}

// ClientEffectMessages.h/.cpp: CreateClientProjectileObjectToLocationMessage (9 fields + cmd = 10)
// Note addVariable order in .cpp: startCell precedes targetLocation.
export function parseCreateClientProjectileObjectToLocationMessage(packet) {
  const r = readHeader(packet, 'CreateClientProjectileObjectToLocationMessage', 10);
  const weaponObjectTemplateName = r.text();
  const sourceId = r.id();
  const sourceHardpoint = r.text();
  const startCell = r.id();
  const targetLocation = readVector(r);
  const speed = r.float();
  const expiration = r.float();
  const trail = readBool(r);
  const trailArgb = r.u32();
  finish(r);
  return {
    type: 'CreateClientProjectileObjectToLocationMessage',
    weaponObjectTemplateName,
    sourceId,
    sourceHardpoint,
    startCell,
    targetLocation,
    speed,
    expiration,
    trail,
    trailArgb,
  };
}

// ClientEffectMessages.h/.cpp: CreateClientProjectileLocationToObjectMessage (9 fields + cmd = 10)
// Note addVariable order in .cpp: targetId & targetHardpoint precede startCell.
export function parseCreateClientProjectileLocationToObjectMessage(packet) {
  const r = readHeader(packet, 'CreateClientProjectileLocationToObjectMessage', 10);
  const weaponObjectTemplateName = r.text();
  const startLocation = readVector(r);
  const targetId = r.id();
  const targetHardpoint = r.text();
  const startCell = r.id();
  const speed = r.float();
  const expiration = r.float();
  const trail = readBool(r);
  const trailArgb = r.u32();
  finish(r);
  return {
    type: 'CreateClientProjectileLocationToObjectMessage',
    weaponObjectTemplateName,
    startLocation,
    targetId,
    targetHardpoint,
    startCell,
    speed,
    expiration,
    trail,
    trailArgb,
  };
}

// SlowDownEffectMessage.h/.cpp (6 fields + cmd = 7)
// Archive.h serializes unsigned long as 4 bytes on the wire (uint32).
export function parseSlowDownEffectMessage(packet) {
  const r = readHeader(packet, 'SlowDownEffectMessage', 7);
  const source = r.id();
  const target = r.id();
  const coneLength = r.float();
  const coneAngle = r.float();
  const slopeAngle = r.float();
  const expireTime = r.u32();
  finish(r);
  return {
    type: 'SlowDownEffectMessage',
    source,
    target,
    coneLength,
    coneAngle,
    slopeAngle,
    expireTime,
  };
}

// ClientEffectMessages.h/.cpp: PlayClientEffectObjectMessage (4 fields + cmd = 5)
export function parsePlayClientEffectObjectMessage(packet) {
  const r = readHeader(packet, 'PlayClientEffectObjectMessage', 5);
  const effectName = r.text();
  const hardpoint = r.text();
  const objectId = r.id();
  const label = r.text();
  finish(r);
  return {
    type: 'PlayClientEffectObjectMessage',
    effectName,
    hardpoint,
    objectId,
    label,
  };
}

// ClientEffectMessages.h/.cpp: PlayClientEffectLocMessage (8 fields + cmd = 9)
export function parsePlayClientEffectLocMessage(packet) {
  const r = readHeader(packet, 'PlayClientEffectLocMessage', 9);
  const effectName = r.text();
  const planet = r.text();
  const location = readVector(r);
  const cell = r.id();
  const terrainDelta = r.float();
  const label = r.text();
  finish(r);
  return {
    type: 'PlayClientEffectLocMessage',
    effectName,
    planet,
    location,
    cell,
    terrainDelta,
    label,
  };
}

// ClientEffectMessages.h/.cpp: PlayClientEffectObjectTransformMessage (4 fields + cmd = 5)
export function parsePlayClientEffectObjectTransformMessage(packet) {
  const r = readHeader(packet, 'PlayClientEffectObjectTransformMessage', 5);
  const effectName = r.text();
  const transform = readTransform(r);
  const objectId = r.id();
  const label = r.text();
  finish(r);
  return {
    type: 'PlayClientEffectObjectTransformMessage',
    effectName,
    transform,
    objectId,
    label,
  };
}

// ClientEffectMessages.h/.cpp: StopClientEffectObjectByLabelMessage (3 fields + cmd = 4)
export function parseStopClientEffectObjectByLabelMessage(packet) {
  const r = readHeader(packet, 'StopClientEffectObjectByLabelMessage', 4);
  const objectId = r.id();
  const label = r.text();
  const softTerminate = readBool(r);
  finish(r);
  return {
    type: 'StopClientEffectObjectByLabelMessage',
    objectId,
    label,
    softTerminate,
  };
}

// ClientEffectMessages.h/.cpp: PlayClientEventObjectMessage (3 fields + cmd = 4)
export function parsePlayClientEventObjectMessage(packet) {
  const r = readHeader(packet, 'PlayClientEventObjectMessage', 4);
  const eventName = r.text();
  const hardpoint = r.text();
  const objectId = r.id();
  finish(r);
  return {
    type: 'PlayClientEventObjectMessage',
    eventName,
    hardpoint,
    objectId,
  };
}

// ClientEffectMessages.h/.cpp: PlayClientEventLocMessage (8 fields + cmd = 9)
export function parsePlayClientEventLocMessage(packet) {
  const r = readHeader(packet, 'PlayClientEventLocMessage', 9);
  const eventSourceName = r.text();
  const eventDestName = r.text();
  const planet = r.text();
  const location = readVector(r);
  const cell = r.id();
  const terrainDelta = r.float();
  finish(r);
  return {
    type: 'PlayClientEventLocMessage',
    eventSourceName,
    eventDestName,
    planet,
    location,
    cell,
    terrainDelta,
  };
}

// PlayMusicMessage.h/.cpp (4 fields + cmd = 5)
export function parsePlayMusicMessage(packet) {
  const r = readHeader(packet, 'PlayMusicMessage', 5);
  const musicName = r.text();
  const sourceObjId = r.id();
  const playType = r.u32();
  const loop = readBool(r);
  finish(r);
  return {
    type: 'PlayMusicMessage',
    musicName,
    sourceObjId,
    playType,
    loop,
  };
}

// PlayCutSceneMessage.h/.cpp (1 field + cmd = 2)
export function parsePlayCutSceneMessage(packet) {
  const r = readHeader(packet, 'PlayCutSceneMessage', 2);
  const cutSceneName = r.text();
  finish(r);
  return {
    type: 'PlayCutSceneMessage',
    cutSceneName,
  };
}

const parsersByOpcode = new Map([
  [opcodes.CreateProjectileMessage, parseCreateProjectileMessage],
  [opcodes.CreateClientProjectileMessage, parseCreateClientProjectileMessage],
  [opcodes.CreateClientProjectileObjectToObjectMessage, parseCreateClientProjectileObjectToObjectMessage],
  [opcodes.CreateClientProjectileObjectToLocationMessage, parseCreateClientProjectileObjectToLocationMessage],
  [opcodes.CreateClientProjectileLocationToObjectMessage, parseCreateClientProjectileLocationToObjectMessage],
  [opcodes.SlowDownEffectMessage, parseSlowDownEffectMessage],
  [opcodes.PlayClientEffectObjectMessage, parsePlayClientEffectObjectMessage],
  [opcodes.PlayClientEffectLocMessage, parsePlayClientEffectLocMessage],
  [opcodes.PlayClientEffectObjectTransformMessage, parsePlayClientEffectObjectTransformMessage],
  [opcodes.StopClientEffectObjectByLabelMessage, parseStopClientEffectObjectByLabelMessage],
  [opcodes.PlayClientEventObjectMessage, parsePlayClientEventObjectMessage],
  [opcodes.PlayClientEventLocMessage, parsePlayClientEventLocMessage],
  [opcodes.PlayMusicMessage, parsePlayMusicMessage],
  [opcodes.PlayCutSceneMessage, parsePlayCutSceneMessage],
]);

export function parseCombatMessage(packet) {
  const r = asReader(packet);
  r.u16();
  const cmd = r.u32();
  const parser = parsersByOpcode.get(cmd);
  if (!parser) return undefined;
  return parser(r.packet);
}

const PROJECTILE_TYPES = new Set([
  'CreateProjectileMessage',
  'CreateClientProjectileMessage',
  'CreateClientProjectileObjectToObjectMessage',
  'CreateClientProjectileObjectToLocationMessage',
  'CreateClientProjectileLocationToObjectMessage',
]);

function cloneVec(v) {
  if (!v || typeof v !== 'object') return null;
  return { x: v.x, y: v.y, z: v.z };
}

function cloneTransform(t) {
  if (!t || typeof t !== 'object' || !t.rotation || typeof t.rotation !== 'object' || !t.position || typeof t.position !== 'object') {
    return null;
  }
  return {
    rotation: { x: t.rotation.x, y: t.rotation.y, z: t.rotation.z, w: t.rotation.w },
    position: cloneVec(t.position),
  };
}

function isValidKey(value) {
  return (
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value)) ||
    typeof value === 'bigint'
  );
}

function cloneData(value, depth = 0, seen = new Set()) {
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
        out[i] = Object.hasOwn(value, i) ? cloneData(value[i], depth + 1, seen) : undefined;
      }
      return out;
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      Object.defineProperty(out, k, {
        value: cloneData(v, depth + 1, seen),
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

function cloneMessage(msg) {
  const out = {};
  for (const [k, v] of Object.entries(msg)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = cloneData(v);
  }
  if (out.startPosition !== undefined) out.startPosition = cloneVec(out.startPosition);
  if (out.direction !== undefined) out.direction = cloneVec(out.direction);
  if (out.startLocation !== undefined) out.startLocation = cloneVec(out.startLocation);
  if (out.endLocation !== undefined) out.endLocation = cloneVec(out.endLocation);
  if (out.targetLocation !== undefined) out.targetLocation = cloneVec(out.targetLocation);
  if (out.location !== undefined) out.location = cloneVec(out.location);
  if (out.transform !== undefined) out.transform = cloneTransform(out.transform);
  return out;
}

const MAX_TRACKER_LIMIT = 1_000_000;

function positiveIntOption(value, fallback) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1 || value > MAX_TRACKER_LIMIT) {
    throw new RangeError('CombatEffectTracker limits must be positive integers');
  }
  return value;
}

export class CombatEffectTracker {
  #maxProjectiles;
  #maxEffects;
  #maxSlowDowns;
  #nextProjectileId = 1;
  #nextEffectSeq = 1;
  #projectiles = new Map();
  #objectEffects = new Map(); // objectId -> Map<label, entry>
  #effectOrder = new Map(); // seq -> oldest-first { kind, objectId?, label?, key?, seq }
  #locEffects = new Map(); // `${seq}` -> entry
  #slowDowns = [];
  #activeMusic = null;
  #activeCutscene = null;
  #lastEvent = null;

  constructor(options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new RangeError('CombatEffectTracker options must be an object');
    }
    const { maxProjectiles = 256, maxEffects = 512, maxSlowDowns = 64 } = options;
    this.#maxProjectiles = positiveIntOption(maxProjectiles, 256);
    this.#maxEffects = positiveIntOption(maxEffects, 512);
    this.#maxSlowDowns = positiveIntOption(maxSlowDowns, 64);
  }

  get maxProjectiles() { return this.#maxProjectiles; }
  get maxEffects() { return this.#maxEffects; }
  get maxSlowDowns() { return this.#maxSlowDowns; }

  #pushProjectile(msg) {
    const id = this.#nextProjectileId++;
    const hasExpiration = typeof msg.expiration === 'number' && Number.isFinite(msg.expiration) && msg.expiration > 0;
    const entry = {
      id,
      ...cloneMessage(msg),
      remaining: hasExpiration ? msg.expiration : null,
    };
    this.#projectiles.set(id, entry);
    while (this.#projectiles.size > this.#maxProjectiles) {
      const oldestKey = this.#projectiles.keys().next().value;
      this.#projectiles.delete(oldestKey);
    }
    return id;
  }

  #evictOldestEffectIfNeeded() {
    while (this.#effectOrder.size > this.#maxEffects) {
      const [oldestSeq, oldest] = this.#effectOrder.entries().next().value;
      this.#effectOrder.delete(oldestSeq);
      if (oldest.kind === 'object') {
        const map = this.#objectEffects.get(oldest.objectId);
        const cur = map?.get(oldest.label);
        if (cur && cur.seq === oldest.seq) {
          map.delete(oldest.label);
          if (map.size === 0) this.#objectEffects.delete(oldest.objectId);
        }
      } else if (oldest.kind === 'loc') {
        const cur = this.#locEffects.get(oldest.key);
        if (cur && cur.seq === oldest.seq) {
          this.#locEffects.delete(oldest.key);
        }
      }
    }
  }

  #setObjectEffect(msg) {
    if (typeof msg.label !== 'string' || !msg.label || !isValidKey(msg.objectId)) return false;
    const seq = this.#nextEffectSeq++;
    let map = this.#objectEffects.get(msg.objectId);
    if (!map) {
      map = new Map();
      this.#objectEffects.set(msg.objectId, map);
    } else {
      const prev = map.get(msg.label);
      if (prev) this.#effectOrder.delete(prev.seq);
    }
    map.set(msg.label, { ...cloneMessage(msg), seq });
    this.#effectOrder.set(seq, { kind: 'object', objectId: msg.objectId, label: msg.label, seq });
    this.#evictOldestEffectIfNeeded();
    return true;
  }

  #setLocEffect(msg) {
    if (typeof msg.label !== 'string' || !msg.label) return false;
    const seq = this.#nextEffectSeq++;
    const key = String(seq);
    this.#locEffects.set(key, { ...cloneMessage(msg), seq });
    this.#effectOrder.set(seq, { kind: 'loc', key, seq });
    this.#evictOldestEffectIfNeeded();
    return true;
  }

  #stopObjectEffect(msg) {
    if (typeof msg.label !== 'string' || !isValidKey(msg.objectId)) return false;
    const map = this.#objectEffects.get(msg.objectId);
    const existing = map?.get(msg.label);
    if (!existing) return false;
    this.#effectOrder.delete(existing.seq);
    map.delete(msg.label);
    if (map.size === 0) this.#objectEffects.delete(msg.objectId);
    return true;
  }

  apply(message) {
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
      return { applied: false };
    }
    if (PROJECTILE_TYPES.has(message.type)) {
      const projectileId = this.#pushProjectile(message);
      return { applied: true, type: message.type, projectileId };
    }
    switch (message.type) {
      case 'SlowDownEffectMessage':
        this.#slowDowns.push(cloneMessage(message));
        while (this.#slowDowns.length > this.#maxSlowDowns) this.#slowDowns.shift();
        return { applied: true, type: message.type };
      case 'PlayClientEffectObjectMessage':
      case 'PlayClientEffectObjectTransformMessage':
        this.#setObjectEffect(message);
        return { applied: true, type: message.type };
      case 'PlayClientEffectLocMessage':
        this.#setLocEffect(message);
        return { applied: true, type: message.type };
      case 'StopClientEffectObjectByLabelMessage': {
        const stopped = this.#stopObjectEffect(message);
        return { applied: true, type: message.type, stopped, softTerminate: message.softTerminate };
      }
      case 'PlayClientEventObjectMessage':
      case 'PlayClientEventLocMessage':
        this.#lastEvent = cloneMessage(message);
        return { applied: true, type: message.type };
      case 'PlayMusicMessage':
        this.#activeMusic = typeof message.musicName === 'string' && message.musicName
          ? {
            musicName: message.musicName,
            sourceObjId: message.sourceObjId,
            playType: message.playType,
            loop: Boolean(message.loop),
          }
          : null;
        return { applied: true, type: message.type };
      case 'PlayCutSceneMessage':
        this.#activeCutscene = typeof message.cutSceneName === 'string' && message.cutSceneName
          ? { cutSceneName: message.cutSceneName }
          : null;
        return { applied: true, type: message.type };
      default:
        return { applied: false };
    }
  }

  applyPacket(packet) {
    const msg = parseCombatMessage(packet);
    if (!msg) return { applied: false };
    return this.apply(msg);
  }

  advance(dtSeconds) {
    if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) return 0;
    let expired = 0;
    for (const [id, entry] of this.#projectiles) {
      if (entry.remaining === null) continue;
      entry.remaining -= dtSeconds;
      if (entry.remaining <= 0) {
        this.#projectiles.delete(id);
        expired += 1;
      }
    }
    return expired;
  }

  getObjectEffect(objectId, label) {
    const entry = this.#objectEffects.get(objectId)?.get(label);
    return entry ? cloneMessage(entry) : null;
  }

  getActiveProjectiles() {
    return Array.from(this.#projectiles.values(), cloneMessage);
  }

  getActiveEffects() {
    const effects = [];
    for (const labels of this.#objectEffects.values()) {
      for (const entry of labels.values()) effects.push(cloneMessage(entry));
    }
    for (const entry of this.#locEffects.values()) effects.push(cloneMessage(entry));
    effects.sort((a, b) => a.seq - b.seq);
    return effects;
  }

  getActiveMusic() {
    return this.#activeMusic ? { ...this.#activeMusic } : null;
  }

  getActiveCutscene() {
    return this.#activeCutscene ? { ...this.#activeCutscene } : null;
  }

  getSnapshot() {
    return {
      projectiles: this.getActiveProjectiles(),
      effects: this.getActiveEffects(),
      slowDowns: this.#slowDowns.map(cloneMessage),
      music: this.getActiveMusic(),
      cutscene: this.getActiveCutscene(),
      lastEvent: this.#lastEvent ? cloneMessage(this.#lastEvent) : null,
    };
  }

  clear() {
    this.#projectiles.clear();
    this.#objectEffects.clear();
    this.#effectOrder.clear();
    this.#locEffects.clear();
    this.#slowDowns.length = 0;
    this.#activeMusic = null;
    this.#activeCutscene = null;
    this.#lastEvent = null;
  }
}
