import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { opcode } from '../lib/login.js';
import { createWorldEnvRuntime } from '../lib/parity/live-world-env.js';
import {
  encodeServerTimeMessage,
  encodeServerNowEpochTime,
  encodeServerWeatherMessage,
} from '../lib/parity/environment-messages.js';
import { encodeCmdStartScene } from '../lib/parity/core-world-messages.js';
import {
  CM_CODES,
  CM_FLAGS,
  encodeDataTransform,
  encodeObjControllerMessage,
  parseObjControllerMessage,
} from '../lib/parity/controller-messages.js';
import { quantizeUpdateTransform } from '../lib/parity/ground-kinematics.js';
import { mountWorldEnvPanel } from '../public/parity-world-env.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

class WireWriter {
  parts = [];
  u8(v) { this.parts.push(Buffer.from([v & 0xff])); return this; }
  bool(v) { return this.u8(v ? 1 : 0); }
  u16(v) { const b = Buffer.alloc(2); b.writeUInt16LE(v); this.parts.push(b); return this; }
  i16(v) { const b = Buffer.alloc(2); b.writeInt16LE(v); this.parts.push(b); return this; }
  i8(v) { const b = Buffer.alloc(1); b.writeInt8(v); this.parts.push(b); return this; }
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); this.parts.push(b); return this; }
  i32(v) { const b = Buffer.alloc(4); b.writeInt32LE(v); this.parts.push(b); return this; }
  f32(v) { const b = Buffer.alloc(4); b.writeFloatLE(v); this.parts.push(b); return this; }
  id(v) { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); this.parts.push(b); return this; }
  text(s = '') {
    const raw = Buffer.from(s, 'utf8');
    this.u16(raw.length);
    this.parts.push(raw);
    return this;
  }
  vec3(v) { return this.f32(v.x).f32(v.y).f32(v.z); }
  quat(q) { return this.f32(q.x).f32(q.y).f32(q.z).f32(q.w); }
  build() { return Buffer.concat(this.parts); }
}

function wireMessage(name, memberCount, writeBody) {
  const w = new WireWriter().u16(memberCount).u32(opcode(name));
  writeBody(w);
  return w.build();
}

function asOffsetView(bytes, pad = 7) {
  const backing = new Uint8Array(bytes.byteLength + pad + 3);
  backing.fill(0xaa);
  backing.set(bytes, pad);
  return backing.subarray(pad, pad + bytes.byteLength);
}

function createMockDom() {
  class MockElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.className = '';
      this.textContent = '';
      this.type = '';
      this.name = '';
      this.step = '';
      this.value = '';
      this.hidden = false;
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this._listeners = new Map();
    }
    get firstChild() {
      return this.children[0] ?? null;
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    }
    getAttribute(k) {
      return this.attributes.get(k) ?? null;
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
      let set = this._listeners.get(type);
      if (!set) {
        set = new Set();
        this._listeners.set(type, set);
      }
      set.add(fn);
    }
    removeEventListener(type, fn) {
      const set = this._listeners.get(type);
      if (set) set.delete(fn);
    }
    dispatchEvent(type, ev = {}) {
      const set = this._listeners.get(type);
      if (!set) return;
      const eventObj = { type, target: this, preventDefault() {}, ...ev };
      for (const fn of [...set]) fn(eventObj);
    }
    queryByClass(cls) {
      const out = [];
      const walk = (node) => {
        if (node.className === cls) out.push(node);
        for (const c of node.children) walk(c);
      };
      walk(this);
      return out;
    }
    queryByName(name) {
      const out = [];
      const walk = (node) => {
        if (node.name === name) out.push(node);
        for (const c of node.children) walk(c);
      };
      walk(this);
      return out;
    }
    collectText() {
      const out = [];
      const walk = (node) => {
        if (node.textContent) out.push(node.textContent);
        for (const c of node.children) walk(c);
      };
      walk(this);
      return out.join('\n');
    }
  }

  const document = {
    createElement: (tag) => new MockElement(tag),
  };
  const container = new MockElement('div');
  container.ownerDocument = document;
  return { document, container };
}

test('createWorldEnvRuntime handles sky, time-of-day, epoch, and scene packets (including offset Uint8Array)', () => {
  const runtime = createWorldEnvRuntime({ dayCycleSeconds: 3600 });
  const events = [];
  const unsub = runtime.subscribe((snap) => events.push(snap));

  const startPkt = encodeCmdStartScene({
    disableWorldSnapshot: false,
    objectId: '1000042',
    sceneName: 'tatooine',
    startPosition: { x: 3528, y: 5, z: -4804 },
    startYaw: 1.25,
    templateName: 'object/creature/player/shared_human_male.iff',
    timeSeconds: '1800', // noon => timeRatio 0.5
    serverEpoch: 1700000100,
  });
  const r1 = runtime.applyPacket(asOffsetView(startPkt));
  assert.equal(r1.applied, true);

  let snap = runtime.getSnapshot();
  assert.equal(snap.tier, 0);
  assert.equal(snap.scene.started, true);
  assert.equal(snap.scene.sceneName, 'tatooine');
  assert.equal(snap.scene.objectId, '1000042');
  assert.equal(snap.clock.timeRatio, 0.5);
  assert.equal(snap.clock.hour, 12);
  assert.equal(snap.clock.minute, 0);
  assert.equal(snap.clock.isDay, true);
  assert.equal(snap.clock.epochSeconds, 1700000100);
  assert.deepEqual(snap.movement.position, { x: 3528, y: 5, z: -4804 });
  assert.equal(snap.movement.objectId, '1000042');
  assert.equal(snap.playerEntity?.id, '1000042');

  // Update server time to midnight (0s in 3600s cycle)
  const timePkt = encodeServerTimeMessage('3600');
  assert.equal(runtime.applyPacket(asOffsetView(timePkt)).applied, true);
  // Update epoch
  const epochPkt = encodeServerNowEpochTime(1700000999);
  assert.equal(runtime.applyPacket(asOffsetView(epochPkt)).applied, true);

  snap = runtime.getSnapshot();
  assert.equal(snap.clock.timeRatio, 0);
  assert.equal(snap.clock.hour, 0);
  assert.equal(snap.clock.isNight, true);
  assert.equal(snap.clock.epochSeconds, 1700000999);
  assert.equal(events.length, 3);

  unsub();
  runtime.applyPacket(encodeServerTimeMessage('900'));
  assert.equal(events.length, 3);
});

test('ServerWeatherMessage updates wind vector, speed, direction, and cloud/rain/fog levels', () => {
  const runtime = createWorldEnvRuntime();
  const pkt = encodeServerWeatherMessage({
    index: 2,
    windVelocity: { x: 3, y: 0, z: 4 },
  });
  const res = runtime.applyPacket(pkt);
  assert.equal(res.applied, true);

  const snap = runtime.getSnapshot();
  assert.equal(snap.weather.index, 2);
  assert.deepEqual(snap.weather.wind, [3, 0, 4]);
  assert.equal(snap.weather.windSpeed, 5);
  assert.deepEqual(snap.weather.windDirection, [0.6, 0, 0.8]);
  assert.equal(snap.weather.label, 'Overcast / Rain');
  assert.ok(snap.weather.cloud > 0.5);
  assert.ok(snap.weather.rain > 0);
  assert.ok(snap.weather.fog > 0);

  // Heavy storm index 3
  runtime.applyPacket(encodeServerWeatherMessage({
    index: 3,
    windVelocity: { x: 0, y: 0, z: -10 },
  }));
  const storm = runtime.getSnapshot();
  assert.equal(storm.weather.index, 3);
  assert.equal(storm.weather.previousIndex, 2);
  assert.equal(storm.weather.windSpeed, 10);
  assert.equal(storm.weather.cloud, 1);
  assert.ok(storm.weather.rain > 0.9);
  assert.ok(storm.weather.fog > 0.5);
});

test('client effects, stop-by-label, slowdown, music, and cutscene packets round-trip', () => {
  const runtime = createWorldEnvRuntime();

  const fxObj = wireMessage('PlayClientEffectObjectMessage', 5, (w) => {
    w.text('clienteffect/heal.cef').text('root').id('1001').text('heal_fx');
  });
  const fxLoc = wireMessage('PlayClientEffectLocMessage', 9, (w) => {
    w.text('clienteffect/explosion.cef').text('tatooine').vec3({ x: 10, y: 2, z: -30 }).id('0').f32(0).text('boom_fx');
  });
  const fxTransform = wireMessage('PlayClientEffectObjectTransformMessage', 5, (w) => {
    w.text('clienteffect/shield.cef')
      .quat({ x: 0, y: 0, z: 0, w: 1 })
      .vec3({ x: 1, y: 2, z: 3 })
      .id('1001')
      .text('shield_fx');
  });
  const slowDown = wireMessage('SlowDownEffectMessage', 7, (w) => {
    w.id('2002').id('1001').f32(12.5).f32(0.75).f32(0.25).u32(4000);
  });
  const musicStart = wireMessage('PlayMusicMessage', 5, (w) => {
    w.text('sound/music_tatooine_day.snd').id('1001').u32(0).bool(true);
  });
  const cutsceneStart = wireMessage('PlayCutSceneMessage', 2, (w) => {
    w.text('cutscene/intro_mos_eisley.bik');
  });

  for (const pkt of [fxObj, fxLoc, fxTransform, slowDown, musicStart, cutsceneStart]) {
    assert.equal(runtime.applyPacket(pkt).applied, true);
  }

  let snap = runtime.getSnapshot();
  assert.equal(snap.effects.length, 3);
  assert.equal(snap.effects[0].effectName, 'clienteffect/heal.cef');
  assert.equal(snap.effects[1].effectName, 'clienteffect/explosion.cef');
  assert.equal(snap.effects[2].effectName, 'clienteffect/shield.cef');
  assert.equal(snap.slowDowns.length, 1);
  assert.equal(snap.slowDowns[0].coneLength, 12.5);
  assert.equal(snap.slowDowns[0].expireTime, 4000);
  assert.deepEqual(snap.music, {
    musicName: 'sound/music_tatooine_day.snd',
    sourceObjId: '1001',
    playType: 0,
    loop: true,
  });
  assert.deepEqual(snap.cutscene, { cutSceneName: 'cutscene/intro_mos_eisley.bik' });

  // Stop object effect by label (wire message)
  const stopFx = wireMessage('StopClientEffectObjectByLabelMessage', 4, (w) => {
    w.id('1001').text('heal_fx').bool(true);
  });
  assert.equal(runtime.applyPacket(stopFx).applied, true);
  assert.equal(runtime.getSnapshot().effects.length, 2);

  // Stop via shortened message name passed to applyMessage
  assert.equal(
    runtime.applyMessage({
      type: 'StopClientEffectObjectByLabel',
      objectId: '1001',
      label: 'shield_fx',
      softTerminate: false,
    }).applied,
    true,
  );
  snap = runtime.getSnapshot();
  assert.equal(snap.effects.length, 1);
  assert.equal(snap.effects[0].label, 'boom_fx');

  // Clear music & cutscene with empty strings
  assert.equal(
    runtime.applyPacket(wireMessage('PlayMusicMessage', 5, (w) => {
      w.text('').id('0').u32(0).bool(false);
    })).applied,
    true,
  );
  assert.equal(
    runtime.applyPacket(wireMessage('PlayCutSceneMessage', 2, (w) => {
      w.text('');
    })).applied,
    true,
  );
  snap = runtime.getSnapshot();
  assert.equal(snap.music, null);
  assert.equal(snap.cutscene, null);
});

test('outdoor movement: buildTransformPacket encodes CM_netUpdateTransform (113) and inbound UpdateTransformMessage decodes', () => {
  const captured = [];
  const runtime = createWorldEnvRuntime({
    playerId: '5001',
    onTransformPacket: (bytes) => captured.push(bytes),
  });

  const pkt = runtime.buildTransformPacket({
    position: { x: 120.5, y: 8.25, z: -45.75 },
    yaw: 0.75,
    speed: 6.5,
    useLookAtYaw: true,
  });

  assert.equal(captured.length, 1);
  const decoded = parseObjControllerMessage(pkt);
  assert.equal(decoded.code, CM_CODES.CM_netUpdateTransform);
  assert.equal(decoded.code, 113);
  assert.equal(decoded.target, '5001');
  assert.equal(decoded.decoded, true);
  assert.equal(decoded.payload.sequenceNumber, 1);
  assert.equal(decoded.payload.syncStamp, 1);
  assert.equal(decoded.payload.transform.position.x, 120.5);
  assert.equal(decoded.payload.transform.position.y, 8.25);
  assert.equal(decoded.payload.transform.position.z, -45.75);
  assert.equal(decoded.payload.speed, 6.5);
  assert.equal(decoded.payload.useLookAtYaw, true);
  assert.ok(Math.abs(decoded.payload.lookAtYaw - 0.75) < 1e-5);

  // Inbound CM_netUpdateTransform packet
  const inboundCtrl = encodeObjControllerMessage({
    flags: CM_FLAGS.SEND | CM_FLAGS.DEST_AUTH_CLIENT,
    code: CM_CODES.CM_netUpdateTransform,
    target: '5001',
    rawPayload: encodeDataTransform({
      syncStamp: 10,
      sequenceNumber: 2,
      transform: { quaternion: { x: 0, y: 0, z: 0, w: 1 }, position: { x: 130, y: 9, z: -40 } },
      speed: 4,
      lookAtYaw: 0.5,
      useLookAtYaw: true,
    }),
  });
  assert.equal(runtime.applyPacket(inboundCtrl).applied, true);
  let snap = runtime.getSnapshot();
  assert.deepEqual(snap.movement.position, { x: 130, y: 9, z: -40 });
  assert.equal(snap.movement.sequenceNumber, 2);

  // Inbound quantized UpdateTransformMessage (memberCount=8, 26 bytes)
  const q = quantizeUpdateTransform({
    position: { x: 140.25, y: 10.5, z: -32.75 },
    yaw: 1.0,
    speed: 8,
    sequence: 3,
    parentId: '0',
  });
  const updateTransformPkt = wireMessage('UpdateTransformMessage', 8, (w) => {
    w.id('5001').i16(q.qx).i16(q.qy).i16(q.qz).u32(q.sequence).i8(q.speed).i8(q.qYaw);
  });
  assert.equal(updateTransformPkt.byteLength, 26);
  assert.equal(runtime.applyPacket(updateTransformPkt).applied, true);
  snap = runtime.getSnapshot();
  assert.deepEqual(snap.movement.position, { x: 140.25, y: 10.5, z: -32.75 });
  assert.equal(snap.movement.sequenceNumber, 3);
  assert.equal(snap.movement.speed, 8);
  assert.equal(snap.movement.yaw, 1.0);
});

test('runtime rejects malformed packets safely, isolates snapshots, and resets cleanly', () => {
  const runtime = createWorldEnvRuntime({ playerId: '99' });
  assert.equal(runtime.applyPacket(null).applied, false);
  assert.equal(runtime.applyPacket(new Uint8Array([1, 2, 3])).applied, false);
  assert.equal(runtime.applyPacket(new Uint8Array(10)).applied, false);

  runtime.applyPacket(encodeServerTimeMessage('1800'));
  runtime.applyPacket(encodeServerWeatherMessage({ index: 1, windVelocity: { x: 2, y: 0, z: 0 } }));
  const snap = runtime.getSnapshot();
  assert.throws(() => { snap.weather.wind[0] = 9999; }, TypeError);
  assert.throws(() => { snap.movement.position.x = 9999; }, TypeError);
  assert.throws(() => { snap.scene.sceneName = 'corrupted'; }, TypeError);

  const fresh = runtime.getSnapshot();
  assert.equal(fresh.weather.wind[0], 2);
  assert.equal(fresh.movement.position.x, 0);
  assert.equal(fresh.scene.sceneName, '');

  const resetSnap = runtime.reset();
  assert.equal(resetSnap.weather.index, 0);
  assert.equal(resetSnap.clock.timeSeconds, 0);
  assert.equal(resetSnap.effects.length, 0);
  assert.equal(resetSnap.stats.packetsApplied, 0);
});

test('mountWorldEnvPanel renders, updates, handles controls, escapes text, and destroys cleanly', () => {
  assert.equal(globalThis.document, undefined);

  const { container } = createMockDom();
  const runtime = createWorldEnvRuntime({ playerId: '77' });
  const sent = [];
  const panel = mountWorldEnvPanel(container, runtime, {
    onPacket: (bytes, payload) => sent.push({ bytes, payload }),
  });

  assert.equal(panel.el.dataset.parityTier, '0');
  assert.equal(panel.el.getAttribute('data-parity-tier'), '0');
  assert.equal(container.children.length, 1);

  const banner = panel.el.queryByClass('parity-world-env-cutscene')[0];
  assert.equal(banner.hidden, true);

  runtime.applyPacket(encodeCmdStartScene({
    disableWorldSnapshot: false,
    objectId: '77',
    sceneName: 'naboo',
    startPosition: { x: 10, y: 1, z: -20 },
    startYaw: 0.25,
    templateName: 'object/creature/player/shared_human_male.iff',
    timeSeconds: '1800',
    serverEpoch: 1700000500,
  }));
  runtime.applyPacket(encodeServerWeatherMessage({ index: 2, windVelocity: { x: 3, y: 0, z: 4 } }));
  runtime.applyPacket(wireMessage('PlayClientEffectObjectMessage', 5, (w) => {
    w.text('<img src=x onerror=alert(1)>').text('head').id('77').text('xss_fx');
  }));
  runtime.applyPacket(wireMessage('PlayMusicMessage', 5, (w) => {
    w.text('sound/naboo.snd').id('77').u32(0).bool(true);
  }));
  runtime.applyPacket(wireMessage('PlayCutSceneMessage', 2, (w) => {
    w.text('cutscene/theed.bik');
  }));

  const text = panel.el.collectText();
  assert.match(text, /naboo/);
  assert.match(text, /12:00 \(Day\)/);
  assert.match(text, /Overcast \/ Rain/);
  assert.match(text, /cloud 0\.80 \| rain 0\.50 \| fog 0\.35/);
  assert.match(text, /sound\/naboo\.snd \(loop\)/);
  assert.match(text, /<img src=x onerror=alert\(1\)>/);
  assert.equal(banner.hidden, false);
  assert.equal(banner.textContent, 'Cutscene: cutscene/theed.bik');

  // Drive outdoor position/yaw controls
  panel.el.queryByName('x')[0].value = '55.5';
  panel.el.queryByName('y')[0].value = '3.25';
  panel.el.queryByName('z')[0].value = '-88.75';
  panel.el.queryByName('yaw')[0].value = '1.5';
  panel.el.queryByName('speed')[0].value = '7.5';
  panel.el.queryByClass('parity-world-env-move-form')[0].dispatchEvent('submit');

  assert.equal(sent.length, 1);
  const decoded = parseObjControllerMessage(sent[0].bytes);
  assert.equal(decoded.code, CM_CODES.CM_netUpdateTransform);
  assert.deepEqual(decoded.payload.transform.position, { x: 55.5, y: 3.25, z: -88.75 });
  assert.equal(decoded.payload.speed, 7.5);
  assert.deepEqual(runtime.getSnapshot().movement.position, { x: 55.5, y: 3.25, z: -88.75 });

  // Destroy detaches and unsubscribes
  panel.destroy();
  assert.equal(container.children.length, 0);
  runtime.applyPacket(encodeServerWeatherMessage({ index: 0, windVelocity: { x: 0, y: 0, z: 0 } }));
  assert.match(panel.el.collectText(), /Overcast \/ Rain/);
});

test('public/parity-world-env.js and lib/parity/live-world-env.js contain zero unsafe HTML/script sinks', () => {
  const uiSrc = readFileSync(join(REPO_ROOT, 'public/parity-world-env.js'), 'utf8');
  const rtSrc = readFileSync(join(REPO_ROOT, 'lib/parity/live-world-env.js'), 'utf8');
  const forbidden = /\b(?:innerHTML|outerHTML|insertAdjacentHTML|eval\s*\(|new\s+Function\b|document\.write\s*\()/;
  assert.equal(forbidden.test(uiSrc), false, 'public/parity-world-env.js contains unsafe sink');
  assert.equal(forbidden.test(rtSrc), false, 'lib/parity/live-world-env.js contains unsafe sink');
  assert.equal(/^\s*import\s+/m.test(uiSrc), false, 'public/parity-world-env.js must have zero external imports');
});
