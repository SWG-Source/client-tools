import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createOriginalWalls } from '../public/original-wall.js';
import {
  createOriginalActorLighting,
} from '../public/original-actor.js';

// ---------------------------------------------------------------------------
// 4. public/original-wall.js
// ---------------------------------------------------------------------------
test('F5-566: createOriginalWalls guards missing THREE, malformed fog, prototype inputs, and odd index arrays', async () => {
  assert.equal(createOriginalWalls(null), undefined);
  const walls = createOriginalWalls(THREE);
  assert.ok(walls);

  assert.doesNotThrow(() => walls.set({ index: 1, fog: { enabled: true, density: 0.01, color: 'abc' } }));

  const tex = new THREE.Texture();
  assert.equal(walls.material({ kind: 'simple' }, null, tex), undefined);
  assert.equal(walls.material({ kind: 'simple' }, { index: [0, 1, 2] }, tex), undefined);
  assert.equal(walls.material({ kind: 'constructor' }, null, tex), undefined);

  // Non-string wall.uv must not crash atob()
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
  geo.setIndex([0, 1, 2, 0]); // trailing orphan index
  assert.equal(walls.material({ kind: 'detail', uv: 12345 }, geo, tex, tex), undefined);

  // Winding flip must leave trailing odd index intact
  const mat = walls.material({ kind: 'simple' }, geo, tex);
  assert.ok(mat);
  assert.deepEqual([...geo.index.array], [0, 2, 1, 0]);
  mat.dispose();
});

// ---------------------------------------------------------------------------
// 6. public/original-actor.js
// ---------------------------------------------------------------------------
test('F5-566: original-actor guards missing THREE and accepts an ambient-only room', () => {
  assert.equal(createOriginalActorLighting(null), undefined);
  const c = createOriginalActorLighting(THREE);
  assert.ok(c.set({ lights: [{ kind: 'ambient', diffuse: [0.1, 0.1, 0.1], specular: [0, 0, 0] }] }));
});
