import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HARDWARE_LIMITS,
  MAX_TEXTURE_UNITS,
  MAX_UBO_BINDINGS,
  TEXTURE_UNIT_BY_RESOURCE,
  UBO_BINDING_BY_NAME,
  validatePassBindings,
} from '../public/native/render-graph-slots.mjs';

import {
  FOOTSTEP_BUS_HEADROOM,
  createFootstepResolver,
  mapEfxToWebAudio,
  normalizeTextureBasename,
} from '../public/native/audio-zones.mjs';

import {
  createScreenshotExporter,
  isScreenshotPath,
  sanitizeDownloadName,
  screenshotMimeType,
} from '../public/native/screenshots.mjs';

// ---------------------------------------------------------------------------
// 1. render-graph-slots.mjs
// ---------------------------------------------------------------------------

test('render-graph-slots: caps huge sparse arrays for textures, samplers, and ubos with explicit truncation error', () => {
  const hugeLen = 10_000_000;
  const maxLen = 0xffffffff;

  const sparseTex = new Array(hugeLen);
  sparseTex[0] = { unit: 0, samplerType: 'sampler2D', resource: 'mat_slot_0' };
  const sparseSamp = new Array(maxLen);
  sparseSamp[0] = { composite_unit: 1, glsl_type: 'sampler2D', shared_resource: 'mat_slot_1' };
  const sparseUbo = new Array(maxLen);
  sparseUbo[0] = 0;

  const t0 = Date.now();
  const res = validatePassBindings({
    id: 'HugeSparse',
    textures: sparseTex,
    samplers: sparseSamp,
    ubos: sparseUbo,
  });
  const elapsedMs = Date.now() - t0;

  assert.ok(elapsedMs < 1000, `expected fast bounded validation, took ${elapsedMs}ms`);
  assert.equal(res.ok, false);

  const trunc = res.errors.filter((e) => e.code === 'binding-list-truncated');
  assert.equal(trunc.length, 3);
  assert.deepEqual(trunc.map((e) => e.field), ['textures', 'samplers', 'ubos']);
  assert.equal(trunc[0].length, hugeLen);
  assert.equal(trunc[1].length, maxLen);
  assert.equal(trunc[2].length, maxLen);
  for (const e of trunc) {
    assert.equal(e.maxSlots, 256);
    assert.match(e.message, /truncat/i);
  }
});

test('render-graph-slots: small sparse arrays still emit one explicit error per hole', () => {
  const tex = new Array(3);
  tex[1] = { unit: 0, samplerType: 'sampler2D', resource: 'mat_slot_0' };
  const samp = new Array(2);
  const ubo = new Array(2);
  ubo[1] = 0;

  const res = validatePassBindings({ id: 'SmallSparse', textures: tex, samplers: samp, ubos: ubo });
  assert.equal(res.ok, false);
  assert.equal(res.errors.length, 5);
  assert.equal(res.errors.some((e) => e.code === 'binding-list-truncated'), false);
});

test('render-graph-slots: safeStr guards hostile toStringTag and revoked Proxy without throwing', () => {
  const hostileTag = {
    toString() { throw new Error('toString boom'); },
    valueOf() { throw new Error('valueOf boom'); },
    get [Symbol.toStringTag]() { throw new Error('toStringTag boom'); },
  };
  const { proxy: revokedProxy, revoke } = Proxy.revocable({}, {});
  revoke();

  const res = validatePassBindings({
    id: 'HostileValues',
    textures: [{ unit: hostileTag }, { unit: revokedProxy }],
    samplers: [{ unit: 0, samplerType: hostileTag }],
    ubos: [{ binding: hostileTag }, revokedProxy],
  });

  assert.equal(res.ok, false);
  assert.equal(res.errors.length, 5);
  for (const e of res.errors) {
    assert.equal(typeof e.message, 'string');
    assert.ok(e.message.includes('[unprintable]'), `expected [unprintable] in "${e.message}"`);
  }
});

test('render-graph-slots: normalizes -0 to +0 on validator error and warning objects', () => {
  const res = validatePassBindings({
    id: 'NegZeroNormalize',
    textures: [
      { unit: -0, samplerType: 'samplerCube', resource: 'alias_zero' },
      { unit: 0, samplerType: 'sampler2D', resource: 'mat_slot_0' },
      -0,
    ],
    samplers: [-0],
    ubos: [
      { binding: -0, blockName: 'WrongBlock' },
      { binding: 0, blockName: 'CsmParams' },
      -0,
    ],
  });

  assert.equal(res.ok, false);
  assert.ok(res.errors.length >= 6);
  assert.ok(res.warnings.length >= 1);

  for (const e of res.errors) {
    if ('unit' in e && typeof e.unit === 'number') {
      assert.equal(Object.is(e.unit, -0), false, `error ${e.code} leaked -0 unit`);
    }
    if ('binding' in e && typeof e.binding === 'number') {
      assert.equal(Object.is(e.binding, -0), false, `error ${e.code} leaked -0 binding`);
    }
  }
  for (const w of res.warnings) {
    if ('unit' in w && typeof w.unit === 'number') {
      assert.equal(Object.is(w.unit, -0), false, `warning ${w.code} leaked -0 unit`);
    }
    if ('binding' in w && typeof w.binding === 'number') {
      assert.equal(Object.is(w.binding, -0), false, `warning ${w.code} leaked -0 binding`);
    }
  }

  // Preserved invariants
  assert.equal(Object.getPrototypeOf(TEXTURE_UNIT_BY_RESOURCE), Object.prototype);
  assert.equal(Object.getPrototypeOf(UBO_BINDING_BY_NAME), Object.prototype);
  assert.equal(HARDWARE_LIMITS.maxTextureImageUnitsGuaranteed, MAX_TEXTURE_UNITS);
  assert.equal(HARDWARE_LIMITS.maxUboBindingsWebgl2Min, MAX_UBO_BINDINGS);
});

// ---------------------------------------------------------------------------
// 2. audio-zones.mjs
// ---------------------------------------------------------------------------

test('audio-zones: cloneStringArray and cloneLowerStringArray skip huge sparse arrays and read each index once', () => {
  const sparsePriority = new Array(10_000_000);
  sparsePriority[5_000_000] = 'Metal';
  sparsePriority.extra = 'ignored_expando';

  let prefixReads = 0;
  const sparsePrefixes = new Array(0xffffffff);
  Object.defineProperty(sparsePrefixes, 0, {
    enumerable: true,
    configurable: true,
    get() {
      prefixReads += 1;
      return 'MET_';
    },
  });

  let excludeReads = 0;
  const sparseExcludes = new Array(10_000_000);
  Object.defineProperty(sparseExcludes, 42, {
    enumerable: true,
    configurable: true,
    get() {
      excludeReads += 1;
      return 'UI_';
    },
  });

  let tokenReads = 0;
  const sparseTokens = new Array(10_000_000);
  Object.defineProperty(sparseTokens, 7, {
    enumerable: true,
    configurable: true,
    get() {
      tokenReads += 1;
      return 'PLATE';
    },
  });

  // Also ensure a TOCTOU getter that returns string once then non-string does not throw.
  let flip = 0;
  const flakyPrefixes = [];
  Object.defineProperty(flakyPrefixes, 0, {
    enumerable: true,
    configurable: true,
    get() {
      flip += 1;
      return flip === 1 ? 'FLAKY_' : 12345;
    },
  });

  const t0 = Date.now();
  const resolver = createFootstepResolver({
    fallback_surface: 'Stone',
    match_priority: sparsePriority,
    surface_classes: {
      metal: {
        acoustic_class: 'metal',
        swg_sample_token: 'metal',
        steam_audio_material: 'metal',
        swg_sample_wav_count: 4,
        texture_prefixes: sparsePrefixes,
        exclude_substrings: sparseExcludes,
        token_patterns: sparseTokens,
        acoustic_material: { impact_gain: 1.0 },
      },
      flaky: {
        texture_prefixes: flakyPrefixes,
      },
    },
  });
  const elapsedMs = Date.now() - t0;

  assert.ok(elapsedMs < 1000, `expected O(present) sparse array handling, took ${elapsedMs}ms`);
  assert.equal(prefixReads, 1);
  assert.equal(excludeReads, 1);
  assert.equal(tokenReads, 1);
  assert.equal(flip, 1);

  assert.equal(resolver.fallback, 'Stone'); // verbatim casing preserved
  assert.deepEqual(resolver.resolveTexture('met_floor.dds'), { surface: 'metal', matchedBy: 'prefix:met_' });
  assert.deepEqual(resolver.resolveTexture('met_ui_icon.dds'), { surface: 'Stone', matchedBy: 'fallback' });
  assert.deepEqual(resolver.resolveTexture('heavy_plate.dds'), { surface: 'metal', matchedBy: 'token:plate' });
});

test('audio-zones: sampleFootstep clamps finite-overflow rawVolume to Number.MAX_VALUE', () => {
  const resolver = createFootstepResolver({
    fallback_surface: 'boom',
    surface_classes: {
      boom: {
        acoustic_class: 'boom',
        swg_sample_token: 'b',
        steam_audio_material: 'b',
        swg_sample_wav_count: 2 ** 31,
        acoustic_material: { impact_gain: Number.MAX_VALUE, pitch_jitter: 0.0, lowpass_hz: 8000 },
      },
    },
  });

  const step = resolver.sampleFootstep('boom', () => 1.0, 1.0, FOOTSTEP_BUS_HEADROOM);
  assert.equal(Number.isFinite(step.rawVolume), true);
  assert.equal(step.rawVolume, Number.MAX_VALUE);
  assert.equal(step.volume, 1.0);
  assert.equal(step.clipped, true);
  assert.equal(step.unscaledWouldClip, true);

  // headroom=0 still yields volume=0, clipped=false
  const muted = resolver.sampleFootstep('boom', () => 1.0, 1.0, 0.0);
  assert.equal(muted.rawVolume, Number.MAX_VALUE);
  assert.equal(muted.volume, 0.0);
  assert.equal(muted.clipped, false);
  assert.equal(muted.unscaledWouldClip, true);

  // wavCount = 2**31 stays non-wrapping
  const mid = resolver.sampleFootstep('boom', () => 0.5, 1.0);
  assert.equal(mid.variantIndex, 1073741825);
});

test('audio-zones: prefix_lookup fallback checks isPlainObject(cls) consistently with match_priority', () => {
  const resolver = createFootstepResolver({
    fallback_surface: 'stone',
    match_priority: ['bad_arr', 'bad_str', 'stone'],
    prefix_lookup: {
      arr_: 'bad_arr',
      str_: 'bad_str',
      null_: 'bad_null',
      ok_: 'stone',
    },
    surface_classes: {
      bad_arr: [],
      bad_str: 'not-an-object',
      bad_null: null,
      stone: {
        acoustic_class: 'stone',
        swg_sample_token: 'st',
        steam_audio_material: 'rock',
        swg_sample_wav_count: 1,
        exclude_substrings: [],
        acoustic_material: { impact_gain: 0.9 },
      },
    },
  });

  assert.deepEqual(resolver.resolveTexture('arr_tile.dds'), { surface: 'stone', matchedBy: 'fallback' });
  assert.deepEqual(resolver.resolveTexture('str_tile.dds'), { surface: 'stone', matchedBy: 'fallback' });
  assert.deepEqual(resolver.resolveTexture('null_tile.dds'), { surface: 'stone', matchedBy: 'fallback' });
  assert.deepEqual(resolver.resolveTexture('ok_tile.dds'), { surface: 'stone', matchedBy: 'prefix-fallback:ok_' });

  // Preserved negative raw telemetry + basename behavior
  const negEfx = mapEfxToWebAudio({ reflectionsGain: -10, lateReverbGain: -20 }, 0.5, 1.0);
  assert.equal(negEfx.rawEarlyGain, -5);
  assert.equal(negEfx.rawLateGain, -10);
  assert.equal(normalizeTextureBasename('.dds'), '');
});

// ---------------------------------------------------------------------------
// 3. screenshots.mjs
// ---------------------------------------------------------------------------

function makeFakeDom(overrides = {}) {
  const revoked = [];
  const clicks = [];
  const blobs = [];
  const doc = overrides.document !== undefined ? overrides.document : {
    createElement(tag) {
      if (overrides.onCreateElement) return overrides.onCreateElement(tag);
      return {
        tag,
        href: '',
        download: '',
        rel: '',
        hidden: false,
        style: {},
        click() {
          if (overrides.onClick) return overrides.onClick(this);
          clicks.push({ tag: this.tag, href: this.href, download: this.download });
        },
      };
    },
  };
  const url = overrides.url !== undefined ? overrides.url : {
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
    }
  }
  return { doc, url, Blob: overrides.Blob !== undefined ? overrides.Blob : FakeBlob, revoked, clicks, blobs };
}

test('screenshots: attachToUserFs uses defineProperty for inherited get+set accessor without mutating prototype', () => {
  let protoValue = () => 'proto-orig';
  let protoSetterCalls = 0;
  const proto = {};
  Object.defineProperty(proto, 'onFileWritten', {
    configurable: true,
    enumerable: true,
    get() {
      return protoValue;
    },
    set(v) {
      protoSetterCalls += 1;
      protoValue = v;
    },
  });

  const child = Object.create(proto);
  const sibling = Object.create(proto);
  const captured = [];
  const exp = createScreenshotExporter({ autoDownload: false, onCapture: (e) => captured.push(e) });

  const detach = exp.attachToUserFs(child);
  assert.equal(protoSetterCalls, 0, 'prototype setter must NOT be invoked');
  assert.equal(Object.hasOwn(child, 'onFileWritten'), true, 'wrapper must live as own property');
  assert.equal(sibling.onFileWritten('/swg/screenshots/sib.jpg', new Uint8Array([1, 2])), 'proto-orig');
  assert.equal(captured.length, 0, 'sibling must not trigger child exporter');

  assert.equal(child.onFileWritten('/swg/screenshots/child.jpg', new Uint8Array([1, 2, 3])), 'proto-orig');
  assert.equal(captured.length, 1);

  detach();
  assert.equal(Object.hasOwn(child, 'onFileWritten'), false, 'detach must delete own shadowing property');
  assert.equal(protoSetterCalls, 0, 'detach must NOT invoke prototype setter');
  assert.equal(child.onFileWritten('/swg/screenshots/after.jpg', new Uint8Array([1, 2])), 'proto-orig');
  assert.equal(captured.length, 1);
});

test('screenshots: snapshotBytes handles throwing byteLength getter, TOCTOU byteLength, and resizable ArrayBuffer', () => {
  const dom = makeFakeDom();
  const exp = createScreenshotExporter({ document: dom.doc, url: dom.url, Blob: dom.Blob });

  // Throwing byteLength getter
  class ThrowLenU8 extends Uint8Array {
    get byteLength() {
      throw new Error('len-boom');
    }
  }
  assert.equal(exp.capture('/swg/screenshots/throw_len.jpg', new ThrowLenU8([1, 2, 3])), null);

  // TOCTOU byteLength getter returning inconsistent values on second read
  let reads = 0;
  class ToctouLenU8 extends Uint8Array {
    get byteLength() {
      reads += 1;
      return reads === 1 ? 3 : 999999;
    }
  }
  const entry = exp.capture('/swg/screenshots/toctou_len.bmp', new ToctouLenU8([1, 2, 3, 4]));
  assert.equal(reads, 1, 'byteLength must be read exactly once');
  assert.equal(entry.bytes, 3);
  assert.deepEqual([...dom.blobs[0].blob.parts[0]], [1, 2, 3]);

  // Resizable ArrayBuffer: valid, shrunk to zero, and detached
  const rab = new ArrayBuffer(4, { maxByteLength: 16 });
  const rabView = new Uint8Array(rab);
  rabView.set([0xde, 0xad, 0xbe, 0xef]);
  const eRab = exp.capture('/swg/screenshots/rab.tga', rabView);
  assert.equal(eRab.bytes, 4);
  rab.resize(0);
  assert.deepEqual([...dom.blobs[1].blob.parts[0]], [0xde, 0xad, 0xbe, 0xef]);
  assert.equal(exp.capture('/swg/screenshots/rab_empty.tga', rabView), null);
});

test('screenshots: options are read via Object.hasOwn (immune to Object.prototype pollution)', () => {
  const dom = makeFakeDom();
  const origAuto = Object.getOwnPropertyDescriptor(Object.prototype, 'autoDownload');
  const origMaxH = Object.getOwnPropertyDescriptor(Object.prototype, 'maxHistory');
  try {
    Object.defineProperty(Object.prototype, 'autoDownload', { value: false, configurable: true, writable: true });
    Object.defineProperty(Object.prototype, 'maxHistory', { value: 0, configurable: true, writable: true });

    const exp = createScreenshotExporter({ document: dom.doc, url: dom.url, Blob: dom.Blob });
    const entry = exp.capture('/swg/screenshots/proto_safe.jpg', new Uint8Array([1, 2]));
    assert.equal(entry.downloaded, true);
    assert.equal(exp.getHistory().length, 1);

    // Explicit own undefined still uses defaults.
    const expUndef = createScreenshotExporter({ maxHistory: undefined, autoDownload: undefined, document: dom.doc, url: dom.url, Blob: dom.Blob });
    const e2 = expUndef.capture('/swg/screenshots/undef_ok.bmp', new Uint8Array([3]));
    assert.equal(e2.downloaded, true);
    assert.equal(expUndef.getHistory().length, 1);
  } finally {
    if (origAuto) Object.defineProperty(Object.prototype, 'autoDownload', origAuto);
    else delete Object.prototype.autoDownload;
    if (origMaxH) Object.defineProperty(Object.prototype, 'maxHistory', origMaxH);
    else delete Object.prototype.maxHistory;
  }
});

test('screenshots: non-function DOM/URL/Blob values degrade safely; error path revokes immediately; throwing setTimeout guarded', (t) => {
  // Non-function doc.createElement, url.createObjectURL, Blob
  const badConfigs = [
    { document: { createElement: 'not-a-fn' }, url: makeFakeDom().url, Blob: makeFakeDom().Blob },
    { document: makeFakeDom().doc, url: { createObjectURL: 123 }, Blob: makeFakeDom().Blob },
    { document: makeFakeDom().doc, url: makeFakeDom().url, Blob: {} },
  ];
  for (const cfg of badConfigs) {
    const exp = createScreenshotExporter(cfg);
    assert.equal(exp.capture('/swg/screenshots/nonfn.jpg', new Uint8Array([1])).downloaded, false);
  }

  // Error path revokes immediately even with revokeDelayMs = 60000 (without ticking timers)
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const failDom = makeFakeDom({
    onClick() { throw new Error('click boom'); },
  });
  const failExp = createScreenshotExporter({
    document: failDom.doc,
    url: failDom.url,
    Blob: failDom.Blob,
    revokeDelayMs: 60_000,
  });
  assert.throws(() => failExp.capture('/swg/screenshots/immediate_revoke.jpg', new Uint8Array([1])), /click boom/);
  assert.deepEqual(failDom.revoked, ['blob:w10/0'], 'URL must be revoked immediately on error path');

  // Non-clickable anchor also revokes immediately without waiting 60s
  const noClickDom = makeFakeDom({ onCreateElement: () => ({}) });
  const noClickExp = createScreenshotExporter({
    document: noClickDom.doc,
    url: noClickDom.url,
    Blob: noClickDom.Blob,
    revokeDelayMs: 60_000,
  });
  assert.equal(noClickExp.capture('/swg/screenshots/no_click_imm.jpg', new Uint8Array([1])).downloaded, false);
  assert.deepEqual(noClickDom.revoked, ['blob:w10/0']);

  // Throwing setTimeout on success path is caught and falls back to immediate revoke
  const savedSetTimeout = globalThis.setTimeout;
  try {
    globalThis.setTimeout = () => { throw new Error('timer blocked'); };
    const timerDom = makeFakeDom();
    const timerExp = createScreenshotExporter({
      document: timerDom.doc,
      url: timerDom.url,
      Blob: timerDom.Blob,
      revokeDelayMs: 500,
    });
    const entry = timerExp.capture('/swg/screenshots/timer_throw.tga', new Uint8Array([9, 8]));
    assert.equal(entry.downloaded, true);
    assert.deepEqual(timerDom.revoked, ['blob:w10/0']);
  } finally {
    globalThis.setTimeout = savedSetTimeout;
  }

  // Preserved contracts: casing, Windows reserved names
  assert.equal(isScreenshotPath('/swg/screenshots/CON.jpg'), true);
  assert.equal(sanitizeDownloadName('Shot.JPG'), 'Shot.JPG');
  assert.equal(screenshotMimeType('/swg/screenshots/Shot.JPG'), 'image/jpeg');
});
