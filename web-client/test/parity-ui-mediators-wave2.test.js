import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AuctionBazaarModel,
  CraftingSessionModel,
  GroupPartyModel,
  GuildRosterModel,
  MissionBrowserModel,
  PlanetMapModel,
  QuestJournalModel,
  SWG_AUCTION_PANE_TYPES,
  SWG_GROUP_LIMITS,
  SWG_GROUP_LOOT_RULES,
  SWG_GUILD_PERMISSIONS,
  SWG_PLANET_MAP_LIMITS,
  SWG_QUEST_LIMITS,
  SWG_SURVEY_LIMITS,
  SurveyToolModel,
} from '../lib/parity/ui-mediators-wave2.js';

function approx(actual, expected, eps = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= eps, `Expected ${actual} ≈ ${expected} (±${eps})`);
}

// ---------------------------------------------------------------------------
// 1. AuctionBazaarModel
// ---------------------------------------------------------------------------
test('AuctionBazaarModel filters, sorts, paginates, validates bids/buyouts, and queues retrieved items', () => {
  let now = 1000;
  const ah = new AuctionBazaarModel({ pageSize: 2, maxRetrievedQueue: 2, clock: () => now });

  assert.ok(SWG_AUCTION_PANE_TYPES.includes('vendorSellerSelling'));
  assert.equal(ah.setPane('bogus'), false);
  assert.equal(ah.setSort('invalid'), false);

  ah.upsertListing({ key: 'a1', name: 'DL-44\x07 Pistol', seller: 'Han', sellerKey: 'p_han', category: 'weapon', planet: 'tatooine', pane: 'all', price: 1000, highBid: 1200, buyoutPrice: 5000, expiresAtMs: 10_000 });
  ah.upsertListing({ key: 'a2', name: 'Composite Helmet', seller: 'Leia', sellerKey: 'p_leia', category: 'armor', planet: 'naboo', pane: 'all', price: 8000, instant: true, expiresAtMs: 20_000 });
  ah.upsertListing({ key: 'a3', name: 'E-11 Carbine', seller: 'Luke', sellerKey: 'p_luke', category: 'weapon', planet: 'tatooine', pane: 'all', price: 3000, highBid: 0, expiresAtMs: 5_000 });
  assert.equal(ah.upsertListing({ key: '__proto__', name: 'Bad' }), null);

  // Sort by price asc, paginate 2/page
  ah.setSort('price', 'asc');
  let view = ah.getPageView();
  assert.equal(view.totalItems, 3);
  assert.equal(view.totalPages, 2);
  assert.deepEqual(view.items.map((x) => x.key), ['a1', 'a3']);
  ah.setPage(2);
  view = ah.getPageView();
  assert.deepEqual(view.items.map((x) => x.key), ['a2']);

  // Filter weapon + tatooine resets page to 1
  ah.setFilter({ category: 'weapon', planet: 'tatooine', query: 'dl-44' });
  view = ah.getPageView();
  assert.equal(view.page, 1);
  assert.equal(view.items.length, 1);
  assert.equal(view.items[0].name, 'DL-44 Pistol');

  // Bid validations
  assert.equal(ah.validateBid('a1', 1200, { availableCredits: 10_000 }).code, 'bid_too_low');
  assert.equal(ah.validateBid('a1', 1500, { availableCredits: 10_000, bidderKey: 'p_han' }).code, 'self_bid');
  assert.equal(ah.validateBid('a1', 1500, { proxyAmount: 1400, availableCredits: 10_000 }).code, 'invalid_proxy_bid');
  assert.equal(ah.validateBid('a1', 1500, { proxyAmount: 2000, availableCredits: 1999 }).code, 'insufficient_credits');
  assert.equal(ah.validateBid('a2', 9000, { availableCredits: 20_000 }).code, 'instant_sale_only');
  assert.equal(ah.validateBid('a1', 1500, { proxyAmount: 2000, availableCredits: 5000 }).ok, true);

  // Buyout validations
  assert.equal(ah.validateBuyout('a3', { availableCredits: 50_000 }).code, 'no_buyout');
  assert.equal(ah.validateBuyout('a2', { availableCredits: 7999 }).code, 'insufficient_credits');
  assert.equal(ah.validateBuyout('a2', { availableCredits: 9000, buyerKey: 'p_leia' }).code, 'self_purchase');
  assert.equal(ah.validateBuyout('a2', { availableCredits: 9000 }).ok, true);

  // Expiry check
  now = 15_000;
  assert.equal(ah.validateBid('a1', 2000, { availableCredits: 10_000 }).code, 'expired');

  // Retrieved item queue (bounded + deduped FIFO)
  assert.equal(ah.enqueueRetrieved({ key: 'r1', name: 'Item 1' }), true);
  assert.equal(ah.enqueueRetrieved({ key: 'r1', name: 'Dup' }), false);
  assert.equal(ah.enqueueRetrieved({ key: 'r2', name: 'Item 2' }), true);
  assert.equal(ah.enqueueRetrieved({ key: 'r3', name: 'Item 3' }), true);
  assert.deepEqual(ah.getRetrievedQueue().map((x) => x.key), ['r2', 'r3']);
  assert.equal(ah.dequeueRetrieved().key, 'r2');
});

// ---------------------------------------------------------------------------
// 2. CraftingSessionModel
// ---------------------------------------------------------------------------
test('CraftingSessionModel enforces stage transitions, slot validation, and experimentation budget', () => {
  const craft = new CraftingSessionModel();
  assert.equal(craft.getStage(), 'idle');
  assert.equal(craft.advanceTo('experiment').code, 'invalid_transition');

  const started = craft.startDraft({
    schematicKey: 'sch_cdef',
    schematicName: 'CDEF Pistol',
    experimentBudget: 10,
    slots: [
      { key: 'slot_metal', name: 'Frame', required: true, quantity: 10, allowedTags: ['metal'] },
      { key: 'slot_opt', name: 'Grip', required: false, quantity: 1, allowedTags: ['wood', 'polymer'] },
    ],
  });
  assert.equal(started.ok, true);
  assert.equal(craft.advanceTo('assembly').code, 'missing_ingredients');
  assert.equal(craft.fillSlot('slot_metal', { itemKey: 'res_1', tag: 'wood', quantity: 10 }).code, 'incompatible_ingredient');
  assert.equal(craft.fillSlot('slot_metal', { itemKey: 'res_1', tag: 'metal', quantity: 11 }).code, 'invalid_quantity');
  assert.equal(craft.fillSlot('slot_metal', { itemKey: 'res_1', tag: 'metal', quantity: 10 }).ok, true);

  assert.equal(craft.advanceTo('assembly').ok, true);
  assert.equal(craft.advanceTo('experiment').ok, true);
  assert.equal(craft.fillSlot('slot_opt', { itemKey: 'res_2', tag: 'wood', quantity: 1 }).code, 'wrong_stage');

  craft.registerAttribute('attr_dmg', { label: 'Damage', value: 20, max: 100 });
  assert.equal(craft.allocateExperimentPoints('attr_dmg', 11).code, 'insufficient_points');
  assert.equal(craft.allocateExperimentPoints('attr_dmg', 6).ok, true);
  assert.equal(craft.allocateExperimentPoints('attr_dmg', -7).code, 'negative_allocation');
  assert.equal(craft.allocateExperimentPoints('attr_dmg', -2).ok, true);

  const expSnap = craft.getSnapshot();
  assert.equal(expSnap.experimentSpent, 4);
  assert.equal(expSnap.remainingPoints, 6);
  assert.equal(expSnap.riskPercent, 40);

  assert.equal(craft.advanceTo('customize').ok, true);
  assert.equal(craft.setCustomization('color_primary', 300).code, 'invalid_value');
  assert.equal(craft.setCustomization('color_primary', 12).ok, true);
  assert.equal(craft.advanceTo('summary').ok, true);
  craft.cancel();
  assert.equal(craft.getStage(), 'idle');
});

// ---------------------------------------------------------------------------
// 3. SurveyToolModel
// ---------------------------------------------------------------------------
test('SurveyToolModel clamps range/resolution, normalizes points, computes peak, and bounds history ring buffer', () => {
  let now = 0;
  const survey = new SurveyToolModel({ range: 10, resolution: 2, maxHistory: 2, clock: () => now });
  assert.equal(survey.getRange(), SWG_SURVEY_LIMITS.minRange);
  assert.equal(survey.getResolution(), SWG_SURVEY_LIMITS.minResolution);

  survey.setRange(100);
  survey.setResolution(3);
  now = 100;
  const res1 = survey.recordSurvey({
    resourceKey: 'iron_1',
    resourceName: 'Doonium',
    center: { x: 100, z: 200 },
    points: [
      { x: 100, z: 200, efficiency: 0.05 }, // below thresholdMin 0.1
      { x: 150, z: 250, efficiency: 0.82 }, // peak
      { x: 250, z: 200, efficiency: 1.4 },  // clamped to 1.0 -> new peak
      { x: Number.NaN, z: 0, efficiency: 0.9 }, // ignored
    ],
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.survey.points.length, 3);
  assert.equal(res1.survey.points[0].aboveThreshold, false);
  approx(res1.survey.points[1].nx, 0.5);
  approx(res1.survey.points[1].ny, -0.5);
  approx(res1.survey.peak.efficiency, 1);
  assert.equal(res1.survey.peak.nx, 1);

  now = 200;
  survey.recordSurvey({ resourceKey: 'iron_2', center: { x: 0, z: 0 }, points: [{ x: 0, z: 0, efficiency: 0.4 }] });
  now = 300;
  survey.recordSurvey({ resourceKey: 'iron_3', center: { x: 0, z: 0 }, points: [{ x: 0, z: 0, efficiency: 0.6 }] });
  assert.deepEqual(survey.getHistory().map((h) => h.resourceKey), ['iron_2', 'iron_3']);
  approx(survey.getPeak().efficiency, 0.6);
});

// ---------------------------------------------------------------------------
// 4. QuestJournalModel
// ---------------------------------------------------------------------------
test('QuestJournalModel manages active/completed quests, task timers/caps, and helper tracking', () => {
  let now = 1000;
  const journal = new QuestJournalModel({ clock: () => now });

  const manyTasks = Array.from({ length: 20 }, (_, i) => ({
    key: `t_${i}`,
    title: `Task ${i}`,
    currentCount: 0,
    targetCount: 2,
    expiresAtMs: i === 0 ? 9_000 : null,
  }));
  const q = journal.upsertQuest({ key: 'q_main', title: 'Main Arc', level: 10, tasks: manyTasks });
  assert.equal(q.tasks.length, SWG_QUEST_LIMITS.maxTasksPerQuest); // capped at 16
  assert.equal(q.tasks[0].flashing, true); // 8s remaining <= 10s

  assert.equal(journal.setHelper('q_main', ['t_0', 't_missing']), true);
  assert.equal(journal.getHelperView().tasks.length, 1);

  const upd = journal.updateTaskProgress('q_main', 't_0', 2);
  assert.equal(upd.ok, true);
  assert.equal(upd.task.completed, true);
  assert.equal(upd.task.flashing, false);

  assert.equal(journal.completeQuest('q_main'), true);
  assert.equal(journal.getHelperView(), null); // auto-cleared on completion
  const snap = journal.getSnapshot();
  assert.equal(snap.active.length, 0);
  assert.equal(snap.completed.length, 1);
});

// ---------------------------------------------------------------------------
// 5. MissionBrowserModel
// ---------------------------------------------------------------------------
test('MissionBrowserModel filters by type/difficulty/reward, sorts, and revalidates selection', () => {
  const mb = new MissionBrowserModel();
  mb.setMissions([
    { key: 'm1', type: 'destroy', creator: 'Vader', title: 'Clear Camp', difficulty: 20, payment: 5000, distance: 800 },
    { key: 'm2', type: 'bounty', creator: 'Boba', title: 'Track Mark', difficulty: 50, payment: 25000, distance: 1500 },
    { key: 'm3', type: 'deliver', creator: 'Han', title: 'Drop Parcel', difficulty: 5, payment: 1200, distance: 300 },
    { key: '../bad', type: 'destroy', title: 'Injected' },
  ]);

  assert.equal(mb.select('m2').ok, true);
  assert.equal(mb.getSelected().key, 'm2');

  mb.setFilter({ types: ['destroy', 'deliver'], maxDifficulty: 25, minReward: 1000 });
  assert.equal(mb.getSelected(), null); // cleared because filtered out
  assert.equal(mb.select('m2').code, 'not_visible');

  mb.setSort('distance', 'asc');
  assert.deepEqual(mb.getFiltered().map((m) => m.key), ['m3', 'm1']);
});

// ---------------------------------------------------------------------------
// 6. GuildRosterModel
// ---------------------------------------------------------------------------
test('GuildRosterModel handles ranks, permission bitmasks, filtering, and sorting', () => {
  const guild = new GuildRosterModel({ maxRank: 5 });
  const officerPerms = SWG_GUILD_PERMISSIONS.MAIL | SWG_GUILD_PERMISSIONS.ACCEPT | SWG_GUILD_PERMISSIONS.KICK;

  guild.upsertMember({ key: 'g1', name: 'Zara', rank: 5, permissions: officerPerms, online: true, level: 90 });
  guild.upsertMember({ key: 'g2', name: 'Aria', rank: 1, permissions: SWG_GUILD_PERMISSIONS.MAIL, online: false, level: 30 });
  guild.upsertMember({ key: 'g3', name: 'Marek', rank: 3, permissions: officerPerms, online: true, level: 60 });
  assert.equal(guild.upsertMember({ key: 'constructor', name: 'Bad' }), null);

  assert.equal(guild.hasPermission('g1', SWG_GUILD_PERMISSIONS.KICK), true);
  assert.equal(guild.hasPermission('g2', SWG_GUILD_PERMISSIONS.KICK), false);
  assert.equal(guild.grantPermission('g2', SWG_GUILD_PERMISSIONS.SPONSOR), true);
  assert.equal(guild.hasPermission('g2', SWG_GUILD_PERMISSIONS.SPONSOR), true);
  assert.equal(guild.revokePermission('g1', SWG_GUILD_PERMISSIONS.KICK), true);
  assert.equal(guild.hasPermission('g1', SWG_GUILD_PERMISSIONS.KICK), false);
  assert.equal(guild.setRank('g2', 99), false);
  assert.equal(guild.setRank('g2', 2), true);

  const officers = guild.query({
    onlineOnly: true,
    requiredPermissions: SWG_GUILD_PERMISSIONS.KICK,
    sortBy: 'level',
    sortDir: 'desc',
  });
  assert.deepEqual(officers.map((m) => m.key), ['g3']);
});

// ---------------------------------------------------------------------------
// 7. GroupPartyModel
// ---------------------------------------------------------------------------
test('GroupPartyModel tracks leader promotion, loot rules, ordered slots, max size 8, and invites', () => {
  let now = 1000;
  const group = new GroupPartyModel({ inviteTtlMs: 5000, clock: () => now });

  for (let i = 1; i <= SWG_GROUP_LIMITS.maxSize; i += 1) {
    assert.equal(group.addMember({ key: `p${i}`, name: `Player ${i}` }).ok, true);
  }
  assert.equal(group.addMember({ key: 'p9', name: 'Extra' }).code, 'group_full');
  assert.equal(group.getSnapshot().leaderKey, 'p1');

  assert.equal(group.setLootRule('masterLooter', { masterLooterKey: 'p2' }).ok, true);
  assert.equal(group.getSnapshot().lootCode, SWG_GROUP_LOOT_RULES.masterLooter);

  // Removing leader promotes next slot; removing master looter reassigns to leader
  assert.equal(group.removeMember('p1'), true);
  assert.equal(group.getSnapshot().leaderKey, 'p2');
  assert.equal(group.removeMember('p2'), true);
  assert.equal(group.getSnapshot().leaderKey, 'p3');
  assert.equal(group.getSnapshot().masterLooterKey, 'p3');

  // Reordering slots
  assert.equal(group.moveMember('p8', 0), true);
  assert.equal(group.getSnapshot().members[0].key, 'p8');

  // Invites expire and accept cleanly
  assert.equal(group.sendInvite('p_new', 'Newbie').ok, true);
  now = 7000;
  assert.equal(group.respondInvite('p_new', true).code, 'no_pending_invite');
  assert.equal(group.sendInvite('p_new', 'Newbie').ok, true);
  assert.equal(group.respondInvite('p_new', true).ok, true);
  assert.equal(group.getSnapshot().members.some((m) => m.key === 'p_new'), true);
});

// ---------------------------------------------------------------------------
// 8. PlanetMapModel
// ---------------------------------------------------------------------------
test('PlanetMapModel projects world <-> map coords, filters categories, and finds nearest location', () => {
  const map = new PlanetMapModel({ planet: 'tatooine', mapWidth: SWG_PLANET_MAP_LIMITS.defaultMapWidth });

  // Center round-trip
  const centerUv = map.worldToMap(0, 0);
  approx(centerUv.u, 0.5);
  approx(centerUv.v, 0.5);
  const back = map.mapToWorld(centerUv.u, centerUv.v);
  approx(back.x, 0);
  approx(back.z, 0);

  // Corners: North-West (-8192, +8192) -> (0, 0); South-East (+8192, -8192) -> (1, 1)
  assert.deepEqual(map.worldToMap(-8192, 8192), { u: 0, v: 0 });
  assert.deepEqual(map.worldToMap(8192, -8192), { u: 1, v: 1 });
  assert.equal(map.worldToMap(Number.NaN, 0), null);

  map.upsertLocation({ key: 'mos_eisley', name: 'Mos Eisley', category: 'city', x: 3528, z: -4804 });
  map.upsertLocation({ key: 'bestine', name: 'Bestine', category: 'city', x: -1290, z: -3590 });
  map.upsertLocation({ key: 'wp_camp', name: 'Camp', category: 'waypoint', x: 100, z: 100, active: false });
  map.upsertLocation({ key: 'starport_1', name: 'Starport', category: 'starport', x: 3500, z: -4750 });

  const nearestCity = map.findNearest(3400, -4700, { categories: ['city'] });
  assert.equal(nearestCity.key, 'mos_eisley');
  assert.equal(map.findNearest(100, 100, { categories: ['waypoint'] }), null); // inactive excluded by default
  assert.equal(map.findNearest(100, 100, { categories: ['waypoint'], includeInactive: true }).key, 'wp_camp');

  map.setFilters({ showCities: false, showWaypoints: true });
  assert.deepEqual(map.getVisibleLocations().map((l) => l.key), ['wp_camp', 'starport_1']);
});

test('regression: GroupPartyModel.setLootRule does not mutate lootRule on rejected masterLooterKey', () => {
  const group = new GroupPartyModel();
  group.addMember({ key: 'p1', name: 'Alice' });
  group.addMember({ key: 'p2', name: 'Bob' });
  assert.equal(group.setLootRule('freeForAll').ok, true);
  const bad = group.setLootRule('masterLooter', { masterLooterKey: 'ghost' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'unknown_member');
  assert.equal(group.getSnapshot().lootRule, 'freeForAll');
  assert.equal(group.getSnapshot().masterLooterKey, null);
});

test('regression: null expiresAtMs stays null (does not coerce to 0) and null lastSeenMs stays 0', () => {
  const bazaar = new AuctionBazaarModel({ clock: () => 10_000 });
  bazaar.upsertListing({ key: 'l1', name: 'Blaster', price: 100, expiresAtMs: null });
  assert.equal(bazaar.getPageView({ now: 10_000 }).items[0].timeLeftMs, null);
  assert.equal(bazaar.validateBid('l1', 100, { availableCredits: 500, now: 10_000 }).ok, true);

  const quests = new QuestJournalModel({ clock: () => 10_000 });
  const q = quests.upsertQuest({
    key: 'q1',
    title: 'Patrol',
    tasks: [{ key: 't1', title: 'Walk', targetCount: 1, expiresAtMs: null }],
  }, { now: 10_000 });
  assert.equal(q.tasks[0].expiresAtMs, null);
  assert.equal(q.tasks[0].expired, false);
  assert.equal(q.tasks[0].remainingMs, null);

  const guild = new GuildRosterModel();
  const m = guild.upsertMember({ key: 'm1', name: 'Pilot', lastSeenMs: null });
  assert.equal(m.lastSeenMs, 0);
});
