// A local web build can use an existing Win64 game folder without an installer.
// The browser reads the game data. Never launch the game or change its settings.
import { lstatSync, opendirSync, readFileSync, unlinkSync, unwatchFile, watchFile } from 'node:fs';
import { isAbsolute, join } from 'node:path';

function plain(path, directory = false) {
  try {
    const stat = lstatSync(path);
    return !stat.isSymbolicLink() && (directory ? stat.isDirectory() : stat.isFile());
  } catch { return false; }
}

function smallText(path) {
  if (!plain(path) || lstatSync(path).size > 1024) return '';
  return readFileSync(path, 'utf8').trim();
}

// Source builds start with no runtime directory. An existing build pin must
// still be valid. Never substitute an unrelated install for a broken pin.
function packageBuild(root) {
  const runtime = join(root, 'runtime');
  const file = join(runtime, 'win64.json');
  try {
    const dir = lstatSync(runtime, { throwIfNoEntry: false });
    if (!dir) return;
    if (dir.isDirectory() && !dir.isSymbolicLink()) {
      if (!lstatSync(file, { throwIfNoEntry: false })) return;
      const id = JSON.parse(smallText(file)).build;
      if (typeof id === 'string' && /^[a-f0-9]{9}$/.test(id)) return id;
    }
  } catch { /* Report missing access and invalid JSON in the same place. */ }
  throw Error('Invalid Win64 package metadata. Check runtime/win64.json in the web-client folder.');
}

function matchingFolder(local, id) {
  const folder = join(local, 'SWG Native Win64 ' + id);
  if (!plain(folder, true) || !plain(join(folder, 'client.cfg'))) return;
  const build = smallText(join(folder, 'BUILD.txt'));
  if (/^[a-f0-9]{64}$/.test(build) && build.startsWith(id)) return folder;
}

// Inspect only the first level. An incomplete search cannot prove uniqueness,
// so an unusually large directory also defers to the player's folder picker.
function uniqueInstall(local) {
  const entries = opendirSync(local);
  let found, scanned = 0, candidates = 0;
  try {
    for (let entry; (entry = entries.readSync());) {
      if (++scanned > 2048) return;
      const match = /^SWG Native Win64 ([a-f0-9]{9})$/.exec(entry.name);
      if (!match) continue;
      if (++candidates > 32) return;
      const folder = matchingFolder(local, match[1]);
      if (!folder) continue;
      if (found) return;
      found = folder;
    }
    return found;
  } finally { entries.closeSync(); }
}

// GameFiles reads the saved player choice first, then this fallback. A custom
// or absent installation is handled by the existing in-browser folder picker.
export function win64Fallback(root, args, env = process.env) {
  if (args[0] !== '--native-app' || !args[1])
    throw Error('Win64 needs a complete browser build. From the repository root run python web-client/tools/build_web.py');
  const id = packageBuild(root);
  if (env.SWG_CLIENT) return env.SWG_CLIENT;
  const local = env.LOCALAPPDATA;
  if (!local || !isAbsolute(local) || !plain(local, true)) return;
  try {
    return id ? matchingFolder(local, id) : uniqueInstall(local);
  } catch { /* A moved or inaccessible install is a normal first run. */ }
}

// Correlate a gateway with the exact start that created it. The public run ID
// only identifies a response. Stopping requires a local file in this copy's
// runtime directory. No network request can ask the server to stop.
export function stopPath(root, run) {
  if (typeof run !== 'string' || !/^[0-9a-f]{32}$/.test(run)) throw Error('Invalid launcher instance.');
  return join(root, 'runtime', 'stop-' + run);
}

export function watchCompanion(server, root, run, shutdown) {
  const path = stopPath(root, run);
  const header = (request, response) => {
    if (request.method === 'GET' && request.url === '/api/target')
      response.setHeader('X-SWG-Instance', run);
  };
  const release = () => {
    unwatchFile(path, changed);
    server.off('request', header);
  };
  const changed = stat => {
    if (!stat.isFile() || !plain(path)) return;
    release();
    try { unlinkSync(path); } catch { /* The launcher may already have removed it. */ }
    shutdown();
  };
  server.prependListener('request', header);
  server.once('close', release);
  watchFile(path, { interval: 400, persistent: false }, changed);
}
