// The lab line simulator (native/app/tests/net-real/line-sim.mjs): repeatable, right in its amounts, no cost when idle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { decisions, parseArgs, startLineSim } from '../native/app/tests/net-real/line-sim.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const many = (o, n = 50000, stream = 0) => { const d = decisions(o, stream); return Array.from({ length: n }, d); };

test('same seed same losses, also with another delay; other seed or direction other losses', () => {
  const lost = (o, stream) => many(o, 5000, stream).map(d => (d.lost ? 1 : 0)).join('');
  const base = lost({ seed: 7, loss: 5, burst: 3 });
  assert.equal(lost({ seed: 7, loss: 5, burst: 3, delay: 150, jitter: 20, reorder: 2 }), base);
  assert.notEqual(lost({ seed: 8, loss: 5, burst: 3 }), base);
  assert.notEqual(lost({ seed: 7, loss: 5, burst: 3 }, 1), base);
});

test('loss rate, run length and delay range are the ones asked for', () => {
  for (const [loss, burst] of [[2, 1], [5, 4]]) {
    const d = many({ loss, burst, delay: 50, jitter: 10 }, 200000);
    const lost = d.filter(x => x.lost).length;
    const runs = d.filter((x, i) => x.lost && !d[i - 1]?.lost).length;
    assert.ok(Math.abs(lost / d.length * 100 - loss) < loss * 0.1, `${lost / d.length}`);
    assert.ok(Math.abs(lost / runs - burst) < burst * 0.1, `${lost / runs}`);
    assert.ok(d.every(x => x.delay >= 50 && x.delay < 60));
  }
  assert.ok(many({}).every(x => !x.lost && x.delay === 0));
  assert.ok(many({ loss: 100 }, 100).every(x => x.lost));
});

async function echo(t) {
  const s = createSocket('udp4');
  s.bind(0, '127.0.0.1');
  await once(s, 'listening');
  s.on('message', (m, r) => s.send(m, r.port, r.address));
  t.after(() => s.close());
  return s.address().port;
}
async function run(t, port, n, gapMs) {
  const s = createSocket('udp4');
  t.after(() => s.close());
  const times = new Map(), order = [];
  s.on('message', m => { const i = m.readUInt32BE(); order.push(i); times.set(i, performance.now() - times.get(i)); });
  for (let i = 0; i < n; i++) {
    const b = Buffer.alloc(100);
    b.writeUInt32BE(i);
    times.set(i, performance.now());
    s.send(b, port, '127.0.0.1');
    await sleep(gapMs);
  }
  await sleep(200);
  return { order, trips: order.map(i => times.get(i)).sort((a, b) => a - b) };
}
const line = (t, target, o) => startLineSim({ maps: [{ listen: { ip: '127.0.0.1', port: 0 }, target: { ip: '127.0.0.1', port: target } }], ...o })
  .then(sim => { t.after(sim.close); return sim; });

test('live: delay both ways and order; the same losses in two runs; silence', async t => {
  const target = await echo(t);
  const slow = await run(t, (await line(t, target, { delay: 30, jitter: 10 })).ports[0], 60, 3);
  assert.deepEqual(slow.order, Array.from({ length: 60 }, (_, i) => i));
  assert.ok(slow.trips[0] >= 59 && slow.trips[30] < 100, `${slow.trips[0]} ${slow.trips[30]}`);
  const a = await run(t, (await line(t, target, { seed: 3, loss: 20, burst: 2 })).ports[0], 150, 1);
  const b = await run(t, (await line(t, target, { seed: 3, loss: 20, burst: 2 })).ports[0], 150, 1);
  assert.ok(a.order.length < 140);
  assert.deepEqual(a.order, b.order);
  const quiet = await line(t, target, { silence: [[50, 100]] });
  const s = await run(t, quiet.ports[0], 60, 5);
  assert.ok(quiet.counts.silent >= 10 && s.order.includes(0) && s.order.includes(59));
});

test('all settings zero: nothing lost and almost no time added', async t => {
  const target = await echo(t);
  const direct = await run(t, target, 300, 1);
  const sim = await line(t, target, {});
  const through = await run(t, sim.ports[0], 300, 1);
  assert.equal(through.order.length, 300);
  const added = through.trips[150] - direct.trips[150];
  t.diagnostic(`added to a round trip: median ${added.toFixed(3)} ms, p99 ${(through.trips[296] - direct.trips[296]).toFixed(3)} ms`);
  assert.ok(added < 1);
});

test('only a target here or in a private network; the gateway does not know the simulator', async () => {
  const at = text => parseArgs(['--map', `127.0.0.1:0=${text}`]);
  await assert.rejects(startLineSim(at('8.8.8.8:1')), /private network/);
  assert.throws(() => parseArgs(['--loss', '2']), /--map/);
  const lib = new URL('../lib/', import.meta.url);
  const shipped = readdirSync(lib).filter(f => f.endsWith('.js')).map(f => readFileSync(new URL(f, lib), 'utf8'));
  shipped.push(readFileSync(new URL('../server.js', import.meta.url), 'utf8'));
  assert.ok(shipped.every(s => !s.includes('line-sim')));
});
