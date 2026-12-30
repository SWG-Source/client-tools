import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, statSync, openSync, readdirSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { MAIN_TOC, folderNames, playerArchives, playerSettings } from './player-archives.js';
import { VisualAssets } from './visual-assets.js';
import { LoginError } from './login.js';
import { parseUniqueJson } from './unique-json.js';
import { sameRealPath } from './native-cfg-includes.js';

const settings = fileURLToPath(new URL('../game-folders.json', import.meta.url));
const script = fileURLToPath(new URL('../ChooseGameFolder.ps1', import.meta.url));
const MAX_SETTINGS_BYTES = 64 * 1024;
const OPEN_READ = (constants.O_RDONLY ?? 0) | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const utf8Fatal = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function readSettings(file) {
  let before;
  try { before = lstatSync(file, { bigint: true }); }
  catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
  if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(MAX_SETTINGS_BYTES)) throw new Error('settings');
  const fd = openSync(file, OPEN_READ);
  let hasError = false;
  try {
    const after = fstatSync(fd, { bigint: true });
    if (!after.isFile() || after.nlink !== 1n || after.dev !== before.dev || after.ino !== before.ino ||
        after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) {
      throw new Error('settings');
    }
    const size = Number(after.size);
    const bytes = Buffer.alloc(size);
    for (let pos = 0; pos < size;) {
      const n = readSync(fd, bytes, pos, size - pos, pos);
      if (!n) throw new Error('settings');
      pos += n;
    }
    const done = fstatSync(fd, { bigint: true });
    if (done.nlink !== 1n || done.dev !== before.dev || done.ino !== before.ino ||
        done.size !== before.size || done.mtimeNs !== before.mtimeNs || done.ctimeNs !== before.ctimeNs) {
      throw new Error('settings');
    }
    return utf8Fatal.decode(bytes).replace(/^\uFEFF/, '');
  } catch (error) {
    hasError = true;
    throw error;
  } finally {
    try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; }
  }
}

async function runWindows(args, signal, timeout, env = process.env) {
  if (process.platform !== 'win32') throw new Error('Windows required');
  if (!process.env.SystemRoot) throw new Error('SystemRoot required');
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await promisify(execFile)(shell, ['-NoProfile', ...args],
    { windowsHide: true, signal, timeout, encoding: 'utf8', env });
  return stdout.trim();
}

// A fresh Windows runs no .ps1 file under its default execution policy (-File fails), but it does
// run commands. The picker's text is read from this package and run as one command, so the folder
// window opens without changing any setting. The path travels in the environment, never quoted.
export const PICKER_COMMAND = '& ([scriptblock]::Create([IO.File]::ReadAllText($env:SWG_FOLDER_PICKER)))';
function pickFolder(signal) {
  return runWindows(['-STA', '-NonInteractive', '-Command', PICKER_COMMAND], signal, 300000,
    { ...process.env, SWG_FOLDER_PICKER: script });
}

// Explorer's Copy as path can include quotes or the index filename. Only
// drive-rooted installation directories are accepted by the local setup form.
// Other systems pass their platform and take one absolute path from the root:
// no dot segments, no backslashes and no leading // (a network path).
// network: Windows may also name a shared folder, \\computer\share\SWG, as the native client allows.
const SHARE = /^\\\\[^\\?.][^\\]*\\[^\\]+(?:\\|$)/;
export function installationFolder(value, platform = 'win32', network = false) {
  if (typeof value !== 'string' || value.length > 1024 || /[\x00-\x1f\x7f]/.test(value)) return;
  if (platform !== 'win32') {
    const path = value.trim().replace(/^(["'])(.*)\1$/, '$2');
    if (!/^\/(?!\/)/.test(path) || path.includes('\\')) return;
    const parts = path.split('/').filter(Boolean);
    if (parts.some(part => part === '.' || part === '..')) return;
    if (parts.at(-1)?.toLowerCase() === 'sku0_client.toc') parts.pop();
    return '/' + parts.join('/');
  }
  const path = value.trim().replace(/^"(.*)"$/, '$1').replaceAll('/', '\\');
  const share = network && SHARE.test(path);
  if (!share && !/^[a-z]:\\/i.test(path)) return;
  const parts = path.slice(share ? 2 : 3).split('\\').filter(Boolean);
  if (parts.some(part => part === '.' || part === '..' || /[<>:"|?*]|[ .]$/.test(part) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part))) return;
  if (parts.at(-1)?.toLowerCase() === 'sku0_client.toc') parts.pop();
  if (share) return parts.length < 2 ? undefined : '\\\\' + parts.join('\\');
  return win32.join(path.slice(0, 3), ...parts);
}

// Only enumerate one level at a time. The web client gets directory names
// and a hint about the index, never file listings or archive contents here.
export async function listFolders(folder, signal, network = false) {
  try {
    if (folder === undefined || folder === null || folder === '') {
      // Ask Windows for assigned letters without touching disconnected drives.
      // Only this constant expression goes to PowerShell, never a supplied path.
      const drives = await runWindows(['-NonInteractive', '-Command', '[Environment]::GetLogicalDrives()'], signal, 4500);
      return { folder: '', folders: drives.split(/\r?\n/).filter(name => /^[A-Z]:\\$/i.test(name)) };
    }
    if (typeof folder !== 'string' || folder.length > 1024 || /[\x00-\x1f\x7f]/.test(folder)) {
      return { issue: 'folder' };
    }
    const isWinPath = process.platform === 'win32';
    const cleaned = folder.trim().replace(/^"(.*)"$/, '$1');
    let target;
    if (isWinPath) {
      if (cleaned.replaceAll('/', '\\').split('\\').includes('..')) return { issue: 'folder' };
      target = installationFolder(cleaned, 'win32', network);
      if (!target) return { issue: 'folder' };
    } else {
      if (cleaned.includes('\\') || !isAbsolute(cleaned) || cleaned.split('/').includes('..')) return { issue: 'folder' };
      target = resolve(cleaned);
    }
    target = await realpath(target);
    if (!(await stat(target)).isDirectory()) return { issue: 'folder' };
    const entries = await readdir(target, { withFileTypes: true });
    const linked = entry => { try { return entry.isSymbolicLink() && statSync(join(target, entry.name)).isDirectory(); } catch { return false; } };
    const folders = entries.filter(entry => !/^[.$]/.test(entry.name) && entry.name !== 'System Volume Information' &&
      (entry.isDirectory() || linked(entry)))
      .map(entry => entry.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const index = entries.some(entry => !entry.isDirectory() && ['sku0_client.toc', 'client.cfg'].includes(entry.name.toLowerCase()));
    const parent = isWinPath ? win32.dirname(target) : dirname(target);
    return { folder: target, parent: parent === target ? '' : parent, folders, index };
  } catch { return { issue: (folder === undefined || folder === null || folder === '') ? 'drives' : 'folder' }; }
}

// A folder on a drive, or for the native client on Windows also in a share. A network drive resolves to its share.
export function allowedRoot(folder, platform, network) {
  return platform === 'win32' ? /^[a-z]:\\/i.test(folder) || network && SHARE.test(folder) : !/^[\\/]{2}/.test(folder);
}

function save(file, config) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(temp, file);
  } catch (error) {
    if (error?.code !== 'EEXIST') {
      try { unlinkSync(temp); } catch {}
    }
    throw error;
  }
}

// Probe the archives named by the player's settings. Only missing required files stop native play.
function nativeStart(folder, names) {
  try {
    names ??= folderNames(folder);
    if (!names.has('client.cfg')) return { archives: 0, detail: 'client.cfg' };
    const { rows, missing, absent } = playerArchives(folder, names, playerSettings(folder, names).files);
    const few = list => list.slice(0, 5).join(', ') + (list.length > 5 ? ` and ${list.length - 5} more` : '');
    return { archives: rows.length, stop: few(missing), detail: few([...missing, ...absent]), hasIndex: names.has(MAIN_TOC) };
  } catch { return { archives: 0 }; }
}

// Keep the result of the winning probe. Let failure to list the selected folder reach the picker.
function gameFolder(folder) {
  const start = nativeStart(folder, folderNames(folder));
  if (start.archives) return { folder, start };
  let inside;
  try {
    for (const entry of readdirSync(folder, { withFileTypes: true }).filter(e => e.isDirectory()).slice(0, 200)) {
      const child = join(folder, entry.name);
      const probe = nativeStart(child);
      if (!probe.archives) continue;
      if (inside) return { folder, start };  // ambiguous
      inside = { folder: child, start: probe };
    }
  } catch {}
  if (inside) return inside;
  const parent = dirname(folder);
  if (parent !== folder) {
    const probe = nativeStart(parent);
    if (probe.archives) return { folder: parent, start: probe };
  }
  return { folder, start };
}

export class GameFiles {
  #file;
  #pick;
  #config = {};
  #state;
  #fallback;
  #assets;
  #splash;
  #splashTimer;
  #preparing;
  #loading;
  #retry;
  #generation = 0;
  #native;

  constructor({ file = settings, pick = pickFolder, client = process.env.SWG_CLIENT, native = false } = {}) {
    // native: the native client is installed. Whatever it can start from is accepted; the browser view's checks only leave a note.
    this.#native = native;
    this.#file = file;
    this.#pick = pick;
    this.#fallback = client ?? '';
  }

  get assets() { return this.#assets; }

  // Share one optional reader across native clients. Its rendered models
  // and archive index can be released once the group finishes loading.
  splashModel(id) {
    if (!this.#native || !this.#state?.ready) return;
    this.#splash ??= VisualAssets.forSplashes(this.#state.folder);
    clearTimeout(this.#splashTimer);
    this.#splashTimer = setTimeout(() => this.#closeSplash(), 60_000);
    this.#splashTimer.unref();
    return this.#splash.fighter(id);
  }

  #closeSplash() {
    clearTimeout(this.#splashTimer);
    this.#splash?.close()?.catch(() => {});
    this.#splash = undefined;
  }

  #failed(issue, detail, folder = '') {
    if (this.#assets) return { ...this.#state, issue, detail };
    if (this.#native && this.#state?.ready) return { ...this.#state, issue, detail };
    return this.#state = { ready: false, issue, detail, folder };
  }

  #closeAssets() {
    this.#closeSplash();
    this.#preparing?.candidate.close()?.catch(() => {});
    this.#preparing = undefined;
    this.#assets?.close()?.catch(() => {});
    this.#assets = undefined;
  }

  // Opening the native client needs no browser model index or decoding worker.
  #selectNative(folder, start, persist) {
    if (persist) {
      this.#config = { ...this.#config, client: folder };
      try { save(this.#file, this.#config); } catch {}   // kept until the web client closes
    }
    this.#closeAssets();
    this.#retry = undefined;
    return this.#state = { ready: true, folder, archives: start.archives, ...this.#saved(),
      ...(!start.hasIndex && { note: 'index', detail: MAIN_TOC }), ...(start.stop && { missing: start.stop }) };
  }

  // An earlier version could save the choice of an edition. The value stays in the settings file and is never written
  // here. Only 'historical' still has a meaning: the page tells that player why the native client differs.
  #saved() { return this.#config.edition === 'historical' ? { savedEdition: 'historical' } : {}; }

  async #open(folder, persist, signal) {
    const gen = ++this.#generation;
    if (!folder) return this.#failed('missing');
    if (typeof folder !== 'string' || folder.length > 1024 || /[\x00-\x1f\x7f]/.test(folder) ||
        !allowedRoot(folder, process.platform, this.#native) || !isAbsolute(folder)) {
      return this.#failed('folder');
    }
    folder = resolve(folder);
    let start;
    try {
      folder = realpathSync.native(folder);   // a link is followed once, here
      if (!allowedRoot(folder, process.platform, this.#native) || !lstatSync(folder).isDirectory()) return this.#failed('folder', undefined, folder);
      if (this.#native) ({ folder, start } = gameFolder(folder));
    } catch { return this.#failed('folder', undefined, folder); }

    if (signal?.aborted) return this.#state;
    if (start) return start.archives ? this.#selectNative(folder, start, persist) : this.#failed('startup', start.detail, folder);
    let candidate, report;
    const onAbort = () => {
      if (candidate && candidate !== this.#assets) candidate.close()?.catch(() => {});
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
    try {
      // Verify a new reader and its real decoding worker before replacing the old one.
      try {
        candidate = new VisualAssets(this.#config.clientdata || undefined, folder);
        report = await candidate.prepare();
      } catch { report = { issue:'unreadable' }; }
      if (signal?.aborted || this.#generation !== gen) return this.#state;
      if (report.issue) return this.#failed(report.issue, report.detail, folder);
      if (persist) {
        const config = { ...this.#config, client: folder };
        try { save(this.#file, config); }
        catch { return this.#failed('save', undefined, folder); }
        this.#config = config;
      }
      this.#assets?.close()?.catch(() => {});
      this.#assets = candidate;
      this.#retry = undefined;
      return this.#state = { ready: true, folder, ...report, ...this.#saved() };
    } catch { return this.#failed('unreadable', undefined, folder); }
    finally {
      signal?.removeEventListener?.('abort', onAbort);
      if (candidate !== this.#assets) candidate?.close()?.catch(() => {});
    }
  }

  reload() {
    if (this.#loading) return this.#loading;
    this.close();
    this.#retry = undefined;
    this.#config = {};
    try {
      const raw = readSettings(this.#file);
      if (raw !== undefined) {
        const data = parseUniqueJson(raw);
        if (!data || typeof data !== 'object' || Array.isArray(data) ||
            (Object.hasOwn(data, 'edition') && !['historical', 'source'].includes(data.edition)) ||
            ['client', 'clientdata'].some(key => Object.hasOwn(data, key) && typeof data[key] !== 'string')) {
          return this.#failed('settings');
        }
        const config = Object.create(null);
        if (data.edition === 'historical') config.edition = data.edition;
        for (const key of ['client', 'clientdata']) {
          if (Object.hasOwn(data, key)) config[key] = data[key];
        }
        this.#config = config;
      }
    } catch {
      return this.#failed('settings');
    }
    const loading = this.#open(this.#config.client || this.#fallback, false)
      .finally(() => { if (this.#loading === loading) this.#loading = undefined; });
    this.#loading = loading;
    return loading;
  }

  status(recheck = false) {
    if (!this.#state) return this.reload();
    if (recheck && this.#assets) {
      const error = this.#assets.checkFiles();
      if (error) {
        const { folder } = this.#state;
        this.#assets.close()?.catch(() => {});
        this.#assets = undefined;
        this.#state = undefined;
        if (this.#native) return this.#open(folder, false);
        return this.#failed(error.issue, error.detail, folder);
      }
    }
    if (recheck && this.#native && this.#state.ready) {
      const { folder, missing, ...rest } = this.#state;
      const { archives, stop } = nativeStart(folder);
      if (!this.#assets && !archives) {
        this.#closeAssets();
        this.#state = undefined;
        return this.#open(folder, false);
      }
      // Missing native archives can still leave a usable browser view.
      if (stop !== (missing ?? '') || archives !== rest.archives)
        this.#state = { ...rest, folder, archives, ...(stop && { missing: stop }) };
    }
    return this.#state;
  }

  async choose(signal, path) {
    if (signal?.aborted) return this.#state;
    await this.status(true);
    if (signal?.aborted) return this.#state;
    if (path !== undefined && path !== null && typeof path !== 'string') return this.#failed('folder');
    let folder;
    try { folder = path ?? await this.#pick(signal); }
    catch { return signal?.aborted ? this.#state : this.#failed('picker'); }
    if (!folder || signal?.aborted) return this.#state;
    if (typeof folder !== 'string') return this.#failed('picker');
    const expected = this.#generation + 1;
    const result = await this.#open(folder, true, signal);
    if (this.#generation === expected && !signal?.aborted) {
      this.#retry = !result?.ready ? folder : undefined;
    }
    return result;
  }

  recheck(signal) {
    return this.#retry ? this.choose(signal, this.#retry) : this.reload();
  }

  // Concurrent browser previews and logins share one verification of this selection.
  #prepareBrowser(folder) {
    const candidate = new VisualAssets(this.#config.clientdata || undefined, folder);
    const ready = candidate.prepare().then(report => {
      if (this.#preparing?.candidate !== candidate) return;
      if (report.issue) this.#state = { ...this.#state, note: report.issue, detail: report.detail };
      else {
        this.#closeSplash();
        this.#assets = candidate;
      }
    }).finally(() => {
      if (this.#preparing?.candidate === candidate) this.#preparing = undefined;
      if (candidate !== this.#assets) candidate.close()?.catch(() => {});
    });
    return this.#preparing = { candidate, ready };
  }

  async requireAssets() {
    const state = await this.status(true);
    if (this.#native && (!state?.ready || state.folder !== this.#state?.folder)) throw new LoginError('gameFiles');
    if (this.#native && !this.#assets) {
      try {
        const { candidate, ready } = this.#preparing ?? this.#prepareBrowser(state.folder);
        await ready;
        if (this.#assets === candidate) return candidate;
      } catch {}
      throw new LoginError('gameFiles');
    }
    if (!this.#assets) throw new LoginError('gameFiles');
    return this.#assets;
  }

  close() {
    this.#generation++;
    this.#loading = undefined;
    this.#closeAssets();
    this.#state = undefined;
  }
}

// The Windows launcher uses the same validation and persistence as the browser.
const isMain = import.meta.main ?? (() => {
  if (!process.argv[1]) return false;
  try {
    return sameRealPath(realpathSync.native(fileURLToPath(import.meta.url)), realpathSync.native(resolve(process.argv[1])));
  } catch {
    return false;
  }
})();

if (isMain) {
  const files = new GameFiles();
  const previous = await files.status();
  const result = await files.choose(undefined, process.argv[2]);
  if (result === previous) console.log('Folder selection cancelled.');
  else if (result.issue) {
    console.error('Cannot use that SWG installation (%s). Check the game folder, sku0_client.toc and TRE archives.',
      result.detail || result.issue);
    process.exitCode = 1;
  } else console.log('Verified %d assets in %d archives. Saved %s', result.count, result.archives, result.folder);
  files.close();
}
