import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { opcode } from '../lib/login.js';
import { createCombatRuntime } from '../lib/parity/live-combat.js';
import { mountCombatPanel } from '../public/parity-combat.js';
import { buildCombatScenario } from '../lib/parity/protocol-simulator.js';
import {
  CM_CODES,
  encodeCommandQueueRemove,
  encodeCommandTimer,
  encodeCombatSpam,
  encodeObjControllerMessage,
  encodeShowFlyText,
} from '../lib/parity/controller-messages.js';
import {
  SUI_COMMAND_TYPES,
  encodeSuiCreatePageMessage,
  encodeSuiForceClosePage,
} from '../lib/parity/core-world-messages.js';
import { encodeUpdatePostureMessage } from '../lib/parity/hud-messages.js';
import { POSTURES } from '../lib/parity/combat-state-rules.js';
import { COMMAND_ERROR_CODE } from '../lib/parity/gameplay-workflows.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

function makeMockDocument() {
  class MockElement {
    constructor(tagName) {
      this.tagName = String(tagName).toUpperCase();
      this.className = '';
      this.textContent = '';
      this.dataset = {};
      this.type = '';
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.ownerDocument = doc;
    }

    appendChild(child) {
      if (child.parentNode) {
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

    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }

    replaceChildren(...nodes) {
      for (const ch of this.children) ch.parentNode = null;
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    }

    get firstChild() {
      return this.children[0] ?? null;
    }

    addEventListener(event, handler) {
      if (!this.listeners.has(event)) this.listeners.set(event, []);
      this.listeners.get(event).push(handler);
    }

    removeEventListener(event, handler) {
      const list = this.listeners.get(event);
      if (!list) return;
      const idx = list.indexOf(handler);
      if (idx >= 0) list.splice(idx, 1);
    }

    click() {
      const list = [...(this.listeners.get('click') ?? [])];
      for (const fn of list) fn({ type: 'click', target: this });
    }
  }

  const doc = {
    createElement(tag) {
      return new MockElement(tag);
    },
  };
  return doc;
}

function findAll(root, predicate, out = []) {
  if (predicate(root)) out.push(root);
  for (const child of root.children) findAll(child, predicate, out);
  return out;
}

function encodeWireMessage(name, memberCount, writeBody) {
  const parts = [];
  const u16 = (v) => {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(v);
    parts.push(b);
  };
  const u32 = (v) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v);
    parts.push(b);
  };
  const f32 = (v) => {
    const b = Buffer.alloc(4);
    b.writeFloatLE(v);
    parts.push(b);
  };
  const id = (v) => {
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(BigInt(v));
    parts.push(b);
  };
  const text = (s) => {
    const raw = Buffer.from(s, 'utf8');
    u16(raw.length);
    parts.push(raw);
  };
  const bool = (v) => parts.push(Buffer.of(v ? 1 : 0));
  u16(memberCount);
  u32(opcode(name));
  writeBody({ u16, u32, f32, id, text, bool });
  return Buffer.concat(parts);
}

test('live-combat ingests full binary buildCombatScenario packets end-to-end', () => {
  const scenario = buildCombatScenario();
  const runtime = createCombatRuntime({
    playerId: scenario.expected.attackerId,
    skillTemplate: 'commando_1a',
  });

  for (const entry of scenario.packets) {
    runtime.applyPacket(entry.bytes);
  }

  const snap = runtime.getSnapshot();
  assert.equal(snap.playerId, scenario.expected.attackerId);
  assert.equal(snap.pvpStatus?.overt, true);
  assert.equal(snap.pvpStatus?.attackable, true);
  assert.equal(snap.queue.size, 1);
  assert.equal(snap.actions.length, 2); // CM_combatAction + CM_combatDamage
  assert.equal(snap.actions[0].kind, 'combatAction');
  assert.equal(snap.actions[0].actionId, scenario.expected.actionId);
  assert.equal(snap.actions[1].kind, 'combatDamage');
  assert.equal(snap.dps.totalDamageDone, scenario.expected.damage);
  assert.equal(snap.dps.dpsDone, scenario.expected.damage / 10);
  assert.equal(snap.flyTexts.length, 1);
  assert.equal(snap.flyTexts[0].text, 'crit_hit');
  assert.equal(snap.spam.length, 2);
  assert.equal(snap.effects.effects.length, 1);
  assert.equal(snap.effects.effects[0].label, 'hit_fx');
  assert.equal(snap.effects.slowDowns.length, 1);
  assert.equal(snap.targetVitals, null); // cleared by SceneDestroyObject
  assert.equal(snap.targetId, '0');
  assert.equal(snap.killMeter.visible, true);
});

test('live-combat tracks DPS rolling window, kill meter tiers, flytext, and projectile expiry', () => {
  const playerId = '1001';
  const enemyId = '2002';
  const runtime = createCombatRuntime({ playerId, skillTemplate: 'commando_master' });

  const makeSpamPacket = (attacker, defender, damage) => encodeObjControllerMessage({
    code: CM_CODES.CM_combatSpam,
    target: playerId,
    payload: {
      attacker,
      attackerPosition: { x: 0, y: 0, z: 0 },
      defender,
      defenderPosition: { x: 5, y: 0, z: 0 },
      weapon: '3003',
      attackName: { table: 'combat_spam', tableIndex: 0, text: 'flameCone' },
      success: true,
      rawDamage: damage,
      damageType: 1,
      finalDamage: damage,
      hitLocation: 0,
      critical: true,
      glancing: false,
      proc: false,
      spamType: 0,
    },
  });

  runtime.tickCooldowns(1000);
  runtime.applyPacket(makeSpamPacket(playerId, enemyId, 500));
  runtime.tickCooldowns(4000);
  runtime.applyPacket(makeSpamPacket(enemyId, playerId, 120));

  const mid = runtime.getSnapshot();
  assert.equal(mid.dps.activeWindowDone, 500);
  assert.equal(mid.dps.dpsDone, 50);
  assert.equal(mid.dps.activeWindowTaken, 120);
  assert.equal(mid.dps.dpsTaken, 12);
  assert.equal(mid.dps.totalDamageDone, 500);
  assert.equal(mid.dps.totalDamageTaken, 120);

  // Advance past 10s DPS window from first hit (at 1s -> cutoff 1.5s at 11.5s)
  runtime.tickCooldowns(11500);
  const later = runtime.getSnapshot();
  assert.equal(later.dps.activeWindowDone, 0);
  assert.equal(later.dps.dpsDone, 0);
  assert.equal(later.dps.activeWindowTaken, 120);
  assert.equal(later.dps.totalDamageDone, 500);

  // Fly text codec (CM_showFlyText 445)
  const flyPkt = encodeObjControllerMessage({
    code: CM_CODES.CM_showFlyText,
    target: enemyId,
    payload: {
      emitterId: enemyId,
      outputTextId: { table: 'combat_effects', tableIndex: 0, text: 'dodge' },
      outputTextOOB: 'EVADED',
      scale: 1.0,
      r: 255,
      g: 255,
      b: 0,
      flags: 2,
    },
  });
  runtime.applyPacket(flyPkt);
  assert.equal(runtime.getSnapshot().flyTexts.at(-1).text, 'EVADED');

  // Projectile expiry via tickCooldowns
  const projPkt = encodeWireMessage('CreateClientProjectileObjectToObjectMessage', 11, (w) => {
    w.text('object/weapon/ranged/rifle/shared_rifle_laser.iff');
    w.id(playerId);
    w.text('muzzle');
    w.id(enemyId);
    w.text('chest');
    w.id('0');
    w.f32(60);
    w.f32(2.0); // expires after 2s
    w.bool(true);
    w.u32(0xffff3300);
  });
  runtime.applyPacket(projPkt);
  assert.equal(runtime.getSnapshot().effects.projectiles.length, 1);
  runtime.tickCooldowns(14000); // +2.5s elapsed
  assert.equal(runtime.getSnapshot().effects.projectiles.length, 0);

  // Kill meter progression via CM_incrementKillMeter packets
  const killPkt = encodeObjControllerMessage({ code: CM_CODES.CM_incrementKillMeter, target: playerId });
  for (let i = 0; i < 6; i += 1) runtime.applyPacket(killPkt);
  assert.equal(runtime.getSnapshot().killMeter.value, 6);
  assert.equal(runtime.getSnapshot().killMeter.color, 'yellow');
  assert.equal(runtime.getSnapshot().killMeter.totalKillsRecorded, 6);

  for (let i = 0; i < 10; i += 1) runtime.applyPacket(killPkt);
  assert.equal(runtime.getSnapshot().killMeter.value, 16);
  assert.equal(runtime.getSnapshot().killMeter.color, 'orange');
});

test('live-combat manages command queue, per-command cooldowns, expiry, and cancel resets', () => {
  const runtime = createCombatRuntime({
    playerId: '1001',
    cooldowns: { powerShot: 4000 },
  });

  runtime.tickCooldowns(1000);
  const q1 = runtime.queueCommand('powerShot', '2002');
  assert.equal(q1.ok, true);
  assert.equal(q1.cooldownMs, 4000);

  let snap = runtime.getSnapshot();
  assert.equal(snap.queue.size, 1);
  assert.equal(snap.cooldowns.length, 1);
  assert.equal(snap.cooldowns[0].command, 'powerShot');
  assert.equal(snap.cooldowns[0].remainingMs, 4000);

  // Tick partway through cooldown
  runtime.tickCooldowns(2500);
  assert.equal(runtime.getSnapshot().cooldowns[0].remainingMs, 2500);

  // Tick past cooldown expiry
  runtime.tickCooldowns(5500);
  assert.equal(runtime.getSnapshot().cooldowns.length, 0);

  // Server CM_commandTimer sets cooldown, then failed CM_commandQueueRemove clears it
  const q2 = runtime.queueCommand({ commandName: 'headShot', cooldownGroup: 7 }, '2002');
  const timerPkt = encodeObjControllerMessage({
    code: CM_CODES.CM_commandTimer,
    target: '1001',
    payload: {
      sequenceId: q2.sequenceId,
      commandNameCrc: opcode('headShot') >>> 0,
      cooldownGroup: 7,
      times: {
        cooldown: { current: 5.0, max: 5.0 },
      },
    },
  });
  runtime.applyPacket(timerPkt);
  snap = runtime.getSnapshot();
  assert.equal(snap.cooldowns.some((c) => c.command === 'headShot' && c.remainingMs === 5000), true);

  const failRemovePkt = encodeObjControllerMessage({
    code: CM_CODES.CM_commandQueueRemove,
    target: '1001',
    payload: {
      sequenceId: q2.sequenceId,
      waitTime: 0,
      status: COMMAND_ERROR_CODE.CEC_TargetRange,
      statusDetail: 0,
    },
  });
  runtime.applyPacket(failRemovePkt);
  assert.equal(runtime.getSnapshot().cooldowns.some((c) => c.command === 'headShot'), false);

  // Cancel locally
  const q3 = runtime.queueCommand('powerShot', '2002');
  assert.equal(runtime.getSnapshot().cooldowns.length, 1);
  const cancelRes = runtime.cancelCommand(q3.sequenceId);
  assert.equal(cancelRes.removed, true);
  assert.equal(cancelRes.cooldownReset, true);
  assert.equal(runtime.getSnapshot().cooldowns.length, 0);
});

test('live-combat runs full incap -> death -> clone SUI -> insurance SUI -> respawn transition', () => {
  const runtime = createCombatRuntime({ playerId: '5001' });

  // Incapacitated via wire UpdatePostureMessage
  runtime.applyPacket(encodeUpdatePostureMessage({ posture: POSTURES.Incapacitated, target: '5001' }));
  assert.equal(runtime.getSnapshot().respawn.state, 'incapacitated');
  assert.equal(runtime.getSnapshot().posture.code, POSTURES.Incapacitated);

  // Death
  runtime.applyPacket(encodeUpdatePostureMessage({ posture: POSTURES.Dead, target: '5001' }));
  assert.equal(runtime.getSnapshot().respawn.state, 'dead');

  // Wire clone SuiCreatePageMessage
  runtime.applyPacket(encodeSuiCreatePageMessage({
    pageId: 101,
    pageName: 'Script.listBox',
    commands: [
      {
        type: SUI_COMMAND_TYPES.SCT_setProperty,
        parametersNarrow: ['bg.caption.lblTitle', 'Text'],
        parametersWide: ['Select Cloning Facility'],
      },
      {
        type: SUI_COMMAND_TYPES.SCT_addDataItem,
        parametersNarrow: ['comp.list.data', '0'],
        parametersWide: ['Mos Eisley Cloning Facility'],
      },
      {
        type: SUI_COMMAND_TYPES.SCT_addDataItem,
        parametersNarrow: ['comp.list.data', '1'],
        parametersWide: ['Bestine Cloning Facility'],
      },
    ],
    associatedObjectId: '5001',
    associatedLocation: { x: 0, y: 0, z: 0 },
    maxRangeFromObject: 32,
  }));

  let snap = runtime.getSnapshot();
  assert.equal(snap.respawn.state, 'choosingClone');
  assert.deepEqual(snap.respawn.suiOptions, ['Mos Eisley Cloning Facility', 'Bestine Cloning Facility']);
  const cloneToken = snap.respawn.suiToken;

  // Reject stale token
  assert.equal(runtime.selectCloneOption(cloneToken - 1, 0).ok, false);
  // Accept valid clone option -> choosingInsurance
  const cloneRes = runtime.selectCloneOption(cloneToken, 1);
  assert.equal(cloneRes.ok, true);
  assert.equal(cloneRes.state, 'choosingInsurance');

  // Force close cancels back to dead? Test insurance SUI flow directly
  runtime.applyPacket(encodeSuiCreatePageMessage({
    pageId: 102,
    pageName: 'Script.listBox',
    commands: [
      {
        type: SUI_COMMAND_TYPES.SCT_setProperty,
        parametersNarrow: ['bg.caption.lblTitle', 'Text'],
        parametersWide: ['Item Insurance'],
      },
      {
        type: SUI_COMMAND_TYPES.SCT_addDataItem,
        parametersNarrow: ['comp.list.data', '0'],
        parametersWide: ['Insure All (500 cr)'],
      },
      {
        type: SUI_COMMAND_TYPES.SCT_addDataItem,
        parametersNarrow: ['comp.list.data', '1'],
        parametersWide: ['Skip Insurance'],
      },
    ],
    associatedObjectId: '5001',
    associatedLocation: { x: 0, y: 0, z: 0 },
    maxRangeFromObject: 32,
  }));

  snap = runtime.getSnapshot();
  assert.equal(snap.respawn.state, 'choosingInsurance');
  const insToken = snap.respawn.suiToken;

  // Cancel test via SuiForceClosePage, then re-present
  runtime.applyPacket(encodeSuiForceClosePage(102));
  assert.equal(runtime.getSnapshot().respawn.state, 'dead');

  // Complete full respawn via message helpers
  runtime.applyMessage({ type: 'cloneSui', pageId: 201, options: ['Coronet'], hasInsuranceOption: true });
  runtime.selectCloneOption(runtime.getSnapshot().respawn.suiToken, 0);
  runtime.applyMessage({ type: 'insuranceSui', pageId: 202, options: ['Insure All', 'Decline'] });
  const insRes = runtime.selectInsuranceOption(runtime.getSnapshot().respawn.suiToken, 0);
  assert.equal(insRes.ok, true);
  assert.equal(insRes.state, 'awaitingRespawn');

  // Upright posture acknowledges respawn
  runtime.applyPacket(encodeUpdatePostureMessage({ posture: POSTURES.Upright, target: '5001' }));
  snap = runtime.getSnapshot();
  assert.equal(snap.respawn.state, 'alive');
  assert.equal(snap.posture.code, POSTURES.Upright);
  assert.equal(snap.respawn.selectedClone.label, 'Coronet');
  assert.equal(snap.respawn.selectedInsurance.label, 'Insure All');

  // Snapshot immutability & reset
  assert.throws(() => { snap.spam.push({ fake: true }); }, TypeError);
  assert.equal(runtime.getSnapshot().spam.length, 0);
  runtime.reset();
  assert.equal(runtime.getSnapshot().respawn.state, 'alive');
  assert.equal(insToken > 0, true);
});

test('mountCombatPanel renders pure DOM, handles interactions, and cleans up on destroy', () => {
  const doc = makeMockDocument();
  const container = doc.createElement('div');
  const runtime = createCombatRuntime({
    playerId: '1001',
    skillTemplate: 'commando_1',
    cooldowns: { burstShot: 3000 },
  });

  const panel = mountCombatPanel(container, runtime, { document: doc });
  assert.equal(panel.el.dataset.parityTier, '3');
  assert.equal(container.children.length, 1);

  // Queue command, apply combat scenario packet & effects
  runtime.queueCommand('burstShot', '2002');
  runtime.applyMessage({ type: 'kill' });
  runtime.applyMessage({
    type: 'PlayClientEffectObjectMessage',
    effectName: 'clienteffect/hit.cef',
    hardpoint: 'chest',
    objectId: '2002',
    label: 'spark_fx',
  });
  runtime.applyPacket(encodeObjControllerMessage({
    code: CM_CODES.CM_combatSpam,
    target: '1001',
    payload: {
      attacker: '1001',
      attackerPosition: { x: 0, y: 0, z: 0 },
      defender: '2002',
      defenderPosition: { x: 2, y: 0, z: 0 },
      weapon: '3003',
      attackName: { table: 'combat_spam', tableIndex: 0, text: 'burstShot' },
      success: true,
      rawDamage: 250,
      damageType: 1,
      finalDamage: 250,
      hitLocation: 1,
      critical: false,
      glancing: false,
      proc: false,
      spamType: 0,
    },
  }));

  const queueItems = findAll(panel.el, (n) => n.className === 'parity-combat-queue-item');
  assert.equal(queueItems.length, 1);
  const cooldownItems = findAll(panel.el, (n) => n.className === 'parity-combat-cooldown-item');
  assert.equal(cooldownItems.length, 1);
  assert.match(cooldownItems[0].textContent, /burstShot: 3\.0s/);
  const effectItems = findAll(panel.el, (n) => n.className === 'parity-combat-effect-item');
  assert.equal(effectItems.length, 1);
  assert.match(effectItems[0].textContent, /spark_fx/);
  const spamItems = findAll(panel.el, (n) => n.className === 'parity-combat-spam-item');
  assert.equal(spamItems.length, 1);
  assert.match(spamItems[0].textContent, /burstShot hits for 250/);

  // Click cancel button
  const cancelBtn = findAll(panel.el, (n) => n.dataset?.action === 'cancel-command')[0];
  assert.ok(cancelBtn);
  cancelBtn.click();
  assert.equal(runtime.getSnapshot().queue.size, 0);

  // Clone & insurance buttons
  runtime.applyMessage({ type: 'enterDead' });
  runtime.applyMessage({ type: 'cloneSui', pageId: 301, options: ['Theed', 'Moenia'], hasInsuranceOption: true });
  let choiceBtns = findAll(panel.el, (n) => n.className === 'parity-combat-choice-btn');
  assert.equal(choiceBtns.length, 2);
  choiceBtns[1].click();
  assert.equal(runtime.getSnapshot().respawn.state, 'choosingInsurance');

  runtime.applyMessage({ type: 'insuranceSui', pageId: 302, options: ['Insure', 'Skip'] });
  choiceBtns = findAll(panel.el, (n) => n.className === 'parity-combat-choice-btn');
  assert.equal(choiceBtns.length, 2);
  choiceBtns[0].click();
  assert.equal(runtime.getSnapshot().respawn.state, 'awaitingRespawn');

  // Destroy detaches & unsubscribes cleanly
  panel.destroy();
  assert.equal(container.children.length, 0);
  runtime.queueCommand('afterDestroy', '2002');
  const detachedItems = findAll(panel.el, (n) => n.className === 'parity-combat-queue-item');
  assert.equal(detachedItems.length, 0);
  panel.update(runtime.getSnapshot()); // safe no-op after destroy
});

test('public/parity-combat.js contains zero unsafe DOM or eval sinks', () => {
  const src = readFileSync(join(REPO_ROOT, 'public/parity-combat.js'), 'utf8');
  assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|\beval\s*\(|new\s+Function\b/.test(src), false);
});
