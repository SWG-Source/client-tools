// line-sim.mjs: a bad line for tests. A UDP middleman on this computer that delays, reorders and loses datagrams between
// any client (native or browser, both talk UDP here) and a test server. Not part of the gateway; runs only when started:
//   node line-sim.mjs --map 127.0.0.1:44463=127.0.0.1:44453 [--map ...] [--seed 1] [--delay 75] [--jitter 10]
//                     [--loss 2] [--burst 3] [--reorder 1] [--silence 10000:1500,...] [--record file.jsonl]
//   --delay ms one way          --jitter up to that many ms more (order kept)
//   --loss percent, in runs of --burst datagrams on average          --reorder percent held back 5 to 25 ms
//   --silence start:length ms after the first datagram, both directions
// Same seed = same decisions: they depend only on seed, direction, map, client (in order of arrival) and the number of
// the datagram, never on time. Every datagram uses four random numbers whatever the settings, so changing --delay does
// not change which ones are lost. Targets must be on this computer or in a private network.
// A server that names a further address (game server after login) must name one that is mapped here.
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { relayAllowed } from '../../../../lib/udp-relay.js';

const rng = seed => () => {   // mulberry32
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
export const DEFAULTS = Object.freeze({ seed: 1, delay: 0, jitter: 0, loss: 0, burst: 1, reorder: 0, silence: [] });

/** What happens to each datagram of one direction: next() -> { lost, delay, early } (early: may overtake). */
export function decisions(options, stream = 0) {
  const o = { ...DEFAULTS, ...options };
  const next = rng(Math.imul(o.seed | 0, 0x9e3779b1) ^ Math.imul(stream + 1, 0x85ebca6b));
  const p = Math.min(Math.max(o.loss / 100, 0), 1), leave = 1 / Math.max(o.burst, 1);
  const enter = p >= 1 ? 1 : Math.min(1, p * leave / (1 - p));
  let bad = false;
  return () => {
    const state = next(), jitter = next(), held = next(), extra = next();
    bad = p >= 1 || (bad ? state >= leave : state < enter);
    const early = held < o.reorder / 100;
    return { lost: p > 0 && bad, early, delay: o.delay + jitter * o.jitter + (early ? 5 + extra * 20 : 0) };
  };
}

export async function startLineSim({ maps, record = null, ...options }) {
  const o = { ...DEFAULTS, ...options };
  const counts = { passed: 0, lost: 0, silent: 0, reordered: 0 };
  const sockets = new Set(), timers = new Set();
  let t0 = 0, stream = 0;
  const silent = now => o.silence.some(([at, ms]) => now >= at && now < at + ms);
  const pipe = (name, send) => {
    const decide = decisions(o, stream++);
    const queue = [];   // in order; every timer sends the oldest one, whichever timer runs first
    let last = 0, n = 0;
    return msg => {
      const now = performance.now();
      t0 ||= now;
      const d = decide();
      const lost = d.lost ? 'lost' : silent(now - t0) ? 'silent' : null;
      record?.({ line: name, n: n++, bytes: msg.length, lost: Boolean(lost) });
      if (lost) { counts[lost]++; return; }
      counts.passed++;
      let due = now + d.delay;
      if (d.early) counts.reordered++;           // held back: later ones overtake it
      else { due = Math.max(due, last); last = due; }
      if (due <= now && !queue.length) return send(msg);
      if (!d.early) queue.push(msg);
      const timer = setTimeout(() => { timers.delete(timer); send(d.early ? msg : queue.shift()); }, due - now);
      timers.add(timer);
    };
  };
  const bind = async (port, ip) => {
    const s = createSocket('udp4');
    sockets.add(s);
    s.on('error', () => {});
    s.bind(port, ip);
    await Promise.race([once(s, 'listening'), once(s, 'close').then(() => { throw Error('closed'); }),
      once(s, 'error').then(([e]) => { throw e; })]);
    try { s.setRecvBufferSize(4 << 20); } catch {}
    return s;
  };
  const ports = [];
  for (const [m, { listen, target }] of maps.entries()) {
    if (!relayAllowed(target.ip)) throw Error('the target must be on this computer or in a private network');
    const front = await bind(listen.port, listen.ip);
    ports.push(front.address().port);
    const clients = new Map();
    front.on('message', (msg, from) => {
      const key = `${from.address}:${from.port}`;
      let c = clients.get(key);
      if (!c) {
        const name = `map${m} client${clients.size}`;
        c = { queue: [], sock: null };
        clients.set(key, c);
        const back = pipe(`${name} down`, d => front.send(d, from.port, from.address));
        c.up = pipe(`${name} up`, d => c.sock.send(d, target.port, target.ip));
        bind(0, '0.0.0.0').then(sock => {
          c.sock = sock;
          sock.on('message', (d, r) => { if (r.port === target.port && r.address === target.ip) back(d); });
          for (const d of c.queue.splice(0)) c.up(d);
        }, () => clients.delete(key));
      }
      if (c.sock) c.up(msg); else c.queue.push(msg);
    });
  }
  return {
    ports, counts,
    close: () => { for (const t of timers) clearTimeout(t); for (const s of sockets) { try { s.close(); } catch {} } sockets.clear(); },
  };
}

const address = text => {
  const m = /^(\d+\.\d+\.\d+\.\d+):(\d{1,5})$/.exec(text ?? '');
  if (!m || Number(m[2]) > 65535) throw Error(`bad address: ${text}`);
  return { ip: m[1], port: Number(m[2]) };
};
export function parseArgs(argv) {
  const out = { maps: [] };
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i].replace(/^--/, ''), value = argv[i + 1];
    if (name === 'map') {
      const [listen, target] = String(value).split('=');
      out.maps.push({ listen: address(listen), target: address(target) });
    } else if (name === 'record') out.record = value;
    else if (name === 'silence') out.silence = String(value).split(',').map(s => s.split(':').map(Number));
    else if (name in DEFAULTS && value !== undefined && Number(value) >= 0) out[name] = Number(value);
    else throw Error(`unknown or bad option: ${argv[i]} ${value ?? ''}`);
  }
  if (!out.maps.length) throw Error('at least one --map listen=target is needed');
  return out;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { record, ...options } = parseArgs(process.argv.slice(2));
  const file = record ? createWriteStream(record) : null;
  const sim = await startLineSim({ ...options, record: file && (e => file.write(JSON.stringify(e) + '\n')) });
  console.log(`line-sim: listening on ports ${sim.ports.join(', ')}`);
  process.on('SIGINT', () => { sim.close(); console.log('line-sim:', JSON.stringify(sim.counts)); file ? file.end(() => process.exit(0)) : process.exit(0); });
}
