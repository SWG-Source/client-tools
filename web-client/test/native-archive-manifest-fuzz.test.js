import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MAX_RANGE, buildCatalog, createNativeApp, parsePins, parseRange,
} from '../lib/native-app.js';
import { folderNames, looseFiles, playerArchives, playerSettings } from '../lib/player-archives.js';

const INT_MAX = 2147483647;
const MAX_HEAD = 16 * 1024 * 1024;
const HEX64 = 'a'.repeat(64);
const HEX64_ALT = '0123456789abcdef'.repeat(4);
const ARCHIVE_HEADER = 'range-v1';

const sha = buf => createHash('sha256').update(buf).digest('hex');

// Deterministic Mulberry32 PRNG.
function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

function randInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}

function randString(rng, alphabet, minLen, maxLen) {
  const len = randInt(rng, minLen, maxLen);
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += alphabet[Math.floor(rng() * alphabet.length)];
  }
  return out;
}

function patternBytes(length, seed) {
  const buf = Buffer.allocUnsafe(length);
  let x = (seed >>> 0) || 1;
  for (let i = 0; i < length; i += 1) {
    x ^= (x << 13) >>> 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    buf[i] = (x + i * 29) & 0xff;
  }
  return buf;
}

// Snapshot prototype keys so every fuzz loop proves zero prototype pollution.
function captureProtoSnapshot() {
  return {
    obj: Object.getOwnPropertyNames(Object.prototype).sort(),
    arr: Object.getOwnPropertyNames(Array.prototype).sort(),
    map: Object.getOwnPropertyNames(Map.prototype).sort(),
  };
}

function assertProtoClean(before, label) {
  assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), before.obj, `${label}: Object.prototype mutated`);
  assert.deepEqual(Object.getOwnPropertyNames(Array.prototype).sort(), before.arr, `${label}: Array.prototype mutated`);
  assert.deepEqual(Object.getOwnPropertyNames(Map.prototype).sort(), before.map, `${label}: Map.prototype mutated`);
  assert.equal(({}).polluted, undefined, `${label}: polluted sentinel`);
  assert.equal(({}).isAdmin, undefined, `${label}: isAdmin sentinel`);
  assert.equal(({}).toString, Object.prototype.toString, `${label}: toString intact`);
}

function validPin(overrides = {}) {
  return {
    name: 'sku0_client.toc',
    role: 'stock',
    priority: 0,
    bytes: 64,
    head: 36,
    sha256: HEX64,
    ...overrides,
  };
}

function makeSafePinName(rng, idx) {
  const ext = pick(rng, ['.tre', '.toc']);
  const first = pick(rng, 'abcdefghijklmnopqrstuvwxyz0123456789_');
  const body = randString(rng, 'abcdefghijklmnopqrstuvwxyz0123456789_-', 1, 14);
  return `${first}${body}_${idx}${ext}`;
}

// The header of an archive table with one member, over the first bytes of made-up data.
function tableHeader(buf, member) {
  buf.fill(0, 0, 36);
  buf.write(' COT1000', 0, 'latin1');
  buf.writeUInt32LE(1, 28);
  buf.writeUInt32LE(member.length + 1, 32);
  buf.write(member + '\0', 36, 'latin1');
  return buf;
}

function makeTempAppFixture(t, { withLoose = false, edition = 'historical', pinsOverride = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-archive-fuzz-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir, { recursive: true });
  mkdirSync(gameDir, { recursive: true });

  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));

  const tocData = tableHeader(patternBytes(2048, 0x13579bdf), 'data_00.tre');
  const treData = patternBytes(MAX_RANGE + 1024, 0x2468ace1);
  treData.write('EERT5000', 0, 'latin1');
  treData.writeUInt32LE(512, 12);
  treData.writeUInt32LE(64, 20);
  treData.writeUInt32LE(64, 28);

  writeFileSync(join(gameDir, 'sku0_client.toc'), tocData);
  writeFileSync(join(gameDir, 'data_00.tre'), treData);
  writeFileSync(join(gameDir, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\nsearchTree_00_1=data_00.tre\n');

  const pins = pinsOverride ?? [
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: tocData.length, head: tocData.length, sha256: sha(tocData) },
    {
      name: 'data_00.tre',
      role: 'stock',
      priority: null,
      bytes: treData.length,
      head: 36,
      sha256: sha(treData.subarray(0, 36)),
      indexHash: sha(treData.subarray(512, 640)),
    },
  ];
  if (typeof pins === 'string') {
    writeFileSync(join(appDir, 'indices.json'), pins);
  } else {
    writeFileSync(join(appDir, 'indices.json'), JSON.stringify(pins));
  }

  let looseData = null;
  if (withLoose) {
    looseData = patternBytes(24, 0xdeadbeef);
    writeFileSync(join(gameDir, 'defaultLights.iff'), looseData);
  }

  const state = { ready: true, folder: gameDir, edition };
  return { root, appDir, gameDir, state, tocData, treData, looseData };
}

async function startNativeServer(t, fixture) {
  const game = { status: async () => fixture.state };
  const route = createNativeApp({ appDir: fixture.appDir, game, followGame: fixture.state.edition === 'source' });
  t.after(() => route.close());   // it keeps archives open for the next read
  assert.equal(typeof route, 'function');
  const server = createServer(async (req, res) => {
    try {
      if (!await route(req, res)) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'not_found' }));
      }
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'internal' }));
      } else {
        res.destroy();
      }
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = server.address().port;
  return { port };
}

function rawGet(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method: 'GET', headers: { Host: `127.0.0.1:${port}`, ...headers } },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

// Adversarial string corpus shared across pin, loose, range, and HTTP fuzzers.
// Contains traversal, null bytes, encoded slashes, Unicode lookalikes, bidi, and control chars.
const ADVERSARIAL_NAMES = [
  '',
  '.',
  '..',
  '../secret.tre',
  '../../etc/passwd',
  'a/../b.tre',
  'a/..%2fb.tre',
  'a%2f..%2fb.tre',
  '%2e%2e%2fsecret.tre',
  '%2e%2e/secret.tre',
  '..%2fsecret.tre',
  '..%5csecret.tre',
  'foo\\bar.tre',
  'foo%5cbar.tre',
  '/etc/passwd',
  '//server/share/a.tre',
  'a.tre\x00.png',
  'a\x00.tre',
  'a%00.tre',
  'a%2500.tre',
  'a.tre\n',
  'a.tre\r\n',
  ' a.tre',
  'a.tre ',
  'a..tre',
  'a..b.tre',
  '.hidden.tre',
  '-flag.tre',
  'UPPER.TRE',
  'Mixed.Tre',
  'a.TRE',
  'a.toc.exe',
  'a.tre.json',
  'a.exe',
  'indices.json',
  'settings.json',
  'client.cfg',
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  '\ufeffa.tre',
  'a\u200bb.tre',
  'a\u202eert.tre',
  '\u0430.tre', // Cyrillic a
  'a\uff0etre', // Fullwidth dot
  'a\uff0fb.tre', // Fullwidth slash
  'a\ud800.tre', // Unpaired high surrogate
  'a\udc00.tre', // Unpaired low surrogate
  'a' + 'b'.repeat(91) + '.tre', // 96 chars prefix+ext (exceeds {0,90} + 1)
  'x'.repeat(260) + '.iff',
  'ui/../secret.ui',
  'ui/a%2fb.ui',
  'ui/a\\b.ui',
  'ui/a\x00b.ui',
  'ui//a.ui',
  '/ui/a.ui',
  'ui/a.ui/',
  'ui/a.UI',
  'ui/a.inc\n',
  'object/a/../b.iff',
  'object/a/./b.iff',
  'object/a//b.iff',
  'object/a/b.IFF',
  'appearance/a/b.msh\x00',
  'texture/a.dds%20',
  'texture/%2e%2e/a.dds',
  'defaultlights.iff', // wrong case
  'DefaultLights.iff', // wrong case
  'defaultLights.iff\x00',
  'settings/../defaultLights.iff',
  'defaultLights.iff\n',
];

const CORRUPT_JSON_CORPUS = [
  '',
  '   ',
  '\uFEFF[]',
  '{',
  '}',
  '[',
  ']',
  '[,]',
  '[{}',
  'null',
  'true',
  'false',
  '0',
  '-1',
  'NaN',
  'Infinity',
  '-Infinity',
  '"hello"',
  'undefined',
  '[]',
  '{}',
  '[{name:"a.tre"}]',
  '[{"name":"a.tre",}]',
  '[{"name":"a.tre"}] trailing',
  '{"__proto__":{"polluted":true}}',
  '[{"__proto__":{"polluted":true}}]',
  '[{"name":"\x00a.tre"}]',
  '[{"name":"a\\u0000.tre"}]',
  '[{"name":"a\\u002fb.tre"}]',
  '[{"name":"a\\ud800.tre"}]',
  '['.repeat(600) + ']'.repeat(600),
  '[{"bytes":1e999}]',
  '[{"bytes":-0}]',
];

const RANGE_HEADER_ADVERSARIAL = [
  '',
  '   ',
  'bytes=',
  'bytes=-',
  'bytes=-0',
  'bytes=-00000',
  'bytes=0-1, 2-3',
  'bytes=0-1,2-3',
  'bytes=-1-5',
  'bytes=0--5',
  'bytes=--5',
  'bytes=+-1',
  'bytes=+0-1',
  'bytes=0-+1',
  'bytes=NaN-1',
  'bytes=0-NaN',
  'bytes=Infinity-1',
  'bytes=0-Infinity',
  'bytes=1e2-1e3',
  'bytes=0x0-0x10',
  'bytes=0-1\n',
  'bytes=0-1\r',
  'bytes=0-1\x00',
  'bytes= 0-1',
  'bytes=0-1 ',
  'bytes=0 - 1',
  'BYTES=0-1',
  'Bytes=0-1',
  'items=0-1',
  'chars=0-1',
  'bytes=0-1/100',
  'bytes=0-1;foo=bar',
  'bytes=0-' + '9'.repeat(16),
  'bytes=' + '9'.repeat(16) + '-1',
  'bytes=-' + '9'.repeat(16),
  'bytes=' + '1'.repeat(100) + '-' + '2'.repeat(100),
  'bytes=\u0660-\u0665', // Arabic-Indic digits
  'bytes=\uff10-\uff15', // Fullwidth digits
  'bytes=5-2', // Inverted
  'bytes=100-99', // Inverted
  'bytes=99999999999-99999999999', // 11 digits
];

test('parsePins deterministic seeded PRNG fuzz (260 cases) enforces strict invariants and zero pollution', () => {
  const proto = captureProtoSnapshot();
  const rng = makeRng(0x219a0001);
  const nameSetRe = /^[a-z0-9_][a-z0-9_.-]{0,90}\.(tre|toc)$/;
  const hex64Re = /^[0-9a-f]{64}$/;
  const roles = ['stock', 'source'];
  let accepted = 0;
  let rejected = 0;

  for (let i = 0; i < 260; i += 1) {
    const mode = i % 10;
    let payload;
    let expectValid = false;

    if (mode === 0) {
      // Valid multi-row pin list with randomized safe fields.
      const count = randInt(rng, 1, 6);
      const rows = [];
      for (let j = 0; j < count; j += 1) {
        const bytes = pick(rng, [36, 37, 1024, MAX_HEAD, MAX_HEAD + 1, INT_MAX]);
        const head = pick(rng, [1, 36, Math.min(bytes, 4096), Math.min(bytes, MAX_HEAD)]);
        const row = {
          name: makeSafePinName(rng, i * 10 + j),
          role: pick(rng, roles),
          priority: pick(rng, [null, 0, 1, 50, 99]),
          bytes,
          head,
          sha256: rng() < 0.5 ? HEX64 : HEX64_ALT,
        };
        if (rng() < 0.4) row.indexHash = rng() < 0.5 ? null : HEX64_ALT;
        rows.push(row);
      }
      payload = JSON.stringify(rows);
      expectValid = true;
    } else if (mode === 1) {
      // Adversarial names: traversal, null bytes, encoded slashes, Unicode, length overflow.
      const badName = ADVERSARIAL_NAMES[i % ADVERSARIAL_NAMES.length];
      payload = JSON.stringify([validPin({ name: badName })]);
      expectValid = false;
    } else if (mode === 2) {
      // Boundary/malformed numbers: negative, float, oversized, NaN-via-null/string, head > bytes.
      const badPatch = pick(rng, [
        { bytes: -1 },
        { bytes: 0 },
        { bytes: 35 },
        { bytes: INT_MAX + 1 },
        { bytes: 36.5 },
        { bytes: '64' },
        { bytes: null },
        { head: 0 },
        { head: -5 },
        { head: 65, bytes: 64 },
        { head: MAX_HEAD + 1, bytes: INT_MAX },
        { head: 36.1 },
        { priority: -1 },
        { priority: 100 },
        { priority: 1.5 },
        { priority: '0' },
        { priority: false },
        { role: 'admin' },
        { role: 'SOURCE' },
        { role: 'toString' },
        { role: '__proto__' },
        { role: null },
        { sha256: 'A'.repeat(64) },
        { sha256: 'a'.repeat(63) },
        { sha256: 'a'.repeat(65) },
        { sha256: 'g'.repeat(64) },
        { sha256: HEX64 + '\n' },
        { indexHash: '' },
        { indexHash: 'Z'.repeat(64) },
        { indexHash: false },
        { indexHash: 0 },
      ]);
      payload = JSON.stringify([validPin(badPatch)]);
      expectValid = false;
    } else if (mode === 3) {
      // Corrupt JSON corpus.
      payload = CORRUPT_JSON_CORPUS[i % CORRUPT_JSON_CORPUS.length];
      expectValid = false;
    } else if (mode === 4) {
      // Duplicate keys in JSON text (last-key-wins semantics must still pass full validation).
      const secondBad = rng() < 0.5;
      if (secondBad) {
        payload = `[{"name":"safe_${i}.tre","name":"../evil.tre","role":"stock","priority":0,"bytes":64,"head":36,"sha256":"${HEX64}"}]`;
        expectValid = false;
      } else {
        payload = `[{"name":"../evil.tre","name":"safe_${i}.tre","role":"stock","priority":0,"bytes":999999999999,"bytes":64,"head":36,"sha256":"${HEX64}"}]`;
        expectValid = true;
      }
    } else if (mode === 5) {
      // Prototype pollution attempt in JSON row object.
      const key = pick(rng, ['__proto__', 'constructor', 'prototype']);
      payload = `[{"${key}":{"polluted":true},"name":"proto_${i}.tre","role":"stock","priority":0,"bytes":64,"head":36,"sha256":"${HEX64}"}]`;
      expectValid = true;
    } else if (mode === 6) {
      // Duplicate archive names across rows must always reject.
      const dupName = `dup_${i}.tre`;
      payload = JSON.stringify([validPin({ name: dupName }), validPin({ name: dupName, priority: 1 })]);
      expectValid = false;
    } else if (mode === 7) {
      // Random mutated ASCII/Unicode string passed as raw JSON.
      payload = randString(rng, '[]{}",:abc012./\\%_- \n\t\x00\u200b\u0430', 1, 80);
      expectValid = false;
    } else if (mode === 8) {
      // Non-object rows, sparse/null elements, or oversized array length (>512).
      const variant = i % 3;
      if (variant === 0) {
        payload = JSON.stringify([pick(rng, [null, 42, 'sku0.toc', true, []])]);
      } else if (variant === 1) {
        const rows = Array.from({ length: 513 }, (_, k) => validPin({ name: `r_${k}.tre` }));
        payload = JSON.stringify(rows);
      } else {
        payload = JSON.stringify([validPin({ name: 'a'.repeat(92) + '.tre' })]);
      }
      expectValid = false;
    } else {
      // JSON string with Unicode escape sequences resolving to disallowed chars.
      const esc = pick(rng, ['\\u002e\\u002e/a.tre', 'a\\u002fb.tre', 'a\\u005cb.tre', 'a\\u0000.tre', 'a.tre\\u000a', '\\ufeffa.tre']);
      payload = `[{"name":"${esc}","role":"stock","priority":0,"bytes":64,"head":36,"sha256":"${HEX64}"}]`;
      expectValid = false;
    }

    let result;
    let threw = null;
    try {
      result = parsePins(payload);
    } catch (err) {
      threw = err;
    }

    if (expectValid) {
      assert.equal(threw, null, `case ${i} unexpectedly threw: ${threw?.message}`);
      assert.ok(Array.isArray(result) && result.length >= 1 && result.length <= 512);
      const seen = new Set();
      for (const row of result) {
        assert.match(row.name, nameSetRe, `case ${i}: name regex`);
        assert.ok(!row.name.includes('..'), `case ${i}: no dot-dot`);
        assert.ok(!seen.has(row.name), `case ${i}: unique name`);
        seen.add(row.name);
        assert.ok(roles.includes(row.role));
        assert.ok(row.priority === null || (Number.isInteger(row.priority) && row.priority >= 0 && row.priority <= 99));
        assert.ok(Number.isInteger(row.bytes) && row.bytes >= 36 && row.bytes <= INT_MAX);
        assert.ok(Number.isInteger(row.head) && row.head >= 1 && row.head <= row.bytes && row.head <= MAX_HEAD);
        assert.match(row.sha256, hex64Re);
        assert.ok(row.indexHash == null || hex64Re.test(row.indexHash));
      }
      accepted += 1;
    } else {
      assert.ok(threw instanceof Error, `case ${i} expected throw for payload=${JSON.stringify(payload.slice(0, 80))}`);
      assert.ok(threw instanceof SyntaxError || threw instanceof TypeError || /invalid archive pin/.test(threw.message));
      rejected += 1;
    }
  }

  assert.equal(accepted + rejected, 260);
  assert.ok(accepted >= 50 && rejected >= 180);
  assertProtoClean(proto, 'parsePins fuzz');
});

test('parseRange deterministic seeded PRNG fuzz (260 cases) + negative/NaN length matrix', () => {
  const proto = captureProtoSnapshot();
  const rng = makeRng(0x219c0003);

  for (let i = 0; i < 260; i += 1) {
    const length = pick(rng, [0, 1, 2, 17, 1024, MAX_RANGE, MAX_RANGE + 13]);
    const mode = i % 6;
    let header;
    let expectNull = false;

    if (mode === 0 && length > 0) {
      // Valid explicit range bytes=a-b
      const a = randInt(rng, 0, length - 1);
      const b = randInt(rng, a, length + 20);
      header = `bytes=${a}-${b}`;
      const res = parseRange(header, length);
      assert.ok(res !== null);
      assert.equal(res.partial, true);
      assert.equal(res.start, a);
      assert.equal(res.end, Math.min(b, length - 1));
      assert.ok(res.start >= 0 && res.start <= res.end && res.end < length);
      continue;
    } else if (mode === 1 && length > 0) {
      // Valid open-ended range bytes=a-
      const a = randInt(rng, 0, length - 1);
      header = `bytes=${a}-`;
      const res = parseRange(header, length);
      assert.deepEqual(res, { start: a, end: length - 1, partial: true });
      continue;
    } else if (mode === 2 && length > 0) {
      // Valid suffix range bytes=-n
      const n = randInt(rng, 1, length + 50);
      header = `bytes=-${n}`;
      const res = parseRange(header, length);
      assert.deepEqual(res, { start: Math.max(0, length - n), end: length - 1, partial: true });
      continue;
    } else if (mode === 3) {
      // Adversarial headers: must all return null cleanly.
      header = RANGE_HEADER_ADVERSARIAL[i % RANGE_HEADER_ADVERSARIAL.length];
      expectNull = true;
    } else if (mode === 4) {
      // Inverted or out-of-bounds numeric ranges.
      if (length === 0) {
        header = pick(rng, ['bytes=0-0', 'bytes=0-', 'bytes=-1']);
      } else if (rng() < 0.5) {
        const a = randInt(rng, 1, length + 100);
        const b = randInt(rng, 0, a - 1);
        header = `bytes=${a}-${b}`;
      } else {
        const a = randInt(rng, length, length + 500);
        header = rng() < 0.5 ? `bytes=${a}-${a + 10}` : `bytes=${a}-`;
      }
      expectNull = true;
    } else {
      // Random mutated header strings.
      header = randString(rng, 'bytes=0123456789-, \t\n\x00+-xXabcdef\uff10', 0, 28);
    }

    const res = parseRange(header, length);
    if (expectNull) {
      assert.equal(res, null, `expected null for header=${JSON.stringify(header)} length=${length}`);
    } else if (res !== null) {
      assert.equal(res.partial, true);
      assert.ok(Number.isInteger(res.start) && Number.isInteger(res.end));
      assert.ok(res.start >= 0 && res.start <= res.end && res.end < length);
    }
  }

  // Exact documented edge behavior for negative, NaN, zero, and infinite lengths.
  assert.deepEqual(parseRange(null, 0), { start: 0, end: -1, partial: false });
  assert.deepEqual(parseRange(undefined, 10), { start: 0, end: 9, partial: false });
  assert.equal(parseRange('bytes=0-0', 0), null);
  assert.equal(parseRange('bytes=-5', 0), null);
  assert.equal(parseRange('bytes=0-10', -1), null);
  assert.equal(parseRange('bytes=-5', -1), null);
  assert.equal(parseRange('bytes=0-', -1), null);
  assert.equal(parseRange('bytes=0-10', -Infinity), null);
  assert.equal(parseRange('bytes=0-10', Infinity), null);
  assert.equal(parseRange('bytes=0-10', Number.NaN), null);
  assert.equal(parseRange('bytes=-5', Number.NaN), null);
  assert.equal(parseRange(null, Number.NaN), null);
  assert.equal(parseRange('bytes=0-10', 1.5), null);
  assert.equal(parseRange('bytes=0-10', Number.MAX_SAFE_INTEGER + 1), null);
  assert.equal(parseRange('bytes=0-10', undefined), null);

  // Exact 15-digit vs 16-digit boundary in parseRange.
  assert.deepEqual(parseRange('bytes=0-999999999999999', 100), { start: 0, end: 99, partial: true });
  assert.equal(parseRange('bytes=0-1000000000000000', 100), null);

  assertProtoClean(proto, 'parseRange fuzz');
});

test('source enforces the root lighting file size independently of nested game files', t => {
  const { gameDir } = makeTempAppFixture(t);
  const rng = makeRng(0x219d0004);
  const name = 'defaultLights.iff';
  const path = join(gameDir, name);
  const nested = { name: 'misc/defaultlights.iff', path: join(gameDir, 'misc', name) };
  mkdirSync(join(gameDir, 'misc'));
  writeFileSync(nested.path, Buffer.alloc(30));
  writeFileSync(join(gameDir, 'misc', 'invalid.exe'), Buffer.alloc(24));
  writeFileSync(join(gameDir, 'other.iff'), Buffer.alloc(24));
  const names = folderNames(gameDir);
  const settings = playerSettings(gameDir, names).files;
  const { rows } = playerArchives(gameDir, names, settings);
  const selected = () => looseFiles(gameDir, settings, rows).files;
  assert.deepEqual(selected(), [nested]);
  for (let i = 0; i < 120; ++i) {
    const size = i % 4 === 0 ? randInt(rng, 0, 256) : 22 + i % 4;
    writeFileSync(path, patternBytes(size, i + 1));
    assert.deepEqual(selected(), size === 24 ? [{ name, path }, nested] : [nested], 'size ' + size);
  }
});

test('HTTP archive manifest/range/traversal fuzz (240 deterministic requests) holds protocol invariants', async t => {
  const proto = captureProtoSnapshot();
  const rng = makeRng(0x219e0005);
  const f = makeTempAppFixture(t, { withLoose: true, edition: 'source' });
  const { port } = await startNativeServer(t, f);

  const manifestRes = await rawGet(port, '/native/archive/manifest', { 'X-SWG-Archive': ARCHIVE_HEADER });
  assert.equal(manifestRes.status, 200);
  const manifest = JSON.parse(manifestRes.body.toString('utf8'));
  assert.equal(manifest.version, 1);
  assert.equal(manifest.edition, 'source');
  assert.equal(manifest.files.length, 2);
  assert.deepEqual(manifest.playerFiles.map(({ name, bytes }) => ({ name, bytes })), [{ name: 'defaultLights.iff', bytes: 24 }]);

  const ids = new Set();
  for (const row of manifest.files) {
    assert.deepEqual(Object.keys(row).sort(), ['bytes', 'id', 'name', 'priority']);
    assert.match(row.id, /^[0-9a-f]{32}$/);
    assert.ok(!ids.has(row.id));
    ids.add(row.id);
  }
  for (const row of manifest.playerFiles) {
    assert.deepEqual(Object.keys(row).sort(), ['bytes', 'id', 'name']);
    assert.match(row.id, /^[0-9a-f]{32}$/);
    assert.ok(!ids.has(row.id));
    ids.add(row.id);
  }

  const treRow = manifest.files.find(x => x.name === 'data_00.tre');
  const tocRow = manifest.files.find(x => x.name === 'sku0_client.toc');
  const looseRow = manifest.playerFiles[0];
  const targets = [
    { row: treRow, data: f.treData },
    { row: tocRow, data: f.tocData },
    { row: looseRow, data: f.looseData },
  ];

  // Traversal & malformed ID paths must never return 200/206 or leak fixture paths.
  const traversalPaths = [
    '/native/archive/../config.json',
    '/native/archive/../../package.json',
    '/native/archive/%2e%2e/config.json',
    '/native/archive/%2e%2e%2fconfig.json',
    '/native/archive/..%2f..%2fetc%2fpasswd',
    '/native/archive/..%5cconfig.json',
    '/native/archive/a%2fb',
    '/native/archive/a%00b',
    '/native/archive/a%2500b',
    '/native/archive/' + treRow.id.toUpperCase(),
    '/native/archive/' + treRow.id.slice(0, 31),
    '/native/archive/' + treRow.id + '0',
    '/native/archive/' + treRow.id + '%2f..',
    '/native/archive/' + treRow.id + '/',
    '/native/archive/manifest/',
    '/native/archive/manifest/extra',
    '/native/archive/__proto__',
    '/native/archive/constructor',
    '/native/archive/sku0_client.toc',
    '/native/archive/defaultLights.iff',
  ];

  for (let i = 0; i < 240; i += 1) {
    const mode = i % 6;
    if (mode === 0) {
      // Valid bounded Range slice: verify exact 206 bytes & headers.
      const target = pick(rng, targets);
      const a = randInt(rng, 0, target.data.length - 1);
      const maxSpan = Math.min(MAX_RANGE - 1, target.data.length - 1 - a);
      const b = a + randInt(rng, 0, maxSpan);
      const res = await rawGet(port, `/native/archive/${target.row.id}`, {
        'X-SWG-Archive': ARCHIVE_HEADER,
        Range: `bytes=${a}-${b}`,
      });
      assert.equal(res.status, 206);
      assert.equal(res.headers['content-range'], `bytes ${a}-${b}/${target.data.length}`);
      assert.equal(res.body.length, b - a + 1);
      assert.equal(sha(res.body), sha(target.data.subarray(a, b + 1)));
    } else if (mode === 1) {
      // Adversarial Range header on archive route: must fail closed with 416.
      const target = pick(rng, targets);
      const badRange = RANGE_HEADER_ADVERSARIAL[i % RANGE_HEADER_ADVERSARIAL.length];
      // Skip headers containing control/non-latin1 chars or trailing OWS that Node's HTTP/1.1 client/server
      // rejects or trims per RFC 9110; raw values are exercised directly against nativeRoute below.
      if (/[\r\n\x00-\x1f\x7f-\uffff]/.test(badRange) || badRange.trim() !== badRange) {
        const res = await rawGet(port, `/native/archive/${target.row.id}`, {
          'X-SWG-Archive': ARCHIVE_HEADER,
          Range: 'bytes=0-' + MAX_RANGE, // exact MAX_RANGE + 1
        });
        assert.equal(res.status, 416);
        assert.equal(res.body.length, 0);
        continue;
      }
      const res = await rawGet(port, `/native/archive/${target.row.id}`, {
        'X-SWG-Archive': ARCHIVE_HEADER,
        Range: badRange,
      });
      assert.equal(res.status, 416, `badRange=${JSON.stringify(badRange)} status=${res.status}`);
      assert.equal(res.headers['content-range'], `bytes */${target.data.length}`);
      assert.equal(res.body.length, 0);
    } else if (mode === 2) {
      // Oversized, open-ended, suffix, or past-EOF ranges on archive route: all 416.
      const target = pick(rng, targets);
      const range = pick(rng, [
        `bytes=0-${MAX_RANGE}`,
        `bytes=0-${target.data.length}`,
        `bytes=${target.data.length}-${target.data.length}`,
        'bytes=0-',
        'bytes=-10',
        `bytes=${Math.min(10, target.data.length - 1)}-0`,
      ]);
      const res = await rawGet(port, `/native/archive/${target.row.id}`, {
        'X-SWG-Archive': ARCHIVE_HEADER,
        Range: range,
      });
      assert.equal(res.status, 416, `range=${range}`);
      assert.equal(res.body.length, 0);
    } else if (mode === 3) {
      // Path traversal & malformed IDs: must return 403 or 404 (never 200/206).
      const path = traversalPaths[i % traversalPaths.length];
      const res = await rawGet(port, path, { 'X-SWG-Archive': ARCHIVE_HEADER, Range: 'bytes=0-1' });
      assert.ok(res.status === 403 || res.status === 404, `path=${path} status=${res.status}`);
      assert.ok(!res.body.toString('utf8').includes(f.root));
    } else if (mode === 4) {
      // Missing or wrong X-SWG-Archive header: must return 403.
      const target = pick(rng, targets);
      const badHdr = pick(rng, ['', 'range-v0', 'range-v2', 'RANGE-V1', 'range-v1-extra', '__proto__']);
      const headers = badHdr === '' ? { Range: 'bytes=0-0' } : { 'X-SWG-Archive': badHdr, Range: 'bytes=0-0' };
      const res = await rawGet(port, `/native/archive/${target.row.id}`, headers);
      assert.equal(res.status, 403);
      assert.equal(res.body.length, 0);
    } else {
      // Manifest with Range header -> 416; manifest with query string still returns valid manifest.
      if (rng() < 0.5) {
        const res = await rawGet(port, '/native/archive/manifest', {
          'X-SWG-Archive': ARCHIVE_HEADER,
          Range: 'bytes=0-10',
        });
        assert.equal(res.status, 416);
      } else {
        const res = await rawGet(port, '/native/archive/manifest?fuzz=' + i, {
          'X-SWG-Archive': ARCHIVE_HEADER,
        });
        assert.equal(res.status, 200);
        const body = JSON.parse(res.body.toString('utf8'));
        assert.equal(body.version, 1);
        assert.equal(body.files.length, 2);
      }
    }
  }

  // Exercise createNativeApp route handler directly with raw control/Unicode Range headers
  // and raw null-byte paths that Node's http.request client refuses to send over HTTP/1.1.
  {
    const directRoute = createNativeApp({ appDir: f.appDir, game: { status: async () => f.state }, followGame: true });
    t.after(() => directRoute.close());   // it keeps archives open for the next read
    const callDirect = async (urlPath, extraHeaders = {}) => {
      let statusCode = 0;
      let respHeaders = {};
      let body = Buffer.alloc(0);
      const mockReq = {
        method: 'GET',
        url: urlPath,
        socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: 41002 },
        headers: { host: '127.0.0.1:41002', 'x-swg-archive': ARCHIVE_HEADER, ...extraHeaders },
      };
      const mockRes = {
        writeHead(status, hdrs) { statusCode = status; respHeaders = hdrs; },
        end(chunk) { body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk ?? ''); },
        once() {},
      };
      const handled = await directRoute(mockReq, mockRes);
      assert.equal(handled, true);
      return { status: statusCode, headers: respHeaders, body };
    };

    const mRes = await callDirect('/native/archive/manifest');
    assert.equal(mRes.status, 200);
    const directManifest = JSON.parse(mRes.body.toString('utf8'));
    const directId = directManifest.files[0].id;

    for (const rawRange of ['bytes=0-1 ', ' bytes=0-1', 'bytes=0-1\x00', 'bytes=0-1\n', 'bytes=0-1\r', 'bytes=\u0660-\u0665', 'bytes=\uff10-\uff15']) {
      const res = await callDirect(`/native/archive/${directId}`, { range: rawRange });
      assert.equal(res.status, 416, `direct rawRange=${JSON.stringify(rawRange)}`);
      assert.equal(res.body.length, 0);
    }
    for (const rawPath of [`/native/archive/${directId}\x00`, '/native/archive/a\x00b', '/native/archive/\u0430']) {
      const res = await callDirect(rawPath, { range: 'bytes=0-0' });
      assert.equal(res.status, 404, `direct rawPath=${JSON.stringify(rawPath)}`);
      assert.equal(res.body.length, 0);
    }
    for (const rawHdr of ['range-v1 ', ' range-v1', 'range-v1\x00']) {
      const res = await callDirect(`/native/archive/${directId}`, { 'x-swg-archive': rawHdr, range: 'bytes=0-0' });
      assert.equal(res.status, 403, `direct rawHdr=${JSON.stringify(rawHdr)}`);
      assert.equal(res.body.length, 0);
    }
  }

  assertProtoClean(proto, 'HTTP archive fuzz');
});

test('buildCatalog checks launch modes, index bounds and archive roles', t => {
  const f = makeTempAppFixture(t, { withLoose: true, edition: 'historical' });
  const trePin = {
    name: 'data_00.tre',
    role: 'stock',
    priority: null,
    bytes: f.treData.length,
    head: 36,
    sha256: sha(f.treData.subarray(0, 36)),
    indexHash: sha(f.treData.subarray(512, 640)),
  };

  for (const badEdition of ['SOURCE', 'dev', '', null, undefined, '__proto__']) {
    assert.throws(() => buildCatalog(f.gameDir, badEdition, [trePin]));
  }

  // indexHash with head < 32 must throw.
  const shortHeadPin = {
    ...trePin,
    head: 31,
    sha256: sha(f.treData.subarray(0, 31)),
  };
  assert.throws(() => buildCatalog(f.gameDir, 'historical', [shortHeadPin]));

  // indexHash whose embedded offset+size overflows file bytes must throw.
  const badTre = Buffer.from(f.treData);
  badTre.writeUInt32LE(badTre.length - 10, 12);
  badTre.writeUInt32LE(20, 20);
  badTre.writeUInt32LE(0, 28);
  writeFileSync(join(f.gameDir, 'overflow_00.tre'), badTre);
  const overflowPin = {
    name: 'overflow_00.tre',
    role: 'stock',
    priority: null,
    bytes: badTre.length,
    head: 36,
    sha256: sha(badTre.subarray(0, 36)),
    indexHash: HEX64,
  };
  assert.throws(() => buildCatalog(f.gameDir, 'historical', [overflowPin]));

  // Pinned launches use only the applicable archive rows, even when a root file exists.
  const serverPin = { ...trePin, name: 'swgsource_3.0.tre', role: 'source', priority: 2 };
  writeFileSync(join(f.gameDir, serverPin.name), f.treData);
  const rows = [trePin, serverPin];
  const historical = JSON.parse(buildCatalog(f.gameDir, 'historical', rows).manifest);
  assert.deepEqual(historical.files.map(row => row.name), [trePin.name]);
  const source = JSON.parse(buildCatalog(f.gameDir, 'source', rows).manifest);
  assert.deepEqual(source.files.map(row => row.name), [trePin.name, serverPin.name]);
  assert.equal(Object.hasOwn(source, 'playerFiles'), false);
});
