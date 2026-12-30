import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ChatTabWindowModel,
  CommunitySocialModel,
  DroidCommandModel,
  GcwStatusModel,
  LootLotteryModel,
  PersistentMailModel,
  SWG_DROID_LIMITS,
  SWG_GCW_LIMITS,
  SWG_HARVESTER_LIMITS,
  SWG_LOTTERY_LIMITS,
  SWG_MAIL_LIMITS,
  SWG_TRAVEL_LIMITS,
  SWG_VENDOR_TABS,
  TicketTravelModel,
  VendorHarvesterModel,
} from '../lib/parity/ui-mediators-tier6.js';

function approx(actual, expected, eps = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= eps, `Expected ${actual} ≈ ${expected} (±${eps})`);
}

// ---------------------------------------------------------------------------
// 1. VendorHarvesterModel
// ---------------------------------------------------------------------------
test('VendorHarvesterModel enforces vendor ownership/pricing and harvester preconditions', () => {
  assert.equal(SWG_VENDOR_TABS.length, 6);
  const vh = new VendorHarvesterModel();

  vh.upsertVendorItem({ key: 'v1', name: 'Spice', price: 200, stock: 5 });
  assert.equal(vh.setVendorItemPrice('v1', 300).code, 'not_owner');
  vh.setVendorOwner(true);
  assert.equal(vh.setVendorItemPrice('v1', 0).code, 'invalid_price');
  assert.equal(vh.setVendorItemPrice('v1', 300).ok, true);
  assert.equal(vh.validateVendorPurchase('v1', 6, { availableCredits: 5000 }).code, 'insufficient_stock');
  assert.equal(vh.validateVendorPurchase('v1', 2, { availableCredits: 500 }).code, 'insufficient_credits');
  assert.equal(vh.validateVendorPurchase('v1', 2, { availableCredits: 600 }).totalPrice, 600);

  vh.updateHarvester({ power: 100, maintenance: 50, hopperCurrent: 250, hopperMax: 1000, condition: 80, maxCondition: 100 });
  assert.equal(vh.canActivateHarvester().code, 'no_resource');
  vh.updateHarvester({ resourceKey: 'res_iron' });
  assert.equal(vh.canActivateHarvester({ distance: SWG_HARVESTER_LIMITS.maxRange + 1 }).code, 'out_of_range');
  assert.equal(vh.canActivateHarvester().ok, true);
  assert.equal(vh.canEmptyHopper({ inventoryFreeSlots: 0 }).code, 'inventory_full');
  assert.equal(vh.canEmptyHopper().amount, 250);
  approx(vh.getHarvesterSnapshot().hopperFillRatio, 0.25);
});

// ---------------------------------------------------------------------------
// 2. TicketTravelModel
// ---------------------------------------------------------------------------
test('TicketTravelModel validates routes, interplanetary checks, terminal range, and instant travel', () => {
  const tt = new TicketTravelModel();
  tt.registerPoint({ key: 'eisley', planet: 'tatooine', name: 'Mos Eisley', cost: 250, interplanetary: true });
  tt.registerPoint({ key: 'anchorhead', planet: 'tatooine', name: 'Anchorhead', cost: 100, interplanetary: false });
  tt.registerPoint({ key: 'theed', planet: 'naboo', name: 'Theed', cost: 500, interplanetary: true });

  tt.selectDeparture('anchorhead');
  tt.selectDestination('theed');
  assert.equal(tt.validatePurchase({ availableCredits: 1000 }).code, 'not_interplanetary');

  tt.selectDeparture('eisley');
  assert.equal(tt.validatePurchase({ terminalDistance: SWG_TRAVEL_LIMITS.terminalMaxRange + 1, availableCredits: 1000 }).code, 'out_of_range');
  assert.equal(tt.validatePurchase({ availableCredits: 499 }).code, 'insufficient_credits');
  assert.equal(tt.validatePurchase({ availableCredits: 500, inventoryFreeSlots: 0 }).code, 'inventory_full');
  assert.equal(tt.validatePurchase({ availableCredits: 500 }).ticket.cost, 500);

  assert.equal(tt.checkInstantTravel({ hasTicket: false }).code, 'no_ticket');
  assert.equal(tt.checkInstantTravel({ hasTicket: true, inCombat: true }).code, 'in_combat');
  assert.equal(tt.checkInstantTravel({ hasTicket: true, cooldownReady: false }).code, 'on_cooldown');
  assert.equal(tt.checkInstantTravel({ hasTicket: true }).ok, true);
});

// ---------------------------------------------------------------------------
// 3. CommunitySocialModel
// ---------------------------------------------------------------------------
test('CommunitySocialModel deduplicates friends/ignore case-insensitively and filters LFG', () => {
  const cs = new CommunitySocialModel();
  assert.equal(cs.addFriend('Alice', { online: true, planet: 'naboo' }).ok, true);
  assert.equal(cs.addFriend('alice', { online: false }).ok, true); // deduped case-insensitively
  assert.equal(cs.getFriends().length, 1);
  assert.equal(cs.getFriends()[0].online, false);

  // Ignoring removes from friends and blocks re-adding
  assert.equal(cs.addIgnore('ALICE').ok, true);
  assert.equal(cs.getFriends().length, 0);
  assert.equal(cs.addFriend('alice').code, 'is_ignored');

  cs.upsertLfgProfile({ key: 'u1', name: 'Bob', level: 50, profession: 'bounty', planet: 'tatooine', activities: ['pve', 'heroic'] });
  cs.upsertLfgProfile({ key: 'u2', name: 'Alice', level: 90, profession: 'bounty', planet: 'tatooine', activities: ['pve'] });
  cs.upsertLfgProfile({ key: 'u3', name: 'Cara', level: 30, profession: 'medic', planet: 'tatooine', activities: ['pvp'] });

  const hits = cs.searchLfg({ profession: 'bounty', activity: ['pve', 'heroic'], matchAll: true });
  assert.deepEqual(hits.map((u) => u.key), ['u1']); // Alice excluded (ignored & missing heroic)
});

// ---------------------------------------------------------------------------
// 4. GcwStatusModel
// ---------------------------------------------------------------------------
test('GcwStatusModel computes Rebel vs Imperial control, contest state, and score history', () => {
  let now = 0;
  assert.equal(SWG_GCW_LIMITS.totalRegionButtons, 30);
  const gcw = new GcwStatusModel({ maxHistory: 2, clock: () => now });

  now = 100;
  const r1 = gcw.updateRegion('bestine', { planet: 'tatooine', rebel: 52, imperial: 48 });
  assert.equal(r1.controller, 'rebel');
  assert.equal(r1.contested, true); // within 5%

  now = 200;
  const r2 = gcw.updateRegion('anchorhead', { planet: 'tatooine', rebel: 20, imperial: 80 });
  assert.equal(r2.controller, 'imperial');
  assert.equal(r2.contested, false);

  const summary = gcw.getPlanetSummary('tatooine');
  assert.equal(summary.regionCount, 2);
  assert.equal(summary.contestedCount, 1);
  assert.equal(summary.controller, 'imperial');

  now = 300;
  gcw.updateRegion('bestine', { planet: 'tatooine', rebel: 70, imperial: 30 });
  assert.equal(gcw.getHistory().length, 2); // bounded ring buffer
});

// ---------------------------------------------------------------------------
// 5. ChatTabWindowModel
// ---------------------------------------------------------------------------
test('ChatTabWindowModel manages tabs, subscriptions, scrollback cap, unread counts, and sanitization', () => {
  const chat = new ChatTabWindowModel({ maxScrollback: 2, maxMessageLength: 20 });
  assert.equal(chat.createTab('spatial', { title: 'Spatial', channels: ['spatial'] }).ok, true);
  assert.equal(chat.createTab('guild', { title: 'Guild', channels: ['guild'] }).ok, true);

  assert.equal(chat.postMessage({ channel: 'guild', sender: 'Lead', text: 'Hello\x07\u202E Guildmates here!' }), 1);
  assert.equal(chat.getTabView('guild').unread, 1);
  assert.equal(chat.getTabView('guild').messages[0].text.length, 20);

  chat.postMessage({ channel: 'guild', sender: 'Lead', text: 'Msg 2' });
  chat.postMessage({ channel: 'guild', sender: 'Lead', text: 'Msg 3' });
  assert.equal(chat.getTabView('guild').messages.length, 2); // scrollback capped
  assert.equal(chat.getTabView('guild').messages[0].text, 'Msg 2');

  chat.setActiveTab('guild');
  assert.equal(chat.getTabView('guild').unread, 0);
});

// ---------------------------------------------------------------------------
// 6. PersistentMailModel
// ---------------------------------------------------------------------------
test('PersistentMailModel tracks unread count, body cache, sort/filter, and 4000-char draft validation', () => {
  const mail = new PersistentMailModel();
  mail.upsertHeader({ key: 'm1', sender: 'Zed', subject: 'Hello', timestampMs: 100, read: false });
  mail.upsertHeader({ key: 'm2', sender: 'Amy', subject: 'Sale', timestampMs: 200, read: true });
  assert.equal(mail.getUnreadCount(), 1);
  assert.equal(mail.cacheBody('m1', 'Line 1\x00\r\nLine 2'), true);
  assert.equal(mail.getBody('m1'), 'Line 1\nLine 2');
  assert.deepEqual(mail.list({ unreadOnly: true }).map((m) => m.key), ['m1']);
  assert.deepEqual(mail.list({ sortBy: 'sender', sortDir: 'asc' }).map((m) => m.key), ['m2', 'm1']);

  assert.equal(mail.validateDraft({ recipient: 'bad/name', body: 'hi' }).code, 'invalid_recipient');
  assert.equal(mail.validateDraft({ recipient: 'Bob', body: 'a'.repeat(SWG_MAIL_LIMITS.maxBodyLength + 1) }).code, 'body_too_long');
  assert.equal(mail.validateDraft({ recipient: 'Bob', body: '\x00\x07' }).code, 'empty_body');
  assert.equal(mail.validateDraft({ recipient: 'Bob', subject: 'Hi', body: 'Valid body' }).ok, true);
});

// ---------------------------------------------------------------------------
// 7. DroidCommandModel
// ---------------------------------------------------------------------------
test('DroidCommandModel enforces stored state, target requirements, and command cooldowns', () => {
  let now = 0;
  assert.equal(SWG_DROID_LIMITS.maxTimerMs, 10_000);
  const droid = new DroidCommandModel({ clock: () => now });
  droid.setCommand('attack', { name: 'Attack', cooldownMs: 5000, requiresTarget: true });

  assert.equal(droid.triggerCommand('attack').code, 'droid_stored');
  droid.setStored(false);
  assert.equal(droid.triggerCommand('attack').code, 'no_target');
  droid.setTarget('t_1');
  assert.equal(droid.triggerCommand('attack').ok, true);
  assert.equal(droid.triggerCommand('attack').code, 'on_cooldown');
  now = 5000;
  assert.equal(droid.triggerCommand('attack').ok, true);
});

// ---------------------------------------------------------------------------
// 8. LootLotteryModel
// ---------------------------------------------------------------------------
test('LootLotteryModel manages selections, 30s expiry window, and deterministic winner resolution', () => {
  let now = 1000;
  assert.equal(SWG_LOTTERY_LIMITS.windowDurationMs, 30_000);
  const lottery = new LootLotteryModel({ clock: () => now });
  lottery.openLottery([
    { key: 'loot_1', name: 'Krayt Tissue' },
    { key: 'loot_2', name: 'Credits' },
  ]);

  assert.equal(lottery.toggleSelection('p_b', 'loot_1', true).ok, true);
  assert.equal(lottery.toggleSelection('p_a', 'loot_1', true).ok, true);
  assert.equal(lottery.toggleSelection('../bad', 'loot_1', true).code, 'invalid_player_key');

  const res = lottery.resolve(() => 0.0); // sorted entrants ['p_a', 'p_b'] -> picks 'p_a'
  assert.equal(res.resolved, true);
  assert.equal(res.items[0].winnerKey, 'p_a');
  assert.equal(res.items[1].winnerKey, null);
  assert.equal(lottery.toggleSelection('p_c', 'loot_2', true).code, 'already_resolved');

  lottery.openLottery([{ key: 'loot_3', name: 'Gem' }]);
  now = 32_000;
  assert.equal(lottery.toggleSelection('p_a', 'loot_3', true).code, 'expired');
});

test('regression: non-finite distance/slots never bypass guards and price*qty overflow is rejected', () => {
  const vh = new VendorHarvesterModel();
  vh.updateHarvester({ resourceKey: 'res_1', power: 100, maintenance: 100, hopperCurrent: 10, hopperMax: 100, condition: 50, maxCondition: 100 });
  assert.equal(vh.canActivateHarvester({ distance: Number.NaN }).code, 'out_of_range');
  assert.equal(vh.canActivateHarvester({ distance: Number.POSITIVE_INFINITY }).code, 'out_of_range');
  assert.equal(vh.canActivateHarvester({ distance: -1 }).code, 'out_of_range');
  assert.equal(vh.canEmptyHopper({ distance: Number.NaN }).code, 'out_of_range');
  assert.equal(vh.canEmptyHopper({ distance: Number.POSITIVE_INFINITY }).code, 'out_of_range');
  assert.equal(vh.canEmptyHopper({ distance: 1, inventoryFreeSlots: Number.NaN }).code, 'inventory_full');

  vh.upsertVendorItem({ key: 'big', name: 'Big', price: Number.MAX_SAFE_INTEGER, stock: 5, forSale: true });
  assert.equal(vh.validateVendorPurchase('big', 2, { availableCredits: Number.MAX_VALUE }).code, 'price_overflow');

  const tt = new TicketTravelModel();
  tt.registerPoint({ key: 'a', planet: 'tatooine', cost: 100, interplanetary: true });
  tt.registerPoint({ key: 'b', planet: 'naboo', cost: 100, interplanetary: true });
  tt.selectDeparture('a');
  tt.selectDestination('b');
  assert.equal(tt.validatePurchase({ availableCredits: 1000, terminalDistance: Number.NaN }).code, 'out_of_range');
  assert.equal(tt.validatePurchase({ availableCredits: 1000, terminalDistance: Number.POSITIVE_INFINITY }).code, 'out_of_range');
  assert.equal(tt.validatePurchase({ availableCredits: 1000, terminalDistance: -5 }).code, 'out_of_range');
  assert.equal(tt.validatePurchase({ availableCredits: 1000, terminalDistance: 1, inventoryFreeSlots: Number.NaN }).code, 'inventory_full');
});

test('regression: tier6 maps enforce hard upper bounds', () => {
  const vh = new VendorHarvesterModel();
  for (let i = 0; i < 1000; i += 1) assert.notEqual(vh.upsertVendorItem({ key: `v_${i}`, price: 1, stock: 1 }), null);
  assert.equal(vh.upsertVendorItem({ key: 'v_overflow', price: 1, stock: 1 }), null);

  const tt = new TicketTravelModel();
  for (let i = 0; i < 512; i += 1) assert.notEqual(tt.registerPoint({ key: `p_${i}`, planet: 'tatooine' }), null);
  assert.equal(tt.registerPoint({ key: 'p_overflow', planet: 'tatooine' }), null);

  const cs = new CommunitySocialModel({ maxListSize: 3 });
  for (let i = 0; i < 3; i += 1) assert.notEqual(cs.upsertLfgProfile({ key: `lfg_${i}`, name: `P${i}` }), null);
  assert.equal(cs.upsertLfgProfile({ key: 'lfg_overflow', name: 'PO' }), null);

  const gcw = new GcwStatusModel();
  for (let i = 0; i < 256; i += 1) assert.notEqual(gcw.updateRegion(`r_${i}`), null);
  assert.equal(gcw.updateRegion('r_overflow'), null);
});
