import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SessionLifecycleModel,
  encodeLoginClientToken,
  encodeSetSessionKey,
  encodeLoginIncorrectClientId,
} from '../lib/parity/login-session-messages.js';
import {
  encodeSelectCharacter,
  parseLoginCentralMessage,
} from '../lib/parity/login-central-messages.js';
import { CharacterStateStore } from '../lib/parity/character-messages.js';
import { ParityEntityStore } from '../lib/parity/world-entity-store.js';
import { ObjectDeltaAccumulator } from '../lib/parity/object-baselines.js';
import {
  EnvironmentClock,
  ExclusionIndex,
  WorldSpatialIndex,
} from '../lib/parity/world-tier0.js';
import {
  quantizeUpdateTransform,
  dequantizeUpdateTransform,
  compareSequenceUint32,
  evaluateRangeBand,
} from '../lib/parity/ground-kinematics.js';
import {
  computeHamPoolState,
  checkPostureTransition,
  classifyConLevel,
  POSTURES,
} from '../lib/parity/combat-state-rules.js';
import {
  CommandQueueModel,
  CombatSpamLog,
  ContainerViewModel,
  ConsentPermissionModel,
  NpcConversationModel,
  ClonedRespawnFlowModel,
  COMMAND_ERROR_CODE,
} from '../lib/parity/gameplay-workflows.js';
import {
  BuffDisplayModel,
  CombatTargetModel,
  GroundRadarModel,
  HudCooldownTracker,
  InventoryActionBuilder,
  ToolbarSlotModel,
} from '../lib/parity/ui-mediators.js';
import {
  AuctionBazaarModel,
  CraftingSessionModel,
  GroupPartyModel,
  GuildRosterModel,
  MissionBrowserModel,
  PlanetMapModel,
  QuestJournalModel,
  SurveyToolModel,
  SWG_CRAFTING_STAGES,
  SWG_GROUP_LOOT_RULES,
} from '../lib/parity/ui-mediators-wave2.js';
import {
  TradeSession,
  encodeAddItemMessage,
  encodeGiveMoneyMessage,
  encodeAcceptTransactionMessage,
  encodeVerifyTradeMessage,
  parseTradeMessage,
} from '../lib/parity/trade-messages.js';
import { BazaarSurveyModel } from '../lib/parity/economy-messages.js';
import { GalaxyMapTravelModel } from '../lib/parity/galaxy-messages.js';
import { SupportTicketModel } from '../lib/parity/group-quest-messages.js';
import { ChatRoomStateModel } from '../lib/parity/chat-room-messages.js';
import { ChatVoiceStateModel } from '../lib/parity/chat-voice-messages.js';
import {
  SpaceFlightTracker,
  encodeShipUpdateTransformMessage,
  parseSpaceMessage,
  isNewerSyncStamp,
} from '../lib/parity/space-messages.js';
import {
  integrateShipTransform,
  predictTargetLeadPoint,
  normalizeQuaternion,
} from '../lib/parity/space-flight-math.js';
import {
  ShipComponentModel,
  SpaceRadarModel,
  WeaponGroupModel,
  HyperspaceMapModel,
} from '../lib/parity/ui-mediators-space-custom.js';
import {
  ChatTabWindowModel,
  CommunitySocialModel,
  DroidCommandModel,
  GcwStatusModel,
  LootLotteryModel,
  PersistentMailModel,
  TicketTravelModel,
  VendorHarvesterModel,
} from '../lib/parity/ui-mediators-tier6.js';
import {
  SuiPageRegistry,
  SUI_COMMAND_TYPES,
  isWithinRange,
} from '../lib/parity/sui-page-model.js';
import {
  ExamineAttributeModel,
  SlotArrangementValidator,
  WaypointManagerModel,
} from '../lib/parity/radial-examine-models.js';
import {
  parseParityMessage,
  getParityCoverageSummary,
} from '../lib/parity/index.js';
import { LoginError } from '../lib/login.js';

function mulberry32(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assertPrototypeClean(label) {
  const probe = {};
  assert.equal(probe.polluted, undefined, `${label}: Object.prototype.polluted`);
  assert.equal(Object.hasOwn(Object.prototype, 'pwned'), false, `${label}: Object.prototype.pwned`);
  assert.equal({}.toString, Object.prototype.toString, `${label}: toString intact`);
  assert.equal({}.valueOf, Object.prototype.valueOf, `${label}: valueOf intact`);
}

function assertAllNumbersFinite(value, label, seen = new WeakSet()) {
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value), `${label} leaked non-finite number: ${value}`);
    return;
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertAllNumbersFinite(value[i], `${label}[${i}]`, seen);
    }
    return;
  }
  if (value instanceof Map) {
    for (const [k, v] of value.entries()) {
      assertAllNumbersFinite(v, `${label}<${String(k)}>`, seen);
    }
    return;
  }
  if (value instanceof Set) {
    for (const item of value.values()) {
      assertAllNumbersFinite(item, `${label}{}`, seen);
    }
    return;
  }
  if (!ArrayBuffer.isView(value)) {
    for (const key of Object.keys(value)) {
      assertAllNumbersFinite(value[key], `${label}.${key}`, seen);
    }
  }
}

const POISON_NUMBERS = [
  NaN,
  Infinity,
  -Infinity,
  -0,
  0,
  -1,
  1,
  1e308,
  -1e308,
  Number.MAX_SAFE_INTEGER,
  Number.MIN_SAFE_INTEGER,
  0x7fffffff,
  -0x80000000,
  0x80000000,
  0xffffffff,
];

const POISON_KEYS = [
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  '',
  'bad\x00key',
];

test('full cross-module E2E workflow: login -> char select -> zone -> combat -> group -> trade -> bazaar -> crafting -> space -> reconnect', () => {
  const coverage = getParityCoverageSummary();
  assert.ok(coverage.wireMessages > 100);
  assert.ok(coverage.controllerCodecs > 100);

  // 1. Login & Session
  const session = new SessionLifecycleModel({ maxHistory: 32 });
  assert.equal(session.apply('LoginConnectionOpened').phase, 'login_open');
  const tokenPkt = encodeLoginClientToken({
    token: new Uint8Array([0x10, 0x20, 0x30, 0x40]),
    stationId: 1001,
    username: 'pilot.user',
  });
  assert.equal(parseParityMessage(tokenPkt)?.type, 'LoginClientToken');
  session.applyPacket(tokenPkt);
  session.applyPacket(encodeSetSessionKey('sess-key-alpha'));
  session.apply('LoginConnectionClosed');
  assert.equal(session.getSnapshot().phase, 'login_authenticated');
  session.apply('ConnectionServerConnectionOpened');
  const consumed = session.consumeToken();
  assert.equal(consumed?.byteLength, 4);
  assert.equal(session.consumeToken(), null);
  session.markGameConnected();
  assert.equal(session.getSnapshot().phase, 'game_active');

  // Replayed login/connection events while game is active must not regress phase.
  session.apply('LoginConnectionOpened');
  session.applyPacket(tokenPkt);
  session.apply('ConnectionServerConnectionOpened');
  assert.equal(session.getSnapshot().phase, 'game_active');
  assert.equal(session.getSnapshot().gameConnected, true);

  // 2. Character select & state store
  const selectPkt = encodeSelectCharacter({ id: '100001' });
  assert.equal(parseLoginCentralMessage(selectPkt)?.id, '100001');

  const charStore = new CharacterStateStore();
  // Out-of-order resloc before main sheet.
  charStore.apply({
    type: 'CharacterSheetResponseResLoc',
    residenceLoc: 'tatooine 120 12 -340',
    citizensOf: 'Mos Eisley',
    parsedResidence: null,
  });
  charStore.apply({
    type: 'CharacterSheetResponseMessage',
    bornDate: 1700000000,
    played: 3600,
    bindLoc: { x: 10, y: 0, z: 20 },
    bindPlanet: 'tatooine',
    bankLoc: { x: 15, y: 0, z: 25 },
    bankPlanet: 'tatooine',
    residenceLoc: { x: 120, y: 12, z: -340 },
    residencePlanet: 'tatooine',
    citizensOf: 'Mos Eisley',
    spouseName: '',
    lotsUsed: 2,
  });
  charStore.apply({
    type: 'PlayerMoneyResponse',
    cash: 50000,
    bank: 125000,
  });
  charStore.apply({
    type: 'CollectionServerFirstListResponse',
    version: 'v1',
    entries: [
      null,
      { claimTime: 10, collectionName: 'col_a', claimantId: '100001', claimantName: 'Pilot' },
    ],
  });
  assert.equal(charStore.getServerFirst('col_a')?.claimantName, 'Pilot');
  assert.equal(charStore.snapshot().collections.entries.length, 1);

  // 3. Zone load & world stores
  const store = new ParityEntityStore({ maxEntities: 512, maxDepth: 8 });
  const envClock = new EnvironmentClock();
  const spatial = new WorldSpatialIndex();
  const exclusions = new ExclusionIndex();
  const oda = new ObjectDeltaAccumulator();
  const containers = new ContainerViewModel({ maxDepth: 4 });
  const sui = new SuiPageRegistry({ pageTtlMs: 30_000 });
  const waypoints = new WaypointManagerModel();
  const examine = new ExamineAttributeModel();
  const slots = new SlotArrangementValidator();

  const pSpawn = store.spawn({ id: '100001', template: 'player', position: { x: 0, y: 0, z: 0 }, yaw: 0, at: 1 });
  const invSpawn = store.spawn({ id: '200001', template: 'inventory', parent: '100001', at: 1 });
  const bagSpawn = store.spawn({ id: '200002', template: 'backpack', parent: '200001', at: 1 });
  const itemSpawn = store.spawn({ id: '300001', template: 'carbine', parent: '200002', at: 1 });
  const npcSpawn = store.spawn({ id: '400001', template: 'stormtrooper', position: { x: 18, y: 0, z: 0 }, yaw: Math.PI, at: 1 });
  assert.ok(pSpawn.ok && invSpawn.ok && bagSpawn.ok && itemSpawn.ok && npcSpawn.ok);

  envClock.applyServerTime({ timeSeconds: 1234.5 });
  spatial.addNode({ id: '100001', x: 0, z: 0, type: 'player' });
  spatial.addNode({ id: '400001', x: 18, z: 0, type: 'npc' });
  exclusions.add({ kind: 'exclude', type: 'circle', x: 100, z: 100, radius: 10, featherDistance: 1 });
  assert.equal(containers.open({ containerId: '200001', sequence: 1, capacity: 100 }).ok, true);
  assert.equal(containers.open({ containerId: '200002', parentId: '200001', sequence: 1, capacity: 50 }).ok, true);
  assert.equal(containers.setItem({ containerId: '200002', itemId: '300001', volume: 5, lifetime: itemSpawn.life }).ok, true);

  // Soft-destroyed parent must reject new live children.
  store.spawn({ id: '900001', template: 'crate', position: { x: 2, y: 0, z: 2 } });
  store.destroy('900001', { soft: true });
  assert.equal(store.spawn({ id: '900002', template: 'item', parent: '900001' }).ok, false);
  assert.equal(store.setParent('300001', '900001').ok, false);

  // Movement quantization wrap-aware sequence.
  const q1 = quantizeUpdateTransform({ position: { x: 1, y: 0, z: 2 }, yaw: 0.5 });
  const dq1 = dequantizeUpdateTransform(q1);
  assertAllNumbersFinite(dq1, 'dequantizeUpdateTransform');
  assert.equal(compareSequenceUint32(0xffffffff, 0x00000001) > 0, true);
  assert.equal(store.applyMotion('100001', { sequence: 0xffffffff, position: { x: 1, y: 0, z: 0 }, at: 2 }).ok, true);
  assert.equal(store.applyMotion('100001', { sequence: 0x00000001, position: { x: 2, y: 0, z: 0 }, at: 3 }).ok, true);
  assert.equal(store.applyMotion('100001', { sequence: 0xfffffffe, position: { x: 9, y: 0, z: 0 }, at: 4 }).ok, false);

  // 4. Combat & workflows
  const cmdQueue = new CommandQueueModel();
  const combatLog = new CombatSpamLog({ playerId: '100001' });
  const cooldowns = new HudCooldownTracker();
  const buffs = new BuffDisplayModel();
  const radar = new GroundRadarModel();
  const targetModel = new CombatTargetModel();
  const toolbar = new ToolbarSlotModel();
  const respawn = new ClonedRespawnFlowModel();
  const npcConv = new NpcConversationModel();
  const consent = new ConsentPermissionModel();
  const invBuilder = new InventoryActionBuilder();

  targetModel.setLookAtTarget('400001');
  targetModel.promoteLookAtToIntended();
  const band = evaluateRangeBand({ from: { x: 2, y: 0, z: 0 }, to: { x: 18, y: 0, z: 0 }, maxRange: 35 });
  assert.equal(band.inRange, true);
  assert.equal(classifyConLevel(80, 75) !== null, true);
  assert.equal(checkPostureTransition(POSTURES.Upright, POSTURES.Crouched).allowed, true);
  const ham = computeHamPoolState({ current: 2500, max: 3000, wounds: 100, encumbrance: 50 });
  assertAllNumbersFinite(ham, 'ham');

  const qCmd = cmdQueue.enqueue({ commandName: 'attack', commandHash: 101, targetId: '400001', cooldownGroup: 7, now: 10 });
  assert.equal(qCmd.ok, true);
  cmdQueue.applyCommandTimer({
    sequenceId: qCmd.sequenceId,
    cooldownGroup: 7,
    times: { execute: { current: 2, max: 2 }, cooldown: { current: 5, max: 5 } },
    now: 10,
  });
  cooldowns.start('attack', 5000, { now: 10_000 });
  buffs.upsert({ crc: 0x1234, durationMs: 30_000 }, { now: 10_000 });
  toolbar.setSlot(0, 0, { kind: 'command', id: 'attack', label: 'Attack' });
  invBuilder.updateSnapshot({ items: [{ id: '300001', containerId: '200002', slot: 'inventory' }] });
  assert.equal(radar.projectEntity({ x: 2, z: 0, yaw: 0 }, { id: '400001', x: 18, z: 0 }) !== null, true);

  // Out-of-order combat spam timestamp must age out correctly.
  combatLog.recordCombatSpam({ attacker: '100001', defender: '400001', success: true, finalDamage: 120 }, 20);
  combatLog.recordCombatSpam({ attacker: '100001', defender: '400001', success: true, finalDamage: 5000 }, 5);
  assert.equal(combatLog.getDps(25).activeWindowDone, 120);

  // Remove with status NaN must not reset timers.
  assert.equal(cmdQueue.remove({ sequenceId: qCmd.sequenceId, status: NaN, now: 11 }).removed, false);
  assert.equal(cmdQueue.snapshot(11).primaryExecuting, true);
  assert.equal(cmdQueue.remove({ sequenceId: qCmd.sequenceId, status: COMMAND_ERROR_CODE.CEC_Success, now: 12 }).removed, true);

  // NPC conversation rejects mismatched life on npcStop.
  assert.equal(npcConv.beginOpen({ targetId: '400001', targetLife: npcSpawn.life, range: 2, now: 1 }).ok, true);
  assert.equal(npcConv.receive({ type: 'npcStart', id: '400001', life: npcSpawn.life, range: 2 }, 2).ok, true);
  assert.equal(npcConv.receive({ type: 'npcStop', id: '400001', life: npcSpawn.life + 99, final: 'Stale' }, 3).ok, false);
  assert.equal(npcConv.snapshot().state, 'waiting');

  // Death + clone SUI flow ignores late out-of-order incap updates.
  respawn.updateIncap({ isIncapacitated: true, counter: 10, deltaSec: 1, now: 10 });
  assert.equal(respawn.enterDead({ now: 11 }).ok, true);
  respawn.updateIncap({ isIncapacitated: true, counter: 5, deltaSec: 0, now: 12 });
  assert.equal(respawn.snapshot().state, 'dead');
  const cloneSui = respawn.presentCloneSui({ pageId: 77, options: ['Mos Eisley'], hasInsuranceOption: false, now: 13 });
  assert.equal(cloneSui.ok, true);
  assert.equal(respawn.selectCloneOption({ token: cloneSui.token, index: 0, now: 14 }).ok, true);
  assert.equal(respawn.acknowledgeRespawn({ now: 15 }).ok, true);
  assert.equal(respawn.snapshot().state, 'alive');

  // 5. Group / Social / Chat / Mail / Galaxy
  const group = new GroupPartyModel();
  const guild = new GuildRosterModel();
  const quests = new QuestJournalModel();
  const missions = new MissionBrowserModel();
  const planetMap = new PlanetMapModel();
  const galaxy = new GalaxyMapTravelModel();
  const tickets = new SupportTicketModel();
  const chatRooms = new ChatRoomStateModel();
  const chatVoice = new ChatVoiceStateModel();
  const chatTabs = new ChatTabWindowModel();
  const social = new CommunitySocialModel();
  const gcw = new GcwStatusModel();
  const mail = new PersistentMailModel();
  const travel = new TicketTravelModel();
  const droid = new DroidCommandModel();
  const lottery = new LootLotteryModel();

  group.addMember({ id: '100001', name: 'Pilot', level: 80, health: 3000, maxHealth: 3000 });
  group.addMember({ id: '100002', name: 'Wingman', level: 78, health: 2800, maxHealth: 2800 });
  group.setLootRule(SWG_GROUP_LOOT_RULES.MASTER_LOOTER);
  guild.upsertMember({ id: '100001', name: 'Pilot', rank: 'Officer' });
  social.addFriend('Wingman');
  social.addIgnore('Spammer');
  assert.equal(social.isIgnored('Spammer'), true);
  chatTabs.createTab('combat', { title: 'Combat', channels: ['combat'] });
  chatTabs.postMessage({ channel: 'combat', sender: 'System', text: 'Combat started' });
  consent.loadPermissionList({ listName: 'house', currentMembers: ['Pilot'], nearbyPeople: ['Wingman'] });
  planetMap.setPlanet('tatooine');
  planetMap.upsertLocation({ id: 'mos', name: 'Mos Eisley', x: 3500, z: -4800, category: 'city' });
  waypoints.add({ id: 'wp1', name: 'Base', planet: 'tatooine', x: 100, y: 0, z: 200 });
  examine.update({ objectId: '300001', attributes: [['damage', '150-300']] });
  slots.assign({ itemId: '300001', arrangement: ['hold_r'] });
  assert.equal(gcw.getHistory().length >= 0, true);
  assert.equal(galaxy.getMapLocations('tatooine').length, 0);
  assert.equal(quests.getSnapshot().active.length, 0);
  assert.equal(missions.getFiltered().length, 0);
  assert.equal(tickets.snapshot().ticketCount, 0);
  assert.equal(chatRooms.listRooms().length, 0);
  assert.equal(chatVoice.snapshot().friends.length, 0);
  assert.equal(mail.getUnreadCount(), 0);
  assert.equal(travel.checkInstantTravel({ hasTicket: false, inCombat: false, cooldownReady: true }).ok, false);
  droid.setStored(false);
  assert.equal(typeof droid.getSnapshot(), 'object');
  assert.equal(typeof lottery, 'object');

  // 6. Trade
  const trade = new TradeSession({ selfId: '100001' });
  trade.applyServerMessage({ type: 'BeginTradeMessage', playerId: '100002' });
  const addPkt = trade.addSelfItem('300001');
  assert.equal(parseTradeMessage(addPkt)?.itemId, '300001');
  // Cross-side duplicate item ID must be rejected.
  assert.throws(
    () => trade.applyServerMessage(encodeAddItemMessage('300001')),
    (err) => err instanceof LoginError && err.code === 'invalid',
  );
  trade.applyServerMessage(encodeAddItemMessage('300002'));
  const moneyPkt = trade.setSelfMoney(500);
  assert.equal(parseTradeMessage(moneyPkt)?.amount, 500);
  trade.applyServerMessage(encodeGiveMoneyMessage(250));
  trade.accept();
  trade.applyServerMessage(encodeAcceptTransactionMessage());
  trade.applyServerMessage({ type: 'BeginVerificationMessage' });
  trade.verify();
  trade.applyServerMessage(encodeVerifyTradeMessage());
  trade.applyServerMessage({ type: 'TradeCompleteMessage' });
  assert.equal(trade.state, 'completed');

  // 7. Bazaar & Crafting
  const bazaarModel = new BazaarSurveyModel();
  const auctionUi = new AuctionBazaarModel();
  const crafting = new CraftingSessionModel();
  const surveyUi = new SurveyToolModel();
  const vendorUi = new VendorHarvesterModel();

  bazaarModel.apply({
    type: 'CommoditiesItemTypeListResponse',
    version: 'v1',
    itemTypes: [{ got: 1, entries: [null, { key: 1, itemType: 2, nameId: { table: 't', index: 0, name: 'rifle' } }] }],
  });
  assert.equal(bazaarModel.getItemTypes(1).length, 1);
  bazaarModel.apply({
    type: 'AuctionQueryHeadersResponseMessage',
    requestId: 1,
    typeFlag: 0,
    auctionData: [],
    queryOffset: 0,
    hasMorePages: true,
  });
  assert.equal(bazaarModel.getNextPageOffset('all'), null);
  auctionUi.setPage(1);
  crafting.startDraft({ schematicKey: 'd1', schematicName: 'E-11', slots: [{ key: 'barrel', required: true }], experimentBudget: 4 });
  assert.equal(crafting.getStage(), 'draft');
  assert.ok(SWG_CRAFTING_STAGES.includes('draft'));
  surveyUi.setRange(64);
  assert.equal(typeof vendorUi.getHarvesterSnapshot(), 'object');

  // 8. Space Flight
  const spaceTracker = new SpaceFlightTracker({ maxLightningEvents: 8 });
  const shipComps = new ShipComponentModel();
  const spaceRadar = new SpaceRadarModel();
  const weapons = new WeaponGroupModel();
  const hyperspace = new HyperspaceMapModel({ currentZone: 'space_tatooine', chargeDurationMs: 100 });

  const shipPkt = encodeShipUpdateTransformMessage({
    shipId: 42,
    transform: { rotation: normalizeQuaternion({ w: 1, x: 0, y: 0, z: 0 }), position: { x: 100, y: 50, z: -200 } },
    velocity: { x: 10, y: 0, z: 20 },
    yawRate: 0.1,
    pitchRate: 0,
    rollRate: 0,
    syncStampLong: 0xffffffff,
  });
  assert.equal(parseSpaceMessage(shipPkt)?.shipId, 42);
  assert.equal(spaceTracker.applyPacket(shipPkt), true);
  assert.equal(isNewerSyncStamp(0xffffffff, 0x00000002), true);

  // Numeric IDs match string getters consistently.
  spaceTracker.apply({ type: 'DestroyShipMessage', shipId: 555, severity: 0.8 });
  assert.equal(spaceTracker.isShipDestroyed(555), true);
  assert.equal(spaceTracker.isShipDestroyed('555'), true);
  spaceTracker.apply({ type: 'DestroyShipComponentMessage', shipId: 555, chassisSlot: 3, severity: 1 });
  assert.equal(spaceTracker.isComponentDestroyed(555, 3), true);
  spaceTracker.apply({ type: 'HyperspaceMessage', ownerId: 777 });
  assert.equal(spaceTracker.isInHyperspace(777), true);
  assert.equal(spaceTracker.clearHyperspace(777), true);
  assert.equal(spaceTracker.isInHyperspace('777'), false);
  spaceTracker.apply({
    type: 'ShipUpdateTransformCollisionMessage',
    networkId: 888,
    transform: { rotation: { w: 1, x: 0, y: 0, z: 0 }, position: { x: 1, y: 2, z: 3 } },
    velocity: { x: 0, y: 0, z: 0 },
    syncStampLong: 10,
  });
  assert.equal(spaceTracker.getCollisionTransform(888)?.networkId, '888');

  // NaN syncStampLong must be rejected.
  assert.equal(
    spaceTracker.apply({
      type: 'ShipUpdateTransformMessage',
      shipId: 42,
      transform: { rotation: { w: 1, x: 0, y: 0, z: 0 }, position: { x: NaN, y: 0, z: 0 } },
      velocity: { x: 0, y: 0, z: 0 },
      yawRate: 0, pitchRate: 0, rollRate: 0,
      syncStampLong: NaN,
    }),
    false,
  );
  assertAllNumbersFinite(spaceTracker.getShipTransform(42), 'shipTransform42');

  // Resolved missile metadata preserved on duplicate terminal & ignores late non-terminal.
  spaceTracker.apply({
    type: 'CreateMissileMessage',
    missileId: 99,
    source: '100001',
    target: '400001',
    sourceLocation: { x: 0, y: 0, z: 0 },
    targetLocation: { x: 10, y: 0, z: 0 },
    impactTime: 500,
    missileTypeId: 1,
    weaponId: 2,
    targetComponent: 3,
  });
  spaceTracker.apply({ type: 'UpdateMissileMessage', missileId: 99, shipId: '400001', countermeasureType: 0, updateType: 1, updateTypeName: 'hit' });
  spaceTracker.apply({ type: 'UpdateMissileMessage', missileId: 99, shipId: '400001', countermeasureType: 0, updateType: 0, updateTypeName: 'miss' });
  assert.equal(spaceTracker.getResolvedMissile(99)?.source, '100001');
  assert.equal(spaceTracker.apply({ type: 'UpdateMissileMessage', missileId: 99, shipId: '400001', countermeasureType: 0, updateType: 3, updateTypeName: 'countermeasureFailed' }), false);
  assert.equal(spaceTracker.getActiveMissiles().some((m) => m.missileId === 99), false);

  const integrated = integrateShipTransform(
    { rotation: { w: 1, x: 0, y: 0, z: 0 }, position: { x: 0, y: 0, z: 0 } },
    { x: 10, y: 0, z: 0 },
    0, 0, 0, 0.5,
  );
  assertAllNumbersFinite(integrated, 'integrateShipTransform');
  const lead = predictTargetLeadPoint({ x: 0, y: 0, z: 0 }, { x: 50, y: 0, z: 0 }, { x: 0, y: 0, z: 5 }, 100);
  assertAllNumbersFinite(lead, 'predictTargetLeadPoint');
  assert.equal(shipComps.getBalance().totalMass, 0);
  assert.equal(typeof spaceRadar.getRange(), 'number');
  assert.equal(weapons.getGroup(0).length, 0);
  hyperspace.registerPoint('space_naboo', 'station', { x: 0, y: 0, z: 0 });
  assert.equal(hyperspace.selectDestination('space_naboo', 'station').ok, true);

  // 9. SUI NaN update must not clobber valid location.
  sui.apply({
    type: 'SuiCreatePageMessage',
    pageData: {
      pageId: 10,
      pageName: 'terminal',
      associatedObjectId: '0',
      associatedLocation: { x: 10, y: 20, z: 30 },
      maxRangeFromObject: 32,
      commands: [{ type: SUI_COMMAND_TYPES.SCT_setProperty, parametersNarrow: ['bg.caption.lblTitle', 'Text'], parametersWide: ['Ok'] }],
    },
  }, { nowMs: 100 });
  sui.apply({
    type: 'SuiUpdatePageMessage',
    pageData: {
      pageId: 10,
      associatedLocation: { x: NaN, y: NaN, z: NaN },
      commands: [],
    },
  }, { nowMs: 200 });
  assert.deepEqual(sui.getPage(10).snapshot().associatedLocation, { x: 10, y: 20, z: 30 });
  assert.equal(isWithinRange({ x: 10, y: 20, z: 30 }, sui.getPage(10)), true);

  // 10. Disconnect & Reconnect lifecycle
  session.apply('GameConnectionClosed');
  assert.equal(session.getSnapshot().phase, 'connection_open');
  session.apply('ConnectionServerConnectionClosed');
  assert.equal(session.getSnapshot().phase, 'closed');
  session.apply('LoginConnectionOpened');
  session.applyPacket(encodeLoginIncorrectClientId({ serverId: 's1', serverApplicationVersion: 'v2' }));
  assert.equal(session.getSnapshot().phase, 'login_rejected');
  session.apply('LoginConnectionOpened');
  session.applyPacket(tokenPkt);
  session.apply('ConnectionServerConnectionOpened');
  session.markGameConnected();
  assert.equal(session.getSnapshot().phase, 'game_active');

  // Clear zone state on reconnect; opaque entity lifetime must never reset.
  const lifeBefore = store.lastLife;
  store.clear();
  const reSpawn = store.spawn({ id: '100001', template: 'player', position: { x: 0, y: 0, z: 0 } });
  assert.ok(reSpawn.life > lifeBefore);
  assert.equal(oda.listObjectIds().length, 0);

  assertPrototypeClean('e2e-workflow');
});

test('ContainerViewModel blocks NaN sequence bypass and subtree maxDepth escape on reparent', () => {
  const cvm = new ContainerViewModel({ maxDepth: 2 });
  assert.equal(cvm.open({ containerId: '1', sequence: 10, capacity: 100 }).ok, true);
  assert.equal(cvm.open({ containerId: '2', parentId: '1', sequence: 10, capacity: 100 }).ok, true);
  assert.equal(cvm.open({ containerId: '3', parentId: '2', sequence: 10, capacity: 100 }).ok, true);

  const nanSeq = cvm.open({ containerId: '1', sequence: NaN, capacity: 999 });
  assert.equal(nanSeq.ok, false);
  assert.equal(nanSeq.reason, 'invalidSequence');
  assert.equal(cvm.snapshot().find((c) => c.id === '1').capacity, 100);

  assert.equal(cvm.open({ containerId: '10', sequence: 1, capacity: 100 }).ok, true);
  assert.equal(cvm.open({ containerId: '11', parentId: '10', sequence: 1, capacity: 100 }).ok, true);
  const deep = cvm.open({ containerId: '1', parentId: '11', sequence: 20, capacity: 100 });
  assert.equal(deep.ok, false);
  assert.equal(deep.reason, 'maxDepthExceeded');
  assert.ok(cvm.getAncestors('3').length <= 2);
});

test('deterministic Mulberry32 adversarial state-machine fuzzing keeps invariants clean and repeatable', () => {
  const runSeed = (seed) => {
    const rng = mulberry32(seed);
    const session = new SessionLifecycleModel();
    const store = new ParityEntityStore({ maxEntities: 64, maxDepth: 6 });
    const trade = new TradeSession({ selfId: '1' });
    const space = new SpaceFlightTracker({ maxLightningEvents: 16 });
    const log = new CombatSpamLog({ playerId: '1' });
    const containers = new ContainerViewModel({ maxDepth: 4 });
    const sui = new SuiPageRegistry({ maxPages: 8, pageTtlMs: 500 });
    const charStore = new CharacterStateStore();
    const bazaar = new BazaarSurveyModel();
    const cmdQueue = new CommandQueueModel();
    const respawn = new ClonedRespawnFlowModel();
    const npc = new NpcConversationModel();

    let accepted = 0;
    const pick = (arr) => arr[Math.floor(rng() * arr.length)];

    for (let step = 0; step < 300; step += 1) {
      const k = pick(POISON_KEYS);
      const n = pick(POISON_NUMBERS);
      const op = step % 10;
      try {
        if (op === 0) {
          const ev = pick(['LoginConnectionOpened', 'LoginConnectionClosed', 'ConnectionServerConnectionOpened', 'ConnectionServerConnectionClosed', 'GameConnectionClosed', k]);
          session.apply(ev);
          if (rng() < 0.3) session.markGameConnected();
          if (rng() < 0.2) session.apply({ type: 'LoginClientToken', token: new Uint8Array([1, 2]), stationId: 5, username: k });
        } else if (op === 1) {
          const id = rng() < 0.3 ? k : String(1 + Math.floor(rng() * 12));
          const parent = rng() < 0.3 ? k : String(Math.floor(rng() * 12));
          if (rng() < 0.5) store.spawn({ id, parent, template: k, position: { x: n, y: 0, z: n }, yaw: n, at: n });
          else if (rng() < 0.75) store.applyMotion(id, { sequence: n, position: { x: n, y: 0, z: n }, speed: n, yaw: n, at: n });
          else store.destroy(id, { soft: rng() < 0.5 });
        } else if (op === 2) {
          if (rng() < 0.2) trade.applyServerMessage({ type: 'BeginTradeMessage', playerId: String(2 + Math.floor(rng() * 3)) });
          else if (rng() < 0.5) trade.addSelfItem(rng() < 0.3 ? k : String(10 + Math.floor(rng() * 6)));
          else if (rng() < 0.8) trade.applyServerMessage({ type: 'AddItemMessage', itemId: rng() < 0.3 ? k : String(10 + Math.floor(rng() * 6)) });
          else trade.applyServerMessage({ type: 'GiveMoneyMessage', amount: n });
        } else if (op === 3) {
          const shipId = rng() < 0.3 ? k : Math.floor(rng() * 5);
          if (rng() < 0.4) {
            space.apply({
              type: 'ShipUpdateTransformMessage',
              shipId,
              transform: { rotation: { w: 1, x: 0, y: 0, z: 0 }, position: { x: n, y: 0, z: n } },
              velocity: { x: 0, y: 0, z: 0 },
              yawRate: 0, pitchRate: 0, rollRate: 0,
              syncStampLong: n,
            });
          } else if (rng() < 0.7) {
            space.apply({ type: 'UpdateMissileMessage', missileId: Math.floor(rng() * 4), shipId: String(shipId), countermeasureType: 0, updateType: Math.floor(rng() * 4), updateTypeName: 'hit' });
          } else {
            space.apply({ type: 'DestroyShipMessage', shipId, severity: n });
          }
        } else if (op === 4) {
          log.recordCombatSpam({ attacker: '1', defender: '2', success: true, finalDamage: n, spamMessage: k }, n);
          assertAllNumbersFinite(log.getDps(step), 'combatLog.getDps');
        } else if (op === 5) {
          containers.open({ containerId: rng() < 0.3 ? k : String(1 + Math.floor(rng() * 6)), parentId: rng() < 0.5 ? null : String(1 + Math.floor(rng() * 6)), sequence: n, capacity: n });
        } else if (op === 6) {
          sui.apply({
            type: rng() < 0.5 ? 'SuiCreatePageMessage' : 'SuiUpdatePageMessage',
            pageData: {
              pageId: 1 + Math.floor(rng() * 4),
              pageName: k,
              associatedLocation: { x: n, y: n, z: n },
              maxRangeFromObject: n,
              commands: [{ type: SUI_COMMAND_TYPES.SCT_setProperty, parametersNarrow: [k, k], parametersWide: [k] }],
            },
          }, { nowMs: n });
        } else if (op === 7) {
          charStore.apply({ type: 'CollectionServerFirstListResponse', version: k, entries: rng() < 0.5 ? [null] : [{ claimTime: step, collectionName: k, claimantId: '1', claimantName: k }] });
          bazaar.apply({ type: 'CommoditiesItemTypeListResponse', version: `${step}`, itemTypes: [{ got: 1, entries: [null] }] });
        } else if (op === 8) {
          const e = cmdQueue.enqueue({ commandName: 'cmd', commandHash: step, targetId: '2', now: step });
          if (e.ok) cmdQueue.remove({ sequenceId: e.sequenceId, status: n, now: step });
        } else {
          if (rng() < 0.5) respawn.updateIncap({ isIncapacitated: rng() < 0.5, counter: n, deltaSec: n, now: n });
          else if (rng() < 0.75) respawn.enterDead({ now: step });
          else npc.receive({ type: 'npcStop', id: '2', life: n, final: k }, n);
        }
        accepted += 1;
      } catch (err) {
        assert.ok(
          err instanceof LoginError || err instanceof TypeError || err instanceof RangeError,
          `unexpected error at step ${step} op ${op}: ${err?.name}: ${err?.message}`,
        );
      }
    }

    assertPrototypeClean(`fuzz-${seed}`);
    return {
      accepted,
      phase: session.getSnapshot().phase,
      entities: store.size,
      tradeState: trade.state,
      spaceStats: space.getStats(),
      suiSize: sui.size,
      respawnState: respawn.snapshot().state,
      dps: log.getDps(300),
    };
  };

  const run1 = runSeed(0x589beef);
  const run2 = runSeed(0x589beef);
  assert.deepEqual(run1, run2);
});
