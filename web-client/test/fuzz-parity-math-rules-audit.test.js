import test from 'node:test';
import assert from 'node:assert/strict';

import * as gk from '../lib/parity/ground-kinematics.js';
import * as sf from '../lib/parity/space-flight-math.js';
import * as tm from '../lib/parity/terrain-math.js';
import * as tfw from '../lib/parity/terrain-flora-water.js';
import * as csr from '../lib/parity/combat-state-rules.js';
import * as sui from '../lib/parity/sui-page-model.js';
import * as re from '../lib/parity/radial-examine-models.js';
import * as ac from '../lib/parity/swg-archive-codecs.js';
import * as iff from '../lib/parity/iff-format-helpers.js';
import * as idx from '../lib/parity/index.js';
import { LoginError } from '../lib/login.js';

function assertFiniteVec3(v, label) {
  assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z), `${label} must be finite: ${JSON.stringify(v)}`);
}

// ---------------------------------------------------------------------------
// 1. ground-kinematics.js
// ---------------------------------------------------------------------------
test('ground-kinematics: interpolateGroundActor guards NaN responseRate and yawResponseRate', () => {
  const res = gk.interpolateGroundActor(
    { position: { x: 0, y: 0, z: 0 }, yaw: 0, speed: 1, parentId: '0', sequence: 1 },
    { position: { x: 2, y: 0, z: 0 }, yaw: 1, speed: 1, parentId: '0', sequence: 2 },
    1 / 60,
    { responseRate: NaN, yawResponseRate: NaN },
  );
  assert.ok(res !== null);
  assertFiniteVec3(res.position, 'position');
  assertFiniteVec3(res.velocity, 'velocity');
  assert.ok(Number.isFinite(res.yaw));
  assert.ok(Number.isFinite(res.remainingError));
});

test('ground-kinematics: computeCameraChasePose keeps effectiveForward finite on extreme groundHeight', () => {
  const res = gk.computeCameraChasePose({
    anchor: { x: 0, y: -1e308, z: 0 },
    yaw: 0,
    pitch: 0,
    distance: 6,
    groundHeight: 1e308,
  });
  assert.ok(res !== null);
  assertFiniteVec3(res.forward, 'forward');
  assert.ok(Number.isFinite(res.effectivePitch));
});

// ---------------------------------------------------------------------------
// 2. space-flight-math.js
// ---------------------------------------------------------------------------
test('space-flight-math: normalizeQuaternion, quaternionFromAxisAngle, clampVecLength handle large finite inputs', () => {
  const nq = sf.normalizeQuaternion({ w: 1e200, x: 0, y: 0, z: 0 });
  assert.ok(Math.abs(Math.hypot(nq.w, nq.x, nq.y, nq.z) - 1) < 1e-6);
  assert.equal(nq.w, 1);

  const ax = sf.quaternionFromAxisAngle({ x: 1e200, y: 0, z: 0 }, 1.0);
  assert.ok(Math.abs(ax.x - Math.sin(0.5)) < 1e-6);
  assert.ok(Math.abs(ax.w - Math.cos(0.5)) < 1e-6);

  const sl = sf.slerpQuaternions({ w: 1e200, x: 0, y: 0, z: 0 }, { w: 0, x: 1e200, y: 0, z: 0 }, 0.5);
  assert.ok(Math.abs(Math.hypot(sl.w, sl.x, sl.y, sl.z) - 1) < 1e-6);

  const ship = sf.integrateShipTransform({
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 1e200, y: 0, z: 0 },
    dt: 1,
    maxLinearSpeed: 10,
  });
  assert.equal(ship.velocity.x, 10);
});

test('space-flight-math: computeNebulaBoundsIntersection rejects non-finite tExit instead of NaN exitPoint', () => {
  const hit = sf.computeNebulaBoundsIntersection({
    origin: { x: 0, y: 0, z: 0 },
    direction: { x: 1, y: 0, z: 0 },
    center: { x: 100, y: 0, z: 0 },
    radius: 1e200,
  });
  assert.equal(hit, null);
});

test('space-flight-math: interpolatePackedShipSample stays finite when time span overflows', () => {
  const res = sf.interpolatePackedShipSample(
    { position: { x: 0, y: 0, z: 0 }, orientation: sf.IDENTITY_QUATERNION, velocity: { x: 1, y: 0, z: 0 }, time: -1e308 },
    { position: { x: 10, y: 0, z: 0 }, orientation: sf.IDENTITY_QUATERNION, velocity: { x: 1, y: 0, z: 0 }, time: 1e308 },
    1e308,
  );
  assert.ok(res !== null);
  assertFiniteVec3(res.position, 'position');
  assertFiniteVec3(res.velocity, 'velocity');
  assert.ok(Number.isFinite(res.orientation.w) && Number.isFinite(res.orientation.x));
  assert.equal(res.position.x, 10);
});

// ---------------------------------------------------------------------------
// 3. terrain-math.js
// ---------------------------------------------------------------------------
test('terrain-math: computeTileVertexNormals validates poles=1 and avoids overflow collapse to zero normal', () => {
  assert.throws(() => tm.computeTileVertexNormals([NaN], { poles: 1, distanceBetweenPoles: 1 }), RangeError);

  const hLarge = new Float32Array(9);
  hLarge[1] = 1e20;
  const normals = tm.computeTileVertexNormals(hLarge, { poles: 3, distanceBetweenPoles: 1 });
  const mag0 = Math.hypot(normals[0], normals[1], normals[2]);
  assert.ok(Math.abs(mag0 - 1) < 1e-5, `expected unit normal, got mag=${mag0}`);

  const hExtreme = new Float32Array(25);
  hExtreme[0] = -1e38;
  hExtreme[1] = 1e38;
  hExtreme[5] = 1e38;
  hExtreme[6] = -1e38;
  const nExtreme = tm.computeTileVertexNormals(hExtreme, { poles: 5, distanceBetweenPoles: 1 });
  for (let i = 0; i < nExtreme.length; i += 1) {
    assert.ok(Number.isFinite(nExtreme[i]), `normal[${i}] non-finite: ${nExtreme[i]}`);
  }
});

test('terrain-math: computeChunkBoundingBox avoids radius overflow on large finite heights and origins', () => {
  const bb = tm.computeChunkBoundingBox(new Float32Array(25).fill(1e20), {
    tilesPerChunk: 1,
    chunkWidth: 16,
    poles: 5,
    originOffset: 1,
    upperPad: 2,
  });
  assert.ok(Number.isFinite(bb.radius), `expected finite radius, got ${bb.radius}`);

  const bbOrigin = tm.computeChunkBoundingBox(new Float32Array(25), {
    tilesPerChunk: 1,
    chunkWidth: 1e38,
    originX: 1e38,
    poles: 5,
    originOffset: 1,
    upperPad: 2,
  });
  assert.ok(Number.isFinite(bbOrigin.center[0]));
  assert.ok(Number.isFinite(bbOrigin.radius));
});

test('terrain-math: blendTerrainLayers rejects overflow/non-finite weights and colors and sums large float32 weights', () => {
  assert.throws(() => tm.blendTerrainLayers([{ id: 'a', weight: 1e308 }, { id: 'b', weight: 1 }]), RangeError);
  assert.throws(() => tm.blendTerrainLayers([{ id: 'a', weight: 1, color: [NaN, 0, 0, 1] }]), RangeError);
  assert.throws(() => tm.blendTerrainLayers([], { fallbackLayer: { color: 'red' } }), TypeError);

  const bl = tm.blendTerrainLayers([{ id: 'a', weight: 2e38 }, { id: 'b', weight: 2e38 }]);
  assert.equal(bl.layers[0].weight, 0.5);
  assert.equal(bl.layers[1].weight, 0.5);
});

test('terrain-math: Classic LOD stays discrete for tiny spans and extreme finite distances', () => {
  const snap = { profile: 'historical', enabled: false, rawT: 0, morph: 0 };
  assert.deepEqual(tm.selectLodTransitionMorph(1, 1, 1 + 1e-10), snap);
  assert.deepEqual(tm.selectLodTransitionMorph(1e308, 0, 1e308), snap);
  assert.throws(() => tm.selectLodTransitionMorph(Infinity, 0, 1e308), RangeError);
});

test('terrain-math: sampleTileFanHeight rejects NaN coordinates and out-of-bounds tiles', () => {
  const grid = new Float32Array(25);
  assert.throws(() => tm.sampleTileFanHeight(grid, 5, 0, 0, NaN, 0), RangeError);
  assert.throws(() => tm.sampleTileFanHeight(grid, 5, 99, 99, 0, 0), RangeError);
  assert.throws(() => tm.sampleTileFanHeight(grid, 5, -1, 0, 0, 0), RangeError);
});

// ---------------------------------------------------------------------------
// 4. terrain-flora-water.js
// ---------------------------------------------------------------------------
test('terrain-flora-water: swgChunkIndex, evaluateWaterSurfaceAt, computeChunkEdgeSlope stay finite at subnormal/extreme scales', () => {
  assert.equal(tfw.swgChunkIndex(0, 1e-46), 0);
  assert.ok(Number.isFinite(tfw.swgChunkIndex(1e308, 64)));

  const w1 = tfw.evaluateWaterSurfaceAt(1e308, 0, 0);
  assert.ok(Number.isFinite(w1.lotX) && Number.isFinite(w1.lotZ));

  const w2 = tfw.evaluateWaterSurfaceAt(0, 0, 0, { chunkWidth: 1e-46, useGlobalWater: true, globalWaterHeight: 5 });
  assert.equal(w2.lotX, 0);
  assert.equal(w2.lotZ, 0);

  const slope = tfw.computeChunkEdgeSlope(new Float32Array(25), {
    tilesPerChunk: 1,
    chunkWidth: 1e-46,
    poles: 5,
    originOffset: 1,
    upperPad: 2,
  });
  assert.ok(Number.isFinite(slope.maxRadians) && Number.isFinite(slope.meanRadians));
});

test('terrain-flora-water: DeterministicFloraSeeder rejects NaN waterDepth and diffWorldSnapshots flags NaN rotation', () => {
  const seeder = new tfw.DeterministicFloraSeeder();
  const seeded = seeder.seedChunk(
    { cx: 0, cz: 0, baseCount: 4 },
    { water: () => ({ depth: NaN, submerged: false }) },
  );
  assert.equal(seeded.instances.length, 0);
  assert.equal(seeded.rejected.water, 4);

  const diff = tfw.diffWorldSnapshots(
    [{ id: 1, position: [0, 0, 0], rotation: [NaN, 0, 0, 1] }],
    [{ id: 1, position: [0, 0, 0], rotation: [0, 0, 0, 1] }],
  );
  assert.equal(diff.moved.length, 1);
  assert.ok(diff.moved[0].changedFields.includes('rotation'));
});

// ---------------------------------------------------------------------------
// 5. combat-state-rules.js
// ---------------------------------------------------------------------------
test('combat-state-rules: decodeStateBitmask rejects huge digit strings quickly and classifyConLevel skips null rows', () => {
  const t0 = performance.now();
  assert.throws(() => csr.decodeStateBitmask('9'.repeat(2_000_000)), RangeError);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 250, `expected fast rejection (<250ms), took ${elapsedMs.toFixed(1)}ms`);

  const leadingZero = csr.decodeStateBitmask(`${'0'.repeat(100)}1`);
  assert.equal(leadingZero.raw, 1n);

  const con = csr.classifyConLevel(10, 10, { conTable: [null, { playerLevel: 10, thresholds: [1] }] });
  assert.equal(con.source, 'table');
  const conOnlyNull = csr.classifyConLevel(10, 10, { conTable: [null] });
  assert.equal(conOnlyNull.source, 'fallback');
});

// ---------------------------------------------------------------------------
// 6. sui-page-model.js
// ---------------------------------------------------------------------------
test('sui-page-model: SuiPageRegistry rejects missing pageName cleanly and SCT_subscribeToEvent caps properties', () => {
  const reg = new sui.SuiPageRegistry();
  const applied = reg.apply({ type: 'SuiCreatePageMessage', pageData: { pageId: 1 } });
  assert.deepEqual(applied, { applied: false });

  const bigNarrow = new Array(20000).fill('prop');
  bigNarrow[0] = 'btn';
  bigNarrow[1] = '9';
  bigNarrow[2] = 'onClick';
  const page = new sui.SuiPageState({
    pageId: 1,
    pageName: 'Test',
    commands: [{ type: sui.SUI_COMMAND_TYPES.SCT_subscribeToEvent, parametersNarrow: bigNarrow }],
  });
  const snap = page.snapshot();
  assert.ok(snap.subscriptions[0].subscribedProperties.length <= 64);
  assert.ok(snap.warnings.some((w) => w.code === 'subscription_property_limit'));
});

// ---------------------------------------------------------------------------
// 7. radial-examine-models.js
// ---------------------------------------------------------------------------
test('radial-examine-models: NaN constructor limits do not bypass caps and invalid lifetime/waypoint are rejected', () => {
  const ex = new re.ExamineAttributeModel({ maxObjects: NaN, maxRows: NaN });
  for (let i = 0; i < 300; i += 1) ex.update({ objectId: String(i + 1), rows: [['a', '1']] });
  assert.equal(ex.size, 128);
  assert.deepEqual(ex.update({ objectId: '1', lifetime: NaN, rows: [['a', '1']] }), { ok: false, reason: 'invalidLifetime' });

  const sv = new re.SlotArrangementValidator({ maxItems: NaN, maxSlotsPerItem: NaN });
  for (let i = 0; i < 100; i += 1) sv.assign({ itemId: String(i + 1), arrangement: [`slot_${i}`] });
  assert.equal(Object.keys(sv.snapshot().items).length, 64);

  const wm = new re.WaypointManagerModel({ maxWaypoints: NaN });
  for (let i = 0; i < 100; i += 1) wm.add({ id: String(i + 1), name: 'wp', planet: 'naboo', x: 0, z: 0 });
  assert.equal(wm.list().length, 50);

  assert.equal(wm.distanceAndBearing({ planet: 'naboo', x: 0, z: 0 }, { planet: 'naboo', x: NaN, y: 0, z: 0 }), null);
  assert.equal(wm.distanceAndBearing({ planet: 'naboo', x: 0, z: 0 }, { planet: null, x: 0, y: 0, z: 0 }), null);
});

// ---------------------------------------------------------------------------
// 8. swg-archive-codecs.js
// ---------------------------------------------------------------------------
test('swg-archive-codecs: encodeNetworkId rejects empty string and encodeLocation rejects non-uint32 sceneIdCrc', () => {
  assert.throws(() => ac.encodeNetworkId(''), (e) => e.message === 'invalid');
  assert.throws(() => ac.encodeNetworkId('   '), (e) => e.message === 'invalid');
  assert.throws(() => ac.encodeLocation({ coordinates: { x: 0, y: 0, z: 0 }, cell: '0', sceneIdCrc: NaN }), (e) => e.message === 'invalid');
  assert.throws(() => ac.encodeLocation({ coordinates: { x: 0, y: 0, z: 0 }, cell: '0', sceneIdCrc: -1 }), (e) => e.message === 'invalid');
});

// ---------------------------------------------------------------------------
// 9. iff-format-helpers.js
// ---------------------------------------------------------------------------
test('iff-format-helpers: parseStfTable rejects NaN and negative limit options', () => {
  const bytes = iff.encodeStfTable([{ id: 1, key: 'k', value: 'v' }]);
  for (const opts of [
    { maxEntries: NaN },
    { maxBytes: NaN },
    { maxValueLength: NaN },
    { maxKeyLength: NaN },
    { maxEntries: 0 },
    { maxValueLength: -1 },
  ]) {
    const res = iff.parseStfTable(bytes, opts);
    assert.equal(res.ok, false);
    assert.equal(res.error, 'invalid_options');
  }
});

// ---------------------------------------------------------------------------
// 10. index.js
// ---------------------------------------------------------------------------
test('index: getParityWireOwner returns null for non-string/non-number inputs', () => {
  assert.equal(idx.getParityWireOwner(null), null);
  assert.equal(idx.getParityWireOwner(undefined), null);
  assert.equal(idx.getParityWireOwner({}), null);
});

// ---------------------------------------------------------------------------
// Deterministic offset-Uint8Array fuzz regression sweep
// ---------------------------------------------------------------------------
test('parity codecs and dispatcher handle offset Uint8Array views cleanly without TypeError', () => {
  let seed = 0x5f3759df;
  const next = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000);
  const decoders = [
    ac.decodeBool,
    ac.decodeArchiveString,
    ac.decodeUnicodeString,
    ac.decodeNetworkId,
    ac.decodeStringId,
    ac.decodeProsePackage,
    ac.decodeVector,
    ac.decodeQuaternion,
    ac.decodeTransform,
    ac.decodeLocation,
    ac.decodeChatAvatarId,
    ac.decodeBitArray,
  ];
  for (const decode of decoders) {
    for (let i = 0; i < 64; i += 1) {
      const len = Math.floor(next() * 48);
      const backing = new Uint8Array(len + 9);
      for (let j = 0; j < len; j += 1) backing[j + 3] = Math.floor(next() * 256);
      const view = backing.subarray(3, 3 + len);
      try {
        decode(view);
      } catch (err) {
        assert.ok(err instanceof LoginError, `unexpected error: ${err}`);
      }
    }
  }
  for (const code of idx.PARITY_CM_CODEC_CODES) {
    const backing = new Uint8Array(80).fill(1);
    const view = backing.subarray(7, 71);
    try {
      idx.parseParityControllerPayload(code, view);
    } catch (err) {
      assert.ok(!(err instanceof TypeError), `CM code ${code} threw TypeError: ${err.message}`);
    }
  }
  assert.equal(({}).polluted, undefined);
});
