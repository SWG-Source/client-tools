import assert from 'node:assert/strict';
import test from 'node:test';
import { Interactions, ownedItems } from '../lib/interactions.js';
import { parseUniqueJson } from '../lib/unique-json.js';
import { decodeTable, Strings } from '../lib/strings.js';
import { answerConversation, menuRequest, movement } from '../lib/world-messages.js';

function u32le(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}

function u32be(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, false);
  return b;
}

function concatBytes(...parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function makeStfBytes(key, value) {
  const keyBytes = new TextEncoder().encode(key);
  const valUnits = new Uint8Array(value.length * 2);
  const dv = new DataView(valUnits.buffer);
  for (let i = 0; i < value.length; i++) dv.setUint16(i * 2, value.charCodeAt(i), true);
  return concatBytes(
    u32le(0xabcd),
    Uint8Array.of(1),
    u32le(16),
    u32le(1),
    u32le(7),
    u32le(0),
    u32le(value.length),
    valUnits,
    u32le(7),
    u32le(keyBytes.length),
    keyBytes,
  );
}

function makeTemplateIff(table, key) {
  const enc = new TextEncoder();
  const payload = concatBytes(
    enc.encode('objectName\0\x01\x01'),
    enc.encode(table),
    enc.encode('\0\x01'),
    enc.encode(key),
    Uint8Array.of(0),
  );
  const chunk = concatBytes(enc.encode('XXXX'), u32be(payload.length), payload);
  const formBody = concatBytes(enc.encode('TEST'), chunk);
  return concatBytes(enc.encode('FORM'), u32be(formBody.length), formBody);
}

test('RT-27-01: decodeTable and Strings.describe decode plain Uint8Array without Buffer prototype methods', () => {
  const stf = makeStfBytes('foo', 'Hi');
  const stfRef = makeStfBytes('test_key', 'Beacon');
  const iff = makeTemplateIff('ui', 'test_key');

  // 1. decodeTable works with plain Uint8Array even when globalThis.Buffer is undefined.
  const savedBuffer = globalThis.Buffer;
  try {
    globalThis.Buffer = undefined;
    const decoded = decodeTable(stf);
    assert.deepEqual([...decoded.entries()], [['foo', 'Hi']]);
  } finally {
    globalThis.Buffer = savedBuffer;
  }

  // 2. Strings.describe works when templateInfo receives a plain Uint8Array (not a Buffer)
  // even when Uint8Array.prototype.toString ignores encoding args.
  // Note: lib/iff.js still requires Buffer when globalThis.Buffer === undefined.
  const savedToString = Buffer.prototype.toString;
  Buffer.prototype.toString = function toString(enc, start, end) {
    if (enc === 'latin1' && start === undefined && end === undefined) {
      return Uint8Array.prototype.toString.call(this, enc);
    }
    return savedToString.call(this, enc, start, end);
  };
  try {
    const strings = new Strings({
      file(path) {
        if (path === 'object/test.iff') return iff;
        if (path === 'string/en/ui.stf') return stfRef;
      },
    });
    assert.equal(strings.describe({ template: 'object/test.iff' }).name, 'Beacon');
  } finally {
    Buffer.prototype.toString = savedToString;
  }
});

test('RT-27-05: movement rejects float32 overflow values that would encode Infinity', () => {
  assert.throws(
    () => movement('1', 1, 1, { position: [1e40, 0, 0], yaw: 0 }, 1),
    { code: 'invalidMessage' },
  );
  assert.throws(
    () => movement('1', 1, 1, { position: [0, 0, 0], yaw: 0 }, 1e40),
    { code: 'invalidMessage' },
  );
  assert.throws(
    () => movement('1', 1, 1, { position: [0, -1e40, 0], yaw: 0 }, 1),
    { code: 'invalidMessage' },
  );
  // Finite float32 values still succeed.
  assert.ok(movement('1', 1, 1, { position: [100.5, -2.25, 300], yaw: 1.5 }, 4.2).length > 0);
});

test('RT-27-06: menuRequest validates u8 sequence and answerConversation validates non-negative safe integer index', () => {
  for (const badSeq of [-1, 256, 1.5, NaN, Infinity, '1', null, undefined]) {
    assert.throws(() => menuRequest('1', '2', badSeq, false), { code: 'invalidMessage' }, String(badSeq));
  }
  assert.equal(menuRequest('1', '2', 0, false).at(-1), 0);
  assert.equal(menuRequest('1', '2', 255, false).at(-1), 255);

  for (const badIdx of [-1, 1.5, NaN, Infinity, -Infinity, '0', 'abc', null, undefined, {}, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => answerConversation('1', 1, badIdx), { code: 'invalidMessage' }, String(badIdx));
  }
  assert.ok(answerConversation('1', 1, 0).length > 0);
  assert.ok(answerConversation('1', 1, 3).length > 0);
});

test('RT-27-12: parseUniqueJson rejects non-finite numbers such as 1e309 and -1e309', () => {
  for (const bad of ['{"a":1e309}', '{"a":-1e309}', '[1e309]', '1e309', '{"x":{"y":1e309}}']) {
    assert.throws(() => parseUniqueJson(bad), /Invalid JSON/, bad);
  }
  assert.deepEqual(parseUniqueJson('{"a":1,"b":1e308,"c":-0.5}'), { a: 1, b: 1e308, c: -0.5 });
});

test('RT-25-06 & RT-25-07: Interactions.item checks action.kind and ownedItems rejects cycles/depth/zero-id', async () => {
  const strings = { radial: (t, l) => l || String(t), attributes: r => r };

  // Self-cycle, 2-cycle, orphan, zero item ID, and >12 depth chain are all dropped.
  assert.deepEqual(ownedItems([{ item: 1, parent: 1, type: 7, flags: 1 }], strings), []);
  assert.deepEqual(ownedItems([
    { item: 1, parent: 2, type: 7, flags: 1 },
    { item: 2, parent: 1, type: 7, flags: 1 },
  ], strings), []);
  assert.deepEqual(ownedItems([
    { item: 0, parent: 1, type: 7, flags: 1 },
    { item: 1, parent: 0, type: 7, flags: 1 },
  ], strings).map(e => e.item), [1]);
  assert.deepEqual(ownedItems([
    { item: 1, parent: 99, type: 7, flags: 1 },
  ], strings), []);
  const deep = Array.from({ length: 14 }, (_, i) => ({ item: i + 1, parent: i, type: 7, flags: 1 }));
  assert.equal(ownedItems(deep, strings).length, 13);

  // Valid root + child are preserved.
  assert.deepEqual(ownedItems([
    { item: 1, parent: 0, type: 200, flags: 1, label: 'Root' },
    { item: 2, parent: 1, type: 21, flags: 3, label: 'Use' },
  ], strings).map(e => e.item), [1, 2]);

  // Unexpected action.kind on item() selection branch must throw without sending or consuming menu.
  const sent = [];
  const ix = new Interactions('1', {
    strings,
    owned: key => (key === 'k1' ? { id: '3', life: 'k1' } : undefined),
  }, pkt => sent.push(pkt), () => 1);
  const menuPromise = ix.item({ kind: 'itemMenu', key: 'k1' }, 100);
  ix.receive({
    type: 'menu',
    id: '3',
    sequence: 1,
    entries: [{ item: 1, parent: 0, type: 21, flags: 3, label: 'Use' }],
  }, 101);
  const menu = await menuPromise;
  assert.equal(menu.status, 'live');
  assert.equal(sent.length, 1);

  for (const badKind of [undefined, 'examine', 'cancel', 'menu', '']) {
    assert.throws(
      () => ix.item({ kind: badKind, key: 'k1', menu: menu.menu, item: 1 }, 102),
      { code: 'invalidMessage' },
      String(badKind),
    );
  }
  assert.equal(sent.length, 1);

  // Valid itemSelect still succeeds and consumes the menu.
  assert.deepEqual(ix.item({ kind: 'itemSelect', key: 'k1', menu: menu.menu, item: 1 }, 103), { status: 'sent' });
  assert.equal(sent.length, 2);
});
