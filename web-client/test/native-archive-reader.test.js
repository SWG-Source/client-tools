// OsFile.cpp, [SharedFile] archiveReader: the one thread that asks for all archive bytes. Its JavaScript is taken from the source and
// asked by hand, with an imitated fetch: right answers arrive whole and only in their own place, anything else is refused, so that the
// game asks again the old way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { source } from './native-cpp-unit.mjs';

const text = source('source/engine/shared/library/sharedFile/src/linux/OsFile.cpp');

function readerScript() {
  let s = text.slice(text.indexOf('EM_JS(void, swg_archive_reader_start'));
  s = s.slice(s.indexOf('{') + 1, s.indexOf('\n});'));
  const on = [true];   // as built: wasm64, not offline
  return s.split('\n').filter(l => {
    const t = l.trim();
    if (t.startsWith('#if')) { on.push(t.includes('__wasm64__')); return false; }
    if (t === '#else') { on.push(!on.pop()); return false; }
    if (t === '#endif') { on.pop(); return false; }
    return on.every(Boolean);
  }).join('\n');
}

const slots = 6, slotWords = 10, control = 1024, heapStart = 65536, total = 9999999;

function start(fetch, origin = 'http://127.0.0.1:1', quietMs = 10000) {
  const wasmMemory = new WebAssembly.Memory({ initial: 32, maximum: 32, shared: true });
  const words = new Int32Array(wasmMemory.buffer);
  words[control / 4 + 1] = quietMs;
  const timer = (work, ms) => setInterval(work, ms).unref();   // the reader's clock runs for good; the test must end
  new Function('ctl', 'slots', 'wasmMemory', 'self', 'fetch', 'UTF8ToString', 'setInterval', readerScript())(BigInt(control), slots, wasmMemory, { location: { origin } }, fetch, () => 'abc', timer);
  const ask = async (k, offset, length, dest) => {
    const s = control / 4 + 2 + k * slotWords;
    words[s + 1] = offset; words[s + 2] = length; words[s + 3] = total;
    new Float64Array(wasmMemory.buffer, (s + 6) * 4, 2).set([4096, dest]);
    Atomics.store(words, s, 1); Atomics.notify(words, s);
    for (;;) {
      const v = Atomics.load(words, s);
      if (v === 2) break;
      const w = Atomics.waitAsync(words, s, v, 5000);
      if (w.async && await w.value === 'timed-out') throw new Error('no answer');
    }
    Atomics.store(words, s, 0); Atomics.notify(words, s);
    return words[s + 4];
  };
  return { ask, quiet: k => words[control / 4 + 2 + k * slotWords + 5], bytes: new Uint8Array(wasmMemory.buffer), status: () => Atomics.load(words, control / 4) };
}

const value = at => at * 7 + 3 & 255;

function answer(url, options, change = {}) {
  const [from, to] = options.headers.Range.slice(6).split('-').map(Number);
  const bytes = Uint8Array.from({ length: to - from + 1 + (change.extra || 0) }, (_, i) => value(from + i));
  const pieces = [];
  for (let i = 0; i < bytes.length; i += 1000) pieces.push(bytes.slice(i, i + 1000));
  const body = new ReadableStream({ type: 'bytes', pull(c) { const p = pieces.shift(); if (p) c.enqueue(p); else { c.close(); c.byobRequest?.respond(0); } } });
  const headers = new Headers({ 'Content-Range': `bytes ${change.range || from + '-' + to}/${total}`, ...change.headers });
  return { status: change.status || 206, url: change.url || url, headers, body };
}

test('answers arrive whole, side by side, and nothing beside them is touched', async () => {
  let running = 0, most = 0;
  const r = start(async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:1/native/archive/abc');
    most = Math.max(most, ++running);
    await new Promise(done => setTimeout(done, 5));
    --running;
    return answer(url, options);
  });
  assert.equal(r.status(), 2);
  for (let round = 0; round < 5; ++round) {
    r.bytes.fill(0, heapStart);
    const lengths = [1, 999, 1000, 1001, 5000, 70000];
    const got = await Promise.all(lengths.map((n, k) => r.ask(k, 100 + round * k, n, heapStart + k * 80000 + 8)));
    assert.deepEqual(got, lengths);
    lengths.forEach((n, k) => {
      const at = heapStart + k * 80000;
      assert.ok(r.bytes.subarray(at, at + 8).every(b => b === 0) && r.bytes.subarray(at + 8 + n, at + 80000).every(b => b === 0));
      for (let i = 0; i < n; ++i) if (r.bytes[at + 8 + i] !== value(100 + round * k + i)) assert.fail(`byte ${i} of ${n}`);
    });
  }
  assert.equal(most, slots);
});

test('a wrong answer is never taken for a right one, and the next request works again', async () => {
  let change = {};
  const r = start(async (url, options) => { if (change.fail) throw new TypeError('gone'); return answer(url, options, change); });
  for (change of [{ status: 200 }, { status: 404 }, { range: '0-4' }, { url: 'http://127.0.0.1:1/other' }, { headers: { 'Content-Encoding': 'gzip' } }, { extra: 5000 }, { extra: -10 }, { fail: true }]) {
    r.bytes.fill(0, heapStart);
    assert.notEqual(await r.ask(0, 50, 3000, heapStart), 3000, JSON.stringify(change));
    assert.ok(r.bytes.subarray(heapStart + 3000).every(b => b === 0), 'written past the end: ' + JSON.stringify(change));
    change = {};
    assert.equal(await r.ask(0, 50, 3000, heapStart), 3000);
  }
});

// An answer whose body sends nothing and ends only when it is broken off.
const silent = (url, options) => ({ ...answer(url, options), body: new ReadableStream({ type: 'bytes', start(c) { options.signal.addEventListener('abort', () => c.error(options.signal.reason)); } }) });

test('an answer that stays silent is broken off and asked for once more, a slow one is not', async () => {
  let asked = 0, silences = 1;
  const r = start(async (url, options) => ++asked <= silences ? silent(url, options) : answer(url, options), undefined, 200);
  assert.equal(await r.ask(0, 50, 3000, heapStart), 3000);
  assert.deepEqual([asked, r.quiet(0)], [2, 1]);
  asked = 0; silences = 2;
  assert.notEqual(await r.ask(0, 50, 3000, heapStart), 3000);   // twice: the game asks the other way
  assert.deepEqual([asked, r.quiet(0)], [2, 2]);

  let requests = 0;
  const slow = start(async (url, options) => {
    ++requests;
    let at = 0;
    const body = new ReadableStream({ type: 'bytes', async pull(c) {
      if (at === 8) { c.close(); c.byobRequest?.respond(0); return; }
      await new Promise(done => setTimeout(done, 60));
      c.enqueue(Uint8Array.of(value(50 + at++)));
    } });
    return { ...answer(url, options), body };
  }, undefined, 200);
  assert.equal(await slow.ask(0, 50, 8, heapStart), 8);   // 480 ms in all, never 200 without a byte
  assert.deepEqual([requests, slow.quiet(0)], [1, 0]);
});

test('elsewhere than on the local page the reader says no, and the game reads as before', () => {
  assert.equal(start(async () => {}, 'https://example.org').status(), -1);
  assert.match(source('source/engine/shared/library/sharedFile/src/shared/FileStreamer.cpp'), /getKeyBool\("SharedFile", "archiveReader", true\)/);
});
