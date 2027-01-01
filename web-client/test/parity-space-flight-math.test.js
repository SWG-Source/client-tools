import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IDENTITY_QUATERNION,
  normalizeQuaternion,
  multiplyQuaternions,
  quaternionFromAxisAngle,
  slerpQuaternions,
  rotateVectorByQuaternion,
  predictTargetLeadPoint,
  integrateShipTransform,
  computeShipTurnRates,
  computeNebulaBoundsIntersection,
  interpolatePackedShipSample,
} from '../lib/parity/space-flight-math.js';

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const quatNorm = (q) => Math.hypot(q.w, q.x, q.y, q.z);
const assertNear = (actual, expected, eps = 1e-6, label = '') => {
  assert.ok(Math.abs(actual - expected) <= eps, `${label}: expected ${expected}, got ${actual}`);
};
const assertVecNear = (actual, expected, eps = 1e-5, label = '') => {
  assert.ok(
    dist(actual, expected) <= eps,
    `${label}: expected (${expected.x}, ${expected.y}, ${expected.z}), got (${actual.x}, ${actual.y}, ${actual.z})`,
  );
};

test('predictTargetLeadPoint satisfies exact intercept residual across ballistic scenarios', () => {
  const scenarios = [
    {
      name: 'stationary target',
      shooterPosition: { x: 0, y: 0, z: 0 },
      targetPosition: { x: 0, y: 0, z: 200 },
      targetVelocity: { x: 0, y: 0, z: 0 },
      projectileSpeed: 100,
    },
    {
      name: 'crossing 3D target',
      shooterPosition: { x: 10, y: -5, z: 20 },
      targetPosition: { x: 120, y: 40, z: 210 },
      targetVelocity: { x: -35, y: 18, z: 22 },
      projectileSpeed: 160,
    },
    {
      name: 'moving shooter with inherited velocity',
      shooterPosition: { x: -30, y: 10, z: 0 },
      shooterVelocity: { x: 25, y: -4, z: 50 },
      targetPosition: { x: 180, y: -20, z: 260 },
      targetVelocity: { x: -15, y: 12, z: -30 },
      projectileSpeed: 220,
    },
    {
      name: 'linear degenerate case (|v_rel| == projectileSpeed, approaching)',
      shooterPosition: { x: 0, y: 0, z: 0 },
      targetPosition: { x: 0, y: 0, z: 100 },
      targetVelocity: { x: 0, y: 0, z: -100 },
      projectileSpeed: 100,
    },
    {
      name: 'faster target closing perpendicular-oblique',
      shooterPosition: { x: 0, y: 0, z: 0 },
      targetPosition: { x: 20, y: 0, z: 200 },
      targetVelocity: { x: 0, y: 0, z: -150 },
      projectileSpeed: 100,
    },
  ];

  for (const s of scenarios) {
    const shooterVel = s.shooterVelocity ?? { x: 0, y: 0, z: 0 };
    const res = predictTargetLeadPoint(s);
    assert.ok(res !== null, `${s.name} should be solvable`);
    assert.ok(res.time >= 0, `${s.name} time >= 0`);

    const targetAtT = {
      x: s.targetPosition.x + s.targetVelocity.x * res.time,
      y: s.targetPosition.y + s.targetVelocity.y * res.time,
      z: s.targetPosition.z + s.targetVelocity.z * res.time,
    };
    const shooterAtT = {
      x: s.shooterPosition.x + shooterVel.x * res.time,
      y: s.shooterPosition.y + shooterVel.y * res.time,
      z: s.shooterPosition.z + shooterVel.z * res.time,
    };
    assertVecNear(res.point, targetAtT, 1e-6, `${s.name} predicted point`);

    const requiredDist = dist(targetAtT, shooterAtT);
    const projectileDist = s.projectileSpeed * res.time;
    assert.ok(
      Math.abs(requiredDist - projectileDist) < 1e-4,
      `${s.name} intercept residual too large: |${requiredDist} - ${projectileDist}|`,
    );
  }
});

test('predictTargetLeadPoint handles unreachable, zero, maxTime, and NaN guards', () => {
  // Retreating faster than projectile -> null
  assert.equal(
    predictTargetLeadPoint({
      shooterPosition: { x: 0, y: 0, z: 0 },
      targetPosition: { x: 0, y: 0, z: 100 },
      targetVelocity: { x: 0, y: 0, z: 150 },
      projectileSpeed: 100,
    }),
    null,
  );

  // Equal speed retreating -> linear degenerate b > 0 -> null
  assert.equal(
    predictTargetLeadPoint({
      shooterPosition: { x: 0, y: 0, z: 0 },
      targetPosition: { x: 0, y: 0, z: 100 },
      targetVelocity: { x: 0, y: 0, z: 100 },
      projectileSpeed: 100,
    }),
    null,
  );

  // Exceeds maxTime -> null
  assert.equal(
    predictTargetLeadPoint({
      shooterPosition: { x: 0, y: 0, z: 0 },
      targetPosition: { x: 0, y: 0, z: 500 },
      targetVelocity: { x: 0, y: 0, z: 0 },
      projectileSpeed: 100,
      maxTime: 2,
    }),
    null,
  );

  // Already overlapping -> t = 0
  const overlap = predictTargetLeadPoint({
    shooterPosition: { x: 5, y: 6, z: 7 },
    targetPosition: { x: 5, y: 6, z: 7 },
    targetVelocity: { x: 10, y: 0, z: 0 },
    projectileSpeed: 100,
  });
  assert.equal(overlap.time, 0);
  assertVecNear(overlap.point, { x: 5, y: 6, z: 7 });

  // Invalid speeds & NaN
  for (const speed of [0, -50, NaN, Infinity]) {
    assert.equal(
      predictTargetLeadPoint({
        shooterPosition: { x: 0, y: 0, z: 0 },
        targetPosition: { x: 0, y: 0, z: 10 },
        targetVelocity: { x: 0, y: 0, z: 0 },
        projectileSpeed: speed,
      }),
      null,
    );
  }
  assert.equal(
    predictTargetLeadPoint({
      shooterPosition: { x: NaN, y: 0, z: 0 },
      targetPosition: { x: 0, y: 0, z: 10 },
      targetVelocity: { x: 0, y: 0, z: 0 },
      projectileSpeed: 100,
    }),
    null,
  );
});

test('integrateShipTransform matches SWG Transform.cpp axis signs and keeps unit quaternion norm', () => {
  // yaw_l(+pi/2) rotates +Z toward +X
  const yawed = integrateShipTransform({
    position: { x: 0, y: 0, z: 0 },
    orientation: IDENTITY_QUATERNION,
    yawRate: Math.PI / 2,
    dt: 1,
  });
  assertVecNear(yawed.forward, { x: 1, y: 0, z: 0 }, 1e-6, 'yaw +pi/2');

  // pitch_l(+pi/2) rotates +Z toward -Y (nose down)
  const pitched = integrateShipTransform({
    position: { x: 0, y: 0, z: 0 },
    orientation: IDENTITY_QUATERNION,
    pitchRate: Math.PI / 2,
    dt: 1,
  });
  assertVecNear(pitched.forward, { x: 0, y: -1, z: 0 }, 1e-6, 'pitch +pi/2');

  // roll_l(+pi/2) rotates +X toward +Y
  const rolled = integrateShipTransform({
    position: { x: 0, y: 0, z: 0 },
    orientation: IDENTITY_QUATERNION,
    rollRate: Math.PI / 2,
    dt: 1,
  });
  assertVecNear(rotateVectorByQuaternion({ x: 1, y: 0, z: 0 }, rolled.orientation), { x: 0, y: 1, z: 0 }, 1e-6, 'roll +pi/2');

  // 1000-step drift check: quaternion remains unit-length to machine precision
  let state = {
    position: { x: 0, y: 0, z: 0 },
    orientation: { w: 2, x: 0.1, y: -0.2, z: 0.05 }, // intentionally unnormalized
    velocity: { x: 20, y: -5, z: 40 },
    yawRate: 0.7,
    pitchRate: -0.4,
    rollRate: 1.1,
  };
  for (let i = 0; i < 1000; i += 1) {
    state = integrateShipTransform({ ...state, dt: 1 / 60 });
    assert.ok(Math.abs(quatNorm(state.orientation) - 1) < 1e-12, `step ${i} quaternion norm drift`);
  }

  // Linear speed, angular rate, and zone volume clamping
  const clamped = integrateShipTransform({
    position: { x: 4990, y: -4990, z: 0 },
    orientation: IDENTITY_QUATERNION,
    velocity: { x: 1000, y: -1000, z: 0 },
    yawRate: 10,
    pitchRate: -10,
    rollRate: 5,
    dt: 1,
    maxLinearSpeed: 100,
    maxAngularRate: 2,
    zoneHalfExtent: 5000,
    zoneBoundary: 32,
  });
  assertNear(Math.hypot(clamped.velocity.x, clamped.velocity.y, clamped.velocity.z), 100, 1e-6, 'maxLinearSpeed');
  assert.equal(clamped.yawRate, 2);
  assert.equal(clamped.pitchRate, -2);
  assert.equal(clamped.rollRate, 2);
  assert.equal(clamped.position.x, 4968);
  assert.equal(clamped.position.y, -4968);

  // dt <= 0 and NaN guards
  const frozen = integrateShipTransform({
    position: { x: 1, y: 2, z: 3 },
    orientation: { w: 2, x: 0, y: 0, z: 0 },
    dt: 0,
  });
  assertVecNear(frozen.position, { x: 1, y: 2, z: 3 });
  assertNear(quatNorm(frozen.orientation), 1, 1e-12);
  assert.equal(integrateShipTransform({ position: { x: NaN, y: 0, z: 0 }, dt: 0.1 }), null);
  assert.equal(integrateShipTransform({ position: { x: 0, y: 0, z: 0 }, dt: NaN }), null);
});

test('computeShipTurnRates respects SWG local frame, deadzone, limits, banking, and zero guards', () => {
  const ahead = computeShipTurnRates({
    shipPosition: { x: 0, y: 0, z: 0 },
    shipOrientation: IDENTITY_QUATERNION,
    targetPosition: { x: 0, y: 0, z: 100 },
  });
  assert.equal(ahead.yawRate, 0);
  assert.equal(ahead.pitchRate, 0);
  assert.equal(ahead.rollRate, 0);

  // Deadzone suppresses tiny bearing offset
  const tiny = computeShipTurnRates({
    shipPosition: { x: 0, y: 0, z: 0 },
    shipOrientation: IDENTITY_QUATERNION,
    targetPosition: { x: 0.2, y: 0.1, z: 100 },
    deadzoneRadians: 0.01,
  });
  assert.equal(tiny.yawRate, 0);
  assert.equal(tiny.pitchRate, 0);

  // Target right (+X) and below (-Y) -> +yawRate, +pitchRate (nose down)
  const rightDown = computeShipTurnRates({
    shipPosition: { x: 0, y: 0, z: 0 },
    shipOrientation: IDENTITY_QUATERNION,
    targetPosition: { x: 100, y: -100, z: 100 },
    maxYawRate: 0.6,
    maxPitchRate: 0.5,
    maxRollRate: 0.4,
    gain: 2,
    bankIntoTurn: true,
  });
  assert.equal(rightDown.yawRate, 0.6);
  assert.equal(rightDown.pitchRate, 0.5);
  assert.equal(rightDown.rollRate, 0.4);
  assert.ok(rightDown.yawError > 0);
  assert.ok(rightDown.pitchError > 0);

  // Rotated ship facing +X looking at +X -> zero turn rate
  const facingX = quaternionFromAxisAngle({ x: 0, y: 1, z: 0 }, Math.PI / 2);
  const aligned = computeShipTurnRates({
    shipPosition: { x: 0, y: 0, z: 0 },
    shipOrientation: facingX,
    targetPosition: { x: 50, y: 0, z: 0 },
  });
  assertNear(aligned.yawError, 0, 1e-6);
  assert.equal(aligned.yawRate, 0);

  // Zero-distance and NaN guards
  const same = computeShipTurnRates({
    shipPosition: { x: 1, y: 2, z: 3 },
    targetPosition: { x: 1, y: 2, z: 3 },
  });
  assert.equal(same.yawRate, 0);
  assert.equal(same.pitchRate, 0);
  const bad = computeShipTurnRates({
    shipPosition: { x: NaN, y: 0, z: 0 },
    targetPosition: { x: 1, y: 2, z: 3 },
  });
  assert.equal(bad.yawRate, 0);
});

test('computeNebulaBoundsIntersection handles ray/segment vs sphere/capsule and guards', () => {
  // Ray hits sphere straight on
  const rayHit = computeNebulaBoundsIntersection({
    origin: { x: 0, y: 0, z: -100 },
    direction: { x: 0, y: 0, z: 1 },
    center: { x: 0, y: 0, z: 0 },
    radius: 25,
  });
  assert.equal(rayHit.hit, true);
  assert.equal(rayHit.insideStart, false);
  assertNear(rayHit.tEnter, 75, 1e-6);
  assertNear(rayHit.tExit, 125, 1e-6);
  assertVecNear(rayHit.entryPoint, { x: 0, y: 0, z: -25 });
  assertVecNear(rayHit.exitPoint, { x: 0, y: 0, z: 25 });

  // Ray misses sphere
  assert.equal(
    computeNebulaBoundsIntersection({
      origin: { x: 50, y: 0, z: -100 },
      direction: { x: 0, y: 0, z: 1 },
      center: { x: 0, y: 0, z: 0 },
      radius: 25,
    }),
    null,
  );

  // Segment stops short of sphere -> null
  assert.equal(
    computeNebulaBoundsIntersection({
      origin: { x: 0, y: 0, z: -100 },
      end: { x: 0, y: 0, z: -30 },
      center: { x: 0, y: 0, z: 0 },
      radius: 25,
    }),
    null,
  );

  // Origin inside sphere
  const inside = computeNebulaBoundsIntersection({
    origin: { x: 0, y: 0, z: 0 },
    direction: { x: 1, y: 0, z: 0 },
    center: { x: 0, y: 0, z: 0 },
    radius: 10,
  });
  assert.equal(inside.insideStart, true);
  assert.equal(inside.tEnter, 0);
  assertNear(inside.tExit, 10, 1e-6);

  // Ray hits capsule cylinder body
  const capBody = computeNebulaBoundsIntersection({
    origin: { x: -50, y: 40, z: 0 },
    direction: { x: 1, y: 0, z: 0 },
    center: { x: 0, y: 0, z: 0 },
    capsuleEnd: { x: 0, y: 100, z: 0 },
    radius: 10,
  });
  assert.equal(capBody.hit, true);
  assertNear(capBody.tEnter, 40, 1e-5);
  assertNear(capBody.tExit, 60, 1e-5);

  // Ray hits capsule end-cap sphere
  const capEnd = computeNebulaBoundsIntersection({
    origin: { x: 0, y: 150, z: 0 },
    direction: { x: 0, y: -1, z: 0 },
    center: { x: 0, y: 0, z: 0 },
    capsuleEnd: { x: 0, y: 100, z: 0 },
    radius: 10,
  });
  assert.equal(capEnd.hit, true);
  assertNear(capEnd.tEnter, 40, 1e-5);
  assertNear(capEnd.tExit, 160, 1e-5);

  // Degenerate zero-length segment inside/outside sphere
  assert.equal(
    computeNebulaBoundsIntersection({
      origin: { x: 0, y: 0, z: 5 },
      end: { x: 0, y: 0, z: 5 },
      center: { x: 0, y: 0, z: 0 },
      radius: 10,
    }).insideStart,
    true,
  );
  assert.equal(
    computeNebulaBoundsIntersection({
      origin: { x: 0, y: 0, z: 20 },
      end: { x: 0, y: 0, z: 20 },
      center: { x: 0, y: 0, z: 0 },
      radius: 10,
    }),
    null,
  );

  // Invalid inputs
  assert.equal(
    computeNebulaBoundsIntersection({
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 0, y: 0, z: 0 },
      center: { x: 0, y: 0, z: 0 },
      radius: 10,
    }),
    null,
  );
  assert.equal(
    computeNebulaBoundsIntersection({
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 1, y: 0, z: 0 },
      center: { x: 0, y: 0, z: 0 },
      radius: -5,
    }),
    null,
  );
});

test('interpolatePackedShipSample interpolates, slerps shortest-path, and bounds extrapolation', () => {
  const qStart = quaternionFromAxisAngle({ x: 0, y: 1, z: 0 }, 0);
  const qEndRaw = quaternionFromAxisAngle({ x: 0, y: 1, z: 0 }, Math.PI / 2);
  // Flip sign of qEnd to verify shortest-path slerp produces identical orientation
  const qEndNeg = { w: -qEndRaw.w, x: -qEndRaw.x, y: -qEndRaw.y, z: -qEndRaw.z };

  const prev = {
    position: { x: 0, y: 0, z: 0 },
    orientation: qStart,
    velocity: { x: 10, y: 0, z: 20 },
    yawRate: 0.2,
    pitchRate: 0,
    rollRate: 0,
    time: 10.0,
  };
  const next = {
    position: { x: 10, y: 0, z: 20 },
    orientation: qEndNeg,
    velocity: { x: 20, y: 0, z: 40 },
    yawRate: 0.6,
    pitchRate: 0,
    rollRate: 0,
    time: 11.0,
  };

  const mid = interpolatePackedShipSample(prev, next, 10.5);
  assert.equal(mid.mode, 'interpolated');
  assert.equal(mid.clamped, false);
  assertVecNear(mid.position, { x: 5, y: 0, z: 10 });
  assertVecNear(mid.velocity, { x: 15, y: 0, z: 30 });
  assertNear(mid.yawRate, 0.4, 1e-6);
  assertNear(quatNorm(mid.orientation), 1, 1e-12);
  const midFwd = rotateVectorByQuaternion({ x: 0, y: 0, z: 1 }, mid.orientation);
  assertVecNear(midFwd, { x: Math.SQRT1_2, y: 0, z: Math.SQRT1_2 }, 1e-6, 'shortest-path slerp mid');

  // Bounded extrapolation caps at maxExtrapolation (0.5s) even when sampleTime is +5s ahead
  const extrap = interpolatePackedShipSample(prev, next, 16.0, { maxExtrapolation: 0.5 });
  assert.equal(extrap.mode, 'extrapolated');
  assert.equal(extrap.clamped, true);
  assertNear(extrap.extrapolatedTime, 0.5, 1e-6);
  assertVecNear(extrap.position, { x: 20, y: 0, z: 40 }, 1e-6);
  assertNear(quatNorm(extrap.orientation), 1, 1e-12);

  // Clamped before prev.time
  const early = interpolatePackedShipSample(prev, next, 8.0);
  assert.equal(early.mode, 'clamped-start');
  assert.equal(early.clamped, true);
  assertVecNear(early.position, prev.position);

  // Single-sample fallback
  const single = interpolatePackedShipSample(null, next, 11.2, { maxExtrapolation: 0.5 });
  assert.equal(single.mode, 'extrapolated');
  assertNear(single.extrapolatedTime, 0.2, 1e-6);

  // Inverted timestamps & NaN guards
  assert.equal(interpolatePackedShipSample(next, prev, 10.5), null);
  assert.equal(interpolatePackedShipSample(prev, next, NaN), null);
  assert.equal(interpolatePackedShipSample(null, null, 1.0), null);

  // Direct quaternion helper sanity
  const qProd = multiplyQuaternions(normalizeQuaternion(qEndRaw), normalizeQuaternion({ w: qEndRaw.w, x: -qEndRaw.x, y: -qEndRaw.y, z: -qEndRaw.z }));
  assertNear(qProd.w, 1, 1e-6);
  assertNear(quatNorm(slerpQuaternions(qStart, { w: -1, x: 0, y: 0, z: 0 }, 0.5)), 1, 1e-12);
});
