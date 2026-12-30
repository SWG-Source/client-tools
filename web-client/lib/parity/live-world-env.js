// Live Tier-0 World Environment & Effects runtime.
// Wires real SWG binary codecs and parity subsystem models from lib/parity/:
//   - index.js (parseParityMessage)
//   - world-tier0.js (EnvironmentClock)
//   - world-entity-store.js (ParityEntityStore)
//   - combat-messages.js (CombatEffectTracker)
//   - controller-messages.js (CM_CODES, CM_FLAGS, OBJ_CONTROLLER_MESSAGE_OPCODE,
//     encodeObjControllerMessage, parseObjControllerMessage)
//   - ground-kinematics.js (dequantizeUpdateTransform, wrapAngle)
//
// Zero DOM/window globals, zero external dependencies.

import { opcode } from '../login.js';
import { parseParityMessage } from './index.js';
import { EnvironmentClock } from './world-tier0.js';
import { ParityEntityStore } from './world-entity-store.js';
import { CombatEffectTracker } from './combat-messages.js';
import {
  CM_CODES,
  CM_FLAGS,
  OBJ_CONTROLLER_MESSAGE_OPCODE,
  encodeObjControllerMessage,
  parseObjControllerMessage,
} from './controller-messages.js';
import { dequantizeUpdateTransform, wrapAngle } from './ground-kinematics.js';

const OPCODE_UPDATE_TRANSFORM = opcode('UpdateTransformMessage');
const UINT32_MAX = 0xffffffff;
const INT32_MAX = 0x7fffffff;

// Deterministic weather presentation levels keyed by ServerWeatherMessage.index.
// Wire packets only carry { index, windVelocity }; cloud/rain/fog are derived
// locally unless callers supply custom opts.weatherProfiles.
export const DEFAULT_WEATHER_PROFILES = Object.freeze({
  0: Object.freeze({ label: 'Clear', cloud: 0.1, rain: 0.0, fog: 0.05 }),
  1: Object.freeze({ label: 'Partly Cloudy', cloud: 0.45, rain: 0.0, fog: 0.12 }),
  2: Object.freeze({ label: 'Overcast / Rain', cloud: 0.8, rain: 0.5, fog: 0.35 }),
  3: Object.freeze({ label: 'Heavy Storm', cloud: 1.0, rain: 0.95, fog: 0.65 }),
});

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function asUint8(bytes) {
  if (!(bytes instanceof Uint8Array)) return null;
  try {
    const backing = bytes.buffer;
    if (!backing || backing.detached) return null;
    return new Uint8Array(backing, bytes.byteOffset, bytes.byteLength);
  } catch {
    return null;
  }
}

function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (ArrayBuffer.isView(value)) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      deepFreeze(value[i], seen);
    }
    return Object.freeze(value);
  }
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    deepFreeze(value[keys[i]], seen);
  }
  return Object.freeze(value);
}

function coerceSeconds(value) {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return Number(value);
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

function normalizeVec3(input, fallback = { x: 0, y: 0, z: 0 }) {
  if (Array.isArray(input) && input.length >= 3) {
    const [x, y, z] = input;
    if (isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(z)) {
      return { x, y, z };
    }
  }
  if (input && typeof input === 'object') {
    const { x, y, z } = input;
    if (isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(z)) {
      return { x, y, z };
    }
  }
  return { x: fallback.x, y: fallback.y, z: fallback.z };
}

function normalizeWindArray(msg) {
  if (Array.isArray(msg?.wind) && msg.wind.length === 3) {
    const [x, y, z] = msg.wind;
    if (isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(z)) return [x, y, z];
  }
  const wv = msg?.windVelocity;
  if (wv && typeof wv === 'object' && isFiniteNumber(wv.x) && isFiniteNumber(wv.y) && isFiniteNumber(wv.z)) {
    return [wv.x, wv.y, wv.z];
  }
  return null;
}

function yawToQuat(yaw) {
  const half = yaw * 0.5;
  return { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
}

function quatToYaw(q) {
  if (!q || typeof q !== 'object') return 0;
  const x = isFiniteNumber(q.x) ? q.x : 0;
  const y = isFiniteNumber(q.y) ? q.y : 0;
  const z = isFiniteNumber(q.z) ? q.z : 0;
  const w = isFiniteNumber(q.w) ? q.w : 1;
  const siny = 2 * (w * y + x * z);
  const cosy = 1 - 2 * (y * y + z * z);
  return wrapAngle(Math.atan2(siny, cosy));
}

function normalizeIdString(value, fallback = '0') {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string' && /^-?\d{1,20}$/.test(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return fallback;
}

function decodeUpdateTransformWire(bytes) {
  // Wire layout matching lib/world-messages.js:483-493 (UpdateTransformMessage):
  //   u16(members=8) + u32(opcode) + i64(id) + i16(qx) + i16(qy) + i16(qz)
  //   + u32(sequence) + i8(speed) + i8(qYaw)  => 26 bytes total.
  if (bytes.byteLength !== 26) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const members = view.getUint16(0, true);
  const cmd = view.getUint32(2, true);
  if (members !== 8 || cmd !== OPCODE_UPDATE_TRANSFORM) return null;
  const id = view.getBigInt64(6, true).toString();
  const qx = view.getInt16(14, true);
  const qy = view.getInt16(16, true);
  const qz = view.getInt16(18, true);
  const sequence = view.getUint32(20, true);
  const speed = view.getInt8(24);
  const qYaw = view.getInt8(25);
  const dq = dequantizeUpdateTransform({
    parentId: '0',
    local: false,
    qx,
    qy,
    qz,
    sequence,
    speed,
    qYaw,
  });
  if (!dq) return null;
  return {
    type: 'UpdateTransformMessage',
    id,
    parent: '0',
    position: dq.position,
    sequence: dq.sequence,
    speed: dq.speed,
    yaw: dq.yaw,
    rotation: {
      x: dq.rotation[0],
      y: dq.rotation[1],
      z: dq.rotation[2],
      w: dq.rotation[3],
    },
  };
}

function clamp01(value, fallback) {
  if (!isFiniteNumber(value)) return fallback;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function resolveWeatherProfile(index, profiles) {
  if (profiles && Object.hasOwn(profiles, index)) {
    const p = profiles[index];
    if (p && typeof p === 'object') {
      return {
        label: typeof p.label === 'string' ? p.label : `Index ${index}`,
        cloud: clamp01(p.cloud, 0),
        rain: clamp01(p.rain, 0),
        fog: clamp01(p.fog, 0),
      };
    }
  }
  const fallbackKey = index >= 3 ? 3 : index <= 0 ? 0 : index;
  const base = DEFAULT_WEATHER_PROFILES[fallbackKey];
  return index > 3
    ? { ...base, label: `${base.label} (${index})` }
    : { ...base };
}

function cloneClockSample(sample) {
  return {
    timeSeconds: sample.timeSeconds,
    hasServerTime: sample.hasServerTime,
    epochSeconds: sample.epochSeconds,
    cycleSeconds: sample.cycleSeconds,
    secondsInCycle: sample.secondsInCycle,
    timeRatio: sample.timeRatio,
    locked: sample.locked,
    hour: sample.hour,
    minute: sample.minute,
    isDay: sample.isDay,
    isNight: sample.isNight,
    solar: {
      elevation: sample.solar.elevation,
      azimuth: sample.solar.azimuth,
      direction: [...sample.solar.direction],
      intensity: sample.solar.intensity,
    },
    renderSettings: { ...sample.renderSettings },
  };
}

function normalizeEffectMessage(msg) {
  if (msg.type === 'StopClientEffectObjectByLabel') {
    return {
      ...msg,
      type: 'StopClientEffectObjectByLabelMessage',
    };
  }
  return msg;
}

export function createWorldEnvRuntime(opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const weatherProfiles = options.weatherProfiles && typeof options.weatherProfiles === 'object'
    ? options.weatherProfiles
    : DEFAULT_WEATHER_PROFILES;
  const onTransformPacket = typeof options.onTransformPacket === 'function'
    ? options.onTransformPacket
    : null;

  const clockOptions = {
    dayCycleSeconds: options.dayCycleSeconds ?? 3600,
    lockedRatio: options.lockedRatio ?? null,
    windTransitionSeconds: options.windTransitionSeconds ?? 0,
    renderProfile: options.renderProfile ?? 'historical',
    renderOverrides: options.renderOverrides ?? {},
  };

  const effectOptions = {
    maxProjectiles: options.maxProjectiles ?? 256,
    maxEffects: options.maxEffects ?? 512,
    maxSlowDowns: options.maxSlowDowns ?? 64,
  };

  const initialPlayerId = normalizeIdString(options.playerId ?? options.objectId, '0');
  const initialSceneName = typeof options.sceneName === 'string' ? options.sceneName : '';
  const initialPosition = normalizeVec3(options.startPosition ?? options.position, { x: 0, y: 0, z: 0 });
  const initialYaw = isFiniteNumber(options.startYaw ?? options.yaw)
    ? wrapAngle(options.startYaw ?? options.yaw)
    : 0;

  let clock = new EnvironmentClock(clockOptions);
  const effects = new CombatEffectTracker(effectOptions);
  const entities = new ParityEntityStore({ maxEntities: options.maxEntities ?? 1024 });
  const listeners = new Set();

  let scene = {
    started: false,
    sceneName: initialSceneName,
    objectId: initialPlayerId,
    templateName: '',
    disableWorldSnapshot: false,
    startPosition: { ...initialPosition },
    startYaw: initialYaw,
  };

  let movement = {
    objectId: initialPlayerId,
    position: { ...initialPosition },
    yaw: initialYaw,
    lookAtYaw: initialYaw,
    useLookAtYaw: false,
    rotation: yawToQuat(initialYaw),
    speed: 0,
    sequenceNumber: 0,
    syncStamp: 0,
    parent: '0',
    warped: false,
  };

  let weatherOverride = null;

  let stats = {
    packetsApplied: 0,
    messagesApplied: 0,
    transformPacketsBuilt: 0,
    ignoredPackets: 0,
    lastError: null,
  };

  function seedInitialPlayer() {
    if (initialPlayerId !== '0') {
      entities.spawn({
        id: initialPlayerId,
        position: initialPosition,
        rotation: yawToQuat(initialYaw),
        yaw: initialYaw,
        ready: true,
        at: 0,
      });
    }
  }

  seedInitialPlayer();

  function getSnapshot() {
    const sample = clock.sample();
    const derived = resolveWeatherProfile(sample.weather.index, weatherProfiles);
    const cloud = weatherOverride && isFiniteNumber(weatherOverride.cloud)
      ? clamp01(weatherOverride.cloud, derived.cloud)
      : derived.cloud;
    const rain = weatherOverride && isFiniteNumber(weatherOverride.rain)
      ? clamp01(weatherOverride.rain, derived.rain)
      : derived.rain;
    const fog = weatherOverride && isFiniteNumber(weatherOverride.fog)
      ? clamp01(weatherOverride.fog, derived.fog)
      : derived.fog;

    const fxSnap = effects.getSnapshot();
    const playerEntity = movement.objectId !== '0'
      ? entities.snapshotEntity(movement.objectId)
      : null;

    return deepFreeze({
      tier: 0,
      scene: {
        ...scene,
        startPosition: { ...scene.startPosition },
      },
      clock: cloneClockSample(sample),
      weather: {
        index: sample.weather.index,
        previousIndex: sample.weather.previousIndex,
        transitionProgress: sample.weather.transitionProgress,
        wind: [...sample.weather.wind],
        targetWind: [...sample.weather.targetWind],
        windSpeed: sample.weather.windSpeed,
        windDirection: [...sample.weather.windDirection],
        label: derived.label,
        cloud,
        rain,
        fog,
        source: weatherOverride ? 'wire+override' : 'wire-index',
      },
      effects: fxSnap.effects,
      slowDowns: fxSnap.slowDowns,
      music: fxSnap.music,
      cutscene: fxSnap.cutscene,
      movement: {
        ...movement,
        position: { ...movement.position },
        rotation: { ...movement.rotation },
      },
      playerEntity,
      stats: { ...stats },
    });
  }

  function emit() {
    if (listeners.size === 0) return;
    const snap = getSnapshot();
    for (const fn of [...listeners]) {
      fn(snap);
    }
  }

  function ensurePlayerEntity(id, position, rotation, yaw) {
    if (!id || id === '0') return;
    if (!entities.snapshotEntity(id)) {
      entities.spawn({
        id,
        position,
        rotation,
        yaw,
        ready: true,
        at: clock.sample().timeSeconds,
      });
    }
  }

  function applyMovementUpdate({
    objectId,
    position,
    rotation,
    yaw,
    lookAtYaw,
    useLookAtYaw,
    speed,
    sequenceNumber,
    syncStamp,
  }) {
    const targetId = normalizeIdString(objectId, movement.objectId);
    const nextPos = position ? normalizeVec3(position, movement.position) : { ...movement.position };
    const nextYaw = isFiniteNumber(yaw)
      ? wrapAngle(yaw)
      : rotation
        ? quatToYaw(rotation)
        : movement.yaw;
    const nextRot = rotation && isFiniteNumber(rotation.x) && isFiniteNumber(rotation.y)
      && isFiniteNumber(rotation.z) && isFiniteNumber(rotation.w)
      ? { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w }
      : yawToQuat(nextYaw);
    const nextSpeed = isFiniteNumber(speed) ? speed : movement.speed;
    const nextLookAtYaw = isFiniteNumber(lookAtYaw) ? wrapAngle(lookAtYaw) : nextYaw;
    const nextUseLookAt = typeof useLookAtYaw === 'boolean' ? useLookAtYaw : movement.useLookAtYaw;
    const nextSeq = Number.isInteger(sequenceNumber) ? sequenceNumber : movement.sequenceNumber;
    const nextSync = Number.isInteger(syncStamp) ? (syncStamp >>> 0) : movement.syncStamp;

    let warped = false;
    if (targetId !== '0') {
      ensurePlayerEntity(targetId, nextPos, nextRot, nextYaw);
      const motionRes = entities.applyMotion(targetId, {
        sequence: nextSeq >= 0 ? (nextSeq >>> 0) : null,
        position: nextPos,
        rotation: nextRot,
        yaw: nextYaw,
        speed: nextSpeed,
        at: clock.sample().timeSeconds,
      });
      if (!motionRes.ok && motionRes.reason === 'staleSequence') {
        return false;
      }
      warped = Boolean(motionRes.warped);
    }

    if (movement.objectId === '0' || targetId === movement.objectId || targetId === '0') {
      movement = {
        objectId: targetId !== '0' ? targetId : movement.objectId,
        position: nextPos,
        yaw: nextYaw,
        lookAtYaw: nextLookAtYaw,
        useLookAtYaw: nextUseLookAt,
        rotation: nextRot,
        speed: nextSpeed,
        sequenceNumber: nextSeq,
        syncStamp: nextSync,
        parent: '0',
        warped,
      };
    }
    return true;
  }

  function applyMessage(rawMsg) {
    if (!rawMsg || typeof rawMsg !== 'object' || typeof rawMsg.type !== 'string') {
      return { applied: false, reason: 'invalidMessage' };
    }
    const msg = normalizeEffectMessage(rawMsg);
    let applied = false;

    try {
      switch (msg.type) {
        case 'CmdStartScene': {
          const objectId = normalizeIdString(msg.objectId, movement.objectId);
          const startPosition = normalizeVec3(msg.startPosition, movement.position);
          const startYaw = isFiniteNumber(msg.startYaw) ? wrapAngle(msg.startYaw) : movement.yaw;
          const startRotation = yawToQuat(startYaw);

          scene = {
            started: true,
            sceneName: typeof msg.sceneName === 'string' ? msg.sceneName : scene.sceneName,
            objectId,
            templateName: typeof msg.templateName === 'string' ? msg.templateName : '',
            disableWorldSnapshot: Boolean(msg.disableWorldSnapshot),
            startPosition: { ...startPosition },
            startYaw,
          };

          const timeSec = coerceSeconds(msg.timeSeconds);
          if (timeSec !== null) clock.applyServerTime({ timeSeconds: timeSec });
          const epochSec = coerceSeconds(msg.serverEpoch);
          if (epochSec !== null) clock.applyServerEpoch({ epoch: epochSec });

          if (objectId !== '0') {
            entities.spawn({
              id: objectId,
              template: scene.templateName,
              position: startPosition,
              rotation: startRotation,
              yaw: startYaw,
              ready: true,
              at: clock.sample().timeSeconds,
            });
          }

          movement = {
            ...movement,
            objectId,
            position: { ...startPosition },
            yaw: startYaw,
            lookAtYaw: startYaw,
            rotation: startRotation,
            speed: 0,
            warped: false,
          };
          applied = true;
          break;
        }
        case 'ServerTimeMessage': {
          const timeSec = coerceSeconds(msg.timeSeconds);
          if (timeSec === null) return { applied: false, reason: 'invalidTime' };
          clock.applyServerTime({ timeSeconds: timeSec });
          applied = true;
          break;
        }
        case 'ServerNowEpochTime': {
          const epochSec = coerceSeconds(msg.epoch);
          if (epochSec === null) return { applied: false, reason: 'invalidEpoch' };
          clock.applyServerEpoch({ epoch: epochSec });
          applied = true;
          break;
        }
        case 'ServerWeatherMessage': {
          const wind = normalizeWindArray(msg);
          if (!wind || !Number.isInteger(msg.index)) {
            return { applied: false, reason: 'invalidWeather' };
          }
          clock.applyServerWeather({ index: msg.index, wind });
          if (
            isFiniteNumber(msg.cloud) ||
            isFiniteNumber(msg.rain) ||
            isFiniteNumber(msg.fog)
          ) {
            weatherOverride = {
              cloud: isFiniteNumber(msg.cloud) ? msg.cloud : undefined,
              rain: isFiniteNumber(msg.rain) ? msg.rain : undefined,
              fog: isFiniteNumber(msg.fog) ? msg.fog : undefined,
            };
          } else {
            weatherOverride = null;
          }
          applied = true;
          break;
        }
        case 'PlayClientEffectObjectMessage':
        case 'PlayClientEffectLocMessage':
        case 'PlayClientEffectObjectTransformMessage':
        case 'StopClientEffectObjectByLabelMessage':
        case 'SlowDownEffectMessage':
        case 'PlayMusicMessage':
        case 'PlayCutSceneMessage': {
          const res = effects.apply(msg);
          applied = Boolean(res?.applied);
          break;
        }
        case 'UpdateTransformMessage': {
          applied = applyMovementUpdate({
            objectId: msg.id ?? msg.objectId,
            position: msg.position,
            rotation: msg.rotation,
            yaw: msg.yaw,
            speed: msg.speed,
            sequenceNumber: msg.sequence,
          });
          break;
        }
        case 'ObjControllerMessage': {
          if (msg.code === CM_CODES.CM_netUpdateTransform && msg.decoded && msg.payload) {
            const p = msg.payload;
            applied = applyMovementUpdate({
              objectId: msg.target,
              position: p.transform?.position,
              rotation: p.transform?.quaternion,
              yaw: p.useLookAtYaw ? p.lookAtYaw : quatToYaw(p.transform?.quaternion),
              lookAtYaw: p.lookAtYaw,
              useLookAtYaw: p.useLookAtYaw,
              speed: p.speed,
              sequenceNumber: p.sequenceNumber,
              syncStamp: p.syncStamp,
            });
          }
          break;
        }
        default:
          return { applied: false, reason: 'unhandled', type: msg.type };
      }
    } catch (err) {
      stats.lastError = err?.message ?? String(err);
      return { applied: false, reason: 'error', error: stats.lastError };
    }

    if (applied) {
      stats.messagesApplied += 1;
      stats.lastError = null;
      emit();
    }
    return { applied, type: msg.type };
  }

  function applyPacket(bytes) {
    const u8 = asUint8(bytes);
    if (!u8 || u8.byteLength < 6) {
      stats.ignoredPackets += 1;
      return { applied: false, reason: 'invalidPacket' };
    }

    try {
      const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      const cmd = view.getUint32(2, true);

      let decoded = null;
      if (cmd === OBJ_CONTROLLER_MESSAGE_OPCODE) {
        const parsedCtrl = parseObjControllerMessage(u8);
        decoded = { type: 'ObjControllerMessage', ...parsedCtrl };
      } else if (cmd === OPCODE_UPDATE_TRANSFORM) {
        decoded = decodeUpdateTransformWire(u8);
      } else {
        decoded = parseParityMessage(u8);
      }

      if (!decoded) {
        stats.ignoredPackets += 1;
        return { applied: false, reason: 'unknownPacket' };
      }

      const res = applyMessage(decoded);
      if (res.applied) {
        stats.packetsApplied += 1;
      } else {
        stats.ignoredPackets += 1;
      }
      return res;
    } catch (err) {
      stats.ignoredPackets += 1;
      stats.lastError = err?.message ?? String(err);
      return { applied: false, reason: 'decodeError', error: stats.lastError };
    }
  }

  function buildTransformPacket(state = {}) {
    const input = state && typeof state === 'object' ? state : {};
    const position = normalizeVec3(input.position, movement.position);
    const yaw = isFiniteNumber(input.yaw) ? wrapAngle(input.yaw) : movement.yaw;
    const lookAtYaw = isFiniteNumber(input.lookAtYaw) ? wrapAngle(input.lookAtYaw) : yaw;
    const useLookAtYaw = typeof input.useLookAtYaw === 'boolean'
      ? input.useLookAtYaw
      : movement.useLookAtYaw;
    const speed = isFiniteNumber(input.speed) ? input.speed : movement.speed;
    const target = normalizeIdString(input.target ?? input.objectId, movement.objectId);
    const sequenceNumber = Number.isInteger(input.sequenceNumber)
      ? input.sequenceNumber
      : ((movement.sequenceNumber + 1) & INT32_MAX) || 1;
    const syncStamp = Number.isInteger(input.syncStamp)
      ? (input.syncStamp >>> 0)
      : ((movement.syncStamp + 1) >>> 0) & UINT32_MAX;
    const quaternion = input.rotation && isFiniteNumber(input.rotation.x)
      && isFiniteNumber(input.rotation.y) && isFiniteNumber(input.rotation.z)
      && isFiniteNumber(input.rotation.w)
      ? {
        x: input.rotation.x,
        y: input.rotation.y,
        z: input.rotation.z,
        w: input.rotation.w,
      }
      : yawToQuat(yaw);
    const flags = Number.isInteger(input.flags)
      ? (input.flags >>> 0)
      : (CM_FLAGS.SEND | CM_FLAGS.DEST_AUTH_SERVER);
    const value = isFiniteNumber(input.value) ? input.value : 0;

    const payload = {
      syncStamp,
      sequenceNumber,
      transform: { quaternion, position },
      speed,
      lookAtYaw,
      useLookAtYaw,
    };

    const packet = encodeObjControllerMessage({
      flags,
      code: CM_CODES.CM_netUpdateTransform,
      target,
      value,
      payload,
    });

    applyMovementUpdate({
      objectId: target,
      position,
      rotation: quaternion,
      yaw,
      lookAtYaw,
      useLookAtYaw,
      speed,
      sequenceNumber,
      syncStamp,
    });

    stats.transformPacketsBuilt += 1;
    stats.lastError = null;
    if (onTransformPacket) onTransformPacket(packet, payload);
    emit();
    return packet;
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('subscribe listener must be a function');
    }
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }

  function reset() {
    clock = new EnvironmentClock(clockOptions);
    effects.clear();
    entities.clear();
    weatherOverride = null;
    scene = {
      started: false,
      sceneName: initialSceneName,
      objectId: initialPlayerId,
      templateName: '',
      disableWorldSnapshot: false,
      startPosition: { ...initialPosition },
      startYaw: initialYaw,
    };
    movement = {
      objectId: initialPlayerId,
      position: { ...initialPosition },
      yaw: initialYaw,
      lookAtYaw: initialYaw,
      useLookAtYaw: false,
      rotation: yawToQuat(initialYaw),
      speed: 0,
      sequenceNumber: 0,
      syncStamp: 0,
      parent: '0',
      warped: false,
    };
    stats = {
      packetsApplied: 0,
      messagesApplied: 0,
      transformPacketsBuilt: 0,
      ignoredPackets: 0,
      lastError: null,
    };
    seedInitialPlayer();
    emit();
    return getSnapshot();
  }

  return {
    applyPacket,
    applyMessage,
    buildTransformPacket,
    getSnapshot,
    subscribe,
    reset,
  };
}
