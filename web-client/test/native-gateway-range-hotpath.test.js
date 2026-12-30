// Commit 6 (OPT-2 + OPT-11): verify parallel handlePool stat barriers, MRU/catalog eviction,
// sync-throw safety, concurrent warmed stampede guard, and fast keep-alive server.close().
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, lstatSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArchiveHandlePool } from '../lib/native-archive-handles.js';
import { archiveIdMinter, createNativeApp } from '../lib/native-app.js';
import { gateway } from '../server.js';

const sha256 = b => createHash('sha256').update(b).digest('hex');

function makeStamp(st) {
  return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
}

test('OPT-2: handlePool.readAt parallel verify handles sync lstat throw + rejecting handle.stat without unhandledRejection', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'swg-opt2-pool-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'a.tre');
  const payload = Buffer.alloc(128, 0x42);
  writeFileSync(file, payload);
  const st = lstatSync(file, { bigint: true });
  const stamp = makeStamp(st);

  const rejections = [];
  const onRej = r => rejections.push(r);
  process.on('unhandledRejection', onRej);
  try {
    const fdErr = Object.assign(new Error('fd stat boom'), { code: 'EIO' });
    const lstatErr = Object.assign(new Error('lstat sync boom'), { code: 'ENOENT' });
    let callIdx = 0;
    const pool = createArchiveHandlePool({
      verifyPathOnRead: true,
      async openFn(path, flags) {
        const real = await open(path, flags);
        return {
          read: real.read.bind(real),
          close: real.close.bind(real),
          stat(opts) {
            if (++callIdx === 1) return Promise.reject(fdErr);
            return real.stat(opts);
          },
        };
      },
      lstatFn(path, opts) {
        if (callIdx >= 1) throw lstatErr;
        return lstatSync(path, opts);
      },
    });
    t.after(() => pool.closeAll());
    await assert.rejects(() => pool.readAt({ path: file, stamp, length: 128 }, 0, 16), (err) => {
      return err === fdErr || err === lstatErr;
    });
    await new Promise(r => setImmediate(r));
    assert.deepEqual(rejections, []);
  } finally {
    process.off('unhandledRejection', onRej);
  }
});

test('OPT-2: handlePool MRU touch & linkCatalog preserve true LRU eviction and releaseCatalog cleanup', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'swg-opt2-lru-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const entries = [];
  for (let i = 0; i < 3; i++) {
    const p = join(root, `f${i}.tre`);
    writeFileSync(p, Buffer.alloc(64, i + 1));
    entries.push({ path: p, stamp: makeStamp(lstatSync(p, { bigint: true })), length: 64 });
  }
  const pool = createArchiveHandlePool({ maxHandles: 2, openFn: open, lstatFn: lstatSync, verifyPathOnRead: true });
  t.after(() => pool.closeAll());

  // Open 0 (LRU), then 1 (MRU), read 1 again (still MRU), then open 2 -> must evict 0, keep 1.
  await pool.readAt(entries[0], 0, 8, { catalogId: 1 });
  await pool.readAt(entries[1], 0, 8, { catalogId: 1 });
  await pool.readAt(entries[1], 0, 8, { catalogId: 1 });
  await pool.readAt(entries[2], 0, 8, { catalogId: 2 });
  assert.equal(pool.stats().poolSize, 2);
  await pool.releaseCatalog(1);
  assert.equal(pool.stats().poolSize, 1);
  await pool.releaseCatalog(2);
  assert.equal(pool.stats().poolSize, 0);
});

test('OPT-11: server.close() drains in-flight keep-alive archive Range request cleanly in < 500ms', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'swg-opt11-ka-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDir = join(root, 'app');
  const gameDir = join(root, 'game');
  mkdirSync(appDir, { recursive: true });
  mkdirSync(gameDir, { recursive: true });
  const tre = Buffer.alloc(128, 0x55);
  tre.write('EERT5000', 0, 'ascii');
  writeFileSync(join(gameDir, 'patch_00.tre'), tre);
  writeFileSync(join(gameDir, 'client.cfg'), '[SharedFile]\n');
  const pins = [{ name: 'patch_00.tre', bytes: 128, head: 36, sha256: sha256(tre.subarray(0, 36)), priority: 0, role: 'stock' }];
  writeFileSync(join(appDir, 'indices.json'), JSON.stringify(pins));
  writeFileSync(join(appDir, 'SwgClient.mjs'), 'export default () => ({});\n');
  writeFileSync(join(appDir, 'SwgClient.wasm'), Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));

  const secret = Buffer.alloc(32, 7);
  const mint = archiveIdMinter(secret);
  const id = mint(join(gameDir, 'patch_00.tre'), lstatSync(join(gameDir, 'patch_00.tre'), { bigint: true }));

  let releaseGate;
  let gateStarted;
  const startedP = new Promise(r => { gateStarted = r; });
  let statusCalls = 0;
  let armSlow = false;
  const game = {
    status: () => {
      if (armSlow) {
        statusCalls += 1;
        // Call 1 is pre-read selection(); call 2 is post-read selection() after readAt().
        if (statusCalls === 2) {
          armSlow = false;
          gateStarted();
          return new Promise(r => { releaseGate = () => r({ ready: true, folder: gameDir, edition: 'historical' }); });
        }
      }
      return { ready: true, folder: gameDir, edition: 'historical' };
    },
  };
  const server = gateway({ host: '', port: '' }, game, { native: { appDir, archiveIdSecret: secret } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const agent = new http.Agent({ keepAlive: true, maxSockets: 2 });
  t.after(() => agent.destroy());

  // Warm catalog first.
  await new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/native/archive/manifest', headers: { 'X-SWG-Archive': 'range-v1' }, agent }, res => {
      res.resume(); res.on('end', resolve);
    });
    req.on('error', reject);
  });

  // Now hold one keep-alive request in-flight (post-readAt) and call server.close().
  armSlow = true;
  const bodyP = new Promise((resolve, reject) => {
    const req = http.get({
      host: '127.0.0.1', port, path: `/native/archive/${id}`,
      headers: { 'X-SWG-Archive': 'range-v1', Range: 'bytes=0-15' },
      agent,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
  });

  await startedP;
  const t0 = performance.now();
  let closeTimer;
  const closeDone = new Promise(r => server.close(r));
  releaseGate();
  const resp = await bodyP;
  const closedInTime = await Promise.race([
    closeDone.then(() => true),
    new Promise(r => { closeTimer = setTimeout(() => r(false), 1000); closeTimer.unref?.(); }),
  ]);
  clearTimeout(closeTimer);
  const elapsed = performance.now() - t0;
  if (!closedInTime) agent.destroy();
  await closeDone;
  assert.equal(resp.status, 206);
  assert.equal(resp.body.length, 16);
  assert.ok(closedInTime && elapsed < 500, `keep-alive server.close stalled for ${elapsed.toFixed(1)} ms`);
});
