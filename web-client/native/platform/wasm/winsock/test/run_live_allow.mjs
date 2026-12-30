// run_live_allow.mjs (R2-NET-LIVE): the real gateway relay (read-only import) with a policy this harness changes
// on command, two UDP echo servers (login 127.0.0.2, game 127.0.0.3) and a control socket on 127.0.0.1. Runs
// live_allow_test.js. Commands: "blocked" (addresses the relay recorded), "approve a.b.c.d", "revoke a.b.c.d".
import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import { spawn } from 'node:child_process';
const live = process.env.SWG_WEB_CLIENT_LIVE || '${SWG_LAB}/source/swg-web-client-live';
const { attachUdpRelay } = await import(live + '/lib/udp-relay.js');
const bound = async (ip, tag) => {
  const s = createSocket('udp4');
  await new Promise(r => s.bind(0, ip, r));
  if (tag) s.on('message', (m, r) => s.send(Buffer.concat([Buffer.from(tag), m]), r.port, r.address));
  return s;
};
const login = await bound('127.0.0.2', 'L:');
const game = await bound('127.0.0.3', 'G:');
const ctl = await bound('127.0.0.1');
const allowed = new Set(['127.0.0.1', '127.0.0.2']);
const blocked = [];
const server = createServer();
const relay = attachUdpRelay(server, { allow: ip => allowed.has(ip), onBlocked: (ip, port) => blocked.push(`${ip}:${port}`) });
ctl.on('message', (m, r) => {
  const [cmd, ip] = m.toString().split(' ');
  let out = 'bad';
  if (cmd === 'blocked') out = blocked.join(',');
  else if (cmd === 'approve' && ip) { allowed.add(ip); relay.policyChanged(); out = 'ok'; }
  else if (cmd === 'revoke' && ip) { allowed.delete(ip); relay.policyChanged(); out = 'ok'; }
  ctl.send(out || '-', r.port, r.address);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const child = spawn(process.execPath, [process.argv[2]], { stdio: 'inherit', env: { ...process.env,
  SWG_LOGIN_PORT: String(login.address().port), SWG_GAME_PORT: String(game.address().port), SWG_CTL_PORT: String(ctl.address().port),
  SWG_UDP_RELAY_URL: `ws://127.0.0.1:${port}/udp`, SWG_UDP_ORIGIN: `http://127.0.0.1:${port}` } });
const code = await new Promise(r => child.on('exit', r));
console.log(`live allow: relay recorded ${blocked.length} refusals`);
relay.close(); login.close(); game.close(); ctl.close(); server.close();
process.exit(code);
