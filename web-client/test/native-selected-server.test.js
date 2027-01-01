// Section D #2: Single-target server choice with one-time `/` page token,
// address safety checks, DNS pinning / rebinding defense, mid-session 409 guard,
// and blocked secondary ConnectionServer approval.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';
import { applyLoginTarget } from '../lib/native-app.js';
import { attachUserProfile, checkLaunch, sameLaunch } from '../public/native/boot.mjs';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const STAT_KEYS = ['activeSessions', 'bytesIn', 'bytesOut', 'droppedPackets', 'packetsIn', 'packetsOut', 'rejectedOrigins'];

function makeFixture(t, clientCfg = '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n') {
  const root = mkdtempSync(join(tmpdir(), 'swg-select-srv-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir);
  mkdirSync(gameDir);
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(gameDir, 'client.cfg'), clientCfg);
  const game = {
    status: async () => ({ ready: true, folder: gameDir, edition: 'historical' }),
    requireAssets: async () => ({ edition: 'historical' }),
  };
  return { root, appDir, gameDir, game };
}

async function startServer(t, { defaults = { host: '127.0.0.1', port: 41002 }, game, options = {} }) {
  const server = gateway(defaults, game, options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  const port = server.address().port;
  return { server, port, origin: `http://127.0.0.1:${port}` };
}

function rawHttp(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      method,
      headers: { Host: `127.0.0.1:${port}`, ...headers },
    }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, buf, text: buf.toString('utf8') });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function fetchRootToken(port, headers = {}) {
  const res = await rawHttp(port, '/', {
    headers: {
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      ...headers,
    },
  });
  const match = /<meta name="swg-select-token" content="([0-9a-f]{48})">/.exec(res.text);
  return { res, token: match ? match[1] : null };
}

async function postJson(port, origin, path, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  const res = await rawHttp(port, path, {
    method: 'POST',
    headers: {
      Origin: origin,
      'Sec-Fetch-Site': 'same-origin',
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(body)),
      ...extraHeaders,
    },
    body,
  });
  return { ...res, json: res.text ? JSON.parse(res.text) : null };
}

function clientFrame(payload) {
  const mask = randomBytes(4);
  const head = Buffer.from([0x82, 0x80 | payload.length]);
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  return Buffer.concat([head, mask, body]);
}

function addrHeader(ip, port) {
  const b = Buffer.alloc(6);
  ip.split('.').forEach((n, i) => { b[i] = Number(n); });
  b.writeUInt16BE(port, 4);
  return b;
}

async function openWs(t, port, origin) {
  const key = randomBytes(16).toString('base64');
  const sock = connect(port, '127.0.0.1');
  t.after(() => sock.destroy());
  await once(sock, 'connect');
  sock.write(
    `GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${origin}\r\n` +
    `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  );
  let buf = Buffer.alloc(0);
  await new Promise((resolve, reject) => {
    const onData = d => {
      buf = Buffer.concat([buf, d]);
      if (buf.includes('\r\n\r\n')) {
        sock.off('data', onData);
        const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
        assert.match(buf.toString('latin1'), new RegExp('101[\\s\\S]*' + accept.replace(/[+/]/g, '\\$&')));
        resolve();
      }
    };
    sock.on('data', onData);
    sock.once('error', reject);
  });
  return sock;
}

async function waitFor(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise(r => setTimeout(r, 10));
  }
}

test('unselected default preserves legacy /api/target, config.json, localhost resolve, and 127.x relay', async t => {
  const f = makeFixture(t);
  const { port, origin } = await startServer(t, {
    defaults: { host: '127.0.0.1', port: 41002 },
    game: f.game,
    options: {
      native: {
        appDir: f.appDir,
        resolveHost: async () => [{ address: '127.0.0.1', family: 4 }],
      },
    },
  });

  const targetRes = await rawHttp(port, '/api/target');
  assert.equal(targetRes.status, 200);
  assert.deepEqual(JSON.parse(targetRes.text), { host: '127.0.0.1', port: 41002, native: '/native/' });

  const cfgRes = await rawHttp(port, '/native/config.json', { headers: { Origin: origin } });
  assert.equal(cfgRes.status, 200);
  const cfg = JSON.parse(cfgRes.text);
  assert.equal('selectedServer' in cfg, false);
  assert.equal('udpAllow' in cfg, false);

  const resv = await rawHttp(port, '/native/resolve?name=localhost', { headers: { Origin: origin } });
  assert.equal(resv.status, 200);
  assert.deepEqual(JSON.parse(resv.text), ['127.0.0.1']);

  const relayIp = process.platform === 'darwin' ? '127.0.0.1' : '127.0.0.2'; // macOS configures only 127.0.0.1
  const echo = createSocket('udp4');
  await new Promise(r => echo.bind(0, relayIp, r));
  t.after(() => echo.close());
  echo.on('message', (msg, rinfo) => echo.send(msg, rinfo.port, rinfo.address));

  const ws = await openWs(t, port, origin);
  ws.write(clientFrame(Buffer.concat([addrHeader(relayIp, echo.address().port), Buffer.from('ok')])));
  const reply = await new Promise(resolve => ws.once('data', resolve));
  assert.ok(reply.includes(Buffer.from('ok')));
});

test('one-time token isolation: minted only on / document nav, never /native/, rejects reuse & wrong origin', async t => {
  const f = makeFixture(t);
  const { port, origin } = await startServer(t, {
    defaults: { host: '127.0.0.1', port: 41002 },
    game: f.game,
    options: { native: { appDir: f.appDir } },
  });

  const doc = await fetchRootToken(port);
  assert.equal(doc.res.status, 200);
  assert.ok(doc.token, 'document navigation to / must mint token');
  assert.equal(doc.res.text.includes('/native/'), false, 'GET / must never contain /native/');

  // fetch('/') from /native/ (empty/cors or Referer /native/) must receive NO token.
  const fromFetch = await fetchRootToken(port, { 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors' });
  assert.equal(fromFetch.token, null);
  const fromRef = await fetchRootToken(port, { Referer: `${origin}/native/` });
  assert.equal(fromRef.token, null);

  // Wrong origin fails with 403 origin.
  const badOrigin = await postJson(port, 'http://evil.example', '/api/select-server', {
    token: doc.token,
    target: { host: '203.0.113.10', port: 44453 },
  });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.json.error, 'origin');

  // First use succeeds and returns a fresh nextToken.
  const ok = await postJson(port, origin, '/api/select-server', {
    token: doc.token,
    target: { host: '203.0.113.10', port: 44453 },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.selected.ip, '203.0.113.10');
  assert.ok(ok.json.nextToken);

  // Reusing the spent token fails with 403 token and returns NO nextToken.
  const reused = await postJson(port, origin, '/api/select-server', {
    token: doc.token,
    target: { host: '203.0.113.11', port: 44453 },
  });
  assert.equal(reused.status, 403);
  assert.equal(reused.json.error, 'token');
  assert.equal(reused.json.nextToken, undefined);
});

test('address safety & SWG_UDP_ALLOW ceiling refuse link-local/multicast/broadcast/reserved and public names for private addresses', async t => {
  const f = makeFixture(t);
  let dnsAnswers = [{ address: '10.0.0.9', family: 4 }];
  const { port, origin } = await startServer(t, {
    defaults: { host: '', port: '' },
    game: f.game,
    options: {
      native: { appDir: f.appDir },
      resolveHost: async () => dnsAnswers,
    },
  });

  let { token } = await fetchRootToken(port);
  const blockedIps = [
    '169.254.1.1', '224.0.0.1', '203.0.113.255', '255.255.255.255',
    '0.0.0.1', '240.0.0.1',
  ];
  for (const ip of blockedIps) {
    const r = await postJson(port, origin, '/api/select-server', { token, target: { host: ip, port: 44453 } });
    assert.equal(r.status, 403, `expected 403 for ${ip}`);
    assert.equal(r.json.error, 'blockedAddress', `expected blockedAddress for ${ip}`);
    assert.ok(r.json.message && r.json.message.length > 5, `expected explanatory message for ${ip}`);
    token = r.json.nextToken;
  }

  // Hostname resolving to private IP must be refused with reason.
  const privDns = await postJson(port, origin, '/api/select-server', {
    token,
    target: { host: 'sneaky.example.test', port: 44453 },
  });
  assert.equal(privDns.status, 403);
  assert.equal(privDns.json.reason, 'private');
  token = privDns.json.nextToken;

  // Mixed DNS response containing a private IP must also be refused.
  dnsAnswers = [{ address: '203.0.113.10', family: 4 }, { address: '127.0.0.1', family: 4 }];
  const mixedDns = await postJson(port, origin, '/api/select-server', {
    token,
    target: { host: 'mixed.example.test', port: 44453 },
  });
  assert.equal(mixedDns.status, 403);
  assert.equal(mixedDns.json.reason, 'loopback');
  token = mixedDns.json.nextToken;

  // The player's own computer and home network, typed as an address or a local name: accepted, like the native client.
  dnsAnswers = [{ address: '192.168.1.7', family: 4 }];
  for (const [host, ip] of [['10.0.0.5', '10.0.0.5'], ['172.16.0.5', '172.16.0.5'], ['192.168.1.5', '192.168.1.5'], ['127.0.0.3', '127.0.0.3'],
    ['localhost', '127.0.0.1'], ['server.lan', '192.168.1.7']]) {
    const r = await postJson(port, origin, '/api/select-server', { token, target: { host, port: 44453 } });
    assert.equal(r.status, 200, host);
    assert.deepEqual(r.json.allowedHosts, [ip]);
    token = r.json.nextToken;
  }
  // The bare name of a computer. It means what this computer's own name lookup says; a number is no name.
  for (const host of ['GAMEPC', 'game-pc2']) {
    const r = await postJson(port, origin, '/api/select-server', { token, target: { host, port: 44453 } });
    assert.equal(r.status, 200, host);
    assert.deepEqual(r.json.allowedHosts, ['192.168.1.7']);
    token = r.json.nextToken;
  }
  for (const host of ['0x7f000001', '2130706433', 'game pc', 'a/b', '-pc']) {
    const r = await postJson(port, origin, '/api/select-server', { token, target: { host, port: 44453 } });
    assert.equal(r.status, 400, host);
    token = r.json.nextToken;
  }
  // Another website cannot do it: wrong origin, or no page token.
  const other = await postJson(port, 'http://evil.example.test', '/api/select-server', { token, target: { host: '127.0.0.3', port: 44453 } });
  assert.equal(other.status, 403);
  const tokenless = await postJson(port, origin, '/api/select-server', { token: 'x', target: { host: '127.0.0.3', port: 44453 } });
  assert.equal(tokenless.status, 403);

  // With SWG_UDP_ALLOW set, it acts as a hard ceiling.
  const f2 = makeFixture(t);
  const s2 = await startServer(t, {
    defaults: { host: '', port: '' },
    game: f2.game,
    options: { udpAllow: '198.51.100.10/32', native: { appDir: f2.appDir } },
  });
  let tok2 = (await fetchRootToken(s2.port)).token;
  const denied = await postJson(s2.port, s2.origin, '/api/select-server', {
    token: tok2,
    target: { host: '203.0.113.10', port: 44453 },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.json.reason, 'not-in-allow-list');
  tok2 = denied.json.nextToken;

  const allowed = await postJson(s2.port, s2.origin, '/api/select-server', {
    token: tok2,
    target: { host: '198.51.100.10', port: 44453 },
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.json.selected.ip, '198.51.100.10');
});

test('DNS pinning defeats rebinding, keeps login.cfg in memory only, and /native/cfg/login.cfg reflects target', async t => {
  const f = makeFixture(t, '[ClientGame]\nloginServerAddress0=192.0.2.1\nloginServerPort0=9999\n');
  let dnsAnswers = [{ address: '203.0.113.10', family: 4 }];
  const { port, origin } = await startServer(t, {
    defaults: { host: '', port: '' },
    game: f.game,
    options: {
      native: { appDir: f.appDir },
      resolveHost: async () => dnsAnswers,
    },
  });

  const { token } = await fetchRootToken(port);
  const sel = await postJson(port, origin, '/api/select-server', {
    token,
    target: { host: 'play.example.test', port: 44453 },
  });
  assert.equal(sel.status, 200);
  assert.equal(sel.json.selected.ip, '203.0.113.10');

  // Mutate DNS to simulate DNS rebinding attack.
  dnsAnswers = [{ address: '198.51.100.99', family: 4 }, { address: '127.0.0.1', family: 4 }];
  const resv = await rawHttp(port, '/native/resolve?name=play.example.test', { headers: { Origin: origin } });
  assert.equal(resv.status, 200);
  assert.deepEqual(JSON.parse(resv.text), ['203.0.113.10']);

  // config.json exposes pinned selectedServer and /32 udpAllow.
  const cfg = JSON.parse((await rawHttp(port, '/native/config.json', { headers: { Origin: origin } })).text);
  assert.deepEqual(cfg.selectedServer, { host: '203.0.113.10', port: 44453 });
  assert.deepEqual(cfg.udpAllow, ['203.0.113.10/32']);
  assert.ok(cfg.cfgs.includes('login.cfg'));

  // /native/cfg/login.cfg overrides target in memory; disk client.cfg is untouched.
  const loginCfg = (await rawHttp(port, '/native/cfg/login.cfg', { headers: { Origin: origin } })).text;
  assert.match(loginCfg, /loginServerAddress0=203\.0\.113\.10/);
  assert.match(loginCfg, /loginServerPort0=44453/);
  const diskClientCfg = readFileSync(join(f.gameDir, 'client.cfg'), 'utf8');
  assert.match(diskClientCfg, /loginServerAddress0=192\.0\.2\.1/);

  // applyLoginTarget strips stale loginServer keys cleanly.
  const overridden = applyLoginTarget(new Map([
    ['client.cfg', Buffer.from('[ClientGame]\nloginServerAddress0=1.2.3.4\nloginServerPort0=1234\n', 'latin1')],
  ]), { ip: '203.0.113.10', port: 44453 });
  assert.doesNotMatch(overridden.get('client.cfg').toString('latin1'), /loginServerAddress0=/);
  assert.match(overridden.get('client.cfg').toString('latin1'), /\.include "login\.cfg"/);
});

test('switching server mid-session returns 409 "Leave the game first" and blocked secondary server can be approved once', async t => {
  const f = makeFixture(t);
  const { server, port, origin } = await startServer(t, {
    defaults: { host: '127.0.0.1', port: 41002 },
    game: f.game,
    options: { native: { appDir: f.appDir } },
  });

  let { token } = await fetchRootToken(port);
  const sel = await postJson(port, origin, '/api/select-server', {
    token,
    target: { host: '203.0.113.10', port: 44453 },
  });
  assert.equal(sel.status, 200);
  token = sel.json.nextToken;

  const ws = await openWs(t, port, origin);
  await waitFor(() => server.listening);
  await new Promise(r => setTimeout(r, 30));

  // Switching mid-session must fail closed with 409 "Leave the game first".
  const switched = await postJson(port, origin, '/api/select-server', {
    token,
    target: { host: '203.0.113.99', port: 44453 },
  });
  assert.equal(switched.status, 409);
  assert.equal(switched.json.message, 'Leave the game first');
  token = switched.json.nextToken;

  // Datagram to a separate ConnectionServer IP is blocked & surfaced on GET /api/select-server.
  ws.write(clientFrame(Buffer.concat([addrHeader('198.51.100.20', 44463), Buffer.from('hello')])));
  await waitFor(async () => false, 40).catch(() => {});
  const state = JSON.parse((await rawHttp(port, '/api/select-server', {
    headers: { 'Sec-Fetch-Site': 'same-origin' },
  })).text);
  assert.deepEqual(state.blocked, { ip: '198.51.100.20', port: 44463 });

  // Approving with a bad/reused token fails with 403.
  const badApprove = await postJson(port, origin, '/api/allow-server', {
    token: sel.json.nextToken, // already spent above
    host: '198.51.100.20',
  });
  assert.equal(badApprove.status, 403);

  // Approving with the fresh valid token succeeds and adds that ONE /32.
  const approved = await postJson(port, origin, '/api/allow-server', {
    token,
    host: '198.51.100.20',
  });
  assert.equal(approved.status, 200);
  assert.deepEqual(approved.json.allowedHosts, ['203.0.113.10', '198.51.100.20']);

  const cfg = JSON.parse((await rawHttp(port, '/native/config.json', { headers: { Origin: origin } })).text);
  assert.deepEqual(cfg.udpAllow, ['203.0.113.10/32', '198.51.100.20/32']);

  // udp-stats.json and status.json preserve locked schemas.
  const stats = JSON.parse((await rawHttp(port, '/native/udp-stats.json', { headers: { Origin: origin } })).text);
  assert.deepEqual(Object.keys(stats).sort(), STAT_KEYS);
  const status = JSON.parse((await rawHttp(port, '/native/status.json', { headers: { Origin: origin } })).text);
  assert.equal(Object.keys(status).length, 9);
});

test('boot uses the current installation for login settings with or without a selected server', async () => {
  const baseCfg = {
    ready: true,
    bootId: 'a'.repeat(32),
    edition: 'historical',
    profileNamespace: 'swg-v1-historical-0123456789ab',
    cfgs: ['client.cfg'],
    args: ['--'],
  };
  assert.doesNotThrow(() => checkLaunch(baseCfg));
  assert.throws(() => checkLaunch({ ...baseCfg, selectedServer: { host: '203.0.113.10', port: 44453 } }), /Invalid native selection/);
  const selCfg = { ...baseCfg, cfgs: ['client.cfg', 'login.cfg'], selectedServer: { host: '203.0.113.10', port: 44453 } };
  assert.doesNotThrow(() => checkLaunch(selCfg));
  assert.equal(sameLaunch(selCfg, { ...selCfg }), true);
  assert.equal(sameLaunch(selCfg, { ...selCfg, selectedServer: { host: '203.0.113.11', port: 44453 } }), false);

  let attachedOpts;
  const mod = { SWGUSERFS: { attach: async opts => { attachedOpts = opts; } } };
  for (const config of [baseCfg, selCfg]) {
    const inputs = { 'client.cfg': Uint8Array.of(1) };
    if (config.selectedServer) inputs['login.cfg'] = Uint8Array.of(2);
    await attachUserProfile(mod, config, inputs);
    assert.equal(attachedOpts.ignoreRootConfigs, true);
    assert.equal(attachedOpts.inputs, inputs);
    assert.deepEqual(Object.keys(attachedOpts.inputs), config.cfgs);
  }
});

test('Commit D3b red-team fixes: .255 broadcast, defaultHost DNS bypass, blocked clobber, aborted select, and applyLoginTarget precedence', async t => {
  const f = makeFixture(t);
  let dnsAnswers = [];
  let resolveHook;
  const { server, port, origin } = await startServer(t, {
    defaults: { host: '127.0.0.1', port: 41002 },
    game: f.game,
    options: {
      native: { appDir: f.appDir },
      resolveHost: async host => {
        if (resolveHook) return resolveHook(host);
        return dnsAnswers;
      },
    },
  });

  // 1. .255 subnet broadcast addresses must be refused as 'broadcast' (both direct and via DNS).
  let { token } = await fetchRootToken(port);
  for (const ip of ['192.168.1.255', '10.0.0.255', '127.0.0.255']) {
    const r = await postJson(port, origin, '/api/select-server', { token, target: { host: ip, port: 44453 } });
    assert.equal(r.status, 403, `expected 403 for ${ip}`);
    assert.equal(r.json.error, 'blockedAddress');
    assert.equal(r.json.reason, 'broadcast', `expected broadcast reason for ${ip}`);
    token = r.json.nextToken;
  }

  // 2. DNS resolving to 169.254.1.1, 224.0.0.1, or 192.168.1.255 must return 403 blockedAddress (not 400 invalidServer).
  for (const [ip, reason] of [['169.254.1.1', 'link-local'], ['224.0.0.1', 'multicast'], ['192.168.1.255', 'broadcast']]) {
    dnsAnswers = [{ address: ip, family: 4 }];
    const r = await postJson(port, origin, '/api/select-server', { token, target: { host: 'bad.example.test', port: 44453 } });
    assert.equal(r.status, 403, `expected 403 for DNS -> ${ip}`);
    assert.equal(r.json.error, 'blockedAddress');
    assert.equal(r.json.reason, reason, `expected ${reason} for DNS -> ${ip}`);
    token = r.json.nextToken;
  }

  // 3. With defaultHost=127.0.0.1 and no SWG_UDP_ALLOW:
  //    DNS resolving to 127.0.0.1 or mixed [203.0.113.10, 127.0.0.1] must be refused.
  dnsAnswers = [{ address: '127.0.0.1', family: 4 }];
  const dnsLoop = await postJson(port, origin, '/api/select-server', { token, target: { host: 'rebind.example.test', port: 44453 } });
  assert.equal(dnsLoop.status, 403);
  assert.equal(dnsLoop.json.reason, 'loopback');
  token = dnsLoop.json.nextToken;

  dnsAnswers = [{ address: '203.0.113.10', family: 4 }, { address: '127.0.0.1', family: 4 }];
  const dnsMixed = await postJson(port, origin, '/api/select-server', { token, target: { host: 'mixed.example.test', port: 44453 } });
  assert.equal(dnsMixed.status, 403);
  assert.equal(dnsMixed.json.reason, 'loopback');
  token = dnsMixed.json.nextToken;

  //    Literal defaults.host (127.0.0.1) is still allowed.
  const litDefault = await postJson(port, origin, '/api/select-server', { token, target: { host: '127.0.0.1', port: 41002 } });
  assert.equal(litDefault.status, 200);
  assert.equal(litDefault.json.selected.ip, '127.0.0.1');
  token = litDefault.json.nextToken;

  // 4. Aborted POST /api/select-server during DNS lookup must NOT commit selectedServer.
  const clearRes = await postJson(port, origin, '/api/select-server', { token, clear: true });
  assert.equal(clearRes.status, 200);
  token = clearRes.json.nextToken;

  let releaseDns;
  let dnsStarted;
  const startedPromise = new Promise(r => { dnsStarted = r; });
  resolveHook = () => new Promise(resolve => {
    dnsStarted();
    releaseDns = () => resolve([{ address: '203.0.113.55', family: 4 }]);
  });
  const body = JSON.stringify({ token, target: { host: 'slow.example.test', port: 44453 } });
  const abortReq = httpRequest({
    host: '127.0.0.1',
    port,
    path: '/api/select-server',
    method: 'POST',
    headers: {
      Host: `127.0.0.1:${port}`,
      Origin: origin,
      'Sec-Fetch-Site': 'same-origin',
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(body)),
    },
  });
  abortReq.on('error', () => {});
  abortReq.write(body);
  abortReq.end();
  await startedPromise;
  abortReq.destroy();
  await new Promise(r => setTimeout(r, 20));
  releaseDns();
  await new Promise(r => setTimeout(r, 30));
  resolveHook = undefined;

  const afterAbort = JSON.parse((await rawHttp(port, '/api/select-server', {
    headers: { 'Sec-Fetch-Site': 'same-origin' },
  })).text);
  assert.equal(afterAbort.selected, null);

  // 5. Select a public server; unapprovable IPs (224.0.0.1, 169.254.1.1, 127.0.0.1) must not clobber lastBlocked.
  token = (await fetchRootToken(port)).token;
  const selPub = await postJson(port, origin, '/api/select-server', { token, target: { host: '203.0.113.10', port: 44453 } });
  assert.equal(selPub.status, 200);
  token = selPub.json.nextToken;

  const ws = await openWs(t, port, origin);
  await waitFor(() => server.listening);
  ws.write(clientFrame(Buffer.concat([addrHeader('198.51.100.20', 44463), Buffer.from('a')])));
  await waitFor(async () => false, 30).catch(() => {});
  // Now send unapprovable destinations via UDP relay and /native/resolve.
  ws.write(clientFrame(Buffer.concat([addrHeader('224.0.0.1', 44463), Buffer.from('b')])));
  ws.write(clientFrame(Buffer.concat([addrHeader('169.254.1.1', 44463), Buffer.from('c')])));
  ws.write(clientFrame(Buffer.concat([addrHeader('127.0.0.1', 44463), Buffer.from('d')])));
  dnsAnswers = [{ address: '127.0.0.1', family: 4 }];
  await rawHttp(port, '/native/resolve?name=evil-conn.example.test', { headers: { Origin: origin } });
  await waitFor(async () => false, 30).catch(() => {});

  const state = JSON.parse((await rawHttp(port, '/api/select-server', {
    headers: { 'Sec-Fetch-Site': 'same-origin' },
  })).text);
  assert.deepEqual(state.blocked, { ip: '198.51.100.20', port: 44463 });
  // The page gets the last refused one, to explain why the game does not connect.
  assert.equal(state.refused.ip, '127.0.0.1');
  assert.equal(state.refused.reason, 'loopback');

  // POST /api/allow-server refuses 127.0.0.1 even though defaultHost is 127.0.0.1.
  const allowLoop = await postJson(port, origin, '/api/allow-server', { token, host: '127.0.0.1' });
  assert.equal(allowLoop.status, 409);

  // 6. applyLoginTarget strips NUL bytes and moves .include "login.cfg" to the END of client.cfg.
  const overridden = applyLoginTarget(new Map([
    ['client.cfg', Buffer.from('.include "login.cfg"\n.include "user.cfg"\nloginServerAddress0=1.2.3.4\0\n', 'latin1')],
  ]), { ip: '203.0.113.10', port: 44453 });
  const clientOut = overridden.get('client.cfg').toString('latin1');
  assert.equal(clientOut.includes('\0'), false);
  assert.equal(clientOut.match(/\.include "login\.cfg"/g)?.length, 1);
  assert.ok(clientOut.trimEnd().endsWith('.include "login.cfg"'));
  assert.doesNotMatch(clientOut, /loginServerAddress0=/);
});

test('Commit D3c residual fixes: .255/32 allowlist, allow-server 400/busy, preserve UDP port on resolve, malformed DNS, style isolation', async t => {
  const { parseRelayAllowList, relayAllowed } = await import('../lib/udp-relay.js');
  // 1. parseRelayAllowList rejects .255/32 directed broadcasts while keeping relayAllowed contract.
  for (const bad of ['203.0.113.255/32', '192.168.1.255/32', '10.0.0.255/32', '127.0.0.255/32']) {
    assert.throws(() => parseRelayAllowList(bad), /SWG_UDP_ALLOW/, `expected throw for ${bad}`);
  }
  assert.equal(relayAllowed('127.255.255.255'), true);

  const f = makeFixture(t);
  let resolveHook;
  const { server, port, origin } = await startServer(t, {
    defaults: { host: '127.0.0.1', port: 41002 },
    game: f.game,
    options: {
      native: { appDir: f.appDir },
      resolveHost: async host => (resolveHook ? resolveHook(host) : []),
    },
  });

  // 2. POST /api/allow-server returns 400 invalid for non-validHost values.
  let { token } = await fetchRootToken(port);
  for (const badHost of ['192.168.1.255', '169.254.1.1', 'not-an-ip']) {
    const r = await postJson(port, origin, '/api/allow-server', { token, host: badHost });
    assert.equal(r.status, 400, `expected 400 for ${badHost}`);
    assert.equal(r.json.error, 'invalid');
    token = r.json.nextToken;
  }

  // 3. POST /api/allow-server returns 409 busy while POST /api/select-server DNS is in flight.
  const tokA = token;
  const tokB = (await fetchRootToken(port)).token;
  let dnsStarted, releaseDns;
  const started = new Promise(r => { dnsStarted = r; });
  resolveHook = () => new Promise(resolve => {
    dnsStarted();
    releaseDns = () => resolve([{ address: '203.0.113.10', family: 4 }]);
  });
  const selPromise = postJson(port, origin, '/api/select-server', { token: tokA, target: { host: 'slow2.example.test', port: 44453 } });
  await started;
  const busyAllow = await postJson(port, origin, '/api/allow-server', { token: tokB, host: '198.51.100.20' });
  assert.equal(busyAllow.status, 409);
  assert.equal(busyAllow.json.error, 'busy');
  releaseDns();
  const selDone = await selPromise;
  assert.equal(selDone.status, 200);
  resolveHook = undefined;

  // 4. Same-IP /native/resolve after UDP block preserves recorded port (not zeroed to 0).
  const ws = await openWs(t, port, origin);
  await waitFor(() => server.listening);
  ws.write(clientFrame(Buffer.concat([addrHeader('198.51.100.20', 44463), Buffer.from('p')])));
  await waitFor(async () => false, 30).catch(() => {});
  resolveHook = async () => [{ address: '198.51.100.20', family: 4 }];
  await rawHttp(port, '/native/resolve?name=game.example.test', { headers: { Origin: origin } });
  const state = JSON.parse((await rawHttp(port, '/api/select-server', {
    headers: { 'Sec-Fetch-Site': 'same-origin' },
  })).text);
  assert.deepEqual(state.blocked, { ip: '198.51.100.20', port: 44463 });

  // 5. Malformed non-IPv4 DNS entry returns 400 invalidServer (not 403 blockedAddress).
  ws.destroy();
  await new Promise(r => setTimeout(r, 30));
  const tokClear = (await fetchRootToken(port)).token;
  const cleared = await postJson(port, origin, '/api/select-server', { token: tokClear, clear: true });
  assert.equal(cleared.status, 200);
  resolveHook = async () => [{ address: 'not-an-ip', family: 4 }];
  const badDns = await postJson(port, origin, '/api/select-server', { token: cleared.json.nextToken, target: { host: 'bad-dns.example.test', port: 44453 } });
  assert.equal(badDns.status, 400);
  assert.equal(badDns.json.error, 'invalidServer');

  // 6. applyLoginTarget strips \v/\f-separated keys and trailing .include lines.
  const out = applyLoginTarget(new Map([
    ['client.cfg', Buffer.from('.include "login.cfg"trailing\nloginServerAddress0\v=1.2.3.4\nloginServerPort0\f=9999\n.include "user.cfg"\n', 'latin1')],
  ]), { ip: '203.0.113.10', port: 44453 }).get('client.cfg').toString('latin1');
  assert.doesNotMatch(out, /loginServer(?:Address|Port)/);
  assert.ok(out.trimEnd().endsWith('.include "login.cfg"'));

  // 7. public/style.css contains balanced braces and zero '/native/' substrings.
  const cssRes = await rawHttp(port, '/style.css');
  assert.equal(cssRes.status, 200);
  assert.equal(cssRes.text.includes('/native/'), false);
  const opens = (cssRes.text.match(/\{/g) || []).length;
  const closes = (cssRes.text.match(/\}/g) || []).length;
  assert.equal(opens, closes);
});

test('dedicated Classic launcher skips credential transfer and filters all automatic login paths in memory', async t => {
  const source = '.include "login.cfg"\n[Station]\nsessionId="fixture-station-key"\nstationId=999\n' +
    '[ClientGame]\nloginClientID="fixture-user" & loginServerPort0=44453\n' +
    'loginClientPassword="fixture&password;#body" & skipIntro=1\n' +
    'autoConnectToLoginServer=true & autoConnectToCentralServer=true\n' +
    'autoConnectToGameServer=true & nextAutoConnectToGameServer=true\n' +
    'avatarName="fixture-avatar"\n';
  const f = makeFixture(t, source);
  f.game.status = async () => ({ ready:true, folder:f.gameDir, edition:'source' });
  f.game.requireAssets = async () => ({ edition:'source' });
  const login = '[Station]\nsession\u0000ID=fixture-legacy\n[ClientGame]\nloginServerAddress0=127.0.0.1\n';
  writeFileSync(join(f.gameDir,'login.cfg'), login);
  // Launch the actual Source configuration path. The historical reader
  // deliberately omits compound login settings before manual sign-in runs.
  const { port,origin } = await startServer(t,{game:f.game,options:{native:{appDir:f.appDir,sharedGpu:true,followGame:true}}});
  const target = JSON.parse((await rawHttp(port,'/api/target')).text);
  assert.equal(target.native,'/native/multi.html');
  assert.equal(target.sharedGpu,true);
  for (const body of [{username:'Fixture',password:'filler'},{take:true}])
    assert.equal((await postJson(port,origin,'/api/native-sign-in',body)).status,404);
  const get = async name => {
    const res = await rawHttp(port,'/native/'+name,{headers:{Origin:origin}});
    assert.equal(res.status,200);
    return res.text;
  };
  const cfg=JSON.parse(await get('config.json'));
  assert.equal(cfg.edition,'source');
  assert.ok(cfg.cfgs.includes('login.cfg'));
  assert.equal(cfg.sharedGpu,true);
  const client=await get('cfg/client.cfg');
  assert.doesNotMatch(client,/fixture|loginClient|sessionId|stationId|autoConnect|avatarName|password/i);
  assert.match(client,/loginServerPort0=44453/);
  assert.match(client,/skipIntro=1/);
  assert.doesNotMatch(await get('cfg/login.cfg'),/fixture/);
  assert.equal(readFileSync(join(f.gameDir,'client.cfg'),'utf8'),source);
  assert.equal(readFileSync(join(f.gameDir,'login.cfg'),'utf8'),login);
  const sel = await postJson(port,origin,'/api/select-server',{
    token:(await fetchRootToken(port)).token, target:{host:'127.0.0.1',port:44455}});
  assert.equal(sel.status,200);
  await get('config.json');
  const updated = await get('cfg/login.cfg');
  assert.match(updated,/loginServerPort0=44455/);
  assert.doesNotMatch(updated,/fixture|sessionId/i);
  assert.equal(readFileSync(join(f.gameDir,'login.cfg'),'utf8'),login);
});

test('a second shared launcher reuses the active choice without resetting or redirecting open sessions', async t => {
  const f=makeFixture(t);
  const {port,origin}=await startServer(t,{game:f.game,options:{native:{appDir:f.appDir,sharedGpu:true}}});
  const post = async data => postJson(port,origin,'/api/select-server',{token:(await fetchRootToken(port)).token,...data});
  const target={host:'127.0.0.1',port:44453};
  assert.equal((await post({target})).status,200);
  const cfg=async()=>JSON.parse((await rawHttp(port,'/native/config.json',{headers:{Origin:origin}})).text);
  const first=await cfg();
  const one=await openWs(t,port,origin), two=await openWs(t,port,origin);
  const stats=async()=>JSON.parse((await rawHttp(port,'/native/udp-stats.json',{headers:{Origin:origin}})).text);
  assert.equal((await stats()).activeSessions,2);
  assert.equal((await post({target})).status,200);
  assert.equal((await post({target,token:'invalid'})).status,403);
  assert.equal((await post({target:{...target,port:44455}})).status,409);
  assert.equal((await post({clear:true})).status,409);
  assert.equal((await postJson(port,origin,'/api/game-files',{action:'recheck'})).status,409);
  assert.equal((await cfg()).bootId,first.bootId);
  assert.equal((await stats()).activeSessions,2);
  assert.equal(one.destroyed,false);
  assert.equal(two.destroyed,false);
});
