import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SCREENSHOT_MIME_TYPES,
  createScreenshotExporter,
  isScreenshotPath,
  sanitizeDownloadName,
  screenshotMimeType,
} from '../public/native/screenshots.mjs';

import {
  DEFAULT_PRESET_GAIN,
  DEFAULT_WET_BUS_CAP,
  FOOTSTEP_BUS_HEADROOM,
  createFootstepResolver,
  mapEfxToWebAudio,
  normalizeTextureBasename,
} from '../public/native/audio-zones.mjs';

import {
  FREE_UBO_SLOTS,
  HARDWARE_LIMITS,
  MAX_TEXTURE_UNITS,
  MAX_UBO_BINDINGS,
  RENDER_GRAPH_PASSES,
  RENDER_GRAPH_SCHEMA_VERSION,
  RESERVED_UBO_RANGE,
  TEXTURE_UNITS,
  TEXTURE_UNIT_BY_RESOURCE,
  UBO_BINDINGS,
  UBO_BINDING_BY_NAME,
  validatePassBindings,
} from '../public/native/render-graph-slots.mjs';

// ---------------------------------------------------------------------------
// Deterministic Mulberry32 PRNG (no Math.random anywhere in this suite)
// ---------------------------------------------------------------------------
function makeRng(seed = 0x57310f01) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function randString(rng, alphabet, minLen, maxLen) {
  const len = randInt(rng, minLen, maxLen);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += alphabet[Math.floor(rng() * alphabet.length)];
  }
  return out;
}

const POISON_KEYS = Object.freeze([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  '__defineGetter__',
]);

const NUMERIC_EXTREMES = Object.freeze([
  0,
  -0,
  1,
  -1,
  0.5,
  -0.5,
  NaN,
  Infinity,
  -Infinity,
  Number.EPSILON,
  Number.MIN_VALUE,
  -Number.MIN_VALUE,
  Number.MAX_SAFE_INTEGER,
  Number.MIN_SAFE_INTEGER,
  Number.MAX_VALUE,
  -Number.MAX_VALUE,
  1e308,
  -1e308,
  0x7fffffff,
  0x80000000,
  1.5,
  -1.5,
  10000,
  -10000,
]);

const NON_OBJECTS = Object.freeze([
  null,
  undefined,
  true,
  false,
  0,
  -0,
  1,
  NaN,
  Infinity,
  -Infinity,
  0n,
  12345678901234567890n,
  '',
  'string',
  Symbol('sym'),
  () => {},
  [],
  new Date(0),
  /re/,
  new Map(),
  new Set(),
]);

const MALFORMED_UTF8_AND_NAMES = Object.freeze([
  '',
  '\0',
  '\u0000\u0001\u001f\u007f',
  '\ud800', // lone high surrogate
  '\udfff', // lone low surrogate
  'a\ud800b.jpg',
  'a\udfffb.tga',
  '\ud800\ud800.bmp',
  '\udc00\ud800.jpeg', // reversed surrogate pair
  'a\u202e.jpg', // RTL override
  'evil\u202egpj.exe',
  'a\u200b.jpg', // zero-width space
  'a\u0301.jpg', // combining acute accent
  '\ufeffshot.jpg', // BOM
  '\u017fcreenshots/a.jpg', // long s
  '\u0130.jpg', // Turkish dotted I
  '\u212a.jpg', // Kelvin sign
  '../shot.jpg',
  '..\\shot.jpg',
  'a..b.jpg',
  '..jpg',
  '.jpg',
  'a/.jpg',
  '/swg/screenshots/a.jpg',
  '/SWG/SCREENSHOTS/a.JPG',
  '/swg/screenshots/a\0b.jpg',
  '/swg/screenshots/a\r\n.jpg',
  '/swg/screenshots/%2e%2e/a.jpg',
  '/swg/screenshots/..%2fa.jpg',
  '/swg/screenshots/CON.jpg',
  '/swg/screenshots/NUL.bmp',
  '/swg/screenshots/\uff0e\uff0e/a.jpg', // fullwidth dots
  '/swg/screenshots/\uff0fa.jpg', // fullwidth slash
  '__proto__.jpg',
  'constructor.tga',
  'prototype.bmp',
  'a.'.repeat(100) + 'jpg',
  'a'.repeat(1024) + '.jpg',
  'a.' + 'j'.repeat(1024),
  'dir/'.repeat(500) + 'shot.jpg',
  'dir\\'.repeat(500) + 'shot.tga',
]);

const SAFE_BASENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(tga|bmp|jpe?g)$/i;
const ALLOWED_MIMES = new Set(Object.values(SCREENSHOT_MIME_TYPES));

function makeObjectWithKey(key, value) {
  const obj = {};
  Object.defineProperty(obj, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
  return obj;
}

function makeThrowingGetterObject(keys) {
  const obj = {};
  for (const key of keys) {
    Object.defineProperty(obj, key, {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error(`throwing getter on ${String(key)}`);
      },
    });
  }
  return obj;
}

function makeFakeDom() {
  const clicks = [];
  const revoked = [];
  const blobs = [];
  const doc = {
    createElement(tag) {
      return {
        tag,
        href: '',
        download: '',
        rel: '',
        hidden: false,
        style: {},
        click() {
          clicks.push({ href: this.href, download: this.download, rel: this.rel });
        },
      };
    },
  };
  const url = {
    createObjectURL(blob) {
      const id = `blob:w10/${blobs.length}`;
      blobs.push({ id, blob });
      return id;
    },
    revokeObjectURL(id) {
      revoked.push(id);
    },
  };
  class FakeBlob {
    constructor(parts, opts) {
      this.parts = parts;
      this.type = opts?.type ?? '';
      this.size = parts.reduce((acc, p) => acc + p.byteLength, 0);
    }
  }
  return { doc, url, Blob: FakeBlob, clicks, revoked, blobs };
}

function isProtoClean() {
  for (const k of POISON_KEYS) {
    if (k === 'toString' || k === 'valueOf' || k === 'hasOwnProperty' || k === 'constructor' || k === '__defineGetter__' || k === '__proto__') {
      continue;
    }
    if (Object.hasOwn(Object.prototype, k)) return false;
  }
  return Object.prototype.polluted === undefined && !Object.hasOwn(Object.prototype, 'polluted');
}

// ===========================================================================
// 1. public/native/screenshots.mjs
// ===========================================================================

test('screenshots: deterministic fuzz on path, mime, and sanitizeDownloadName with malformed UTF-8 and huge strings', () => {
  const rng = makeRng(0x10a001);
  const alphabet = 'abcXYZ0123456789._-/\\\0\r\n %:\ud800\udfff\u202e\u200b\u0301\u017f\uff0e\uff0f';

  const bugRe = /\.\.(tga|bmp|jpe?g)$/i;
  // Fixed adversarial corpus + non-object inputs.
  for (const input of [...MALFORMED_UTF8_AND_NAMES, ...NON_OBJECTS]) {
    const isOk = isScreenshotPath(input);
    assert.equal(typeof isOk, 'boolean');
    const mime = screenshotMimeType(input);
    if (isOk) {
      assert.ok(ALLOWED_MIMES.has(mime), `accepted path missing valid mime: ${String(input)}`);
    } else {
      assert.equal(mime, null);
    }
    const sanitized = sanitizeDownloadName(input);
    if (sanitized !== null) {
      assert.equal(typeof sanitized, 'string');
      assert.ok(SAFE_BASENAME_RE.test(sanitized), `unsafe sanitized name: ${sanitized}`);
      if (sanitized.includes('..')) {
        // Real bug characterization (screenshots.mjs:51-54): .slice(0, 128) runs AFTER
        // .replace(/[._-]+$/, ''), so a dot at index 127 stays and becomes '..<ext>'.
        assert.ok(bugRe.test(sanitized), `unexpected '..' in sanitized name: ${sanitized}`);
        assert.equal(sanitized.slice(0, sanitized.lastIndexOf('.')).length, 128);
      }
      assert.ok(!sanitized.includes('\0'));
      assert.ok(!sanitized.includes('/'));
      assert.ok(!sanitized.includes('\\'));
    }
  }

  // Exact minimal repro of the screenshots.mjs:51-54 trailing-dot truncation bug.
  assert.equal(sanitizeDownloadName('a'.repeat(127) + '.a.jpg'), 'a'.repeat(127) + '..jpg');
  assert.equal(isScreenshotPath('/swg/screenshots/' + sanitizeDownloadName('a'.repeat(127) + '.a.jpg')), false);

  // Huge strings (200 KiB) should complete quickly and stay bounded.
  const hugeStem = 'A'.repeat(200_000);
  const hugePath = `/swg/screenshots/${hugeStem}.jpg`;
  const t0 = performance.now();
  assert.equal(isScreenshotPath(hugePath), false);
  assert.equal(screenshotMimeType(hugePath), null);
  const hugeSanitized = sanitizeDownloadName(hugePath);
  assert.equal(hugeSanitized, `${'A'.repeat(128)}.jpg`);
  assert.ok(performance.now() - t0 < 500, 'huge string sanitization took too long');

  const hugeBadDots = '/swg/screenshots/' + '..'.repeat(100_000) + '.tga';
  assert.equal(sanitizeDownloadName(hugeBadDots), null);

  const hugeMixed = '/swg/screenshots/' + 'a!'.repeat(50_000) + '.jpeg';
  const hugeMixedOut = sanitizeDownloadName(hugeMixed);
  assert.ok(hugeMixedOut !== null && SAFE_BASENAME_RE.test(hugeMixedOut));

  // 2500 randomized fuzz iterations.
  const prefixes = ['', '/swg/screenshots/', '/SWG/SCREENSHOTS/', '/swg/screenshots/../', '/other/', 'screenshots/'];
  const exts = ['', '.jpg', '.JPG', '.jpeg', '.tga', '.bmp', '.png', '.svg', '.html', '.jpg\0.png', '.jpe'];
  for (let i = 0; i < 2500; i++) {
    const mode = i % 5;
    let candidate;
    if (mode === 0) {
      candidate = pick(rng, prefixes) + randString(rng, alphabet, 0, 140) + pick(rng, exts);
    } else if (mode === 1) {
      candidate = pick(rng, NON_OBJECTS);
    } else if (mode === 2) {
      candidate = { toString() { throw new Error('boom'); }, valueOf() { throw new Error('boom'); } };
    } else if (mode === 3) {
      candidate = pick(rng, prefixes) + pick(rng, POISON_KEYS) + pick(rng, exts);
    } else {
      candidate = '/swg/screenshots/' + randString(rng, 'azAZ09._-', 1, 132) + pick(rng, ['.jpg', '.jpeg', '.tga', '.bmp']);
    }
    const ok = isScreenshotPath(candidate);
    const mime = screenshotMimeType(candidate);
    assert.equal(ok, mime !== null);
    if (ok) {
      assert.equal(typeof candidate, 'string');
      assert.ok(ALLOWED_MIMES.has(mime));
      assert.ok(!candidate.includes('\0'));
      assert.ok(!candidate.includes('..'));
      assert.ok(!candidate.includes('\\'));
    }
    const name = sanitizeDownloadName(candidate);
    if (name !== null) {
      assert.ok(SAFE_BASENAME_RE.test(name), `iteration ${i} produced unsafe name: ${name}`);
      if (name.includes('..')) {
        assert.ok(bugRe.test(name), `iteration ${i} produced unexpected '..': ${name}`);
        assert.equal(name.slice(0, name.lastIndexOf('.')).length, 128);
      }
    }
  }
  assert.ok(isProtoClean());
});

test('screenshots: exporter option validation, numeric extremes, and non-object/typed-array data fuzz', () => {
  for (const bad of [NaN, Infinity, -Infinity, -1, 1.5, '32', null, Symbol('x')]) {
    assert.throws(() => createScreenshotExporter({ maxHistory: bad }), RangeError);
  }
  for (const bad of [NaN, Infinity, -Infinity, 0, -0, -1, 1.5, '64', null, Symbol('x')]) {
    assert.throws(() => createScreenshotExporter({ maxBytes: bad }), RangeError);
  }
  for (const bad of [null, 123, 'fn', {}, []]) {
    assert.throws(() => createScreenshotExporter({ onCapture: bad }), TypeError);
  }

  // -0 is a valid non-negative integer for maxHistory (acts as 0).
  const zeroDom = makeFakeDom();
  const zeroExp = createScreenshotExporter({
    maxHistory: -0,
    maxBytes: Number.MAX_SAFE_INTEGER,
    revokeDelayMs: -0,
    ...zeroDom,
  });
  const e0 = zeroExp.capture('/swg/screenshots/negzero.jpg', new Uint8Array([1, 2, 3]));
  assert.equal(e0?.bytes, 3);
  assert.equal(zeroExp.getHistory().length, 0);

  // revokeDelayMs extremes (NaN, Infinity, -Infinity, -0, huge, throwing valueOf).
  for (const delay of [...NUMERIC_EXTREMES, 'abc', Symbol('d'), { valueOf() { throw new Error('val boom'); } }]) {
    const dom = makeFakeDom();
    const exp = createScreenshotExporter({
      revokeDelayMs: delay,
      document: dom.doc,
      url: dom.url,
      Blob: dom.Blob,
    });
    const entry = exp.capture('/swg/screenshots/delay.tga', new Uint8Array([9]));
    assert.equal(entry?.downloaded, true);
    assert.equal(entry?.bytes, 1);
  }

  // Non-object and exotic buffer/view data inputs.
  const exp = createScreenshotExporter({ autoDownload: false, maxBytes: 128 });
  const detachedBuf = new ArrayBuffer(16);
  const detachedView = new Uint8Array(detachedBuf);
  structuredClone(detachedBuf, { transfer: [detachedBuf] });
  assert.equal(detachedBuf.detached, true);

  for (const data of [
    ...NON_OBJECTS,
    new Uint8Array(0),
    new Uint8Array(129),
    detachedBuf,
    detachedView,
    new ArrayBuffer(0),
    new Proxy(new Uint8Array(4), {
      get() { throw new Error('proxy trap'); },
    }),
  ]) {
    assert.equal(exp.capture('/swg/screenshots/bad.bmp', data), null);
  }

  // Valid view types (including SharedArrayBuffer and sliced DataView).
  const backing = new ArrayBuffer(16);
  new Uint8Array(backing).set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  assert.equal(exp.capture('/swg/screenshots/dv.jpg', new DataView(backing, 4, 8))?.bytes, 8);
  assert.equal(exp.capture('/swg/screenshots/i32.jpg', new Int32Array(backing, 0, 2))?.bytes, 8);
  assert.equal(exp.capture('/swg/screenshots/ab.bmp', backing)?.bytes, 16);
  if (typeof SharedArrayBuffer === 'function') {
    const sab = new SharedArrayBuffer(12);
    new Uint8Array(sab).fill(7);
    assert.equal(exp.capture('/swg/screenshots/sab.tga', sab)?.bytes, 12);
  }
  assert.equal(exp.getHistory().length, typeof SharedArrayBuffer === 'function' ? 4 : 3);
});

test('screenshots: throwing getters and buffer/view tampering characterization', () => {
  // Options throwing getter propagates cleanly.
  assert.throws(
    () => createScreenshotExporter(makeThrowingGetterObject(['maxHistory'])),
    /throwing getter on maxHistory/,
  );

  // Document throwing getter currently propagates out of capture() (reported finding).
  {
    const dom = makeFakeDom();
    const exp = createScreenshotExporter({
      document: makeThrowingGetterObject(['createElement']),
      url: dom.url,
      Blob: dom.Blob,
    });
    assert.throws(
      () => exp.capture('/swg/screenshots/docgetter.jpg', new Uint8Array([1, 2])),
      /throwing getter on createElement/,
    );
  }

  // Overridden byteLength getter that succeeds once then throws is safely snapshotted once (W10-MJS-CORE-FIX).
  {
    const u8 = new Uint8Array(4);
    let reads = 0;
    Object.defineProperty(u8, 'byteLength', {
      get() {
        reads++;
        if (reads === 1) return 4;
        throw new Error('byteLength getter boom');
      },
    });
    const exp = createScreenshotExporter({ autoDownload: false });
    const entry = exp.capture('/swg/screenshots/mutlen.jpg', u8);
    assert.equal(entry?.bytes, 4);
    assert.equal(reads, 1);
  }

  // attachToUserFs with throwing getter on onFileWritten is safely caught.
  {
    const exp = createScreenshotExporter({ autoDownload: false });
    const userFs = makeThrowingGetterObject(['onFileWritten']);
    const detach = exp.attachToUserFs(userFs);
    assert.equal(typeof detach, 'function');
    detach();
  }

  // attachToUserFs with Proxy whose getOwnPropertyDescriptor throws currently propagates (reported finding).
  {
    const exp = createScreenshotExporter({ autoDownload: false });
    const p = new Proxy({}, {
      getOwnPropertyDescriptor() { throw new Error('proxy descriptor boom'); },
    });
    assert.throws(() => exp.attachToUserFs(p), /proxy descriptor boom/);
  }
});

test('screenshots: re-entrant callbacks (onCapture, click buffer detach, readFile detach, proto setter)', () => {
  // 1. Re-entrant onCapture calling capture() once and clearHistory().
  {
    let nested = false;
    const exp = createScreenshotExporter({
      autoDownload: false,
      onCapture(entry) {
        assert.ok(Object.isFrozen(entry));
        if (!nested) {
          nested = true;
          exp.capture('/swg/screenshots/inner.jpg', new Uint8Array([5, 6]));
        }
      },
    });
    exp.capture('/swg/screenshots/outer.jpg', new Uint8Array([1, 2, 3]));
    assert.deepEqual(
      exp.getHistory().map((e) => e.filename),
      ['outer.jpg', 'inner.jpg'],
    );
    exp.clearHistory();
    assert.equal(exp.getHistory().length, 0);
  }

  // 2. Re-entrant anchor.click() detaching the input ArrayBuffer leaves downloaded=true but entry.bytes=0 (reported finding).
  {
    const buf = new ArrayBuffer(16);
    const u8 = new Uint8Array(buf);
    u8.fill(0xab);
    const dom = makeFakeDom();
    const origCreate = dom.doc.createElement;
    dom.doc.createElement = (tag) => {
      const el = origCreate(tag);
      el.click = () => {
        structuredClone(buf, { transfer: [buf] });
      };
      return el;
    };
    const exp = createScreenshotExporter({
      document: dom.doc,
      url: dom.url,
      Blob: dom.Blob,
    });
    const entry = exp.capture('/swg/screenshots/detach.jpg', u8);
    assert.equal(buf.detached, true);
    assert.equal(entry?.downloaded, true);
    assert.equal(entry?.bytes, 16);
  }

  // 3. Re-entrant detach() inside userFs.readFile during single-arg onFileWritten still completes in-flight capture (reported finding).
  {
    let detach;
    const userFs = {
      readFile() {
        detach();
        return new Uint8Array([1, 2, 3, 4]);
      },
    };
    const exp = createScreenshotExporter({ autoDownload: false });
    detach = exp.attachToUserFs(userFs);
    userFs.onFileWritten('screenshots/reent.jpg');
    assert.equal(exp.getHistory().length, 1);
    // detach() deleted the own onFileWritten property on userFs.
    assert.equal(userFs.onFileWritten, undefined);
  }

  // 4. Prototype accessor setter for onFileWritten: own shadowing property avoids mutating prototype and detach() restores cleanly (W10-MJS-CORE-FIX).
  {
    let backingSlot = null;
    const proto = {
      get onFileWritten() { return backingSlot; },
      set onFileWritten(v) { backingSlot = v; },
    };
    const userFs = Object.create(proto);
    const exp = createScreenshotExporter({ autoDownload: false });
    const detach = exp.attachToUserFs(userFs);
    const wrapped = userFs.onFileWritten;
    assert.equal(typeof wrapped, 'function');
    assert.equal(backingSlot, null);
    detach();
    assert.equal(userFs.onFileWritten, null);
    assert.equal(backingSlot, null);
    // Detached wrapper itself must still ignore new screenshots.
    wrapped('/swg/screenshots/ignored.jpg', new Uint8Array([1, 2]));
    assert.equal(exp.getHistory().length, 0);
  }

  // 5. Re-entrant onFileWritten calling itself and throwing previous handler still preserves capture without crashing.
  {
    let depth = 0;
    const userFs = {
      onFileWritten(p, d) {
        if (depth === 0) {
          depth++;
          this.onFileWritten('/swg/screenshots/nested_fs.tga', new Uint8Array([7, 8]));
          throw new Error('previous writer boom');
        }
        return 'ok';
      },
    };
    const exp = createScreenshotExporter({ autoDownload: false });
    const detach = exp.attachToUserFs(userFs);
    assert.throws(
      () => userFs.onFileWritten('/swg/screenshots/top_fs.tga', new Uint8Array([1, 2, 3])),
      /previous writer boom/,
    );
    assert.deepEqual(
      exp.getHistory().map((e) => e.filename),
      ['nested_fs.tga', 'top_fs.tga'],
    );
    detach();
  }
});

// ===========================================================================
// 2. public/native/audio-zones.mjs
// ===========================================================================

test('audio-zones: mapEfxToWebAudio fuzz over numeric extremes, poison keys, non-objects, and -0', () => {
  const rng = makeRng(0x20b002);
  const efxKeys = [
    'reflectionsGain',
    'lateReverbGain',
    'gainHF',
    'decayTime',
    'density',
    'diffusion',
    'airAbsorptionGainHF',
    'roomRolloffFactor',
  ];

  // Non-objects and poison-key objects.
  for (const input of [...NON_OBJECTS, ...POISON_KEYS.map((k) => makeObjectWithKey(k, 999))]) {
    const res = mapEfxToWebAudio(input, pick(rng, NUMERIC_EXTREMES), pick(rng, NUMERIC_EXTREMES));
    assert.ok(Number.isFinite(res.decayTime) && res.decayTime >= 0.1 && res.decayTime <= 20.0);
    assert.ok(Number.isFinite(res.density) && res.density >= 0 && res.density <= 1);
    assert.ok(Number.isFinite(res.diffusion) && res.diffusion >= 0 && res.diffusion <= 1);
    assert.ok(Number.isFinite(res.wetGain) && res.wetGain >= 0);
    assert.ok(Number.isFinite(res.earlyGain) && res.earlyGain >= 0);
    assert.ok(Number.isFinite(res.dryGain) && res.dryGain >= 0.35 && res.dryGain <= 1.0);
    assert.ok(Number.isFinite(res.lowpassHz) && res.lowpassHz >= 800 && res.lowpassHz <= 20000);
    assert.ok(Number.isFinite(res.airAbsorptionGainHF) && res.airAbsorptionGainHF >= 0.892 && res.airAbsorptionGainHF <= 1.0);
    assert.ok(Number.isFinite(res.roomRolloffFactor) && res.roomRolloffFactor >= 0 && res.roomRolloffFactor <= 10.0);
    assert.ok(Number.isFinite(res.rawTotalWet));
    assert.equal(typeof res.clippedLate, 'boolean');
  }

  // -0 preservation characterization (rawEarlyGain/rawLateGain/rawTotalWet retain -0 while clamped gains normalize to +0).
  const negZero = mapEfxToWebAudio({ reflectionsGain: -0, lateReverbGain: -0 }, -0, -0);
  assert.ok(Object.is(negZero.rawEarlyGain, -0));
  assert.ok(Object.is(negZero.rawLateGain, -0));
  assert.ok(Object.is(negZero.rawTotalWet, -0));
  assert.ok(Object.is(negZero.earlyGain, 0));
  assert.ok(Object.is(negZero.wetGain, 0));

  // Overflow protection on MAX_VALUE + MAX_VALUE.
  const overflow = mapEfxToWebAudio(
    { reflectionsGain: Number.MAX_VALUE, lateReverbGain: Number.MAX_VALUE },
    1.0,
    1.0,
  );
  assert.equal(overflow.rawTotalWet, Number.MAX_VALUE);
  assert.equal(overflow.wetGain, 1.0);
  assert.equal(overflow.earlyGain, 1.0);
  assert.equal(overflow.clippedLate, true);

  // 2000 randomized fuzz iterations.
  for (let i = 0; i < 2000; i++) {
    const efx = i % 7 === 0 ? Object.create(null) : {};
    for (const k of efxKeys) {
      if (rng() < 0.7) {
        efx[k] = rng() < 0.85 ? pick(rng, NUMERIC_EXTREMES) : pick(rng, NON_OBJECTS);
      }
    }
    if (rng() < 0.2) {
      Object.defineProperty(efx, pick(rng, POISON_KEYS), { value: 42, enumerable: true });
    }
    const g = rng() < 0.5 ? rng() * 2 - 0.5 : pick(rng, NUMERIC_EXTREMES);
    const cap = rng() < 0.5 ? rng() * 3 - 0.5 : pick(rng, NUMERIC_EXTREMES);
    const out = mapEfxToWebAudio(efx, g, cap);
    const safeCap = typeof cap === 'number' && Number.isFinite(cap) ? Math.max(0, cap) : DEFAULT_WET_BUS_CAP;
    assert.ok(Number.isFinite(out.wetGain) && out.wetGain >= 0 && out.wetGain <= safeCap);
    assert.ok(Number.isFinite(out.earlyGain) && out.earlyGain >= 0 && out.earlyGain <= safeCap);
    assert.ok(Number.isFinite(out.dryGain) && out.dryGain >= 0.35 && out.dryGain <= 1.0);
    assert.ok(Number.isFinite(out.lowpassHz) && out.lowpassHz >= 800 && out.lowpassHz <= 20000);
    assert.ok(Number.isFinite(out.decayTime) && out.decayTime >= 0.1 && out.decayTime <= 20.0);
    assert.ok(Number.isFinite(out.rawTotalWet));
    assert.equal(typeof out.clippedLate, 'boolean');
  }
  assert.ok(isProtoClean());
});

test('audio-zones: normalizeTextureBasename and createFootstepResolver fuzz with poison keys, sparse arrays, UTF-8, and huge strings', () => {
  const rng = makeRng(0x20b003);

  // Malformed paths and non-objects for normalizeTextureBasename.
  for (const input of [...MALFORMED_UTF8_AND_NAMES, ...NON_OBJECTS, { toString() { throw new Error('boom'); } }]) {
    const out = normalizeTextureBasename(input);
    assert.equal(typeof out, 'string');
    assert.ok(!out.includes('/'));
    assert.ok(!out.includes('\\'));
  }

  // Huge texture path stays fast and clean.
  const hugeTex = 'dir/'.repeat(50_000) + 'SAND_DUNES.DDS';
  const t0 = performance.now();
  assert.equal(normalizeTextureBasename(hugeTex), 'sand_dunes');
  assert.ok(performance.now() - t0 < 500);

  // Build adversarial footstep map with poison keys (via Object.defineProperty / JSON.parse).
  const poisonClasses = Object.create(null);
  for (const k of POISON_KEYS) {
    poisonClasses[k] = {
      acoustic_class: k,
      swg_sample_token: 'metal',
      swg_sample_wav_count: 4,
      steam_audio_material: 'metal',
      texture_prefixes: [`${k.toLowerCase()}_`],
      token_patterns: [k.toLowerCase()],
      exclude_substrings: ['armor_'],
      acoustic_material: { impact_gain: 1.0, pitch_jitter: 0.05, lowpass_hz: 12000 },
    };
  }
  poisonClasses.stone = {
    acoustic_class: 'stone',
    swg_sample_token: 'rock',
    swg_sample_wav_count: 8,
    steam_audio_material: 'brick_stone',
    texture_prefixes: ['stone_'],
    token_patterns: ['stone', 'rock'],
    exclude_substrings: ['ui_'],
    acoustic_material: { impact_gain: 0.98, pitch_jitter: 0.05, lowpass_hz: 14000 },
  };
  const poisonAliases = JSON.parse('{"__proto__":"stone","constructor":"prototype","toString":"stone"}');
  const poisonPrefixLookup = JSON.parse('{"__proto__":"stone","sand_":"nonexistent","":"stone"}');

  // Sparse array of moderate length (4096) in match_priority / prefixes must not crash.
  const sparsePriority = [];
  sparsePriority.length = 4096;
  sparsePriority[10] = 'stone';
  sparsePriority[20] = '__proto__';
  sparsePriority[30] = 123;
  sparsePriority[40] = null;

  const map = {
    match_priority: sparsePriority,
    fallback_surface: 'stone',
    interior_iff_surface_aliases: poisonAliases,
    prefix_lookup: poisonPrefixLookup,
    surface_classes: poisonClasses,
  };
  const resolver = createFootstepResolver(map);
  assert.equal(Object.getPrototypeOf(resolver.classes), null);
  assert.equal(Object.isFrozen(resolver.classes), true);

  // Poison names resolve without prototype pollution.
  assert.equal(resolver.resolveInteriorAlias('__proto__').surface, 'stone');
  assert.equal(resolver.resolveInteriorAlias('constructor').surface, 'prototype');
  assert.equal(resolver.resolveTexture('__proto___floor.dds').surface, '__proto__');
  assert.equal(resolver.resolveTexture('stone_wall.dds').surface, 'stone');
  assert.equal(resolver.resolveTexture('ui_stone_icon.dds').surface, 'stone'); // fallback

  // Mutating original map after creation does NOT affect resolver snapshot.
  sparsePriority[10] = 'destroyed';
  poisonClasses.stone.texture_prefixes.push('evil_');
  poisonClasses.stone.acoustic_material.impact_gain = 999;
  assert.equal(resolver.resolveTexture('evil_floor.dds').matchedBy, 'fallback');
  const s = resolver.sampleFootstep('stone', () => 0.5, 1.0, FOOTSTEP_BUS_HEADROOM);
  assert.ok(s.volume <= 1.0 && s.rawVolume < 2.0);

  // 1500 randomized resolveTexture / resolveInteriorAlias / sampleFootstep calls.
  for (let i = 0; i < 1500; i++) {
    const tex = i % 3 === 0
      ? pick(rng, MALFORMED_UTF8_AND_NAMES)
      : (i % 3 === 1 ? pick(rng, NON_OBJECTS) : randString(rng, 'stonemetal__\0/\\.\ud800', 0, 64));
    const r = resolver.resolveTexture(tex);
    assert.equal(typeof r.surface, 'string');
    assert.equal(typeof r.matchedBy, 'string');

    const a = resolver.resolveInteriorAlias(tex);
    assert.equal(typeof a.surface, 'string');
    assert.equal(typeof a.matchedBy, 'string');

    const surf = rng() < 0.7 ? pick(rng, [...POISON_KEYS, 'stone', 'missing']) : pick(rng, NON_OBJECTS);
    const vel = pick(rng, NUMERIC_EXTREMES);
    const extra = pick(rng, NUMERIC_EXTREMES);
    const sample = resolver.sampleFootstep(surf, () => pick(rng, NUMERIC_EXTREMES), vel, extra);
    assert.ok(Number.isFinite(sample.pitch) && sample.pitch >= 0.01);
    assert.ok(Number.isFinite(sample.volume) && sample.volume >= 0 && sample.volume <= 1.0);
    assert.ok(Number.isFinite(sample.lowpassHz) && sample.lowpassHz > 0);
    assert.ok(Number.isInteger(sample.variantIndex) && sample.variantIndex >= 1);
  }
  assert.ok(isProtoClean());
});

test('audio-zones: throwing getters, double-read array getter, and re-entrant rng callbacks', () => {
  // Throwing getter in efx propagates out of mapEfxToWebAudio (reported finding).
  assert.throws(
    () => mapEfxToWebAudio(makeThrowingGetterObject(['lateReverbGain'])),
    /throwing getter on lateReverbGain/,
  );

  // Throwing getter in footstepMap propagates out of createFootstepResolver (reported finding).
  assert.throws(
    () => createFootstepResolver(makeThrowingGetterObject(['match_priority'])),
    /throwing getter on match_priority/,
  );

  // Single-read fix in cloneLowerStringArray: element getter is read once (W10-MJS-CORE-FIX).
  {
    const arr = [];
    let reads = 0;
    Object.defineProperty(arr, 0, {
      enumerable: true,
      get() {
        reads++;
        return reads === 1 ? 'stone' : 123;
      },
    });
    const resolver = createFootstepResolver({
      surface_classes: {
        stone: { texture_prefixes: arr, acoustic_material: {} },
      },
    });
    assert.equal(resolver.resolveTexture('stone_floor.dds').surface, 'stone');
    assert.equal(reads, 1);
  }

  // Re-entrant rng calling resolver methods + throwing + returning extreme values.
  {
    const resolver = createFootstepResolver({
      match_priority: ['stone'],
      fallback_surface: 'stone',
      surface_classes: {
        stone: {
          acoustic_class: 'stone',
          swg_sample_token: 'rock',
          swg_sample_wav_count: Number.MAX_VALUE,
          steam_audio_material: 'brick_stone',
          texture_prefixes: ['stone_'],
          token_patterns: ['stone'],
          exclude_substrings: [],
          acoustic_material: {
            impact_gain: Number.MAX_VALUE,
            pitch_jitter: Number.MAX_VALUE,
            lowpass_hz: -0,
          },
        },
      },
    });
    let reentered = false;
    const rngValues = [NaN, Infinity, -Infinity, -999, 999, -0, '0.5', {}];
    let idx = 0;
    const out = resolver.sampleFootstep('stone', () => {
      if (!reentered) {
        reentered = true;
        resolver.resolveTexture('stone_floor.dds');
        resolver.resolveInteriorAlias('STONE');
        resolver.sampleFootstep('stone', () => { throw new Error('rng boom'); }, -0, -0);
      }
      const v = rngValues[idx++ % rngValues.length];
      return v;
    }, 1.0, 0.8);
    assert.equal(reentered, true);
    assert.ok(Number.isFinite(out.pitch) && out.pitch >= 0.01);
    assert.equal(out.volume, 1.0); // MAX_VALUE * 1.0 * 1.0 * 0.8 clamped to 1.0
    assert.equal(out.lowpassHz, 20000.0); // -0 <= 0 falls back to 20000
    assert.ok(Number.isFinite(out.variantIndex) && out.variantIndex >= 1);
  }
});

// ===========================================================================
// 3. public/native/render-graph-slots.mjs
// ===========================================================================

test('render-graph-slots: immutable exports and prototype-lookup hazard characterization', () => {
  assert.equal(RENDER_GRAPH_SCHEMA_VERSION, '2.0.0');
  assert.equal(MAX_TEXTURE_UNITS, 16);
  assert.equal(MAX_UBO_BINDINGS, 24);
  assert.deepEqual(RESERVED_UBO_RANGE, [0, 18]);
  assert.deepEqual(FREE_UBO_SLOTS, [19, 20, 21, 22, 23]);
  assert.equal(Object.isFrozen(HARDWARE_LIMITS), true);
  assert.equal(Object.isFrozen(TEXTURE_UNITS), true);
  assert.equal(Object.isFrozen(UBO_BINDINGS), true);
  assert.equal(Object.isFrozen(RENDER_GRAPH_PASSES), true);
  assert.equal(Object.isFrozen(TEXTURE_UNIT_BY_RESOURCE), true);
  assert.equal(Object.isFrozen(UBO_BINDING_BY_NAME), true);

  // Characterization: lookup maps inherit Object.prototype instead of Object.create(null) (reported finding).
  assert.equal(TEXTURE_UNIT_BY_RESOURCE['__proto__'], Object.prototype);
  assert.equal(typeof TEXTURE_UNIT_BY_RESOURCE['toString'], 'function');
  assert.equal(UBO_BINDING_BY_NAME['constructor'], Object);
  assert.equal(Object.hasOwn(TEXTURE_UNIT_BY_RESOURCE, '__proto__'), false);
  assert.equal(Object.hasOwn(UBO_BINDING_BY_NAME, 'constructor'), false);
});

test('render-graph-slots: deterministic fuzz on validatePassBindings (extremes, poison keys, sparse arrays, UTF-8, non-objects)', () => {
  const rng = makeRng(0x30c004);

  // Non-object passDef inputs (primitives, functions, arrays).
  for (const input of NON_OBJECTS.filter((v) => v === null || typeof v !== 'object' || Array.isArray(v))) {
    const res = validatePassBindings(input, pick(rng, [...NON_OBJECTS, { strictReservedUbos: true }]));
    assert.equal(res.ok, false);
    assert.equal(res.passId, null);
    assert.equal(res.errors[0].code, 'invalid-pass');
  }
  // Built-in non-plain objects (Date, RegExp, Map, Set) are treated as empty plain objects by isPlainObject.
  for (const builtIn of [new Date(0), /re/, new Map(), new Set()]) {
    const res = validatePassBindings(builtIn);
    assert.equal(res.ok, true);
    assert.equal(res.passId, null);
    assert.equal(res.errors.length, 0);
  }

  // -0 unit/binding, leading zero keys, and duplicate sampler-type characterization.
  {
    const negZeroRes = validatePassBindings({
      id: 'NegZero',
      textures: [{ unit: -0, samplerType: 'sampler2D', resource: 'mat_slot_0' }],
      ubos: [{ binding: -0, blockName: 'CsmParams' }],
    });
    assert.equal(negZeroRes.ok, true);

    // Leading zero input key '01' is accepted as unit 1 with zero warnings.
    const leadZero = validatePassBindings({
      id: 'LeadZero',
      inputs: { '01': 'mat_slot_1' },
    });
    assert.equal(leadZero.ok, true);
    assert.equal(leadZero.warnings.length, 0);

    // Collision between '0' and '00' is detected.
    const zeroCollide = validatePassBindings({
      id: 'ZeroCollide',
      inputs: { '0': 'mat_slot_0', '00': 'mat_slot_0' },
    });
    assert.equal(zeroCollide.ok, false);
    assert.ok(zeroCollide.errors.some((e) => e.code === 'texture-unit-collision' && e.unit === 0));

    // Duplicate sampler type in union triggers spurious sampler-type-conflict in sameTypeSet (reported finding).
    const dupSampler = validatePassBindings({
      id: 'DupSamplerUnion',
      textures: [
        { unit: 11, samplerType: 'sampler2D' },
        { unit: 11, samplerType: 'sampler2D|sampler2D' },
      ],
    });
    assert.equal(dupSampler.ok, false);
    assert.ok(dupSampler.errors.some((e) => e.code === 'texture-unit-collision'));
    assert.ok(dupSampler.errors.some((e) => e.code === 'sampler-type-conflict'));
  }

  // Sparse arrays capped at MAX_BINDING_SLOTS (256) with explicit truncation errors (W10-MJS-CORE-FIX).
  {
    const sparse = [];
    sparse.length = 2048;
    sparse[5] = { unit: 0, samplerType: 'sampler2D' };
    const res = validatePassBindings({ id: 'Sparse', textures: sparse, samplers: sparse, ubos: sparse });
    assert.equal(res.ok, false);
    assert.equal(res.errors.filter((e) => e.code === 'binding-list-truncated').length, 3);
    assert.ok(res.errors.length < 1000);
  }

  // Poison keys in inputs and huge strings in resource/blockName.
  {
    const inputs = Object.create(null);
    for (const k of POISON_KEYS) inputs[k] = 'mat_slot_0';
    inputs['9'.repeat(60)] = 'mat_slot_0';
    inputs['1e2'] = 'mat_slot_0';
    inputs['-1'] = 'mat_slot_0';
    inputs[' 0'] = 'mat_slot_0';
    const huge = 'X'.repeat(65_536);
    const res = validatePassBindings({
      id: huge,
      inputs,
      textures: [{ unit: 0, samplerType: 'sampler2D', resource: huge, name: huge }],
      ubos: [{ binding: 0, blockName: huge }],
    });
    assert.equal(res.ok, false);
    assert.equal(res.passId, huge);
    assert.ok(res.errors.some((e) => e.code === 'ubo-block-mismatch'));
    assert.ok(res.warnings.some((w) => w.code === 'resource-alias'));
  }

  // 2000 randomized fuzz passes.
  const samplerPool = [
    undefined,
    null,
    '',
    '   ',
    '|',
    '|||',
    'sampler2D',
    'samplerCube',
    'sampler2DShadow',
    'sampler2D|sampler2DShadow',
    'sampler2D|sampler2D',
    'sampler2D|samplerCube',
    'sampler3D',
    123,
    {},
    Symbol('s'),
    '\ud800',
  ];
  for (let i = 0; i < 2000; i++) {
    const pass = i % 5 === 0 ? Object.create(null) : {};
    pass.id = rng() < 0.7 ? pick(rng, [...MALFORMED_UTF8_AND_NAMES, `Pass_${i}`]) : pick(rng, NON_OBJECTS);

    if (rng() < 0.7) {
      const inputs = rng() < 0.5 ? Object.create(null) : {};
      const nKeys = randInt(rng, 0, 6);
      for (let j = 0; j < nKeys; j++) {
        const key = pick(rng, ['0', '00', '1', '8', '10', '11', '15', '16', '-0', '-1', '1e1', ...POISON_KEYS, '\ud800']);
        inputs[key] = rng() < 0.5
          ? pick(rng, [...MALFORMED_UTF8_AND_NAMES, ...NON_OBJECTS])
          : {
              name: pick(rng, [...MALFORMED_UTF8_AND_NAMES, null, 1]),
              resource: pick(rng, [...MALFORMED_UTF8_AND_NAMES, 'mat_slot_0', 'csm_atlas']),
              samplerType: pick(rng, samplerPool),
              glsl_type: pick(rng, samplerPool),
            };
      }
      pass.inputs = rng() < 0.9 ? inputs : pick(rng, NON_OBJECTS);
    }

    if (rng() < 0.7) {
      const len = randInt(rng, 0, 8);
      const arr = new Array(len);
      for (let j = 0; j < len; j++) {
        if (rng() < 0.2) continue; // sparse hole
        arr[j] = rng() < 0.85
          ? {
              unit: pick(rng, [...NUMERIC_EXTREMES, ...NON_OBJECTS]),
              composite_unit: pick(rng, [...NUMERIC_EXTREMES, ...NON_OBJECTS]),
              samplerType: pick(rng, samplerPool),
              glsl_type: pick(rng, samplerPool),
              resource: pick(rng, ['mat_slot_0', 'env_cube', 'csm_atlas', ...MALFORMED_UTF8_AND_NAMES, null]),
              shared_resource: pick(rng, ['scene_color', null, 42]),
              name: pick(rng, ['uTex', ...POISON_KEYS, null]),
            }
          : pick(rng, NON_OBJECTS);
      }
      if (rng() < 0.5) pass.textures = arr;
      else pass.samplers = arr;
    }

    if (rng() < 0.7) {
      const len = randInt(rng, 0, 8);
      const ubos = new Array(len);
      for (let j = 0; j < len; j++) {
        if (rng() < 0.2) continue; // sparse hole
        ubos[j] = rng() < 0.6
          ? {
              binding: pick(rng, [...NUMERIC_EXTREMES, ...NON_OBJECTS]),
              blockName: pick(rng, ['CsmParams', 'LightBlock', ...POISON_KEYS, ...MALFORMED_UTF8_AND_NAMES, null]),
              block_name: pick(rng, ['CsmParams', null, 99]),
            }
          : pick(rng, [...NUMERIC_EXTREMES, ...NON_OBJECTS]);
      }
      pass.ubos = rng() < 0.9 ? ubos : pick(rng, NON_OBJECTS);
    }

    const opts = rng() < 0.5 ? { strictReservedUbos: pick(rng, [true, false, 0, -0, NaN, 'yes', null]) } : pick(rng, NON_OBJECTS);
    const res = validatePassBindings(pass, opts);
    assert.equal(typeof res.ok, 'boolean');
    assert.equal(res.ok, res.errors.length === 0);
    assert.ok(Array.isArray(res.errors));
    assert.ok(Array.isArray(res.warnings));
    assert.ok(res.passId === null || typeof res.passId === 'string');
    for (const err of res.errors) {
      assert.equal(typeof err.code, 'string');
      assert.equal(typeof err.message, 'string');
    }
    for (const warn of res.warnings) {
      assert.equal(typeof warn.code, 'string');
      assert.equal(typeof warn.message, 'string');
    }
  }
  assert.ok(isProtoClean());
});

test('render-graph-slots: throwing getters and re-entrant mutating getters', () => {
  // Throwing getter on passDef.inputs propagates out of validatePassBindings (reported finding).
  assert.throws(
    () => validatePassBindings(makeThrowingGetterObject(['inputs'])),
    /throwing getter on inputs/,
  );

  // Throwing getter on options.strictReservedUbos propagates out of validatePassBindings (reported finding).
  assert.throws(
    () => validatePassBindings({ id: 'OptThrow' }, makeThrowingGetterObject(['strictReservedUbos'])),
    /throwing getter on strictReservedUbos/,
  );

  // Re-entrant getter mutating passDef.textures / options mid-validation does not crash.
  const opts = { strictReservedUbos: false };
  const pass = {
    textures: [{ unit: 0, samplerType: 'sampler2D' }],
    ubos: [19],
  };
  Object.defineProperty(pass, 'inputs', {
    enumerable: true,
    get() {
      pass.textures.push({ unit: 0, samplerType: 'sampler2D' });
      opts.strictReservedUbos = true;
      return { 1: 'mat_slot_1' };
    },
  });
  const res = validatePassBindings(pass, opts);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.code === 'texture-unit-collision' && e.unit === 0));
  // strictReservedUbos was captured before inputs getter ran, so UBO 19 stays a warning.
  assert.ok(res.warnings.some((w) => w.code === 'ubo-binding-unregistered' && w.binding === 19));
});
