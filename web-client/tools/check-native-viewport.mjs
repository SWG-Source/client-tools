// Opt-in browser regression. No game installation, native binary, or player data.
import assert from 'node:assert/strict';
import { controller } from './native-browser.mjs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createNativeApp } from '../lib/native-app.js';
import { MAGIC_TOC1, MAGIC_TRE5, MIN_ARCHIVE_BYTES } from '../lib/native-archives.js';
import { MAIN_TOC, SERVER_TABLE, START_TABLE } from '../lib/player-archives.js';

const [, , flag, executable] = process.argv;
if (flag !== '--chromium' || !executable || !isAbsolute(executable) || process.argv.length !== 4)
  throw Error('Supply --chromium and the absolute path to a headless Chromium executable.');

const tmp = await realpath(await mkdtemp(join(tmpdir(), 'native-viewport-')));
const appDir = join(tmp, 'app'), folder = join(tmp, 'fixture');
const memberName = 'data_00.tre', serverName = 'swgsource_3.0.tre';
const clientCfg = `[SharedFile]\nsearchTOC_00_0=${MAIN_TOC}\nsearchTree_00_8=${serverName}\n`;
let browser, send, route, cleanupPromise, escalate, exitSignal;
const isAlive = () => browser?.pid && browser.exitCode === null && browser.signalCode === null;
const sendBrowserSignal = (sig, fallback) => {
  if (process.platform !== 'win32' && browser?.pid) {
    try { process.kill(-browser.pid, sig); return; } catch {}
  }
  try { fallback(); } catch {}
};
function cleanup(immediate = false, forceKill = false) {
  if (immediate) escalate?.(forceKill);
  if (cleanupPromise) return cleanupPromise;
  cleanupPromise = (async () => {
    try {
      if (isAlive()) {
        const closed = once(browser, 'exit').catch(() => {});
        let killTimer;
        let termTimer;
        escalate = (killNow = false) => {
          if (termTimer) { clearTimeout(termTimer); termTimer = null; }
          if (!isAlive()) return;
          if (killNow) {
            if (killTimer) { clearTimeout(killTimer); killTimer = null; }
            sendBrowserSignal('SIGKILL', () => browser.kill('SIGKILL'));
            return;
          }
          sendBrowserSignal('SIGTERM', () => browser.kill('SIGTERM'));
          if (!killTimer) {
            killTimer = setTimeout(() => { if (isAlive()) sendBrowserSignal('SIGKILL', () => browser.kill('SIGKILL')); }, 2000);
            killTimer.unref?.();
          }
        };
        termTimer = immediate ? (escalate(forceKill), null) : setTimeout(() => escalate(false), 5000);
        try {
          if (!immediate && send) await send('Browser.close').catch(() => {});
          await closed;
        } finally {
          clearTimeout(termTimer);
          clearTimeout(killTimer);
          escalate = undefined;
        }
      }
      if (process.platform !== 'win32' && browser?.pid) {
        try { process.kill(-browser.pid, 'SIGKILL'); } catch {}
      }
    } finally {
      server.closeAllConnections();
      if (server.listening) await new Promise(resolve => server.close(resolve));
      await rm(tmp, { recursive: true, force: true, maxRetries: 3 });
    }
  })();
  return cleanupPromise;
}
const onSignal = signal => {
  process.once(signal, onSignal);
  const first = !exitSignal;
  if (first) exitSignal = signal;
  cleanup(true, !first).catch(() => {}).finally(() => process.exit(exitSignal === 'SIGINT' ? 130 : 143));
};
const onExit = () => {
  if (process.platform !== 'win32' && browser?.pid) {
    try { process.kill(-browser.pid, 'SIGKILL'); } catch {}
  }
};
const server = createServer(async (req, res) => {
  if (req.url?.split('?')[0] === '/favicon.ico') return res.writeHead(204).end();
  try {
    if (!await route(req, res)) res.writeHead(404).end();
  } catch { res.destroy(); }
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, onSignal);
process.on('exit', onExit);

function isTransientContextError(error) {
  const msg = typeof error?.message === 'string' ? error.message.toLowerCase() : '';
  const idx = msg.indexOf('context');
  return idx !== -1 && (msg.includes('destroyed', idx + 7) || msg.includes('found', idx + 7));
}

async function check(present, dpr, edition) {
  const game = { status: async () => ({ ready: true, edition, folder }) };
  route = createNativeApp({ appDir, game, present, followGame: edition === 'source' });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (cmd, args) => send(cmd, args, sessionId);
  const evaluate = async expression => {
    const reply = await call('Runtime.evaluate', { expression, returnByValue: true });
    assert.ok(!reply.exceptionDetails, reply.exceptionDetails?.text);
    return reply.result.value;
  };
  async function until(expression) {
    const deadline = Date.now() + 15_000;
    for (let i = 0; i < 100 && Date.now() < deadline; i++) {
      const ready = await evaluate(`document.querySelector('#status[role="alert"]')?.textContent || Boolean(${expression})`)
        .catch(error => { if (!isTransientContextError(error)) throw error; return false; });
      if (typeof ready === 'string') throw Error('Viewport fixture failed to boot: ' + ready);
      if (ready) return;
      await wait(50);
    }
    throw Error('No response to ' + expression);
  }
  const width = 3840 / dpr, height = 2160 / dpr;
  const resize = (w, h) => call('Emulation.setDeviceMetricsOverride',
    { width: w, height: h, deviceScaleFactor: dpr, mobile: false });
  async function verify(active, w = width, h = height, insetX = 0, insetY = 0) {
    const size = await evaluate('window.measure()');
    assert.deepEqual(size.viewport, [w, h, dpr]);
    assert.deepEqual(size.scroll, [0, 0, 0, 0]);
    assert.equal(size.draw, 0);
    assert.equal(size.canvas[1] + size.status + 2 * insetY, h);
    if (active === 'starting') {
      assert.equal(size.status, 0);
      assert.equal(size.start, 'Starting the native client…');
      assert.ok(size.center, 'loading artwork does not intercept game input');
      return;
    }
    assert.equal(size.start, null);
    if (active) {
      assert.equal(size.status, 0);
      assert.deepEqual(size.offset, [insetX, insetY]);
      assert.deepEqual(size.canvas, [w - 2 * insetX, h - 2 * insetY]);
      assert.deepEqual(size.buffer, [3840, 2160]);
      assert.equal(size.focus, 'canvas');
      assert.ok(size.center);
      assert.equal(size.cornerHits, insetX || insetY ? 0 : 4);
    } else assert.ok(size.status > 0);
  }
  await resize(width, height);
  await call('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port + '/native/' });
  await until('typeof window.startTest === "function"');
  await verify('starting');
  await evaluate('window.startTest()');
  await until('window.started');
  assert.equal(await evaluate('window.bound'), present);
  assert.equal(await evaluate('window.__swgBootTelemetry.edition'), edition);
  const expected = [MAIN_TOC, memberName];
  if (edition === 'source') {
    expected.push(serverName);
    assert.equal(await evaluate('window.clientCfg'), clientCfg);
  }
  assert.deepEqual(await evaluate('window.archives.slice().sort()'), expected.sort());
  const read = () => evaluate('window.__swgScreenSnapshot()');
  assert.equal(await read(), null);
  await evaluate('window.attachScreen()');
  await until('document.getElementById("startup").hidden');
  if (present === 'draw') {
    assert.deepEqual(await read(), { id: 2, shown: 8, failed: 0, active: true, width: 3840, height: 2160, displayMs: 14 });
    await evaluate('window.nextFrame()');
    assert.equal((await read()).shown, 9);
  } else assert.equal(await read(), null);
  await verify(true);
  await call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 40, y: 40, deltaX: 0, deltaY: 600 });
  for (const type of ['rawKeyDown', 'keyUp'])
    await call('Input.dispatchKeyEvent', { type, key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 });
  await wait(400);
  await verify(true);
  await resize(width - 128, height - 72);
  await verify(true, width - 128, height - 72);
  if (present === 'draw') {
    // A fixed 16:9 frame must be centered, with both black bars outside the hit area.
    await resize(width, height / 2);
    await verify(true, width, height / 2, width / 4, 0);
    await resize(width / 2, height);
    await verify(true, width / 2, height, 0, height / 4);
  }
  await resize(width, height);
  await verify(true);
  await evaluate('window.finish(0)');
  await verify(false);
  await send('Target.closeTarget', { targetId });
  await route.close();
  console.log('PASS', present, width, height, 'DPR', dpr, edition);
}

// The gateway reads these headers and uncompressed directories. No game payloads.
async function writeCatalog() {
  const toc = Buffer.alloc(MIN_ARCHIVE_BYTES), tree = Buffer.alloc(MIN_ARCHIVE_BYTES);
  const member = Buffer.alloc(MIN_ARCHIVE_BYTES), entry = Buffer.alloc(24);
  const names = Buffer.from(memberName + '\0'), stock = Buffer.from(START_TABLE + '\0');
  const server = Buffer.from(SERVER_TABLE + '\0');
  MAGIC_TOC1.copy(toc);
  [1, entry.length, stock.length, stock.length, 1, names.length]
    .forEach((value, i) => toc.writeUInt32LE(value, 12 + i * 4));
  member.write('EERT6000'); // The TOC holds this archive's directory.
  MAGIC_TRE5.copy(tree);
  [1, tree.length, 0, entry.length, 0, server.length, server.length]
    .forEach((value, i) => tree.writeUInt32LE(value, 8 + i * 4));
  await writeFile(join(folder, 'client.cfg'), clientCfg);
  const pins = [];
  for (const [name, role, priority, data] of [
    [MAIN_TOC, 'stock', 0, Buffer.concat([toc, names, entry, stock])],
    [memberName, 'stock', null, member],
    [serverName, 'source', 8, Buffer.concat([tree, entry, server])],
  ]) {
    await writeFile(join(folder, name), data);
    const head = name === MAIN_TOC ? data.length : MIN_ARCHIVE_BYTES;
    pins.push({ name, role, priority, bytes: data.length, head,
      sha256: createHash('sha256').update(data.subarray(0, head)).digest('hex') });
  }
  return JSON.stringify(pins);
}

try {
  await mkdir(folder);
  await mkdir(appDir);
  const indices = await writeCatalog();
  // Pause at module load to inspect the launch message. Never draw a frame.
  await writeFile(join(appDir, 'SwgClient.mjs'), `
    window.measure = () => {
      const canvas = document.getElementById('canvas'), root = document.scrollingElement;
      const rect = canvas.getBoundingClientRect();
      const hit = (x, y) => document.elementFromPoint(x, y) === canvas;
      return {
        viewport: [innerWidth, innerHeight, devicePixelRatio],
        scroll: [scrollX, scrollY, root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight],
        canvas: [canvas.clientWidth, canvas.clientHeight],
        offset: [rect.left, rect.top],
        buffer: [canvas.width, canvas.height],
        status: document.getElementById('status').offsetHeight, draw: document.getElementById('draw').offsetHeight,
        start: document.getElementById('startup').offsetHeight
          ? document.querySelector('#startup [role="status"]').textContent : null,
        focus: document.activeElement.id,
        center: hit(innerWidth / 2, innerHeight / 2),
        cornerHits: [1, innerWidth - 1].flatMap(x => [1, innerHeight - 1].map(y => hit(x, y))).filter(Boolean).length
      };
    };
    await new Promise(resolve => { window.startTest = resolve; });
    export default async options => {
      window.bound = options.canvas.id;
      window.finish = options.onExit;
      const canvas = document.querySelector(options.SWG_CANVAS);
      window.archives = [];
      const decoder = new TextDecoder();
      const instance = {
        FS: {
          mkdir() {}, chdir() {},
          writeFile(path, bytes) {
            if (path === '/swg/client.cfg') window.clientCfg = decoder.decode(bytes);
          }
        },
        // Capture the names registered through the real boot adapter.
        HEAPU8: new Uint8Array(512),
        _malloc() { return 8n; }, _free() {},
        _swg_archive_count() { return window.archives.length; },
        _swg_archive_add(ptr) {
          const start = Number(ptr), end = this.HEAPU8.indexOf(0, start);
          window.archives.push(decoder.decode(this.HEAPU8.subarray(start, end)));
          return 1;
        },
        _swg_archive_seal() { return window.archives.length; },
        callMain() {
          // The renderer sets the visible buffer size, which drives frame fitting.
          canvas.width = 3840;
          canvas.height = 2160;
          window.started = true;
        }
      };
      // Simulate late attachment and an update. Keep this fixture live until the tab closes.
      window.attachScreen = () => {
        instance.swgScreen = { id: 2, shown: 8, failed: 0, active: true, width: canvas.width, height: canvas.height,
          displayMs: 13.6, error: 'private test detail', detach() {} };
      };
      window.nextFrame = () => { instance.swgScreen.shown++; };
      return instance;
    };
  `);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  browser = spawn(executable, ['--headless', '--remote-debugging-pipe', '--user-data-dir=' + join(tmp, 'browser'),
    '--mute-audio', '--disable-gpu', '--disable-extensions', '--disable-sync', '--disable-background-networking',
    '--disable-crash-reporter', '--no-first-run', '--no-default-browser-check', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    'about:blank'],
  { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  send = controller(browser);
  console.log((await send('Browser.getVersion')).product);
  // Classic discovers the archives from client.cfg alone. Only the historical
  // route requires a precomputed list, so install it after the source checks.
  for (const edition of ['source', 'historical']) {
    if (edition === 'historical') await writeFile(join(appDir, 'indices.json'), indices);
    for (const dpr of [1, 1.25, 1.5, 2])
      for (const present of ['canvas', 'draw']) await check(present, dpr, edition);
  }
} finally {
  try { await cleanup(); }
  finally { for (const signal of ['SIGINT', 'SIGTERM']) process.off(signal, onSignal); process.off('exit', onExit); }
}
