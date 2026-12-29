// Integrated E2E pipeline & hardening suite for public/native/*.mjs.
// Note: this repository ships 10 modules under public/native/*.mjs (no separate
// adapter.mjs or viewport.mjs). The archive adapter lives in boot.mjs
// (bindArchives / hasArchiveExports), and the native viewport contract lives in
// boot.mjs (displayOptions / screenSnapshot) + native.css + index.html.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';

import * as audioZones from '../public/native/audio-zones.mjs';
import * as bootMod from '../public/native/boot.mjs';
import * as frustumCull from '../public/native/frustum-hiz-cull.mjs';
import * as hapticsMod from '../public/native/haptics.mjs';
import * as rgSlots from '../public/native/render-graph-slots.mjs';
import * as rgV3 from '../public/native/render-graph-v3.mjs';
import * as rgV4 from '../public/native/render-graph-v4.mjs';
import * as screenshotsMod from '../public/native/screenshots.mjs';
import * as stockMod from '../public/native/stock.mjs';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

const { boot, attachUserProfile, bindArchives, screenSnapshot } = bootMod;
const SCREENSHOTS_URL = new URL('../public/native/screenshots.mjs', import.meta.url).href;
const NATIVE_CSS = readFileSync(new URL('../public/native/native.css', import.meta.url), 'utf8');
const NATIVE_HTML = readFileSync(new URL('../public/native/index.html', import.meta.url), 'utf8');
const STOCK_SRC = readFileSync(new URL('../public/native/stock.mjs', import.meta.url), 'utf8');

let clientSeq = 0;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toLatin1Bytes(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function fromLatin1Bytes(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function makeConfig(overrides = {}) {
  const edition = overrides.edition ?? 'historical';
  const source = edition === 'source';
  return {
    ready: true,
    bootId: (source ? 'b' : 'a').repeat(32),
    edition,
    memory64: source,
    entry: `f5-590-client-${++clientSeq}.mjs`,
    present: source ? 'draw' : 'canvas',
    cfgs: source ? ['client.cfg', 'custom.cfg', 'options.cfg'] : ['client.cfg', 'historical.cfg'],
    args: source ? ['--'] : ['--', '@historical.cfg'],
    profileNamespace: `swg-v1-${edition}-${source ? '22222222bbbb' : '11111111aaaa'}`,
    udp: 'wss://relay.example.test/udp',
    archives: false,
    ...overrides,
  };
}

function makeWebGl2Shim(tracker) {
  let width = 1024;
  let height = 768;
  let lost = false;
  const ctx = {
    get drawingBufferWidth() { return width; },
    get drawingBufferHeight() { return height; },
    get isLost() { return lost; },
    viewport(_x, _y, w, h) {
      if (Number.isFinite(w) && Number.isFinite(h) && w >= 0 && h >= 0) {
        width = Math.floor(w);
        height = Math.floor(h);
      }
      tracker.viewports.push([width, height]);
    },
    loseContext() {
      if (!lost) {
        lost = true;
        tracker.activeContexts = Math.max(0, tracker.activeContexts - 1);
      }
    },
    isContextLost() { return lost; },
  };
  tracker.activeContexts += 1;
  tracker.createdContexts += 1;
  return ctx;
}

function makeWebAudioShim(tracker) {
  let closed = false;
  const makeNode = kind => {
    const node = {
      kind,
      connected: [],
      gain: { value: 1 },
      frequency: { value: 20000 },
      buffer: null,
      connect(dest) {
        node.connected.push(dest);
        return dest;
      },
      disconnect() {
        node.connected.length = 0;
      },
    };
    tracker.nodes.push(node);
    return node;
  };
  const ctx = {
    state: 'running',
    destination: { kind: 'destination' },
    createGain: () => makeNode('gain'),
    createConvolver: () => makeNode('convolver'),
    createBiquadFilter: () => makeNode('biquad'),
    async close() {
      if (!closed) {
        closed = true;
        ctx.state = 'closed';
        tracker.closedAudioContexts += 1;
        for (const n of tracker.nodes) n.disconnect();
      }
    },
  };
  tracker.createdAudioContexts += 1;
  return ctx;
}

function makeSyntheticDom({ hash = '', modalChoice = 'installed', modalThrow = null } = {}) {
  const els = new Map();
  const glTracker = { createdContexts: 0, activeContexts: 0, viewports: [] };
  const makeEl = id => {
    const elListeners = new Map();
    const el = {
      id,
      textContent: '',
      hidden: false,
      disabled: false,
      returnValue: '',
      onclick: null,
      clientWidth: 1024,
      clientHeight: 768,
      width: 1024,
      height: 768,
      style: {},
      classList: {
        toggled: new Map(),
        toggle(name, flag) { this.toggled.set(name, Boolean(flag)); },
      },
      focus() { el.focused = true; },
      addEventListener(type, fn) {
        if (!elListeners.has(type)) elListeners.set(type, new Set());
        elListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { elListeners.get(type)?.delete(fn); },
      listenerCount(type) { return elListeners.get(type)?.size ?? 0; },
      getContext(type) {
        if (type === 'webgl2') return makeWebGl2Shim(glTracker);
        return null;
      },
      showModal() {
        if (modalThrow) throw modalThrow;
        this.close(modalChoice);
      },
      close(value) {
        this.returnValue = value ?? '';
        const list = [...(elListeners.get('close') ?? [])];
        elListeners.delete('close');
        for (const fn of list) fn();
      },
    };
    return el;
  };
  for (const id of [
    'stage', 'status', 'canvas', 'draw', 'graphics',
  ]) {
    els.set(id, makeEl(id));
  }
  const doc = {
    title: 'SWG native client',
    location: { hash },
    downloads: [],
    getElementById: id => els.get(id) ?? null,
    createElement: () => ({
      href: '', download: '', rel: '', hidden: false, style: {},
      click() { doc.downloads.push({ href: this.href, download: this.download, rel: this.rel }); },
    }),
  };
  return { doc, els, glTracker };
}

function installRuntimeEnv(t, { pads = [] } = {}) {
  const listeners = new Map();
  const rejections = [];
  const onRejection = reason => rejections.push(reason);
  process.on('unhandledRejection', onRejection);
  t.after(() => process.removeListener('unhandledRejection', onRejection));

  const saved = {
    crossOriginIsolated: Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated'),
    addEventListener: Object.getOwnPropertyDescriptor(globalThis, 'addEventListener'),
    removeEventListener: Object.getOwnPropertyDescriptor(globalThis, 'removeEventListener'),
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    telemetry: Object.getOwnPropertyDescriptor(globalThis, '__swgBootTelemetry'),
    snapshot: Object.getOwnPropertyDescriptor(globalThis, '__swgScreenSnapshot'),
  };

  t.after(() => {
    for (const [key, desc] of Object.entries(saved)) {
      const prop = key === 'telemetry' ? '__swgBootTelemetry' : key === 'snapshot' ? '__swgScreenSnapshot' : key;
      if (desc) Object.defineProperty(globalThis, prop, desc);
      else delete globalThis[prop];
    }
  });

  Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'addEventListener', {
    value(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'removeEventListener', {
    value(type, fn) { listeners.get(type)?.delete(fn); },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'navigator', {
    value: { getGamepads: () => pads },
    configurable: true,
    writable: true,
  });
  delete globalThis.__swgBootTelemetry;
  delete globalThis.__swgScreenSnapshot;

  return {
    listeners,
    rejections,
    listenerCount: type => listeners.get(type)?.size ?? 0,
    emit: (type, ev = {}) => {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
    },
  };
}

function registerClientHook(t, entry, source, { withScreenshots = true } = {}) {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '/native/' + entry) {
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
      }
      if (withScreenshots && specifier === '/native/native-screenshots.mjs') {
        return { shortCircuit: true, url: SCREENSHOTS_URL };
      }
      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
}

function makeClientSource(stateKey) {
  return `
    export default async function SwgClient(options) {
      const state = globalThis[${JSON.stringify(stateKey)}];
      const id = ++state.seq;
      const files = new Map();
      const symlinks = new Map();
      const registered = [];
      let sealed = 0;
      const useBigInt = state.memory64 === true;
      const basePtr = useBigInt ? 64n : 64;
      const heap = new Uint8Array(4096);
      const userFs = {
        onFileWritten: null,
        async attach(arg) {
          state.attachArgs.push({ id, ...arg });
          state.events.push(['userfs.attach', id, arg.namespace]);
          state.userFsList.push(userFs);
          if (state.onAttach) await state.onAttach(id, arg);
          if (arg.mapRestoredFile) {
            const dirtyCfg = '[UnknownGroup]\\nprivateSetting=1\\n[ClientGraphics]\\nkeep=1\\n';
            const raw = new Uint8Array(dirtyCfg.length);
            for (let i = 0; i < dirtyCfg.length; i++) raw[i] = dirtyCfg.charCodeAt(i);
            state.restoredResults.push(arg.mapRestoredFile('options.cfg', raw));
          }
        },
        flush() {
          state.events.push(['userfs.flush', id]);
        },
      };
      const mod = {
        id,
        options,
        memory64: useBigInt,
        HEAPU8: heap,
        IDBFS: { kind: 'idbfs' },
        SWGUSERFS: userFs,
        swgScreen: { active: true, displayMs: 8.4, id: 1, shown: 12, failed: 0, width: 1024, height: 768 },
        FS: {
          mkdir(p) { state.events.push(['mkdir', id, p]); },
          mount(_fs, _opts, p) { state.events.push(['mount', id, p]); },
          symlink(target, link) { symlinks.set(link, target); state.events.push(['symlink', id, target, link]); },
          writeFile(p, data) { files.set(p, data.slice()); },
          readFile(p) {
            if (!files.has(p)) throw new Error('ENOENT: ' + p);
            return files.get(p);
          },
          chdir(p) { state.events.push(['chdir', id, p]); },
          syncfs(populate, cb) {
            state.events.push(['syncfs', id, populate]);
            cb?.(null);
          },
        },
        _malloc(bytes) {
          return useBigInt ? basePtr : Number(basePtr);
        },
        _free(_ptr) {},
        _swg_archive_count() { return sealed; },
        _swg_archive_add(namePtr, idPtr, bytes) {
          const dec = new TextDecoder();
          const nStart = Number(namePtr);
          const iStart = Number(idPtr);
          let nEnd = nStart;
          while (heap[nEnd] !== 0 && nEnd < heap.length) nEnd++;
          let iEnd = iStart;
          while (heap[iEnd] !== 0 && iEnd < heap.length) iEnd++;
          registered.push({ name: dec.decode(heap.subarray(nStart, nEnd)), id: dec.decode(heap.subarray(iStart, iEnd)), bytes });
          return 1;
        },
        _swg_archive_seal() {
          sealed = registered.length;
          if (state.onSeal) state.onSeal(registered);
          return sealed;
        },
        callMain(args) {
          state.callMains.push({ id, args });
          state.events.push(['callMain', id, args]);
          if (state.callMainResult) return state.callMainResult(id);
        },
      };
      state.modules.push(mod);
      if (state.onInit) await state.onInit(id, mod);
      return mod;
    }
  `;
}

function makeSampleFootstepMap() {
  return {
    match_priority: ['metal', 'sand', 'stone'],
    fallback_surface: 'stone',
    interior_iff_surface_aliases: { grated_floor: 'metal' },
    prefix_lookup: { dirt_sand: 'sand' },
    surface_classes: {
      stone: {
        acoustic_class: 'stone',
        swg_sample_token: 'step_stone',
        steam_audio_material: 'concrete',
        swg_sample_wav_count: 4,
        texture_prefixes: ['stone_'],
        token_patterns: ['cobble'],
        exclude_substrings: [],
        acoustic_material: { pitch_jitter: 0.06, impact_gain: 0.9, lowpass_hz: 14000 },
      },
      sand: {
        acoustic_class: 'sand',
        swg_sample_token: 'step_sand',
        steam_audio_material: 'gravel',
        swg_sample_wav_count: 3,
        texture_prefixes: ['sand_'],
        token_patterns: ['dune'],
        exclude_substrings: ['metal'],
        acoustic_material: { pitch_jitter: 0.08, impact_gain: 0.72, lowpass_hz: 6500 },
      },
      metal: {
        acoustic_class: 'metal',
        swg_sample_token: 'step_metal',
        steam_audio_material: 'metal',
        swg_sample_wav_count: 5,
        texture_prefixes: ['metal_', 'grate_'],
        token_patterns: ['steel'],
        exclude_substrings: [],
        acoustic_material: { pitch_jitter: 0.05, impact_gain: 1.12, lowpass_hz: 18000 },
      },
    },
  };
}

test('F5-590 E2E: Stock -> source (player files + mem64) -> RG v4 validate -> Audio-zones -> Viewport resize/teardown -> Stock title reset', async t => {
  const padResets = [];
  const pad = {
    index: 0,
    connected: true,
    vibrationActuator: {
      effects: ['dual-rumble'],
      playEffect: () => Promise.resolve('complete'),
      reset: () => { padResets.push(1); return Promise.resolve('complete'); },
    },
  };
  const env = installRuntimeEnv(t, { pads: [pad] });
  t.mock.method(console, 'warn', () => {});

  const stateKey = '__f5_590_state_e2e';
  const state = {
    seq: 0,
    memory64: false,
    events: [],
    attachArgs: [],
    userFsList: [],
    restoredResults: [],
    callMains: [],
    modules: [],
    sealedNames: [],
    onSeal: rows => { state.sealedNames.push(rows.map(r => r.name)); },
  };
  globalThis[stateKey] = state;
  t.after(() => { delete globalThis[stateKey]; });

  const stockCfg = makeConfig({ edition: 'historical', archives: true });
  const sourceCfg = makeConfig({
    edition: 'source',
    entry: stockCfg.entry,
    cfgs: ['client.cfg', 'custom.cfg', 'server-a.cfg', 'zone.inc'],
    memory64: true,
    present: 'draw',
    archives: true,
  });
  registerClientHook(t, stockCfg.entry, makeClientSource(stateKey));

  // 1. Boot Historical (stock)
  const stockDom = makeSyntheticDom();
  const stockManifest = {
    version: 1,
    edition: 'historical',
    files: [{ name: 'patch_00.tre', id: '1'.repeat(32), bytes: 1024, priority: 0 }],
  };
  let activeCfg = stockCfg;
  let activeManifest = stockManifest;
  const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(activeCfg);
    if (url === '/native/archive/manifest') {
      const headers = { 'content-type': 'application/json' };
      return new Response(JSON.stringify(activeManifest), { status: 200, headers });
    }
    if (url.startsWith('/native/cfg/')) {
      return new Response('[ClientGraphics]\nkeep=1\n', { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    throw new Error('Unexpected fetch: ' + url);
  });

  const stockModInst = await boot(stockDom.doc);
  assert.equal(stockModInst.options.canvas, stockDom.els.get('canvas'));
  assert.equal(stockModInst.options.mainScriptUrlOrBlob, '/native/' + stockCfg.entry);
  assert.equal(globalThis.__swgBootTelemetry.edition, 'historical');
  assert.equal(globalThis.__swgBootTelemetry.memory64, false);
  assert.equal(globalThis.__swgBootTelemetry.archiveCount, 1);
  assert.equal(globalThis.__swgScreenSnapshot(), null);
  assert.equal(env.listenerCount('pagehide'), 1);
  assert.equal(stockDom.els.get('graphics').listenerCount('close'), 0);
  // The historical profile skips unknown settings sections during restore.
  assert.equal(state.restoredResults.length, 1);
  assert.equal(fromLatin1Bytes(state.restoredResults[0]), '[ClientGraphics]\nkeep=1\n');
  // Preserve Latin-1 high bytes when config is clean
  const cleanHighBytes = toLatin1Bytes('[ClientGraphics]\nlabel=\x80\x9f\n');
  assert.equal(stockMod.mapStockRestore('user.cfg', cleanHighBytes), cleanHighBytes);

  // Stock screenshot wrapper is attached
  const stockUserFs = state.userFsList[0];
  assert.equal(typeof stockUserFs.onFileWritten, 'function');

  // 2. Mount player settings, the retail lighting file and separate game assets with Memory64.
  state.memory64 = true;
  activeCfg = sourceCfg;
  activeManifest = {
    version: 1,
    edition: 'source',
    files: [{ name: 'swgsource_3.0.tre', id: '2'.repeat(32), bytes: 2048, priority: 0 }],
    playerFiles: [
      { name: 'defaultLights.iff', id: '3'.repeat(32), bytes: 24 },
      { name: 'texture/any.dds', id: '4'.repeat(32), bytes: 128 },
      { name: 'appearance/mesh/vehicle.msh', id: '5'.repeat(32), bytes: 4096 },
      { name: 'sound/market.wav', id: '6'.repeat(32), bytes: 48000 },
      { name: 'string/en/market.stf', id: '7'.repeat(32), bytes: 100 },
      { name: 'ui/buttons.inc', id: '8'.repeat(32), bytes: 200 },
      { name: 'datatables/items.iff', id: '9'.repeat(32), bytes: 1200 },
    ],
  };

  const sourceModInst = await boot(stockDom.doc);
  assert.equal(sourceModInst.options.canvas, stockDom.els.get('draw'));
  assert.equal(globalThis.__swgBootTelemetry.edition, 'source');
  assert.equal(globalThis.__swgBootTelemetry.memory64, true);
  assert.equal(globalThis.__swgBootTelemetry.archiveCount, 8);
  assert.equal(globalThis.__swgBootTelemetry.cfgCount, 4);
  assert.equal(state.attachArgs[1].namespace, sourceCfg.profileNamespace);
  assert.equal(state.attachArgs[1].ignoreRootConfigs, true);
  assert.deepEqual(Object.keys(state.attachArgs[1].inputs), sourceCfg.cfgs);
  assert.equal(env.listenerCount('pagehide'), 1, 'source reboot must replace stock pagehide listener');
  assert.equal(stockUserFs.onFileWritten, null, 'stock screenshot wrapper must be detached on source reboot');
  assert.deepEqual(state.callMains[1].args, ['--']);
  assert.deepEqual(state.sealedNames[1], [
    'swgsource_3.0.tre',
    ...activeManifest.playerFiles.map(row => row.name),
  ]);
  // 3. Observe the new client's own screen after the profile switch.
  const sourceSnap = globalThis.__swgScreenSnapshot();
  assert.ok(Object.isFrozen(sourceSnap));
  assert.equal(sourceSnap.width, 1024);
  assert.equal(sourceSnap.height, 768);

  // 4. Render-graph v4 validate + cross-module alignment with frustum-hiz-cull & v3/slots
  const v4Check = rgV4.validateGraphV4();
  assert.equal(v4Check.ok, true);
  assert.deepEqual(v4Check.errors, []);
  assert.deepEqual(v4Check.warnings, []);
  assert.equal(v4Check.stats.passCount, 23);
  assert.equal(v4Check.stats.activeUboBlocks, 36);
  assert.ok(rgV4.RENDER_GRAPH_V4_PASS_BY_ID.P08_Character_Hero_PBR);
  assert.ok(rgV4.RENDER_GRAPH_V4_PASS_BY_ID.P10_Foliage_Impostors_Grass);
  assert.ok(rgV4.RENDER_GRAPH_V4_PASS_BY_ID.P11_Opacity_Alpha);
  assert.equal(rgV3.validateGraphV3().ok, true);
  assert.equal(typeof rgSlots.validatePassBindings, 'function');
  const blendMap = {
    opaque: frustumCull.BLEND_MODE.OPAQUE,
    cutout: frustumCull.BLEND_MODE.ALPHA_CUTOUT,
    translucent: frustumCull.BLEND_MODE.ALPHA_BLEND,
    additive: frustumCull.BLEND_MODE.ADDITIVE,
  };
  for (const preset of ['1080p', '1440p', '4k']) {
    const budget = rgV4.getVramBudgetV4(preset);
    assert.ok(budget && Number.isFinite(budget.totalFullV4Bytes) && budget.totalFullV4Bytes > 0);
  }

  // 5. Audio-zones update under synthetic WebAudio shim + deterministic PRNG
  const audioTracker = { createdAudioContexts: 0, closedAudioContexts: 0, nodes: [] };
  const audioCtx = makeWebAudioShim(audioTracker);
  const dryGainNode = audioCtx.createGain();
  const wetGainNode = audioCtx.createGain();
  const filterNode = audioCtx.createBiquadFilter();
  const convolverNode = audioCtx.createConvolver();
  dryGainNode.connect(audioCtx.destination);
  convolverNode.connect(filterNode).connect(wetGainNode).connect(audioCtx.destination);

  const underwater = audioZones.mapEfxToWebAudio({ reflectionsGain: 3.1, lateReverbGain: 7.08, gainHF: 0.12, decayTime: 4.5 });
  assert.ok(underwater.wetGain <= 1.0 && underwater.earlyGain <= 1.0 && underwater.dryGain <= 1.0);
  assert.equal(underwater.clippedLate, true);
  wetGainNode.gain.value = underwater.wetGain;
  dryGainNode.gain.value = underwater.dryGain;
  filterNode.frequency.value = underwater.lowpassHz;
  assert.ok(Number.isFinite(filterNode.frequency.value) && filterNode.frequency.value >= 800);

  const rng = mulberry32(0x590c0de);
  const footsteps = audioZones.createFootstepResolver(makeSampleFootstepMap());
  assert.equal(footsteps.resolveTexture('textures/dirt_sand_cracked.dds').surface, 'sand');
  assert.equal(footsteps.resolveInteriorAlias('grated_floor').surface, 'metal');
  for (let i = 0; i < 40; i++) {
    const s = footsteps.sampleFootstep('metal', rng, 1.0);
    assert.ok(s.volume >= 0 && s.volume <= 1.0);
    assert.equal(s.clipped, false);
  }

  // 6. Viewport contract + resize across 1024x768 -> 1920x1080 -> 3840x2160 -> 0x0 + teardown
  assert.match(NATIVE_CSS, /overflow:\s*clip;/);
  assert.match(NATIVE_CSS, /height:\s*100vh;/);
  assert.match(NATIVE_HTML, /id="draw"[^>]*hidden/);
  const gl = stockDom.els.get('canvas').getContext('webgl2');
  for (const [w, h] of [[1024, 768], [1920, 1080], [3840, 2160], [0, 0]]) {
    gl.viewport(0, 0, w, h);
    sourceModInst.swgScreen.width = w;
    sourceModInst.swgScreen.height = h;
    const snap = screenSnapshot(sourceModInst);
    assert.equal(snap.width, w);
    assert.equal(snap.height, h);
    if (w > 0 && h > 0) {
      const hiz = new frustumCull.HiZPyramid(Math.min(w, 64), Math.min(h, 64));
      assert.ok(hiz.mips.length >= 1);
    }
  }
  assert.equal(sourceModInst.SWGHAPTICS.rumble({ weakMagnitude: 0.4, strongMagnitude: 0.8, durationMs: 2000 }).ok, true);
  sourceModInst.options.onExit(0);
  await audioCtx.close();
  gl.loseContext();
  assert.equal(padResets.length, 1);
  assert.equal(audioTracker.createdAudioContexts, audioTracker.closedAudioContexts);
  assert.equal(stockDom.glTracker.activeContexts, 0);

  // 7. Switch back to Stock
  state.memory64 = false;
  activeCfg = stockCfg;
  activeManifest = stockManifest;
  await boot(stockDom.doc);
  assert.equal(stockDom.doc.title, 'SWG native client');
  assert.equal(globalThis.__swgScreenSnapshot(), null);
  assert.equal(globalThis.__swgBootTelemetry.edition, 'historical');
  assert.equal(env.listenerCount('pagehide'), 1);

  fetchMock.mock.restore();
  assert.equal(env.rejections.length, 0);
});

test('F5-590 REGRESSION-1: concurrent double-init supersedes older boot cleanly without clobbering telemetry, pagehide, profileDetach, status, or callMain', async t => {
  const env = installRuntimeEnv(t);
  t.mock.method(console, 'warn', () => {});

  const stateKey = '__f5_590_state_race';
  let releaseAttach;
  const attachGate = new Promise(r => { releaseAttach = r; });
  const state = {
    seq: 0,
    memory64: false,
    events: [],
    attachArgs: [],
    userFsList: [],
    restoredResults: [],
    callMains: [],
    modules: [],
    async onAttach(id) {
      if (id === 1) await attachGate;
    },
  };
  globalThis[stateKey] = state;
  t.after(() => { delete globalThis[stateKey]; });

  const cfg1 = makeConfig({ edition: 'source', memory64: true, present: 'draw', archives: false });
  const cfg2 = makeConfig({ edition: 'historical', entry: cfg1.entry, archives: false });
  registerClientHook(t, cfg1.entry, makeClientSource(stateKey));

  const dom = makeSyntheticDom();
  let call = 0;
  let active = cfg1;
  const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') {
      call++;
      return Response.json(call <= 2 ? cfg1 : active);
    }
    if (url.startsWith('/native/cfg/')) {
      return new Response('[Client]\n', { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    throw new Error('Unexpected fetch: ' + url);
  });

  // Start boot #1 (source), wait until it enters attachUserProfile
  const p1 = boot(dom.doc);
  for (let i = 0; state.attachArgs.length < 1; ++i) {
    assert.ok(i < 10000, 'the first boot must reach its pause point');
    await new Promise(r => setImmediate(r));
  }

  // Start boot #2 (Stock) while boot #1 is paused inside attachUserProfile
  active = cfg2;
  const m2 = await boot(dom.doc);
  const telAfter2 = { ...globalThis.__swgBootTelemetry };
  const statusAfter2 = dom.els.get('status').textContent;
  const userFs2 = state.userFsList[1];
  assert.equal(typeof userFs2.onFileWritten, 'function');

  // Release boot #1; it MUST resolve cleanly to null as superseded and leave boot #2 completely intact
  releaseAttach();
  assert.equal(await p1, null);
  assert.equal(state.userFsList[0].onFileWritten, null, 'superseded boot #1 must detach its screenshot hook');
  assert.equal(typeof userFs2.onFileWritten, 'function', 'superseded boot #1 must not detach boot #2 hook');
  assert.equal(state.callMains.length, 1, 'only boot #2 may call callMain');
  assert.equal(state.callMains[0].id, m2.id);
  assert.deepEqual(globalThis.__swgBootTelemetry, telAfter2);
  assert.equal(dom.els.get('status').textContent, statusAfter2);
  assert.equal(env.listenerCount('pagehide'), 1);

  fetchMock.mock.restore();
  assert.equal(env.rejections.length, 0);
});

test('F5-590 REGRESSION-2: abort mid-boot cancels in-flight fetch signal and preserves custom doc.title', async t => {
  const env = installRuntimeEnv(t);
  t.mock.method(console, 'warn', () => {});

  const stateKey = '__f5_590_state_abort';
  const state = {
    seq: 0, memory64: false, events: [], attachArgs: [], userFsList: [],
    restoredResults: [], callMains: [], modules: [],
  };
  globalThis[stateKey] = state;
  t.after(() => { delete globalThis[stateKey]; });

  const cfg = makeConfig({ edition: 'historical', archives: true });
  registerClientHook(t, cfg.entry, makeClientSource(stateKey));

  // 1. Supersede while boot #1 fetch is hanging -> boot #1 AbortSignal must abort immediately
  let firstSignal = null;
  let releaseFetch;
  const fetchGate = new Promise(r => { releaseFetch = r; });
  let firstReq = true;
  const dom = makeSyntheticDom();
  dom.doc.title = 'Custom SWG Window';

  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === '/native/config.json' && firstReq) {
      firstReq = false;
      firstSignal = init?.signal ?? null;
      await fetchGate;
      return Response.json(cfg);
    }
    if (url === '/native/config.json') return Response.json(cfg);
    if (url === '/native/archive/manifest') {
      return Response.json({
        version: 1,
        edition: 'historical',
        files: [{ name: 'patch_00.tre', id: '1'.repeat(32), bytes: 1024, priority: 0 }],
      });
    }
    if (url.startsWith('/native/cfg/')) {
      return new Response('[Client]\n', { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    throw new Error('Unexpected fetch: ' + url);
  });

  const p1 = boot(dom.doc);
  for (let i = 0; !firstSignal; ++i) {
    assert.ok(i < 10000, 'the first boot must reach its pause point');
    await new Promise(r => setImmediate(r));
  }
  await boot(dom.doc);
  assert.equal(firstSignal.aborted, true, 'superseding boot must abort prior in-flight fetch signal');
  releaseFetch();
  assert.equal(await p1, null);
  assert.equal(dom.doc.title, 'Custom SWG Window', 'custom caller doc.title must never be overwritten');

  fetchMock.mock.restore();
  assert.equal(env.rejections.length, 0);
});

test('F5-590 REGRESSION-3: retired module late onAbort/onExit saves profile & stops haptics without clobbering active boot status', async t => {
  const env = installRuntimeEnv(t);
  t.mock.method(console, 'warn', () => {});

  const stateKey = '__f5_590_state_retired';
  const state = {
    seq: 0, memory64: false, events: [], attachArgs: [], userFsList: [],
    restoredResults: [], callMains: [], modules: [],
  };
  globalThis[stateKey] = state;
  t.after(() => { delete globalThis[stateKey]; });

  const cfg = makeConfig({ edition: 'historical', archives: false });
  registerClientHook(t, cfg.entry, makeClientSource(stateKey));
  const dom = makeSyntheticDom();

  const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(cfg);
    if (url.startsWith('/native/cfg/')) {
      return new Response('[Client]\n', { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    throw new Error('Unexpected fetch: ' + url);
  });

  const m1 = await boot(dom.doc);
  const m2 = await boot(dom.doc);
  assert.notEqual(m1.id, m2.id);
  const statusEl = dom.els.get('status');
  const activeStatus = statusEl.textContent;
  assert.equal(statusEl.hidden, true);

  const flushBefore = state.events.filter(e => e[0] === 'userfs.flush' && e[1] === m1.id).length;
  m1.options.onAbort('late-crash');
  m1.options.onExit(1);
  assert.equal(state.events.filter(e => e[0] === 'userfs.flush' && e[1] === m1.id).length, flushBefore + 2);
  assert.equal(statusEl.textContent, activeStatus, 'retired module must not overwrite active status text');
  assert.equal(statusEl.hidden, true, 'retired module must not unhide status over active canvas');

  fetchMock.mock.restore();
  assert.equal(env.rejections.length, 0);
});

test('R2-NET-06: a crash ends the pthreads (closing the relay sockets) once; a clean exit does not', async t => {
  const env = installRuntimeEnv(t);
  t.mock.method(console, 'warn', () => {});
  const stateKey = '__r2_net_06_state';
  const state = {
    seq: 0, memory64: false, events: [], attachArgs: [], userFsList: [],
    restoredResults: [], callMains: [], modules: [],
  };
  globalThis[stateKey] = state;
  t.after(() => { delete globalThis[stateKey]; });
  const cfg = makeConfig({ edition: 'historical', archives: false });
  registerClientHook(t, cfg.entry, makeClientSource(stateKey));
  const dom = makeSyntheticDom();
  const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(cfg);
    if (url.startsWith('/native/cfg/')) return new Response('[Client]\n', { status: 200 });
    throw new Error('Unexpected fetch: ' + url);
  });
  const clean = await boot(dom.doc);
  const crashed = await boot(dom.doc);
  const ended = [];
  clean.PThread = { terminateAllThreads: () => ended.push('clean') };
  crashed.PThread = { terminateAllThreads: () => ended.push('crashed') };
  clean.options.onExit(0);
  assert.deepEqual(ended, []);
  crashed.options.onAbort('RuntimeError: unreachable');
  crashed.options.onAbort('again');
  assert.deepEqual(ended, ['crashed']);
  // A runtime without PThread (or one that throws) still shows the error and saves.
  const bare = await boot(dom.doc);
  bare.PThread = { terminateAllThreads() { throw Error('gone'); } };
  assert.doesNotThrow(() => bare.options.onAbort('fatal'));
  assert.match(dom.els.get('status').textContent, /stopped: fatal/);
  fetchMock.mock.restore();
  assert.equal(env.rejections.length, 0);
});

test('JSPI: a promise from callMain is not awaited, and its rejection shows the error instead of escaping', async t => {
  const env = installRuntimeEnv(t);
  t.mock.method(console, 'warn', () => {});
  const stateKey = '__jspi_callmain_state';
  let rejectMain;
  const state = {
    seq: 0, memory64: false, events: [], attachArgs: [], userFsList: [],
    restoredResults: [], callMains: [], modules: [],
    callMainResult: () => new Promise((_, bad) => { rejectMain = bad; }),
  };
  globalThis[stateKey] = state;
  t.after(() => { delete globalThis[stateKey]; });
  const cfg = makeConfig({ edition: 'historical', archives: false });
  registerClientHook(t, cfg.entry, makeClientSource(stateKey));
  const dom = makeSyntheticDom();
  const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(cfg);
    if (url.startsWith('/native/cfg/')) return new Response('[Client]\n', { status: 200 });
    throw new Error('Unexpected fetch: ' + url);
  });
  // boot resolves while main is still running (a pending promise).
  const mod = await boot(dom.doc);
  const ended = [];
  mod.PThread = { terminateAllThreads: () => ended.push(1) };
  rejectMain(Object.assign(Error('RuntimeError: unreachable'), { name: 'RuntimeError' }));
  await new Promise(r => setTimeout(r, 0));
  assert.match(dom.els.get('status').textContent, /stopped: .*unreachable/);
  assert.deepEqual(ended, [1]);
  fetchMock.mock.restore();
  assert.equal(env.rejections.length, 0);
});

test('JSPI: a browser without JSPI gets one log line before import and the same build', async t => {
  installRuntimeEnv(t);
  t.mock.method(console, 'warn', () => {});
  const infos = [];
  t.mock.method(console, 'info', (...a) => infos.push(a.join(' ')));
  const saved = { s: WebAssembly.Suspending, p: WebAssembly.promising };
  t.after(() => {
    if (saved.s === undefined) delete WebAssembly.Suspending; else WebAssembly.Suspending = saved.s;
    if (saved.p === undefined) delete WebAssembly.promising; else WebAssembly.promising = saved.p;
  });
  const run = async (key, jspi) => {
    if (jspi) { WebAssembly.Suspending = function Suspending() {}; WebAssembly.promising = f => f; }
    else { delete WebAssembly.Suspending; delete WebAssembly.promising; }
    const state = { seq: 0, memory64: false, events: [], attachArgs: [], userFsList: [], restoredResults: [], callMains: [], modules: [] };
    globalThis[key] = state;
    t.after(() => { delete globalThis[key]; });
    const cfg = makeConfig({ edition: 'historical', archives: false });
    registerClientHook(t, cfg.entry, makeClientSource(key));
    const dom = makeSyntheticDom();
    const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
      if (url === '/native/config.json') return Response.json(cfg);
      if (url.startsWith('/native/cfg/')) return new Response('[Client]\n', { status: 200 });
      throw new Error('Unexpected fetch: ' + url);
    });
    const mod = await boot(dom.doc);
    fetchMock.mock.restore();
    return { mod, state };
  };
  const off = await run('__jspi_off_state', false);
  assert.equal(off.state.callMains.length, 1);
  assert.equal(infos.filter(l => /JSPI not available/.test(l)).length, 1);
  const on = await run('__jspi_on_state', true);
  assert.equal(on.state.callMains.length, 1);
  assert.equal(infos.filter(l => /JSPI not available/.test(l)).length, 1);
});

test('R2-BH-01: a runtime error from a thread stops the client once; harmless page errors do not', async t => {
  const env = installRuntimeEnv(t);
  t.mock.method(console, 'warn', () => {});
  const stateKey = '__r2_bh_01_state';
  const state = {
    seq: 0, memory64: false, events: [], attachArgs: [], userFsList: [],
    restoredResults: [], callMains: [], modules: [],
  };
  globalThis[stateKey] = state;
  t.after(() => { delete globalThis[stateKey]; });
  const cfg = makeConfig({ edition: 'historical', archives: false });
  registerClientHook(t, cfg.entry, makeClientSource(stateKey));
  const dom = makeSyntheticDom();
  const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(cfg);
    if (url.startsWith('/native/cfg/')) return new Response('[Client]\n', { status: 200 });
    throw new Error('Unexpected fetch: ' + url);
  });
  const mod = await boot(dom.doc);
  const ended = [];
  mod.PThread = { terminateAllThreads: () => ended.push(1) };
  const status = dom.els.get('status');
  const before = status.textContent;
  const flushes = () => state.events.filter(e => e[0] === 'userfs.flush' && e[1] === mod.id).length;
  const flushed = flushes();
  // Harmless: an extension script error, a failed resource, a non-runtime rejection.
  env.emit('error', { message: 'Script error.', filename: 'chrome-extension://x/content.js', error: new TypeError('x is undefined') });
  env.emit('error', { message: 'ResizeObserver loop completed with undelivered notifications.' });
  env.emit('unhandledrejection', { reason: new DOMException('The play() request was interrupted', 'AbortError') });
  assert.equal(status.textContent, before);
  assert.deepEqual(ended, []);
  assert.equal(flushes(), flushed);
  // A trap in a pthread: the Worker's error surfaces on the page as a RuntimeError.
  env.emit('error', { message: 'Uncaught RuntimeError: unreachable', filename: 'http://127.0.0.1/native/SwgClient.worker.js', error: Object.assign(new Error('unreachable'), { name: 'RuntimeError' }) });
  assert.match(status.textContent, /stopped: .*unreachable/);
  assert.deepEqual(ended, [1]);
  assert.equal(flushes(), flushed + 1);
  // Listeners are gone after the first fault; a later rejection changes nothing.
  assert.equal(env.listenerCount('error'), 0);
  assert.equal(env.listenerCount('unhandledrejection'), 0);
  fetchMock.mock.restore();
  assert.equal(env.rejections.length, 0);
});

test('R2-BH-01: an unhandled RuntimeError rejection also stops the client; a clean exit removes the watch', async t => {
  const env = installRuntimeEnv(t);
  t.mock.method(console, 'warn', () => {});
  const stateKey = '__r2_bh_01b_state';
  const state = {
    seq: 0, memory64: false, events: [], attachArgs: [], userFsList: [],
    restoredResults: [], callMains: [], modules: [],
  };
  globalThis[stateKey] = state;
  t.after(() => { delete globalThis[stateKey]; });
  const cfg = makeConfig({ edition: 'historical', archives: false });
  registerClientHook(t, cfg.entry, makeClientSource(stateKey));
  const dom = makeSyntheticDom();
  const fetchMock = t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(cfg);
    if (url.startsWith('/native/cfg/')) return new Response('[Client]\n', { status: 200 });
    throw new Error('Unexpected fetch: ' + url);
  });
  const a = await boot(dom.doc);
  const ended = [];
  a.PThread = { terminateAllThreads: () => ended.push('a') };
  env.emit('unhandledrejection', { reason: new WebAssembly.RuntimeError('memory access out of bounds') });
  assert.deepEqual(ended, ['a']);
  assert.match(dom.els.get('status').textContent, /out of bounds/);
  const b = await boot(dom.doc);
  assert.equal(env.listenerCount('unhandledrejection'), 1);
  b.options.onExit(0);
  assert.equal(env.listenerCount('unhandledrejection'), 0);
  assert.equal(env.listenerCount('error'), 0);
  fetchMock.mock.restore();
});

test('F5-590 invariants: stock.mjs has no stateful regexes and file sizes match the contract', () => {
  assert.doesNotMatch(STOCK_SRC, /\/(?:\\.|[^/\\\r\n])+\/[a-z]*[gy][a-z]*/);
  assert.equal(typeof attachUserProfile, 'function');
  assert.equal(typeof hapticsMod.createHapticsController, 'function');
  assert.equal(typeof screenshotsMod.createScreenshotExporter, 'function');
  assert.equal(typeof bindArchives, 'function');

  const fakeMod = {
    _swg_archive_count: () => 0,
    _swg_archive_add: () => 1,
    _swg_archive_seal: () => 1,
    _malloc: () => 64n,
    _free() {},
    HEAPU8: new Uint8Array(1024),
  };
  assert.throws(() => bindArchives(fakeMod, {
    version: 1,
    edition: 'historical',
    files: [{ name: 'a.tre', id: '1'.repeat(32), bytes: 64, priority: 0 }],
    playerFiles: [{ name: 'defaultLights.iff', id: '2'.repeat(32), bytes: 24 }],
  }), /invalid game file list/);
  assert.throws(() => bindArchives(fakeMod, {
    version: 1,
    edition: 'source',
    files: [{ name: 'a.tre', id: '1'.repeat(32), bytes: 64, priority: 0 }],
    playerFiles: [{ name: 'defaultLights.iff', id: '2'.repeat(32), bytes: 23 }],
  }), /invalid game file/);
});
