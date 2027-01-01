import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { attachArchiveCache } from '../public/native/opfs-import.mjs';
import {
  BLEND_MODE,
  CULL_INTERSECT,
  HiZPyramid,
  RENDER_PASS,
  decodeSortKey,
  extractFrustumPlanes,
  makeSortKey,
  mat4Create,
  mat4OrthoGL,
  packSortKeysBigUint64,
  projectAabbToScreenRect,
  testAabbFrustum,
  testPointFrustum,
  testSphereFrustum,
} from '../public/native/frustum-hiz-cull.mjs';
import {
  UBO_BINDINGS_V3,
  validateGraphV3,
} from '../public/native/render-graph-v3.mjs';
import {
  UBO_BINDINGS_V4,
  validateGraphV4,
} from '../public/native/render-graph-v4.mjs';
import { createFootstepResolver } from '../public/native/audio-zones.mjs';
import { parseOwnRoutes, summarizeRepo } from '../tools/native-repo-summary.mjs';
import { parseOwnMap } from '../tools/native-modules-check.mjs';
import { runGateRemotes } from '../tools/flywheel-remotes.mjs';
import { controller } from '../tools/native-browser.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const makeRow = (n) => ({
  id: n.toString(16).padStart(32, '0'),
  name: `arc_${n}.tre`,
  bytes: 64,
  sha256: n.toString(16).padStart(64, 'a'),
});

// ---------------------------------------------------------------------------
// 1. opfs-import.mjs: contract reverted to preserve f5-750 wasm64 i64 ABI
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// 2. frustum-hiz-cull.mjs
// ---------------------------------------------------------------------------

test('frustum-hiz-cull validates BigInt keys and avoids signed 32-bit shifts', () => {
  // Non-BigInt key validation
  for (const badKey of [0, 42, '123', null, undefined, {}, []]) {
    assert.throws(() => decodeSortKey(badKey), TypeError);
    assert.throws(() => packSortKeysBigUint64([{ sortKey: badKey }]), TypeError);
  }
  assert.throws(() => packSortKeysBigUint64(null), TypeError);

  // Hi-Z queryMaxDepth remains exact without signed 32-bit shift overflow
  const hiz = new HiZPyramid(7, 5, new Float32Array(35).fill(0.5));
  assert.equal(hiz.queryMaxDepth(0, 0, 1, 1, 32).depth, 0.5);
  assert.equal(hiz.queryMaxDepth(0, 0, 1, 1, 60).depth, 0.5);
});

// ---------------------------------------------------------------------------
// 3. render-graph-v3.mjs & render-graph-v4.mjs: stage_disjoint shared-pass check
// ---------------------------------------------------------------------------

test('render-graph v3 and v4 detect stage_disjoint UBO entries sharing a pass on the same binding slot', () => {
  const cloneUbo = (list) => list.map((e) => (Array.isArray(e.passes) ? { ...e, passes: [...e.passes] } : { ...e }));
  const uboV3 = cloneUbo(UBO_BINDINGS_V3);
  uboV3.push(
    { binding: 23, blockName: 'DisjointA', ownerModule: 'm', status: 'active', aliasingMode: 'stage_disjoint', layout: 'std140', sizeBytes: 16, vec4Slots: 1, passes: ['P02_CloudShadowMask'] },
    { binding: 23, blockName: 'DisjointB', ownerModule: 'm', status: 'active', aliasingMode: 'stage_disjoint', layout: 'std140', sizeBytes: 16, vec4Slots: 1, passes: ['P02_CloudShadowMask'] },
  );
  const resV3 = validateGraphV3({ uboBindings: uboV3 });
  assert.ok(
    resV3.errors.some((e) => e.code === 'ubo-slot-aliasing-conflict' && e.binding === 23 && e.passId === 'P02_CloudShadowMask'),
    `expected v3 ubo-slot-aliasing-conflict on slot 23, got ${JSON.stringify(resV3.errors)}`,
  );

  // Disjoint passes on slot 23 do not conflict
  const okV3 = cloneUbo(UBO_BINDINGS_V3);
  okV3.push(
    { binding: 23, blockName: 'DisjointOkA', ownerModule: 'm', status: 'active', aliasingMode: 'stage_disjoint', layout: 'std140', sizeBytes: 16, vec4Slots: 1, passes: ['P02_CloudShadowMask'] },
    { binding: 23, blockName: 'DisjointOkB', ownerModule: 'm', status: 'active', aliasingMode: 'stage_disjoint', layout: 'std140', sizeBytes: 16, vec4Slots: 1, passes: ['P06_Clouds_NightSky'] },
  );
  const resOkV3 = validateGraphV3({ uboBindings: okV3 });
  assert.equal(resOkV3.errors.some((e) => e.code === 'ubo-slot-aliasing-conflict' && e.binding === 23), false);

  const uboV4 = cloneUbo(UBO_BINDINGS_V4);
  uboV4.push(
    { binding: 23, blockName: 'DisjointA', ownerModule: 'm', status: 'active', aliasingMode: 'stage_disjoint', layout: 'std140', sizeBytes: 16, vec4Slots: 1, passes: ['P02_CloudShadowMask'] },
    { binding: 23, blockName: 'DisjointB', ownerModule: 'm', status: 'active', aliasingMode: 'stage_disjoint', layout: 'std140', sizeBytes: 16, vec4Slots: 1, passes: ['P02_CloudShadowMask'] },
  );
  const resV4 = validateGraphV4({ uboBindings: uboV4 });
  assert.ok(
    resV4.errors.some((e) => e.code === 'ubo-slot-aliasing-conflict' && e.binding === 23 && e.passId === 'P02_CloudShadowMask'),
    `expected v4 ubo-slot-aliasing-conflict on slot 23, got ${JSON.stringify(resV4.errors)}`,
  );
});

// ---------------------------------------------------------------------------
// 4. audio-zones.mjs
// ---------------------------------------------------------------------------

test('audio-zones ignores empty prefixes/tokens, lowercases config keys/patterns, and clamps negative impact_gain', () => {
  const resolver = createFootstepResolver({
    match_priority: ['EmptyRule', 'Metal'],
    fallback_surface: 'stone',
    interior_iff_surface_aliases: { IRON: 'metal' },
    prefix_lookup: { LEGACY_: 'metal' },
    surface_classes: {
      EmptyRule: {
        acoustic_class: 'emptyrule',
        swg_sample_token: 'metal',
        swg_sample_wav_count: 1,
        texture_prefixes: [''],
        token_patterns: [''],
        acoustic_material: { impact_gain: 1.0, pitch_jitter: 0.0, lowpass_hz: 12000 },
      },
      Metal: {
        acoustic_class: 'metal',
        swg_sample_token: 'metal',
        swg_sample_wav_count: 2,
        texture_prefixes: ['MTL_'],
        token_patterns: ['STEEL'],
        acoustic_material: { impact_gain: -2.5, pitch_jitter: 0.0, lowpass_hz: 12000 },
      },
      Stone: {
        acoustic_class: 'stone',
        swg_sample_token: 'rock',
        swg_sample_wav_count: 1,
        texture_prefixes: [],
        token_patterns: [],
        acoustic_material: { impact_gain: 0.5, pitch_jitter: 0.0, lowpass_hz: 10000 },
      },
    },
  });

  // Empty prefix/token in EmptyRule must NOT match; uppercase MTL_/STEEL/LEGACY_ must match
  assert.equal(resolver.resolveTexture('mtl_plate.dds').surface, 'metal');
  assert.equal(resolver.resolveTexture('floor_STEEL_01.dds').surface, 'metal');
  assert.equal(resolver.resolveTexture('LEGACY_beam.dds').surface, 'metal');
  assert.equal(resolver.resolveTexture('unknown_tex.dds').surface, 'stone');
  assert.equal(resolver.resolveInteriorAlias('IRON').surface, 'metal');
  assert.equal(resolver.resolveInteriorAlias('METAL').surface, 'metal');

  // Negative impact_gain clamps to 0.0
  const sample = resolver.sampleFootstep('metal', () => 0.5, 1.0, 0.8);
  assert.equal(sample.rawVolume, 0);
  assert.equal(sample.volume, 0);
});

// ---------------------------------------------------------------------------
// 5. pbr-profile.mjs
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 6. native-repo-summary.mjs & native-modules-check.mjs
// ---------------------------------------------------------------------------

test('OWN route parsers allow trailing commas and summarizeRepo requires ownRoutes.count > 0', (t) => {
  const src = `export const OWN = new Map([\n  ['/native/a.mjs', ['native/a.mjs', 'text/javascript',],],\n  ['/native/b.mjs', ['native/b.mjs', 'text/javascript']],\n]);`;
  assert.equal(parseOwnRoutes(src).entries.length, 2);
  assert.equal(parseOwnMap(src).entries.length, 2);

  const tmp = mkdtempSync(join(tmpdir(), 'w4-repo-summary-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  mkdirSync(join(tmp, 'lib'), { recursive: true });
  mkdirSync(join(tmp, 'public', 'native'), { recursive: true });
  mkdirSync(join(tmp, 'docs'), { recursive: true });
  writeFileSync(join(tmp, 'docs', 'README.md'), '# ok\n');
  writeFileSync(join(tmp, 'lib', 'native-app.js'), 'export const OWN = new Map([]);\n');
  const summary = summarizeRepo(tmp);
  assert.equal(summary.ownRoutes.present, true);
  assert.equal(summary.ownRoutes.count, 0);
  assert.equal(summary.checkOk, false);
});

// ---------------------------------------------------------------------------
// 7. flywheel-* git env sanitizers & flywheel-ship.mjs checks
// ---------------------------------------------------------------------------

test('flywheel scripts strip all GIT_CONFIG_* env vars and set GIT_CONFIG_NOSYSTEM=1', (t) => {
  for (const name of ['flywheel-doctor.mjs', 'flywheel-remotes.mjs', 'flywheel-ship.mjs', 'flywheel-summary.mjs']) {
    const src = readFileSync(join(REPO_ROOT, 'tools', name), 'utf8');
    assert.match(src, /GIT_CONFIG_NOSYSTEM\s*=\s*'1'/, `${name} must set GIT_CONFIG_NOSYSTEM='1'`);
    assert.match(src, /GIT_CONFIG_\(KEY\|VALUE\)_\\d\+/, `${name} must strip GIT_CONFIG_KEY_*/VALUE_*`);
    assert.match(src, /GIT_CONFIG_GLOBAL/, `${name} must strip GIT_CONFIG_GLOBAL`);
    assert.match(src, /GIT_CONFIG_COUNT/, `${name} must strip GIT_CONFIG_COUNT`);
  }

  // Runtime check: runGateRemotes ignores poisoned GIT_CONFIG_COUNT/KEY_0/VALUE_0 rewrite to upstream
  const base = mkdtempSync(join(tmpdir(), 'w4-remotes-env-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repo = join(base, 'repo');
  const emptyCfg = join(base, 'empty.cfg');
  writeFileSync(emptyCfg, '');
  const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: emptyCfg };
  spawnSync('git', ['init', '-q', '-b', 'main', repo], { env: gitEnv });
  spawnSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-q', '--allow-empty', '-m', 'init'], { env: gitEnv });
  spawnSync('git', ['-C', repo, 'remote', 'add', 'fork', 'https://git.invalid/Archive-Team/sample-project.git'], { env: gitEnv });

  const prev = {
    GIT_CONFIG_COUNT: process.env.GIT_CONFIG_COUNT,
    GIT_CONFIG_KEY_0: process.env.GIT_CONFIG_KEY_0,
    GIT_CONFIG_VALUE_0: process.env.GIT_CONFIG_VALUE_0,
  };
  process.env.GIT_CONFIG_COUNT = '1';
  process.env.GIT_CONFIG_KEY_0 = 'url.https://git.invalid/Central/sample-project.git.insteadOf';
  process.env.GIT_CONFIG_VALUE_0 = 'https://git.invalid/Archive-Team/sample-project.git';
  try {
    const res = runGateRemotes(repo);
    assert.equal(res.ok, true);
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

// ---------------------------------------------------------------------------
// 8. native-browser.mjs
// ---------------------------------------------------------------------------

test('native-browser rejects malformed JSON, non-object, oversized, and pipe errors while keeping controller reusable', async () => {
  function makeMockChild() {
    const child = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    const stdin = new EventEmitter();
    stdin.write = () => true;
    const stdout = new EventEmitter();
    stdout.setEncoding = () => stdout;
    child.stdio = [null, null, null, stdin, stdout];
    return { child, stdin, stdout };
  }

  // Invalid JSON frame rejects pending call without killing controller
  {
    const { child, stdout } = makeMockChild();
    const send = controller(child);
    const p = send('Test.op');
    stdout.emit('data', '{bad json\0');
    await assert.rejects(p, /JSON|Expected/);
  }

  // Non-object JSON frame rejects pending call
  {
    const { child, stdout } = makeMockChild();
    const send = controller(child);
    const p = send('Test.op');
    stdout.emit('data', '[1,2,3]\0');
    await assert.rejects(p, /Malformed Chromium control message/);
  }

  // Oversized frame rejects pending call and discards tail until NUL
  {
    const { child, stdout } = makeMockChild();
    const send = controller(child);
    const p = send('Test.op');
    stdout.emit('data', 'x'.repeat(16 * 1024 * 1024 + 1));
    await assert.rejects(p, /exceeded limit/);
    stdout.emit('data', 'tail\0');
  }

  // Pipe errors on stdio[3] and stdio[4] reject pending calls
  for (const idx of [3, 4]) {
    const { child } = makeMockChild();
    const send = controller(child);
    const p = send('Test.op');
    child.stdio[idx].emit('error', new Error(`pipe-${idx}-boom`));
    await assert.rejects(p, new RegExp(`pipe-${idx}-boom`));
  }
});
