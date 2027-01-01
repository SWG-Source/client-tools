import assert from 'node:assert/strict';
import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { importsSharedMemory64 } from '../lib/native-width.js';
import { archiveKey, readTree } from '../lib/visual-mounts.js';

function withTempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fdCount() {
  return existsSync('/proc/self/fd') ? readdirSync('/proc/self/fd').length : null;
}

function iffChunk(tag, payload) {
  const head = Buffer.alloc(8);
  head.write(tag, 0, 4, 'latin1');
  head.writeUInt32BE(payload.length, 4);
  return Buffer.concat([head, payload]);
}

// --- Wasm helpers ---
const WASM_HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
function uleb(value) {
  let v = BigInt(value);
  const out = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return out;
}
const sec = (id, body) => [id, ...uleb(body.length), ...body];
const encName = (s) => {
  const b = Buffer.from(s, 'utf8');
  return [...uleb(b.length), ...b];
};
const rawName = (bytes) => [...uleb(bytes.length), ...bytes];
const imp = (mod, field, desc) => [
  ...(Array.isArray(mod) ? mod : encName(mod)),
  ...(Array.isArray(field) ? field : encName(field)),
  ...desc,
];
const impSec = (...entries) => sec(2, [...uleb(entries.length), ...entries.flat()]);
const mem64 = (min, max) => [0x02, 0x07, ...uleb(min), ...uleb(max)];
const wasm = (...sections) => Uint8Array.from([...WASM_HEADER, ...sections.flat()]);

// ---------------------------------------------------------------------------
// 5. lib/visual-mounts.js: archiveKey, readTree bounds, FIFO openSync, sku guard
// ---------------------------------------------------------------------------
test('visual-mounts archiveKey rejects traversal, control chars, colons, backslashes, leading slash, and non-strings', () => {
  for (const bad of [
    null,
    undefined,
    123,
    '',
    '/etc/passwd.dds',
    'C:/Windows/a.dds',
    'texture/a\nb.dds',
    'texture/a\0b.dds',
    'texture/a\\b.dds',
    'texture/../secret.dds',
    'texture/foo..dds',
  ]) {
    assert.equal(archiveKey(bad), false, `expected false for ${JSON.stringify(bad)}`);
  }
  assert.equal(archiveKey('texture/echo_base_signs..dds'), true);
  assert.equal(archiveKey('texture/frn_all_painting_256x256_temple_blue_leaf..dds'), true);
  assert.equal(archiveKey('texture/normal.dds'), true);
});

test('visual-mounts readTree rejects bad size and uncompressed tableSize/nameSize mismatch before allocation', t => {
  const root = withTempDir(t, 'f5-470-tre-');
  const file = join(root, 'bad.tre');
  const hdr = Buffer.alloc(36);
  hdr.write('EERT5000', 0, 8, 'latin1');
  hdr.writeUInt32LE(1, 8);               // count = 1 (expects 24 bytes)
  hdr.writeUInt32LE(36, 12);             // start = 36
  hdr.writeUInt32LE(0, 16);              // tableMethod = 0 (uncompressed)
  hdr.writeUInt32LE(1024 * 1024, 20);    // bogus 1 MiB tableSize != 24
  hdr.writeUInt32LE(0, 24);              // nameMethod = 0 (uncompressed)
  hdr.writeUInt32LE(4, 28);              // nameSize = 4
  hdr.writeUInt32LE(4, 32);              // expanded = 4
  writeFileSync(file, hdr);              // only 36 bytes on disk

  const before = fdCount();
  const fd = openSync(file, 'r');
  try {
    // Previously tried exact(fd, 36, 1 MiB) and threw 'Truncated archive' instead of 'Tree header'.
    assert.throws(() => readTree(fd, 'bad.tre', 36 + 1024 * 1024 + 4, 1, 1024), /Tree header/);
    assert.throws(() => readTree(fd, 'bad.tre', NaN, 1, 1024), /Tree header/);
    assert.throws(() => readTree(fd, 'bad.tre', 35, 1, 1024), /Tree header/);
  } finally {
    closeSync(fd);
  }
  const after = fdCount();
  if (before !== null && after !== null) assert.equal(after, before, 'leaked FD in readTree');

  // Verify nameMethod=0 mismatch also rejects before exact() allocation.
  const hdr2 = Buffer.from(hdr);
  hdr2.writeUInt32LE(24, 20);            // valid tableSize
  hdr2.writeUInt32LE(8, 28);             // nameSize = 8 != expanded (4)
  const file2 = join(root, 'bad2.tre');
  writeFileSync(file2, Buffer.concat([hdr2, Buffer.alloc(24)]));
  const fd2 = openSync(file2, 'r');
  try {
    assert.throws(() => readTree(fd2, 'bad2.tre', 36 + 24 + 8, 1, 1024), /Tree header/);
  } finally {
    closeSync(fd2);
  }
});

// ---------------------------------------------------------------------------
// 7. lib/native-width.js: strict RFC 3629 UTF-8 validation on custom & import names
// ---------------------------------------------------------------------------
test('native-width rejects invalid UTF-8 in custom section and import names while preserving valid UTF-8 and offset views', () => {
  const validImports = impSec(imp('env', 'memory', mem64(1, 8)));

  const invalidCases = [
    ['invalid byte 0xff in custom name', wasm(sec(0, rawName([0xff])), validImports)],
    ['overlong 2-byte UTF-8 in custom name', wasm(sec(0, rawName([0xc0, 0xaf])), validImports)],
    ['lone surrogate UTF-8 in custom name', wasm(sec(0, rawName([0xed, 0xa0, 0x80])), validImports)],
    ['codepoint > U+10FFFF in custom name', wasm(sec(0, rawName([0xf4, 0x90, 0x80, 0x80])), validImports)],
    ['truncated 3-byte UTF-8 in custom name', wasm(sec(0, rawName([0xe2, 0x82])), validImports)],
    ['invalid UTF-8 in non-matching func import mod', wasm(impSec(imp(rawName([0xff]), 'f', [0, 0]), imp('env', 'memory', mem64(1, 8))))],
    ['invalid UTF-8 in non-matching func import field', wasm(impSec(imp('a', rawName([0x80]), [0, 0]), imp('env', 'memory', mem64(1, 8))))],
    ['invalid UTF-8 matching env length', wasm(impSec(imp(rawName([0xff, 0xff, 0xff]), 'x', [0, 0]), imp('env', 'memory', mem64(1, 8))))],
    ['invalid UTF-8 after env.memory import', wasm(impSec(imp('env', 'memory', mem64(1, 8)), imp(rawName([0xc0, 0x80]), 'y', [0, 0])))],
  ];
  for (const [label, bin] of invalidCases) {
    assert.equal(WebAssembly.validate(bin), false, `expected V8 to reject ${label}`);
    assert.equal(importsSharedMemory64(bin), false, `expected importsSharedMemory64 to reject ${label}`);
  }

  // Valid multi-byte UTF-8 (2-, 3-, and 4-byte code points) in custom & import names.
  const validUtf8 = wasm(
    sec(1, [1, 0x60, 0, 0]),
    sec(0, encName('é€😀')),
    impSec(imp('héllo', 'ω😀', [0, 0]), imp('env', 'memory', mem64(1, 8)))
  );
  assert.equal(WebAssembly.validate(validUtf8), true);
  assert.equal(importsSharedMemory64(validUtf8), true);

  // Offset Uint8Array view with poisoned backing buffer and SharedArrayBuffer backing.
  const backing = new Uint8Array(validUtf8.length + 32).fill(0xff);
  backing.set(validUtf8, 19);
  assert.equal(importsSharedMemory64(backing.subarray(19, 19 + validUtf8.length)), true);

  const sab = new SharedArrayBuffer(validUtf8.length + 16);
  const sabView = new Uint8Array(sab, 7, validUtf8.length);
  sabView.set(validUtf8);
  assert.equal(importsSharedMemory64(sabView), true);
});

