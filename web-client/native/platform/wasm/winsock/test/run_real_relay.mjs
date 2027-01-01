// run_real_relay.mjs: start the real gateway relay (read-only import) and a UDP echo, run relay_test.js.
import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import { spawnSync } from 'node:child_process';
const live = process.env.SWG_WEB_CLIENT_LIVE || '${SWG_LAB}/source/swg-web-client-live';
const { attachUdpRelay } = await import(live + '/lib/udp-relay.js');
const echo = createSocket('udp4');
await new Promise(r => echo.bind(0, '127.0.0.1', r));
let relayPort = 0;
echo.on('message', (msg, rinfo) => { relayPort = rinfo.port; echo.send(Buffer.concat([Buffer.from('re:'), msg]), rinfo.port, rinfo.address); });
const server = createServer();
attachUdpRelay(server);
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const { spawn } = await import('node:child_process');
const child = spawn(process.execPath, [process.argv[2]], { stdio: 'inherit', env: { ...process.env,
  SWG_ECHO_PORT: String(echo.address().port), SWG_UDP_RELAY_URL: `ws://127.0.0.1:${port}/udp`, SWG_UDP_ORIGIN: `http://127.0.0.1:${port}` } });
const code = await new Promise(r => child.on('exit', r));
console.log(`real relay: relay-side UDP port seen by the echo = ${relayPort}`);
echo.close(); server.close();
process.exit(code);
