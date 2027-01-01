import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { historicalFiles } from '../lib/native-historical.js';
import { filterStockConfig, mapStockRestore, stockLines } from '../public/native/stock.mjs';
import { gateway } from '../server.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const sha = (b) => createHash('sha256').update(b).digest('hex');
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

const RAW_UTF8_INVISIBLES = [
  '\xef\xbb\xbf', // UTF-8 BOM
  '\xe2\x80\x8b', // UTF-8 ZWSP (U+200B)
  '\xe2\x80\x8c', // UTF-8 ZWNJ (U+200C)
  '\xe2\x80\x8d', // UTF-8 ZWJ (U+200D)
  '\xe2\x81\xa0', // UTF-8 Word Joiner (U+2060)
  '\xc2\x85',     // UTF-8 NEL (U+0085)
  '\xc2\xa0',     // UTF-8 NBSP (U+00A0)
  '\x85',         // Latin-1 NEL (U+0085)
];

function makeTempFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'f5-641-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  const game = join(root, 'game');
  mkdirSync(app);
  mkdirSync(game);

  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  const toc = Buffer.from('TOC stock synthetic\n'.repeat(4));
  writeFileSync(join(game, 'sku0_client.toc'), toc);

  const pins = [
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha(toc) },
  ];
  writeFileSync(join(app, 'indices.json'), JSON.stringify(pins));
  return { app, game, pins };
}

test('F5-641: stockMounts closes slash-prefixed and edge raw UTF-8 invisible-byte section bypasses', () => {
  const pins = [{ role: 'stock', name: 'extra.tre', priority: 3 }];
  const eols = ['\n', '\r\n', '\r'];
  const discoveryFiles = ['client.cfg', 'live.cfg', 'custom.cfg'];

  for (const seq of RAW_UTF8_INVISIBLES) {
    for (const file of discoveryFiles) {
      for (const eol of eols) {
        const cases = [
          `[SharedFile]${eol}// ${seq}[ClientGame]${eol}searchTree_02_3=extra.tre${eol}`,
          `[SharedFile]${eol}//${seq}[ClientGame]${eol}searchTree_02_3=extra.tre${eol}`,
          `[SharedFile]${eol}// ${seq}[ClientGame${eol}searchTree_02_3=extra.tre${eol}`,
          `[SharedFile]${eol}${seq}[ClientGame]${eol}searchTree_02_3=extra.tre${eol}`,
          `[SharedFile]${eol}${seq}[ClientGame]${seq}${eol}searchTree_02_3=extra.tre${eol}`,
          `[SharedFile]${eol}${seq}// ${seq}[ClientGame]${seq}${eol}searchTree_02_3=extra.tre${eol}`,
          `[SharedFile]${eol}[Client${seq}Game]${eol}searchTree_02_3=extra.tre${eol}`,
          `[Shared${seq}File]${eol}searchTree_02_3=extra.tre${eol}`,
          `// ${seq}[SharedFile]${eol}searchTree_02_3=extra.tre${eol}`,
        ];
        for (const body of cases) {
          assert.throws(
            () => historicalFiles(new Map([[file, Buffer.from(body, 'latin1')]]), pins),
            /No stock SKU mapping/,
            `${file} leaked mount for ${JSON.stringify(body)}`,
          );
        }
      }
    }

    // Benign comment line carrying invisible bytes after '//' keeps active [SharedFile].
    const benign = historicalFiles(
      new Map([['client.cfg', Buffer.from(`[SharedFile]\n// ${seq}note\nsearchTree_02_3=extra.tre\n`, 'latin1')]]),
      pins,
    );
    assert.equal(
      benign.get('historical.cfg').toString('latin1'),
      '[SharedFile]\nmaxSearchPriority=3\nsearchTree_02_3=extra.tre\n',
    );

    // Conflicting SKU declared behind invisible-prefixed [SharedFile] fails closed.
    assert.throws(
      () => historicalFiles(
        new Map([
          ['live.cfg', Buffer.from('[SharedFile]\nsearchTree_02_3=extra.tre\n', 'latin1')],
          ['custom.cfg', Buffer.from(`${seq}[SharedFile]${seq}\nsearchTree_04_3=extra.tre${seq}\n`, 'latin1')],
        ]),
        pins,
      ),
      /Conflicting stock mounts/,
    );
  }

  // Combined multi-sequence invisible prefix before slash-prefixed section header.
  const combo = '\xef\xbb\xbf\xe2\x80\x8b \t\xc2\xa0\xe2\x81\xa0\xc2\x85\x85\xe2\x80\x8c\xe2\x80\x8d';
  assert.throws(
    () => historicalFiles(
      new Map([['client.cfg', Buffer.from(`[SharedFile]\n${combo}//${combo}[ClientGame]\nsearchTree_02_3=extra.tre\n`, 'latin1')]]),
      pins,
    ),
    /No stock SKU mapping/,
  );

  // Valid slash-free declaration with trailing raw UTF-8 WJ/NBSP is not split into dangling bytes.
  for (const seq of ['\xe2\x81\xa0', '\xc2\xa0']) {
    const out = historicalFiles(
      new Map([['client.cfg', Buffer.from(`[SharedFile]${seq}\nsearchTree_02_3=extra.tre${seq}\n`, 'latin1')]]),
      pins,
    );
    assert.equal(
      out.get('historical.cfg').toString('latin1'),
      '[SharedFile]\nmaxSearchPriority=3\nsearchTree_02_3=extra.tre\n',
    );
  }
});

test('F5-641: end-to-end Historical isolation with stock.mjs across filter, restore, displayFile, and gateway', async (t) => {
  const f = makeTempFixture(t);

  // Verify section boundaries, byte preservation, and the generated display settings.
  const zwsp = '\xe2\x80\x8b';
  const wj = '\xe2\x81\xa0';
  const nbsp = '\xc2\xa0';
  const optionsText = [
    `${zwsp}[UnknownGroup]`,
    'screenWidth=800',
    `// ${zwsp}[UnknownGroup/Settings]`,
    'screenHeight=600',
    '[ClientGraphics]',
    'screenWidth=1920',
    'screenHeight=1080',
    'windowed=1',
    `path="foo/${zwsp}../secret"`,
    `${wj}searchTOC_00_9=sku0_client.toc${wj}`,
    '[ClientGame]',
    'cameraFarPlane=1024',
    `// ${nbsp}[UnknownGroup]`,
    'cameraFarPlane=2048',
    '[ClientTerrain]',
    'floraDistance=87',
    '',
  ].join('\n');
  const clientText = `${zwsp}.include "custom.cfg"\n.include "options.cfg"\n${zwsp}.include "historical.cfg"\n`;
  const customText = '[ClientGraphics]\nscreenWidth=3840\nscreenHeight=2160\n[ClientUserInterface]\nuiScalingFactor=2\n';
  const mountText = '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n';
  const preferences = 'windowed=1\n[ClientGame]\ncameraFarPlane=1024\n[ClientTerrain]\nfloraDistance=87\n';

  // Unit-level parity between filterStockConfig, mapStockRestore, historicalFiles, and stockLines.
  const filteredOpts = filterStockConfig('options.cfg', optionsText);
  const restoredOpts = fromLatin1Bytes(mapStockRestore('options.cfg', toLatin1Bytes(optionsText)));
  const inputs = new Map([
    ['client.cfg', Buffer.from(clientText, 'latin1')],
    ['options.cfg', Buffer.from(optionsText, 'latin1')],
    ['custom.cfg', Buffer.from(customText, 'latin1')],
  ]);
  const histOut = historicalFiles(inputs, f.pins);
  assert.equal(filteredOpts, '[ClientGraphics]\nscreenWidth=1920\nscreenHeight=1080\n' + preferences);
  assert.equal(restoredOpts, filteredOpts);
  assert.equal(histOut.get('options.cfg').toString('latin1'), '[ClientGraphics]\n' + preferences);
  assert.equal(histOut.get('client.cfg').toString('latin1'), '.include "options.cfg"\n');
  assert.equal(histOut.has('custom.cfg'), false);
  assert.equal(histOut.get('historical.cfg').toString('latin1'), mountText + customText);

  // An ambiguous custom file leaves the original stock display settings intact.
  const ambiguous = `${zwsp}[ClientGraphics]\nscreenWidth=2560\nscreenHeight=1440${wj}\n`;
  const invalid = historicalFiles(new Map(inputs).set('custom.cfg', Buffer.from(ambiguous, 'latin1')), f.pins);
  assert.equal(invalid.get('options.cfg').toString('latin1'), filteredOpts);
  assert.equal(invalid.get('historical.cfg').toString('latin1'), mountText);
  assert.deepEqual(stockLines(customText), [
    '[ClientGraphics]', 'screenWidth=3840', 'screenHeight=2160', '[ClientUserInterface]', 'uiScalingFactor=2',
  ]);

  // Live gateway Historical isolation check (ephemeral port 0).
  for (const [name, bytes] of inputs) writeFileSync(join(f.game, name), bytes);

  const state = { ready: true, folder: f.game, edition: 'historical' };
  const game = { requireAssets: async () => ({ edition: 'historical' }), status: async () => state };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir: f.app } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const get = (path, headers = {}) => fetch(origin + path, { headers });

  const cfg = await (await get('/native/config.json')).json();
  assert.equal(cfg.ready, true);
  assert.equal(cfg.edition, 'historical');
  assert.deepEqual(cfg.cfgs, ['client.cfg', 'options.cfg', 'historical.cfg']);
  assert.deepEqual(cfg.args, ['--', '@historical.cfg']);

  const servedClient = await (await get('/native/cfg/client.cfg')).text();
  const servedOptions = Buffer.from(await (await get('/native/cfg/options.cfg')).arrayBuffer()).toString('latin1');
  const servedHist = await (await get('/native/cfg/historical.cfg')).text();
  assert.equal(servedClient, '.include "options.cfg"\n');
  assert.equal(servedOptions, histOut.get('options.cfg').toString('latin1'));
  assert.equal(servedHist, mountText + customText);
  assert.equal((await get('/native/cfg/custom.cfg')).status, 404);

  const manifestRes = await get('/native/archive/manifest', {
    'X-SWG-Archive': 'range-v1',
    'X-SWG-Boot': cfg.bootId,
  });
  assert.equal(manifestRes.status, 200);
  const manifest = await manifestRes.json();
  assert.equal(manifest.edition, 'historical');
  assert.deepEqual(manifest.files.map((row) => row.name), ['sku0_client.toc']);
});

test('F5-641: deterministic fuzz, linear edge stripping, and no stateful regexes in native-historical.js', () => {
  const src = readFileSync(join(ROOT, 'lib', 'native-historical.js'), 'utf8');
  assert.doesNotMatch(src, /\/(?:\\.|[^/\\\r\n])+\/[a-z]*[gy][a-z]*/, 'native-historical.js must not use /g or /y regexes');

  // Linear-time behavior on long repeated raw UTF-8 invisible prefixes/suffixes before non-matching byte.
  const longPrefix = '\xe2\x80\x8b'.repeat(20_000) + '\xc2\xa0'.repeat(10_000) + '[ClientGame]';
  const longComment = '// ' + '\xe2\x80\x8b'.repeat(20_000) + '\xe2\x81\xa0'.repeat(10_000) + '[ClientGame]';
  const pins = [{ role: 'stock', name: 'extra.tre', priority: 3 }];
  const t0 = performance.now();
  assert.throws(
    () => historicalFiles(new Map([['client.cfg', Buffer.from(`[SharedFile]\n${longPrefix}\nsearchTree_02_3=extra.tre\n`, 'latin1')]]), pins),
    /No stock SKU mapping/,
  );
  assert.throws(
    () => historicalFiles(new Map([['client.cfg', Buffer.from(`[SharedFile]\n${longComment}\nsearchTree_02_3=extra.tre\n`, 'latin1')]]), pins),
    /No stock SKU mapping/,
  );
  assert.ok(performance.now() - t0 < 500, 'stockMounts invisible stripping must stay linear');

  // Deterministic fuzz mixing raw UTF-8 invisibles, slash headers, and CRLF/CR/LF.
  const rng = mulberry32(0x6410001);
  const tokens = ['', ' ', '\t', ...RAW_UTF8_INVISIBLES];
  const eols = ['\n', '\r\n', '\r'];
  for (let i = 0; i < 150; i++) {
    const a = tokens[Math.floor(rng() * tokens.length)];
    const b = tokens[Math.floor(rng() * tokens.length)];
    const c = tokens[Math.floor(rng() * tokens.length)];
    const eol = eols[Math.floor(rng() * eols.length)];
    const slash = rng() < 0.7 ? '//' : '';
    const body = `[SharedFile]${eol}${a}${slash}${b}[ClientGame]${c}${eol}searchTree_02_3=extra.tre${eol}`;
    assert.throws(
      () => historicalFiles(new Map([['client.cfg', Buffer.from(body, 'latin1')]]), pins),
      /No stock SKU mapping/,
      `fuzz #${i} bypassed: ${JSON.stringify(body)}`,
    );
  }
});
