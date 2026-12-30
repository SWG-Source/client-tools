import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode } from '../lib/login.js';
import {
  BASELINE_PACKAGE_IDS,
  MAP_DELTA_CMDS,
  OBJECT_TAGS,
  SET_DELTA_CMDS,
  VECTOR_DELTA_CMDS,
  ObjectDeltaAccumulator,
  decodeAutoDeltaMap,
  mergeAutoDeltaMap,
  mergeAutoDeltaSet,
  mergeAutoDeltaVector,
  parseBaselinesMessage,
  parseDeltasMessage,
} from '../lib/parity/object-baselines.js';
import {
  parseExtBaselinesMessage,
  parseExtDeltasMessage,
} from '../lib/parity/object-baselines-ext.js';
import {
  AuctionBazaarModel,
  GuildRosterModel,
  MissionBrowserModel,
  PlanetMapModel,
  SWG_GUILD_PERMISSIONS,
  SWG_SURVEY_LIMITS,
  SurveyToolModel,
} from '../lib/parity/ui-mediators-wave2.js';
import {
  BiographyCollectionsModel,
  ExpertiseRoadmapModel,
  ShipComponentModel,
  WeaponGroupModel,
} from '../lib/parity/ui-mediators-space-custom.js';
import {
  ChatTabWindowModel,
  CommunitySocialModel,
  DroidCommandModel,
  GcwStatusModel,
  LootLotteryModel,
} from '../lib/parity/ui-mediators-tier6.js';
import {
  BuffDisplayModel,
  CombatTargetModel,
  HudCooldownTracker,
  ToolbarSlotModel,
} from '../lib/parity/ui-mediators.js';

const encoder = new TextEncoder();

function cat(...parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

const u8 = (n) => Uint8Array.of(n & 0xff);
const i8 = (n) => {
  const b = new Uint8Array(1);
  new DataView(b.buffer).setInt8(0, n);
  return b;
};
const u16 = (n) => {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n >>> 0, true);
  return b;
};
const u32 = (n) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, true);
  return b;
};
const i32 = (n) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setInt32(0, n | 0, true);
  return b;
};
const f32 = (n) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setFloat32(0, n, true);
  return b;
};
const id64 = (n) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigInt64(0, BigInt(n), true);
  return b;
};
const str = (s) => {
  const bytes = encoder.encode(s);
  return bytes.length < 65535
    ? cat(u16(bytes.length), bytes)
    : cat(u16(65535), u32(bytes.length), bytes);
};
const wide = (s) => {
  const b = new Uint8Array(s.length * 2);
  const dv = new DataView(b.buffer);
  for (let i = 0; i < s.length; i += 1) dv.setUint16(i * 2, s.charCodeAt(i), true);
  return cat(u32(s.length), b);
};
const stringId = (table, index, key) => cat(str(table), u32(index), str(key));
const ascii = (s) => {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) b[i] = s.charCodeAt(i) & 0xff;
  return b;
};
const adVec = (rev, items) => cat(u32(items.length), u32(rev), ...items);
const adSet = (rev, items) => cat(u32(items.length), u32(rev), ...items);
const adMap = (rev, entries) =>
  cat(u32(entries.length), u32(rev), ...entries.map(([k, v]) => cat(u8(MAP_DELTA_CMDS.ADD), k, v)));
const env = (msgName, target, wireTag, packageId, payload) =>
  cat(u16(5), u32(opcode(msgName)), id64(target), ascii(wireTag), u8(packageId), u32(payload.length), payload);
const baseMsg = (target, wireTag, packageId, fields) =>
  env('BaselinesMessage', target, wireTag, packageId, cat(u16(fields.length), ...fields));
const deltaMsg = (target, wireTag, packageId, entries) =>
  env(
    'DeltasMessage',
    target,
    wireTag,
    packageId,
    cat(u16(entries.length), ...entries.map(([idx, bytes]) => cat(u16(idx), bytes))),
  );

// ---------------------------------------------------------------------------
// 1. object-baselines.js & object-baselines-ext.js (RT-44-01..08)
// ---------------------------------------------------------------------------
test('RT-44-01: mergeAutoDeltaMap and decodeAutoDeltaMap use value equality for object keys (GILD/MSCO)', () => {
  // Default canonical key equality for plain objects
  const pairBase = mergeAutoDeltaMap(undefined, {
    kind: 'map',
    delta: false,
    revision: 1,
    entries: [{ cmd: MAP_DELTA_CMDS.ADD, key: { key: 'tatooine', value: 1 }, value: 50 }],
  });
  assert.equal(pairBase.map.size, 1);

  const pairUpdated = mergeAutoDeltaMap(pairBase, {
    kind: 'map',
    delta: true,
    revision: 2,
    count: 1,
    changes: [{ cmd: MAP_DELTA_CMDS.SET, key: { value: 1, key: 'tatooine' }, value: 75, at: 0 }],
  });
  assert.equal(pairUpdated.map.size, 1);
  assert.equal([...pairUpdated.map.values()][0], 75);
  assert.deepEqual([...pairUpdated.map.keys()][0], { key: 'tatooine', value: 1 });

  const pairErased = mergeAutoDeltaMap(pairUpdated, {
    kind: 'map',
    delta: true,
    revision: 3,
    count: 1,
    changes: [{ cmd: MAP_DELTA_CMDS.ERASE, key: { key: 'tatooine', value: 1 }, value: 75, at: 0 }],
  });
  assert.equal(pairErased.map.size, 0);

  // Explicit keyOf via decodeAutoDeltaMap on MSCO StringId attributes (ignores wireIndex)
  const mscoBasePkt = baseMsg('70', OBJECT_TAGS.MSCO, BASELINE_PACKAGE_IDS.SHARED, [
    f32(1.0),
    stringId('craft', 5, 'item'),
    wide('Schematic'),
    i32(1),
    i32(0),
    adMap(1, [[stringId('crafting', 12, 'armor'), f32(42.5)]]),
  ]);
  const mscoDeltaPkt = deltaMsg('70', OBJECT_TAGS.MSCO, BASELINE_PACKAGE_IDS.SHARED, [
    [5, cat(u32(1), u32(2), u8(MAP_DELTA_CMDS.ERASE), stringId('crafting', 0, 'armor'), f32(42.5))],
  ]);
  const parsedBase = parseExtBaselinesMessage(mscoBasePkt);
  const parsedDelta = parseExtDeltasMessage(mscoDeltaPkt);
  const mState0 = mergeAutoDeltaMap(undefined, parsedBase.fields.attributes);
  assert.equal(mState0.map.size, 1);
  const mState1 = mergeAutoDeltaMap(mState0, parsedDelta.fields.attributes);
  assert.equal(mState1.map.size, 0);

  // GILD pair map erase via value equality
  const gildBasePkt = baseMsg('20', OBJECT_TAGS.GILD, BASELINE_PACKAGE_IDS.SHARED_NP, [
    u32(1),
    stringId('', 0, ''),
    adMap(0, []),
    adMap(0, []),
    adMap(1, [[cat(str('tatooine'), i32(3)), i32(52)]]),
    adMap(0, []),
    adMap(1, [[cat(str('Bria'), str('tatooine')), i32(49)]]),
  ]);
  const gildDeltaPkt = deltaMsg('20', OBJECT_TAGS.GILD, BASELINE_PACKAGE_IDS.SHARED_NP, [
    [4, cat(u32(1), u32(2), u8(MAP_DELTA_CMDS.ERASE), str('tatooine'), i32(3), i32(52))],
    [6, cat(u32(1), u32(2), u8(MAP_DELTA_CMDS.SET), str('Bria'), str('tatooine'), i32(61))],
  ]);
  const gBase = parseExtBaselinesMessage(gildBasePkt);
  const gDelta = parseExtDeltasMessage(gildDeltaPkt);
  const hist1 = mergeAutoDeltaMap(
    mergeAutoDeltaMap(undefined, gBase.fields.gcwImperialScorePercentileHistoryThisGalaxy),
    gDelta.fields.gcwImperialScorePercentileHistoryThisGalaxy,
  );
  assert.equal(hist1.map.size, 0);
  const other1 = mergeAutoDeltaMap(
    mergeAutoDeltaMap(undefined, gBase.fields.gcwImperialScorePercentileOtherGalaxies),
    gDelta.fields.gcwImperialScorePercentileOtherGalaxies,
  );
  assert.equal(other1.map.size, 1);
  assert.equal([...other1.map.keys()][0].first, 'Bria');
  assert.equal([...other1.map.values()][0], 61);

  // decodeAutoDeltaMap accepts optional keyOf directly
  const customReader = {
    packet: cat(u32(1), u32(1), u8(MAP_DELTA_CMDS.ADD), str('A'), i32(9)),
    pos: 0,
    u32() {
      const v = new DataView(this.packet.buffer, this.pos, 4).getUint32(0, true);
      this.pos += 4;
      return v;
    },
    byte() {
      return this.packet[this.pos++];
    },
    text() {
      const n = new DataView(this.packet.buffer, this.pos, 2).getUint16(0, true);
      this.pos += 2;
      const s = new TextDecoder().decode(this.packet.subarray(this.pos, this.pos + n));
      this.pos += n;
      return s;
    },
    int() {
      const v = new DataView(this.packet.buffer, this.pos, 4).getInt32(0, true);
      this.pos += 4;
      return v;
    },
  };
  const decoded = decodeAutoDeltaMap(
    customReader,
    false,
    (r) => ({ tag: r.text() }),
    (r) => r.int(),
    { keyOf: (k) => k.tag.toLowerCase() },
  );
  const customState = mergeAutoDeltaMap(undefined, decoded);
  const customErased = mergeAutoDeltaMap(customState, {
    kind: 'map',
    delta: true,
    revision: 2,
    count: 1,
    changes: [{ cmd: MAP_DELTA_CMDS.ERASE, key: { tag: 'a' }, value: 9, at: 0 }],
    keyOf: (k) => k.tag.toLowerCase(),
  });
  assert.equal(customErased.map.size, 0);
});

test('RT-44-02/03/04: baseline-less delta, sticky post-gap, and vector OOB/overflow all report gap: true', () => {
  // RT-44-02: !current returns gap: true
  assert.equal(
    mergeAutoDeltaMap(undefined, {
      kind: 'map',
      delta: true,
      revision: 1,
      count: 1,
      changes: [{ cmd: MAP_DELTA_CMDS.ADD, key: 'k', value: 1, at: 0 }],
    }).gap,
    true,
  );
  assert.equal(
    mergeAutoDeltaSet(undefined, {
      kind: 'set',
      delta: true,
      revision: 1,
      count: 1,
      changes: [{ cmd: SET_DELTA_CMDS.INSERT, value: 'x', at: 0 }],
    }).gap,
    true,
  );
  assert.equal(
    mergeAutoDeltaVector(undefined, {
      kind: 'vector',
      delta: true,
      revision: 1,
      count: 1,
      changes: [{ cmd: VECTOR_DELTA_CMDS.SET, index: 0, value: 9, at: 0 }],
    }).gap,
    true,
  );

  // RT-44-03: sticky post-gap current.map === undefined / current.set === undefined
  const mPostGap = mergeAutoDeltaMap(
    { revision: 5, map: undefined, gap: true, stale: false },
    { kind: 'map', delta: true, revision: 6, count: 1, changes: [{ cmd: MAP_DELTA_CMDS.SET, key: 'a', value: 2, at: 0 }] },
  );
  assert.equal(mPostGap.gap, true);
  assert.equal(mPostGap.map, undefined);

  const sPostGap = mergeAutoDeltaSet(
    { revision: 5, set: undefined, gap: true, stale: false },
    { kind: 'set', delta: true, revision: 6, count: 1, changes: [{ cmd: SET_DELTA_CMDS.INSERT, value: 'a', at: 0 }] },
  );
  assert.equal(sPostGap.gap, true);
  assert.equal(sPostGap.set, undefined);

  // RT-44-04: vector OOB / cap overflow sets desynced and returns gap: true
  const vBase = mergeAutoDeltaVector(undefined, { kind: 'vector', delta: false, revision: 1, values: [1, 2] }, { maxCount: 2 });
  const vOob = mergeAutoDeltaVector(vBase, {
    kind: 'vector',
    delta: true,
    revision: 2,
    count: 1,
    changes: [{ cmd: VECTOR_DELTA_CMDS.SET, index: 9, value: 99, at: 0 }],
  }, { maxCount: 2 });
  assert.equal(vOob.values, undefined);
  assert.equal(vOob.gap, true);

  const vCap = mergeAutoDeltaVector(vBase, {
    kind: 'vector',
    delta: true,
    revision: 2,
    count: 1,
    changes: [{ cmd: VECTOR_DELTA_CMDS.INSERT, index: 0, value: 0, at: 0 }],
  }, { maxCount: 2 });
  assert.equal(vCap.values, undefined);
  assert.equal(vCap.gap, true);

  // Sticky post-gap vector without SETALL/CLEAR stays gap: true
  const vSticky = mergeAutoDeltaVector(vOob, {
    kind: 'vector',
    delta: true,
    revision: 3,
    count: 1,
    changes: [{ cmd: VECTOR_DELTA_CMDS.SET, index: 0, value: 1, at: 0 }],
  });
  assert.equal(vSticky.values, undefined);
  assert.equal(vSticky.gap, true);

  // SETALL recovers cleanly
  const vRecovered = mergeAutoDeltaVector(vSticky, {
    kind: 'vector',
    delta: true,
    revision: 4,
    count: 2,
    changes: [{ cmd: VECTOR_DELTA_CMDS.SETALL, size: 1, values: [42], at: 0 }],
  });
  assert.equal(vRecovered.gap, false);
  assert.deepEqual(vRecovered.values, [42]);
});

test('RT-44-05/06/07/08: ordered updates, per-package isolation, cloning, and readStringId wireIndex', () => {
  // RT-44-05: duplicate fieldIndex preserves ordered updates in both core & ext decoders
  const dupCoreDelta = deltaMsg('100', OBJECT_TAGS.CREO, BASELINE_PACKAGE_IDS.CLIENT_SERVER, [
    [1, i32(10)],
    [1, i32(25)],
  ]);
  const parsedCore = parseDeltasMessage(dupCoreDelta);
  assert.equal(parsedCore.fields.cashBalance, 25);
  assert.deepEqual(parsedCore.updates, [
    { fieldIndex: 1, name: 'cashBalance', value: 10 },
    { fieldIndex: 1, name: 'cashBalance', value: 25 },
  ]);

  const dupExtDelta = deltaMsg('30', OBJECT_TAGS.WAYP, BASELINE_PACKAGE_IDS.SHARED, [
    [11, str('blue')],
    [11, str('green')],
  ]);
  const parsedExt = parseExtDeltasMessage(dupExtDelta);
  assert.equal(parsedExt.fields.waypointColor, 'green');
  assert.deepEqual(parsedExt.updates, [
    { fieldIndex: 11, name: 'waypointColor', value: 'blue' },
    { fieldIndex: 11, name: 'waypointColor', value: 'green' },
  ]);

  // Accumulator replays ordered updates (skills INSERT then ERASE in one DeltasMessage)
  const acc = new ObjectDeltaAccumulator();
  acc.receive(baseMsg('100', OBJECT_TAGS.CREO, BASELINE_PACKAGE_IDS.CLIENT_SERVER, [
    i32(0),
    i32(0),
    adVec(1, []),
    adSet(1, [str('skill_a')]),
  ]));
  acc.receive(deltaMsg('100', OBJECT_TAGS.CREO, BASELINE_PACKAGE_IDS.CLIENT_SERVER, [
    [3, cat(u32(1), u32(2), u8(SET_DELTA_CMDS.INSERT), str('skill_b'))],
    [3, cat(u32(1), u32(3), u8(SET_DELTA_CMDS.ERASE), str('skill_a'))],
  ]));
  const skills = acc.getObject('100').fields.skills.set;
  assert.equal(skills.has('skill_a'), false);
  assert.equal(skills.has('skill_b'), true);

  // RT-44-06: per-package isolation (INSO pkg 3 condition vs pkg 7 condition)
  acc.apply({
    supported: true,
    target: '60',
    wireTag: OBJECT_TAGS.INSO,
    tagName: 'INSO',
    packageId: BASELINE_PACKAGE_IDS.SHARED,
    fields: { condition: 1000 },
  });
  acc.apply({
    supported: true,
    target: '60',
    wireTag: OBJECT_TAGS.INSO,
    tagName: 'INSO',
    packageId: BASELINE_PACKAGE_IDS.UI,
    fields: { condition: 85 },
  });
  const inso = acc.getObject('60');
  assert.equal(inso.packages[BASELINE_PACKAGE_IDS.SHARED].condition, 1000);
  assert.equal(inso.packages[BASELINE_PACKAGE_IDS.UI].condition, 85);

  // RT-44-07: cloneValue prevents caller aliasing in vector/map/set mergers
  const vInput = [{ nested: 1 }];
  const vState = mergeAutoDeltaVector(undefined, { kind: 'vector', delta: false, revision: 1, values: vInput });
  vInput[0].nested = 999;
  assert.equal(vState.values[0].nested, 1);

  const mKey = { id: 'k1' };
  const mVal = { count: 2 };
  const mState = mergeAutoDeltaMap(undefined, {
    kind: 'map',
    delta: false,
    revision: 1,
    entries: [{ cmd: MAP_DELTA_CMDS.ADD, key: mKey, value: mVal }],
  });
  mKey.id = 'MUTATED';
  mVal.count = 999;
  const [[storedK, storedV]] = [...mState.map.entries()];
  assert.equal(storedK.id, 'k1');
  assert.equal(storedV.count, 2);

  const sInput = [{ tag: 'x' }];
  const sState = mergeAutoDeltaSet(undefined, { kind: 'set', delta: false, revision: 1, values: sInput });
  sInput[0].tag = 'MUTATED';
  assert.equal([...sState.set][0].tag, 'x');

  // RT-44-08: readStringId resets index to 0 and preserves wireIndex in both core & ext
  const scltBase = parseBaselinesMessage(baseMsg('400', OBJECT_TAGS.SCLT, BASELINE_PACKAGE_IDS.SHARED, [
    f32(1.0),
    stringId('obj', 77, 'cell'),
  ]));
  assert.deepEqual(scltBase.fields.nameStringId, { table: 'obj', index: 0, wireIndex: 77, key: 'cell' });

  const waypBase = parseExtBaselinesMessage(baseMsg('30', OBJECT_TAGS.WAYP, BASELINE_PACKAGE_IDS.SHARED, [
    f32(1.0),
    stringId('wp', 99, 'home'),
  ]));
  assert.deepEqual(waypBase.fields.nameStringId, { table: 'wp', index: 0, wireIndex: 99, key: 'home' });
});

// ---------------------------------------------------------------------------
// 2. ui-mediators-wave2.js (RT-44-10, array caps, constructor 0 handling)
// ---------------------------------------------------------------------------
test('RT-44-10 & wave2: GuildRoster strict mask, array caps, and constructor 0 handling', () => {
  const guild = new GuildRosterModel({ maxMembers: 0 });
  // maxMembers: 0 must clamp to 1 instead of falling back to 1000
  assert.ok(guild.upsertMember({ key: 'm1', permissions: -1 }));
  assert.equal(guild.upsertMember({ key: 'm2', permissions: 0 }), null);
  assert.equal(guild.getMember('m1').permissions, 0);
  assert.equal(guild.hasPermission('m1', -1), false);
  assert.equal(guild.grantPermission('m1', -1), false);
  assert.equal(guild.grantPermission('m1', 2 ** 32 + SWG_GUILD_PERMISSIONS.MAIL), false);
  assert.equal(guild.grantPermission('m1', 1 << 20), false);
  assert.equal(guild.grantPermission('m1', SWG_GUILD_PERMISSIONS.MAIL), true);
  assert.equal(guild.hasPermission('m1', SWG_GUILD_PERMISSIONS.MAIL), true);
  assert.equal(guild.revokePermission('m1', -1), false);
  assert.equal(guild.hasPermission('m1', SWG_GUILD_PERMISSIONS.MAIL), true);
  assert.equal(guild.revokePermission('m1', 2 ** 32 + SWG_GUILD_PERMISSIONS.MAIL), false);
  assert.equal(guild.hasPermission('m1', SWG_GUILD_PERMISSIONS.MAIL), true);
  assert.equal(guild.revokePermission('m1', SWG_GUILD_PERMISSIONS.MAIL), true);
  assert.equal(guild.hasPermission('m1', SWG_GUILD_PERMISSIONS.MAIL), false);

  // MissionBrowserModel caps types to 64 and preserves maxMissions: 0 -> 1
  const mb = new MissionBrowserModel({ maxMissions: 0 });
  assert.equal(
    mb.setMissions([
      { key: 'a', type: 'destroy', payment: 10 },
      { key: 'b', type: 'bounty', payment: 20 },
    ]),
    1,
  );
  mb.setFilter({ types: [...Array.from({ length: 64 }, () => 'other'), 'destroy'] });
  assert.equal(mb.getFiltered().length, 0);

  // PlanetMapModel caps categories in setFilters & findNearest
  const pm = new PlanetMapModel();
  pm.upsertLocation({ key: 'c1', category: 'city', x: 10, z: 10 });
  pm.setFilters({ categories: [...Array.from({ length: 64 }, () => 'poi'), 'city'] });
  assert.equal(pm.getVisibleLocations().length, 0);
  assert.equal(
    pm.findNearest(10, 10, { categories: [...Array.from({ length: 64 }, () => 'poi'), 'city'] }),
    null,
  );

  // AuctionBazaarModel & SurveyToolModel constructors preserve 0 (clamp to min)
  const ah = new AuctionBazaarModel({ maxListings: 0, maxRetrievedQueue: 0, pageSize: 0 });
  ah.upsertListing({ key: 'l1', price: 10 });
  ah.upsertListing({ key: 'l2', price: 20 });
  assert.equal(ah.getPageView().totalItems, 1);
  assert.equal(ah.getPageView().pageSize, 1);
  ah.enqueueRetrieved({ key: 'r1' });
  ah.enqueueRetrieved({ key: 'r2' });
  assert.equal(ah.getRetrievedQueue().length, 1);

  const survey = new SurveyToolModel({ resolution: 0, maxHistory: 0 });
  assert.equal(survey.getResolution(), SWG_SURVEY_LIMITS.minResolution);
  survey.recordSurvey({ resourceKey: 'res1', points: [] });
  survey.recordSurvey({ resourceKey: 'res2', points: [] });
  assert.equal(survey.getHistory().length, 1);
});

// ---------------------------------------------------------------------------
// 3. ui-mediators-space-custom.js (RT-44-11, RT-44-12, constructor 0 handling)
// ---------------------------------------------------------------------------
test('RT-44-11/12 & space-custom: ShipComponent ceiling, ExpertiseRoadmap lock/caps, constructor 0 handling', () => {
  // RT-44-11: ShipComponentModel clamps huge stats so balance never overflows to Infinity/null in JSON
  const ship = new ShipComponentModel({ maxMass: 1e30, reactorOutput: 1e30 });
  ship.defineSlot('s1');
  ship.defineSlot('s2');
  ship.installComponent('s1', { key: 'c1', mass: 1e200, energyDrain: 1e200, energyGeneration: 1e200 });
  ship.installComponent('s2', { key: 'c2', mass: 1e200, energyDrain: 1e200, energyGeneration: 1e200 });
  const bal = ship.getBalance();
  assert.equal(Number.isFinite(bal.totalMass), true);
  assert.equal(Number.isFinite(bal.totalEnergyDrain), true);
  assert.equal(Number.isFinite(bal.reactorGeneration), true);
  assert.equal(Number.isFinite(bal.surplusEnergy), true);
  const roundTripped = JSON.parse(JSON.stringify(bal));
  assert.equal(typeof roundTripped.totalMass, 'number');
  assert.equal(typeof roundTripped.surplusEnergy, 'number');

  // RT-44-12: ExpertiseRoadmapModel blocks overwriting ANY allocated node (even leaf nodes) and requires safe integer caps
  const exp = new ExpertiseRoadmapModel({ maxPoints: 1e20, maxResetCost: 1e300 });
  assert.equal(exp.registerNode('leaf_float', { maxRank: 1.5, costPerRank: 1 }), false);
  assert.equal(exp.registerNode('leaf_huge_rank', { maxRank: 100_000, costPerRank: 1 }), false);
  assert.equal(exp.registerNode('leaf_huge_cost', { maxRank: 1, costPerRank: 100_000 }), false);
  assert.equal(exp.registerNode('leaf', { maxRank: 2, costPerRank: 1 }), true);
  assert.equal(exp.allocate('leaf').ok, true);
  assert.equal(exp.registerNode('leaf', { maxRank: 2, costPerRank: 1 }), false);
  assert.equal(exp.getSpentPoints(), 1);
  assert.ok(exp.getRoadmapSummary().remainingPoints < 10_000);
  assert.equal(Number.isSafeInteger(exp.getResetCost()), true);

  // WeaponGroupModel & BiographyCollectionsModel preserve 0 -> clamp to 1
  const wg = new WeaponGroupModel({ maxGroups: 0 });
  wg.registerWeapon('w1', { energyPerShot: 5 });
  assert.equal(wg.assign(0, 'w1').ok, true);
  assert.equal(wg.assign(1, 'w1').ok, false);

  const bio = new BiographyCollectionsModel({ maxBioLength: 0 });
  assert.equal(bio.setBiography('abcdef'), 'a');
});

// ---------------------------------------------------------------------------
// 4. ui-mediators-tier6.js (RT-44-14, activity caps, constructor 0 handling)
// ---------------------------------------------------------------------------
test('RT-44-14 & tier6: DroidCommand cooldown preservation, activity caps, constructor 0 handling', () => {
  // RT-44-14: DroidCommandModel preserves cooldown unless resetCooldown: true, clamping remaining to new cooldownMs
  let now = 1000;
  const droid = new DroidCommandModel({ clock: () => now });
  droid.setStored(false);
  assert.equal(droid.setCommand('cmd1', { cooldownMs: 10_000 }), true);
  assert.equal(droid.triggerCommand('cmd1', { now: 1000 }).ok, true);

  // Re-registering with same cooldown preserves remaining cooldown
  now = 2000;
  assert.equal(droid.setCommand('cmd1', { cooldownMs: 10_000, now: 2000 }), true);
  assert.equal(droid.triggerCommand('cmd1', { now: 2000 }).code, 'on_cooldown');
  assert.equal(droid.getSnapshot({ now: 2000 }).commands[0].remainingMs, 9000);

  // Lowering cooldownMs clamps remaining cooldown to the new cooldownMs
  assert.equal(droid.setCommand('cmd1', { cooldownMs: 3000, now: 2000 }), true);
  assert.equal(droid.getSnapshot({ now: 2000 }).commands[0].remainingMs, 3000);

  // resetCooldown: true clears the active cooldown
  assert.equal(droid.setCommand('cmd1', { cooldownMs: 10_000, resetCooldown: true, now: 2000 }), true);
  assert.equal(droid.triggerCommand('cmd1', { now: 2000 }).ok, true);

  // CommunitySocialModel caps activities & searchLfg activity and preserves maxListSize: 0 -> 1
  const social = new CommunitySocialModel({ maxListSize: 0 });
  const profile = social.upsertLfgProfile({
    key: 'p1',
    activities: [...Array.from({ length: 64 }, (_, i) => `a${i}`), 'raiding'],
  });
  assert.equal(profile.activities.length, 64);
  assert.equal(social.upsertLfgProfile({ key: 'p2' }), null);
  assert.equal(
    social.searchLfg({ activity: [...Array.from({ length: 64 }, () => 'nope'), 'a0'] }).length,
    0,
  );

  // GcwStatusModel, ChatTabWindowModel, LootLotteryModel preserve 0 -> clamp to 1
  const gcw = new GcwStatusModel({ maxHistory: 0 });
  gcw.updateRegion('r1', { rebel: 10, imperial: 0, now: 1 });
  gcw.updateRegion('r2', { rebel: 0, imperial: 10, now: 2 });
  assert.equal(gcw.getHistory().length, 1);

  const chat = new ChatTabWindowModel({ maxScrollback: 0, maxMessageLength: 0 });
  chat.createTab('t1', { channels: ['say'] });
  chat.postMessage({ channel: 'say', text: 'hello' });
  chat.postMessage({ channel: 'say', text: 'world' });
  const view = chat.getTabView('t1');
  assert.equal(view.messages.length, 1);
  assert.equal(view.messages[0].text, 'w');

  const lottery = new LootLotteryModel({ maxEntrants: 0 });
  lottery.openLottery([{ key: 'item1' }]);
  assert.equal(lottery.toggleSelection('p1', 'item1', true).ok, true);
  assert.equal(lottery.toggleSelection('p2', 'item1', true).code, 'too_many_entrants');
});

// ---------------------------------------------------------------------------
// 5. ui-mediators.js (array caps, level truncation, constructor 0 handling)
// ---------------------------------------------------------------------------
test('ui-mediators: array caps, fractional level truncation, and constructor 0 handling', () => {
  const targets = new CombatTargetModel();
  const t = targets.setLookAtTarget({
    key: 'npc1',
    level: 0.5,
    active: Array.from({ length: 100 }, (_, i) => `st_${i}`),
  });
  assert.equal(t.active.length, 64);
  assert.equal(t.level, null);

  const t2 = targets.setLookAtTarget({ key: 'npc2', level: 12.9 });
  assert.equal(t2.level, 12);

  const buffs = new BuffDisplayModel({ maxStates: 128, maxTotal: 256 });
  buffs.syncStates(Array.from({ length: 100 }, (_, i) => `s_${i}`), { now: 1 });
  assert.equal(buffs.getDisplay({ now: 1 }).states.length, 64);

  const cd = new HudCooldownTracker({ maxEntries: 0, clock: () => 100 });
  cd.start('g1', 5000);
  cd.start('g2', 5000);
  assert.equal(cd.size, 1);

  const bar = new ToolbarSlotModel({ paneCount: 0, slotsPerPane: 0, maxMacroLength: 0, maxLabelLength: 0 });
  assert.equal(bar.paneCount, 1);
  assert.equal(bar.slotsPerPane, 1);
  const slot = bar.setSlot(0, 0, { kind: 'macro', text: '/attack', label: 'Attack' });
  assert.equal(slot.ok, true);
  assert.equal(slot.binding.text, '/');
  assert.equal(slot.binding.label, 'A');
});
