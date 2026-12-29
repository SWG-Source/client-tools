import test from 'node:test';
import assert from 'node:assert/strict';
import { attachArchiveCache } from '../public/native/opfs-import.mjs';

const makeRow = (n, { name = `arc_${n}.tre`, bytes = 64, sha256 } = {}) => ({
  id: n.toString(16).padStart(32, '0'),
  name,
  bytes,
  sha256: sha256 ?? n.toString(16).padStart(64, 'a'),
});

const uleb = n => {
  const out = [];
  let v = BigInt(n);
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v !== 0n) b |= 0x80;
    out.push(b);
  } while (v !== 0n);
  return out;
};

const sleb = (bits, n) => {
  const out = [];
  let v = BigInt.asIntN(bits, BigInt(n));
  for (;;) {
    const b = Number(v & 0x7fn);
    v >>= 7n;
    const done = (v === 0n && (b & 0x40) === 0) || (v === -1n && (b & 0x40) !== 0);
    out.push(done ? b : b | 0x80);
    if (done) break;
  }
  return out;
};
const sleb64 = n => sleb(64, n);
const sleb32 = n => sleb(32, n);

const section = (id, bytes) => [id, ...uleb(bytes.length), ...bytes];

const strBytes = s => [...uleb(s.length), ...new TextEncoder().encode(s)];

// Build a small real WebAssembly module exporting:
// - pin(i32, i64) -> i32: checks slot === expectedSlot, ptr === expectedPtr,
//   signed ptr > 0, unsigned ptr > 0, signed ptr < 2^53, unsigned ptr < 2^53.
// - pin32(i32, i32) -> i32: returns 1 if arg1 === expectedLow.
// - free64(i64): records exact i64 pointer in global 0 (throws TypeError for Number).
// - free32(i32): records exact i32 pointer in global 1 (throws TypeError for BigInt).
// - getFreed64() -> i64
// - getFreed32() -> i32
function makeWasmAbiExports(expectedPtr) {
  const exp64 = BigInt(expectedPtr);
  const exp32 = Number(exp64 & 0xffffffffn);
  const limit = 1n << 53n;

  const typeSec = section(1, [
    6,
    0x60, 2, 0x7f, 0x7e, 1, 0x7f, // 0: (i32, i64) -> i32
    0x60, 2, 0x7f, 0x7f, 1, 0x7f, // 1: (i32, i32) -> i32
    0x60, 1, 0x7e, 0,             // 2: (i64) -> ()
    0x60, 1, 0x7f, 0,             // 3: (i32) -> ()
    0x60, 0, 1, 0x7e,             // 4: () -> i64
    0x60, 0, 1, 0x7f,             // 5: () -> i32
  ]);

  const funcSec = section(3, [6, 0, 1, 2, 3, 4, 5]);
  const globalSec = section(6, [
    2,
    0x7e, 1, 0x42, 0, 0x0b, // global 0: mut i64 = 0
    0x7f, 1, 0x41, 0, 0x0b, // global 1: mut i32 = 0
  ]);
  const exportSec = section(7, [
    6,
    ...strBytes('pin'), 0, 0,
    ...strBytes('pin32'), 0, 1,
    ...strBytes('free64'), 0, 2,
    ...strBytes('free32'), 0, 3,
    ...strBytes('getFreed64'), 0, 4,
    ...strBytes('getFreed32'), 0, 5,
  ]);

  // pin checks:
  //   (ptr == exp64) & (ptr >s 0) & (ptr >u 0) & (ptr <s 2^53) & (ptr <u 2^53)
  const pinBody = [
    0, // 0 locals
    0x20, 1, 0x42, ...sleb64(exp64), 0x51,
    0x20, 1, 0x42, ...sleb64(0n), 0x55, 0x71,
    0x20, 1, 0x42, ...sleb64(0n), 0x56, 0x71,
    0x20, 1, 0x42, ...sleb64(limit), 0x53, 0x71,
    0x20, 1, 0x42, ...sleb64(limit), 0x54, 0x71,
    0x0b,
  ];
  const pin32Body = [
    0,
    0x20, 1, 0x41, ...sleb32(exp32), 0x46,
    0x0b,
  ];
  const free64Body = [0, 0x20, 0, 0x24, 0, 0x0b];
  const free32Body = [0, 0x20, 0, 0x24, 1, 0x0b];
  const getFreed64Body = [0, 0x23, 0, 0x0b];
  const getFreed32Body = [0, 0x23, 1, 0x0b];
  const bodies = [pinBody, pin32Body, free64Body, free32Body, getFreed64Body, getFreed32Body];
  const codeSec = section(10, [
    bodies.length,
    ...bodies.flatMap(b => [...uleb(b.length), ...b]),
  ]);

  const bytes = Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...typeSec,
    ...funcSec,
    ...globalSec,
    ...exportSec,
    ...codeSec,
  ]);
  return new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
}

const makeHeapMock = (byteLength, onWrite) => ({
  byteLength,
  set(view, offset) {
    onWrite?.(view, offset);
  },
});

const decoder = new TextDecoder();

test('F5-750 BOUNDS: rejects invalid BigInt/Number/non-primitive pointers and preserves exact free(p) contract', async () => {
  const rows = [makeRow(1)];
  const maxValid = Number.MAX_SAFE_INTEGER - 65;

  const falsyPtrs = [0, -0, 0n, NaN, null, undefined, false, ''];
  for (const ptr of falsyPtrs) {
    const freed = [];
    const m = {
      HEAPU8: new Uint8Array(256),
      _malloc: () => ptr,
      _free: p => freed.push(p),
      _swg_archive_opfs_pin: assert.fail,
      _swg_archive_opfs_enable: assert.fail,
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), false);
    assert.deepEqual(freed, []);
  }

  const truthyInvalidPtrs = [
    -1,
    -1n,
    -65,
    -0x100000000n,
    -(1n << 63n),
    -(1n << 64n) + 17n,
    maxValid + 1,
    BigInt(maxValid + 1),
    Number.MAX_SAFE_INTEGER,
    BigInt(Number.MAX_SAFE_INTEGER),
    1n << 53n,
    (1n << 53n) + 1n,
    (1n << 63n) - 1n,
    1n << 63n,
    (1n << 63n) + 17n,
    (1n << 64n) - 1n,
    1n << 64n,
    (1n << 64n) + 17n,
    1n << 128n,
    0.5,
    1.1,
    16.0001,
    Number.EPSILON,
    Number.MIN_VALUE,
    Infinity,
    -Infinity,
    '16',
    '16n',
    true,
    {},
    [],
    Object(16),
    Object(16n),
    Symbol('ptr'),
    { valueOf: () => 16 },
  ];
  for (const ptr of truthyInvalidPtrs) {
    const freed = [];
    let selectedInfo;
    const m = {
      HEAPU8: makeHeapMock(Number.MAX_SAFE_INTEGER),
      _malloc: () => ptr,
      _free: p => freed.push(p),
      _swg_archive_opfs_pin: assert.fail,
      _swg_archive_opfs_enable: assert.fail,
    };
    assert.equal(
      await attachArchiveCache(m, rows, { mode: '1', onSelection: info => { selectedInfo = info; } }),
      false,
      `expected false for ptr=${String(ptr)}`,
    );
    assert.equal(freed.length, 1, `expected _free called once for ptr=${String(ptr)}`);
    assert.equal(Object.is(freed[0], ptr), true, `expected exact pointer preserved for _free`);
    assert.deepEqual(selectedInfo, { eligible: 1, selected: 0 });
  }

  // Exact upper safe boundary (MAX_SAFE_INTEGER - 65) succeeds for both Number and BigInt.
  for (const ptr of [maxValid, BigInt(maxValid)]) {
    const wasm = makeWasmAbiExports(ptr);
    const events = [];
    const m = {
      HEAPU8: makeHeapMock(Number.MAX_SAFE_INTEGER, (view, offset) => {
        assert.equal(offset, maxValid);
        assert.equal(decoder.decode(view), rows[0].sha256 + '\0');
        events.push('write');
      }),
      _malloc: () => ptr,
      _free(p) {
        assert.equal(Object.is(p, ptr), true);
        assert.equal(typeof p, typeof ptr);
        events.push('free');
      },
      _swg_archive_opfs_pin: (slot, address) => {
        assert.equal(slot, 0);
        assert.equal(typeof address, 'bigint');
        events.push('pin');
        return wasm.pin(slot, address);
      },
      _swg_archive_opfs_enable() {
        events.push('enable');
        return 1;
      },
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), true);
    assert.deepEqual(events, ['write', 'pin', 'free', 'enable']);
  }
});

test('F5-750 HEAP: handles Wasm memory.grow(), detach via transfer(), stale view, shrinking resizable buffer, and bad HEAPU8', async () => {
  const rows = [makeRow(1), makeRow(2)];
  const ptr = 16n;

  // 1. memory.grow() between malloc and first write (m.HEAPU8 updated before loop).
  {
    const mem = new WebAssembly.Memory({ initial: 1, maximum: 4 });
    const oldView = new Uint8Array(mem.buffer);
    let currentHeap = oldView;
    const events = [];
    const m = {
      get HEAPU8() { return currentHeap; },
      _malloc() {
        mem.grow(1);
        assert.equal(oldView.byteLength, 0);
        currentHeap = new Uint8Array(mem.buffer);
        return ptr;
      },
      _free(p) { assert.equal(p, ptr); events.push('free'); },
      _swg_archive_opfs_pin(slot, address) {
        assert.equal(address, ptr);
        assert.equal(decoder.decode(currentHeap.subarray(16, 81)), rows[slot].sha256 + '\0');
        events.push(`pin:${slot}`);
        return 1;
      },
      _swg_archive_opfs_enable() { events.push('enable'); return 1; },
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), true);
    assert.deepEqual(events, ['pin:0', 'pin:1', 'free', 'enable']);
  }

  // 2. memory.grow() mid-copy inside pin(0), updating m.HEAPU8 before row 1.
  {
    const mem = new WebAssembly.Memory({ initial: 1, maximum: 4 });
    const oldView = new Uint8Array(mem.buffer);
    let currentHeap = oldView;
    const events = [];
    const m = {
      get HEAPU8() { return currentHeap; },
      _malloc: () => ptr,
      _free(p) { assert.equal(p, ptr); events.push('free'); },
      _swg_archive_opfs_pin(slot, address) {
        assert.equal(address, ptr);
        assert.equal(decoder.decode(currentHeap.subarray(16, 81)), rows[slot].sha256 + '\0');
        events.push(`pin:${slot}`);
        if (slot === 0) {
          mem.grow(1);
          assert.equal(oldView.byteLength, 0);
          currentHeap = new Uint8Array(mem.buffer);
        }
        return 1;
      },
      _swg_archive_opfs_enable() { events.push('enable'); return 1; },
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), true);
    assert.deepEqual(events, ['pin:0', 'pin:1', 'free', 'enable']);
  }

  // 3. ArrayBuffer.transfer() detach between malloc and row 0 write.
  {
    const buf = new ArrayBuffer(256);
    const view = new Uint8Array(buf);
    let freed = 0;
    const m = {
      HEAPU8: view,
      _malloc() {
        buf.transfer();
        assert.equal(view.byteLength, 0);
        return ptr;
      },
      _free(p) { assert.equal(p, ptr); freed++; },
      _swg_archive_opfs_pin: assert.fail,
      _swg_archive_opfs_enable: assert.fail,
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), false);
    assert.equal(freed, 1);
  }

  // 4. memory.grow() mid-copy WITHOUT refreshing m.HEAPU8 (stale detached view on row 1).
  {
    const mem = new WebAssembly.Memory({ initial: 1, maximum: 4 });
    const stale = new Uint8Array(mem.buffer);
    const events = [];
    const m = {
      HEAPU8: stale,
      _malloc: () => ptr,
      _free(p) { assert.equal(p, ptr); events.push('free'); },
      _swg_archive_opfs_pin(slot) {
        events.push(`pin:${slot}`);
        mem.grow(1);
        return 1;
      },
      _swg_archive_opfs_enable: assert.fail,
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), false);
    assert.deepEqual(events, ['pin:0', 'free']);
  }

  // 5. Resizable ArrayBuffer shrinks below base + 65 mid-copy.
  {
    const buf = new ArrayBuffer(256, { maxByteLength: 512 });
    const view = new Uint8Array(buf);
    const events = [];
    const m = {
      HEAPU8: view,
      _malloc: () => ptr,
      _free(p) { assert.equal(p, ptr); events.push('free'); },
      _swg_archive_opfs_pin(slot) {
        events.push(`pin:${slot}`);
        buf.resize(80); // base(16) + 65 = 81 > 80
        return 1;
      },
      _swg_archive_opfs_enable: assert.fail,
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), false);
    assert.deepEqual(events, ['pin:0', 'free']);
  }

  // 6. Subarray with non-zero byteOffset and exact 65-byte fit.
  {
    const backing = new Uint8Array(256);
    const view = backing.subarray(32, 32 + 16 + 65);
    let freed = 0;
    const m = {
      HEAPU8: view,
      _malloc: () => ptr,
      _free(p) { assert.equal(p, ptr); freed++; },
      _swg_archive_opfs_pin(slot, address) {
        assert.equal(address, ptr);
        assert.equal(decoder.decode(backing.subarray(32 + 16, 32 + 16 + 65)), rows[slot].sha256 + '\0');
        return 1;
      },
      _swg_archive_opfs_enable: () => 1,
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), true);
    assert.equal(freed, 1);
  }

  // 7. Missing, undersized, invalid byteLength, or throwing HEAPU8/set always frees.
  const badHeaps = [
    null,
    undefined,
    new Uint8Array(16 + 64),
    { byteLength: NaN, set: assert.fail },
    { byteLength: undefined, set: assert.fail },
    { byteLength: -1, set: assert.fail },
  ];
  for (const heap of badHeaps) {
    let freed = 0;
    const m = {
      HEAPU8: heap,
      _malloc: () => ptr,
      _free(p) { assert.equal(p, ptr); freed++; },
      _swg_archive_opfs_pin: assert.fail,
      _swg_archive_opfs_enable: assert.fail,
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), false);
    assert.equal(freed, 1);
  }

  for (const makeBad of [
    () => ({ get HEAPU8() { throw new Error('heap getter boom'); } }),
    () => ({ HEAPU8: { get byteLength() { throw new Error('len boom'); }, set: assert.fail } }),
    () => ({ HEAPU8: { byteLength: Symbol('len'), set: assert.fail } }),
    () => ({ HEAPU8: { byteLength: 256, set() { throw new RangeError('set boom'); } } }),
  ]) {
    let freed = 0;
    const m = Object.defineProperties(makeBad(), {
      _malloc: { value: () => ptr },
      _free: { value: p => { assert.equal(p, ptr); freed++; } },
      _swg_archive_opfs_pin: { value: assert.fail },
      _swg_archive_opfs_enable: { value: assert.fail },
    });
    await assert.rejects(attachArchiveCache(m, rows, { mode: '1' }));
    assert.equal(freed, 1);
  }
});

test('F5-750 ALLOCATOR-AND-FREE: guards missing _malloc/_free, propagates malloc throws, guarantees free on pin/enable errors and aborts', async () => {
  const rows = [makeRow(1), makeRow(2)];
  const ptr = 0x100000011n;

  // 1. Missing or non-function _malloc/_free returns false before spawning any worker.
  for (const badAlloc of [
    { _malloc: undefined, _free() {} },
    { _malloc: null, _free() {} },
    { _malloc: 42, _free() {} },
    { _malloc: () => ptr, _free: undefined },
    { _malloc: () => ptr, _free: null },
    { _malloc: () => ptr, _free: 'free' },
  ]) {
    let workerSpawned = 0;
    class GuardWorker { constructor() { workerSpawned++; } }
    const m = {
      HEAPU8: makeHeapMock(Number(ptr) + 65),
      ...badAlloc,
      _swg_archive_opfs_pin: assert.fail,
      _swg_archive_opfs_enable: assert.fail,
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), false);
    assert.equal(
      await attachArchiveCache(m, rows, { mode: 'fit', WorkerClass: GuardWorker, consent: () => true }),
      false,
    );
    assert.equal(workerSpawned, 0);
  }

  // 2. beforeEnable() removing _free must return false without calling _malloc or _pin.
  {
    let mallocCalls = 0;
    const m = {
      HEAPU8: makeHeapMock(Number(ptr) + 65),
      _malloc() { mallocCalls++; return ptr; },
      _free() {},
      _swg_archive_opfs_pin: assert.fail,
      _swg_archive_opfs_enable: assert.fail,
    };
    const ok = await attachArchiveCache(m, rows, {
      mode: '1',
      beforeEnable() { delete m._free; },
    });
    assert.equal(ok, false);
    assert.equal(mallocCalls, 0);
  }

  // 3. malloc throwing propagates cleanly without calling free/pin/enable.
  {
    const m = {
      HEAPU8: makeHeapMock(Number(ptr) + 65),
      _malloc() { throw new RangeError('oom'); },
      _free: assert.fail,
      _swg_archive_opfs_pin: assert.fail,
      _swg_archive_opfs_enable: assert.fail,
    };
    await assert.rejects(attachArchiveCache(m, rows, { mode: '1' }), /oom/);
  }

  // 4. pin returning any non-1 value frees once and skips enable.
  for (const ret of [0, -1, 1n, true, 2, null, undefined, '1']) {
    const events = [];
    const m = {
      HEAPU8: makeHeapMock(Number(ptr) + 65),
      _malloc: () => ptr,
      _free(p) { assert.equal(p, ptr); events.push('free'); },
      _swg_archive_opfs_pin() { events.push('pin'); return ret; },
      _swg_archive_opfs_enable: assert.fail,
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), false);
    assert.deepEqual(events, ['pin', 'free']);
  }

  // 5. pin throwing on row 0 or row 1 always frees once and skips enable.
  for (const failSlot of [0, 1]) {
    const events = [];
    const m = {
      HEAPU8: makeHeapMock(Number(ptr) + 65),
      _malloc: () => ptr,
      _free(p) { assert.equal(p, ptr); events.push('free'); },
      _swg_archive_opfs_pin(slot) {
        events.push(`pin:${slot}`);
        if (slot === failSlot) throw new Error(`pin trap ${slot}`);
        return 1;
      },
      _swg_archive_opfs_enable: assert.fail,
    };
    await assert.rejects(attachArchiveCache(m, rows, { mode: '1' }), new RegExp(`pin trap ${failSlot}`));
    assert.deepEqual(events, failSlot === 0 ? ['pin:0', 'free'] : ['pin:0', 'pin:1', 'free']);
  }

  // 6. enable returning non-1 or throwing happens strictly AFTER free.
  for (const ret of [0, false, 1n, 2, undefined]) {
    const events = [];
    const m = {
      HEAPU8: makeHeapMock(Number(ptr) + 65),
      _malloc: () => ptr,
      _free(p) { assert.equal(p, ptr); events.push('free'); },
      _swg_archive_opfs_pin() { events.push('pin'); return 1; },
      _swg_archive_opfs_enable() { events.push('enable'); return ret; },
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), false);
    assert.deepEqual(events, ['pin', 'pin', 'free', 'enable']);
  }
  {
    const events = [];
    const m = {
      HEAPU8: makeHeapMock(Number(ptr) + 65),
      _malloc: () => ptr,
      _free(p) { assert.equal(p, ptr); events.push('free'); },
      _swg_archive_opfs_pin() { events.push('pin'); return 1; },
      _swg_archive_opfs_enable() { events.push('enable'); throw new Error('enable boom'); },
    };
    await assert.rejects(attachArchiveCache(m, rows, { mode: '1' }), /enable boom/);
    assert.deepEqual(events, ['pin', 'pin', 'free', 'enable']);
  }

  // 7. free throwing on pin failure still runs once and blocks enable.
  {
    let freeCalls = 0;
    const m = {
      HEAPU8: makeHeapMock(Number(ptr) + 65),
      _malloc: () => ptr,
      _free() { freeCalls++; throw new Error('free boom'); },
      _swg_archive_opfs_pin() { return 0; },
      _swg_archive_opfs_enable: assert.fail,
    };
    await assert.rejects(attachArchiveCache(m, rows, { mode: '1' }), /free boom/);
    assert.equal(freeCalls, 1);
  }

  // 8. Aborted before call or inside beforeEnable never calls allocator or pin.
  {
    const preAborted = new AbortController();
    preAborted.abort();
    const m = {
      HEAPU8: makeHeapMock(Number(ptr) + 65),
      _malloc: assert.fail,
      _free: assert.fail,
      _swg_archive_opfs_pin: assert.fail,
      _swg_archive_opfs_enable: assert.fail,
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1', signal: preAborted.signal }), false);

    const lateAbort = new AbortController();
    assert.equal(
      await attachArchiveCache(m, rows, {
        mode: '1',
        signal: lateAbort.signal,
        beforeEnable() { lateAbort.abort(); },
      }),
      false,
    );
  }
});

test('F5-750 I64-ABI: signed/unsigned i64 coherence, no wraparound truncation, and real Wasm pin/free ABI preservation', async () => {
  const highPtr = 0x1_2345_6789;
  const rows = [
    makeRow(0),
    { id: '9'.repeat(32), name: 'unpinned.tre', bytes: 64 }, // gap at catalog index 1
    makeRow(2),
    makeRow(3, { sha256: makeRow(2).sha256 }),
  ];

  // Mathematical invariant: for every accepted pointer, signed and unsigned i64 agree.
  for (const ptr of [1, 17, 0x1_0000_0000, highPtr, Number.MAX_SAFE_INTEGER - 65]) {
    const b = BigInt(ptr);
    assert.equal(BigInt.asUintN(64, b), b);
    assert.equal(BigInt.asIntN(64, b), b);
  }

  // Values whose asUintN(64) or asIntN(64) would wrap to a small valid address MUST be rejected.
  const wrappedCandidates = [
    (1n << 64n) + 17n,
    -(1n << 64n) + 17n,
    (1n << 65n) + 17n,
    -1n, // asUintN(64) = UINT64_MAX
  ];
  assert.equal(BigInt.asUintN(64, (1n << 64n) + 17n), 17n);
  assert.equal(BigInt.asIntN(64, -(1n << 64n) + 17n), 17n);
  for (const ptr of wrappedCandidates) {
    const freed = [];
    const m = {
      HEAPU8: makeHeapMock(256),
      _malloc: () => ptr,
      _free: p => freed.push(p),
      _swg_archive_opfs_pin: assert.fail,
      _swg_archive_opfs_enable: assert.fail,
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), false);
    assert.deepEqual(freed, [ptr]);
  }

  // 1. Raw Wasm (param i32 i64) + raw Wasm free(i64) with BigInt malloc ABI.
  {
    const wasm = makeWasmAbiExports(BigInt(highPtr));
    const slots = [];
    const m = {
      HEAPU8: makeHeapMock(highPtr + 65, (view, offset) => {
        assert.equal(offset, highPtr);
        assert.equal(view.byteLength, 65);
      }),
      _malloc: () => BigInt(highPtr),
      _free: wasm.free64,
      _swg_archive_opfs_pin: (slot, address) => {
        slots.push([slot, address]);
        return wasm.pin(slot, address);
      },
      _swg_archive_opfs_enable: () => 1,
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), true);
    assert.deepEqual(slots, [[0, BigInt(highPtr)], [2, BigInt(highPtr)], [3, BigInt(highPtr)]]);
    assert.equal(wasm.getFreed64(), BigInt(highPtr));
  }

  // 2. Raw Wasm (param i32 i64) + Emscripten Number-only malloc/free ABI.
  {
    const wasm = makeWasmAbiExports(BigInt(highPtr));
    const seen = [];
    const m = {
      HEAPU8: makeHeapMock(highPtr + 65, (view, offset) => {
        assert.equal(offset, highPtr);
        seen.push(decoder.decode(view));
      }),
      _malloc: () => highPtr,
      _free(p) {
        if (typeof p !== 'number') throw new TypeError('expected Number pointer');
        assert.equal(p, highPtr);
        seen.push('free-number');
      },
      _swg_archive_opfs_pin: wasm.pin,
      _swg_archive_opfs_enable() {
        seen.push('enable');
        return 1;
      },
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), true);
    assert.deepEqual(seen, [
      rows[0].sha256 + '\0',
      rows[2].sha256 + '\0',
      rows[3].sha256 + '\0',
      'free-number',
      'enable',
    ]);
  }

  // 3. Low pointer with Number malloc + real Wasm free32(i32) + real Wasm pin(i32, i64).
  {
    const lowPtr = 17;
    const wasm = makeWasmAbiExports(BigInt(lowPtr));
    const m = {
      HEAPU8: new Uint8Array(lowPtr + 65),
      _malloc: () => lowPtr,
      _free: wasm.free32,
      _swg_archive_opfs_pin: wasm.pin,
      _swg_archive_opfs_enable: () => 1,
    };
    assert.equal(await attachArchiveCache(m, rows, { mode: '1' }), true);
    assert.equal(wasm.getFreed32(), lowPtr);
  }

  // 4. Misconfigured Wasm32 pin(i32, i32) throws TypeError on BigInt, yet _free(p) still runs with original ABI.
  {
    const lowPtr = 17;
    const wasm = makeWasmAbiExports(BigInt(lowPtr));
    const m = {
      HEAPU8: new Uint8Array(lowPtr + 65),
      _malloc: () => lowPtr,
      _free: wasm.free32,
      _swg_archive_opfs_pin: wasm.pin32,
      _swg_archive_opfs_enable: assert.fail,
    };
    await assert.rejects(attachArchiveCache(m, rows, { mode: '1' }), TypeError);
    assert.equal(wasm.getFreed32(), lowPtr);
  }
});
