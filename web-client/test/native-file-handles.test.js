// Every file the gateway opens for an answer is closed again, wherever the browser breaks off or a read fails.
// Each open, stat, read and close of a file is a step; the request is made once per step, and exactly there the
// connection is cut, or the step fails. What stays open afterwards may only be the archive kept for the next read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const live = new Set(), realOpen = fsp.open;
let root = '', steps = 0, at = null;
async function step() { const mine = ++steps; if (at) await at(mine); }
fsp.open = async (path, ...rest) => {
  if (!root || !String(path).startsWith(root)) return realOpen(path, ...rest);
  await step();
  const handle = await realOpen(path, ...rest), close = handle.close.bind(handle);
  live.add(handle); handle.where = String(path);
  handle.close = () => close().then(v => { live.delete(handle); return v; });
  try { await step(); } catch (error) { await handle.close(); throw error; }
  for (const name of ['stat', 'read']) { const real = handle[name].bind(handle); handle[name] = async (...a) => { await step(); const v = await real(...a); await step(); return v; }; }
  return handle;
};
syncBuiltinESMExports();
const { gateway } = await import('../server.js');

const sha = b => createHash('sha256').update(b).digest('hex');
async function setup(t) {
  root = mkdtempSync(join(tmpdir(), 'handles-'));
  const app = join(root, 'app'), folder = join(root, 'game'), toc = Buffer.alloc(200_000, 7); toc.write('TOCS');
  mkdirSync(app); mkdirSync(folder);
  writeFileSync(join(app, 'SwgClient.mjs'), 'export default 1;'); writeFileSync(join(app, 'SwgClient.wasm'), Buffer.alloc(3_000_000, 1));
  writeFileSync(join(folder, 'sku0_client.toc'), toc); writeFileSync(join(folder, 'client.cfg'), '[Client]\n');
  writeFileSync(join(app, 'indices.json'), JSON.stringify([{ name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha(toc) }]));
  const running = new Set(), errors = [], note = e => errors.push(e); process.on('uncaughtException', note); process.on('unhandledRejection', note);
  t.after(async () => {
    at = null; for (const s of running) await s.stop();
    for (const h of live) await h.close();
    process.off('uncaughtException', note); process.off('unhandledRejection', note); rmSync(root, { recursive: true, force: true });
  });
  const start = async () => {
    const game = { status: async () => ({ ready: true, folder, edition: 'historical' }), assets: { resource: async () => null } };
    const server = gateway({ host: '127.0.0.1', port: 41002 }, game, { native: { appDir: app } }).listen(0, '127.0.0.1'); await once(server, 'listening');
    let res; server.prependListener('request', (q, r) => { res = r; });
    const run = { port: server.address().port, res: () => res, stop: async () => { running.delete(run); server.closeAllConnections(); server.close(); await once(server, 'close'); } };
    running.add(run); return run;
  };
  return { start, errors };
}
const settle = async done => { for (let i = 0; i < 400 && !done(); i++) await new Promise(f => setTimeout(f, 5)); return done(); };
// One request over a real connection; resolves with the whole answer, or when the connection is gone.
function ask(port, path, headers = {}) {
  const socket = connect(port, '127.0.0.1'), parts = [];
  socket.on('error', () => {}); socket.on('data', b => parts.push(b));
  socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n` + Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('') + '\r\n');
  return { socket, answer: once(socket, 'close').then(() => { const b = Buffer.concat(parts), i = b.indexOf('\r\n\r\n'); return { status: Number(b.toString('latin1', 9, 12)), head: b.toString('latin1', 0, i), body: b.subarray(i + 4) }; }) };
}

test('no file stays open when the browser breaks off, or a read fails, at any step', async t => {
  const { start, errors } = await setup(t); let cases = 0;
  // A new file time: the program is read through for its tag again, during the request.
  let clock = 1; const fresh = async () => { await settle(() => ![...live].some(h => h.where.endsWith('.wasm'))); for (const n of ['wasm', 'mjs']) utimesSync(join(root, 'app/SwgClient.' + n), ++clock, clock); };
  const range = { 'X-SWG-Archive': 'range-v1' };
  const kinds = [
    ['game program', async () => ['/native/SwgClient.wasm', {}]],
    ['small program file', async () => ['/native/SwgClient.mjs', {}]],
    ['game program the browser has', async port => ['/native/SwgClient.wasm', { 'If-None-Match': /ETag: (\S+)/i.exec((await ask(port, '/native/SwgClient.wasm').answer).head)[1] }], 304],
    ['small archive range', async port => ['/native/archive/' + JSON.parse((await ask(port, '/native/archive/manifest', range).answer).body).files[0].id, { ...range, Range: 'bytes=5-90' }], 206],
    ['large archive range', async port => ['/native/archive/' + JSON.parse((await ask(port, '/native/archive/manifest', range).answer).body).files[0].id, { ...range, Range: 'bytes=0-150000' }], 206],
  ];
  for (const [name, request, status = 200] of kinds) {
    // Undisturbed first: how many steps are there?
    let s = await start(), [path, headers] = await request(s.port); await fresh();
    steps = 0; assert.equal((await ask(s.port, path, headers).answer).status, status, name); const count = steps; assert.ok(count >= 4, `${name}: ${count} steps`); await s.stop();
    assert.ok(await settle(() => !live.size), `${name}: open after an ordinary answer and stop: ${[...live].map(h => h.where)}`);
    for (const how of ['gone', 'fails']) for (let k = 1; k <= count; k++) {
      s = await start(); [path, headers] = await request(s.port); await fresh();
      steps = 0; let a; const hit = Promise.withResolvers();
      at = async mine => {
        if (mine !== k) return;
        hit.resolve();
        if (how === 'fails') throw Object.assign(Error('EIO'), { code: 'EIO' });
        const res = s.res(); a.socket.destroy(); if (!res.closed) await once(res, 'close');
      };
      a = ask(s.port, path, headers); await Promise.race([hit.promise, a.answer]); await a.answer; at = null;
      const left = () => [...live].filter(h => !h.where.endsWith('sku0_client.toc'));
      assert.ok(await settle(() => !left().length), `${name}, ${how} at step ${k} of ${count}: still open: ${left().map(h => h.where)}`);
      assert.ok([...live].length <= 1, `${name}, ${how} at step ${k}: more than the one kept archive`);
      const next = await ask(s.port, path, headers).answer; assert.equal(next.status, status, `${name}, ${how} at step ${k}: the next request`);
      await s.stop(); assert.ok(await settle(() => !live.size), `${name}, ${how} at step ${k}: open after stop: ${[...live].map(h => h.where)}`);
      cases++;
    }
  }
  assert.deepEqual(errors, []); t.diagnostic(`${cases} breaks`);
});

test('a browser that stops reading and then leaves leaves no file open', async t => {
  const { start, errors } = await setup(t); writeFileSync(join(root, 'app/SwgClient.wasm'), Buffer.alloc(48 << 20, 1));
  const s = await start(); await settle(() => !live.size); assert.equal(live.size, 0);
  const { socket } = ask(s.port, '/native/SwgClient.wasm'); await once(socket, 'data'); socket.pause();
  let before = -1; await settle(() => { const same = steps === before; before = steps; return same && live.size > 0; });
  assert.equal(live.size, 1, 'the answer waits with its file open');
  socket.destroy(); assert.ok(await settle(() => !live.size), 'still open');
  await s.stop(); assert.deepEqual(errors, []);
});
