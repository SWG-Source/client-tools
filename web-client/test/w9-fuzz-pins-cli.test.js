import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parsePins } from '../lib/native-app.js';
import { smallGame } from './fixtures/small-game.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOOL = name => join(REPO_ROOT, 'tools', name);

const MAX_PIN_FILE = 512 * 1024;
const CPU_ENV = {
  ...process.env,
  CUDA_VISIBLE_DEVICES: '',
  HIP_VISIBLE_DEVICES: '',
  LIBGL_ALWAYS_SOFTWARE: '1',
  __GLX_VENDOR_LIBRARY_NAME: 'mesa',
};

// Deterministic Mulberry32 PRNG (no Math.random()).
function makeRng(seed = 0x9b7001c5) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function randHex(rng, len) {
  const alphabet = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[Math.floor(rng() * 16)];
  return out;
}

function randToken(rng, len = 18) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[Math.floor(rng() * alphabet.length)];
  return out;
}

function makeTmp(t, prefix = 'w9-fuzz-pins-') {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeTre5(seed = 1, extraBytes = 16) {
  const indexOffset = 64;
  const sizeA = 24;
  const sizeB = 16;
  const bytes = indexOffset + sizeA + sizeB + extraBytes;
  const buf = Buffer.alloc(bytes);
  buf.write('EERT5000', 0, 'latin1');
  buf.writeUInt32LE(indexOffset, 12);
  buf.writeUInt32LE(sizeA, 20);
  buf.writeUInt32LE(sizeB, 28);
  for (let i = 36; i < bytes; i++) buf[i] = (seed * 37 + i * 13) & 0xff;
  return buf;
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function makeValidPinRow(name, buf, overrides = {}) {
  const indexOffset = buf.readUInt32LE(12);
  const indexSize = buf.readUInt32LE(20) + buf.readUInt32LE(28);
  return {
    name,
    role: 'source',
    priority: 60,
    bytes: buf.length,
    head: 36,
    sha256: sha256Hex(buf.subarray(0, 36)),
    indexHash: sha256Hex(buf.subarray(indexOffset, indexOffset + indexSize)),
    ...overrides,
  };
}

test('fuzz generate-native-pins: single-open stability and hardlink rejection across all inputs', t => {
  const rng = makeRng(0x71a50001);
  const src = readFileSync(TOOL('generate-native-pins.mjs'), 'utf8');
  // Single-open stability source invariants.
  assert.doesNotMatch(src, /function readSlice\(/);
  assert.match(src, /function readSliceFd\(/);
  assert.equal((src.match(/\.nlink !== 1n/g) ?? []).length >= 5, true, 'expected nlink===1n across all input readers');
  assert.match(src, /stamp\(afterFd\) !== stamp\(before\) \|\| stamp\(afterPath\) !== stamp\(before\)/);
  assert.match(src, /stat\.size !== BigInt\(bytes\)/);
  assert.match(src, /O_NOFOLLOW/);
  assert.match(src, /O_NONBLOCK/);

  const work = makeTmp(t, 'w9-fuzz-pins-nlink-');
  const extra = join(work, 'extra');
  mkdirSync(extra);

  // Hardlinked inputs across every reader path must exit 1.
  for (let i = 0; i < 12; i++) {
    const tag = `${i}-${randHex(rng, 4)}`;
    // 1. .tre in --stock-dir
    const treName = `server-${tag}.v${i}.tre`;
    const treBuf = makeTre5(i + 1, randInt(rng, 16, 128));
    const game = smallGame(join(work, `game-${tag}`), { [treName]: treBuf });
    const rScan = out => spawnSync(
      process.execPath,
      [TOOL('generate-native-pins.mjs'), '--stock-dir', game, '--out-indices', join(work, out)],
      { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
    );
    assert.equal(rScan(`ok-${tag}.json`).status, 0);
    const pins = parsePins(readFileSync(join(work, `ok-${tag}.json`), 'utf8'));
    assert.ok(pins.some(row => row.name === treName && row.role === 'source'));
    linkSync(join(game, treName), join(extra, `${tag}-${treName}`));
    const rTre = rScan(`out-${tag}.json`);
    assert.equal(rTre.status, 1);
    assert.match(rTre.stderr, /Not a regular file/);

    // 2. .tre in --hash-dir
    const hashDir = join(work, `hash-${tag}`);
    mkdirSync(hashDir);
    writeFileSync(join(hashDir, treName), treBuf);
    linkSync(join(hashDir, treName), join(extra, `${tag}-hash-${treName}`));
    const baseIdx = join(work, `base-hash-${tag}.json`);
    writeFileSync(baseIdx, JSON.stringify([makeValidPinRow(treName, treBuf)], null, 2) + '\n');
    const rHash = spawnSync(
      process.execPath,
      [TOOL('generate-native-pins.mjs'), '--base-indices', baseIdx, '--hash-dir', hashDir, '--out-indices', join(work, `out-hash-${tag}.json`)],
      { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
    );
    assert.equal(rHash.status, 1);
    assert.match(rHash.stderr, /Invalid archive for whole-file pin/);

  }

  // 3. Output refuses to overwrite a pinned archive (directly or via hardlink).
  const validHashDir = join(work, 'valid-hash');
  mkdirSync(validHashDir);
  const treBuf = makeTre5(99, 32);
  const treFile = join(validHashDir, 'swgsource_3.0.tre');
  writeFileSync(treFile, treBuf);
  const baseValid = join(work, 'base-valid.json');
  writeFileSync(baseValid, JSON.stringify([makeValidPinRow('swgsource_3.0.tre', treBuf)], null, 2) + '\n');
  const rOverwrite = spawnSync(
    process.execPath,
    [TOOL('generate-native-pins.mjs'), '--base-indices', baseValid, '--hash-dir', validHashDir, '--out-indices', treFile],
    { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
  );
  assert.equal(rOverwrite.status, 1);
  assert.match(rOverwrite.stderr, /Refusing to overwrite a pinned archive/);
  const outHardlink = join(work, 'out-points-to-tre.json');
  linkSync(treFile, outHardlink);
  const rOverwriteHardlink = spawnSync(
    process.execPath,
    [TOOL('generate-native-pins.mjs'), '--base-indices', baseValid, '--hash-dir', validHashDir, '--out-indices', outHardlink],
    { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
  );
  assert.equal(rOverwriteHardlink.status, 1);
  assert.match(rOverwriteHardlink.stderr, /Invalid archive for whole-file pin/);
});

test('fuzz generate-native-pins: MAX_PIN_FILE 512 KiB vs 512 KiB + 1 B boundary on --out-indices', t => {
  const rng = makeRng(0x51200002);
  const work = makeTmp(t, 'w9-fuzz-pins-max-');
  const treBuf = makeTre5(5, 32);
  const treName = 'swgsource_3.0.tre';
  const hashDir = join(work, 'hash');
  mkdirSync(hashDir);
  writeFileSync(join(hashDir, treName), treBuf);

  // Helper to craft a single-row base-indices JSON whose JSON.stringify(row, null, 2)+'\n'
  // has an exact UTF-8 byte length (using an extra field `pad`).
  function makeExactIndicesJson(targetBytes, extraOverrides = {}) {
    const base = makeValidPinRow(treName, treBuf, { pad: '', ...extraOverrides });
    const overhead = Buffer.byteLength(JSON.stringify([base], null, 2) + '\n');
    const padLen = targetBytes - overhead;
    assert.ok(padLen >= 0);
    base.pad = 'a'.repeat(padLen);
    const out = JSON.stringify([base], null, 2) + '\n';
    assert.equal(Buffer.byteLength(out), targetBytes);
    return out;
  }

  // Exact 524,288 bytes -> accepted on --out-indices.
  const idxExact = join(work, 'idx-512k.json');
  const outExact = join(work, 'out-idx-512k.json');
  writeFileSync(idxExact, makeExactIndicesJson(MAX_PIN_FILE), 'utf8');
  const rOk = spawnSync(
    process.execPath,
    [TOOL('generate-native-pins.mjs'), '--base-indices', idxExact, '--out-indices', outExact],
    { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
  );
  assert.equal(rOk.status, 0, rOk.stderr);
  assert.equal(Buffer.byteLength(readFileSync(outExact)), MAX_PIN_FILE);

  // 524,289 bytes -> rejected on --base-indices input.
  const idxOver = join(work, 'idx-512k-plus1.json');
  const outOver = join(work, 'out-idx-512k-plus1.json');
  writeFileSync(idxOver, makeExactIndicesJson(MAX_PIN_FILE + 1), 'utf8');
  const rOver = spawnSync(
    process.execPath,
    [TOOL('generate-native-pins.mjs'), '--base-indices', idxOver, '--out-indices', outOver],
    { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
  );
  assert.equal(rOver.status, 1);
  assert.match(rOver.stderr, /exceeds size limit \(524288 bytes\)/);
  assert.equal(existsSync(outOver), false);

  // Multi-byte UTF-8: JS string length < 524,288 but Buffer.byteLength === 524,289 -> rejected!
  const mbBase = makeValidPinRow(treName, treBuf, { pad: '' });
  const mbOverhead = Buffer.byteLength(JSON.stringify([mbBase], null, 2) + '\n');
  const multiBytes = 'é'; // 2 UTF-8 bytes, 1 UTF-16 code unit
  const pairs = Math.floor((MAX_PIN_FILE + 1 - mbOverhead) / 2);
  const rem = (MAX_PIN_FILE + 1 - mbOverhead) - pairs * 2;
  mbBase.pad = multiBytes.repeat(pairs) + 'x'.repeat(rem);
  const mbText = JSON.stringify([mbBase], null, 2) + '\n';
  assert.ok(mbText.length < MAX_PIN_FILE, 'JS UTF-16 length should be < MAX_PIN_FILE');
  assert.equal(Buffer.byteLength(mbText), MAX_PIN_FILE + 1);
  const idxMb = join(work, 'idx-mb.json');
  const outMb = join(work, 'out-idx-mb.json');
  writeFileSync(idxMb, mbText, 'utf8');
  const rMb = spawnSync(
    process.execPath,
    [TOOL('generate-native-pins.mjs'), '--base-indices', idxMb, '--out-indices', outMb],
    { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
  );
  assert.equal(rMb.status, 1);
  assert.match(rMb.stderr, /exceeds size limit \(524288 bytes\)/);
  assert.equal(existsSync(outMb), false);

  // --hash-dir expansion: input is <= 524,288 bytes without fileSha256, adding fileSha256 pushes output > 524,288!
  const expText = makeExactIndicesJson(MAX_PIN_FILE - 40);
  assert.equal(Buffer.byteLength(expText), MAX_PIN_FILE - 40);
  const idxExp = join(work, 'idx-expand.json');
  const outExp = join(work, 'out-idx-expand.json');
  writeFileSync(idxExp, expText, 'utf8');
  const rExp = spawnSync(
    process.execPath,
    [TOOL('generate-native-pins.mjs'), '--base-indices', idxExp, '--hash-dir', hashDir, '--out-indices', outExp],
    { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
  );
  assert.equal(rExp.status, 1);
  assert.match(rExp.stderr, /Whole-file pins exceed the catalog size limit/);
  assert.equal(existsSync(outExp), false);

  // Also check serialized-output MAX_PIN_FILE boundary when compact input <= 524,288 expands under pretty-printing!
  const compactBase = makeValidPinRow(treName, treBuf, { pad: '' });
  const prettyOverhead = Buffer.byteLength(JSON.stringify([compactBase], null, 2) + '\n');
  compactBase.pad = 'b'.repeat(MAX_PIN_FILE + 1 - prettyOverhead);
  const compactText = JSON.stringify([compactBase]); // shorter than pretty-printed!
  assert.ok(Buffer.byteLength(compactText) < MAX_PIN_FILE);
  assert.equal(Buffer.byteLength(JSON.stringify([compactBase], null, 2) + '\n'), MAX_PIN_FILE + 1);
  const idxCompact = join(work, 'idx-compact-expand.json');
  const outCompact = join(work, 'out-idx-compact-expand.json');
  writeFileSync(idxCompact, compactText, 'utf8');
  const rCompact = spawnSync(
    process.execPath,
    [
      TOOL('generate-native-pins.mjs'),
      '--base-indices', idxCompact,
      '--out-indices', outCompact,
    ],
    { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
  );
  assert.equal(rCompact.status, 1);
  assert.match(rCompact.stderr, /Indices catalog exceeds the size limit/);
  assert.equal(existsSync(outCompact), false);

  // Confirm random near-boundary sizes for --out-indices serialize strictly <= MAX_PIN_FILE.
  for (let i = 0; i < 6; i++) {
    const delta = randInt(rng, -64, 64);
    const sz = MAX_PIN_FILE + delta;
    const pIn = join(work, `fuzz-idx-in-${i}.json`);
    const pOut = join(work, `fuzz-idx-out-${i}.json`);
    writeFileSync(pIn, makeExactIndicesJson(sz), 'utf8');
    const r = spawnSync(
      process.execPath,
      [TOOL('generate-native-pins.mjs'), '--base-indices', pIn, '--out-indices', pOut],
      { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
    );
    if (sz <= MAX_PIN_FILE) {
      assert.equal(r.status, 0, `sz=${sz} failed: ${r.stderr}`);
      assert.equal(Buffer.byteLength(readFileSync(pOut)), sz);
      assert.doesNotThrow(() => parsePins(readFileSync(pOut, 'utf8')));
    } else {
      assert.equal(r.status, 1, `sz=${sz} should have failed`);
      assert.equal(existsSync(pOut), false);
    }
  }
});

test('fuzz generate-native-pins: malformed JSON SyntaxError masking and duplicate/non-finite handling', t => {
  const rng = makeRng(0xbadc0de3);
  const work = makeTmp(t, 'w9-fuzz-pins-json-');
  for (let i = 0; i < 20; i++) {
    const secret = `pinSec_${randToken(rng, 22)}`;
    const malformed = pick(rng, [
      `[{"name":"${secret}"`,
      `{"token":"${secret}":}`,
      `[https://u:${secret}@host.invalid/?sig=${secret}]`,
      `[{"name":"a.tre","bytes":${secret}}]`,
      `{"a":1} ${secret}`,
    ]);
    const idxFile = join(work, `bad-idx-${i}.json`);
    writeFileSync(idxFile, malformed, 'utf8');
    const rIdx = spawnSync(
      process.execPath,
      [TOOL('generate-native-pins.mjs'), '--base-indices', idxFile, '--out-indices', join(work, `oi-${i}.json`)],
      { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
    );
    assert.equal(rIdx.status, 1);
    assert.equal(rIdx.stderr.trim(), 'Base indices contains invalid JSON');
    assert.ok(!rIdx.stderr.includes(secret), `base-indices leaked secret on i=${i}`);
  }

  // Duplicate keys fail closed without leaking values.
  const secretDup = `dupPin_${randToken(rng, 18)}`;
  const dupIdx = join(work, 'dup-idx.json');
  writeFileSync(dupIdx, `[{"name":"a.tre","name":"${secretDup}"}]`, 'utf8');
  const rDupIdx = spawnSync(
    process.execPath,
    [TOOL('generate-native-pins.mjs'), '--base-indices', dupIdx, '--out-indices', join(work, 'od.json')],
    { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
  );
  assert.equal(rDupIdx.status, 1);
  assert.equal(rDupIdx.stderr.trim(), 'Base indices contains invalid JSON number or duplicate key');
  assert.ok(!rDupIdx.stderr.includes(secretDup));

  // Non-finite JSON number (1e309) fails closed without leaking secret.
  const nfIdx = join(work, 'nf-idx.json');
  writeFileSync(nfIdx, `[{"name":"a.tre","bytes":1e309,"note":"${secretDup}"}]`, 'utf8');
  const rNf = spawnSync(
    process.execPath,
    [TOOL('generate-native-pins.mjs'), '--base-indices', nfIdx, '--out-indices', join(work, 'onf.json')],
    { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
  );
  assert.equal(rNf.status, 1);
  assert.ok(!rNf.stderr.includes(secretDup));

  // Prototype-pollution keys (__proto__, constructor, prototype) are rejected.
  for (const badKey of ['__proto__', 'constructor', 'prototype']) {
    const pIdx = join(work, `proto-${badKey}.json`);
    const treBuf = makeTre5(11, 16);
    const row = JSON.stringify(makeValidPinRow('swgsource_3.0.tre', treBuf)).slice(0, -1) + `,"${badKey}":{"polluted":true}`;
    writeFileSync(pIdx, `[${row}}]`, 'utf8');
    const rP = spawnSync(
      process.execPath,
      [TOOL('generate-native-pins.mjs'), '--base-indices', pIdx, '--out-indices', join(work, `op-${badKey}.json`)],
      { encoding: 'utf8', env: CPU_ENV, timeout: 10000 },
    );
    assert.equal(rP.status, 1);
    assert.match(rP.stderr, /invalid archive pin/i);
  }
});
