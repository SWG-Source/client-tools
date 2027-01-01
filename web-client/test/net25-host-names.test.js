import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { get } from 'node:http';
import { gateway } from '../server.js';
import { destination, resolveDestination } from '../lib/destination.js';
import { validHost, validHostName } from '../public/endpoint.js';

test('NET-25: validHostName accepts conventional DNS names and nothing else', () => {
  for (const ok of ['login.example.org', 'SWG.Example.com', 'a-b.example.net', 'login.example.org.', 'x1.y2.example'])
    assert.equal(validHostName(ok), true, ok);
  for (const bad of ['', 'localhost', '1.2.3.4', 'login', '-bad.example.org', 'bad-.example.org', 'a..b.org',
    'login.example.123', 'login_ex.example.org', 'http://login.example.org', 'login.example.org:44453',
    'a'.repeat(64) + '.org', ('a'.repeat(60) + '.').repeat(5) + 'org', ' login.example.org', null, 7])
    assert.equal(validHostName(bad), false, String(bad));
  // Numeric validation is unchanged.
  assert.equal(validHost('login.example.org'), false);
});

test('NET-25: destination accepts a name; resolveDestination turns it into one acceptable IPv4 address', async () => {
  assert.deepEqual(destination(null, { host: 'login.example.org', port: 44453 }), { host: 'login.example.org', port: 44453 });
  const calls = [];
  const lookup = async (name, opts) => { calls.push([name, opts]); return [{ address: '0.0.0.0' }, { address: '203.0.113.7' }, { address: '203.0.113.8' }]; };
  assert.deepEqual(await resolveDestination({ host: 'Login.Example.org.', port: 44453 }, lookup), { host: '203.0.113.7', port: 44453 });
  assert.deepEqual(calls, [['login.example.org', { family: 4, all: true }]]);
  // Numeric hosts are not looked up.
  assert.deepEqual(await resolveDestination({ host: '203.0.113.9', port: 1 }, () => assert.fail('no lookup')), { host: '203.0.113.9', port: 1 });
  // An answer without an acceptable address is invalidServer.
  await assert.rejects(resolveDestination({ host: 'login.example.org', port: 1 },
    async () => [{ address: '224.0.0.1' }, { address: '169.254.1.1' }, { address: '203.0.113.255' }], 50), { code: 'invalidServer' });
  // No answer: the name is unknown, has no address, or nothing came in time.
  for (const bad of [
    async () => { throw Object.assign(Error('ENOTFOUND'), { code: 'ENOTFOUND' }); },
    async () => [],
    () => new Promise(() => {}),
  ]) await assert.rejects(resolveDestination({ host: 'login.example.org', port: 1 }, bad, 50), { code: 'nameNotFound' });
  await assert.rejects(resolveDestination({ host: 'not a name', port: 1 }, async () => []), { code: 'invalidServer' });
});

test('NET-25: the gateway resolves a typed host name before the login exchange', async t => {
  const names = [];
  const server = gateway({ host: '', port: '' }, undefined, {
    resolveHost: async name => { names.push(name); return [{ address: '224.0.0.9' }]; },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const r = await fetch(origin + '/api/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, 'Sec-Fetch-Site': 'same-origin' },
    body: JSON.stringify({ server: { host: 'login.example.org', port: 44453 } }),
  });
  assert.equal(r.status, 400);
  assert.deepEqual(await r.json(), { error: 'invalidServer' });
  assert.deepEqual(names, ['login.example.org']);
});

test('NET-25: resolveDestination enforces own host, timeoutMs bounds, IPv4 pre-check, and catches throwing accept', async () => {
  const okLookup = async () => [{ address: '203.0.113.10', family: 4 }];

  // Own-property target.host check blocks null, arrays, and prototype-inherited host.
  for (const badTarget of [
    null,
    undefined,
    [],
    Object.create({ host: '203.0.113.10', port: 44453 }),
    Object.create({ host: 'login.example.org', port: 44453 }),
  ]) {
    await assert.rejects(resolveDestination(badTarget, okLookup), { code: 'invalidServer' });
  }

  // Invalid timeoutMs values rejected.
  for (const badTimeout of [0, -1, NaN, Infinity, -Infinity, '3000', null, 60_001]) {
    await assert.rejects(resolveDestination({ host: 'login.example.org', port: 44453 }, okLookup, badTimeout), { code: 'invalidServer' });
  }

  // Throwing accept converts to LoginError('invalidServer') on both direct IPv4 and DNS paths.
  const boom = () => { throw new Error('accept failed'); };
  await assert.rejects(resolveDestination({ host: '203.0.113.10', port: 44453 }, okLookup, 3000, boom), { code: 'invalidServer' });
  await assert.rejects(resolveDestination({ host: 'login.example.org', port: 44453 }, okLookup, 3000, boom), { code: 'invalidServer' });

  // Malformed / non-IPv4 / inherited-address DNS candidates fail before invoking accept.
  for (const badRow of ['not-an-ip', { family: 4 }, Object.create({ address: '203.0.113.10', family: 4 })]) {
    let called = false;
    await assert.rejects(
      resolveDestination({ host: 'login.example.org', port: 44453 }, async () => [badRow], 3000, () => { called = true; return true; }),
      { code: 'invalidServer' },
    );
    assert.equal(called, false);
  }

  // Valid IPv4 syntax blocked by validHost still invokes accept (for 403 classification) and still fails even if accept returns true.
  const seen = [];
  await assert.rejects(
    resolveDestination({ host: 'login.example.org', port: 44453 }, async () => [{ address: '169.254.1.1', family: 4 }], 3000, ip => { seen.push(ip); return true; }),
    { code: 'invalidServer' },
  );
  assert.deepEqual(seen, ['169.254.1.1']);
});

test('a server name that does not exist is told as that, by both ways to ask for a server', async t => {
  const server = gateway({ host: '', port: '' }, undefined, {
    resolveHost: async () => { throw Object.assign(Error('ENOTFOUND'), { code: 'ENOTFOUND' }); },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const post = async (path, body) => {
    const r = await fetch(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, 'Sec-Fetch-Site': 'same-origin' }, body: JSON.stringify(body) });
    return [r.status, (await r.json()).error];
  };
  const [res] = await once(get(origin + '/', { headers: { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'none' } }), 'response');
  const page = Buffer.concat(await res.toArray()).toString();
  const token = /<meta name="swg-select-token" content="([0-9a-f]{48})">/.exec(page)[1];
  const target = { host: 'no-such-name.example.org', port: 44453 };
  assert.deepEqual(await post('/api/check', { target }), [400, 'nameNotFound']);
  assert.deepEqual(await post('/api/select-server', { token, target }), [400, 'nameNotFound']);
  // The page has its own words for it in both places, and they do not ask for what was typed already.
  const said = [...readFileSync(new URL('../public/client.js', import.meta.url), 'utf8').matchAll(/^  nameNotFound: '(.*)',$/gm)].map(m => m[1]);
  assert.equal(said.length, 2);
  for (const words of said) { assert.match(words, /name was not found/); assert.doesNotMatch(words, /host name/); }
});
