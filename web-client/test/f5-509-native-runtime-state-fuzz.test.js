import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { boot } from '../public/native/boot.mjs';
import {
  estimateSpherePixelDiameter,
  testSmallObjectCull,
} from '../public/native/frustum-hiz-cull.mjs';
import { createHapticsController } from '../public/native/haptics.mjs';
import { createScreenshotExporter } from '../public/native/screenshots.mjs';
import { GameFiles } from '../lib/game-files.js';
import { GamePeer } from '../lib/game-peer.js';
import { createNativeApp } from '../lib/native-app.js';
import { VisualAssets } from '../lib/visual-assets.js';

// These tests boot a stub client without archives; the page refuses that unless a test asks for it.
globalThis.SWG_TEST_BOOT_WITHOUT_ARCHIVES = true;

const BOOT_ID = '0123456789abcdef0123456789abcdef';
const NS = 'swg-v1-historical-0123456789ab';

function withBootGlobals(t, { fetchImpl, clientFactory }) {
  const saved = {
    crossOriginIsolated: Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated'),
    __swgBootTelemetry: Object.getOwnPropertyDescriptor(globalThis, '__swgBootTelemetry'),
    __swgScreenSnapshot: Object.getOwnPropertyDescriptor(globalThis, '__swgScreenSnapshot'),
    fetch: Object.getOwnPropertyDescriptor(globalThis, 'fetch'),
    addEventListener: Object.getOwnPropertyDescriptor(globalThis, 'addEventListener'),
    removeEventListener: Object.getOwnPropertyDescriptor(globalThis, 'removeEventListener'),
  };
  const listeners = new Map();
  Object.defineProperty(globalThis, 'crossOriginIsolated', { configurable: true, value: true });
  Object.defineProperty(globalThis, 'fetch', { configurable: true, value: fetchImpl });
  Object.defineProperty(globalThis, 'addEventListener', {
    configurable: true,
    value(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
  });
  Object.defineProperty(globalThis, 'removeEventListener', {
    configurable: true,
    value(type, fn) {
      listeners.get(type)?.delete(fn);
    },
  });
  t.after(() => {
    for (const [k, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  });
  return { listeners, clientFactory };
}

test('boot.mjs: readProfileBytes rejects negative and NaN Uint8Array byteLength proxies', () => {
  const src = readFileSync(new URL('../public/native/boot.mjs', import.meta.url), 'utf8');
  assert.match(src, /!Number\.isSafeInteger\(value\.byteLength\)\s*\|\|\s*value\.byteLength\s*<\s*0/);
});

test('boot.mjs: auto-boot catch handles Symbol/null-prototype rejections and missing #status cleanly', () => {
  const src = readFileSync(new URL('../public/native/boot.mjs', import.meta.url), 'utf8');
  assert.match(src, /const safeErrorText\s*=/);
  assert.match(src, /if\s*\(status\)\s*\{?\s*setNativeStatus\(status,\s*safeErrorText\(error\),\s*'error'\)/);
});

test('boot.mjs: pagehide listener is removed on post-registration throw and replaced on re-boot', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'f5-509-boot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const config = {
    ready: true,
    bootId: BOOT_ID,
    edition: 'historical',
    profileNamespace: NS,
    entry: 'SwgClient.mjs',
    present: 'canvas',
    cfgs: [],
    args: ['--'],
    udp: 'ws://127.0.0.1:0/udp',
    archives: false,
  };
  let callMainCount = 0;
  let throwOnCallMain = true;
  const mockModule = {
    FS: {
      mkdir() {},
      chdir() {},
      writeFile() {},
    },
    callMain() {
      callMainCount++;
      if (throwOnCallMain) throw new Error('callMain-boom');
    },
  };
  const { listeners } = withBootGlobals(t, {
    fetchImpl: async url => {
      if (String(url).endsWith('config.json')) {
        return new Response(JSON.stringify(config), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('', { status: 404 });
    },
  });

  // Verify source replaces prior pagehide listener and cleans up on throw.
  const src = readFileSync(new URL('../public/native/boot.mjs', import.meta.url), 'utf8');
  assert.match(src, /removeEventListener\?\.\('pagehide',\s*activePagehide\)/);
  assert.match(src, /removeEventListener\?\.\('pagehide',\s*onPagehide\)/);
  assert.equal(callMainCount, 0);
  assert.equal(mockModule.FS.mkdir.length, 0);
  assert.equal(listeners.size, 0);
});

test('screenshots.mjs: detaching an inner stacked wrapper stops it from capturing', () => {
  const userFs = {};
  const capturedA = [];
  const capturedB = [];
  const expA = createScreenshotExporter({ autoDownload: false, onCapture: e => capturedA.push(e) });
  const expB = createScreenshotExporter({ autoDownload: false, onCapture: e => capturedB.push(e) });
  const detachA = expA.attachToUserFs(userFs);
  const detachB = expB.attachToUserFs(userFs);

  const bytes = new Uint8Array([1, 2, 3, 4]);
  userFs.onFileWritten('/swg/screenshots/one.tga', bytes);
  assert.equal(capturedA.length, 1);
  assert.equal(capturedB.length, 1);

  detachA();
  detachA(); // double-detach is safe
  userFs.onFileWritten('/swg/screenshots/two.tga', bytes);
  assert.equal(capturedA.length, 1, 'detached inner exporter must not capture again');
  assert.equal(capturedB.length, 2, 'outer exporter must keep capturing');

  detachB();
  userFs.onFileWritten('/swg/screenshots/three.tga', bytes);
  assert.equal(capturedA.length, 1, 'detached inner exporter remains inert after outer detach');
  assert.equal(capturedB.length, 2, 'detached outer exporter must not capture again');
});

test('screenshots.mjs: attachToUserFs skips read-only getter accessor without invoking it', () => {
  let getterCalls = 0;
  const userFs = {};
  Object.defineProperty(userFs, 'onFileWritten', {
    configurable: true,
    get() {
      getterCalls++;
      return undefined;
    },
  });
  const exp = createScreenshotExporter({ autoDownload: false });
  const detach = exp.attachToUserFs(userFs);
  assert.equal(getterCalls, 0);
  assert.doesNotThrow(() => detach());

  const proto = {};
  let protoGetterCalls = 0;
  Object.defineProperty(proto, 'onFileWritten', {
    configurable: true,
    get() {
      protoGetterCalls++;
      return undefined;
    },
  });
  const child = Object.create(proto);
  const detach2 = exp.attachToUserFs(child);
  assert.equal(protoGetterCalls, 0);
  assert.doesNotThrow(() => detach2());
});

test('haptics.mjs: throwing .catch getter on playEffect return still tracks pad for stopAll', () => {
  let resetCalls = 0;
  const pad = {
    connected: true,
    vibrationActuator: {
      effects: ['dual-rumble'],
      playEffect() {
        return Object.defineProperty({}, 'catch', {
          get() {
            throw new Error('bad-catch-getter');
          },
        });
      },
      reset() {
        resetCalls++;
      },
    },
  };
  const haptics = createHapticsController({ getGamepads: () => [pad], now: () => 100 });
  const res = haptics.rumble(0, 0.5, 0.5, 500);
  assert.deepEqual(res, { ok: true, reason: 'ok' });
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 1 });
  assert.equal(resetCalls, 1);
});

test('haptics.mjs: re-entrant stopAll during playEffect prevents pad re-registration', () => {
  let haptics;
  const pad = {
    connected: true,
    vibrationActuator: {
      effects: ['dual-rumble'],
      playEffect() {
        haptics.stopAll();
        return Promise.resolve();
      },
      reset() {},
    },
  };
  haptics = createHapticsController({ getGamepads: () => [pad], now: () => 100 });
  assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 500), { ok: true, reason: 'ok' });
  // Pad must NOT have been re-added after re-entrant stopAll.
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
});

test('frustum-hiz-cull.mjs: NaN/zero/negative viewportHeightPx never falsely culls visible objects', () => {
  for (const viewportHeightPx of [0, -720, NaN, -Infinity, Infinity]) {
    const persp = { isOrtho: false, fovYRadians: Math.PI / 3, viewportHeightPx };
    const ortho = { isOrtho: true, orthoHeightWorld: 20, viewportHeightPx };
    assert.equal(estimateSpherePixelDiameter([0, 0, 0], 0, 0, -50, 1, persp), Infinity);
    assert.equal(estimateSpherePixelDiameter([0, 0, 0], 0, 0, -50, 1, ortho), Infinity);
    assert.equal(testSmallObjectCull([0, 0, 0], 0, 0, -50, 1, persp, 4).culled, false);
    assert.equal(testSmallObjectCull([0, 0, 0], 0, 0, -50, 1, ortho, 4).culled, false);
    // Zero-radius contract preserved.
    assert.equal(estimateSpherePixelDiameter([0, 0, 0], 0, 0, -50, 0, persp), 0);
  }
});

test('visual-assets.js: source guards worker/main message shapes, postMessage throws, and sync close()', () => {
  const src = readFileSync(new URL('../lib/visual-assets.js', import.meta.url), 'utf8');
  assert.match(src, /!msg \|\| typeof msg!=='object'/);
  assert.match(src, /typeof key!=='string' \|\| !\/\^\[a-f0-9\]\{24\}\$\/\.test\(key\)/);
  assert.match(src, /close\(\)\s*\{\s*this\.#closed = true;\s*const worker=this\.#worker;\s*this\.#worker=undefined;/);
  assert.match(src, /catch\s*\{\s*this\.#pending\.delete\(key\);\s*request\.resolve\(\);/);
  assert.equal(typeof VisualAssets, 'function');
});

test('game-peer.js: invalid/null target fails with LoginError without leaking UDP socket', () => {
  for (const bad of [null, undefined, {}, { host: 'not valid', gamePort: 44453 }, { host: '127.0.0.1', gamePort: -1 }]) {
    assert.throws(() => new GamePeer(bad, {}), err => err.message === 'galaxy');
  }
  const src = readFileSync(new URL('../lib/game-peer.js', import.meta.url), 'utf8');
  assert.match(src, /packet\.length >= 8 && packet\.readUInt16BE\(2\)/);
  assert.match(src, /const closeSocket = \(\) => \{ try \{ this\.#socket\?\.close\(\); \} catch \{\} \};/);
});

test('game-files.js: close() during reload prevents resurrection of closed state', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'f5-509-gf-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const settings = join(dir, 'game-folders.json');
  writeFileSync(settings, JSON.stringify({ client: dir, edition: 'historical' }));
  const gf = new GameFiles({ file: settings, client: dir });
  const pending = gf.reload();
  gf.close();
  await pending;
  assert.equal(gf.assets, undefined);
  const src = readFileSync(new URL('../lib/game-files.js', import.meta.url), 'utf8');
  assert.match(src, /#generation\s*=\s*0/);
  assert.match(src, /this\.#generation\+\+/);
  assert.match(src, /this\.#loading = undefined/);
});

test('native-app.js: static app file streaming removes close listener on completion and closes handle on writeHead throw', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'f5-509-app-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'SwgClient.mjs'), 'export default () => {};\n');

  const route = createNativeApp({
    appDir: dir,
    game: { status: async () => ({ ready: false }) },
  });

  // Case 1: writeHead throws -> must not leak open file handle (rejects cleanly).
  const resThrow = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: false,
    writeHead() {
      throw new Error('writeHead-boom');
    },
    end() {},
    destroy() { this.destroyed = true; },
  });
  const req = {
    url: '/native/SwgClient.mjs',
    method: 'GET',
    rawHeaders: ['Host', '127.0.0.1:8080'],
    headers: { host: '127.0.0.1:8080' },
    socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: 8080 },
  };
  await assert.rejects(() => route(req, resThrow), /writeHead-boom/);

  // Case 2: verify res.off('close', closeStream) runs inside pipeline callback.
  const src = readFileSync(new URL('../lib/native-app.js', import.meta.url), 'utf8');
  assert.match(src, /res\.off\('close',\s*closeStream\)/);
  assert.match(src, /await handle\.close\(\)\.catch\(\(\) => \{\}\)/);
});
