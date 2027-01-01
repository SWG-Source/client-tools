// Commit 8 (OPT-4 + OPT-16 + RC-2): parallel cfg fetches with shared AbortSignal & ordered FS.writeFile,
// #files-note aria-live, openFilesPanel stale reset + focus + post-close guard, :root fullscreenchange focus restore,
// and player-friendly manifestError messages for 'archives' / 'noCatalog'.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { boot } from '../public/native/boot.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BOOT_SRC = readFileSync(join(ROOT, 'public/native/boot.mjs'), 'utf8');
const HTML_SRC = readFileSync(join(ROOT, 'public/native/index.html'), 'utf8');

function makeDoc({ hash = '', fullscreenElement = null } = {}) {
  const listeners = new Map();
  const focusCalls = [];
  const makeEl = (id) => ({
    id,
    hidden: false,
    disabled: false,
    open: false,
    value: 'stale.cfg',
    textContent: 'stale text',
    returnValue: '',
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {},
    removeAttribute() {},
    addEventListener(type, fn) {
      let set = listeners.get(id + ':' + type);
      if (!set) { set = new Set(); listeners.set(id + ':' + type, set); }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(id + ':' + type)?.delete(fn);
    },
    focus() { focusCalls.push(id); },
    showModal() { this.open = true; },
    close(val = '') {
      this.returnValue = val;
      this.open = false;
      for (const fn of [...(listeners.get(id + ':close') ?? [])]) fn();
    },
  });
  const els = new Map([
    ['stage', makeEl('stage')],
    ['canvas', makeEl('canvas')],
    ['draw', makeEl('draw')],
    ['status', makeEl('status')],
    ['files', makeEl('files')],
    ['profile-import-input', makeEl('profile-import-input')],
    ['profile-import-apply', makeEl('profile-import-apply')],
    ['files-note', makeEl('files-note')],
    ['user-files-host', makeEl('user-files-host')],
    ['files-continue', makeEl('files-continue')],
  ]);
  const doc = {
    location: { hash, search: '' },
    title: '',
    fullscreenElement,
    getElementById: id => els.get(id) ?? null,
    addEventListener(type, fn) {
      let set = listeners.get('doc:' + type);
      if (!set) { set = new Set(); listeners.set('doc:' + type, set); }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get('doc:' + type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of [...(listeners.get('doc:' + type) ?? [])]) fn();
    },
    _els: els,
    _focusCalls: focusCalls,
  };
  return doc;
}

test('OPT-16: index.html sets aria-live="polite" on #files-note', () => {
  assert.match(HTML_SRC, /<p id="files-note" aria-live="polite">/);
});

test('RC-2: boot() translates manifest 409 archives and 503 noCatalog to player-friendly messages', async (t) => {
  const prevIso = globalThis.crossOriginIsolated;
  const prevFetch = globalThis.fetch;
  globalThis.crossOriginIsolated = true;
  t.after(() => {
    globalThis.crossOriginIsolated = prevIso;
    globalThis.fetch = prevFetch;
  });

  const makeMockFetch = (edition, status, errorCode) => async (url) => {
    if (url.endsWith('/config.json')) {
      return new Response(JSON.stringify({
        ready: true,
        edition,
        entry: 'SwgClient.mjs',
        present: 'draw',
        cfgs: ['client.cfg'],
        args: ['--'],
        profileNamespace: 'swg-v1-' + (edition) + '-0123456789ab',
        udp: 'ws://127.0.0.1:8080/udp',
        archives: true,
        bootId: '0123456789abcdef0123456789abcdef',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ error: errorCode }), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  globalThis.fetch = makeMockFetch('source', 409, 'archives');
  await assert.rejects(() => boot(makeDoc()), err => {
    assert.notEqual(err.message, 'archives');
    assert.match(err.message, /archives/i);
    assert.match(err.message, /indices\.json/i);
    return true;
  });

  // The gateway names missing archives; the page passes the names on, and drops anything that is not one.
  {
    const named = makeMockFetch('source', 409, 'archives');
    globalThis.fetch = async url => {
      if (url.endsWith('/config.json')) return named(url);
      return new Response(JSON.stringify({ error: 'archives', missing: ['data_texture_04.tre', '../y.tre', 'patch_14.tre'] }),
        { status: 409, headers: { 'Content-Type': 'application/json' } });
    };
    await assert.rejects(() => boot(makeDoc()), err => {
      assert.equal(err.message, 'Your game folder is missing these files: data_texture_04.tre, patch_14.tre. Add them, or choose the folder that has them.');
      return true;
    });
  }

  globalThis.fetch = makeMockFetch('historical', 409, 'archives');
  await assert.rejects(() => boot(makeDoc()), err => {
    assert.notEqual(err.message, 'archives');
    assert.match(err.message, /archives/i);
    assert.match(err.message, /indices\.json/i);
    return true;
  });

  globalThis.fetch = makeMockFetch('historical', 503, 'noCatalog');
  await assert.rejects(() => boot(makeDoc()), err => {
    assert.notEqual(err.message, 'noCatalog');
    assert.match(err.message, /indices\.json/i);
    return true;
  });
});

test('Section D #4: boot() rejects before manifest when config.memory64 is true and browser lacks memory64', async (t) => {
  const prevIso = globalThis.crossOriginIsolated;
  const prevFetch = globalThis.fetch;
  const prevValidate = globalThis.WebAssembly.validate;
  globalThis.crossOriginIsolated = true;
  globalThis.WebAssembly.validate = () => false;
  t.after(() => {
    globalThis.crossOriginIsolated = prevIso;
    globalThis.fetch = prevFetch;
    globalThis.WebAssembly.validate = prevValidate;
  });

  const fetched = [];
  globalThis.fetch = async (url) => {
    fetched.push(url);
    return new Response(JSON.stringify({
      ready: true,
      edition: 'source',
      memory64: true,
      entry: 'SwgClient.mjs',
      present: 'draw',
      cfgs: ['client.cfg'],
      args: ['--'],
      profileNamespace: 'swg-v1-source-0123456789ab',
      udp: 'ws://127.0.0.1:8080/udp',
      archives: true,
      bootId: '0123456789abcdef0123456789abcdef',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  await assert.rejects(() => boot(makeDoc()), err => {
    assert.match(err.message, /Chrome or Edge 133/);
    assert.match(err.message, /137 or newer recommended/);
    assert.match(err.message, /Safari/);
    assert.match(err.message, /Firefox is untested/);
    return true;
  });
  assert.deepEqual(fetched, ['/native/config.json']);
});

test('OPT-4 & OPT-16: boot.mjs source overlaps klid/screenshots/haptics, parallelizes cfgs, guards fullscreen & catch perf.stop', () => {
  assert.match(BOOT_SRC, /const klidPromise = keyboardLayout\(/);
  assert.match(BOOT_SRC, /Promise\.all\(config\.cfgs\.map\(/);
  assert.match(BOOT_SRC, /const screenshotsPromise = /);
  assert.match(BOOT_SRC, /const hapticsPromise = import\(/);
  assert.match(BOOT_SRC, /addEventListener\('fullscreenchange', onFullscreenChange\)/);
  assert.match(BOOT_SRC, /unwatchFullscreen\(\)/);
  assert.match(BOOT_SRC, /doneBtn\.focus\?\.\(\{ preventScroll: true \}\)/);
});

test('Finding #6: boot() maps stale X-SWG-Boot binary 409 on archive/manifest to selection-changed message', async (t) => {
  const prevIso = globalThis.crossOriginIsolated;
  const prevFetch = globalThis.fetch;
  globalThis.crossOriginIsolated = true;
  t.after(() => {
    globalThis.crossOriginIsolated = prevIso;
    globalThis.fetch = prevFetch;
  });

  const makeFetch = (manifestResponse) => async (url) => {
    if (url.endsWith('/config.json')) {
      return new Response(JSON.stringify({
        ready: true,
        edition: 'historical',
        entry: 'SwgClient.mjs',
        present: 'draw',
        cfgs: ['client.cfg'],
        args: ['--'],
        profileNamespace: 'swg-v1-historical-0123456789ab',
        udp: 'ws://127.0.0.1:8080/udp',
        archives: true,
        bootId: '0123456789abcdef0123456789abcdef',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return manifestResponse();
  };

  globalThis.fetch = makeFetch(() => new Response(null, {
    status: 409,
    headers: { 'Content-Type': 'application/octet-stream' },
  }));
  await assert.rejects(() => boot(makeDoc()), /^Error: The game selection changed\. Reload the page\.$/);

  globalThis.fetch = makeFetch(() => new Response(JSON.stringify({ error: 'selection' }), {
    status: 409,
    headers: { 'Content-Type': 'application/json' },
  }));
  await assert.rejects(() => boot(makeDoc()), /^Error: The game selection changed\. Reload the page\.$/);
});
