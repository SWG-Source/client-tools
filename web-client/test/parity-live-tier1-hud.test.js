import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { opcode } from '../lib/login.js';
import {
  ALL_POSTURES,
  ALL_STATE_BADGES,
  createHudRuntime,
} from '../lib/parity/live-hud.js';
import {
  COMMAND_TIMER_FLAGS,
  HUD_CONTROLLER_MESSAGE_IDS,
  encodeClientMfdStatusUpdateMessage,
  encodeClientNotificationBoxMessage,
  encodeCommPlayerPayload,
  encodeCommandTimerPayload,
  encodeConGenericMessage,
  encodeExecuteConsoleCommand,
  encodeParametersMessage,
  encodeUpdatePostureMessage,
  encodeUpdatePvpStatusMessage,
} from '../lib/parity/hud-messages.js';
import {
  CREATURE_STATES,
  CREATURE_STATE_NAMES,
  POSTURES,
  POSTURE_NAMES,
  PVP_FACTIONS,
  PVP_FLAGS,
} from '../lib/parity/combat-state-rules.js';
import { mountHudPanel } from '../public/parity-hud.js';

const HUD_UI_PATH = fileURLToPath(new URL('../public/parity-hud.js', import.meta.url));

class BufWriter {
  parts = [];
  u8(v) { this.parts.push(Buffer.from([v & 0xff])); return this; }
  i8(v) { const b = Buffer.alloc(1); b.writeInt8(v); this.parts.push(b); return this; }
  u16(v) { const b = Buffer.alloc(2); b.writeUInt16LE(v); this.parts.push(b); return this; }
  i16(v) { const b = Buffer.alloc(2); b.writeInt16LE(v); this.parts.push(b); return this; }
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); this.parts.push(b); return this; }
  i32(v) { const b = Buffer.alloc(4); b.writeInt32LE(v); this.parts.push(b); return this; }
  u64(v) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); this.parts.push(b); return this; }
  f32(v) { const b = Buffer.alloc(4); b.writeFloatLE(v); this.parts.push(b); return this; }
  id(v) { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); this.parts.push(b); return this; }
  text(s = '') { const raw = Buffer.from(s, 'utf8'); this.u16(raw.length); this.parts.push(raw); return this; }
  bool(v) { return this.u8(v ? 1 : 0); }
  vec3(x, y, z) { return this.f32(x).f32(y).f32(z); }
  bytes(b) { this.parts.push(b); return this; }
  build() { return Buffer.concat(this.parts); }
}

function makeObjControllerPacket(code, target, payloadBuf, value = 0) {
  return new BufWriter()
    .u16(5)
    .u32(opcode('ObjControllerMessage'))
    .u32(0)
    .i32(code)
    .id(target)
    .f32(value)
    .bytes(payloadBuf)
    .build();
}

function makeDeltaPacket(target, wireTag, packageId, updates) {
  const payload = new BufWriter().u16(updates.length);
  for (const [fieldIndex, writeFn] of updates) {
    payload.u16(fieldIndex);
    writeFn(payload);
  }
  const payloadBuf = payload.build();
  const header = new BufWriter()
    .u16(5)
    .u32(opcode('DeltasMessage'))
    .id(target)
    .bytes(Buffer.from(wireTag, 'ascii'))
    .u8(packageId)
    .u32(payloadBuf.length)
    .build();
  return Buffer.concat([header, payloadBuf]);
}

function withByteOffset(buf, offset = 3) {
  const padded = Buffer.alloc(buf.length + offset + 2, 0xaa);
  padded.set(buf, offset);
  return new Uint8Array(padded.buffer, padded.byteOffset + offset, buf.length);
}

// --- Minimal pure-JS mock DOM for mountHudPanel tests ---
class MockElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName).toUpperCase();
    this.ownerDocument = ownerDocument;
    this.className = '';
    this.textContent = '';
    this.dataset = {};
    this.style = {};
    this.disabled = false;
    this.type = '';
    this.attributes = new Map();
    this.children = [];
    this.parentNode = null;
    this.listeners = new Map();
  }

  get firstChild() {
    return this.children[0] ?? null;
  }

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

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type, fn) {
    let list = this.listeners.get(type);
    if (!list) {
      list = [];
      this.listeners.set(type, list);
    }
    list.push(fn);
  }

  removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatchEvent(type) {
    const list = this.listeners.get(type);
    if (!list) return;
    for (const fn of [...list]) fn({ type, target: this });
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent('click');
  }

  findAll(predicate, out = []) {
    if (predicate(this)) out.push(this);
    for (const child of this.children) {
      child.findAll(predicate, out);
    }
    return out;
  }

  findOne(predicate) {
    if (predicate(this)) return this;
    for (const child of this.children) {
      const hit = child.findOne(predicate);
      if (hit) return hit;
    }
    return null;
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

test('createHudRuntime exports exact 41 state badges and 15 postures', () => {
  assert.equal(ALL_STATE_BADGES.length, 41);
  assert.equal(ALL_STATE_BADGES.length, CREATURE_STATES.NumberOfStates);
  for (let i = 0; i < 41; i += 1) {
    assert.equal(ALL_STATE_BADGES[i].bit, i);
    assert.equal(ALL_STATE_BADGES[i].name, CREATURE_STATE_NAMES[i]);
  }
  assert.equal(ALL_STATE_BADGES[4].name, 'alert');
  assert.equal(ALL_STATE_BADGES[4].enumName, 'Meditate');
  assert.equal(ALL_STATE_BADGES[40].name, 'kineticBurned');

  assert.equal(ALL_POSTURES.length, 15);
  assert.equal(ALL_POSTURES.length, POSTURES.NumberOfPostures);
  for (let i = 0; i < 15; i += 1) {
    assert.equal(ALL_POSTURES[i].id, i);
    assert.equal(ALL_POSTURES[i].name, POSTURE_NAMES[i]);
  }
});

test('applyPacket decodes real binary HUD wire packets and non-zero byteOffset subarrays', () => {
  let now = 1000;
  const rt = createHudRuntime({ playerId: '100', playerLevel: 10, clock: () => now });

  // UpdatePostureMessage -> Crouched (1)
  const posturePkt = encodeUpdatePostureMessage({ posture: POSTURES.Crouched, target: '100' });
  assert.deepEqual(rt.applyPacket(withByteOffset(posturePkt, 5)), {
    ok: true,
    type: 'UpdatePostureMessage',
  });
  assert.equal(rt.getSnapshot().posture.id, POSTURES.Crouched);
  assert.equal(rt.getSnapshot().posture.name, 'crouched');

  // UpdatePvpStatusMessage
  const pvpFlags = PVP_FLAGS.Declared | PVP_FLAGS.IsPlayer | PVP_FLAGS.YouCanAttack;
  const pvpPkt = encodeUpdatePvpStatusMessage({
    flags: pvpFlags,
    factionId: PVP_FACTIONS.Rebel,
    target: '100',
  });
  assert.equal(rt.applyPacket(pvpPkt).ok, true);
  const pvpSnap = rt.getSnapshot().player.pvp;
  assert.equal(pvpSnap.declared, true);
  assert.equal(pvpSnap.overt, true);
  assert.equal(pvpSnap.isPlayer, true);
  assert.equal(pvpSnap.attackable, true);
  assert.equal(rt.getSnapshot().player.factionId, PVP_FACTIONS.Rebel);

  // ClientMfdStatusUpdateMessage -> adds radar waypoint blip
  const mfdPkt = encodeClientMfdStatusUpdateMessage({
    sceneName: 'tatooine',
    sourceId: '202',
    worldCoordinates: { x: 10, y: 0, z: 20 },
  });
  assert.equal(rt.applyPacket(mfdPkt).ok, true);
  const wpBlip = rt.getSnapshot().radar.blips.find((b) => b.key === '202');
  assert.ok(wpBlip);
  assert.equal(wpBlip.kind, 'waypoint');
  assert.ok(Math.abs(wpBlip.distance - Math.hypot(10, 20)) < 0.01);

  // ParametersMessage
  assert.equal(rt.applyPacket(encodeParametersMessage({ weatherUpdateInterval: 42, entertainerCaptchaPercent: 35 })).ok, true);
  assert.deepEqual(rt.getSnapshot().parameters, { weatherUpdateInterval: 42, entertainerCaptchaPercent: 35 });

  // ClientNotificationBoxMessage + cancel
  const notePkt = encodeClientNotificationBoxMessage({
    sequenceId: 7,
    player: '100',
    contents: 'Welcome to Mos Eisley',
    useNotificationIcon: true,
    iconStyle: 2,
    timeout: 10,
    channel: 0,
    sound: '',
  });
  assert.equal(rt.applyPacket(notePkt).ok, true);
  assert.equal(rt.getSnapshot().notifications.length, 1);
  assert.equal(rt.getSnapshot().notifications[0].contents, 'Welcome to Mos Eisley');

  // ConGenericMessage + ExecuteConsoleCommand
  assert.equal(rt.applyPacket(encodeConGenericMessage({ msg: 'Ready', msgId: 9 })).ok, true);
  assert.equal(rt.applyPacket(encodeExecuteConsoleCommand({ command: '/sit' })).ok, true);
  assert.equal(rt.getSnapshot().console.length, 2);

  // ObjControllerMessage: CM_commPlayer (1015)
  const commBody = encodeCommPlayerPayload({ senderId: '303', text: 'Incoming patrol' });
  assert.equal(rt.applyPacket(makeObjControllerPacket(HUD_CONTROLLER_MESSAGE_IDS.CM_commPlayer, '100', commBody)).ok, true);
  assert.equal(rt.getSnapshot().comms.length, 1);
  assert.equal(rt.getSnapshot().comms[0].text, 'Incoming patrol');

  // Malformed/truncated packets never throw
  assert.equal(rt.applyPacket(null).ok, false);
  assert.equal(rt.applyPacket(new Uint8Array([1, 2, 3])).ok, false);
  assert.equal(rt.applyPacket(posturePkt.subarray(0, 8)).ok, false);
});

test('CREO and GRUP binary DeltasMessage packets update HAM, states, posture, buffs, and group frame', () => {
  const now = 5000;
  const rt = createHudRuntime({ playerId: '100', clock: () => now });

  // CREO package 3 indices (ClientObject=4, TangibleObject=9 -> 13 base fields):
  //   13: serverPosture (i8)
  //   17: shockWounds (i32)
  //   18: states (u64)
  const all41Mask = (1n << 41n) - 1n;
  const creo3Delta = makeDeltaPacket('100', 'OERC', 3, [
    [13, (w) => w.i8(POSTURES.Crouched)],
    [17, (w) => w.i32(125)],
    [18, (w) => w.u64(all41Mask)],
  ]);
  assert.equal(rt.applyPacket(creo3Delta).ok, true);

  let snap = rt.getSnapshot();
  assert.equal(snap.posture.id, POSTURES.Crouched);
  assert.equal(snap.states.activeCount, 41);
  assert.equal(snap.states.badges.every((b) => b.active), true);
  assert.equal(snap.states.hasUnknownBits, false);

  // CREO package 6 indices (ClientObject NP=2, TangibleObject NP=6 -> 8 base fields):
  //   21: attributes vector (SETALL with 6 ints)
  //   22: maxAttributes vector (SETALL with 6 ints)
  //   26: buffs map (ADD 1 buff)
  const creo6Delta = makeDeltaPacket('100', 'OERC', 6, [
    [21, (w) => w.u32(7).u32(1).u8(3).u16(6).i32(800).i32(100).i32(600).i32(100).i32(450).i32(100)],
    [22, (w) => w.u32(7).u32(1).u8(3).u16(6).i32(1200).i32(100).i32(900).i32(100).i32(700).i32(100)],
    [26, (w) => w.u32(1).u32(1).u8(0).u32(999).u32(60).f32(50).u32(60).id('100').u32(2)],
  ]);
  assert.equal(rt.applyPacket(creo6Delta).ok, true);
  snap = rt.getSnapshot();
  assert.equal(snap.ham.health.current, 800);
  assert.equal(snap.ham.health.max, 1200);
  assert.equal(snap.ham.action.current, 600);
  assert.equal(snap.ham.action.max, 900);
  assert.equal(snap.ham.mind, undefined);
  assert.equal(snap.buffs.buffs.length, 1);
  assert.equal(snap.buffs.buffs[0].stacks, 2);

  // GRUP package 6 index 2 (ClientObject NP=2 -> groupMembers vector at index 2)
  const grup6Delta = makeDeltaPacket('500', 'PURG', 6, [
    [2, (w) => w.u32(3).u32(1).u8(3).u16(2).id('100').text('Luke').id('101').text('Leia')],
    [5, (w) => w.i16(25)],
    [7, (w) => w.id('101')],
  ]);
  assert.equal(rt.applyPacket(grup6Delta).ok, true);
  snap = rt.getSnapshot();
  assert.equal(snap.group.size, 2);
  assert.equal(snap.group.members[0].name, 'Luke');
  assert.equal(snap.group.members[0].isLeader, true);
  assert.equal(snap.group.members[1].name, 'Leia');
  assert.equal(snap.group.members[1].isMasterLooter, true);
});

test('all 41 state bits flip individually and unknown bit 41 sets hasUnknownBits', () => {
  const rt = createHudRuntime({ playerId: '1' });
  for (let bit = 0; bit < 41; bit += 1) {
    const mask = 1n << BigInt(bit);
    assert.equal(rt.applyMessage({ type: 'StateUpdate', states: mask }).ok, true);
    const snap = rt.getSnapshot();
    assert.deepEqual(snap.states.bits, [bit]);
    assert.deepEqual(snap.states.names, [CREATURE_STATE_NAMES[bit]]);
    assert.equal(snap.states.activeCount, 1);
    assert.equal(snap.states.badges[bit].active, true);
    assert.equal(snap.states.hasUnknownBits, false);
  }

  // Unknown bit 41
  rt.applyMessage({ type: 'StateUpdate', states: (1n << 41n) | (1n << 0n) });
  const snap = rt.getSnapshot();
  assert.deepEqual(snap.states.bits, [0]);
  assert.equal(snap.states.hasUnknownBits, true);
  assert.equal(snap.states.unknownMask, (1n << 41n).toString());
});

test('vital pools ignore wounds/encumbrance, omit Mind, and only Health 0 incapacitates', () => {
  const rt = createHudRuntime({ playerId: '1' });
  rt.applyMessage({
    type: 'HamUpdate',
    current: [900, 100, 0, 100, 100, 100],
    max: [1000, 100, 800, 100, 600, 100],
    wounds: [300, 0, 200, 0, 600, 0],
    encumbrance: [45, 30, 15],
  });

  const { ham } = rt.getSnapshot();
  assert.equal(ham.health.max, 1000);
  assert.equal(ham.health.clampedCurrent, 900);
  assert.equal(ham.health.ratio, 0.9);
  assert.equal(ham.health.incapacitated, false);
  assert.equal(ham.health.wounds, undefined);
  assert.equal(ham.health.encumbrance, undefined);

  assert.equal(ham.action.max, 800);
  assert.equal(ham.action.clampedCurrent, 0);
  assert.equal(ham.action.ratio, 0);
  assert.equal(ham.action.incapacitated, false);
  assert.equal(ham.action.wounds, undefined);
  assert.equal(ham.action.encumbrance, undefined);

  assert.equal(ham.mind, undefined);
  assert.equal(ham.encumbrance, undefined);

  rt.applyMessage({
    type: 'HamUpdate',
    current: [0, 100, 0, 100, 100, 100],
  });
  const afterZeroHealth = rt.getSnapshot().ham;
  assert.equal(afterZeroHealth.health.clampedCurrent, 0);
  assert.equal(afterZeroHealth.health.incapacitated, true);
  assert.equal(afterZeroHealth.action.incapacitated, false);
});

test('toolbar slot click fires onCommand and respects CM_commandTimer cooldowns', () => {
  let now = 2000;
  const commands = [];
  const rt = createHudRuntime({
    playerId: '1',
    clock: () => now,
    onCommand: (event) => commands.push(event),
    toolbarBindings: [
      {
        slot: 0,
        binding: { kind: 'action', actionId: 'overchargeShot1', label: 'Overcharge', cooldownGroup: '77' },
      },
      {
        slot: 1,
        binding: { kind: 'macro', text: '/stand; /peace', label: 'Stand' },
      },
    ],
  });

  // Spawn & target enemy entity
  rt.applyMessage({
    type: 'EntityUpsert',
    id: '55',
    name: 'Stormtrooper',
    level: 12,
    kind: 'npc',
    position: { x: 12, y: 0, z: 0 },
  });
  rt.setTarget('55');

  // Slot 0 fires immediately with active targetId
  const first = rt.triggerToolbarSlot(0);
  assert.equal(first.ok, true);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].command, 'overchargeShot1');
  assert.equal(commands[0].targetId, '55');

  // Empty slot fails safely
  assert.deepEqual(rt.triggerToolbarSlot(5), { ok: false, reason: 'emptySlot', pane: 0, slot: 5 });

  // Apply CM_commandTimer setting cooldown group 77 to 1s / 4s (3s remaining)
  const timerPayload = encodeCommandTimerPayload({
    flags: 1 << COMMAND_TIMER_FLAGS.F_cooldown,
    sequenceId: 1,
    commandNameCrc: 0x12345678,
    cooldownGroup: 77,
    timers: { cooldown: { current: 1, max: 4 } },
  });
  assert.equal(
    rt.applyPacket(makeObjControllerPacket(HUD_CONTROLLER_MESSAGE_IDS.CM_commandTimer, '1', timerPayload)).ok,
    true,
  );

  // Blocked while cooling down
  const blocked = rt.triggerToolbarSlot(0);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'cooldown');
  assert.equal(commands.length, 1);

  // Advance past cooldown -> fires again
  now += 3500;
  const second = rt.triggerToolbarSlot(0);
  assert.equal(second.ok, true);
  assert.equal(commands.length, 2);

  // Macro slot fires too
  assert.equal(rt.triggerToolbarSlot(1).ok, true);
  assert.equal(commands[2].command, '/stand; /peace');
});

test('public/parity-hud.js is pure DOM with zero forbidden HTML/eval sinks or imports', () => {
  const src = readFileSync(HUD_UI_PATH, 'utf8');
  assert.equal(/\binnerHTML\b/.test(src), false);
  assert.equal(/\bouterHTML\b/.test(src), false);
  assert.equal(/\binsertAdjacentHTML\b/.test(src), false);
  assert.equal(/\beval\s*\(/.test(src), false);
  assert.equal(/\bnew\s+Function\b/.test(src), false);
  assert.equal(/\bdocument\.write\b/.test(src), false);
  assert.equal(/^\s*import\s/m.test(src), false);
  assert.equal(/\brequire\s*\(/.test(src), false);
});

test('mountHudPanel mounts, renders all Tier-1 sections, handles toolbar clicks, updates, and destroys cleanly', () => {
  const now = 1000;
  const commands = [];
  const doc = createMockDocument();
  const container = doc.createElement('div');
  const rt = createHudRuntime({
    playerId: '1',
    playerLevel: 10,
    slotsPerPane: 4,
    clock: () => now,
    onCommand: (evt) => commands.push(evt),
    toolbarBindings: [
      { slot: 0, binding: { kind: 'action', actionId: 'burstRun', label: 'Burst Run' } },
    ],
  });

  const panel = mountHudPanel(container, rt, { document: doc });
  assert.equal(panel.el.dataset.parityTier, '1');
  assert.equal(container.children.length, 1);

  // Push rich state across every HUD section
  rt.applyMessage({
    type: 'HamUpdate',
    current: [800, 100, 700, 100, 600, 100],
    max: [1000, 100, 900, 100, 800, 100],
    wounds: [100, 0, 50, 0, 25, 0],
    encumbrance: [10, 20, 30],
  });
  rt.applyPacket(encodeUpdatePostureMessage({ posture: POSTURES.Prone, target: '1' }));
  rt.applyMessage({ type: 'StateUpdate', states: (1n << 41n) - 1n });
  rt.applyMessage({
    type: 'BuffUpdate',
    buff: { id: 'b1', name: 'Doctor Health', kind: 'buff', stacks: 1, durationMs: 30000 },
  });
  rt.applyMessage({
    type: 'EntityUpsert',
    id: '88',
    name: 'Krayt Dragon',
    level: 18,
    kind: 'creature',
    position: { x: 30, y: 0, z: 40 },
  });
  rt.setTarget('88');
  rt.applyMessage({
    type: 'GroupUpdate',
    members: [
      { key: '1', name: 'Player', level: 10, online: true },
      { key: '2', name: 'Medic', level: 12, online: true },
    ],
    lootRule: 'lottery',
  });

  // Assert rendered DOM contents
  assert.equal(panel.el.findOne((n) => n.className === 'parity-hud-heading').textContent, 'Vitals');
  const poolRows = panel.el.findAll((n) => n.dataset?.pool !== undefined);
  assert.deepEqual(poolRows.map((n) => n.dataset.pool), ['health', 'action']);
  assert.equal(panel.el.findAll((n) => n.className === 'parity-hud-meter-wounds').length, 0);
  assert.equal(
    panel.el.findAll((n) => typeof n.textContent === 'string' && (n.textContent.includes('W: ') || n.textContent.includes('E: '))).length,
    0,
  );
  assert.equal(poolRows[0].findOne((n) => n.className === 'parity-hud-meter-label').textContent, 'Health: 800/1000');
  assert.equal(poolRows[1].findOne((n) => n.className === 'parity-hud-meter-label').textContent, 'Action: 700/900');
  const badges = panel.el.findAll((n) => n.dataset?.stateBit !== undefined);
  assert.equal(badges.length, 41);
  assert.equal(panel.el.findOne((n) => n.dataset?.role === 'posture-label').textContent, 'Posture: prone');
  assert.equal(panel.el.findAll((n) => n.dataset?.postureId !== undefined).length, 15);
  assert.match(panel.el.findOne((n) => n.dataset?.role === 'intended-target').textContent, /Krayt Dragon/);
  assert.equal(panel.el.findAll((n) => n.dataset?.buffId === 'b1').length, 1);
  assert.equal(panel.el.findAll((n) => n.dataset?.memberKey !== undefined).length, 2);
  assert.match(panel.el.findOne((n) => n.dataset?.role === 'group-summary').textContent, /2\/8 \(LO\)/);
  assert.equal(panel.el.findAll((n) => n.dataset?.entityKey === '88').length, 1);

  // Clicking toolbar button triggers runtime callback
  const slot0Btn = panel.el.findOne((n) => n.dataset?.slot === '0');
  assert.ok(slot0Btn);
  slot0Btn.click();
  assert.equal(commands.length, 1);
  assert.equal(commands[0].command, 'burstRun');
  assert.equal(commands[0].targetId, '88');

  // Explicit update() works and destroy() removes DOM + unsubscribes idempotently
  panel.update(rt.getSnapshot());
  panel.destroy();
  panel.destroy();
  assert.equal(container.children.length, 0);

  // Updates after destroy must not throw or re-render
  rt.applyMessage({ type: 'StateUpdate', states: 0n });
  assert.equal(container.children.length, 0);
});

test('subscribe/unsubscribe and reset behave deterministically', () => {
  const rt = createHudRuntime({ playerId: '1' });
  const seen = [];
  const unsub = rt.subscribe((s) => seen.push(s.posture.name));
  rt.applyPacket(encodeUpdatePostureMessage({ posture: POSTURES.Sitting, target: '1' }));
  unsub();
  unsub();
  rt.applyPacket(encodeUpdatePostureMessage({ posture: POSTURES.Upright, target: '1' }));
  assert.deepEqual(seen, ['sitting']);

  rt.reset();
  const snap = rt.getSnapshot();
  assert.equal(snap.posture.id, POSTURES.Upright);
  assert.equal(snap.states.activeCount, 0);
  assert.equal(snap.group.size, 0);
  assert.equal(snap.target.intended, null);
});
