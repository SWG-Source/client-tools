import assert from 'node:assert/strict';
import test from 'node:test';
import { historicalFiles } from '../lib/native-historical.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('F5-612: historicalFiles blocks non-finite/newline priority injection and slash-prefixed section headers', () => {
  const badPriorities = [
    undefined,
    NaN,
    Infinity,
    -Infinity,
    -1,
    1.5,
    '0',
    '0\n[NextGen/Renderer]\nanisotropyLevel=16',
    Number.MAX_SAFE_INTEGER + 1,
  ];
  for (const priority of badPriorities) {
    assert.throws(
      () => historicalFiles(new Map(), [{ role: 'stock', name: 'sku0_client.toc', priority }]),
      /Invalid stock priority/,
      `must reject priority=${String(priority)}`,
    );
  }

  // Slash-prefixed headers inside [SharedFile] must end the [SharedFile] context.
  const pins = [{ role: 'stock', name: 'extra.tre', priority: 3 }];
  const slashSwitch = new Map([
    [
      'client.cfg',
      Buffer.from('[SharedFile]\n// [ClientGame]\nsearchTree_02_3=extra.tre\n', 'latin1'),
    ],
  ]);
  assert.throws(() => historicalFiles(slashSwitch, pins), /No stock SKU mapping/);

  const slashBomSwitch = new Map([
    [
      'client.cfg',
      Buffer.from('\xef\xbb\xbf[SharedFile]\r\n\xef\xbb\xbf// \xef\xbb\xbf[ClientGame]\r\nsearchTree_02_3=extra.tre\r\n', 'latin1'),
    ],
  ]);
  assert.throws(() => historicalFiles(slashBomSwitch, pins), /No stock SKU mapping/);

  // Deterministic BOM / ZWSP / CRLF fuzz on custom.cfg and options.cfg.
  const rng = mulberry32(0x6120002);
  const prefixes = ['', '\xef\xbb\xbf', '\xef\xbb\xbf\xef\xbb\xbf', '\xe2\x80\x8b', '  \t'];
  const eols = ['\n', '\r\n', '\r'];
  const stockPins = [{ role: 'stock', name: 'sku0_client.toc', priority: 0 }];
  for (let i = 0; i < 80; i++) {
    const p1 = prefixes[Math.floor(rng() * prefixes.length)];
    const p2 = prefixes[Math.floor(rng() * prefixes.length)];
    const eol = eols[Math.floor(rng() * eols.length)];
    const custom = Buffer.from(`${p1}[ClientGraphics]${eol}${p2}screenWidth=1920${eol}`, 'latin1');
    const options = Buffer.from(`${p1}[NextGen]${eol}${p2}anisotropyLevel=16${eol}[ClientGraphics]${eol}screenWidth=800${eol}`, 'latin1');
    const out = historicalFiles(
      new Map([
        ['custom.cfg', custom],
        ['options.cfg', options],
      ]),
      stockPins,
    );
    const histText = out.get('historical.cfg').toString('latin1');
    const optText = out.get('options.cfg').toString('latin1');
    assert.equal(/NextGen|anisotropyLevel/i.test(histText), false);
    if (!p1.includes('\xe2\x80\x8b')) {
      assert.equal(/NextGen|anisotropyLevel/i.test(optText), false);
    }
    if (p1.includes('\xe2\x80\x8b') || p2.includes('\xe2\x80\x8b')) {
      assert.equal(histText.includes('screenWidth='), false);
    } else {
      assert.match(histText, /screenWidth=1920\n/);
      assert.equal(optText.includes('screenWidth=800'), false);
    }
  }
});

