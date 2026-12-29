import test from 'node:test';
import assert from 'node:assert/strict';

import { LoginError, opcode } from '../lib/login.js';
import * as charMsg from '../lib/parity/character-messages.js';
import * as clientMisc from '../lib/parity/client-misc-messages.js';
import * as clientReq from '../lib/parity/client-request-messages.js';
import * as envMsg from '../lib/parity/environment-messages.js';
import * as galaxyMsg from '../lib/parity/galaxy-messages.js';
import * as gameplay from '../lib/parity/gameplay-workflows.js';
import * as groundKin from '../lib/parity/ground-kinematics.js';
import * as hudMsg from '../lib/parity/hud-messages.js';
import * as iff from '../lib/parity/iff-format-helpers.js';
import * as loginCentral from '../lib/parity/login-central-messages.js';
import * as loginSession from '../lib/parity/login-session-messages.js';
import * as baselinesExt from '../lib/parity/object-baselines-ext.js';
import * as baselinesShip from '../lib/parity/object-baselines-ship.js';
import * as baselines from '../lib/parity/object-baselines.js';
import * as spaceMath from '../lib/parity/space-flight-math.js';
import * as archive from '../lib/parity/swg-archive-codecs.js';
import * as terrainFlora from '../lib/parity/terrain-flora-water.js';
import * as terrainMath from '../lib/parity/terrain-math.js';
import * as tutHolo from '../lib/parity/tutorial-holocron-messages.js';
import * as entityStore from '../lib/parity/world-entity-store.js';
import * as worldTier0 from '../lib/parity/world-tier0.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assertLoginError(fn, code, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === code,
    `${label}: expected LoginError('${code}')`,
  );
}

function nonByteViews() {
  const buf = new ArrayBuffer(64);
  return [
    new Int8Array(buf),
    new Uint8ClampedArray(buf),
    new Int16Array(buf),
    new Uint16Array(buf),
    new Int32Array(buf),
    new Uint32Array(buf),
    new Float32Array(buf),
    new Float64Array(buf),
    new DataView(buf),
  ];
}

function makeSparse(len) {
  return new Array(len);
}

function makePacketHeader(name, memberCount, payload = Buffer.alloc(0)) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(memberCount, 0);
  header.writeUInt32LE(opcode(name), 2);
  return Buffer.concat([header, payload]);
}

const LONE_SURROGATES = ['\uD800', '\uDC00', 'ok\uD800tail', 'head\uDC00', '\uDC00\uD800'];
const SYM = Symbol('f5-686');
const NULL_PROTO = Object.create(null);

test('F5-686: lone UTF-16 surrogates rejected across remaining wire codecs', () => {
  for (const bad of LONE_SURROGATES) {
    assertLoginError(() => clientReq.encodeGetMapLocationsMessage({ planetName: bad }), 'invalid', 'clientReq text');
    assertLoginError(() => clientReq.encodeCancelTicketMessage({ ticketId: 1, comment: bad }), 'invalid', 'clientReq wide');
    assertLoginError(() => clientReq.encodeClientCreateCharacter({
      characterName: bad, templateName: 't', startingLocation: 's', profession: 'p',
    }), 'invalid', 'clientReq ClientCreateCharacter wide');

    assertLoginError(() => hudMsg.encodeExecuteConsoleCommand({ command: bad }), 'invalid', 'hud text');
    assertLoginError(() => hudMsg.encodeCommPlayerPayload({ senderId: '1', text: bad }), 'invalid', 'hud wide');

    assertLoginError(() => loginCentral.encodeLoginClientId({ id: bad, key: '', version: '1' }), 'invalid', 'loginCentral text');
    assertLoginError(() => loginCentral.encodeClientCreateCharacterFailed({
      name: bad, errorMessage: { table: 't', textIndex: 0, text: 'x' },
    }), 'invalid', 'loginCentral wide');

    assertLoginError(() => loginSession.encodeSetSessionKey(bad), 'invalid', 'loginSession SetSessionKey');
    assertLoginError(() => loginSession.encodeLoginIncorrectClientId({ serverId: bad }), 'invalid', 'loginSession serverId');
    assertLoginError(() => loginSession.encodeLoginClientToken({
      token: new Uint8Array([1]), stationId: 1, username: bad,
    }), 'invalid', 'loginSession username');

    assertLoginError(() => tutHolo.encodeNewbieTutorialRequest({ request: bad }), 'invalid', 'tutHolo request');
    assertLoginError(() => tutHolo.encodeOpenHolocronToPageMessage({ page: bad }), 'invalid', 'tutHolo page');

    // Already-hardened client-misc-messages still rejects lone surrogates.
    assertLoginError(() => clientMisc.encodeRequestCategoriesMessage({ language: bad }), 'invalid', 'clientMisc text');
    assertLoginError(() => clientMisc.encodeSearchKnowledgeBaseMessage({ searchString: bad }), 'invalid', 'clientMisc wide');
  }

  // Valid surrogate pairs remain accepted.
  const emoji = 'hi \u{1F680}!';
  assert.equal(hudMsg.parseCommPlayerPayload(hudMsg.encodeCommPlayerPayload({ senderId: '42', text: emoji })).text, emoji);
  assert.equal(loginSession.parseSetSessionKey(loginSession.encodeSetSessionKey(emoji)).sessionKey, emoji);
  assert.equal(tutHolo.parseOpenHolocronToPageMessage(tutHolo.encodeOpenHolocronToPageMessage({ page: emoji })).page, emoji);
  assert.equal(clientReq.parseCancelTicketMessage(clientReq.encodeCancelTicketMessage({ ticketId: 7, comment: emoji })).comment, emoji);
  assert.equal(loginCentral.parseClientRandomNameRequest(loginCentral.encodeClientRandomNameRequest({ creatureTemplate: emoji })).creatureTemplate, emoji);
});

test('F5-686: sparse array holes rejected cleanly in wire encoders and archive helpers', () => {
  const hole = makeSparse(1);
  const partialHole = [{ attributeNameCrc: 1, requiredAttribute: false, comparison: 0, intMin: 0, intMax: 1 }, ,];

  assertLoginError(() => clientReq.encodeAuctionQueryHeadersMessage({
    locationSearchType: 0, requestId: 1, searchType: 0, itemType: 0,
    itemTypeExactMatch: false, itemTemplateId: 0,
    priceFilterMin: 0, priceFilterMax: 10, priceFilterIncludesFee: false,
    advancedSearch: partialHole,
  }), 'invalid', 'AuctionQueryHeadersMessage sparse');

  assertLoginError(() => loginCentral.encodeLoginEnumCluster({ data: hole, maxCharactersPerAccount: 1 }), 'invalid', 'LoginEnumCluster sparse');
  assertLoginError(() => loginCentral.encodeLoginClusterStatus({ data: hole }), 'invalid', 'LoginClusterStatus sparse');
  assertLoginError(() => loginCentral.encodeLoginClusterStatusEx({ data: hole }), 'invalid', 'LoginClusterStatusEx sparse');
  assertLoginError(() => loginCentral.encodeEnumerateCharacterId({ data: hole }), 'invalid', 'EnumerateCharacterId sparse');

  assertLoginError(() => tutHolo.encodeAINodeInfo({
    nodeId: 1, location: { x: 0, y: 0, z: 0 }, parent: -1,
    children: hole, siblings: [], nodeType: 0, level: 0,
  }), 'invalid', 'AINodeInfo sparse children');
  assertLoginError(() => tutHolo.encodeAIPathInfo({ objectId: '1', nodes: hole }), 'invalid', 'AIPathInfo sparse nodes');
  assertLoginError(() => tutHolo.encodeCreateClientPathMessage({ pointList: hole }), 'invalid', 'CreateClientPathMessage sparse');
  assertLoginError(() => tutHolo.encodeGodClientSaveBuildoutArea({
    scene: 'tatooine', area: 'a', serverRows: hole, clientRows: [],
  }), 'invalid', 'GodClientSaveBuildoutArea sparse');

  assertLoginError(() => clientMisc.encodeExpertiseRequestMessage({ addExpertisesList: hole }), 'invalid', 'ExpertiseRequestMessage sparse');

  // swg-archive-codecs sparse array rejection (including polluted Array.prototype).
  const writeU32 = (w, v) => w.u32(v);
  const codec = [{ write: writeU32, read: (r) => r.u32() }];
  Array.prototype[0] = 99;
  try {
    assertLoginError(() => archive.encodeAutoArray(writeU32, hole), 'invalid', 'encodeAutoArray sparse');
    assertLoginError(() => archive.encodeAutoByteStream(codec, hole), 'invalid', 'encodeAutoByteStream sparse');
    assertLoginError(() => archive.encodeAutoByteStream(hole, [1]), 'invalid', 'encodeAutoByteStream sparse codecs');
    assertLoginError(() => archive.encodeAutoDeltaByteStream(codec, hole), 'invalid', 'encodeAutoDeltaByteStream sparse');
    assertLoginError(() => archive.encodeAutoDeltaVectorBaseline(writeU32, hole), 'invalid', 'encodeAutoDeltaVectorBaseline sparse');
    assertLoginError(() => archive.encodeAutoDeltaVectorDelta(writeU32, hole), 'invalid', 'encodeAutoDeltaVectorDelta sparse');
    assertLoginError(() => archive.encodeAutoDeltaVectorDelta(writeU32, [
      { cmd: archive.AUTO_DELTA_VECTOR_CMD.SETALL, values: hole },
    ]), 'invalid', 'encodeAutoDeltaVectorDelta SETALL sparse');
  } finally {
    delete Array.prototype[0];
  }
  // swg-archive-codecs preserves lone surrogates in default mode and rejects in strictSurrogates mode.
  const loneBytes = archive.encodeUnicodeString('\uD800');
  assert.equal(archive.decodeUnicodeString(loneBytes), '\uD800');
  assertLoginError(() => archive.decodeUnicodeString(loneBytes, { strictSurrogates: true }), 'protocol', 'archive strictSurrogates');
});

test('F5-686: non-Uint8Array views rejected across all wire decoders', () => {
  const parsers = [
    charMsg.parseCharacterMessage,
    clientMisc.parseClientMiscMessage,
    clientReq.parseClientRequestMessage,
    envMsg.parseEnvironmentMessage,
    galaxyMsg.parseGalaxyMessage,
    hudMsg.parseHudMessage,
    loginCentral.parseLoginCentralMessage,
    loginSession.parseLoginSessionMessage,
    tutHolo.parseTutorialHolocronMessage,
    baselines.parseObjectMessage,
    baselinesExt.parseExtObjectMessage,
    baselinesShip.parseShipObjectMessage,
    archive.decodeArchiveString,
  ];
  for (const view of nonByteViews()) {
    for (const parse of parsers) {
      assertLoginError(() => parse(view), 'protocol', `${parse.name} rejects ${view.constructor.name}`);
    }
    assert.equal(iff.validateIffStructure(view).ok, false);
    assert.equal(iff.parseStfTable(view).ok, false);
  }
  assertLoginError(() => loginSession.encodeLoginClientToken({
    token: new Float32Array(1), stationId: 1, username: 'a',
  }), 'invalid', 'LoginClientToken rejects Float32Array');
});

test('F5-686: prototype pollution guards on baselines, hud, galaxy, character, tutorial models', () => {
  const polluted = { warmup: { current: 1, max: 2 } };
  Object.prototype.warmup = polluted.warmup;
  Object.prototype.PIHS = 'SHIP';
  Object.prototype.OERC = 'CREO';
  try {
    assertLoginError(() => hudMsg.encodeCommandTimerPayload({
      flags: 1 << hudMsg.COMMAND_TIMER_FLAGS.F_warmup,
      sequenceId: 1,
      commandNameCrc: 2,
      timers: {},
    }), 'invalid', 'CommandTimerPayload ignores inherited warmup');

    // object-baselines / object-baselines-ship / object-baselines-ext reject unknown/polluted tags.
    const fakePayload = Buffer.alloc(2); // fieldCount=0
    const buildBaseline = (tag) => {
      const body = Buffer.alloc(8 + 4 + 1 + 4 + fakePayload.length);
      body.writeBigInt64LE(1n, 0);
      body.write(tag, 8, 'ascii');
      body.writeUInt8(3, 12);
      body.writeUInt32LE(fakePayload.length, 13);
      fakePayload.copy(body, 17);
      return makePacketHeader('BaselinesMessage', 5, body);
    };
    assert.equal(baselines.parseBaselinesMessage(buildBaseline('XXXX')).supported, false);
    assert.equal(baselinesExt.parseExtBaselinesMessage(buildBaseline('XXXX')).supported, false);
    assert.equal(baselinesShip.parseShipBaselinesMessage(buildBaseline('XXXX')).decoded, false);

    // decodeAutoDelta* rejects NaN/negative maxCount.
    const vecBytes = new Uint8Array(8);
    assertLoginError(() => baselines.decodeAutoDeltaVector(new archive.ArchiveReader(vecBytes), false, () => 0, { maxCount: NaN }), 'protocol', 'maxCount NaN');
    assertLoginError(() => baselines.decodeAutoDeltaMap(new archive.ArchiveReader(vecBytes), false, () => 0, () => 0, { maxCount: -1 }), 'protocol', 'maxCount -1');
    assertLoginError(() => baselines.decodeAutoDeltaSet(new archive.ArchiveReader(vecBytes), false, () => 0, { maxCount: Infinity }), 'protocol', 'maxCount Infinity');

    // mergeAutoDeltaMap / mergeAutoDeltaSet guard invalid maxCount.
    const m = baselines.mergeAutoDeltaMap(null, { delta: false, revision: 1, entries: [{ key: 'a', value: 1 }] }, { maxCount: -5 });
    assert.equal(m.map.size, 1);
    const s = baselines.mergeAutoDeltaSet(null, { delta: false, revision: 1, values: ['a'] }, { maxCount: NaN });
    assert.equal(s.set.size, 1);
  } finally {
    delete Object.prototype.warmup;
    delete Object.prototype.PIHS;
    delete Object.prototype.OERC;
  }

  // Sparse arrays rejected cleanly in stateful models.
  const cs = new charMsg.CharacterStateStore();
  cs.apply({ type: 'FactionResponseMessage', rebel: 1, imperial: 2, criminal: 0, npcFactionNames: ['imp'], npcFactionValues: [10] });
  assert.equal(cs.apply({ type: 'FactionResponseMessage', rebel: 1, imperial: 2, criminal: 0, npcFactionNames: makeSparse(1), npcFactionValues: [5] }), false);
  assert.equal(cs.getFactionStanding('imp'), 10);

  const gm = new galaxyMsg.GalaxyMapTravelModel();
  assert.equal(gm.apply({
    type: 'GetMapLocationsResponseMessage',
    planetName: 'tatooine',
    mapLocationsStatic: makeSparse(1),
    mapLocationsDynamic: [],
    mapLocationsPersist: [],
    versionStatic: 1, versionDynamic: 1, versionPersist: 1,
  }), false);
  assert.equal(gm.apply({
    type: 'GetSpecificMapLocationsResponseMessage',
    entries: makeSparse(1),
  }), false);
  assert.equal(gm.apply({ type: 'PopulateMissionBrowserMessage', missions: makeSparse(2) }), false);
  assert.equal(gm.apply({ type: 'WhoListMessage::MESSAGE_TYPE', data: makeSparse(2) }), false);
  assert.equal(gm.apply({
    type: 'PlanetTravelPointListResponse',
    planetName: 'tatooine',
    travelPointNameList: makeSparse(1),
    travelPointPointList: [{ x: 0, y: 0, z: 0 }],
    travelPointCostList: [100],
    travelPointInterplanetaryList: [false],
  }), false);

  const tm = new tutHolo.TutorialHolocronModel();
  assert.equal(tm.apply({ type: 'CreateClientPathMessage', pointList: makeSparse(1) }), false);
  assert.equal(tm.apply({
    type: 'AINodeInfo::MESSAGE_TYPE',
    nodeId: 1, location: { x: 0, y: 0, z: 0 }, parent: 0,
    children: makeSparse(1), siblings: [], nodeType: 0, level: 0,
  }), false);
  assert.equal(tm.apply({ type: 'AIPathInfo::MESSAGE_TYPE', objectId: '1', nodes: makeSparse(1) }), false);
  assert.equal(tm.apply({
    type: 'GodClientSaveBuildoutArea',
    scene: 'tatooine', area: 'a',
    serverRows: makeSparse(1), clientRows: [],
  }), false);

  // gameplay-workflows: lone surrogates sanitized/rejected, sparse choices densified, prototype-safe error lookup.
  const cqm = new gameplay.CommandQueueModel();
  const enq = cqm.enqueue({ commandName: 'test' });
  assert.equal(enq.ok, true);
  assert.equal(cqm.remove({ sequenceId: enq.sequenceId, status: 999 }).message, 'The server declined the request.');

  const consent = new gameplay.ConsentPermissionModel();
  assert.equal(consent.addConsent({ id: 1, question: 'bad\uD800question' }).ok, false);

  const npc = new gameplay.NpcConversationModel();
  npc.beginOpen({ targetId: '10' });
  npc.receive({ type: 'npcStart', id: '10' });
  npc.receive({ type: 'npcChoices', choices: ['ok\uD800', , 'two'] });
  const snap = npc.snapshot();
  assert.equal(Object.hasOwn(snap.choices, 1), true);
  assert.equal(snap.choices[1], '');
  assert.equal(snap.choices[0].isWellFormed(), true);

  const respawn = new gameplay.ClonedRespawnFlowModel();
  respawn.enterDead();
  respawn.presentCloneSui({ pageId: 1, options: makeSparse(2), hasInsuranceOption: true });
  assert.equal(Object.hasOwn(respawn.snapshot().suiOptions, 0), true);
  assert.equal(respawn.snapshot().suiOptions[0], '');
});

test('F5-686: iff-format-helpers resists stack overflow on huge forms/STF, sparse holes, lone surrogate keys, Symbol args', () => {
  // Large STF (50,000 entries -> 200,001 byte parts) previously overflowed call stack on spread.
  const entries = new Array(50000);
  for (let i = 0; i < entries.length; i += 1) {
    entries[i] = { id: i + 1, crc: 0, key: `k${i}`, value: 'v' };
  }
  const encodedStf = iff.encodeStfTable(entries);
  const parsedStf = iff.parseStfTable(encodedStf);
  assert.equal(parsedStf.ok, true);
  assert.equal(parsedStf.count, 50000);

  // Large FORM with 120,000 empty chunks previously overflowed call stack on spread.
  const emptyChunks = new Array(120000);
  const empty = new Uint8Array(0);
  for (let i = 0; i < emptyChunks.length; i += 1) emptyChunks[i] = empty;
  const form = iff.buildIffForm('TEST', emptyChunks);
  assert.equal(form.byteLength, 12);

  // Sparse holes & lone surrogate STF key rejected cleanly.
  assert.throws(() => iff.buildIffForm('TEST', makeSparse(1)), TypeError);
  assert.throws(() => iff.encodeStfTable(makeSparse(1)), TypeError);
  assert.throws(() => iff.encodeStfTable([{ id: 1, key: 'bad\uD800key', value: 'ok' }]), TypeError);

  // formatStfToken handles Symbol and null-prototype arguments without throwing.
  assert.equal(iff.formatStfToken({ msg: 'hi {x} {y}' }, 'msg', { x: SYM, y: NULL_PROTO }), 'hi {x} {y}');
});

test('F5-686: math, terrain, entity-store, and world-tier0 resist NaN/Inf, overflow, sparse holes, and Symbol', () => {
  // ground-kinematics: Symbol/null-proto parentId & huge coordinate overflow.
  const q = groundKin.quantizeUpdateTransform({ position: { x: 1, y: 2, z: 3 }, parentId: SYM });
  assert.equal(q.parentId, '0');
  assert.equal(groundKin.dequantizeUpdateTransform({ ...q, parentId: NULL_PROTO }).parentId, '0');
  assert.equal(groundKin.computeGroundDistanceAndBearing({ x: -1e308, y: 0, z: 0 }, { x: 1e308, y: 0, z: 0 }), null);
  assert.equal(groundKin.interpolateGroundActor(
    { position: { x: -1e308, y: 0, z: 0 }, yaw: 0, speed: 0, sequence: 1, parentId: '0' },
    { position: { x: 1e308, y: 0, z: 0 }, yaw: 0, speed: 0, sequence: 2, parentId: '0' },
    0.016,
  ), null);
  assert.equal(groundKin.evaluateRangeBand({ from: { x: -1e308, y: 0, z: 0 }, to: { x: 1e308, y: 0, z: 0 } }).reason, 'invalid');
  assert.equal(groundKin.computeCameraChasePose({ anchor: { x: 0, y: 0, z: -1e308 }, distance: 1e308, maxDistance: 1e308 }), null);

  // space-flight-math: Infinity * 0 = NaN prevention and overflow guards.
  const turn = spaceMath.computeShipTurnRates({
    shipPosition: { x: -1e308, y: 0, z: 0 },
    targetPosition: { x: 1e308, y: 0, z: 0 },
  });
  assert.equal(Number.isFinite(turn.yawRate), true);
  assert.equal(Number.isFinite(turn.pitchRate), true);
  assert.equal(spaceMath.integrateShipTransform({
    position: { x: 1e308, y: 0, z: 0 }, velocity: { x: 1e308, y: 0, z: 0 }, dt: 1,
  }), null);
  assert.equal(spaceMath.computeNebulaBoundsIntersection({
    origin: { x: -1e308, y: 0, z: 0 }, end: { x: 1e308, y: 0, z: 0 },
    center: { x: 0, y: 0, z: 0 }, radius: 10,
  }), null);
  const lerp = spaceMath.interpolatePackedShipSample(
    { position: { x: -1e308, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 }, time: 0 },
    { position: { x: 1e308, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 }, time: 1 },
    0.5,
  );
  assert.equal(Number.isFinite(lerp.position.x), true);

  // terrain-math: overflow-safe weights, sparse layers, Symbol id, finite sampleTileFanHeight.
  const blended = terrainMath.blendTerrainLayers([
    { id: SYM, weight: 1e38 },
    { id: NULL_PROTO, weight: 1e38 },
  ]);
  assert.equal(blended.normalizedSum, 1);
  assert.equal(Number.isFinite(blended.layers[0].weight), true);
  assert.throws(() => terrainMath.blendTerrainLayers(makeSparse(1)), TypeError);
  assert.throws(() => terrainMath.sampleTileFanHeight(new Float32Array([NaN, 0, 0, 0, 0, 0, 0, 0, 0]), 3, 0, 0, 0, 0), RangeError);

  // terrain-flora-water: sparse families, non-finite water shapes, overflow weights, NaN diff.
  const seeder = new terrainFlora.DeterministicFloraSeeder();
  assert.throws(() => seeder.seedChunk({ cx: 0, cz: 0, families: makeSparse(1) }), TypeError);
  const seeded = seeder.seedChunk({ cx: 0, cz: 0, baseCount: 4, families: [{ id: 'a', weight: 1e308 }, { id: 'b', weight: 1e308 }] });
  assert.equal(seeded.instances.length, 4);
  const wRes = terrainFlora.evaluateWaterSurfaceAt(0, 0, 0, {
    localWaters: [{ height: 5, circle: { x: 0, z: 0, radius: Infinity } }, { height: 5, rect: [0, NaN, 10, 10] }],
  });
  assert.equal(wRes.hasWater, false);
  const diff = terrainFlora.diffWorldSnapshots(
    [{ id: 1, position: [0, 0, 0] }],
    [{ id: 1, position: [NaN, 0, 0] }],
  );
  assert.equal(diff.moved.length, 1);
  assert.ok(diff.moved[0].changedFields.includes('position'));

  // world-entity-store: sparse clone densified & Symbol/null-proto Map keys skipped cleanly.
  const store = new entityStore.ParityEntityStore();
  store.spawn({ id: '1' });
  const evilMap = new Map([[SYM, 1], [NULL_PROTO, 2], ['__proto__', { polluted: true }], ['ok', makeSparse(2)]]);
  store.setSubsystem('1', 'details', evilMap);
  const det = store.getSubsystem('1', 'details');
  assert.equal(det.ok.length, 2);
  assert.equal(Object.hasOwn(det.ok, 0), true);
  assert.equal(Object.hasOwn(det, 'polluted'), false);
  assert.equal(({}).polluted, undefined);

  // world-tier0: sparse positions/rects/chunks/polygon points rejected cleanly.
  const sparsePos = [1, , 3];
  assert.throws(() => worldTier0.computeChunkLodFromBox(sparsePos, { minX: 0, minZ: 0, maxX: 1, maxZ: 1 }, { chunkWidth: 64 }), RangeError);
  assert.throws(() => worldTier0.computeNeighborLargerFlags(makeSparse(1)), TypeError);
  const ex = new worldTier0.ExclusionIndex();
  assert.throws(() => ex.add({ type: 'polygon', points: [[0, 0], , [1, 1]] }), TypeError);
  const si = new worldTier0.WorldSpatialIndex();
  assert.equal(si.addNode({ id: 1, position: [0, , 0] }), false);
  assert.throws(() => si.addArea({ areaIndex: 1, rect: [0, , 10, 10] }), RangeError);
  assert.throws(() => si.queryCellsInRect(NaN, 0, 1, 1), RangeError);
});

test('F5-686: deterministic PRNG fuzz across environment-messages and client-misc-messages', () => {
  const rng = mulberry32(0xf5686);
  for (let i = 0; i < 200; i += 1) {
    const len = Math.floor(rng() * 64);
    const bytes = new Uint8Array(len);
    for (let j = 0; j < len; j += 1) bytes[j] = Math.floor(rng() * 256);
    const parsers = [
      envMsg.parseEnvironmentMessage,
      clientMisc.parseClientMiscMessage,
      clientReq.parseClientRequestMessage,
      hudMsg.parseHudMessage,
      galaxyMsg.parseGalaxyMessage,
      charMsg.parseCharacterMessage,
      loginCentral.parseLoginCentralMessage,
      loginSession.parseLoginSessionMessage,
      tutHolo.parseTutorialHolocronMessage,
      baselines.parseObjectMessage,
      baselinesExt.parseExtObjectMessage,
      baselinesShip.parseShipObjectMessage,
    ];
    for (const parse of parsers) {
      try {
        parse(bytes);
      } catch (err) {
        assert.ok(
          err instanceof LoginError && err.code === 'protocol',
          `${parse.name} threw unexpected error: ${err}`,
        );
      }
    }
  }
});
