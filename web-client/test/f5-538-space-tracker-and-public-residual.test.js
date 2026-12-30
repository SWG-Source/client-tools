import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import {
  SpaceFlightTracker,
  encodeShipUpdateTransformMessage,
} from '../lib/parity/space-messages.js';
import { Scene } from '../lib/scene.js';
import { opcode } from '../lib/login.js';

const READ = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

// A preceding suite may already have imported the real world and viewport.
// Give this fixture its own module identity in both the client and direct imports.
const CLIENT_FIXTURE_URL = new URL('../public/client.js?f5538-fixture', import.meta.url).href;
const INVENTORY_FIXTURE_URL = new URL('../public/inventory.js?f5538-fixture', import.meta.url).href;
const WORLD_FIXTURE_URL = new URL('../public/world.js?f5538-fixture', import.meta.url).href;
const VIEWPORT_STUB_URL = 'data:text/javascript,' + encodeURIComponent(
  'export function viewport() { return { model: async () => null, previewOutfit() {}, pause() {}, phase() {}, environment() {}, receive() {} }; }',
);
const PORTRAIT_STUB_URL = 'data:text/javascript,' + encodeURIComponent(
  'export function portrait() { return { show() {}, hide() {}, clear() {}, update() {}, set() {}, render() {}, dispose() {} }; } export function createPortrait() { return portrait(); }',
);

async function importWithPublicStubs(specifier) {
  const hooks = registerHooks({
    resolve(spec, context, nextResolve) {
      if (spec === './world.js' && context.parentURL?.startsWith(CLIENT_FIXTURE_URL)) {
        return { url: WORLD_FIXTURE_URL, shortCircuit: true };
      }
      if (spec === './inventory.js' && context.parentURL === WORLD_FIXTURE_URL) {
        return { url: INVENTORY_FIXTURE_URL, shortCircuit: true };
      }
      if (spec === './viewport.js' && context.parentURL === WORLD_FIXTURE_URL) {
        return { url: VIEWPORT_STUB_URL, shortCircuit: true };
      }
      if (spec === './portrait.js' && context.parentURL === INVENTORY_FIXTURE_URL) {
        return { url: PORTRAIT_STUB_URL, shortCircuit: true };
      }
      return nextResolve(spec, context);
    },
  });
  try {
    return await import(specifier);
  } finally {
    hooks.deregister();
  }
}

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32LE(n | 0); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const f32 = (n) => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const i64 = (n) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const vec3 = (x, y, z) => Buffer.concat([f32(x), f32(y), f32(z)]);
const msg = (name, memberCount, ...parts) =>
  Buffer.concat([u16(memberCount), u32(opcode(name)), ...parts]);

function populateTracker(tracker) {
  tracker.applyPacket(
    encodeShipUpdateTransformMessage({
      shipId: 42,
      transform: {
        rotation: { w: 1, x: 0, y: 0, z: 0 },
        position: { x: 100, y: -50, z: 200 },
      },
      velocity: { x: 10, y: 20, z: 30 },
      yawRate: 0.25,
      pitchRate: -0.1,
      rollRate: 0.05,
      syncStampLong: 10,
    }),
  );

  tracker.applyPacket(
    msg(
      'ShipUpdateTransformCollisionMessage',
      5,
      i64('500'),
      f32(0), f32(0), f32(0), f32(1),
      vec3(11, 22, 33),
      vec3(1, 2, 3),
      u32(20),
    ),
  );

  tracker.applyPacket(
    msg(
      'CreateMissileMessage',
      10,
      i32(77),
      i64('1001'),
      i64('2002'),
      vec3(1, 2, 3),
      vec3(40, 50, 60),
      i32(1500),
      i32(3),
      i32(11),
      i32(5),
    ),
  );
  tracker.applyPacket(msg('UpdateMissileMessage', 5, i32(77), i64('2002'), i32(2), i32(3))); // CM failed (active)

  tracker.applyPacket(
    msg(
      'CreateMissileMessage',
      10,
      i32(88),
      i64('1001'),
      i64('3003'),
      vec3(4, 5, 6),
      vec3(70, 80, 90),
      i32(2200),
      i32(4),
      i32(12),
      i32(6),
    ),
  );
  tracker.applyPacket(msg('UpdateMissileMessage', 5, i32(88), i64('3003'), i32(1), i32(1))); // hit (resolved)

  tracker.applyPacket(
    msg(
      'CreateNebulaLightningMessage',
      2,
      u16(9001),
      i32(-12),
      u32(50000),
      u32(51250),
      vec3(-100, 250, 500),
      vec3(120, -240, 600),
    ),
  );

  tracker.applyPacket(msg('DestroyShipComponentMessage', 4, i64('445566'), i32(14), f32(0.75)));
  tracker.applyPacket(msg('DestroyShipMessage', 3, i64('445566'), f32(0.85)));
  tracker.applyPacket(msg('HyperspaceMessage', 2, i64('778899')));
}

function tamperEveryField(value) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) tamperEveryField(item);
    value.push({ poisoned: true });
    return;
  }
  for (const key of Object.keys(value)) {
    const v = value[key];
    if (typeof v === 'number') value[key] = -99999;
    else if (typeof v === 'boolean') value[key] = !v;
    else if (typeof v === 'string') value[key] = 'CORRUPTED';
    else tamperEveryField(v);
  }
}

test('SpaceFlightTracker: all getters and snapshot() return detached deep clones', () => {
  const tracker = new SpaceFlightTracker({ maxLightningEvents: 8 });
  populateTracker(tracker);
  const baseline = structuredClone(tracker.snapshot());

  // Mutate every getter output deeply.
  tamperEveryField(tracker.getShipTransform(42));
  tamperEveryField(tracker.getCollisionTransform('500'));
  tamperEveryField(tracker.getActiveMissiles());
  tamperEveryField(tracker.getResolvedMissile(88));
  tamperEveryField(tracker.getLightningEvents());
  tamperEveryField(tracker.getDestroyedShip('445566'));
  tamperEveryField(tracker.getDestroyedComponents('445566'));
  tamperEveryField(tracker.getHyperspaceState('778899'));
  tamperEveryField(tracker.getStats());

  // Mutate snapshot() deeply.
  const snap = tracker.snapshot();
  snap.shipTransforms[0].transform.position.x = -12345;
  snap.collisionTransforms[0].velocity.z = -12345;
  snap.activeMissiles[0].impactTime = -1;
  snap.activeMissiles[0].lastUpdate.updateTypeName = 'POISONED';
  snap.resolvedMissiles[0].targetLocation.y = -555;
  snap.lightningEvents[0].endpoint0.x = -777;
  snap.destroyedShips[0].severity = 0;
  snap.destroyedComponents['445566'][0].severity = 0;
  snap.hyperspace[0].active = false;
  snap.hyperspace[0].count = 999;
  snap.stats.applied = 0;
  tamperEveryField(snap);

  assert.deepEqual(tracker.snapshot(), baseline);
  assert.equal(tracker.isInHyperspace('778899'), true);
  assert.equal(tracker.getHyperspaceState('778899').count, 1);
  assert.equal(tracker.getActiveMissiles()[0].impactTime, 1500);
  assert.equal(tracker.getActiveMissiles()[0].lastUpdate.updateTypeName, 'countermeasureFailed');
  assert.equal(tracker.getResolvedMissile(88).status, 'hit');
  assert.equal(tracker.getDestroyedComponents('445566')[0].severity, 0.75);
});

test('SpaceFlightTracker: mutating apply() inputs after ingest does not corrupt state', () => {
  const tracker = new SpaceFlightTracker();

  const shipMsg = {
    type: 'ShipUpdateTransformMessage',
    shipId: 7,
    transform: { rotation: { w: 1, x: 0, y: 0, z: 0 }, position: { x: 1, y: 2, z: 3 } },
    velocity: { x: 4, y: 5, z: 6 },
    yawRate: 0,
    pitchRate: 0,
    rollRate: 0,
    syncStampLong: 1,
  };
  const colMsg = {
    type: 'ShipUpdateTransformCollisionMessage',
    networkId: '10',
    transform: { rotation: { w: 1, x: 0, y: 0, z: 0 }, position: { x: 7, y: 8, z: 9 } },
    velocity: { x: 10, y: 11, z: 12 },
    syncStampLong: 2,
  };
  const missileMsg = {
    type: 'CreateMissileMessage',
    missileId: 12,
    source: '1',
    target: '2',
    sourceLocation: { x: 1, y: 1, z: 1 },
    targetLocation: { x: 2, y: 2, z: 2 },
    impactTime: 500,
    missileTypeId: 1,
    weaponId: 2,
    targetComponent: 3,
  };
  const lightningMsg = {
    type: 'CreateNebulaLightningMessage',
    lightningId: 3,
    nebulaId: 4,
    syncStampStart: 5,
    syncStampEnd: 6,
    endpoint0: { x: 10, y: 20, z: 30 },
    endpoint1: { x: 40, y: 50, z: 60 },
  };

  assert.equal(tracker.apply(shipMsg), true);
  assert.equal(tracker.apply(colMsg), true);
  assert.equal(tracker.apply(missileMsg), true);
  assert.equal(tracker.apply(lightningMsg), true);

  shipMsg.transform.position.x = 999;
  shipMsg.velocity.z = 999;
  colMsg.transform.position.y = 999;
  colMsg.velocity.x = 999;
  missileMsg.sourceLocation.x = 999;
  missileMsg.targetLocation.z = 999;
  lightningMsg.endpoint0.y = 999;
  lightningMsg.endpoint1.x = 999;

  assert.deepEqual(tracker.getShipTransform(7).transform.position, { x: 1, y: 2, z: 3 });
  assert.deepEqual(tracker.getShipTransform(7).velocity, { x: 4, y: 5, z: 6 });
  assert.deepEqual(tracker.getCollisionTransform('10').transform.position, { x: 7, y: 8, z: 9 });
  assert.deepEqual(tracker.getCollisionTransform('10').velocity, { x: 10, y: 11, z: 12 });
  assert.deepEqual(tracker.getActiveMissiles()[0].sourceLocation, { x: 1, y: 1, z: 1 });
  assert.deepEqual(tracker.getActiveMissiles()[0].targetLocation, { x: 2, y: 2, z: 2 });
  assert.deepEqual(tracker.getLightningEvents()[0].endpoint0, { x: 10, y: 20, z: 30 });
  assert.deepEqual(tracker.getLightningEvents()[0].endpoint1, { x: 40, y: 50, z: 60 });
});

test('SpaceFlightTracker: bounded cycle-safe cloning handles cycles, DAG siblings, depth limit, binary views, Map/Set/Date, and forbidden keys', () => {
  const tracker = new SpaceFlightTracker();

  // Cyclic object.
  const cyclic = { x: 1 };
  cyclic.self = cyclic;
  tracker.apply({
    type: 'ShipUpdateTransformMessage',
    shipId: 1,
    transform: cyclic,
    velocity: { x: 0, y: 0, z: 0 },
    yawRate: 0,
    pitchRate: 0,
    rollRate: 0,
    syncStampLong: 1,
  });
  assert.equal(tracker.getShipTransform(1).transform.x, 1);
  assert.equal(tracker.getShipTransform(1).transform.self, null);

  // Shared non-cyclic sibling refs (DAG) must both clone intact.
  const shared = { x: 5, y: 6, z: 7 };
  tracker.apply({
    type: 'CreateNebulaLightningMessage',
    lightningId: 1,
    nebulaId: 2,
    syncStampStart: 3,
    syncStampEnd: 4,
    endpoint0: shared,
    endpoint1: shared,
  });
  const ev = tracker.getLightningEvents()[0];
  assert.deepEqual(ev.endpoint0, { x: 5, y: 6, z: 7 });
  assert.deepEqual(ev.endpoint1, { x: 5, y: 6, z: 7 });
  assert.notEqual(ev.endpoint0, ev.endpoint1);

  // Excessive nesting depth is bounded cleanly.
  let deep = { leaf: 42 };
  for (let i = 0; i < 40; i += 1) deep = { child: deep };
  tracker.apply({
    type: 'ShipUpdateTransformMessage',
    shipId: 2,
    transform: deep,
    velocity: { x: 0, y: 0, z: 0 },
    yawRate: 0,
    pitchRate: 0,
    rollRate: 0,
    syncStampLong: 1,
  });
  let cur = tracker.getShipTransform(2).transform;
  let levels = 0;
  while (cur && typeof cur === 'object') {
    cur = cur.child;
    levels += 1;
  }
  assert.ok(levels <= 16, `expected bounded depth <= 16, got ${levels}`);

  // Binary, Map, Set, Date, and prototype-pollution keys.
  const raw = new Uint8Array([1, 2, 3]);
  const keyObj = { k: 1 };
  const valObj = { v: 2 };
  const protoCarrier = JSON.parse('{"__proto__":{"polluted":true},"x":9}');
  protoCarrier.bytes = raw;
  protoCarrier.buf = Buffer.from([4, 5]);
  protoCarrier.map = new Map([[keyObj, valObj]]);
  protoCarrier.set = new Set([valObj]);
  protoCarrier.date = new Date(1700000000000);
  tracker.apply({
    type: 'ShipUpdateTransformCollisionMessage',
    networkId: '900',
    transform: protoCarrier,
    velocity: { x: 0, y: 0, z: 0 },
    syncStampLong: 1,
  });
  raw[0] = 99;
  keyObj.k = 99;
  valObj.v = 99;
  const col = tracker.getCollisionTransform('900').transform;
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.hasOwn(col, '__proto__'), false);
  assert.deepEqual([...col.bytes], [1, 2, 3]);
  assert.deepEqual([...col.buf], [4, 5]);
  const [[clonedKey, clonedVal]] = [...col.map.entries()];
  assert.deepEqual(clonedKey, { k: 1 });
  assert.deepEqual(clonedVal, { v: 2 });
  assert.deepEqual([...col.set], [{ v: 2 }]);
  assert.equal(col.date.getTime(), 1700000000000);
});

test('SpaceFlightTracker: 5,000 add/remove cycles leave zero orphan entries', () => {
  const tracker = new SpaceFlightTracker({ maxLightningEvents: 32 });
  for (let i = 0; i < 5000; i += 1) {
    const id = i + 1;
    tracker.apply({
      type: 'CreateMissileMessage',
      missileId: id,
      source: '1',
      target: '2',
      sourceLocation: { x: i, y: 0, z: 0 },
      targetLocation: { x: 0, y: i, z: 0 },
      impactTime: i,
      missileTypeId: 1,
      weaponId: 2,
      targetComponent: 3,
    });
    tracker.apply({
      type: 'UpdateMissileMessage',
      missileId: id,
      shipId: '2',
      countermeasureType: 0,
      updateType: i % 3, // 0=miss, 1=hit, 2=countermeasured (all terminal)
      updateTypeName: ['miss', 'hit', 'countermeasured'][i % 3],
    });

    const owner = String(10000 + i);
    tracker.apply({ type: 'HyperspaceMessage', ownerId: owner });
    if (i % 2 === 0) tracker.clearHyperspace(owner);
    else tracker.apply({ type: 'DestroyShipMessage', shipId: owner, severity: 1 });

    tracker.apply({
      type: 'CreateNebulaLightningMessage',
      lightningId: i & 0xffff,
      nebulaId: 1,
      syncStampStart: i,
      syncStampEnd: i + 1,
      endpoint0: { x: 0, y: 0, z: 0 },
      endpoint1: { x: 1, y: 1, z: 1 },
    });
  }

  const snap = tracker.snapshot();
  assert.equal(snap.activeMissiles.length, 0);
  assert.equal(snap.hyperspace.length, 0);
  assert.equal(snap.lightningEvents.length, 32);
  assert.equal(snap.resolvedMissiles.length, 5000);
  assert.equal(snap.destroyedShips.length, 2500);

  tracker.reset();
  const empty = tracker.snapshot();
  assert.equal(empty.shipTransforms.length, 0);
  assert.equal(empty.collisionTransforms.length, 0);
  assert.equal(empty.activeMissiles.length, 0);
  assert.equal(empty.resolvedMissiles.length, 0);
  assert.equal(empty.lightningEvents.length, 0);
  assert.equal(empty.destroyedShips.length, 0);
  assert.deepEqual(empty.destroyedComponents, {});
  assert.equal(empty.hyperspace.length, 0);
});

// Minimal DOM harness shared by public/client.js and public/world.js behavioral tests.
function createDomHarness() {
  const elements = new Map();
  const windowListeners = new Map();
  const makeEl = (id = '', tag = 'div') => {
    const attrs = new Map();
    const listeners = new Map();
    const classes = new Set();
    const el = {
      id,
      tagName: tag.toUpperCase(),
      hidden: false,
      disabled: false,
      readOnly: false,
      required: false,
      open: false,
      inert: false,
      value: '',
      valueAsNumber: 1080,
      textContent: '',
      title: '',
      placeholder: '',
      className: '',
      type: '',
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
      dataset: {},
      children: [],
      style: {},
      get childElementCount() { return el.children.length; },
      get firstElementChild() { return el.children[0] ?? null; },
      classList: {
        add: (...xs) => xs.forEach((x) => classes.add(x)),
        remove: (...xs) => xs.forEach((x) => classes.delete(x)),
        toggle: (x, force) => {
          const on = force === undefined ? !classes.has(x) : Boolean(force);
          if (on) classes.add(x); else classes.delete(x);
          return on;
        },
        contains: (x) => classes.has(x),
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k); },
      removeAttribute(k) { attrs.delete(k); },
      setCustomValidity() {},
      reportValidity() { return true; },
      append(...nodes) { el.children.push(...nodes); },
      replaceChildren(...nodes) { el.children = [...nodes]; },
      remove() {},
      reset() { el.value = ''; },
      focus() { doc.activeElement = el; },
      select() {},
      click() { el.onclick?.({ preventDefault() {} }); },
      showModal() { el.open = true; },
      getContext() { return null; },
      contains() { return false; },
      close() {
        const wasOpen = el.open;
        el.open = false;
        if (wasOpen) el.onclose?.();
      },
      querySelector(sel) {
        if (!el._childrenBySel) el._childrenBySel = new Map();
        if (!el._childrenBySel.has(sel)) el._childrenBySel.set(sel, makeEl(id + ':' + sel));
        return el._childrenBySel.get(sel);
      },
      querySelectorAll() { return []; },
      addEventListener(type, fn, opts) {
        if (opts?.signal?.aborted) return;
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
        opts?.signal?.addEventListener('abort', () => {
          const arr = listeners.get(type);
          if (arr) {
            const idx = arr.indexOf(fn);
            if (idx >= 0) arr.splice(idx, 1);
          }
        }, { once: true });
      },
      dispatchEvent(type, event = {}) {
        for (const fn of [...(listeners.get(type) || [])]) fn(event);
      },
    };
    return el;
  };
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };
  const doc = {
    documentElement: makeEl('html'),
    body: makeEl('body'),
    activeElement: null,
    fullscreenEnabled: false,
    fullscreenElement: null,
    getElementById: get,
    querySelector: (sel) => get(sel),
    createElement: (tag) => makeEl('', tag),
    createElementNS: (_ns, tag) => makeEl('', tag),
    createDocumentFragment: () => {
      const nodes = [];
      return {
        append(...items) { nodes.push(...items); },
        childNodes: nodes,
      };
    },
  };
  doc.activeElement = doc.body;
  doc.documentElement.dataset.edition = 'historical';
  get('stage').querySelector('canvas');
  get('radar').getContext = () => null;
  const win = {
    innerWidth: 0,
    innerHeight: 0,
    devicePixelRatio: NaN,
    scrollTo() {},
    addEventListener(type, fn, opts) {
      if (opts?.signal?.aborted) return;
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
      opts?.signal?.addEventListener('abort', () => {
        const arr = windowListeners.get(type);
        if (arr) {
          const idx = arr.indexOf(fn);
          if (idx >= 0) arr.splice(idx, 1);
        }
      }, { once: true });
    },
    dispatchEvent(type, event = {}) {
      for (const fn of [...(windowListeners.get(type) || [])]) fn(event);
    },
  };
  return { doc, win, get, windowListeners };
}

test('public/client.js: reset() aborts openFolder, stale loadRoster cannot resurrect session', async () => {
  const { doc, win, get } = createDomHarness();
  win.innerWidth = NaN;
  win.innerHeight = -10;

  let pendingLoginResolve;
  let pendingFolderSignal;
  let pendingFolderReject;
  const savedGlobals = ['document', 'window', 'location', 'history', 'fetch']
    .map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.location = { hash: '', pathname: '/' };
  globalThis.history = { replaceState() {} };
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : {};
    if (url === '/api/target') {
      return new Response(JSON.stringify({ host: '', port: '' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === '/api/game-files' && body.action === 'status') {
      return new Response(JSON.stringify({ ready: true, folder: 'C:\\SWG', count: 10, archives: 2, edition: 'historical' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === '/api/game-files' && body.action === 'browse') {
      pendingFolderSignal = init.signal;
      return new Promise((_resolve, reject) => {
        pendingFolderReject = reject;
      });
    }
    if (url === '/api/login') {
      return new Promise((resolve) => {
        pendingLoginResolve = resolve;
      });
    }
    return new Response(JSON.stringify({ error: 'internal' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    await importWithPublicStubs(CLIENT_FIXTURE_URL);
    await new Promise((r) => setTimeout(r, 10));

    // 1. Open folder dialog, trigger browse, then pagehide/reset must abort it.
    get('choose-folder').click();
    assert.equal(get('folder-dialog').open, true);
    assert.ok(pendingFolderSignal && !pendingFolderSignal.aborted);
    win.dispatchEvent('pagehide');
    assert.equal(pendingFolderSignal.aborted, true);
    assert.equal(get('folder-dialog').open, false);

    // Non-abort error arriving after dialog close must not mutate feedback.
    get('folder-feedback').textContent = 'CLEAN';
    pendingFolderReject(new Error('folder'));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(get('folder-feedback').textContent, 'CLEAN');

    // 2. Start login, then reset() (via pagehide) before response arrives.
    get('login-host').value = '127.0.0.1';
    get('login-port').value = '49153';
    get('account').value = 'Pilot';
    get('submit').disabled = false;
    const loginPromise = get('credentials').onsubmit({ preventDefault() {} });
    await new Promise((r) => setTimeout(r, 5));
    win.dispatchEvent('pagehide');
    pendingLoginResolve(new Response(JSON.stringify({
      maxCharacters: 8,
      galaxies: [{ id: 1, name: 'Test', status: 'Online' }],
      characters: [{ id: '1', name: 'A', galaxyId: 1, type: 'Normal', species: 'Human', template: 1 }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await loginPromise;
    assert.equal(get('roster').hidden, true, 'stale login response must not open roster after reset');
    assert.equal(get('login').hidden, false, 'login screen must remain visible after reset');
  } finally {
    for (const [k, desc] of savedGlobals) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  }
});

for (const system of ['posix', 'win32']) {
  test('public/client.js: the folder dialog offers what the gateway supports on ' + system, async () => {
    const { doc, win, get } = createDomHarness();
    const posix = system === 'posix';
    const root = posix ? '/' : 'C:\\', game = posix ? '/Games' : 'C:\\Games';
    const sent = [];
    const savedGlobals = ['document', 'window', 'location', 'history', 'fetch']
      .map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.location = { hash: '', pathname: '/' };
    globalThis.history = { replaceState() {} };
    const reply = (body, status = 200) => new Response(JSON.stringify(body), {
      status, headers: { 'Content-Type': 'application/json' },
    });
    globalThis.fetch = async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : {};
      if (url === '/api/target') return reply({ host: '', port: '' });
      if (url !== '/api/game-files') return reply({ error: 'internal' }, 500);
      if (body.action === 'status') return reply({ ready: false, issue: 'missing' });
      sent.push([body.action, body.folder]);
      if (body.folder === '') return posix ? reply({ error: 'invalid' }, 400) : reply({ folder: '', folders: [root] });
      if (body.folder === root) return reply({ folder: root, parent: '', folders: ['Games'], index: false });
      if (body.folder === game) return reply({ folder: game, parent: root, folders: ['SWG'], index: false });
      return reply({ error: 'invalid' }, 400);
    };
    const settle = () => new Promise((r) => setTimeout(r, 10));
    try {
      await importWithPublicStubs(CLIENT_FIXTURE_URL + '-folder-' + system);
      await settle();
      get('choose-folder').click();
      await settle();
      assert.equal(get('folder-home').hidden, posix);
      if (posix) {
        assert.match(get('folder-feedback').textContent, /Paste the full folder path.*Use folder/);
        assert.equal(get('folder-feedback').className, '');
        assert.doesNotMatch(get('folder-list').children[0].textContent, /This PC|drives/);
      } else assert.match(get('folder-feedback').textContent, /^Choose a drive/);

      // Rows and the parent button follow the separator of the listed path.
      get('installation').value = root;
      get('browse-folder').click();
      await settle();
      assert.equal(get('folder-up').disabled, posix, 'only Windows has a drive list above the root');
      get('folder-list').children[0].childNodes[0].click();
      await settle();
      assert.deepEqual(sent.at(-1), ['browse', game]);
      assert.equal(get('folder-up').disabled, false);
      get('folder-list').children[0].childNodes[0].click();
      await settle();
      assert.deepEqual(sent.at(-1), ['browse', game + (posix ? '/' : '\\') + 'SWG']);

      get('installation').value = 'SWG';
      get('folder-form').onsubmit({ preventDefault() {} });
      await settle();
      assert.deepEqual(sent.at(-1), ['use', 'SWG']);
      assert.match(get('folder-feedback').textContent, /not a full folder path/);
    } finally {
      for (const [k, desc] of savedGlobals) {
        if (desc) Object.defineProperty(globalThis, k, desc);
        else delete globalThis[k];
      }
    }
  });
}

for (const accepted of [true, false]) {
  test('public/client.js: Sign in opens the native client' + (accepted ? '' : ' only once the server is accepted'), async () => {
    const { doc, win, get } = createDomHarness();
    const opened = [], selects = [];
    const savedGlobals = ['document', 'window', 'location', 'history', 'fetch']
      .map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
    const signIns = [];
    globalThis.document = doc;
    globalThis.window = win;
    win.location = { hash: '', pathname: '/', assign: (url) => opened.push(url) };
    globalThis.location = win.location;
    globalThis.history = { replaceState() {} };
    const reply = (body, status = 200) => new Response(JSON.stringify(body), {
      status, headers: { 'Content-Type': 'application/json' },
    });
    globalThis.fetch = async (url, init = {}) => {
      if (url === '/api/target') return reply({ host: '', port: '', native: '/native/' });
      if (url === '/api/game-files') return reply({ ready: true, folder: '/Games/SWG', count: 10, archives: 2, edition: 'historical' });
      if (url === '/api/select-server' && init.method === 'POST') {
        selects.push(JSON.parse(init.body));
        return accepted ? reply({ selected: { ip: '203.0.113.5', port: 44453 } }) : reply({ error: 'invalidServer' }, 400);
      }
      if (url === '/api/select-server') return reply({ selected: null });
      if (url === '/api/native-sign-in') { signIns.push(JSON.parse(init.body)); return reply({ ok: true }); }
      assert.fail('unexpected request: ' + url);
    };
    const settle = () => new Promise((r) => setTimeout(r, 20));
    try {
      await importWithPublicStubs(CLIENT_FIXTURE_URL + '-native-' + accepted);
      await settle();
      assert.ok(!get('submit').disabled);
      if (accepted) {
        // No address: the client uses login.cfg from the game folder.
        get('credentials').onsubmit({ preventDefault() {} });
        await settle();
        assert.deepEqual(opened.splice(0), ['/native/']);
        assert.equal(selects.length, 0);
        // The first navigation is still in flight. A double submit must not open a second game.
        get('credentials').onsubmit({ preventDefault() {} });
        await settle();
        assert.deepEqual(opened, []);
        assert.ok(get('submit').disabled);
        // Leaving the launcher clears the lock before the next visit.
        win.dispatchEvent('pagehide');
        assert.ok(!get('submit').disabled);
      }
      get('login-host').value = '203.0.113.5';
      get('login-port').value = '44453';
      get('account').value = ' Pilot ';
      get('password').value = 'a b';
      get('credentials').onsubmit({ preventDefault() {} });
      await settle();
      assert.equal(selects.length, 1);
      assert.deepEqual(opened, accepted ? ['/native/#sign-in'] : []);
      assert.deepEqual(signIns, accepted ? [{ username: 'Pilot', password: 'a b' }] : []);
    } finally {
      win.dispatchEvent('pagehide');
      for (const [k, desc] of savedGlobals) {
        if (desc) Object.defineProperty(globalThis, k, desc);
        else delete globalThis[k];
      }
    }
  });
}

for (const at of [null, 'login-port', 'account']) {
  test('public/client.js: letters go into the account field as soon as it is there' + (at ? ', but never out of the field in use: ' + at : ''), async () => {
    const { doc, win, get } = createDomHarness();
    const saved = ['document', 'window', 'location', 'history', 'fetch'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
    let answer, sent;
    const reply = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    Object.assign(globalThis, { document: doc, window: win, history: { replaceState() {} } });
    win.location = globalThis.location = { hash: '', pathname: '/', assign() {} };
    globalThis.fetch = async (url, init = {}) => {
      if (url === '/api/target') return reply({ host: '', port: '', native: '/native/' });
      if (url === '/api/game-files') return new Promise((r) => { answer = () => r(reply({ ready: true, folder: '/Games/SWG', count: 10, archives: 2 })); });
      if (url === '/api/select-server') return reply({ selected: null });
      if (url === '/api/native-sign-in') { sent = JSON.parse(init.body); return reply({ ok: true }); }
      assert.fail('unexpected request: ' + url);
    };
    const settle = () => new Promise((r) => setTimeout(r, 20));
    try {
      const loaded = importWithPublicStubs(CLIENT_FIXTURE_URL + '-letters-' + at);
      while (!answer) await settle();
      if (at) { doc.activeElement = get(at); doc.activeElement.tagName = 'INPUT'; }
      answer();
      await loaded;
      assert.equal(doc.activeElement, get(at ?? 'account'));
      // A second look at the game files leaves the fields usable.
      answer = undefined;
      get('recheck-folder').click();
      while (!answer) await settle();
      assert.equal(get('sign-in-fields').hidden, false);
      assert.equal(get('sign-in-fields').disabled, false);
      answer();
      await settle();
      // The name on screen is the name that is sent.
      get('account').value = ' Pilot ';
      get('credentials').onsubmit({ preventDefault() {} });
      assert.equal(get('account').value, 'Pilot');
      assert.equal(get('account').readOnly, true);
      await settle();
      assert.equal(sent.username, get('account').value);
    } finally {
      win.dispatchEvent('pagehide');
      for (const [k, d] of saved) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
    }
  });
}

test('public/client.js: without the original client the start page behaves as before', async () => {
  const { doc, win, get } = createDomHarness();
  const saved = ['document', 'window', 'location', 'history', 'fetch'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  let answer;
  const reply = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  Object.assign(globalThis, { document: doc, window: win, history: { replaceState() {} } });
  win.location = globalThis.location = { hash: '', pathname: '/' };
  globalThis.fetch = async (url) => {
    if (url === '/api/target') return reply({ host: '', port: '' });
    if (url === '/api/game-files') return new Promise((r) => { answer = () => r(reply({ ready: true, folder: '/Games/SWG', count: 10, archives: 2 })); });
    if (url === '/api/select-server') return reply({ selected: null });
    assert.fail('unexpected request: ' + url);
  };
  const settle = () => new Promise((r) => setTimeout(r, 20));
  try {
    const loaded = importWithPublicStubs(CLIENT_FIXTURE_URL + '-letters-web');
    while (!answer) await settle();
    doc.activeElement = get('account');
    doc.activeElement.tagName = 'INPUT';
    answer();
    await loaded;
    assert.equal(doc.activeElement, get('login-host'));
    answer = undefined;
    get('recheck-folder').click();
    while (!answer) await settle();
    assert.equal(get('sign-in-fields').hidden, true);
    assert.equal(get('sign-in-fields').disabled, true);
    answer();
    await settle();
    assert.equal(doc.activeElement, get('account'));
  } finally {
    win.dispatchEvent('pagehide');
    for (const [k, d] of saved) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
  }
});

test('public/world.js: slash command ignores post-abort resolution and stream cancels on abort', async () => {
  const { doc, win, get } = createDomHarness();
  const savedGlobals = ['document', 'window', 'fetch', 'cancelAnimationFrame', 'requestAnimationFrame']
    .map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  let resolveCommand;
  let streamCancelled = false;
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.requestAnimationFrame = () => 1;
  globalThis.fetch = async (url, init = {}) => {
    if (url === '/api/enter') {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"type":"state","phase":"ready"}\n'));
        },
        cancel() {
          streamCancelled = true;
        },
      });
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'application/x-ndjson',
          'X-World-Session': 'sess-123',
        },
      });
    }
    if (url === '/api/action') {
      const payload = JSON.parse(init.body);
      if (payload.kind === 'command') {
        return new Promise((resolve) => {
          resolveCommand = resolve;
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error('unexpected fetch ' + url);
  };

  let enterWorld;
  try {
    ({ enterWorld } = await importWithPublicStubs(WORLD_FIXTURE_URL));
    let returned = false;
    const enterPromise = enterWorld({
      character: { id: '1', name: 'Pilot', galaxyId: 1 },
      galaxy: { id: 1, name: 'Test' },
      preview: false,
      username: 'Pilot',
      target: { host: '127.0.0.1', port: 49153 },
      onReturn() { returned = true; },
    });
    // Observe startup errors immediately so fixture cleanup runs before the next test.
    await Promise.race([enterPromise, new Promise((r) => setTimeout(r, 20))]);
    assert.equal(get('phase').textContent, 'In world');

    // Submit a slash command, then abort the world session before /api/action resolves.
    get('speech').value = '/wave';
    const sendPromise = new Promise((r) => {
      get('talk').dispatchEvent('submit', { preventDefault() {} });
      setTimeout(r, 5);
    });
    await sendPromise;
    assert.ok(resolveCommand, 'command action should be in flight');

    // Trigger pagehide abort.
    win.dispatchEvent('pagehide');
    await Promise.race([enterPromise, new Promise((r) => setTimeout(r, 150))]);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(streamCancelled, true, 'open NDJSON stream must be cancelled on abort');
    assert.equal(get('chat-log').children.length, 0);

    // Resolve the stale command POST after abort — chat-log must remain empty!
    resolveCommand(new Response(JSON.stringify({ sequence: 42 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(get('chat-log').children.length, 0, 'late slash command must not write into cleared chat log');
    assert.equal(returned, false);
  } finally {
    for (const [k, desc] of savedGlobals) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  }
});

test('public/viewport.js: guards zero/NaN canvas resize, malformed radar items, DPR, and post-abort entry points', () => {
  const src = READ('public/viewport.js');
  assert.match(src, /if\(!Array\.isArray\(item\?\.position\)\|\|!Number\.isFinite\(item\.position\[0\]\)\|\|!Number\.isFinite\(item\.position\[2\]\)\)continue;/);
  assert.match(src, /Number\.isFinite\(devicePixelRatio\)&&devicePixelRatio>0\?Math\.min\(devicePixelRatio,1\.6\):1/);
  assert.match(src, /if\(paused\|\|signal\.aborted\)return;/);
  assert.match(src, /const valid=Number\.isFinite\(w\)&&Number\.isFinite\(h\)&&w>0&&h>0;/);
  assert.match(src, /receive\(event\)\s*\{\s*if\(signal\.aborted\)return;\s*if\(!event \|\| typeof event!=='object'\)return;/);
  assert.match(src, /previewOutfit\(key\)\s*\{\s*if \(signal\.aborted\) return;/);
  assert.match(src, /phase\(value\)\s*\{\s*if\(signal\.aborted\)return;/);
  assert.match(src, /environment\(\)\s*\{\s*if\(!signal\.aborted\)void landscape\?\.refreshSky\(\);/);
});

test('lib/scene.js: handles building without rotation and missing actor during tick', () => {
  const emitted = [];
  const actor = { id: '100', parent: '10', position: [1, 0, 1], rotation: [0, 0, 0, 1], template: 'object/creature/player/shared_human.iff' };
  const cell = { id: '10', parent: '20', index: 1, template: 'object/cell/shared_cell.iff' };
  const building = { id: '20', parent: '0', position: [50, 0, 50], template: 'bldg.iff' }; // intentionally missing rotation
  const map = new Map([
    ['100', actor],
    ['10', cell],
    ['20', building],
  ]);
  const entities = {
    get: (id) => map.get(id),
    values: () => map.values(),
    children: () => [],
    apply: () => true,
  };
  const room = { index: 1, name: 'room1', links: [], triangles: [[0, 0, 0, 10, 0, 0, 0, 0, 10]] };
  const assets = {
    building: () => [undefined, room],
    template: (t) => t,
    object: () => null,
    archiveReady: true,
    strings: new Map(),
  };
  const peer = { stamp: 1, send() {} };
  const scene = new Scene(assets, actor, (e) => emitted.push(e), peer, { scene: 'test', position: [1, 0, 1], yaw: 0 }, () => 1, entities);

  // Must not throw TypeError in #coords() when building.rotation is absent.
  scene.start();
  assert.deepEqual(emitted[0].world, [1, 0, 1]);

  // Moving and then removing actor before tick() must not throw.
  scene.move({ forward: 1, right: 0, yaw: 0, run: false }, 100);
  map.delete('100');
  assert.doesNotThrow(() => scene.tick(250));
});

test('an error about the server stays while the page looks at the server choice again', async () => {
  const { doc, win, get } = createDomHarness();
  const saved = ['document', 'window', 'location', 'history', 'fetch', 'setInterval'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  let look, back, answer = [{ error: 'nameNotFound' }, 400], blocked = null;
  doc.addEventListener = (type, f) => { if (type === 'visibilitychange') back = f; };
  globalThis.document = doc;
  globalThis.window = win;
  win.location = globalThis.location = { hash: '', pathname: '/', assign() {} };
  globalThis.history = { replaceState() {} };
  globalThis.setInterval = (f) => { look = f; return 1; };
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const first = { ip: '203.0.113.5', port: 44453 };
  globalThis.fetch = async (url, init = {}) => {
    if (url === '/api/target') return reply({ host: '', port: '', native: '/native/' });
    if (url === '/api/game-files') return reply({ ready: true, folder: '/Games/SWG', count: 10, archives: 2, edition: 'historical' });
    if (url === '/api/allow-server') return reply(...answer);
    if (url === '/api/select-server') return init.method === 'POST' ? reply(...answer) : reply({ selected: first, blocked });
    return reply({ error: 'internal' }, 500);
  };
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const note = get('server-selected-note');
  const stays = async (words) => {
    assert.match(note.textContent, words);
    await look();
    assert.match(note.textContent, words, 'the look every three seconds');
    back();
    await settle();
    assert.match(note.textContent, words, 'back from another tab');
    assert.equal(note.hidden, false);
  };
  try {
    await importWithPublicStubs(CLIENT_FIXTURE_URL + '-message-stays');
    await settle();
    assert.equal(note.textContent, 'Selected: 203.0.113.5:44453');
    get('login-host').value = 'no-such-name.example.org';
    get('login-port').value = '44453';
    get('select-server').onclick();
    await settle();
    await stays(/name was not found/);
    get('login-host').value = '';
    get('select-server').onclick();
    await settle();
    await stays(/^Enter an IPv4 address/);
    // The looks go on: a blocked address is still told, and a refusal to allow it stays as well.
    blocked = { ip: '203.0.113.9' };
    await look();
    assert.match(get('blocked-server-text').textContent, /203\.0\.113\.9/);
    answer = [{ error: 'busy' }, 409];
    get('allow-blocked-server').onclick();
    await settle();
    await stays(/^Another check is in progress/);
    // A server that is accepted takes the message away.
    blocked = null;
    answer = [{ selected: first }];
    get('login-host').value = '203.0.113.5';
    get('select-server').onclick();
    await settle();
    assert.equal(note.textContent, 'Selected: 203.0.113.5:44453');
  } finally {
    win.dispatchEvent('pagehide');
    for (const [k, desc] of saved) desc ? Object.defineProperty(globalThis, k, desc) : delete globalThis[k];
  }
});
