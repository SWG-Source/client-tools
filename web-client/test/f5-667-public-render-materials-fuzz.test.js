import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

async function loadPublic(relPath) {
  const target = new URL(`../public/${relPath}`, import.meta.url).href;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === './three.module.js') {
        return { url: import.meta.resolve('three'), shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  try {
    return await import(target);
  } finally {
    hook.deregister();
  }
}

const { screenTracks } = await loadPublic('materials.js');
const { prepareRig, createActor } = await loadPublic('rig.js');
const { worldLandscape } = await loadPublic('world-landscape.js');

test('materials.js screenTracks guards null', () => {
  const st = screenTracks(async () => null);
  assert.doesNotThrow(() => st.add({}, null, 0));
  assert.doesNotThrow(() => st.add({}, undefined, 0));
  st.dispose();

});

test('rig.js rejects malformed tracks and non-finite dt/speed', () => {
  const rig = prepareRig(THREE, {
    joints: [{ pre: [0, 0, 0, 1], post: [0, 0, 0, 1], bind: [0, 0, 0, 1], parent: -1, t: [0, 0, 0] }],
    clips: {
      idle: {
        duration: 1,
        speed: 1,
        tracks: [
          { bone: 0, times: [0], values: [0, 0], offsets: [] },
          { bone: 0, times: [0], values: [0, 0, 0, 1], offsets: null },
        ],
      },
    },
  });
  assert.equal(rig.actions.idle.clip.tracks.length, 0);
  const actor = createActor(THREE, [], rig);
  assert.doesNotThrow(() => actor.animate(NaN, NaN));
  assert.doesNotThrow(() => actor.animate(-1, 5));
  actor.release();
});

test('world-landscape ignores NaN timestamps/positions', () => {
  const ac = new AbortController();
  let actions = 0;
  const wl = worldLandscape({
    THREE,
    scene: new THREE.Scene(),
    sun: new THREE.DirectionalLight(),
    hemi: new THREE.HemisphereLight(),
    ambient: new THREE.AmbientLight(),
    action: async () => { actions += 1; return {}; },
    texture: async () => null,
    resource: async () => null,
    anisotropy: 1,
    model: async () => null,
    place: () => {},
    priority: { room: 0, prop: 1 },
    signal: ac.signal,
    redraw: () => {},
    warning: () => {},
  });
  assert.equal(wl.step([NaN, 0, 0]), undefined);
  assert.equal(wl.step(null), undefined);
  assert.equal(actions, 0);
  assert.doesNotThrow(() => wl.animate(NaN));
  wl.dispose();

});

test('portrait.js guards non-finite time and centre', () => {
  const portraitSrc = readFileSync(resolve(REPO_ROOT, 'public/portrait.js'), 'utf8');
  assert.match(portraitSrc, /if \(!Number\.isFinite\(now\) \|\| !actor \|\| \(now-last<30 && !drag\)\) return;/);
  assert.match(portraitSrc, /if\(Number\.isFinite\(center\.y\)\)/);
});
