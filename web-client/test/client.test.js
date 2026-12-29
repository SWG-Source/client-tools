import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { gateway } from '../server.js';
import { clientTarget, dockerTarget } from '../lib/deployment.js';
import { destination } from '../lib/destination.js';
import { exchange } from '../lib/exchange.js';
import { LoginSnapshot, loginMessage, opcode } from '../lib/login.js';
import { LoginChannel, confirmation, connect, decode, encode } from '../lib/udp.js';

const hex = text => Buffer.from(text.replaceAll(' ', ''), 'hex');
const cat = (...parts) => Buffer.concat(parts);
const le = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const text = s => cat(Buffer.of(Buffer.byteLength(s), 0), Buffer.from(s));
const pilot = { username: 'Pilot' };
const loginBytes = hex('0400 961f1341 0500 50696c6f74 0000 0e00 32303130303232352d31373a3433');
const token = cat(hex('0400 c696b2aa'), le(6), Buffer.from('opaque'), le(1234), text('Pilot'));
const clusters = cat(hex('0300 b9631cc1'), le(1), le(7), text('Nebula'), le(-8), le(20));
const status = cat(hex('0200 b6ae3634'), le(1), le(7), text('example.invalid'), hex('02c0 01c0'),
  le(-1), le(2), le(8), le(-8), le(2), Buffer.of(0), le(3000), le(500));
const alex = 'Álex 漢字';
const avatars = cat(hex('0200 7445ea65'), le(1), le(alex.length), Buffer.from(alex, 'utf16le'),
  le(0x060e51d5), hex('0100000000002000'), le(7), le(1));
const empty = cat(hex('0200 7445ea65'), le(0));
const reply = hex('0002 12345678 abcd0123 02 0104 000001f0');
const session = confirmation(reply, 0x12345678);
const local = '127.0.0.1';

test('browser controls have unique IDs, distinct from their SVG symbols', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids.length, new Set(ids).size);
  for (const [, id] of html.matchAll(/<use href="#([^"]+)"/g)) {
    assert.ok(html.includes('<symbol id="' + id + '"'), id);
  }
  for (const file of ['client.js', 'world.js', 'viewport.js', 'inventory.js']) {
    const js = await readFile(new URL('../public/' + file, import.meta.url), 'utf8');
    for (const [, id] of js.matchAll(/(?:\$|listen)\('([^']+)'[,)]/g)) assert.ok(ids.includes(id), id);
  }
});

test('world entry requires a fresh matching character, online galaxy and Docker port', () => {
  const roster = new LoginSnapshot();
  const selection = { id: '9007199254740993', galaxyId: 7 };
  const offline = Buffer.from(status);
  offline.writeInt32LE(0, offline.length - 13);
  for (const packet of [token, clusters, avatars, offline]) roster.receive(packet);
  assert.throws(() => roster.handoff(selection, 49154), { code: 'galaxy' });
  roster.receive(status);
  assert.throws(() => roster.handoff({ ...selection, id: '9007199254740992' }, 49154), { code: 'character' });
  assert.throws(() => roster.handoff({ ...selection, galaxyId: 8 }, 49154), { code: 'character' });
  assert.throws(() => roster.handoff(selection, 49155), { code: 'galaxy' });
  const ticket = roster.handoff(selection, 49154);
  assert.equal(ticket.character.name, alex);
  assert.equal(ticket.token.toString(), 'opaque');
  assert.throws(() => roster.handoff(selection, 49154), { code: 'character' });
});

test('only password-free local LoginServer settings enable the Docker preset', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'swg-client-test-'));
  const manifest = join(dir, 'ports.json');
  const runtime = join(dir, 'runtime.cfg');
  t.after(async () => {
    await Promise.all([unlink(manifest), unlink(runtime)]);
    await rmdir(dir);
  });
  const ports = { public_udp: { login: [49153], connection: [49154] } };
  await writeFile(manifest, JSON.stringify(ports));
  const config = async (station, session) => {
    await writeFile(runtime, [
      '[LoginServer]', 'validateStationKey=' + station, 'doSessionLogin=' + session,
      '[ConnectionServer]', 'validateStationKey=false', 'doSessionLogin=false',
    ].join('\r\n'));
    return dockerTarget(dir);
  };
  assert.deepEqual(await config(false, false), { host: local, port: 49153, gamePort: 49154 });
  for (const [station, session] of [[true, false], [false, true], [true, true], [false, '']]) {
    await assert.rejects(config(station, session), /password-free LoginServer/);
  }
  ports.public_udp.connection[0] = 49153;
  await writeFile(manifest, JSON.stringify(ports));
  await assert.rejects(config(false, false), /ConnectionServer port/);
});

test('portable startup needs no Docker files or local accounts and rejects a malformed preset', async t=>{
  const dir = await mkdtemp(join(tmpdir(), 'swg-preset-'));
  const preset=join(dir,'server-address.json');
  t.after(async()=>{ await unlink(preset); await rmdir(dir); });
  if (!process.env.SWG_DEPLOYMENT) assert.deepEqual(await clientTarget(dir,preset), {host:'',port:''});
  const remote={host:'192.0.2.10',port:49153};
  await writeFile(preset,'\uFEFF' + JSON.stringify(remote));
  assert.deepEqual(await clientTarget(dir,preset),remote);
  await writeFile(preset,JSON.stringify({...remote,username:'unknown'}));
  await assert.rejects(clientTarget(dir,preset),{code:'invalidServer'});
});

test('select a server independently of the local deployment, retaining the local game port check',()=>{
  const localTarget={host:local,port:49153,gamePort:49154};
  assert.equal(destination(localTarget,{host:local,port:49153}),localTarget);
  for (const host of ['192.0.2.10','198.51.100.10','203.0.113.9']) {
    const requested={host,port:55888};
    assert.deepEqual(destination(localTarget,requested),requested);
    assert.equal(destination(localTarget,requested).gamePort,undefined);
  }
  const snapshot = new LoginSnapshot();
  for (const packet of [token, clusters, avatars, status]) snapshot.receive(packet);
  const ticket=snapshot.handoff({ id:'9007199254740993', galaxyId:7 });
  assert.equal(ticket.gamePort,49154);
  assert.doesNotMatch(JSON.stringify(ticket.galaxy),/example.invalid/);
  assert.equal(localTarget.gamePort,49154);
});

test('LoginClientId has exactly four members and an empty station key', () => {
  assert.equal(opcode('LoginClientId'), 0x41131f96);
  assert.deepEqual(loginMessage(pilot), loginBytes);
  for (const input of [{}, { username: ' ' }, { username: 'a'.repeat(65) },
    { ...pilot, password: 'not-accepted' }, { ...pilot, host: 'example.invalid' }]) {
    assert.throws(() => loginMessage(input), { code: 'invalid' });
  }
});

test('only a complete roster with a token is returned, including exact IDs and Unicode', () => {
  const roster = new LoginSnapshot();
  for (const packet of [avatars, clusters, status]) {
    roster.receive(packet);
    assert.equal(roster.result(), undefined);
  }
  roster.receive(token);
  assert.deepEqual(roster.result(), {
    maxCharacters: 20,
    galaxies: [{ id: 7, name: 'Nebula', timeZone: -8, status: 'Online', online: null, population: 'Medium', slots: 8 }],
    characters: [{ name: alex, template: 0x060e51d5, id: '9007199254740993', galaxyId: 7, type: 'Normal', species: 'Human' }],
  });
});

test('SWG-Source status flags are consumed per galaxy and custom entry takes the matching port', () => {
  const roster = new LoginSnapshot();
  const second = Buffer.from(status.subarray(10));
  second.writeUInt32LE(8);
  second.writeUInt16LE(55555, 6 + 'example.invalid'.length);
  const extended = cat(status.subarray(0, 6), le(2), status.subarray(10), Buffer.of(1, 0), second, Buffer.of(0, 1));
  const two = cat(clusters.subarray(0, 6), le(2), clusters.subarray(10, -4), le(8), text('Nova'), le(-8), le(20));
  const character = Buffer.from(avatars);
  character.writeUInt32LE(8, character.length - 8);
  for (const packet of [token, two, extended, character]) roster.receive(packet);
  assert.deepEqual(roster.result().galaxies.map(g => g.status), ['Online', 'Online']);
  assert.equal(roster.handoff({ id: '9007199254740993', galaxyId: 8 }).gamePort, 55555);
  assert.throws(() => roster.receive(extended.subarray(0, -1)), { code: 'protocol' });
  assert.throws(() => roster.receive(cat(status, Buffer.of(2, 1))), { code: 'protocol' });
});

test('empty rosters and absent galaxy status are valid snapshots', () => {
  const roster = new LoginSnapshot();
  for (const packet of [token, clusters, cat(hex('0200 b6ae3634'), le(0)), empty]) roster.receive(packet);
  assert.equal(roster.result().galaxies[0].status, 'Unknown');
  assert.deepEqual(roster.result().characters, []);
});

test('malformed archives and login failures never return partial data', () => {
  const roster = new LoginSnapshot();
  for (const bad of [Buffer.alloc(4), status.subarray(0, -1), avatars.subarray(0, -1),
    cat(hex('0200 7445ea65'), le(5000)), cat(clusters, Buffer.of(0))]) {
    assert.throws(() => roster.receive(bad), { code: 'protocol' });
  }
  assert.throws(() => roster.receive(hex('0300 10e5e720')), { code: 'version' });
  assert.throws(() => roster.receive(hex('0400 1af9abb5')), { code: 'rejected' });
});

test('wrong confirmation codes are ignored and unsupported profiles fail closed', () => {
  assert.deepEqual(connect(0x12345678), hex('0001 00000002 12345678 000001f0'));
  assert.equal(confirmation(reply, 3), undefined);
  assert.equal(confirmation(reply.subarray(0, 15), 0x12345678), undefined);
  const invalid = Buffer.from(reply);
  invalid[11] = 3;
  assert.throws(() => confirmation(invalid, 0x12345678), { code: 'protocol' });
});

test('all negotiated CRC widths and both server encodings work, bad CRCs are dropped', () => {
  for (const method of [0, 0x0104]) {
    for (let i = 0; i <= 4; i++) {
      const ack = Buffer.from(reply);
      ack[10] = i;
      ack.writeUInt16BE(method, 11);
      const config = confirmation(ack, 0x12345678);
      for (const payload of [hex('00150000'), cat(hex('00090000'), loginBytes)]) {
        const wire = encode(payload, config);
        assert.deepEqual(decode(wire, config), payload);
        if (i) {
          wire[2] ^= 1;
          assert.equal(decode(wire, config), undefined);
        }
      }
    }
  }
});

// Independent server-side encoding. XOR little-endian words byte by byte,
// then checksum the seed and datagram together instead of using the client codec.
function serverPacket(raw, compress = false) {
  const seed = hex('2301cdab');
  const payload = raw.subarray(2);
  const encoded = cat(raw.subarray(0, 2), compress ? deflateSync(payload) : payload, Buffer.of(+compress));
  let pos = 2;
  while (pos + 4 <= encoded.length) {
    for (let i = 0; i < 4; i++) seed[i] = encoded[pos + i] ^= seed[i];
    pos += 4;
  }
  while (pos < encoded.length) encoded[pos++] ^= seed[0];
  const crc = crc32(cat(hex('2301cdab'), encoded));
  return cat(encoded, Buffer.of(crc >>> 8, crc));
}

test('independent zlib and XOR frames decode, corrupt and oversized frames fail', () => {
  const raw = cat(hex('00090000'), Buffer.alloc(320, 4));
  assert.deepEqual(decode(serverPacket(raw, true), session), raw);
  assert.throws(() => decode(serverPacket(cat(hex('00090000'), Buffer.alloc(800)), true), session));
  assert.deepEqual(encode(cat(hex('00090000'), loginBytes), session), serverPacket(cat(hex('00090000'), loginBytes)));
});

test('reordered fragments, duplicates, one-byte multi and extended group sizes', () => {
  const received = [];
  const sent = [];
  const channel = new LoginChannel(b => sent.push(b.toString('hex')), b => received.push(b));
  const message = cat(hex('00090000 0019 ff0100'), Buffer.alloc(256, 3));
  channel.process(message);
  const last = cat(hex('000d0002'), avatars.subarray(4));
  channel.process(last);
  channel.process(cat(hex('000d0001 000000'), Buffer.of(avatars.length), avatars.subarray(0, 4)));
  channel.process(last);
  channel.process(hex('0003 04 00150000 04 00110000'));
  assert.deepEqual(sent, ['00150000', '00110002', '00150002', '00150002']);
  assert.deepEqual(received, [Buffer.alloc(256, 3), avatars]);
  assert.equal(channel.acknowledged, true);
});

test('rejects invalid packet nesting and excessive reassembly lengths', () => {
  for (const data of ['0003 05 0001', '0019 00', '000d0000 ffffffff 01', '00090000 00090000 0102']) {
    const channel = new LoginChannel(() => {}, () => {});
    assert.throws(() => channel.process(hex(data)), { code: 'protocol' });
  }
});

async function fixture(t) {
  const peer = createSocket('udp4');
  peer.bind(0, local);
  await once(peer, 'listening');
  t.after(() => peer.close());
  return { peer, target: { host: local, port: peer.address().port } };
}

async function httpFixture(t, target) {
  // Isolate transport tests from the playing PC's game installation.
  const server = gateway(target, { requireAssets: () => ({}) });
  server.listen(0, local);
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (data, origin = base, path = 'login') => fetch(base + '/api/' + path, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  return { base, post };
}

test('HTTP to UDP login completes after grouped, compressed and reordered replies, then disconnects', async t => {
  const { peer, target } = await fixture(t);
  const { post } = await httpFixture(t, target);
  const seen = [];
  const stopped = Promise.withResolvers();
  peer.on('message', (wire, info) => {
    const send = bytes => peer.send(bytes, info.port, info.address);
    seen.push(wire);
    switch (wire[1]) {
      case 1:
        send(cat(hex('0002'), wire.subarray(6, 10), reply.subarray(6)));
        break;
      case 9: {
        const group = cat(hex('00090000 0019'), Buffer.of(token.length), token,
          Buffer.of(clusters.length), clusters, Buffer.of(status.length), status);
        send(serverPacket(hex('0003 04 00150000')));
        send(serverPacket(cat(hex('00090001'), avatars)));
        setTimeout(() => send(serverPacket(group, true)), 30);
        break;
      }
      case 5: stopped.resolve(); break;
    }
  });
  const response = await post(pilot);
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.galaxies[0].status, 'Online');
  assert.equal(json.characters[0].name, alex);
  assert.doesNotMatch(JSON.stringify(json), /opaque|1234|example\.invalid|Pilot/);
  await Promise.race([stopped.promise, delay(1000, null, { ref: false })]);
  assert.deepEqual(seen.map(w => w[1]), [1, 9, 17, 21, 5]);
  assert.deepEqual(seen[1], serverPacket(cat(hex('00090000'), loginBytes)));
});

test('connection check sends only a handshake and disconnect, no account', async t => {
  const { peer, target } = await fixture(t);
  const seen = [];
  const stopped = Promise.withResolvers();
  peer.on('message', (wire, info) => {
    seen.push(wire[1]);
    if (wire[1] === 1) peer.send(cat(hex('0002'), wire.subarray(6, 10), reply.subarray(6)), info.port, info.address);
    if (wire[1] === 5) stopped.resolve();
  });
  const response = await exchange(target);
  assert.ok(response.latencyMs >= 0);
  await Promise.race([stopped.promise, delay(1000, null, { ref: false })]);
  assert.deepEqual(seen, [1, 5]);
});

test('custom checks and roster requests stay on the selected UDP service without changing the preset', async t => {
  const preset = await fixture(t);
  const { peer, target } = await fixture(t);
  let presetUsed = false;
  preset.peer.on('message', () => { presetUsed = true; });
  const { base, post } = await httpFixture(t, preset.target);
  let logins = 0;
  peer.on('message', (wire, info) => {
    const send = bytes => peer.send(bytes, info.port, info.address);
    if (wire[1] === 1) send(cat(hex('0002'), wire.subarray(6, 10), reply.subarray(6)));
    if (wire[1] === 9) {
      logins++;
      assert.deepEqual(wire, serverPacket(cat(hex('00090000'), loginBytes)));
      const group = [token, clusters, status, avatars].flatMap(data => [Buffer.of(data.length), data]);
      send(serverPacket(cat(hex('00090000 0019'), ...group)));
    }
  });
  assert.equal((await post({ target }, base, 'check')).status, 200);
  assert.equal(logins, 0);
  for (let i = 0; i < 2; i++) {
    const response = await post({ ...pilot, target });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).characters[0].name, alex);
  }
  assert.equal(logins, 2);
  assert.equal(presetUsed, false);
  assert.deepEqual(await (await fetch(base + '/api/target')).json(), preset.target);
});

test('manual mode requires an explicit, valid IPv4 login server for all connection requests', async t => {
  const { base, post } = await httpFixture(t);
  assert.deepEqual(await (await fetch(base + '/api/target')).json(), { host: '', port: '' });
  const invalid = [
    undefined, null, {}, { host: local, port: 49153, gamePort: 49154 },
    ...['', 'localhost', '127.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '1.2.3.256', '10.00.0.1',
      '127.0.0.1:49153', 'https://127.0.0.1', ['127.0.0.1']].map(host => ({ host, port: 49153 })),
    ...[0, -1, 65536, '123', 1.5, null].map(port => ({ host: local, port })),
  ];
  for (const target of invalid) {
    const response = await post({ ...pilot, target });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'invalidServer' });
  }
  for (const path of ['check', 'enter']) {
    assert.equal((await post({ target: { host: local, port: 0 } }, base, path)).status, 400);
  }
});

test('local API rejects cross-origin requests, excessive data, passwords and invalid server selections', async t => {
  const { peer, target } = await fixture(t);
  let sent = false;
  peer.on('message', () => { sent = true; });
  const { base, post } = await httpFixture(t, target);
  assert.equal((await post(pilot, 'https://example.invalid')).status, 403);
  for (const input of [{ username: 'a'.repeat(2100) }, { ...pilot, password: 'unused' }, { ...pilot, port: 1 }]) {
    assert.equal((await post(input)).status, 400);
  }
  for (const server of [null, {}, {host:local,port:target.port,gamePort:1},
    ...['localhost','http://127.0.0.1','0.0.0.0','224.0.0.1','169.254.1.1','255.255.255.255','::1'].map(host=>({host,port:49153})),
    ...[0,-1,1.5,65536,'49153'].map(port=>({host:local,port}))]) {
    assert.equal((await post({server},base,'check')).status,400);
  }
  assert.equal((await post({server:{host:local,port:target.port}},'https://example.invalid','check')).status,403);
  assert.equal((await post({ server: target, target }, base, 'check')).status, 400);
  assert.equal((await post({ server: target, username: 'Pilot' }, base, 'check')).status, 400);
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await page.text(), /id="password" type="password"[^>]*disabled/);
  assert.equal((await fetch(base + '/server.js')).status, 404);
  assert.equal(sent, false);
});

test('silent peers and cancelled requests release the socket', async t => {
  const { target } = await fixture(t);
  await assert.rejects(exchange(target, null, { timeoutMs: 80 }), { code: 'offline' });
  const controller = new AbortController();
  const operation = exchange(target, pilot, { signal: controller.signal });
  controller.abort();
  await assert.rejects(operation, { code: 'cancelled' });
});
