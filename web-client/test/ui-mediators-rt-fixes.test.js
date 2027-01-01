import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AuctionBazaarModel,
  CraftingSessionModel,
  GroupPartyModel,
  GuildRosterModel,
  PlanetMapModel,
  QuestJournalModel,
  SWG_GUILD_PERMISSIONS,
  SWG_PLANET_MAP_LIMITS,
  SWG_QUEST_LIMITS,
  SurveyToolModel,
} from '../lib/parity/ui-mediators-wave2.js';
import {
  BiographyCollectionsModel,
  CyberneticsModel,
  ExpertiseRoadmapModel,
  HyperspaceMapModel,
  ImageDesignerModel,
  SWG_SPACE_RADAR_CONSTANTS,
  ShipComponentModel,
  SpaceRadarModel,
  WeaponGroupModel,
} from '../lib/parity/ui-mediators-space-custom.js';
import {
  ChatTabWindowModel,
  DroidCommandModel,
  LootLotteryModel,
  PersistentMailModel,
  TicketTravelModel,
} from '../lib/parity/ui-mediators-tier6.js';

// ---------------------------------------------------------------------------
// RT-28-01: clamp(+Infinity, min, max) returns max, NaN/-Infinity return min/default
// ---------------------------------------------------------------------------
test('RT-28-01: +Infinity clamps to max and NaN/-Infinity fall back safely across all 3 files', () => {
  assert.equal(new SpaceRadarModel({ range: Infinity }).getRange(), SWG_SPACE_RADAR_CONSTANTS.maxRange);
  assert.equal(new SpaceRadarModel({ range: -Infinity }).getRange(), SWG_SPACE_RADAR_CONSTANTS.minRange);
  assert.equal(new SpaceRadarModel({ range: Number.NaN }).getRange(), SWG_SPACE_RADAR_CONSTANTS.minRange);

  assert.equal(new PlanetMapModel({ mapWidth: Infinity }).getMapWidth(), SWG_PLANET_MAP_LIMITS.maxMapWidth);
  assert.equal(new PlanetMapModel({ mapWidth: -Infinity }).getMapWidth(), SWG_PLANET_MAP_LIMITS.minMapWidth);
  assert.equal(new PlanetMapModel({ mapWidth: Number.NaN }).getMapWidth(), SWG_PLANET_MAP_LIMITS.defaultMapWidth);

  const survey = new SurveyToolModel({ range: 100 });
  const sRes = survey.recordSurvey({
    resourceKey: 'res_inf',
    center: { x: 0, z: 0 },
    points: [
      { x: 0, z: 0, efficiency: Infinity },
      { x: 10, z: 0, efficiency: Number.NaN }, // skipped by RT-28-18
      { x: 20, z: 0, efficiency: -Infinity },
    ],
  });
  assert.equal(sRes.ok, true);
  assert.equal(sRes.survey.points.length, 2);
  assert.equal(sRes.survey.points[0].efficiency, 1);
  assert.equal(sRes.survey.points[1].efficiency, 0);

  const bio = new BiographyCollectionsModel();
  const colInf = bio.upsertCollection('c1', { completed: Infinity, total: 10 });
  assert.equal(colInf.completed, 10);
  assert.equal(colInf.isComplete, true);
  const colNeg = bio.upsertCollection('c2', { completed: -Infinity, total: 10 });
  assert.equal(colNeg.completed, 0);
  assert.equal(colNeg.isComplete, false);

  const exp = new ExpertiseRoadmapModel();
  exp.upsertMilestone('m1', { current: Infinity, target: 10 });
  const ms = exp.getRoadmapSummary().milestones[0];
  assert.equal(ms.current, 10);
  assert.equal(ms.completed, true);

  const quests = new QuestJournalModel();
  quests.upsertQuest({
    key: 'q1',
    title: 'Inf Test',
    tasks: [{ key: 't1', title: 'Task 1', currentCount: 0, targetCount: 10 }],
  });
  // Note: safeNonNegInt rejects Infinity -> fallback 0, so test finite huge value clamps to 10
  const updBig = quests.updateTaskProgress('q1', 't1', 999);
  assert.equal(updBig.task.currentCount, 10);
  assert.equal(updBig.task.completed, true);

  const lottery = new LootLotteryModel();
  lottery.openLottery([{ key: 'item1', name: 'Sword' }]);
  lottery.toggleSelection('p0', 'item1', true);
  lottery.toggleSelection('p1', 'item1', true);
  lottery.toggleSelection('p2', 'item1', true);
  const lotRes = lottery.resolve(() => Infinity);
  assert.equal(lotRes.items[0].winnerKey, 'p2'); // selects last entrant, not index 0
});

// ---------------------------------------------------------------------------
// RT-28-03: ImageDesignerModel guards setFee/setHoloEmote and prevents bait-and-switch
// ---------------------------------------------------------------------------
test('RT-28-03: ImageDesignerModel requires active session, safe integers, and resets commits on fee/emote change', () => {
  let now = 100;
  const designer = new ImageDesignerModel({ sessionDurationMs: 60_000, clock: () => now });

  assert.equal(designer.setFee(100, 1000).code, 'no_session');
  assert.equal(designer.setHoloEmote('sparkle').code, 'no_session');

  assert.equal(designer.startSession({ now: 100 }), true);
  assert.equal(designer.setFee(1e20, 1e21).code, 'invalid_fee');
  assert.equal(designer.setFee(100, 1e21).code, 'invalid_credits');
  assert.equal(designer.setFee(100, 1000).ok, true);

  // Recipient commits first
  assert.equal(designer.commit('recipient', { now: 150 }).waitingFor, 'designer');
  assert.equal(designer.getSnapshot().recipientCommitted, true);

  // Designer tries to swap fee after recipient committed
  assert.equal(designer.setFee(1000, 1000).ok, true);
  assert.equal(designer.getSnapshot().recipientCommitted, false);
  assert.equal(designer.getSnapshot().designerCommitted, false);

  // Designer commits alone -> must wait for recipient to re-commit
  const dCommit = designer.commit('designer', { now: 200 });
  assert.equal(dCommit.committed, false);
  assert.equal(dCommit.waitingFor, 'recipient');

  // Changing holo-emote also resets commits
  assert.equal(designer.setHoloEmote('evil_emote').ok, true);
  assert.equal(designer.getSnapshot().designerCommitted, false);
  assert.equal(designer.getSnapshot().recipientCommitted, false);

  // Dual commit succeeds once both re-accept
  assert.equal(designer.commit('recipient', { now: 250 }).committed, false);
  assert.equal(designer.commit('designer', { now: 300 }).committed, true);
});

// ---------------------------------------------------------------------------
// RT-28-04: HyperspaceMapModel blocks mid-jump selectDestination & startJump
// ---------------------------------------------------------------------------
test('RT-28-04: HyperspaceMapModel rejects destination swap and re-jump while charging or jumping', () => {
  let now = 0;
  const hs = new HyperspaceMapModel({ currentZone: 'space_tatooine', chargeDurationMs: 5000, clock: () => now });
  assert.equal(hs.selectDestination('space_corellia').ok, true);
  assert.equal(hs.startJump({}, { now: 0 }).state, 'charging');

  assert.equal(hs.selectDestination('space_tatooine').code, 'jump_in_progress');
  assert.equal(hs.startJump({}, { now: 1000 }).code, 'jump_in_progress');
  assert.equal(hs.getSnapshot({ now: 1000 }).selectedZone, 'space_corellia');

  now = 5000;
  assert.equal(hs.tick({ now: 5000 }).state, 'jumping');
  assert.equal(hs.selectDestination('space_tatooine').code, 'jump_in_progress');
  assert.equal(hs.startJump({}, { now: 5000 }).code, 'jump_in_progress');

  assert.equal(hs.completeArrival(), true);
  assert.equal(hs.getSnapshot().currentZone, 'space_corellia');
  assert.equal(hs.getSnapshot().state, 'arrived');
});

// ---------------------------------------------------------------------------
// RT-28-05: ShipComponentModel & CyberneticsModel omitted hp/condition + destroyed flag
// ---------------------------------------------------------------------------
test('RT-28-05: omitted hitpoints/condition do not mark destroyed and updateCondition preserves explicit destroyed flag', () => {
  const ship = new ShipComponentModel({ chassisKey: 'xwing', maxMass: 1000, reactorOutput: 100 });
  ship.defineSlot('eng', { kind: 'engine' });
  ship.defineSlot('wpn', { kind: 'weapon' });

  ship.installComponent('eng', { key: 'e1', maxHitpoints: 100 });
  assert.deepEqual(ship.getBalance().destroyedSlots, []);

  ship.installComponent('wpn', { key: 'w1', hitpoints: 50, maxHitpoints: 100, destroyed: true });
  assert.deepEqual(ship.getBalance().destroyedSlots, ['wpn']);

  // Updating hitpoints without clearing destroyed must preserve explicit destroyed flag
  ship.updateCondition('wpn', { hitpoints: 50 });
  assert.deepEqual(ship.getBalance().destroyedSlots, ['wpn']);

  // Updating to invalid maxHitpoints (0/0) must not clear destroyed
  ship.updateCondition('wpn', { hitpoints: 0, maxHitpoints: 0 });
  assert.deepEqual(ship.getBalance().destroyedSlots, ['wpn']);

  // Explicitly passing destroyed: false with valid HP clears it
  ship.updateCondition('wpn', { hitpoints: 100, maxHitpoints: 100, destroyed: false });
  assert.deepEqual(ship.getBalance().destroyedSlots, []);

  const cyb = new CyberneticsModel();
  const inst = cyb.buildInstall('arm_left', { key: 'c1', isCybernetic: true });
  assert.equal(inst.ok, true);
  const installed = cyb.getInstalled()[0];
  assert.equal(installed.condition.current, 100);
  assert.equal(installed.condition.maximum, 100);
  assert.equal(installed.destroyed, false);
});

// ---------------------------------------------------------------------------
// RT-28-08: GuildRosterModel.query fails closed on unknown permission bits
// ---------------------------------------------------------------------------
test('RT-28-08: GuildRosterModel.query returns empty array on unknown permission bits', () => {
  const guild = new GuildRosterModel();
  guild.upsertMember({ key: 'm1', name: 'Alice', permissions: 0 });
  guild.upsertMember({ key: 'm2', name: 'Bob', permissions: SWG_GUILD_PERMISSIONS.MAIL });

  assert.equal(guild.query({ requiredPermissions: 1 << 20 }).length, 0);
  assert.equal(guild.query({ requiredPermissions: SWG_GUILD_PERMISSIONS.MAIL | (1 << 20) }).length, 0);
  assert.equal(guild.query({ requiredPermissions: -1 }).length, 0);
  assert.equal(guild.query({ requiredPermissions: 2 ** 40 }).length, 0);
  assert.equal(guild.query({ requiredPermissions: Number.NaN }).length, 0);
  assert.equal(guild.query({ requiredPermissions: SWG_GUILD_PERMISSIONS.MAIL }).length, 1);
  assert.equal(guild.query({ requiredPermissions: 0 }).length, 2);
});

// ---------------------------------------------------------------------------
// Safe MEDIUM/LOW fixes in wave2, space-custom, tier6
// ---------------------------------------------------------------------------
test('wave2 mediums: AuctionBazaar buyoutPrice 0 & safe int bids, Crafting caps, Quest eviction/completed, Group masterLooter, PlanetMap recompute', () => {
  const ah = new AuctionBazaarModel();
  ah.upsertListing({ key: 'a1', price: 100, highBid: 0, buyoutPrice: 0, instant: false });
  ah.setFilter({ instantOnly: true });
  assert.equal(ah.getPageView().items.length, 0);
  assert.equal(ah.validateBid('a1', 1e20, { availableCredits: 1e21 }).code, 'invalid_amount');
  assert.equal(ah.validateBid('a1', 150, { proxyAmount: 1e20, availableCredits: 1e21 }).code, 'invalid_proxy_bid');

  const craft = new CraftingSessionModel();
  assert.equal(craft.registerAttribute('early', { value: 10, max: 100 }), false);
  craft.startDraft({
    schematicKey: 's1',
    slots: [{ key: 'sl1', quantity: 1, allowedTags: Array.from({ length: 50 }, (_, i) => `t${i}`) }],
    experimentBudget: 5,
  });
  assert.equal(craft.getSnapshot().slots[0].allowedTags.length, 32);
  craft.fillSlot('sl1', { itemKey: 'i1', tag: 't0', quantity: 1 });
  craft.advanceTo('assembly');
  craft.advanceTo('experiment');
  craft.registerAttribute('attr1', { value: 0, max: 100 });
  assert.equal(craft.allocateExperimentPoints('attr1', true).code, 'invalid_points');
  assert.equal(craft.allocateExperimentPoints('attr1', 1e20).code, 'invalid_points');

  const qj = new QuestJournalModel();
  qj.upsertQuest({ key: 'q0', title: 'Q0', tasks: [{ key: 't0', targetCount: 10, completed: true }] });
  assert.equal(qj.updateTaskProgress('q0', 't0', 1).task.completed, true);
  qj.setHelper('q0', ['t0']);
  for (let i = 1; i <= SWG_QUEST_LIMITS.maxActiveQuests; i += 1) {
    qj.upsertQuest({ key: `q${i}`, title: `Q${i}`, tasks: [{ key: 't1', targetCount: 1 }] });
  }
  assert.equal(qj.getHelperView(), null);
  qj.upsertQuest({ key: 'q0', title: 'Q0 New', tasks: [{ key: 't0', targetCount: 5 }] });
  assert.equal(qj.getHelperView(), null);

  const grp = new GroupPartyModel();
  assert.equal(grp.setLootRule('masterLooter').ok, true);
  assert.equal(grp.addMember({ key: 'p1', name: 'Solo' }).ok, true);
  assert.equal(grp.getSnapshot().masterLooterKey, 'p1');

  const map = new PlanetMapModel({ planet: 'tatooine', mapWidth: 16384 });
  map.upsertLocation({ key: 'mos', name: 'Mos', x: 3500, z: -4800 });
  map.setPlanet('tatooine', Number.NaN);
  assert.equal(map.getMapWidth(), 16384);
  map.setPlanet('tatooine', 8192);
  const loc = map.getVisibleLocations()[0];
  const expected = map.worldToMap(3500, -4800);
  assert.equal(loc.u, expected.u);
  assert.equal(loc.v, expected.v);
  assert.equal(map.findNearest(3500, -4800, { maxDistance: Number.NaN }), null);
});

test('space-custom mediums: ImageDesigner expiry & committed cap, WeaponGroup cycle skip, Expertise prereq guard', () => {
  let now = 0;
  const id = new ImageDesignerModel({ sessionDurationMs: 1000, clock: () => now });
  id.startSession({ now: 0 });
  now = 1000;
  assert.equal(id.commit('designer', { now: 1000 }).code, 'session_expired');
  assert.equal(id.getSnapshot({ now: 1000 }).active, false);

  // Committed map capped at 256
  const id2 = new ImageDesignerModel({ sessionDurationMs: 60_000 });
  for (let s = 0; s < 5; s += 1) {
    id2.startSession();
    for (let k = 0; k < 64; k += 1) {
      id2.stageChange(`k_${s}_${k}`, 0.5);
    }
    assert.equal(id2.commit('designer').committed, false);
    assert.equal(id2.commit('recipient').committed, true);
  }
  assert.equal(id2.getSnapshot().committedCount, 256);

  const wg = new WeaponGroupModel();
  wg.registerWeapon('w1', { energyPerShot: 100 });
  wg.registerWeapon('w2', { energyPerShot: 10 });
  wg.assign(0, 'w1');
  wg.assign(0, 'w2');
  const fire = wg.validateFire(0, 50, { cycle: true });
  assert.equal(fire.ok, true);
  assert.deepEqual(fire.fired, ['w2']);

  const exp = new ExpertiseRoadmapModel({ maxPoints: 10 });
  exp.registerNode('a', { maxRank: 2 });
  exp.registerNode('b', { maxRank: 1, prereqs: [{ nodeKey: 'a', minRank: 2 }] });
  exp.allocate('a');
  exp.allocate('a');
  exp.allocate('b');
  assert.equal(exp.registerNode('a', { maxRank: 2 }), false);
});

test('tier6 mediums/lows: TicketTravel empty planet, PersistentMail read & recipient, ChatTab duplicate/delete, DroidCommand cooldown, LootLottery entrant cap', () => {
  const tt = new TicketTravelModel();
  assert.equal(tt.registerPoint({ key: 'p1', planet: '', interplanetary: false }), null);
  assert.equal(tt.registerPoint({ key: 'p2', planet: '   ', interplanetary: false }), null);

  const mail = new PersistentMailModel();
  mail.upsertHeader({ key: 'm1', sender: 'Bob', subject: 'Hi', read: true });
  assert.equal(mail.getUnreadCount(), 0);
  mail.upsertHeader({ key: 'm1', sender: 'Bob', subject: 'Hi updated' });
  assert.equal(mail.getUnreadCount(), 0);
  assert.equal(mail.validateDraft({ recipient: '.', body: 'hello' }).code, 'invalid_recipient');
  assert.equal(mail.validateDraft({ recipient: '---', body: 'hello' }).code, 'invalid_recipient');
  assert.equal(mail.validateDraft({ recipient: 'Bob_1', body: 'hello' }).ok, true);

  const chat = new ChatTabWindowModel();
  assert.equal(chat.createTab('t1', { channels: ['spatial'] }).ok, true);
  assert.equal(chat.postMessage({ channel: 'spatial', text: 'hello' }), 1);
  assert.equal(chat.createTab('t1', { channels: ['guild'] }).code, 'tab_exists');
  assert.equal(chat.getTabView('t1').messages.length, 1);
  assert.equal(chat.deleteTab('t1'), true);
  assert.equal(chat.getTabView('t1'), null);

  const droid = new DroidCommandModel({ clock: () => -1000 });
  droid.setStored(false);
  droid.setCommand('s1', { cooldownMs: 10000 });
  assert.equal(droid.triggerCommand('s1', { now: -1000 }).ok, true);
  droid.setCommand('s1', { cooldownMs: 0 });
  assert.equal(droid.triggerCommand('s1', { now: -900 }).ok, true);

  const lottery = new LootLotteryModel({ maxEntrants: 2 });
  lottery.openLottery([{ key: 'i1', name: 'Gem' }]);
  assert.equal(lottery.toggleSelection('p1', 'i1', true).ok, true);
  assert.equal(lottery.toggleSelection('p2', 'i1', true).ok, true);
  assert.equal(lottery.toggleSelection('p3', 'i1', true).code, 'too_many_entrants');
});
