// Who may open the start page from elsewhere: a visit in a tab of its own, and nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from '../server.js';

const visit = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, cross = { ...visit, 'sec-fetch-site': 'cross-site' };

async function start(t) {
  const appDir = mkdtempSync(join(tmpdir(), 'visit-'));
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default 1');
  writeFileSync(join(appDir, 'SwgClient.wasm'), '\0asm\x01\0\0\0');
  const server = gateway(undefined, undefined, { native: { appDir } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => {
    await new Promise(r => { server.close(r); server.closeAllConnections?.(); });
    rmSync(appDir, { recursive: true, force: true });
  });
  const { port } = server.address();
  return (method, path, headers, body) => new Promise((done, fail) => {
    const q = request({ host: '127.0.0.1', port, method, path, agent: false, headers }, r => {
      const parts = [];
      r.on('data', d => parts.push(d));
      r.on('end', () => done({ status: r.statusCode, headers: r.headers, body: Buffer.concat(parts).toString('latin1') }));
    });
    q.on('error', fail);
    q.end(body);
  });
}

test('a visit from anywhere gets the start page', async t => {
  const ask = await start(t);
  // Reload on the browser's error page and a link elsewhere say cross-site, F5 same-origin, a typed address none.
  for (const site of ['cross-site', 'same-site', 'same-origin', 'none']) {
    const r = await ask('GET', '/native/', { ...visit, 'sec-fetch-site': site });
    assert.equal(r.status, 200, site);
    assert.match(r.headers['content-type'], /^text\/html/);
    assert.match(r.body, /id="canvas"/);
    assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/);
  }
  // Reload keeps what stands behind the question mark, for example ?perf=1.
  assert.equal((await ask('GET', '/native/?perf=1', cross)).status, 200);
});

test('everything else from another site is still refused', async t => {
  const ask = await start(t);
  const refused = async (method, path, headers, body) =>
    assert.equal((await ask(method, path, headers, body)).status, 403, `${method} ${path} ${JSON.stringify(headers)}`);
  await refused('GET', '/native/', { 'sec-fetch-site': 'cross-site' });
  for (const mode of ['cors', 'no-cors', 'same-origin', 'websocket', 'navigate, navigate'])
    await refused('GET', '/native/', { ...cross, 'sec-fetch-mode': mode });
  for (const dest of ['iframe', 'frame', 'object', 'embed', 'empty', 'script'])
    await refused('GET', '/native/', { ...cross, 'sec-fetch-dest': dest });
  for (const origin of ['http://evil.example', 'null']) await refused('GET', '/native/', { ...cross, origin });
  await refused('GET', '/native/', { ...cross, host: 'play.example' });
  await refused('POST', '/native/', cross, 'x');
  await refused('HEAD', '/native/', cross);
  for (const path of ['/native', '/native/boot.mjs', '/native/SwgClient.wasm', '/native/SwgClient.mjs', '/native/perf', '/native/extra-choice.json', '/native/x'])
    await refused('GET', path, cross);
});
