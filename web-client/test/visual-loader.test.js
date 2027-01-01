import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { visualLoader, priority } from '../public/visual-loader.js';

test('a crowded scene leaves capacity for commands and prioritizes the room and player through body transfer', async () => {
  const starts = [], blocked = [];
  let active = 0, peak = 0;
  const load = visualLoader(new AbortController().signal, async (url, options) => {
    assert.equal(url, '/api/visual');
    const { key } = JSON.parse(options.body);
    starts.push(key);
    peak = Math.max(peak, ++active);
    const body = Promise.withResolvers();
    if (starts.length <= 3) blocked.push(body);
    else body.resolve();
    const read = async () => { await body.promise; active--; return key; };
    return { ok: true, json: read, arrayBuffer: read };
  });
  const jobs = Array.from({ length: 80 }, (_, i) => load(i, 'model', priority.prop));
  jobs.push(load('player', 'model', priority.player), load('floor', 'texture', priority.room));
  await tick();
  assert.deepEqual(starts, [0, 1, 2]);
  blocked[0].resolve();
  await tick();
  assert.deepEqual(starts.slice(3, 6), ['floor', 'player', 3]);
  for (const body of blocked) body.resolve();
  assert.deepEqual(await Promise.all(jobs), [...Array(80).keys(), 'player', 'floor']);
  assert.equal(peak, 3);
});

test('missing meshes and broken texture transfers free their slots', async () => {
  const load = visualLoader(new AbortController().signal, async (_, { body }) => {
    const { key } = JSON.parse(body);
    if (key === 'missing') return { ok: false };
    if (key === 'slow') throw new DOMException('Timed out', 'TimeoutError');
    return { ok: true, arrayBuffer: async () => { throw Error('Truncated'); }, json: async () => key };
  });
  const results = await Promise.allSettled(['missing', 'slow', 'texture', 'next'].map(key =>
    load(key, key === 'texture' ? 'texture' : 'model', priority.room)));
  assert.deepEqual(results.map(r => r.status), ['rejected', 'rejected', 'rejected', 'fulfilled']);
  assert.equal(results[3].value, 'next');
});

test('ending a session cancels active and queued downloads and prevents late requests', async () => {
  const session = new AbortController();
  let requests = 0;
  const load = visualLoader(session.signal, (_, { signal }) => new Promise((resolve, reject) => {
    requests++;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const tasks = Array.from({ length: 8 }, (_, i) => load(i, 'model', priority.actor));
  session.abort();
  tasks.push(load('late', 'texture', priority.room));
  const results = await Promise.allSettled(tasks);
  assert.ok(results.every(r => r.status === 'rejected' && r.reason === session.signal.reason));
  assert.equal(requests, 3);
});
