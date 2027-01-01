import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { controller } from '../tools/native-browser.mjs';
import { summarizeSamples } from '../tools/native-bench.mjs';
import { evaluatePresentation } from '../tools/check-native-presentation.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BENCH_SCRIPT = join(ROOT, 'tools', 'native-bench.mjs');
const DIAG_SCRIPT = join(ROOT, 'tools', 'native-diag.mjs');

const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const OVERSIZED_PAD = 'x'.repeat(MAX_FRAME_BYTES + 1);

// Deterministic Mulberry32 PRNG (no Math.random anywhere).
function makeRng(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int(min, max) {
      return min + Math.floor(next() * (max - min + 1));
    },
    pick(arr) {
      return arr[Math.floor(next() * arr.length)];
    },
    chance(p) {
      return next() < p;
    },
  };
}

function makeMockChild() {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  const writePipe = new PassThrough();
  const readPipe = new PassThrough();
  child.stdio = [null, null, null, writePipe, readPipe];
  return { child, writePipe, readPipe };
}

function extractRedactSecrets(filePath) {
  const src = readFileSync(filePath, 'utf8');
  const lines = src.split('\n');
  const chunks = [];
  for (const fnName of ['safeText', 'redactSecrets']) {
    const start = lines.findIndex(line => line.startsWith(`function ${fnName}(`));
    assert.ok(start >= 0, `Missing ${fnName} in ${filePath}`);
    let depth = 0;
    for (let i = start; i < lines.length; i++) {
      for (const ch of lines[i]) {
        if (ch === '{') depth++;
        if (ch === '}') depth--;
      }
      chunks.push(lines[i]);
      if (depth === 0 && i >= start) break;
    }
  }
  chunks.push('redactSecrets');
  return vm.runInNewContext(chunks.join('\n'), Object.create(null), { filename: filePath });
}

function assertNoBadNumbers(value, path = 'root') {
  if (typeof value === 'number') {
    assert.equal(Number.isFinite(value), true, `${path} must be finite, got ${value}`);
    assert.equal(Number.isNaN(value), false, `${path} must not be NaN`);
    assert.equal(Object.is(value, -0), false, `${path} must not be -0`);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      assertNoBadNumbers(v, `${path}.${k}`);
    }
  }
}

function splitRandomChunks(str, rng, maxChunks = 6) {
  if (!str.length) return [];
  const cuts = new Set();
  const target = rng.int(0, Math.min(maxChunks - 1, str.length - 1));
  for (let i = 0; i < target; i++) {
    cuts.add(rng.int(1, str.length - 1));
  }
  const points = [0, ...[...cuts].sort((a, b) => a - b), str.length];
  const chunks = [];
  for (let i = 0; i < points.length - 1; i++) {
    chunks.push(str.slice(points[i], points[i + 1]));
  }
  return chunks;
}

function nextReqId(writePipe) {
  const raw = writePipe.read();
  assert.ok(raw, 'expected outbound request frame on stdio[3]');
  const text = raw.toString('utf8');
  const first = text.slice(0, text.indexOf('\0'));
  return JSON.parse(first).id;
}

// --- 1. tools/native-browser.mjs ---

test('w10 fuzz native-browser: 100 randomized mixed chunk splits with proto pollution, oversized discard, and stdio[3] close vs error', async () => {
  const rng = makeRng(0x10a0b001);
  const hadOwn = Object.hasOwn(Object.prototype, 'error');
  const prevDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'error');

  try {
    for (let trial = 0; trial < 100; trial++) {
      const { child, writePipe, readPipe } = makeMockChild();
      const send = controller(child);
      const pollute = rng.chance(0.5);

      if (pollute) {
        Object.prototype.error = `polluted-${trial}`;
      } else {
        delete Object.prototype.error;
      }

      // Build a randomized stream of frames with deterministic expectations.
      const kind = rng.pick([
        'malformed-then-oversized',
        'nonobject-then-oversized',
        'falsy-error',
        'null-undef-error',
        'proto-inherited-valid',
        'oversized-discard-then-valid',
        'mixed-valid-after-bad',
        'stdio3-error-then-recover',
        'stdio3-close-terminal',
      ]);

      if (kind === 'malformed-then-oversized' || kind === 'nonobject-then-oversized') {
        const badFrame = kind === 'malformed-then-oversized'
          ? rng.pick(['{bad', '{"id":1,"unterminated', '{]', 'undefined'])
          : rng.pick(['null', '[]', '123', '"str"', 'true', 'false']);
        const p1 = send('Op.first');
        nextReqId(writePipe);
        let p2;
        p1.catch(() => { p2 = send('Op.second'); });

        const splitOversize = rng.chance(0.5);
        const prefix = badFrame + '\0' + OVERSIZED_PAD.slice(0, splitOversize ? MAX_FRAME_BYTES - 10 : MAX_FRAME_BYTES + 1);
        readPipe.write(prefix);
        if (splitOversize) {
          readPipe.write('z'.repeat(20));
        }

        if (kind === 'malformed-then-oversized') {
          await assert.rejects(p1, /JSON|Expected|Unexpected/i);
        } else {
          await assert.rejects(p1, /Malformed Chromium control message/);
        }

        if (!p2) p2 = send('Op.second');
        const id2 = nextReqId(writePipe);
        // Spoofed frame before NUL terminator must be discarded; valid frame after NUL must resolve p2.
        const tail = JSON.stringify({ id: id2, result: { spoof: trial } }) +
          '\0' +
          JSON.stringify({ id: id2, result: { ok: trial } }) +
          '\0';
        for (const chunk of splitRandomChunks(tail, rng, 5)) {
          readPipe.write(chunk);
        }
        assert.deepEqual(await p2, { ok: trial });
      } else if (kind === 'falsy-error') {
        const falsy = rng.pick(['', 0, false]);
        const p = send('Op.falsy');
        const id = nextReqId(writePipe);
        const noise = rng.chance(0.5) ? '\0\0' : '';
        const frame = noise + JSON.stringify({ id, error: falsy, result: { ignored: true } }) + '\0';
        for (const chunk of splitRandomChunks(frame, rng, 4)) {
          readPipe.write(chunk);
        }
        const expectedMsg = `Op.falsy: ${String(falsy)}`;
        await assert.rejects(p, err => err instanceof Error && err.message === expectedMsg);
      } else if (kind === 'null-undef-error' || kind === 'proto-inherited-valid') {
        const p = send('Op.ok');
        const id = nextReqId(writePipe);
        const payload = kind === 'null-undef-error'
          ? { id, error: rng.pick([null, undefined]), result: { trial, label: 'caf\u00e9' } }
          : { id, result: { trial, clean: true } };
        const frame = '\0' + JSON.stringify(payload) + '\0';
        for (const chunk of splitRandomChunks(frame, rng, 5)) {
          readPipe.write(chunk);
        }
        assert.deepEqual(await p, payload.result);
      } else if (kind === 'oversized-discard-then-valid') {
        const p1 = send('Op.big');
        nextReqId(writePipe);
        const half = rng.int(1024, MAX_FRAME_BYTES - 1024);
        readPipe.write(OVERSIZED_PAD.slice(0, half));
        readPipe.write(OVERSIZED_PAD.slice(half));
        await assert.rejects(p1, /exceeded limit/);

        const p2 = send('Op.afterBig');
        const id2 = nextReqId(writePipe);
        const spoof = JSON.stringify({ id: id2, error: 'spoof-inside-discard' });
        const valid = JSON.stringify({ id: id2, result: { afterBig: trial } });
        // Terminate the oversized frame right after spoof; valid frame follows.
        readPipe.write(spoof + '\0');
        for (const chunk of splitRandomChunks(valid + '\0', rng, 4)) {
          readPipe.write(chunk);
        }
        assert.deepEqual(await p2, { afterBig: trial });
      } else if (kind === 'mixed-valid-after-bad') {
        // Interleave empty NULs, unknown ID, malformed JSON, non-object JSON, then valid recovery.
        const p1 = send('Op.mix1');
        nextReqId(writePipe);
        const badFrames = [
          '',
          JSON.stringify({ id: 99999, result: { wrong: 1 } }),
          JSON.stringify({ id: '__proto__', result: { proto: 1 } }),
          rng.pick(['{bad', '[]', '42', 'null', '"nope"']),
        ];
        const prefix = badFrames.join('\0') + '\0';
        for (const chunk of splitRandomChunks(prefix, rng, 6)) {
          readPipe.write(chunk);
        }
        await assert.rejects(p1);

        const p2 = send('Op.mix2');
        const id2 = nextReqId(writePipe);
        const okFrame = JSON.stringify({ id: id2, result: { recovered: trial } }) + '\0';
        for (const chunk of splitRandomChunks(okFrame, rng, 4)) {
          readPipe.write(chunk);
        }
        assert.deepEqual(await p2, { recovered: trial });
      } else if (kind === 'stdio3-error-then-recover') {
        const p1 = send('Op.err1');
        nextReqId(writePipe);
        writePipe.emit('error', Error(`transient-${trial}`));
        await assert.rejects(p1, new RegExp(`transient-${trial}`));

        const p2 = send('Op.err2');
        const id2 = nextReqId(writePipe);
        const frame = JSON.stringify({ id: id2, result: { survived: trial } }) + '\0';
        for (const chunk of splitRandomChunks(frame, rng, 4)) {
          readPipe.write(chunk);
        }
        assert.deepEqual(await p2, { survived: trial });
      } else {
        const p1 = send('Op.close1');
        nextReqId(writePipe);
        writePipe.emit('close');
        await assert.rejects(p1, /Chromium control pipe closed/);
        await assert.rejects(() => send('Op.afterClose'), /Chromium exited/);
      }
    }
  } finally {
    if (hadOwn && prevDesc) Object.defineProperty(Object.prototype, 'error', prevDesc);
    else delete Object.prototype.error;
  }
});

test('w10 fuzz native-browser: UTF-8 byte-limit boundary rejects multibyte overflow and accepts exact limit', async () => {
  const { child, writePipe, readPipe } = makeMockChild();
  const send = controller(child);

  // 4-byte UTF-8 emoji: 4_194_305 emojis has JS .length = 8_388_610 (< 16 MiB chars)
  // but UTF-8 byteLength = 16_777_220 (> 16 MiB bytes).
  const p1 = send('Op.utf8Overflow');
  nextReqId(writePipe);
  const emojiChunk = '\u{1F600}'.repeat(Math.floor(MAX_FRAME_BYTES / 4) + 1);
  assert.ok(emojiChunk.length < MAX_FRAME_BYTES);
  assert.ok(Buffer.byteLength(emojiChunk, 'utf8') > MAX_FRAME_BYTES);
  readPipe.write(emojiChunk);
  await assert.rejects(p1, /exceeded limit/);

  // Close the discarded frame and verify recovery with valid response.
  readPipe.write('\0');
  const p2 = send('Op.utf8Ok');
  const id2 = nextReqId(writePipe);
  readPipe.write(JSON.stringify({ id: id2, result: { text: 'ok-\u{1F600}' } }) + '\0');
  assert.deepEqual(await p2, { text: 'ok-\u{1F600}' });

  // Exact MAX_FRAME_BYTES ASCII frame (split before trailing NUL) is accepted.
  const p3 = send('Op.exactLimit');
  const id3 = nextReqId(writePipe);
  const head = JSON.stringify({ id: id3, result: 'a' }).slice(0, -2);
  const padLen = MAX_FRAME_BYTES - Buffer.byteLength(head + '"}', 'utf8');
  readPipe.write(head + 'a'.repeat(padLen) + '"}');
  readPipe.write('\0');
  const got = await p3;
  assert.equal(got.length, padLen + 1);
});

test('w10 fuzz native-browser: synchronous stdio[3].write throw rejects promise cleanly', async () => {
  const { child, writePipe } = makeMockChild();
  writePipe.write = () => { throw Error('sync-write-boom'); };
  const send = controller(child);
  await assert.rejects(() => send('Op.syncThrow'), /Op\.syncThrow: sync-write-boom/);
});

test('w10 fix native-browser: null-prototype and unstringifiable errors settle all pending promises', async () => {
  const { child, writePipe } = makeMockChild();
  const send = controller(child);
  const p1 = send('Op.one');
  const p2 = send('Op.two');
  const p3 = send('Op.three');

  // Emit a null-prototype error (no toString / valueOf) through fail().
  const nullProtoErr = Object.create(null);
  writePipe.emit('error', nullProtoErr);
  await assert.rejects(p1, err => err instanceof Error && err.message === 'Op.one: unknown error');
  await assert.rejects(p2, err => err instanceof Error && err.message === 'Op.two: unknown error');
  await assert.rejects(p3, err => err instanceof Error && err.message === 'Op.three: unknown error');

  // Null-prototype error with own string message preserves message across all pending promises.
  const p4 = send('Op.four');
  const p5 = send('Op.five');
  const nullProtoMsg = Object.create(null);
  nullProtoMsg.message = 'pipe-failed';
  writePipe.emit('error', nullProtoMsg);
  await assert.rejects(p4, err => err instanceof Error && err.message === 'Op.four: pipe-failed');
  await assert.rejects(p5, err => err instanceof Error && err.message === 'Op.five: pipe-failed');

  // Throwing message getter and throwing toString fall back to unknown error without orphaning siblings.
  const p6 = send('Op.six');
  const p7 = send('Op.seven');
  const hostileErr = {
    get message() { throw Error('getter-boom'); },
    toString() { throw Error('toString-boom'); },
  };
  writePipe.emit('error', hostileErr);
  await assert.rejects(p6, err => err instanceof Error && err.message === 'Op.six: unknown error');
  await assert.rejects(p7, err => err instanceof Error && err.message === 'Op.seven: unknown error');
});

// --- 2. tools/native-bench.mjs ---

test('w10 fuzz native-bench: 200 randomized summarizeSamples inputs produce zero Infinity/NaN/-0 leakage', () => {
  const rng = makeRng(0x10b0c002);
  const specialNumbers = [
    -0,
    0,
    Number.MIN_VALUE,
    1e-320,
    1e-308,
    1e-100,
    1e-9,
    0.0005,
    0.001,
    1,
    12.3456,
    1024,
    1e9,
    1e100,
    1e307,
    1e308,
  ];
  const invalidNumbers = [NaN, Infinity, -Infinity, -1, -1e-308, '1', null, undefined];

  for (let trial = 0; trial < 200; trial++) {
    const mode = rng.pick([
      'empty',
      'invalid-sample',
      'invalid-bytes',
      'invalid-duration',
      'single',
      'small',
      'mixed-extremes',
      'huge-count',
    ]);

    if (mode === 'empty') {
      assert.throws(() => summarizeSamples([], 0, 1), /No latency samples/);
      continue;
    }
    if (mode === 'invalid-sample') {
      const bad = rng.pick(invalidNumbers);
      assert.throws(() => summarizeSamples([1, bad, 2], 100, 10), /Invalid latency sample/);
      continue;
    }
    if (mode === 'invalid-bytes') {
      const bad = rng.pick(invalidNumbers);
      assert.throws(() => summarizeSamples([1, 2], bad, 10), /Invalid bytesTotal/);
      continue;
    }
    if (mode === 'invalid-duration') {
      const bad = rng.pick([NaN, Infinity, -Infinity, -1, -5, -1e-308, '10', null]);
      assert.throws(() => summarizeSamples([1, 2], 100, bad), /Invalid totalDurationMs/);
      continue;
    }

    let samples;
    if (mode === 'single') {
      samples = [rng.pick(specialNumbers)];
    } else if (mode === 'small') {
      const count = rng.int(1, 20);
      samples = Array.from({ length: count }, () => rng.pick(specialNumbers));
    } else if (mode === 'mixed-extremes') {
      const count = rng.int(2, 12);
      samples = Array.from({ length: count }, () => (rng.chance(0.5) ? rng.pick(specialNumbers) : rng.next() * 500));
      if (rng.chance(0.4)) samples[0] = -0;
      if (rng.chance(0.4)) samples[samples.length - 1] = 1e308;
    } else {
      const count = rng.int(5000, 15000);
      const base = rng.pick([-0, 0, Number.MIN_VALUE, 0.25, 1e308]);
      samples = new Array(count);
      for (let i = 0; i < count; i++) {
        samples[i] = i % 7 === 0 ? rng.pick(specialNumbers) : base;
      }
    }

    const bytesTotal = rng.pick([-0, 0, 1, 512, 1024 * 1024, 1e12, 1e308]);
    const totalDurationMs = rng.pick([-0, 0, Number.MIN_VALUE, 1e-308, 0.0001, 0.001, 100, 1e308]);

    let result;
    try {
      result = summarizeSamples(samples, bytesTotal, totalDurationMs);
    } catch (err) {
      // Only finite-guard overflow is acceptable on valid-typed extreme inputs (e.g. bytesTotal near MAX_VALUE).
      assert.match(err.message, /not finite/i);
      continue;
    }

    assertNoBadNumbers(result, `trial[${trial}]`);
    assert.equal(result.iterations, samples.length);
    assert.ok(result.latencyMs.min <= result.latencyMs.p50);
    assert.ok(result.latencyMs.p50 <= result.latencyMs.p95);
    assert.ok(result.latencyMs.p95 <= result.latencyMs.p99);
    assert.ok(result.latencyMs.p99 <= result.latencyMs.max);
    if (bytesTotal === 0 || Object.is(bytesTotal, -0)) {
      assert.equal(Object.is(result.bytesTotal, 0), true);
      assert.equal(Object.is(result.bytesPerRequest, 0), true);
      assert.equal(Object.is(result.throughputMBps, 0), true);
    }
  }

  // Exact overflow boundary: Number.MAX_VALUE / 1e6 / 1e-6 = Infinity -> must throw cleanly.
  assert.throws(
    () => summarizeSamples([0], Number.MAX_VALUE, 0),
    /Computed benchmark metrics are not finite/,
  );
  // Overflowing sum with totalDurationMs=0 and 1e308 samples falls back cleanly without Infinity.
  const huge = summarizeSamples([1e308, 1e308], 1024, 0);
  assertNoBadNumbers(huge, 'huge-sum');
  assert.equal(huge.durationMs, 0.001);

  // Negative finite totalDurationMs is rejected; undefined/omitted and -0 remain valid.
  for (const neg of [-1, -5, -1e-308]) {
    assert.throws(() => summarizeSamples([1, 2], 100, neg), /Invalid totalDurationMs/);
    assert.throws(() => summarizeSamples([0, 0], 100, neg), /Invalid totalDurationMs/);
  }
  const omitted = summarizeSamples([1, 2], 300);
  assertNoBadNumbers(omitted, 'omitted');
  assert.equal(omitted.durationMs, 3);
  const explicitUndef = summarizeSamples([0, 0], 300, undefined);
  assertNoBadNumbers(explicitUndef, 'explicit-undefined');
  assert.equal(explicitUndef.durationMs, 0.001);
  const negZero = summarizeSamples([-0, -0], -0, -0);
  assertNoBadNumbers(negZero, 'neg-zero');
  assert.equal(negZero.durationMs, 0.001);
});

test('w10 fuzz native-bench: 50k adversarial redactSecrets timing, ANSI stripping, and standalone path checks', () => {
  const redact = extractRedactSecrets(BENCH_SCRIPT);

  const adversarial50k = [
    ['osc-unterminated-pairs', '\x1b]'.repeat(25000)],
    ['osc-unterminated-body', '\x1b]' + 'a'.repeat(49998)],
    ['osc-c1-unterminated', '\x9d' + 'secret'.repeat(8333)],
    ['csi-repeated', '\x1b[31;1m'.repeat(7142)],
    ['csi-incomplete', '\x1b['.repeat(25000)],
    ['unix-slashes-tight', '/a'.repeat(25000)],
    ['unix-slashes-spaced', ' /a'.repeat(16666)],
    ['unix-single-segment', '/' + 'a'.repeat(49999)],
    ['win-long-path', 'C:\\' + 'a'.repeat(49997)],
    ['win-nested-path', 'C:/' + 'a/'.repeat(24998)],
    ['url-long-path', 'https://example.test' + '/a'.repeat(24990)],
    ['userinfo-no-at', 'a:' + 'b'.repeat(49998)],
    ['auth-header-spaces', 'Authorization:' + ' '.repeat(49980) + 'tok'],
    ['token-long-value', 'token=' + 'x'.repeat(49994)],
    ['quoted-fs-path', ", open '/" + 'a'.repeat(49990) + "'"],
    ['dcs-unterminated-pairs', '\x1bP'.repeat(25000)],
    ['dcs-unterminated-body', '\x1bP' + 'a'.repeat(49998)],
    ['dcs-c1-unterminated', '\x90' + 'secret'.repeat(8333)],
    ['osc-c1-repeat-50k', '\x9d'.repeat(50000)],
    ['dcs-c1-repeat-50k', '\x90'.repeat(50000)],
    ['apc-unterminated-pairs', '\x1b_'.repeat(25000)],
    ['apc-unterminated-body', '\x1b_' + 'a'.repeat(49998)],
    ['unc-long-server', '\\\\' + 'a'.repeat(49998)],
    ['unc-repeated', '\\\\a'.repeat(16666)],
    ['json-auth-long-esc', '{"Authorization":"' + '\\a'.repeat(24980)],
    ['json-auth-spaces', '{"Authorization":' + ' '.repeat(49980) + '"tok"}'],
  ];

  for (const [label, sample] of adversarial50k) {
    const t0 = performance.now();
    const out = redact(sample);
    const dt = performance.now() - t0;
    assert.equal(typeof out, 'string', `${label} must return string`);
    assert.equal(/[\x00-\x08\x0a-\x1f\x7f-\x9f]/.test(out), false, `${label} leaked control char`);
    assert.ok(dt < 50, `bench redactSecrets ${label} took ${dt.toFixed(2)}ms (expected linear)`);
  }

  // ANSI-prefixed and ANSI-interleaved secret/path redaction.
  assert.equal(redact('\x1b[31m/var/private/secret.cfg\x1b[0m'), '[PATH]');
  assert.equal(redact('\x9b33mC:\\Users\\example\\secret.key\x9b0m'), '[PATH]');
  assert.equal(redact('Authorization: \x1b[1mBearer\x1b[0m s3cr3tTok'), 'Authorization: Bearer [REDACTED]');
  assert.equal(redact('file:///srv/example/private.tre'), 'file://[REDACTED]');
  assert.equal(redact('ENOENT, open \'/srv/example/hidden.dat\''), "ENOENT, open '[PATH]'");
  assert.equal(redact('https://user:pass@example.test/api?token=abc#frag'), 'https://[REDACTED]@example.test/api[REDACTED]');
  assert.equal(redact('bytes 0-99/1000'), 'bytes 0-99/1000');
  assert.equal(redact('https://example.test/api/status'), 'https://example.test/api/status');

  // Brace/angle-wrapped paths & KV secrets, UNC paths, JSON-quoted auth headers, DCS/APC payloads.
  for (const [label, fn] of [['bench', redact], ['diag', extractRedactSecrets(DIAG_SCRIPT)]]) {
    assert.equal(fn('{/etc/passwd}'), '{[PATH]}', `${label}: brace unix path`);
    assert.equal(fn('</etc/passwd>'), '<[PATH]>', `${label}: angle unix path`);
    assert.equal(fn('{C:\\Users\\example\\secret.txt}'), '{[PATH]}', `${label}: brace win path`);
    assert.equal(fn('{token=secret123}'), '{token=[REDACTED]}', `${label}: brace kv secret`);
    assert.equal(fn('<token=secret123>'), '<token=[REDACTED]>', `${label}: angle kv secret`);
    assert.equal(fn('\\\\server\\share\\secret.txt'), '[PATH]', `${label}: bare unc path`);
    assert.equal(fn('{\\\\server\\share\\secret.txt}'), '{[PATH]}', `${label}: brace unc path`);
    assert.equal(fn("ENOENT, open '\\\\server\\share\\my secret.txt'"), "ENOENT, open '[PATH]'", `${label}: quoted fs unc path`);
    assert.equal(fn('{"Authorization":"Bearer tok1"}'), '{"Authorization":"Bearer [REDACTED]"}', `${label}: json bearer auth`);
    assert.equal(fn('{"Authorization": "Basic b64tok", "ok": 1}'), '{"Authorization": "Basic [REDACTED]", "ok": 1}', `${label}: json basic auth keeps sibling`);
    assert.equal(fn('{"Proxy-Authorization":"Bearer ptok2"}'), '{"Proxy-Authorization":"Bearer [REDACTED]"}', `${label}: json proxy auth`);
    assert.equal(fn("{'Authorization':'Bearer sqtok3'}"), "{'Authorization':'Bearer [REDACTED]'}", `${label}: single-quoted auth`);
    assert.equal(fn('{"Authorization":"tok\\"esc","ok":1}'), '{"Authorization":"[REDACTED]","ok":1}', `${label}: json escaped quote auth`);
    assert.equal(fn('{"Authorization":"rawtok"}'), '{"Authorization":"[REDACTED]"}', `${label}: json schemeless auth`);
    assert.equal(fn('pre\x1bP1$qsecret-dcs\x1b\\post'), 'prepost', `${label}: 7-bit DCS`);
    assert.equal(fn('pre\x90secret-c1-dcs\x9cpost'), 'prepost', `${label}: C1 DCS`);
    assert.equal(fn('pre\x1b_G=1;secret-apc\x1b\\post'), 'prepost', `${label}: APC`);
    assert.equal(fn('/native'), '/native', `${label}: single-segment /native preserved`);
    assert.equal(fn('session=sessSecret123'), 'session=[REDACTED]', `${label}: bare session secret`);
    assert.equal(fn('--security_token=secTok456'), '--security_token=[REDACTED]', `${label}: cli security_token secret`);
    assert.equal(fn('{session=s1} <security_token=s2>'), '{session=[REDACTED]} <security_token=[REDACTED]>', `${label}: wrapped session/security_token`);
    assert.equal(fn(Object.create(null)), '[unserializable]', `${label}: null-proto safeText`);
    const t0 = performance.now();
    fn('\x9d'.repeat(50000));
    fn('\x90'.repeat(50000));
    assert.ok(performance.now() - t0 < 50, `${label}: 50k C1 OSC/DCS repeat must stay linear`);
  }
  const diagSrc = readFileSync(DIAG_SCRIPT, 'utf8');
  assert.ok(
    diagSrc.indexOf("res.on('error',") > 0 && diagSrc.indexOf("res.on('error',") < diagSrc.indexOf('httpStatus >= 300 && httpStatus < 400'),
    'native-diag must register res.on(error) before 3xx redirect early return',
  );
  assert.match(diagSrc, /typeof err\?\.code === 'string' && SAFE_ERROR_RE\.test\(err\.code\) \? err\.code : 'response error'/);
  assert.match(diagSrc, /typeof err\?\.code === 'string' && SAFE_ERROR_RE\.test\(err\.code\) \? err\.code : 'request error'/);
  assert.match(diagSrc, /redactSecrets\(err instanceof Error \? err\.message : err\)/);
  assert.doesNotMatch(diagSrc, /redactSecrets\(err instanceof Error \? err\.message : String\(err\)\)/);
});

// --- 3. tools/native-diag.mjs & tools/check-native-presentation.mjs ---

test('w10 fuzz native-diag: 100 randomized ANSI/C0/C1/path inputs through redactSecrets match bench parity', () => {
  const rng = makeRng(0x10d0e003);
  const diagRedact = extractRedactSecrets(DIAG_SCRIPT);
  const benchRedact = extractRedactSecrets(BENCH_SCRIPT);

  const controls = [
    '\x1b[31m',
    '\x1b[0;38;5;196m',
    '\x1b[0m',
    '\x9b32m',
    '\x9b0m',
    '\x1b]0;title\x07',
    '\x1b]2;st-title\x1b\\',
    '\x9d8;c1-osc\x9c',
    '\x1b]0;unterminated',
    '\x1bM',
    '\x1bc',
    '\x00',
    '\x07',
    '\x08',
    '\x0b',
    '\x0c',
    '\x1f',
    '\x7f',
    '\x80',
    '\x9f',
    '\r\n',
    '\n',
    '\r',
  ];

  for (let trial = 0; trial < 100; trial++) {
    const parts = [];
    const forbidden = [];
    const segmentCount = rng.int(3, 8);

    for (let s = 0; s < segmentCount; s++) {
      if (rng.chance(0.7)) parts.push(rng.pick(controls));
      const item = rng.pick(['unix-path', 'win-path', 'fs-path', 'header', 'query', 'url', 'safe-text']);
      if (item === 'unix-path') {
        const p = `/srv/private/t${trial}_s${s}/secret.cfg`;
        forbidden.push(p);
        parts.push(` ${p} `);
      } else if (item === 'win-path') {
        const p = `C:\\Users\\example\\t${trial}_s${s}.txt`;
        forbidden.push(p);
        parts.push(` ${p} `);
      } else if (item === 'fs-path') {
        const p = `/var/private/fs_${trial}_${s}.bin`;
        forbidden.push(p);
        parts.push(`, open '${p}' `);
      } else if (item === 'header') {
        const tok = `tok_${trial}_${s}_secret`;
        forbidden.push(tok);
        parts.push(`Authorization: ${rng.pick(controls)}Bearer ${tok}\r\n`);
      } else if (item === 'query') {
        const tok = `qtok_${trial}_${s}_secret`;
        forbidden.push(tok);
        parts.push(`?token=${tok}&ok=1 `);
      } else if (item === 'url') {
        const pw = `pw_${trial}_${s}`;
        forbidden.push(pw);
        parts.push(`https://alice:${pw}@example.test/api?access_token=${pw} `);
      } else {
        parts.push(`msg${trial}_${s} `);
      }
    }

    const input = parts.join('');
    const outDiag = diagRedact(input);
    const outBench = benchRedact(input);

    assert.equal(outDiag, outBench, `trial ${trial}: diag and bench redactSecrets diverged`);
    assert.equal(/[\x00-\x08\x0a-\x1f\x7f-\x9f]/.test(outDiag), false, `trial ${trial}: control char leaked`);
    for (const secret of forbidden) {
      assert.equal(outDiag.includes(secret), false, `trial ${trial}: leaked ${secret} in ${JSON.stringify(outDiag)}`);
    }
  }
});

test('w10 fuzz check-native-presentation: safe-int, upper-bound, and stall/gap boundary edge cases', () => {
  const snap = (overrides = {}) => ({
    active: true,
    id: 1,
    shown: 1,
    failed: 0,
    displayMs: 16,
    width: 1280,
    height: 720,
    ...overrides,
  });

  // Timestamp edge cases.
  assert.equal(evaluatePresentation([[-0, snap({ shown: 1 })], [15_000, snap({ shown: 2 })]]).reason, 'sparse');
  assert.equal(evaluatePresentation([
    [-0, snap({ shown: 1 })],
    [5_000, snap({ shown: 2 })],
    [10_000, snap({ shown: 3 })],
    [15_000, snap({ shown: 4 })],
  ]).reason, 'advancing');
  assert.equal(evaluatePresentation([[0, snap()], [-0, snap({ shown: 2 })]]).reason, 'time');
  assert.equal(evaluatePresentation([[-1, snap()], [1000, snap({ shown: 2 })]]).reason, 'time');
  assert.equal(evaluatePresentation([[1.5, snap()], [1000, snap({ shown: 2 })]]).reason, 'time');
  assert.equal(evaluatePresentation([[Number.MAX_SAFE_INTEGER + 1, snap()]]).reason, 'time');
  assert.equal(evaluatePresentation([[Number.MAX_SAFE_INTEGER, snap({ shown: 1 })]]).reason, 'insufficient');
  assert.equal(evaluatePresentation([
    [Number.MAX_SAFE_INTEGER - 15_000, snap({ shown: 1 })],
    [Number.MAX_SAFE_INTEGER - 10_000, snap({ shown: 2 })],
    [Number.MAX_SAFE_INTEGER - 5_000, snap({ shown: 3 })],
    [Number.MAX_SAFE_INTEGER, snap({ shown: 4 })],
  ]).reason, 'advancing');

  // ISO timestamp boundaries.
  assert.equal(evaluatePresentation([
    ['1970-01-01T00:00:00.000Z', snap({ shown: 1 })],
    ['1970-01-01T00:00:05.000Z', snap({ shown: 2 })],
    ['1970-01-01T00:00:10.000Z', snap({ shown: 3 })],
    ['1970-01-01T00:00:15.000Z', snap({ shown: 4 })],
  ]).reason, 'advancing');
  assert.equal(evaluatePresentation([['1969-12-31T23:59:59.999Z', snap()]]).reason, 'time');
  assert.equal(evaluatePresentation([['2026-02-30T00:00:00.000Z', snap()]]).reason, 'time');
  assert.equal(evaluatePresentation([['9999-12-31T23:59:59.999Z', snap()]]).reason, 'insufficient');

  // Sample array length & sparsity bounds.
  assert.equal(evaluatePresentation([]).reason, 'samples');
  assert.equal(evaluatePresentation(new Array(10_001)).reason, 'samples');
  const maxOk = Array.from({ length: 10_000 }, (_, i) => [i * 10, snap({ shown: i + 1, displayMs: i + 1 })]);
  const maxRes = evaluatePresentation(maxOk);
  assert.equal(maxRes.ok, true);
  assert.equal(maxRes.samples, 10_000);

  const sparse = [[0, snap()], [5000, snap({ shown: 2 })]];
  delete sparse[1];
  assert.equal(evaluatePresentation(sparse).reason, 'shape');
  const sparseRow = [, snap()];
  assert.equal(evaluatePresentation([sparseRow]).reason, 'shape');
  assert.equal(evaluatePresentation([[0, snap(), 'extra']]).reason, 'shape');

  // Screen snapshot safe-int upper bounds and getter rejection.
  for (const field of ['id', 'shown', 'failed', 'width', 'height', 'displayMs']) {
    assert.equal(evaluatePresentation([[0, snap({ [field]: Number.MAX_SAFE_INTEGER + 1 })]]).reason, 'no-display', field);
    assert.equal(evaluatePresentation([[0, snap({ [field]: -1 })]]).reason, 'no-display', `${field} negative`);
  }
  assert.equal(evaluatePresentation([[0, snap({ displayMs: Number.MAX_SAFE_INTEGER - 0.6 })]]).reason, 'insufficient');
  // In IEEE-754 float64, MAX_SAFE_INTEGER + 0.4 === MAX_SAFE_INTEGER, while + 0.6 === MAX_SAFE_INTEGER + 1.
  assert.equal(evaluatePresentation([[0, snap({ displayMs: Number.MAX_SAFE_INTEGER + 0.4 })]]).reason, 'insufficient');
  assert.equal(evaluatePresentation([[0, snap({ displayMs: Number.MAX_SAFE_INTEGER + 0.6 })]]).reason, 'no-display');
  assert.equal(evaluatePresentation([[0, snap({ shown: BigInt(1) })]]).reason, 'no-display');
  const withGetter = snap();
  Object.defineProperty(withGetter, 'shown', { get() { return 5; }, enumerable: true });
  assert.equal(evaluatePresentation([[0, withGetter]]).reason, 'no-display');

  // Exact duration/gap/stall boundaries.
  assert.equal(evaluatePresentation([
    [0, snap({ shown: 1 })],
    [5_000, snap({ shown: 2 })],
    [10_000, snap({ shown: 3 })],
    [14_999, snap({ shown: 4 })],
  ]).reason, 'insufficient');
  assert.equal(evaluatePresentation([
    [0, snap({ shown: 1 })],
    [7_500, snap({ shown: 2 })],
    [15_000, snap({ shown: 3 })],
  ]).reason, 'advancing');
  assert.equal(evaluatePresentation([
    [0, snap({ shown: 1 })],
    [7_501, snap({ shown: 2 })],
    [15_000, snap({ shown: 3 })],
  ]).reason, 'sparse');
  assert.equal(evaluatePresentation([
    [0, snap({ shown: 1 })],
    [5_000, snap({ shown: 1 })],
    [10_000, snap({ shown: 2 })],
    [15_000, snap({ shown: 3 })],
  ]).reason, 'advancing');
  assert.equal(evaluatePresentation([
    [0, snap({ shown: 1 })],
    [5_000, snap({ shown: 1 })],
    [10_001, snap({ shown: 2 })],
    [15_001, snap({ shown: 3 })],
  ]).reason, 'stalled');
  assert.equal(evaluatePresentation([
    [0, snap({ shown: 1 })],
    [5_000, snap({ shown: 1 })],
    [10_000, snap({ shown: 1 })],
    [15_000, snap({ shown: 2 })],
  ]).reason, 'stalled');
  // Precedence: display-error beats stalled/sparse/insufficient.
  assert.equal(evaluatePresentation([
    [0, snap({ shown: 1, failed: 0 })],
    [12_000, snap({ shown: 1, failed: 1 })],
  ]).reason, 'display-error');
});

test('w10 fuzz check-native-presentation: 100 randomized windows match oracle and emit no bad numbers', () => {
  const rng = makeRng(0x10e0f004);
  for (let trial = 0; trial < 100; trial++) {
    const useIso = rng.chance(0.4);
    const startMs = useIso
      ? Date.UTC(2026, 5, 1, 0, 0, rng.int(0, 50))
      : rng.pick([0, 1000, Number.MAX_SAFE_INTEGER - 200_000]);
    const count = rng.int(2, 16);
    const id = rng.int(1, 5);
    const width = 1280;
    const height = 720;
    let shown = rng.int(1, 10);
    let failed = 0;
    let displayMs = rng.int(1, 100);
    let t = startMs;
    const samples = [];

    const mutation = rng.pick([
      'none',
      'none',
      'none',
      'restart',
      'resize',
      'reset-shown',
      'reset-failed',
      'reset-displayMs',
      'display-error',
      'unsafe-shown',
      'unsafe-time',
      'non-monotonic-time',
    ]);
    const mutIdx = rng.int(1, count - 1);

    for (let i = 0; i < count; i++) {
      if (i > 0) {
        const dt = rng.int(500, 8000);
        t += dt;
        if (rng.chance(0.75)) shown += rng.int(1, 3);
        displayMs += rng.int(1, 30);
      }
      const s = { active: true, id, shown, failed, displayMs, width, height };
      let ts = useIso ? new Date(t).toISOString() : t;

      if (i === mutIdx) {
        if (mutation === 'restart') s.id = id + 1;
        if (mutation === 'resize') s.width = width + 1;
        if (mutation === 'reset-shown') s.shown = Math.max(0, shown - 1);
        if (mutation === 'reset-failed') { s.failed = 0; }
        if (mutation === 'reset-displayMs') s.displayMs = Math.max(0, displayMs - 1);
        if (mutation === 'display-error') { failed += 1; s.failed = failed; }
        if (mutation === 'unsafe-shown') s.shown = Number.MAX_SAFE_INTEGER + 1;
        if (mutation === 'unsafe-time') ts = Number.MAX_SAFE_INTEGER + 1;
        if (mutation === 'non-monotonic-time') ts = useIso ? new Date(t - 1000).toISOString() : t - 1;
      }
      samples.push([ts, s]);
    }

    const res = evaluatePresentation(samples);
    assert.equal(typeof res.ok, 'boolean');
    assert.equal(typeof res.reason, 'string');
    if (res.ok) {
      assert.equal(res.reason, 'advancing');
      assertNoBadNumbers(res, `presentation[${trial}]`);
      assert.ok(res.durationMs >= 15_000);
      assert.ok(res.largestGapMs <= 7_500);
      assert.ok(res.longestFlatMs < 10_000);
      assert.ok(res.shown >= 1);
      assert.equal(res.failed, 0);
    } else if (typeof res.durationMs === 'number') {
      assertNoBadNumbers(res, `presentation[${trial}]`);
    }
  }
});
