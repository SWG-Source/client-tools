import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CFG_NAMES,
  NATIVE_ARGS,
  STOCK_CFG_NAMES,
  createNativeApp,
  nativeHeaders,
  parseRange,
} from '../lib/native-app.js';

const MAX_CFG_BYTES = 1024 * 1024;
const PORT = 41121;
const LOCAL = `127.0.0.1:${PORT}`;
const EXPECTED_HEADERS = nativeHeaders(PORT);
const sha256 = value => createHash('sha256').update(value).digest('hex');

function makeWorkspace(t, { withPins = true, entry = 'SwgClient.mjs' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-cfg-args-edge-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);
  writeFileSync(join(appDir, entry), 'export default async function Client(){}\n');
  const toc = Buffer.alloc(64, 0x53);
  writeFileSync(join(gameDir, 'sku0_client.toc'), toc);
  const pins = JSON.stringify([
    {
      name: 'sku0_client.toc',
      role: 'stock',
      priority: 0,
      bytes: toc.length,
      head: toc.length,
      sha256: sha256(toc),
    },
  ]);
  if (withPins) writeFileSync(join(appDir, 'indices.json'), pins);
  return { root, appDir, gameDir, pins };
}

function makeHarness({ appDir, folder, edition, ready = true, present = 'canvas', entry = 'SwgClient.mjs', pins }) {
  const state = { ready, folder, edition };
  const opts = { appDir, game: { status: async () => state }, followGame: edition === 'source', present, entry };
  if (pins !== undefined) opts.pins = pins;
  const route = createNativeApp(opts);

  async function request(rawPath, headers = {}) {
    const lowerHeaders = { host: LOCAL };
    for (const [k, v] of Object.entries(headers)) lowerHeaders[k.toLowerCase()] = v;
    const chunks = [];
    const result = { status: 0, headers: {}, buf: Buffer.alloc(0), body: '' };
    const req = {
      url: rawPath.startsWith('/') ? rawPath : `/native/${rawPath}`,
      method: 'GET',
      headers: lowerHeaders,
      socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: PORT },
    };
    const res = {
      writeHead(status, hdrs) {
        result.status = status;
        result.headers = hdrs;
      },
      end(chunk) {
        if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        result.buf = Buffer.concat(chunks);
        result.body = result.buf.toString('utf8');
      },
    };
    const handled = await route(req, res);
    assert.equal(handled, true, `expected route to handle ${req.url}`);
    return result;
  }

  async function getJson(rawPath, headers = {}) {
    const res = await request(rawPath, headers);
    return { status: res.status, headers: res.headers, raw: res.body, json: JSON.parse(res.body) };
  }

  return { state, route, request, getJson };
}

function assertIsolationHeaders(headers, label) {
  for (const [name, expected] of Object.entries(EXPECTED_HEADERS)) {
    assert.equal(headers[name], expected, `${label}: header ${name} mismatch`);
  }
}

function resetDir(dir, keep = ['sku0_client.toc']) {
  for (const name of [...CFG_NAMES, 'historical.cfg', 'other.cfg']) {
    if (keep.includes(name)) continue;
    rmSync(join(dir, name), { recursive: true, force: true });
  }
}

function fillPattern(length, seedByte) {
  const buf = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i++) buf[i] = 0x20 + ((i + seedByte) % 90);
  if (length > 0) buf[0] = 0x3b; // ';'
  if (length > 1) buf[length - 1] = 0x0a; // '\n'
  return buf;
}

test('exported cfg lists and launch-arg constants remain canonical and unmutated across launches', async t => {
  const stockSnapshot = [...STOCK_CFG_NAMES];
  const cfgSnapshot = [...CFG_NAMES];
  const argsSnapshot = [...NATIVE_ARGS];

  assert.deepEqual(stockSnapshot, ['client.cfg', 'login.cfg', 'live.cfg', 'preload.cfg', 'options.cfg', 'user.cfg']);
  assert.deepEqual(cfgSnapshot, [...stockSnapshot, 'custom.cfg']);
  assert.equal(new Set(cfgSnapshot).size, cfgSnapshot.length);
  assert.equal(cfgSnapshot.includes('historical.cfg'), false);
  for (const name of cfgSnapshot) {
    assert.match(name, /^[a-z0-9_]+\.cfg$/);
  }
  assert.deepEqual(argsSnapshot, ['--']);

  const ws = makeWorkspace(t);
  for (const name of [...CFG_NAMES, 'historical.cfg']) {
    writeFileSync(join(ws.gameDir, name), `; disk ${name}\n`);
  }

  // A start from the player's own settings ignores a historical.cfg on disk.
  const own = makeHarness({ appDir: ws.appDir, folder: ws.gameDir, edition: 'source' });
  const ownCfg = (await own.getJson('config.json')).json;
  assert.deepEqual(ownCfg.args, ['--']);
  assert.equal(ownCfg.cfgs.includes('historical.cfg'), false);
  const ownHistRes = await own.request('cfg/historical.cfg', { 'X-SWG-Boot': ownCfg.bootId });
  assert.equal(ownHistRes.status, 404);
  assertIsolationHeaders(ownHistRes.headers, 'own cfg/historical.cfg 404');

  // Historical ignores disk historical.cfg and serves only generated historical.cfg when pins exist.
  const hist = makeHarness({ appDir: ws.appDir, folder: ws.gameDir, edition: 'historical' });
  const histCfg = (await hist.getJson('config.json')).json;
  assert.deepEqual(histCfg.args, ['--', '@historical.cfg']);
  const histRes = await hist.request('cfg/historical.cfg', { 'X-SWG-Boot': histCfg.bootId });
  assert.equal(histRes.status, 200);
  assert.match(histRes.body, /\[SharedFile\]/);
  assert.equal(histRes.body.includes('disk historical.cfg'), false);

  // Without pins, historical.cfg on disk is still never served and @historical.cfg is omitted.
  const wsNoPins = makeWorkspace(t, { withPins: false });
  writeFileSync(join(wsNoPins.gameDir, 'historical.cfg'), '; rogue disk historical\n');
  const histNoPins = makeHarness({ appDir: wsNoPins.appDir, folder: wsNoPins.gameDir, edition: 'historical' });
  const npCfg = (await histNoPins.getJson('config.json')).json;
  assert.equal(npCfg.archives, false);
  assert.deepEqual(npCfg.cfgs, []);
  assert.deepEqual(npCfg.args, ['--']);
  assert.equal((await histNoPins.request('cfg/historical.cfg', { 'X-SWG-Boot': npCfg.bootId })).status, 404);

  // Verify module exports were never mutated.
  assert.deepEqual(STOCK_CFG_NAMES, stockSnapshot);
  assert.deepEqual(CFG_NAMES, cfgSnapshot);
  assert.deepEqual(NATIVE_ARGS, argsSnapshot);
});

test('exact MAX_CFG (1048576 B) vs MAX_CFG + 1 (1048577 B) boundary on every stock cfg', async t => {
  await t.test('every STOCK_CFG_NAMES entry', async t2 => {
    const ws = makeWorkspace(t2);
    for (const edition of ['historical']) {
      const h = makeHarness({ appDir: ws.appDir, folder: ws.gameDir, edition });
      for (let i = 0; i < STOCK_CFG_NAMES.length; i++) {
        const name = STOCK_CFG_NAMES[i];
        resetDir(ws.gameDir);
        const sibling = name === 'client.cfg' ? 'user.cfg' : 'client.cfg';
        writeFileSync(join(ws.gameDir, sibling), `; ok ${sibling}\n`);

        const exactBuf = fillPattern(MAX_CFG_BYTES, i);
        writeFileSync(join(ws.gameDir, name), exactBuf);
        const atMax = (await h.getJson('config.json')).json;
        assert.equal(atMax.cfgs.includes(name), true, `${edition}/${name} at MAX_CFG must be listed`);
        assert.equal(atMax.cfgs.includes(sibling), true);
        const resOk = await h.request(`cfg/${name}`, { 'X-SWG-Boot': atMax.bootId });
        assert.equal(resOk.status, 200, `${edition}/${name} at MAX_CFG must serve 200`);
        assert.equal(resOk.headers['Content-Type'], 'text/plain; charset=utf-8');
        assert.equal(resOk.headers['Accept-Ranges'], 'bytes');
        assert.equal(resOk.headers['Content-Length'], MAX_CFG_BYTES);
        assert.equal(resOk.buf.length, MAX_CFG_BYTES);
        assert.equal(sha256(resOk.buf), sha256(exactBuf));
        assertIsolationHeaders(resOk.headers, `${edition}/${name} at MAX_CFG`);

        const overBuf = fillPattern(MAX_CFG_BYTES + 1, i);
        writeFileSync(join(ws.gameDir, name), overBuf);
        const overMax = (await h.getJson('config.json')).json;
        assert.notEqual(overMax.bootId, atMax.bootId);
        assert.equal(overMax.cfgs.includes(name), false, `${edition}/${name} at MAX_CFG+1 must be omitted`);
        assert.equal(overMax.cfgs.includes(sibling), true);
        const res404 = await h.request(`cfg/${name}`, { 'X-SWG-Boot': overMax.bootId });
        assert.equal(res404.status, 404, `${edition}/${name} at MAX_CFG+1 must return 404`);
        assert.equal(res404.headers['Content-Type'], 'application/json');
        assert.deepEqual(JSON.parse(res404.body), { error: 'missing' });
        assertIsolationHeaders(res404.headers, `${edition}/${name} over MAX_CFG`);
        assert.equal((await h.request(`cfg/${sibling}`, { 'X-SWG-Boot': overMax.bootId })).status, 200);
      }
    }
  });

  await t.test('oversized custom.cfg and unlisted.cfg in historical edition are skipped cleanly', async t2 => {
    const ws = makeWorkspace(t2);
    writeFileSync(join(ws.gameDir, 'client.cfg'), '; stock\n');
    const pad = ';'.repeat(MAX_CFG_BYTES);
    writeFileSync(join(ws.gameDir, 'custom.cfg'), `[ClientGraphics]\nscreenWidth=2560\n${pad}\n`);
    writeFileSync(join(ws.gameDir, 'unlisted.cfg'), `[ClientGraphics]\nscreenHeight=1440\n${pad}\n`);
    const h = makeHarness({ appDir: ws.appDir, folder: ws.gameDir, edition: 'historical' });
    const cfg = (await h.getJson('config.json')).json;
    assert.deepEqual(cfg.cfgs, ['client.cfg', 'historical.cfg']);
    assert.deepEqual(cfg.args, [...NATIVE_ARGS, '@historical.cfg']);
    const histRes = await h.request('cfg/historical.cfg', { 'X-SWG-Boot': cfg.bootId });
    assert.equal(histRes.status, 200);
    assert.equal(histRes.body.includes('2560'), false);
    assert.equal(histRes.body.includes('1440'), false);
  });
});

test('symlinked cfg rejection covers every stock cfg name and blocks display-override leaks', async t => {
  const ws = makeWorkspace(t);
  const external = join(ws.root, 'outside-secret.cfg');
  writeFileSync(external, '[ClientGraphics]\nscreenWidth=3840\nscreenHeight=2160\n');
  const internal = join(ws.gameDir, 'other.cfg');
  writeFileSync(internal, '[ClientGraphics]\nscreenWidth=1920\n');

  for (const edition of ['historical']) {
    const allowed = STOCK_CFG_NAMES;
    for (const name of allowed) {
      resetDir(ws.gameDir);
      const sibling = name === 'client.cfg' ? 'live.cfg' : 'client.cfg';
      writeFileSync(join(ws.gameDir, sibling), `; regular ${sibling}\n`);

      for (const [kind, target] of [
        ['external', external],
        ['internal', internal],
        ['dangling', join(ws.root, 'no-such-file.cfg')],
      ]) {
        rmSync(join(ws.gameDir, name), { force: true });
        symlinkSync(target, join(ws.gameDir, name));
        const h = makeHarness({ appDir: ws.appDir, folder: ws.gameDir, edition });
        const cfg = (await h.getJson('config.json')).json;
        assert.equal(cfg.cfgs.includes(name), false, `${edition}/${name} (${kind} symlink) omitted`);
        assert.equal(cfg.cfgs.includes(sibling), true, `${edition}/${sibling} preserved`);
        const res = await h.request(`cfg/${name}`, { 'X-SWG-Boot': cfg.bootId });
        assert.equal(res.status, 404, `${edition}/${name} (${kind} symlink) returns 404`);
        assert.equal(res.body.includes('3840'), false);
        assert.equal(res.body.includes('1920'), false);
        assert.equal((await h.request(`cfg/${sibling}`, { 'X-SWG-Boot': cfg.bootId })).body, `; regular ${sibling}\n`);
      }
    }
  }

  // Symlinked custom.cfg / unlisted.cfg in historical edition must not inject display settings into historical.cfg.
  resetDir(ws.gameDir);
  writeFileSync(join(ws.gameDir, 'client.cfg'), '; stock\n');
  symlinkSync(external, join(ws.gameDir, 'custom.cfg'));
  symlinkSync(external, join(ws.gameDir, 'unlisted.cfg'));
  const hist = makeHarness({ appDir: ws.appDir, folder: ws.gameDir, edition: 'historical' });
  const cfg = (await hist.getJson('config.json')).json;
  const histBody = (await hist.request('cfg/historical.cfg', { 'X-SWG-Boot': cfg.bootId })).body;
  assert.equal(histBody.includes('3840'), false);
  assert.equal(histBody.includes('2160'), false);
  assert.equal(cfg.cfgs.includes('custom.cfg'), false);
  assert.equal(cfg.cfgs.includes('unlisted.cfg'), false);
});

test('/native/cfg/<name> MIME, isolation headers, Range (206 & EOF clamp vs 416), and zero-byte behavior', async t => {
  const ws = makeWorkspace(t);
  const sample = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz\n');
  writeFileSync(join(ws.gameDir, 'client.cfg'), sample);
  writeFileSync(join(ws.gameDir, 'empty.cfg'), Buffer.alloc(0)); // not allowed, sanity check
  writeFileSync(join(ws.gameDir, 'preload.cfg'), Buffer.alloc(0));
  const maxBuf = fillPattern(MAX_CFG_BYTES, 7);
  writeFileSync(join(ws.gameDir, 'user.cfg'), maxBuf);

  const h = makeHarness({ appDir: ws.appDir, folder: ws.gameDir, edition: 'historical' });
  const { bootId } = (await h.getJson('config.json')).json;
  const hdr = { 'X-SWG-Boot': bootId };

  // Full 200 GET + query-string stripping.
  const full = await h.request('cfg/client.cfg?cachebust=1', hdr);
  assert.equal(full.status, 200);
  assert.equal(full.headers['Content-Type'], 'text/plain; charset=utf-8');
  assert.equal(full.headers['Accept-Ranges'], 'bytes');
  assert.equal(full.headers['Content-Range'], undefined);
  assert.equal(full.headers['Content-Length'], sample.length);
  assert.deepEqual(full.buf, sample);
  assertIsolationHeaders(full.headers, 'cfg 200');

  // 206 Range cases including EOF clamping.
  const okRanges = [
    ['bytes=0-0', 0, 0],
    ['bytes=2-9', 2, 9],
    ['bytes=30-', 30, sample.length - 1],
    ['bytes=-5', sample.length - 5, sample.length - 1],
    ['bytes=-999999', 0, sample.length - 1],
    [`bytes=${sample.length - 4}-${sample.length + 500}`, sample.length - 4, sample.length - 1],
    ['bytes=0-999999', 0, sample.length - 1],
  ];
  for (const [range, start, end] of okRanges) {
    const res = await h.request('cfg/client.cfg', { ...hdr, Range: range });
    assert.equal(res.status, 206, `Range ${range} should return 206`);
    assert.equal(res.headers['Content-Type'], 'text/plain; charset=utf-8');
    assert.equal(res.headers['Accept-Ranges'], 'bytes');
    assert.equal(res.headers['Content-Range'], `bytes ${start}-${end}/${sample.length}`);
    assert.equal(res.headers['Content-Length'], end - start + 1);
    assert.deepEqual(res.buf, sample.subarray(start, end + 1));
    assertIsolationHeaders(res.headers, `cfg 206 ${range}`);
  }

  // 416 Range rejections (out-of-bounds, inverted, empty, malformed, multi-range).
  const badRanges = [
    '',
    `bytes=${sample.length}-${sample.length}`,
    `bytes=${sample.length + 5}-${sample.length + 20}`,
    `bytes=${sample.length}-`,
    'bytes=10-5',
    'bytes=-0',
    'bytes=-',
    'bytes=',
    'bytes=0-1,2-3',
    'items=0-1',
    'Bytes=0-1',
    'bytes=0-1234567890123456',
    'bytes=abc-def',
    'bytes=0-1 ',
  ];
  for (const range of badRanges) {
    const res = await h.request('cfg/client.cfg', { ...hdr, Range: range });
    assert.equal(res.status, 416, `Range ${JSON.stringify(range)} should return 416`);
    assert.equal(res.headers['Content-Type'], 'text/plain');
    assert.equal(res.headers['Content-Range'], `bytes */${sample.length}`);
    assert.equal(res.headers['Content-Length'], 0);
    assert.equal(res.buf.length, 0);
    assertIsolationHeaders(res.headers, `cfg 416 ${range}`);
  }

  // Exact MAX_CFG (1048576 B) Range boundaries (206 full, 206 last byte, 206 EOF clamp, 416 at length).
  const maxFull = await h.request('cfg/user.cfg', { ...hdr, Range: `bytes=0-${MAX_CFG_BYTES - 1}` });
  assert.equal(maxFull.status, 206);
  assert.equal(maxFull.headers['Content-Range'], `bytes 0-${MAX_CFG_BYTES - 1}/${MAX_CFG_BYTES}`);
  assert.equal(sha256(maxFull.buf), sha256(maxBuf));

  const maxLast = await h.request('cfg/user.cfg', { ...hdr, Range: `bytes=${MAX_CFG_BYTES - 1}-${MAX_CFG_BYTES - 1}` });
  assert.equal(maxLast.status, 206);
  assert.equal(maxLast.headers['Content-Range'], `bytes ${MAX_CFG_BYTES - 1}-${MAX_CFG_BYTES - 1}/${MAX_CFG_BYTES}`);
  assert.equal(maxLast.buf.length, 1);
  assert.equal(maxLast.buf[0], maxBuf[MAX_CFG_BYTES - 1]);

  const maxClamp = await h.request('cfg/user.cfg', { ...hdr, Range: `bytes=${MAX_CFG_BYTES - 1}-${MAX_CFG_BYTES + 250}` });
  assert.equal(maxClamp.status, 206);
  assert.equal(maxClamp.headers['Content-Range'], `bytes ${MAX_CFG_BYTES - 1}-${MAX_CFG_BYTES - 1}/${MAX_CFG_BYTES}`);
  assert.equal(maxClamp.buf.length, 1);

  for (const over of [`bytes=${MAX_CFG_BYTES}-${MAX_CFG_BYTES}`, `bytes=${MAX_CFG_BYTES}-`]) {
    const res = await h.request('cfg/user.cfg', { ...hdr, Range: over });
    assert.equal(res.status, 416);
    assert.equal(res.headers['Content-Range'], `bytes */${MAX_CFG_BYTES}`);
    assert.equal(res.buf.length, 0);
  }

  // Zero-byte regular cfg: 200 without Range, 416 for every Range.
  const emptyOk = await h.request('cfg/preload.cfg', hdr);
  assert.equal(emptyOk.status, 200);
  assert.equal(emptyOk.headers['Content-Type'], 'text/plain; charset=utf-8');
  assert.equal(emptyOk.headers['Accept-Ranges'], 'bytes');
  assert.equal(emptyOk.headers['Content-Length'], 0);
  assert.equal(emptyOk.buf.length, 0);
  for (const range of ['bytes=0-0', 'bytes=0-', 'bytes=-1', 'bytes=0-10']) {
    const res = await h.request('cfg/preload.cfg', { ...hdr, Range: range });
    assert.equal(res.status, 416, `empty cfg Range ${range} should return 416`);
    assert.equal(res.headers['Content-Range'], 'bytes */0');
    assert.equal(res.buf.length, 0);
  }
  assert.equal(parseRange(undefined, 0).partial, false);
  assert.equal(parseRange('bytes=0-0', 0), null);
  assert.equal(parseRange('bytes=-1', 0), null);
});

test('/native/cfg/<name> rejects unknown, mixed-case, traversal, and encoded paths with 404 + isolation headers', async t => {
  const ws = makeWorkspace(t);
  for (const name of CFG_NAMES) writeFileSync(join(ws.gameDir, name), `; ${name}\n`);
  writeFileSync(join(ws.gameDir, 'unknown.cfg'), '; nope\n');

  const h = makeHarness({ appDir: ws.appDir, folder: ws.gameDir, edition: 'historical' });
  const { bootId } = (await h.getJson('config.json')).json;
  const hdr = { 'X-SWG-Boot': bootId };

  const rejected = [
    // Unknown & empty names
    'cfg/',
    'cfg/unknown.cfg',
    'cfg/other.cfg',
    'cfg/autoexec.cfg',
    'cfg/default.cfg',
    'cfg/sku0_client.toc',
    // Mixed-case & uppercase for every allowed cfg + historical.cfg
    'cfg/Client.cfg',
    'cfg/CLIENT.CFG',
    'cfg/Login.cfg',
    'cfg/Live.cfg',
    'cfg/Preload.cfg',
    'cfg/Options.cfg',
    'cfg/User.cfg',
    'cfg/Custom.cfg',
    'cfg/Unlisted.cfg',
    'cfg/Alternate.cfg',
    'cfg/AlterNate.cfg',
    'cfg/ALTERNATE.CFG',
    'cfg/Historical.cfg',
    // Traversal, separators, encoding, null-byte attempts
    'cfg/../config.json',
    'cfg/../../etc/passwd',
    'cfg/..%2Fconfig.json',
    'cfg/%2e%2e/client.cfg',
    'cfg/./client.cfg',
    'cfg/sub/client.cfg',
    'cfg/client.cfg/',
    'cfg//client.cfg',
    'cfg/client.cfg%00.txt',
    'cfg/client.cfg\0.txt',
    'cfg/client.cfg\\..\\live.cfg',
    'cfg/client.cfg ',
    'cfg/%63lient.cfg',
  ];

  for (const path of rejected) {
    const res = await h.request(path, hdr);
    assert.equal(res.status, 404, `${JSON.stringify(path)} must return 404`);
    assert.equal(res.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(res.body), { error: 'missing' });
    assertIsolationHeaders(res.headers, path);
  }
});

test('config.json args determinism, creation-order invariance, and X-SWG-Boot snapshot gating', async t => {
  const ws = makeWorkspace(t);
  const dirA = join(ws.root, 'order-a');
  const dirB = join(ws.root, 'order-b');
  mkdirSync(dirA);
  mkdirSync(dirB);

  // Write the same cfg set in forward vs reverse order.
  for (const name of CFG_NAMES) writeFileSync(join(dirA, name), `; same ${name}\n`);
  for (const name of [...CFG_NAMES].reverse()) writeFileSync(join(dirB, name), `; same ${name}\n`);

  const hA = makeHarness({ appDir: ws.appDir, folder: dirA, edition: 'historical' });
  const hB = makeHarness({ appDir: ws.appDir, folder: dirB, edition: 'historical' });
  const cfgA1 = await hA.getJson('config.json');
  const cfgA2 = await hA.getJson('config.json');
  const cfgB = await hB.getJson('config.json');

  assert.equal(cfgA1.json.bootId, cfgA2.json.bootId);
  assert.deepEqual(cfgA1.json.cfgs, [...STOCK_CFG_NAMES, 'historical.cfg']);
  assert.deepEqual(cfgB.json.cfgs, [...STOCK_CFG_NAMES, 'historical.cfg']);
  assert.deepEqual(cfgA1.json.args, [...NATIVE_ARGS, '@historical.cfg']);
  assert.deepEqual(cfgA2.json.args, cfgA1.json.args);
  assert.deepEqual(cfgB.json.args, cfgA1.json.args);
  assert.equal(cfgA1.raw.includes(ws.root), false);
  assert.equal(cfgA1.raw.includes(dirA), false);

  // Editing stock or added settings rotates bootId but preserves exact args.
  writeFileSync(join(dirA, 'client.cfg'), '; updated client\n');
  writeFileSync(join(dirA, 'custom.cfg'), '; updated custom\n');
  writeFileSync(join(dirA, 'unlisted.cfg'), '; updated external\n');
  // Old bootId still reads frozen snapshot until config.json commits the new snapshot.
  const frozen = await hA.request('cfg/client.cfg', { 'X-SWG-Boot': cfgA1.json.bootId });
  assert.equal(frozen.status, 200);
  assert.equal(frozen.body, '; same client.cfg\n');

  const cfgA3 = (await hA.getJson('config.json')).json;
  assert.notEqual(cfgA3.bootId, cfgA1.json.bootId);
  assert.deepEqual(cfgA3.args, [...NATIVE_ARGS, '@historical.cfg']);

  // Stale, uppercase, short, and unknown bootIds return 409 with isolation headers.
  for (const badBoot of [cfgA1.json.bootId, cfgA3.bootId.toUpperCase(), cfgA3.bootId.slice(0, 16), 'f'.repeat(32)]) {
    const res = await hA.request('cfg/client.cfg', { 'X-SWG-Boot': badBoot });
    assert.equal(res.status, 409, `bad X-SWG-Boot ${badBoot} should return 409`);
    assert.deepEqual(JSON.parse(res.body), { error: 'selection' });
    assertIsolationHeaders(res.headers, `409 bootId ${badBoot}`);
  }
  assert.equal((await hA.request('cfg/client.cfg', { 'X-SWG-Boot': cfgA3.bootId })).body, '; updated client\n');

  // Omitting X-SWG-Boot serves the live snapshot via startup().
  writeFileSync(join(dirA, 'client.cfg'), '; live client\n');
  const liveRes = await hA.request('cfg/client.cfg');
  assert.equal(liveRes.status, 200);
  assert.equal(liveRes.body, '; live client\n');
});
