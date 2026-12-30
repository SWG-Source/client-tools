import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { EntityIndex } from '../lib/entities.js';
import { ParityEntityStore } from '../lib/parity/world-entity-store.js';
import { ObjectDeltaAccumulator } from '../lib/parity/object-baselines.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

test('EntityIndex.apply details blocks prototype pollution and non-plain-object fields', () => {
  const index = new EntityIndex();
  assert.equal(index.apply({ id: '100', type: 'object', present: true, template: 'object/foo.iff' }), true);

  // Malformed event.fields values must return false without throwing or mutating item.
  for (const bad of [null, undefined, 'bad', 42, true, ['a', 'b']]) {
    assert.equal(index.apply({ id: '100', type: 'details', fields: bad }), false);
  }

  // Prototype-mutating and shadowing keys from JSON.parse must be ignored.
  const fields = JSON.parse('{"__proto__":{"polluted":true},"constructor":"evil","prototype":"evil","level":55}');
  assert.equal(index.apply({ id: '100', type: 'details', fields }), true);

  const item = index.get('100');
  assert.ok(item);
  assert.equal(Object.getPrototypeOf(item), Object.prototype);
  assert.equal(({}).polluted, undefined);
  assert.equal(item.polluted, undefined);
  assert.equal(Object.hasOwn(item, '__proto__'), false);
  assert.equal(Object.hasOwn(item, 'constructor'), false);
  assert.equal(Object.hasOwn(item, 'prototype'), false);
  assert.equal(item.level, 55);
});

test('ParityEntityStore strips forbidden keys across Map/object clones and subsystem merges', () => {
  const store = new ParityEntityStore();
  assert.equal(store.spawn({ id: '200' }).ok, true);

  const payload = JSON.parse('{"__proto__":{"polluted":true},"constructor":"evil","prototype":"evil","hp":100}');
  assert.equal(store.setSubsystem('200', 'details', payload).ok, true);

  const sub = store.getSubsystem('200', 'details');
  assert.ok(sub);
  assert.equal(Object.getPrototypeOf(sub), Object.prototype);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.hasOwn(sub, '__proto__'), false);
  assert.equal(Object.hasOwn(sub, 'constructor'), false);
  assert.equal(Object.hasOwn(sub, 'prototype'), false);
  assert.equal(sub.hp, 100);

  const mapPayload = new Map([
    ['__proto__', { polluted: true }],
    ['constructor', 'evil'],
    ['prototype', 'evil'],
    ['nested', JSON.parse('{"__proto__":{"x":1},"ok":true}')],
  ]);
  assert.equal(store.setSubsystem('200', 'details', mapPayload, { merge: true }).ok, true);

  const merged = store.getSubsystem('200', 'details');
  assert.equal(merged.hp, 100);
  assert.equal(Object.hasOwn(merged, '__proto__'), false);
  assert.equal(Object.hasOwn(merged, 'constructor'), false);
  assert.equal(Object.hasOwn(merged, 'prototype'), false);
  assert.equal(Object.hasOwn(merged.nested, '__proto__'), false);
  assert.equal(merged.nested.ok, true);
});

test('ObjectDeltaAccumulator strips forbidden keys and rejects array fields', () => {
  const tracker = new ObjectDeltaAccumulator();
  const baseMessage = {
    supported: true,
    target: '300',
    wireTag: 0x4352454f,
    tagName: 'CREO',
    packageId: 3,
  };

  assert.equal(tracker.apply({ ...baseMessage, fields: ['not', 'plain'] }), false);

  const fields = JSON.parse('{"__proto__":{"polluted":true},"constructor":"evil","prototype":"evil","safe":{"__proto__":{"x":1},"value":7}}');
  assert.equal(tracker.apply({ ...baseMessage, fields }), true);

  const obj = tracker.getObject('300');
  assert.ok(obj);
  assert.equal(Object.getPrototypeOf(obj.fields), Object.prototype);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.hasOwn(obj.fields, '__proto__'), false);
  assert.equal(Object.hasOwn(obj.fields, 'constructor'), false);
  assert.equal(Object.hasOwn(obj.fields, 'prototype'), false);
  assert.equal(Object.hasOwn(obj.fields.safe, '__proto__'), false);
  assert.equal(obj.fields.safe.value, 7);
});

test('public/world.js rejects array JSON frames in both stream loop and receive()', () => {
  const source = readFileSync(join(REPO_ROOT, 'public/world.js'), 'utf8');
  assert.match(source, /if\s*\(signal\.aborted\s*\|\|\s*!event\s*\|\|\s*typeof event !== 'object'\s*\|\|\s*Array\.isArray\(event\)\)\s*return;/);
  assert.match(source, /if\s*\(!event\s*\|\|\s*typeof event !== 'object'\s*\|\|\s*Array\.isArray\(event\)\)\s*return finish\('invalidStream'\);/);
});

test('tools/native-bench.mjs guards JSON.parse responses against non-object/array payloads', () => {
  const source = readFileSync(join(REPO_ROOT, 'tools/native-bench.mjs'), 'utf8');
  assert.match(source, /!parsed \|\| typeof parsed !== 'object' \|\| Array\.isArray\(parsed\) \|\| parsed\.ready !== true/);
  assert.match(source, /!parsed \|\| typeof parsed !== 'object' \|\| Array\.isArray\(parsed\) \|\| typeof parsed\.activeSessions !== 'number'/);
  assert.match(source, /!manifest \|\| typeof manifest !== 'object' \|\| Array\.isArray\(manifest\) \|\| !Array\.isArray\(manifest\.files\)/);
});
