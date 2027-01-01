import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { opcode } from '../lib/login.js';
import { createEconomyRuntime } from '../lib/parity/live-economy.js';
import { buildBazaarSurveyScenario } from '../lib/parity/protocol-simulator.js';
import {
  parseAuctionQueryHeadersMessage,
  parseBidAuctionMessage,
  parseCreateAuctionMessage,
} from '../lib/parity/client-request-messages.js';
import {
  CM_FLAGS,
  encodeObjControllerMessage,
} from '../lib/parity/controller-messages.js';
import {
  CONTROLLER_WAVE2_CODES,
  encodeDraftSchematics,
  encodeCraftFillSlot,
  encodeCraftExperiment,
} from '../lib/parity/controller-wave2.js';
import {
  CONTROLLER_WAVE3_CODES,
  encodeDraftSlots,
  encodeNextCraftingStage,
  encodeCraftCustomization,
  encodeCreatePrototype,
  encodeHarvesterResourceData,
  encodeHarvesterEmptyHopperResponse,
} from '../lib/parity/controller-wave3.js';
import {
  CONTROLLER_WAVE5_CODES,
  encodeCancelCraftingSession,
} from '../lib/parity/controller-wave5.js';
import { parseParityControllerPayload } from '../lib/parity/index.js';
import { mountEconomyPanel } from '../public/parity-economy.js';

function writeWireMessage(name, memberCount, parts = []) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(memberCount, 0);
  header.writeUInt32LE(opcode(name), 2);
  return Buffer.concat([header, ...parts]);
}

function i32(v) {
  const b = Buffer.alloc(4);
  b.writeInt32LE(v, 0);
  return b;
}

function u32(v) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0, 0);
  return b;
}

function id64(v) {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(v), 0);
  return b;
}

function text(s) {
  const raw = Buffer.from(s, 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16LE(raw.length, 0);
  return Buffer.concat([len, raw]);
}

function wide(s) {
  const raw = Buffer.from(s, 'utf16le');
  const len = Buffer.alloc(4);
  len.writeUInt32LE(s.length, 0);
  return Buffer.concat([len, raw]);
}

function objCtrl(code, target, rawPayload) {
  return encodeObjControllerMessage({
    flags: CM_FLAGS.SEND | CM_FLAGS.RELIABLE | CM_FLAGS.DEST_AUTH_CLIENT,
    code,
    target,
    value: 0,
    rawPayload,
  });
}

function makeMockDocument() {
  const forbidHtml = (prop) => () => {
    throw new Error(`Forbidden DOM property accessed: ${prop}`);
  };

  function makeNode(tagName) {
    const listeners = new Map();
    const attrs = new Map();
    const node = {
      tagName: String(tagName).toUpperCase(),
      className: '',
      textContent: '',
      value: '',
      dataset: {},
      style: {},
      children: [],
      parentNode: null,
      get firstChild() {
        return this.children[0] ?? null;
      },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) {
          this.children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      replaceChildren(...next) {
        for (const c of this.children) c.parentNode = null;
        this.children = [];
        for (const c of next) this.appendChild(c);
      },
      remove() {
        if (this.parentNode) this.parentNode.removeChild(this);
      },
      setAttribute(name, val) {
        attrs.set(name, String(val));
      },
      getAttribute(name) {
        return attrs.get(name) ?? null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(type) {
        for (const fn of [...(listeners.get(type) ?? [])]) {
          fn({ type, target: this });
        }
      },
      listenerCount(type) {
        return listeners.get(type)?.size ?? 0;
      },
      findAll(predicate, out = []) {
        if (predicate(this)) out.push(this);
        for (const c of this.children) c.findAll(predicate, out);
        return out;
      },
    };
    Object.defineProperty(node, 'innerHTML', { get: forbidHtml('innerHTML'), set: forbidHtml('innerHTML') });
    Object.defineProperty(node, 'outerHTML', { get: forbidHtml('outerHTML'), set: forbidHtml('outerHTML') });
    Object.defineProperty(node, 'insertAdjacentHTML', { get: forbidHtml('insertAdjacentHTML') });
    return node;
  }

  return {
    createElement(tag) {
      return makeNode(tag);
    },
  };
}

test('economy runtime ingests real binary bazaar/survey/harvester scenario and PlayerMoneyResponse', () => {
  const runtime = createEconomyRuntime({ clock: () => 1000 });
  const events = [];
  const unsub = runtime.subscribe((snap) => events.push(snap));

  const scenario = buildBazaarSurveyScenario();
  for (const entry of scenario.packets) {
    runtime.applyPacket(entry.bytes);
  }

  const moneyPkt = writeWireMessage('PlayerMoneyResponse', 3, [i32(4250), i32(98000)]);
  const moneyMsg = runtime.applyPacket(moneyPkt);
  assert.equal(moneyMsg.type, 'PlayerMoneyResponse');
  assert.equal(moneyMsg.cash, 4250);
  assert.equal(moneyMsg.bank, 98000);

  const detailsPkt = writeWireMessage('GetAuctionDetailsResponse', 2, [
    id64(scenario.expected.itemId),
    wide('Mint condition carbine'),
    u32(1),
    text('damage'),
    wide('125-240'),
    text('object/weapon/ranged/carbine/carbine_cdef.iff'),
    text('appearance/wp_carbine_cdef.apt'),
  ]);
  runtime.applyPacket(detailsPkt);

  runtime.applyPacket(objCtrl(
    CONTROLLER_WAVE3_CODES.CM_clientResourceHarvesterResourceData,
    scenario.expected.harvesterId,
    encodeHarvesterResourceData({
      harvesterId: scenario.expected.harvesterId,
      resources: [
        { id: scenario.expected.resourceId, name: 'Doonium', parentName: 'iron', efficiency: 85 },
      ],
    }),
  ));

  runtime.applyPacket(objCtrl(
    CONTROLLER_WAVE3_CODES.CM_clientResourceHarvesterEmptyHopperResponse,
    scenario.expected.harvesterId,
    encodeHarvesterEmptyHopperResponse({ requestId: 7, success: true, sequenceId: 1 }),
  ));

  const snap = runtime.getSnapshot();
  assert.equal(snap.money.cash, 4250);
  assert.equal(snap.money.bank, 98000);
  assert.equal(snap.money.total, 102250);
  assert.equal(snap.money.updated, true);

  assert.equal(snap.bazaar.detailsCount, 1);
  assert.equal(snap.bazaar.lists.all.items.length, 1);
  assert.equal(snap.bazaar.lists.all.items[0].header.itemName, 'CDEF Carbine');
  assert.equal(snap.bazaar.lastResponses.bid.resultName, 'ar_OK');
  assert.equal(snap.bazaar.lastResponses.retrieve.resultName, 'ar_OK');
  assert.equal(snap.bazaar.retrievedQueue.length, 1);

  assert.equal(snap.vendor.isOwner, true);
  assert.equal(snap.vendor.ownership.marketName, 'tatooine.mos_eisley.bazaar');

  assert.equal(snap.survey.hasSurvey, true);
  assert.equal(snap.survey.samples.length, 2);
  assert.equal(snap.survey.resources.length, 1);
  assert.equal(snap.survey.resources[0].resourceName, 'Doonium');
  assert.equal(snap.survey.lastToolSurvey.points.length, 2);

  assert.equal(snap.harvester.id, scenario.expected.harvesterId);
  assert.equal(snap.harvester.active, true);
  assert.equal(snap.harvester.pageActive, true);
  assert.equal(snap.harvester.resources.length, 1);
  assert.equal(snap.harvester.resources[0].efficiency, 85);
  assert.equal(snap.harvester.lastHopperResponse.success, true);

  assert.ok(events.length >= 6);
  assert.ok(Object.isFrozen(snap));
  assert.ok(Object.isFrozen(snap.money));
  assert.ok(Object.isFrozen(snap.crafting));

  unsub();
  const countBefore = events.length;
  runtime.reset();
  assert.equal(events.length, countBefore);

  const resetSnap = runtime.getSnapshot();
  assert.equal(resetSnap.money.total, 0);
  assert.equal(resetSnap.bazaar.detailsCount, 0);
  assert.equal(resetSnap.survey.hasSurvey, false);
  assert.equal(resetSnap.harvester.active, false);
  assert.equal(resetSnap.crafting.stage, 'idle');
});

test('economy runtime drives CraftingSessionModel through full binary ObjController lifecycle', () => {
  const runtime = createEconomyRuntime();
  const toolId = '7001';
  const stationId = '7002';
  const manfSchemId = '7003';
  const protoId = '7004';
  const ingredientId = '7005';

  runtime.applyPacket(objCtrl(
    CONTROLLER_WAVE2_CODES.CM_draftSchematicsMessage,
    toolId,
    encodeDraftSchematics({
      toolId,
      stationId,
      schematics: [{ serverCrc: 0x1111, sharedCrc: 0x2222, category: 1 }],
    }),
  ));

  runtime.applyPacket(objCtrl(
    CONTROLLER_WAVE3_CODES.CM_draftSlotsMessage,
    toolId,
    encodeDraftSlots({
      toolId,
      manfSchemId,
      prototypeId: protoId,
      volume: 1,
      canManufacture: true,
      slots: [
        {
          name: { table: 'craft_weapon_ingredients_n', index: 0, name: 'metal_casing' },
          optional: false,
          hardpoint: '',
          options: [
            {
              name: { table: 'craft_weapon_ingredients_n', index: 0, name: 'metal' },
              ingredient: 'metal',
              type: 0,
              amountNeeded: 10,
            },
          ],
        },
      ],
    }),
  ));
  assert.equal(runtime.getSnapshot().crafting.stage, 'draft');
  assert.equal(runtime.getSnapshot().crafting.slots.length, 1);

  runtime.applyPacket(objCtrl(
    CONTROLLER_WAVE2_CODES.CM_fillSchematicSlotMessage,
    toolId,
    encodeCraftFillSlot({ ingredient: ingredientId, slot: 0, option: 0, sequenceId: 1 }),
  ));
  assert.equal(runtime.getSnapshot().crafting.requiredSlotsFilled, true);

  runtime.applyPacket(objCtrl(
    CONTROLLER_WAVE3_CODES.CM_nextCraftingStage,
    toolId,
    encodeNextCraftingStage({ sequenceId: 2 }),
  ));
  assert.equal(runtime.getSnapshot().crafting.stage, 'assembly');

  runtime.applyPacket(objCtrl(
    CONTROLLER_WAVE2_CODES.CM_experimentMessage,
    toolId,
    encodeCraftExperiment({
      sequenceId: 3,
      experiments: [{ attributeIndex: 0, experimentPoints: 4 }],
      coreLevel: 10,
    }),
  ));
  assert.equal(runtime.getSnapshot().crafting.stage, 'experiment');
  assert.equal(runtime.getSnapshot().crafting.experimentSpent, 4);

  runtime.applyPacket(objCtrl(
    CONTROLLER_WAVE3_CODES.CM_setCustomizationData,
    toolId,
    encodeCraftCustomization({
      name: 'Custom Carbine',
      appearance: 0,
      itemCount: 1,
      customizations: [{ property: 1, value: 42 }],
    }),
  ));
  assert.equal(runtime.getSnapshot().crafting.stage, 'customize');
  assert.equal(runtime.getSnapshot().crafting.customization.prop_1, 42);

  runtime.applyPacket(objCtrl(
    CONTROLLER_WAVE3_CODES.CM_createPrototype,
    toolId,
    encodeCreatePrototype({ sequenceId: 4 }),
  ));
  assert.equal(runtime.getSnapshot().crafting.stage, 'summary');

  runtime.applyPacket(objCtrl(
    CONTROLLER_WAVE5_CODES.CM_cancelCraftingSession,
    toolId,
    encodeCancelCraftingSession({ sequenceId: 5 }),
  ));
  assert.equal(runtime.getSnapshot().crafting.stage, 'idle');
});

test('outgoing builders encode real wire packets that round-trip through parity parsers', () => {
  const runtime = createEconomyRuntime();

  const queryPkt = runtime.buildAuctionQuery({
    textFilterAll: 'carbine',
    priceFilterMin: 500,
    priceFilterMax: 15000,
    container: '5000001',
  });
  const parsedQuery = parseAuctionQueryHeadersMessage(queryPkt);
  assert.equal(parsedQuery.type, 'AuctionQueryHeadersMessage');
  assert.equal(parsedQuery.textFilterAll, 'carbine');
  assert.equal(parsedQuery.priceFilterMin, 500);
  assert.equal(parsedQuery.priceFilterMax, 15000);
  assert.equal(parsedQuery.container, '5000001');

  const bidPkt = runtime.buildAuctionBid('5000002', 2500);
  const parsedBid = parseBidAuctionMessage(bidPkt);
  assert.equal(parsedBid.type, 'BidAuctionMessage');
  assert.equal(parsedBid.itemId, '5000002');
  assert.equal(parsedBid.bid, 2500);
  assert.equal(parsedBid.maxProxyBid, 2500);

  const createPkt = runtime.buildCreateAuction({
    itemId: '5000010',
    itemLocalizedName: 'Composite Chestplate',
    containerId: '5000001',
    minimumBid: 15000,
    auctionLength: 172800,
    userDescription: '80% kinetic',
    premium: true,
  });
  const parsedCreate = parseCreateAuctionMessage(createPkt);
  assert.equal(parsedCreate.type, 'CreateAuctionMessage');
  assert.equal(parsedCreate.itemId, '5000010');
  assert.equal(parsedCreate.itemLocalizedName, 'Composite Chestplate');
  assert.equal(parsedCreate.minimumBid, 15000);
  assert.equal(parsedCreate.premium, true);

  // Feed resource list so name lookup resolves real resourceId
  const listPkt = writeWireMessage('ResourceListForSurveyMessage', 4, [
    u32(1),
    text('Doonium'),
    id64('5000007'),
    text('iron'),
    text('mineral'),
    id64('5000006'),
  ]);
  runtime.applyPacket(listPkt);

  const surveyPkt = runtime.buildSurveyRequest('5000006', 'Doonium');
  const surveyView = new DataView(surveyPkt.buffer, surveyPkt.byteOffset, surveyPkt.byteLength);
  assert.equal(surveyView.getUint16(0, true), 5);
  assert.equal(surveyView.getUint32(2, true), opcode('ObjControllerMessage'));
  assert.equal(surveyView.getInt32(10, true), CONTROLLER_WAVE3_CODES.CM_clientResourceHarvesterSurvey);
  const surveyPayload = parseParityControllerPayload(
    CONTROLLER_WAVE3_CODES.CM_clientResourceHarvesterSurvey,
    surveyPkt.subarray(26),
  );
  assert.equal(surveyPayload.firstId, '5000006');
  assert.equal(surveyPayload.secondId, '5000007');
});

test('mountEconomyPanel renders pure DOM, dispatches real bid packet, updates live, and destroys cleanly', () => {
  const doc = makeMockDocument();
  const container = doc.createElement('div');
  const runtime = createEconomyRuntime({ clock: () => 500 });
  const sentPackets = [];

  const panel = mountEconomyPanel(container, runtime, {
    document: doc,
    onSendPacket: (pkt) => sentPackets.push(pkt),
  });

  assert.equal(panel.el.dataset.parityTier, '5');
  assert.equal(container.children.length, 1);

  const scenario = buildBazaarSurveyScenario();
  for (const entry of scenario.packets) {
    runtime.applyPacket(entry.bytes);
  }
  runtime.applyPacket(writeWireMessage('PlayerMoneyResponse', 3, [i32(1500), i32(30000)]));

  runtime.applyPacket(objCtrl(
    CONTROLLER_WAVE3_CODES.CM_draftSlotsMessage,
    '8001',
    encodeDraftSlots({
      toolId: '8001',
      manfSchemId: '8002',
      prototypeId: '8003',
      volume: 1,
      canManufacture: true,
      slots: [
        {
          name: { table: 'craft_n', index: 0, name: 'ore' },
          optional: false,
          hardpoint: '',
          options: [
            {
              name: { table: 'craft_n', index: 0, name: 'iron' },
              ingredient: 'iron',
              type: 0,
              amountNeeded: 5,
            },
          ],
        },
      ],
    }),
  ));

  const cashEl = panel.el.findAll((n) => n.dataset.role === 'cash')[0];
  const bankEl = panel.el.findAll((n) => n.dataset.role === 'bank')[0];
  assert.equal(cashEl.textContent, '1,500');
  assert.equal(bankEl.textContent, '30,000');

  const vendorEl = panel.el.findAll((n) => n.dataset.role === 'vendor-summary')[0];
  assert.match(vendorEl.textContent, /tatooine\.mos_eisley\.bazaar/);
  assert.match(vendorEl.textContent, /Owner/);

  const heatCells = panel.el.findAll((n) => n.dataset.role === 'heatmap-cell');
  assert.equal(heatCells.length, 25);
  assert.ok(heatCells.some((c) => Number(c.dataset.efficiency) > 0.7));

  const harvesterEl = panel.el.findAll((n) => n.dataset.role === 'harvester-summary')[0];
  assert.match(harvesterEl.textContent, /Active/);

  const craftSummary = panel.el.findAll((n) => n.dataset.role === 'crafting-summary')[0];
  assert.match(craftSummary.textContent, /Stage: draft/);

  const bidButtons = panel.el.findAll((n) => n.dataset.role === 'bid-button');
  assert.equal(bidButtons.length, 1);
  bidButtons[0].dispatchEvent('click');
  assert.equal(sentPackets.length, 1);
  const parsedBid = parseBidAuctionMessage(sentPackets[0]);
  assert.equal(parsedBid.itemId, scenario.expected.itemId);
  assert.ok(parsedBid.bid >= 1201);

  panel.destroy();
  panel.destroy(); // idempotent
  assert.equal(container.children.length, 0);
  assert.equal(bidButtons[0].listenerCount('click'), 0);
});

test('public/parity-economy.js uses zero HTML-injection or dynamic-code APIs', () => {
  const srcPath = fileURLToPath(new URL('../public/parity-economy.js', import.meta.url));
  const src = readFileSync(srcPath, 'utf8');
  for (const forbidden of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'eval(', 'new Function']) {
    assert.equal(src.includes(forbidden), false, `Forbidden API in parity-economy.js: ${forbidden}`);
  }
});
