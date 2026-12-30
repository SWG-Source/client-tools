import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createServer, request } from 'node:http';
import { cpSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateway } from '../server.js';
import { createNativeApp } from '../lib/native-app.js';
import {
  DEFAULT_ORIGIN,
  STATUS_PATH,
  UDP_STATS_PATH,
  collectDiagnostics,
  fetchLoopbackJson,
  formatSummary,
  parseArgs,
  parseLoopbackOrigin,
} from '../tools/native-diag.mjs';

const CLI_PATH = fileURLToPath(new URL('../tools/native-diag.mjs', import.meta.url));
const sha = b => createHash('sha256').update(b).digest('hex');

const STATUS_KEYS = [
  'archivesConfigured',
  'args',
  'cfgs',
  'edition',
  'entry',
  'present',
  'profileNamespace',
  'ready',
  'udp',
];

const UDP_STAT_KEYS = [
  'activeSessions',
  'bytesIn',
  'bytesOut',
  'droppedPackets',
  'packetsIn',
  'packetsOut',
  'rejectedOrigins',
];

const ZERO_STATS = {
  activeSessions: 0,
  packetsIn: 0,
  packetsOut: 0,
  bytesIn: 0,
  bytesOut: 0,
  droppedPackets: 0,
  rejectedOrigins: 0,
};

const CANARY_CFG_SECRET = 'CANARY_CFG_SECRET_F5_131_98f1';
const CANARY_QUERY_SECRET = 'CANARY_QUERY_SECRET_F5_131_77a2';
const CANARY_UDP_SECRET = 'CANARY_UDP_SECRET_F5_131_4c09';
const CANARY_FILE_SECRET = 'CANARY_OUTSIDE_SECRET_F5_131_2b55';
const CANARY_ERR_SECRET = 'CANARY_ERR_SECRET_F5_131_6e11';
const CANARY_MISSING_DIR = 'CANARY_MISSING_DIR_F5_131_3d88';

function runCli(args) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [CLI_PATH, ...args], { encoding: 'utf8', timeout: 10000 }, (err, stdout, stderr) => {
      if (err && typeof err.code !== 'number') return reject(err);
      resolve({ status: err ? err.code : 0, stdout, stderr });
    });
  });
}

function fixture(t, { withPins = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'swg-status-diag-edge-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  const game = join(root, 'game');
  mkdirSync(app);
  mkdirSync(game);
  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(app, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  writeFileSync(join(app, 'extra_secret_notes.txt'), CANARY_FILE_SECRET);
  const toc = Buffer.from('TOC edge lifecycle catalog\n'.repeat(8));
  writeFileSync(join(game, 'sku0_client.toc'), toc);
  writeFileSync(join(game, 'client.cfg'), `# ${CANARY_CFG_SECRET}\n.include "login.cfg"\n`);
  writeFileSync(join(game, 'custom.cfg'), `[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n# ${CANARY_CFG_SECRET}\n`);
  writeFileSync(join(game, 'unlisted.cfg'), `[ClientGraphics]\n# ${CANARY_CFG_SECRET}\n`);
  writeFileSync(join(game, 'ignored.cfg'), `[NextGen]\n# ${CANARY_CFG_SECRET}\n`);
  writeFileSync(join(game, 'secret.txt'), CANARY_FILE_SECRET);
  if (withPins) {
    const pins = [
      { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha(toc) },
    ];
    writeFileSync(join(app, 'indices.json'), JSON.stringify(pins));
  }
  return { root, app, game };
}

async function startGateway(t, { native, folder, edition = 'historical', ready = true } = {}) {
  const state = { ready, folder, edition };
  const game = { requireAssets: async () => ({ edition: state.edition }), status: async () => state };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const get = (path, headers = {}) => fetch(origin + path, { headers });
  return { state, port, origin, get, server };
}

function rawRequest(port, path, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    r.on('error', reject);
    r.end();
  });
}

function assertNoLeaks(text, f, extraSecrets = []) {
  const forbidden = [
    f.root,
    f.app,
    f.game,
    '/tmp',
    '/home',
    '/mnt',
    '\\',
    CANARY_CFG_SECRET,
    CANARY_QUERY_SECRET,
    CANARY_UDP_SECRET,
    CANARY_FILE_SECRET,
    CANARY_ERR_SECRET,
    CANARY_MISSING_DIR,
    'indices.json',
    'extra_secret_notes.txt',
    'secret.txt',
    ...extraSecrets,
  ];
  for (const item of forbidden) {
    assert.equal(text.includes(item), false, `output leaked forbidden token: ${item}`);
  }
  assert.doesNotMatch(text, new RegExp(f.root.replace(/[/\\]/g, '.')));
}

function assertIsolationHeaders(headers, port) {
  const get = k => (typeof headers.get === 'function' ? headers.get(k) : headers[k]);
  assert.equal(get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(get('cross-origin-embedder-policy'), 'require-corp');
  assert.equal(get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(get('x-content-type-options'), 'nosniff');
  assert.equal(get('referrer-policy'), 'no-referrer');
  assert.equal(get('cache-control'), 'private, no-store');
  const csp = get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, new RegExp(`ws://127\\.0\\.0\\.1:${port}`));
}

async function startCustomServer(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  return { server, port, origin: `http://127.0.0.1:${port}` };
}

test('full lifecycle: pre-boot -> folder switch -> cfg rotation -> no native client, with bootId stability and zero leaks', async t => {
  const f = fixture(t, { withPins: true });
  const { state, port, origin, get } = await startGateway(t, {
    native: { appDir: f.app, present: 'canvas' },
    folder: f.game,
    edition: 'historical',
    ready: false,
  });

  // 1) PRE-BOOT: ready=false with indices.json present reports archivesConfigured=true, no bootId.
  const preStatusRes = await get(`/native/status.json?poll=pre&secret=${CANARY_QUERY_SECRET}`, {
    Origin: origin,
    'Sec-Fetch-Site': 'same-origin',
  });
  assert.equal(preStatusRes.status, 200);
  assertIsolationHeaders(preStatusRes.headers, port);
  const preStatusRaw = await preStatusRes.text();
  assertNoLeaks(preStatusRaw, f);
  const preStatus = JSON.parse(preStatusRaw);
  assert.deepEqual(Object.keys(preStatus).sort(), STATUS_KEYS);
  assert.deepEqual(preStatus, {
    ready: false,
    edition: null,
    entry: 'SwgClient.mjs',
    present: 'canvas',
    cfgs: [],
    args: [],
    profileNamespace: null,
    archivesConfigured: true,
    udp: `ws://127.0.0.1:${port}/udp`,
  });

  const preConfig = await (await get('/native/config.json')).json();
  assert.deepEqual(preConfig, { ready: false, edition: null, profileNamespace: null });

  const preUdpRes = await get(`/native/udp-stats.json?secret=${CANARY_QUERY_SECRET}`);
  assert.equal(preUdpRes.status, 200);
  assertIsolationHeaders(preUdpRes.headers, port);
  const preUdpRaw = await preUdpRes.text();
  assertNoLeaks(preUdpRaw, f);
  assert.deepEqual(JSON.parse(preUdpRaw), ZERO_STATS);

  const preCli = await runCli(['--url', origin, '--json']);
  assert.equal(preCli.status, 0, preCli.stderr);
  assertNoLeaks(preCli.stdout, f);
  const preReport = JSON.parse(preCli.stdout);
  assert.equal(preReport.ok, true);
  assert.deepEqual(preReport.status.data, preStatus);
  assert.deepEqual(preReport.udpStats.data, ZERO_STATS);

  // 2) BOOT (historical): mint bootA, verify read-only polls keep bootA stable and never leak bootId.
  state.ready = true;
  // Read-only status poll before config.json must not mint a bootId.
  assert.equal((await get('/native/status.json')).status, 200);
  assert.equal((await get('/native/cfg/client.cfg', { 'X-SWG-Boot': '0'.repeat(32) })).status, 409);

  writeFileSync(join(f.game, 'client.cfg'), `stage2-hist\n# ${CANARY_CFG_SECRET}\n`);
  const launchA = await (await get('/native/config.json')).json();
  assert.match(launchA.bootId, /^[0-9a-f]{32}$/);
  assert.equal('archives' in launchA, true);
  assert.equal('archivesConfigured' in launchA, false);
  const histNamespace = launchA.profileNamespace;
  assert.match(histNamespace, /^swg-v1-historical-[0-9a-f]{12}$/);

  // Concurrent read-only polling burst must not leak bootId or rotate it.
  const pollBurst = await Promise.all([
    get('/native/status.json').then(r => r.text()),
    get('/native/status.json?repeat=1').then(r => r.text()),
    get('/native/udp-stats.json').then(r => r.text()),
    collectDiagnostics(origin).then(r => JSON.stringify(r)),
    runCli(['--url', origin, '--json']).then(r => {
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    }),
    runCli(['--port', String(port)]).then(r => {
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    }),
  ]);
  for (const body of pollBurst) {
    assertNoLeaks(body, f, [launchA.bootId]);
  }
  const launchAAgain = await (await get('/native/config.json')).json();
  assert.equal(launchAAgain.bootId, launchA.bootId);

  // 3) FOLDER SWITCH: there and back. The saved edition of the other folder says something else; it changes nothing.
  const second = f.game + '-2';
  cpSync(f.game, second, { recursive: true });
  state.folder = second;
  state.edition = 'extra';
  const secondStatusRaw = await (await get('/native/status.json')).text();
  assertNoLeaks(secondStatusRaw, f, [launchA.bootId]);
  const secondStatus = JSON.parse(secondStatusRaw);
  assert.equal(secondStatus.edition, 'historical');
  assert.match(secondStatus.profileNamespace, /^swg-v1-historical-[0-9a-f]{12}$/);
  assert.notEqual(secondStatus.profileNamespace, histNamespace);
  assert.deepEqual(secondStatus.cfgs, ['client.cfg', 'historical.cfg']);
  assert.deepEqual(secondStatus.args, ['--', '@historical.cfg']);

  // Calling status.json already reset packet on a folder change; old bootA is now rejected.
  assert.equal((await get('/native/cfg/client.cfg', { 'X-SWG-Boot': launchA.bootId })).status, 409);

  const launchB = await (await get('/native/config.json')).json();
  assert.match(launchB.bootId, /^[0-9a-f]{32}$/);
  assert.notEqual(launchB.bootId, launchA.bootId);
  assert.equal(launchB.profileNamespace, secondStatus.profileNamespace);
  assert.deepEqual(launchB.args, secondStatus.args);

  const secondCli = await runCli(['--url', origin, '--json']);
  assert.equal(secondCli.status, 0, secondCli.stderr);
  assertNoLeaks(secondCli.stdout, f, [launchA.bootId, launchB.bootId]);
  assert.equal(JSON.parse(secondCli.stdout).status.data.edition, 'historical');
  assert.equal((await get('/native/config.json')).headers.get('content-type'), 'application/json');
  assert.equal((await (await get('/native/config.json')).json()).bootId, launchB.bootId);

  // 4) CFG ROTATION while bootB is active: status.json & diag show pending state without rotating bootB.
  writeFileSync(join(second, 'client.cfg'), `stage4-rotated\n# ${CANARY_CFG_SECRET}\n`);
  writeFileSync(join(second, 'user.cfg'), `user-rotated\n# ${CANARY_CFG_SECRET}\n`);

  const rotatedStatusRes = await get('/native/status.json');
  assert.equal(rotatedStatusRes.status, 200);
  const rotatedStatusRaw = await rotatedStatusRes.text();
  assertNoLeaks(rotatedStatusRaw, f, [launchB.bootId]);
  const rotatedStatus = JSON.parse(rotatedStatusRaw);
  assert.deepEqual(rotatedStatus.cfgs, ['client.cfg', 'user.cfg', 'historical.cfg']);
  assert.deepEqual(rotatedStatus.args, ['--', '@historical.cfg']);

  const rotatedCli = await runCli(['--url', origin, '--json']);
  assert.equal(rotatedCli.status, 0, rotatedCli.stderr);
  assertNoLeaks(rotatedCli.stdout, f, [launchB.bootId]);
  assert.deepEqual(JSON.parse(rotatedCli.stdout).status.data, rotatedStatus);

  // bootB snapshot remains completely intact until config.json commits the rotation.
  const snapClient = await get('/native/cfg/client.cfg', { 'X-SWG-Boot': launchB.bootId });
  assert.equal(snapClient.status, 200);
  assert.match(await snapClient.text(), /^stage2-hist/);
  assert.equal((await get('/native/cfg/user.cfg', { 'X-SWG-Boot': launchB.bootId })).status, 404);

  // Committing via config.json rotates bootB -> bootC and invalidates bootB.
  const launchC = await (await get('/native/config.json')).json();
  assert.match(launchC.bootId, /^[0-9a-f]{32}$/);
  assert.notEqual(launchC.bootId, launchB.bootId);
  assert.equal((await get('/native/cfg/client.cfg', { 'X-SWG-Boot': launchB.bootId })).status, 409);
  const nextClient = await get('/native/cfg/client.cfg', { 'X-SWG-Boot': launchC.bootId });
  assert.equal(nextClient.status, 200);
  assert.match(await nextClient.text(), /^stage4-rotated/);
  const nextUser = await get('/native/cfg/user.cfg', { 'X-SWG-Boot': launchC.bootId });
  assert.equal(nextUser.status, 200);
  assert.match(await nextUser.text(), /^user-rotated/);

  // Switching back to the first folder restores its profileNamespace.
  state.folder = f.game;
  const backStatus = await (await get('/native/status.json')).json();
  assert.equal(backStatus.edition, 'historical');
  assert.equal(backStatus.profileNamespace, histNamespace);
  assert.deepEqual(backStatus.cfgs, ['client.cfg', 'historical.cfg']);
  assert.equal((await get('/native/cfg/client.cfg', { 'X-SWG-Boot': launchC.bootId })).status, 409);

  // 5) No native client: both telemetry endpoints and config.json return 404, native-diag exits 1 with zero leaks.
  const preview = await startGateway(t, {
    folder: f.game,
    edition: 'historical',
    ready: true,
  });
  for (const path of ['/native/status.json', '/native/udp-stats.json', '/native/config.json']) {
    const r = await preview.get(path);
    assert.equal(r.status, 404, path);
    assert.equal(r.headers.get('cross-origin-embedder-policy'), null);
    const body = await r.text();
    assertNoLeaks(body, f);
    assert.deepEqual(JSON.parse(body), { error: 'missing' });
  }
  const previewJson = await runCli(['--url', preview.origin, '--json']);
  assert.equal(previewJson.status, 1);
  assertNoLeaks(previewJson.stdout, f);
  const previewReport = JSON.parse(previewJson.stdout);
  assert.equal(previewReport.ok, false);
  assert.deepEqual(previewReport.status, { ok: false, httpStatus: 404, error: 'missing' });
  assert.deepEqual(previewReport.udpStats, { ok: false, httpStatus: 404, error: 'missing' });

  const previewText = await runCli(['--url', preview.origin]);
  assert.equal(previewText.status, 1);
  assertNoLeaks(previewText.stdout, f);
  assert.match(previewText.stdout, /status: ERROR http=404 missing/);
  assert.match(previewText.stdout, /udp-stats: ERROR http=404 missing/);
  assert.match(previewText.stdout, /result: failed/);
});

test('edition normalization, symlinked cfgs, and missing folder errors preserve stability and leak nothing', async t => {
  const f = fixture(t, { withPins: true });
  symlinkSync(join(f.game, 'secret.txt'), join(f.game, 'user.cfg'));
  symlinkSync(join(f.game, 'secret.txt'), join(f.game, 'login.cfg'));
  const { state, origin, get } = await startGateway(t, {
    native: { appDir: f.app },
    folder: f.game,
    edition: 'historical',
  });

  const launch0 = await (await get('/native/config.json')).json();
  // Non-'extra' values normalize to 'historical' without changing profileNamespace or rotating bootId.
  for (const ed of ['source', 'legacy', 'EXTRA', '', null, undefined]) {
    state.edition = ed;
    const r = await get('/native/status.json');
    assert.equal(r.status, 200, String(ed));
    const raw = await r.text();
    assertNoLeaks(raw, f, [launch0.bootId]);
    const data = JSON.parse(raw);
    assert.equal(data.edition, 'historical');
    assert.equal(data.profileNamespace, launch0.profileNamespace);
    assert.equal(data.cfgs.includes('user.cfg'), false);
    assert.equal(data.cfgs.includes('login.cfg'), false);
  }
  assert.equal((await (await get('/native/config.json')).json()).bootId, launch0.bootId);

  // Missing folder containing canary secret never leaks the folder path in HTTP 409 or native-diag.
  state.folder = join(f.root, CANARY_MISSING_DIR);
  const res409 = await get('/native/status.json');
  assert.equal(res409.status, 409);
  const body409 = await res409.text();
  assertNoLeaks(body409, f);
  assert.deepEqual(JSON.parse(body409), { error: 'selection' });

  const cli409 = await runCli(['--url', origin, '--json']);
  assert.equal(cli409.status, 1);
  assertNoLeaks(cli409.stdout, f);
  const report409 = JSON.parse(cli409.stdout);
  assert.equal(report409.ok, false);
  assert.deepEqual(report409.status, { ok: false, httpStatus: 409, error: 'selection' });
  assert.equal(report409.udpStats.ok, true);
  assert.deepEqual(report409.udpStats.data, ZERO_STATS);
});

test('null, invalid, boundary, and throwing udpStats hooks degrade safely without leaking secrets', async t => {
  const f = fixture(t);
  const game = { status: async () => ({ ready: false, folder: null, edition: 'historical' }) };

  const serveStats = async (udpStats) => {
    const route = createNativeApp({ appDir: f.app, game, udpStats });
    const { origin, port } = await startCustomServer(t, async (req, res) => {
      try {
        if (await route(req, res)) return;
        res.writeHead(404).end();
      } catch {
        res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'internal' }));
      }
    });
    const r = await fetch(`${origin}/native/udp-stats.json`, {
      headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin' },
    });
    const text = await r.text();
    return { status: r.status, headers: r.headers, text, origin, port };
  };

  for (const hook of [
    undefined,
    null,
    () => null,
    () => undefined,
    () => 42,
    () => 'bad',
    () => true,
    () => [],
    () => ({
      activeSessions: Number.POSITIVE_INFINITY,
      packetsIn: Number.NEGATIVE_INFINITY,
      packetsOut: Number.MAX_SAFE_INTEGER + 1,
      bytesIn: -0,
      bytesOut: '0',
      droppedPackets: Number.NaN,
      rejectedOrigins: -1,
      secret: CANARY_UDP_SECRET,
      folder: f.game,
    }),
  ]) {
    const res = await serveStats(hook);
    assert.equal(res.status, 200);
    assertIsolationHeaders(res.headers, res.port);
    assertNoLeaks(res.text, f);
    const parsed = JSON.parse(res.text);
    assert.deepEqual(Object.keys(parsed).sort(), UDP_STAT_KEYS);
    assert.deepEqual(parsed, ZERO_STATS);
  }

  // Exact MAX_SAFE_INTEGER passes both readUdpStats and native-diag validateUdpStats.
  const maxSafe = await serveStats(() => ({
    activeSessions: Number.MAX_SAFE_INTEGER,
    packetsIn: 0,
    packetsOut: Number.MAX_SAFE_INTEGER,
    bytesIn: 0,
    bytesOut: Number.MAX_SAFE_INTEGER,
    droppedPackets: 0,
    rejectedOrigins: 0,
    secret: CANARY_UDP_SECRET,
  }));
  assert.equal(maxSafe.status, 200);
  assertNoLeaks(maxSafe.text, f);
  const maxReport = await collectDiagnostics(maxSafe.origin);
  assert.equal(maxReport.udpStats.ok, true);
  assert.equal(maxReport.udpStats.data.activeSessions, Number.MAX_SAFE_INTEGER);
  assert.equal(maxReport.udpStats.data.bytesOut, Number.MAX_SAFE_INTEGER);

  // Throwing udpStats hook yields 500 { error: 'internal' } with zero message/path leak.
  const throwing = await serveStats(() => {
    throw new Error(`${CANARY_ERR_SECRET} at ${f.game}`);
  });
  assert.equal(throwing.status, 500);
  assertNoLeaks(throwing.text, f);
  assert.deepEqual(JSON.parse(throwing.text), { error: 'internal' });
  const throwCli = await runCli(['--url', throwing.origin, '--json']);
  assert.equal(throwCli.status, 1);
  assertNoLeaks(throwCli.stdout, f);
  assert.deepEqual(JSON.parse(throwCli.stdout).udpStats, { ok: false, httpStatus: 500, error: 'internal' });
});

test('status.json and udp-stats.json enforce strict methods, query stripping, exact casing, and error headers', async t => {
  const f = fixture(t);
  const { port, origin } = await startGateway(t, {
    native: { appDir: f.app },
    folder: f.game,
  });

  // Query strings are stripped cleanly without leaking query values.
  for (const path of ['/native/status.json', '/native/udp-stats.json']) {
    const r = await rawRequest(port, `${path}?k=${CANARY_QUERY_SECRET}`, {
      Host: `127.0.0.1:${port}`,
      Origin: origin,
      'Sec-Fetch-Site': 'same-origin',
    });
    assert.equal(r.status, 200, path);
    assertIsolationHeaders(r.headers, port);
    assertNoLeaks(r.body, f);
  }

  // Non-GET methods return 405 with full nativeHeaders.
  for (const path of ['/native/status.json', '/native/udp-stats.json']) {
    for (const method of ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const r = await rawRequest(port, path, { Host: `127.0.0.1:${port}` }, method);
      assert.equal(r.status, 405, `${method} ${path}`);
      assertIsolationHeaders(r.headers, port);
      if (method !== 'HEAD') assert.deepEqual(JSON.parse(r.body), { error: 'method' });
    }
  }

  // same-site fetch and bad Host return 403 with full nativeHeaders.
  for (const path of ['/native/status.json', '/native/udp-stats.json']) {
    const sameSite = await rawRequest(port, path, {
      Host: `127.0.0.1:${port}`,
      'Sec-Fetch-Site': 'same-site',
    });
    assert.equal(sameSite.status, 403, `same-site ${path}`);
    assertIsolationHeaders(sameSite.headers, port);
    assert.deepEqual(JSON.parse(sameSite.body), { error: 'origin' });

    const badHost = await rawRequest(port, path, { Host: `evil.example:${port}` });
    assert.equal(badHost.status, 403, `bad-host ${path}`);
    assertIsolationHeaders(badHost.headers, port);
    assert.deepEqual(JSON.parse(badHost.body), { error: 'origin' });
  }

  // Trailing slash and altered casing return 404.
  for (const badPath of [
    '/native/status.json/',
    '/native/udp-stats.json/',
    '/native/Status.json',
    '/native/UDP-STATS.JSON',
  ]) {
    const r = await rawRequest(port, badPath, { Host: `127.0.0.1:${port}` });
    assert.equal(r.status, 404, badPath);
    assertIsolationHeaders(r.headers, port);
    assert.deepEqual(JSON.parse(r.body), { error: 'missing' });
  }
});

test('native-diag refuses additional non-loopback targets, invalid options, and disallowed paths', async () => {
  const extraRejected = [
    'http://10.0.0.1:8787',
    'http://192.168.1.1:8787',
    'http://172.16.0.1:8787',
    'http://169.254.169.254:8787',
    'http://255.255.255.255:8787',
    'http://127.0.0.0:8787',
    'http://127.255.255.254:8787',
    'http://127.0.1.1:8787',
    'http://[::]:8787',
    'http://[0:0:0:0:0:0:0:1]:8787',
    'http://[::ffff:127.0.0.1]:8787',
    'http://127.0.0.1:99999',
    'http://127.0.0.1:-1',
    'http://127.0.0.1:+8787',
    'http://127.0.0.1:8787\\@evil.example',
    'http://127.0.0.1:8787\n',
    'ftp://127.0.0.1:8787',
    'gopher://127.0.0.1:8787',
    'javascript:alert(1)',
  ];
  for (const target of extraRejected) {
    assert.throws(() => parseLoopbackOrigin(target), /loopback|invalid|non-empty/i, target);
    const cli = await runCli(['--url', target, '--json']);
    assert.equal(cli.status, 2, `CLI exit 2 expected for ${JSON.stringify(target)}`);
    assert.equal(cli.stdout, '');
    assert.match(cli.stderr, /Refusing non-loopback|Invalid loopback/i);
  }

  for (const badArgs of [
    ['--port', '0'],
    ['--port', '65536'],
    ['--port', '08787'],
    ['--port', '-1'],
    ['--port', '8787.0'],
    ['--port', 'abc'],
    ['--port'],
    ['--timeout', '99'],
    ['--timeout', '60001'],
    ['--timeout', '0100'],
    ['--timeout', 'NaN'],
    ['--url'],
  ]) {
    assert.throws(() => parseArgs(badArgs), undefined, JSON.stringify(badArgs));
    const cli = await runCli(badArgs);
    assert.equal(cli.status, 2, JSON.stringify(badArgs));
  }

  for (const disallowed of [
    '/native/config.json',
    '/native/cfg/client.cfg',
    '/native/archive/manifest',
    '/native/status.json?x=1',
    '/native/status.json/../config.json',
  ]) {
    await assert.rejects(() => fetchLoopbackJson(DEFAULT_ORIGIN, disallowed), /unexpected diagnostic path/i);
  }
});

test('native-diag strips extra fields, sanitizes unsafe tokens, enforces size/type/timeout, and refuses 301/303/307/308', async t => {
  const f = fixture(t);

  // 1) Extra secret/bootId/path fields stripped; unsafe scalar tokens sanitized to null.
  const sanitizing = await startCustomServer(t, (req, res) => {
    if (req.url === STATUS_PATH) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ready: true,
        edition: `extra ${CANARY_ERR_SECRET}`,
        entry: 'SwgClient.mjs',
        present: 'canvas\nspoof',
        cfgs: ['client.cfg'],
        args: ['--'],
        profileNamespace: 'swg-v1-source-0123456789ab',
        archivesConfigured: true,
        udp: 'ws://127.0.0.1:8787/udp',
        bootId: 'deadbeef'.repeat(4),
        folder: f.game,
        secret: CANARY_CFG_SECRET,
      }));
      return;
    }
    if (req.url === UDP_STATS_PATH) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ...ZERO_STATS,
        extra: CANARY_UDP_SECRET,
        folder: f.game,
      }));
      return;
    }
    res.writeHead(404).end();
  });

  // 1a) Unsafe scalar tokens fail closed (F5-289 strict validation); no secret leaks.
  const cliReject = await runCli(['--url', sanitizing.origin, '--json']);
  assert.equal(cliReject.status, 1, cliReject.stderr);
  assertNoLeaks(cliReject.stdout, f, ['deadbeef'.repeat(4)]);
  const rejReport = JSON.parse(cliReject.stdout);
  assert.equal(rejReport.status.ok, false);
  assert.equal(rejReport.status.error, 'invalid status.edition');
  assert.deepEqual(Object.keys(rejReport.udpStats.data).sort(), UDP_STAT_KEYS);

  // 1b) Extra secret/bootId/path fields stripped when scalar tokens are valid.
  const stripping = await startCustomServer(t, (req, res) => {
    if (req.url === STATUS_PATH) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ready: true,
        edition: null,
        entry: 'SwgClient.mjs',
        present: null,
        cfgs: ['client.cfg'],
        args: ['--'],
        profileNamespace: 'swg-v1-source-0123456789ab',
        archivesConfigured: true,
        udp: 'ws://127.0.0.1:8787/udp',
        bootId: 'deadbeef'.repeat(4),
        folder: f.game,
        secret: CANARY_CFG_SECRET,
      }));
      return;
    }
    if (req.url === UDP_STATS_PATH) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ...ZERO_STATS,
        extra: CANARY_UDP_SECRET,
        folder: f.game,
      }));
      return;
    }
    res.writeHead(404).end();
  });

  const cliSan = await runCli(['--url', stripping.origin, '--json']);
  assert.equal(cliSan.status, 0, cliSan.stderr);
  assertNoLeaks(cliSan.stdout, f, ['deadbeef'.repeat(4)]);
  const sanReport = JSON.parse(cliSan.stdout);
  assert.deepEqual(Object.keys(sanReport.status.data).sort(), STATUS_KEYS);
  assert.equal(sanReport.status.data.edition, null);
  assert.equal(sanReport.status.data.present, null);
  assert.deepEqual(Object.keys(sanReport.udpStats.data).sort(), UDP_STAT_KEYS);
  assert.match(formatSummary(sanReport), /edition=none present=none/);

  // 2) Oversized response (>64 KiB), wrong content-type, invalid JSON, unsafe error body, and excessive cfgs list.
  const hostile = await startCustomServer(t, (req, res) => {
    if (req.url === STATUS_PATH) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"pad":"' + 'a'.repeat(70 * 1024) + '"}');
      return;
    }
    if (req.url === UDP_STATS_PATH) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(JSON.stringify(ZERO_STATS));
      return;
    }
    res.writeHead(404).end();
  });
  const hostileReport = await collectDiagnostics(hostile.origin);
  assert.equal(hostileReport.ok, false);
  assert.deepEqual(hostileReport.status, { ok: false, httpStatus: 200, error: 'response too large' });
  assert.deepEqual(hostileReport.udpStats, { ok: false, httpStatus: 200, error: 'unexpected content-type' });

  const badJsonAndErr = await startCustomServer(t, (req, res) => {
    if (req.url === STATUS_PATH) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{not-json');
      return;
    }
    if (req.url === UDP_STATS_PATH) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `secret leak ${CANARY_ERR_SECRET}` }));
      return;
    }
    res.writeHead(404).end();
  });
  const badReport = await collectDiagnostics(badJsonAndErr.origin);
  assert.equal(badReport.ok, false);
  assertNoLeaks(JSON.stringify(badReport), f);
  assert.deepEqual(badReport.status, { ok: false, httpStatus: 200, error: 'invalid json' });
  assert.deepEqual(badReport.udpStats, { ok: false, httpStatus: 503, error: 'http 503' });

  const tooManyCfgs = await startCustomServer(t, (req, res) => {
    if (req.url === STATUS_PATH) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ready: true,
        edition: 'historical',
        entry: 'SwgClient.mjs',
        present: 'canvas',
        cfgs: Array.from({ length: 65 }, (_, i) => `c${i}.cfg`),
        args: ['--'],
        profileNamespace: 'swg-v1-source-0123456789ab',
        archivesConfigured: false,
        udp: 'ws://127.0.0.1:8787/udp',
      }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(ZERO_STATS));
  });
  const cfgsReport = await collectDiagnostics(tooManyCfgs.origin);
  assert.equal(cfgsReport.ok, false);
  assert.deepEqual(cfgsReport.status, { ok: false, httpStatus: 200, error: 'invalid status.cfgs' });
  assert.equal(cfgsReport.udpStats.ok, true);

  // 3) Redirect codes 301/303/307/308 are never followed.
  for (const code of [301, 303, 307, 308]) {
    let hitTarget = false;
    const redir = await startCustomServer(t, (req, res) => {
      if (req.url === STATUS_PATH || req.url === UDP_STATS_PATH) {
        res.writeHead(code, { Location: `http://127.0.0.1:${req.socket.localPort}/stolen` });
        res.end();
        return;
      }
      hitTarget = true;
      res.writeHead(200).end('nope');
    });
    const r = await collectDiagnostics(redir.origin);
    assert.equal(hitTarget, false, `redirect ${code} must not be followed`);
    assert.equal(r.ok, false);
    assert.deepEqual(r.status, { ok: false, httpStatus: code, error: 'redirect' });
    assert.deepEqual(r.udpStats, { ok: false, httpStatus: code, error: 'redirect' });
  }

  // 4) Per-request timeout produces httpStatus=null, error='timeout' and exit code 1.
  const slow = await startCustomServer(t, () => {
    // Intentionally leave response open until client times out.
  });
  const timeoutCli = await runCli(['--url', slow.origin, '--timeout', '150', '--json']);
  assert.equal(timeoutCli.status, 1);
  const timeoutReport = JSON.parse(timeoutCli.stdout);
  assert.equal(timeoutReport.ok, false);
  assert.deepEqual(timeoutReport.status, { ok: false, httpStatus: null, error: 'timeout' });
  assert.deepEqual(timeoutReport.udpStats, { ok: false, httpStatus: null, error: 'timeout' });
});
