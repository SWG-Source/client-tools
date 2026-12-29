import test from 'node:test';
import assert from 'node:assert/strict';

import { MultiFractal, Noise, RandomGenerator } from '../lib/terrain/fractal.js';
import { lodConfig, parseCfg, readLocalMachineOptions } from '../lib/terrain/lod.js';
import { decodeTga } from '../lib/terrain/generator.js';
import { Terrain } from '../lib/terrain/index.js';
import { clearance } from '../lib/terrain/flora.js';

import {
  BuffDisplayModel,
  CombatTargetModel,
  GroundRadarModel,
  HudCooldownTracker,
  InventoryActionBuilder,
  ToolbarSlotModel,
} from '../lib/parity/ui-mediators.js';
import {
  BiographyCollectionsModel,
  CyberneticsModel,
  ExpertiseRoadmapModel,
  ShipComponentModel,
  WeaponGroupModel,
} from '../lib/parity/ui-mediators-space-custom.js';
import {
  CommunitySocialModel,
  GcwStatusModel,
  VendorHarvesterModel,
} from '../lib/parity/ui-mediators-tier6.js';
import {
  AuctionBazaarModel,
  GuildRosterModel,
  PlanetMapModel,
  QuestJournalModel,
} from '../lib/parity/ui-mediators-wave2.js';
import {
  EnvironmentClock,
  computeChunkLodFromBox,
  computeChunkLodLevel,
  validateStitchedChunk,
} from '../lib/parity/world-tier0.js';
import {
  encodeClientMfdStatusUpdateMessage,
  encodeClientNotificationBoxMessage,
  encodeCommPlayerPayload,
  encodeCommandTimerPayload,
  encodeConGenericMessage,
  encodeExecuteConsoleCommand,
  encodeParametersMessage,
  encodeUpdatePostureMessage,
  encodeUpdatePvpStatusMessage,
} from '../lib/parity/hud-messages.js';
import { SpaceFlightTracker } from '../lib/parity/space-messages.js';
import { CharacterStateStore } from '../lib/parity/character-messages.js';
import { LoginError } from '../lib/login.js';

// ---------------------------------------------------------------------------
// 1. lib/terrain/fractal.js
// ---------------------------------------------------------------------------
test('terrain/fractal: MultiFractal rejects prototype-key rules and invalid octaves', () => {
  for (const badRule of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'length', -1, 99, NaN, '0']) {
    assert.throws(() => new MultiFractal({ rule: badRule }), /Unknown fractal combination rule/);
  }
  for (const badOct of [-1, 1.5, NaN, Infinity, 65]) {
    assert.throws(() => new MultiFractal({ octaves: badOct }), /Invalid fractal octaves/);
    assert.throws(() => new MultiFractal({ octaves: 1, totalOctaves: badOct }), /Invalid fractal totalOctaves/);
  }

  const mfZero = new MultiFractal({ octaves: 1, totalOctaves: 0 });
  assert.equal(mfZero.ooTotal, 0);
  assert.equal(Number.isFinite(mfZero.value(10, 10)), true);

  const mfCancel = new MultiFractal({ octaves: 2, totalOctaves: 2, amplitude: -1 });
  assert.equal(mfCancel.ooTotal, 0);
  assert.equal(Number.isFinite(mfCancel.value(10, 10)), true);

  const rng = new RandomGenerator(-2147483648);
  for (let i = 0; i < 64; i += 1) {
    const v = rng.random();
    assert.equal(Number.isInteger(v) && v >= 0, true);
  }

  const noise = new Noise(42);
  assert.equal(Number.isFinite(noise.value(12.5, -3.25)), true);
});

// ---------------------------------------------------------------------------
// 2. lib/terrain/lod.js
// ---------------------------------------------------------------------------
test('terrain/lod: parseCfg and readLocalMachineOptions block prototype pollution and malformed chunks', () => {
  const cfgTarget = {};
  parseCfg('[__proto__]\nf5457_cfg=yes\n[constructor]\nf5457_ctor=yes\n[prototype]\nf5457_proto=yes\n[Valid]\n__proto__=nope\nok=1\n', cfgTarget);
  assert.equal(({}).f5457_cfg, undefined);
  assert.equal(({}).f5457_ctor, undefined);
  assert.equal(({}).f5457_proto, undefined);
  assert.deepEqual(cfgTarget, { Valid: { ok: '1' } });

  const makeChunk = (tag, body) => {
    const hdr = Buffer.alloc(8);
    hdr.write(tag, 0, 4, 'latin1');
    hdr.writeUInt32BE(body.length, 4);
    return Buffer.concat([hdr, body]);
  };
  const pollutedBuf = Buffer.concat([
    makeChunk('BOOL', Buffer.concat([Buffer.from([1]), Buffer.from('__proto__\0f5457_lmo\0'), Buffer.alloc(4)])),
    makeChunk('BOOL', Buffer.concat([Buffer.from([1]), Buffer.from('constructor\0prototype\0'), Buffer.alloc(4)])),
    makeChunk('INT ', Buffer.alloc(0)), // truncated INT
    makeChunk('BOOL', Buffer.from([1, 65, 66, 67, 68])), // missing NUL terminators
    makeChunk('BOOL', Buffer.concat([Buffer.from([1]), Buffer.from('Safe\0flag\0'), Buffer.alloc(4)])),
  ]);
  const parsed = readLocalMachineOptions(pollutedBuf);
  assert.equal(({}).f5457_lmo, undefined);
  assert.deepEqual(parsed, { Safe: { flag: true } });
  assert.deepEqual(readLocalMachineOptions(null), {});
  assert.deepEqual(readLocalMachineOptions(undefined), {});
});

test('terrain/lod: lodConfig blocks NaN bypass of far terrain clamps and tolerates null inputs', () => {
  const cfg = lodConfig({ ClientTerrain: { farTerrainDetailPercent: NaN, farTerrainRadius: NaN } }, null);
  assert.equal(cfg.farTerrainDetailPercent, 0);
  assert.equal(cfg.farTerrainRadius, 0);

  const def = lodConfig(null, null);
  assert.equal(def.farTerrainDetailPercent, 0);
  assert.equal(def.farTerrainRadius, 0);
  assert.equal(def.threshold, 4);
});

// ---------------------------------------------------------------------------
// 3. lib/terrain/generator.js, index.js, flora.js
// ---------------------------------------------------------------------------
test('terrain/generator: decodeTga returns undefined on null/short buffers', () => {
  assert.equal(decodeTga(null), undefined);
  assert.equal(decodeTga(undefined), undefined);
  assert.equal(decodeTga(Buffer.alloc(0)), undefined);
  assert.equal(decodeTga(Buffer.alloc(17)), undefined);
});

test('terrain/index: Terrain rejects NaN cacheSize and avoids (0,65536)/(1,0) key collisions', () => {
  let calls = 0;
  const gen = {
    unsupported: new Set(),
    generate: () => {
      calls += 1;
      return new Float32Array(64).fill(calls);
    },
  };
  const terrain = new Terrain({ mapWidth: 256, chunkWidth: 16, tilesPerChunk: 2 }, gen);
  const a = terrain.chunk(0, 65536);
  const b = terrain.chunk(1, 0);
  assert.notEqual(a, b);
  assert.equal(calls, 2);

  const bounded = new Terrain({ mapWidth: 256, chunkWidth: 16, tilesPerChunk: 2 }, gen, { cacheSize: NaN });
  assert.equal(Number.isInteger(bounded.cacheSize) && bounded.cacheSize > 0, true);
});

test('terrain/flora: clearance matcher tolerates null/non-iterable objects', () => {
  const clear = clearance({ file: () => undefined });
  assert.equal(typeof clear(null), 'function');
  assert.equal(clear(null)(0, 0, 0), false);
  assert.equal(clear(42)(0, 0, 0), false);
});

// ---------------------------------------------------------------------------
// 4. lib/parity/ui-mediators.js
// ---------------------------------------------------------------------------
test('ui-mediators: zero caps, overflow expiresAtMs, and null-proto names are handled safely', () => {
  const hct = new HudCooldownTracker();
  hct.start('g1', 1e308, { now: 1e308 });
  assert.equal(hct.size, 0);

  const bm = new BuffDisplayModel({ maxBuffs: 0, maxDebuffs: 0, maxStates: 0, maxTotal: 4 });
  bm.upsert({ id: 'b1', kind: 'buff' }, { now: 0 });
  bm.upsert({ id: 'd1', kind: 'debuff' }, { now: 0 });
  bm.upsert({ id: 's1', kind: 'state' }, { now: 0 });
  const display = bm.getDisplay({ now: 0 });
  assert.equal(display.buffs.length, 0);
  assert.equal(display.debuffs.length, 0);
  assert.equal(display.states.length, 0);

  assert.equal(bm.upsert({ id: 'overflow', appliedAtMs: 1e308, durationMs: 1e308 }, { now: 0 }), null);

  const gr = new GroundRadarModel();
  assert.equal(gr.projectAll({ x: 0, z: 0 }, [{ x: 1, z: 1 }], { maxBlips: 0 }).length, 0);

  const ct = new CombatTargetModel();
  const target = ct.setLookAtTarget({ key: 'p1', name: Object.create(null) });
  assert.equal(target.name, 'Unknown');

  const tb = new ToolbarSlotModel();
  const res = tb.setSlot(0, 0, { kind: 'action', actionId: 'act1', label: Object.create(null) });
  assert.equal(res.ok, true);
  assert.equal(res.binding.label, null);

  const ib = new InventoryActionBuilder(null);
  assert.equal(ib.updateSnapshot(null), 0);
});

// ---------------------------------------------------------------------------
// 5. lib/parity/ui-mediators-space-custom.js
// ---------------------------------------------------------------------------
test('ui-mediators-space-custom: cap overwrites, overflow balance, zero caps, and Infinity budget bypass fixed', () => {
  const sc = new ShipComponentModel({ maxMass: 100 });
  for (let i = 0; i < 32; i += 1) assert.equal(sc.defineSlot(`s${i}`), true);
  assert.equal(sc.defineSlot('s0', { kind: 'weapon' }), true);
  assert.equal(sc.defineSlot('s32'), false);

  sc.installComponent('s0', { key: 'c0', mass: 1e308, energyDrain: 1e308, energyGeneration: 1e308 });
  sc.installComponent('s1', { key: 'c1', mass: 1e308, energyDrain: 1e308, energyGeneration: 1e308 });
  const bal = sc.getBalance();
  assert.equal(bal.massRatio, 1);
  assert.equal(bal.reactorRatio, 1);
  assert.equal(Number.isNaN(bal.surplusEnergy), false);

  const wg = new WeaponGroupModel();
  for (let i = 0; i < 32; i += 1) assert.equal(wg.registerWeapon(`w${i}`), true);
  assert.equal(wg.registerWeapon('w0', { name: 'Renamed' }), true);
  assert.equal(wg.registerWeapon('w32'), false);

  const erZero = new ExpertiseRoadmapModel({ maxPoints: 0, baseResetCost: 100, maxResetCost: 0 });
  assert.equal(erZero.registerNode('n1', { costPerRank: 1 }), true);
  assert.equal(erZero.allocate('n1').ok, false);
  assert.equal(erZero.getResetCost(), 100);

  const erInf = new ExpertiseRoadmapModel({ maxPoints: 45 });
  assert.equal(erInf.registerNode('bad', { costPerRank: Infinity, maxRank: Infinity }), false);
  assert.equal(erInf.registerNode('ok', { costPerRank: 1 }), true);
  assert.equal(erInf.allocate('ok').ok, true);

  const bc = new BiographyCollectionsModel();
  const col = bc.upsertCollection('k1', { completed: Infinity, total: Infinity });
  assert.equal(Number.isFinite(col.total), true);
  assert.equal(Number.isFinite(col.completed), true);

  const cm = new CyberneticsModel();
  assert.equal(cm.buildInstall('torso', { key: 'c1', isCybernetic: true, name: Object.create(null) }).ok, true);
});

// ---------------------------------------------------------------------------
// 6. lib/parity/ui-mediators-tier6.js
// ---------------------------------------------------------------------------
test('ui-mediators-tier6: GCW overflow scaling, safe vendor prices, and LFG NaN bounds fixed', () => {
  const gcw = new GcwStatusModel();
  const reg = gcw.updateRegion('r1', { rebel: 1e308, imperial: 1e308, now: 0 });
  assert.equal(reg.rebelPercent, 50);
  assert.equal(reg.imperialPercent, 50);
  assert.equal(reg.controller, 'neutral');
  const sum = gcw.getPlanetSummary('tatooine');
  assert.equal(sum.rebelPercent, 50);
  assert.equal(sum.imperialPercent, 50);

  const vh = new VendorHarvesterModel();
  vh.setVendorOwner(true);
  const item = vh.upsertVendorItem({ key: 'v1', price: 1e308, stock: 1e308 });
  assert.equal(Number.isSafeInteger(item.price), true);
  assert.equal(Number.isSafeInteger(item.stock), true);
  assert.equal(vh.setVendorItemPrice('v1', 1e308).ok, false);
  assert.equal(vh.setVendorItemPrice('v1', Infinity).ok, false);

  const csm = new CommunitySocialModel();
  csm.upsertLfgProfile({ key: 'p1', name: 'Alice', level: 50 });
  assert.equal(csm.searchLfg({ minLevel: 60, maxLevel: NaN }).length, 0);
  assert.equal(csm.searchLfg({ minLevel: NaN, maxLevel: 10 }).length, 0);
});

// ---------------------------------------------------------------------------
// 7. lib/parity/ui-mediators-wave2.js
// ---------------------------------------------------------------------------
test('ui-mediators-wave2: bid overflow, maxRank=0, NaN rank bounds, negative maxDistance, and helper orphan pruning', () => {
  const ab = new AuctionBazaarModel();
  ab.upsertListing({ key: 'a1', price: 1, highBid: Number.MAX_SAFE_INTEGER });
  const bid = ab.validateBid('a1', Number.MAX_SAFE_INTEGER);
  assert.equal(bid.ok, false);
  assert.equal(bid.code, 'bid_overflow');

  const gr = new GuildRosterModel({ maxRank: 0 });
  assert.equal(gr.upsertMember({ key: 'm1', rank: 5 }).rank, 0);
  assert.equal(gr.query({ minRank: 1, maxRank: NaN }).length, 0);
  assert.equal(gr.query({ minRank: NaN, maxRank: 0 }).length, 1);

  const pm = new PlanetMapModel();
  pm.upsertLocation({ key: 'l1', x: 10, z: 0 });
  assert.equal(pm.findNearest(0, 0, { maxDistance: -1 }), null);

  const qj = new QuestJournalModel();
  qj.upsertQuest({ key: 'q1', title: Object.create(null), tasks: [{ key: 't1', targetCount: 5 }, { key: 't2', targetCount: 5 }] });
  qj.setHelper('q1', ['t1']);
  qj.upsertQuest({ key: 'q1', tasks: [{ key: 't2', targetCount: 5 }] });
  const helper = qj.getHelperView();
  assert.equal(helper.tasks.length, 1);
  assert.equal(helper.tasks[0].key, 't2');
});

// ---------------------------------------------------------------------------
// 8. lib/parity/world-tier0.js
// ---------------------------------------------------------------------------
test('world-tier0: LOD extreme chunkWidth, null box, NaN vertexCount, and EnvironmentClock finite guards', () => {
  const lod0 = computeChunkLodLevel(0, 1e-40);
  assert.equal(Number.isFinite(lod0.desiredSize), true);
  assert.equal(lod0.desiredSize, 1);

  const lodFar = computeChunkLodLevel(100, 1e-40);
  assert.equal(Number.isFinite(lodFar.desiredSize), true);

  assert.throws(() => computeChunkLodFromBox([0, 0, 0], null, { chunkWidth: 16 }), TypeError);

  assert.throws(() => validateStitchedChunk({
    tilesPerChunk: 2,
    flags: 0,
    indices: [0, 1, 2],
    vertexCount: NaN,
  }), RangeError);

  for (const shadowCascadeCount of [NaN, Infinity, -Infinity, 4]) {
    const clock = new EnvironmentClock({ renderOverrides: { shadowCascadeCount } });
    assert.equal(clock.renderSettings.shadowCascadeCount, 1);
  }

  assert.throws(() => EnvironmentClock.fromSnapshot({
    dayCycleSeconds: 3600,
    timeSeconds: NaN,
  }), RangeError);

  const ec = new EnvironmentClock();
  ec.advance(1e308);
  assert.throws(() => ec.advance(1e308), RangeError);
  assert.equal(Number.isFinite(ec.sample().timeRatio), true);
});

// ---------------------------------------------------------------------------
// 9. lib/parity/hud-messages.js, space-messages.js, character-messages.js
// ---------------------------------------------------------------------------
test('hud-messages: all encoders throw LoginError(invalid) on null/non-object input', () => {
  const encoders = [
    encodeUpdatePostureMessage,
    encodeUpdatePvpStatusMessage,
    encodeClientMfdStatusUpdateMessage,
    encodeParametersMessage,
    encodeClientNotificationBoxMessage,
    encodeConGenericMessage,
    encodeExecuteConsoleCommand,
    encodeCommPlayerPayload,
    encodeCommandTimerPayload,
  ];
  for (const fn of encoders) {
    assert.throws(() => fn(null), (err) => err instanceof LoginError && err.code === 'invalid');
    assert.throws(() => fn(undefined), (err) => err instanceof LoginError && err.code === 'invalid');
  }
});

test('space-messages: SpaceFlightTracker.snapshot resists __proto__ key hijacking', () => {
  const tracker = new SpaceFlightTracker();
  tracker.apply({ type: 'DestroyShipComponentMessage', shipId: '__proto__', chassisSlot: 0, severity: 1 });
  const snap = tracker.snapshot();
  assert.equal(Object.getPrototypeOf(snap.destroyedComponents), Object.prototype);
  assert.equal(Object.hasOwn(snap.destroyedComponents, '__proto__'), true);
  assert.equal(Array.isArray(Object.getOwnPropertyDescriptor(snap.destroyedComponents, '__proto__').value), true);
});

test('character-messages: CharacterStateStore.apply tolerates malformed faction/collection payloads', () => {
  const store = new CharacterStateStore();
  assert.equal(store.apply({ type: 'FactionResponseMessage', npcFactionNames: null, npcFactionValues: null, rebel: 0, imperial: 0, criminal: 0 }), true);
  assert.equal(store.apply({ type: 'CollectionServerFirstListResponse', version: 1, entries: null }), true);
  assert.deepEqual(store.snapshot().collections.entries, []);
});
