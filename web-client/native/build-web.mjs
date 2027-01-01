// The npm entry point checks the host before it runs the GNU build tools.
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

function stop(message) {
  console.error('build:web: ' + message);
  process.exit(2);
}

const args = process.argv.slice(2);
if (new Set(args).size !== args.length || args.some(arg => !['--check', '--shared-gpu'].includes(arg))) {
  stop('usage: npm run build:web [-- [--check] [--shared-gpu]]');
}
if (process.platform !== 'linux') stop('build in a Linux checkout with GNU tools. On Windows use WSL2.');
if (Number(process.versions.node.split('.')[0]) < 24) stop('install Node.js 24 or newer');

const jobs = process.env.JOBS || '8';
if (!/^[1-9][0-9]*$/.test(jobs) || !Number.isSafeInteger(+jobs)) stop('JOBS must be a positive integer');
const sdk = resolve(process.env.EMSDK || resolve(homedir(), 'emsdk'));

// An SDK path can be relative to the directory where npm started. Resolve it
// before changing directories. Ignore settings for other source and link trees.
const env = { ...process.env, EMSDK: sdk, JOBS: jobs };
for (const key of Object.keys(env)) if (key.startsWith('SWG_')) delete env[key];
const result = spawnSync('bash', ['build-web.sh', ...args], { cwd: import.meta.dirname, env, stdio: 'inherit' });
if (result.error) stop(result.error.message);
process.exitCode = result.status ?? 1;
