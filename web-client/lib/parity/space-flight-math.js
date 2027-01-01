// Pure 3D JTL space flight kinematics, ballistic lead prediction, turn-rate
// steering, nebula sphere/capsule intersection, and ShipUpdateTransformMessage
// dead-reckoning interpolation/extrapolation.
//
// Cross-checked against native C++ definitions under:
//   engine/shared/library/sharedMath/src/shared/Quaternion.cpp
//   engine/shared/library/sharedMath/src/shared/Transform.cpp
//   engine/shared/library/sharedGame/src/shared/dynamics/ShipDynamicsModel.cpp
//   engine/shared/library/sharedGame/src/shared/space/Nebula.cpp
//   engine/client/library/clientGame/src/shared/object/ShipObject.cpp
//   engine/client/library/clientGame/src/shared/controller/RemoteShipController.cpp
//
// SWG uses a left-handed Y-up, +Z-forward local frame:
//   local I (+X) = right, local J (+Y) = up, local K (+Z) = forward
//   yaw_l(+theta)   rotates around +Y (+Z toward +X)
//   pitch_l(+theta) rotates around +X (+Z toward -Y, nose down)
//   roll_l(+theta)  rotates around +Z (+X toward +Y)
//
// Zero-dependency browser/Node-safe ESM (no DOM or Node built-ins).

export const IDENTITY_QUATERNION = Object.freeze({ w: 1, x: 0, y: 0, z: 0 });

const QUAT_EPSILON = 1.19209e-7; // Quaternion.cpp s_quatEpsilon
const ZERO_EPSILON = 1e-12;

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isFiniteVec3(v) {
  return Boolean(v) && isFiniteNumber(v.x) && isFiniteNumber(v.y) && isFiniteNumber(v.z);
}

function isFiniteQuat(q) {
  return Boolean(q) && isFiniteNumber(q.w) && isFiniteNumber(q.x) && isFiniteNumber(q.y) && isFiniteNumber(q.z);
}

function clamp(min, value, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function vecAdd(a, b) {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function vecSub(a, b) {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function vecScale(v, s) {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

function vecDot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function vecLenSq(v) {
  return v.x * v.x + v.y * v.y + v.z * v.z;
}

function vecLen(v) {
  return Math.sqrt(vecLenSq(v));
}

function lerpScalar(a, b, t) {
  const diff = b - a;
  return Number.isFinite(diff) ? a + diff * t : a * (1 - t) + b * t;
}

function vecLerp(a, b, t) {
  return {
    x: lerpScalar(a.x, b.x, t),
    y: lerpScalar(a.y, b.y, t),
    z: lerpScalar(a.z, b.z, t),
  };
}

function clampVecLength(v, maxLen) {
  if (!isFiniteNumber(maxLen)) return { x: v.x, y: v.y, z: v.z };
  if (maxLen <= 0) return { x: 0, y: 0, z: 0 };
  const len = Math.hypot(v.x, v.y, v.z);
  if (len <= maxLen) return { x: v.x, y: v.y, z: v.z };
  if (!Number.isFinite(len) || len === 0) return { x: 0, y: 0, z: 0 };
  return {
    x: (v.x / len) * maxLen,
    y: (v.y / len) * maxLen,
    z: (v.z / len) * maxLen,
  };
}

export function normalizeQuaternion(q) {
  if (!isFiniteQuat(q)) return { ...IDENTITY_QUATERNION };
  const mag = Math.hypot(q.w, q.x, q.y, q.z);
  if (!Number.isFinite(mag) || mag <= Math.sqrt(ZERO_EPSILON)) return { ...IDENTITY_QUATERNION };
  return {
    w: q.w / mag,
    x: q.x / mag,
    y: q.y / mag,
    z: q.z / mag,
  };
}

// Hamilton product matching Quaternion.cpp:341-346.
export function multiplyQuaternions(a, b) {
  if (!isFiniteQuat(a) || !isFiniteQuat(b)) return { ...IDENTITY_QUATERNION };
  return {
    w: a.w * b.w - (a.x * b.x + a.y * b.y + a.z * b.z),
    x: a.w * b.x + b.w * a.x + (a.y * b.z - a.z * b.y),
    y: a.w * b.y + b.w * a.y + (a.z * b.x - a.x * b.z),
    z: a.w * b.z + b.w * a.z + (a.x * b.y - a.y * b.x),
  };
}

// Matches Quaternion(float angle, const Vector &vector) in Quaternion.cpp:94-109.
export function quaternionFromAxisAngle(axis, angleRadians) {
  if (!isFiniteVec3(axis) || !isFiniteNumber(angleRadians)) return { ...IDENTITY_QUATERNION };
  const len = Math.hypot(axis.x, axis.y, axis.z);
  if (!Number.isFinite(len) || !(len > ZERO_EPSILON)) return { ...IDENTITY_QUATERNION };
  const half = 0.5 * angleRadians;
  const sinHalf = Math.sin(half);
  return normalizeQuaternion({
    w: Math.cos(half),
    x: (axis.x / len) * sinHalf,
    y: (axis.y / len) * sinHalf,
    z: (axis.z / len) * sinHalf,
  });
}

// Shortest-path slerp matching Quaternion.cpp:248-295 with clamped cosTheta.
export function slerpQuaternions(a, b, t) {
  const qa = normalizeQuaternion(a);
  const qbRaw = normalizeQuaternion(b);
  if (!isFiniteNumber(t)) return qa;
  const alpha = clamp(0, t, 1);

  const dotOriginal = qa.w * qbRaw.w + qa.x * qbRaw.x + qa.y * qbRaw.y + qa.z * qbRaw.z;
  const qb =
    dotOriginal < 0
      ? { w: -qbRaw.w, x: -qbRaw.x, y: -qbRaw.y, z: -qbRaw.z }
      : qbRaw;

  const cosTheta = clamp(-1, qa.w * qb.w + qa.x * qb.x + qa.y * qb.y + qa.z * qb.z, 1);
  if (1 + cosTheta > QUAT_EPSILON) {
    let c1;
    let c2;
    if (1 - cosTheta > QUAT_EPSILON) {
      const theta = Math.acos(cosTheta);
      const invSin = 1 / Math.sin(theta);
      const tTheta = alpha * theta;
      c1 = Math.sin(theta - tTheta) * invSin;
      c2 = Math.sin(tTheta) * invSin;
    } else {
      c1 = 1 - alpha;
      c2 = alpha;
    }
    return normalizeQuaternion({
      w: c1 * qa.w + c2 * qb.w,
      x: c1 * qa.x + c2 * qb.x,
      y: c1 * qa.y + c2 * qb.y,
      z: c1 * qa.z + c2 * qb.z,
    });
  }

  // Nearly opposite orientations (orthogonal quaternion axis fallback from Quaternion.cpp:285-294).
  const tTheta = Math.PI * alpha;
  const c1 = Math.sin(Math.PI * 0.5 - tTheta);
  const c2 = Math.sin(tTheta);
  return normalizeQuaternion({
    w: c1 * qa.w + c2 * qa.z,
    x: c1 * qa.x - c2 * qa.y,
    y: c1 * qa.y + c2 * qa.x,
    z: c1 * qa.z - c2 * qa.w,
  });
}

// Matches Quaternion::getTransform matrix action on column vector v.
export function rotateVectorByQuaternion(v, q) {
  if (!isFiniteVec3(v)) return { x: 0, y: 0, z: 0 };
  const nq = normalizeQuaternion(q);
  const { w, x, y, z } = nq;
  const qv = { x, y, z };
  const t = vecScale(
    {
      x: qv.y * v.z - qv.z * v.y,
      y: qv.z * v.x - qv.x * v.z,
      z: qv.x * v.y - qv.y * v.x,
    },
    2,
  );
  return {
    x: v.x + w * t.x + (qv.y * t.z - qv.z * t.y),
    y: v.y + w * t.y + (qv.z * t.x - qv.x * t.z),
    z: v.z + w * t.z + (qv.x * t.y - qv.y * t.x),
  };
}

export function rotateVectorByQuaternionInverse(v, q) {
  const nq = normalizeQuaternion(q);
  return rotateVectorByQuaternion(v, { w: nq.w, x: -nq.x, y: -nq.y, z: -nq.z });
}

// 1. Exact quadratic ballistic intercept solver.
// Solves |(targetPos - shooterPos) + (targetVel - shooterVel) * t|^2 = (projectileSpeed * t)^2
// for the smallest t >= 0 (within maxTime). Returns { point, time } or null.
// Unlike ShipObject.cpp:2158 (which inverted its epsilon guard and used max),
// this handles both the linear degenerate case (|v_rel| == projectileSpeed) and
// picks the earliest valid positive intercept root.
export function predictTargetLeadPoint({
  shooterPosition,
  shooterVelocity = { x: 0, y: 0, z: 0 },
  targetPosition,
  targetVelocity,
  projectileSpeed,
  maxTime = Infinity,
} = {}) {
  if (
    !isFiniteVec3(shooterPosition) ||
    !isFiniteVec3(shooterVelocity) ||
    !isFiniteVec3(targetPosition) ||
    !isFiniteVec3(targetVelocity) ||
    !isFiniteNumber(projectileSpeed) ||
    projectileSpeed <= 0 ||
    (typeof maxTime !== 'number' || Number.isNaN(maxTime) || maxTime < 0)
  ) {
    return null;
  }

  const r = vecSub(targetPosition, shooterPosition);
  const v = vecSub(targetVelocity, shooterVelocity);

  const c = vecLenSq(r);
  if (c <= ZERO_EPSILON) {
    return {
      point: { x: targetPosition.x, y: targetPosition.y, z: targetPosition.z },
      time: 0,
    };
  }

  const a = vecLenSq(v) - projectileSpeed * projectileSpeed;
  const b = 2 * vecDot(r, v);

  let time = null;
  if (Math.abs(a) <= ZERO_EPSILON) {
    // Linear equation b*t + c = 0 (target relative speed equals projectile speed).
    if (b < -ZERO_EPSILON) {
      const candidate = -c / b;
      if (candidate >= 0 && candidate <= maxTime) time = candidate;
    }
  } else {
    const discriminant = b * b - 4 * a * c;
    if (discriminant < 0) return null;
    const sqrtDisc = Math.sqrt(Math.max(0, discriminant));
    const t1 = (-b - sqrtDisc) / (2 * a);
    const t2 = (-b + sqrtDisc) / (2 * a);
    const candidates = [t1, t2].filter((t) => Number.isFinite(t) && t >= 0 && t <= maxTime);
    if (candidates.length > 0) {
      time = Math.min(...candidates);
    }
  }

  if (time === null || !Number.isFinite(time)) return null;
  const point = vecAdd(targetPosition, vecScale(targetVelocity, time));
  if (!isFiniteVec3(point)) return null;
  return { point, time };
}

// 2. Quaternion angular velocity + linear velocity step with renormalization and clamping.
// Rotation order matches ShipDynamicsModel.cpp:54-66: local yaw, then pitch, then roll.
export function integrateShipTransform({
  position,
  orientation = IDENTITY_QUATERNION,
  velocity = { x: 0, y: 0, z: 0 },
  yawRate = 0,
  pitchRate = 0,
  rollRate = 0,
  dt,
  maxLinearSpeed = Infinity,
  maxAngularRate = Infinity,
  zoneHalfExtent = null,
  zoneBoundary = 32,
} = {}) {
  if (
    !isFiniteVec3(position) ||
    !isFiniteQuat(orientation) ||
    !isFiniteVec3(velocity) ||
    !isFiniteNumber(yawRate) ||
    !isFiniteNumber(pitchRate) ||
    !isFiniteNumber(rollRate) ||
    !isFiniteNumber(dt)
  ) {
    return null;
  }

  const baseQuat = normalizeQuaternion(orientation);
  const clampedYaw = isFiniteNumber(maxAngularRate)
    ? clamp(-Math.abs(maxAngularRate), yawRate, Math.abs(maxAngularRate))
    : yawRate;
  const clampedPitch = isFiniteNumber(maxAngularRate)
    ? clamp(-Math.abs(maxAngularRate), pitchRate, Math.abs(maxAngularRate))
    : pitchRate;
  const clampedRoll = isFiniteNumber(maxAngularRate)
    ? clamp(-Math.abs(maxAngularRate), rollRate, Math.abs(maxAngularRate))
    : rollRate;
  const clampedVel = clampVecLength(velocity, maxLinearSpeed);

  if (dt <= 0) {
    return {
      position: { x: position.x, y: position.y, z: position.z },
      orientation: baseQuat,
      velocity: clampedVel,
      yawRate: clampedYaw,
      pitchRate: clampedPitch,
      rollRate: clampedRoll,
      forward: rotateVectorByQuaternion({ x: 0, y: 0, z: 1 }, baseQuat),
    };
  }

  // Transform.cpp: yaw_l(+Y), pitch_l(+X), roll_l(+Z).
  let nextQuat = baseQuat;
  if (clampedYaw !== 0) {
    nextQuat = multiplyQuaternions(nextQuat, quaternionFromAxisAngle({ x: 0, y: 1, z: 0 }, clampedYaw * dt));
  }
  if (clampedPitch !== 0) {
    nextQuat = multiplyQuaternions(nextQuat, quaternionFromAxisAngle({ x: 1, y: 0, z: 0 }, clampedPitch * dt));
  }
  if (clampedRoll !== 0) {
    nextQuat = multiplyQuaternions(nextQuat, quaternionFromAxisAngle({ x: 0, y: 0, z: 1 }, clampedRoll * dt));
  }
  nextQuat = normalizeQuaternion(nextQuat);

  let nextPos = vecAdd(position, vecScale(clampedVel, dt));
  if (!isFiniteVec3(nextPos)) return null;
  if (isFiniteNumber(zoneHalfExtent) && zoneHalfExtent > 0) {
    const boundary = isFiniteNumber(zoneBoundary) ? Math.max(0, zoneBoundary) : 0;
    const limit = Math.max(0, zoneHalfExtent - boundary);
    nextPos = {
      x: clamp(-limit, nextPos.x, limit),
      y: clamp(-limit, nextPos.y, limit),
      z: clamp(-limit, nextPos.z, limit),
    };
  }

  return {
    position: nextPos,
    orientation: nextQuat,
    velocity: clampedVel,
    yawRate: clampedYaw,
    pitchRate: clampedPitch,
    rollRate: clampedRoll,
    forward: rotateVectorByQuaternion({ x: 0, y: 0, z: 1 }, nextQuat),
  };
}

// 3. Yaw/pitch/roll rate calculation from target bearing in ship-local frame.
// SWG signs: yaw_l(+theta) turns +Z toward +X; pitch_l(+theta) turns +Z toward -Y.
export function computeShipTurnRates({
  shipPosition,
  shipOrientation = IDENTITY_QUATERNION,
  targetPosition,
  maxYawRate = 1,
  maxPitchRate = 1,
  maxRollRate = 0,
  deadzoneRadians = 0.005,
  gain = 1,
  bankIntoTurn = false,
} = {}) {
  const zero = {
    yawRate: 0,
    pitchRate: 0,
    rollRate: 0,
    yawError: 0,
    pitchError: 0,
    localBearing: { x: 0, y: 0, z: 0 },
  };

  if (
    !isFiniteVec3(shipPosition) ||
    !isFiniteQuat(shipOrientation) ||
    !isFiniteVec3(targetPosition) ||
    !isFiniteNumber(maxYawRate) ||
    !isFiniteNumber(maxPitchRate) ||
    !isFiniteNumber(maxRollRate) ||
    !isFiniteNumber(deadzoneRadians) ||
    !isFiniteNumber(gain)
  ) {
    return zero;
  }

  const delta = vecSub(targetPosition, shipPosition);
  if (!isFiniteVec3(delta)) return zero;
  const distSq = vecLenSq(delta);
  if (!(distSq > ZERO_EPSILON)) return zero;

  const localBearing = rotateVectorByQuaternionInverse(delta, shipOrientation);
  const horiz = Math.hypot(localBearing.x, localBearing.z);
  const yawError = Math.atan2(localBearing.x, localBearing.z);
  const pitchError = Math.atan2(-localBearing.y, horiz);

  const dz = Math.max(0, deadzoneRadians);
  const applyAxis = (err, maxRate) => {
    const limit = Math.max(0, maxRate);
    if (limit === 0 || Math.abs(err) <= dz) return 0;
    return clamp(-limit, err * gain, limit);
  };

  const yawRate = applyAxis(yawError, maxYawRate);
  const pitchRate = applyAxis(pitchError, maxPitchRate);
  const rollRate = bankIntoTurn ? applyAxis(yawError, maxRollRate) : 0;

  return {
    yawRate,
    pitchRate,
    rollRate,
    yawError,
    pitchError,
    localBearing,
  };
}

function intersectIntervalSphere(origin, dir, tMax, center, radius) {
  const oc = vecSub(origin, center);
  const a = vecDot(dir, dir);
  if (!(a > ZERO_EPSILON)) return null;
  const b = 2 * vecDot(oc, dir);
  const c = vecDot(oc, oc) - radius * radius;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const sqrtDisc = Math.sqrt(Math.max(0, disc));
  const t0 = (-b - sqrtDisc) / (2 * a);
  const t1 = (-b + sqrtDisc) / (2 * a);
  if (t1 < 0 || t0 > tMax) return null;
  return { t0, t1 };
}

function intersectIntervalInfiniteCylinder(origin, dir, tMax, capA, capB, radius) {
  const ab = vecSub(capB, capA);
  const abLenSq = vecDot(ab, ab);
  if (!(abLenSq > ZERO_EPSILON)) return null;

  const invAbLenSq = 1 / abLenSq;
  const ao = vecSub(origin, capA);
  const dDotAb = vecDot(dir, ab);
  const aoDotAb = vecDot(ao, ab);

  const dPerp = vecSub(dir, vecScale(ab, dDotAb * invAbLenSq));
  const aoPerp = vecSub(ao, vecScale(ab, aoDotAb * invAbLenSq));

  const a = vecDot(dPerp, dPerp);
  if (a <= ZERO_EPSILON) {
    // Parallel to axis: check if within cylinder radius.
    if (vecDot(aoPerp, aoPerp) > radius * radius) return null;
    if (Math.abs(dDotAb) <= ZERO_EPSILON) return null;
    const ta = -aoDotAb / dDotAb;
    const tb = (abLenSq - aoDotAb) / dDotAb;
    const t0 = Math.min(ta, tb);
    const t1 = Math.max(ta, tb);
    if (t1 < 0 || t0 > tMax) return null;
    return { t0, t1 };
  }

  const b = 2 * vecDot(aoPerp, dPerp);
  const c = vecDot(aoPerp, aoPerp) - radius * radius;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const sqrtDisc = Math.sqrt(Math.max(0, disc));
  let t0 = (-b - sqrtDisc) / (2 * a);
  let t1 = (-b + sqrtDisc) / (2 * a);

  // Clip cylinder interval to axial span [0, abLenSq].
  const s0 = aoDotAb + dDotAb * t0;
  const s1 = aoDotAb + dDotAb * t1;
  if (s0 < 0 && s1 < 0) return null;
  if (s0 > abLenSq && s1 > abLenSq) return null;

  if (Math.abs(dDotAb) > ZERO_EPSILON) {
    const tPlane0 = -aoDotAb / dDotAb;
    const tPlane1 = (abLenSq - aoDotAb) / dDotAb;
    const pMin = Math.min(tPlane0, tPlane1);
    const pMax = Math.max(tPlane0, tPlane1);
    t0 = Math.max(t0, pMin);
    t1 = Math.min(t1, pMax);
  }

  if (t1 < t0 || t1 < 0 || t0 > tMax) return null;
  return { t0, t1 };
}

// 4. Ray or segment vs nebula sphere or capsule intersection.
// Pass `end` for segment query (t in [0, 1]) or `direction` for ray query (t >= 0).
// Pass `capsuleEnd` for capsule volume from `center` to `capsuleEnd` with `radius`.
export function computeNebulaBoundsIntersection({
  origin,
  direction = null,
  end = null,
  center,
  radius,
  capsuleEnd = null,
} = {}) {
  if (
    !isFiniteVec3(origin) ||
    !isFiniteVec3(center) ||
    !isFiniteNumber(radius) ||
    radius < 0
  ) {
    return null;
  }

  let dir;
  let tMax;
  if (end !== null && end !== undefined) {
    if (!isFiniteVec3(end)) return null;
    dir = vecSub(end, origin);
    if (!isFiniteVec3(dir)) return null;
    if (vecLenSq(dir) <= ZERO_EPSILON) {
      // Degenerate zero-length segment: point-in-volume check.
      let inside = false;
      if (capsuleEnd !== null && capsuleEnd !== undefined) {
        if (!isFiniteVec3(capsuleEnd)) return null;
        const ab = vecSub(capsuleEnd, center);
        const abLenSq = vecLenSq(ab);
        const u = abLenSq > ZERO_EPSILON ? clamp(0, vecDot(vecSub(origin, center), ab) / abLenSq, 1) : 0;
        const closest = vecAdd(center, vecScale(ab, u));
        inside = vecLenSq(vecSub(origin, closest)) <= radius * radius;
      } else {
        inside = vecLenSq(vecSub(origin, center)) <= radius * radius;
      }
      if (!inside) return null;
      return {
        hit: true,
        tEnter: 0,
        tExit: 0,
        entryPoint: { x: origin.x, y: origin.y, z: origin.z },
        exitPoint: { x: origin.x, y: origin.y, z: origin.z },
        insideStart: true,
      };
    }
    tMax = 1;
  } else {
    if (!isFiniteVec3(direction) || vecLenSq(direction) <= ZERO_EPSILON) return null;
    dir = direction;
    tMax = Infinity;
  }

  let bestT0 = Infinity;
  let bestT1 = -Infinity;
  let found = false;

  const merge = (interval) => {
    if (!interval) return;
    found = true;
    if (interval.t0 < bestT0) bestT0 = interval.t0;
    if (interval.t1 > bestT1) bestT1 = interval.t1;
  };

  if (capsuleEnd !== null && capsuleEnd !== undefined) {
    if (!isFiniteVec3(capsuleEnd)) return null;
    merge(intersectIntervalSphere(origin, dir, tMax, center, radius));
    merge(intersectIntervalSphere(origin, dir, tMax, capsuleEnd, radius));
    merge(intersectIntervalInfiniteCylinder(origin, dir, tMax, center, capsuleEnd, radius));
  } else {
    merge(intersectIntervalSphere(origin, dir, tMax, center, radius));
  }

  if (!found || bestT1 < 0 || bestT0 > tMax) return null;

  const insideStart = bestT0 < 0;
  const tEnter = clamp(0, bestT0, tMax);
  const tExit = clamp(0, bestT1, tMax);
  if (!Number.isFinite(tEnter) || !Number.isFinite(tExit)) return null;

  const entryPoint = vecAdd(origin, vecScale(dir, tEnter));
  const exitPoint = vecAdd(origin, vecScale(dir, tExit));
  if (!isFiniteVec3(entryPoint) || !isFiniteVec3(exitPoint)) return null;
  return {
    hit: true,
    tEnter,
    tExit,
    entryPoint,
    exitPoint,
    insideStart,
  };
}

function normalizeSample(sample) {
  if (
    !sample ||
    !isFiniteVec3(sample.position) ||
    !isFiniteQuat(sample.orientation) ||
    !isFiniteNumber(sample.time)
  ) {
    return null;
  }
  const velocity = sample.velocity === undefined ? { x: 0, y: 0, z: 0 } : sample.velocity;
  const yawRate = sample.yawRate === undefined ? 0 : sample.yawRate;
  const pitchRate = sample.pitchRate === undefined ? 0 : sample.pitchRate;
  const rollRate = sample.rollRate === undefined ? 0 : sample.rollRate;
  if (
    !isFiniteVec3(velocity) ||
    !isFiniteNumber(yawRate) ||
    !isFiniteNumber(pitchRate) ||
    !isFiniteNumber(rollRate)
  ) {
    return null;
  }
  return {
    position: { x: sample.position.x, y: sample.position.y, z: sample.position.z },
    orientation: normalizeQuaternion(sample.orientation),
    velocity: { x: velocity.x, y: velocity.y, z: velocity.z },
    yawRate,
    pitchRate,
    rollRate,
    time: sample.time,
  };
}

// 5. Dead-reckoning interpolation/extrapolation between consecutive
// ShipUpdateTransformMessage samples with bounded max extrapolation.
export function interpolatePackedShipSample(
  prevSample,
  nextSample,
  sampleTime,
  { maxExtrapolation = 0.5, maxLinearSpeed = Infinity, maxAngularRate = Infinity } = {},
) {
  if (!isFiniteNumber(sampleTime) || !isFiniteNumber(maxExtrapolation) || maxExtrapolation < 0) {
    return null;
  }

  const prev = normalizeSample(prevSample);
  const next = normalizeSample(nextSample);
  if (!prev && !next) return null;

  // Single-sample fallback: extrapolate forward (bounded) or clamp backward.
  if (!prev || !next) {
    const only = next ?? prev;
    if (sampleTime <= only.time) {
      return {
        ...only,
        mode: 'clamped-start',
        extrapolatedTime: 0,
        clamped: sampleTime < only.time,
      };
    }
    const rawDt = sampleTime - only.time;
    const clampedDt = Math.min(rawDt, maxExtrapolation);
    const integrated = integrateShipTransform({
      position: only.position,
      orientation: only.orientation,
      velocity: only.velocity,
      yawRate: only.yawRate,
      pitchRate: only.pitchRate,
      rollRate: only.rollRate,
      dt: clampedDt,
      maxLinearSpeed,
      maxAngularRate,
    });
    if (!integrated) return null;
    return {
      position: integrated.position,
      orientation: integrated.orientation,
      velocity: integrated.velocity,
      yawRate: integrated.yawRate,
      pitchRate: integrated.pitchRate,
      rollRate: integrated.rollRate,
      time: only.time + clampedDt,
      mode: 'extrapolated',
      extrapolatedTime: clampedDt,
      clamped: rawDt > maxExtrapolation,
    };
  }

  if (next.time < prev.time) return null;

  if (sampleTime <= prev.time) {
    return {
      ...prev,
      mode: 'clamped-start',
      extrapolatedTime: 0,
      clamped: sampleTime < prev.time,
    };
  }

  if (sampleTime <= next.time) {
    const span = next.time - prev.time;
    if (span <= ZERO_EPSILON) {
      return {
        ...next,
        mode: 'interpolated',
        extrapolatedTime: 0,
        clamped: false,
      };
    }
    const rawAlpha = Number.isFinite(span)
      ? (sampleTime - prev.time) / span
      : (sampleTime * 0.5 - prev.time * 0.5) / (next.time * 0.5 - prev.time * 0.5);
    const alpha = clamp(0, Number.isFinite(rawAlpha) ? rawAlpha : 0, 1);
    return {
      position: vecLerp(prev.position, next.position, alpha),
      orientation: slerpQuaternions(prev.orientation, next.orientation, alpha),
      velocity: vecLerp(prev.velocity, next.velocity, alpha),
      yawRate: lerpScalar(prev.yawRate, next.yawRate, alpha),
      pitchRate: lerpScalar(prev.pitchRate, next.pitchRate, alpha),
      rollRate: lerpScalar(prev.rollRate, next.rollRate, alpha),
      time: sampleTime,
      mode: 'interpolated',
      extrapolatedTime: 0,
      clamped: false,
    };
  }

  // Ahead of next sample: bounded dead-reckoning extrapolation.
  const rawDt = sampleTime - next.time;
  const clampedDt = Math.min(rawDt, maxExtrapolation);
  const integrated = integrateShipTransform({
    position: next.position,
    orientation: next.orientation,
    velocity: next.velocity,
    yawRate: next.yawRate,
    pitchRate: next.pitchRate,
    rollRate: next.rollRate,
    dt: clampedDt,
    maxLinearSpeed,
    maxAngularRate,
  });
  if (!integrated) return null;

  return {
    position: integrated.position,
    orientation: integrated.orientation,
    velocity: integrated.velocity,
    yawRate: integrated.yawRate,
    pitchRate: integrated.pitchRate,
    rollRate: integrated.rollRate,
    time: next.time + clampedDt,
    mode: 'extrapolated',
    extrapolatedTime: clampedDt,
    clamped: rawDt > maxExtrapolation,
  };
}
