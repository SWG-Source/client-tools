import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { opcode } from '../lib/login.js';
import { createSpaceRuntime, SWG_HYPERSPACE_ZONES } from '../lib/parity/live-space.js';
import { buildSpaceFlightScenario } from '../lib/parity/protocol-simulator.js';
import { encodeShipUpdateTransformMessage } from '../lib/parity/space-messages.js';
import { SHIP_OBJECT_TAGS, BASELINE_PACKAGE_IDS, MAP_DELTA_CMDS } from '../lib/parity/object-baselines-ship.js';
import { OBJECT_TAGS } from '../lib/parity/object-baselines.js';
import { encodeObjControllerMessage } from '../lib/parity/controller-messages.js';
import {
  CONTROLLER_WAVE2_CODES,
  encodeSpaceMiningSellResource,
} from '../lib/parity/controller-wave2.js';
import {
  CONTROLLER_WAVE4_CODES,
  encodeGroupLaunchInviteResponse,
  encodeLightningHitShip,
  encodeEnvironmentHitShip,
  encodeSpaceMiningSaleOpen,
} from '../lib/parity/controller-wave4.js';
import {
  CONTROLLER_WAVE5_CODES,
  encodeClientLookAtTargetComponent,
  encodeSpaceTerminalRequest,
  encodeSpaceTerminalResponse,
} from '../lib/parity/controller-wave5.js';
import {
  CONTROLLER_WAVE6_CODES,
  encodeAboutToHyperspace,
  encodeHyperspaceOrientAndLock,
  encodeInviteGroupToLaunchSpace,
} from '../lib/parity/controller-wave6.js';
import { mountSpacePanel } from '../public/parity-space.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

class BufWriter {
  parts = [];
  u8(v) { this.parts.push(Buffer.from([v & 0xff])); return this; }
  u16(v) { const b = Buffer.alloc(2); b.writeUInt16LE(v); this.parts.push(b); return this; }
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); this.parts.push(b); return this; }
  i32(v) { const b = Buffer.alloc(4); b.writeInt32LE(v); this.parts.push(b); return this; }
  f32(v) { const b = Buffer.alloc(4); b.writeFloatLE(v); this.parts.push(b); return this; }
  id(v) { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); this.parts.push(b); return this; }
  text(s = '') { const raw = Buffer.from(s, 'utf8'); this.u16(raw.length); this.parts.push(raw); return this; }
  wide(s = '') { const raw = Buffer.from(s, 'utf16le'); this.u32(s.length); this.parts.push(raw); return this; }
  bool(v) { return this.u8(v ? 1 : 0); }
  build() { return Buffer.concat(this.parts); }
}

function wireMsg(name, memberCount, body = Buffer.alloc(0)) {
  const hdr = new BufWriter().u16(memberCount).u32(opcode(name)).build();
  return Buffer.concat([hdr, body]);
}

function makeObjectPacket(targetId, wireTag, packageId, payloadBuf, delta = false) {
  const header = Buffer.alloc(23);
  header.writeUInt16LE(5, 0);
  header.writeUInt32LE(opcode(delta ? 'DeltasMessage' : 'BaselinesMessage'), 2);
  header.writeBigInt64LE(BigInt(targetId), 6);
  header.write(wireTag, 14, 4, 'ascii');
  header.writeUInt8(packageId, 18);
  header.writeUInt32LE(payloadBuf.length, 19);
  return Buffer.concat([header, payloadBuf]);
}

function makeShipDelta(targetId, packageId, updates) {
  const w = new BufWriter().u16(updates.length);
  for (const [index, writeValue] of updates) {
    w.u16(index);
    writeValue(w);
  }
  return makeObjectPacket(targetId, SHIP_OBJECT_TAGS.SHIP, packageId, w.build(), true);
}

function makeMscoDelta(targetId, packageId, updates) {
  const w = new BufWriter().u16(updates.length);
  for (const [index, writeValue] of updates) {
    w.u16(index);
    writeValue(w);
  }
  return makeObjectPacket(targetId, OBJECT_TAGS.MSCO, packageId, w.build(), true);
}

function makeObjCtrl(code, targetId, rawPayload) {
  return encodeObjControllerMessage({ code, target: String(targetId), rawPayload });
}

function createMockDocument() {
  class MockElement {
    constructor(tagName) {
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = doc;
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.type = '';
      this.style = {};
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this._listeners = new Map();
    }
    get firstChild() { return this.children[0] ?? null; }
    setAttribute(k, v) { this.attributes.set(String(k), String(v)); }
    getAttribute(k) { return this.attributes.get(String(k)) ?? null; }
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
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }
    dispatchEvent(type) {
      const set = this._listeners.get(type);
      if (!set) return;
      for (const fn of [...set]) fn({ type, target: this });
    }
    listenerCount(type) {
      return this._listeners.get(type)?.size ?? 0;
    }
    queryAll(predicate, out = []) {
      if (predicate(this)) out.push(this);
      for (const c of this.children) c.queryAll(predicate, out);
      return out;
    }
    queryOne(predicate) {
      return this.queryAll(predicate)[0] ?? null;
    }
  }

  const doc = {
    createElement(tag) { return new MockElement(tag); },
  };
  return doc;
}

test('live space runtime replays full binary buildSpaceFlightScenario() including Uint8Array views', () => {
  const scenario = buildSpaceFlightScenario();
  const runtime = createSpaceRuntime();

  for (const entry of scenario.packets) {
    const view = new Uint8Array(entry.bytes.length);
    view.set(entry.bytes);
    const applied = runtime.applyPacket(view);
    assert.equal(applied, true, `expected packet ${entry.name} to apply`);
  }

  const snap = runtime.getSnapshot();
  assert.equal(snap.tier, 7);
  assert.equal(snap.scene.name, 'space_tatooine');
  assert.equal(snap.scene.ready, true);
  assert.equal(snap.playerShipId, scenario.expected.shipNetworkId);
  assert.equal(snap.playerShipShortId, scenario.expected.shipShortId);

  // SHIP pkg 1/3/4/6 merged + pkg 3 delta applied
  assert.ok(snap.ship);
  assert.equal(snap.ship.name, 'Red Five');
  assert.equal(snap.ship.wingName, 'Red');
  assert.equal(snap.ship.typeName, 'xwing');
  assert.equal(snap.ship.faction, 'rebel');
  assert.equal(snap.ship.shields.frontMaximum, 400);
  assert.equal(snap.ship.shields.backMaximum, 300);
  assert.equal(snap.ship.shields.frontCurrent, 250);
  assert.equal(snap.ship.shields.backCurrent, 175);
  assert.equal(snap.ship.capacitor.current, 200);
  assert.equal(snap.ship.booster.current, 75);
  assert.equal(snap.ship.hull.current, 1000);
  assert.equal(snap.ship.hull.maximum, 1500);
  assert.equal(snap.ship.engine.slideDampener, 0.5); // updated by delta
  assert.equal(snap.ship.cargo.current, 12);
  assert.equal(snap.ship.cargo.maximum, 100);
  assert.equal(snap.ship.components.length >= 2, true);

  // MSCO pkg 3/6/7 merged
  assert.equal(snap.msco.length, 1);
  const msco = snap.msco[0];
  assert.equal(msco.networkId, scenario.expected.schematicId);
  assert.equal(msco.name, 'X-Wing Wing Assembly');
  assert.equal(msco.itemsPerContainer, 10);
  assert.equal(msco.manufactureTime, 3.5);
  assert.equal(msco.isCrafting, true);
  assert.equal(msco.ready, true);
  assert.deepEqual(msco.packagesPresent, [3, 6, 7]);
  assert.equal(msco.slotCount, 1);
  assert.equal(msco.appearance, 'appearance/xwing_part.sat');

  // Flight kinematics & targeting & combat hits
  assert.ok(snap.flight.speed > 0);
  assert.ok(snap.flight.throttle > 0 && snap.flight.throttle <= 1);
  assert.equal(snap.combat.targetId, scenario.expected.targetShipNetworkId);
  assert.equal(snap.combat.recentHits.length, 2); // CM_shipDamageMessage + CM_spaceShipHit

  // Missile resolved via UpdateMissileMessage(hit)
  assert.equal(snap.missiles.active.length, 0);
  assert.equal(snap.missiles.resolvedCount, 1);

  // Hyperspace & destroyed ship/component
  assert.equal(snap.hyperspace.inHyperspace, true);
  assert.equal(snap.destroyedShips.length, 1);
  assert.equal(snap.destroyedShips[0].shipId, scenario.expected.targetShipNetworkId);
  assert.ok(snap.destroyedComponents[scenario.expected.targetShipNetworkId]?.length === 1);
});

test('SHIP pkg 1/4/6 deltas, MSCO deltas, and DestroyShipComponentMessage update models reactively', () => {
  const scenario = buildSpaceFlightScenario();
  const runtime = createSpaceRuntime();
  for (const entry of scenario.packets) {
    if (entry.name === 'DestroyShipMessage') continue; // keep ships alive for this test
    runtime.applyPacket(entry.bytes);
  }

  const shipId = scenario.expected.shipNetworkId;
  const schematicId = scenario.expected.schematicId;
  const events = [];
  const unsub = runtime.subscribe((snap) => events.push(snap));

  // SHIP pkg 1 delta: replace componentMass(idx 5) and weaponEnergyPerShot(idx 12) and componentNames(idx 6)
  const shipPkg1Delta = makeShipDelta(shipId, BASELINE_PACKAGE_IDS.CLIENT_SERVER, [
    [5, (w) => w.u32(1).u32(2).u8(MAP_DELTA_CMDS.ADD).i32(4).f32(1500.5)],
    [6, (w) => w.u32(1).u32(2).u8(MAP_DELTA_CMDS.ADD).i32(4).wide('Ion Cannon')],
    [12, (w) => w.u32(1).u32(2).u8(MAP_DELTA_CMDS.ADD).i32(4).f32(12.5)],
  ]);
  assert.equal(runtime.applyPacket(shipPkg1Delta), true);

  // SHIP pkg 4 delta: capacitorEnergyCurrent (idx 2) = 150, boosterEnergyCurrent (idx 3) = 40
  const shipPkg4Delta = makeShipDelta(shipId, BASELINE_PACKAGE_IDS.CLIENT_SERVER_NP, [
    [2, (w) => w.f32(150)],
    [3, (w) => w.f32(40)],
  ]);
  assert.equal(runtime.applyPacket(shipPkg4Delta), true);

  // SHIP pkg 6 delta: shieldHitpointsFrontCurrent (idx 26) = 120, back (idx 27) = 90
  const shipPkg6Delta = makeShipDelta(shipId, BASELINE_PACKAGE_IDS.SHARED_NP, [
    [26, (w) => w.f32(120)],
    [27, (w) => w.f32(90)],
  ]);
  assert.equal(runtime.applyPacket(shipPkg6Delta), true);

  // MSCO pkg 3 delta: itemsPerContainer (idx 6) = 25
  const mscoPkg3Delta = makeMscoDelta(schematicId, BASELINE_PACKAGE_IDS.SHARED, [
    [6, (w) => w.i32(25)],
  ]);
  assert.equal(runtime.applyPacket(mscoPkg3Delta), true);

  // Destroy player's slot 4 component
  assert.equal(
    runtime.applyPacket(wireMsg('DestroyShipComponentMessage', 4, new BufWriter().id(shipId).i32(4).f32(1.0).build())),
    true,
  );

  unsub();
  assert.equal(events.length, 5);

  const snap = runtime.getSnapshot();
  assert.equal(snap.ship.capacitor.current, 150);
  assert.equal(snap.ship.booster.current, 40);
  assert.equal(snap.ship.shields.frontCurrent, 120);
  assert.equal(snap.ship.shields.backCurrent, 90);
  const slot4 = snap.ship.components.find((c) => c.slot === 4);
  assert.ok(slot4);
  assert.equal(slot4.name, 'Ion Cannon');
  assert.equal(slot4.mass, 1500.5);
  assert.equal(slot4.destroyed, true);
  assert.equal(slot4.weapon.energyPerShot, 12.5);
  assert.ok(snap.ship.componentBalance.destroyedSlots.includes('slot_4'));
  assert.equal(snap.msco[0].itemsPerContainer, 25);
});

test('ObjControllerMessage space group, launch, mining sale, hyperspace orient, and env/lightning hits decode', () => {
  const runtime = createSpaceRuntime({ playerShipId: '6000001' });

  assert.equal(runtime.applyPacket(makeObjCtrl(
    CONTROLLER_WAVE5_CODES.CM_clientLookAtTargetComponent,
    '6000001',
    encodeClientLookAtTargetComponent({ value: 5 }),
  )), true);

  assert.equal(runtime.applyPacket(makeObjCtrl(
    CONTROLLER_WAVE5_CODES.CM_spaceTerminalRequest,
    '6000001',
    encodeSpaceTerminalRequest({ id: '9001' }),
  )), true);

  assert.equal(runtime.applyPacket(makeObjCtrl(
    CONTROLLER_WAVE5_CODES.CM_spaceTerminalResponse,
    '6000001',
    encodeSpaceTerminalResponse({ terminals: [{ id: '9001', name: 'Mos Eisley Starport' }] }),
  )), true);

  assert.equal(runtime.applyPacket(makeObjCtrl(
    CONTROLLER_WAVE6_CODES.CM_inviteOtherGroupMembersToLaunchIntoSpace,
    '6000001',
    encodeInviteGroupToLaunchSpace({ id: '6000099' }),
  )), true);

  assert.equal(runtime.applyPacket(makeObjCtrl(
    CONTROLLER_WAVE4_CODES.CM_groupMemberInvitationToLaunchIntoSpaceResponse,
    '6000001',
    encodeGroupLaunchInviteResponse({ memberId: '6000099', accepted: true }),
  )), true);

  assert.equal(runtime.applyPacket(makeObjCtrl(
    CONTROLLER_WAVE4_CODES.CM_spaceMiningSaleOpen,
    '6000001',
    encodeSpaceMiningSaleOpen({ id: '7777', text: 'station_tatooine' }),
  )), true);

  assert.equal(runtime.applyPacket(makeObjCtrl(
    CONTROLLER_WAVE2_CODES.CM_spaceMiningSaleSellResource,
    '6000001',
    encodeSpaceMiningSellResource({
      shipId: '6000001',
      spaceStationId: '7777',
      resourceId: '8888',
      amount: 250,
    }),
  )), true);

  assert.equal(runtime.applyPacket(makeObjCtrl(
    CONTROLLER_WAVE6_CODES.CM_hyperspaceOrientShipToPointAndLockPlayerInput,
    '6000001',
    encodeHyperspaceOrientAndLock({ sceneName: 'space_naboo', position: { x: 10, y: 20, z: 30 } }),
  )), true);

  assert.equal(runtime.applyPacket(makeObjCtrl(
    CONTROLLER_WAVE6_CODES.CM_aboutToHyperspace,
    '6000001',
    encodeAboutToHyperspace({ sceneName: 'space_naboo', position: { x: 15, y: 25, z: 35 } }),
  )), true);

  assert.equal(runtime.applyPacket(makeObjCtrl(
    CONTROLLER_WAVE4_CODES.CM_lightningHitShip,
    '6000001',
    encodeLightningHitShip({ lightningId: 12, side: 1, damage: 33.5 }),
  )), true);

  assert.equal(runtime.applyPacket(makeObjCtrl(
    CONTROLLER_WAVE4_CODES.CM_environmentHitShip,
    '6000001',
    encodeEnvironmentHitShip({ nebulaId: 7, side: -1, damage: 11.25 }),
  )), true);

  const snap = runtime.getSnapshot();
  assert.equal(snap.combat.targetComponentSlot, 5);
  assert.equal(snap.spaceGroup.lastTerminalRequestId, '9001');
  assert.deepEqual(snap.spaceGroup.terminals, [{ id: '9001', name: 'Mos Eisley Starport' }]);
  assert.deepEqual(snap.spaceGroup.launchInvites, [{ memberId: '6000099', status: 'accepted' }]);
  assert.equal(snap.miningSale.open, true);
  assert.equal(snap.miningSale.stationName, 'station_tatooine');
  assert.equal(snap.miningSale.totalUnitsSold, 250);
  assert.equal(snap.miningSale.sales.length, 1);
  assert.equal(snap.hyperspace.locked, true);
  assert.equal(snap.hyperspace.orientTarget.name, 'space_naboo');
  assert.equal(snap.hyperspace.aboutToJump.name, 'space_naboo');
  assert.equal(snap.combat.recentHits.length, 2);
});

test('assignWeaponGroup, buildHyperspaceJump, stale transforms, radar contacts, active missiles, and reset', () => {
  let nowMs = 1000;
  const runtime = createSpaceRuntime({
    playerShipId: '6000001',
    shipShortId: 10,
    currentZone: 'space_tatooine',
    chargeDurationMs: 2500,
    clock: () => nowMs,
  });

  // Weapon group assignment & validation
  const ok1 = runtime.assignWeaponGroup(0, 2);
  assert.equal(ok1.ok, true);
  assert.equal(ok1.slot, 'slot_2');
  const ok2 = runtime.assignWeaponGroup(0, 'weapon_wing');
  assert.equal(ok2.ok, true);
  assert.deepEqual(ok2.weapons, ['slot_2', 'weapon_wing']);
  assert.equal(runtime.assignWeaponGroup(9, 1).ok, false);
  assert.equal(runtime.assignWeaponGroup(0, '__proto__').ok, false);

  // Hyperspace jump validation
  assert.equal(runtime.buildHyperspaceJump('space_invalid').ok, false);
  assert.equal(runtime.buildHyperspaceJump('space_tatooine').code, 'same_zone');
  const jump = runtime.buildHyperspaceJump('space_corellia');
  assert.equal(jump.ok, true);
  assert.equal(jump.command.destination, 'space_corellia');
  assert.equal(jump.command.state, 'charging');

  // Player + hostile ship transforms & stale syncStamp rejection
  assert.equal(runtime.applyPacket(encodeShipUpdateTransformMessage({
    shipId: 10,
    transform: { rotation: { w: 1, x: 0, y: 0, z: 0 }, position: { x: 0, y: 0, z: 0 } },
    velocity: { x: 0, y: 0, z: 50 },
    yawRate: 0,
    pitchRate: 0,
    rollRate: 0,
    syncStampLong: 100,
  })), true);
  assert.equal(runtime.applyPacket(encodeShipUpdateTransformMessage({
    shipId: 10,
    transform: { rotation: { w: 1, x: 0, y: 0, z: 0 }, position: { x: 500, y: 0, z: 0 } },
    velocity: { x: 0, y: 0, z: 10 },
    yawRate: 0,
    pitchRate: 0,
    rollRate: 0,
    syncStampLong: 99,
  })), false); // stale
  assert.equal(runtime.applyPacket(encodeShipUpdateTransformMessage({
    shipId: 20,
    transform: { rotation: { w: 1, x: 0, y: 0, z: 0 }, position: { x: 0, y: 0, z: 300 } },
    velocity: { x: 25, y: 0, z: 0 },
    yawRate: 0,
    pitchRate: 0,
    rollRate: 0,
    syncStampLong: 101,
  })), true);

  // Active missile
  assert.equal(runtime.applyPacket(wireMsg('CreateMissileMessage', 10, new BufWriter()
    .i32(55)
    .id('6000002')
    .id('6000001')
    .f32(0).f32(0).f32(250)
    .f32(0).f32(0).f32(0)
    .i32(200)
    .i32(1)
    .i32(0)
    .i32(0)
    .build())), true);

  const snap = runtime.getSnapshot();
  assert.equal(snap.missiles.active.length, 1);
  assert.equal(snap.radar.contacts.length, 2); // ship 20 + missile 55
  assert.ok(snap.radar.contacts.some((c) => c.blipClass === 'missile'));
  assert.deepEqual(snap.weapons.groups[0].weapons, ['slot_2', 'weapon_wing']);
  assert.equal(snap.hyperspace.zones.length, SWG_HYPERSPACE_ZONES.length);

  // Bad inputs rejected safely
  assert.equal(runtime.applyPacket(null), false);
  assert.equal(runtime.applyPacket(Buffer.from([1, 2])), false);
  assert.equal(runtime.applyMessage(null), false);

  // Destroyed player ship blocks hyperspace jump
  runtime.applyPacket(wireMsg('DestroyShipMessage', 3, new BufWriter().id('6000001').f32(1.0).build()));
  assert.equal(runtime.buildHyperspaceJump('space_endor').code, 'hyperdrive_offline');

  // Reset clears everything cleanly
  runtime.reset();
  const afterReset = runtime.getSnapshot();
  assert.equal(afterReset.ships.length, 0);
  assert.equal(afterReset.missiles.active.length, 0);
  assert.equal(afterReset.radar.contacts.length, 0);
  assert.deepEqual(afterReset.weapons.groups[0].weapons, []);
  assert.equal(afterReset.hyperspace.state, 'idle');
});

test('mountSpacePanel renders pure DOM (zero innerHTML/eval), wires controls, updates live, and destroys cleanly', () => {
  const panelSource = readFileSync(join(REPO_ROOT, 'public/parity-space.js'), 'utf8');
  for (const forbidden of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'eval(', 'new Function']) {
    assert.equal(panelSource.includes(forbidden), false, `public/parity-space.js must not use ${forbidden}`);
  }

  const doc = createMockDocument();
  const container = doc.createElement('div');
  const scenario = buildSpaceFlightScenario();
  const runtime = createSpaceRuntime();
  for (const entry of scenario.packets) {
    if (entry.name === 'UpdateMissileMessage' || entry.name === 'DestroyShipMessage') continue;
    runtime.applyPacket(entry.bytes);
  }

  const panel = mountSpacePanel(container, runtime);
  assert.equal(panel.el.dataset.parityTier, '7');
  assert.equal(container.children.length, 1);

  const sfGauge = panel.el.queryOne((n) => n.getAttribute('data-space-metric') === 'shields-front');
  const sbGauge = panel.el.queryOne((n) => n.getAttribute('data-space-metric') === 'shields-back');
  const armorGauge = panel.el.queryOne((n) => n.getAttribute('data-space-metric') === 'armor');
  const capGauge = panel.el.queryOne((n) => n.getAttribute('data-space-metric') === 'capacitor');
  const bstGauge = panel.el.queryOne((n) => n.getAttribute('data-space-metric') === 'booster');
  const speedGauge = panel.el.queryOne((n) => n.getAttribute('data-space-metric') === 'speed');

  assert.ok(sfGauge && sbGauge && armorGauge && capGauge && bstGauge && speedGauge);
  assert.equal(sfGauge.queryOne((n) => n.className === 'parity-space-gauge-value').textContent, '250 / 400');
  assert.equal(sbGauge.queryOne((n) => n.className === 'parity-space-gauge-value').textContent, '175 / 300');
  assert.equal(capGauge.queryOne((n) => n.className === 'parity-space-gauge-value').textContent, '200 / 3');
  assert.equal(bstGauge.queryOne((n) => n.className === 'parity-space-gauge-value').textContent, '75 / 15');

  const missileList = panel.el.queryOne((n) => n.getAttribute('data-space-list') === 'missiles');
  assert.equal(missileList.children.length, 1);
  assert.match(missileList.children[0].textContent, /#701/);

  const compList = panel.el.queryOne((n) => n.getAttribute('data-space-list') === 'components');
  assert.ok(compList.children.length >= 2);

  // Clicking weapon group button assigns selected slot
  const g1Btn = panel.el.queryOne((n) => n.getAttribute('data-weapon-group') === '0');
  assert.ok(g1Btn);
  g1Btn.dispatchEvent('click');
  assert.match(g1Btn.textContent, /G1: slot_/);

  // Selecting hyperspace destination & clicking Jump invokes runtime.buildHyperspaceJump
  const zoneSelect = panel.el.queryOne((n) => n.getAttribute('data-space-control') === 'hyperspace-zone');
  const jumpBtn = panel.el.queryOne((n) => n.getAttribute('data-space-action') === 'hyperspace-jump');
  assert.equal(zoneSelect.children.length, SWG_HYPERSPACE_ZONES.length);
  zoneSelect.value = 'space_corellia';
  jumpBtn.dispatchEvent('click');
  assert.equal(runtime.getSnapshot().hyperspace.selectedZone, 'space_corellia');
  assert.equal(runtime.getSnapshot().hyperspace.state, 'charging');

  // Destroy cleans up DOM and listeners
  panel.destroy();
  assert.equal(container.children.length, 0);
  assert.equal(jumpBtn.listenerCount('click'), 0);
  assert.equal(g1Btn.listenerCount('click'), 0);

  // Further runtime mutations after destroy do not throw or mutate detached UI
  runtime.applyPacket(wireMsg('DestroyShipMessage', 3, new BufWriter().id('6000001').f32(1.0).build()));
  assert.equal(container.children.length, 0);
});
