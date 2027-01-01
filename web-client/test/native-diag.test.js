import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gateway } from '../server.js';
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

const REJECTED_URLS = [
  '',
  'http://localhost:8787',
  'http://[::1]:8787',
  'http://0.0.0.0:8787',
  'http://127.0.0.2:8787',
  'http://127.1:8787',
  'http://2130706433:8787',
  'http://0x7f000001:8787',
  'http://0177.0.0.1:8787',
  'http://evil.example:8787',
  'http://127.0.0.1.nip.io:8787',
  'http://127.0.0.1:8787@evil.example',
  'http://user:pass@127.0.0.1:8787',
  'https://127.0.0.1:8787',
  'ws://127.0.0.1:8787',
  'file:///etc/passwd',
  'http://127.0.0.1',
  'http://127.0.0.1:0',
  'http://127.0.0.1:65536',
  'http://127.0.0.1:08787',
  'http://127.0.0.1:8787/native/status.json',
  'http://127.0.0.1:8787?foo=1',
  'http://127.0.0.1:8787#frag',
  'http://127.0.0.1:8787//',
  ' http://127.0.0.1:8787 ',
  'HTTP://127.0.0.1:8787',
];

function runCli(args) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [CLI_PATH, ...args], { encoding: 'utf8', timeout: 10000 }, (err, stdout, stderr) => {
      if (err && typeof err.code !== 'number') return reject(err);
      resolve({ status: err ? err.code : 0, stdout, stderr });
    });
  });
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'swg-native-diag-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  const game = join(root, 'game');
  mkdirSync(app);
  mkdirSync(game);
  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(app, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  const toc = Buffer.from('TOC synthetic catalog\n'.repeat(8));
  writeFileSync(join(game, 'sku0_client.toc'), toc);
  writeFileSync(join(game, 'client.cfg'), '.include "login.cfg"\n');
  writeFileSync(join(game, 'custom.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n');
  writeFileSync(join(game, 'unlisted.cfg'), '[ClientGraphics]\n');
  writeFileSync(join(app, 'indices.json'), JSON.stringify([
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha(toc) },
  ]));
  return { root, app, game };
}

async function startGateway(t, { native, folder, edition = 'historical', ready = true } = {}) {
  const state = { ready, folder, edition };
  const game = { requireAssets: async () => ({ edition }), status: async () => state };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  return { state, port, origin };
}

function addrHeader(ip, port) {
  const head = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => { head[i] = Number(n); });
  head.writeUInt16BE(port, 4);
  return head;
}

function waitFor(fn, { timeoutMs = 2000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const check = async () => {
      if (await fn()) return resolve();
      if (Date.now() >= deadline) return reject(new Error('Timed out waiting for condition'));
      setTimeout(check, intervalMs);
    };
    check();
  });
}

function assertNoHostPaths(text, f) {
  for (const leaked of [f.root, f.app, f.game, '/tmp', '/home', '/mnt', '\\']) {
    assert.equal(text.includes(leaked), false, `output leaked host path fragment: ${leaked}`);
  }
}

test('parseLoopbackOrigin accepts strict IPv4 loopback origins and rejects every bypass form', async () => {
  assert.deepEqual(parseLoopbackOrigin('http://127.0.0.1:8787'), {
    origin: 'http://127.0.0.1:8787',
    port: 8787,
  });
  assert.deepEqual(parseLoopbackOrigin('http://127.0.0.1:1/'), {
    origin: 'http://127.0.0.1:1',
    port: 1,
  });
  assert.deepEqual(parseLoopbackOrigin('http://127.0.0.1:65535'), {
    origin: 'http://127.0.0.1:65535',
    port: 65535,
  });

  for (const bad of REJECTED_URLS) {
    assert.throws(() => parseLoopbackOrigin(bad), /loopback|invalid|non-empty/i, `expected rejection for ${JSON.stringify(bad)}`);
    await assert.rejects(() => fetchLoopbackJson(bad, STATUS_PATH), /loopback|invalid|non-empty/i);
    await assert.rejects(() => collectDiagnostics(bad), /loopback|invalid|non-empty/i);
  }

  await assert.rejects(() => fetchLoopbackJson(DEFAULT_ORIGIN, '/native/config.json'), /unexpected diagnostic path/i);
});

test('parseArgs and CLI reject non-loopback URLs and bad options with exit code 2', async () => {
  assert.deepEqual(parseArgs([]), {
    origin: DEFAULT_ORIGIN,
    port: 8787,
    json: false,
    timeoutMs: 3000,
    help: false,
  });
  assert.equal(parseArgs(['--port', '9000', '--json']).origin, 'http://127.0.0.1:9000');
  assert.equal(parseArgs(['--url=http://127.0.0.1:9001/', '--timeout=500']).origin, 'http://127.0.0.1:9001');

  assert.throws(() => parseArgs(['--url', 'http://127.0.0.1:8787', '--port', '8787']), /mutually exclusive/);
  assert.throws(() => parseArgs(['--unknown']), /Unknown option/);
  assert.throws(() => parseArgs(['http://127.0.0.1:8787']), /Unexpected argument/);
  assert.throws(() => parseArgs(['--timeout', '50']), /Invalid --timeout/);

  for (const bad of ['http://localhost:8787', 'http://evil.example:8787', 'http://127.1:8787', 'https://127.0.0.1:8787', 'http://[::1]:8787']) {
    const res = await runCli(['--url', bad]);
    assert.equal(res.status, 2, `CLI should exit 2 for ${bad}`);
    assert.match(res.stderr, /Refusing non-loopback/);
  }

  const help = await runCli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: node tools\/native-diag\.mjs/);
});

test('collectDiagnostics and CLI query in-process gateway without rotating bootId or leaking paths', async t => {
  const f = fixture(t);
  const { origin, port } = await startGateway(t, {
    native: { appDir: f.app, present: 'draw' },
    folder: f.game,
    edition: 'historical',
  });

  // Seed an active bootId and mutate client.cfg so we prove native-diag is read-only.
  writeFileSync(join(f.game, 'client.cfg'), 'first');
  const launch = await (await fetch(`${origin}/native/config.json`)).json();
  writeFileSync(join(f.game, 'client.cfg'), 'second');

  const report = await collectDiagnostics(origin);
  assert.equal(report.ok, true);
  assert.equal(report.origin, origin);
  assert.equal(report.status.ok, true);
  assert.equal(report.status.httpStatus, 200);
  assert.equal(report.status.data.ready, true);
  assert.equal(report.status.data.edition, 'historical');
  assert.equal(report.status.data.present, 'draw');
  assert.equal(report.status.data.archivesConfigured, true);
  assert.equal(report.status.data.udp, `ws://127.0.0.1:${port}/udp`);
  assert.deepEqual(report.status.data.cfgs, ['client.cfg', 'historical.cfg']);
  assert.deepEqual(report.status.data.args, ['--', '@historical.cfg']);
  assert.match(report.status.data.profileNamespace, /^swg-v1-historical-[0-9a-f]{12}$/);
  assert.deepEqual(report.udpStats, {
    ok: true,
    httpStatus: 200,
    data: {
      activeSessions: 0,
      packetsIn: 0,
      packetsOut: 0,
      bytesIn: 0,
      bytesOut: 0,
      droppedPackets: 0,
      rejectedOrigins: 0,
    },
  });

  const cliJson = await runCli(['--url', origin, '--json']);
  assert.equal(cliJson.status, 0, cliJson.stderr);
  assertNoHostPaths(cliJson.stdout, f);
  assert.deepEqual(JSON.parse(cliJson.stdout), report);

  const cliText = await runCli(['--port', String(port)]);
  assert.equal(cliText.status, 0, cliText.stderr);
  assertNoHostPaths(cliText.stdout, f);
  assert.equal(cliText.stdout, formatSummary(report));
  assert.match(cliText.stdout, /status: ready=true edition=historical present=draw/);
  assert.match(cliText.stdout, /udp-stats: sessions=0 in=0pkts\/0B out=0pkts\/0B dropped=0 rejectedOrigins=0/);
  assert.match(cliText.stdout, /result: ok/);

  // Existing bootId still serves the original snapshot.
  const activeCfg = await fetch(`${origin}/native/cfg/client.cfg`, { headers: { 'X-SWG-Boot': launch.bootId } });
  assert.equal(activeCfg.status, 200);
  assert.equal(await activeCfg.text(), 'first');
});

test('collectDiagnostics reflects live UDP relay counters from in-process gateway', async t => {
  const f = fixture(t);
  const echo = createSocket('udp4');
  await new Promise(r => echo.bind(0, '127.0.0.1', r));
  t.after(() => echo.close());
  echo.on('message', (msg, rinfo) => {
    echo.send(Buffer.concat([Buffer.from('ok:'), msg]), rinfo.port, rinfo.address);
  });

  const { origin, port } = await startGateway(t, {
    native: { appDir: f.app },
    folder: f.game,
    edition: 'historical',
  });

  const ws = new WebSocket(`ws://127.0.0.1:${port}/udp`, { headers: { origin } });
  ws.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  t.after(() => { if (ws.readyState !== WebSocket.CLOSED) ws.close(); });

  const payload = Buffer.from('diag-ping');
  const replied = new Promise(resolve => { ws.onmessage = e => resolve(Buffer.from(e.data)); });
  ws.send(Buffer.concat([addrHeader('127.0.0.1', echo.address().port), payload]));
  ws.send(Buffer.concat([addrHeader('8.8.8.8', 1234), Buffer.from('x')]));
  await replied;

  await waitFor(async () => {
    const r = await collectDiagnostics(origin);
    return r.udpStats.ok && r.udpStats.data.droppedPackets === 1 && r.udpStats.data.packetsOut === 1;
  });

  const cli = await runCli(['--url', origin]);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /edition=historical/);
  assert.match(cli.stdout, /sessions=1 in=1pkts\/9B out=1pkts\/12B dropped=1 rejectedOrigins=0/);
});

test('handles disabled native route (404), missing game folder (409), and unreachable port with exit code 1', async t => {
  const off = await startGateway(t);
  const res404 = await runCli(['--url', off.origin, '--json']);
  assert.equal(res404.status, 1);
  const parsed404 = JSON.parse(res404.stdout);
  assert.equal(parsed404.ok, false);
  assert.equal(parsed404.status.httpStatus, 404);
  assert.equal(parsed404.status.error, 'missing');
  assert.equal(parsed404.udpStats.httpStatus, 404);
  assert.equal(parsed404.udpStats.error, 'missing');

  const f = fixture(t);
  const sel = await startGateway(t, { native: { appDir: f.app }, folder: f.game });
  sel.state.folder = join(f.root, 'missing-folder');
  const res409 = await runCli(['--url', sel.origin]);
  assert.equal(res409.status, 1);
  assert.match(res409.stdout, /status: ERROR http=409 selection/);
  assert.match(res409.stdout, /udp-stats: sessions=0/);
  assert.match(res409.stdout, /result: failed/);

  // Allocate and immediately close an ephemeral loopback port to get an unreachable port.
  const closed = createServer();
  closed.listen(0, '127.0.0.1');
  await once(closed, 'listening');
  const deadPort = closed.address().port;
  await new Promise(resolve => closed.close(resolve));
  const resDead = await runCli(['--port', String(deadPort), '--timeout', '500', '--json']);
  assert.equal(resDead.status, 1);
  const parsedDead = JSON.parse(resDead.stdout);
  assert.equal(parsedDead.ok, false);
  assert.equal(parsedDead.status.httpStatus, null);
  assert.equal(parsedDead.udpStats.httpStatus, null);
});

test('refuses redirects and malformed payloads without following redirects', async t => {
  let hitEvil = false;
  const server = createServer((req, res) => {
    if (req.url === STATUS_PATH) {
      res.writeHead(302, { Location: 'http://evil.example/steal' });
      res.end();
      return;
    }
    if (req.url === UDP_STATS_PATH) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ activeSessions: -1, extra: 'nope' }));
      return;
    }
    hitEvil = true;
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;

  const report = await collectDiagnostics(origin);
  assert.equal(hitEvil, false);
  assert.equal(report.ok, false);
  assert.deepEqual(report.status, { ok: false, httpStatus: 302, error: 'redirect' });
  assert.deepEqual(report.udpStats, { ok: false, httpStatus: 200, error: 'invalid udpStats.activeSessions' });
});
