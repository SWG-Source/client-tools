// run_real.mjs <udp_real.js> <mode> <n>: the gateway's real UDP relay (lib/udp-relay.js, imported
// read-only) plus a loopback loss relay with native's rule (udp_parity_native.cpp relayLoop: one
// counter over every datagram in both directions, drop when counter % n == 0), then the wasm round trip
// in a child node process. The relay-side UDP port of the server's socket is learned from the relay's
// own dgram sockets (recorded through node:dgram, not by changing udp-relay.js).
import { createServer } from 'node:http';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { spawn } from 'node:child_process';
const require = createRequire(import.meta.url);
const dgram = require('node:dgram');
const relaySockets = [];
const orig = dgram.createSocket;
dgram.createSocket = (...a) => { const s = orig(...a); s.on('listening', () => relaySockets.push(s.address().port)); return s; };
syncBuiltinESMExports();
const { attachUdpRelay } = await import('../../../../lib/udp-relay.js');
// (kept patched: the relay creates its sockets at each WebSocket upgrade)

const [prog, mode, nArg] = process.argv.slice(2);
const n = Number(nArg), dropping = mode === 'drop';
const bind = () => new Promise(r => { const s = orig('udp4'); s.bind(0, '127.0.0.1', () => r(s)); });
const facingClient = await bind(), facingServer = await bind();
let frames = 0, counter = 0, client = null;
const forward = (side, msg, rinfo) => {
  frames++;
  let out, port;
  if (side === 0) {
    client = rinfo;
    out = facingServer;
    port = relaySockets.find(p => p !== rinfo.port);   // the server UdpManager's relay socket
    if (!port) return;
  } else { if (!client) return; out = facingClient; port = client.port; }
  counter++;
  if (dropping && n > 0 && counter % n === 0) return;
  out.send(msg, port, '127.0.0.1');
};
facingClient.on('message', (m, r) => forward(0, m, r));
facingServer.on('message', (m, r) => forward(1, m, r));

const server = createServer();
attachUdpRelay(server);
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const child = spawn(process.execPath, [prog, mode, nArg], { stdio: 'inherit', env: { ...process.env,
  SWG_LOSS_PORT: String(facingClient.address().port), SWG_UDP_RELAY_URL: `ws://127.0.0.1:${port}/udp`, SWG_UDP_ORIGIN: `http://127.0.0.1:${port}` } });
const code = await new Promise(r => child.on('exit', r));
console.log(`loss relay frames ${frames} (relay sockets ${relaySockets.length})`);
facingClient.close(); facingServer.close(); server.close();
process.exit(code);
