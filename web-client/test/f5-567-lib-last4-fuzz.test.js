import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';

import { decodeCellLights } from '../lib/cell-lights.js';
import { readInteriorFog } from '../lib/interior-fog.js';

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function detachedUint8(bytes) {
  const ab = new ArrayBuffer(bytes.length);
  const view = new Uint8Array(ab);
  view.set(bytes);
  ab.transfer();
  return view;
}

function detachedBuffer(bytes) {
  const ab = new ArrayBuffer(bytes.length);
  const view = Buffer.from(ab);
  view.set(bytes);
  ab.transfer();
  return view;
}

function crossRealmSlice(bytes, lead = 7, trail = 5) {
  const total = new Uint8Array(lead + bytes.length + trail);
  total.set(bytes, lead);
  const ctx = vm.createContext({ src: [...total], lead, len: bytes.length });
  return vm.runInContext('new Uint8Array(src).subarray(lead, lead + len)', ctx);
}

function sharedSlice(bytes, lead = 7, trail = 5) {
  const sab = new SharedArrayBuffer(lead + bytes.length + trail);
  const view = new Uint8Array(sab, lead, bytes.length);
  view.set(bytes);
  return view;
}

function spoofedGetters(bytes) {
  const view = new Uint8Array(bytes.length + 12);
  view.set(bytes, 5);
  const slice = view.subarray(5, 5 + bytes.length);
  Object.defineProperty(slice, 'buffer', { get() { throw new Error('spoofed buffer'); } });
  Object.defineProperty(slice, 'byteOffset', { get() { throw new Error('spoofed byteOffset'); } });
  Object.defineProperty(slice, 'byteLength', { get() { throw new Error('spoofed byteLength'); } });
  Object.defineProperty(slice, Symbol.toStringTag, { get() { throw new Error('spoofed tag'); } });
  return slice;
}

function badBinaryInputs(sample) {
  const ab = new ArrayBuffer(sample.length + 8);
  new Uint8Array(ab).set(sample, 4);
  return [
    null,
    undefined,
    false,
    0,
    42,
    'bytes',
    Symbol('buf'),
    {},
    [],
    { buffer: ab, byteOffset: 4, byteLength: sample.length },
    Object.create(Buffer.prototype),
    Object.create(Uint8Array.prototype),
    new DataView(ab, 4, sample.length),
    new Int8Array(ab, 4, sample.length),
    new Uint8ClampedArray(ab, 4, sample.length),
    new Uint16Array(Math.ceil(sample.length / 2)),
    new Float32Array(Math.ceil(sample.length / 4)),
    detachedUint8(sample),
    detachedBuffer(sample),
    new Proxy(new Uint8Array(sample), {}),
  ];
}

function lightPayload(...kinds) {
  const data = Buffer.alloc(4 + 93 * kinds.length);
  data.writeInt32LE(kinds.length, 0);
  for (const [i, k] of kinds.entries()) {
    const start = 4 + 93 * i;
    data[start] = k;
    [1, 0.2, 0.3, 0.4, 1, 0.11, 0.12, 0.13, 1, 0, 0, -104, 0, 0.8, 0.6, -21, 0, -0.6, 0.8, -178, 0, 0, 1]
      .forEach((v, j) => data.writeFloatLE(v, start + 1 + 4 * j));
  }
  return data;
}

function chunk(tag, ...parts) {
  const payload = Buffer.concat(parts.map(x => Buffer.isBuffer(x) ? x : Buffer.from(x)));
  const head = Buffer.alloc(8);
  head.write(tag, 0, 'latin1');
  head.writeUInt32BE(payload.length, 4);
  return Buffer.concat([head, payload]);
}
const form = (tag, ...parts) => chunk('FORM', tag, ...parts);

const shippedCols = [
  'PobName', 'Cell Name', 's', 's', 's', 's',
  'Fog Enabled', 'Fog Density', 'Fog Color R', 'Fog Color G', 'Fog Color B',
  'Environment Map (dds)', 'Room Type',
];
const abbrevCols = [
  'PobName', 'Cell Name', 's', 's', 's', 's',
  'Fog Enabled', 'Fog Density', 'Fog Color R', 'Fog Color G', 'Fog Color B',
  'env', 'room',
];
const validTypes = 'ssssssIffffse'.split('').join('\0') + '\0';

function fogRow({ b = 'hall', c = 'main', enabled = 1, density = 0.02, color = [0.1, 0.2, 0.3], env = '', named = true } = {}) {
  const tailLen = named ? 20 : 24;
  const tail = Buffer.alloc(tailLen);
  tail.writeInt32LE(enabled, 0);
  tail.writeFloatLE(density, 4);
  tail.writeFloatLE(color[0], 8);
  tail.writeFloatLE(color[1], 12);
  tail.writeFloatLE(color[2], 16);
  return Buffer.concat([Buffer.from(b + '\0' + c + '\0'.repeat(5), 'latin1'), tail, Buffer.from(env, 'latin1'), Buffer.alloc(5)]);
}

function fogTable(rows, { names = shippedCols, colsTrail = '\0', typeStr = validTypes } = {}) {
  const cols = chunk('COLS', Buffer.of(13, 0, 0, 0), Buffer.from(names.join('\0') + colsTrail, 'latin1'));
  const type = chunk('TYPE', Buffer.from(typeStr, 'latin1'));
  const count = Buffer.alloc(4);
  count.writeUInt32LE(rows.length, 0);
  return form('DTII', form('0001', cols, type, chunk('ROWS', count, ...rows)));
}

test('cell-lights: intrinsic-slot acceptance, rejection, bounds, floats & proto safety', () => {
  const valid = lightPayload(0, 1, 2);
  const expected = decodeCellLights('0005', valid);
  assert.equal(expected.length, 3);

  const plainOffset = new Uint8Array(valid.length + 13).subarray(7, 7 + valid.length);
  plainOffset.set(valid);
  const bufOffset = Buffer.concat([Buffer.alloc(11), valid, Buffer.alloc(9)]).subarray(11, 11 + valid.length);

  for (const input of [bufOffset, plainOffset, crossRealmSlice(valid), sharedSlice(valid), spoofedGetters(valid)]) {
    assert.deepEqual(decodeCellLights('0003', input), expected);
    assert.deepEqual(decodeCellLights('0004', input), expected);
    assert.deepEqual(decodeCellLights('0005', input), expected);
  }
  assert.deepEqual(decodeCellLights('0005', crossRealmSlice(lightPayload())), []);

  for (const bad of badBinaryInputs(valid)) {
    assert.equal(decodeCellLights('0005', bad), undefined);
    if (bad != null) assert.equal(decodeCellLights('0001', bad), undefined);
  }
  assert.deepEqual(decodeCellLights('0001', null), []);
  assert.deepEqual(decodeCellLights('0002', undefined), []);

  for (const v of ['0000', '0006', '', 5, null, undefined, Symbol('v'), { toString() { return '0005'; } }, '__proto__', 'constructor']) {
    assert.equal(decodeCellLights(v, valid), undefined);
  }

  for (let i = 0; i < valid.length; i++) {
    assert.equal(decodeCellLights('0005', valid.subarray(0, i)), undefined);
  }
  assert.equal(decodeCellLights('0005', Buffer.concat([valid, Buffer.alloc(1)])), undefined);
  for (const count of [-1, -2147483648, 257, 0x7fffffff]) {
    const hdr = Buffer.alloc(4);
    hdr.writeInt32LE(count, 0);
    assert.equal(decodeCellLights('0005', hdr), undefined);
  }

  // Every float slot rejects NaN / +Inf / -Inf
  const one = lightPayload(0);
  for (let k = 0; k < 23; k++) {
    for (const f of [NaN, Infinity, -Infinity]) {
      const bad = Buffer.from(one);
      bad.writeFloatLE(f, 5 + 4 * k);
      assert.equal(decodeCellLights('0005', bad), undefined);
    }
  }
  // Parallel direction magnitude check
  for (const dir of [[0, 0, 0], [0, 0, 1.02], [0, 0, 0.98], [1e30, 0, 0]]) {
    const p = lightPayload(1);
    p.writeFloatLE(dir[0], 5 + 10 * 4);
    p.writeFloatLE(dir[1], 5 + 14 * 4);
    p.writeFloatLE(dir[2], 5 + 18 * 4);
    assert.equal(decodeCellLights('0005', p), undefined);
  }
  // Point attenuation check
  for (const att of [[0, 0, 0], [-0.01, 0, 1], [1, -1, 1], [0, 0, -1]]) {
    const p = lightPayload(2);
    att.forEach((x, j) => p.writeFloatLE(x, 5 + (20 + j) * 4));
    assert.equal(decodeCellLights('0005', p), undefined);
  }

  // Numeric Array.prototype pollution does not widen valid light kinds
  const badKind = lightPayload(0);
  badKind[4] = 3;
  Object.defineProperty(Array.prototype, '3', { value: 'ambient', configurable: true });
  try {
    assert.equal(decodeCellLights('0005', badKind), undefined);
  } finally {
    delete Array.prototype['3'];
  }

  // Deterministic PRNG fuzz never throws
  const rng = makeRng(0x56701);
  for (let i = 0; i < 2000; i++) {
    const mut = Buffer.from(valid);
    const flips = 1 + Math.floor(rng() * 5);
    for (let j = 0; j < flips; j++) mut[Math.floor(rng() * mut.length)] = Math.floor(rng() * 256);
    const out = decodeCellLights('0005', mut);
    assert.ok(out === undefined || Array.isArray(out));
  }
});

test('interior-fog: intrinsic-slot, bounds, header, key-isolation, proto & lookup safety', () => {
  const namedTbl = fogTable([
    fogRow({ b: 'a_b', c: 'c', enabled: 1, density: 0.05, env: 'texture/env_cave.dds' }),
    fogRow({ b: '__proto__', c: 'constructor', enabled: 1, density: 0.01 }),
    fogRow({ b: 'default', c: 'default', enabled: 0, density: 0 }),
  ]);
  const plainOffset = new Uint8Array(namedTbl.length + 17).subarray(9, 9 + namedTbl.length);
  plainOffset.set(namedTbl);
  const bufOffset = Buffer.concat([Buffer.alloc(13), namedTbl, Buffer.alloc(7)]).subarray(13, 13 + namedTbl.length);

  for (const input of [bufOffset, plainOffset, crossRealmSlice(namedTbl), sharedSlice(namedTbl), spoofedGetters(namedTbl)]) {
    const get = readInteriorFog(input);
    assert.equal(typeof get, 'function');
    assert.equal(get('a_b', 'c').density, Math.fround(0.05));
    // Key collision fixed: 'a_b' + 'c' must NOT match ('a', 'b_c')
    assert.equal(get('a', 'b_c').density, 0);
    // NUL in ref must NOT split across building/cell boundary
    assert.equal(get('a_b\0c.pob', 'default').density, 0);
    // Prototype-key row works safely in Map without mutating Object.prototype
    assert.equal(get('__proto__', 'constructor').density, Math.fround(0.01));
    assert.equal(({}).constructor, Object);
    // Non-function register does not throw
    assert.equal(get('a_b', 'c', 123).environment, undefined);
    assert.equal(get('a_b', 'c', {}).environment, undefined);
    assert.equal(get('a_b', 'c', Symbol('reg')).environment, undefined);
    assert.equal(get('a_b', 'c', () => 'env-id').environment, 'env-id');
    // Symbol/non-string lookup args return undefined
    for (const bad of [null, undefined, 123, {}, Symbol('k')]) {
      assert.equal(get(bad, 'c'), undefined);
      assert.equal(get('a_b', bad), undefined);
    }
  }

  for (const bad of badBinaryInputs(namedTbl)) {
    assert.equal(readInteriorFog(bad), undefined);
  }
  assert.equal(readInteriorFog(Buffer.alloc(31)), undefined);
  assert.equal(readInteriorFog(Buffer.alloc(2 * 1024 * 1024 + 1)), undefined);

  // Header trailing garbage after final NUL rejected
  assert.equal(readInteriorFog(fogTable([], { colsTrail: '\0X' })), undefined);
  assert.equal(readInteriorFog(fogTable([], { typeStr: validTypes + 'X' })), undefined);
  // Comma-shift spoof rejected
  const commaCols = [...shippedCols];
  commaCols.splice(6, 5, 'Fog Enabled,Fog Density', 'Fog Color R', 'Fog Color G', 'Fog Color B', '');
  assert.equal(readInteriorFog(fogTable([], { names: commaCols })), undefined);

  // Abbreviated layout works when valid and rejects truncated tail
  const abbrevTbl = fogTable([fogRow({ b: 'hall', c: 'main', named: false })], { names: abbrevCols });
  assert.equal(readInteriorFog(abbrevTbl)('hall', 'main').enabled, true);
  for (let i = 0; i < abbrevTbl.length; i++) {
    assert.equal(readInteriorFog(abbrevTbl.subarray(0, i)), undefined);
  }

  // Short COLS / ROWS chunks & huge counts
  assert.equal(readInteriorFog(form('DTII', form('0001', chunk('COLS', Buffer.alloc(2)), chunk('TYPE', validTypes), chunk('ROWS', Buffer.alloc(4))))), undefined);
  assert.equal(readInteriorFog(form('DTII', form('0001', chunk('COLS', Buffer.of(13, 0, 0, 0), shippedCols.join('\0') + '\0'), chunk('TYPE', validTypes), chunk('ROWS', Buffer.alloc(2))))), undefined);
  const badCount = Buffer.alloc(4);
  for (const c of [4096, 4097, 0xffffffff]) {
    badCount.writeUInt32LE(c, 0);
    assert.equal(readInteriorFog(form('DTII', form('0001', chunk('COLS', Buffer.of(13, 0, 0, 0), shippedCols.join('\0') + '\0'), chunk('TYPE', validTypes), chunk('ROWS', badCount)))), undefined);
  }
  // Trailing bytes after rows
  assert.equal(readInteriorFog(form('DTII', form('0001', chunk('COLS', Buffer.of(13, 0, 0, 0), shippedCols.join('\0') + '\0'), chunk('TYPE', validTypes), chunk('ROWS', Buffer.of(1, 0, 0, 0), fogRow(), Buffer.of(0))))), undefined);

  // Bad flags / density / color floats
  for (const flag of [-1, 2, 0x7fffffff]) {
    assert.equal(readInteriorFog(fogTable([fogRow({ enabled: flag })])), undefined);
  }
  for (const d of [-0.001, NaN, Infinity, -Infinity]) {
    assert.equal(readInteriorFog(fogTable([fogRow({ density: d })])), undefined);
  }
  for (const c of [NaN, Infinity, -Infinity]) {
    assert.equal(readInteriorFog(fogTable([fogRow({ color: [0, c, 0] })])), undefined);
  }

  // Missing NUL / >1024-byte string
  assert.equal(readInteriorFog(fogTable([fogRow({ b: 'a'.repeat(1025) })])), undefined);

  // Deterministic PRNG fuzz never throws
  const rng = makeRng(0x56702);
  for (let i = 0; i < 1000; i++) {
    const mut = Buffer.from(namedTbl);
    const flips = 1 + Math.floor(rng() * 4);
    for (let j = 0; j < flips; j++) mut[Math.floor(rng() * mut.length)] = Math.floor(rng() * 256);
    const out = readInteriorFog(mut);
    assert.ok(out === undefined || typeof out === 'function');
  }
});
