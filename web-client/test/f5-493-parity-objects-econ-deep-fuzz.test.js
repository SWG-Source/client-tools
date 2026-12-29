import test from 'node:test';
import assert from 'node:assert/strict';

import { LoginError, opcode } from '../lib/login.js';
import {
  OBJECT_TAGS,
  VECTOR_DELTA_CMDS,
  ObjectDeltaAccumulator,
  mergeAutoDeltaVector,
  parseBaselinesMessage,
  parseDeltasMessage,
  parseObjectMessage,
} from '../lib/parity/object-baselines.js';
import { parseExtObjectMessage } from '../lib/parity/object-baselines-ext.js';
import { parseShipDeltasMessage, parseShipObjectMessage } from '../lib/parity/object-baselines-ship.js';
import { ParityEntityStore } from '../lib/parity/world-entity-store.js';
import { TradeSession, parseTradeMessage } from '../lib/parity/trade-messages.js';
import {
  BazaarSurveyModel,
  parseEconomyMessage,
} from '../lib/parity/economy-messages.js';
import {
  GalaxyMapTravelModel,
  parseGalaxyMessage,
} from '../lib/parity/galaxy-messages.js';

function isLoginProtocolError(err) {
  return err instanceof LoginError && err.code === 'protocol';
}

function buildBaselineEnvelope(wireTag, packageId, payload, cmdName = 'BaselinesMessage', target = 1n) {
  const buf = Buffer.alloc(6 + 8 + 4 + 1 + 4 + payload.length);
  let pos = 0;
  pos = buf.writeUInt16LE(5, pos);
  pos = buf.writeUInt32LE(opcode(cmdName), pos);
  pos = buf.writeBigInt64LE(target, pos);
  buf.write(wireTag, pos, 'ascii');
  pos += 4;
  pos = buf.writeUInt8(packageId, pos);
  pos = buf.writeUInt32LE(payload.length, pos);
  payload.copy(buf, pos);
  return buf;
}

function offsetUint8(buf, pad = 5) {
  const backing = new Uint8Array(pad + buf.length + 7);
  backing.fill(0xaa);
  backing.set(buf, pad);
  return backing.subarray(pad, pad + buf.length);
}

// ---------------------------------------------------------------------------
// 1. object-baselines.js
// ---------------------------------------------------------------------------

test('F5-493: readBitArray rejects numInUseBytes smaller than ceil(numInUseBits/8)', () => {
  // PLAY package 3 field 16 is 'collections' (readBitArray).
  // Build a DeltasMessage with 1 field update at index 16 (collections)
  const payload = Buffer.alloc(2 + 2 + 4 + 4 + 1);
  payload.writeUInt16LE(1, 0); // field count
  payload.writeUInt16LE(16, 2); // collections index
  payload.writeInt32LE(1, 4); // numInUseBytes = 1
  payload.writeInt32LE(0x7fffffff, 8); // numInUseBits = 2^31 - 1 (impossible in 1 byte!)
  payload.writeUInt8(0xff, 12);

  const pkt = buildBaselineEnvelope(OBJECT_TAGS.PLAY, 3, payload, 'DeltasMessage');
  assert.throws(() => parseDeltasMessage(pkt), isLoginProtocolError);
});

test('F5-493: decodeAutoDeltaSet delta mode rejects count > remaining bytes before allocation', () => {
  // TANO package 3 field 7 is 'components' (decodeAutoDeltaSet int32).
  // Claim count = 4096 with 0 bytes remaining.
  const payload = Buffer.alloc(2 + 2 + 4 + 4);
  payload.writeUInt16LE(1, 0); // 1 field
  payload.writeUInt16LE(7, 2); // components
  payload.writeUInt32LE(4096, 4); // count = 4096
  payload.writeUInt32LE(1, 8); // revision = 1

  const pkt = buildBaselineEnvelope(OBJECT_TAGS.TANO, 3, payload, 'DeltasMessage');
  assert.throws(() => parseDeltasMessage(pkt), isLoginProtocolError);
});

test('F5-493: mergeAutoDeltaVector enforces maxCount on baseline and SETALL', () => {
  const big = Array.from({ length: 100 }, (_, i) => i);
  const base = mergeAutoDeltaVector(
    undefined,
    { kind: 'vector', delta: false, revision: 1, values: big },
    { maxCount: 16 },
  );
  assert.equal(base.values.length, 16);

  const setAll = mergeAutoDeltaVector(
    base,
    {
      kind: 'vector',
      delta: true,
      revision: 2,
      count: 1,
      changes: [{ cmd: VECTOR_DELTA_CMDS.SETALL, size: 100, values: big, at: 0 }],
    },
    { maxCount: 16 },
  );
  assert.equal(setAll.values.length, 16);
});

test('F5-493: ObjectDeltaAccumulator handles circular/deep values and null-proto IDs without crashing', () => {
  const acc = new ObjectDeltaAccumulator();
  const circular = { name: 'loop' };
  circular.self = circular;
  acc.apply({
    target: '10',
    wireTag: OBJECT_TAGS.CREO,
    tagName: 'CREO',
    packageId: 1,
    supported: true,
    fields: { circ: circular },
  });
  const got = acc.getObject('10');
  assert.equal(got.fields.circ.name, 'loop');
  assert.equal(got.fields.circ.self, null);

  let deep = { leaf: true };
  for (let i = 0; i < 60; i += 1) deep = { child: deep };
  acc.apply({
    target: '11',
    wireTag: OBJECT_TAGS.CREO,
    tagName: 'CREO',
    packageId: 1,
    supported: true,
    fields: { deep },
  });
  assert.notEqual(acc.getObject('11'), null);

  assert.equal(acc.getObject(Object.create(null)), null);
  assert.equal(acc.removeObject(Object.create(null)), false);
  assert.equal(acc.apply({ target: Object.create(null), wireTag: OBJECT_TAGS.CREO, supported: true, fields: {} }), false);
});

test('F5-493: null/non-Buffer/offset-Uint8Array fuzz across all object and message dispatchers', () => {
  const dispatchers = [
    parseBaselinesMessage,
    parseDeltasMessage,
    parseObjectMessage,
    parseExtObjectMessage,
    parseShipObjectMessage,
    parseTradeMessage,
    parseEconomyMessage,
    parseGalaxyMessage,
  ];
  for (const fn of dispatchers) {
    for (const bad of [null, undefined, 0, 'str', {}, [], new ArrayBuffer(16)]) {
      assert.throws(() => fn(bad), isLoginProtocolError);
    }
    const shortView = offsetUint8(Buffer.from([1, 2, 3]), 3);
    assert.throws(() => fn(shortView), isLoginProtocolError);
    const unknown = Buffer.alloc(10);
    unknown.writeUInt16LE(1, 0);
    unknown.writeUInt32LE(0xdeadbeef, 2);
    try {
      const res = fn(offsetUint8(unknown, 5));
      assert.ok(res === null || res === undefined);
    } catch (err) {
      assert.ok(isLoginProtocolError(err), `Unexpected error from ${fn.name}: ${err}`);
    }
  }
});

// ---------------------------------------------------------------------------
// 2. object-baselines-ship.js
// ---------------------------------------------------------------------------

test('F5-493: parseShipDeltasMessage rejects map delta cmdCount exceeding minEntryBytes budget', () => {
  // SHIP package 6 field 13 is 'effectsMap' (minEntryBytes = 20, cmd+entry >= 21 bytes).
  // Claim cmdCount = 100 with only 100 bytes of filler remaining (needs >= 2100 bytes).
  const payload = Buffer.alloc(2 + 2 + 4 + 4 + 100);
  payload.writeUInt16LE(1, 0); // 1 field
  payload.writeUInt16LE(13, 2); // effectsMap index on SHIP pkg 6
  payload.writeUInt32LE(100, 4); // cmdCount = 100
  payload.writeUInt32LE(1, 8); // baselineCommandCount = 1
  const pkt = buildBaselineEnvelope('PIHS', 6, payload, 'DeltasMessage');
  assert.throws(() => parseShipDeltasMessage(pkt), isLoginProtocolError);
});

// ---------------------------------------------------------------------------
// 3. world-entity-store.js
// ---------------------------------------------------------------------------

test('F5-493: ParityEntityStore enforces NaN-safe constructor caps and query limits', () => {
  const store = new ParityEntityStore({
    maxEntities: NaN,
    maxDepth: NaN,
    maxChildren: NaN,
  });
  const stats = store.stats();
  assert.equal(Number.isInteger(stats.maxEntities) && stats.maxEntities > 0, true);

  // Verify default finite query limit rejects NaN bypass and doesn't return []
  store.spawn({ id: '1', position: { x: 0, y: 0, z: 0 }, cell: '0' });
  store.spawn({ id: '2', position: { x: 1, y: 0, z: 0 }, cell: '0' });
  assert.equal(store.queryInCell('0', { limit: NaN }).length, 2);
  assert.equal(store.queryInRadius({ x: 0, z: 0, radius: 10, cell: '0', limit: NaN }).length, 2);
});

test('F5-493: ParityEntityStore canonicalizes IDs, rejects BigInt overflow, zero-aliases, and out-of-order cycles', () => {
  const store = new ParityEntityStore();

  // BigInt overflow & oversized string IDs rejected
  assert.deepEqual(store.spawn({ id: 10n ** 1000n }), { ok: false, reason: 'invalidId' });
  assert.deepEqual(store.spawn({ id: 1n << 64n }), { ok: false, reason: 'invalidId' });
  assert.deepEqual(store.spawn({ id: '99999999999999999999' }), { ok: false, reason: 'invalidId' });
  assert.deepEqual(store.spawn({ id: -(1n << 64n) }), { ok: false, reason: 'invalidId' });

  // Zero-aliases rejected as entity IDs
  assert.deepEqual(store.spawn({ id: '00' }), { ok: false, reason: 'invalidId' });
  assert.deepEqual(store.spawn({ id: '-0' }), { ok: false, reason: 'invalidId' });

  // Leading-zero self-cycle rejected & canonicalized
  assert.deepEqual(store.spawn({ id: '1', parent: '01' }), { ok: false, reason: 'cycle' });
  assert.equal(store.spawn({ id: '007' }).id, '7');
  assert.notEqual(store.snapshotEntity('7'), null);

  // Out-of-order 2-node cycle: A spawns under missing P, then P tries to spawn under A
  assert.equal(store.spawn({ id: '10', parent: '20' }).ok, true);
  assert.deepEqual(store.spawn({ id: '20', parent: '10' }), { ok: false, reason: 'cycle' });
  assert.equal(store.snapshotEntity('20'), null);
});

test('F5-493: ParityEntityStore applyMotion does not partially mutate sequence or parent on failure', () => {
  const store = new ParityEntityStore();
  store.spawn({ id: '1', position: { x: 0, y: 0, z: 0 }, cell: '0' });
  store.spawn({ id: '2', position: { x: 0, y: 0, z: 0 }, cell: '0' });
  assert.equal(store.applyMotion('1', { sequence: 5, position: { x: 1, y: 0, z: 0 } }).ok, true);

  // Fails on invalidCell AFTER parent & sequence would otherwise have been mutated
  const badCell = store.applyMotion('1', {
    sequence: 10,
    position: { x: 5, y: 0, z: 0 },
    parent: '2',
    cell: 'not_an_id',
  });
  assert.deepEqual(badCell, { ok: false, reason: 'invalidCell' });
  const snap1 = store.snapshotEntity('1');
  assert.equal(snap1.sequence, 5);
  assert.equal(snap1.parent, '0');
  assert.equal(store.getChildren('2').length, 0);

  // Fails on cycle AFTER sequence would otherwise have been mutated
  const badCycle = store.applyMotion('1', {
    sequence: 20,
    position: { x: 9, y: 0, z: 0 },
    parent: '1',
  });
  assert.deepEqual(badCycle, { ok: false, reason: 'cycle' });
  assert.equal(store.snapshotEntity('1').sequence, 5);

  // Fails with null options gracefully without throwing TypeError
  assert.equal(store.spawn(null).ok, false);
  assert.equal(store.applyMotion('1', null).ok, true);
  assert.deepEqual(store.queryInRadius(null), []);
  assert.doesNotThrow(() => new ParityEntityStore(null));
});

test('F5-493: ParityEntityStore setSubsystem merge does not pollute prototype', () => {
  const store = new ParityEntityStore();
  store.spawn({ id: '50' });
  store.setSubsystem('50', 'details', { a: 1 });
  const evil = JSON.parse('{"__proto__":{"polluted":true},"b":2}');
  store.setSubsystem('50', 'details', evil, { merge: true });
  const got = store.getSubsystem('50', 'details');
  assert.equal(got.polluted, undefined);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf(got), Object.prototype);
  assert.equal(got.a, 1);
  assert.equal(got.b, 2);
});

// ---------------------------------------------------------------------------
// 4. trade-messages.js
// ---------------------------------------------------------------------------

test('F5-493: TradeSession handles null options and enforces maxItems cap', () => {
  assert.doesNotThrow(() => new TradeSession(null));
  const session = new TradeSession({ selfId: '1', maxItems: 5 });
  session.applyServerMessage({ type: 'BeginTradeMessage', playerId: '2' });
  for (let i = 1; i <= 5; i += 1) {
    session.addSelfItem(String(i));
  }
  assert.throws(() => session.addSelfItem('6'), LoginError);
  for (let i = 10; i < 15; i += 1) {
    session.applyServerMessage({ type: 'AddItemMessage', itemId: String(i) });
  }
  assert.throws(
    () => session.applyServerMessage({ type: 'AddItemMessage', itemId: '16' }),
    LoginError,
  );
  assert.equal(session.snapshot().selfItems.length, 5);
  assert.equal(session.snapshot().otherItems.length, 5);
});

// ---------------------------------------------------------------------------
// 5. economy-messages.js
// ---------------------------------------------------------------------------

test('F5-493: BazaarSurveyModel resists bad resourceId, NaN survey floats, malformed messages, and bounds caches', () => {
  const model = new BazaarSurveyModel({ maxDetails: 10, maxVendors: 10 });

  // Non-numeric resourceId in sort must not throw SyntaxError
  assert.doesNotThrow(() => {
    model.apply({
      type: 'ResourceListForSurveyMessage',
      surveyType: 'mineral',
      surveyToolId: '1',
      data: [
        { resourceName: 'iron', resourceId: 'not-a-bigint', parentClassName: 'metal' },
        { resourceName: 'iron', resourceId: '', parentClassName: 'metal' },
        { resourceName: 'iron', resourceId: '42', parentClassName: 'metal' },
      ],
    });
  });

  // NaN / Infinity / extreme ±1e308 survey samples must be rejected with protocol LoginError
  assert.throws(
    () =>
      model.apply({
        type: 'SurveyMessage',
        data: [{ location: { x: NaN, y: 0, z: 0 }, efficiency: 0.5 }],
      }),
    isLoginProtocolError,
  );
  assert.throws(
    () =>
      model.apply({
        type: 'SurveyMessage',
        data: [{ location: { x: 0, y: 0, z: Infinity }, efficiency: 0.5 }],
      }),
    isLoginProtocolError,
  );
  model.apply({
    type: 'SurveyMessage',
    data: [
      { location: { x: -1e308, y: 0, z: 0 }, efficiency: 0.2 },
      { location: { x: 1e308, y: 0, z: 0 }, efficiency: 0.8 },
    ],
  });
  const survey = model.getSurvey();
  assert.equal(Number.isFinite(survey.center.x), true);

  // Malformed message fields throw LoginError('protocol'), never TypeError
  for (const badMsg of [
    { type: 'AuctionQueryHeadersResponseMessage', auctionData: null },
    { type: 'GetAuctionDetailsResponse', details: null },
    { type: 'CommoditiesItemTypeListResponse', version: 'v1', itemTypes: null },
    { type: 'CommoditiesResourceTypeListResponse', version: 'v2', resourceTypes: [{ resourceClassCrc: 1, names: [null] }] },
    { type: 'SurveyMessage', data: null },
    { type: 'ResourceListForSurveyMessage', data: null },
  ]) {
    assert.throws(() => model.apply(badMsg), isLoginProtocolError);
  }

  // Bounded #detailsById and #vendorsById
  for (let i = 0; i < 40; i += 1) {
    model.apply({
      type: 'GetAuctionDetailsResponse',
      details: {
        itemId: String(100 + i),
        userDescription: 'd',
        propertyList: [],
        templateName: 't',
        appearanceString: 'a',
      },
    });
    model.apply({
      type: 'IsVendorOwnerResponseMessage',
      containerId: String(200 + i),
      marketName: 'm',
      ownerResult: 0,
      ownerResultName: 'vor_IsOwner',
      result: 0,
      resultName: 'ar_OK',
      maxPageSize: 10,
    });
  }
  assert.equal(model.snapshot().detailsCount, 10);
  assert.equal(model.getVendorOwnership('200'), null);
  assert.notEqual(model.getVendorOwnership('239'), null);
});

// ---------------------------------------------------------------------------
// 6. galaxy-messages.js
// ---------------------------------------------------------------------------

test('F5-493: GalaxyMapTravelModel avoids circle overflow misclassification, preserves state on bad messages, and bounds caches', () => {
  const model = new GalaxyMapTravelModel({ maxEntries: 8 });

  // Huge finite circle radius must NOT misclassify distant points (2x outside) as inside
  model.apply({
    type: 'MessageRegionListCircleResponse',
    shape: 'circle',
    name: 'huge',
    planet: 'tatooine',
    worldX: 0,
    worldZ: 0,
    pvp: 0,
    buildable: 0,
    spawnable: 0,
    mission: 0,
    municipal: 0,
    geographical: 0,
    minDifficulty: 0,
    maxDifficulty: 0,
    radius: 1e200,
  });
  assert.equal(model.regionsContaining('tatooine', 2e200, 0).length, 0);
  assert.equal(model.regionsContaining('tatooine', 5e199, 0).length, 1);

  // Infinity radius must NOT match
  model.apply({
    type: 'MessageRegionListCircleResponse',
    shape: 'circle',
    name: 'inf',
    planet: 'naboo',
    worldX: 0,
    worldZ: 0,
    radius: Infinity,
  });
  assert.equal(model.regionsContaining('naboo', 0, 0).length, 0);

  // Same for GCW regions
  const gcwMap = new Map([
    ['tatooine', new Map([['r1', { x: 0, z: 0, size: 1e200 }]])],
  ]);
  model.apply({ type: 'GcwRegionsRsp', regions: gcwMap });
  assert.equal(model.gcwRegionsContaining('tatooine', 2e200, 0).length, 0);
  assert.equal(model.gcwRegionsContaining('tatooine', 5e199, 0).length, 1);

  // Preserves existing #specificLocations if invalid entries arrives
  model.apply({
    type: 'GetSpecificMapLocationsResponseMessage',
    entries: [{ planetName: 'tatooine', location: { locationId: '1', locationName: 'x', x: 0, y: 0, category: 0, subCategory: 0, flags: 0 } }],
  });
  assert.equal(model.apply({ type: 'GetSpecificMapLocationsResponseMessage', entries: null }), false);
  assert.notEqual(model.getSpecificMapLocation('tatooine'), null);

  // Rejects mismatched PlanetTravelPointListResponse & invalid maps without throwing TypeError
  assert.equal(
    model.apply({
      type: 'PlanetTravelPointListResponse',
      planetName: 'tatooine',
      travelPointNameList: ['a', 'b'],
      travelPointPointList: [{ x: 0, y: 0, z: 0 }],
      travelPointCostList: [10],
      travelPointInterplanetaryList: [true],
    }),
    false,
  );
  assert.equal(model.apply({ type: 'GcwRegionsRsp', regions: null }), false);
  assert.equal(model.apply({ type: 'GcwGroupsRsp', groups: null }), false);
  assert.equal(model.apply({ type: 'PopulateMissionBrowserMessage', missions: null }), false);
  assert.equal(model.apply({ type: 'WhoListMessage::MESSAGE_TYPE', data: null }), false);

  // Null-proto ID lookup must not throw TypeError
  assert.equal(model.getGuild(Object.create(null)), null);
  assert.equal(model.getCellPermission(Object.create(null)), null);

  // Bounded caches
  for (let i = 0; i < 30; i += 1) {
    model.apply({ type: 'GuildResponseMessage', targetId: String(i), guildName: 'g', memberTitle: 'm' });
    model.apply({ type: 'UpdateCellPermissionMessage', target: String(i), allowed: true });
  }
  assert.equal(model.snapshot().guildCount, 8);
  assert.equal(model.snapshot().cellPermissionCount, 8);
});

test('F5-493: parseGcwGroupsRsp enforces total nested map entries cap', () => {
  // 5 outer planets * 14000 inner entries = 70000 > MAX_TOTAL_MAP_ENTRIES (65536)
  // Minimum inner entry: 2-byte empty string + 4-byte int = 6 bytes.
  const parts = [];
  const hdr = Buffer.alloc(6 + 4);
  hdr.writeUInt16LE(2, 0);
  hdr.writeUInt32LE(opcode('GcwGroupsRsp'), 2);
  hdr.writeUInt32LE(5, 6);
  parts.push(hdr);
  for (let i = 0; i < 5; i += 1) {
    const outer = Buffer.alloc(2 + 4);
    outer.writeUInt16LE(0, 0);
    outer.writeUInt32LE(14000, 2);
    parts.push(outer);
    const inner = Buffer.alloc(14000 * 6);
    parts.push(inner);
  }
  const pkt = Buffer.concat(parts);
  assert.throws(() => parseGalaxyMessage(pkt), isLoginProtocolError);
});
