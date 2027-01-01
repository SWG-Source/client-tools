import test from 'node:test';
import assert from 'node:assert/strict';

import { CharacterStateStore } from '../lib/parity/character-messages.js';
import { ChatRoomStateModel } from '../lib/parity/chat-room-messages.js';
import { ChatVoiceStateModel } from '../lib/parity/chat-voice-messages.js';
import { CombatEffectTracker } from '../lib/parity/combat-messages.js';
import {
  checkPostureTransition,
  decodeStateBitmask,
  decodePvpFlags,
  classifyConLevel,
  computeHamPoolState,
} from '../lib/parity/combat-state-rules.js';
import { BazaarSurveyModel } from '../lib/parity/economy-messages.js';
import { GalaxyMapTravelModel } from '../lib/parity/galaxy-messages.js';
import {
  ClonedRespawnFlowModel,
  CombatSpamLog,
  CommandQueueModel,
  ConsentPermissionModel,
  ContainerViewModel,
  NpcConversationModel,
} from '../lib/parity/gameplay-workflows.js';
import { SupportTicketModel } from '../lib/parity/group-quest-messages.js';
import {
  buildIffChunk,
  buildIffForm,
  encodeStfTable,
  formatStfToken,
  parseStfTable,
  readSafeCString,
  validateIffStructure,
} from '../lib/parity/iff-format-helpers.js';
import { SessionLifecycleModel } from '../lib/parity/login-session-messages.js';
import {
  ObjectDeltaAccumulator,
  mergeAutoDeltaMap,
  mergeAutoDeltaSet,
  mergeAutoDeltaVector,
} from '../lib/parity/object-baselines.js';
import {
  ExamineAttributeModel,
  SlotArrangementValidator,
  WaypointManagerModel,
} from '../lib/parity/radial-examine-models.js';
import { SuiPageRegistry } from '../lib/parity/sui-page-model.js';
import { ArchiveReader, ArchiveWriter } from '../lib/parity/swg-archive-codecs.js';
import { DeterministicFloraSeeder } from '../lib/parity/terrain-flora-water.js';
import { TradeSession } from '../lib/parity/trade-messages.js';
import { TutorialHolocronModel } from '../lib/parity/tutorial-holocron-messages.js';
import {
  BuffDisplayModel,
  CombatTargetModel,
  HudCooldownTracker,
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
} from '../lib/parity/ui-mediators-wave2.js';
import {
  ChatTabWindowModel,
  CommunitySocialModel,
  DroidCommandModel,
  GcwStatusModel,
  LootLotteryModel,
  PersistentMailModel,
  VendorHarvesterModel,
} from '../lib/parity/ui-mediators-tier6.js';
import {
  BiographyCollectionsModel,
  CyberneticsModel,
  ExpertiseRoadmapModel,
  HyperspaceMapModel,
  ImageDesignerModel,
  ShipComponentModel,
  WeaponGroupModel,
} from '../lib/parity/ui-mediators-space-custom.js';
import { ParityEntityStore } from '../lib/parity/world-entity-store.js';
import {
  EnvironmentClock,
  ExclusionIndex,
  WorldSpatialIndex,
} from '../lib/parity/world-tier0.js';

function deepMutate(root, seen = new WeakSet(), depth = 0) {
  if (depth > 8 || root === null || typeof root !== 'object' || seen.has(root)) return;
  seen.add(root);
  if (root instanceof Uint8Array || ArrayBuffer.isView(root)) {
    if (root.byteLength > 0) {
      new Uint8Array(root.buffer, root.byteOffset, root.byteLength)[0] ^= 0xff;
    }
    return;
  }
  if (root instanceof Map) {
    for (const [k, v] of [...root.entries()].slice(0, 3)) {
      deepMutate(k, seen, depth + 1);
      deepMutate(v, seen, depth + 1);
    }
    try { root.set('__poison__', { bad: true }); } catch {}
    return;
  }
  if (root instanceof Set) {
    for (const item of [...root.values()].slice(0, 3)) {
      deepMutate(item, seen, depth + 1);
    }
    try { root.add('__poison__'); } catch {}
    return;
  }
  if (Array.isArray(root)) {
    for (let i = 0; i < Math.min(root.length, 5); i += 1) {
      deepMutate(root[i], seen, depth + 1);
      if (!Object.isFrozen(root)) {
        try {
          if (typeof root[i] === 'string') root[i] = '__POISON__';
          else if (typeof root[i] === 'number') root[i] = -99999;
          else if (typeof root[i] === 'boolean') root[i] = !root[i];
        } catch {}
      }
    }
    if (!Object.isFrozen(root)) {
      try { root.push({ __poison__: true }); } catch {}
    }
    return;
  }
  for (const key of Object.keys(root)) {
    const val = root[key];
    if (val && typeof val === 'object') {
      deepMutate(val, seen, depth + 1);
    } else if (!Object.isFrozen(root)) {
      const desc = Object.getOwnPropertyDescriptor(root, key);
      if (desc && desc.writable) {
        try {
          if (typeof val === 'string') root[key] = '__POISON__';
          else if (typeof val === 'number') root[key] = -99999;
          else if (typeof val === 'boolean') root[key] = !val;
          else if (typeof val === 'bigint') root[key] = 999999n;
        } catch {}
      }
    }
  }
  if (!Object.isFrozen(root)) {
    try { root.__poison__ = 'yes'; } catch {}
  }
}

function stableString(v, seen = new WeakSet(), depth = 0) {
  if (depth > 12) return '"<MAX>"';
  if (typeof v === 'bigint') return `"<BIGINT:${v}>"`;
  if (v === undefined) return '"<UNDEF>"';
  if (typeof v === 'number') return Number.isNaN(v) ? '"<NaN>"' : String(v);
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (seen.has(v)) return '"<CYCLE>"';
  seen.add(v);
  if (v instanceof Uint8Array) return `"<U8:${Buffer.from(v).toString('hex')}>"`;
  if (v instanceof Map) {
    return `{"<MAP>":[${[...v.entries()].map(([k, val]) => `${stableString(k, seen, depth + 1)}=>${stableString(val, seen, depth + 1)}`).join(',')}]}`;
  }
  if (v instanceof Set) {
    return `{"<SET>":[${[...v.values()].map((item) => stableString(item, seen, depth + 1)).join(',')}]}`;
  }
  if (Array.isArray(v)) {
    return `[${v.map((item) => stableString(item, seen, depth + 1)).join(',')}]`;
  }
  const keys = Object.keys(v).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableString(v[k], seen, depth + 1)}`).join(',')}}`;
}

function assertSnapshotImmutable(name, getter) {
  const first = getter();
  const before = stableString(first);
  deepMutate(first);
  const after = stableString(getter());
  assert.equal(after, before, `${name} mutated internal state after mutating returned snapshot`);
}

test('F5-516: ObjectDeltaAccumulator clones Map object keys and detaches container updates on ingest and read', () => {
  const acc = new ObjectDeltaAccumulator();
  const keyObj = { nested: 'key1' };
  const valObj = { score: 42 };
  const raw = new Uint8Array([1, 2, 3, 4]);
  const applied = acc.apply({
    supported: true,
    target: '200',
    wireTag: 0x4352454f,
    tagName: 'CREO',
    packageId: 3,
    fields: {
      bytes: raw,
      map: new Map([[keyObj, valObj]]),
      set: new Set([{ s: 1 }]),
      deltaMap: { kind: 'map', delta: false, revision: 1, entries: [{ key: keyObj, value: valObj }] },
    },
  });
  assert.equal(applied, true);

  keyObj.nested = 'INPUT_POISON';
  valObj.score = -1;
  raw[0] = 0xff;

  const snap = acc.getObject('200');
  assert.equal(snap.fields.bytes[0], 1);
  assert.equal(snap.fields.map.keys().next().value.nested, 'key1');
  assert.equal(snap.fields.map.values().next().value.score, 42);
  assert.equal(snap.fields.deltaMap.map.keys().next().value.nested, 'key1');
  assert.equal(snap.fields.deltaMap.map.values().next().value.score, 42);

  assertSnapshotImmutable('ObjectDeltaAccumulator.getObject', () => acc.getObject('200'));
  assertSnapshotImmutable('ObjectDeltaAccumulator.listObjectIds', () => acc.listObjectIds());
});

test('F5-516: ParityEntityStore preserves Uint8Array subsystems and breaks cyclic objects cleanly', () => {
  const store = new ParityEntityStore();
  store.spawn({ id: '100', template: 'object/creature/player/human_male.iff', cellId: '0', position: { x: 1, y: 2, z: 3 } });
  const raw = new Uint8Array([9, 8, 7, 6]);
  assert.equal(store.setSubsystem('100', 'details', { raw, nested: { ok: true } }).ok, true);
  raw[0] = 0xff;

  const sub = store.getSubsystem('100', 'details');
  assert.ok(sub.raw instanceof Uint8Array);
  assert.deepEqual([...sub.raw], [9, 8, 7, 6]);
  sub.raw[1] = 0xee;
  assert.equal(store.getSubsystem('100', 'details').raw[1], 8);

  const cyclic = { label: 'root' };
  cyclic.self = cyclic;
  assert.equal(store.setSubsystem('100', 'attributes', cyclic).ok, true);
  assert.deepEqual(store.getSubsystem('100', 'attributes'), { label: 'root', self: null });

  assertSnapshotImmutable('ParityEntityStore.snapshotEntity', () => store.snapshotEntity('100'));
  assertSnapshotImmutable('ParityEntityStore.queryInCell', () => store.queryInCell('0'));
  assertSnapshotImmutable('ParityEntityStore.queryInRadius', () => store.queryInRadius({ x: 0, z: 0, radius: 50 }));
});

test('F5-516: EnvironmentClock.fromSnapshot validates finite epoch and uint16 weather indices', () => {
  const clk = new EnvironmentClock();
  clk.applyServerTime({ timeSeconds: 100 });
  clk.applyServerEpoch({ epoch: 1700000000 }, 5);
  clk.applyServerWeather({ index: 2, wind: [1, 2, 3] }, 10);
  const base = clk.snapshot();
  assert.throws(() => EnvironmentClock.fromSnapshot({
    ...base, renderSettings: { mode: 'unknown' },
  }), RangeError);
  base.renderSettings.shadowCascadeCount = 4;
  assert.equal(EnvironmentClock.fromSnapshot(base).renderSettings.shadowCascadeCount, 1);
  assert.equal(clk.renderSettings.shadowCascadeCount, 1);

  for (const field of ['epochSeconds', 'epochAnchorLocal']) {
    for (const bad of [NaN, Infinity, -Infinity]) {
      assert.throws(() => EnvironmentClock.fromSnapshot({ ...base, [field]: bad }), RangeError, `${field}=${bad}`);
    }
  }
  for (const field of ['weatherIndex', 'previousWeatherIndex']) {
    for (const bad of [-1, 65536, NaN, Infinity, 1.5]) {
      assert.throws(() => EnvironmentClock.fromSnapshot({ ...base, [field]: bad }), RangeError, `${field}=${bad}`);
    }
  }
  const restored = EnvironmentClock.fromSnapshot(base);
  base.windStart[0] = 9999;
  assert.notEqual(restored.snapshot().windStart[0], 9999);
  assertSnapshotImmutable('EnvironmentClock.sample', () => restored.sample());
  assertSnapshotImmutable('EnvironmentClock.snapshot', () => restored.snapshot());
});

test('F5-516: WorldSpatialIndex rejects undefined area keys and detaches stored and queried records', () => {
  const ws = new WorldSpatialIndex();
  assert.throws(() => ws.addArea({ rect: [0, 0, 10, 10] }), TypeError);
  assert.equal(ws.stats().areaCount, 0);

  const node = { id: 'n1', position: [10, 0, 10], radius: 5, meta: { tag: 'orig' } };
  const area = { areaIndex: 1, areaName: 'a1', rect: [0, 0, 50, 50], meta: { tag: 'areaOrig' } };
  assert.equal(ws.addNode(node), true);
  assert.equal(ws.addArea(area), true);

  node.meta.tag = 'INPUT_NODE_POISON';
  area.meta.tag = 'INPUT_AREA_POISON';
  area.rect[0] = 9999;

  assert.equal(ws.queryCell(0, 0)[0].meta.tag, 'orig');
  assert.equal(ws.queryAreasAt(10, 10)[0].meta.tag, 'areaOrig');

  assertSnapshotImmutable('WorldSpatialIndex.queryCell', () => ws.queryCell(0, 0));
  assertSnapshotImmutable('WorldSpatialIndex.queryRadius', () => ws.queryRadius(10, 10, 20));
  assertSnapshotImmutable('WorldSpatialIndex.queryAreasAt', () => ws.queryAreasAt(10, 10));
  assertSnapshotImmutable('WorldSpatialIndex.queryAreasInRect', () => ws.queryAreasInRect(0, 0, 40, 40));
  assertSnapshotImmutable('WorldSpatialIndex.queryVisibleCells', () => ws.queryVisibleCells(0, 0, 1));
  assertSnapshotImmutable('WorldSpatialIndex.queryCellsInRect', () => ws.queryCellsInRect(0, 0, 1, 1));
});

test('F5-516: iff-format-helpers handles deep FORM nesting iteratively, blocks own proto keys, and checks STF edge cases', () => {
  // 10,000 nested FORMs must NOT overflow call stack even with maxDepth: 20000
  const depth = 10000;
  const buf = new Uint8Array(depth * 12);
  const dv = new DataView(buf.buffer);
  for (let i = 0; i < depth; i += 1) {
    const off = i * 12;
    buf[off] = 0x46; buf[off + 1] = 0x4f; buf[off + 2] = 0x52; buf[off + 3] = 0x4d;
    dv.setUint32(off + 4, (depth - i) * 12 - 8, false);
    buf[off + 8] = 0x54; buf[off + 9] = 0x45; buf[off + 10] = 0x53; buf[off + 11] = 0x54;
  }
  const deepRes = validateIffStructure(buf, { maxDepth: 20000 });
  assert.equal(deepRes.ok, true);
  assert.equal(deepRes.maxDepth, depth);
  assert.equal(deepRes.chunkCount, depth);

  const boundedRes = validateIffStructure(buf, { maxDepth: 16 });
  assert.equal(boundedRes.ok, false);
  assert.ok(boundedRes.errors[0].startsWith('max_depth_exceeded@'));

  // Own prototype-named keys on plain objects are blocked
  const ownProto = JSON.parse('{"constructor":"X","prototype":"Y","__proto__":{"TT":"EVIL"}}');
  assert.equal(formatStfToken(ownProto, 'constructor', {}), '');
  assert.equal(formatStfToken(ownProto, 'prototype', {}), '');
  assert.equal(formatStfToken(ownProto, '__proto__', {}), '');

  // id=0xffffffff with omitted nextUid fails closed with RangeError (no silent wrap to 0)
  assert.throws(() => encodeStfTable([{ id: 0xffffffff, crc: 0, key: 'max_id', value: 'val' }]), RangeError);
  assert.throws(() => encodeStfTable([{ id: 0xffffffff, key: 'a', value: '1' }, { key: 'b', value: '2' }]), RangeError);
  // Explicit uint32 nextUid round-trips cleanly
  const maxEncoded = encodeStfTable([{ id: 0xffffffff, crc: 0, key: 'max_id', value: 'val' }], { nextUid: 0xffffffff });
  const maxDecoded = parseStfTable(maxEncoded);
  assert.equal(maxDecoded.ok, true);
  assert.equal(maxDecoded.nextUid, 0xffffffff);
  assert.equal(maxDecoded.entries.get('max_id'), 'val');

  // Empty strings round-trip cleanly
  const emptyEncoded = encodeStfTable([{ id: 1, crc: 0, key: '', value: '' }]);
  const emptyDecoded = parseStfTable(emptyEncoded);
  assert.equal(emptyDecoded.ok, true);
  assert.equal(emptyDecoded.entries.get(''), '');
  assert.equal(parseStfTable(emptyEncoded, { maxValueLength: 0 }).ok, true);

  // Huge count rejected without allocation
  const huge = new Uint8Array(13);
  const hv = new DataView(huge.buffer);
  hv.setUint32(0, 0x0000abcd, true);
  huge[4] = 1;
  hv.setUint32(5, 1, true);
  hv.setUint32(9, 0xffffffff, true);
  assert.equal(parseStfTable(huge).ok, false);
  assert.equal(parseStfTable(huge).error, 'invalid_count');

  // Empty / NUL C-string edges
  assert.equal(readSafeCString(new Uint8Array(0), 0, 8).ok, false);
  assert.equal(readSafeCString(new Uint8Array([0x41, 0x00, 0x42, 0x00]), 0, 8).value, 'A');
  assert.equal(validateIffStructure(buildIffForm('TEST', [buildIffChunk('DATA', new Uint8Array(0))])).ok, true);
});

test('F5-516: CombatEffectTracker and GalaxyMapTravelModel deeply detach nested fields', () => {
  const ct = new CombatEffectTracker();
  const extra = { nested: [1, 2, 3], bytes: new Uint8Array([4, 5]) };
  ct.apply({
    type: 'PlayClientEffectLocMessage',
    file: 'a.cef',
    location: { x: 1, y: 2, z: 3 },
    planet: 'tatooine',
    cellId: '0',
    terrainDelta: 0,
    label: 'loc1',
    extra,
  });
  extra.nested[0] = 999;
  extra.bytes[0] = 0xff;
  assert.equal(ct.getSnapshot().effects[0].extra.nested[0], 1);
  assert.equal(ct.getSnapshot().effects[0].extra.bytes[0], 4);
  assertSnapshotImmutable('CombatEffectTracker.getSnapshot', () => ct.getSnapshot());

  const gm = new GalaxyMapTravelModel();
  const meta = { tag: 'orig', arr: [1, 2] };
  gm.apply({
    type: 'GcwRegionsRsp',
    regions: new Map([['tatooine', new Map([['r1', { x: 0, z: 0, size: 100, meta }]])]]),
  });
  gm.apply({
    type: 'GcwGroupsRsp',
    groups: new Map([['grp', new Map([['k', { nested: 1 }]])]]),
  });
  gm.apply({
    type: 'PlanetTravelPointListResponse',
    planetName: 'tatooine',
    travelPointNameList: ['Mos Eisley'],
    travelPointPointList: [{ x: 10, y: 20, z: 30, extra: { a: 1 } }],
    travelPointCostList: [100],
    travelPointInterplanetaryList: [true],
  });
  meta.tag = 'INPUT_POISON';
  meta.arr[0] = 999;
  assert.equal(gm.getGcwRegions('tatooine')[0].meta.tag, 'orig');
  assertSnapshotImmutable('GalaxyMapTravelModel.getGcwRegions()', () => gm.getGcwRegions());
  assertSnapshotImmutable('GalaxyMapTravelModel.getGcwRegions(planet)', () => gm.getGcwRegions('tatooine'));
  assertSnapshotImmutable('GalaxyMapTravelModel.getGcwGroups()', () => gm.getGcwGroups());
  assertSnapshotImmutable('GalaxyMapTravelModel.getTravelPoints', () => gm.getTravelPoints('tatooine'));
  assertSnapshotImmutable('GalaxyMapTravelModel.snapshot', () => gm.snapshot());
});

test('F5-516: snapshot immutability sweep across remaining parity state models', () => {
  const cs = new CharacterStateStore();
  cs.apply({
    type: 'CharacterSheetResponseMessage',
    bornDate: 1, playedTime: 2, bindLoc: { x: 1, y: 2, z: 3 }, bindPlanet: 'tatooine',
    bankLoc: { x: 4, y: 5, z: 6 }, bankPlanet: 'naboo',
    residenceLoc: { x: 7, y: 8, z: 9 }, residencePlanet: 'corellia',
    citizenship: 'c', spouseName: 's', lotsUsed: 1, maxLots: 10,
  });
  assertSnapshotImmutable('CharacterStateStore', () => cs.snapshot());

  const cr = new ChatRoomStateModel();
  cr.apply({
    type: 'ChatRoomData', id: 1, roomType: 0, moderated: false, path: 'SWG.t.General',
    owner: { gameCode: 'SWG', cluster: 't', name: 'o' },
    creator: { gameCode: 'SWG', cluster: 't', name: 'c' },
    title: 'General', moderators: [{ gameCode: 'SWG', cluster: 't', name: 'm' }], invitees: [],
  });
  assertSnapshotImmutable('ChatRoomStateModel.snapshot', () => cr.snapshot());
  assertSnapshotImmutable('ChatRoomStateModel.getRoom', () => cr.getRoom(1));
  assertSnapshotImmutable('ChatRoomStateModel.listRooms', () => cr.listRooms());

  const cv = new ChatVoiceStateModel();
  cv.apply({
    type: 'ChatOnCreateRoom', result: 0, sequence: 1,
    room: {
      id: 1, roomType: 0, moderated: false, path: 'SWG.t.v1',
      owner: { gameCode: 'SWG', cluster: 't', name: 'o' },
      creator: { gameCode: 'SWG', cluster: 't', name: 'c' },
      title: 'V', moderators: [], invitees: [],
    },
  });
  assertSnapshotImmutable('ChatVoiceStateModel.snapshot', () => cv.snapshot());
  assertSnapshotImmutable('ChatVoiceStateModel.getRoom', () => cv.getRoom(1));

  assertSnapshotImmutable('BazaarSurveyModel', () => new BazaarSurveyModel().snapshot());
  assertSnapshotImmutable('SupportTicketModel', () => new SupportTicketModel().snapshot());
  assertSnapshotImmutable('SessionLifecycleModel', () => new SessionLifecycleModel().getSnapshot());
  assertSnapshotImmutable('TradeSession', () => new TradeSession({ selfId: '1', otherId: '2' }).snapshot());
  assertSnapshotImmutable('TutorialHolocronModel', () => new TutorialHolocronModel().snapshot());

  const cq = new CommandQueueModel();
  cq.enqueue({ sequenceId: 1, commandName: 'attack', commandHash: 1, targetId: '10', params: '' });
  assertSnapshotImmutable('CommandQueueModel', () => cq.snapshot(0));

  const log = new CombatSpamLog();
  log.recordCombatSpam({ attacker: '1', defender: '2', damage: 50, nowSec: 1, text: 'hit' });
  assertSnapshotImmutable('CombatSpamLog.entries', () => log.entries());
  assertSnapshotImmutable('CombatSpamLog.getDps', () => log.getDps(1));

  const con = new ConsentPermissionModel();
  con.addConsent({ id: 1, from: 'a', message: 'ok?', expiresAt: 100 });
  con.loadPermissionList({ listName: 'admin', currentMembers: ['a'], nearbyPeople: ['b'] });
  assertSnapshotImmutable('ConsentPermissionModel.pending', () => con.pendingConsents(0));
  assertSnapshotImmutable('ConsentPermissionModel.list', () => con.getPermissionList('admin'));

  const cvm = new ContainerViewModel();
  cvm.open({ id: '10', capacity: 10, slot: -1 });
  cvm.setItem({ containerId: '10', itemId: '11', volume: 1, name: 'box' });
  assertSnapshotImmutable('ContainerViewModel', () => cvm.snapshot());

  const npc = new NpcConversationModel();
  npc.beginOpen('10', 1);
  assertSnapshotImmutable('NpcConversationModel', () => npc.snapshot());
  assertSnapshotImmutable('ClonedRespawnFlowModel', () => new ClonedRespawnFlowModel().snapshot());

  const sav = new SlotArrangementValidator();
  sav.assign('10', ['chest']);
  assertSnapshotImmutable('SlotArrangementValidator', () => sav.snapshot());

  const wp = new WaypointManagerModel();
  wp.add({ id: '1', name: 'Home', planet: 'tatooine', x: 1, y: 2, z: 3, color: 'blue', active: true });
  assertSnapshotImmutable('WaypointManagerModel', () => wp.snapshot());

  const sui = new SuiPageRegistry();
  const suiRes = sui.apply({
    type: 'SuiCreatePageMessage',
    pageData: {
      pageId: 1,
      pageName: 'Script.msg',
      associatedObjectId: '10',
      maxRangeFromObject: 32,
      associatedLocation: { x: 1, y: 2, z: 3 },
      commands: [],
    },
  }, 0);
  assert.equal(suiRes.applied, true);
  assert.ok(sui.getPage(1));
  assertSnapshotImmutable('SuiPageRegistry', () => sui.snapshot());
  assertSnapshotImmutable('SuiPageState', () => sui.getPage(1).snapshot());

  const ex = new ExclusionIndex();
  ex.add({ id: 'e1', type: 'circle', x: 0, z: 0, radius: 10, kind: 'exclude' });
  assertSnapshotImmutable('ExclusionIndex.query', () => ex.query(0, 0));

  // UI mediators
  const tb = new ToolbarSlotModel();
  tb.setSlot(0, 0, { kind: 'command', id: 'attack', icon: 'i.dds', cooldownGroup: 'g', label: 'A' });
  assertSnapshotImmutable('ToolbarSlotModel.getSlot', () => tb.getSlot(0, 0));
  assertSnapshotImmutable('ToolbarSlotModel.getPaneSnapshot', () => tb.getPaneSnapshot(0));
  const bf = new BuffDisplayModel();
  bf.upsert({ id: 'b1', kind: 'buff', durationMs: 5000 }, { now: 0 });
  assertSnapshotImmutable('BuffDisplayModel', () => bf.getDisplay({ now: 100 }));
  const cd = new HudCooldownTracker();
  cd.start('g1', 5000, { now: 0 });
  assertSnapshotImmutable('HudCooldownTracker', () => cd.getState('g1', { now: 100 }));
  assertSnapshotImmutable('CombatTargetModel', () => new CombatTargetModel().getSnapshot());
  const sv = new SurveyToolModel();
  sv.recordSurvey({ resourceKey: 'iron', center: { x: 0, z: 0 }, points: [{ x: 1, z: 1, efficiency: 0.9 }], now: 0 });
  assertSnapshotImmutable('SurveyToolModel.getLastSurvey', () => sv.getLastSurvey());
  assertSnapshotImmutable('SurveyToolModel.getHistory', () => sv.getHistory());
  const mb = new MissionBrowserModel();
  mb.setMissions([{ key: 'm1', title: 'Hunt', type: 'destroy', reward: 500, distance: 10 }]);
  mb.select('m1');
  assertSnapshotImmutable('MissionBrowserModel.getSelected', () => mb.getSelected());
  const gr = new GuildRosterModel();
  gr.upsertMember({ key: 'm1', name: 'Alice', rank: 1, permissions: 3, online: true });
  assertSnapshotImmutable('GuildRosterModel.getMember', () => gr.getMember('m1'));
  const gcw = new GcwStatusModel();
  gcw.updateRegion('coronet', { planet: 'corellia', rebel: 60, imperial: 40, now: 100 });
  assertSnapshotImmutable('GcwStatusModel.getRegion', () => gcw.getRegion('coronet'));
  const pm = new PersistentMailModel();
  pm.upsertHeader({ key: '1', sender: 'bob', subject: 'hi', timestamp: 10, read: false });
  pm.cacheBody('1', 'hello');
  assertSnapshotImmutable('PersistentMailModel.getBody', () => pm.getBody('1'));
  assertSnapshotImmutable('AuctionBazaarModel', () => new AuctionBazaarModel().getPageView({ now: 0 }));
  assertSnapshotImmutable('CraftingSessionModel', () => new CraftingSessionModel().getSnapshot());
  assertSnapshotImmutable('GroupPartyModel', () => new GroupPartyModel().getSnapshot({ now: 0 }));
  assertSnapshotImmutable('PlanetMapModel', () => new PlanetMapModel().getVisibleLocations());
  assertSnapshotImmutable('QuestJournalModel', () => new QuestJournalModel().getSnapshot({ now: 0 }));
  assertSnapshotImmutable('CommunitySocialModel', () => new CommunitySocialModel().getFriends());
  assertSnapshotImmutable('ChatTabWindowModel', () => new ChatTabWindowModel().getTabView());
  assertSnapshotImmutable('DroidCommandModel', () => new DroidCommandModel().getSnapshot({ now: 0 }));
  assertSnapshotImmutable('LootLotteryModel', () => new LootLotteryModel().getResults({ now: 0 }));
  assertSnapshotImmutable('VendorHarvesterModel', () => new VendorHarvesterModel().getHarvesterSnapshot());
  assertSnapshotImmutable('ShipComponentModel', () => new ShipComponentModel({ chassisKey: 'x' }).getBalance());
  assertSnapshotImmutable('WeaponGroupModel', () => new WeaponGroupModel().getGroup(0));
  assertSnapshotImmutable('HyperspaceMapModel', () => new HyperspaceMapModel().getSnapshot({ now: 0 }));
  assertSnapshotImmutable('ImageDesignerModel', () => new ImageDesignerModel().getSnapshot({ now: 0 }));
  assertSnapshotImmutable('CyberneticsModel', () => new CyberneticsModel().getInstalled());
  assertSnapshotImmutable('ExpertiseRoadmapModel', () => new ExpertiseRoadmapModel().getRoadmapSummary());
  assertSnapshotImmutable('BiographyCollectionsModel', () => new BiographyCollectionsModel().getCollectionsView());
});

test('F5-516: mergeAutoDelta* and ObjectDeltaAccumulator enforce idempotency, stale rejection, and wireTag checks', () => {
  const mBase = mergeAutoDeltaMap(undefined, { kind: 'map', delta: false, revision: 1, entries: [{ key: 'a', value: 10 }] });
  const mDup = mergeAutoDeltaMap(mBase, { kind: 'map', delta: true, revision: 1, count: 1, changes: [{ cmd: 2, key: 'a', value: 99, at: 0 }] });
  assert.equal(mDup.stale, true);
  assert.equal(mDup.map.get('a'), 10);
  const mOld = mergeAutoDeltaMap(mBase, { kind: 'map', delta: true, revision: 0, count: 1, changes: [] });
  assert.equal(mOld.stale, true);
  const mGap = mergeAutoDeltaMap(mBase, { kind: 'map', delta: true, revision: 5, count: 1, changes: [{ cmd: 0, key: 'b', value: 2, at: 0 }] });
  assert.equal(mGap.gap, true);

  const sBase = mergeAutoDeltaSet(undefined, { kind: 'set', delta: false, revision: 1, values: ['x'] });
  assert.equal(mergeAutoDeltaSet(sBase, { kind: 'set', delta: true, revision: 1, count: 1, changes: [] }).stale, true);

  const vBase = mergeAutoDeltaVector(undefined, { kind: 'vector', delta: false, revision: 2, values: ['v1'] });
  assert.equal(mergeAutoDeltaVector(vBase, { kind: 'vector', delta: true, revision: 1, count: 1, changes: [] }).stale, true);
  assert.equal(mergeAutoDeltaVector(vBase, { kind: 'vector', delta: true, revision: 2, count: 1, changes: [] }).stale, true);

  const acc = new ObjectDeltaAccumulator();
  const baseMsg = { supported: true, target: '10', wireTag: 0x4352454f, tagName: 'CREO', packageId: 3, fields: { hp: 100 } };
  assert.equal(acc.apply(baseMsg), true);
  assert.equal(acc.apply({ ...baseMsg, wireTag: 0x54414e4f, tagName: 'TANO' }), false);
  assert.equal(acc.getObject('10').fields.hp, 100);
});

test('F5-516: deterministic parity engines never call Math.random, Date.now, or performance.now', () => {
  const origRandomDesc = Object.getOwnPropertyDescriptor(Math, 'random');
  const origDateNowDesc = Object.getOwnPropertyDescriptor(Date, 'now');
  const origPerfNowDesc = globalThis.performance
    ? Object.getOwnPropertyDescriptor(globalThis.performance, 'now')
    : undefined;
  Object.defineProperty(Math, 'random', {
    configurable: true,
    writable: true,
    value: () => { throw new Error('Math.random forbidden'); },
  });
  Object.defineProperty(Date, 'now', {
    configurable: true,
    writable: true,
    value: () => { throw new Error('Date.now forbidden'); },
  });
  if (globalThis.performance) {
    Object.defineProperty(globalThis.performance, 'now', {
      configurable: true,
      value: () => { throw new Error('performance.now forbidden'); },
    });
  }
  try {
    checkPostureTransition(0, 1);
    decodeStateBitmask(1n << 40n);
    decodePvpFlags(0xff);
    classifyConLevel(10, 12);
    computeHamPoolState(50, 100, 10);

    const w = new ArchiveWriter();
    w.u32(42); w.f32(1.5); w.i64(99n);
    const r = new ArchiveReader(w.toUint8Array());
    assert.equal(r.u32(), 42);

    const form = buildIffForm('TEST', [buildIffChunk('DATA', new Uint8Array([1, 2]))]);
    assert.equal(validateIffStructure(form).ok, true);
    assert.equal(parseStfTable(encodeStfTable([{ id: 1, key: 'a', value: 'b' }])).ok, true);
    assert.equal(formatStfToken(new Map([['a', 'hi %TT']]), 'a', { TT: 'there' }), 'hi there');

    const seeder = new DeterministicFloraSeeder({ profile: 'historical' });
    const a = seeder.seedChunk({ cx: 0, cz: 0, chunkWidth: 64, worldSeed: 42, baseCount: 10, families: [{ id: 1, weight: 1 }] });
    const b = seeder.seedChunk({ cx: 0, cz: 0, chunkWidth: 64, worldSeed: 42, baseCount: 10, families: [{ id: 1, weight: 1 }] });
    assert.deepEqual(a, b);

    const clk = new EnvironmentClock();
    clk.applyServerTime({ timeSeconds: 500 });
    clk.advance(10);
    clk.sample();

    const cd = new HudCooldownTracker();
    cd.start('g', 1000, { now: 0 });
    assert.equal(cd.isReady('g', { now: 500 }), false);
    cd.prune(2000);
    const bf = new BuffDisplayModel();
    bf.upsert({ id: 'b', durationMs: 1000 }, { now: 0 });
    bf.getDisplay({ now: 100 });
    bf.prune(2000);
  } finally {
    if (origRandomDesc) Object.defineProperty(Math, 'random', origRandomDesc);
    else delete Math.random;
    if (origDateNowDesc) Object.defineProperty(Date, 'now', origDateNowDesc);
    else delete Date.now;
    if (globalThis.performance) {
      if (origPerfNowDesc) Object.defineProperty(globalThis.performance, 'now', origPerfNowDesc);
      else delete globalThis.performance.now;
    }
  }
});

test('F5-516: 5,000 add+remove cycles leave zero orphan leaks across stateful parity models', () => {
  const store = new ParityEntityStore({ maxEntities: 10000 });
  for (let i = 1; i <= 5000; i += 1) {
    const p = String(10000 + i);
    const c = String(20000 + i);
    store.spawn({ id: p, template: 't.iff', cellId: String(i % 20), position: { x: i, y: 0, z: i } });
    store.spawn({ id: c, template: 't.iff', cellId: String(i % 20), position: { x: i, y: 0, z: i }, parentId: p });
    store.destroy(c);
    store.destroy(p);
    store.evictDestroyed();
  }
  assert.deepEqual(
    { total: store.stats().totalStored, cells: store.stats().cellCount, parents: store.stats().parentBuckets },
    { total: 0, cells: 0, parents: 0 },
  );

  const ex = new ExclusionIndex();
  for (let i = 0; i < 5000; i += 1) {
    ex.add({ id: `ex_${i}`, type: 'circle', x: i * 10, z: i * 10, radius: 5, kind: 'exclude' });
    ex.remove(`ex_${i}`);
  }
  assert.equal(ex.stats().shapeCount, 0);
  assert.equal(ex.stats().cellCount, 0);
  assert.equal(ex.stats().oversizedCount, 0);

  const ws = new WorldSpatialIndex();
  for (let i = 0; i < 5000; i += 1) {
    ws.addNode({ id: `n_${i}`, position: [i * 10, 0, i * 10], radius: 5 });
    ws.removeNode(`n_${i}`);
    ws.addArea({ areaIndex: i, areaName: `a_${i}`, rect: [i * 10, i * 10, i * 10 + 20, i * 10 + 20] });
    ws.removeArea(i);
  }
  assert.equal(ws.stats().nodeCount, 0);
  assert.equal(ws.stats().areaCount, 0);
  assert.equal(ws.stats().cellCount, 0);
  assert.equal(ws.stats().homeCellCount, 0);
  assert.equal(ws.stats().areaCellCount, 0);

  const acc = new ObjectDeltaAccumulator({ maxObjects: 10000 });
  for (let i = 1; i <= 5000; i += 1) {
    acc.apply({ supported: true, target: String(i), wireTag: 1, tagName: 'CREO', packageId: 3, fields: { hp: i } });
    acc.removeObject(String(i));
  }
  assert.equal(acc.listObjectIds().length, 0);

  const sui = new SuiPageRegistry({ maxPages: 10000 });
  for (let i = 1; i <= 5000; i += 1) {
    assert.equal(sui.apply({
      type: 'SuiCreatePageMessage',
      pageData: {
        pageId: i,
        pageName: 'Script.msg',
        associatedObjectId: '10',
        maxRangeFromObject: 32,
        associatedLocation: { x: 0, y: 0, z: 0 },
        commands: [],
      },
    }, i).applied, true);
    assert.equal(sui.apply({ type: 'SuiForceClosePage', clientPageId: i }, i).closed, true);
  }
  assert.equal(sui.size, 0);

  const cr = new ChatRoomStateModel();
  for (let i = 1; i <= 5000; i += 1) {
    cr.apply({
      type: 'ChatRoomData', id: i, roomType: 0, moderated: false, path: `SWG.t.r${i}`,
      owner: { gameCode: 'SWG', cluster: 't', name: 'o' },
      creator: { gameCode: 'SWG', cluster: 't', name: 'c' },
      title: 'R', moderators: [], invitees: [],
    });
    cr.apply({ type: 'ChatOnDestroyRoom', roomId: i, result: 0 });
  }
  assert.equal(cr.snapshot().roomCount, 0);

  const cvm = new ContainerViewModel();
  for (let i = 1; i <= 5000; i += 1) {
    cvm.open({ id: String(i), capacity: 10, slot: -1 });
    cvm.close(String(i));
  }
  assert.equal(cvm.snapshot().length, 0);

  const cq = new CommandQueueModel();
  for (let i = 1; i <= 5000; i += 1) {
    cq.enqueue({ sequenceId: i, commandName: 'attack', commandHash: 1, targetId: '10', params: '' });
    cq.remove({ sequenceId: i, cooldownGroup: i % 10, maxTime: 0.1 }, i);
  }
  assert.equal(cq.snapshot(10000).size, 0);
  assert.equal(cq.snapshot(10000).cooldowns.length, 0);

  const wp = new WaypointManagerModel();
  const sav = new SlotArrangementValidator();
  const bf = new BuffDisplayModel();
  const cd = new HudCooldownTracker();
  const gp = new GroupPartyModel();
  const gr = new GuildRosterModel();
  const pm = new PlanetMapModel();
  const qj = new QuestJournalModel();
  const csm = new CommunitySocialModel();
  const mail = new PersistentMailModel();
  const ct = new CombatEffectTracker();
  for (let i = 1; i <= 5000; i += 1) {
    const id = String(i);
    wp.add({ id, name: 'w', planet: 'tatooine', x: i, y: 0, z: i, color: 'blue', active: false });
    wp.remove(id);
    sav.assign(id, ['chest']);
    sav.unequip(id);
    bf.upsert({ id: `b_${i}`, kind: 'buff', durationMs: 1000 }, { now: i });
    bf.remove(`b_${i}`);
    cd.start(`g_${i}`, 1000, { now: i });
    cd.clear(`g_${i}`);
    gp.addMember({ key: `m_${i}`, name: 'A' });
    gp.removeMember(`m_${i}`);
    gr.upsertMember({ key: `g_${i}`, name: 'A', rank: 1, permissions: 1, online: true });
    gr.removeMember(`g_${i}`);
    pm.upsertLocation({ key: `l_${i}`, name: 'L', category: 'city', x: i, z: i });
    pm.removeLocation(`l_${i}`);
    qj.upsertQuest({ key: `q_${i}`, title: 'Q', tasks: [] });
    qj.removeQuest(`q_${i}`);
    csm.addFriend(`f_${i}`);
    csm.removeFriend(`f_${i}`);
    csm.addIgnore(`i_${i}`);
    csm.removeIgnore(`i_${i}`);
    mail.upsertHeader({ key: `ml_${i}`, sender: 'a', subject: 's', timestamp: i, read: false });
    mail.cacheBody(`ml_${i}`, 'body');
    mail.deleteMessage(`ml_${i}`);
    ct.apply({ type: 'PlayClientEffectObjectMessage', objectId: id, label: 'fx', file: 'a.cef', hardpoint: 'hp' });
    ct.apply({ type: 'StopClientEffectObjectByLabelMessage', objectId: id, label: 'fx', softTerminate: false });
  }
  assert.equal(wp.list().length, 0);
  assert.equal(Object.keys(sav.snapshot().items).length, 0);
  assert.equal(Object.keys(sav.snapshot().slots).length, 0);
  assert.equal(bf.size, 0);
  assert.equal(cd.size, 0);
  assert.equal(gp.getSnapshot({ now: 0 }).members.length, 0);
  assert.equal(gr.query().length, 0);
  assert.equal(pm.getVisibleLocations().length, 0);
  assert.deepEqual(qj.getSnapshot({ now: 0 }).active, []);
  assert.equal(csm.getFriends().length, 0);
  assert.equal(csm.getIgnored().length, 0);
  assert.equal(mail.list().length, 0);
  assert.equal(ct.getActiveEffects().length, 0);
});
