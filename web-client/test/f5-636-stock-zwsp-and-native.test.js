import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { historicalFiles } from '../lib/native-historical.js';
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

test('F5-636 STOCK-1: filterStockConfig, mapStockRestore, and historicalFiles block raw UTF-8 invisible bypasses', () => {
  const rawSeqs = [
    '\xe2\x80\x8b', // UTF-8 ZWSP (U+200B)
    '\xe2\x80\x8c', // UTF-8 ZWNJ (U+200C)
    '\xe2\x80\x8d', // UTF-8 ZWJ (U+200D)
    '\xe2\x81\xa0', // UTF-8 Word Joiner (U+2060)
    '\xc2\x85',     // UTF-8 NEL (U+0085)
    '\xc2\xa0',     // UTF-8 NBSP (U+00A0)
  ];
  const pins = [{ role: 'stock', name: 'sku0_client.toc', priority: 0 }];

  for (const seq of rawSeqs) {
    const blockedSections = [
      ['options.cfg', `${seq}[NextGen]\nanisotropyLevel=16\n`],
      ['options.cfg', `${seq} ${seq}[NextGen]\nwaterMirror=1\n`],
      ['options.cfg', `[${seq}NextGen]\nanisotropyLevel=16\n`],
      ['options.cfg', `[NextGen${seq}]\nanisotropyLevel=16\n`],
      ['options.cfg', `[Next${seq}Gen]\nanisotropyLevel=16\n`],
      ['user.cfg', `[ClientGraphics/${seq}PostProcessing]\nenableHdr=1\n`],
      ['user.cfg', `${seq}sceneGrade=1\n`],
      ['user.cfg', `${seq}searchTree_00_9=custom_pack_40.tre\n`],
      ['user.cfg', `[SharedFile]\nsearch${seq}Tree_00_9=custom_pack_40.tre\n`],
      ['user.cfg', `[SharedFile]\nsearchTree_00_9${seq}=custom_pack_40.tre\n`],
      ['user.cfg', `[SharedFile]\n"${seq}searchTree_00_9"=custom_pack_40.tre\n`],
      ['user.cfg', `// ${seq}[NextGen]\nwaterMirror=1\n`],
      ['client.cfg', `${seq}.include "custom.cfg"\n`],
    ];

    for (const [file, input] of blockedSections) {
      const filtered = filterStockConfig(file, input);
      assert.doesNotMatch(
        filtered,
        /NextGen|anisotropyLevel|waterMirror|PostProcessing|enableHdr|sceneGrade|searchTree|custom_pack_40\.tre|custom\.cfg/i,
        `${file} leaked for ${JSON.stringify(input)}`,
      );

      const restored = fromLatin1Bytes(mapStockRestore(file, toLatin1Bytes(input)));
      assert.doesNotMatch(
        restored,
        /NextGen|anisotropyLevel|waterMirror|PostProcessing|enableHdr|sceneGrade|searchTree|custom_pack_40\.tre|custom\.cfg/i,
        `mapStockRestore(${file}) leaked for ${JSON.stringify(input)}`,
      );

      const hist = historicalFiles(new Map([[file, Buffer.from(input, 'latin1')]]), pins);
      const histFile = hist.get(file).toString('latin1');
      assert.doesNotMatch(
        histFile,
        /NextGen|anisotropyLevel|waterMirror|PostProcessing|enableHdr|sceneGrade|searchTree|custom_pack_40\.tre|custom\.cfg/i,
        `historicalFiles(${file}) leaked for ${JSON.stringify(input)}`,
      );
    }

    // Raw UTF-8 invisibles must also be stripped on safe line edges so `changed` stays accurate.
    assert.equal(filterStockConfig('user.cfg', `${seq}[ClientGame]\nkeep=1\n`), '[ClientGame]\nkeep=1\n');
    assert.equal(filterStockConfig('user.cfg', `[ClientGame]\nkeep=1${seq}\n`), '[ClientGame]\nkeep=1\n');
    assert.equal(filterStockConfig('user.cfg', `${seq}`), '');
    assert.equal(filterStockConfig('user.cfg', `[ClientGame]\n// ${seq}note\nkeep=1\n`), '[ClientGame]\nkeep=1\n');
    assert.equal(filterStockConfig('user.cfg', `[ClientGame]\n// ${seq}[NextGen]\nwaterMirror=1\n`), '[ClientGame]\n');

    // Path traversal smuggling via raw UTF-8 invisible prefix or interior bytes.
    for (const pathCase of [
      `[ClientGame]\npath="${seq}../secret"\nkeep=1\n`,
      `[ClientGame]\npath="foo/${seq}../secret"\nkeep=1\n`,
      `[ClientGame]\npath="C${seq}:\\secret"\nkeep=1\n`,
      `[ClientGame]\npath="safe\\"${seq}../secret"\nkeep=1\n`,
      `[ClientGame]\npath=${seq}/etc/passwd\nkeep=1\n`,
    ]) {
      assert.equal(filterStockConfig('user.cfg', pathCase), '[ClientGame]\nkeep=1\n', JSON.stringify(pathCase));
    }

    // Startup filename aliases in mapStockRestore.
    const dirty = Buffer.from('[NextGen]\nwaterMirror=1\n', 'latin1');
    assert.equal(mapStockRestore(`${seq}client.cfg`, dirty).length, 0);
    assert.equal(mapStockRestore(`client.cfg${seq}`, dirty).length, 0);
    assert.equal(mapStockRestore(`./a/../${seq}user.cfg${seq}`, dirty).length, 0);
  }

  // Interior UTF-16 ZWSP/ZWNJ/ZWJ/WJ/NEL must also fail path safety checks.
  for (const ch of ['\u200b', '\u200c', '\u200d', '\u2060', '\x85']) {
    assert.equal(
      filterStockConfig('user.cfg', `[ClientGame]\npath="foo/${ch}../secret"\nkeep=1\n`),
      '[ClientGame]\nkeep=1\n',
    );
    assert.equal(
      filterStockConfig('user.cfg', `[ClientGame]\npath="C${ch}:\\secret"\nkeep=1\n`),
      '[ClientGame]\nkeep=1\n',
    );
  }

  // stockLines stays fail-closed on raw UTF-8 ZWSP (preserves F5-612 displayFile contract).
  assert.deepEqual(stockLines('\xe2\x80\x8b[ClientGraphics]\nscreenWidth=1920\n'), [
    '\xe2\x80\x8b[ClientGraphics]',
    'screenWidth=1920',
  ]);
});

test('F5-636 STOCK-2: no /g or /y regexes, linear edge stripping, and deterministic fuzz over raw UTF-8 sequences', () => {
  const src = readFileSync(join(ROOT, 'public', 'native', 'stock.mjs'), 'utf8');
  assert.doesNotMatch(src, /\/(?:\\.|[^/\\\r\n])+\/[a-z]*[gy][a-z]*/, 'stock.mjs must not use stateful /g or /y regexes');

  // Safe unchanged Latin-1 config returns exact original bytes reference.
  const safe = '[ClientGame]\r\npath="relative/sample.dds"\r\nkeep=1\n';
  const safeBytes = toLatin1Bytes(safe);
  assert.equal(filterStockConfig('user.cfg', safe), safe);
  assert.equal(mapStockRestore('user.cfg', safeBytes), safeBytes);

  // Linear-time edge stripping on long repeated BOM/ZWSP prefixes before non-matching char.
  const longInvisible = '\ufeff'.repeat(50_000) + '\xe2\x80\x8b'.repeat(10_000) + 'a';
  const t0 = performance.now();
  assert.equal(filterStockConfig('user.cfg', longInvisible), 'a\n');
  assert.ok(performance.now() - t0 < 500, 'edge stripping must stay linear');

  // Deterministic fuzz mixing raw UTF-8 invisibles, BOMs, whitespace, and CRLF/CR/LF.
  const rng = mulberry32(0x6360001);
  const tokens = ['', ' ', '\t', '\ufeff', '\xef\xbb\xbf', '\u200b', '\xe2\x80\x8b', '\xe2\x80\x8c', '\xe2\x80\x8d', '\xe2\x81\xa0', '\xc2\x85', '\xc2\xa0'];
  const eols = ['\n', '\r\n', '\r'];
  for (let i = 0; i < 120; i++) {
    const a = tokens[Math.floor(rng() * tokens.length)];
    const b = tokens[Math.floor(rng() * tokens.length)];
    const c = tokens[Math.floor(rng() * tokens.length)];
    const eol = eols[Math.floor(rng() * eols.length)];
    const input = `${a}${b}[${c}NextGen]${eol}${a}anisotropyLevel=16${eol}${b}[ClientGame]${eol}keep=1${eol}`;
    const out = filterStockConfig('options.cfg', input);
    assert.equal(/NextGen|anisotropyLevel/i.test(out), false, `fuzz #${i} leaked: ${JSON.stringify(out)}`);
    assert.match(out, /\[ClientGame\]\nkeep=1\n/, `fuzz #${i} dropped safe section: ${JSON.stringify(out)}`);
  }
});
