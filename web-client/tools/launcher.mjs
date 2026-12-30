#!/usr/bin/env node
// Windows launcher without PowerShell scripts: a fresh Windows refuses .ps1 files under its default
// execution policy, so Start/Stop Web Client.cmd and Set Game Folder.cmd run this with the local
// node.exe instead. Nothing here changes a system setting.
//   start   start the gateway in the background (or reuse ours) and open the browser
//   stop    stop the gateway this launcher started, after checking it is still that process
//   folder  choose the game folder: paste a path, or press Enter for a folder window
import { spawn, execFile } from 'node:child_process';
import { closeSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { createConnection } from 'node:net';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const STATE = join(ROOT, 'runtime', 'launcher.json');
const ERRORS = join(ROOT, 'runtime', 'launcher-errors.log');

export function webPort(env = process.env, root = ROOT) {
  const raw = env.SWG_WEB_PORT || JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).config.webPort;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid SWG_WEB_PORT. Set it to a port from 1 to 65535, or leave it unset to use the default.');
  return port;
}

// A native-app folder is used only when it and both client files are real (no link or junction).
export function nativeAppArgs(root = ROOT, lstat = lstatSync, sharedGpu = false) {
  try {
    const dir = join(root, sharedGpu ? 'native-app-multi' : 'native-app');
    const d = lstat(dir);
    if (!d.isDirectory() || d.isSymbolicLink()) return [];
    for (const name of ['SwgClient.mjs', 'SwgClient.wasm']) {
      const f = lstat(join(dir, name));
      if (!f.isFile() || f.isSymbolicLink()) return [];
    }
    return ['--native-app', dir];
  } catch { return []; }
}

// "TCP  127.0.0.1:8787  0.0.0.0:0  LISTENING  1234" (netstat -ano; the state word is localized,
// so a listener is the TCP line whose remote address is 0.0.0.0:0).
export function listenerPid(netstatText, port) {
  for (const line of String(netstatText).split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    if (f.length >= 5 && f[0].toUpperCase() === 'TCP' && f[1] === `127.0.0.1:${port}` && f[2] === '0.0.0.0:0') {
      const pid = Number(f[f.length - 1]);
      if (Number.isSafeInteger(pid) && pid > 0) return pid;
    }
  }
  return 0;
}

// tasklist /FO CSV /NH: "node.exe","1234","Console","1","45,000 K"
export function taskImage(tasklistText, pid) {
  for (const line of String(tasklistText).split(/\r?\n/)) {
    const m = /^"([^"]*)","(\d+)"/.exec(line.trim());
    if (m && Number(m[2]) === pid) return m[1];
  }
  return '';
}

function probe(port, sharedGpu, instance) {
  return new Promise(resolve => {
    const req = get({ host: '127.0.0.1', port, path: '/api/target', timeout: 2000 }, res => {
      res.once('error', () => resolve(false));
      res.once('aborted', () => resolve(false));
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => { if (body.length < 4096) body += c; });
      res.on('end', () => {
        try {
          if (instance !== undefined && res.headers['x-swg-instance'] !== instance) return resolve(false);
          const t = JSON.parse(body);
          if (sharedGpu !== undefined && (sharedGpu !== (t.sharedGpu === true) ||
              (sharedGpu && t.native !== '/native/multi.html'))) return resolve(false);
          resolve(res.statusCode === 200 && ((t.host === '' && t.port === '') ||
            (typeof t.host === 'string' && t.host && Number.isInteger(t.port) && t.port >= 1 && t.port <= 65535)));
        } catch { resolve(false); }
      });
    });
    const timer = setTimeout(() => req.destroy(), 2200);
    req.once('close', () => clearTimeout(timer));
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

// An HTTP timeout or a malformed response is not proof that a listener is gone.
// Only an explicit TCP refusal on the recorded loopback port confirms closure.
function closed(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port, timeout: 3500 });
    const finish = ok => { socket.destroy(); resolve(ok); };
    socket.once('connect', () => finish(false));
    socket.once('timeout', () => finish(false));
    socket.once('error', e => finish(e.code === 'ECONNREFUSED'));
  });
}

const systemRoot = () => {
  if (!process.env.SystemRoot) throw Error('SystemRoot required');
  return process.env.SystemRoot;
};
const system32 = exe => join(systemRoot(), 'System32', exe);
const run = (exe, args) => promisify(execFile)(system32(exe), args, { windowsHide: true, encoding: 'utf8', timeout: 10000 })
  .then(r => r.stdout);

function readState() {
  try {
    const s = JSON.parse(readFileSync(STATE, 'utf8'));
    if (Number.isSafeInteger(s?.pid) && s.pid > 0 && Number.isInteger(s.port) && s.port > 0 && s.port <= 65535 &&
        (s.instance === undefined || (typeof s.instance === 'string' && /^[a-f0-9]{32}$/.test(s.instance)))) return s;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (!(error instanceof SyntaxError)) throw Error('Cannot read runtime/launcher.json. Check access to the runtime folder.');
  }
  throw Error('Invalid launcher state. Close all gateways and launchers for this folder, then move runtime/launcher.json aside and try again.');
}

function publishState(state) {
  // On NTFS a hard link makes the complete record visible in one step and
  // cannot replace another launcher's record, even on a different port.
  const temp = STATE + '.' + randomBytes(8).toString('hex') + '.tmp';
  const data = JSON.stringify(state);
  try {
    writeFileSync(temp, data, { flag: 'wx' });
    try { linkSync(temp, STATE); }
    catch (error) {
      if (error.code === 'EEXIST') throw Error('A launcher record already exists. Check the running web client.');
      // Volumes without hard links still require an exclusive create.
      writeFileSync(STATE, data, { flag: 'wx' });
    }
  } finally {
    try { rmSync(temp, { force: true }); } catch { /* A stale temporary file cannot claim ownership. */ }
  }
}

function forget(state) {
  const current = readState();
  if (state && current && current.port === state.port && current.pid === state.pid && current.instance === state.instance)
    rmSync(STATE, { force: true });
}

// Our gateway: the pid this launcher recorded still owns the listening port and is node.exe.
async function ourServer(port) {
  const state = readState();
  if (!state || state.port !== port) return 0;
  try {
    if (listenerPid(await run('netstat.exe', ['-ano', '-p', 'TCP']), port) !== state.pid) return 0;
    const image = taskImage(await run('tasklist.exe', ['/FI', `PID eq ${state.pid}`, '/FO', 'CSV', '/NH']), state.pid);
    return image.toLowerCase() === 'node.exe' ? state.pid : 0;
  } catch { return 0; }
}

// A web client answers, and the listening process is not the one this folder started: another folder's, maybe an earlier version.
export function fromElsewhere(state, port, netstatText) {
  const pid = listenerPid(netstatText, port);
  return pid !== 0 && (!state || state.port !== port || state.pid !== pid);
}
async function otherCopy(port) {
  try { return fromElsewhere(readState(), port, await run('netstat.exe', ['-ano', '-p', 'TCP'])); } catch { return false; }
}

function openBrowser(url) {
  const child = spawn(join(systemRoot(), 'explorer.exe'), [url], { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', () => console.log('Open %s in your browser.', url));
  child.unref();
}

// The browser opens the start page: game folder, server and sign-in. With a valid native-app folder, signing in there
// opens the original client; its own page needs a game folder first.
export function startUrls(port, nativeArgs, sharedGpu = false) {
  const web = `http://127.0.0.1:${port}/`;
  const native = nativeArgs.length ? web + (sharedGpu ? 'native/multi.html' : 'native/') : null;
  return { web, native, open: web };
}

// What Set Game Folder says: exit code and text.
export function folderAnswer(result, native) {
  const what = result.detail || result.issue;
  if (result.issue) return [1, native ? `Cannot use that game folder (${what}). Choose the folder your game starts from.`
    : `Cannot use that SWG installation (${what}). Check the game folder, sku0_client.toc and TRE archives.`];
  return [0, (Number.isFinite(result.count) ? `Verified ${result.count} assets in ${result.archives} archives.` : `Found ${result.archives} game archives.`) + ` Saved ${result.folder}` +
    (native && result.missing ? ` Missing: ${result.missing}. The game cannot start without that.` : '')];
}

async function start(port) {
  const sharedGpu = process.env.SWG_NATIVE_SHARED_GPU === '1';
  const args = nativeAppArgs(ROOT, lstatSync, sharedGpu);
  if (sharedGpu && !args.length)
    throw Error('Shared GPU mode needs native-app-multi with both SwgClient.mjs and SwgClient.wasm. From the repository root run python web-client/tools/build_web.py --multi');
  const win64 = process.env.SWG_WIN64_GATEWAY === '1' ||
    Boolean(lstatSync(join(ROOT, 'runtime', 'win64.json'), { throwIfNoEntry: false }));
  if (win64) {
    const { win64Fallback } = await import('../lib/win64-gateway.mjs');
    const folder = win64Fallback(ROOT, args);
    if (folder) process.env.SWG_CLIENT = folder;
  }
  const urls = startUrls(port, args, sharedGpu);
  // Both Windows shortcuts share one state file, including when switching ports.
  const previous = readState();
  if (previous && previous.port !== port && !await closed(previous.port))
    throw Error('This folder already has a gateway on port ' + previous.port + '. Run Stop Web Client.cmd here before changing ports.');
  if (await probe(port)) {
    if (await otherCopy(port)) {
      console.error('A web client is already running on http://127.0.0.1:%d/, but it was not started from here. It may be an earlier version.\n' +
        'Run Stop Web Client.cmd in its folder, or press Ctrl+C in its window. Then start this one again.', port);
      return 1;
    }
    const state = readState();
    if ((win64 || state?.instance) && (!state?.instance || state.port !== port || !await probe(port, undefined, state.instance)))
      throw Error('Cannot confirm that this gateway belongs to your Win64 companion. Close the other gateway first.');
    if (!await probe(port, sharedGpu))
      throw Error('This gateway uses a different client mode. Stop it with Stop Web Client.cmd before switching modes.');
  } else {
    if ((win64 || previous) && !await closed(port))
      throw Error('The requested gateway port is in use or unavailable. No new gateway was started.');
    if (previous) forget(previous);
    // Stay responsible for the child until we can identify and stop it later.
    mkdirSync(dirname(STATE), { recursive: true });
    const instance = win64 ? randomBytes(16).toString('hex') : undefined;
    const log = openSync(ERRORS, 'w');
    let child, failure;
    try {
      child = spawn(process.execPath, [join(ROOT, 'server.js'), ...args], {
        env: { ...process.env, SWG_WIN64_RUN: instance },
        cwd: ROOT, detached: true, stdio: ['ignore', 'ignore', log], windowsHide: true,
      });
      child.once('error', e => { failure = e; });
    } finally { closeSync(log); }
    let recorded = false;
    try {
      let ready = false;
      const deadline = performance.now() + 15000;
      while (!ready && performance.now() < deadline) {
        await new Promise(r => setTimeout(r, 200));
        if (failure || child.exitCode !== null || child.signalCode !== null) break;
        ready = await probe(port, sharedGpu, instance);
      }
      if (failure) throw failure;
      if (!ready || child.exitCode !== null || child.signalCode !== null) {
        const errors = readFileSync(ERRORS, 'utf8').trim();
        if (errors) console.error('The web client did not start:\n\n%s\n', errors);
        else console.error('Unable to open the client. Run "%s" server.js in this folder to see startup errors.', process.execPath);
        return 1;
      }
      publishState({ pid: child.pid, port, instance });
      recorded = true;
      child.unref();
    } finally {
      if (!recorded && child.pid && child.exitCode === null && child.signalCode === null)
        child.kill();
    }
  }
  console.log('SWG Web Client  %s', urls.web);
  if (urls.native) console.log('Native client   %s', urls.native);
  openBrowser(urls.open);
  return 0;
}

async function stop() {
  const state = readState();
  const port = state?.port ?? webPort();
  if (state?.instance !== undefined) {
    // Stop the instance recorded in this folder, including when Start used a port
    // override in another shell. Never stop by PID alone.
    if (await closed(port)) {
      forget(state);
      console.log('The launcher has no running web client.');
      return 0;
    }
    if (!await probe(port, undefined, state.instance) || await otherCopy(port))
      throw Error('Another or unverified gateway is running. It was left running.');
    const { stopPath } = await import('../lib/win64-gateway.mjs');
    const request = stopPath(ROOT, state.instance);
    try { writeFileSync(request, '', { flag: 'wx' }); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  } else {
    const pid = await ourServer(port);
    if (!pid) {
      if (!await closed(port)) throw Error('Cannot verify the owner of the running gateway. It was left running.');
      console.log('The launcher has no running web client.');
      return 0;
    }
    process.kill(pid);
  }
  for (let i = 0; !await closed(port); i++) {
    if (i >= 25) throw Error('Cannot confirm the gateway has stopped. Launcher state was retained.');
    await new Promise(r => setTimeout(r, 200));
  }
  forget(state);
  console.log('Stopped the SWG web client.');
  return 0;
}

async function folder(port) {
  if (await probe(port)) {
    console.error('Choose Change folder on the sign-in screen, or stop the web client before using this shortcut.');
    return 1;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question('Paste the game folder path (Explorer: Shift+right-click > Copy as path),\nor press Enter to pick it in a window: ')).trim();
  rl.close();
  const { GameFiles, installationFolder } = await import('../lib/game-files.js');
  const native = nativeAppArgs(ROOT, lstatSync, process.env.SWG_NATIVE_SHARED_GPU === '1').length > 0;
  let path;
  if (answer) {
    path = installationFolder(answer, 'win32', native);
    if (!path) {
      console.error('That is not a full folder path (a drive letter, then the folders).');
      return 1;
    }
  }
  const files = new GameFiles({ native });
  try {
    const previous = await files.status();
    const result = await files.choose(undefined, path);
    if (result === previous) console.log('Folder selection cancelled.');
    else {
      const [code, text] = folderAnswer(result, native);
      console[code ? 'error' : 'log'](text);
      return code;
    }
    return 0;
  } finally { files.close(); }
}

const isMain = import.meta.main ?? (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase());
if (isMain) {
  const command = process.argv[2];
  const commands = { start, stop, folder };
  if (process.platform !== 'win32' || !commands[command]) {
    console.error('Usage (Windows): node tools\\launcher.mjs start|stop|folder');
    process.exitCode = 2;
  } else {
    try { process.exitCode = command === 'stop' ? await stop() : await commands[command](webPort()); }
    catch (err) { console.error(err?.message || err); process.exitCode = 1; }
  }
}
