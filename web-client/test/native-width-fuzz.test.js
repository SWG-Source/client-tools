import assert from 'node:assert/strict';
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createNativeApp } from '../lib/native-app.js';
import { importsSharedMemory64, WIDTH_PREFIX } from '../lib/native-width.js';
import { sameLaunch } from '../public/native/boot.mjs';

// Deterministic Mulberry32 PRNG (seeded, reproducible).
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WASM_HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

function encodeULEB128(value) {
  let v = BigInt(value);
  if (v < 0n) throw RangeError('negative LEB128 input');
  const out = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return out;
}

function encodeOverlongULEB128(value, totalBytes) {
  const canonical = encodeULEB128(value);
  if (canonical.length > totalBytes) throw RangeError('value does not fit in totalBytes');
  const out = canonical.slice();
  if (out.length < totalBytes) {
    out[out.length - 1] |= 0x80;
    while (out.length < totalBytes - 1) out.push(0x80);
    out.push(0x00);
  }
  return out;
}

function encodeName(text) {
  const raw = Buffer.from(text, 'utf8');
  return [...encodeULEB128(raw.length), ...raw];
}

function wasmSection(id, payload) {
  return [id, ...encodeULEB128(payload.length), ...payload];
}

function importVector(...entries) {
  const body = [...encodeULEB128(entries.length), ...entries.flat()];
  return wasmSection(2, body);
}

function importEntry(modName, fieldName, desc) {
  const mod = Array.isArray(modName) ? modName : encodeName(modName);
  const field = Array.isArray(fieldName) ? fieldName : encodeName(fieldName);
  return [...mod, ...field, ...desc];
}

function memDesc(flagsBytes, minBytes, maxBytes = []) {
  const f = Array.isArray(flagsBytes) ? flagsBytes : [flagsBytes];
  const lo = Array.isArray(minBytes) ? minBytes : encodeULEB128(minBytes);
  const hi = Array.isArray(maxBytes) ? maxBytes : encodeULEB128(maxBytes);
  return [0x02, ...f, ...lo, ...hi];
}

function funcDesc(typeIndex = 0) {
  return [0x00, ...encodeULEB128(typeIndex)];
}

function tableDesc(elemType = 0x70, flags = 0, min = 1) {
  return [0x01, elemType, flags, ...encodeULEB128(min)];
}

function globalDesc(valType = 0x7f, mut = 0) {
  return [0x03, valType, mut];
}

function tagDesc(attr = 0, typeIndex = 0) {
  return [0x04, attr, ...encodeULEB128(typeIndex)];
}

function buildWasm(...sections) {
  return Uint8Array.from([...WASM_HEADER, ...sections.flat()]);
}

const VALID_SHARED = buildWasm(importVector(importEntry('env', 'memory', memDesc(7, 1, 8))));
const VALID_MEM32 = buildWasm(importVector(importEntry('env', 'memory', memDesc(3, 1, 8))));

function countOpenFds() {
  if (!existsSync('/proc/self/fd')) return null;
  try {
    return readdirSync('/proc/self/fd').length;
  } catch {
    return null;
  }
}

async function queryRoute(route, name = 'config.json') {
  let status = 0;
  let raw = '';
  const req = {
    method: 'GET',
    url: '/native/' + name,
    headers: { host: '127.0.0.1:41121' },
    socket: { localPort: 41121, remoteAddress: '127.0.0.1', localAddress: '127.0.0.1' },
  };
  const res = {
    writeHead(code) {
      status = code;
    },
    end(bytes) {
      raw = Buffer.from(bytes).toString('utf8');
    },
  };
  await route(req, res);
  assert.equal(status, 200, `unexpected HTTP status ${status} for ${name}`);
  return JSON.parse(raw);
}

// Independent prefix structural oracle for every payload that returns true.
function checkAcceptedInvariant(bytes, length) {
  assert.ok(bytes instanceof Uint8Array);
  assert.equal(Number.isSafeInteger(length) && length >= bytes.length, true);
  assert.ok(bytes.length >= 8);
  for (let i = 0; i < 8; i++) assert.equal(bytes[i], WASM_HEADER[i]);
  let pos = 8;
  const limit = Math.min(bytes.length, WIDTH_PREFIX);
  let last = 0;
  let found = false;
  const readByte = () => {
    assert.ok(pos < limit);
    return bytes[pos++];
  };
  const readU = (bits = 32) => {
    let val = 0;
    for (let shift = 0; shift < bits; shift += 7) {
      const b = readByte();
      val += (b & 0x7f) * 2 ** shift;
      if (b < 0x80) {
        assert.ok(val < 2 ** bits && Number.isSafeInteger(val));
        return val;
      }
    }
    assert.fail('unterminated LEB128 in accepted payload');
  };
  while (pos < limit) {
    const id = readByte();
    const size = readU(32);
    const end = pos + size;
    assert.ok(end <= length);
    assert.ok(id <= 13);
    assert.notEqual(id, 5, 'defined memory section must never be accepted');
    if (id !== 0) {
      assert.ok(id > last, `non-increasing section id ${id} after ${last}`);
      last = id;
    }
    if (id > 5) {
      assert.equal(found, true);
      return;
    }
    assert.ok(end <= limit);
    if (id === 2) {
      const count = readU(32);
      for (let i = 0; i < count; i++) {
        const modLen = readU(32);
        const mod = Buffer.from(bytes.subarray(pos, pos + modLen)).toString('utf8');
        pos += modLen;
        const fieldLen = readU(32);
        const field = Buffer.from(bytes.subarray(pos, pos + fieldLen)).toString('utf8');
        pos += fieldLen;
        const kind = readByte();
        if (kind === 0) {
          readU(32);
        } else if (kind === 1) {
          assert.ok([0x70, 0x6f, 0x69].includes(readByte()));
          const flags = readByte();
          assert.ok([0, 1, 4, 5].includes(flags));
          const bits = (flags & 4) ? 64 : 32;
          const min = readU(bits);
          if (flags & 1) assert.ok(min <= readU(bits));
        } else if (kind === 2) {
          assert.equal(found, false, 'duplicate memory import must never be accepted');
          assert.equal(mod, 'env');
          assert.equal(field, 'memory');
          assert.equal(readU(32), 7);
          const min = readU(64);
          const max = readU(64);
          assert.ok(min <= max && max <= 2 ** 48);
          found = true;
        } else if (kind === 3) {
          assert.ok([0x7f, 0x7e, 0x7d, 0x7c, 0x7b, 0x70, 0x6f, 0x69].includes(readByte()));
          assert.ok(readByte() <= 1);
        } else if (kind === 4) {
          assert.equal(readByte(), 0);
          readU(32);
        } else {
          assert.fail(`unexpected import kind ${kind}`);
        }
      }
      assert.equal(pos, end);
    } else {
      pos = end;
    }
  }
  assert.equal(found, true);
  assert.equal(pos, length);
}

test('deterministic adversarial Wasm fuzz corpus (440+ payloads) fails closed without throwing', () => {
  const rng = mulberry32(0xf5281a11);
  let totalCases = 0;

  const expectResult = (label, bytes, expected, length = undefined) => {
    totalCases++;
    let actual;
    assert.doesNotThrow(() => {
      actual = length === undefined ? importsSharedMemory64(bytes) : importsSharedMemory64(bytes, length);
    }, `${label} threw unexpectedly`);
    assert.equal(typeof actual, 'boolean', `${label} returned non-boolean`);
    assert.equal(actual, expected, `${label}: expected ${expected}, got ${actual}`);
    if (actual) checkAcceptedInvariant(bytes, length ?? bytes.length);
  };

  // 1. Non-Uint8Array and invalid length parameters.
  const badTypes = [
    null,
    undefined,
    false,
    true,
    0,
    42,
    '',
    'wasm',
    {},
    [],
    Array.from(VALID_SHARED),
    new ArrayBuffer(VALID_SHARED.length),
    new DataView(VALID_SHARED.buffer.slice()),
    new Int8Array(VALID_SHARED),
    new Uint16Array(VALID_SHARED),
    new Uint32Array(6),
    new Float32Array(6),
  ];
  for (let i = 0; i < badTypes.length; i++) {
    expectResult(`badType[${i}]`, badTypes[i], false);
  }
  const badLengths = [
    -1,
    0,
    VALID_SHARED.length - 1,
    1.5,
    NaN,
    Infinity,
    -Infinity,
    BigInt(VALID_SHARED.length),
    String(VALID_SHARED.length),
    Number.MAX_SAFE_INTEGER + 1,
    null,
    {},
  ];
  for (const len of badLengths) {
    expectResult(`badLength[${String(len)}]`, VALID_SHARED, false, len);
  }
  // Larger declared file length than supplied bytes fails closed.
  expectResult('declaredLength>bytes.length', VALID_SHARED, false, VALID_SHARED.length + 1);
  expectResult('declaredLength=WIDTH_PREFIX+1', VALID_SHARED, false, WIDTH_PREFIX + 1);

  // 2. Header truncations and single-byte corruptions across all 8 header bytes.
  for (let len = 0; len < 8; len++) {
    expectResult(`truncatedHeader[${len}]`, VALID_SHARED.subarray(0, len), false);
  }
  for (let idx = 0; idx < 8; idx++) {
    const mutated = VALID_SHARED.slice();
    mutated[idx] = (mutated[idx] ^ 0x01) & 0xff;
    expectResult(`corruptHeaderByte[${idx}]`, mutated, false);
  }
  for (const ver of [0, 2, 3, 0x01000000, 0x0d, 0xff]) {
    const mutated = VALID_SHARED.slice();
    mutated[4] = ver & 0xff;
    mutated[5] = (ver >>> 8) & 0xff;
    mutated[6] = (ver >>> 16) & 0xff;
    mutated[7] = (ver >>> 24) & 0xff;
    expectResult(`badVersion[${ver}]`, mutated, false);
  }

  // 3. Memory64 flags sweep: only 0x07 is accepted (all other 0x00..0xFF fail closed).
  for (const flag of [
    0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06,
    0x08, 0x09, 0x0c, 0x0f, 0x10, 0x17, 0x47, 0x7f, 0x80, 0x81, 0x85, 0xfe, 0xff,
  ]) {
    const payload = buildWasm(importVector(importEntry('env', 'memory', memDesc(flag, 1, 8))));
    expectResult(`memFlag[0x${flag.toString(16)}]`, payload, false);
  }
  // Sanity: 0x04/0x05 with single limit (no max) also strictly fail closed.
  expectResult('mem64NoMax[0x04]', buildWasm(importVector(importEntry('env', 'memory', memDesc(0x04, 1)))), false);
  expectResult('mem64Unshared[0x05]', buildWasm(importVector(importEntry('env', 'memory', memDesc(0x05, 1, 8)))), false);
  expectResult('mem64SharedNoMax[0x06]', buildWasm(importVector(importEntry('env', 'memory', memDesc(0x06, 1)))), false);
  expectResult('mem64SharedBounded[0x07]', VALID_SHARED, true);

  // 4. LEB128 varint boundary & malformation suite (u32 and u64).
  const validLimitPairs = [
    [0n, 0n],
    [0n, 1n],
    [127n, 128n],
    [128n, 16384n],
    [1n, 2n ** 28n],
    [1n, 2n ** 32n - 1n],
    [1n, 2n ** 48n - 1n],
    [1n, 2n ** 48n],
    [2n ** 48n, 2n ** 48n],
  ];
  for (const [min, max] of validLimitPairs) {
    const payload = buildWasm(importVector(importEntry('env', 'memory', memDesc(7, min, max))));
    expectResult(`validLimits[${min},${max}]`, payload, true);
  }
  const invalidLimitPairs = [
    [1n, 0n],
    [128n, 127n],
    [2n ** 48n, 2n ** 48n - 1n],
    [1n, 2n ** 48n + 1n],
    [2n ** 48n + 1n, 2n ** 48n + 1n],
    [1n, 2n ** 52n],
    [1n, 2n ** 53n - 1n],
    [1n, 2n ** 53n],
    [2n ** 53n, 2n ** 53n],
    [1n, 2n ** 64n - 1n],
  ];
  for (const [min, max] of invalidLimitPairs) {
    const payload = buildWasm(importVector(importEntry('env', 'memory', memDesc(7, min, max))));
    expectResult(`invalidLimits[${min},${max}]`, payload, false);
  }
  // Overlong valid LEB128 (up to 10 bytes for u64, 5 bytes for u32) vs oversized (11 / 6 bytes).
  expectResult(
    'overlongU64Min10Bytes',
    buildWasm(importVector(importEntry('env', 'memory', memDesc(7, encodeOverlongULEB128(1, 10), 8)))),
    true,
  );
  expectResult(
    'oversizedU64Min11Bytes',
    buildWasm(importVector(importEntry('env', 'memory', memDesc(7, encodeOverlongULEB128(1, 11), 8)))),
    false,
  );
  expectResult(
    'overlongU64Max10Bytes',
    buildWasm(importVector(importEntry('env', 'memory', memDesc(7, 1, encodeOverlongULEB128(8, 10))))),
    true,
  );
  expectResult(
    'oversizedU64Max11Bytes',
    buildWasm(importVector(importEntry('env', 'memory', memDesc(7, 1, encodeOverlongULEB128(8, 11))))),
    false,
  );
  const sharedEntry = importEntry('env', 'memory', memDesc(7, 1, 8));
  expectResult(
    'overlongU32SectionSize5Bytes',
    buildWasm([2, ...encodeOverlongULEB128(sharedEntry.length + 1, 5), 1, ...sharedEntry]),
    true,
  );
  expectResult(
    'oversizedU32SectionSize6Bytes',
    buildWasm([2, ...encodeOverlongULEB128(sharedEntry.length + 1, 6), 1, ...sharedEntry]),
    false,
  );
  expectResult(
    'overflowU32SectionSize5thByte0x10',
    buildWasm([2, 0x80, 0x80, 0x80, 0x80, 0x10]),
    false,
  );
  expectResult(
    'overflowU32SectionSizeMax',
    buildWasm([2, 0xff, 0xff, 0xff, 0xff, 0x0f]),
    false,
  );
  expectResult(
    'unterminatedSectionSize',
    buildWasm([2, 0x80, 0x80, 0x80, 0x80]),
    false,
  );
  expectResult(
    'unterminatedImportMin',
    buildWasm([2, sharedEntry.length + 1, 1, ...encodeName('env'), ...encodeName('memory'), 2, 7, 0x81, 0x80]),
    false,
  );
  expectResult(
    'unterminatedImportMax',
    buildWasm([2, sharedEntry.length + 1, 1, ...encodeName('env'), ...encodeName('memory'), 2, 7, 1, 0x81]),
    false,
  );

  // 5. Section framing, huge lengths, invalid IDs, ordering, and multiple memory sections.
  expectResult('zeroLenImportSection', buildWasm([2, 0]), false);
  expectResult('emptyImportVector', buildWasm([2, 1, 0]), false);
  expectResult('extraByteInImportSection', buildWasm([2, sharedEntry.length + 2, 1, ...sharedEntry, 0]), false);
  expectResult('truncatedImportSectionBy1', buildWasm([2, sharedEntry.length, 1, ...sharedEntry]), false);
  expectResult('hugeImportCountInTinySection', buildWasm([2, 5, 0xff, 0xff, 0xff, 0xff, 0x0f]), false);
  for (const id of [0, 1, 2, 3, 4, 5, 6, 7, 12, 13]) {
    expectResult(`hugeSectionLen[id=${id},0x7fffffff]`, buildWasm([id, 0xff, 0xff, 0xff, 0xff, 0x07]), false);
    expectResult(`hugeSectionLen[id=${id},0xffffffff]`, buildWasm([id, 0xff, 0xff, 0xff, 0xff, 0x0f]), false);
    expectResult(`hugeSectionLen[id=${id},0xf0000000]`, buildWasm([id, 0x80, 0x80, 0x80, 0x80, 0x0f]), false);
  }
  for (const id of [14, 15, 16, 127, 128, 255]) {
    expectResult(`invalidSectionIdAfterValid[${id}]`, buildWasm(importVector(importEntry('env', 'memory', memDesc(7, 1, 8))), [id, 0]), false);
    expectResult(`invalidSectionIdAlone[${id}]`, buildWasm([id, 0]), false);
  }
  // Out-of-order / duplicate section IDs and defined memory section.
  expectResult('duplicateImportSection', buildWasm(importVector(importEntry('env', 'memory', memDesc(7, 1, 8))), importVector(importEntry('a', 'b', funcDesc(0)))), false);
  expectResult('typeAfterImport', buildWasm(importVector(importEntry('env', 'memory', memDesc(7, 1, 8))), [1, 1, 0]), false);
  expectResult('importAfterType', buildWasm([1, 1, 0], importVector(importEntry('env', 'memory', memDesc(7, 1, 8)))), true);
  expectResult('funcAfterImport', buildWasm(importVector(importEntry('env', 'memory', memDesc(7, 1, 8))), [3, 1, 0]), true);
  expectResult('tableAfterImport', buildWasm(importVector(importEntry('env', 'memory', memDesc(7, 1, 8))), [4, 1, 0]), true);
  expectResult('importAfterFunc', buildWasm([3, 1, 0], importVector(importEntry('env', 'memory', memDesc(7, 1, 8)))), false);
  expectResult('importAfterTable', buildWasm([4, 1, 0], importVector(importEntry('env', 'memory', memDesc(7, 1, 8)))), false);
  expectResult('definedMemoryAfterImport', buildWasm(importVector(importEntry('env', 'memory', memDesc(7, 1, 8))), [5, 3, 1, 0, 1]), false);
  expectResult('definedMemoryWithoutImport', buildWasm([5, 3, 1, 0, 1]), false);
  expectResult('validCustomAndExportAroundImport', buildWasm(wasmSection(0, [...encodeName('name'), 1, 2]), importVector(importEntry('env', 'memory', memDesc(7, 1, 8))), wasmSection(7, [0])), true);
  // Section ID 6..13 after valid import returns true when declared end <= length.
  for (const id of [6, 7, 8, 9, 10, 11, 12, 13]) {
    expectResult(`laterSection[id=${id}]`, buildWasm(importVector(importEntry('env', 'memory', memDesc(7, 1, 8))), [id, 1, 0]), true);
  }

  // 6. Import section descriptor & naming edge cases.
  for (const [mod, field] of [
    ['ENV', 'memory'],
    ['env\0', 'memory'],
    ['env ', 'memory'],
    [' env', 'memory'],
    ['env', 'MEMORY'],
    ['env', 'memory\0'],
    ['env', 'memories'],
    ['other', 'memory'],
    ['env', 'mem'],
    [[3, 0xff, 0xfe, 0x80], 'memory'],
    ['env', [6, 0xff, 0xfe, 0xfd, 0xfc, 0xfb, 0xfa]],
  ]) {
    expectResult(`wrongName[${String(mod)}.${String(field)}]`, buildWasm(importVector(importEntry(mod, field, memDesc(7, 1, 8)))), false);
  }
  expectResult('nameLenExceedsSection', buildWasm([2, 6, 1, 0x80, 0x80, 0x01, 65, 66]), false);
  // Multiple memory imports in one section.
  expectResult('twoEnvMemories', buildWasm(importVector(importEntry('env', 'memory', memDesc(7, 1, 8)), importEntry('env', 'memory', memDesc(7, 1, 8)))), false);
  expectResult('envMemThenOtherMem', buildWasm(importVector(importEntry('env', 'memory', memDesc(7, 1, 8)), importEntry('other', 'mem', memDesc(3, 1, 8)))), false);
  expectResult('otherMemThenEnvMem', buildWasm(importVector(importEntry('other', 'mem', memDesc(3, 1, 8)), importEntry('env', 'memory', memDesc(7, 1, 8)))), false);
  // Table import (kind 1) is supported before memory64; invalid kinds fail closed.
  expectResult('tableImportBeforeMem64', buildWasm(importVector(importEntry('env', 'table', tableDesc()), importEntry('env', 'memory', memDesc(7, 1, 8)))), true);
  for (const kind of [5, 6, 0x7f, 0x80, 0xff]) {
    expectResult(`invalidImportKind[${kind}]`, buildWasm(importVector(importEntry('env', 'x', [kind, 0]))), false);
  }
  // Global import value types and mutability.
  for (const vt of [0x7f, 0x7e, 0x7d, 0x7c, 0x7b, 0x70, 0x6f]) {
    for (const mut of [0, 1]) {
      expectResult(`validGlobal[0x${vt.toString(16)},${mut}]`, buildWasm(importVector(importEntry('e', 'g', globalDesc(vt, mut)), importEntry('env', 'memory', memDesc(7, 1, 8)))), true);
    }
    for (const mut of [2, 0x7f, 0xff]) {
      expectResult(`badGlobalMut[0x${vt.toString(16)},${mut}]`, buildWasm(importVector(importEntry('e', 'g', globalDesc(vt, mut)), importEntry('env', 'memory', memDesc(7, 1, 8)))), false);
    }
  }
  for (const vt of [0x00, 0x63, 0x6e, 0x73, 0x80, 0xff]) {
    expectResult(`badGlobalType[0x${vt.toString(16)}]`, buildWasm(importVector(importEntry('e', 'g', globalDesc(vt, 0)), importEntry('env', 'memory', memDesc(7, 1, 8)))), false);
  }
  // Tag import attributes.
  expectResult('validTagImport', buildWasm(importVector(importEntry('e', 't', tagDesc(0, 0)), importEntry('env', 'memory', memDesc(7, 1, 8)))), true);
  for (const attr of [1, 2, 0x7f, 0xff]) {
    expectResult(`badTagAttr[${attr}]`, buildWasm(importVector(importEntry('e', 't', tagDesc(attr, 0)), importEntry('env', 'memory', memDesc(7, 1, 8)))), false);
  }

  // 7. 180 deterministic Mulberry32-mutated adversarial payloads.
  const templates = [VALID_SHARED, VALID_MEM32];
  let acceptedMutations = 0;
  for (let i = 0; i < 180; i++) {
    totalCases++;
    const mode = i % 5;
    let payload;
    let declaredLen;
    if (mode === 0) {
      // Bit flips / byte mutations on template.
      payload = templates[Math.floor(rng() * templates.length)].slice();
      const flips = 1 + Math.floor(rng() * 6);
      for (let f = 0; f < flips; f++) {
        const at = Math.floor(rng() * payload.length);
        payload[at] = Math.floor(rng() * 256);
      }
      declaredLen = payload.length;
    } else if (mode === 1) {
      // Random truncation.
      const base = templates[Math.floor(rng() * templates.length)];
      const cut = Math.floor(rng() * base.length);
      payload = base.subarray(0, cut);
      declaredLen = rng() < 0.5 ? payload.length : base.length;
    } else if (mode === 2) {
      // Random header + random noise body.
      const size = Math.floor(rng() * 96);
      payload = new Uint8Array(8 + size);
      payload.set(WASM_HEADER, 0);
      for (let j = 8; j < payload.length; j++) payload[j] = Math.floor(rng() * 256);
      declaredLen = payload.length;
    } else if (mode === 3) {
      // Spliced valid header + random LEB128-heavy tail.
      const tailLen = 1 + Math.floor(rng() * 32);
      payload = new Uint8Array(8 + tailLen);
      payload.set(WASM_HEADER, 0);
      for (let j = 8; j < payload.length; j++) {
        payload[j] = rng() < 0.7 ? (0x80 | Math.floor(rng() * 128)) : Math.floor(rng() * 16);
      }
      declaredLen = payload.length;
    } else {
      // Valid shared module with random extra byte(s) appended or inserted.
      const extra = new Uint8Array(1 + Math.floor(rng() * 16));
      for (let j = 0; j < extra.length; j++) extra[j] = Math.floor(rng() * 256);
      const split = Math.floor(rng() * (VALID_SHARED.length + 1));
      payload = new Uint8Array(VALID_SHARED.length + extra.length);
      payload.set(VALID_SHARED.subarray(0, split), 0);
      payload.set(extra, split);
      payload.set(VALID_SHARED.subarray(split), split + extra.length);
      declaredLen = payload.length;
    }
    let result;
    assert.doesNotThrow(() => {
      result = importsSharedMemory64(payload, declaredLen);
    }, `fuzz[${i}] threw`);
    assert.equal(typeof result, 'boolean', `fuzz[${i}] returned non-boolean`);
    if (result) {
      acceptedMutations++;
      checkAcceptedInvariant(payload, declaredLen);
    }
  }

  // 8. 120 random modules that stay valid, so accepted input is checked on more than fixed cases.
  const validRng = mulberry32(0x5ab1e);
  const upTo = n => Math.floor(validRng() * (n + 1));
  const custom = () => wasmSection(0, [...encodeName('n'.repeat(upTo(20))), ...Array.from({ length: upTo(24) }, () => upTo(255))]);
  const otherImports = [
    () => importEntry('env', 'f' + upTo(999), funcDesc(upTo(300))),
    () => importEntry('env', 't' + upTo(999), tableDesc([0x70, 0x6f][upTo(1)], 0, upTo(5000))),
    () => importEntry('env', 'g' + upTo(999), globalDesc([0x7f, 0x7e, 0x7d, 0x7c][upTo(3)], upTo(1))),
    () => importEntry('env', 'x' + upTo(999), tagDesc(0, upTo(300))),
  ];
  for (let i = 0; i < 120; i++) {
    const others = () => Array.from({ length: upTo(4) }, () => otherImports[upTo(3)]());
    const min = upTo(70000);
    const memory = importEntry('env', 'memory', memDesc(7, min, min + upTo(2 ** 32)));
    const sections = [];
    if (upTo(1)) sections.push(custom());
    if (upTo(1)) sections.push(wasmSection(1, [1, 0x60, 0, 0]));
    if (upTo(1)) sections.push(custom());
    sections.push(importVector(...others(), memory, ...others()));
    if (upTo(1)) sections.push(wasmSection(3, [1, 0]));
    if (upTo(1)) sections.push(custom());
    if (upTo(1)) sections.push(wasmSection(10, [upTo(127)]));
    expectResult(`validModule[${i}]`, buildWasm(...sections), true);
  }

  assert.ok(totalCases >= 440, `expected >= 440 cases, ran ${totalCases}`);
  assert.ok(acceptedMutations < 25, `unexpectedly high mutation accept rate: ${acceptedMutations}/180`);
});

test('WIDTH_PREFIX (128 KiB) boundary and non-zero byteOffset view handling', () => {
  const importSec = importVector(importEntry('env', 'memory', memDesc(7, 1, 8)));

  // Build a custom section whose exact total byte length equals padTotal.
  const makeCustom = padTotal => {
    // 1 byte id + 3 bytes u32 LEB128 length (fixed for 16384..2097151) + payload.
    assert.ok(padTotal >= 16384 + 4);
    const payloadLen = padTotal - 4;
    const lenBytes = encodeULEB128(payloadLen);
    assert.equal(lenBytes.length, 3);
    const out = new Uint8Array(padTotal);
    out[0] = 0;
    out[1] = lenBytes[0];
    out[2] = lenBytes[1];
    out[3] = lenBytes[2];
    out[4] = 0; // empty custom section name
    return out;
  };

  // Exact fit: header (8) + custom + importSec === WIDTH_PREFIX.
  const exactPad = WIDTH_PREFIX - WASM_HEADER.length - importSec.length;
  const exact = new Uint8Array(WIDTH_PREFIX);
  exact.set(WASM_HEADER, 0);
  exact.set(makeCustom(exactPad), WASM_HEADER.length);
  exact.set(importSec, WIDTH_PREFIX - importSec.length);
  assert.equal(importsSharedMemory64(exact, WIDTH_PREFIX), true);
  // Same prefix, 1 unseen trailing byte in declared length -> fails closed.
  assert.equal(importsSharedMemory64(exact, WIDTH_PREFIX + 1), false);
  // If caller passes an unsliced buffer > WIDTH_PREFIX without a later section header -> fails closed.
  const unsliced = new Uint8Array(WIDTH_PREFIX + 3);
  unsliced.set(exact, 0);
  unsliced.set([6, 1, 0], WIDTH_PREFIX);
  assert.equal(importsSharedMemory64(unsliced, unsliced.length), false);

  // Import section spills 1 byte past WIDTH_PREFIX -> fails closed.
  const spill = new Uint8Array(WIDTH_PREFIX + 1);
  spill.set(WASM_HEADER, 0);
  spill.set(makeCustom(exactPad + 1), WASM_HEADER.length);
  spill.set(importSec, WIDTH_PREFIX + 1 - importSec.length);
  assert.equal(importsSharedMemory64(spill.subarray(0, WIDTH_PREFIX), spill.length), false);

  // Later section header (id=6) starts inside WIDTH_PREFIX while body extends past it -> accepted.
  const withLateGlobal = new Uint8Array(WIDTH_PREFIX + 64);
  withLateGlobal.set(WASM_HEADER, 0);
  withLateGlobal.set(makeCustom(exactPad - 3), WASM_HEADER.length);
  const importStart = WIDTH_PREFIX - 3 - importSec.length;
  withLateGlobal.set(importSec, importStart);
  withLateGlobal.set([6, 65, 0], WIDTH_PREFIX - 3); // ends at WIDTH_PREFIX + 65
  assert.equal(importsSharedMemory64(withLateGlobal.subarray(0, WIDTH_PREFIX), withLateGlobal.length), true);
  // Declared end exceeds total length -> fails closed.
  assert.equal(importsSharedMemory64(withLateGlobal.subarray(0, WIDTH_PREFIX), withLateGlobal.length - 1), false);

  // Custom section crossing WIDTH_PREFIX after valid import -> fails closed.
  const crossingCustom = new Uint8Array(WIDTH_PREFIX + 32);
  crossingCustom.set(WASM_HEADER, 0);
  crossingCustom.set(makeCustom(exactPad - 3), WASM_HEADER.length);
  crossingCustom.set(importSec, importStart);
  crossingCustom.set([0, 32, 0], WIDTH_PREFIX - 3);
  assert.equal(importsSharedMemory64(crossingCustom.subarray(0, WIDTH_PREFIX), crossingCustom.length), false);

  // Defined memory section (id=5) header inside WIDTH_PREFIX -> fails closed.
  const lateDefinedMem = new Uint8Array(WIDTH_PREFIX + 16);
  lateDefinedMem.set(WASM_HEADER, 0);
  lateDefinedMem.set(makeCustom(exactPad - 5), WASM_HEADER.length);
  lateDefinedMem.set(importSec, WIDTH_PREFIX - 5 - importSec.length);
  lateDefinedMem.set([5, 3, 1, 0, 1], WIDTH_PREFIX - 5);
  assert.equal(importsSharedMemory64(lateDefinedMem.subarray(0, WIDTH_PREFIX), lateDefinedMem.length), false);

  // Non-zero byteOffset Uint8Array view inside a poisoned backing buffer.
  const backing = new Uint8Array(VALID_SHARED.length + 32).fill(0xee);
  backing.set(VALID_SHARED, 13);
  const view = backing.subarray(13, 13 + VALID_SHARED.length);
  assert.equal(view.byteOffset, 13);
  assert.equal(importsSharedMemory64(view), true);
  assert.equal(importsSharedMemory64(Buffer.from(VALID_SHARED)), true);
});

test('file-identity cache invalidation, error paths, and zero leaked FDs', async t => {
  const fdsBefore = countOpenFds();
  const root = mkdtempSync(join(tmpdir(), 'native-width-fuzz-'));
  const external = mkdtempSync(join(tmpdir(), 'native-width-ext-'));
  const wasmPath = join(root, 'SwgClient.wasm');
  const extShared = join(external, 'shared.wasm');
  t.after(() => {
    try {
      if (existsSync(wasmPath) && lstatSync(wasmPath).isFile()) chmodSync(wasmPath, 0o644);
    } catch { /* ignore cleanup chmod errors */ }
    rmSync(root, { recursive: true, force: true });
    rmSync(external, { recursive: true, force: true });
  });

  writeFileSync(join(root, 'SwgClient.mjs'), '');
  writeFileSync(join(root, 'custom.mjs'), '');
  writeFileSync(extShared, VALID_SHARED);
  writeFileSync(wasmPath, VALID_SHARED);
  assert.equal(VALID_SHARED.length, VALID_MEM32.length, 'fixture lengths must match for same-size overwrite');

  const game = { status: async () => ({ ready: true, edition: 'historical', folder: root }) };
  const route = createNativeApp({ appDir: root, game });

  // 1. Initial shared binary -> memory64: true on config.json, omitted on status.json.
  let prev = await queryRoute(route);
  assert.equal(prev.memory64, true);
  const statusRes = await queryRoute(route, 'status.json');
  assert.equal('memory64' in statusRes, false);

  // 2. Custom launcher entry never advertises memory64.
  const customRoute = createNativeApp({ appDir: root, game, entry: 'custom.mjs' });
  assert.equal('memory64' in await queryRoute(customRoute), false);

  // 3. Same-size in-place overwrite via openSync('r+') + writeSync (preserves inode & size).
  const overwriteInPlace = data => {
    const fd = openSync(wasmPath, 'r+');
    try {
      writeSync(fd, data, 0, data.length, 0);
    } finally {
      closeSync(fd);
    }
  };
  overwriteInPlace(VALID_MEM32);
  let next = await queryRoute(route);
  assert.equal('memory64' in next, false, 'same-size in-place overwrite to memory32 must invalidate cache');
  assert.notEqual(next.bootId, prev.bootId);
  prev = next;

  // Overwrite back to shared with preserved mtime (ctimeNs still changes on POSIX).
  const oldStat = lstatSync(wasmPath);
  overwriteInPlace(VALID_SHARED);
  utimesSync(wasmPath, oldStat.atime, oldStat.mtime);
  next = await queryRoute(route);
  assert.equal(next.memory64, true, 'same-size overwrite with preserved mtime must still invalidate via ctimeNs');
  assert.notEqual(next.bootId, prev.bootId);
  prev = next;

  // 4. 20 deterministic atomic inode swaps (renameSync) alternating shared / memory32.
  const rng = mulberry32(0x281cace5);
  let expected64 = true;
  for (let i = 0; i < 20; i++) {
    const want64 = rng() < 0.5;
    const tmp = join(root, `.swap-${i}.tmp`);
    writeFileSync(tmp, want64 ? VALID_SHARED : VALID_MEM32);
    renameSync(tmp, wasmPath);
    next = await queryRoute(route);
    if (want64) {
      assert.equal(next.memory64, true, `inode swap[${i}] expected memory64: true`);
    } else {
      assert.equal('memory64' in next, false, `inode swap[${i}] expected memory64 omitted`);
    }
    if (want64 !== expected64) assert.notEqual(next.bootId, prev.bootId);
    expected64 = want64;
    prev = next;
  }

  // 5. Symlink pointing to valid shared binary -> fails closed.
  rmSync(wasmPath);
  symlinkSync(extShared, wasmPath);
  next = await queryRoute(route);
  assert.equal('memory64' in next, false, 'symlink must fail closed');
  prev = next;

  // 6. Dangling symlink -> fails closed.
  rmSync(wasmPath);
  symlinkSync(join(external, 'does-not-exist.wasm'), wasmPath);
  next = await queryRoute(route);
  assert.equal('memory64' in next, false, 'dangling symlink must fail closed');

  // 7. Directory at SwgClient.wasm -> fails closed.
  rmSync(wasmPath);
  mkdirSync(wasmPath);
  next = await queryRoute(route);
  assert.equal('memory64' in next, false, 'directory must fail closed');

  // 8. 0-byte regular file -> fails closed.
  rmSync(wasmPath, { recursive: true });
  writeFileSync(wasmPath, new Uint8Array());
  next = await queryRoute(route);
  assert.equal('memory64' in next, false, '0-byte file must fail closed');

  // 9. Missing file (ENOENT) -> fails closed.
  rmSync(wasmPath);
  next = await queryRoute(route);
  assert.equal('memory64' in next, false, 'missing file must fail closed');

  // 10. Large file (> WIDTH_PREFIX) with valid shared import + late id=6 header inside prefix.
  const importSec = importVector(importEntry('env', 'memory', memDesc(7, 1, 8)));
  const big = new Uint8Array(WIDTH_PREFIX + 2048);
  big.set(WASM_HEADER, 0);
  const padLen = WIDTH_PREFIX - WASM_HEADER.length - importSec.length - 3 - 4;
  const lenBytes = encodeULEB128(padLen);
  big[8] = 0;
  big[9] = lenBytes[0];
  big[10] = lenBytes[1];
  big[11] = lenBytes[2];
  big.set(importSec, WIDTH_PREFIX - 3 - importSec.length);
  const tailLen = encodeULEB128(2048);
  big[WIDTH_PREFIX - 3] = 6;
  big[WIDTH_PREFIX - 2] = tailLen[0];
  big[WIDTH_PREFIX - 1] = tailLen[1];
  writeFileSync(wasmPath, big);
  next = await queryRoute(route);
  assert.equal(next.memory64, true, 'prefix-bounded >128KiB shared module must be detected');

  // 11. Unreadable file (EACCES) -> fails closed, then recovers on chmod 0644.
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    chmodSync(wasmPath, 0o000);
    next = await queryRoute(route);
    assert.equal('memory64' in next, false, 'EACCES file must fail closed');
    chmodSync(wasmPath, 0o644);
    next = await queryRoute(route);
    assert.equal(next.memory64, true, 'restored readable file must re-evaluate');
  }

  // 12. Symlink at gateway startup time -> scanApp excludes it, never promotes.
  const symDir = mkdtempSync(join(tmpdir(), 'native-width-sym-'));
  t.after(() => rmSync(symDir, { recursive: true, force: true }));
  writeFileSync(join(symDir, 'SwgClient.mjs'), '');
  symlinkSync(extShared, join(symDir, 'SwgClient.wasm'));
  const symRoute = createNativeApp({ appDir: symDir, game: { status: async () => ({ ready: true, edition: 'historical', folder: symDir }) } });
  assert.equal('memory64' in await queryRoute(symRoute), false, 'symlink at startup must fail closed');

  const fdsAfter = countOpenFds();
  if (fdsBefore !== null && fdsAfter !== null) {
    assert.ok(fdsAfter <= fdsBefore, `leaked file descriptors: before=${fdsBefore}, after=${fdsAfter}`);
  }
});

test('sameLaunch treats only strict boolean true as memory64', () => {
  const base = {
    ready: true,
    bootId: 'f'.repeat(32),
    edition: 'historical',
    profileNamespace: 'swg-v1-source-0123456789ab',
    entry: 'SwgClient.mjs',
    present: 'canvas',
    udp: 'ws://127.0.0.1:41121/udp',
    archives: true,
    args: ['--'],
    cfgs: ['custom.cfg'],
  };
  const values = [true, false, undefined, null, 'true', 1, 0, {}, []];
  for (const a of values) {
    for (const b of values) {
      const lhs = a === undefined ? { ...base } : { ...base, memory64: a };
      const rhs = b === undefined ? { ...base } : { ...base, memory64: b };
      assert.equal(sameLaunch(lhs, rhs), (a === true) === (b === true));
    }
  }
});

test(
  'BUG F5-281-1: memory limits flags [0x87, 0x00] rejected by WebAssembly.validate must not be accepted',
  () => {
    const overlongFlags = buildWasm(importVector(importEntry('env', 'memory', memDesc([0x87, 0x00], 1, 8))));
    assert.equal(WebAssembly.validate(overlongFlags), false);
    assert.equal(importsSharedMemory64(overlongFlags), false);
  },
);

test(
  'BUG F5-281-2: zero-length custom section [0, 0] and trailing zero padding must not be accepted',
  () => {
    const trailingZeroSec = buildWasm(importVector(importEntry('env', 'memory', memDesc(7, 1, 8))), [0, 0]);
    const leadingZeroSec = buildWasm([0, 0], importVector(importEntry('env', 'memory', memDesc(7, 1, 8))));
    const trailingZeroPad = Uint8Array.from([...VALID_SHARED, ...new Uint8Array(64)]);
    for (const sample of [trailingZeroSec, leadingZeroSec, trailingZeroPad]) {
      assert.equal(WebAssembly.validate(sample), false);
      assert.equal(importsSharedMemory64(sample), false);
    }
  },
);
