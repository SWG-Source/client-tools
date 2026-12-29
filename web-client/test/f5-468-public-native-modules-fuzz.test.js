import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createHapticsController,
  MAX_HAPTIC_DURATION_MS,
} from '../public/native/haptics.mjs';

import {
  createScreenshotExporter,
} from '../public/native/screenshots.mjs';

import {
  mapEfxToWebAudio,
  createFootstepResolver,
} from '../public/native/audio-zones.mjs';


import {
  validatePassBindings,
} from '../public/native/render-graph-slots.mjs';

import {
  validateGraphV3,
} from '../public/native/render-graph-v3.mjs';

import {
  validateGraphV4,
} from '../public/native/render-graph-v4.mjs';

import {
  mat4Create,
  mat4PerspectiveGL,
  mat4LookAtRH,
  mat4Multiply,
  extractFrustumPlanes,
  extractFrustumCorners,
  HiZPyramid,
  projectAabbToScreenRect,
  testAabbHiZ,
  testDistanceCull,
  estimateSpherePixelDiameter,
  testSmallObjectCull,
  makeSortKey,
  cullSceneBatch,
  RENDER_PASS,
  BLEND_MODE,
} from '../public/native/frustum-hiz-cull.mjs';

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function trackUnhandledRejections() {
  const seen = [];
  const handler = (reason) => seen.push(reason);
  process.on('unhandledRejection', handler);
  return {
    seen,
    stop() {
      process.off('unhandledRejection', handler);
    },
  };
}

function makeCamera() {
  const proj = mat4Create();
  mat4PerspectiveGL(proj, Math.PI / 3, 16 / 9, 0.5, 1000);
  const view = mat4Create();
  mat4LookAtRH(view, [0, 0, 10], [0, 0, 0], [0, 1, 0]);
  const viewProj = mat4Create();
  mat4Multiply(viewProj, proj, view);
  return { pos: [0, 0, 10], viewProj, near: 0.5, far: 1000 };
}

test('haptics: null options, throwing getters, hostile length Proxy, Symbol/throwing clamp, TOCTOU, bounded activePads', () => {
  const tracker = trackUnhandledRejections();
  try {
    // Null/primitive options do not throw.
    for (const bad of [null, undefined, 42, 'x', true]) {
      const c = createHapticsController(bad);
      assert.equal(c.isSupported(), false);
      assert.deepEqual(c.stopAll(), { ok: true, stopped: 0 });
    }

    // Throwing getters on pad.connected, pad.vibrationActuator, actuator.effects, actuator.playEffect.
    const cThrow = createHapticsController({
      getGamepads: () => [
        { get connected() { throw new Error('conn-boom'); } },
        { connected: true, get vibrationActuator() { throw new Error('act-boom'); } },
        {
          connected: true,
          vibrationActuator: {
            playEffect() {},
            get effects() { throw new Error('fx-boom'); },
          },
        },
        {
          connected: true,
          vibrationActuator: {
            get playEffect() { throw new Error('pe-boom'); },
          },
        },
      ],
    });
    assert.equal(cThrow.isSupported(), false);
    assert.equal(cThrow.isSupported(0), false);
    assert.equal(cThrow.isSupported(1), false);
    assert.equal(cThrow.isSupported(2), false);
    assert.equal(cThrow.isSupported(3), false);
    assert.equal(cThrow.rumble().ok, false);

    // Hostile Proxy with huge length is capped (no hang).
    for (const method of ['isSupported', 'rumble']) {
      let reads = 0;
      const proxy = new Proxy({}, {
        get(_, prop) {
          if (prop === 'length') return 1e9;
          reads++;
          if (reads > 200) throw new Error(`unbounded-loop reads=${reads}`);
          return undefined;
        },
      });
      const cHuge = createHapticsController({ getGamepads: () => proxy });
      if (method === 'isSupported') {
        assert.equal(cHuge.isSupported(), false);
      } else {
        assert.deepEqual(cHuge.rumble(), { ok: false, reason: 'no-gamepad' });
      }
      assert.ok(reads <= 64, `${method} read ${reads} slots`);
    }

    // Symbol and throwing valueOf() magnitudes/duration clamp safely to min (0).
    let lastArgs = null;
    const goodPad = {
      connected: true,
      vibrationActuator: {
        effects: ['dual-rumble'],
        playEffect(type, params) {
          lastArgs = { type, ...params };
          return Promise.reject(new Error('ignored-rejection'));
        },
      },
    };
    const cClamp = createHapticsController({ getGamepads: () => [goodPad] });
    const rSym = cClamp.rumble(0, Symbol('w'), { valueOf() { throw new Error('s'); } }, Symbol('d'));
    assert.deepEqual(rSym, { ok: true, reason: 'ok' });
    assert.equal(lastArgs.weakMagnitude, 0);
    assert.equal(lastArgs.strongMagnitude, 0);
    assert.equal(lastArgs.duration, 0);

    // Throwing options getter on rumble({ ... }) does not throw.
    const rOpt = cClamp.rumble({
      get index() { throw new Error('idx'); },
      get weakMagnitude() { throw new Error('w'); },
      get strongMagnitude() { throw new Error('s'); },
      get durationMs() { throw new Error('d'); },
    });
    assert.equal(rOpt.ok, true);

    // TOCTOU: vibrationActuator flips to undefined on later read; rumble uses snapshot.
    let actReads = 0;
    const toctouPad = {
      connected: true,
      get vibrationActuator() {
        actReads++;
        if (actReads === 1) return goodPad.vibrationActuator;
        return undefined;
      },
    };
    const cToctou = createHapticsController({ getGamepads: () => [toctouPad] });
    assert.deepEqual(cToctou.rumble(0, 0.5, 0.5, 100), { ok: true, reason: 'ok' });

    // stopAll() survives throwing pad.connected / pad.vibrationActuator after rumble.
    let failNow = false;
    const flakyPad = {
      get connected() {
        if (failNow) throw new Error('disc-boom');
        return true;
      },
      get vibrationActuator() {
        if (failNow) throw new Error('act-boom');
        return goodPad.vibrationActuator;
      },
    };
    const cFlaky = createHapticsController({ getGamepads: () => [flakyPad], now: () => 1000 });
    assert.equal(cFlaky.rumble(0, 1, 1, MAX_HAPTIC_DURATION_MS).ok, true);
    failNow = true;
    assert.deepEqual(cFlaky.stopAll(), { ok: true, stopped: 0 });

    // Unbounded activePads Map growth is prevented when clock stalls / throws.
    const allPads = new Proxy({}, {
      get(_, p) {
        return p === 'length' ? 1 : goodPad;
      },
    });
    const cBound = createHapticsController({ getGamepads: () => allPads, now: () => 1000 });
    for (let i = 0; i < 500; i++) {
      cBound.rumble(i, 1, 1, MAX_HAPTIC_DURATION_MS);
    }
    const stopped = cBound.stopAll();
    assert.ok(stopped.stopped <= 64, `expected activePads <= 64, got ${stopped.stopped}`);
    assert.deepEqual(cBound.stopAll(), { ok: true, stopped: 0 });

    assert.deepEqual(tracker.seen, []);
  } finally {
    tracker.stop();
  }
});

test('screenshots: null options, throwing buffer getters, missing anchor.click, Symbol revokeDelayMs, frozen/readonly userFs', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tracker = trackUnhandledRejections();
  try {
    // Null options do not throw.
    const expNull = createScreenshotExporter(null);
    assert.deepEqual(expNull.getHistory(), []);

    // Uint8Array subclass with throwing .buffer getter returns null safely.
    class BadU8 extends Uint8Array {
      get buffer() {
        throw new Error('buf-boom');
      }
    }
    assert.equal(expNull.capture('/swg/screenshots/bad.tga', new BadU8([1, 2, 3])), null);

    // createElement returning null or object without click() returns downloaded=false and revokes URL.
    const revoked = [];
    for (const makeEl of [() => null, () => ({})]) {
      const exp = createScreenshotExporter({
        document: { createElement: makeEl },
        url: {
          createObjectURL: () => `blob:test/${revoked.length}`,
          revokeObjectURL: (u) => revoked.push(u),
        },
        Blob: class {},
        revokeDelayMs: Symbol('bad'),
      });
      const entry = exp.capture('/swg/screenshots/no_click.jpg', new Uint8Array([1, 2]));
      assert.equal(entry.downloaded, false);
    }
    t.mock.timers.tick(0);
    assert.equal(revoked.length, 2);

    // Non-extensible, frozen, inherited readonly, and throwing-getter userFs targets return safe no-op detach.
    const expFs = createScreenshotExporter({ autoDownload: false });
    const frozen = Object.freeze({});
    const nonExt = Object.preventExtensions({});
    const proto = {};
    Object.defineProperty(proto, 'onFileWritten', { value: () => {}, writable: false });
    const inheritedLocked = Object.create(proto);
    const throwingGetter = {
      get onFileWritten() {
        throw new Error('get-boom');
      },
    };
    const throwingSetter = {
      get onFileWritten() { return undefined; },
      set onFileWritten(_) { throw new Error('set-boom'); },
    };

    for (const target of [frozen, nonExt, inheritedLocked, throwingGetter, throwingSetter]) {
      const detach = expFs.attachToUserFs(target);
      assert.equal(typeof detach, 'function');
      assert.doesNotThrow(() => detach());
    }

    assert.deepEqual(tracker.seen, []);
  } finally {
    tracker.stop();
  }
});

test('audio-zones: TOCTOU getters, Infinity*0 volume NaN, Symbol surfaceName/priority/prefix_lookup, primitive acoustic_material', () => {
  // TOCTOU getters in mapEfxToWebAudio must never produce NaN outputs.
  let efxCall = 0;
  const efxRes = mapEfxToWebAudio({
    get reflectionsGain() { return ++efxCall === 1 ? 0.5 : NaN; },
    get lateReverbGain() { return ++efxCall === 3 ? 0.5 : NaN; },
    get gainHF() { return ++efxCall === 5 ? 0.5 : NaN; },
    get decayTime() { return ++efxCall === 7 ? 2.0 : NaN; },
    get density() { return ++efxCall === 9 ? 0.5 : NaN; },
    get diffusion() { return ++efxCall === 11 ? 0.5 : NaN; },
    get airAbsorptionGainHF() { return ++efxCall === 13 ? 0.95 : NaN; },
    get roomRolloffFactor() { return ++efxCall === 15 ? 1.0 : NaN; },
  });
  for (const [k, v] of Object.entries(efxRes)) {
    if (typeof v === 'number') {
      assert.ok(!Number.isNaN(v), `mapEfxToWebAudio.${k} was NaN`);
    }
  }

  // sampleFootstep Infinity * 0 must never produce NaN volume.
  const hugeResolver = createFootstepResolver({
    fallback_surface: 'stone',
    surface_classes: {
      stone: {
        acoustic_class: 'stone',
        swg_sample_token: 'st',
        steam_audio_material: 'stone',
        swg_sample_wav_count: 4,
        acoustic_material: {
          pitch_jitter: 0.05,
          impact_gain: Number.MAX_VALUE,
          lowpass_hz: 8000,
        },
      },
    },
  });
  const sHuge = hugeResolver.sampleFootstep('stone', () => 1.0, 1.0, 0.0);
  assert.equal(sHuge.volume, 0);
  assert.equal(sHuge.clipped, false);
  assert.ok(!Number.isNaN(sHuge.volume));

  // TOCTOU getters on acoustic_material must never yield NaN.
  let matCall = 0;
  const toctouResolver = createFootstepResolver({
    fallback_surface: 'stone',
    surface_classes: {
      stone: {
        acoustic_class: 'stone',
        swg_sample_token: 'st',
        steam_audio_material: 'stone',
        swg_sample_wav_count: 2,
        acoustic_material: {
          get pitch_jitter() { return ++matCall === 1 ? 0.1 : NaN; },
          get impact_gain() { return ++matCall === 3 ? 1.0 : NaN; },
          get lowpass_hz() { return ++matCall === 5 ? 4000 : NaN; },
        },
      },
    },
  });
  const sToctou = toctouResolver.sampleFootstep('stone', () => 0.5, 1.0, 0.8);
  assert.ok(Number.isFinite(sToctou.pitch));
  assert.ok(Number.isFinite(sToctou.volume));
  assert.ok(Number.isFinite(sToctou.lowpassHz));

  // Symbol surfaceName throws Error('Unknown footstep surface class: ...'), not TypeError.
  const emptyResolver = createFootstepResolver({ surface_classes: {} });
  assert.throws(
    () => emptyResolver.sampleFootstep(Symbol('bad')),
    (err) => err instanceof Error && !(err instanceof TypeError) && /Unknown footstep surface class/.test(err.message),
  );

  // Primitive acoustic_material is rejected cleanly.
  const primResolver = createFootstepResolver({
    fallback_surface: 'stone',
    surface_classes: { stone: { acoustic_material: 'not-an-object', acoustic_class: 'stone' } },
  });
  assert.throws(() => primResolver.sampleFootstep('stone'), /Unknown footstep surface class/);

  // Non-string match_priority and prefix_lookup values do not throw.
  const symResolver = createFootstepResolver({
    match_priority: [Symbol('p'), { toString() { throw new Error('boom'); } }, 'stone'],
    prefix_lookup: { st_: Symbol('lookup') },
    surface_classes: { stone: { texture_prefixes: ['rk_'] } },
  });
  assert.equal(symResolver.resolveTexture('rk_wall.dds').surface, 'stone');
  assert.equal(typeof symResolver.resolveTexture('st_wall.dds').matchedBy, 'string');
});

test('render-graph-slots: sameTypeSet detects duplicate-length mismatch conflict', () => {
  const res = validatePassBindings({
    id: 'P_DUP_MISMATCH',
    textures: [
      { unit: 11, samplerType: 'sampler2D|sampler2D', resource: 'csm_atlas' },
      { unit: 11, samplerType: 'sampler2D|sampler2DShadow', resource: 'csm_atlas' },
    ],
  });
  assert.equal(res.ok, false);
  assert.deepEqual(res.errors.map((e) => e.code), ['texture-unit-collision', 'sampler-type-conflict']);
});

test('render-graph-v3 and v4: reject unsafe integers, VRAM overflow, fractional vec4Slots, blank samplerTypes', () => {
  for (const [label, validate, isV4] of [
    ['v3', validateGraphV3, false],
    ['v4', validateGraphV4, true],
  ]) {
    assert.equal(validate().ok, true, `${label} built-in must pass`);

    // 1e308 UBO sizeBytes rejected.
    const hugeUbo = validate({
      uboBindings: [{
        binding: 0, blockName: 'Huge', layout: 'std140',
        sizeBytes: 1e308, vec4Slots: 1e308 / 16, status: 'active', aliasingMode: 'dedicated',
      }],
      passes: [],
      vramBudgets: {},
    });
    assert.equal(hugeUbo.ok, false, `${label} huge UBO sizeBytes`);
    assert.ok(hugeUbo.errors.some((e) => e.code === 'ubo-invalid-size'));

    // Fractional vec4Slots rejected.
    const fracSlots = validate({
      uboBindings: [{
        binding: 0, blockName: 'Frac', layout: 'std140',
        sizeBytes: 16, vec4Slots: 1.5, status: 'active', aliasingMode: 'dedicated',
      }],
      passes: [],
      vramBudgets: {},
    });
    assert.equal(fracSlots.ok, false, `${label} fractional vec4Slots`);
    assert.ok(fracSlots.errors.some((e) => e.code === 'ubo-size-mismatch'));

    // Blank samplerTypes element rejected.
    const blankSampler = validate({
      textureUnits: Array.from({ length: 16 }, (_, u) => ({
        unit: u, canonicalResource: `r${u}`, samplerTypes: u === 0 ? [''] : ['sampler2D'],
      })),
      passes: [],
      vramBudgets: {},
    });
    assert.equal(blankSampler.ok, false, `${label} blank samplerTypes`);
    assert.ok(blankSampler.errors.some((e) => e.code === 'texture-unit-invalid-sampler-types'));

    // Unsafe pass.order rejected.
    const hugeOrder = validate({
      passes: [{ id: 'P1', order: 1e308 }],
      vramBudgets: {},
    });
    assert.equal(hugeOrder.ok, false, `${label} unsafe pass.order`);
    assert.ok(hugeOrder.errors.some((e) => e.code === 'invalid-pass-order'));

    // VRAM target overflow (1e308 + 1e308 = Infinity) rejected.
    const extraV4 = isV4 ? { optionalV4IblBytes: 0, totalFullV4Bytes: Infinity } : {};
    const vramInf = validate({
      passes: [],
      vramBudgets: {
        huge: {
          width: 1e308, height: 1e308,
          coreHdrBytes: Infinity,
          optionalV2NextgenBytes: 0,
          optionalV3RtBytes: 0,
          optionalV3AssetBytes: 0,
          totalV3RtBytes: Infinity,
          totalFullV3Bytes: Infinity,
          ...extraV4,
          targets: [
            { name: 'a', tier: 'core', bytes: 1e308 },
            { name: 'b', tier: 'core', bytes: 1e308 },
          ],
        },
      },
    });
    assert.equal(vramInf.ok, false, `${label} VRAM Infinity`);
    assert.ok(vramInf.errors.some((e) => e.code === 'invalid-vram-dimensions'));
    assert.ok(vramInf.errors.some((e) => e.code === 'invalid-vram-target'));

    // VRAM safe-integer sum overflow (MAX_SAFE_INTEGER + MAX_SAFE_INTEGER) rejected.
    const max = Number.MAX_SAFE_INTEGER;
    const extraV4Safe = isV4 ? { optionalV4IblBytes: 0, totalFullV4Bytes: max + max } : {};
    const vramSafeOvf = validate({
      passes: [],
      vramBudgets: {
        ovf: {
          width: 1920, height: 1080,
          coreHdrBytes: max + max,
          optionalV2NextgenBytes: 0,
          optionalV3RtBytes: 0,
          optionalV3AssetBytes: 0,
          totalV3RtBytes: max + max,
          totalFullV3Bytes: max + max,
          ...extraV4Safe,
          targets: [
            { name: 'a', tier: 'core', bytes: max },
            { name: 'b', tier: 'core', bytes: max },
          ],
        },
      },
    });
    assert.equal(vramSafeOvf.ok, false, `${label} VRAM sum overflow`);
    assert.ok(vramSafeOvf.errors.some((e) => e.code === 'vram-sum-overflow'));
  }
});

test('frustum-hiz-cull: null options, degenerate LookAt/corners, NaN Hi-Z rebuild, inverted queryMaxDepth, overflow distance/diameter, makeSortKey fuzz', () => {
  const cam = makeCamera();

  // Null options do not throw.
  assert.ok(extractFrustumPlanes(cam.viewProj, null) instanceof Float64Array);
  assert.ok(new HiZPyramid(4, 4, null, null) instanceof HiZPyramid);
  assert.equal(typeof projectAabbToScreenRect(cam.viewProj, -1, -1, -1, 1, 1, 1, null).valid, 'boolean');
  assert.equal(typeof testAabbHiZ(new HiZPyramid(4, 4), cam.viewProj, -1, -1, -1, 1, 1, 1, null).occluded, 'boolean');
  assert.ok(Array.isArray(cullSceneBatch([], cam, null, null).visible));

  // mat4LookAtRH with extreme coordinates produces no NaNs.
  const viewExt = mat4Create();
  mat4LookAtRH(viewExt, [1e308, 0, 0], [-1e308, 0, 0], [0, 1, 0]);
  assert.ok([...viewExt].every((v) => !Number.isNaN(v)));

  // extractFrustumCorners on zero matrix returns finite corners.
  const corners = extractFrustumCorners(new Float64Array(16));
  assert.equal(corners.length, 8);
  assert.ok(corners.flat().every(Number.isFinite));

  // HiZPyramid rebuild skips NaN samples rather than poisoning higher mips.
  const buf = new Float32Array(16).fill(0.5);
  buf[0] = NaN;
  const hiz = new HiZPyramid(4, 4, buf);
  assert.equal(hiz.mips[hiz.levelCount - 1].data[0], 0.5);

  // All-NaN Hi-Z buffer reduces to farVal conservatively (1.0 standard, 0.0 reversed-Z).
  const hizAllNan = new HiZPyramid(4, 4, new Float32Array(16).fill(NaN));
  assert.equal(hizAllNan.mips[hizAllNan.levelCount - 1].data[0], 1.0);
  const hizAllNanRev = new HiZPyramid(4, 4, new Float32Array(16).fill(NaN), { reversedZ: true });
  assert.equal(hizAllNanRev.mips[hizAllNanRev.levelCount - 1].data[0], 0.0);

  // Inverted queryMaxDepth rect swaps bounds so samples >= 1.
  const qInv = hiz.queryMaxDepth(0.8, 0.8, 0.2, 0.2);
  assert.ok(qInv.samples >= 1);
  assert.ok(qInv.x0 <= qInv.x1 && qInv.y0 <= qInv.y1);
  assert.ok(Number.isFinite(qInv.depth));

  // testDistanceCull avoids distSq overflow on huge coordinates.
  const dHuge = testDistanceCull([0, 0, 0], 1e200, 0, 0, 0, 2e200);
  assert.equal(dHuge.culled, false);
  assert.ok(Number.isFinite(dHuge.distCenter));

  // estimateSpherePixelDiameter handles NaN radius, huge coords, and fovY > PI conservatively.
  const projPersp = { isOrtho: false, fovYRadians: Math.PI / 3, viewportHeightPx: 1080 };
  assert.equal(estimateSpherePixelDiameter([0, 0, 0], 0, 0, -10, NaN, projPersp), Infinity);
  assert.ok(Number.isFinite(estimateSpherePixelDiameter([0, 0, 0], 1e200, 0, 0, 1e199, projPersp)));
  const negFov = { isOrtho: false, fovYRadians: 2 * Math.PI - 0.5, viewportHeightPx: 1080 };
  assert.equal(estimateSpherePixelDiameter([0, 0, 0], 0, 0, -10, 5, negFov), Infinity);
  assert.equal(testSmallObjectCull([0, 0, 0], 0, 0, -10, 5, negFov, 1).culled, false);

  // makeSortKey handles missing/null args and non-integer/NaN/±Inf/Symbol fields cleanly.
  assert.equal(typeof makeSortKey(), 'bigint');
  assert.equal(typeof makeSortKey(null), 'bigint');
  const rng = makeRng(0xF5468);
  const badVals = [NaN, Infinity, -Infinity, 1.5, -2.9, 'abc', Symbol('x'), null, undefined, {}, -10, 2n];
  for (let i = 0; i < 200; i++) {
    const pick = () => badVals[Math.floor(rng() * badVals.length)];
    const key = makeSortKey({
      renderPass: pick(),
      blendMode: pick(),
      shaderId: pick(),
      materialId: pick(),
      lodLevel: pick(),
      depth24: pick(),
    });
    assert.equal(typeof key, 'bigint');
    assert.ok(key >= 0n && key <= 0xFFFFFFFFFFFFFFFFn);
  }

  // cullSceneBatch survives objects with NaN/fractional sort key fields.
  const batch = cullSceneBatch(
    [{
      id: 'nan-sort',
      cx: 0, cy: 0, cz: 0, radius: 1,
      renderPass: RENDER_PASS.OPAQUE,
      blendMode: BLEND_MODE.OPAQUE,
      shaderId: NaN,
      materialId: 1.5,
      lodLevel: Infinity,
    }],
    cam,
  );
  assert.equal(batch.visible.length, 1);
  assert.equal(typeof batch.visible[0].sortKey, 'bigint');
});
