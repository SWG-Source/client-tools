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

// Reference regexes from 3468c3a2 (only ever executed on short strings).
const refLeadingInvisible = /^(?:[^\S\r\n]|\xef\xbb\xbf|[\u200b-\u200d\u2060\x85])+/;
const refTrailingInvisible = /(?:[^\S\r\n]|\xef\xbb\xbf|[\u200b-\u200d\u2060\x85])+$/;
const refStripInvisibleEdges = (s) => s.replace(refLeadingInvisible, '').replace(refTrailingInvisible, '');

const refLeadingFilter = /^(?:[^\S\r\n]|\xef\xbb\xbf|[\u200b-\u200d\u2060\x85]|\xe2\x80[\x8b-\x8d]|\xe2\x81\xa0|\xc2[\x85\xa0])+/;
const refSuspectTrailing = /(?:[^\S\r\n]|\xef\xbb\xbf|[\u200b-\u200d\u2060\x85]|\xe2\x80[\x8b-\x8d]|\xe2\x81\xa0|\xc2[\x85\xa0]|["'.])+$/;
const refStripFilterEdges = (s) => s.replace(refLeadingFilter, '').replace(/(?:[^\S\r\n]|\xef\xbb\xbf|[\u200b-\u200d\u2060\x85]|\xe2\x80[\x8b-\x8d]|\xe2\x81\xa0|\xc2[\x85\xa0])+$/, '');

const INVISIBLES = [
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

const PARTIALS = [
  '',
  'a',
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
];

const KEY_PUNCT = ['"', "'", '.'];

test('F5-653: stock.mjs eliminates remaining quadratic trailing regexes and keeps API/regex invariants', () => {
  assert.deepEqual(Object.keys(stockMod).sort(), ['filterStockConfig', 'mapStockRestore', 'stockLines']);
  assert.equal(stockLines.length, 1);
  assert.equal(filterStockConfig.length, 3);
  assert.equal(mapStockRestore.length, 2);

  const src = readFileSync(join(ROOT, 'public', 'native', 'stock.mjs'), 'utf8');
  assert.doesNotMatch(src, /\/(?:\\.|[^/\\\r\n])+\/[a-z]*[gy][a-z]*/, 'stock.mjs must not use stateful /g or /y regexes');
  assert.doesNotMatch(src, /\btrailingInvisible\b/, 'legacy quadratic trailingInvisible regex must be removed');
  assert.doesNotMatch(src, /\btrailingFilterInvisible\b/, 'legacy quadratic trailingFilterInvisible regex must be removed');
  assert.doesNotMatch(src, /\(\?:[^\n]*\\xef\\xbb\\xbf[^\n]*\)\+\$/, 'no unanchored invisible trailing +$ regex may remain');
  assert.match(src, /function stripFilterTrailing\s*\(/, 'expected linear backward scanner stripFilterTrailing()');

  // Warm up once before per-case timing assertions.
  stockLines('x' + '\ufeff'.repeat(64) + 'a');
  filterStockConfig('user.cfg', 'x' + '\xe2\x80\x8b'.repeat(64) + 'a=1');

  const adversarialStockLines = [
    ['ufeff 30k', 'x' + '\ufeff'.repeat(30_000) + 'a'],
    ['efbbbf 30k', 'x' + '\xef\xbb\xbf'.repeat(30_000) + 'a'],
    ['u200b+u2060 30k', 'x' + '\u200b'.repeat(15_000) + '\u2060'.repeat(15_000) + 'a'],
    ['trailing ufeff 30k', 'x' + '\ufeff'.repeat(30_000)],
  ];
  for (const [label, input] of adversarialStockLines) {
    const t0 = performance.now();
    const out = stockLines(input);
    const dt = performance.now() - t0;
    assert.deepEqual(out, [label === 'trailing ufeff 30k' ? 'x' : input], label);
    assert.ok(dt < 50, `stockLines(${label}) took ${dt.toFixed(2)} ms`);
  }

  const adversarialSuspectKey = [
    ['zwsp+nbsp 30k + a=', 'x' + '\xe2\x80\x8b'.repeat(20_000) + '\xc2\xa0'.repeat(10_000) + 'a=1'],
    ['wj+nel 30k + a=', 'x' + '\xe2\x81\xa0'.repeat(20_000) + '\xc2\x85'.repeat(10_000) + 'a=1'],
    ['ufeff 30k + a=', 'x' + '\ufeff'.repeat(30_000) + 'a=1'],
    ['efbbbf 30k + a=', 'x' + '\xef\xbb\xbf'.repeat(30_000) + 'a=1'],
    ['dots 30k + a=', 'x' + '.'.repeat(30_000) + 'a=1'],
    ['// zwsp+nbsp 30k', '// ' + '\xe2\x80\x8b'.repeat(20_000) + '\xc2\xa0'.repeat(10_000) + '[ClientGame]\n'],
    ['suspect trailing zwsp+nbsp', 'searchTree_00_9' + '\xe2\x80\x8b'.repeat(20_000) + '\xc2\xa0'.repeat(10_000) + '."\'=bad.tre\n'],
  ];
  for (const [label, input] of adversarialSuspectKey) {
    const t0 = performance.now();
    const out = filterStockConfig('user.cfg', input);
    const dt = performance.now() - t0;
    if (label === '// zwsp+nbsp 30k' || label === 'suspect trailing zwsp+nbsp') {
      assert.equal(out, '', label);
    }
    assert.ok(dt < 50, `filterStockConfig(${label}) took ${dt.toFixed(2)} ms`);
  }
});

test('F5-653: stripFilterTrailing(s, false) and suspectKey trailing match reference regexes across edge cases and fuzz', () => {
  // Exact stockLines equivalence against refStripInvisibleEdges across all invisibles and partials.
  const checkStockLine = (raw, label) => {
    const stripped = raw.replace(refLeadingInvisible, '');
    const expectedLine = refStripInvisibleEdges(stripped);
    const expected = expectedLine && !/^(?:;|#|\/\/)/.test(expectedLine) ? [expectedLine] : [];
    assert.deepEqual(stockLines(raw), expected, `${label}: raw=${JSON.stringify(raw)}`);
  };

  for (const inv of INVISIBLES) {
    checkStockLine(`a=1${inv}`, 'inv-trailing');
    checkStockLine(`${inv}a=1${inv}`, 'inv-both');
    checkStockLine(`${inv}${inv}`, 'inv-only');
    checkStockLine(`a=1${inv}z`, 'inv-interior');
    checkStockLine(`a=1${inv}\xc2`, 'inv-dangling-c2');
    checkStockLine(`a=1${inv}\xe2\x80`, 'inv-dangling-e280');
    checkStockLine(`a=1${inv}\xe2\x81`, 'inv-dangling-e281');
    checkStockLine(`a=1${inv}\xef\xbb`, 'inv-dangling-efbb');
  }
  for (const part of PARTIALS) {
    checkStockLine(`a=1${part}`, 'partial');
    checkStockLine(`a=1${part}\xc2\xa0`, 'partial-then-c2a0');
    checkStockLine(`a=1${part}\xe2\x81\xa0`, 'partial-then-e281a0');
    checkStockLine(`a=1${part}\xef\xbb\xbf`, 'partial-then-efbbbf');
  }

  // Raw UTF-8 ZWSP/WJ/NBSP/NEL in stockLines stay fail-closed (no multi-byte stripping).
  assert.deepEqual(stockLines('\xe2\x80\x8b[ClientGraphics]\nscreenWidth=1920\n'), [
    '\xe2\x80\x8b[ClientGraphics]',
    'screenWidth=1920',
  ]);
  assert.deepEqual(stockLines('a\xc2\xa0\n'), ['a\xc2']);
  assert.deepEqual(stockLines('a\xc2\x85\n'), ['a\xc2']);
  assert.deepEqual(stockLines('a\xe2\x81\xa0\n'), ['a\xe2\x81']);
  assert.deepEqual(stockLines('a\xe2\x80\x8b\n'), ['a\xe2\x80\x8b']);

  // suspectKey trailing punct + raw/Unicode invisibles must still block forbidden keys across all layers.
  const pins = [{ role: 'stock', name: 'sku0_client.toc', priority: 0 }];
  for (const seq of ['\xef\xbb\xbf', '\xe2\x80\x8b', '\xe2\x80\x8c', '\xe2\x80\x8d', '\xe2\x81\xa0', '\xc2\x85', '\xc2\xa0', '\x85', '\xa0', ' ', '\t']) {
    for (const p of KEY_PUNCT) {
      const line = `${seq}${p}searchTree_00_9${seq}${p}${seq}=bad.tre\n[ClientGame]\nkeep=1\n`;
      const filtered = filterStockConfig('user.cfg', line);
      assert.equal(filtered, '[ClientGame]\nkeep=1\n', JSON.stringify({ seq, p }));
      const restored = fromLatin1Bytes(mapStockRestore('user.cfg', toLatin1Bytes(line)));
      assert.equal(restored, filtered, `restore ${JSON.stringify({ seq, p })}`);
      const hist = historicalFiles(new Map([['user.cfg', Buffer.from(line, 'latin1')]]), pins);
      assert.equal(hist.get('user.cfg').toString('latin1'), filtered, `hist ${JSON.stringify({ seq, p })}`);
    }
  }

  // Deterministic 400-case fuzz verifying stockLines and suspectKey overridden predicate exact match.
  const tokens = [
    '', ' ', '\t', '\v', '\f', '\x85', '\xa0',
    '\xef\xbb\xbf', '\xe2\x80\x8b', '\xe2\x80\x8c', '\xe2\x80\x8d',
    '\xe2\x81\xa0', '\xc2\x85', '\xc2\xa0',
    '\xc2', '\xe2', '\xe2\x80', '\xe2\x81', '\xef', '\xef\xbb',
    '\u200b', '\u2060', '\u3000', '\ufeff',
    '"', "'", '.', 'a',
  ];
  const rng = mulberry32(0x6530001);
  for (let i = 0; i < 400; i++) {
    const n = 1 + Math.floor(rng() * 5);
    let pre = '';
    let suf = '';
    for (let k = 0; k < n; k++) {
      pre += tokens[Math.floor(rng() * tokens.length)];
      suf += tokens[Math.floor(rng() * tokens.length)];
    }

    // 1) stockLines equivalence
    const rawLine = `${pre}k${suf}`;
    const expectedStock = refStripInvisibleEdges(rawLine.replace(refLeadingInvisible, ''));
    assert.deepEqual(
      stockLines(rawLine),
      expectedStock && !/^(?:;|#|\/\/)/.test(expectedStock) ? [expectedStock] : [],
      `stockLines fuzz #${i}: ${JSON.stringify(rawLine)}`,
    );

    // 2) suspectKey matchKey equivalence observed through overridden(section, matchKey)
    const keyInput = `${pre}foo${suf}=1\n`;
    const cleanLine = refStripFilterEdges(keyInput.replace(/\n$/, ''));
    let expectedMatchKey;
    if (cleanLine && !/^(?:[;#]|\/\/|\.|\[)/.test(cleanLine)) {
      const k = /^([a-z0-9_]+)\s*=/i.exec(cleanLine)?.[1];
      if (k) {
        expectedMatchKey = k;
      } else {
        const s = /^([^=]+)=/.exec(cleanLine)?.[1]
          ?.replace(refLeadingFilter, '')
          .replace(/^["']+/, '')
          .replace(refSuspectTrailing, '');
        const norm = s ? s.replace(/(\xef\xbb\xbf|\xe2\x80[\x8b-\x8d]|\xe2\x81\xa0|\xc2[\x85\xa0]|[\ufeff\u200b-\u200d\u2060\x85])/g, '').trim() : undefined;
        expectedMatchKey = norm && /^[a-z0-9_]+$/i.test(norm) ? norm : undefined;
      }
      let seenKey = '__unset__';
      filterStockConfig('user.cfg', keyInput, (_sec, mk) => { seenKey = mk; return false; });
      if (seenKey !== '__unset__') {
        assert.equal(seenKey, expectedMatchKey, `suspectKey fuzz #${i}: ${JSON.stringify(keyInput)}`);
      }
    }
  }
});
