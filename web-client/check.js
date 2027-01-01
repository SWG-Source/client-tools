import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { exchange } from './lib/exchange.js';
import { clientTarget } from './lib/deployment.js';
import { destination } from './lib/destination.js';

async function setup() {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const host = (await prompt.question('Server address: ')).trim();
    const value = (await prompt.question('Login port: ')).trim();
    const preset = destination(null, { host, port: /^[0-9]{1,5}$/.test(value) ? Number(value) : 0 });
    await writeFile(new URL('./server-address.json', import.meta.url), JSON.stringify(preset) + '\n',
      { flag: 'wx', mode: 0o600 });
    console.log('Server settings saved. Restart the gateway to use them.');
  } catch (error) {
    console.error(error.code === 'EEXIST' ? 'Move server-address.json aside before saving a new preset.'
      : error.code === 'invalidServer' ? 'Check both server settings and try again.' : 'Unable to save server settings.');
    process.exitCode = 1;
  } finally { prompt.close(); }
}

async function check() {
  const selected = process.argv[2] === '--server' ? { host:process.argv[3], port:Number(process.argv[4]) } : undefined;
  let defaults;
  try { defaults = await clientTarget(); }
  catch (error) {
    console.error(error.code === 'invalidServer' ? 'The server in server-address.json is not valid. Correct it, or delete the file and run check.js with --setup.'
      : error.message);
    process.exitCode = 1;
    return;
  }
  if (!selected && !defaults.host) {
    console.error('No saved server. Use Check connection in the browser or run check.js with --setup.');
    process.exitCode = 1;
    return;
  }
  const { host, port } = destination(defaults, selected);
  const username = process.argv[2] === '--roster' ? process.argv[3] : undefined;
  try {
    const result = await exchange({ host, port }, username ? { username } : null);
    if (username) {
      console.log('Received %d galaxies and %d characters.', result.galaxies.length, result.characters.length);
      for (const galaxy of result.galaxies) console.log('Galaxy %d is %s.', galaxy.id, galaxy.status);
    } else {
      console.log('LoginServer at %s:%d confirmed the handshake in %d ms.', host, port, result.latencyMs);
    }
  } catch (error) {
    console.error('LoginServer check failed at %s:%d (%s).', host, port, error.code ?? 'unknown');
    process.exitCode = 1;
  }
}

if (process.argv[2] === '--setup') await setup();
else await check();
