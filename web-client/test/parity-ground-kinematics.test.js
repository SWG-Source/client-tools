import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORLD_POSITION_SCALE,
  CELL_POSITION_SCALE,
  YAW_QUANT_SCALE,
  WORLD_POSITION_LIMIT,
  CELL_POSITION_LIMIT,
  CAMERA_MAX_PITCH_FABS,
  CAMERA_THIRD_PERSON_MIN_PITCH,
  DEFAULT_INTERACT_RANGE,
  wrapAngle,
  compareSequenceUint32,
  quantizeUpdateTransform,
  dequantizeUpdateTransform,
  computeGroundDistanceAndBearing,
  computeCameraChasePose,
  evaluateRangeBand,
} from '../lib/parity/ground-kinematics.js';

const assertNear = (actual, expected, eps = 1e-6, label = '') => {
  assert.ok(Math.abs(actual - expected) <= eps, `${label}: expected ${expected}, got ${actual}`);
};

test('quantizeUpdateTransform / dequantizeUpdateTransform match SWG world (/4) and cell (/8) wire scales', () => {
  assert.equal(WORLD_POSITION_SCALE, 4);
  assert.equal(CELL_POSITION_SCALE, 8);
  assert.equal(YAW_QUANT_SCALE, 16);
  assert.equal(WORLD_POSITION_LIMIT, 8191.75);
  assert.equal(CELL_POSITION_LIMIT, 4095.875);

  // World transform exact round-trip for multiples of 0.25m and 1/16 rad
  const worldPacked = quantizeUpdateTransform({
    position: { x: 123.25, y: -45.5, z: 789.75 },
    yaw: 1.5,
    lookAtYaw: -0.75,
    useLookAtYaw: true,
    speed: 6,
    sequence: 0xdeadbeef,
    parentId: '0',
  });
  assert.equal(worldPacked.local, false);
  assert.equal(worldPacked.qx, 493);
  assert.equal(worldPacked.qy, -182);
  assert.equal(worldPacked.qz, 3159);
  assert.equal(worldPacked.qYaw, 24);
  assert.equal(worldPacked.qLookAtYaw, -12);
  assert.equal(worldPacked.sequence, 0xdeadbeef >>> 0);

  const worldOut = dequantizeUpdateTransform(worldPacked);
  assert.deepEqual(worldOut.position, { x: 123.25, y: -45.5, z: 789.75 });
  assert.equal(worldOut.yaw, 1.5);
  assert.equal(worldOut.lookAtYaw, -0.75);
  assert.equal(worldOut.useLookAtYaw, true);
  assert.equal(worldOut.speed, 6);
  assertNear(worldOut.rotation[1], Math.sin(0.75), 1e-12);
  assertNear(worldOut.rotation[3], Math.cos(0.75), 1e-12);

  // Cell transform auto-selected when parentId !== '0', scale /8
  const cellPacked = quantizeUpdateTransform({
    position: { x: 10.125, y: -3.25, z: 7.875 },
    yaw: Math.PI,
    speed: -2,
    sequence: 12,
    parentId: '50001',
  });
  assert.equal(cellPacked.local, true);
  assert.equal(cellPacked.qx, 81);
  assert.equal(cellPacked.qy, -26);
  assert.equal(cellPacked.qz, 63);
  const cellOut = dequantizeUpdateTransform(cellPacked);
  assert.deepEqual(cellOut.position, { x: 10.125, y: -3.25, z: 7.875 });
  assert.equal(cellOut.parentId, '50001');

  // Extreme coordinates clamp to +/-8191.75 (world) and +/-4095.875 (cell)
  const worldClamped = dequantizeUpdateTransform(
    quantizeUpdateTransform({ position: { x: 99999, y: -99999, z: 0 }, speed: 999 }),
  );
  assert.equal(worldClamped.position.x, 8191.75);
  assert.equal(worldClamped.position.y, -8191.75);
  assert.equal(worldClamped.speed, 127);

  const cellClamped = dequantizeUpdateTransform(
    quantizeUpdateTransform({ position: { x: 99999, y: -99999, z: 0 }, speed: -999, parentId: '99' }),
  );
  assert.equal(cellClamped.position.x, 4095.875);
  assert.equal(cellClamped.position.y, -4095.875);
  assert.equal(cellClamped.speed, -128);

  // NaN guards
  assert.equal(quantizeUpdateTransform({ position: { x: NaN, y: 0, z: 0 } }), null);
  assert.equal(dequantizeUpdateTransform({ qx: NaN, qy: 0, qz: 0, qYaw: 0, speed: 0, sequence: 0 }), null);
});

test('compareSequenceUint32 handles sequence wrap', () => {
  assert.ok(compareSequenceUint32(0xffffffff, 0x00000002) > 0);
  assert.ok(compareSequenceUint32(0x00000002, 0xffffffff) < 0);
  assert.equal(compareSequenceUint32(42, 42), 0);
});

test('computeGroundDistanceAndBearing computes 2D/3D range, elevation delta, and shortest-arc yaw delta', () => {
  const res = computeGroundDistanceAndBearing(
    { x: 0, y: 10, z: 0 },
    { x: 3, y: 14, z: 4 },
    0,
  );
  assertNear(res.distance2d, 5, 1e-9);
  assertNear(res.distance3d, Math.hypot(3, 4, 4), 1e-9);
  assertNear(res.elevationDelta, 4, 1e-9);
  assertNear(res.bearing, Math.atan2(3, 4), 1e-9);

  // Shortest-arc wrap across +/-PI
  const wrapped = computeGroundDistanceAndBearing(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: -10 }, // bearing = +PI
    -Math.PI + 0.2,
  );
  assertNear(Math.abs(wrapped.yawDelta), 0.2, 1e-9);
  assert.ok(wrapped.yawDelta >= -Math.PI && wrapped.yawDelta <= Math.PI);

  assert.equal(wrapAngle(Math.PI * 3), Math.PI);
  assert.equal(computeGroundDistanceAndBearing({ x: NaN, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }), null);
});

test('computeCameraChasePose respects pitch clamps and first-person zero distance', () => {
  const anchor = { x: 0, y: 2, z: 0 };

  // Third-person behind anchor (+Z forward -> camera sits at -Z, elevated for positive pitch)
  const chase = computeCameraChasePose({ anchor, yaw: 0, pitch: 0.5, distance: 10 });
  assert.equal(chase.terrainClamped, false);
  assert.ok(chase.position.z < 0);
  assert.ok(chase.position.y > anchor.y);
  assertNear(Math.hypot(chase.position.x, chase.position.y - anchor.y, chase.position.z), 10, 1e-6);

  // Pitch limits match FreeChaseCamera.cpp
  const overPitch = computeCameraChasePose({ anchor, yaw: 0, pitch: 5, distance: 8 });
  assertNear(overPitch.pitch, CAMERA_MAX_PITCH_FABS, 1e-9);
  const underThird = computeCameraChasePose({ anchor, yaw: 0, pitch: -5, distance: 8, firstPerson: false });
  assertNear(underThird.pitch, CAMERA_THIRD_PERSON_MIN_PITCH, 1e-9);
  const underFirst = computeCameraChasePose({ anchor, yaw: 0, pitch: -5, distance: 8, firstPerson: true });
  assertNear(underFirst.pitch, -CAMERA_MAX_PITCH_FABS, 1e-9);
  assert.equal(underFirst.distance, 0);
  assert.deepEqual(underFirst.position, anchor);

  assert.equal(computeCameraChasePose({ anchor: { x: NaN, y: 0, z: 0 } }), null);
});

test('evaluateRangeBand checks converse (<= 6m) and weapon/ability min/optimal/max bands', () => {
  assert.equal(DEFAULT_INTERACT_RANGE, 6.0);

  const okUse = evaluateRangeBand({
    from: { x: 0, y: 0, z: 0 },
    to: { x: 6, y: 0, z: 0 },
    mode: 'converse',
  });
  assert.equal(okUse.inRange, true);
  assert.equal(okUse.reason, 'ok');

  const farUse = evaluateRangeBand({
    from: { x: 0, y: 0, z: 0 },
    to: { x: 7.5, y: 0, z: 0 },
    mode: 'use',
  });
  assert.equal(farUse.inRange, false);
  assert.equal(farUse.reason, 'too_far');
  assertNear(farUse.excess, 1.5, 1e-9);

  // Weapon range bands
  const tooClose = evaluateRangeBand({
    from: { x: 0, y: 0, z: 0 },
    to: { x: 2, y: 0, z: 0 },
    minRange: 5,
    maxRange: 64,
    optimalRange: 30,
    optimalTolerance: 10,
  });
  assert.equal(tooClose.inRange, false);
  assert.equal(tooClose.reason, 'too_close');
  assert.equal(tooClose.band, 'out_of_range_close');
  assertNear(tooClose.deficit, 3, 1e-9);

  const subClose = evaluateRangeBand({
    from: { x: 0, y: 0, z: 0 },
    to: { x: 10, y: 0, z: 0 },
    minRange: 5,
    maxRange: 64,
    optimalRange: 30,
    optimalTolerance: 10,
  });
  assert.equal(subClose.inRange, true);
  assert.equal(subClose.band, 'suboptimal_close');

  const optimal = evaluateRangeBand({
    from: { x: 0, y: 0, z: 0 },
    to: { x: 35, y: 0, z: 0 },
    minRange: 5,
    maxRange: 64,
    optimalRange: 30,
    optimalTolerance: 10,
  });
  assert.equal(optimal.inRange, true);
  assert.equal(optimal.band, 'optimal');

  const subFar = evaluateRangeBand({
    from: { x: 0, y: 0, z: 0 },
    to: { x: 50, y: 0, z: 0 },
    minRange: 5,
    maxRange: 64,
    optimalRange: 30,
    optimalTolerance: 10,
  });
  assert.equal(subFar.inRange, true);
  assert.equal(subFar.band, 'suboptimal_far');

  const tooFar = evaluateRangeBand({
    from: { x: 0, y: 0, z: 0 },
    to: { x: 70, y: 0, z: 0 },
    minRange: 5,
    maxRange: 64,
  });
  assert.equal(tooFar.inRange, false);
  assert.equal(tooFar.reason, 'too_far');
  assert.equal(tooFar.band, 'out_of_range_far');
  assertNear(tooFar.excess, 6, 1e-9);

  // Invalid coords
  assert.equal(
    evaluateRangeBand({ from: { x: NaN, y: 0, z: 0 }, to: { x: 0, y: 0, z: 0 } }).reason,
    'invalid',
  );
});
