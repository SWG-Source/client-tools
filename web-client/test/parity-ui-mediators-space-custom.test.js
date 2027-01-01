import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BiographyCollectionsModel,
  CyberneticsModel,
  ExpertiseRoadmapModel,
  HyperspaceMapModel,
  ImageDesignerModel,
  SWG_BIOGRAPHY_LIMITS,
  SWG_CYBERNETIC_SLOTS,
  SWG_HYPERSPACE_ZONES,
  SWG_IMAGE_DESIGN_LIMITS,
  SWG_ROADMAP_CONSTANTS,
  SWG_SPACE_RADAR_CONSTANTS,
  ShipComponentModel,
  SpaceRadarModel,
  WeaponGroupModel,
  sanitizeBiographyText,
} from '../lib/parity/ui-mediators-space-custom.js';

function approx(actual, expected, eps = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= eps, `Expected ${actual} ≈ ${expected} (±${eps})`);
}

// ---------------------------------------------------------------------------
// 1. ShipComponentModel
// ---------------------------------------------------------------------------
test('ShipComponentModel tracks mass/reactor balance, armor/HP ratios, destroyed slots, and repair', () => {
  const ship = new ShipComponentModel({ chassisKey: 'xwing_1', maxMass: 1000, reactorOutput: 100 });
  ship.defineSlot('reactor', { kind: 'reactor' });
  ship.defineSlot('wpn_0', { kind: 'weapon' });
  ship.defineSlot('locked_slot', { kind: 'weapon', allowed: false });

  assert.equal(ship.installComponent('locked_slot', { key: 'c1' }).code, 'slot_disallowed');
  assert.equal(ship.installComponent('wpn_0', { key: '../bad' }).code, 'invalid_component_key');

  const r1 = ship.installComponent('reactor', {
    key: 'rct_1',
    mass: 400,
    energyGeneration: 500,
    hitpoints: 100,
    maxHitpoints: 200,
    armor: 50,
    maxArmor: 100,
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.command.type, 'installShipComponent');

  ship.installComponent('wpn_0', {
    key: 'las_1',
    mass: 700,
    energyDrain: 700,
    hitpoints: 0,
    maxHitpoints: 100,
  });

  const bal = ship.getBalance();
  assert.equal(bal.totalMass, 1100);
  assert.equal(bal.massOverload, true);
  assert.equal(bal.reactorOverload, true);
  assert.equal(bal.surplusEnergy, -100);
  assert.deepEqual(bal.destroyedSlots, ['wpn_0']);

  assert.equal(ship.buildRepair('wpn_0').command.type, 'repairShipComponentInSlot');
  assert.equal(ship.updateCondition('wpn_0', { hitpoints: 100, maxHitpoints: 100 }), true);
  assert.equal(ship.buildRepair('wpn_0').code, 'already_full');
  assert.deepEqual(ship.getBalance().destroyedSlots, []);
  assert.equal(ship.uninstallComponent('wpn_0').command.type, 'uninstallShipComponent');
  assert.equal(ship.uninstallComponent('wpn_0').code, 'slot_empty');
});

// ---------------------------------------------------------------------------
// 2. SpaceRadarModel
// ---------------------------------------------------------------------------
test('SpaceRadarModel computes 3D spherical/planar projection, lead indicator, and blip classes', () => {
  const radar = new SpaceRadarModel({ range: 1000 });
  assert.equal(SWG_SPACE_RADAR_CONSTANTS.decayTimeMs, 3000);
  assert.equal(radar.setRange(10), SWG_SPACE_RADAR_CONSTANTS.minRange);
  assert.equal(radar.setRange(999999), SWG_SPACE_RADAR_CONSTANTS.maxRange);
  radar.setRange(1000);

  const p = radar.project(
    { x: 0, y: 0, z: 0 },
    { key: 'tie_1', x: 0, y: 500, z: 500, isHostile: true },
  );
  assert.equal(p.blipClass, 'hostile');
  assert.equal(p.outOfRange, false);
  approx(p.distance, Math.hypot(500, 500));
  approx(p.azimuth, 0);
  approx(p.elevation, Math.PI / 4);
  assert.equal(typeof p.planar.stemY, 'number');

  // Coincident target yields zero without NaN
  const zero = radar.project({ x: 0, y: 0, z: 0 }, { key: 'self', x: 0, y: 0, z: 0 });
  assert.equal(zero.distance, 0);
  assert.equal(zero.azimuth, 0);
  assert.equal(zero.elevation, 0);

  // Lead indicator: target moving perpendicular at +100 X, shooter at origin, projectile 500 u/s
  const lead = radar.computeLeadIndicator(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 400 },
    { x: 100, y: 0, z: 0 },
    500,
  );
  assert.equal(lead.interceptable, true);
  assert.ok(lead.timeToIntercept > 0);
  approx(lead.x, 100 * lead.timeToIntercept);

  // Unreachable target (faster than projectile and receding)
  const miss = radar.computeLeadIndicator(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 100 },
    { x: 0, y: 0, z: 600 },
    300,
  );
  assert.equal(miss.interceptable, false);

  assert.equal(radar.classifyBlip({ isAsteroid: true }), 'asteroid');
  assert.equal(radar.classifyBlip({ isMining: true }), 'mining');
  assert.equal(radar.classifyBlip({ isFriendly: true }), 'friendly');
});

// ---------------------------------------------------------------------------
// 3. WeaponGroupModel
// ---------------------------------------------------------------------------
test('WeaponGroupModel manages assignment matrix, cycle ordering, and energy drain validation', () => {
  const wg = new WeaponGroupModel({ maxGroups: 4 });
  wg.registerWeapon('w1', { name: 'Laser 1', energyPerShot: 30 });
  wg.registerWeapon('w2', { name: 'Laser 2', energyPerShot: 40 });
  wg.registerWeapon('w3', { name: 'Laser 3', energyPerShot: 50, destroyed: true });

  assert.equal(wg.assign(0, 'w1').ok, true);
  assert.equal(wg.assign(0, 'w2').ok, true);
  assert.equal(wg.assign(0, 'w3').ok, true);
  assert.equal(wg.assign(9, 'w1').code, 'invalid_group');

  // Volley checks combined active drain (30 + 40 = 70; w3 is destroyed and skipped)
  assert.equal(wg.validateFire(0, 60).code, 'insufficient_energy');
  const volley = wg.validateFire(0, 100);
  assert.equal(volley.ok, true);
  assert.deepEqual(volley.fired, ['w1', 'w2']);
  assert.equal(volley.energyCost, 70);

  // Cycle skips destroyed weapon and wraps cleanly
  assert.deepEqual(wg.validateFire(0, 50, { cycle: true }).fired, ['w1']);
  assert.deepEqual(wg.validateFire(0, 50, { cycle: true }).fired, ['w2']);
  assert.deepEqual(wg.validateFire(0, 50, { cycle: true }).fired, ['w1']);

  wg.setWeaponDestroyed('w1', true);
  wg.setWeaponDestroyed('w2', true);
  assert.equal(wg.validateFire(0, 1000).code, 'all_destroyed');
});

// ---------------------------------------------------------------------------
// 4. HyperspaceMapModel
// ---------------------------------------------------------------------------
test('HyperspaceMapModel validates zones, route eligibility, and launch/arrival state transitions', () => {
  let now = 0;
  const hs = new HyperspaceMapModel({ currentZone: 'space_tatooine', chargeDurationMs: 5000, clock: () => now });
  assert.ok(SWG_HYPERSPACE_ZONES.includes('space_ord_mantell'));

  hs.setZoneControl('space_naboo', 'rebel');
  assert.equal(hs.registerPoint('space_naboo', 'nab_station', { label: 'Theed Orbit', x: 100, y: 0, z: -200 }), true);

  assert.equal(hs.selectDestination('space_unknown').code, 'invalid_zone');
  assert.equal(hs.selectDestination('space_naboo', 'missing').code, 'unknown_point');
  assert.equal(hs.selectDestination('space_tatooine').ok, true);
  assert.equal(hs.checkRouteEligibility().code, 'same_zone');

  assert.equal(hs.selectDestination('space_naboo', 'nab_station').ok, true);
  assert.equal(hs.checkRouteEligibility({ hyperdriveReady: false }).code, 'hyperdrive_offline');
  assert.equal(hs.checkRouteEligibility({ disrupted: true }).code, 'interdicted');
  assert.equal(hs.checkRouteEligibility({ inCombat: true }).code, 'in_combat');

  assert.equal(hs.startJump().state, 'charging');
  assert.equal(hs.getSnapshot().selectedZoneControl, 'rebel');
  now = 3000;
  assert.equal(hs.tick().chargeRemainingMs, 2000);
  now = 5000;
  assert.equal(hs.tick().state, 'jumping');
  assert.equal(hs.completeArrival(), true);
  assert.equal(hs.getSnapshot().currentZone, 'space_naboo');
  assert.equal(hs.getSnapshot().state, 'arrived');
});

// ---------------------------------------------------------------------------
// 5. ImageDesignerModel
// ---------------------------------------------------------------------------
test('ImageDesignerModel tracks tent timer, preview vs commit, and fee validation', () => {
  let now = 1000;
  const id = new ImageDesignerModel({ sessionDurationMs: 60_000, clock: () => now });
  id.startSession();
  id.setHoloEmote('beehive');
  assert.equal(id.stageChange('hair_color', 300, { kind: 'palette' }).code, 'invalid_value');
  assert.equal(id.stageChange('hair_color', 42, { kind: 'palette' }).ok, true);
  assert.equal(id.stageChange('height', 0.75, { kind: 'morph' }).ok, true);
  assert.equal(id.setFee(500, 300).ok, true);
  assert.equal(id.commit('designer').code, 'insufficient_credits');

  id.setFee(500, 500);
  assert.equal(id.commit('designer').waitingFor, 'recipient');
  assert.equal(id.getSnapshot().previewCount, 2);
  assert.equal(id.getSnapshot().committedCount, 0);

  // Tent warning & timeout
  id.setOutsideTent(true);
  now = 1000 + SWG_IMAGE_DESIGN_LIMITS.warnTimeIncrementMs;
  assert.equal(id.getSnapshot().outsideTentWarning, true);
  now = 1000 + SWG_IMAGE_DESIGN_LIMITS.maxTimeOutsideTentMs;
  assert.equal(id.commit('recipient').code, 'outside_tent_timeout');

  // Fresh session succeeds with dual commit
  id.startSession();
  id.stageChange('height', 0.5);
  id.setFee(100, 200);
  assert.equal(id.commit('designer').committed, false);
  const done = id.commit('recipient');
  assert.equal(done.committed, true);
  assert.equal(done.feePaid, 100);
  assert.equal(id.getSnapshot().committedCount, 1);
  assert.equal(id.getSnapshot().previewCount, 0);
});

// ---------------------------------------------------------------------------
// 6. CyberneticsModel
// ---------------------------------------------------------------------------
test('CyberneticsModel validates limb compatibility, implant flag, and repair descriptors', () => {
  const cyb = new CyberneticsModel();
  assert.ok(SWG_CYBERNETIC_SLOTS.includes('arm_right'));

  assert.equal(cyb.buildInstall('head', { key: 'c1', isCybernetic: true }).code, 'invalid_slot');
  assert.equal(cyb.buildInstall('arm_right', { key: 'c1', isCybernetic: false }).code, 'not_cybernetic');
  assert.equal(
    cyb.buildInstall('arm_right', { key: 'c1', isCybernetic: true, compatibleSlots: ['leg_left'] }).code,
    'incompatible_slot',
  );

  const inst = cyb.buildInstall('arm_right', {
    key: 'c_arm1',
    name: 'Cybernetic Arm',
    isCybernetic: true,
    compatibleSlots: ['arm_right', 'arm_left'],
    condition: 40,
    maxCondition: 100,
  });
  assert.equal(inst.ok, true);
  assert.equal(inst.command.type, 'cybernetic_install');
  assert.equal(cyb.buildRepair('arm_right').command.type, 'cybernetic_repair');
  assert.equal(cyb.buildUninstall('arm_right').command.type, 'cybernetic_uninstall');
  assert.equal(cyb.buildUninstall('arm_right').code, 'slot_empty');
});

// ---------------------------------------------------------------------------
// 7. ExpertiseRoadmapModel
// ---------------------------------------------------------------------------
test('ExpertiseRoadmapModel enforces prereq DAG, cycle detection, reset cost, and milestones', () => {
  assert.equal(SWG_ROADMAP_CONSTANTS.numProfessions, 9);
  const exp = new ExpertiseRoadmapModel({ maxPoints: 3, baseResetCost: 1000, maxResetCost: 3000 });
  exp.registerNode('root', { maxRank: 2, costPerRank: 1 });
  exp.registerNode('branch', { maxRank: 2, costPerRank: 1, prereqs: [{ nodeKey: 'root', minRank: 2 }] });

  assert.equal(exp.hasCycle(), false);
  assert.equal(exp.allocate('branch').code, 'prereq_unmet');
  assert.equal(exp.allocate('root').rank, 1);
  assert.equal(exp.allocate('branch').code, 'prereq_unmet');
  assert.equal(exp.allocate('root').rank, 2);
  assert.equal(exp.allocate('root').code, 'max_rank');
  assert.equal(exp.allocate('branch').rank, 1);
  assert.equal(exp.allocate('branch').code, 'insufficient_points');

  // Escalating reset cost capped at maxResetCost
  assert.equal(exp.resetTree({ availableCredits: 500 }).code, 'insufficient_credits');
  assert.equal(exp.resetTree({ availableCredits: 1000 }).nextResetCost, 2000);
  assert.equal(exp.resetTree({ availableCredits: 5000 }).nextResetCost, 3000);

  // Cycle detection blocks allocation
  exp.registerNode('cyc_a', { prereqs: [{ nodeKey: 'cyc_b', minRank: 1 }] });
  exp.registerNode('cyc_b', { prereqs: [{ nodeKey: 'cyc_a', minRank: 1 }] });
  assert.equal(exp.hasCycle(), true);
  assert.equal(exp.allocate('root').code, 'invalid_dag');

  exp.upsertMilestone('ms_1', { title: 'Novice', current: 100, target: 100 });
  exp.upsertMilestone('ms_2', { title: 'Master', current: 50, target: 100 });
  const sum = exp.getRoadmapSummary();
  assert.equal(sum.completedMilestones, 1);
  approx(sum.ratio, 0.5);
});

// ---------------------------------------------------------------------------
// 8. BiographyCollectionsModel
// ---------------------------------------------------------------------------
test('BiographyCollectionsModel sanitizes biography text and tracks collections with immutable server-first badges', () => {
  const bc = new BiographyCollectionsModel({ maxBioLength: 64 });
  assert.equal(SWG_BIOGRAPHY_LIMITS.displayTimeoutMs, 5000);

  const dirty = 'Line 1\x00\u202E\r\n\r\n\r\nLine 2\t' + 'a'.repeat(100);
  const bio = bc.setBiography(dirty);
  assert.equal(bio.length, 64);
  assert.ok(bio.startsWith('Line 1\n\nLine 2 '));
  assert.equal(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E]/.test(bio), false);
  assert.equal(sanitizeBiographyText('\x00\x07'), '');
  assert.equal(bc.getBiography().status, 'dirty');
  bc.markBiographySaved();
  assert.equal(bc.getBiography().status, 'saved');

  bc.upsertCollection('col_1', { book: 'b1', title: 'Rifle Badges', completed: 5, total: 5 });
  bc.upsertCollection('col_2', { book: 'b1', title: 'Droids', completed: 2, total: 4 });
  assert.equal(bc.recordServerFirst('col_1', 'FirstHero', 12345), true);
  assert.equal(bc.recordServerFirst('col_1', 'SecondHero', 99999), false); // immutable
  assert.equal(bc.getServerFirst('col_1').holderName, 'FirstHero');

  bc.setShowCompleted(false);
  const visible = bc.getCollectionsView();
  assert.equal(visible.length, 1);
  assert.equal(visible[0].key, 'col_2');
});

test('regression: ExpertiseRoadmapModel.getResetCost never returns NaN when baseResetCost is 0 after 1024+ resets', () => {
  const exp = new ExpertiseRoadmapModel({ maxPoints: 5, baseResetCost: 0, maxResetCost: 1000 });
  for (let i = 0; i < 1030; i += 1) {
    const res = exp.resetTree({ availableCredits: 0 });
    assert.equal(res.ok, true);
    assert.equal(res.costPaid, 0);
    assert.equal(Number.isFinite(res.nextResetCost), true);
  }
  assert.equal(exp.getResetCost(), 0);
});

test('regression: space/custom collections enforce hard upper bounds', () => {
  const hs = new HyperspaceMapModel();
  for (let i = 0; i < 64; i += 1) assert.equal(hs.registerPoint('space_tatooine', `pt_${i}`), true);
  assert.equal(hs.registerPoint('space_tatooine', 'pt_overflow'), false);
  // Updating an existing point still succeeds at cap.
  assert.equal(hs.registerPoint('space_tatooine', 'pt_0', { label: 'Updated' }), true);

  const exp = new ExpertiseRoadmapModel();
  for (let i = 0; i < 512; i += 1) assert.equal(exp.registerNode(`n_${i}`), true);
  assert.equal(exp.registerNode('n_overflow'), false);
  for (let i = 0; i < 256; i += 1) assert.equal(exp.upsertMilestone(`m_${i}`), true);
  assert.equal(exp.upsertMilestone('m_overflow'), false);

  const bc = new BiographyCollectionsModel();
  for (let i = 0; i < 1024; i += 1) assert.notEqual(bc.upsertCollection(`c_${i}`), null);
  assert.equal(bc.upsertCollection('c_overflow'), null);
  for (let i = 0; i < 1024; i += 1) assert.equal(bc.recordServerFirst(`c_${i}`, 'Hero', 1), true);
  assert.equal(bc.recordServerFirst('c_overflow', 'Hero', 1), false);
});
