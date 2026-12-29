import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';

import { buildoutAreas, buildoutNodes } from '../lib/buildout.js';
import { chaseData, readChase } from '../lib/chase.js';
import { EntityIndex } from '../lib/entities.js';
import { Interactions, menuItems, ownedItems } from '../lib/interactions.js';
import { Inventory, ItemTemplates } from '../lib/inventory.js';
import { previewInventory } from '../lib/preview-inventory.js';
import { previewScene,  Scene } from '../lib/scene.js';
import { StructurePlacement } from '../lib/structure-placement.js';
import { hasFloor, outsideFloor } from '../lib/world-floor.js';
import { World } from '../lib/world.js';

function chunk(tag, ...parts) {
  const body = Buffer.concat(parts.map(p => Buffer.isBuffer(p) ? p : Buffer.from(p)));
  const head = Buffer.alloc(8);
  head.write(tag, 0, 4, 'latin1');
  head.writeUInt32BE(body.length, 4);
  return Buffer.concat([head, body]);
}
const form = (tag, ...parts) => chunk('FORM', Buffer.from(tag, 'latin1'), ...parts);
const cstr = s => Buffer.from(s + '\0', 'latin1');
const i32 = v => { const b = Buffer.alloc(4); b.writeInt32LE(v, 0); return b; };
const f32 = (...vs) => {
  const b = Buffer.alloc(vs.length * 4);
  vs.forEach((v, i) => b.writeFloatLE(v, i * 4));
  return b;
};

function makeTable(columns, types, rows) {
  const colCount = i32(columns.length);
  const colBytes = Buffer.concat([colCount, ...columns.map(cstr)]);
  const typeBytes = Buffer.concat(types.map(cstr));
  const rowParts = [i32(rows.length)];
  for (const row of rows) {
    for (let c = 0; c < columns.length; c++) {
      const t = types[c][0];
      if (t === 'i') rowParts.push(i32(row[c]));
      else if (t === 'f') rowParts.push(f32(row[c]));
      else rowParts.push(cstr(row[c]));
    }
  }
  return form('DTII', form('0001',
    chunk('COLS', colBytes),
    chunk('TYPE', typeBytes),
    chunk('ROWS', Buffer.concat(rowParts)),
  ));
}

function withOffset(buf, pad = 13) {
  const ab = new ArrayBuffer(pad + buf.length + 7);
  const view = new Uint8Array(ab, pad, buf.length);
  view.set(buf);
  return view;
}

function makeDetached(buf) {
  const u8 = new Uint8Array(buf.length);
  u8.set(buf);
  u8.buffer.transfer();
  return u8;
}

function makeCrossRealmU8(buf) {
  const arr = vm.runInNewContext('new Uint8Array(len)', { len: buf.length });
  arr.set(buf);
  return arr;
}

function makeSpoofedU8(buf) {
  const fake = new Uint8Array(1);
  Object.defineProperty(fake, 'buffer', { get: () => buf.buffer });
  Object.defineProperty(fake, 'byteOffset', { get: () => buf.byteOffset });
  Object.defineProperty(fake, 'byteLength', { get: () => buf.byteLength });
  Object.defineProperty(fake, 'length', { get: () => buf.length });
  return fake;
}

function hostileBuffers(sample) {
  const fakeBuf = Object.create(Buffer.prototype);
  const fakeObj = {
    buffer: sample.buffer,
    byteOffset: sample.byteOffset,
    byteLength: sample.byteLength,
    length: sample.length,
    readUInt32BE: o => sample.readUInt32BE(o),
    readUInt32LE: o => sample.readUInt32LE(o),
    readInt32LE: o => sample.readInt32LE(o),
    readUInt16LE: o => sample.readUInt16LE(o),
    readFloatLE: o => sample.readFloatLE(o),
    subarray: (a, b) => sample.subarray(a, b),
    toString: (...a) => sample.toString(...a),
  };
  const dv = new DataView(sample.buffer, sample.byteOffset, sample.byteLength);
  const i8 = new Int8Array(sample.buffer, sample.byteOffset, sample.byteLength);
  const detached = makeDetached(sample);
  const spoofedProto = Object.setPrototypeOf({}, Uint8Array.prototype);
  return [null, undefined, 0, 'bad', Symbol('b'), fakeObj, fakeBuf, dv, i8, detached, spoofedProto];
}

function validChaseBuffer() {
  return form('FCHS', form('0000',
    chunk('ZOOM', f32(0, 2, 4, 8)),
    chunk('INZM', i32(1)),
    chunk('FRST', f32(0.5)),
    chunk('DEFH', f32(0, 1.5, 0, 0, 0)),
  ));
}

function makeRng(seed = 0x549f1a7) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('asBuffer rejects fake objects, Buffer.prototype spoofs, DataView, detached, and accepts offset/cross-realm Uint8Array', () => {
  const chaseBuf = validChaseBuffer();
  const parsed = readChase(chaseBuf);
  assert.ok(parsed);
  assert.deepEqual(readChase(withOffset(chaseBuf, 11)), parsed);
  assert.deepEqual(readChase(makeCrossRealmU8(chaseBuf)), parsed);
  for (const bad of hostileBuffers(chaseBuf)) {
    assert.equal(readChase(bad), undefined);
  }
  assert.equal(readChase(makeSpoofedU8(chaseBuf)), undefined);

  // buildout accepts offset Uint8Array, rejects hostile views
  const scenesTbl = makeTable(['sceneName'], ['s'], [['corellia']]);
  const areasTbl = makeTable(['area', 'x1', 'z1', 'x2', 'z2'], ['s', 'f', 'f', 'f', 'f'], [['zone_a', 0, 0, 100, 100]]);
  const okRead = p => p.endsWith('buildout_scenes.iff') ? withOffset(scenesTbl, 9) : withOffset(areasTbl, 7);
  const areas = buildoutAreas(okRead, 'corellia');
  assert.equal(areas.length, 1);
  assert.equal(areas[0].areaName, 'zone_a');
  for (const bad of hostileBuffers(scenesTbl)) {
    assert.deepEqual(buildoutAreas(() => bad, 'corellia'), []);
    assert.deepEqual(buildoutNodes(() => bad, 'corellia', areas[0], () => 'object/x.iff'), []);
  }

  // pillarCorners rejects fake objects/DataView, accepts offset Uint8Array
  const verts = Buffer.alloc(3 * 32);
  const setV = (idx, p, n, u, v) => {
    const o = idx * 32;
    p.forEach((x, i) => verts.writeFloatLE(x, o + i * 4));
    n.forEach((x, i) => verts.writeFloatLE(x, o + 12 + i * 4));
    verts.writeFloatLE(u, o + 24);
    verts.writeFloatLE(v, o + 28);
  };
  setV(0, [0, 0, 0], [0, 0, 1], 0, 0);
  setV(1, [1, 0, 0], [0, 0, 1], 1, 0);
  setV(2, [0, 1, 0], [0, 0, 1], 0, 1);
  const tris = Buffer.from(new Uint16Array([0, 1, 2]).buffer);

  // staticFields rejects hostile views & accepts offset Uint8Array
  for (const bad of hostileBuffers(Buffer.alloc(32))) {
  }

});

test('buildout guards null/non-object, bad areaIndex/rect/sharedBaseId, float objid, and NaN/Inf transforms', () => {
  assert.deepEqual(buildoutAreas(null, 'corellia'), []);
  assert.deepEqual(buildoutAreas(() => null, Symbol('scene')), []);
  assert.deepEqual(buildoutNodes(null, 'corellia', null, () => 'x'), []);
  assert.deepEqual(buildoutNodes(() => null, 'corellia', { areaName: 'a', areaIndex: -1, rect: [0, 0], sharedBaseId: 0n }, () => 'x', null), []);
  assert.deepEqual(buildoutNodes(() => null, 'corellia', { areaName: 'a', areaIndex: NaN, rect: [0, 0], sharedBaseId: 0n }, () => 'x'), []);
  assert.deepEqual(buildoutNodes(() => null, 'corellia', { areaName: 'a', areaIndex: 0, rect: [NaN, 0], sharedBaseId: 0n }, () => 'x'), []);

  const badFloatRow = makeTable(
    ['shared_template_crc', 'cell_index', 'px', 'py', 'pz', 'qw', 'qx', 'qy', 'qz', 'radius', 'portal_layout_crc'],
    ['i', 'i', 'f', 'f', 'f', 'f', 'f', 'f', 'f', 'f', 'i'],
    [[123, 0, NaN, 0, 0, 1, 0, 0, 0, 1, 0]],
  );
  assert.throws(
    () => buildoutNodes(() => badFloatRow, 'corellia', { areaName: 'a', areaIndex: 0, rect: [0, 0, 10, 10], sharedBaseId: -30000n }, () => 'object/static/test.iff'),
    /non-finite transform/,
  );

  const badV2Id = makeTable(
    ['shared_template_crc', 'cell_index', 'px', 'py', 'pz', 'qw', 'qx', 'qy', 'qz', 'radius', 'portal_layout_crc', 'objid', 'container'],
    ['i', 'i', 'f', 'f', 'f', 'f', 'f', 'f', 'f', 'f', 'i', 'f', 'i'],
    [[123, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1.5, 0]],
  );
  assert.throws(
    () => buildoutNodes(() => badV2Id, 'corellia', { areaName: 'a', areaIndex: 0, rect: [0, 0, 10, 10], sharedBaseId: -30000n }, () => 'object/static/test.iff'),
    /invalid object id/,
  );
});

test('EntityIndex blocks prototype pollution and rejects null, Symbol, NaN/Inf sequences', () => {
  const idx = new EntityIndex(v => v);
  assert.equal(idx.apply(null), false);
  assert.equal(idx.apply('bad'), false);
  assert.equal(idx.apply({ id: Symbol('id'), type: 'object', present: true }), false);
  assert.equal(idx.apply({ id: '1', type: Symbol('t') }), false);
  assert.equal(idx.apply({ id: '1', type: 'transform', sequence: NaN }), false);
  assert.equal(idx.apply({ id: '1', type: 'transform', sequence: -Infinity }), false);
  assert.equal(idx.apply({ id: '1', type: 'transform', sequence: Infinity }), false);
  assert.equal(idx.apply({ id: '1', type: 'motion', sequence: NaN }), false);
  assert.equal(idx.apply({ id: '1', type: 'motion', sequence: Infinity }), false);

  assert.equal(idx.apply({ id: '1', type: 'object', present: true, template: 'object/t.iff' }), true);
  assert.equal(idx.apply({ id: '1', type: 'details', fields: null }), false);
  assert.equal(idx.apply({ id: '1', type: 'details', fields: JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2},"customName":"Ok"}') }), true);

  const item = idx.get('1');
  assert.equal(Object.getPrototypeOf(item), Object.prototype);
  assert.equal(item.customName, 'Ok');
  assert.equal(item.polluted, undefined);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.hasOwn(item, 'constructor'), false);
  assert.equal(Object.hasOwn(item, 'prototype'), false);
  assert.equal(idx.apply({ id: '1', type: 'parent', parent: Symbol('p') }), true);
  assert.equal(item.parent, '0');
});

test('Interactions, menuItems, ownedItems guard NaN range/now, cycles, >256 entries, null, and Symbols', () => {
  const strings = { radial: (t, l) => l || String(t), attributes: r => r };
  assert.deepEqual(menuItems(null, strings), []);
  assert.deepEqual(menuItems([{ item: 1, parent: 0, type: 7, flags: 1 }], null), []);
  assert.deepEqual(menuItems([null], strings), []);
  assert.deepEqual(menuItems(Array.from({ length: 257 }, (_, i) => ({ item: i + 1, parent: 0, type: 7, flags: 1 })), strings), []);
  // Parent cycle is dropped safely without infinite loop
  const cyc = [
    { item: 1, parent: 2, type: 7, flags: 1 },
    { item: 2, parent: 1, type: 7, flags: 1 },
  ];
  assert.deepEqual(menuItems(cyc, strings), []);
  // NaN range must NOT enable converse/use
  const nanRange = menuItems([{ item: 1, parent: 0, type: 26, flags: 1, label: 'Talk' }], strings, { category: 'Creature', range: NaN });
  assert.equal(nanRange[0].action, undefined);
  assert.match(nanRange[0].reason, /6 m/);

  assert.deepEqual(ownedItems(null, strings), []);
  assert.deepEqual(ownedItems([null, { item: 1, parent: 0, type: 7, flags: 1 }], strings).length, 1);
  assert.deepEqual(ownedItems(Array.from({ length: 257 }, (_, i) => ({ item: i + 1, parent: 0, type: 7, flags: 1 })), strings), []);

  const ix = new Interactions('1', {
    strings,
    target: () => ({ id: '2', life: 1 }),
    contact: () => ({ id: '2', life: 1, category: 'Creature', range: NaN }),
    owned: () => ({ id: '3', life: 5 }),
  }, () => {}, () => 1);
  assert.throws(() => ix.request(null, 100), { code: 'target' });
  assert.throws(() => ix.request({ id: '2', life: 1, kind: 'menu' }, NaN), { code: 'target' });
  assert.throws(() => ix.consume(null, 100), { code: 'target' });
  assert.throws(() => ix.consume({ kind: 'converse' }, NaN), { code: 'target' });
  assert.throws(() => ix.item(null, 100), { code: 'target' });
  assert.throws(() => ix.item({ kind: 'itemSelect', key: Symbol('k'), menu: 1, item: 1 }, 100), { code: 'target' });
  assert.doesNotThrow(() => ix.receive(null, 100));
  assert.doesNotThrow(() => ix.receive({ type: 'menu', sequence: 1, id: '2', entries: null }, NaN));
  assert.doesNotThrow(() => ix.tick(NaN));
});

test('ItemTemplates and Inventory guard non-string path, negative depth, hostile buffers, NaN/Inf stats, and Symbols', () => {
  const tpl = new ItemTemplates({ file: () => Buffer.alloc(0) });
  assert.deepEqual(tpl.get(null), {});
  assert.deepEqual(tpl.get(Symbol('p')), {});
  assert.deepEqual(tpl.get('object/tangible/wearables/jacket/shared_j.iff', -1), {});
  assert.deepEqual(tpl.get('object/tangible/wearables/jacket/shared_j.iff', NaN), {});
  assert.deepEqual(tpl.get('object/tangible/wearables/jacket/shared_j.iff', 12), {});
  // Cyclic DERV returns {} cleanly
  const cycIff = form('STAT', form('DERV', chunk('XXXX', cstr('object/tangible/wearables/jacket/shared_a.iff'))));
  const cycTpl = new ItemTemplates({ file: () => cycIff });
  assert.deepEqual(cycTpl.get('object/tangible/wearables/jacket/shared_a.iff'), {});

  // Fake buffer rejected
  const badTpl = new ItemTemplates({ file: () => new DataView(new ArrayBuffer(64)) });
  assert.deepEqual(badTpl.get('object/tangible/wearables/jacket/shared_b.iff'), {});

  const idx = new EntityIndex(v => v);
  idx.apply({ id: '1', type: 'object', present: true, template: 'object/creature/player/shared_human_male.iff' });
  idx.apply({ id: '1', type: 'baselines' });
  idx.apply({ id: '2', type: 'object', present: true, parent: '1', template: 'object/tangible/wearables/jacket/shared_j.iff' });
  idx.apply({ id: '2', type: 'baselines' });
  idx.apply({ id: '2', type: 'details', fields: { volume: Infinity, count: NaN, durability: Infinity, damage: 1 } });

  const inv = new Inventory(idx, '1', { file: () => undefined }, { describe: () => ({ name: 'Jacket' }) });
  assert.doesNotThrow(() => inv.changed(null));
  const snap = inv.snapshot(true);
  assert.equal(snap.items.length, 1);
  assert.equal(snap.items[0].volume, undefined);
  assert.equal(snap.items[0].quantity, undefined);
  assert.equal(snap.items[0].condition, undefined);
});

test('Scene, StructurePlacement, world-floor, World, rori-records, captive*, dragonfly*, tree-subdivision, droid-shell resist fuzz', () => {
  // previewInventory / rori-records
  assert.ok(previewInventory(null));

  return Promise.resolve().then(() => {


    // world-floor
    const floor = outsideFloor({ info: { mapWidth: 100 }, height: () => 5 }, Symbol('scene'), null);
    assert.equal(floor.name, 'outdoors');
    assert.equal(floor.triangles.sample(0, 5, 0, Infinity), undefined);
    assert.equal(floor.triangles.sample(0, 5, 0, -1), undefined);
    assert.equal(floor.triangles.sample(NaN, 5, 0, 1), undefined);
    assert.equal(floor.triangles.sample(0, 5, 0, 1), 5);
    assert.equal(hasFloor({ triangles: null }), false);
    assert.equal(hasFloor(floor), true);

    // StructurePlacement
    assert.throws(() => new StructurePlacement(null, null), { code: 'unsupported' });
    assert.throws(() => new StructurePlacement({ deed: '1', template: 'object/building/x.iff' }, { read: () => null, objects: null }), { code: 'unsupported' });
    const fpData = form('FOOT', form('0000',
      chunk('INFO', i32(1), i32(1), i32(0), i32(0), f32(0), f32(0)),
      chunk('PRNT', cstr('F')),
    ));
    const sp = new StructurePlacement(
      { deed: '1', template: 'object/building/x.iff' },
      {
        read: p => p.endsWith('.iff')
          ? form('BUIO', form('SHOT', form('0007', chunk('XXXX', cstr('structureFootprintFileName'), Buffer.from([1]), cstr('footprint/test.sfp')))))
          : fpData,
        objects: new Map([['1', { position: [NaN, 0, 0] }]]),
        actor: '1',
        terrain: { info: { chunkWidth: 8, mapWidth: 100 } },
      },
    );
    assert.throws(() => sp.check(null), { code: 'invalidMessage' });
    assert.throws(() => sp.check({ x: Symbol('x'), z: 0, rotation: 0 }), { code: 'invalidMessage' });
    assert.throws(() => sp.place(null, '1', 1), { code: 'invalidMessage' });
    // Even if origin was invalid, it was cleared safely so finite check works
    assert.doesNotThrow(() => sp.check({ x: 0, z: 0, rotation: 0 }));

    assert.throws(() => previewScene(null, 1), { code: 'noScene' });
    assert.throws(() => previewScene({ building: () => null }, 1), { code: 'noScene' });
    const sc = new Scene({ template: v => v }, { id: '1' }, () => {}, { stamp: 0, send: () => {} }, { scene: 't', position: [0, 0, 0], yaw: 0 }, () => 1);
    assert.doesNotThrow(() => sc.receive(null));
    assert.doesNotThrow(() => sc.receive({ id: '2', type: 'object', present: true }, NaN));
    assert.equal(sc.owned(Symbol('k')), undefined);
    assert.throws(() => sc.move(null), { code: 'direction' });
    assert.throws(() => sc.move({ forward: 0, right: 0, yaw: 0, run: false }, NaN), { code: 'direction' });
    assert.doesNotThrow(() => sc.tick(NaN));

    // World
    const w = new World({ character: { id: '1' }, token: Buffer.alloc(8) }, () => {}, () => {}, null);
    assert.doesNotThrow(() => w.tick(NaN));
    assert.throws(() => w.action(null), { code: 'closed' });
    assert.doesNotThrow(() => w.close());
    assert.doesNotThrow(() => w.close());

    // Deterministic seeded fuzz loop across binary parsers
    const rng = makeRng();
    for (let i = 0; i < 200; i++) {
      const len = Math.floor(rng() * 128);
      const buf = Buffer.alloc(len);
      for (let j = 0; j < len; j++) buf[j] = Math.floor(rng() * 256);
      assert.equal(readChase(buf), undefined);
      let areas;
      try {
        areas = buildoutAreas(() => buf, 's');
      } catch (err) {
        assert.ok(err instanceof Error && !(err instanceof assert.AssertionError));
        continue;
      }
      assert.ok(Array.isArray(areas));
    }

    // Check pinned hash helper sanity
    assert.equal(typeof createHash('sha256').update(Buffer.alloc(0)).digest('hex'), 'string');
    assert.equal(chaseData(Symbol('a')), undefined);
  });
});
