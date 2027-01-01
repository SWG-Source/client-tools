import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { historicalFiles } from '../lib/native-historical.js';
import * as stockMod from '../public/native/stock.mjs';
import { filterStockConfig, mapStockRestore, stockLines } from '../public/native/stock.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const toLatin1Bytes = (s) => Uint8Array.from(s, (ch) => ch.charCodeAt(0) & 0xff);
const fromLatin1Bytes = (b) => {
  let out = '';
  for (let i = 0; i < b.length; i++) out += String.fromCharCode(b[i]);
  return out;
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Reference regexes from prior implementation (only tested on short inputs).
const refLeadingFilter = /^(?:[^\S\r\n]|\xef\xbb\xbf|[\u200b-\u200d\u2060\x85]|\xe2\x80[\x8b-\x8d]|\xe2\x81\xa0|\xc2[\x85\xa0])+/;
const refTrailingFilter = /(?:[^\S\r\n]|\xef\xbb\xbf|[\u200b-\u200d\u2060\x85]|\xe2\x80[\x8b-\x8d]|\xe2\x81\xa0|\xc2[\x85\xa0])+$/;
const refStripEdges = (s) => s.replace(refLeadingFilter, '').replace(refTrailingFilter, '');

const RAW_AND_UNICODE_INVISIBLES = [
  ' ',
  '\t',
  '\v',
  '\f',
  '\x85',
  '\xa0',
  '\xef\xbb\xbf',
  '\xe2\x80\x8b',
  '\xe2\x80\x8c',
  '\xe2\x80\x8d',
  '\xe2\x81\xa0',
  '\xc2\x85',
  '\xc2\xa0',
  '\u1680',
  '\u2000',
  '\u2005',
  '\u200a',
  '\u200b',
  '\u200c',
  '\u200d',
  '\u2028',
  '\u2029',
  '\u202f',
  '\u205f',
  '\u2060',
  '\u3000',
  '\ufeff',
];

const PARTIAL_OR_BOUNDARY = [
  '',
  'a',
  '[NextGen]',
  '\xc2',
  '\xc2\x20',
  '\xc2\x84',
  '\xc2\xa1',
  '\xe2',
  '\xe2\x80',
  '\xe2\x80\x8a',
  '\xe2\x80\x8e',
  '\xe2\x81',
  '\xe2\x81\x85',
  '\xe2\x81\xa1',
  '\xef',
  '\xef\xbb',
  '\xef\xbb\x20',
  '\xef\xbb\xbe',
  '\x0d',
  '\x0a',
];

test('F5-652: stock.mjs replaces trailingFilterInvisible with linear backward scanner and keeps API/regex invariants', () => {
  assert.deepEqual(Object.keys(stockMod).sort(), ['filterStockConfig', 'mapStockRestore', 'stockLines']);
  assert.equal(stockLines.length, 1);
  assert.equal(filterStockConfig.length, 3);
  assert.equal(mapStockRestore.length, 2);

  const src = readFileSync(join(ROOT, 'public', 'native', 'stock.mjs'), 'utf8');
  assert.doesNotMatch(src, /\/(?:\\.|[^/\\\r\n])+\/[a-z]*[gy][a-z]*/, 'stock.mjs must not use stateful /g or /y regexes');
  assert.doesNotMatch(src, /\btrailingFilterInvisible\b/, 'legacy quadratic trailingFilterInvisible regex must be removed');
  assert.match(src, /function stripFilterTrailing\s*\(/, 'expected linear backward scanner stripFilterTrailing()');
  assert.match(src, /function trimBomEdge\s*\(/, 'trimBomEdge() must remain intact');

  // Verify the scanner strips edges cleanly on the exact F5-641 repro without quadratic backtracking.
  const f641Repro = '// ' + '\xe2\x80\x8b'.repeat(20_000) + '\xc2\xa0'.repeat(10_000) + '[ClientGame]';
  const cases = [
    [f641Repro, ''],
    ['// ' + '\xe2\x81\xa0'.repeat(20_000) + '\xc2\x85'.repeat(10_000) + '[ClientGame]', ''],
    ['// ' + '\xef\xbb\xbf'.repeat(30_000) + '[ClientGame]', ''],
    ['// ' + '\ufeff'.repeat(30_000) + '[ClientGame]', ''],
    ['// ' + '\xe2\x80\x8c'.repeat(15_000) + '\xe2\x80\x8d'.repeat(15_000) + 'note', ''],
    ['// ' + '\u3000'.repeat(15_000) + '\u200b'.repeat(15_000) + 'note', '// ' + '\u3000'.repeat(15_000) + '\u200b'.repeat(15_000) + 'note\n'],
    ['x' + '\xe2\x80\x8b'.repeat(20_000) + '\xc2\xa0'.repeat(10_000), 'x\n'],
    ['x' + '\xe2\x81\xa0'.repeat(30_000), 'x\n'],
  ];

  const t0 = performance.now();
  for (const [line, expected] of cases) {
    assert.equal(filterStockConfig('user.cfg', `${line}\n`), expected);
  }
  const pathAdv = 'dir/' + '\xe2\x80\x8b'.repeat(20_000) + '\xc2\xa0'.repeat(10_000) + 'client.cfg';
  assert.equal(mapStockRestore(pathAdv, toLatin1Bytes('[NextGen]\nwaterMirror=1\n')).length, 24);
  const trailingPathAdv = 'client.cfg' + '\xe2\x80\x8b'.repeat(20_000) + '\xc2\xa0'.repeat(10_000);
  assert.equal(mapStockRestore(trailingPathAdv, toLatin1Bytes('[NextGen]\nwaterMirror=1\n')).length, 0);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 500, `linear trailing scanner took ${elapsedMs.toFixed(1)} ms`);
});

test('F5-652: stripFilterTrailing matches reference regex across all invisible/partial/Unicode edge cases and fuzz', () => {
  // Single-line equivalence via filterStockConfig on safe lines (comparing against refStripEdges).
  // Account for filterStockConfig's leading BOM strip on `body` (line 111 of stock.mjs).
  const checkLine = (raw, label) => {
    const body = raw.replace(/^(?:\ufeff|\xef\xbb\xbf)+/, '');
    const expectedLine = refStripEdges(body);
    const expected = expectedLine !== body.trim()
      ? (expectedLine ? `${expectedLine}\n` : '')
      : raw;
    const actual = filterStockConfig('user.cfg', raw);
    assert.equal(actual, expected, `${label}: raw=${JSON.stringify(raw)}`);
  };

  for (const inv of RAW_AND_UNICODE_INVISIBLES) {
    checkLine(`keep=1${inv}`, 'single-trailing');
    checkLine(`${inv}keep=1${inv}`, 'both-edges');
    checkLine(`${inv}${inv}`, 'all-invisible');
    checkLine(`keep=1${inv}a`, 'trailing-non-match');
    checkLine(`keep=1${inv}${inv}\xc2`, 'dangling-c2');
    checkLine(`keep=1${inv}${inv}\xe2\x80`, 'dangling-e280');
    checkLine(`keep=1${inv}${inv}\xe2\x81`, 'dangling-e281');
    checkLine(`keep=1${inv}${inv}\xef\xbb`, 'dangling-efbb');
  }

  for (const tok of PARTIAL_OR_BOUNDARY) {
    if (tok === '[NextGen]' || tok.includes('\r') || tok.includes('\n')) continue;
    checkLine(`keep=1${tok}`, 'partial-suffix');
    checkLine(`keep=1${tok}\xc2\xa0`, 'partial-then-nbsp');
    checkLine(`keep=1${tok}\xe2\x81\xa0`, 'partial-then-wj');
    checkLine(`keep=1${tok}\xef\xbb\xbf`, 'partial-then-bom');
  }

  // Exact byte-identity preservation on unchanged Latin-1 input.
  const safe = '[ClientGame]\r\npath="relative/sample.dds"\r\nkeep=1\n';
  const safeBytes = toLatin1Bytes(safe);
  assert.equal(filterStockConfig('user.cfg', safe), safe);
  assert.equal(mapStockRestore('user.cfg', safeBytes), safeBytes);

  // Header trimming equivalence for raw UTF-8 WJ/NBSP/ZWSP/BOM and dangling partial bytes.
  const pins = [{ role: 'stock', name: 'sku0_client.toc', priority: 0 }];
  for (const seq of ['\xef\xbb\xbf', '\xe2\x80\x8b', '\xe2\x80\x8c', '\xe2\x80\x8d', '\xe2\x81\xa0', '\xc2\x85', '\xc2\xa0', '\x85']) {
    const body = `${seq}[NextGen]${seq}\nwaterMirror=1${seq}\n[ClientGame]${seq}\nkeep=1${seq}\n`;
    const filtered = filterStockConfig('options.cfg', body);
    const restored = fromLatin1Bytes(mapStockRestore('options.cfg', toLatin1Bytes(body)));
    const hist = historicalFiles(new Map([['options.cfg', Buffer.from(body, 'latin1')]]), pins);
    assert.equal(filtered, '[ClientGame]\nkeep=1\n', JSON.stringify(seq));
    assert.equal(restored, filtered);
    assert.equal(hist.get('options.cfg').toString('latin1'), filtered);
  }

  // Slash-prefixed header comments after invisible edge bytes remain blocked.
  const slashBody = '\xe2\x80\x8b// \xe2\x81\xa0[NextGen]\xc2\xa0\nwaterMirror=1\n[ClientGame]\nkeep=1\n';
  assert.equal(filterStockConfig('user.cfg', slashBody), '[ClientGame]\nkeep=1\n');

  // Deterministic 500-case fuzz comparing filterStockConfig and mapStockRestore on Latin-1 strings.
  const latin1Tokens = [
    '', ' ', '\t', '\v', '\f', '\x85', '\xa0',
    '\xef\xbb\xbf', '\xe2\x80\x8b', '\xe2\x80\x8c', '\xe2\x80\x8d',
    '\xe2\x81\xa0', '\xc2\x85', '\xc2\xa0',
    '\xc2', '\xe2', '\xe2\x80', '\xe2\x81', '\xe2\x81\x85', '\xef', '\xef\xbb',
    'a', 'z',
  ];
  const rng = mulberry32(0x6520001);
  for (let i = 0; i < 500; i++) {
    const count = 1 + Math.floor(rng() * 6);
    let prefix = '';
    let suffix = '';
    for (let k = 0; k < count; k++) {
      prefix += latin1Tokens[Math.floor(rng() * latin1Tokens.length)];
      suffix += latin1Tokens[Math.floor(rng() * latin1Tokens.length)];
    }
    const core = rng() < 0.25 ? '' : 'keep=1';
    const raw = `${prefix}${core}${suffix}`;
    const body = raw.replace(/^(?:\ufeff|\xef\xbb\xbf)+/, '');
    const expectedLine = refStripEdges(body);
    const expected = expectedLine !== body.trim()
      ? (expectedLine ? `${expectedLine}\n` : '')
      : raw;
    const filtered = filterStockConfig('user.cfg', raw);
    const restored = fromLatin1Bytes(mapStockRestore('user.cfg', toLatin1Bytes(raw)));
    assert.equal(filtered, expected, `fuzz #${i} filter mismatch: ${JSON.stringify(raw)}`);
    assert.equal(restored, filtered, `fuzz #${i} restore mismatch: ${JSON.stringify(raw)}`);
  }

  // stockLines remains fail-closed on raw UTF-8 ZWSP (preserves F5-612/F5-641 contract).
  assert.deepEqual(stockLines('\xe2\x80\x8b[ClientGraphics]\nscreenWidth=1920\n'), [
    '\xe2\x80\x8b[ClientGraphics]',
    'screenWidth=1920',
  ]);
});
