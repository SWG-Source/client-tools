import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, Reader } from '../lib/login.js';
import * as w4 from '../lib/parity/controller-wave4.js';
import * as w5 from '../lib/parity/controller-wave5.js';
import * as w6 from '../lib/parity/controller-wave6.js';
import * as ui from '../lib/parity/ui-mediators.js';
import * as uiW2 from '../lib/parity/ui-mediators-wave2.js';
import * as uiT6 from '../lib/parity/ui-mediators-tier6.js';
import * as uiSC from '../lib/parity/ui-mediators-space-custom.js';
import * as sui from '../lib/parity/sui-page-model.js';
import * as re from '../lib/parity/radial-examine-models.js';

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
    label,
  );
}

function withByteOffset(bytes, lead = 11, tail = 13, fill = 0xa5) {
  const buf = new Uint8Array(lead + bytes.length + tail);
  buf.fill(fill);
  buf.set(bytes, lead);
  return buf.subarray(lead, lead + bytes.length);
}

function makeSparse(len) {
  return new Array(len);
}

function encodeRawWide(utf16Units) {
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32LE(utf16Units.length, 0);
  const body = Buffer.alloc(utf16Units.length * 2);
  for (let i = 0; i < utf16Units.length; i += 1) {
    body.writeUInt16LE(utf16Units[i], i * 2);
  }
  return Buffer.concat([hdr, body]);
}

function encodeI64(n) {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(n), 0);
  return b;
}

const HOSTILE_PRIMITIVES = [
  Symbol('bad'),
  Object.create(null),
  { valueOf() { throw new Error('boom'); }, toString() { throw new Error('boom'); } },
  '\ud800',
  '\udc00',
  'ok\ud800tail',
  'tail\udc00',
  NaN,
  Infinity,
  -Infinity,
  -1,
  1e308,
  -1e308,
];

test('F5-675: controller-wave4/5/6 reject sparse holes even under Array.prototype pollution', () => {
  const hadProto0 = Object.hasOwn(Array.prototype, 0);
  const prevDesc = Object.getOwnPropertyDescriptor(Array.prototype, 0);
  try {
    Object.defineProperty(Array.prototype, 0, {
      value: { id: '1', endPosture: 0, defense: 0, clientEffectId: 0, hitLocation: 0, damageAmount: 0, attribute: 0, value: 0, name: 'x' },
      configurable: true,
    });
    assertLoginError(
      () => w4.encodeCombatAction({
        actionId: 1,
        attacker: { id: '1', weapon: '2', endPosture: 0, trailBits: 0, clientEffectId: 0, actionNameCrc: 0, useLocation: false },
        defenders: makeSparse(1),
      }),
      'invalid',
      'w4 encodeCombatAction rejects sparse defenders hole',
    );
    assertLoginError(
      () => w4.encodeCombatDamage({ actionId: 1, defenderId: '1', attributes: makeSparse(1) }),
      'invalid',
      'w4 encodeCombatDamage rejects sparse attributes hole',
    );
    assertLoginError(
      () => w4.encodeStaticLootItemData({ items: makeSparse(1) }),
      'invalid',
      'w4 encodeStaticLootItemData rejects sparse items hole',
    );
    assertLoginError(
      () => w5.encodeSpaceTerminalResponse({ terminals: makeSparse(1) }),
      'invalid',
      'w5 encodeSpaceTerminalResponse rejects sparse terminals hole',
    );
    assertLoginError(
      () => w5.encodeDroidCommandProgramming({
        commands: makeSparse(1),
        chipsToAdd: [],
        chipsToRemove: [],
        droidControlDevice: '1',
      }),
      'invalid',
      'w5 encodeDroidCommandProgramming rejects sparse commands hole',
    );
    assertLoginError(
      () => w6.encodeShowLootBox({ items: makeSparse(1) }),
      'invalid',
      'w6 encodeShowLootBox rejects sparse items hole',
    );
  } finally {
    if (hadProto0 && prevDesc) {
      Object.defineProperty(Array.prototype, 0, prevDesc);
    } else {
      delete Array.prototype[0];
    }
  }
});

test('F5-675: controller-wave4/5/6 reject lone UTF-16 surrogates on decode and non-Uint8Array views', () => {
  const loneUnitsList = [[0xd800], [0xdc00], [0x0041, 0xd800, 0x0042], [0xdc00, 0xd800]];
  for (const units of loneUnitsList) {
    const countBuf = Buffer.alloc(4);
    countBuf.writeInt32LE(1, 0);
    const lootPkt = Buffer.concat([countBuf, encodeRawWide(units)]);
    assertLoginError(
      () => w4.parseStaticLootItemData(withByteOffset(lootPkt)),
      'protocol',
      'w4 parseStaticLootItemData rejects lone UTF-16 surrogate',
    );
    const bioPkt = Buffer.concat([encodeI64(42), encodeRawWide(units)]);
    assertLoginError(
      () => w5.parseBiographyRetrieved(withByteOffset(bioPkt)),
      'protocol',
      'w5 parseBiographyRetrieved rejects lone UTF-16 surrogate',
    );
  }

  // Valid surrogate pairs still round-trip cleanly.
  const validPair = 'SWG \u{1F680} ok';
  const encLoot = w4.encodeStaticLootItemData({ items: [validPair] });
  assert.deepEqual(w4.parseStaticLootItemData(withByteOffset(encLoot)).items, [validPair]);
  const encBio = w5.encodeBiographyRetrieved({ characterId: '7', biography: validPair });
  assert.equal(w5.parseBiographyRetrieved(withByteOffset(encBio)).biography, validPair);

  // Non-Uint8Array views must be rejected with LoginError('protocol').
  const nonByteViews = [
    new Float32Array(8),
    new Int16Array(8),
    new Uint16Array(8),
    new Uint32Array(8),
    new DataView(new ArrayBuffer(32)),
  ];
  for (const view of nonByteViews) {
    assertLoginError(() => w4.parseOpponentInfo(view), 'protocol', `w4 rejects ${view.constructor.name}`);
    assertLoginError(() => w5.parseHarvesterListen(view), 'protocol', `w5 rejects ${view.constructor.name}`);
    assertLoginError(() => w6.parseSetCover(view), 'protocol', `w6 rejects ${view.constructor.name}`);
    assertLoginError(() => w4.parseControllerWave4Payload(227, view), 'protocol', `w4 dispatch rejects ${view.constructor.name}`);
    assertLoginError(() => w5.parseControllerWave5Payload(231, view), 'protocol', `w5 dispatch rejects ${view.constructor.name}`);
    assertLoginError(() => w6.parseControllerWave6Payload(333, view), 'protocol', `w6 dispatch rejects ${view.constructor.name}`);
    assertLoginError(() => new Reader(view), 'protocol', `Reader rejects ${view.constructor.name}`);
  }

  // Prototype-key codes must never match dispatchers.
  for (const badCode of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf']) {
    assert.equal(w4.parseControllerWave4Payload(badCode, new Uint8Array(4)), null);
    assert.equal(w5.parseControllerWave5Payload(badCode, new Uint8Array(4)), null);
    assert.equal(w6.parseControllerWave6Payload(badCode, new Uint8Array(4)), null);
  }
});

test('F5-675: controller-wave4/5/6 deterministic fuzz with huge counts, OOB offsets, and non-finite floats', () => {
  const rng = mulberry32(0xf5675bad);
  const dispatchers = [
    { fn: w4.parseControllerWave4Payload, codes: Object.values(w4.CONTROLLER_WAVE4_CODES) },
    { fn: w5.parseControllerWave5Payload, codes: Object.values(w5.CONTROLLER_WAVE5_CODES) },
    { fn: w6.parseControllerWave6Payload, codes: Object.values(w6.CONTROLLER_WAVE6_CODES) },
  ];

  // Huge/negative counts and non-finite float32 payloads.
  const badCounts = [0xffffffff, 0x80000000, 0x7fffffff, -1];
  for (const c of badCounts) {
    const b = Buffer.alloc(16);
    b.writeInt32LE(c | 0, 0);
    assertLoginError(() => w4.parseStaticLootItemData(b), 'protocol', 'w4 huge count');
    assertLoginError(() => w5.parseSpaceTerminalResponse(b), 'protocol', 'w5 huge count');
    assertLoginError(() => w5.parseDroidCommandProgramming(b), 'protocol', 'w5 droid huge count');
    assertLoginError(() => w6.parseShowLootBox(b), 'protocol', 'w6 huge count');
  }
  const nfFloats = [
    Buffer.from([0x00, 0x00, 0x80, 0x7f]), // +Infinity
    Buffer.from([0x00, 0x00, 0x80, 0xff]), // -Infinity
    Buffer.from([0x00, 0x00, 0xc0, 0x7f]), // NaN
  ];
  for (const nf of nfFloats) {
    assertLoginError(() => w4.parseModData(Buffer.concat([Buffer.alloc(4), nf])), 'protocol', 'w4 modData non-finite');
    assertLoginError(() => w6.parseSetMentalState(Buffer.concat([Buffer.alloc(4), nf])), 'protocol', 'w6 mentalState non-finite');
  }

  for (let i = 0; i < 450; i += 1) {
    const { fn, codes } = dispatchers[i % dispatchers.length];
    const code = codes[Math.floor(rng() * codes.length)];
    const len = Math.floor(rng() * 40);
    const bytes = new Uint8Array(len);
    for (let j = 0; j < len; j += 1) bytes[j] = Math.floor(rng() * 256);
    try {
      fn(code, withByteOffset(bytes));
    } catch (err) {
      assert.ok(err instanceof LoginError, `unexpected ${err?.constructor?.name}: ${err?.message}`);
    }
  }
});

test('F5-675: sui-page-model rejects sparse array holes in commands and parameter arrays', () => {
  const sparseCommands = makeSparse(3);
  const sparseChild = makeSparse(3);
  sparseChild[2] = 'btn';
  const sparsePropN = makeSparse(2);
  sparsePropN[1] = 'Text';
  const sparsePropW = makeSparse(1);
  const sparseSub = makeSparse(5);
  sparseSub[0] = 'okBtn';
  sparseSub[1] = 'p';
  sparseSub[2] = 'cb';

  const page = new sui.SuiPageState({
    pageId: 99,
    pageName: 'Script.test',
    commands: [
      ...sparseCommands,
      { type: sui.SUI_COMMAND_TYPES.SCT_addChildWidget, parametersNarrow: sparseChild, parametersWide: [] },
      { type: sui.SUI_COMMAND_TYPES.SCT_setProperty, parametersNarrow: sparsePropN, parametersWide: sparsePropW },
      { type: sui.SUI_COMMAND_TYPES.SCT_addDataItem, parametersNarrow: makeSparse(2), parametersWide: makeSparse(1) },
      { type: sui.SUI_COMMAND_TYPES.SCT_addDataSourceContainer, parametersNarrow: makeSparse(2), parametersWide: makeSparse(1) },
      { type: sui.SUI_COMMAND_TYPES.SCT_addDataSource, parametersNarrow: makeSparse(2), parametersWide: makeSparse(1) },
      { type: sui.SUI_COMMAND_TYPES.SCT_subscribeToEvent, parametersNarrow: sparseSub, parametersWide: [] },
    ],
  });

  const snap = page.snapshot();
  assert.equal(snap.widgets.length, 0, 'sparse commands must not create widgets with "undefined"');
  assert.equal(snap.subscriptions.length, 1);
  assert.equal(snap.subscriptions[0].subscribedProperties.length, 0, 'sparse sub property pair must be skipped');
  assert.ok(snap.warnings.length >= 8);
  assert.equal(({}).polluted, undefined);
});

test('F5-675: radial-examine-models closes negative/infinite range bypass, sparse holes, overflow, and lone surrogates', () => {
  // Negative and -Infinity range must NOT bypass maxRange proximity check.
  for (const badRange of [-Infinity, -10, -0.001, NaN, Infinity]) {
    const tree = re.RadialMenuTree.build(
      [{ id: 1, parent: 0, menuItemType: re.RADIAL_MENU_TYPES.CONVERSE_START, flags: re.RADIAL_MENU_FLAGS.F_enabled, label: 'Talk\ud800' }],
      { targetCategory: 'Creature', range: badRange, maxRange: 6 },
    );
    const node = tree.findById(1);
    assert.equal(node.action, null, `range=${badRange} must not grant converse action`);
    assert.equal(node.label.isWellFormed(), true);
  }

  // Sparse arrays rejected / skipped safely even under Array.prototype[0].
  const hadProto0 = Object.hasOwn(Array.prototype, 0);
  const prevDesc = Object.getOwnPropertyDescriptor(Array.prototype, 0);
  try {
    Object.defineProperty(Array.prototype, 0, { value: 'head', configurable: true, writable: true });
    const sparseTree = re.RadialMenuTree.build(makeSparse(1));
    assert.equal(sparseTree.size, 0);
    assert.ok(sparseTree.rejectedReasons.includes('invalidEntry'));

    const slotValidator = new re.SlotArrangementValidator();
    assert.equal(slotValidator.checkAssign({ itemId: '1', arrangement: makeSparse(1) }).ok, false);
  } finally {
    if (hadProto0 && prevDesc) Object.defineProperty(Array.prototype, 0, prevDesc);
    else delete Array.prototype[0];
  }

  // ExamineAttributeModel skips sparse pairs without throwing.
  const examine = new re.ExamineAttributeModel();
  const sparseRows = makeSparse(2);
  sparseRows[1] = ['stat.hp', '100/200\udc00'];
  const upd = examine.update({ objectId: '5', rows: sparseRows });
  assert.equal(upd.ok, true);
  assert.equal(upd.rowCount, 1);
  assert.equal(examine.get('5').rows[0].value.isWellFormed(), true);

  // WaypointManagerModel rejects overflowed coordinate subtraction cleanly.
  const wp = new re.WaypointManagerModel();
  wp.add({ id: '1', name: 'Far\ud800', planet: 'tatooine', x: 1e308, y: 0, z: 0 });
  assert.equal(wp.getActive().length, 0);
  assert.equal(wp.list()[0].name.isWellFormed(), true);
  assert.equal(wp.distanceAndBearing({ planet: 'tatooine', x: -1e308, y: 0, z: 0 }, '1'), null);
});

test('F5-675: ui-mediators* survive Symbol, null-proto objects, lone surrogates, sparse arrays, and float overflow', () => {
  // ui-mediators.js
  const cd = new ui.HudCooldownTracker();
  assert.equal(cd.getCombinedState(makeSparse(3)).ready, true);
  for (const hostile of HOSTILE_PRIMITIVES) {
    assert.doesNotThrow(() => cd.start('gcd', hostile));
    assert.doesNotThrow(() => cd.setProgress('gcd', hostile, hostile));
  }
  const buffs = new ui.BuffDisplayModel();
  for (const hostile of HOSTILE_PRIMITIVES) {
    assert.doesNotThrow(() => buffs.upsert({ id: 'b1', name: hostile, group: hostile, icon: hostile, stacks: hostile, priority: hostile, durationMs: hostile }));
    assert.doesNotThrow(() => buffs.remove(hostile));
    assert.doesNotThrow(() => buffs.syncStates([hostile]));
  }
  assert.doesNotThrow(() => buffs.syncStates(makeSparse(4)));
  const buffItem = buffs.upsert({ id: 'emoji', name: 'hi\ud800\u{1F680}', durationMs: 5000 });
  assert.equal(buffItem.name.isWellFormed(), true);
  assert.equal(ui.sanitizeMacroText('bad\udc00ok').isWellFormed(), true);

  const gRadar = new ui.GroundRadarModel();
  assert.equal(gRadar.projectEntity({ x: -1e308, z: 0 }, { key: 'a', x: 1e308, z: 0 }), null);
  assert.deepEqual(gRadar.projectAll({ x: 0, z: 0 }, makeSparse(3)), []);
  assert.doesNotThrow(() => gRadar.projectEntity({ x: 0, z: 0 }, { key: 'a', x: 1, z: 1, label: Symbol('lbl') }));
  assert.doesNotThrow(() => ui.safePoolRatio(Symbol('c'), Object.create(null)));
  const inv = new ui.InventoryActionBuilder({
    bag: true,
    items: [{ key: 'i1', parent: 'bag', slots: ['chest'], template: Symbol('t') }],
  });
  assert.equal(inv.itemCount, 1);

  // ui-mediators-wave2.js
  const auction = new uiW2.AuctionBazaarModel();
  for (const hostile of HOSTILE_PRIMITIVES) {
    assert.doesNotThrow(() => auction.setFilter({ query: hostile, category: hostile, planet: hostile, minPrice: hostile, maxPrice: hostile }));
    assert.doesNotThrow(() => auction.upsertListing({ key: 'k1', name: hostile, seller: hostile, category: hostile, planet: hostile, type: hostile, price: hostile, highBid: hostile }));
    assert.doesNotThrow(() => auction.validateBid('k1', hostile, { proxyAmount: hostile, availableCredits: hostile }));
  }
  const crafted = new uiW2.CraftingSessionModel();
  assert.doesNotThrow(() => crafted.startDraft({ schematicKey: 's1', schematicName: Object.create(null), experimentBudget: Symbol('b'), slots: [{ key: 'sl1', name: Symbol('n'), allowedTags: [Object.create(null)] }] }));
  const survey = new uiW2.SurveyToolModel();
  const sRes = survey.recordSurvey({
    resourceKey: 'r1',
    resourceName: 'ore\ud800',
    center: { x: -1e308, z: 0 },
    points: [{ x: 1e308, z: 0, efficiency: 0.9 }],
  });
  assert.equal(sRes.ok, true);
  assert.equal(sRes.survey.points.length, 0);
  assert.equal(sRes.survey.resourceName.isWellFormed(), true);
  const pmap = new uiW2.PlanetMapModel();
  assert.equal(Number.isFinite(pmap.worldToMap(1e308, 0, { clampToBounds: false }).u), true);
  assert.equal(pmap.mapToWorld(1e308, 0, { clampToBounds: false }), null);
  assert.doesNotThrow(() => pmap.setPlanet(Symbol('p'), Symbol('w')));

  // ui-mediators-tier6.js
  const vh = new uiT6.VendorHarvesterModel();
  vh.setVendorOwner(true);
  for (const hostile of HOSTILE_PRIMITIVES) {
    assert.doesNotThrow(() => vh.upsertVendorItem({ key: 'v1', name: hostile, price: hostile, stock: hostile }));
    assert.doesNotThrow(() => vh.setVendorItemPrice('v1', hostile));
    assert.doesNotThrow(() => vh.validateVendorPurchase('v1', hostile, { availableCredits: hostile }));
    assert.doesNotThrow(() => vh.canEmptyHopper({ distance: 0, inventoryFreeSlots: hostile }));
  }
  const gcw = new uiT6.GcwStatusModel();
  gcw.updateRegion('r1', { planet: 'naboo', rebel: 1e308, imperial: 0 });
  gcw.updateRegion('r2', { planet: 'naboo', rebel: 1e308, imperial: 1e308 });
  const gcwSummary = gcw.getPlanetSummary('naboo');
  assert.equal(gcwSummary.controller, 'rebel');
  assert.ok(Math.abs(gcwSummary.rebelPercent - 66.7) < 0.2);
  assert.ok(Math.abs(gcwSummary.imperialPercent - 33.3) < 0.2);
  const mail = new uiT6.PersistentMailModel();
  for (const hostile of HOSTILE_PRIMITIVES) {
    assert.doesNotThrow(() => mail.upsertHeader({ key: 'm1', sender: hostile, subject: hostile, timestampMs: hostile }));
    assert.doesNotThrow(() => mail.validateDraft({ recipient: hostile, subject: hostile, body: hostile }));
  }
  assert.equal(mail.upsertHeader({ key: 'm2', sender: 'a\ud800', subject: 'b\udc00' }).sender.isWellFormed(), true);
  assert.equal(mail.validateDraft({ recipient: 'Alice', subject: 'Hi', body: 'msg\ud800' }).draft.body.isWellFormed(), true);
  const lottery = new uiT6.LootLotteryModel();
  lottery.openLottery([{ key: 'l1', name: Symbol('n') }]);
  lottery.toggleSelection('p1', 'l1', true);
  assert.doesNotThrow(() => lottery.resolve(() => Symbol('rng')));

  // ui-mediators-space-custom.js
  const sRadar = new uiSC.SpaceRadarModel();
  assert.equal(sRadar.project({ x: -1e308, y: 0, z: 0 }, { key: 't1', x: 1e308, y: 0, z: 0 }), null);
  assert.equal(sRadar.computeLeadIndicator({ x: -1e308, y: 0, z: 0 }, { x: 1e308, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 10), null);
  assert.equal(sRadar.computeLeadIndicator({ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 1e200, y: 0, z: 0 }, 10), null);
  const ship = new uiSC.ShipComponentModel({ maxMass: Symbol('m'), reactorOutput: Object.create(null) });
  assert.doesNotThrow(() => ship.defineSlot('slot1', { kind: Symbol('k') }));
  assert.doesNotThrow(() => ship.installComponent('slot1', { key: 'c1', name: Object.create(null), mass: Symbol('m'), armor: Symbol('a'), maxArmor: Object.create(null) }));
  const bio = new uiSC.BiographyCollectionsModel();
  assert.equal(bio.setBiography('hello\ud800\u{1F680}\udc00').isWellFormed(), true);
  assert.doesNotThrow(() => bio.recordServerFirst('col1', Symbol('h'), Object.create(null)));
  assert.doesNotThrow(() => bio.upsertCollection('col1', { book: Symbol('b'), title: Object.create(null), completed: Symbol('c'), total: Symbol('t') }));

  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});
