import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { opcode, LoginError } from '../lib/login.js';
import { createCharacterRuntime } from '../lib/parity/live-character.js';
import { mountCharacterPanel } from '../public/parity-character.js';
import {
  BUFF_BUILDER_ORIGIN,
  encodeBuffBuilderStartMessage,
  encodeBuffBuilderChangeMessage,
} from '../lib/parity/crafting-buff-messages.js';
import {
  encodeCyberneticsChangeRequest,
  encodeCyberneticsOpen,
  encodeImageDesignChange,
  encodeImageDesignStart,
} from '../lib/parity/controller-wave2.js';
import { encodeExpertiseRequestMessage } from '../lib/parity/client-misc-messages.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

class BufWriter {
  chunks = [];
  u16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16LE(v);
    this.chunks.push(b);
    return this;
  }
  u32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0);
    this.chunks.push(b);
    return this;
  }
  i32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32LE(v);
    this.chunks.push(b);
    return this;
  }
  f32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeFloatLE(v);
    this.chunks.push(b);
    return this;
  }
  id(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeBigInt64LE(BigInt(v));
    this.chunks.push(b);
    return this;
  }
  vector(x, y, z) {
    return this.f32(x).f32(y).f32(z);
  }
  text(s) {
    const bytes = Buffer.from(s, 'utf8');
    this.u16(bytes.length);
    this.chunks.push(bytes);
    return this;
  }
  wide(s) {
    const bytes = Buffer.from(s, 'utf16le');
    this.u32(bytes.length / 2);
    this.chunks.push(bytes);
    return this;
  }
  header(name, memberCount) {
    return this.u16(memberCount).u32(opcode(name));
  }
  build() {
    return Buffer.concat(this.chunks);
  }
}

function wrapController(controllerId, receiverId, payload) {
  return Buffer.concat([
    new BufWriter()
      .header('ObjControllerMessage', 5)
      .u32(0x23)
      .u32(controllerId)
      .id(receiverId)
      .u32(0)
      .build(),
    payload,
  ]);
}

function makeMockDocument() {
  class MockNode {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.placeholder = '';
      this.type = '';
      this.rows = 0;
      this.dataset = {};
      this.children = [];
      this.parentNode = null;
      this._listeners = new Map();
    }
    get firstChild() {
      return this.children[0] ?? null;
    }
    appendChild(child) {
      if (child.parentNode && child.parentNode !== this) {
        child.parentNode.removeChild(child);
      }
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
      const list = this._listeners.get(type) ?? [];
      list.push(fn);
      this._listeners.set(type, list);
    }
    removeEventListener(type, fn) {
      const list = this._listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatch(type) {
      const list = [...(this._listeners.get(type) ?? [])];
      for (const fn of list) fn({ type, target: this });
    }
  }

  return {
    createElement: (tag) => new MockNode(tag),
  };
}

function collectNodes(root, predicate, out = []) {
  if (predicate(root)) out.push(root);
  for (const child of root.children ?? []) {
    collectNodes(child, predicate, out);
  }
  return out;
}

function collectText(root) {
  let text = root.textContent || '';
  for (const child of root.children ?? []) {
    text += ` ${collectText(child)}`;
  }
  return text;
}

test('live character runtime decodes real binary sheet, faction, collection, money, and buff packets', () => {
  let nowMs = 1_000;
  const runtime = createCharacterRuntime({ clock: () => nowMs });
  const events = [];
  const unsub = runtime.subscribe((snap) => events.push(snap.seq));

  const sheetPkt = new BufWriter()
    .header('CharacterSheetResponseMessage', 12)
    .i32(1700000000)
    .i32(3600)
    .vector(10, 5, -20)
    .text('tatooine')
    .vector(1, 2, 3)
    .text('naboo')
    .vector(100, 12, -200)
    .text('corellia')
    .text('Coronet')
    .wide('Mara Jade')
    .i32(4)
    .build();

  const resLocPkt = new BufWriter()
    .header('CharacterSheetResponseResLoc', 2)
    .text('tatooine 3520 5 -4801')
    .text('Mos Eisley')
    .build();

  const moneyPkt = new BufWriter()
    .header('PlayerMoneyResponse', 3)
    .i32(25000)
    .i32(500000)
    .build();

  const namePkt = new BufWriter()
    .header('CharacterNameChanged', 2)
    .text('Basilisk')
    .id('9001')
    .wide('Luke Skywalker')
    .build();

  const unlockedPkt = new BufWriter()
    .header('CharacterChangedUnlocked', 2)
    .text('Basilisk')
    .id('9001')
    .build();

  const factionPkt = new BufWriter()
    .header('FactionResponseMessage', 6)
    .i32(1200)
    .i32(-300)
    .i32(55)
    .u32(2)
    .text('jabba')
    .text('tusken_raider')
    .u32(2)
    .f32(250.5)
    .f32(-5000)
    .build();

  const colPkt = new BufWriter()
    .header('CollectionServerFirstListResponse', 2)
    .text('v2.1.0')
    .i32(2)
    .i32(1710000000)
    .text('col_krayt_hunter')
    .id('1001')
    .wide('Luke')
    .i32(1710003600)
    .text('col_rancor_tamer')
    .id('1002')
    .wide('Leia')
    .build();

  // Pass Uint8Array view for sheet packet to verify zero Buffer-only assumptions.
  const sheetView = new Uint8Array(sheetPkt.buffer, sheetPkt.byteOffset, sheetPkt.byteLength);
  assert.equal(runtime.applyPacket(sheetView).applied, true);
  assert.equal(runtime.applyPacket(resLocPkt).applied, true);
  assert.equal(runtime.applyPacket(moneyPkt).applied, true);
  assert.equal(runtime.applyPacket(namePkt).applied, true);
  assert.equal(runtime.applyPacket(unlockedPkt).applied, true);
  assert.equal(runtime.applyPacket(factionPkt).applied, true);
  assert.equal(runtime.applyPacket(colPkt).applied, true);

  const buffStartPkt = encodeBuffBuilderStartMessage({ bufferId: '5001', recipientId: '9001' });
  const buffChangePkt = encodeBuffBuilderChangeMessage({
    bufferId: '5001',
    recipientId: '9001',
    startingTime: 1700000500,
    bufferRequiredCredits: 7500,
    accepted: true,
    origin: BUFF_BUILDER_ORIGIN.O_BUFFER,
    components: [
      { name: 'bm_strength', count: 4, expertiseModifier: 2 },
      { name: 'bm_precision', count: 2, expertiseModifier: 1 },
    ],
  });
  nowMs = 1_500;
  assert.equal(runtime.applyPacket(buffStartPkt).applied, true);
  assert.equal(runtime.applyPacket(buffChangePkt).applied, true);

  const idStart = wrapController(
    570,
    '9001',
    encodeImageDesignStart({
      designerId: '7001',
      recipientId: '9001',
      terminalId: '8001',
      currentHoloEmote: 'sparkle',
    }),
  );
  const idChange = wrapController(
    568,
    '9001',
    encodeImageDesignChange({
      designerId: '7001',
      recipientId: '9001',
      terminalId: '8001',
      newHairSet: false,
      newHairAsset: '',
      hairCustomizationData: '',
      designType: 0,
      startingTime: 1700000600,
      designerRequiredCredits: 500,
      recipientPaidCredits: 500,
      accepted: false,
      origin: 0,
      bodySkillMod: 10,
      faceSkillMod: 10,
      markingsSkillMod: 0,
      hairSkillMod: 15,
      morphChanges: [{ name: 'nose_width', value: 0.5 }],
      indexChanges: [{ name: 'hair_color', value: 12 }],
      holoEmote: 'imperial',
    }),
  );
  assert.equal(runtime.applyPacket(idStart).applied, true);
  assert.equal(runtime.applyPacket(idChange).applied, true);

  const expPkt = encodeExpertiseRequestMessage({
    addExpertisesList: ['bh_accuracy_1', 'bh_defense_1'],
    clearAllExpertisesFirst: false,
  });
  assert.equal(runtime.applyPacket(expPkt).applied, true);

  const snap = runtime.getSnapshot();
  assert.equal(snap.sheet.citizensOf, 'Mos Eisley');
  assert.equal(snap.sheet.spouseName, 'Mara Jade');
  assert.equal(snap.sheet.lotsUsed, 4);
  assert.deepEqual(snap.money, { cash: 25000, bank: 500000 });
  assert.equal(snap.characters[0].name, 'Luke Skywalker');
  assert.equal(snap.characters[0].characterType, 'Jedi');
  assert.equal(snap.factions.rebel, 1200);
  assert.equal(snap.factions.imperial, -300);
  assert.equal(snap.factions.npc.length, 2);
  assert.equal(snap.collections.version, 'v2.1.0');
  assert.equal(snap.collections.items.length, 2);
  assert.equal(snap.collections.items[0].serverFirst.holderName, 'Luke');
  assert.equal(snap.buffBuilder.accepted, true);
  assert.equal(snap.buffBuilder.requiredCredits, 7500);
  assert.equal(snap.buffBuilder.components.length, 2);
  assert.equal(snap.buffBuilder.display.buffs.length, 2);
  assert.equal(snap.imageDesigner.active, true);
  assert.equal(snap.imageDesigner.holoEmote, 'imperial');
  assert.equal(snap.imageDesigner.previewCount, 2);
  assert.equal(snap.expertise.spentPoints, 2);
  assert.deepEqual(snap.expertise.requested, ['bh_accuracy_1', 'bh_defense_1']);
  assert.equal(events.length, 12);

  unsub();

  // Unknown wire opcode ignored cleanly; truncated known opcode throws LoginError('protocol').
  const unknown = new BufWriter().header('UnknownTier4Msg', 1).build();
  assert.deepEqual(runtime.applyPacket(unknown), {
    ok: true,
    applied: false,
    type: null,
    message: null,
  });
  assert.throws(
    () => runtime.applyPacket(sheetPkt.subarray(0, 10)),
    (err) => err instanceof LoginError && err.code === 'protocol',
  );
});

test('inventory equip/unequip/move/drop, cybernetics, bio sanitization, immutability, and reset work deterministically', () => {
  const runtime = createCharacterRuntime({
    clock: () => 500,
    initialItems: [
      { key: 'jacket_1', name: 'Flight Jacket', parent: 'bag', slots: ['chest2'] },
      { key: 'jacket_2', name: 'Leather Vest', parent: 'bag', slots: ['chest2'] },
      { key: 'satchel_1', name: 'Field Satchel', parent: 'bag', container: true },
      { key: 'locked_ring', name: 'Heirloom Ring', parent: 'bag', slots: ['ring_l'], locked: true },
      {
        key: '8101',
        name: 'S-12 Cyber Arm',
        parent: 'bag',
        isCybernetic: true,
        compatibleSlots: ['arm_left'],
        condition: 80,
        maxCondition: 100,
      },
    ],
    initialDataStorage: [
      { key: 'dp_1', name: 'Coronet Waypoint', category: 'Data' },
    ],
    initialMilestones: [
      { key: 'ms_pilot', title: 'Pilot Basics', current: 2, target: 2 },
    ],
  });

  // Equip jacket_1 then swap with jacket_2 in same slot.
  assert.equal(runtime.equipItem('jacket_1', 'chest2').ok, true);
  assert.equal(runtime.getSnapshot().equipment.slots.chest2, 'jacket_1');

  assert.equal(runtime.equipItem('jacket_2', 'chest2').ok, true);
  assert.equal(runtime.getSnapshot().equipment.slots.chest2, 'jacket_2');
  assert.equal(
    runtime.getSnapshot().inventory.items.find((i) => i.key === 'jacket_1').parent,
    'bag',
  );

  // Move jacket_1 into satchel_1 and dp_1 into bag, then back into datapad.
  assert.equal(runtime.moveItem('jacket_1', 'satchel_1').ok, true);
  assert.equal(
    runtime.getSnapshot().inventory.items.find((i) => i.key === 'jacket_1').parent,
    'satchel_1',
  );
  assert.equal(runtime.moveItem('jacket_1', 'datapad').ok, true);
  assert.ok(runtime.getSnapshot().dataStorage.items.some((i) => i.key === 'jacket_1'));

  // Circular move and locked item guards.
  assert.equal(runtime.moveItem('satchel_1', 'satchel_1').code, 'circular_move');
  assert.equal(runtime.equipItem('locked_ring', 'ring_l').code, 'item_locked');

  // Unequip and drop guards.
  assert.equal(runtime.unequipItem('jacket_2').ok, true);
  assert.equal(runtime.getSnapshot().equipment.slots.chest2, undefined);
  assert.equal(runtime.dropItem('jacket_2', { confirmed: false }).code, 'confirmation_required');
  assert.equal(runtime.dropItem('jacket_2').ok, true);
  assert.equal(
    runtime.getSnapshot().inventory.items.some((i) => i.key === 'jacket_2'),
    false,
  );

  // Cybernetics open & install via real controller packets.
  assert.equal(
    runtime.applyPacket(
      wrapController(1201, '9001', encodeCyberneticsOpen({ openType: 1, npcId: '6001' })),
    ).applied,
    true,
  );
  assert.equal(
    runtime.applyPacket(
      wrapController(
        1202,
        '9001',
        encodeCyberneticsChangeRequest({
          changeType: 0,
          cyberneticPiece: '8101',
          target: '9001',
        }),
      ),
    ).applied,
    true,
  );
  assert.equal(runtime.getSnapshot().cybernetics.open, true);
  assert.equal(runtime.getSnapshot().cybernetics.installed.length, 1);
  assert.equal(runtime.getSnapshot().cybernetics.installed[0].slot, 'arm_left');

  // Bio sanitization (bidi/control chars removed, trimmed, status dirty).
  const bioRes = runtime.updateBio('Hello\u202E\u0007\r\n\r\n\r\nWorld  ');
  assert.equal(bioRes.ok, true);
  assert.equal(bioRes.text, 'Hello\n\nWorld');
  assert.equal(runtime.getSnapshot().biography.status, 'dirty');

  // Snapshot immutability check.
  const snapBefore = runtime.getSnapshot();
  assert.throws(() => {
    snapBefore.inventory.items.push({ key: 'evil' });
  }, TypeError);

  // Reset clears state cleanly.
  const resetSnap = runtime.reset();
  assert.equal(resetSnap.inventory.items.length, 0);
  assert.equal(resetSnap.equipment.equipped.length, 0);
  assert.equal(resetSnap.dataStorage.items.length, 0);
  assert.equal(resetSnap.biography.text, '');
  assert.equal(resetSnap.cybernetics.open, false);
  assert.equal(resetSnap.cybernetics.installed.length, 0);
  assert.equal(resetSnap.buffBuilder.components.length, 0);
});

test('public/parity-character.js contains zero unsafe DOM sinks or external deps', () => {
  const src = readFileSync(join(REPO_ROOT, 'public/parity-character.js'), 'utf8');
  assert.equal(/\binnerHTML\b/.test(src), false);
  assert.equal(/\bouterHTML\b/.test(src), false);
  assert.equal(/\binsertAdjacentHTML\b/.test(src), false);
  assert.equal(/\beval\s*\(/.test(src), false);
  assert.equal(/\bnew\s+Function\b/.test(src), false);
  assert.equal(/^\s*import\s/m.test(src), false);
});

test('mountCharacterPanel mounts, reacts to runtime updates, dispatches actions, and destroys cleanly', () => {
  const doc = makeMockDocument();
  const container = doc.createElement('div');
  const runtime = createCharacterRuntime({
    clock: () => 2_000,
    initialItems: [
      { key: 'boots_1', name: 'Scout Boots', parent: 'bag', slots: ['shoes'] },
    ],
    initialDataStorage: [
      { key: 'holocron_1', name: 'Old Holocron', category: 'Data' },
    ],
    initialBio: 'Pilot of Corellia',
  });

  const panel = mountCharacterPanel(container, runtime, { document: doc });
  assert.equal(panel.el.dataset.parityTier, '4');
  assert.equal(container.children.length, 1);

  const initialText = collectText(panel.el);
  assert.match(initialText, /Scout Boots/);
  assert.match(initialText, /Old Holocron/);
  assert.match(initialText, /Character Sheet/);
  assert.match(initialText, /Faction Standings/);
  assert.match(initialText, /Collections/);
  assert.match(initialText, /Cybernetics/);
  assert.match(initialText, /Image Designer/);
  assert.match(initialText, /Buff Builder/);

  // Update bio via DOM button click.
  const bioInput = collectNodes(panel.el, (n) => n.className === 'pc-bio-input')[0];
  const bioSaveBtn = collectNodes(panel.el, (n) => n.className === 'pc-bio-save')[0];
  assert.equal(bioInput.value, 'Pilot of Corellia');
  bioInput.value = 'Updated Rebel Scout';
  bioSaveBtn.dispatch('click');
  assert.equal(runtime.getSnapshot().biography.text, 'Updated Rebel Scout');

  // Equip boots_1 via DOM Equip button.
  const equipBtn = collectNodes(panel.el, (n) => String(n.className).includes('pc-btn-equip'))[0];
  equipBtn.dispatch('click');
  assert.equal(runtime.getSnapshot().equipment.slots.shoes, 'boots_1');
  assert.match(collectText(panel.el), /shoes: Scout Boots/);

  // Unequip boots_1 via DOM Unequip button.
  const unequipBtn = collectNodes(panel.el, (n) => String(n.className).includes('pc-btn-unequip'))[0];
  unequipBtn.dispatch('click');
  assert.equal(runtime.getSnapshot().equipment.slots.shoes, undefined);

  // Move boots_1 to DataStorage via DOM Move button.
  const moveBtn = collectNodes(panel.el, (n) => String(n.className).includes('pc-btn-move'))[0];
  moveBtn.dispatch('click');
  assert.ok(runtime.getSnapshot().dataStorage.items.some((i) => i.key === 'boots_1'));

  // Drop boots_1 via DOM Drop button.
  const dropBtn = collectNodes(panel.el, (n) => String(n.className).includes('pc-btn-drop'))[0];
  dropBtn.dispatch('click');
  assert.equal(runtime.getSnapshot().inventory.items.some((i) => i.key === 'boots_1'), false);

  // Destroy detaches element and unsubscribes (subsequent runtime updates don't re-render).
  panel.destroy();
  panel.destroy(); // idempotent
  assert.equal(container.children.length, 0);
  runtime.updateBio('After destroy');
  assert.equal(bioInput.value, 'Updated Rebel Scout');
});
