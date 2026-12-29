import test from 'node:test';
import assert from 'node:assert/strict';
import * as iff from '../lib/parity/iff-format-helpers.js';
import * as codecs from '../lib/parity/swg-archive-codecs.js';
import * as wes from '../lib/parity/world-entity-store.js';
import * as csr from '../lib/parity/combat-state-rules.js';
import * as sui from '../lib/parity/sui-page-model.js';
import * as tm from '../lib/parity/terrain-math.js';
import * as tfw from '../lib/parity/terrain-flora-water.js';
import * as gk from '../lib/parity/ground-kinematics.js';
import * as sfm from '../lib/parity/space-flight-math.js';
import * as gw from '../lib/parity/gameplay-workflows.js';
import * as rem from '../lib/parity/radial-examine-models.js';
import * as wt0 from '../lib/parity/world-tier0.js';
import * as ui1 from '../lib/parity/ui-mediators.js';
import * as ui2 from '../lib/parity/ui-mediators-wave2.js';
import * as ui3 from '../lib/parity/ui-mediators-space-custom.js';
import * as ui4 from '../lib/parity/ui-mediators-tier6.js';
import { LoginError } from '../lib/login.js';

function makeRng(seed = 0x5f753a1) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeDetachedBytes(len = 16) {
  const ab = new ArrayBuffer(len);
  const view = new Uint8Array(ab);
  structuredClone(ab, { transfer: [ab] });
  return { ab, view };
}

function makeDetachedFloat32(len = 75) {
  const ab = new ArrayBuffer(len * 4);
  const view = new Float32Array(ab);
  structuredClone(ab, { transfer: [ab] });
  return view;
}

function makeThrowingBufferView(len = 16) {
  const view = new Uint8Array(len);
  Object.defineProperty(view, 'buffer', {
    configurable: true,
    get() {
      throw new RangeError('hostile buffer getter');
    },
  });
  return view;
}

function makeThrowingFloat32View(len = 75) {
  const view = new Float32Array(len);
  Object.defineProperty(view, 'buffer', {
    configurable: true,
    get() {
      throw new RangeError('hostile float32 buffer getter');
    },
  });
  return view;
}

function withArrayProto0(value, fn) {
  const orig = Object.getOwnPropertyDescriptor(Array.prototype, 0);
  Object.defineProperty(Array.prototype, 0, {
    configurable: true,
    writable: true,
    value,
  });
  try {
    return fn();
  } finally {
    if (orig) Object.defineProperty(Array.prototype, 0, orig);
    else delete Array.prototype[0];
  }
}

function withObjectProtoKey(key, value, fn) {
  const orig = Object.getOwnPropertyDescriptor(Object.prototype, key);
  Object.defineProperty(Object.prototype, key, {
    configurable: true,
    writable: true,
    value,
  });
  try {
    return fn();
  } finally {
    if (orig) Object.defineProperty(Object.prototype, key, orig);
    else delete Object.prototype[key];
  }
}

test('F5-753: detached ArrayBuffer and throwing .buffer getters are rejected safely across byte-view APIs', () => {
  const det = makeDetachedBytes(32);
  const thr = makeThrowingBufferView(32);
  const detF32 = makeDetachedFloat32(75);
  const thrF32 = makeThrowingFloat32View(75);

  // iff-format-helpers.js
  assert.deepEqual(iff.validateIffStructure(det.view).errors, ['invalid_input']);
  assert.deepEqual(iff.validateIffStructure(thr).errors, ['invalid_input']);
  assert.equal(iff.readSafeCString(det.view, 0, 8).error, 'invalid_input');
  assert.equal(iff.readSafeCString(thr, 0, 8).error, 'invalid_input');
  assert.equal(iff.parseStfTable(det.view).error, 'invalid_input');
  assert.equal(iff.parseStfTable(thr).error, 'invalid_input');
  assert.throws(() => iff.buildIffChunk('DATA', det.view), TypeError);
  assert.throws(() => iff.buildIffChunk('DATA', thr), TypeError);
  assert.throws(() => iff.buildIffForm('TEST', [det.view]), TypeError);
  assert.throws(() => iff.buildIffForm('TEST', [thr]), TypeError);

  // swg-archive-codecs.js
  assert.throws(() => new codecs.ArchiveReader(det.view), LoginError);
  assert.throws(() => new codecs.ArchiveReader(det.ab), LoginError);
  assert.throws(() => new codecs.ArchiveReader(thr), LoginError);
  assert.throws(() => new codecs.ArchiveWriter().raw(det.view), LoginError);
  assert.throws(() => new codecs.ArchiveWriter().raw(thr), LoginError);
  assert.throws(() => codecs.encodeBitArray({ bytes: det.view, numBits: 8 }), LoginError);
  assert.throws(() => codecs.encodeBitArray({ bytes: thr, numBits: 8 }), LoginError);

  // world-entity-store.js
  const store = new wes.ParityEntityStore();
  store.spawn({ id: '1' });
  store.setSubsystem('1', 'details', { a: det.view, b: thr });
  assert.deepEqual(store.getSubsystem('1', 'details'), { a: null, b: null });

  // world-tier0.js
  const spatial = new wt0.WorldSpatialIndex();
  assert.equal(spatial.addNode({ id: 1, position: [0, 0, 0], extra: { a: det.view, b: thr } }), true);
  assert.deepEqual(spatial.queryCell(0, 0)[0].extra, { a: null, b: null });
  const stitchedDet = wt0.stitchChunkEdges(
    { tilesPerChunk: 2 },
    { includeSkirts: true, skirtDepth: 1, positions: detF32 },
  );
  assert.equal(stitchedDet.positions, null);
  const stitchedThr = wt0.stitchChunkEdges(
    { tilesPerChunk: 2 },
    { includeSkirts: true, skirtDepth: 1, positions: thrF32 },
  );
  assert.equal(stitchedThr.positions, null);

  // terrain-math.js
  assert.throws(
    () => tm.computeTileVertexNormals(detF32, { poles: 3, distanceBetweenPoles: 1 }),
    RangeError,
  );
  assert.throws(
    () => tm.computeTileVertexNormals(thrF32, { poles: 3, distanceBetweenPoles: 1 }),
    RangeError,
  );

  // terrain-flora-water.js
  assert.throws(
    () => tfw.evaluateWaterSurfaceAt(0, 0, 0, { bakedWaterLot: { bits: det.view, stride: 1, rows: 1, half: 0 } }),
    Error,
  );
  assert.throws(
    () => tfw.evaluateWaterSurfaceAt(0, 0, 0, { bakedWaterLot: { bits: thr, stride: 1, rows: 1, half: 0 } }),
    Error,
  );
  assert.throws(
    () => tfw.computeChunkEdgeSlope(detF32, { tilesPerChunk: 1, chunkWidth: 8 }),
    RangeError,
  );
  assert.throws(
    () => tfw.computeChunkEdgeSlope(thrF32, { tilesPerChunk: 1, chunkWidth: 8 }),
    RangeError,
  );
});

test('F5-753: sparse arrays with polluted Array.prototype[0] do not leak across codecs, domain, or UI mediators', () => {
  // swg-archive-codecs.js
  withArrayProto0({ read: () => 'POLLUTED' }, () => {
    const w1 = new codecs.ArchiveWriter().u16(1);
    assert.throws(() => codecs.decodeAutoByteStream(w1.toUint8Array(), new Array(1)), LoginError);
    const w2 = new codecs.ArchiveWriter().u16(1).u16(0);
    assert.throws(() => codecs.decodeAutoDeltaByteStream(w2.toUint8Array(), new Array(1)), LoginError);
  });

  // combat-state-rules.js
  withArrayProto0(1, () => {
    const thresholds = new Array(2);
    thresholds[1] = 100;
    const res = csr.classifyConLevel(10, 10, { conTable: [{ playerLevel: 10, thresholds }] });
    assert.equal(res.conIndex, 1);
    assert.equal(res.tier, 'gray');
  });
  withArrayProto0(5, () => {
    const thresholds = new Array(2);
    thresholds[1] = 100;
    const res = csr.classifyConLevel(10, 10, { conTable: [{ playerLevel: 10, thresholds }] });
    assert.equal(res.conIndex, 1);
  });

  // world-entity-store.js
  withArrayProto0('POLLUTED_WES', () => {
    const store = new wes.ParityEntityStore();
    store.spawn({ id: '42' });
    const sparse = new Array(2);
    sparse[1] = 'ok';
    store.setSubsystem('42', 'details', sparse);
    const got = store.getSubsystem('42', 'details');
    assert.equal(Object.hasOwn(got, 0), true);
    assert.equal(got[0], undefined);
    assert.equal(got[1], 'ok');
  });

  // terrain-math.js
  withArrayProto0(0.77, () => {
    const color = new Array(3);
    color[1] = 0;
    color[2] = 0;
    assert.throws(() => tm.blendTerrainLayers([{ id: 'a', weight: 1, color }]), TypeError);
    assert.throws(
      () => tm.blendTerrainLayers([], { fallbackLayer: { id: 'fb', color } }),
      TypeError,
    );
  });

  // terrain-flora-water.js
  withArrayProto0({ height: 50, rect: [-10, -10, 10, 10] }, () => {
    const res = tfw.evaluateWaterSurfaceAt(0, 0, 0, { localWaters: new Array(1) });
    assert.equal(res.hasWater, false);
  });
  withArrayProto0({ id: 999, position: [0, 0, 0] }, () => {
    const diff = tfw.diffWorldSnapshots(new Array(1), new Array(1));
    assert.equal(diff.added.length, 0);
    assert.equal(diff.removed.length, 0);
  });
  withArrayProto0(1, () => {
    const rot = new Array(4);
    rot[1] = 0;
    rot[2] = 0;
    rot[3] = 0;
    const diff = tfw.diffWorldSnapshots(
      [{ id: 1, position: [0, 0, 0], rotation: rot }],
      [{ id: 1, position: [0, 0, 0], rotation: [0, 0, 0, 1] }],
    );
    assert.equal(diff.moved.length, 0);
  });

  // gameplay-workflows.js
  withArrayProto0('PollutedEntry', () => {
    const consent = new gw.ConsentPermissionModel();
    consent.loadPermissionList({ listName: 'house', currentMembers: new Array(1) });
    assert.deepEqual(consent.getPermissionList('house').current, []);

    const npc = new gw.NpcConversationModel();
    npc.receive({ type: 'npcStart', id: '1' });
    npc.receive({ type: 'npcChoices', choices: new Array(1) });
    assert.deepEqual(npc.snapshot().choices, ['']);

    const respawn = new gw.ClonedRespawnFlowModel();
    respawn.enterDead();
    assert.equal(respawn.presentCloneSui({ pageId: 1, options: new Array(1) }).ok, true);
    assert.deepEqual(respawn.snapshot().suiOptions, ['']);
    const respawn2 = new gw.ClonedRespawnFlowModel();
    respawn2.enterDead();
    respawn2.presentCloneSui({ pageId: 1, options: ['Mos Eisley'], hasInsuranceOption: true });
    const token = respawn2.snapshot().suiToken;
    respawn2.selectCloneOption({ token, index: 0 });
    assert.equal(respawn2.presentInsuranceSui({ pageId: 2, options: new Array(1) }).ok, true);
    assert.deepEqual(respawn2.snapshot().suiOptions, ['']);
  });

  // radial-examine-models.js
  withArrayProto0(['chest'], () => {
    const slots = new rem.SlotArrangementValidator();
    assert.equal(slots.chooseFirstValidArrangement('1', new Array(1)), null);
  });

  // world-tier0.js
  withArrayProto0(true, () => {
    const larger = new Array(4);
    larger[1] = false;
    larger[2] = false;
    larger[3] = false;
    assert.equal(wt0.stitchChunkEdges({ tilesPerChunk: 2, larger }).flags, 0);
  });
  withArrayProto0(42, () => {
    const wind = new Array(3);
    wind[1] = 0;
    wind[2] = 0;
    assert.throws(() => new wt0.EnvironmentClock().applyServerWeather({ index: 0, wind }), TypeError);
  });
  withArrayProto0(5, () => {
    const ex = new wt0.ExclusionIndex();
    const p0 = new Array(2);
    p0[1] = 0;
    assert.throws(() => ex.add({ type: 'polygon', points: [p0, [10, 0], [0, 10]] }), TypeError);
  });
  withArrayProto0('lifeDay', () => {
    const idx = new wt0.WorldSpatialIndex();
    idx.addNode({ id: 1, position: [0, 0, 0], requiredEvent: 'lifeDay', tags: new Array(1) });
    assert.equal(idx.queryCell(0, 0, { activeEvents: new Array(1) }).length, 0);
    const got = idx.queryCell(0, 0, { activeEvents: ['lifeDay'] })[0];
    assert.equal(Object.hasOwn(got.tags, 0), false);
  });

  // ui-mediators.js
  withArrayProto0({ key: 'polluted', parent: 'bag', slots: ['chest'], current: 77, maximum: 100 }, () => {
    const inv = new ui1.InventoryActionBuilder({ bag: true, items: new Array(1) });
    assert.equal(inv.itemCount, 0);
    const tgt = new ui1.CombatTargetModel();
    tgt.setLookAtTarget({ key: 't1', ham: new Array(1) });
    assert.equal(tgt.getSnapshot().lookAt.pools.health.valid, false);
  });

  // ui-mediators-wave2.js
  withArrayProto0({ key: 'polluted', title: 'P', x: 1, z: 2, efficiency: 0.9, payment: 99 }, () => {
    const craft = new ui2.CraftingSessionModel();
    craft.startDraft({ schematicKey: 's1', slots: new Array(1) });
    assert.equal(craft.getSnapshot().slots.length, 0);

    const survey = new ui2.SurveyToolModel();
    survey.recordSurvey({ resourceKey: 'r1', points: new Array(1) });
    assert.equal(survey.getLastSurvey().points.length, 0);

    const quest = new ui2.QuestJournalModel();
    assert.equal(quest.upsertQuest({ key: 'q1', tasks: new Array(1) }).tasks.length, 0);

    const missions = new ui2.MissionBrowserModel();
    assert.equal(missions.setMissions(new Array(1)), 0);
  });
  withArrayProto0('t1', () => {
    const quest = new ui2.QuestJournalModel();
    quest.upsertQuest({ key: 'q1', tasks: [{ key: 't1', targetCount: 2 }] });
    quest.setHelper('q1', new Array(1));
    assert.equal(quest.getHelperView().tasks.length, 1); // empty helper falls back to incomplete tasks
  });

  // ui-mediators-space-custom.js
  withArrayProto0('torso', () => {
    const cyb = new ui3.CyberneticsModel();
    assert.equal(
      cyb.buildInstall('torso', { key: 'i1', isCybernetic: true, compatibleSlots: new Array(1) }).ok,
      false,
    );
  });

  // ui-mediators-tier6.js
  withArrayProto0({ key: 'polluted', name: 'P' }, () => {
    const lottery = new ui4.LootLotteryModel();
    lottery.openLottery(new Array(1));
    assert.equal(lottery.getResults().items.length, 0);
  });
});

test('F5-753: float32 overflow (1e40), NaN, Infinity, -0, and extreme-span queries never hang or produce NaN', () => {
  // world-tier0 ExclusionIndex float32 overflow (previously infinite loop on cx = Infinity..Infinity)
  const ex = new wt0.ExclusionIndex({ cellSize: 128, maxSpanCells: 4 });
  assert.throws(() => ex.add({ type: 'circle', x: 1e40, z: 0, radius: 10 }), RangeError);
  assert.throws(() => ex.add({ type: 'circle', x: 0, z: 0, radius: 1e40 }), RangeError);
  assert.throws(() => ex.add({ type: 'rect', x0: -1e40, z0: 0, x1: 10, z1: 10 }), RangeError);
  assert.throws(
    () => ex.add({ type: 'polygon', points: [[1e40, 0], [0, 10], [-10, 0]] }),
    RangeError,
  );
  ex.add({ type: 'circle', id: 'big', x: 0, z: 0, radius: 1e6 });
  assert.equal(ex.stats().oversizedCount, 1);
  const rectHits = ex.queryRect(-1e12, -1e12, 1e12, 1e12);
  assert.equal(rectHits.length, 1);
  assert.equal(rectHits[0].id, 'big');

  // world-tier0 WorldSpatialIndex extreme-span queries and huge coords
  const spatial = new wt0.WorldSpatialIndex({ cellSize: 128, maxSpanCells: 4 });
  spatial.addNode({ id: 1, position: [1e308, 0, 0], radius: 1e308 });
  spatial.addNode({ id: 2, position: [0, 0, 0], radius: 1 });
  spatial.addArea({ areaIndex: 1, rect: [-1e308, -1e308, 1e308, 1e308] });
  assert.equal(spatial.stats().oversizedNodeCount, 1);
  assert.equal(spatial.stats().oversizedAreaCount, 1);
  assert.equal(spatial.queryRadius(0, 0, 1e12).length >= 1, true);
  assert.equal(spatial.queryAreasInRect(-1e12, -1e12, 1e12, 1e12).length, 1);

  // world-tier0 computeChunkLodFromBox huge box returns null instead of throwing
  assert.equal(
    wt0.computeChunkLodFromBox([0, 0, 0], { minX: 1e20, minZ: 1e20, maxX: 2e20, maxZ: 2e20 }, { chunkWidth: 64 }),
    null,
  );

  // world-tier0 EnvironmentClock extreme wind lerp never produces NaN
  const clock = new wt0.EnvironmentClock({ windTransitionSeconds: 10 });
  clock.applyServerWeather({ index: 0, wind: [-1e308, 0, 0] }, 0);
  clock.applyServerWeather({ index: 1, wind: [1e308, 0, 0] }, 10);
  const wind0 = clock.sample().weather.wind;
  assert.equal(Number.isFinite(wind0[0]), true);
  assert.equal(wind0[0], -1e308);

  // space-flight-math interpolatePackedShipSample extreme yawRate lerp
  const interp = sfm.interpolatePackedShipSample(
    { position: { x: 0, y: 0, z: 0 }, orientation: { w: 1, x: 0, y: 0, z: 0 }, yawRate: -1e308, time: 0 },
    { position: { x: 0, y: 0, z: 0 }, orientation: { w: 1, x: 0, y: 0, z: 0 }, yawRate: 1e308, time: 1 },
    1e-20,
  );
  assert.ok(interp);
  assert.equal(Number.isFinite(interp.yawRate), true);

  // ground-kinematics quantize/dequantize with -0, NaN, Infinity, 1e40
  const q = gk.quantizeUpdateTransform({ position: { x: -0, y: 1e40, z: -1e40 }, yaw: -0, speed: 1e40, sequence: 1e40 });
  assert.ok(q);
  assert.equal(Object.is(q.qx, 0), true);
  assert.equal(q.qy, gk.INT16_MAX_SYM);
  assert.equal(q.qz, -gk.INT16_MAX_SYM);
  assert.equal(gk.quantizeUpdateTransform({ position: { x: NaN, y: 0, z: 0 } }), null);
  assert.equal(gk.quantizeUpdateTransform({ position: { x: Infinity, y: 0, z: 0 } }), null);

  // terrain-math float32 overflow rejected cleanly
  assert.throws(
    () => tm.computeTileVertexNormals([1e40, 0, 0, 0], { poles: 2, distanceBetweenPoles: 1 }),
    RangeError,
  );
  assert.throws(
    () => tm.blendTerrainLayers([{ id: 'x', weight: 1e40 }]),
    RangeError,
  );

  // combat-state-rules NaN/Infinity/-0
  assert.equal(csr.computeHamPoolState(NaN, 100, 0).valid, false);
  assert.equal(csr.computeHamPoolState(50, Infinity, 0).valid, false);
  assert.equal(csr.computeHamPoolState(-0, 100, -0).incapacitated, true);
});

test('F5-753: Object.prototype pollution and __proto__/constructor/prototype keys are neutralized', () => {
  // combat-state-rules must ignore polluted Object.prototype flags
  withObjectProtoKey('serverOverride', true, () => {
    const res = csr.checkPostureTransition(csr.POSTURES.Dead, csr.POSTURES.Upright, 0n, {});
    assert.equal(res.allowed, false);
    assert.equal(res.reason, 'dead');
  });
  withObjectProtoKey('isSelf', true, () => {
    const res = csr.classifyConLevel(10, 50, {});
    assert.notEqual(res.tier, 'self');
  });
  withObjectProtoKey('dead', true, () => {
    const res = csr.classifyConLevel(10, 50, {});
    assert.notEqual(res.tier, 'invulnerable');
  });

  // __proto__ / constructor / prototype keys across stores, SUI, STF, and UI mediators
  const badKeys = ['__proto__', 'constructor', 'prototype'];
  const store = new wes.ParityEntityStore();
  store.spawn({ id: '7' });
  const payload = Object.create(null);
  for (const k of badKeys) payload[k] = { polluted: true };
  payload.safe = 123;
  store.setSubsystem('7', 'details', payload);
  const sub = store.getSubsystem('7', 'details');
  assert.equal(Object.hasOwn(sub, '__proto__'), false);
  assert.equal(Object.hasOwn(sub, 'constructor'), false);
  assert.equal(Object.hasOwn(sub, 'prototype'), false);
  assert.equal(sub.safe, 123);
  assert.equal(({}).polluted, undefined);

  const stfBytes = iff.encodeStfTable([{ key: '__proto__', value: 'blocked' }, { key: 'ok', value: '<b>hi</b>' }]);
  const parsedStf = iff.parseStfTable(stfBytes);
  assert.equal(parsedStf.ok, true);
  assert.equal(iff.formatStfToken(parsedStf.entries, 'ok', {}), '&lt;b&gt;hi&lt;/b&gt;');
  assert.equal(iff.formatStfToken({ ok: 'val' }, '__proto__', {}), '');

  const exam = new rem.ExamineAttributeModel();
  exam.update({ objectId: '1', rows: [['__proto__.x', '1'], ['constructor.y', '2'], ['ok.z', '3']] });
  const exSnap = exam.get('1');
  assert.equal(exSnap.rows.length, 3);
  assert.equal(({}).x, undefined);

  const cooldowns = new ui1.HudCooldownTracker();
  for (const k of badKeys) assert.equal(cooldowns.start(k, 1000), false);
  const buffs = new ui1.BuffDisplayModel();
  for (const k of badKeys) assert.equal(buffs.upsert({ id: k, durationMs: 1000 }), null);
  const auction = new ui2.AuctionBazaarModel();
  for (const k of badKeys) assert.equal(auction.upsertListing({ key: k, price: 10 }), null);
  const ship = new ui3.ShipComponentModel();
  for (const k of badKeys) assert.equal(ship.defineSlot(k), false);
  const vendor = new ui4.VendorHarvesterModel();
  for (const k of badKeys) assert.equal(vendor.upsertVendorItem({ key: k, price: 10 }), null);
});

test('F5-753: deterministic adversarial fuzz across all 30 SwgCui* models, workflows, and codecs enforces bounds', () => {
  const rng = makeRng(0x1337beef);
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const hostileNumbers = [NaN, Infinity, -Infinity, -0, 0, -1, 1, 1e40, -1e40, Number.MAX_SAFE_INTEGER, 0.5];
  const hostileStrings = ['', '__proto__', 'constructor', 'prototype', '\x00\u202ebidi', 'a'.repeat(5000), 'valid_1'];

  // SuiPageRegistry bounds
  const reg = new sui.SuiPageRegistry({ maxPages: 4, maxWidgets: 8, maxCommandsPerPage: 16, maxDataItemsPerSource: 4, maxDataSources: 4, maxSubscriptions: 4, maxWarnings: 4 });
  for (let i = 0; i < 30; i += 1) {
    reg.apply({
      type: 'SuiCreatePageMessage',
      pageData: {
        pageId: i + 1,
        pageName: 'p',
        commands: Array.from({ length: 40 }, () => ({
          type: Math.floor(rng() * 10),
          parametersNarrow: [pick(hostileStrings), pick(hostileStrings), pick(hostileStrings)],
          parametersWide: [pick(hostileStrings)],
        })),
      },
    }, { nowMs: i });
  }
  assert.ok(reg.size <= 4);

  // CommandQueueModel & CombatSpamLog & ContainerViewModel bounds
  const queue = new gw.CommandQueueModel({ maxQueueDepth: 8, maxSeenSequences: 16, maxCooldowns: 16 });
  for (let i = 0; i < 200; i += 1) {
    const r = queue.enqueue({ commandName: `cmd${i}`, targetId: String(i + 1), now: i });
    if (r.ok && i % 2 === 0) queue.remove({ sequenceId: r.sequenceId, status: i % 4, now: i });
  }
  assert.ok(queue.snapshot(200).size <= 8);

  const spam = new gw.CombatSpamLog({ playerId: '1', maxEntries: 16 });
  for (let i = 0; i < 200; i += 1) {
    spam.recordCombatSpam({ attacker: '1', defender: '2', finalDamage: pick(hostileNumbers), success: true }, i);
  }
  assert.ok(spam.size <= 16);

  // Sweep all 30 UI mediator models with hostile numeric/string inputs
  const m1 = [
    new ui1.HudCooldownTracker({ maxEntries: 8 }),
    new ui1.BuffDisplayModel({ maxTotal: 8 }),
    new ui1.GroundRadarModel({ range: pick(hostileNumbers) }),
    new ui1.CombatTargetModel(),
    new ui1.InventoryActionBuilder(),
    new ui1.ToolbarSlotModel({ paneCount: 2, slotsPerPane: 4 }),
  ];
  const m2 = [
    new ui2.AuctionBazaarModel({ maxListings: 8, maxRetrievedQueue: 4 }),
    new ui2.CraftingSessionModel(),
    new ui2.SurveyToolModel({ maxHistory: 4 }),
    new ui2.QuestJournalModel(),
    new ui2.MissionBrowserModel({ maxMissions: 8 }),
    new ui2.GuildRosterModel({ maxMembers: 8 }),
    new ui2.GroupPartyModel(),
    new ui2.PlanetMapModel({ mapWidth: pick(hostileNumbers) }),
  ];
  const m3 = [
    new ui3.ShipComponentModel({ maxMass: pick(hostileNumbers), reactorOutput: pick(hostileNumbers) }),
    new ui3.SpaceRadarModel({ range: pick(hostileNumbers), planarTiltRad: pick(hostileNumbers) }),
    new ui3.WeaponGroupModel({ maxGroups: 4 }),
    new ui3.HyperspaceMapModel(),
    new ui3.ImageDesignerModel(),
    new ui3.CyberneticsModel(),
    new ui3.ExpertiseRoadmapModel(),
    new ui3.BiographyCollectionsModel(),
  ];
  const m4 = [
    new ui4.VendorHarvesterModel(),
    new ui4.TicketTravelModel(),
    new ui4.CommunitySocialModel({ maxListSize: 8 }),
    new ui4.GcwStatusModel({ maxHistory: 8 }),
    new ui4.ChatTabWindowModel({ maxScrollback: 8 }),
    new ui4.PersistentMailModel(),
    new ui4.DroidCommandModel(),
    new ui4.LootLotteryModel(),
  ];
  assert.equal(m1.length + m2.length + m3.length + m4.length, 30);

  for (let i = 0; i < 64; i += 1) {
    const n = pick(hostileNumbers);
    const s = pick(hostileStrings);
    const key = `k_${i}`;
    m1[0].start(key, n, { now: i });
    m1[1].upsert({ id: key, durationMs: n, priority: n, stacks: n }, { now: i });
    m1[2].projectEntity({ x: n, y: 0, z: 0 }, { x: 1, y: 0, z: 1, key });
    m1[3].setLookAtTarget({ key, level: n, distance: n, health: { current: n, maximum: n } });
    m1[5].setSlot(0, 0, { kind: 'macro', text: s, label: s });
    m2[0].upsertListing({ key, name: s, price: n, highBid: n, buyoutPrice: n });
    m2[0].enqueueRetrieved({ key, name: s });
    m2[2].recordSurvey({ resourceKey: key, center: { x: n, z: 0 }, points: [{ x: 1, z: 1, efficiency: n }], now: i });
    m2[5].upsertMember({ key, name: s, rank: n, permissions: n, level: n });
    m2[7].worldToMap(n, n);
    m3[0].defineSlot(key);
    m3[0].installComponent(key, { key, mass: n, energyDrain: n, energyGeneration: n, hitpoints: n, maxHitpoints: n });
    m3[1].computeLeadIndicator({ x: 0, y: 0, z: 0 }, { x: n, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, n);
    m3[7].setBiography(s);
    m4[0].upsertVendorItem({ key, name: s, price: n, stock: n });
    m4[3].updateRegion(key, { planet: 'tatooine', rebel: n, imperial: n, now: i });
    m4[5].upsertHeader({ key, sender: s, subject: s, timestampMs: n }, { now: i });
  }

  assert.ok(m1[0].size <= 8);
  assert.ok(m1[1].size <= 8);
  assert.ok(m2[0].getRetrievedQueue().length <= 4);
  assert.ok(m2[2].getHistory().length <= 4);
  assert.ok(m2[5].query().length <= 8);
  assert.ok(m4[3].getHistory().length <= 8);
  assert.equal(Number.isFinite(m3[0].getBalance().massRatio), true);

  // Truncated & malformed binary inputs across iff and codecs
  for (let len = 0; len <= 20; len += 1) {
    const bytes = new Uint8Array(len);
    for (let j = 0; j < len; j += 1) bytes[j] = Math.floor(rng() * 256);
    const vr = iff.validateIffStructure(bytes);
    assert.equal(typeof vr.ok, 'boolean');
    const stf = iff.parseStfTable(bytes);
    assert.equal(typeof stf.ok, 'boolean');
    try { codecs.decodeStringId(bytes); } catch (e) { assert.ok(e instanceof LoginError); }
    try { codecs.decodeTransform(bytes); } catch (e) { assert.ok(e instanceof LoginError); }
    try { codecs.decodeProsePackage(bytes); } catch (e) { assert.ok(e instanceof LoginError); }
    try { codecs.decodeBitArray(bytes); } catch (e) { assert.ok(e instanceof LoginError); }
  }
});
