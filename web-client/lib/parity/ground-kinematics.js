// Pure ground kinematics, UpdateTransform quantization, dead-reckoning
// interpolation, chase-camera solver, and combat/interact range band helpers.
//
// Cross-checked against:
//   lib/world-messages.js:426-437 (UpdateTransform* wire decode)
//   lib/chase.js (FreeChaseCamera anchor/stop ranges)
//   engine/shared/library/sharedNetworkMessages/src/shared/clientGameServer/UpdateTransformMessage.cpp
//   engine/shared/library/sharedNetworkMessages/src/shared/clientGameServer/UpdateTransformWithParentMessage.cpp
//   engine/client/library/clientGame/src/shared/camera/FreeChaseCamera.cpp:60,591
//
// Zero-dependency browser/Node-safe ESM (no DOM or Node built-in APIs).

export const WORLD_POSITION_SCALE = 4; // int16 / 4 => +/-8191.75 m
export const CELL_POSITION_SCALE = 8; // int16 / 8 => +/-4095.875 m
export const YAW_QUANT_SCALE = 16; // int8 / 16
export const INT16_MAX_SYM = 32767;
export const INT8_MAX_SYM = 127;
export const WORLD_POSITION_LIMIT = INT16_MAX_SYM / WORLD_POSITION_SCALE; // 8191.75
export const CELL_POSITION_LIMIT = INT16_MAX_SYM / CELL_POSITION_SCALE; // 4095.875

export const CAMERA_MAX_PITCH_FABS = Math.PI / 2 - Math.PI / 64; // FreeChaseCamera.cpp:60
export const CAMERA_THIRD_PERSON_MIN_PITCH = -1.0; // FreeChaseCamera.cpp:591
export const DEFAULT_INTERACT_RANGE = 6.0;
export const DEFAULT_WARP_DISTANCE = 15.0;

const TWO_PI = Math.PI * 2;
const ZERO_EPSILON = 1e-9;

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isFiniteVec3(v) {
  return Boolean(v) && isFiniteNumber(v.x) && isFiniteNumber(v.y) && isFiniteNumber(v.z);
}

function clamp(min, value, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function normalizeZero(n) {
  return n === 0 ? 0 : n;
}

function normalizeParentId(parentId) {
  if (parentId === undefined || parentId === null || parentId === '') return '0';
  if (typeof parentId === 'string') return parentId;
  if (typeof parentId === 'bigint' || (typeof parentId === 'number' && Number.isFinite(parentId))) {
    return String(parentId);
  }
  return '0';
}

export function wrapAngle(radians) {
  if (!isFiniteNumber(radians)) return 0;
  let a = (radians + Math.PI) % TWO_PI;
  if (a < 0) a += TWO_PI;
  a -= Math.PI;
  if (a === -Math.PI) return Math.PI;
  return normalizeZero(a);
}

export function shortestYawDelta(fromYaw, toYaw) {
  if (!isFiniteNumber(fromYaw) || !isFiniteNumber(toYaw)) return 0;
  return wrapAngle(toYaw - fromYaw);
}

// Unsigned 32-bit wrap-safe sequence comparison (RFC 1982 half-space style).
// Returns > 0 if nextSeq is newer than prevSeq, < 0 if older, 0 if equal.
export function compareSequenceUint32(prevSeq, nextSeq) {
  return ((nextSeq >>> 0) - (prevSeq >>> 0)) | 0;
}

// 1. Exact wire quantization matching UpdateTransformMessage.cpp:89-95
// and UpdateTransformWithParentMessage.cpp:91-97.
export function quantizeUpdateTransform({
  position,
  yaw = 0,
  lookAtYaw = 0,
  useLookAtYaw = false,
  speed = 0,
  sequence = 0,
  parentId = '0',
  local = undefined,
} = {}) {
  if (
    !isFiniteVec3(position) ||
    !isFiniteNumber(yaw) ||
    !isFiniteNumber(lookAtYaw) ||
    !isFiniteNumber(speed) ||
    !isFiniteNumber(sequence)
  ) {
    return null;
  }

  const normalizedParent = normalizeParentId(parentId);
  const isLocal = local !== undefined ? Boolean(local) : normalizedParent !== '0' && normalizedParent !== '';
  const scale = isLocal ? CELL_POSITION_SCALE : WORLD_POSITION_SCALE;

  const qPos = (coord) => normalizeZero(Math.trunc(clamp(-INT16_MAX_SYM, coord * scale, INT16_MAX_SYM)));
  const qYaw = (rad) =>
    normalizeZero(Math.trunc(clamp(-INT8_MAX_SYM, wrapAngle(rad) * YAW_QUANT_SCALE, INT8_MAX_SYM)));

  return {
    parentId: isLocal ? normalizedParent : '0',
    local: isLocal,
    qx: qPos(position.x),
    qy: qPos(position.y),
    qz: qPos(position.z),
    sequence: sequence >>> 0,
    speed: normalizeZero(Math.trunc(clamp(-128, speed, 127))),
    qYaw: qYaw(yaw),
    qLookAtYaw: qYaw(lookAtYaw),
    useLookAtYaw: Boolean(useLookAtYaw),
  };
}

export function dequantizeUpdateTransform(packed) {
  if (
    !packed ||
    !isFiniteNumber(packed.qx) ||
    !isFiniteNumber(packed.qy) ||
    !isFiniteNumber(packed.qz) ||
    !isFiniteNumber(packed.qYaw) ||
    !isFiniteNumber(packed.speed) ||
    !isFiniteNumber(packed.sequence)
  ) {
    return null;
  }

  const parentId = normalizeParentId(packed.parentId);
  const isLocal = packed.local !== undefined ? Boolean(packed.local) : parentId !== '0' && parentId !== '';
  const scale = isLocal ? CELL_POSITION_SCALE : WORLD_POSITION_SCALE;

  const qx = clamp(-INT16_MAX_SYM, Math.trunc(packed.qx), INT16_MAX_SYM);
  const qy = clamp(-INT16_MAX_SYM, Math.trunc(packed.qy), INT16_MAX_SYM);
  const qz = clamp(-INT16_MAX_SYM, Math.trunc(packed.qz), INT16_MAX_SYM);
  const qYaw = clamp(-INT8_MAX_SYM, Math.trunc(packed.qYaw), INT8_MAX_SYM);
  const qLookAtYaw = isFiniteNumber(packed.qLookAtYaw)
    ? clamp(-INT8_MAX_SYM, Math.trunc(packed.qLookAtYaw), INT8_MAX_SYM)
    : 0;

  const yaw = normalizeZero(qYaw / YAW_QUANT_SCALE);
  const lookAtYaw = normalizeZero(qLookAtYaw / YAW_QUANT_SCALE);

  return {
    parentId: isLocal ? parentId : '0',
    local: isLocal,
    position: {
      x: normalizeZero(qx / scale),
      y: normalizeZero(qy / scale),
      z: normalizeZero(qz / scale),
    },
    sequence: packed.sequence >>> 0,
    speed: normalizeZero(Math.trunc(clamp(-128, packed.speed, 127))),
    yaw,
    lookAtYaw,
    useLookAtYaw: Boolean(packed.useLookAtYaw),
    rotation: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
  };
}

// 2. Smooth dead-reckoning ground actor interpolation (30/60/144 Hz safe).
// Supports uint32 sequence-wrap filtering, cell-parent transitions, warp snaps,
// zero-drift stops, and bounded per-frame displacement (< 2.5 / FPS for ~2 m/s walking).
export function interpolateGroundActor(
  state,
  target,
  dt,
  {
    responseRate = 12,
    warpDistance = DEFAULT_WARP_DISTANCE,
    stopEpsilon = 0.005,
    maxSpeed = 2.4,
    yawResponseRate = 16,
    ignoreSequence = false,
  } = {},
) {
  if (!target || !isFiniteVec3(target.position) || !isFiniteNumber(dt)) return null;

  const targetParent = normalizeParentId(target.parentId);
  const targetSeq = (target.sequence ?? 0) >>> 0;
  const targetYaw = isFiniteNumber(target.yaw) ? wrapAngle(target.yaw) : 0;
  const targetSpeed = isFiniteNumber(target.speed) ? target.speed : 0;

  // Initial sample snap.
  if (!state || !isFiniteVec3(state.position)) {
    return {
      position: { x: target.position.x, y: target.position.y, z: target.position.z },
      yaw: targetYaw,
      speed: targetSpeed,
      parentId: targetParent,
      sequence: targetSeq,
      velocity: { x: 0, y: 0, z: 0 },
      displacement: 0,
      remainingError: 0,
      event: 'init',
      stale: false,
    };
  }

  const prevParent = normalizeParentId(state.parentId);
  const prevSeq = (state.sequence ?? 0) >>> 0;
  const prevYaw = isFiniteNumber(state.yaw) ? wrapAngle(state.yaw) : 0;

  // Reject stale out-of-order packets with uint32 wrap-safe sequence comparison.
  if (!ignoreSequence && target.sequence !== undefined && state.sequence !== undefined) {
    if (compareSequenceUint32(prevSeq, targetSeq) < 0) {
      return {
        position: { x: state.position.x, y: state.position.y, z: state.position.z },
        yaw: prevYaw,
        speed: isFiniteNumber(state.speed) ? state.speed : 0,
        parentId: prevParent,
        sequence: prevSeq,
        velocity: { x: 0, y: 0, z: 0 },
        displacement: 0,
        remainingError: Math.hypot(
          target.position.x - state.position.x,
          target.position.y - state.position.y,
          target.position.z - state.position.z,
        ),
        event: 'stale',
        stale: true,
      };
    }
  }

  // Cell-parent change must snap (different coordinate frames).
  if (targetParent !== prevParent) {
    return {
      position: { x: target.position.x, y: target.position.y, z: target.position.z },
      yaw: targetYaw,
      speed: targetSpeed,
      parentId: targetParent,
      sequence: targetSeq,
      velocity: { x: 0, y: 0, z: 0 },
      displacement: 0,
      remainingError: 0,
      event: 'parent-change',
      stale: false,
    };
  }

  const dx = target.position.x - state.position.x;
  const dy = target.position.y - state.position.y;
  const dz = target.position.z - state.position.z;
  const dist = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz) || !Number.isFinite(dist)) {
    return null;
  }

  // Warp detection on large jumps (teleport / resync).
  if (dist > warpDistance) {
    return {
      position: { x: target.position.x, y: target.position.y, z: target.position.z },
      yaw: targetYaw,
      speed: targetSpeed,
      parentId: targetParent,
      sequence: targetSeq,
      velocity: { x: 0, y: 0, z: 0 },
      displacement: dist,
      remainingError: 0,
      event: 'warp',
      stale: false,
    };
  }

  // Zero-drift stop when stopped and within epsilon.
  if (targetSpeed === 0 && dist <= stopEpsilon) {
    return {
      position: { x: target.position.x, y: target.position.y, z: target.position.z },
      yaw: targetYaw,
      speed: 0,
      parentId: targetParent,
      sequence: targetSeq,
      velocity: { x: 0, y: 0, z: 0 },
      displacement: dist,
      remainingError: 0,
      event: 'stopped',
      stale: false,
    };
  }

  if (dt <= 0) {
    return {
      position: { x: state.position.x, y: state.position.y, z: state.position.z },
      yaw: prevYaw,
      speed: targetSpeed,
      parentId: targetParent,
      sequence: targetSeq,
      velocity: { x: 0, y: 0, z: 0 },
      displacement: 0,
      remainingError: dist,
      event: 'hold',
      stale: false,
    };
  }

  const safeResponseRate = isFiniteNumber(responseRate) && responseRate > 0 ? responseRate : 0;
  const alpha = 1 - Math.exp(-safeResponseRate * dt);
  let stepDist = dist * alpha;
  const speedCap = isFiniteNumber(maxSpeed) && maxSpeed > 0 ? maxSpeed : Infinity;
  const maxStep = speedCap * dt;
  if (stepDist > maxStep) stepDist = maxStep;

  let nextPos;
  let displacement;
  if (dist <= ZERO_EPSILON || stepDist >= dist) {
    nextPos = { x: target.position.x, y: target.position.y, z: target.position.z };
    displacement = dist;
  } else {
    const ratio = stepDist / dist;
    nextPos = {
      x: state.position.x + dx * ratio,
      y: state.position.y + dy * ratio,
      z: state.position.z + dz * ratio,
    };
    displacement = stepDist;
  }

  const safeYawResponseRate = isFiniteNumber(yawResponseRate) && yawResponseRate > 0 ? yawResponseRate : 0;
  const yawAlpha = 1 - Math.exp(-safeYawResponseRate * dt);
  const nextYaw = wrapAngle(prevYaw + shortestYawDelta(prevYaw, targetYaw) * yawAlpha);
  const remainingError = Math.hypot(
    target.position.x - nextPos.x,
    target.position.y - nextPos.y,
    target.position.z - nextPos.z,
  );
  const velocity = {
    x: (nextPos.x - state.position.x) / dt,
    y: (nextPos.y - state.position.y) / dt,
    z: (nextPos.z - state.position.z) / dt,
  };

  return {
    position: nextPos,
    yaw: nextYaw,
    speed: targetSpeed,
    parentId: targetParent,
    sequence: targetSeq,
    velocity,
    displacement,
    remainingError,
    event: 'move',
    stale: false,
  };
}

// 3. 2D/3D ground range, elevation delta, and shortest-arc yaw delta ([-PI, PI]).
export function computeGroundDistanceAndBearing(from, to, currentYaw = 0) {
  if (!isFiniteVec3(from) || !isFiniteVec3(to) || !isFiniteNumber(currentYaw)) return null;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const distance2d = Math.hypot(dx, dz);
  const distance3d = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz) || !Number.isFinite(distance2d) || !Number.isFinite(distance3d)) {
    return null;
  }
  const bearing = distance2d > ZERO_EPSILON ? wrapAngle(Math.atan2(dx, dz)) : wrapAngle(currentYaw);
  const yawDelta = shortestYawDelta(currentYaw, bearing);
  return {
    distance2d,
    distance3d,
    dx,
    dy,
    dz,
    elevationDelta: dy,
    bearing,
    yawDelta,
  };
}

// 4. Pure chase-camera orbit/pitch/distance/terrain-clearance solver.
// Matches FreeChaseCamera.cpp pitch limits (first-person +/-MAX_PITCH_FABS,
// third-person min -1.0 rad) and SWG left-handed +Z forward / +Y up frame.
// Positive pitch tilts look direction downward and elevates camera behind anchor.
export function computeCameraChasePose({
  anchor,
  yaw = 0,
  pitch = 0.25,
  distance = 6,
  firstPerson = false,
  groundHeight = null,
  minClearance = 0.35,
  minDistance = 0,
  maxDistance = 100,
  minPitchThirdPerson = CAMERA_THIRD_PERSON_MIN_PITCH,
  maxPitchFabs = CAMERA_MAX_PITCH_FABS,
} = {}) {
  if (
    !isFiniteVec3(anchor) ||
    !isFiniteNumber(yaw) ||
    !isFiniteNumber(pitch) ||
    !isFiniteNumber(distance) ||
    !isFiniteNumber(minClearance) ||
    !isFiniteNumber(minDistance) ||
    !isFiniteNumber(maxDistance) ||
    !isFiniteNumber(minPitchThirdPerson) ||
    !isFiniteNumber(maxPitchFabs)
  ) {
    return null;
  }

  const clampedYaw = wrapAngle(yaw);
  const minPitch = firstPerson ? -Math.abs(maxPitchFabs) : minPitchThirdPerson;
  const maxPitch = Math.abs(maxPitchFabs);
  const clampedPitch = clamp(minPitch, pitch, maxPitch);
  const clampedDist = firstPerson ? 0 : clamp(Math.max(0, minDistance), distance, Math.max(0, maxDistance));

  const cosPitch = Math.cos(clampedPitch);
  const sinPitch = Math.sin(clampedPitch);
  const sinYaw = Math.sin(clampedYaw);
  const cosYaw = Math.cos(clampedYaw);

  const forward = {
    x: sinYaw * cosPitch,
    y: -sinPitch,
    z: cosYaw * cosPitch,
  };

  let position = {
    x: anchor.x - forward.x * clampedDist,
    y: anchor.y - forward.y * clampedDist,
    z: anchor.z - forward.z * clampedDist,
  };
  if (!isFiniteVec3(position)) return null;

  let terrainClamped = false;
  if (groundHeight !== null && groundHeight !== undefined) {
    const sampleY = typeof groundHeight === 'function' ? groundHeight(position.x, position.z) : groundHeight;
    if (isFiniteNumber(sampleY)) {
      const floorY = sampleY + Math.max(0, minClearance);
      if (position.y < floorY) {
        position = { ...position, y: floorY };
        terrainClamped = true;
      }
    }
  }

  let effectivePitch = clampedPitch;
  let effectiveForward = forward;
  if (terrainClamped && clampedDist > ZERO_EPSILON) {
    const toAnchor = {
      x: anchor.x - position.x,
      y: anchor.y - position.y,
      z: anchor.z - position.z,
    };
    const len = Math.hypot(toAnchor.x, toAnchor.y, toAnchor.z);
    if (Number.isFinite(len) && len > ZERO_EPSILON) {
      effectiveForward = {
        x: toAnchor.x / len,
        y: toAnchor.y / len,
        z: toAnchor.z / len,
      };
      effectivePitch = Math.atan2(-toAnchor.y, Math.hypot(toAnchor.x, toAnchor.z));
    }
  }

  return {
    position,
    lookAt: { x: anchor.x, y: anchor.y, z: anchor.z },
    forward: effectiveForward,
    yaw: clampedYaw,
    pitch: clampedPitch,
    effectivePitch,
    distance: clampedDist,
    firstPerson: Boolean(firstPerson),
    terrainClamped,
  };
}

// 5. SWG weapon/ability/converse range band checks.
export function evaluateRangeBand({
  from,
  to,
  mode = 'weapon',
  minRange = 0,
  maxRange = 64,
  optimalRange = null,
  optimalTolerance = 0,
  interactRange = DEFAULT_INTERACT_RANGE,
  use3d = true,
} = {}) {
  if (!isFiniteVec3(from) || !isFiniteVec3(to)) {
    return {
      inRange: false,
      reason: 'invalid',
      band: 'invalid',
      distance: NaN,
      distance2d: NaN,
      distance3d: NaN,
      deficit: 0,
      excess: 0,
    };
  }

  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const distance2d = Math.hypot(dx, dz);
  const distance3d = Math.hypot(dx, dy, dz);
  const distance = use3d ? distance3d : distance2d;
  if (!Number.isFinite(distance2d) || !Number.isFinite(distance3d)) {
    return { inRange: false, reason: 'invalid', band: 'invalid', distance: NaN, distance2d: NaN, distance3d: NaN, deficit: 0, excess: 0 };
  }

  if (mode === 'converse' || mode === 'use' || mode === 'interact') {
    if (!isFiniteNumber(interactRange) || interactRange < 0) {
      return { inRange: false, reason: 'invalid', band: 'invalid', distance, distance2d, distance3d, deficit: 0, excess: 0 };
    }
    const inRange = distance <= interactRange;
    return {
      inRange,
      reason: inRange ? 'ok' : 'too_far',
      band: inRange ? 'in_range' : 'out_of_range_far',
      distance,
      distance2d,
      distance3d,
      deficit: 0,
      excess: inRange ? 0 : distance - interactRange,
    };
  }

  if (
    !isFiniteNumber(minRange) ||
    !isFiniteNumber(maxRange) ||
    minRange < 0 ||
    maxRange < minRange
  ) {
    return { inRange: false, reason: 'invalid', band: 'invalid', distance, distance2d, distance3d, deficit: 0, excess: 0 };
  }

  if (distance < minRange) {
    return {
      inRange: false,
      reason: 'too_close',
      band: 'out_of_range_close',
      distance,
      distance2d,
      distance3d,
      deficit: minRange - distance,
      excess: 0,
    };
  }

  if (distance > maxRange) {
    return {
      inRange: false,
      reason: 'too_far',
      band: 'out_of_range_far',
      distance,
      distance2d,
      distance3d,
      deficit: 0,
      excess: distance - maxRange,
    };
  }

  let band = 'in_range';
  if (isFiniteNumber(optimalRange) && isFiniteNumber(optimalTolerance) && optimalTolerance >= 0) {
    if (distance < optimalRange - optimalTolerance) band = 'suboptimal_close';
    else if (distance > optimalRange + optimalTolerance) band = 'suboptimal_far';
    else band = 'optimal';
  }

  return {
    inRange: true,
    reason: 'ok',
    band,
    distance,
    distance2d,
    distance3d,
    deficit: 0,
    excess: 0,
  };
}
