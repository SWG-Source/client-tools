// gateway-load.mjs: how long the gateway holds a game datagram back while it also serves game files. Everything runs on
// this computer: the real gateway in its own process with made-up archive files, scripted pages, a scripted server.
//   node gateway-load.mjs [--pages 1,2,4] [--seconds 6] [--readers 6] [--limit 5]
// Per page: 50 datagrams a second to the page (100 to 496 bytes) with 40 more at once every second, 20 a second
// back, like a busy town; plus --readers file requests of up to 512 KiB always in flight. "added" = through the gateway
// minus a plain UDP datagram sent at the same moment. Exit code 1 if the added p99 is over --limit ms or one is lost.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, get } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const [role, arg] = process.argv.slice(2);

async function serve(root) {
  const { gateway } = await import('../../../../server.js');
  const state = { ready: true, folder: join(root, 'game'), edition: 'historical' };
  const server = gateway({ host: '127.0.0.1', port: 41002 }, { status: async () => state }, { native: { appDir: join(root, 'app') } });
  server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
  process.on('disconnect', () => process.exit(0));
}

// File readers live in their own process too, so their work does not disturb the clock of the measurement.
async function read(spec) {
  const { port, readers } = JSON.parse(spec);
  const agent = new Agent({ keepAlive: true });
  const fetchPart = (path, headers) => new Promise((resolve, reject) => {
    get({ host: '127.0.0.1', port, path, agent, headers: { Host: `127.0.0.1:${port}`, ...headers } }, res => {
      const parts = [];
      res.on('data', d => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts) }));
    }).on('error', reject);
  });
  const gate = { 'X-SWG-Archive': 'range-v1' };
  const manifest = JSON.parse((await fetchPart('/native/archive/manifest', gate)).body);
  const archive = manifest.files.find(a => /\.tre$/.test(a.name));
  let bytes = 0;
  process.on('message', () => process.send({ bytes }));
  process.on('disconnect', () => process.exit(0));
  process.send({ ready: true });
  await Promise.all(Array.from({ length: readers }, async (_, r) => {
    for (let i = r; ; i += readers) {
      const at = (i * 524288) % (FILE_BYTES - 524288);
      const got = await fetchPart(`/native/archive/${archive.id}`, { ...gate, Range: `bytes=${at}-${at + 524287}` });
      if (got.status !== 206) throw Error(`file request: ${got.status}`);
      bytes += got.body.length;
    }
  }));
}
const FILE_BYTES = 64 << 20;

function makeFiles(root) {
  const app = join(root, 'app'), game = join(root, 'game');
  mkdirSync(app);
  mkdirSync(game);
  const sha = d => createHash('sha256').update(d).digest('hex');
  const toc = randomBytes(4096), tre = randomBytes(FILE_BYTES);
  tre.writeUInt32LE(512, 12);
  tre.writeUInt32LE(64, 20);
  tre.writeUInt32LE(64, 28);
  writeFileSync(join(app, 'SwgClient.mjs'), 'export default async function SwgClient(){}\n');
  writeFileSync(join(app, 'SwgClient.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  writeFileSync(join(game, 'sku0_client.toc'), toc);
  writeFileSync(join(game, 'load_00.tre'), tre);
  writeFileSync(join(game, 'client.cfg'), '[SharedFile]\nsearchTOC_00_0=sku0_client.toc\n');
  writeFileSync(join(app, 'indices.json'), JSON.stringify([
    { name: 'sku0_client.toc', role: 'stock', priority: 0, bytes: toc.length, head: toc.length, sha256: sha(toc) },
    { name: 'load_00.tre', role: 'stock', priority: null, bytes: tre.length, head: 36, sha256: sha(tre.subarray(0, 36)), indexHash: sha(tre.subarray(512, 640)) },
  ]));
}

const frame = (ip, port, payload) => {
  const body = Buffer.concat([Buffer.from([...ip, port >> 8, port & 255]), payload]);
  const mask = randomBytes(4);
  const head = body.length < 126 ? Buffer.from([0x82, 0x80 | body.length]) : Buffer.from([0x82, 0xfe, body.length >> 8, body.length & 255]);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  return Buffer.concat([head, mask, body]);
};
async function openPage(port, onPacket) {
  const sock = connect(port, '127.0.0.1');
  sock.setNoDelay(true);
  sock.write(`GET /udp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nUpgrade: websocket\r\n` +
    `Connection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  let buf = Buffer.alloc(0), up = false;
  await new Promise((resolve, reject) => {
    sock.on('error', reject);
    sock.on('data', d => {
      buf = buf.length ? Buffer.concat([buf, d]) : d;
      if (!up) {
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        if (!buf.toString('latin1').startsWith('HTTP/1.1 101')) return reject(Error('no upgrade'));
        up = true;
        buf = buf.subarray(end + 4);
        resolve();
      }
      while (buf.length >= 2) {
        let len = buf[1] & 127, h = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); h = 4; }
        if (buf.length < h + len) return;
        onPacket(buf.subarray(h + 6, h + len));
        buf = buf.subarray(h + len);
      }
    });
  });
  return sock;
}
const at = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? NaN;
const child = (...args) => {
  const c = spawn(process.execPath, [self, ...args], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const said = once(c, 'message').then(([m]) => m);
  return { c, said: Promise.race([said, once(c, 'exit').then(([code]) => { throw Error(`helper process ended (${code})`); })]) };
};

/** One run; returns { pages, sent, lost, p50, p99, max, plainP99, addedP99, upLost, upP99, megabytesPerSecond } (ms). */
export async function measure({ pages = 1, seconds = 6, readers = 6 } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'gateway-load-')));
  const helpers = [], closing = [];
  try {
    makeFiles(root);
    const gate = child('--serve', root);
    helpers.push(gate.c);
    const { port } = await gate.said;
    let reader = null;
    if (readers > 0) {
      reader = child('--read', JSON.stringify({ port, readers }));
      helpers.push(reader.c);
      await reader.said;
    }
    const down = [], plain = [], up = [];
    const stamp = size => { const b = Buffer.alloc(size, 1); b.writeDoubleBE(performance.now(), 0); return b; };
    const age = b => performance.now() - b.readDoubleBE(0);
    const direct = createSocket('udp4');
    direct.bind(0, '127.0.0.1');
    await once(direct, 'listening');
    closing.push(() => direct.close());
    direct.on('message', m => plain.push(age(m)));
    const players = [];
    for (let i = 0; i < pages; i++) {
      const srv = createSocket('udp4');
      srv.bind(0, '127.0.0.1');
      await once(srv, 'listening');
      closing.push(() => srv.close());
      const p = { srv, to: 0 };
      srv.on('message', (m, r) => { p.to = r.port; if (m.length >= 8) up.push(age(m)); });
      p.page = await openPage(port, m => down.push(age(m)));
      closing.push(() => p.page.destroy());
      p.say = b => p.page.write(frame([127, 0, 0, 1], srv.address().port, b));
      p.say(Buffer.from('hi'));
      while (!p.to) await sleep(5);
      players.push(p);
    }
    let sent = 0, upSent = 0;
    const tell = p => {
      p.srv.send(stamp(100 + (sent * 37) % 397), p.to, '127.0.0.1');
      sent++;
    };
    const start = performance.now(), before = reader ? await askBytes(reader.c) : 0;
    for (let tick = 0; performance.now() - start < seconds * 1000; tick++) {
      for (const p of players) {
        for (let k = tick % 50 === 25 ? 41 : 1; k > 0; k--) tell(p);
        if (tick % 5 < 2) { p.say(stamp(60)); upSent++; }
      }
      players[0].srv.send(stamp(200), direct.address().port, '127.0.0.1');
      await sleep(Math.max(0, start + (tick + 1) * 20 - performance.now()));
    }
    const took = (performance.now() - start) / 1000;
    const bytes = reader ? await askBytes(reader.c) - before : 0;
    await sleep(300);
    for (const list of [down, plain, up]) list.sort((a, b) => a - b);
    return {
      pages, sent, lost: sent - down.length, p50: at(down, 0.5), p99: at(down, 0.99), max: down.at(-1), plainP99: at(plain, 0.99),
      addedP99: at(down, 0.99) - at(plain, 0.99), upLost: upSent - up.length, upP99: at(up, 0.99), megabytesPerSecond: bytes / took / 1e6,
    };
  } finally {
    for (const fn of closing) { try { fn(); } catch {} }
    for (const c of helpers) c.kill();
    rmSync(root, { recursive: true, force: true });
  }
}
async function askBytes(c) {
  const answer = once(c, 'message');
  c.send('bytes');
  return (await answer)[0].bytes;
}

if (role === '--serve') await serve(arg);
else if (role === '--read') await read(arg);
else if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(self)) {
  const option = (name, d) => { const i = process.argv.indexOf('--' + name); return i < 0 ? d : process.argv[i + 1]; };
  const limit = Number(option('limit', 5));
  let bad = false;
  console.log('pages  files MB/s  sent  lost  p50 ms  p99 ms  max ms  plain p99  added p99  up lost  up p99');
  for (const pages of String(option('pages', '1,2,4')).split(',').map(Number)) {
    const r = await measure({ pages, seconds: Number(option('seconds', 6)), readers: Number(option('readers', 6)) });
    const f = n => n.toFixed(2);
    console.log(pages, ' ', r.megabytesPerSecond.toFixed(0), ' ', r.sent, r.lost, ' ', f(r.p50), f(r.p99), f(r.max), ' ', f(r.plainP99), f(r.addedP99), ' ', r.upLost, f(r.upP99));
    if (r.addedP99 > limit || r.lost || r.upLost) bad = true;
  }
  if (bad) { console.log(`over the limit of ${limit} ms, or a datagram was lost`); process.exitCode = 1; }
}
