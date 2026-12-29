import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const HARNESS_BOOT_FILES = [
  'native/app/harness/boot.mjs',
  'native/app/harness-x64/boot.mjs',
];

// Direct signed 32-bit right-shift (>> 1, >> 2, >> 3, or >>= 1/2/3) on a Module._swg_*() call.
// Unsigned right-shift (>>>) and non-pointer shifts are excluded.
const DIRECT_PTR_SHIFT_RE =
  /\bModule\._swg_[A-Za-z0-9_]*\s*\((?:[^()]|\([^()]*\))*\)\s*\)?\s*(?<!>)>>=?(?!>)\s*[123]\b/g;

// Local variable assigned directly from a Module._swg_*() call (optionally Number()-wrapped or ?: 0).
const PTR_ALIAS_DECL_RE =
  /\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:[A-Za-z_$][A-Za-z0-9_$.]*\s*\?\s*)?(?:Number\s*\(\s*)?Module\._swg_[A-Za-z0-9_]*\s*\((?:[^()]|\([^()]*\))*\)\s*\)?(?:\s*:\s*0n?)?\s*[;,]/g;

function stripCommentsAndStrings(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      out += '  ';
      i += 2;
      while (i < src.length && src[i] !== '\n') { out += ' '; i++; }
    } else if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (i < src.length) { out += '  '; i += 2; }
    } else if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch;
      out += quote;
      i++;
      while (i < src.length && src[i] !== quote) {
        if (src[i] === '\\' && i + 1 < src.length) {
          out += src[i + 1] === '\n' ? ' \n' : '  ';
          i += 2;
        } else {
          out += src[i] === '\n' ? '\n' : ' ';
          i++;
        }
      }
      if (i < src.length) { out += quote; i++; }
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function lineNumberAt(src, index) {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (src[i] === '\n') line++;
  }
  return line;
}

function findSignedPtrShifts(src) {
  const cleaned = stripCommentsAndStrings(src);
  const hits = [];

  for (const m of cleaned.matchAll(DIRECT_PTR_SHIFT_RE)) {
    hits.push({ line: lineNumberAt(cleaned, m.index), snippet: m[0].trim() });
  }

  for (const decl of cleaned.matchAll(PTR_ALIAS_DECL_RE)) {
    const name = decl[1];
    const after = cleaned.slice(decl.index + decl[0].length);
    const aliasShiftRe = new RegExp(`\\b${name}\\s*(?<!>)>>=?(?!>)\\s*[123]\\b`, 'g');
    for (const m of after.matchAll(aliasShiftRe)) {
      hits.push({
        line: lineNumberAt(cleaned, decl.index + decl[0].length + m.index),
        snippet: m[0].trim(),
      });
    }
  }

  return hits;
}

function readHarnessFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function extractDiagInitializer(src, relPath) {
  const cleaned = stripCommentsAndStrings(src);
  const m = cleaned.match(/^\s*const\s+diag\s*=\s*(.+?);$/m);
  assert.ok(m, `${relPath}: missing 'const diag = ...;' initializer`);
  return new Function('Module', `return (${m[1]});`);
}

test('harness boot.mjs files contain no signed 32-bit right-shifts on Module._swg_*() pointers', () => {
  for (const relPath of HARNESS_BOOT_FILES) {
    const src = readHarnessFile(relPath);
    const hits = findSignedPtrShifts(src);
    assert.deepEqual(
      hits,
      [],
      `${relPath}: found signed 32-bit pointer right-shift(s) on Module._swg_*(): ${JSON.stringify(hits)}`,
    );
  }
});

test('harness boot.mjs diag index stays exact across wasm64 Number, BigInt, and >= 2 GiB / 4 GiB pointers', () => {
  const cases = [
    ['missing export', {}, 0],
    ['null (0)', { _swg_win32_pump_diag: () => 0 }, 0],
    ['null (0n)', { _swg_win32_pump_diag: () => 0n }, 0],
    ['< 2 GiB (0x10000000)', { _swg_win32_pump_diag: () => 0x10000000 }, 0x4000000],
    ['< 2 GiB (0x10000000n)', { _swg_win32_pump_diag: () => 0x10000000n }, 0x4000000],
    ['>= 2 GiB (0x90000000)', { _swg_win32_pump_diag: () => 0x90000000 }, 0x24000000],
    ['>= 2 GiB (0x90000000n)', { _swg_win32_pump_diag: () => 0x90000000n }, 0x24000000],
    ['>= 4 GiB (0x100000004)', { _swg_win32_pump_diag: () => 0x100000004 }, 0x40000001],
    ['>= 4 GiB (0x100000004n)', { _swg_win32_pump_diag: () => 0x100000004n }, 0x40000001],
    ['unaligned >= 4 GiB (0x100000006)', { _swg_win32_pump_diag: () => 0x100000006 }, 0x40000001],
  ];

  for (const relPath of HARNESS_BOOT_FILES) {
    const evalDiag = extractDiagInitializer(readHarnessFile(relPath), relPath);
    for (const [label, mod, expected] of cases) {
      assert.equal(evalDiag(mod), expected, `${relPath} [${label}]`);
    }
  }
});
