import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { gateway } from '../server.js';

function startGateway(opts = {}) {
  const srv = gateway(opts.defaults ?? { host: '', port: '' }, undefined);
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({
        server: srv,
        port: addr.port,
        origin: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => srv.close(() => r())),
      });
    });
  });
}

function rawRequest(port, method, path, headers = {}, body = undefined) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

test('/api/parity enforces session auth, origin, fetch-site, duplicate header, and method guards', async () => {
  const gw = await startGateway();
  try {
    const unauth = await rawRequest(gw.port, 'GET', '/api/parity');
    assert.equal(unauth.status, 403);
    assert.deepEqual(JSON.parse(unauth.body), { error: 'session' });

    const crossSite = await rawRequest(gw.port, 'GET', '/api/parity', { 'Sec-Fetch-Site': 'cross-site' });
    assert.equal(crossSite.status, 403);
    assert.deepEqual(JSON.parse(crossSite.body), { error: 'origin' });

    const badOrigin = await rawRequest(
      gw.port,
      'POST',
      '/api/parity',
      { Origin: 'http://evil.invalid', 'Content-Type': 'application/json' },
      JSON.stringify({ kind: 'snapshot' }),
    );
    assert.equal(badOrigin.status, 403);
    assert.deepEqual(JSON.parse(badOrigin.body), { error: 'origin' });

    const dupHeader = await rawRequest(
      gw.port,
      'GET',
      '/api/parity',
      { 'X-World-Session': ['a', 'b'] },
    );
    assert.equal(dupHeader.status, 400);
    assert.deepEqual(JSON.parse(dupHeader.body), { error: 'invalid' });

    const badMethod = await rawRequest(gw.port, 'DELETE', '/api/parity');
    assert.equal(badMethod.status, 404);
    assert.deepEqual(JSON.parse(badMethod.body), { error: 'missing' });
  } finally {
    await gw.close();
  }
});

test('server serves every /parity-*.js static route as text/javascript', async () => {
  const routes = [
    '/parity-character.js',
    '/parity-combat.js',
    '/parity-economy.js',
    '/parity-galaxy.js',
    '/parity-hud.js',
    '/parity-interaction.js',
    '/parity-mount.js',
    '/parity-shell.js',
    '/parity-shortcuts.js',
    '/parity-space.js',
    '/parity-world-env.js',
  ];
  const gw = await startGateway();
  try {
    for (const route of routes) {
      const res = await rawRequest(gw.port, 'GET', route);
      assert.equal(res.status, 200, `${route} expected 200, got ${res.status}`);
      assert.equal(res.headers['content-type'], 'text/javascript', `${route} content-type`);
      assert.ok(res.body.length > 0, `${route} body empty`);
    }
  } finally {
    await gw.close();
  }
});
