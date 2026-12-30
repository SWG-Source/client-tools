import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, openSync, closeSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluatePresentation } from '../tools/check-native-presentation.mjs';
import { parseUniqueJson } from '../lib/unique-json.js';

const tool = fileURLToPath(new URL('../tools/check-native-presentation.mjs', import.meta.url));

function makeTemp(t, prefix = 'f5-625-') {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function invoke(input, args = []) {
  return spawnSync(process.execPath, [tool, ...args], {
    input,
    encoding: 'utf8',
    timeout: 10_000,
  });
}

function sample(ms, shown, change) {
  return [ms, {
    id: 2, active: true, shown, failed: 0, width: 3840, height: 2160,
    displayMs: 123, ...change,
  }];
}

const active = () => [sample(0, 208), sample(5000, 217), sample(10_000, 222), sample(15_000, 230)];

test('F5-625: check-native-presentation rejects CLI arguments without echoing paths or secrets', () => {
  for (const args of [['--help'], ['--limit', '999999'], ['secret-token-arg'], ['-']]) {
    const res = invoke(JSON.stringify(active()), args);
    assert.equal(res.status, 2, `expected exit 2 for args ${JSON.stringify(args)}`);
    assert.equal(res.stdout, '');
    assert.doesNotMatch(res.stderr, /secret-token-arg|--limit|--help/);
  }
});

test('F5-625: check-native-presentation rejects duplicate JSON keys, invalid UTF-8, BOM, and oversized files', (t) => {
  // Duplicate keys (plain and Unicode-escaped) must not mask failed/shown/id tampering.
  const dupPayloads = [
    '[[0,{"id":2,"active":true,"shown":10,"failed":1,"failed":0,"width":800,"height":600,"displayMs":100}],' +
      '[5000,{"id":2,"active":true,"shown":11,"failed":0,"width":800,"height":600,"displayMs":101}],' +
      '[10000,{"id":2,"active":true,"shown":12,"failed":0,"width":800,"height":600,"displayMs":102}],' +
      '[15000,{"id":2,"active":true,"shown":13,"failed":0,"width":800,"height":600,"displayMs":103}]]',
    '[[0,{"id":2,"active":true,"shown":10,"\\u0066ailed":1,"failed":0,"width":800,"height":600,"displayMs":100}]]',
    '[[0,{"id":2,"id":3,"active":true,"shown":10,"failed":0,"width":800,"height":600,"displayMs":100}]]',
  ];
  for (const body of dupPayloads) {
    const res = invoke(body);
    assert.equal(res.status, 2);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /Expected a JSON array/);
  }

  // Invalid UTF-8 bytes and leading UTF-8 BOM must fail with exit 2.
  const invalidUtf8 = spawnSync(process.execPath, [tool], {
    input: Buffer.from([0x5b, 0xff, 0x5d]),
    timeout: 10_000,
  });
  assert.equal(invalidUtf8.status, 2);
  assert.equal(invalidUtf8.stdout.length, 0);

  const bom = spawnSync(process.execPath, [tool], {
    input: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(active()))]),
    timeout: 10_000,
  });
  assert.equal(bom.status, 2);

  // Oversized regular file on stdin fast-fails via fstat without echoing contents.
  const dir = makeTemp(t, 'f5-625-big-');
  const bigPath = join(dir, 'big.json');
  writeFileSync(bigPath, ' '.repeat(2 ** 20 + 1));
  const fd = openSync(bigPath, 'r');
  try {
    const res = spawnSync(process.execPath, [tool], {
      stdio: [fd, 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(res.status, 2);
    assert.equal(res.stdout, '');
  } finally {
    closeSync(fd);
  }

  // Deeply nested JSON bomb within 1 MiB exits cleanly without crashing or hanging.
  const depth = 100_000;
  const bomb = invoke('['.repeat(depth) + ']'.repeat(depth));
  assert.equal(bomb.status, 2);
  assert.equal(bomb.stdout, '');
  assert.match(bomb.stderr, /Expected a JSON array/);
});

test('F5-625: evaluatePresentation normalizes -0, rejects pre-epoch ISO dates, and ignores Array.prototype pollution', () => {
  // -0 timestamp normalizes to +0.
  const rows = active();
  rows[0][0] = -0;
  const res = evaluatePresentation(rows);
  assert.equal(res.ok, true);
  assert.equal(Object.is(res.durationMs, 15_000), true);

  // Pre-epoch ISO strings are rejected consistently with negative numeric timestamps.
  assert.equal(evaluatePresentation([sample('1969-12-31T23:59:59.999Z', 1)]).reason, 'time');
  assert.equal(evaluatePresentation([sample('0000-01-01T00:00:00.000Z', 1)]).reason, 'time');

  // Sparse arrays and inherited Array.prototype indices must not pass.
  const prev0 = Object.getOwnPropertyDescriptor(Array.prototype, '0');
  Object.defineProperty(Array.prototype, '0', {
    value: sample(0, 208),
    configurable: true,
    writable: true,
  });
  try {
    const sparse = new Array(4);
    sparse[1] = sample(5000, 217);
    sparse[2] = sample(10_000, 222);
    sparse[3] = sample(15_000, 230);
    assert.equal(evaluatePresentation(sparse).reason, 'shape');

    const sparseRow = [new Array(2)];
    sparseRow[0][1] = sample(0, 208)[1];
    assert.equal(evaluatePresentation(sparseRow).reason, 'shape');
  } finally {
    if (prev0) Object.defineProperty(Array.prototype, '0', prev0);
    else delete Array.prototype[0];
  }
});

test('F5-625: parseUniqueJson finds a repeated key, also an escaped one', async (t) => {
  // parseUniqueJson iterative duplicate detection
  assert.deepEqual(parseUniqueJson('{"a":1,"b":{"a":2}}'), { a: 1, b: { a: 2 } });
  assert.throws(() => parseUniqueJson('{"a":1,"\\u0061":2}'), /Invalid JSON/);
});

