import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const win32Path = join(repoRoot, 'native/platform/wasm/win32/js/library_swg_win32.js');
const userfsPath = join(repoRoot, 'native/platform/wasm/userfs/library_swg_userfs.js');

function stubMacros(src) {
  return src
    .replace(/\{\{\{\s*getHeapOffset\('([^']+)',\s*'i16'\)\s*\}\}\}/g, '(Number($1) >> 1)')
    .replace(/\{\{\{\s*to64\('([^']+)'\)\s*\}\}\}/g, 'BigInt($1)')
    .replace(/\{\{\{\s*cDefs\.([A-Z0-9_]+)\s*\}\}\}/g, '1');
}

function loadWin32(overrides = {}) {
  const raw = readFileSync(win32Path, 'utf8');
  const code = stubMacros(raw);
  let captured = null;
  const sandbox = {
    Math, Number, BigInt, String, Array, Object, Promise, Date, RegExp, Error,
    Int32Array, Uint16Array, Uint8Array, Atomics, TextEncoder,
    setTimeout, clearTimeout, setInterval, clearInterval,   // the minute save runs on an interval (unref'd in node)
    globalThis: {},
    Module: {},
    ABORT: false,
    runtimeExited: false,
    addOnExit: () => {},
    performance,
    addToLibrary: (lib) => { captured = lib; },
    ...overrides,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: win32Path });
  assert.ok(captured, 'LibrarySwgWin32 should register via addToLibrary');
  sandbox.SWGWIN32 = captured.$SWGWIN32;
  return { lib: captured, sandbox };
}

function loadUserfs(overrides = {}) {
  const raw = readFileSync(userfsPath, 'utf8');
  const code = stubMacros(raw);
  let captured = null;
  const sandbox = {
    Math, Number, BigInt, String, Array, Object, Promise, Date, Set, Map, RegExp, Error,
    Int32Array, Uint8Array, ArrayBuffer, DataView, Atomics,
    setTimeout, clearTimeout,
    globalThis: {},
    Module: {},
    err: () => {},
    addToLibrary: (lib) => { captured = lib; },
    ...overrides,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: userfsPath });
  assert.ok(captured, 'LibrarySwgUserfs should register via addToLibrary');
  sandbox.SWGUSERFS = captured.$SWGUSERFS;
  return { lib: captured, sandbox };
}

function makeFakeDom() {
  const docListeners = new Map();
  const winListeners = new Map();
  const elements = [];
  const makeTarget = (map) => ({
    addEventListener(type, fn) {
      if (!map.has(type)) map.set(type, []);
      map.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = map.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatch(type, event = {}) {
      for (const fn of (map.get(type) || []).slice()) fn(event);
    },
  });
  const canvas = {
    ...makeTarget(new Map()),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    focus: () => {},
  };
  const body = {
    appendChild(el) { elements.push(el); },
    removeChild(el) {
      const i = elements.indexOf(el);
      if (i >= 0) elements.splice(i, 1);
    },
  };
  const document = {
    ...makeTarget(docListeners),
    body,
    visibilityState: 'visible',
    pointerLockElement: null,
    fullscreenElement: null,
    hasFocus: () => true,
    querySelector: () => canvas,
    createElement(tag) {
      const listeners = new Map();
      return {
        tag,
        value: '',
        selectionEnd: 0,
        style: { cssText: '' },
        setAttribute() {},
        focus() {},
        blur() {},
        ...makeTarget(listeners),
      };
    },
  };
  const window = {
    ...makeTarget(winListeners),
    devicePixelRatio: 1,
    screen: { width: 1920, height: 1080 },
  };
  return { document, window, canvas, elements };
}

test('syntax: library_swg_win32.js and library_swg_userfs.js parse cleanly with macros stubbed', () => {
  new vm.Script(stubMacros(readFileSync(win32Path, 'utf8')), { filename: win32Path });
  new vm.Script(stubMacros(readFileSync(userfsPath, 'utf8')), { filename: userfsPath });
  assert.doesNotMatch(readFileSync(userfsPath, 'utf8'), /onversionchange/, 'db.onversionchange must stay removed');
});

test('SWGWIN32.messageBox done() writes and notifies grown shared wasmMemory.buffer instead of stale HEAP32', async () => {
  const wasmMemory = new WebAssembly.Memory({ initial: 1, maximum: 4, shared: true });
  const staleHeap32 = new Int32Array(wasmMemory.buffer);
  const notified = [];
  const origNotify = Atomics.notify.bind(Atomics);
  const fakeAtomics = {
    ...Atomics,
    store: Atomics.store.bind(Atomics),
    load: Atomics.load.bind(Atomics),
    notify(ta, idx, count) {
      notified.push({ buffer: ta.buffer, byteLength: ta.buffer.byteLength, idx });
      return origNotify(ta, idx, count);
    },
  };

  let resolveHook;
  const hookPromise = new Promise(r => { resolveHook = r; });
  const { lib } = loadWin32({
    wasmMemory,
    HEAP32: staleHeap32,
    Atomics: fakeAtomics,
    Module: { SWG_MESSAGEBOX: () => hookPromise },
  });

  // Grow AFTER HEAP32 was captured; idx sits in the newly grown page (out of bounds for staleHeap32).
  wasmMemory.grow(1);
  assert.equal(staleHeap32.buffer.byteLength, 65536);
  assert.equal(wasmMemory.buffer.byteLength, 131072);
  const idx = 65536 / 4 + 3;

  lib.$SWGWIN32.messageBox('hello', 'title', 3 /* Yes/No/Cancel */, 2, 0, idx);
  resolveHook(1 /* No */);
  await new Promise(r => setImmediate(r));

  const fresh = new Int32Array(wasmMemory.buffer);
  assert.equal(Atomics.load(fresh, idx), 2);
  assert.equal(notified.length, 1);
  assert.equal(notified[0].buffer, wasmMemory.buffer);
  assert.equal(notified[0].byteLength, 131072);
  assert.equal(notified[0].idx, idx);
});

test('SWGWIN32.messageBox done() falls back to HEAP32 when wasmMemory is undefined', async () => {
  const sab = new SharedArrayBuffer(1024);
  const heap32 = new Int32Array(sab);
  let notified = 0;
  const fakeAtomics = {
    store: Atomics.store.bind(Atomics),
    notify(ta, idx) { notified++; return Atomics.notify(ta, idx); },
  };
  const { lib } = loadWin32({
    wasmMemory: undefined,
    HEAP32: heap32,
    Atomics: fakeAtomics,
    Module: { SWG_MESSAGEBOX: () => 2 },
  });
  lib.$SWGWIN32.messageBox('hi', 'cap', 3, 0, 0, 5);
  await new Promise(r => setImmediate(r));
  assert.equal(Atomics.load(heap32, 5), 3);
  assert.equal(notified, 1);
});

test('SWGWIN32.imeCandidates writes UTF-16 into grown wasmMemory.buffer after _malloc triggers grow', () => {
  const wasmMemory = new WebAssembly.Memory({ initial: 1, maximum: 4 });
  const staleHeapU16 = new Uint16Array(wasmMemory.buffer);
  const calls = [];
  const freed = [];
  let nextPtr = 65536n + 16n;

  const { lib } = loadWin32({
    wasmMemory,
    HEAPU16: staleHeapU16,
    _malloc(bytes) {
      // Simulate _malloc growing memory (detaching staleHeapU16.buffer).
      wasmMemory.grow(1);
      assert.ok(bytes >= 2);
      return nextPtr;
    },
    _free(p) { freed.push(p); },
    _swg_win32_input_ime_candidates(p, n, count, sel, pageStart, pageSize) {
      const view = new Uint16Array(wasmMemory.buffer, Number(p), n);
      const text = String.fromCharCode(...view);
      calls.push({ p, n, count, sel, pageStart, pageSize, text });
    },
  });

  lib.$SWGWIN32.imeCandidates(['αβγ', '漢字'], 1, 0, 5);
  assert.equal(staleHeapU16.byteLength, 0, 'old HEAPU16 must be detached after memory.grow');
  assert.equal(calls.length, 1);
  assert.equal(typeof calls[0].p, 'bigint');
  assert.equal(calls[0].text, 'αβγ\0漢字');
  assert.equal(calls[0].count, 2);
  assert.equal(calls[0].sel, 1);
  assert.deepEqual(freed, [nextPtr]);
});

test('SWGWIN32.imeCandidates falls back to HEAPU16 when wasmMemory is undefined', () => {
  const heapU16 = new Uint16Array(new ArrayBuffer(2048));
  let got = '';
  const { lib } = loadWin32({
    wasmMemory: undefined,
    HEAPU16: heapU16,
    _malloc: () => 64n,
    _free: () => {},
    _swg_win32_input_ime_candidates(p, n) {
      got = String.fromCharCode(...heapU16.subarray(Number(p) >> 1, (Number(p) >> 1) + n));
    },
  });
  lib.$SWGWIN32.imeCandidates(['one', 'two'], 0, 0, 2);
  assert.equal(got, 'one\0two');
});

test('SWGWIN32 attach ime() writes UTF-16 into grown wasmMemory.buffer and fromPage() preserves >256KB text', () => {
  const wasmMemory = new WebAssembly.Memory({ initial: 2, maximum: 16 });
  const staleHeapU16 = new Uint16Array(wasmMemory.buffer);
  const staleHeapU8 = new Uint8Array(wasmMemory.buffer);
  const dom = makeFakeDom();
  let allocCursor = 131072; // Start inside the page that will be grown.
  const imeCalls = [];
  const clipCalls = [];
  const freed = [];

  const { lib } = loadWin32({
    wasmMemory,
    HEAPU16: staleHeapU16,
    HEAPU8: staleHeapU8,
    document: dom.document,
    window: dom.window,
    Module: { SWG_IME: true },
    _malloc(bytes) {
      const needed = allocCursor + ((bytes + 7) & ~7);
      while (wasmMemory.buffer.byteLength < needed) wasmMemory.grow(1);
      const p = BigInt(allocCursor);
      allocCursor = needed;
      return p;
    },
    _free(p) { freed.push(p); },
    _swg_win32_input_key: () => {},
    _swg_win32_input_mouse_move: () => {},
    _swg_win32_input_mouse_relative: () => {},
    _swg_win32_input_mouse_button: () => {},
    _swg_win32_input_wheel: () => {},
    _swg_win32_input_focus: () => {},
    _swg_win32_main_window: () => 1,
    _swg_win32_input_close: () => 1,
    _swg_win32_input_geometry: () => {},
    _swg_win32_input_ime(kind, p, n, caret) {
      const view = new Uint16Array(wasmMemory.buffer, Number(p), n);
      imeCalls.push({ kind, p, n, caret, text: String.fromCharCode(...view) });
    },
    _swg_win32_input_ime_available: () => {},
    _swg_win32_input_ime_candidates: () => {},
    _swg_win32_clipboard_from_page(p) {
      const u8 = new Uint8Array(wasmMemory.buffer);
      let end = Number(p);
      while (u8[end] !== 0) end++;
      const decoded = new TextDecoder().decode(u8.subarray(Number(p), end));
      clipCalls.push({ p, decoded });
    },
    _swg_win32_clipboard_pending: () => {},
  });

  lib.swg_win32_js_attach();
  const ta = dom.elements[0];
  assert.ok(ta && ta.tag === 'textarea');

  // Trigger IME update & commit — _malloc grows memory, detaching staleHeapU16.
  ta.dispatch('compositionstart');
  ta.selectionEnd = 2;
  ta.dispatch('compositionupdate', { data: '日本語' });
  ta.dispatch('compositionend', { data: '変換後' });

  assert.equal(staleHeapU16.byteLength, 0, 'old HEAPU16 must be detached after grow');
  assert.equal(staleHeapU8.byteLength, 0, 'old HEAPU8 must be detached after grow');
  assert.equal(imeCalls.length, 3);
  assert.equal(imeCalls[1].text, '日本語');
  assert.equal(imeCalls[1].caret, 2);
  assert.equal(imeCalls[2].text, '変換後');
  assert.equal(typeof imeCalls[2].p, 'bigint');

  // Trigger paste with >256KB text containing multi-byte UTF-8 characters.
  const largeText = 'A'.repeat(260 * 1024) + 'é漢字' + 'Z'.repeat(50 * 1024);
  assert.ok(largeText.length > 310 * 1024);
  dom.document.dispatch('paste', {
    clipboardData: { getData: (t) => (t === 'text/plain' ? largeText : '') },
  });

  assert.equal(clipCalls.length, 1);
  assert.equal(typeof clipCalls[0].p, 'bigint');
  assert.equal(clipCalls[0].decoded, largeText);
  assert.equal(lib.$SWGWIN32.clipboardText, largeText);
  assert.equal(freed.length, 4, '3 IME calls + 1 clipboard call must all call _free');
});

test('SWGUSERFS.bump() uses wasmMemory guard consistently across grown memory and fallback HEAP32', () => {
  // Case 1: wasmMemory defined and grown after HEAP32 snapshot.
  const wasmMemory = new WebAssembly.Memory({ initial: 1, maximum: 4, shared: true });
  const staleHeap32 = new Int32Array(wasmMemory.buffer);
  const genPtr = 16;
  const journalPtr = 65536 + 64;

  const { lib: ufsGrown } = loadUserfs({
    wasmMemory,
    HEAP32: staleHeap32,
    FS: { cwd: () => '/swg' },
    lengthBytesUTF8: (s) => Buffer.byteLength(s, 'utf8'),
    stringToUTF8: () => { throw new Error('should not call stringToUTF8 when wasmMemory exists'); },
    _swg_userfs_generation: () => BigInt(genPtr),
    wasmExports: {
      swg_userfs_journal() {
        // Grow inside journal() call to verify the second view refresh too.
        if (wasmMemory.buffer.byteLength < 131072) wasmMemory.grow(1);
        return BigInt(journalPtr);
      },
    },
  });

  ufsGrown.$SWGUSERFS.bump({ mountpoint: '/swg' }, 'add', 'profiles/test/a.uis');
  const freshI32 = new Int32Array(wasmMemory.buffer);
  assert.equal(Atomics.load(freshI32, genPtr / 4), 1);
  const entry = journalPtr + (1 * (8 + 512));
  assert.equal(Atomics.load(freshI32, entry / 4), 1);
  assert.equal(freshI32[entry / 4 + 1], 1);
  const u8 = new Uint8Array(wasmMemory.buffer, entry + 8, 512);
  let end = 0; while (u8[end] !== 0) end++;
  assert.equal(new TextDecoder().decode(u8.subarray(0, end)), 'profiles/test/a.uis');

  // Case 2: wasmMemory undefined -> falls back to HEAP32 and stringToUTF8.
  const fallbackHeap = new Int32Array(new SharedArrayBuffer(262144));
  const fallbackBytes = new Uint8Array(fallbackHeap.buffer);
  const { lib: ufsFallback } = loadUserfs({
    wasmMemory: undefined,
    HEAP32: fallbackHeap,
    FS: { cwd: () => '/swg' },
    lengthBytesUTF8: (s) => Buffer.byteLength(s, 'utf8'),
    stringToUTF8(str, ptr, maxBytes) {
      const b = Buffer.from(str, 'utf8').subarray(0, maxBytes - 1);
      fallbackBytes.set(b, ptr);
      fallbackBytes[ptr + b.length] = 0;
    },
    _swg_userfs_generation: () => 16,
    wasmExports: { swg_userfs_journal: () => 64 },
  });

  ufsFallback.$SWGUSERFS.bump({ mountpoint: '/swg' }, 'del', 'user.cfg');
  assert.equal(Atomics.load(fallbackHeap, 16 / 4), 1);
  const fbEntry = 64 + (1 * (8 + 512));
  assert.equal(Atomics.load(fallbackHeap, fbEntry / 4), 1);
  assert.equal(fallbackHeap[fbEntry / 4 + 1], 2);
  let fbEnd = 0; while (fallbackBytes[fbEntry + 8 + fbEnd] !== 0) fbEnd++;
  assert.equal(new TextDecoder().decode(fallbackBytes.subarray(fbEntry + 8, fbEntry + 8 + fbEnd)), 'user.cfg');
});
