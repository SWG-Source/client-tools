import test from 'node:test';
import assert from 'node:assert/strict';
import { Reader, LoginSnapshot, LoginError, opcode } from '../lib/login.js';
import { parseWorld, customization } from '../lib/world-messages.js';
import { LoginChannel, OP, confirmation, decode } from '../lib/udp.js';
import { decodeTable } from '../lib/strings.js';
import { chunks } from '../lib/iff.js';
import { Reader as TerrainReader, iffTree } from '../lib/terrain/generator.js';
import { readSnapshot } from '../lib/snapshot.js';
import { DataTable } from '../lib/datatable.js';
import { EntityIndex } from '../lib/entities.js';
import { buildPage } from '../lib/sui.js';

function makeChunk(tag, data) {
  const h = Buffer.alloc(8);
  h.write(tag, 0, 'latin1');
  h.writeUInt32BE(data.length, 4);
  return Buffer.concat([h, data]);
}

function makeForm(tag, body) {
  const h = Buffer.alloc(12);
  h.write('FORM', 0, 'latin1');
  h.writeUInt32BE(4 + body.length, 4);
  h.write(tag, 8, 'latin1');
  return Buffer.concat([h, body]);
}

function offsetUint8(buf, pad = 3) {
  const backing = new Uint8Array(pad + buf.length + 2);
  backing.fill(0xee);
  backing.set(buf, pad);
  return backing.subarray(pad, pad + buf.length);
}

test('Reader accepts plain Uint8Array and non-zero byteOffset views without crashing', () => {
  const parts = [];
  const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
  const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const i32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
  const f32 = n => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
  const i64 = n => { const b = Buffer.alloc(8); b.writeBigInt64LE(n); return b; };
  const str = 'hi';
  const wstr = 'yo';
  parts.push(u16(0x1234), u32(0x89abcdef), i32(-42), Buffer.of(7), i64(-9007199254740993n));
  parts.push(f32(1.5), u16(str.length), Buffer.from(str, 'utf8'));
  parts.push(u32(wstr.length), Buffer.from(wstr, 'utf16le'));
  const raw = Buffer.concat(parts);

  for (const input of [new Uint8Array(raw), offsetUint8(raw, 5)]) {
    const r = new Reader(input);
    assert.equal(r.u16(), 0x1234);
    assert.equal(r.u32(), 0x89abcdef);
    assert.equal(r.int(), -42);
    assert.equal(r.byte(), 7);
    assert.equal(r.id(), '-9007199254740993');
    assert.equal(r.float(), 1.5);
    assert.equal(r.text(), 'hi');
    assert.equal(r.wide(), 'yo');
    assert.equal(r.pos, raw.length);
  }
});

test('Reader.take rejects negative, NaN, Infinity, non-integer lengths and preserves pos on failure', () => {
  const r = new Reader(Buffer.from([1, 2, 3, 4]));
  assert.equal(r.take(2).length, 2);
  assert.equal(r.pos, 2);

  for (const bad of [-1, -2, NaN, Infinity, -Infinity, 1.5, '1', null, undefined]) {
    assert.throws(
      () => r.take(bad),
      err => err instanceof LoginError && err.code === 'protocol',
      `expected LoginError(protocol) for take(${String(bad)})`,
    );
    assert.equal(r.pos, 2);
  }

  assert.throws(() => r.take(3), err => err instanceof LoginError && err.code === 'protocol');
  assert.equal(r.pos, 2);

  assert.throws(() => new Reader(null), err => err instanceof LoginError && err.code === 'protocol');
  assert.throws(() => new Reader('bytes'), err => err instanceof LoginError && err.code === 'protocol');
});

test('LoginSnapshot, parseWorld, customization, decodeTable, iff.chunks, and terrain/generator handle Uint8Array views', () => {
  // LoginSnapshot unknown opcode
  const loginPkt = Buffer.alloc(6);
  loginPkt.writeUInt16LE(1, 0);
  loginPkt.writeUInt32LE(opcode('LogoutMessage'), 2);
  assert.doesNotThrow(() => new LoginSnapshot().receive(offsetUint8(loginPkt)));

  // parseWorld CmdSceneReady
  const readyPkt = Buffer.alloc(6);
  readyPkt.writeUInt16LE(1, 0);
  readyPkt.writeUInt32LE(opcode('CmdSceneReady'), 2);
  assert.deepEqual(parseWorld(offsetUint8(readyPkt), { id: '1', name: 'a' }), { type: 'serverReady' });

  // customization baseline 3 with valid appearance payload
  const customParts = [];
  const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
  const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  customParts.push(u16(5), u32(0), u16(0), u32(0), u16(0), u32(0), Buffer.alloc(12));
  const app = Buffer.from([1, 1, 5, 77, 255, 3]);
  customParts.push(u16(app.length), app);
  const customBuf = Buffer.concat(customParts);
  assert.deepEqual(customization(offsetUint8(customBuf)), { 5: 77 });

  // strings.decodeTable
  const key = Buffer.from('foo', 'utf8');
  const val = Buffer.from('bar', 'utf16le');
  const stf = Buffer.concat([
    u32(0xabcd), Buffer.of(1), u32(0), u32(1),
    u32(1), u32(0), u32(3), val,
    u32(1), u32(key.length), key,
  ]);
  assert.equal(decodeTable(offsetUint8(stf)).get('foo'), 'bar');

  // iff.chunks
  const iff = makeChunk('TEST', Buffer.from([1, 2, 3, 4]));
  const seen = [];
  chunks(offsetUint8(iff), (tag, data) => { seen.push([tag, data.length]); });
  assert.deepEqual(seen, [['TEST', 4]]);

  // terrain/generator iffTree & Reader
  const tree = iffTree(offsetUint8(iff));
  assert.equal(tree.length, 1);
  assert.equal(tree[0].tag, 'TEST');
  const tr = new TerrainReader(offsetUint8(Buffer.from('ok\0', 'latin1')));
  assert.equal(tr.str(), 'ok');

  // udp confirmation & decode with Uint8Array
  const confirm = Buffer.alloc(17);
  confirm.writeUInt16BE(OP.confirm, 0);
  confirm.writeUInt32BE(0x11223344, 2);
  confirm.writeUInt32BE(0x55667788, 6);
  confirm[10] = 2;
  confirm.writeUInt16BE(0, 11);
  confirm.writeUInt32BE(496, 13);
  assert.equal(confirmation(offsetUint8(confirm), 0x11223344).mtu, 496);
  assert.equal(decode(offsetUint8(Buffer.alloc(10)), { mtu: 496, crcBytes: 2, initialCrc: 0, compressed: false, seed: 0 }), undefined);
});

test('udp.LoginChannel rejects truncated OP.ack, OP.ackAll, OP.group, and OP.fragment with LoginError(protocol)', () => {
  const malformed = [
    Buffer.from([0, OP.ack]),
    Buffer.from([0, OP.ack, 0]),
    Buffer.from([0, OP.ackAll]),
    Buffer.from([0, OP.ackAll, 0]),
    Buffer.from([0, OP.group, 0xff]),
    Buffer.from([0, OP.group, 0xff, 0xff]),
    Buffer.from([0, OP.group, 0xff, 0xff, 0xff]),
    Buffer.from([0, OP.group, 0xff, 0xff, 0xff, 0xff]),
    Buffer.from([0, OP.group, 0xff, 0xff, 0xff, 0xff, 0x00]),
    Buffer.from([0, OP.fragment, 0, 0, 0x01]),
    Buffer.from([0, OP.fragment, 0, 0, 0x01, 0x02]),
    Buffer.from([0, OP.fragment, 0, 0, 0x01, 0x02, 0x03]),
  ];

  for (const pkt of malformed) {
    const channel = new LoginChannel(() => {}, () => {});
    assert.throws(
      () => channel.process(pkt),
      err => err instanceof LoginError && err.code === 'protocol',
      `expected LoginError(protocol) for ${pkt.toString('hex')}`,
    );
  }
});

test('terrain/generator Reader.str and snapshot.readSnapshot fail fast on unterminated strings', () => {
  const r = new TerrainReader(Buffer.from('abc', 'latin1'));
  assert.throws(() => r.str(), /Unterminated (?:terrain )?string/);

  const otnl = Buffer.alloc(7);
  otnl.writeInt32LE(5000000, 0);
  otnl.write('abc', 4, 'latin1');
  const ws = makeForm('WSNP', makeForm('0001', makeChunk('OTNL', otnl)));
  const start = performance.now();
  assert.throws(() => readSnapshot(ws), /Unterminated string|Invalid world snapshot string count/);
  assert.ok(performance.now() - start < 200);
});

test('DataTable rejects truncated headers, negative counts, and huge zero-column row bombs', () => {
  const emptyCols = Buffer.alloc(4);
  const emptyType = Buffer.alloc(0);
  const zeroRows = Buffer.alloc(4);

  const cases = [
    { name: 'short COLS', cols: Buffer.alloc(2), type: emptyType, rows: zeroRows, re: /Truncated datatable/ },
    { name: 'short ROWS', cols: emptyCols, type: emptyType, rows: Buffer.alloc(3), re: /Truncated datatable/ },
    { name: 'negative col count', cols: (() => { const b = Buffer.alloc(4); b.writeInt32LE(-1); return b; })(), type: emptyType, rows: zeroRows, re: /Invalid datatable (?:size|column count|row count)/ },
    { name: 'negative row count', cols: emptyCols, type: emptyType, rows: (() => { const b = Buffer.alloc(4); b.writeInt32LE(-1); return b; })(), re: /Invalid datatable (?:size|column count|row count)/ },
    { name: 'huge 0-col row bomb', cols: emptyCols, type: emptyType, rows: (() => { const b = Buffer.alloc(4); b.writeInt32LE(0x10000000); return b; })(), re: /Invalid datatable (?:size|column count|row count)/ },
    { name: 'huge 1-col row bomb', cols: Buffer.from([1, 0, 0, 0, 0x61, 0]), type: Buffer.from([0x73, 0]), rows: (() => { const b = Buffer.alloc(4); b.writeInt32LE(100000); return b; })(), re: /Invalid datatable (?:size|column count|row count)/ },
  ];

  for (const c of cases) {
    const dt = makeForm('DTII', makeForm('0001', Buffer.concat([
      makeChunk('COLS', c.cols),
      makeChunk('TYPE', c.type),
      makeChunk('ROWS', c.rows),
    ])));
    assert.throws(() => new DataTable(dt), c.re, c.name);
  }
});

test('parseWorld rejects non-finite floats, huge string bombs, and deterministic mutations cleanly', () => {
  const actor = { id: '1', name: 'Tester' };
  const makeMsg = (name, ...fields) => {
    const h = Buffer.alloc(6);
    h.writeUInt16LE(fields.length + 1, 0);
    h.writeUInt32LE(opcode(name), 2);
    return Buffer.concat([h, ...fields]);
  };

  // Non-finite floats in ServerWeatherMessage
  for (const bits of [0x7fc00000, 0x7f800000, 0xff800000]) {
    const w = Buffer.alloc(16);
    w.writeInt32LE(1, 0);
    w.writeUInt32LE(bits, 4);
    assert.throws(() => parseWorld(makeMsg('ServerWeatherMessage', w), actor), err => err instanceof LoginError && err.code === 'protocol');
  }

  // Extended u16=65535 string bomb in ChatInstantMessageToClient
  const bomb = Buffer.alloc(6);
  bomb.writeUInt16LE(65535, 0);
  bomb.writeUInt32LE(0xffffffff, 2);
  assert.throws(() => parseWorld(makeMsg('ChatInstantMessageToClient', bomb), actor), err => err instanceof LoginError && err.code === 'protocol');

  // 500 deterministic mutations across several message opcodes
  const opNames = [
    'ClientPermissionsMessage', 'CmdStartScene', 'ServerWeatherMessage',
    'ObjControllerMessage', 'SceneCreateObjectByName', 'UpdateTransformMessage',
    'BaselinesMessage', 'DeltasMessage', 'SuiCreatePageMessage',
  ];
  let seed = 0x51a7c3d9;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  for (let i = 0; i < 500; i++) {
    const name = opNames[next() % opNames.length];
    const len = next() % 48;
    const body = Buffer.alloc(len);
    for (let j = 0; j < len; j++) body[j] = next() & 0xff;
    const pkt = makeMsg(name, body);
    const input = (i & 1) ? offsetUint8(pkt) : pkt;
    try {
      parseWorld(input, actor);
    } catch (err) {
      assert.ok(
        err instanceof LoginError && (err.code === 'protocol' || err.code === 'character' || err.code === 'gameRejected'),
        `unexpected error on ${name} trial ${i}: ${err?.constructor?.name}: ${err?.message}`,
      );
    }
  }
});

test('EntityIndex and sui.buildPage resist prototype-key pollution', () => {
  const idx = new EntityIndex();
  for (const key of ['__proto__', 'constructor', 'prototype', 'toString']) {
    idx.apply({ type: 'object', id: key, present: true, template: 'object/test.iff' });
    assert.equal(idx.get(key).id, key);
  }
  assert.equal(({}).polluted, undefined);

  const page = buildPage({
    template: 'script.messagebox',
    update: false,
    commands: [
      { code: 3, narrow: ['__proto__', 'text'], wide: ['bad'] },
    ],
  }, undefined, s => s);
  assert.equal(page.view.layout, 'unsupported');
  assert.equal(({}).polluted, undefined);
});
