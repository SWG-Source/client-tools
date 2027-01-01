import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { opcode } from '../lib/login.js';
import { createInteractionRuntime, RADIAL_ACTION_COUNT } from '../lib/parity/live-interaction.js';
import {
  parseTradeMessage,
  parseClientOpenContainerMessage,
} from '../lib/parity/trade-messages.js';
import { parseConsentResponseMessage } from '../lib/parity/client-request-messages.js';
import {
  encodeAttributeListMessage,
  encodeSuiCreatePageMessage,
  encodeSuiForceClosePage,
  parseObjectMenuSelectMessage,
  parseSuiEventNotification,
} from '../lib/parity/core-world-messages.js';
import { encodeObjectMenuRequest } from '../lib/parity/controller-messages.js';
import { RADIAL_MENU_FLAGS, RADIAL_MENU_TYPES } from '../lib/parity/radial-examine-models.js';
import { SUI_COMMAND_TYPES } from '../lib/parity/sui-page-model.js';
import { mountInteractionPanel } from '../public/parity-interaction.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

class PacketWriter {
  parts = [];
  u8(v) { this.parts.push(Buffer.from([v & 0xff])); return this; }
  u16(v) { const b = Buffer.alloc(2); b.writeUInt16LE(v); this.parts.push(b); return this; }
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); this.parts.push(b); return this; }
  i32(v) { const b = Buffer.alloc(4); b.writeInt32LE(v); this.parts.push(b); return this; }
  f32(v) { const b = Buffer.alloc(4); b.writeFloatLE(v); this.parts.push(b); return this; }
  id(v) { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); this.parts.push(b); return this; }
  text(s = '') { const raw = Buffer.from(s, 'utf8'); this.u16(raw.length); this.parts.push(raw); return this; }
  wide(s = '') { const raw = Buffer.from(s, 'utf16le'); this.u32(s.length); this.parts.push(raw); return this; }
  build() { return Buffer.concat(this.parts); }
}

function wireMessage(name, memberCount, body = Buffer.alloc(0)) {
  const hdr = new PacketWriter().u16(memberCount).u32(opcode(name)).build();
  return Buffer.concat([hdr, body]);
}

function writeStringId(w, table, index, name) {
  return w.text(table).u32(index).text(name);
}

function writeProseParticipant(w, id, table, index, name, str) {
  writeStringId(w.id(id), table, index, name);
  return w.wide(str);
}

function makeObjControllerPacket(code, targetId, payloadBuf, flags = 0, value = 0) {
  const hdr = new PacketWriter()
    .u16(5)
    .u32(opcode('ObjControllerMessage'))
    .u32(flags)
    .i32(code)
    .id(targetId)
    .f32(value)
    .build();
  return Buffer.concat([hdr, payloadBuf]);
}

// Minimal deterministic mock DOM for pure-DOM panel testing (no innerHTML support).
class MockElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName).toUpperCase();
    this.ownerDocument = ownerDocument;
    this.attributes = new Map();
    this.dataset = {};
    this.children = [];
    this.parentNode = null;
    this.textContent = '';
    this.className = '';
    this.disabled = false;
    this.hidden = false;
    this.value = '';
    this.listeners = new Map();
  }
  get firstChild() { return this.children[0] ?? null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(type) {
    const list = [...(this.listeners.get(type) ?? [])];
    for (const fn of list) fn({ type, target: this });
  }
  click() {
    if (!this.disabled) this.dispatchEvent('click');
  }
  findAll(predicate, out = []) {
    if (predicate(this)) out.push(this);
    for (const child of this.children) child.findAll(predicate, out);
    return out;
  }
  findOne(predicate) {
    return this.findAll(predicate)[0] ?? null;
  }
}

function createMockDocument() {
  const doc = {
    createElement(tag) {
      return new MockElement(tag, doc);
    },
  };
  return doc;
}

test('createInteractionRuntime exposes exact required API and resets cleanly', () => {
  const runtime = createInteractionRuntime({ selfId: '1001' });
  const expectedMethods = [
    'applyPacket',
    'applyMessage',
    'tradeAddItem',
    'tradeRemoveItem',
    'tradeSetMoney',
    'tradeAccept',
    'tradeVerify',
    'tradeDeny',
    'tradeAbort',
    'openContainer',
    'answerConsent',
    'chooseRadial',
    'respondSui',
    'getSnapshot',
    'subscribe',
    'reset',
  ];
  for (const name of expectedMethods) {
    assert.equal(typeof runtime[name], 'function', `Expected method ${name}`);
  }
  assert.equal(RADIAL_ACTION_COUNT, 115);
  assert.equal(runtime.getSnapshot().radial.catalogCount, 115);

  runtime.applyPacket(wireMessage('BeginTradeMessage', 2, new PacketWriter().id('2002').build()));
  assert.equal(runtime.getSnapshot().trade.state, 'negotiating');

  const afterReset = runtime.reset();
  assert.equal(afterReset.trade.state, 'idle');
  assert.equal(afterReset.packetCount, 0);
  assert.equal(afterReset.messageCount, 0);
});

test('full binary 2-party secure Trade commit and deny rollback round-trip', () => {
  const runtime = createInteractionRuntime({ selfId: '1001' });
  const events = [];
  const unsub = runtime.subscribe((snap) => events.push(snap.trade.state));

  // Server initiates trade with player 2002
  const beginRes = runtime.applyPacket(
    wireMessage('BeginTradeMessage', 2, new PacketWriter().id('2002').build()),
  );
  assert.equal(beginRes.applied, true);
  assert.equal(beginRes.domain, 'trade');
  assert.equal(beginRes.state.state, 'negotiating');
  assert.equal(beginRes.state.otherId, '2002');

  // Self adds item, removes it, re-adds two items, sets money
  const add1 = runtime.tradeAddItem('501');
  assert.deepEqual(parseTradeMessage(add1.packet), { type: 'AddItemMessage', itemId: '501' });
  assert.deepEqual(add1.state.selfItems, ['501']);

  const rem1 = runtime.tradeRemoveItem('501');
  assert.deepEqual(parseTradeMessage(rem1.packet), { type: 'RemoveItemMessage', itemId: '501' });
  assert.deepEqual(rem1.state.selfItems, []);

  runtime.tradeAddItem('501');
  runtime.tradeAddItem('502');
  const moneyRes = runtime.tradeSetMoney(1500);
  assert.deepEqual(parseTradeMessage(moneyRes.packet), { type: 'GiveMoneyMessage', amount: 1500 });
  assert.equal(moneyRes.state.selfMoney, 1500);

  // Partner adds item and money over binary wire
  runtime.applyPacket(wireMessage('AddItemMessage', 2, new PacketWriter().id('601').build()));
  runtime.applyPacket(wireMessage('GiveMoneyMessage', 2, new PacketWriter().i32(2500).build()));
  assert.deepEqual(runtime.getSnapshot().trade.otherItems, ['601']);
  assert.equal(runtime.getSnapshot().trade.otherMoney, 2500);

  // Both accept -> BeginVerification -> Deny rolls back to negotiating
  const accept1 = runtime.tradeAccept();
  assert.deepEqual(parseTradeMessage(accept1.packet), { type: 'AcceptTransactionMessage' });
  runtime.applyPacket(wireMessage('AcceptTransactionMessage', 1));
  runtime.applyPacket(wireMessage('BeginVerificationMessage', 1));
  assert.equal(runtime.getSnapshot().trade.state, 'verifying');

  const denyRes = runtime.tradeDeny();
  assert.deepEqual(parseTradeMessage(denyRes.packet), { type: 'DenyTradeMessage' });
  assert.equal(denyRes.state.state, 'negotiating');
  assert.equal(denyRes.state.selfAccepted, false);
  assert.equal(denyRes.state.otherAccepted, false);

  // Re-accept -> BeginVerification -> both verify -> TradeComplete
  runtime.tradeAccept();
  runtime.applyPacket(wireMessage('AcceptTransactionMessage', 1));
  runtime.applyPacket(wireMessage('BeginVerificationMessage', 1));
  const verifyRes = runtime.tradeVerify();
  assert.deepEqual(parseTradeMessage(verifyRes.packet), { type: 'VerifyTradeMessage' });
  runtime.applyPacket(wireMessage('VerifyTradeMessage', 1));
  runtime.applyPacket(wireMessage('TradeCompleteMessage', 1));

  assert.equal(runtime.getSnapshot().trade.state, 'completed');
  assert.ok(events.includes('verifying'));
  assert.equal(events.at(-1), 'completed');
  unsub();
});

test('full binary 2-party secure Trade abort round-trip (client and server initiated)', () => {
  const runtime = createInteractionRuntime({ selfId: '1001' });
  runtime.applyPacket(wireMessage('BeginTradeMessage', 2, new PacketWriter().id('2002').build()));
  runtime.tradeAddItem('701');
  runtime.tradeSetMoney(500);

  const aborted = runtime.tradeAbort();
  assert.deepEqual(parseTradeMessage(aborted.packet), { type: 'AbortTradeMessage' });
  assert.equal(aborted.state.state, 'aborted');
  assert.deepEqual(aborted.state.selfItems, []);
  assert.equal(aborted.state.selfMoney, 0);

  // Server-initiated abort
  runtime.reset();
  runtime.applyPacket(wireMessage('BeginTradeMessage', 2, new PacketWriter().id('2002').build()));
  runtime.applyPacket(wireMessage('AddItemMessage', 2, new PacketWriter().id('801').build()));
  runtime.applyPacket(wireMessage('AbortTradeMessage', 1));
  const snap = runtime.getSnapshot().trade;
  assert.equal(snap.state, 'aborted');
  assert.deepEqual(snap.otherItems, []);
});

test('container, loot lottery, consent, and permission list wire round-trips', () => {
  let nowMs = 1000;
  const runtime = createInteractionRuntime({ selfId: '1001', clock: () => nowMs });

  // Client open container encodes wire message and opens model
  const openRes = runtime.openContainer('7001', 'inventory');
  assert.equal(openRes.ok, true);
  assert.deepEqual(parseClientOpenContainerMessage(openRes.packet), {
    type: 'ClientOpenContainerMessage',
    containerId: '7001',
    slot: 'inventory',
  });
  assert.equal(runtime.getSnapshot().containers.length, 1);

  // Server open container + add item
  runtime.applyPacket(
    wireMessage('ClientOpenContainerMessage', 3, new PacketWriter().id('7002').text('loot_box').build()),
  );
  runtime.applyMessage({ type: 'ContainerSetItem', containerId: '7002', itemId: '9001', volume: 2 });
  assert.equal(runtime.getSnapshot().containers.length, 2);

  // Group loot lottery deterministic open/select/resolve
  runtime.applyMessage({
    type: 'GroupLootLotteryOpen',
    items: [{ key: 'krayt_pearl', name: 'Krayt Pearl' }],
  });
  runtime.applyMessage({ type: 'GroupLootLotterySelect', playerKey: 'p_beta', itemKey: 'krayt_pearl', selected: true });
  runtime.applyMessage({ type: 'GroupLootLotterySelect', playerKey: 'p_alpha', itemKey: 'krayt_pearl', selected: true });
  runtime.applyMessage({ type: 'GroupLootLotteryResolve', rng: () => 0 });
  const loot = runtime.getSnapshot().lootLottery;
  assert.equal(loot.resolved, true);
  assert.equal(loot.items[0].winnerKey, 'p_alpha');

  // ConsentRequestMessage wire packet -> answerConsent encodes ConsentResponseMessage
  const cw = new PacketWriter();
  writeStringId(cw, 'consent', 0, 'invite_to_group');
  writeProseParticipant(cw, '2002', 'names', 0, '', 'Han');
  writeProseParticipant(cw, '1001', 'names', 0, '', 'Luke');
  writeProseParticipant(cw, '0', '', 0, '', '');
  cw.i32(0).f32(0).u8(0).i32(42);
  const consentRes = runtime.applyPacket(wireMessage('ConsentRequestMessage', 3, cw.build()));
  assert.equal(consentRes.applied, true);
  assert.equal(runtime.getSnapshot().consent.pending.length, 1);

  const answer = runtime.answerConsent(42, true);
  assert.equal(answer.ok, true);
  assert.deepEqual(parseConsentResponseMessage(answer.packet), {
    type: 'ConsentResponseMessage',
    networkId: '1001',
    id: 42,
    response: true,
  });
  assert.equal(runtime.getSnapshot().consent.pending.length, 0);

  // Duplicate answer is rejected
  const dup = runtime.answerConsent(42, false);
  assert.equal(dup.ok, false);
  assert.equal(dup.packet, null);
  assert.equal(dup.reason, 'alreadyAnswered');

  // PermissionListCreateMessage wire packet + add/remove diff
  const pw = new PacketWriter()
    .u32(2).wide('Luke').wide('Leia')
    .u32(1).wide('Chewie')
    .wide('Admin');
  const permRes = runtime.applyPacket(wireMessage('PermissionListCreateMessage', 4, pw.build()));
  assert.equal(permRes.applied, true);
  runtime.applyMessage({ type: 'PermissionListAddMember', listName: 'Admin', name: 'Chewie' });
  runtime.applyMessage({ type: 'PermissionListRemoveMember', listName: 'Admin', name: 'Leia' });
  const adminList = runtime.getSnapshot().permissions.lists[0];
  assert.equal(adminList.listName, 'Admin');
  assert.deepEqual(adminList.diff.added, ['Chewie']);
  assert.deepEqual(adminList.diff.removed, ['Leia']);
  nowMs += 500;
});

test('droid command, 115-action radial, examine attributes, and SUI round-trip', () => {
  let nowMs = 5000;
  const runtime = createInteractionRuntime({ selfId: '1001', clock: () => nowMs });

  // Droid command set + trigger + cooldown
  runtime.applyMessage({ type: 'DroidCommandState', stored: false, activeTargetKey: 'target_1' });
  runtime.applyMessage({ type: 'DroidCommandSet', slotKey: 'recharge', name: 'Recharge', cooldownMs: 2000, requiresTarget: true });
  const trig1 = runtime.applyMessage({ type: 'DroidCommandTrigger', slotKey: 'recharge' });
  assert.equal(trig1.applied, true);
  const trig2 = runtime.applyMessage({ type: 'DroidCommandTrigger', slotKey: 'recharge' });
  assert.equal(trig2.applied, false);
  nowMs += 2500;
  assert.equal(runtime.getSnapshot().droid.commands[0].ready, true);

  // CM_objectMenuRequest (326) over ObjControllerMessage wire packet
  const menuPayload = encodeObjectMenuRequest({
    targetId: '50',
    requestorId: '1001',
    entries: [
      { id: 1, parent: 0, menuItemType: RADIAL_MENU_TYPES.EXAMINE, flags: RADIAL_MENU_FLAGS.F_enabled, label: 'Examine' },
      { id: 2, parent: 0, menuItemType: RADIAL_MENU_TYPES.CONVERSE_START, flags: RADIAL_MENU_FLAGS.F_enabled | RADIAL_MENU_FLAGS.F_outOfRange, label: 'Talk' },
    ],
    sequence: 1,
  });
  const radialRes = runtime.applyPacket(makeObjControllerPacket(326, '50', menuPayload));
  assert.equal(radialRes.applied, true);
  assert.equal(runtime.getSnapshot().radial.catalogCount, 115);
  assert.equal(runtime.getSnapshot().radial.entries.length, 2);
  assert.equal(runtime.getSnapshot().radial.entries[1].reason, 'Out of range');

  const chosen = runtime.chooseRadial('50', 1);
  assert.deepEqual(parseObjectMenuSelectMessage(chosen.packet), {
    type: 'ObjectMenuSelectMessage::MESSAGE_TYPE',
    playerId: '1001',
    selectedItemId: 1,
  });
  assert.equal(runtime.getSnapshot().examine.open, true);

  // AttributeListMessage wire packet -> ExamineAttributeModel
  const attrPkt = encodeAttributeListMessage({
    networkId: '50',
    staticItemName: 'Blaster Rifle',
    data: [
      { name: 'condition', value: '850/1000' },
      { name: 'damage.kinetic', value: '125' },
    ],
    revision: 2,
  });
  const attrRes = runtime.applyPacket(attrPkt);
  assert.equal(attrRes.applied, true);
  const ex = runtime.getSnapshot().examine;
  assert.equal(ex.staticItemName, 'Blaster Rifle');
  assert.equal(ex.data.rows[0].numeric.kind, 'ratio');
  assert.equal(ex.data.rows[1].group, 'damage');

  // SuiCreatePageMessage -> respondSui -> SuiForceClosePage
  const suiPkt = encodeSuiCreatePageMessage({
    pageId: 99,
    pageName: 'Script.msgBox',
    commands: [
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersNarrow: ['bg.caption.lblTitle', 'text'], parametersWide: ['Confirm Clone'] },
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersNarrow: ['prompt.txt', 'text'], parametersWide: ['Clone here?'] },
      { type: SUI_COMMAND_TYPES.SCT_subscribeToEvent, parametersNarrow: ['btnOk', '9', 'handleOk', 'prompt.txt', 'text'], parametersWide: [] },
    ],
    associatedObjectId: '50',
    associatedLocation: { x: 1, y: 2, z: 3 },
    maxRangeFromObject: 16,
  });
  const suiRes = runtime.applyPacket(suiPkt);
  assert.equal(suiRes.applied, true);
  assert.equal(runtime.getSnapshot().sui.pages[0].title, 'Confirm Clone');

  const suiResp = runtime.respondSui(99, { subscribedEventIndex: 0 });
  assert.deepEqual(parseSuiEventNotification(suiResp.packet), {
    type: 'SuiEventNotification',
    pageId: 99,
    subscribedEventIndex: 0,
    baselineCommandCount: 1,
    subscribedProperties: ['Clone here?'],
  });

  runtime.applyPacket(encodeSuiForceClosePage(99));
  assert.equal(runtime.getSnapshot().sui.pages.length, 0);
});

test('public/parity-interaction.js is pure DOM (no innerHTML/eval) and supports mount/update/destroy', () => {
  const src = readFileSync(join(REPO_ROOT, 'public/parity-interaction.js'), 'utf8');
  for (const forbidden of [/\binnerHTML\b/, /\bouterHTML\b/, /\binsertAdjacentHTML\b/, /\beval\s*\(/, /\bnew\s+Function\b/]) {
    assert.equal(forbidden.test(src), false, `Forbidden sink found in parity-interaction.js: ${forbidden}`);
  }

  const doc = createMockDocument();
  const container = doc.createElement('div');
  const runtime = createInteractionRuntime({ selfId: '1001' });

  const mounted = mountInteractionPanel(container, runtime, { document: doc });
  assert.equal(mounted.el.dataset.parityTier, '2');
  assert.equal(container.children.length, 1);

  // Populate trade, consent, radial (with out-of-range), examine (with XSS payload as plain text)
  runtime.applyPacket(wireMessage('BeginTradeMessage', 2, new PacketWriter().id('2002').build()));
  runtime.tradeAddItem('501');
  runtime.tradeSetMoney(300);

  const cw = new PacketWriter();
  writeStringId(cw, 'consent', 0, 'Allow access?');
  writeProseParticipant(cw, '2002', 'names', 0, '', 'Han');
  writeProseParticipant(cw, '1001', 'names', 0, '', 'Luke');
  writeProseParticipant(cw, '0', '', 0, '', '');
  cw.i32(0).f32(0).u8(0).i32(7);
  runtime.applyPacket(wireMessage('ConsentRequestMessage', 3, cw.build()));

  runtime.applyMessage({
    type: 'ObjectMenuRequest',
    targetId: '50',
    targetCategory: 'Creature',
    range: 10,
    entries: [
      { id: 1, parent: 0, menuItemType: RADIAL_MENU_TYPES.EXAMINE, flags: RADIAL_MENU_FLAGS.F_enabled, label: 'Examine' },
      { id: 2, parent: 0, menuItemType: RADIAL_MENU_TYPES.CONVERSE_START, flags: RADIAL_MENU_FLAGS.F_enabled, label: 'Converse' },
    ],
  });

  runtime.applyPacket(encodeAttributeListMessage({
    networkId: '50',
    staticItemName: 'Test <img src=x onerror=alert(1)>',
    data: [{ name: 'note', value: '<script>evil()</script>' }],
    revision: 1,
  }));

  // Verify trade Accept button click triggers runtime.tradeAccept()
  const acceptBtn = mounted.el.findOne((el) => el.dataset?.action === 'trade-accept');
  assert.ok(acceptBtn);
  assert.equal(acceptBtn.disabled, false);
  acceptBtn.click();
  assert.equal(runtime.getSnapshot().trade.selfAccepted, true);

  // Verify consent Accept button click answers consent
  const consentAcceptBtn = mounted.el.findOne((el) => el.dataset?.action === 'consent-accept');
  assert.ok(consentAcceptBtn);
  consentAcceptBtn.click();
  assert.equal(runtime.getSnapshot().consent.pending.length, 0);

  // Verify radial button disabled state & click
  const radialBtns = mounted.el.findAll((el) => el.dataset?.action === 'radial-select');
  assert.equal(radialBtns.length, 2);
  assert.equal(radialBtns[0].disabled, false);
  assert.equal(radialBtns[1].disabled, true);
  radialBtns[0].click();
  assert.equal(runtime.getSnapshot().radial.selected.menuId, 1);

  // Verify examine text stays strictly plain textContent
  const dd = mounted.el.findOne((el) => el.tagName === 'DD');
  assert.equal(dd.textContent, '<script>evil()</script>');

  // Explicit update works and destroy unsubscribes & detaches idempotently
  mounted.update(runtime.getSnapshot());
  mounted.destroy();
  assert.equal(container.children.length, 0);
  mounted.destroy(); // idempotent

  // Further runtime updates after destroy should not mutate detached DOM
  const prevStatus = mounted.el.findOne((el) => el.dataset?.role === 'status').textContent;
  runtime.tradeAbort();
  assert.equal(mounted.el.findOne((el) => el.dataset?.role === 'status').textContent, prevStatus);
});
