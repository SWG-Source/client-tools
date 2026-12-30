import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { boot } from '../public/native/boot.mjs';

const SCREENSHOTS_MODULE_URL = new URL('../public/native/screenshots.mjs', import.meta.url).href;

const TELEMETRY_KEYS = [
  'archiveCount',
  'cfgCount',
  'edition',
  'memory64',
  'present',
  'profileMode',
  'stages',
];
const STAGE_KEYS = [
  'archiveBindMs',
  'cfgsMs',
  'configMs',
  'manifestMs',
  'moduleInitMs',
  'profileMs',
  'totalMs',
  'wasmImportMs',
];

const LIGHTS = { name: 'defaultLights.iff', id: '10'.repeat(16), bytes: 24 };

const FORBIDDEN_TELEMETRY_SUBSTRINGS = [
  '/home',
  '/mnt',
  '/tmp',
  '/swg',
  '/profile',
  'swg-v1-',
  'ws://',
  'token',
  'bootId',
  'profileNamespace',
  'sku0_client.toc',
  'data_00.tre',
  'swgsource_3.0.tre',
  'defaultLights.iff',
  'texture/any.dds',
  'custom-server.cfg',
  'display.inc',
  'client.cfg',
  'login.cfg',
  'options.cfg',
  'custom.cfg',
  'live.cfg',
  'preload.cfg',
  'user.cfg',
];

let fixtureSeq = 0;

function makeFakeDom() {
  const classes = new Set();
  const status = {
    textContent: '',
    hidden: false,
    classList: {
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
      },
      contains: name => classes.has(name),
    },
  };
  const canvas = { focused: false, focusOpts: null, focus(opts) { this.focused = true; this.focusOpts = opts ?? null; } };
  const draw = { hidden: false };
  const downloads = [];
  const domMutations = [];
  const doc = {
    getElementById: id => ({ status, canvas, draw })[id] ?? null,
    createElement(tag) {
      assert.equal(tag, 'a', 'unexpected DOM element creation: ' + tag);
      const anchor = {
        tag,
        href: '',
        download: '',
        rel: '',
        hidden: false,
        style: {},
        click() {
          downloads.push({
            href: anchor.href,
            download: anchor.download,
            rel: anchor.rel,
            hidden: anchor.hidden,
            display: anchor.style.display ?? null,
          });
        },
      };
      return anchor;
    },
    appendChild(node) { domMutations.push({ op: 'appendChild', node }); throw new Error('must not attach overlay to document'); },
    body: {
      appendChild(node) { domMutations.push({ op: 'body.appendChild', node }); throw new Error('must not attach overlay to body'); },
    },
  };
  return { doc, status, canvas, draw, classes, downloads, domMutations };
}

function installGlobalEnv(t, doc) {
  const savedIso = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
  const savedTelemetry = Object.getOwnPropertyDescriptor(globalThis, '__swgBootTelemetry');
  const savedSnapshot = Object.getOwnPropertyDescriptor(globalThis, '__swgScreenSnapshot');
  const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const savedNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const savedAddListener = Object.getOwnPropertyDescriptor(globalThis, 'addEventListener');
  const listeners = new Map();
  const blobs = [];
  const revokedUrls = [];
  let urlSeq = 0;

  t.after(() => {
    if (savedIso) Object.defineProperty(globalThis, 'crossOriginIsolated', savedIso);
    else delete globalThis.crossOriginIsolated;

    if (savedTelemetry) Object.defineProperty(globalThis, '__swgBootTelemetry', savedTelemetry);
    else delete globalThis.__swgBootTelemetry;

    if (savedSnapshot) Object.defineProperty(globalThis, '__swgScreenSnapshot', savedSnapshot);
    else delete globalThis.__swgScreenSnapshot;

    if (savedDoc) Object.defineProperty(globalThis, 'document', savedDoc);
    else delete globalThis.document;

    if (savedNav) Object.defineProperty(globalThis, 'navigator', savedNav);
    else delete globalThis.navigator;

    if (savedAddListener) Object.defineProperty(globalThis, 'addEventListener', savedAddListener);
    else delete globalThis.addEventListener;
  });

  Object.defineProperty(globalThis, 'crossOriginIsolated', {
    value: true,
    configurable: true,
    writable: true,
  });
  delete globalThis.__swgBootTelemetry;

  Object.defineProperty(globalThis, 'document', {
    value: doc,
    configurable: true,
    writable: true,
  });

  Object.defineProperty(globalThis, 'addEventListener', {
    value(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    configurable: true,
    writable: true,
  });

  const playCalls = [];
  const resetCalls = [];
  const pad0 = {
    index: 0,
    connected: true,
    vibrationActuator: {
      effects: ['dual-rumble'],
      playEffect(type, params) {
        playCalls.push({ type, params });
        return Promise.resolve('complete');
      },
      reset() {
        resetCalls.push('reset');
        return Promise.resolve('complete');
      },
    },
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: { getGamepads: () => [pad0] },
    configurable: true,
  });

  t.mock.method(globalThis.URL, 'createObjectURL', blob => {
    const url = `blob:smoke/${urlSeq++}`;
    blobs.push({ url, blob });
    return url;
  });
  t.mock.method(globalThis.URL, 'revokeObjectURL', url => {
    revokedUrls.push(url);
  });

  return {
    playCalls,
    resetCalls,
    blobs,
    revokedUrls,
    emit(type, event = {}) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
  };
}

function registerNativeModuleHooks(t, entry, swgClientSource) {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === '/native/' + entry) {
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent(swgClientSource),
        };
      }
      if (specifier === '/native/native-screenshots.mjs') {
        return {
          shortCircuit: true,
          url: SCREENSHOTS_MODULE_URL,
        };
      }
      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
}

function makeClientFixture(t, { withUserFs = true, simulateHeapGrowth = false } = {}) {
  const key = `__swgSmokeState_${++fixtureSeq}`;
  const state = {
    opts: null,
    calls: [],
    filesWritten: new Map(),
    mounts: [],
    symlinks: [],
    mkdirs: [],
    chdirs: [],
    syncfsOps: [],
    allocSizes: [],
    freedPtrs: [],
    archivesAdded: [],
    archiveSealCount: null,
    attachArg: null,
    originalOnFileWrittenCalls: [],
    userFsFlushCalls: 0,
    syncfsSaveCalls: 0,
    callMainArgs: null,
    telemetryAtCallMain: null,
    hapticsAtCallMain: null,
    onFileWrittenAtCallMain: null,
    initialOnFileWritten: null,
    simulateHeapGrowth,
    withUserFs,
  };
  globalThis[key] = state;
  t.after(() => { delete globalThis[key]; });

  const source = `
    export default async function SwgClient(opts) {
      const state = globalThis[${JSON.stringify(key)}];
      state.opts = opts;
      state.calls.push('SwgClient');
      let added = 0;
      let heap = new Uint8Array(4096);
      const basePtr = 128n;
      let allocSize = 0;

      const userFs = state.withUserFs ? {
        tag: 'mock-userfs',
        onFileWritten(path, data, meta) {
          state.originalOnFileWrittenCalls.push({
            self: this?.tag,
            path,
            byteLength: data?.byteLength ?? 0,
            meta,
          });
          return 'persisted:' + path;
        },
        async attach(arg) {
          state.calls.push('SWGUSERFS.attach');
          state.attachArg = arg;
        },
        flush() {
          state.calls.push('SWGUSERFS.flush');
          state.userFsFlushCalls++;
        },
      } : undefined;
      if (userFs) state.initialOnFileWritten = userFs.onFileWritten;

      const mod = {
        get HEAPU8() { return heap; },
        IDBFS: { kind: 'idbfs' },
        ...(userFs ? { SWGUSERFS: userFs } : {}),
        FS: {
          mkdir(p) {
            state.calls.push('FS.mkdir:' + p);
            state.mkdirs.push(p);
          },
          mount(fs, mountOpts, p) {
            state.calls.push('FS.mount:' + p);
            state.mounts.push({ fs, mountOpts, path: p });
          },
          symlink(src, dst) {
            state.calls.push('FS.symlink:' + src + '->' + dst);
            state.symlinks.push({ src, dst });
          },
          writeFile(p, data) {
            state.calls.push('FS.writeFile:' + p);
            state.filesWritten.set(p, new Uint8Array(data));
          },
          chdir(p) {
            state.calls.push('FS.chdir:' + p);
            state.chdirs.push(p);
          },
          syncfs(populate, cb) {
            state.calls.push(populate ? 'FS.syncfs:load' : 'FS.syncfs:save');
            state.syncfsOps.push(Boolean(populate));
            if (!populate) state.syncfsSaveCalls++;
            cb?.(null);
          },
        },
        _malloc(size) {
          allocSize = size;
          state.allocSizes.push(size);
          state.calls.push('_malloc:' + size);
          return basePtr;
        },
        _free(ptr) {
          state.freedPtrs.push(ptr);
          state.calls.push('_free');
        },
        _swg_archive_count: () => added,
        _swg_archive_add(namePtr, idPtr, bytes) {
          const nameOff = Number(namePtr);
          const idOff = Number(idPtr);
          const readStr = off => {
            let end = off;
            while (end < heap.byteLength && heap[end] !== 0) end++;
            return new TextDecoder().decode(heap.subarray(off, end));
          };
          const record = {
            namePtrType: typeof namePtr,
            idPtrType: typeof idPtr,
            nameOffset: nameOff - Number(basePtr),
            idOffset: idOff - Number(basePtr),
            name: readStr(nameOff),
            id: readStr(idOff),
            bytes,
            stagingBytes: allocSize,
          };
          state.archivesAdded.push(record);
          added++;
          if (state.simulateHeapGrowth && added === 1) {
            // Replace exported heap view to confirm bindArchives re-reads Module.HEAPU8.
            heap = new Uint8Array(8192);
          }
          return 1;
        },
        _swg_archive_seal() {
          state.calls.push('_swg_archive_seal');
          state.archiveSealCount = added;
          return added;
        },
        callMain(args) {
          state.calls.push('callMain');
          state.callMainArgs = args;
          state.telemetryAtCallMain = globalThis.__swgBootTelemetry;
          state.hapticsAtCallMain = this.SWGHAPTICS ?? null;
          state.onFileWrittenAtCallMain = this.SWGUSERFS?.onFileWritten ?? null;
        },
      };
      return mod;
    }
  `;

  return { state, source };
}

function assertCleanTelemetry(telemetry, { edition, present, profileMode, archiveCount, cfgCount, memory64 }) {
  assert.ok(telemetry, 'expected globalThis.__swgBootTelemetry to be populated');
  assert.deepEqual(Object.keys(telemetry).sort(), TELEMETRY_KEYS);
  assert.equal(telemetry.edition, edition);
  assert.equal(telemetry.present, present);
  assert.equal(telemetry.memory64, memory64);
  assert.equal(telemetry.profileMode, profileMode);
  assert.equal(telemetry.archiveCount, archiveCount);
  assert.equal(telemetry.cfgCount, cfgCount);

  assert.deepEqual(Object.keys(telemetry.stages).sort(), STAGE_KEYS);
  for (const stageKey of STAGE_KEYS) {
    const val = telemetry.stages[stageKey];
    assert.equal(typeof val, 'number', `stage ${stageKey} must be recorded as a number`);
    assert.ok(Number.isFinite(val) && val >= 0, `stage ${stageKey} must be finite and >= 0`);
  }

  const serialized = JSON.stringify(telemetry);
  for (const forbidden of FORBIDDEN_TELEMETRY_SUBSTRINGS) {
    assert.equal(serialized.includes(forbidden), false, `telemetry leaked forbidden token: ${forbidden}`);
  }
}

function makeMinimalTga() {
  // Matches E5-06 swg_screenshot_writer.h: 18-byte uncompressed 32-bit BGRA header + 1x1 pixel.
  const buf = new Uint8Array(22);
  buf[2] = 2; // uncompressed true-color
  buf[12] = 1; // width = 1
  buf[14] = 1; // height = 1
  buf[16] = 32; // pixelDepth = 32
  buf[17] = 0x08; // alpha bits = 8, bottom-left origin
  buf.set([0x10, 0x20, 0x30, 0xff], 18);
  return buf;
}

function makeMinimalBmp() {
  // Matches E5-06 swg_screenshot_writer.h: 54-byte header + 4-byte padded 1x1 BGR row.
  const buf = new Uint8Array(58);
  buf[0] = 0x42; // 'B'
  buf[1] = 0x4d; // 'M'
  buf[10] = 54; // pixel data offset
  buf[14] = 40; // BITMAPINFOHEADER size
  buf[18] = 1; // width = 1
  buf[22] = 1; // height = 1
  buf[26] = 1; // planes = 1
  buf[28] = 24; // bitCount = 24
  buf.set([0x40, 0x50, 0x60, 0x00], 54);
  return buf;
}

function makeMinimalJpeg() {
  // Minimal JFIF SOI + APP0 marker + EOI payload for exporter smoke test.
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
}

test('full boot() happy path for edition="historical" verifies ["--"] args, archives only, isolated /profile-<ns>, haptics, telemetry, and onExit', async t => {
  const dom = makeFakeDom();
  const env = installGlobalEnv(t, dom.doc);
  const entry = `smoke-historical-${++fixtureSeq}.mjs`;
  const bootId = 'a'.repeat(32);
  const profileNamespace = 'swg-v1-historical-112233445566';
  const cfgBytes = {
    'client.cfg': new TextEncoder().encode('.include "login.cfg"\n'),
    'login.cfg': new TextEncoder().encode('[ClientGame]\nloginServerAddress0=127.0.0.1\n'),
    'options.cfg': new TextEncoder().encode('[SharedUtility]\n'),
  };
  const config = {
    ready: true,
    bootId,
    edition: 'historical',
    entry,
    present: 'draw',
    cfgs: ['client.cfg', 'login.cfg', 'options.cfg'],
    args: ['--'],
    profileNamespace,
    udp: 'ws://127.0.0.1:41002/udp',
    archives: true,
  };
  const manifest = {
    version: 1,
    edition: 'historical',
    files: [
      { name: 'sku0_client.toc', id: '11'.repeat(16), bytes: 72, priority: 0 },
      { name: 'data_00.tre', id: '22'.repeat(16), bytes: 1024, priority: null },
    ],
  };

  const { state, source } = makeClientFixture(t, { withUserFs: false });
  registerNativeModuleHooks(t, entry, source);

  const fetches = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    fetches.push({ url: String(url), headers: init.headers ?? {} });
    if (url === '/native/config.json') return Response.json(config);
    if (url === '/native/archive/manifest') {
      assert.equal(init.headers?.['X-SWG-Archive'], 'range-v1');
      assert.equal(init.headers?.['X-SWG-Boot'], bootId);
      return Response.json(manifest);
    }
    if (String(url).startsWith('/native/cfg/')) {
      const name = String(url).slice('/native/cfg/'.length);
      assert.equal(init.headers?.['X-SWG-Boot'], bootId);
      return new Response(cfgBytes[name]);
    }
    throw new Error('unexpected fetch: ' + url);
  });

  const Module = await boot(dom.doc);

  // Command-line args and display/runtime options.
  assert.deepEqual(state.callMainArgs, ['--']);
  assert.equal(state.opts.canvas, dom.draw);
  assert.equal(state.opts.SWG_CANVAS, '#canvas');
  assert.equal('mainScriptUrlOrBlob' in state.opts, false);
  assert.equal(state.opts.SWG_UDP_RELAY_URL, config.udp);
  assert.equal(state.opts.SWG_UDP_RESUME, true);   // NET-06: the relay tells a reconnect from another tab
  // R2-NET-01: the page supplies the shim's resolver hook; a failed lookup answers null.
  assert.equal(typeof state.opts.SWG_UDP_RESOLVE, 'function');
  assert.equal(await state.opts.SWG_UDP_RESOLVE('login.example.test'), null);
  assert.equal(await state.opts.SWG_UDP_RESOLVE(''), null);
  assert.equal(state.opts.thisProgram, '/swg/SwgClient_r.exe');
  assert.equal(state.opts.locateFile('SwgClient.wasm'), '/native/SwgClient.wasm');
  assert.equal(dom.draw.hidden, true);
  assert.equal(dom.canvas.focused, true);
  assert.deepEqual(dom.canvas.focusOpts, { preventScroll: true });
  assert.equal(dom.status.textContent, 'Running (historical).');
  assert.equal(dom.status.hidden, true);
  assert.equal(dom.classes.has('error'), false);

  // Cfg files written to /swg and chdir('/swg') executed prior to callMain.
  assert.deepEqual(state.mkdirs, ['/swg', '/profile-' + profileNamespace]);
  for (const [name, expected] of Object.entries(cfgBytes)) {
    assert.deepEqual(state.filesWritten.get('/swg/' + name), expected);
  }
  assert.deepEqual(state.chdirs, ['/swg']);

  // Isolated IDBFS profile mount (no SWGUSERFS in this historical run).
  assert.equal(Module.SWGUSERFS, undefined);
  assert.deepEqual(state.mounts.map(m => ({ kind: m.fs.kind, path: m.path })), [
    { kind: 'idbfs', path: '/profile-' + profileNamespace },
  ]);
  assert.deepEqual(state.symlinks, [
    { src: '/profile-' + profileNamespace, dst: '/profile' },
  ]);
  assert.deepEqual(state.syncfsOps, [true]);

  // Archive binding: archives only => staging buffer is 96 + 36 = 132 bytes, BigInt pointers.
  assert.deepEqual(state.allocSizes, [132]);
  assert.deepEqual(state.freedPtrs, [128n]);
  assert.equal(state.archiveSealCount, 2);
  assert.deepEqual(state.archivesAdded.map(r => ({
    name: r.name,
    id: r.id,
    bytes: r.bytes,
    namePtrType: r.namePtrType,
    idPtrType: r.idPtrType,
    idOffset: r.idOffset,
  })), [
    { name: 'sku0_client.toc', id: '11'.repeat(16), bytes: 72, namePtrType: 'bigint', idPtrType: 'bigint', idOffset: 96 },
    { name: 'data_00.tre', id: '22'.repeat(16), bytes: 1024, namePtrType: 'bigint', idPtrType: 'bigint', idOffset: 96 },
  ]);

  // Double config confirmation executed (initial + after cfgs + after archive bind).
  assert.equal(fetches.filter(f => f.url === '/native/config.json').length, 3);

  // Haptics bound before callMain.
  assert.ok(Module.SWGHAPTICS);
  assert.equal(state.hapticsAtCallMain, Module.SWGHAPTICS);
  assert.equal(Module.SWGHAPTICS.isSupported(0), true);

  // Telemetry finalized before callMain with memory64=true and zero leaks.
  assert.ok(state.telemetryAtCallMain);
  assert.equal(globalThis.__swgBootTelemetry, state.telemetryAtCallMain);
  assertCleanTelemetry(globalThis.__swgBootTelemetry, {
    edition: 'historical',
    present: 'draw',
    profileMode: 'idbfs',
    archiveCount: 2,
    cfgCount: 3,
    memory64: true,
  });

  // onExit calls haptics.stopAll() and userProfile.flush() (FS.syncfs(false)).
  assert.deepEqual(Module.SWGHAPTICS.rumble(0, 0.25, 0.5, 1500), { ok: true, reason: 'ok' });
  assert.equal(env.playCalls.length, 1);
  state.opts.onExit(0);
  assert.equal(env.resetCalls.length, 1);
  assert.equal(state.syncfsSaveCalls, 1);
  assert.equal(dom.status.textContent, 'The native client exited (0).');
  assert.equal(dom.status.hidden, false);
  assert.equal(dom.classes.has('error'), false);
});

test('full boot() happy path for edition="source" verifies the player\'s cfgs, loose assets, SWGUSERFS+IDBFS /profile-<ns>, screenshots, haptics compat, telemetry, and onExit', async t => {
  const dom = makeFakeDom();
  const env = installGlobalEnv(t, dom.doc);
  const entry = `smoke-source-${++fixtureSeq}.mjs`;
  const bootId = 'b'.repeat(32);
  const profileNamespace = 'swg-v1-source-aabbccddeeff';
  const cfgBytes = {
    'client.cfg': new TextEncoder().encode('.include "login.cfg"\n.include "custom-server.cfg"\n'),
    'custom-server.cfg': new TextEncoder().encode('.include "display.inc"\n'),
    'display.inc': new TextEncoder().encode('[ClientGraphics]\nscreenWidth=3840\n'),
    'custom.cfg': new TextEncoder().encode('[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n'),
    'login.cfg': new TextEncoder().encode('[ClientGame]\nloginServerPort0=44453\n'),
    'live.cfg': new TextEncoder().encode('[SharedFile]\nuseFileCaching=1\n'),
    'preload.cfg': new TextEncoder().encode('[PreloadedAssets]\nenabled=1\n'),
    'options.cfg': new TextEncoder().encode('[ClientGraphics]\nscreenWidth=3840\nscreenHeight=2160\n'),
    'user.cfg': new TextEncoder().encode('[ClientUserInterface]\nuiScalingFactor=2\n'),
  };
  const config = {
    ready: true,
    bootId,
    edition: 'source',
    entry,
    present: 'draw',
    cfgs: Object.keys(cfgBytes),
    args: ['--'],
    profileNamespace,
    udp: 'ws://127.0.0.1:41002/udp',
    archives: true,
  };
  const manifest = {
    version: 1,
    edition: 'source',
    files: [
      { name: 'sku0_client.toc', id: 'aa'.repeat(16), bytes: 72, priority: 0 },
      { name: 'data_00.tre', id: 'bb'.repeat(16), bytes: 1024, priority: null },
      { name: 'swgsource_3.0.tre', id: 'cc'.repeat(16), bytes: 64, priority: 60 },
    ],
    playerFiles: [LIGHTS, { name: 'texture/any.dds', id: '20'.repeat(16), bytes: 128 }],
  };

  const { state, source } = makeClientFixture(t, { withUserFs: true, simulateHeapGrowth: true });
  registerNativeModuleHooks(t, entry, source);

  const fetches = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    fetches.push({ url: String(url), headers: init.headers ?? {} });
    if (url === '/native/config.json') return Response.json(config);
    if (url === '/native/archive/manifest') {
      assert.equal(init.headers?.['X-SWG-Archive'], 'range-v1');
      assert.equal(init.headers?.['X-SWG-Boot'], bootId);
      return Response.json(manifest);
    }
    if (String(url).startsWith('/native/cfg/')) {
      const name = String(url).slice('/native/cfg/'.length);
      assert.equal(init.headers?.['X-SWG-Boot'], bootId);
      return new Response(cfgBytes[name]);
    }
    throw new Error('unexpected fetch: ' + url);
  });

  const Module = await boot(dom.doc);

  // Source startup leaves the command line independent of the staged configs.
  assert.deepEqual(state.callMainArgs, ['--']);
  assert.equal(dom.status.textContent, 'Running.');
  assert.equal(dom.status.hidden, true);
  assert.equal(dom.classes.has('error'), false);

  // Every startup file, including nested includes, reaches /swg and SWGUSERFS.attach.
  for (const [name, expected] of Object.entries(cfgBytes)) {
    assert.deepEqual(state.filesWritten.get('/swg/' + name), expected);
  }
  assert.equal(state.attachArg.mountpoint, '/swg');
  assert.equal(state.attachArg.namespace, profileNamespace);
  assert.equal(state.attachArg.ignoreRootConfigs, true);
  assert.deepEqual(Object.keys(state.attachArg.inputs).sort(), Object.keys(cfgBytes).sort());
  for (const [name, expected] of Object.entries(cfgBytes)) {
    assert.deepEqual(state.attachArg.inputs[name], expected);
  }

  // Namespaced IDBFS profile mount coexists with SWGUSERFS.
  assert.deepEqual(state.mkdirs, ['/swg', '/profile-' + profileNamespace]);
  assert.deepEqual(state.mounts.map(m => ({ kind: m.fs.kind, path: m.path })), [
    { kind: 'idbfs', path: '/profile-' + profileNamespace },
  ]);
  assert.deepEqual(state.symlinks, [
    { src: '/profile-' + profileNamespace, dst: '/profile' },
  ]);
  assert.deepEqual(state.syncfsOps, [true]);

  // Archives and loose assets use a larger staging buffer and retain BigInt pointers across heap growth.
  assert.deepEqual(state.allocSizes, [296]);
  assert.deepEqual(state.freedPtrs, [128n]);
  assert.equal(state.archiveSealCount, 5);
  assert.deepEqual(state.archivesAdded.map(r => ({
    name: r.name,
    id: r.id,
    bytes: r.bytes,
    namePtrType: r.namePtrType,
    idPtrType: r.idPtrType,
    idOffset: r.idOffset,
  })), [
    ...manifest.files.map(f => ({
      name: f.name,
      id: f.id,
      bytes: f.bytes,
      namePtrType: 'bigint',
      idPtrType: 'bigint',
      idOffset: 260,
    })),
    ...manifest.playerFiles.map(f => ({
      ...f,
      namePtrType: 'bigint',
      idPtrType: 'bigint',
      idOffset: 260,
    })),
  ]);

  // Screenshot exporter wrapped around Module.SWGUSERFS.onFileWritten before callMain.
  assert.equal(typeof Module.SWGUSERFS.onFileWritten, 'function');
  assert.notEqual(Module.SWGUSERFS.onFileWritten, state.initialOnFileWritten);
  assert.equal(state.onFileWrittenAtCallMain, Module.SWGUSERFS.onFileWritten);

  // Non-screenshot writes pass through without creating downloads or overlays.
  assert.equal(
    Module.SWGUSERFS.onFileWritten('/swg/options.cfg', new Uint8Array([1, 2, 3]), { sync: true }),
    'persisted:/swg/options.cfg',
  );
  assert.equal(dom.downloads.length, 0);

  // Screenshot writes in E5-06 formats (.tga, .bmp, .jpg) trigger detached downloads and preserve previous handler.
  const shots = [
    { path: '/swg/screenshots/screen_01.tga', filename: 'screen_01.tga', mime: 'image/x-tga', bytes: makeMinimalTga() },
    { path: '/swg/screenshots/screen_02.bmp', filename: 'screen_02.bmp', mime: 'image/bmp', bytes: makeMinimalBmp() },
    { path: '/swg/screenshots/screen_03.jpg', filename: 'screen_03.jpg', mime: 'image/jpeg', bytes: makeMinimalJpeg() },
  ];
  const scheduledRevokes = [];
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => {
    const entry = { fn, ms, args, cleared: false };
    scheduledRevokes.push(entry);
    return { unref() {}, __entry: entry };
  };
  globalThis.clearTimeout = id => {
    if (id?.__entry) id.__entry.cleared = true;
    else return origClearTimeout(id);
  };
  try {
    for (const shot of shots) {
      assert.equal(
        Module.SWGUSERFS.onFileWritten(shot.path, shot.bytes, { format: shot.mime }),
        'persisted:' + shot.path,
      );
    }
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
  assert.equal(state.originalOnFileWrittenCalls.length, 4);
  for (const call of state.originalOnFileWrittenCalls) {
    assert.equal(call.self, 'mock-userfs');
  }
  assert.equal(dom.domMutations.length, 0);
  assert.equal(dom.downloads.length, 3);
  assert.equal(env.blobs.length, 3);
  for (let i = 0; i < shots.length; i++) {
    assert.deepEqual(dom.downloads[i], {
      href: env.blobs[i].url,
      download: shots[i].filename,
      rel: 'noopener noreferrer',
      hidden: true,
      display: 'none',
    });
    assert.equal(env.blobs[i].blob.type, shots[i].mime);
    const downloadedBytes = new Uint8Array(await env.blobs[i].blob.arrayBuffer());
    assert.deepEqual(downloadedBytes, shots[i].bytes);
  }

  // Module.SWGHAPTICS bound before callMain with positional (E5-07) and object call compat.
  assert.ok(Module.SWGHAPTICS);
  assert.equal(state.hapticsAtCallMain, Module.SWGHAPTICS);
  assert.deepEqual(Object.keys(Module.SWGHAPTICS).sort(), ['isSupported', 'rumble', 'stopAll']);
  assert.equal(Module.SWGHAPTICS.isSupported(0), true);
  assert.equal(Module.SWGHAPTICS.isSupported(1), false);

  assert.deepEqual(Module.SWGHAPTICS.rumble(0, 0.3, 0.8, 1200), { ok: true, reason: 'ok' });
  assert.deepEqual(env.playCalls[0], {
    type: 'dual-rumble',
    params: { startDelay: 0, duration: 1200, strongMagnitude: 0.8, weakMagnitude: 0.3 },
  });

  assert.deepEqual(
    Module.SWGHAPTICS.rumble({ index: 0, weakMagnitude: 0.5, strongMagnitude: 0.6, durationMs: 2500 }),
    { ok: true, reason: 'ok' },
  );
  assert.deepEqual(env.playCalls[1], {
    type: 'dual-rumble',
    params: { startDelay: 0, duration: 2500, strongMagnitude: 0.6, weakMagnitude: 0.5 },
  });

  // Telemetry counts files without disclosing the player's names.
  assert.ok(state.telemetryAtCallMain);
  assert.equal(globalThis.__swgBootTelemetry, state.telemetryAtCallMain);
  assertCleanTelemetry(globalThis.__swgBootTelemetry, {
    edition: 'source',
    present: 'draw',
    profileMode: 'userfs+idbfs',
    archiveCount: 5,
    cfgCount: 9,
    memory64: true,
  });

  // Ensure boot order: attachUserProfile -> haptics -> bindArchives -> chdir -> callMain.
  const idxAttach = state.calls.indexOf('SWGUSERFS.attach');
  const idxMount = state.calls.indexOf('FS.mount:/profile-' + profileNamespace);
  const idxSeal = state.calls.indexOf('_swg_archive_seal');
  const idxChdir = state.calls.indexOf('FS.chdir:/swg');
  const idxMain = state.calls.indexOf('callMain');
  assert.ok(idxAttach > 0 && idxAttach < idxMount && idxMount < idxSeal && idxSeal < idxChdir && idxChdir < idxMain);

  // onExit calls haptics.stopAll() AND userProfile.flush() (both SWGUSERFS.flush and FS.syncfs(false)).
  state.opts.onExit(0);
  assert.equal(env.resetCalls.length, 1);
  assert.equal(state.userFsFlushCalls, 1);
  assert.equal(state.syncfsSaveCalls, 1);
  assert.equal(dom.status.textContent, 'The native client exited (0).');
  assert.equal(dom.status.hidden, false);
  assert.equal(dom.classes.has('error'), false);

  // Verify 60s URL.revokeObjectURL timers are scheduled, then flush them cleanly.
  assert.equal(env.revokedUrls.length, 0);
  assert.equal(scheduledRevokes.length, shots.length);
  assert.ok(scheduledRevokes.every(entry => entry.ms === 60_000));
  for (const entry of scheduledRevokes) {
    if (!entry.cleared) entry.fn(...entry.args);
  }
  scheduledRevokes.length = 0;
  assert.deepEqual(env.revokedUrls, env.blobs.map(b => b.url));
});

test('full boot() rejects the player lighting file when edition="historical"', async t => {
  const dom = makeFakeDom();
  installGlobalEnv(t, dom.doc);
  const entry = `smoke-hist-lights-reject-${++fixtureSeq}.mjs`;
  const config = {
    ready: true,
    bootId: 'c'.repeat(32),
    edition: 'historical',
    entry,
    present: 'draw',
    cfgs: ['client.cfg'],
    args: ['--'],
    profileNamespace: 'swg-v1-historical-deadbeef0001',
    udp: 'ws://127.0.0.1:41002/udp',
    archives: true,
  };
  const manifest = {
    version: 1,
    edition: 'historical',
    files: [{ name: 'sku0_client.toc', id: 'dd'.repeat(16), bytes: 72, priority: 0 }],
    playerFiles: [LIGHTS],
  };

  const { state, source } = makeClientFixture(t, { withUserFs: false });
  registerNativeModuleHooks(t, entry, source);

  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/native/config.json') return Response.json(config);
    if (url === '/native/archive/manifest') return Response.json(manifest);
    if (String(url).startsWith('/native/cfg/')) return new Response('[Cfg]\n');
    throw new Error('unexpected fetch: ' + url);
  });

  await assert.rejects(() => boot(dom.doc), /invalid game file list/);
  assert.equal(state.callMainArgs, null, 'callMain must not run when lighting file validation fails');
});
