// Page side of the native SwgClient (WebAssembly) boot, served at /native/native-boot.mjs.
// Mirrors the boot harness: lays out the loose cfgs in /swg (the client reads
// them from the current directory), mounts the per-account profile at /profile
// (IDBFS), binds the sealed archive catalog, then runs the launcher's command line
// SwgClient_r.exe --. Archive bytes are read later by
// the native OsFile over /native/archive/<id>; nothing is staged in the virtual FS.
const BASE = '/native/';

// Keep the player's game files in sync with LOOSE_NAME in lib/player-archives.js.
const PLAYER_FILE_RE = /^(?:[a-z0-9_-][a-z0-9_.-]*\/)+[a-z0-9_-][a-z0-9_.-]*\.(?:iff|dds|msh|sht|mgn|stf|ans|wav|snd|lod|cdf|apt|flr|lmg|sat|prt|cef|spr|psh|qst|vsh|eft|pal|mp3|tga|pob|inc|skt|ilf|lat|cmp|sfp|swh|trn|lay|ltn|ssa|lsb|pst|ffe|pln|mkr|ws|ash|trt|ui)$/;
function validatePlayerFiles(rows, edition) {
  if (rows === undefined) return [];
  if (edition !== 'source' || !Array.isArray(rows) || !rows.length || rows.length > 3584)
    throw Error('invalid game file list');
  for (const row of rows) {
    const { name, bytes } = row ?? {};
    if (typeof name !== 'string' || name.length >= 260 || name.includes('..') ||
        !Number.isInteger(bytes) || bytes < 1 || bytes > 2147483647 ||
        (name === 'defaultLights.iff' ? bytes !== 24 : !PLAYER_FILE_RE.test(name)))
      throw Error('invalid game file');
  }
  return rows;
}
const ARCHIVE_NAME_RE = /^[a-z0-9_][a-z0-9_.-]{0,90}\.(tre|toc)$/;
const HEX32_RE = /^[0-9a-f]{32}$/;
const PROFILE_NS_RE = /^swg-v1-source-[0-9a-f]{12}$/;
const PROFILE_NS_HISTORICAL_RE = /^swg-v1-historical-[0-9a-f]{12}$/;
const PLAYER_CFG_RE = /^[a-z0-9_][a-z0-9_.-]{0,60}\.(cfg|inc)$/;
const ACCOUNT_CFG = 'start_page_sign_in.cfg';
const PAGE_CFGS = new Set(['historical.cfg', 'display_fit.cfg', ACCOUNT_CFG]);

// Same checks as the archive adapter's install.mjs: one sealed, immutable table
// per module. Returns the mount summary sorted by priority.
export function bindArchives(m, catalog, onTelemetry) {
  if (!catalog || catalog.version !== 1 || !Array.isArray(catalog.files) ||
      !['historical', 'source'].includes(catalog.edition) ||
      !catalog.files.length || catalog.files.length > 512 || m._swg_archive_count() !== 0)
    throw Error('invalid native archive catalog');
  const paths = new Set(), ids = new Set(), mounts = [];
  for (const row of catalog.files) {
    const { name, id, bytes, priority } = row ?? {};
    if (typeof name !== 'string' || !ARCHIVE_NAME_RE.test(name) || name.includes('..') ||
        typeof id !== 'string' || !HEX32_RE.test(id) || !Number.isInteger(bytes) || bytes < 36 || bytes > 2147483647 ||
        paths.has(name) || ids.has(id)) throw Error('invalid native archive record');
    paths.add(name); ids.add(id);
    if (priority !== null) {
      if (!Number.isInteger(priority) || priority < 0 || priority > 99) throw Error('invalid mount priority');
      mounts.push({ name, priority });
    }
  }
  const loose = validatePlayerFiles(catalog.playerFiles, catalog.edition);
  for (const { name, id } of loose) {
    if (typeof id !== 'string' || !HEX32_RE.test(id) || paths.has(name) || ids.has(id))
      throw Error('invalid loose resource identity');
    paths.add(name);
    ids.add(id);
  }
  const nameBytes = loose.length ? 260 : 96;
  const stagingBytes = nameBytes + 36;
  const p = m._malloc(stagingBytes);
  if (!p) throw Error('cannot stage native archive catalog');
  const isMemory64 = typeof p === 'bigint';
  try {
    if (typeof p !== 'number' && typeof p !== 'bigint') throw Error('invalid native archive staging range');
    // Native calls retain their pointer type. Only the typed array needs a
    // Number offset, which must represent the entire allocation exactly.
    const base = Number(p);
    const end = base + stagingBytes;
    if (base < 1 || !Number.isSafeInteger(end)) throw Error('invalid native archive staging range');
    const idPtr = typeof p === 'bigint' ? p + BigInt(nameBytes) : p + nameBytes;
    const staging = new Uint8Array(stagingBytes);
    const idStaging = staging.subarray(nameBytes, nameBytes + 33);
    const register = list => {
      for (let i = 0; i < list.length; i++) {
        const { name, id, bytes } = list[i];
        // A registration may grow memory and replace the exported heap view.
        const heap = m.HEAPU8;
        if (!(heap?.byteLength >= end)) throw Error('native archive staging exceeds the current heap');
        const nameLen = name.length;
        for (let j = 0; j < nameLen; j++) staging[j] = name.charCodeAt(j);
        staging[nameLen] = 0;
        for (let j = 0; j < 32; j++) idStaging[j] = id.charCodeAt(j);
        heap.set(staging.subarray(0, nameLen + 1), base);
        heap.set(idStaging, base + nameBytes);
        if (m._swg_archive_add(p, idPtr, bytes) !== 1) throw Error('cannot register archive');
      }
    };
    register(catalog.files);
    if (loose.length) register(loose);
    if (m._swg_archive_seal() !== paths.size) throw Error('cannot seal archive catalog');
  } finally { m._free(p); }
  if (typeof onTelemetry === 'function') onTelemetry({ memory64: isMemory64, archiveCount: paths.size });
  return mounts.sort((a, b) => a.priority - b.priority);
}

export const hasArchiveExports = m => Boolean(m) && ['_swg_archive_add', '_swg_archive_seal', '_swg_archive_count', '_malloc', '_free']
  .every(k => typeof m[k] === 'function');

const FETCH_TIMEOUT_MS = 15000;

function hasUnexpectedMime(response, expected) {
  const raw = response?.headers?.get?.('content-type');
  if (typeof raw !== 'string') return false;
  return raw.split(';', 1)[0].trim().toLowerCase() !== expected;
}

async function cancelBody(response) {
  try { await response?.body?.cancel?.(); } catch {}
}

async function withTimeout(fn, timeoutMs = FETCH_TIMEOUT_MS, outerSignal = null) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer;
  let onOuterAbort;
  if (controller) {
    if (outerSignal) {
      if (outerSignal.aborted) {
        controller.abort(outerSignal.reason);
      } else if (typeof outerSignal.addEventListener === 'function') {
        onOuterAbort = () => controller.abort(outerSignal.reason);
        outerSignal.addEventListener('abort', onOuterAbort, { once: true });
      }
    }
    if (!controller.signal.aborted && timeoutMs > 0) {
      timer = setTimeout(() => {
        const err = typeof DOMException === 'function'
          ? new DOMException('Request timed out', 'TimeoutError')
          : Error('Request timed out');
        controller.abort(err);
      }, timeoutMs);
      timer?.unref?.();
    }
  }
  try {
    return await fn(controller?.signal);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onOuterAbort && typeof outerSignal?.removeEventListener === 'function') {
      outerSignal.removeEventListener('abort', onOuterAbort);
    }
  }
}

async function getJson(url, headers = {}, inspect, outerSignal = null) {
  return withTimeout(async signal => {
    const init = { mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error', headers };
    if (signal) init.signal = signal;
    const r = await fetch(url, init);
    if (r.status !== 200) {
      if (hasUnexpectedMime(r, 'application/json')) {
        await cancelBody(r);
        throw Error(String(r.status));
      }
      const body = await r.json().catch(() => null);
      const error = Error((body && typeof body === 'object' && typeof body.error === 'string' && body.error) || String(r.status));
      // Missing archive names (file names only) for the player-facing message.
      if (Array.isArray(body?.missing)) error.missing = body.missing.filter(n => typeof n === 'string' && ARCHIVE_NAME_RE.test(n)).slice(0, 20);
      throw error;
    }
    if (hasUnexpectedMime(r, 'application/json')) {
      await cancelBody(r);
      throw Error('Invalid native response.');
    }
    const body = await r.json();
    inspect?.(r.headers);
    return body;
  }, FETCH_TIMEOUT_MS, outerSignal);
}

// config.json answers 409 {error:'selection'} when the game folder or its files could
// not be read; say so in a sentence instead of the bare code.
const galaxyMessages = Object.freeze({
  'galaxy-enrollment':'The selected enrollment file changed or is unavailable. Check the file and restart the gateway.',
  'galaxy-endpoint':'Choose the login server in your galaxy enrollment. Check the login port and connection address.',
  'galaxy-build':'This galaxy requires a different Web Client build. Check the approved Solo or Multi build with the operator.',
  'galaxy-sku':'A required expansion is unavailable. Check the game folder and installed expansion settings.',
  'galaxy-timeout':'The galaxy file check timed out. Finish any patching and reload the client.',
  'galaxy-ambiguous':'More than one file could supply the same required name. Review duplicate archive entries and aliases.',
  'galaxy-preload':'A required file is preloaded. Check the preload settings with the operator before starting again.',
  'galaxy-busy':'Another game folder is being checked for this galaxy. Retry after its file check finishes.',
  'galaxy-missing':'Some required galaxy files are missing. Install the approved player files and check the selected game folder.',
  'galaxy-version':'A required file has a different size or digest. Review your installed version and higher priority files.',
  'galaxy-unverified':'The galaxy files could not be verified. Check the game folder, active archives and release with the operator.'
});

function configError(error) {
  const code = safeErrorText(error);
  if (Object.hasOwn(galaxyMessages,code)) return Error(galaxyMessages[code]);
  if (code === 'outpost')
    return Error('This JAFFM Outpost profile is unavailable for the selected game or Web Client build. Open Mods on the start page to review the profile or disable it.');
  if (code === 'selection' || code === '409')
    return Error('The game folder could not be read, or it changed while the page was starting. Check the folder in the web client, then reload the page.');
  return error;
}

// Player-friendly diagnostics for known /native/archive/manifest pin errors.
// Unknown error strings pass through untouched for sanitization and contract tests.
function manifestError(error) {
  const code = safeErrorText(error);
  if (code === 'archives' && error?.missing?.length) {
    const one = error.missing.length === 1;
    const names = error.missing.slice(0, 5).join(', ') + (error.missing.length > 5 ? ` and ${error.missing.length - 5} more` : '');
    return Error(`Your game folder is missing ${one ? 'this file' : 'these files'}: ${names}. Add ${one ? 'it' : 'them'}, or choose the folder that has ${one ? 'it' : 'them'}.`);
  }
  if (code === 'archives') {
    return Error('The game archives could not be verified. Check that the selected folder contains the unmodified .tre/.toc files matching indices.json (no symlinks).');
  }
  if (code === 'damaged' && error?.missing?.length)
    return Error(`This game file cannot be read: ${error.missing[0]}. It may be damaged or a link. Copy it again from your installation, then reload the page.`);
  if (code === 'noMounts')
    return Error('Your game folder has no client.cfg, or it names no game archives, so the game would not find its files. Choose the folder your game starts from.');
  if (code === 'noCatalog') {
    return Error('The native client folder is missing indices.json, the list of game archives. Use a package that includes it.');
  }
  if (code === 'gameFiles') return Error('Choose a game folder in the web client first.');
  if (code === 'selection' || code === '409') return Error('The game selection changed. Reload the page.');
  return error;
}

// Module options for the two display contracts. present=draw: canvas #draw (offscreen,
// moved to the pthread at link time), no mainScriptUrlOrBlob (assertion builds
// reject it). present=canvas: as the boot harness. SWG_FULLSCREEN: the client's fullscreen takes the
// whole page, which #canvas already fills, so the status line and dialogs stay visible in it.
export function displayOptions(config, input, draw) {
  if (config.present === 'draw') return { canvas: draw, SWG_CANVAS: '#canvas', SWG_FULLSCREEN: ':root' };
  return { canvas: input, SWG_CANVAS: '#canvas', SWG_FULLSCREEN: ':root', mainScriptUrlOrBlob: BASE + config.entry };
}

/**
 * Attach per-edition persistent user filesystems.
 * Uses SWGUSERFS at /swg when available with a namespace, and mounts IDBFS
 * at /profile (namespaced via symlink when FS.symlink and profileNamespace are
 * available) so Win32Registry's /profile/registry.dat persists across reloads.
 */
const profileDetach = new WeakMap();

// Only the explicitly enabled, same-origin multi-client host may supply a
// shared context. Query text alone cannot opt a normal client into this path.
function sharedGpuHost(config, page) {
  const at = page.location;
  if (!config.sharedGpu && !new URLSearchParams(at?.search ?? '').has('sharedGpu')) return null;
  if (config.sharedGpu !== true || config.present !== 'draw' ||
      at?.protocol !== 'http:' || at.hostname !== '127.0.0.1' ||
      at.pathname !== '/native/' || at.search !== '?sharedGpu=1' || at.hash ||
      (config.udp !== undefined && new URL(config.udp).href !== 'ws://' + at.host + '/udp') ||
      !page.parent || page.parent === page || page.parent !== page.top)
    throw Error('Open the shared Classic client from /native/multi.html on its dedicated gateway.');
  const parent = page.parent;
  const frame = page.frameElement;
  if ((page.document && (!frame || !frame.isConnected || frame.contentWindow !== page ||
      frame.contentDocument !== page.document || frame.ownerDocument !== parent.document)) ||
      parent.location.origin !== at.origin || parent.location.pathname !== '/native/multi.html' ||
      parent.location.search || parent.location.hash || typeof parent.SWGClassicHost?.acquire !== 'function')
    throw Error('The Classic graphics host is unavailable. Reopen /native/multi.html.');
  return parent.SWGClassicHost;
}

// Install before the module factory. Keep the original WebGL2 attributes and
// let the host use the ordinary 2D path on this canvas for presentation.
let activeSharedGpu;
function bindSharedGpu(page, host, draw, config) {
  if (!draw || typeof draw.getContext !== 'function') throw Error('Missing Classic drawing canvas.');
  const before = Object.getOwnPropertyDescriptor(draw, 'getContext');
  const original = draw.getContext;
  let session, pendingPlanet, hasPlanet = false, closed = false;
  function request(kind, attributes) {
    if (kind !== 'webgl2' || this !== draw) return Reflect.apply(original, this, arguments);
    if (closed) return null;
    if (!session) {
      // Startup may have awaited a large download. Recheck the live
      // frame and host before the first allocation, even after a tab close.
      if (sharedGpuHost(config, page) !== host || (page.document &&
          (page.document.getElementById('draw') !== draw || draw.ownerDocument !== page.document)))
        throw Error('This client no longer belongs to the active host.');
      const next = host.acquire(page, draw, attributes);
      try {
        if (closed || !next?.context ||
            !['setPlanet', 'present', 'dispose', 'stats'].every(k => typeof next[k] === 'function'))
          throw Error('Shared graphics could not attach to this client.');
        if (hasPlanet) next.setPlanet(pendingPlanet);
        session = next;
      } catch (error) {
        try { next?.dispose?.(); } catch {}
        throw error;
      }
    }
    return session.context;
  }
  function dispose() {
    if (closed) return;
    closed = true;
    if (activeSharedGpu === bridge) activeSharedGpu = undefined;
    page.removeEventListener?.('pagehide', dispose);
    // Some Emscripten targets save getContext under this key before wrapping
    // it for Safari. Undo only wrappers that belong to this exact session.
    const wrapped = draw.getContextSafariWebGL2Fixed === request;
    if (wrapped) delete draw.getContextSafariWebGL2Fixed;
    if (draw.getContext === request || wrapped) {
      if (before) Object.defineProperty(draw, 'getContext', before);
      else delete draw.getContext;
    }
    const old = session;
    session = pendingPlanet = undefined;
    try { old?.dispose(); } catch {}
  }
  const bridge = Object.freeze({
    get context() { return session?.context ?? null; },
    get active() { return session?.active ?? false; },
    setPlanet(id) {
      if (closed) return false;
      if (session) return session.setPlanet(id);
      pendingPlanet = id;
      hasPlanet = true;
      return true;
    },
    present() { return session ? session.present() : false; },
    stats() { return session?.stats() ?? null; },
    dispose,
  });
  Object.defineProperty(draw, 'getContext', { configurable: true, writable: true, value: request });
  activeSharedGpu = bridge;
  page.addEventListener?.('pagehide', dispose);
  return bridge;
}

function stopUserFs(userFs, mountpoint = '/swg') {
  if (!userFs || typeof userFs !== 'object') return;
  try {
    if (typeof userFs.detach === 'function') {
      userFs.detach(mountpoint);
      return;
    }
    const mounts = userFs.mounts;
    if (!Array.isArray(mounts)) return;
    for (const m of mounts) {
      if (!m || typeof m !== 'object' || m.mountpoint !== mountpoint) continue;
      try { m.tracking = false; } catch {}
      try {
        if (m.timer) {
          clearTimeout?.(m.timer);
          m.timer = 0;
        }
      } catch {}
      try {
        if (Array.isArray(m.ops)) m.ops.length = 0;
      } catch {}
    }
  } catch (error) {
    console.warn('native client: userfs detach failed:', safeErrorText(error));
  }
}

function loadStockModule() {
  return import(import.meta.url.endsWith('/native-boot.mjs') ? BASE + 'native-stock.mjs' : './stock.mjs');
}

export async function attachUserProfile(Module, config, inputs, { screenshots, stockPromise, signal } = {}) {
  if (config?.sharedGpu === true) {
    // /swg is already on this module's private MEMFS. Do not mount, restore,
    // broadcast, import, or flush either persistent store in a shared child.
    Module.FS.mkdir('/profile');
    return { mode: 'memory', flush() {} };
  }
  const ns = config?.profileNamespace;
  const hasUserFs = Boolean(Module.SWGUSERFS && typeof Module.SWGUSERFS.attach === 'function' && ns);
  let detachScreenshots = null, ownedMount = null;
  if (hasUserFs) {
    // Read startup configuration from this selection on every launch. The
    // browser keeps the game's IFF settings and per-character layouts.
    const options = { mountpoint: '/swg', namespace: ns, inputs, ignoreRootConfigs: true };
    if (config.edition === 'historical') {
      const { mapStockRestore } = await (stockPromise ?? loadStockModule());
      options.mapRestoredFile = mapStockRestore;
    }
    // Older compiled modules skip restoration of root configs, but do
    // not evict a one-use launch file written by an earlier bundle.
    const userFs = Module.SWGUSERFS;
    if (userFs.MEMORY_ONLY_CFG !== ACCOUNT_CFG && typeof indexedDB !== 'undefined' &&
        typeof IDBKeyRange !== 'undefined' && typeof userFs.openDb === 'function' &&
        typeof userFs.dropRows === 'function') {
      const db = await userFs.openDb(ns);
      try { await userFs.dropRows(db, [IDBKeyRange.bound(ACCOUNT_CFG, ACCOUNT_CFG + '\u0001', false, true)]); }
      finally { db.close(); }
    }
    signal?.throwIfAborted?.();
    // The linked bundles register a new mount synchronously, then await the
    // profile read. A superseded read must not discard another launch's saves
    // by comparing them against obsolete folder inputs.
    const index = userFs.mounts?.length;
    const attaching = userFs.attach(options);
    const mount = userFs.mounts?.[index];
    const owns = mount?.mountpoint === options.mountpoint && mount.namespace === ns;
    if (owns) ownedMount = mount;
    const abandon = () => {
      if (!owns || !mount.ignored || !mount.inputs) return;
      for (const path of mount.inputs.keys()) mount.ignored.add(path.split('/', 1)[0]);
    };
    if (signal?.aborted) abandon();
    else signal?.addEventListener('abort', abandon, { once: true });
    try { await attaching; }
    finally {
      signal?.removeEventListener('abort', abandon);
      if (signal?.aborted && !owns && !userFs.mounts?.length) stopUserFs(userFs);
      if (signal?.aborted && owns) {
        stopUserFs({ mounts: [mount] });
        mount.channel?.close?.();
        mount.db?.close?.();
      }
    }
    signal?.throwIfAborted?.();
    if (typeof screenshots?.attachToUserFs === 'function') {
      detachScreenshots = screenshots.attachToUserFs(Module.SWGUSERFS);
    }
  }
  const FS = Module.FS;
  const hasIdbfs = Boolean(FS && Module.IDBFS);
  if (hasIdbfs) {
    const useSymlink = Boolean(ns && typeof FS.symlink === 'function');
    const mountDir = useSymlink ? '/profile-' + ns : '/profile';
    let dirCreated = false;
    let mounted = false;
    let symlinkCreated = false;
    try {
      FS.mkdir(mountDir);
      dirCreated = true;
      FS.mount(Module.IDBFS, {}, mountDir);
      mounted = true;
      if (useSymlink) {
        FS.symlink(mountDir, '/profile');
        symlinkCreated = true;
      }
      await new Promise((ok, bad) => FS.syncfs(true, e => e ? bad(e) : ok()));
      signal?.throwIfAborted?.();
    } catch (error) {
      if (symlinkCreated && typeof FS.unlink === 'function') {
        try { FS.unlink('/profile'); } catch {}
      }
      if (mounted && typeof FS.unmount === 'function') {
        try { FS.unmount(mountDir); } catch {}
      }
      if (dirCreated && typeof FS.rmdir === 'function') {
        try { FS.rmdir(mountDir); } catch {}
      }
      if (typeof detachScreenshots === 'function') {
        try { detachScreenshots(); } catch (err) { console.warn('native client: screenshot detach failed:', safeErrorText(err)); }
      }
      if (hasUserFs) stopUserFs(Module.SWGUSERFS, '/swg');
      throw error;
    }
  }
  // Each lifecycle event still starts both saves immediately. Events can nest
  // (e.g. pagehide from a flush) and writes can finish in either order.
  let pending, finish, count = 0, unsaved = false;
  function failed() {
    unsaved = true;
    try { console.warn('native client: profile save did not complete'); }
    catch (error) { try { console.warn('native client: profile flush failed:', safeErrorText(error)); } catch {} }
  }
  const profile = {
    mode: hasUserFs ? (hasIdbfs ? 'userfs+idbfs' : 'userfs') : 'idbfs',
    ...(screenshots ? { screenshots } : {}),
    // Only a bound mount can report queued work and transfer ownership.
    // Older modules with a fire-and-forget flush keep their exit behavior.
    get managed() { return Boolean(ownedMount); },
    // The running game can queue another turn after flush() has settled.
    // Detaching a mount discards that queue.
    get queued() {
      return Boolean(ownedMount?.tracking && (ownedMount.flushing || ownedMount.ops?.length));
    },
    get saving() { return ownedMount ? pending : undefined; },
    get unsaved() { return Boolean(ownedMount && unsaved); },
    flush() {
      if (!hasUserFs && !hasIdbfs) return;
      if (count++ === 0) {
        unsaved = false;
        pending = new Promise(resolve => { finish = resolve; });
      }
      const writes = [];
      if (hasUserFs) {
        try { writes.push(Promise.resolve(Module.SWGUSERFS.flush?.()).catch(failed)); }
        catch { failed(); }
      }
      if (hasIdbfs) {
        writes.push(new Promise((resolve, reject) => {
          FS.syncfs(false, error => error ? reject(error) : resolve());
        }).catch(failed));
      }
      Promise.all(writes).then(() => {
        if (--count) return;
        finish(!unsaved);
        pending = finish = undefined;
      });
      return pending;
    },
  };
  if (typeof detachScreenshots === 'function' || hasUserFs) {
    let detached = false;
    profileDetach.set(profile, () => {
      if (detached) return;
      detached = true;
      if (typeof detachScreenshots === 'function') {
        try { detachScreenshots(); } catch (err) { console.warn('native client: screenshot detach failed:', safeErrorText(err)); }
      }
      if (hasUserFs) stopUserFs(Module.SWGUSERFS, '/swg');
    });
  }
  return profile;
}

const SAFE_ENTRY = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}\.(?:mjs|js)$/;
const LOGIN_CFG = 'login.cfg';
const CLIENT_CFG = 'client.cfg';
const SERVER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SERVER_HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)$/;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

function hasSelectedServer(config) {
  return config?.selectedServer !== undefined && config?.selectedServer !== null;
}

const isIpv4 = host => IPV4_RE.test(host) && host.split('.').every(o => /^(?:0|[1-9]\d{0,2})$/.test(o) && Number(o) <= 255);

function validSelectedServer(value) {
  if (value === undefined || value === null) return true;
  if (typeof value !== 'object' || Array.isArray(value)) return false;
  const host = Object.hasOwn(value, 'host') ? value.host : undefined;
  const port = Object.hasOwn(value, 'port') ? value.port : undefined;
  const id = Object.hasOwn(value, 'id') ? value.id : undefined;
  const name = Object.hasOwn(value, 'name') ? value.name : undefined;
  if (typeof host !== 'string' || !host.length || host.length > 253 ||
      !(isIpv4(host) || SERVER_HOST_RE.test(host.toLowerCase())))
    return false;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  if (id !== undefined && (typeof id !== 'string' || !SERVER_ID_RE.test(id))) return false;
  if (name !== undefined && (typeof name !== 'string' || !name.length || name.length > 128 || CONTROL_CHARS_RE.test(name)))
    return false;
  return true;
}

function sameSelectedServer(a, b) {
  const hasA = a !== undefined && a !== null;
  const hasB = b !== undefined && b !== null;
  if (!hasA && !hasB) return true;
  if (!hasA || !hasB) return false;
  return validSelectedServer(a) && validSelectedServer(b) &&
    a.host === b.host && a.port === b.port && a.id === b.id && a.name === b.name;
}

const OUTPOST_FIELDS = ['generation', 'capability', 'bytes'];
const PALETTE_SLOTS = ['AccentDark', 'AccentLight', 'BaseDark', 'BaseLight', 'Highlight', 'TextDark', 'TextLight'];
const PAINTING_BYTES = 174776; // Headerless 512 × 512 BC1 chain through 1 × 1.

function exactFields(value, fields) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
}

const ADMISSION_FIELDS = ['generation','bytes','capabilities'];
function validAdmission({ edition, archives, memory64, selectedServer, admission }) {
  return admission === undefined || (edition === 'source' && memory64 === true && archives === true &&
    !!selectedServer && exactFields(admission, ADMISSION_FIELDS) &&
    typeof admission.generation === 'string' && /^[a-f0-9]{64}$/.test(admission.generation) &&
    Array.isArray(admission.capabilities) && admission.capabilities.length <= 20 &&
    new Set(admission.capabilities).size === admission.capabilities.length &&
    Object.keys(admission.capabilities).length === admission.capabilities.length &&
    admission.capabilities.every(id => typeof id === 'string' && /^web\.[a-z][a-z-]{0,56}\/1$/.test(id)) &&
    Number.isInteger(admission.bytes) && admission.bytes > 46 && admission.bytes <= 8 + 1024*(38+259));
}

// Shared APIs expose multiple independently addressable slots. Check each
// requested slot on this module before staging any personal settings.
async function checkGalaxyCapabilities(Module, ids) {
  if (!ids.length) return;
  const direct = { 'web.hud/1':'hud', 'web.palette/1':'palette', 'web.accent/1':'palette',
    'web.painting/1':'painting', 'web.typography/1':'typography' };
  const supports = (family, ...args) => typeof Module['_swg_' + family + '_set_v1'] === 'function' &&
    typeof Module['_swg_' + family + '_status_v1'] === 'function' && Module['_swg_' + family + '_status_v1'](...args) === 0;
  let adapters;
  for (const id of ids) {
    if (Object.hasOwn(direct,id)) {
      if (!supports(direct[id]) || (id === 'web.typography/1' && !supports('hud')))
        throw Error(galaxyMessages['galaxy-build']);
    } else {
      adapters ??= await import('../outpost/adapters/index.mjs').catch(() => { throw Error(galaxyMessages['galaxy-build']); });
      const adapter = adapters.adapterFor(id);
      if (!adapter || !supports(adapters.familyOf(adapter), adapter.slot)) throw Error(galaxyMessages['galaxy-build']);
    }
  }
}

function admissionError(state) {
  switch (state) {
    case -1: return 'The client rejected the required file list. Reload with the approved galaxy release.';
    case -2: return galaxyMessages['galaxy-sku'];
    case -3: return 'A personal setting changes a file required by this galaxy. Disable the conflicting setting in Mods and restart.';
    case -4: return 'A mounted galaxy file is unavailable or preloaded. Check your files and preload settings with the operator.';
    case -5: return galaxyMessages['galaxy-version'];
    case -6: return 'The game could not read or decompress a required file. Check file integrity and available memory.';
    default: return galaxyMessages['galaxy-unverified'];
  }
}

function validOutpost({ edition, outpost }) {
  return outpost === undefined || (edition === 'source' && exactFields(outpost, OUTPOST_FIELDS) &&
    ['web.profile/1', 'web.profile.vitals/1', 'web.profile.adapters/1'].includes(outpost.capability) && typeof outpost.generation === 'string' &&
    /^[0-9a-f]{64}$/.test(outpost.generation) && Number.isInteger(outpost.bytes) &&
    outpost.bytes > 0 && outpost.bytes <= 245760);
}

function paletteColors(palette) {
  const invalid = Error('Invalid JAFFM Outpost palette. Check the selected palette in Mods.');
  const reserved = ['base', 'prototype', ...Object.getOwnPropertyNames(Object.prototype).map(key => key.toLowerCase())];
  if (!exactFields(palette, ['key', 'label', 'ground', 'space']) ||
      typeof palette.key !== 'string' || !/^[a-z][a-z0-9_]{0,31}$/.test(palette.key) || reserved.includes(palette.key) ||
      typeof palette.label !== 'string' || [...palette.label].length > 48 ||
      !/[^\s\p{Default_Ignorable_Code_Point}]/u.test(palette.label) ||
      /[\\<>\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(palette.label)) throw invalid;
  // Only fixed-order RGB integers cross the Wasm boundary. Names stay in the launcher.
  const colors = [];
  for (const scene of [palette.ground, palette.space]) {
    if (!exactFields(scene, PALETTE_SLOTS)) throw invalid;
    for (const slot of PALETTE_SLOTS) {
      const rgb = scene[slot];
      if (typeof rgb !== 'string' || !/^[0-9A-F]{6}$/.test(rgb)) throw invalid;
      colors.push(Number.parseInt(rgb, 16));
    }
  }
  return colors;
}

async function readGalaxyRequirements(Module, {bootId,admission}, catalogGeneration, signal) {
  const unavailable = Error(galaxyMessages['galaxy-unverified']);
  if (typeof Module._swg_admission_status_v1 !== 'function' ||
      typeof Module._swg_admission_set_v1 !== 'function' || Module._swg_admission_status_v1() !== 0 ||
      !globalThis.crypto?.subtle || typeof AbortController !== 'function') throw Error(galaxyMessages['galaxy-build']);
  await checkGalaxyCapabilities(Module, admission.capabilities);
  const data = await withTimeout(async inner => {
    const response = await fetch(BASE+'galaxy-requirements', {
      mode:'same-origin',credentials:'omit',cache:'no-store',redirect:'error',
      headers:{'X-SWG-Boot':bootId,'X-SWG-Catalog':catalogGeneration},signal:inner
    }).catch(() => { throw inner?.reason?.name === 'TimeoutError' ? Error(galaxyMessages['galaxy-timeout']) : unavailable; });
    if (response.status === 409 && !hasUnexpectedMime(response,'application/json')) {
      const reason = await response.json().catch(() => null);
      if (reason?.error === 'selection' || reason?.error === 'outpost' || Object.hasOwn(galaxyMessages,reason?.error))
        throw configError(Error(reason.error));
      throw unavailable;
    }
    if (response.status !== 200 || !response.body?.getReader || !response.headers.has('content-type') ||
        hasUnexpectedMime(response,'application/octet-stream')) {
      await cancelBody(response);
      throw unavailable;
    }
    return readProfileBytes(response,admission.bytes,unavailable.message,inner);
  },310_000,signal);
  const digest = await globalThis.crypto.subtle.digest('SHA-256',data);
  const generation = Array.from(new Uint8Array(digest),b => b.toString(16).padStart(2,'0')).join('');
  if (data.length !== admission.bytes || generation !== admission.generation) throw unavailable;
  return data;
}

function stageGalaxyRequirements(Module, data) {
  const fail = Error(galaxyMessages['galaxy-unverified']);
  const ptr = Module._malloc(data.length);
  if (!ptr) throw fail;
  try {
    const heap = Module.HEAPU8;
    const offset = Number(ptr);
    if (!Number.isSafeInteger(offset) || offset < 1 || !(heap?.byteLength >= offset+data.length)) throw fail;
    heap.set(data,offset);
    const result = Module._swg_admission_set_v1(offset,data.length);
    if (result !== 1) throw Error(admissionError(result));
    if (Module._swg_admission_status_v1() !== 1) throw fail;
  } finally { Module._free(ptr); }
}

async function readOutpostProfile({ bootId, outpost }, outerSignal) {
  const unavailable = Error('Cannot load the selected JAFFM Outpost profile. Check Mods and reload the page.');
  const data = await withTimeout(async signal => {
    const response = await fetch(BASE + 'mod-profile', {
      mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error',
      headers: { 'X-SWG-Boot': bootId }, signal,
    }).catch(() => { throw unavailable; });
    if (response.status !== 200 || !response.body?.getReader ||
        !response.headers.has('content-type') || hasUnexpectedMime(response, 'application/json')) {
      await cancelBody(response);
      throw unavailable;
    }
    return readProfileBytes(response, outpost.bytes, 'Invalid JAFFM Outpost profile size.', signal);
  }, FETCH_TIMEOUT_MS, outerSignal);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  const generation = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  if (data.length !== outpost.bytes || generation !== outpost.generation)
    throw Error('The JAFFM Outpost profile does not match this launch. Reload the page.');
  const invalid = Error('Invalid JAFFM Outpost profile. Check Mods on the start page.');
  let text, profile;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    profile = JSON.parse(text);
  } catch { throw invalid; }
  const hasPainting = Object.hasOwn(profile ?? {}, 'painting');
  const extended = outpost.capability === 'web.profile.adapters/1';
  const styled = outpost.capability === 'web.profile.vitals/1' || (extended && Object.hasOwn(profile ?? {}, 'typography'));
  const fields = ['palette', 'hud'];
  if (hasPainting) fields.push('painting');
  if (styled) fields.push('typography');
  if (extended) fields.push('effects');
  if (!exactFields(profile, fields) ||
      !Number.isInteger(profile.hud) || profile.hud < 0 || profile.hud > 7 ||
      (!hasPainting && (data.length > (extended ? 12288 : 4096) || (!extended && profile.palette === null && profile.hud === 0)))) throw invalid;
  const palette = profile.palette === null ? null : paletteColors(profile.palette);
  let painting = null;
  if (hasPainting) {
    if (!exactFields(profile.painting, ['targetId', 'bc1'])) throw invalid;
    // The shared decoder checks canonical base64, the exact mip chain and opaque selectors.
    const { PAINTING_TARGET, decodePaintingBC1 } = await import('../outpost/model.mjs').catch(() => { throw unavailable; });
    if (profile.painting.targetId !== PAINTING_TARGET || typeof decodePaintingBC1 !== 'function') throw invalid;
    painting = decodePaintingBC1(profile.painting.bc1);
    if (!(painting instanceof Uint8Array) || painting.byteLength !== PAINTING_BYTES) throw invalid;
  }
  // The gateway sends compact JSON. Round-trip it to reject duplicate keys.
  if (JSON.stringify(profile) !== text) throw invalid;
  let typography = null;
  if (styled) {
    const { typographyArgs } = await import('../outpost/model.mjs').catch(() => { throw unavailable; });
    if (typeof typographyArgs !== 'function') throw unavailable;
    try { typography = typographyArgs(profile.typography, profile.hud); }
    catch { throw invalid; }
  }
  let effects = [];
  if (extended) {
    const { decodeEffects } = await import('../outpost/adapters/index.mjs').catch(() => { throw unavailable; });
    try { effects = decodeEffects(profile.effects); }
    catch { throw invalid; }
  }
  return { palette, hud: profile.hud, painting, typography, effects };
}

function stagePainting(Module, painting) {
  const invalid = Error('The Web Client could not prepare the JAFFM Outpost painting. Check Mods on the start page.');
  const pointer = Module._malloc(PAINTING_BYTES);
  if (!pointer) throw invalid;
  try {
    // The Memory64 setter accepts a Number pointer and copies the bytes before returning.
    const offset = Number(pointer), heap = Module.HEAPU8;
    if (!Number.isSafeInteger(offset) || offset < 1 ||
        !(heap?.byteLength >= offset + PAINTING_BYTES)) throw invalid;
    heap.set(painting, offset);
    if (Module._swg_painting_set_v1(offset, PAINTING_BYTES) !== 1 ||
        Module._swg_painting_status_v1() !== 1) throw invalid;
  } finally { Module._free(pointer); }
}

function effectStatus(Module, effect) {
  return Module['_swg_' + effect.family + '_status_v1'](effect.slot);
}

function stageEffect(Module, effect) {
  const fail = () => { throw Error(`Could not stage ${effect.title}. Check the Web Client build in Mods.`); };
  const pointer = Module._malloc(effect.bytes.length);
  if (!pointer) fail();
  try {
    const heap = Module.HEAPU8;
    const offset = Number(pointer);
    if (!Number.isSafeInteger(offset) || offset < 1 || !(heap?.byteLength >= offset + effect.bytes.length)) fail();
    heap.set(effect.bytes, offset);
    const install = Module['_swg_' + effect.family + '_set_v1'];
    if (install(effect.slot, offset, effect.bytes.length) !== 1 || effectStatus(Module, effect) !== 1) fail();
  } finally { Module._free(pointer); }
}

function effectStates(Module, mods) {
  if (!mods.effects.length) return undefined;
  return mods.effects.map(effect => {
    const state = effectStatus(Module, effect);
    if (![1, 2, 3].includes(state))
      throw Error(`${effect.title} could not use the expected game resources. Check Mods and restart with a compatible setup.`);
    return state;
  });
}

function stageOutpost(Module, { palette, hud, painting, typography, effects }) {
  if (palette && (Module._swg_palette_set_v1(...palette) !== 1 || Module._swg_palette_status_v1() !== 1))
    throw Error('The Web Client could not prepare the JAFFM Outpost palette. Check Mods on the start page.');
  if (hud && (Module._swg_hud_set_v1(hud) !== 1 || Module._swg_hud_status_v1() !== 1))
    throw Error('The Web Client could not prepare the JAFFM Outpost HUD. Check Mods on the start page.');
  if (typography && (Module._swg_typography_set_v1(...typography) !== 1 || Module._swg_typography_status_v1() !== 1))
    throw Error('The Web Client could not prepare the text size. Check your HUD and text selections in Mods.');
  if (painting) stagePainting(Module, painting);
  for (const effect of effects) stageEffect(Module, effect);
  return { effects, palette: !!palette, hud: !!hud, painting: !!painting, typography: !!typography,
    smaller: typography?.[0] === 2 && typography[1] === 1 };
}

// Keep status local to this view. Avoid flashing a message on every meter
// update, taking focus, or covering a control during play.
function layoutNotice(doc, signal, isVisible) {
  const node = doc.getElementById('vitals-notice');
  let last, shown = 0, clear, lastAt = -Infinity;
  signal.addEventListener('abort', hide, { once: true });
  function hide() {
    clearTimeout(clear);
    if (node) node.hidden = true;
  }
  return state => {
    if (!node || signal.aborted) return;
    // A hidden Multi slot may have its first placement before the player
    // selects it. Defer the notice while keeping its receipt independent.
    if (!isVisible()) {
      last = undefined;
      hide();
      return;
    }
    if (last === state) return;
    hide();
    const now = performance.now();
    // Rate-limit brief fluctuations, but report recovery from an unusable
    // layout right away. Never mark a suppressed status as already shown.
    if (state >= 2 && state <= 4 && last >= 2 && last <= 4 && now - lastAt < 15_000) return;
    last = state;
    if (state === 1 || (state === 2 && !shown)) return;
    node.textContent = state === 2 ? 'Health and action now fit at your chosen size.' :
      state === 3 ? 'Health and action use the original size in this layout.' :
      state === 4 ? 'Health and action use the smaller enlargement in this layout.' :
      state === 5 ? 'Widen your status window so both health and action can fit.' :
      'Health and action text unavailable. Check your HUD in Mods.';
    node.hidden = false;
    shown = state === 2 ? 0 : state;
    lastAt = now;
    clear = setTimeout(hide, 5800);
  };
}

// Each module, including a shared graphics child, reports its own registration.
// The game runs on a pthread. The setters only stage the requested changes.
async function acknowledgeOutpost(Module, { bootId, outpost }, mods, signal, reportLayout, warn) {
  let typography, effects;
  const deadline = performance.now() + 120_000;
  while (!signal.aborted) {
    let pending = false;
    if (mods.palette) {
      // The palette is active in either scene (2 on ground, 3 in space).
      const state = Module._swg_palette_status_v1();
      if (state === 1) pending = true;
      else if (state !== 2 && state !== 3)
        throw Error('The game could not apply the JAFFM Outpost palette. Check Mods before your next launch.');
    }
    if (mods.hud) {
      const state = Module._swg_hud_status_v1();
      if (state === 1) pending = true;
      else if (state !== 2) throw Error('The game could not apply the JAFFM Outpost HUD. Check Mods before your next launch.');
    }
    if (mods.typography) {
      // An accepted launch records the first usable layout. A later resize
      // or a different Multi view can make a different choice.
      typography = Module._swg_typography_status_v1();
      if (typography === 4 && !mods.smaller)
        throw Error('The game reported a text size outside the selected fallback policy.');
      reportLayout(typography);
      if (typography === 1 || typography === 5) pending = true;
      else if (![2, 3, 4].includes(typography))
        throw Error('The game could not apply the selected text size. Review the HUD in Mods.');
    }
    if (mods.painting) {
      // The base can be verified at startup (2) before a matching frame is seen (3).
      const state = Module._swg_painting_status_v1();
      if (state === 1) pending = true;
      else if (state !== 2 && state !== 3)
        throw Error('The game could not verify the original painting. Check your game files and Mods before your next launch.');
    }
    // A sealed preset (3) can be registered before its widget, object
    // or cue is encountered. A payload merely staged in memory (1) cannot.
    effects = effectStates(Module, mods);
    if (effects?.includes(1)) pending = true;
    if (!pending) break;
    // Ground HUD registration can wait through sign-in, character selection and space travel.
    if (!mods.hud && performance.now() >= deadline) throw Error('The game did not confirm the JAFFM Outpost profile in time.');
    await new Promise(done => setTimeout(done, mods.hud ? 1000 : 200));
  }
  if (signal.aborted) return;
  const report = (route, body) => withTimeout(async signal => {
    const response = await fetch(BASE + route, {
      method: 'POST', mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'same-origin',
      headers: { 'X-SWG-Boot': bootId, 'Content-Type': 'application/json' },
      body, signal,
    });
    if (response.status !== 204) await cancelBody(response);
    return response.status;
  }, FETCH_TIMEOUT_MS, signal).catch(() => 0);
  const accepted = await report('mod-ready', JSON.stringify({ generation: outpost.generation, typography, effects }));
  if (accepted !== 204) throw Error('The launcher could not confirm the JAFFM Outpost profile. Check Mods before your next launch.');
  // Redrawing a mediator or changing scenes can invalidate a binding after
  // registration. These two statuses belong to this view only. The gateway
  // accepts later observations for paintings and adapter slots.
  const refreshes = [];
  if (mods.hud) refreshes.push(['HUD', () => Module._swg_hud_status_v1()]);
  if (mods.palette) refreshes.push(['Palette and accents', () => Module._swg_palette_status_v1()]);
  // Only the complete receipt above can accept a setup. Subsequent observations
  // are cumulative. One rejected setting must not hide first use of a sibling.
  if ((effects || mods.painting || refreshes.length) && !signal.aborted) {
    const observed = { generation: outpost.generation, effects: effects ?? [],
      failed: mods.effects.map(() => false), paintingFailed: false };
    let sending = false, changed = false, retryAt = 0, retries = 0;
    const delays = [3000, 15000, 60000];
    const watch = setInterval(async () => {
      if (signal.aborted) return;
      const rejected = [];
      if (mods.painting && !observed.paintingFailed) {
        let state;
        try { state = Module._swg_painting_status_v1(); } catch { state = -1; }
        if (state !== 2 && state !== 3) {
          observed.paintingFailed = true;
          rejected.push('Gallery painting');
        }
      }
      mods.effects.forEach((effect, i) => {
        if (observed.failed[i]) return;
        let state;
        try { state = effectStatus(Module, effect); } catch { state = -1; }
        if (state === observed.effects[i]) return;
        if (state === 2) {
          observed.effects[i] = 2;
          changed = true;
        } else {
          observed.failed[i] = true;
          rejected.push(effect.title);
        }
      });
      if (rejected.length) changed = true;
      // Only an explicit negative status is a failure. The palette can
      // return to pending while the game rebuilds the ground or space HUD.
      for (let i = refreshes.length - 1; i >= 0; --i) {
        const [title, status] = refreshes[i];
        let state;
        try { state = status(); } catch { continue; }
        if (state < 0) {
          rejected.push(title);
          refreshes.splice(i, 1);
        }
      }
      if (rejected.length) warn(Error(`Unavailable after startup · ${rejected.join(', ')}. Check Mods before restarting.`));
      if (!refreshes.length && !effects && !mods.painting) clearInterval(watch);
      // Keep sampling while a previous report is in flight. Send only a new
      // snapshot or a bounded retry. Never register again after a refusal.
      if (sending || !changed || performance.now() < retryAt) return;
      changed = false;
      sending = true;
      const status = await report('mod-observe', JSON.stringify(observed));
      sending = false;
      if (signal.aborted) return;
      if (status === 204) {
        retries = 0;
        retryAt = 0;
      } else if ((!status || status >= 500) && retries < delays.length) {
        changed = true;
        retryAt = performance.now() + delays[retries++];
      } else {
        // A stale gateway can no longer receive this view's observations.
        // Continue checking the local module so later failures stay visible.
        retryAt = Infinity;
        warn(Error('The launcher could not record later setting changes. Check Mods before restarting.'));
      }
    }, 1500);
    signal.addEventListener('abort', () => clearInterval(watch), { once: true });
  }
  // Local feedback only. No subsequent observation can change the approved profile.
  if (mods.typography && !signal.aborted) {
    const watch = setInterval(() => {
      if (signal.aborted) return;
      try {
        const layout = Module._swg_typography_status_v1();
        reportLayout(layout === 4 && !mods.smaller ? -1 : layout);
      }
      catch {
        clearInterval(watch);
        reportLayout(-1);
      }
    }, 1500);
    signal.addEventListener('abort', () => clearInterval(watch), { once: true });
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function validUdpUrl(value) {
  if (value === undefined) return true;
  if (typeof value !== 'string' || !value.length || value.length > 2048 ||
      CONTROL_CHARS_RE.test(value) || /\s/.test(value) || value.includes('#') ||
      !/^wss?:\/\//i.test(value))
    return false;
  const rest = value.slice(value.indexOf('://') + 3);
  const authEnd = rest.search(/[/?]/);
  const authority = authEnd === -1 ? rest : rest.slice(0, authEnd);
  if (!authority || authority.includes('@') || authority.includes('\\')) return false;
  let parsed;
  try { parsed = new URL(value); } catch { return false; }
  if ((parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') ||
      !parsed.hostname || parsed.username || parsed.password || parsed.hash)
    return false;
  if (parsed.protocol === 'ws:' && !LOOPBACK_HOSTS.has(parsed.hostname)) return false;
  return true;
}

// The first cause in the client's own words, from its FATAL line. The handler's second FATAL says nothing new.
function fatalLine(text) {
  const m = /\bFATAL [0-9a-f]{8}: ([^\r\n]{1,300})/.exec(typeof text === 'string' ? text : '');
  return m && !/^ExceptionHandler invoked/.test(m[1]) ? safeErrorText(m[1]).trim() : '';
}
function stopReason(what, fatal) {
  const told = what == null ? '' : safeErrorText(what).trim();
  const generic = !told || /^(unreachable|(Uncaught )?(RuntimeError|ErrorEvent)\b.*|\[object \w+\])$/.test(told);
  if (fatal) return fatal + (generic || fatal.includes(told) ? '' : ' (' + told + ')');
  return generic ? 'no reason was given' + (told ? ' (' + told + ')' : '') + '. The browser console has the details.' : told;
}

// A server picked on the start page may send players on to a second address. The relay refuses it until the player
// allows it, and a private one always; without this line the game only says that it is connecting.
function blockedServerText(state) {
  const at = row => typeof row?.ip === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(row.ip)
    ? row.ip + (Number.isInteger(row.port) && row.port > 0 ? ':' + row.port : '') : '';
  if (!state?.selected) return '';
  if (at(state.refused) && state.refused.reason === 'enrollment')
    return 'The requested connection address is outside the local enrollment. Confirm the address with the operator before updating your enrollment.';
  if (at(state.blocked))
    return `This server sends players on to ${at(state.blocked)}, which is blocked until you allow it. Open the start page in another tab, allow the address there, then connect again.`;
  if (at(state.refused))
    return `This server sends players on to ${at(state.refused)}. That address is blocked: ` + (state.refused.reason === 'not-in-allow-list'
      ? 'it is not in SWG_UDP_ALLOW.' : `it is a ${/^[a-z-]{1,20}$/.test(state.refused.reason) ? state.refused.reason : 'private'} address.`) +
      ' If it is your own server, start the web client with both addresses in SWG_UDP_ALLOW.';
  return '';
}

// Asks the gateway every few seconds while the game runs, and says each new blocked address once.
async function watchBlockedServer(alive, tell, { every = 4000, get = () => getJson('/api/select-server') } = {}) {
  let last = '';
  while (alive()) {
    const text = blockedServerText(await get().catch(() => null));
    if (text && text !== last && alive()) tell(text);
    last = text || last;
    await new Promise(done => setTimeout(done, every)?.unref?.());
  }
}

export const launchText = Object.freeze({ fatalLine, stopReason, blockedServerText, watchBlockedServer, signInCfg });

// The profile namespace selects both persistent filesystems. A missing or
// mismatched value must never silently mount the shared fallback profile.
export function checkLaunch(config) {
  const { edition, profileNamespace, cfgs, args, entry, present, selectedServer, udp } = config ?? {};
  const historicalConfigs = ['client.cfg', 'login.cfg', 'live.cfg', 'preload.cfg', 'options.cfg', 'user.cfg', 'historical.cfg'];
  const mayServe = name => edition === 'source'
    ? PLAYER_CFG_RE.test(name) && !name.includes('..') && !PAGE_CFGS.has(name)
    : historicalConfigs.includes(name);
  const expected = ['--'];
  if (Array.isArray(cfgs) && cfgs.includes('historical.cfg')) expected.push('@historical.cfg');
  const denseStrings = (list, ok) => {
    if (!Array.isArray(list)) return false;
    for (let i = 0; i < list.length; i++) {
      if (!Object.hasOwn(list, i) || typeof list[i] !== 'string' || (ok && !ok(list[i]))) return false;
    }
    return true;
  };
  if (!config?.ready || typeof config.bootId !== 'string' || !HEX32_RE.test(config.bootId) ||
      (edition !== 'historical' && edition !== 'source') || typeof profileNamespace !== 'string' ||
      !(edition === 'historical' ? PROFILE_NS_HISTORICAL_RE : PROFILE_NS_RE).test(profileNamespace) ||
      (entry !== undefined && (typeof entry !== 'string' || !SAFE_ENTRY.test(entry) || entry.includes('..'))) ||
      (present !== undefined && !SAFE_PRESENT.has(present)) ||
      !validUdpUrl(udp) ||
      !validSelectedServer(selectedServer) ||
      !denseStrings(cfgs, mayServe) || cfgs.length !== new Set(cfgs).size ||
      (selectedServer !== undefined && selectedServer !== null && !cfgs.includes(LOGIN_CFG)) ||
      !denseStrings(args) || !sameStringList(args, expected))
    throw Error('Invalid native selection. Reload the page.');
  if (!validAdmission(config)) throw Error(galaxyMessages['galaxy-unverified']);
  if (!validOutpost(config)) throw Error('Invalid or unsupported JAFFM Outpost selection. Check Mods on the start page.');
}

// SWG_UDP_ALLOW entries from the gateway (dotted IPv4 or CIDR /16..32). Anything
// malformed is dropped here; the shim and the relay each enforce the same bounds again.
const ALLOW_ENTRY_RE = /^(?:\d{1,3}\.){3}\d{1,3}\/(?:1[6-9]|2\d|3[0-2])$/;
function udpAllowList(config) {
  const list = config?.udpAllow;
  if (!Array.isArray(list)) return [];
  const out = [];
  for (let i = 0; i < list.length && out.length < 32; i++) {
    if (Object.hasOwn(list, i) && typeof list[i] === 'string' && ALLOW_ENTRY_RE.test(list[i])) out.push(list[i]);
  }
  return out;
}

// The shim's SWG_UDP_RESOLVE hook. Answers "a.b.c.d" strings or null; never throws.
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
async function resolveHostName(name) {
  if (typeof name !== 'string' || !name || name.length > 253) return null;
  try {
    const list = await withTimeout(async signal => {
      const init = { redirect: 'error', mode: 'same-origin', credentials: 'omit', cache: 'no-store' };
      if (signal) init.signal = signal;
      const r = await fetch(BASE + 'resolve?name=' + encodeURIComponent(name), init);
      if (r.status !== 200 || hasUnexpectedMime(r, 'application/json')) { await cancelBody(r); return null; }
      return r.json();
    });
    const ok = Array.isArray(list) ? list.filter(ip => typeof ip === 'string' && isIpv4(ip)).slice(0, 8) : [];
    return ok.length ? ok : null;
  } catch { return null; }
}

function sameStringList(x, y) {
  if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) {
    if (!Object.hasOwn(x, i) || !Object.hasOwn(y, i) || typeof x[i] !== 'string' || x[i] !== y[i]) return false;
  }
  return true;
}

export function sameLaunch(a, b) {
  return !!a?.ready && !!b?.ready && a.bootId === b.bootId && a.edition === b.edition && a.profileNamespace === b.profileNamespace &&
    a.entry === b.entry && a.present === b.present && a.udp === b.udp && a.archives === b.archives &&
    sameStringList(udpAllowList(a), udpAllowList(b)) &&
    (a.sharedGpu === true) === (b.sharedGpu === true) &&
    (a.memory64 === true) === (b.memory64 === true) &&
    validAdmission(a) && validAdmission(b) && a.admission?.generation === b.admission?.generation &&
    a.admission?.bytes === b.admission?.bytes && sameStringList(a.admission?.capabilities ?? [], b.admission?.capabilities ?? []) &&
    validOutpost(a) && validOutpost(b) && OUTPOST_FIELDS.every(key => a.outpost?.[key] === b.outpost?.[key]) &&
    sameSelectedServer(a.selectedServer, b.selectedServer) &&
    sameStringList(a.args, b.args) && sameStringList(a.cfgs, b.cfgs);
}

const BOOT_STAGE_KEYS = [
  'configMs',
  'manifestMs',
  'wasmImportMs',
  'moduleInitMs',
  'cfgsMs',
  'profileMs',
  'archiveBindMs',
];
const BOOT_STAGE_SET = new Set(BOOT_STAGE_KEYS);
const SAFE_EDITIONS = new Set(['historical', 'source']);
const SAFE_PRESENT = new Set(['canvas', 'draw']);
const SAFE_PROFILE_MODES = new Set(['userfs+idbfs', 'userfs', 'idbfs', 'memory']);

const MAX_SAFE_TELEMETRY_MS = Number.MAX_VALUE / 1000;

function roundTelemetryMs(value) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value > MAX_SAFE_TELEMETRY_MS) return value;
  const rounded = Math.round(value * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
}

function safeTelemetryCount(value) {
  return Number.isInteger(value) && value > 0 ? value : 0;
}

function defaultTelemetryNow() {
  try {
    if (typeof globalThis.performance?.now === 'function') return globalThis.performance.now();
  } catch {}
  return Date.now();
}

function detectMemory64(m) {
  try {
    if (m?.memory64 === true) return true;
  } catch {}
  try {
    const type = m?.wasmMemory?.type?.();
    return type?.index === 'i64' || type?.address === 'i64';
  } catch {
    return false;
  }
}

// Structured boot stage timing telemetry. Only allow-listed enum values,
// booleans, counts, and millisecond timings are stored—never paths or tokens.
export function createBootTelemetry(now = defaultTelemetryNow) {
  const clock = typeof now === 'function' ? now : defaultTelemetryNow;
  function readClock() {
    try {
      const value = Number(clock());
      return Number.isFinite(value) ? value : 0;
    } catch {
      return 0;
    }
  }
  const startedAt = readClock();
  const stages = {
    configMs: null,
    manifestMs: null,
    wasmImportMs: null,
    moduleInitMs: null,
    cfgsMs: null,
    profileMs: null,
    archiveBindMs: null,
    totalMs: 0,
  };
  let edition = null;
  let present = null;
  let memory64 = false;
  let profileMode = null;
  let archiveCount = 0;
  let cfgCount = 0;

  function snapshot() {
    return {
      edition,
      present,
      memory64,
      stages: { ...stages },
      profileMode,
      archiveCount,
      cfgCount,
    };
  }

  function record(stage, ms) {
    if (!BOOT_STAGE_SET.has(stage)) return snapshot();
    stages[stage] = roundTelemetryMs(ms);
    return snapshot();
  }

  async function measure(stage, fn) {
    const t0 = readClock();
    try {
      return await fn();
    } finally {
      record(stage, readClock() - t0);
    }
  }

  function setConfig(config) {
    edition = SAFE_EDITIONS.has(config?.edition) ? config.edition : null;
    present = SAFE_PRESENT.has(config?.present) ? config.present : null;
    cfgCount = safeTelemetryCount(Array.isArray(config?.cfgs) ? config.cfgs.length : 0);
    return snapshot();
  }

  function setMemory64(value) {
    memory64 = value === true;
    return snapshot();
  }

  function setProfileMode(mode) {
    profileMode = SAFE_PROFILE_MODES.has(mode) ? mode : null;
    return snapshot();
  }

  function setArchiveCount(count) {
    archiveCount = safeTelemetryCount(count);
    return snapshot();
  }

  function finalize() {
    stages.totalMs = roundTelemetryMs(readClock() - startedAt);
    return snapshot();
  }

  return {
    measure,
    record,
    setConfig,
    setMemory64,
    setProfileMode,
    setArchiveCount,
    finalize,
    snapshot,
  };
}

// The native launcher has no DOM renderer of its own. Keep a small, non-interactive
// progress cue until the first submitted picture. Never delay the game to show it.
function startupIndicator(doc, current) {
  const cue = doc.getElementById('startup');
  const label = cue?.querySelector?.('[role="status"]');
  if (!label) return null;
  let timer;
  const finish = () => {
    clearTimeout(timer);
    if (current()) cue.hidden = true;
  };
  cue.removeAttribute('hidden');
  return {
    phase(text) {
      if (current()) label.textContent = text;
    },
    running(read) {
      // In direct mode the bridge posts dimensions with the first frame, before
      // the periodic counter sample. Copy mode increments shown after putImageData.
      let attempts = 0;
      const check = () => {
        if (!current()) return;
        const screen = read();
        if (screen?.active && (screen.shown > 0 || (screen.width > 0 && screen.height > 0))) return finish();
        if (++attempts >= 200) return finish(); // older clients may not expose counters
        timer = setTimeout(check, 50);
      };
      check();
    },
    finish,
  };
}

// The status row must leave the layout before the client measures its window.
function setNativeStatus(status, text, state) {
  status.textContent = text;
  status.classList.toggle('error', state === 'error');
  status.setAttribute?.('role', state === 'error' ? 'alert' : 'status');
  status.hidden = state === 'running';
}

// What differs from the usual game, from the gateway's X-SWG-Game-Files. start: said while the game runs.
// stop: said after it stopped, since it may be the cause.
function gameFileNotes(headers) {
  let notes;
  try { notes = JSON.parse(decodeURIComponent(headers?.get?.('X-SWG-Game-Files') ?? '')); } catch { return { start: '', stop: '' }; }
  const names = list => Array.isArray(list) ? list.filter(n => typeof n === 'string' && n.length <= 90 && /^[\w .()+&\\/-]+$/.test(n)) : [];
  const list = (all, of = all.length) => all.slice(0, 3).join(', ') + (of > 3 ? ` and ${of - 3} more` : '');
  const start = [], stop = [];
  const clash = names(notes?.clash), skipped = names(notes?.skipped), altered = names(notes?.altered);
  if (clash.length) start.push(`Your game folder has files whose names differ only in upper and lower case: ${list(clash)}. Only one of each is used; remove the other.`);
  if (skipped.length) start.push(`Your settings files name files this page cannot use: ${list(skipped)}. The game starts without them.`);
  if (Number.isInteger(notes?.looseMore)) start.push(`Your game folder has more separate game files than this page can use. ${notes.looseMore} of them are left out.`);
  if (notes?.serverTable === 'datatables/commodity/advanced_search_attribute.iff')
    stop.push('None of your server archives has ' + notes.serverTable + '. The usual one with it is swgsource_3.0.tre.');
  if (altered.length) stop.push('Your game files differ from the ones this client was tested with: ' + list(altered, Number.isInteger(notes.of) ? notes.of : altered.length) + '.');
  return { start: start.join(' '), stop: [...start, ...stop].join(' ') };
}
// The sign-in typed on the start page. The game connects with it once, and shows its own
// sign-in screen if that fails. The file exists in memory only and is never saved with the profile.
async function takeStartPageSignIn(signal) {
  if (globalThis.location?.hash !== '#sign-in') return null;
  try { globalThis.history.replaceState(null, '', globalThis.location.pathname + globalThis.location.search); } catch {}
  try {
    const response = await fetch('/api/native-sign-in', { method: 'POST', mode: 'same-origin', credentials: 'same-origin',
      cache: 'no-store', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: '{"take":true}',
      signal: signal ?? undefined });
    return response.ok ? signInCfg(await response.json()) : null;
  } catch { return null; }
}
function signInCfg({ username, password } = {}) {
  // ConfigFile reads a quoted value up to the next quote and has no escape for one.
  const plain = v => typeof v === 'string' && /^[ !#-~]*$/.test(v);
  if (!username || !plain(username)) return null;
  return '[ClientGame]\n\tloginClientID="' + username + '"\n' +
    (plain(password) ? '\tloginClientPassword="' + password + '"\n\tautoConnectToLoginServer=true\n' : '');
}
// The display keys of the settings files, last value wins (ConfigFile).
const DISPLAY_KEYS = { clientgraphics: { screenwidth: 'width', screenheight: 'height' }, clientuserinterface: { uiscalingfactor: 'uiScale' } };
function installedDisplay(texts) {
  const out = {};
  for (const bytes of texts) {
    if (!(bytes instanceof Uint8Array)) continue;
    let section = '';
    for (const raw of new TextDecoder().decode(bytes).split(/\r?\n/)) {
      const line = raw.trim();
      const head = /^\[([^\]]+)\]$/.exec(line);
      if (head) { section = head[1].trim().toLowerCase(); continue; }
      const kv = /^([A-Za-z0-9_]+)\s*=\s*([0-9.]+)\s*$/.exec(line);
      const key = kv && DISPLAY_KEYS[section]?.[kv[1].toLowerCase()];
      if (key && Number.isFinite(Number(kv[2])) && Number(kv[2]) > 0) out[key] = Number(kv[2]);
    }
  }
  return out;
}

// Saved window layouts can come from a start at another size, in which the interface was enlarged.
// Its factor follows the drawing height (2.0 at 2160, 1.0 at 1080) but never drops below 1.0 while the screen has at least MIN_LAYOUT_HEIGHT pixels: text keeps
// its original size there. Below that the layout stays MIN_LAYOUT_HEIGHT units tall (factor = height /
// MIN_LAYOUT_HEIGHT), the smallest height at which the login, galaxy and character screens are complete
// at factor 1.0 (measured on the live server: the galaxy name and Change Galaxy collapse at 720 units,
// complete at 768). Never so large that the options window (651x622 units, top at 22) leaves the
// screen, within the engine's 0.5 to 4 (ConfigClientUserInterface). Rounded down to 0.001 so it still fits.
const OPTIONS_WINDOW = Object.freeze({ width: 651, height: 622, top: 22, minWidth: 630, minHeight: 490 });
function uiFactor(width, height, installed = {}) {
  const MIN_LAYOUT_HEIGHT = 768;
  const base = installed.uiScale > 0 && installed.height > 0 ? installed.uiScale / installed.height : 1 / 1080;
  const byHeight = height >= MIN_LAYOUT_HEIGHT ? Math.max(1, height * base) : height / MIN_LAYOUT_HEIGHT;
  const f = Math.min(byHeight, width / OPTIONS_WINDOW.width, height / (OPTIONS_WINDOW.top + OPTIONS_WINDOW.height));
  return Math.min(4, Math.max(0.5, Math.floor(f * 1000 + 1e-6) / 1000));
}

const LAYOUT_REFERENCE = Object.freeze({ width: 3840, height: 2160, uiScale: 2 });
// Layout size. The engine saves the screen size with each character's window layout
// (profiles/<login>/<cluster>/<id>.uis, CuiSettings; .cht, CuiChatHistory: FORM UIST|... >
// FORM 0006|0003 > RESO int32 width, int32 height). Each layout file is copied once to
// <name>.pre-fit.bak before the first start that changes it here.
const LAYOUT_RE = /\.(?:uis|cht)$/, LAYOUT_BACKUP = '.pre-fit.bak', LAYOUT_MAX_BYTES = 16 << 20;
function layoutReso(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 40) return null;
  if (bytes[0] !== 0x46 || bytes[1] !== 0x4f || bytes[2] !== 0x52 || bytes[3] !== 0x4d ||
      bytes[12] !== 0x46 || bytes[13] !== 0x4f || bytes[14] !== 0x52 || bytes[15] !== 0x4d ||
      bytes[24] !== 0x52 || bytes[25] !== 0x45 || bytes[26] !== 0x53 || bytes[27] !== 0x4f ||
      bytes[28] !== 0 || bytes[29] !== 0 || bytes[30] !== 0 || bytes[31] !== 8) return null;
  for (let i = 8; i < 12; i++) if (bytes[i] < 0x41 || bytes[i] > 0x5a) return null;
  for (let i = 20; i < 24; i++) if (bytes[i] < 0x30 || bytes[i] > 0x39) return null;
  const width = bytes[32] | (bytes[33] << 8) | (bytes[34] << 16) | (bytes[35] << 24);
  const height = bytes[36] | (bytes[37] << 8) | (bytes[38] << 16) | (bytes[39] << 24);
  if (width < 64 || height < 64 || width > 16384 || height > 16384) return null;
  return { width, height };
}
// Layouts follow the drawing size. The engine places the windows itself when the RESO in a layout file differs from the
// current size, but not the toolbar and the pet bar. So before a start those two are brought along:
//  - one copy per size group is kept beside the file (<file>.<W>x<H>.fit, at that size; sizes within LAYOUT_NEAR of a kept
//    one share its group, so a toolbar or bookmark bar does not start a new one), and the original once as .pre-fit.bak;
//  - both bars keep their interface units, each axis anchored to the nearer edge or the centre, and stay on the screen;
//  - a copy at exactly this size gives the places of the two bars, and nothing else. Toolbar slots, chat and everything
//    else in these files always come from the live file, which is the newest;
//  - a window that an earlier version left short or pushed inside is put right (layoutHeal);
//  - the live file is kept as .before-start.bak before it is replaced, and what replaces it as .start.bak: while the live
//    file is still exactly that, the game has not saved, and the next start begins from the kept file again.
// A file that cannot be read as a layout is left exactly as it is.
// The toolbar and the pet bar save their place as plain numbers (SwgCuiToolbar::saveSettings), which the engine applies at any
// picture size without a look at the edges. Sizes from ui_ground_hud_toolbar_skinned.inc.
const LAYOUT_BARS = { toolbarLocation: [569, 84], petBarLocation: [358, 55] }, LAYOUT_BEFORE = '.before-start.bak', LAYOUT_START = '.start.bak';
const LAYOUT_EDGE = 10;   // a window with at most this many units free at both edges fills the screen
const LAYOUT_NEAR = 0.15, LAYOUT_KEEP_RE = /\.(\d{3,5})x(\d{3,5})\.fit$/;
function layoutParse(bytes) {
  const be = o => ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
  const le = o => bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24);
  const tag = o => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (!layoutReso(bytes) || be(4) + 8 > bytes.length || be(16) + 20 > be(4) + 8) return null;
  const windows = [];
  const end = 20 + be(16);
  let at = 24;
  while (at < end) {
    if (at + 8 > end) return null;
    const len = be(at + 4), next = at + 8 + len;
    if (next > end) return null;
    if (tag(at) === 'FORM' && len >= 4 && tag(at + 8) === 'OWNE') {
      const w = { at, next, name: null, size: null, loca: null, bars: [] };
      for (let c = at + 12; c < next;) {
        if (c + 8 > next) return null;
        const n = be(c + 4);
        if (c + 8 + n > next) return null;
        if (tag(c) === 'NAME') [w.nameEnd, w.name] = [c + 8 + n, String.fromCharCode(...bytes.subarray(c + 8, c + 8 + Math.min(n, 1024)))];
        if (tag(c) === 'SIZE' && n === 8) w.size = c + 8;
        if (tag(c) === 'LOCA' && n === 8) w.loca = c + 8;
        if (tag(c) === 'FORM' && n >= 4 && tag(c + 8) === 'INTS')
          for (let d = c + 12, stop = c + 8 + n; d + 8 <= stop; d += 8 + be(d + 4)) {   // DATA: name, 0, int32
            const m = be(d + 4), at = d + 4 + m;
            if (tag(d) !== 'DATA' || m < 6 || m > 32 || at + 4 > stop || bytes[at - 1] !== 0) continue;
            const key = String.fromCharCode(...bytes.subarray(d + 8, at - 1)), size = LAYOUT_BARS[key.slice(0, -1)], axis = 'XY'.indexOf(key.slice(-1));
            if (size && axis >= 0) w.bars.push({ at, axis, key, size: size[axis] });
          }
        c += 8 + n;
      }
      windows.push(w);
    }
    at = next;
  }
  return { reso: layoutReso(bytes), windows, le };
}
// The engine's interface size for a drawing size (CuiManager computeVirtualDimension, in float).
function layoutUnits(width, height, installed) {
  const f = width === installed.width && height === installed.height && installed.uiScale > 0 ? installed.uiScale : uiFactor(width, height, installed);
  const fs = Math.fround(f), v = n => (fs === 1 ? n : Math.max(1, Math.trunc(Math.fround(Math.fround(Math.fround(n) / fs) + 0.5))));
  return [v(width), v(height)];
}
const layoutPut = (out, o, v) => { out[o] = v & 255; out[o + 1] = (v >>> 8) & 255; out[o + 2] = (v >>> 16) & 255; out[o + 3] = (v >>> 24) & 255; };
// A place in a screen of `to` units for one of `from` units: the nearer edge or the centre stays; trunc keeps a move and its
// reverse exact. The whole window is kept on the screen, but for the `over` units that already stood out at the far edge.
function layoutPlace(pos, size, from, to, over = 0) {
  const d = to - from, mid = pos + size / 2;
  const moved = mid < from / 3 ? pos : mid > (2 * from) / 3 ? pos + d : pos + Math.trunc(d / 2);
  return Math.max(0, Math.min(moved, over ? to - size + over : to - Math.min(size, to)));
}
// The toolbar and the pet bar alone. Without `from` they are only kept on the screen. The same bytes if nothing moves.
function layoutBars(bytes, to, from = to) {
  const parsed = layoutParse(bytes);
  let out = bytes;
  for (const w of parsed?.windows ?? []) for (const b of w.bars) {
    const pos = parsed.le(b.at), over = pos + b.size - from[b.axis];     // a few units over the edge are the player's own
    const next = layoutPlace(pos, b.size, from[b.axis], to[b.axis], over > 0 && over <= LAYOUT_EDGE ? over : 0);
    if (next === pos) continue;
    if (out === bytes) out = bytes.slice();
    layoutPut(out, b.at, next);
  }
  return out;
}
// `plain`: as versions up to 27 did it, without the two rules for windows at the edges (for layoutHeal).
function layoutCarry(bytes, target, installed, plain = false) {
  const parsed = layoutParse(bytes);
  if (!parsed) return null;
  const from = layoutUnits(parsed.reso.width, parsed.reso.height, installed), to = layoutUnits(target.width, target.height, installed);
  const bars = layoutBars(bytes, to, from), out = bars === bytes ? bytes.slice() : bars;
  const put = (o, v) => layoutPut(out, o, v), at = (o, axis) => parsed.le(o + 4 * axis);
  // A window that begins outside: this screen was larger than its factor says, so what stands out here is no guide.
  const larger = parsed.windows.some(w => w.loca !== null && (at(w.loca, 0) >= from[0] || at(w.loca, 1) >= from[1]));
  for (const w of parsed.windows) {
    for (let axis = 0; axis < 2; axis++) {
      const size = w.size === null ? 0 : at(w.size, axis), pos = w.loca === null ? null : at(w.loca, axis);
      const rest = pos === null || w.size === null ? null : from[axis] - pos - size;     // free units at the far edge
      // From edge to edge before (the experience bar leaves 6 and 4 units free): from edge to edge again.
      if (!plain && rest !== null && pos >= 0 && pos <= LAYOUT_EDGE && rest >= 0 && rest <= LAYOUT_EDGE) {
        put(w.size + 4 * axis, Math.max(1, size + to[axis] - from[axis]));
        continue;
      }
      // The button bar's page stands out by 104 units; its round button is in the part that shows.
      const over = rest !== null && rest < 0 && !larger && !plain ? -rest : 0;
      if (w.size !== null) put(w.size + 4 * axis, over ? size : Math.max(0, Math.min(size, to[axis])));
      if (pos !== null) put(w.loca + 4 * axis, layoutPlace(pos, size, from[axis], to[axis], over));
    }
  }
  put(32, target.width); put(36, target.height);
  return out;
}
// Versions up to 27 left the experience bar short, and pushed the button bar with the round menu button inside, on the way
// from one size to another. The kept copies prove it: if this window is to the unit where those versions put it, starting
// from a copy, nobody has touched it since, and it goes where layoutCarry puts it now. One that was moved stays.
const LAYOUT_HEAL = /^(?:space_)?SwgCui(?:ExpMonitor|ButtonBar)\0?$/;
function layoutHeal(bytes, copies, installed) {
  const parsed = layoutParse(bytes), out = bytes.slice();
  let healed = false;
  const find = (b, name) => layoutParse(b)?.windows.find(w => w.name === name && w.size !== null && w.loca !== null);
  const place = (b, w) => [...b.subarray(w.size, w.size + 8), ...b.subarray(w.loca, w.loca + 8)].join();
  for (const w of parsed?.windows ?? []) {
    if (!LAYOUT_HEAL.test(w.name ?? '') || w.size === null || w.loca === null) continue;
    const now = place(bytes, w);
    const made = copy => {
      const at = find(copy, w.name) && [null, ...copies.map(c => layoutParse(c)?.reso)];
      if (!at) return false;
      return at.some(via => {                                // straight here, or by way of another size
        const carried = layoutCarry(via ? layoutCarry(copy, via, installed, true) : copy, parsed.reso, installed, true);
        return place(carried, find(carried, w.name)) === now;
      });
    };
    for (const copy of copies) {
      if (!made(copy)) continue;
      const right = layoutCarry(copy, parsed.reso, installed), r = find(right, w.name);
      if (place(right, r) === now) continue;
      out.set(right.subarray(r.size, r.size + 8), w.size); out.set(right.subarray(r.loca, r.loca + 8), w.loca);
      healed = true;
      break;
    }
  }
  return healed ? out : bytes;
}
// `content` with the places of the two toolbars in `places`, both for the same screen; all other bytes as they are.
function layoutMerge(content, places) {
  const c = layoutParse(content), p = layoutParse(places);
  if (!c || !p) return content;
  const known = new Map(p.windows.map(w => [w.name, w])), bars = content.slice();
  for (const w of c.windows) for (const b of w.bars) {
    const from = known.get(w.name)?.bars.find(x => x.key === b.key);
    if (from) bars.set(places.subarray(from.at, from.at + 4), b.at);
  }
  return bars;
}
function layoutNear(sizes, target) {
  let best = null, score = Infinity;
  for (const s of sizes) {
    const dw = Math.abs(s.width - target.width) / s.width, dh = Math.abs(s.height - target.height) / s.height;
    if (dw <= LAYOUT_NEAR && dh <= LAYOUT_NEAR && dw + dh < score) { best = s; score = dw + dh; }
  }
  return best;
}
const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
// `units`: the interface size [width, height] of this start.
function carryLayouts(FS, target, units, root = '/swg/profiles') {
  const changed = [], installed = LAYOUT_REFERENCE;
  const walk = (dir, depth) => {
    let names;
    try { names = FS.readdir(dir); } catch { return; }
    const set = new Set(names);
    for (const name of names) {
      if (name === '.' || name === '..') continue;
      const path = dir + '/' + name;
      let st;
      try { st = FS.lstat ? FS.lstat(path) : FS.stat(path); } catch { continue; }
      if (FS.isDir?.(st.mode)) { if (depth < 3) walk(path, depth + 1); continue; }
      if (!FS.isFile?.(st.mode) || !LAYOUT_RE.test(name) || st.size < 40 || st.size > LAYOUT_MAX_BYTES) continue;
      const write = (p, data) => {
        FS.writeFile(p, data);
        if (!sameBytes(FS.readFile(p), data)) throw Error('layout copy not confirmed');
      };
      try {
        const disk = FS.readFile(path);
        if (!layoutParse(disk)) continue;                    // not a layout we can read: leave it alone
        const last = set.has(name + LAYOUT_BEFORE) && set.has(name + LAYOUT_START) && sameBytes(disk, FS.readFile(path + LAYOUT_START)) ? FS.readFile(path + LAYOUT_BEFORE) : null;
        const saved = last && layoutParse(last) ? last : disk;                               // the newest that the game itself saved
        const copies = !name.endsWith('.uis') ? [] : names.filter(n => n.startsWith(name + '.') && /\.(?:fit|fit\.bak|pre-fit\.bak)$/.test(n)).flatMap(n => {
          const st = FS.stat(dir + '/' + n);
          return st.size <= LAYOUT_MAX_BYTES ? [FS.readFile(dir + '/' + n)] : [];
        }).filter(b => layoutParse(b));
        const live = layoutHeal(saved, copies, installed);
        const { reso } = layoutParse(live), same = reso.width === target.width && reso.height === target.height;
        const backup = () => { if (!set.has(name + LAYOUT_BACKUP)) { write(path + LAYOUT_BACKUP, saved); set.add(name + LAYOUT_BACKUP); } };
        // The live file is replaced only when what the game saved is kept, and it comes back if the new one cannot be written.
        const replace = next => {
          if (sameBytes(next, disk)) return;
          backup();
          write(path + LAYOUT_BEFORE, saved);
          write(path + LAYOUT_START, next);
          try { write(path, next); } catch (error) { try { FS.writeFile(path, disk); } catch {} throw error; }
          changed.push(path);
        };
        const kept = names.flatMap(n => {
          const m = n.startsWith(name + '.') && LAYOUT_KEEP_RE.exec(n.slice(name.length));
          return m && n === name + '.' + m[1] + 'x' + m[2] + '.fit' ? [{ width: Number(m[1]), height: Number(m[2]), name: n }] : [];
        });
        const liveGroup = layoutNear(kept, reso);
        // Same size, no other known: nothing to do, but for a bar outside the screen.
        if (same) { replace(layoutBars(live, units)); continue; }
        backup();
        // keep the places of the live layout as its group's copy, at the group's own size, so every size of a group is
        // carried from the same copy and moving between them never drifts
        const group = liveGroup ?? { width: reso.width, height: reso.height, name: name + '.' + reso.width + 'x' + reso.height + '.fit' };
        const own = group.width === reso.width && group.height === reso.height ? live : layoutCarry(live, group, installed);
        // Earlier versions brought a whole copy back: it may hold the only toolbar or chat the player still misses.
        if (liveGroup && !set.has(group.name + '.bak')) write(dir + '/' + group.name + '.bak', FS.readFile(dir + '/' + group.name));
        write(dir + '/' + group.name, own);
        if (!liveGroup) kept.push(group);
        const mine = kept.find(k => k.width === target.width && k.height === target.height);
        const bars = layoutBars(live, units, layoutUnits(reso.width, reso.height, installed));
        replace(mine ? layoutBars(layoutMerge(bars, FS.readFile(dir + '/' + mine.name)), units) : bars);
      } catch (error) {
        console.warn('native client: layout carry-over skipped:', safeErrorText(error));
      }
    }
  };
  walk(root, 0);
  return changed;
}
const MAX_CFG = 1024 * 1024;

async function readProfileBytes(response, maxBytes, message, signal) {
  const lengthHeader = response.headers?.get?.('content-length');
  const encoding = response.headers?.get?.('content-encoding');
  let expectedLength = null;
  if (lengthHeader !== null && lengthHeader !== undefined) {
    if (!/^[0-9]+$/.test(lengthHeader) || Number(lengthHeader) > maxBytes) {
      try { await response.body?.cancel?.(); } catch {}
      throw Error(message);
    }
    if (!encoding) expectedLength = Number(lengthHeader);
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    signal?.throwIfAborted?.();
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.length > maxBytes || (expectedLength !== null && data.length !== expectedLength)) throw Error(message);
    return data.slice();
  }
  const out = expectedLength !== null ? new Uint8Array(expectedLength) : null;
  const limit = out ? expectedLength : maxBytes;
  const chunks = out ? null : [];
  let total = 0;
  let completed = false;
  try {
    for (;;) {
      signal?.throwIfAborted?.();
      const step = await reader.read();
      signal?.throwIfAborted?.();
      if (!step || typeof step !== 'object') throw Error(message);
      const { done, value } = step;
      if (done) { completed = true; break; }
      if (!(value instanceof Uint8Array) || value.buffer?.detached ||
          !Number.isSafeInteger(value.byteLength) || value.byteLength < 0 || value.byteLength > limit - total)
        throw Error(message);
      if (out) {
        out.set(value, total);
        total += value.byteLength;
      } else {
        const copy = value.slice();
        total += copy.byteLength;
        chunks.push(copy);
      }
    }
  } finally {
    if (!completed) {
      try { await reader.cancel(); } catch {}
    }
    try { reader.releaseLock(); } catch {}
  }
  if (expectedLength !== null && total !== expectedLength) throw Error(message);
  if (out) return out;
  if (chunks.length === 1) return chunks[0];
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

// Only the explicit #files page pauses startup to import a profile folder
// or browse/download persisted /swg user files. Closed <dialog> adds no
// overlay over #canvas during play.
async function openFilesPanel(doc, module, config, outerSignal = null) {
  if (doc.location?.hash !== '#files') return false;
  const panel = doc.getElementById('files');
  const fileInput = doc.getElementById('profile-import-input');
  const importBtn = doc.getElementById('profile-import-apply');
  const note = doc.getElementById('files-note');
  const host = doc.getElementById('user-files-host');
  const doneBtn = doc.getElementById('files-continue');
  if (!panel || !fileInput || !importBtn || !note || !host || !doneBtn) return false;
  const hasUserFs = Boolean(module.SWGUSERFS && typeof module.SWGUSERFS.attach === 'function' && config.profileNamespace);
  fileInput.value = '';
  fileInput.disabled = false;
  importBtn.disabled = true;
  doneBtn.disabled = false;
  note.textContent = 'Import an existing profile folder into this browser or inspect saved files before launching.';
  if (!hasUserFs) {
    fileInput.disabled = true;
    importBtn.disabled = true;
    note.textContent = 'Persistent user storage is unavailable in this build. File import and browsing are disabled.';
  }
  let view = null;
  let pendingPlan = null;
  let importAbort = null;
  let importing = false;
  // A running import always finishes before the game starts (Chromium closes a modal
  // dialog on a second Escape even when cancel is prevented). It is never aborted half-way.
  let importRun = null;
  let closed = false;
  if (hasUserFs) {
    const [{ planProfileImport, applyProfileImport }, { createUserFilesView }] = await Promise.all([
      import(import.meta.url.endsWith('/native-boot.mjs') ? BASE + 'native-profile-import.mjs' : './profile-import.mjs'),
      import(import.meta.url.endsWith('/native-boot.mjs') ? BASE + 'native-user-files.mjs' : './user-files.mjs'),
    ]);
    if (outerSignal?.aborted) throw outerSignal.reason ?? Error('Native boot was superseded.');
    view = createUserFilesView({ userFs: module.SWGUSERFS, document: doc, container: host });
    fileInput.disabled = false;
    importBtn.disabled = true;
    fileInput.onchange = () => {
      if (closed || importing) return;
      const files = fileInput.files;
      if (!files?.length) {
        pendingPlan = null;
        importBtn.disabled = true;
        note.textContent = '';
        return;
      }
      try {
        pendingPlan = planProfileImport(files, {
          mountPoint: '/swg',
          targetFs: module.FS,
          stripTopDirectory: true,
          conflictPolicy: 'skip-newer',
        });
      } catch (error) {
        pendingPlan = null;
        importBtn.disabled = true;
        note.textContent = 'Profile import failed: ' + safeErrorText(error);
        return;
      }
      note.textContent = `Ready to import ${pendingPlan.toImport.length} file(s) (${pendingPlan.totalBytes} B); ` +
        `${pendingPlan.skipped.length} skipped, ${pendingPlan.rejected.length} rejected.`;
      importBtn.disabled = pendingPlan.toImport.length === 0;
    };
    importBtn.onclick = () => {
      if (closed || !pendingPlan || importing) return importRun ?? undefined;
      importRun = runImport();
      return importRun;
    };
    const runImport = async () => {
      importing = true;
      importBtn.disabled = true;
      fileInput.disabled = true;
      doneBtn.disabled = true;
      importAbort = typeof AbortController === 'function' ? new AbortController() : null;
      const plan = pendingPlan;
      pendingPlan = null;
      try {
        const res = await applyProfileImport(plan, module.FS, {
          mountPoint: '/swg',
          conflictPolicy: 'skip-newer',
          signal: importAbort?.signal,
          flush: () => module.SWGUSERFS.flush?.(),
        });
        if (closed) return;
        view?.refresh();
        const flushNote = res.flushError ? ` (flush error: ${safeErrorText(res.flushError)})` : '';
        note.textContent = `Imported ${res.imported.length} file(s) (${res.writtenBytes} B); ` +
          `${res.skipped.length} skipped, ${res.rejected.length} rejected, ${res.failed.length} failed.` + flushNote;
      } catch (error) {
        if (!closed && error?.name !== 'AbortError') note.textContent = 'Profile import failed: ' + safeErrorText(error);
      } finally {
        importing = false;
        importAbort = null;
        if (!closed) {
          fileInput.value = '';
          fileInput.disabled = false;
          doneBtn.disabled = false;
        }
      }
    };
  }
  panel.returnValue = '';
  doneBtn.onclick = () => { if (!importing) panel.close('done'); };
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        doneBtn.onclick = null;
        panel.removeEventListener?.('close', onClose);
        panel.removeEventListener?.('cancel', onCancel);
        outerSignal?.removeEventListener?.('abort', onAbort);
      };
      const onCancel = event => {
        if (importing) event?.preventDefault?.();
      };
      const afterImport = fn => {
        if (!importing || !importRun) return fn();
        note.textContent = 'Finishing the profile import before the game starts…';
        importRun.then(fn, fn);
      };
      const onClose = () => {
        if (settled || panel.open) return;
        settled = true;
        cleanup();
        afterImport(resolve);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        try { panel.close?.(''); } catch {}
        afterImport(() => reject(outerSignal?.reason ?? Error('Native boot was superseded.')));
      };
      if (outerSignal?.aborted) {
        cleanup();
        reject(outerSignal.reason ?? Error('Native boot was superseded.'));
        return;
      }
      try {
        outerSignal?.addEventListener?.('abort', onAbort, { once: true });
        if (panel.open) {
          try { panel.close?.(''); } catch {}
        }
        panel.addEventListener('close', onClose);
        panel.addEventListener('cancel', onCancel);
        if (!panel.open) panel.showModal();
        doneBtn.focus?.({ preventScroll: true });
      } catch (error) {
        if (!settled) {
          settled = true;
          cleanup();
          reject(error);
        }
      }
    });
  } finally {
    if (importRun) await importRun.catch(() => {});
    closed = true;
    doneBtn.disabled = false;
    fileInput.onchange = importBtn.onclick = doneBtn.onclick = null;
    view?.destroy();
  }
  return true;
}

// The boot timings end before the renderer attaches. Read presentation
// counters only on demand, without keeping the game alive, reading pixels,
// scheduling a timer or entering the worker debugger.
export function screenSnapshot(module) {
  try {
    const own = (obj, key) => {
      const desc = Object.getOwnPropertyDescriptor(obj, key);
      return desc && Object.hasOwn(desc, 'value') ? desc.value : undefined;
    };
    if (!module || (typeof module !== 'object' && typeof module !== 'function')) return null;
    const state = own(module, 'swgScreen');
    if (!state || (typeof state !== 'object' && typeof state !== 'function')) return null;
    const active = own(state, 'active');
    const rawDisplayMs = own(state, 'displayMs');
    if (typeof active !== 'boolean' || !Number.isFinite(rawDisplayMs) || rawDisplayMs < 0) return null;
    const roundedMs = Math.round(rawDisplayMs);
    if (!Number.isSafeInteger(roundedMs) || roundedMs < 0) return null;
    const displayMs = roundedMs === 0 ? 0 : roundedMs;
    const readCount = key => {
      const value = own(state, key);
      if (!Number.isSafeInteger(value) || value < 0) return null;
      return value === 0 ? 0 : value;
    };
    const id = readCount('id');
    const shown = readCount('shown');
    const failed = readCount('failed');
    const width = readCount('width');
    const height = readCount('height');
    if (id === null || shown === null || failed === null || width === null || height === null) return null;
    return Object.freeze({ active, displayMs, id, shown, failed, width, height });
  } catch { return null; }
}

let screenReaderEpoch = 0;

function installScreenReader(module, epoch = ++screenReaderEpoch) {
  if (epoch !== screenReaderEpoch) return;
  try {
    const ref = module && new WeakRef(module);
    Object.defineProperty(globalThis, '__swgScreenSnapshot', {
      __proto__: null,
      configurable: true,
      writable: false,
      enumerable: false,
      value: () => ref ? screenSnapshot(ref.deref()) : null,
    });
  } catch {} // Optional diagnostics cannot prevent a launch.
}

const DEFAULT_TITLE = 'SWG native client';
const bootSetTitles = new WeakMap();
// The native mouse code measures the rectangle of #canvas. Size that element
// itself to the backbuffer ratio. object-fit alone would leave the letterbox
// inside the hit region. Observe buffer changes only, never the CSS layout.
function fitNativeFrame(canvas) {
  const empty = () => {};
  if (typeof MutationObserver !== 'function' || !canvas?.style?.setProperty || !canvas.classList) return empty;
  let last = 0, active = true;
  const update = () => {
    if (!active) return;
    const { width, height } = canvas;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) return;
    const ratio = width / height;
    if (ratio === last) return;
    last = ratio;
    canvas.style.setProperty('--frame-ratio', String(ratio));
    canvas.classList.add('fit-frame');
  };
  const observer = new MutationObserver(update);
  observer.observe(canvas, { attributes: true, attributeFilter: ['width', 'height'] });
  update();
  return () => {
    if (!active) return;
    active = false;
    observer.disconnect();
    canvas.classList.remove('fit-frame');
    canvas.style.removeProperty('--frame-ratio');
  };
}

// Errors that belong to the game runtime, not to the page. A Wasm trap (any thread),
// an Emscripten ExitStatus/abort, or an error raised from the client's own module or worker
// script. Anything else (extensions, unrelated page scripts, a failed image) is left alone.
function runtimeFault(value, filename, entry) {
  const name = typeof value?.name === 'string' ? value.name : '';
  if (typeof WebAssembly === 'object' && value instanceof WebAssembly.RuntimeError) return true;
  if (name === 'RuntimeError' || name === 'ExitStatus') return true;
  const text = typeof value === 'string' ? value : typeof value?.message === 'string' ? value.message : '';
  if (/^(?:Uncaught )?RuntimeError: /.test(text) || /^Aborted\(/.test(text)) return true;
  const file = typeof filename === 'string' ? filename : '';
  return Boolean(file && typeof entry === 'string' && entry && file.split(/[?#]/)[0].endsWith('/' + entry.split('/').pop()));
}
function watchRuntimeErrors(config, onFault) {
  const target = globalThis;
  if (typeof target.addEventListener !== 'function') return () => {};
  const onError = e => {
    if (runtimeFault(e?.error ?? e?.message, e?.filename, config?.entry)) onFault(e?.error ?? e?.message);
  };
  const onRejection = e => {
    if (runtimeFault(e?.reason, undefined, config?.entry)) onFault(e.reason);
  };
  target.addEventListener('error', onError);
  try {
    target.addEventListener('unhandledrejection', onRejection);
  } catch (error) {
    try { target.removeEventListener?.('error', onError); } catch {}
    throw error;
  }
  return () => {
    target.removeEventListener?.('error', onError);
    target.removeEventListener?.('unhandledrejection', onRejection);
  };
}
// LOST-CARD-01: the browser took the graphics card away (driver reset, sleep, card full). The game cannot draw any more, so it is
// ended as after a crash: its connections close and the relay sends the native client's goodbye packet for it. That is no safe
// logout: the server decides how long the character stays (three minutes by default), so the message promises nothing.
// A second loss within a few minutes gets advice instead of another start. The tab remembers only the time of the loss.
const CARD_LOST_KEY = 'swgCardLost', CARD_LOST_AGAIN_MS = 5 * 60 * 1000;
function noteCardLost(now = Date.now()) {
  let last = 0;
  try { const store = globalThis.sessionStorage; last = Number(store.getItem(CARD_LOST_KEY)) || 0; store.setItem(CARD_LOST_KEY, String(now)); } catch {}
  return last > 0 && now >= last && now - last < CARD_LOST_AGAIN_MS;
}
// When the browser gives no WebGL any more (graphicsOff in perf.mjs).
const GRAPHICS_OFF = 'The browser has switched off its graphics, so the game cannot draw. Browsers do this when the graphics card was lost several times within a short time. Close the browser completely, with all its windows, and start it again. Loading the page again is not enough. If this message comes back, turn on graphics acceleration in the settings of the browser.';
function cardLostText({ again }) {
  const what = 'The connection to the server was closed. As after any lost connection, your character may stay in the world for a few minutes.';
  if (again) return `The graphics card was lost again within a few minutes. ${what} The card is probably short of memory. ` +
    `Close other programs and tabs that use it, then play in a smaller window.`;
  return `The browser lost the graphics card, so the game had to stop. ${what} After the restart you sign in again and choose your character.`;
}
function offerRestart(doc, status, again, navigate) {
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = again ? 'Go to the start page' : 'Restart the game';
  button.addEventListener('click', () => navigate(() => {
    if (again) globalThis.location.assign('/');
    else globalThis.location.reload();   // no sign-in is kept for this: the game asks for it again
    button.disabled = true;
  }));
  status.append(' ', button);
  button.focus?.();
}
function watchContextLoss(canvases, onLost, onRestored) {
  const attached = [];
  const detach = () => {
    for (const [el, type, fn] of attached) {
      try { el.removeEventListener?.(type, fn); } catch {}
    }
    attached.length = 0;
  };
  try {
    for (const el of new Set(canvases)) {
      if (typeof el?.addEventListener === 'function') {
        el.addEventListener('webglcontextlost', onLost);
        attached.push([el, 'webglcontextlost', onLost]);
        el.addEventListener('webglcontextrestored', onRestored);
        attached.push([el, 'webglcontextrestored', onRestored]);
      }
    }
  } catch (error) {
    detach();
    throw error;
  }
  return detach;
}

const hasJspi = (W = globalThis.WebAssembly) =>
  typeof W?.Suspending === 'function' && typeof W?.promising === 'function' && W.swgNoJspi !== true;

// Pre-start probe for shared 64-bit WebAssembly memory (matches lib/native-width.js flags=7).
// Never pass { index: 'i64' } to WebAssembly.Memory — finalized API uses 'address' and throws.
const MEMORY64_PROBE = new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 5, 4, 1, 7, 0, 1]);
const hasMemory64 = (W = globalThis.WebAssembly) => {
  try { return typeof W?.validate === 'function' && W.validate(MEMORY64_PROBE) === true; }
  catch { return false; }
};

const DEFAULT_KLID = '00000409';
const KLID_HEX_RE = /^[0-9a-f]{8}$/i;
const KLID_MAP_TIMEOUT_MS = 250;
// BCP-47 fallback table (exact lowercased tags and primary subtags -> Windows KLID).
const KLID_BY_LOCALE = new Map([
  ['fr', '0000040c'],
  ['fr-be', '0000080c'],
  ['fr-ca', '00000c0c'],
  ['fr-ch', '0000100c'],
  ['de', '00000407'],
  ['de-at', '00000407'],
  ['de-ch', '00000807'],
  ['es', '00000c0a'],
  ['es-mx', '0000080a'],
  ['es-419', '0000080a'],
  ['it', '00000410'],
  ['pt-br', '00000416'],
  ['pt', '00000816'],
  ['ru', '00000419'],
  ['pl', '00000415'],
  ['ja', '00000411'],
  ['ko', '00000412'],
  ['zh-cn', '00000804'],
  ['zh-tw', '00000404'],
  ['zh-hk', '00000404'],
  ['zh-hant', '00000404'],
  ['zh', '00000804'],
  ['en-gb', '00000809'],
  ['en', '00000409'],
  ['nl-be', '00000813'],
  ['nl', '00000413'],
  ['sv', '0000041d'],
  ['da', '00000406'],
  ['nb', '00000414'],
  ['nn', '00000414'],
  ['no', '00000414'],
  ['fi', '0000040b'],
  ['cs', '00000405'],
  ['hu', '0000040e'],
  ['tr', '0000041f'],
  ['uk', '00000422'],
]);

// Resolve SWG_KEYBOARD_LAYOUT KLID from ?klid=, Keyboard Map, or BCP-47 locale.
async function keyboardLayout({
  search = globalThis.location?.search,
  nav = globalThis.navigator,
  timeoutMs = KLID_MAP_TIMEOUT_MS,
} = {}) {
  try {
    const raw = new URLSearchParams(typeof search === 'string' ? search : '').get('klid');
    if (typeof raw === 'string' && KLID_HEX_RE.test(raw)) return raw.toLowerCase();
  } catch {}
  try {
    const getLayoutMap = nav?.keyboard?.getLayoutMap;
    if (typeof getLayoutMap === 'function') {
      let timer;
      const map = await Promise.race([
        Promise.resolve().then(() => getLayoutMap.call(nav.keyboard)).catch(() => null),
        new Promise(resolve => {
          timer = setTimeout(() => resolve(null), timeoutMs);
          timer?.unref?.();
        }),
      ]).finally(() => {
        if (timer !== undefined) clearTimeout(timer);
      });
      if (map && typeof map.get === 'function') {
        const key = code => {
          const value = map.get(code);
          return typeof value === 'string' ? value.toLowerCase() : '';
        };
        const q = key('KeyQ'), w = key('KeyW'), e = key('KeyE'), r = key('KeyR');
        const y = key('KeyY'), a = key('KeyA'), z = key('KeyZ');
        if (q === 'a' && a === 'q' && z === 'w') return '0000040c'; // AZERTY
        if (y === 'z' && z === 'y') return '00000407';             // QWERTZ
        if (q === "'" && w === ',') return '00020409';             // US Dvorak
        if (e === 'f' && r === 'p') return DEFAULT_KLID;           // Colemak (keep US KLID)
      }
    }
  } catch {}
  try {
    const rawList = Array.isArray(nav?.languages) && nav.languages.length
      ? nav.languages
      : (typeof nav?.language === 'string' ? [nav.language] : []);
    for (const entry of rawList) {
      if (typeof entry !== 'string') continue;
      const tag = entry.trim().toLowerCase().replace(/_/g, '-');
      if (!tag) continue;
      if (KLID_BY_LOCALE.has(tag)) return KLID_BY_LOCALE.get(tag);
      const primary = tag.split('-', 1)[0];
      if (KLID_BY_LOCALE.has(primary)) return KLID_BY_LOCALE.get(primary);
    }
  } catch {}
  return DEFAULT_KLID;
}

const loadPerf = () => import(import.meta.url.endsWith('/native-boot.mjs') ? BASE + 'native-perf.mjs' : './perf.mjs');
// The frame recorder starts only with ?perf=1 (public/native/perf.mjs). It writes to
// this gateway's private runtime/perf folder, or offers a download when not on loopback.
async function startPerfRecorder(Module, doc, { config, jspi }) {
  let search = '';
  try { search = String(globalThis.location?.search ?? ''); } catch {}
  if (new URLSearchParams(search).get('perf') !== '1') return null;
  try {
    const m = await loadPerf();
    const scr = globalThis.screen;
    const id = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
    const session = {
      browser: m.browserVersion(),
      renderer: m.rendererString(),
      canvas: 'installed',
      screen: [scr?.width | 0, scr?.height | 0],
      dpr: Number(globalThis.devicePixelRatio) || 1,
      jspi: Boolean(jspi),
      options: m.pictureOptions(search, { edition: config.edition, present: config.present }),
    };
    const out = m.localSink({ id });
    const recorder = m.createFrameRecorder({ module: Module, doc, sink: out.sink, session }).start();
    m.mountSummary(doc, recorder, { session, kept: out.kept });
    console.info('native client: frame recorder on (' + out.mode + ')');
    return recorder;
  } catch (error) {
    console.warn('native client: frame recorder unavailable:', safeErrorText(error));
    return null;
  }
}

let activeFrameDetach;
let activeFullscreenDetach;
let activeCrashDetach;
let activePagehide;
let activeProfile, bootRequest = 0, waitingForProfile = false;
const dirtySettings = profile => Boolean(profile?.saving || profile?.queued || profile?.unsaved);

// Don't strand a stopped client on a hung store. Keep pending writes and
// retry controls alive, and never detach a mount while it still owns edits.
async function waitForProfile(profile) {
  let timer;
  const expired = new Promise(resolve => { timer = setTimeout(() => resolve(false), 8000); });
  try {
    if (!profile.saving && (profile.unsaved || profile.running?.())) profile.flush();
    // A late change may be queued while the registry write is in flight.
    // Give that turn the rest of the same deadline, then require a retry.
    let drained = false;
    for (;;) {
      while (profile.saving) {
        if (await Promise.race([profile.saving, expired]) === false) return false;
      }
      if (drained || !profile.queued) break;
      drained = true;
      profile.flush();
    }
    return !dirtySettings(profile);
  } finally { clearTimeout(timer); }
}

function saveBeforeLeaving(doc, status, getProfile, isCurrent) {
  let leaving = false, note;
  const show = text => {
    note ??= doc.createElement('span');
    if (!note.parentNode) status.append(' ', note);
    note.textContent = text;
  };
  return async action => {
    if (leaving || !isCurrent() || waitingForProfile) return;
    const request = bootRequest, profile = getProfile();
    leaving = true;
    let left = false;
    try {
      if (dirtySettings(profile)) {
        show('Saving settings…');
        const saved = await waitForProfile(profile);
        if (!isCurrent()) return;
        if (request !== bootRequest) { show(''); return; }
        if (!saved || dirtySettings(profile)) {
          show('Settings could not be saved. Choose again to retry.');
          return;
        }
        show('');
      }
      action();
      left = true;
    } catch {
      if (isCurrent()) show('Could not leave the game. Choose again to retry.');
    } finally {
      if (!left) leaving = false;
    }
  };
}

let activeBootAbort;
const safeErrorText = v => {
  try {
    const raw = v?.message ?? v;
    return typeof raw === 'symbol' ? raw.toString() : String(raw);
  } catch {
    return 'unknown error';
  }
};

// The client keeps every key from the browser and asks before the tab closes. A client that stopped must not: F5 and
// Ctrl+W work again and nothing asks. Registered before the client's own listeners, so it can go first.
let ownedTarget, clientEnded = false;
const KEPT_EVENTS = ['keydown', 'keyup', 'beforeunload'];
const whenEnded = e => { if (clientEnded) e.stopImmediatePropagation?.(); };
function watchEnded(target = globalThis) {
  clientEnded = false;
  for (const type of KEPT_EVENTS) {
    try { ownedTarget?.removeEventListener?.(type, whenEnded, true); } catch {}
    try { target.addEventListener?.(type, whenEnded, true); } catch {}
  }
  ownedTarget = target;
}
// Beside the last message: what a player can do now.
function offerWayOn(doc, status, reload = true, navigate) {
  if (typeof doc?.createElement !== 'function' || typeof status?.append !== 'function') return;
  const again = doc.createElement('button'), home = doc.createElement('a');
  again.type = 'button';
  again.textContent = 'Reload the page';
  const reloadPage = () => globalThis.location?.reload?.();
  again.onclick = navigate ? () => navigate(reloadPage) : reloadPage;
  home.href = '/';
  // The start page refuses framing. Keep every running game in its own
  // frame and open the gateway as a separate tab, like the host does.
  if (globalThis.location?.search === '?sharedGpu=1' && globalThis.parent !== globalThis) {
    home.target = '_blank';
    home.rel = 'noopener';
  } else if (navigate) home.onclick = event => {
    if (event?.ctrlKey || event?.metaKey || event?.shiftKey || event?.altKey) return;
    event?.preventDefault?.();
    return navigate(() => globalThis.location.assign('/'));
  };
  home.textContent = 'Start page';
  if (reload) status.append(' ', again);
  status.append(' ', home);
  try { doc.exitPointerLock?.(); } catch {}
}

// A start waits for every helper thread of the client, without limit and without a word: one lost script, and the window
// stays black. While the client starts, its new Worker(...) gets a stand-in from here. If a thread has nothing to say for
// `again` seconds in which nothing else moves either, a second one is started beside it, once; the first of the two that
// reports is used, the other is ended. A refused script or an error is answered after `retry` seconds. After `tell` seconds
// without anything new, onSilent. Seconds are counted by the clock's ticks, so a sleeping computer or a hidden tab adds none.
// When the client has started, its pool holds the browser's own workers again.
const START_LIMITS = Object.freeze({ again: 20, tell: 60, retry: 1 });
const THREAD_NAME = 'em-pthread';
// The generated loader's "loaded" is the only message of a new thread that holds nothing but its cmd.
const threadReports = d => typeof d === 'object' && d !== null && 'cmd' in d && Object.keys(d).length === 1;
function guardClientStart({ entry, version = '', alive = () => true, onLoading, onSilent, onMoving, limits = START_LIMITS }) {
  const Native = globalThis.Worker, threads = new Set(), realOf = new Map();
  const none = { finish() {} };
  if (typeof Native !== 'function') return none;
  let quiet = 0, idle = 0, said = null, lost = false, over = false, asked = false;   // idle: as quiet, but a second thread's report does not count
  const moved = (own = true) => { quiet = 0; if (own) idle = 0; if (said && !lost) { said = null; onMoving?.(); } };
  const tell = how => { if (!over && said !== how && alive()) { said = how; how?.(); } };
  const standIn = (url, options) => {
    // The script was just loaded for the page under this address, so the browser need not ask for it once per thread.
    let first = url, again = url;
    try {
      const at = new URL(url), page = new URL(entry, globalThis.location?.href ?? at);
      if (at.href === page.href) { if (version) first = at.href + version; again = at.href + '?again'; }   // the second one never waits for the first one's request
    } catch {}
    const calls = [], tries = new Set();
    let live = null, ended = false, second = false, onmessage = null, onerror = null;
    const start = address => {
      const w = new Native(address, options);
      tries.add(w);
      w.onmessage = e => {
        if (ended || live) return;
        const d = e.data;
        if (threadReports(d)) { settle(w); moved(!second); onmessage?.call(w, e); }
        // It may still be replaced, so its end is not the client's end.
        else if (d?.handler !== 'onAbort' && d?.handler !== 'onExit') onmessage?.call(w, e);
      };
      w.onerror = e => {
        e?.preventDefault?.();
        if (ended || live || !tries.delete(w)) return;
        try { w.terminate(); } catch {}
        console.warn('native client: a thread did not start' + (second ? '' : '; trying once more') + ':', safeErrorText(e?.message || 'its script could not be loaded'));
        if (!second) setTimeout(replace, limits.retry * 1000);
        else if (!tries.size) { lost = true; tell(onSilent); }
      };
      for (const args of calls) w.postMessage(...args);
    };
    const settle = w => {
      live = w;
      for (const other of tries) if (other !== w) other.terminate();
      tries.clear(); calls.length = 0;
      w.onmessage = onmessage; w.onerror = onerror;
      realOf.set(thread, w);
    };
    // Only the loader's first message can be sent twice; a thread that was given work is never replaced.
    const replace = () => {
      if (over || ended || live || second || calls.length > 1 || calls[0]?.length > 1) return false;
      second = true;
      start(again);
      return true;
    };
    const thread = {
      get onmessage() { return onmessage; }, set onmessage(f) { onmessage = f; if (live) live.onmessage = f; },
      get onerror() { return onerror; }, set onerror(f) { onerror = f; if (live) live.onerror = f; },
      postMessage(...args) {
        if (live) { live.postMessage(...args); return; }
        if (!asked) { asked = true; moved(); }   // the program is here and compiled: now the threads are waited for
        calls.push(args);
        for (const w of tries) w.postMessage(...args);
      },
      terminate() { ended = true; for (const w of tries) w.terminate(); tries.clear(); live?.terminate(); },
      addEventListener(...args) { for (const w of live ? [live] : tries) w.addEventListener(...args); },
      removeEventListener(...args) { for (const w of live ? [live] : tries) w.removeEventListener(...args); },
    };
    threads.add({ waits: () => !ended && !live && calls.length > 0, replace, adopt: () => { if (!ended && !live && tries.size) settle(tries.values().next().value); } });
    start(first);
    return thread;
  };
  function Worker(url, options) {
    return !over && options?.name === THREAD_NAME ? standIn(String(url), options) : new Native(url, options);
  }
  Worker.prototype = Native.prototype;
  globalThis.Worker = Worker;
  const clock = setInterval(() => {
    if (!alive()) { clearInterval(clock); return; }
    quiet++; idle++;
    // One in a second: on a slow computer where all are only late, few are started in vain.
    if (asked && idle >= limits.again) for (const t of threads) if (t.waits() && t.replace()) break;
    if (quiet >= limits.tell && !lost) tell(asked ? onSilent : onLoading);
  }, 1000);
  clock.unref?.();
  return {
    // Started or failed: from here on everything is as without this.
    finish(mod) {
      if (over) return;
      over = true;
      clearInterval(clock);
      if (globalThis.Worker === Worker) globalThis.Worker = Native;
      for (const t of threads) t.adopt();
      const pool = mod?.PThread?.unusedWorkers;
      if (Array.isArray(pool)) pool.forEach((t, i) => { const w = realOf.get(t); if (w) { if (t.pthread_ptr !== undefined) w.pthread_ptr = t.pthread_ptr; pool[i] = w; } });
      if (said && mod && alive()) onMoving?.();
    },
  };
}

// One bridge per game, including each frame in the shared host. Routing is
// local to this page. Keep only the newest state while the optional art loads.
function destinationArt(doc, current) {
  const layer = doc.getElementById('arrival');
  if (!layer?.querySelector || typeof AbortController !== 'function') return;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const stop = () => lifetime.abort();
  globalThis.addEventListener?.('pagehide', stop, { once: true, signal });
  let render, requested = false, planet, destination, percent = -1;
  const sync = (ended = false) => {
    if (signal.aborted || !current()) return;
    if (render) {
      render(planet === undefined ? null : destination ?? planet, percent, ended);
    } else if (!requested && planet !== undefined) {
      requested = true;
      import('../splash.js').then(({ nativeLoadingArt }) => {
        if (signal.aborted || !current()) return;
        render = nativeLoadingArt(layer, signal);
        sync();
      }).catch(stop); // The native loading page is always available.
    }
  };
  function notify(phase, value, x, z) {
    if (signal.aborted || !current()) return;
    switch (phase) {
      case 'destination': destination = { scene: value, position: [x, 0, z] }; break;
      case 'show': planet = { scene: value }; break;
      case 'progress': percent = value; break;
      case 'hide': planet = undefined; break;
      case 'end':
        planet = destination = undefined;
        percent = -1;
        break;
      default: return;
    }
    try { sync(phase === 'end'); } catch { stop(); }
  }
  return { notify, stop };
}

// For the tests; the exports of this file are fixed.
Object.assign(boot, { guardClientStart, START_LIMITS });
export async function boot(doc = document) {
  // A failed save still owns its queued bytes. Until it succeeds, keep the
  // old profile and its retry controls. Only the newest request may take over.
  const request = ++bootRequest;
  const previous = activeProfile;
  waitingForProfile = dirtySettings(previous) || Boolean(previous?.running?.());
  if (waitingForProfile) {
    try {
      const saved = await waitForProfile(previous);
      if (request !== bootRequest) return null;
      // A reentrant event can start another write as the waiter resolves.
      if (!saved || dirtySettings(previous))
        throw Error('Settings could not be saved. Try again before restarting.');
    } finally {
      if (request === bootRequest) waitingForProfile = false;
    }
  }
  activeSharedGpu?.dispose();
  let sharedGpu;
  const screenEpoch = ++screenReaderEpoch;
  const SUPERSEDED = Symbol('superseded');
  let sharedPageLeft = false;
  const isCurrent = () => screenEpoch === screenReaderEpoch && !sharedPageLeft;
  const assertCurrent = () => {
    if (!isCurrent() || (sharedGpu && activeSharedGpu !== sharedGpu)) throw SUPERSEDED;
  };
  const bootAbort = typeof AbortController === 'function' ? new AbortController() : null;
  const prevBootAbort = activeBootAbort;
  activeBootAbort = undefined;
  if (prevBootAbort) {
    try { prevBootAbort.abort(Error('Native boot was superseded.')); } catch {}
  }
  const bootSignal = bootAbort?.signal ?? null;
  const leaveSharedPage = globalThis.location?.search === '?sharedGpu=1' ? () => {
    sharedPageLeft = true;
    bootAbort?.abort();
    sharedGpu?.dispose();
  } : null;
  installScreenReader(null, screenEpoch);
  if (activeFrameDetach) {
    activeFrameDetach();
    activeFrameDetach = undefined;
  }
  if (activeFullscreenDetach) {
    activeFullscreenDetach();
    activeFullscreenDetach = undefined;
  }
  if (activeCrashDetach) {
    activeCrashDetach();
    activeCrashDetach = undefined;
  }
  if (activePagehide) {
    globalThis.removeEventListener?.('pagehide', activePagehide);
    activePagehide = undefined;
  }
  if (previous) {
    activeProfile = undefined;
    try { profileDetach.get(previous)?.(); } catch {}
    profileDetach.delete(previous);
  }
  if (doc && typeof doc === 'object') {
    const prevTitle = bootSetTitles.get(doc);
    if (prevTitle !== undefined && doc.title === prevTitle) {
      doc.title = DEFAULT_TITLE;
      bootSetTitles.delete(doc);
    }
  }
  const setBootTitle = title => {
    if (!isCurrent()) return;
    doc.title = title;
    if (doc && typeof doc === 'object') bootSetTitles.set(doc, title);
  };
  watchEnded();
  const telemetry = createBootTelemetry();
  let perfPage;
  loadPerf().then(m => { perfPage = m; }, () => {});   // loaded now: a stopped gateway cannot serve it later
  let published = false;
  const publishTelemetry = () => {
    if (published || !isCurrent()) return;
    published = true;
    globalThis.__swgBootTelemetry = telemetry.finalize();
  };
  let unwatchFullscreen = () => {};
  let detachFrame = () => {};
  let art;
  let runtimeEnded = false;
  let unwatchCrash = () => {
    runtimeEnded = true;
    art?.stop();
    try { unwatchFullscreen(); } catch {}
    try { detachFrame(); } catch {}
  };
  let crashedModule;
  // A crashed client must let go of its relay sockets, as a native process's
  // ports close when it dies. They live in the network pthread; ending the
  // threads closes them, so the server sees the port go away instead of waiting out its
  // 46 s silence timeout with the character still in the world.
  let threadsEnded = false;
  const endThreads = mod => {
    sharedGpu?.dispose();
    if (threadsEnded || !mod) return;
    threadsEnded = true;
    try { mod.PThread?.terminateAllThreads?.(); } catch (error) { console.warn('native client: thread stop failed:', safeErrorText(error)); }
  };
  try {
  if (!isCurrent()) return null;
  activeBootAbort = bootAbort;
  if (leaveSharedPage) globalThis.addEventListener?.('pagehide', leaveSharedPage);
  const status = doc.getElementById('status');
  const startup = startupIndicator(doc, isCurrent);
  const phase = text => {
    if (startup) startup.phase(text);
    else say(text);
  };
  let notice = '', gameFiles = { start: '', stop: '' };
  const say = (text, state) => {
    if (!isCurrent()) return;
    if (state === 'error') startup?.finish();
    setNativeStatus(status, text + notice, state);
  };
  if (!globalThis.crossOriginIsolated) throw Error('This page is not cross-origin isolated. Open it at the address the web client prints when it starts, in Chrome or Edge.');
  let entryTag;
  const config = await telemetry.measure('configMs', () => getJson(BASE + 'config.json', {}, headers => { entryTag = headers?.get?.('X-SWG-Entry-Tag'); }, bootSignal)
    .catch(error => { throw configError(error); }));
  assertCurrent();
  if (!config?.ready) throw Error('Choose a game folder in the web client first.');
  checkLaunch(config);
  const gpuHost = sharedGpuHost(config, globalThis);
  if (typeof config.entry !== 'string' || !SAFE_ENTRY.test(config.entry) || config.entry.includes('..'))
    throw Error('Invalid native selection. Reload the page.');
  telemetry.setConfig(config);
  if (config.memory64 === true && !hasMemory64()) {
    throw Error(
      'This browser does not support 64-bit WebAssembly memory (memory64). ' +
      'Use Chrome or Edge 133 or newer (137 or newer recommended). ' +
      'Safari cannot run this client; Firefox is untested.'
    );
  }
  let catalogGeneration;
  async function confirmSelection(recheckFiles = false) {
    assertCurrent();
    const headers = { 'X-SWG-Boot': config.bootId };
    if (recheckFiles === true && config.admission) headers['X-SWG-Catalog'] = catalogGeneration;
    const latest = await getJson(BASE + 'config.json', headers, undefined, bootSignal)
      .catch(error => { throw configError(error); });
    assertCurrent();
    if (!sameLaunch(config, latest))
      throw Error('The game selection changed. Reload the page.');
  }
  if (!config.archives)
    throw Error('The native client folder is missing indices.json, the list of game archives, so the client cannot load your game files. Use a package that includes it.');
  const klidPromise = keyboardLayout({
    search: typeof doc?.location?.search === 'string' ? doc.location.search : globalThis.location?.search,
  });
  phase('Reading the archive catalog…');
  const catalog = await telemetry.measure('manifestMs', () =>
    getJson(BASE + 'archive/manifest', { 'X-SWG-Archive': 'range-v1', 'X-SWG-Boot': config.bootId },
      headers => {
        if (!isCurrent()) return;
        if (config.admission) catalogGeneration = headers?.get?.('X-SWG-Catalog');
        gameFiles = gameFileNotes(headers);
        if (gameFiles.stop) console.warn('native client: ' + gameFiles.stop);
      }, bootSignal).catch(err => { throw manifestError(err); }));
  assertCurrent();
  if (!catalog) throw Error('The requested game archive catalog is empty. Check the game folder in the web client, then reload the page.');
  if (config.admission && !/^[a-f0-9]{64}$/.test(catalogGeneration ?? '')) throw Error(galaxyMessages['galaxy-unverified']);
  if (catalog.edition !== config.edition) throw Error('The game edition changed. Reload the page.');
  const input = doc.getElementById('canvas'), draw = doc.getElementById('draw');
  // #canvas is the input window. In direct mode the renderer shows #draw
  // in the same rectangle after it has moved to the drawing thread.
  draw.hidden = true;
  // Direct present needs JSPI. The same build runs without it (its pre-js stubs the API and the
  // renderer keeps the readback copy); say why once, before the stubs make the test pass.
  const jspi = hasJspi();
  if (!jspi) console.info(gpuHost
    ? 'native client: shared frame submission runs without JSPI refresh waits'
    : 'native client: JSPI not available in this browser; the client uses the copy present path');
  phase('Starting the native client…');
  // The same address for the page and all helper threads, good for one start: the threads take it from the browser's store.
  const version = /^[\w-]{43}$/.test(entryTag ?? '') ? '?v=' + entryTag : '';
  const { default: SwgClient } = await telemetry.measure('wasmImportMs', () => import(BASE + config.entry + version));
  assertCurrent();
  status.hidden = true;
  startup?.phase('Loading the game engine…');
  input.focus({ preventScroll: true });
  let userProfile, haptics, frameDetach;
  const navigate = saveBeforeLeaving(doc, status, () => userProfile, isCurrent);
  const onFullscreenChange = () => {
    if (isCurrent() && !doc.fullscreenElement) input.focus?.({ preventScroll: true });
  };
  if (typeof doc?.addEventListener === 'function') {
    doc.addEventListener('fullscreenchange', onFullscreenChange);
    let fullscreenDetached = false;
    const detachFullscreen = () => {
      if (fullscreenDetached) return;
      fullscreenDetached = true;
      if (activeFullscreenDetach === detachFullscreen) activeFullscreenDetach = undefined;
      doc.removeEventListener?.('fullscreenchange', onFullscreenChange);
    };
    unwatchFullscreen = detachFullscreen;
    activeFullscreenDetach = detachFullscreen;
  }
  detachFrame = () => {
    const detach = frameDetach;
    if (!detach) return;
    frameDetach = undefined;
    if (activeFrameDetach === detach) activeFrameDetach = undefined;
    detach();
  };
  const save = () => {
    if (!userProfile || (userProfile.managed && (!isCurrent() || activeProfile !== userProfile))) return;
    try { userProfile.flush(); } catch (error) { console.warn('native client: profile flush failed:', safeErrorText(error)); }
  };
  const stopHaptics = () => { try { haptics?.stopAll(); } catch (error) { console.warn('native client: haptics stop failed:', safeErrorText(error)); } };
  const safeText = safeErrorText;
  // One crash path for onAbort, a rejected callMain promise and errors that escape
  // the runtime (a trap in a pthread arrives as a window error from the Worker, not as onAbort).
  let crashed = false, perf = null, fatal = '';
  let admissionStatus, refusal;
  const galaxyRefusal = () => {
    if (admissionStatus && !refusal) {
      // Some runtimes drop access to exports during teardown. Preserve a
      // verdict already observed on this module before reporting its exit.
      try {
        const state = admissionStatus();
        if (state < 0) refusal = admissionError(state);
      } catch {}
    }
    return refusal;
  };
  // The status always shows the latest report (onAbort may fire more than once); the
  // side effects run on the first.
  const crash = (mod, what) => {
    if (cardLost) return;   // its threads were ended on purpose, and the message for the player stands
    const rejected = galaxyRefusal();
    perf?.stop();
    if (!crashed) {
      crashed = true;
      // What every thread did last, from the memory they share. Empty unless [EditionSwap] flips, sharpen or trace is on.
      try {
        const at = Number(mod?._swg_job_trace?.() ?? 0), bytes = mod?.HEAPU8;
        if (at && bytes?.[at]) console.error(new TextDecoder().decode(bytes.slice(at, bytes.indexOf(0, at))));
      } catch {}
      unwatchCrash();
      unwatchFullscreen();
      stopHaptics();
      save();
      endThreads(mod);
    } else {
      stopHaptics();
      save();
    }
    say(rejected || 'The native client stopped: ' + stopReason(what, fatal) + (gameFiles.stop ? ' ' + gameFiles.stop : ''), 'error');
    if (isCurrent()) { clientEnded = true; offerWayOn(doc, status, true, navigate); }
  };
  let cardLost = false, cardWait = null;
  // LOST-CARD-02: with [ClientGraphics] restoreCard (off by default) the client stands still until the browser gives the card back.
  // It gives up by itself after 20 s; the page's own clock is for a client that cannot say so any more.
  const waitForCard = mod => {
    if (cardLost || cardWait || crashed || runtimeEnded || !isCurrent()) return;
    if (!sharedGpu) noteCardLost();
    cardWait = { hidden: status.hidden, text: status.textContent, timer: setTimeout(() => stopForLostCard(mod, false), 60000) };
    cardWait.timer.unref?.();
    stopHaptics();
    say('The browser lost the graphics card. The game waits for it and then goes on; this can take a few seconds.');
    cardWait.said = status.textContent;
  };
  const cardIsBack = () => {
    if (!cardWait) return;
    clearTimeout(cardWait.timer);
    if (isCurrent() && status.textContent === cardWait.said) { status.textContent = cardWait.text; status.hidden = cardWait.hidden; }
    cardWait = null;
  };
  // clientSays: whether the client itself knows that this is the second loss within a few minutes.
  const stopForLostCard = (mod, clientSays) => {
    if (cardLost || crashed || runtimeEnded || !isCurrent()) return;
    if (cardWait) clearTimeout(cardWait.timer);
    cardLost = crashed = true;
    const again = !sharedGpu && (clientSays ?? (cardWait ? false : noteCardLost()));
    cardWait = null;
    perf?.stop();
    unwatchCrash();
    unwatchFullscreen();
    stopHaptics();
    save();
    endThreads(mod);
    say(cardLostText({ again }), 'error');
    clientEnded = true;   // the browser has its keys back
    try { doc.exitPointerLock?.(); } catch {}
    offerRestart(doc, status, again, navigate);
  };
  const klid = await klidPromise;
  assertCurrent();
  let startSaid = null;
  const sayStart = (text, state) => { say(text, state); if (state) offerWayOn(doc, status, true, navigate); startSaid = status.textContent; };
  if (gpuHost) {
    if (sharedGpuHost(config, globalThis) !== gpuHost) throw Error('The graphics host changed during startup.');
    sharedGpu = bindSharedGpu(globalThis, gpuHost, draw, config);
  }
  const guard = guardClientStart({
    entry: BASE + config.entry, version, alive: () => isCurrent() && !crashed,
    onLoading: () => sayStart('The game is still loading. On a slow connection this can take a few minutes.'),
    onSilent: () => sayStart('The game did not finish starting. Reload the page to try again.', 'error'),
    onMoving: () => { if (startSaid !== null && status.textContent === startSaid) { say('Starting the native client…'); status.hidden = true; } startSaid = null; },
  });
  art = destinationArt(doc, () => isCurrent() && !crashed && !runtimeEnded);
  bootSignal?.addEventListener('abort', () => art?.stop(), { once: true });
  const Module = await telemetry.measure('moduleInitMs', () => SwgClient({
    ...displayOptions(config, input, draw),
    ...(sharedGpu && { SWG_SHARED_GPU: sharedGpu }),
    ...(art && { SWG_LOADING_ART: art.notify }),
    SWG_KEYBOARD_LAYOUT: klid,
    SWG_UDP_RELAY_URL: config.udp,
    // Name each relay socket on every (re)open, so the relay can tell a reconnect
    // of this page from another tab and keep its session instead of sending the farewell.
    SWG_UDP_RESUME: true,
    // The gateway's operator allow-list; the shim mirrors the relay's policy.
    ...(udpAllowList(config).length && { SWG_UDP_ALLOW: udpAllowList(config) }),
    // Host names resolve through the gateway, which returns only relay-allowed addresses.
    SWG_UDP_RESOLVE: resolveHostName,
    thisProgram: '/swg/SwgClient_r.exe',
    locateFile: f => BASE + f,
    print: t => console.log(t),
    printErr: t => { fatal = fatalLine(t) || fatal; console.error(t); },
    onExit: code => {
      const rejected = galaxyRefusal();
      sharedGpu?.dispose();
      if (cardLost) return;
      perf?.stop();
      unwatchCrash();
      stopHaptics();
      save();
      if (rejected) say(rejected, 'error');
      else say('The native client exited (' + safeText(code) + ').');
      startup?.finish();
      const off = perfPage?.graphicsOff?.();
      if (off && !refusal) say(GRAPHICS_OFF, 'error');
      if (isCurrent()) { clientEnded = true; offerWayOn(doc, status, !off, navigate); }
    },
    onAbort: what => crash(crashedModule, what),
  })).then(mod => { guard.finish(mod); return mod; }, error => { guard.finish(); throw error; });
  crashedModule = Module;
  if (crashed) endThreads(Module);
  assertCurrent();
  // Never run a shared build in a standalone page, or a worker-owned GL
  // build in a frame. Validate before opening any profile or calling main.
  if (sharedGpu ? (Module['SWG_SHARED_GPU'] !== sharedGpu ||
      typeof Module._swg_shared_gpu_abi !== 'function' || Module._swg_shared_gpu_abi() !== 1) :
      Module._swg_shared_gpu_abi !== undefined)
    throw Error('This Web Client build does not match the selected graphics mode. Check the gateway app folder.');
  // With signature conversions the JS allocator may return a Number even
  // though the guest uses 64-bit addresses. Keep evidence from the binary.
  const memory64 = config.memory64 === true || detectMemory64(Module);
  telemetry.setMemory64(memory64);
  const adapter = hasArchiveExports(Module);
  if (!adapter &&
      ['_swg_archive_add', '_swg_archive_seal', '_swg_archive_count'].some(key => typeof Module[key] === 'function'))
    throw Error('The native archive adapter is incomplete. Use a matching client build.');
  let requirements;
  if (config.admission) {
    if (!adapter || !memory64) throw Error(galaxyMessages['galaxy-build']);
    startup?.phase('Verifying the required galaxy files…');
    requirements = await readGalaxyRequirements(Module,config,catalogGeneration,bootSignal);
    admissionStatus = () => Module._swg_admission_status_v1();
    assertCurrent();
  }
  let mods;
  if (config.outpost) {
    if (!globalThis.crypto?.subtle || typeof AbortController !== 'function')
      throw Error('This browser cannot verify JAFFM Outpost profiles. Open the local Web Client in Chrome or Edge.');
    if (!memory64 || !adapter)
      throw Error('This Web Client build cannot load JAFFM Outpost profiles. Rebuild the selected client or disable Mods.');
    startup?.phase('Checking the JAFFM Outpost profile…');
    mods = await readOutpostProfile(config, bootSignal);
    assertCurrent();
    if (mods.palette && (typeof Module._swg_palette_set_v1 !== 'function' ||
        typeof Module._swg_palette_status_v1 !== 'function' || Module._swg_palette_status_v1() !== 0))
      throw Error('This Web Client build cannot load JAFFM Outpost palettes. Rebuild the selected client or disable the palette.');
    if (mods.hud && (typeof Module._swg_hud_set_v1 !== 'function' ||
        typeof Module._swg_hud_status_v1 !== 'function' || Module._swg_hud_status_v1() !== 0))
      throw Error('This Web Client build cannot load the JAFFM Outpost HUD. Rebuild the selected client or disable HUD mods.');
    if (mods.typography && (typeof Module._swg_typography_set_v1 !== 'function' ||
        typeof Module._swg_typography_status_v1 !== 'function' || Module._swg_typography_status_v1() !== 0))
      throw Error('This build cannot resize the HUD numbers. Rebuild the selected client or disable the text mod.');
    for (const effect of mods.effects) {
      const prefix = '_swg_' + effect.family;
      if (typeof Module[prefix + '_set_v1'] !== 'function' || typeof Module[prefix + '_status_v1'] !== 'function' ||
          (effect.bytes.length > 3 && (typeof Module[prefix + '_revision_v1'] !== 'function' ||
            Module[prefix + '_revision_v1']() !== 2)) || effectStatus(Module, effect) !== 0)
        throw Error(`This build cannot load ${effect.title}. Rebuild it or remove the setting in Mods.`);
    }
    if (mods.painting && (typeof Module._swg_painting_set_v1 !== 'function' ||
        typeof Module._swg_painting_status_v1 !== 'function' || Module._swg_painting_status_v1() !== 0))
      throw Error('This Web Client build cannot load JAFFM Outpost paintings. Rebuild the selected client or disable the painting.');
  }
  const FS = Module.FS;
  startup?.phase('Reading game settings…');
  FS.mkdir('/swg');
  const inputs = {};
  await telemetry.measure('cfgsMs', async () => {
    const cfgAbort = typeof AbortController === 'function' ? new AbortController() : null;
    const onBootAbort = () => { try { cfgAbort?.abort(bootSignal?.reason); } catch {} };
    if (cfgAbort && bootSignal) {
      if (bootSignal.aborted) onBootAbort();
      else bootSignal.addEventListener?.('abort', onBootAbort, { once: true });
    }
    try {
      const loadedCfgs = await Promise.all(config.cfgs.map(name =>
        withTimeout(async signal => {
          const init = { redirect: 'error', mode: 'same-origin',
            credentials: 'omit', cache: 'no-store', headers: { 'X-SWG-Boot': config.bootId } };
          if (signal) init.signal = signal;
          const r = await fetch(BASE + 'cfg/' + name, init);
          if (r.status !== 200) {
            await cancelBody(r);
            throw Error('Cannot read ' + name + ' (' + r.status + '). Reload the page; if it happens again, restart the web client.');
          }
          if (hasUnexpectedMime(r, 'text/plain')) {
            await cancelBody(r);
            throw Error('Cannot read ' + name + ' (invalid type). Reload the page; if it happens again, restart the web client.');
          }
          return readProfileBytes(r, MAX_CFG, 'Cannot read ' + name + ' (invalid size).', signal);
        }, FETCH_TIMEOUT_MS, cfgAbort?.signal ?? bootSignal).catch(err => {
          try { cfgAbort?.abort(err); } catch {}
          throw err;
        })
      ));
      assertCurrent();
      for (let i = 0; i < config.cfgs.length; i++) {
        const name = config.cfgs[i];
        inputs[name] = loadedCfgs[i];
        FS.writeFile('/swg/' + name, loadedCfgs[i]);
      }
    } finally {
      bootSignal?.removeEventListener?.('abort', onBootAbort);
    }
  });
  const hasUserFs = Boolean(!sharedGpu && Module.SWGUSERFS && typeof Module.SWGUSERFS.attach === 'function' && config.profileNamespace);
  const screenshotsPromise = hasUserFs
    ? import(BASE + 'native-screenshots.mjs').catch(error => {
        if (isCurrent()) console.warn('native client: screenshot exporter unavailable:', safeErrorText(error));
        return null;
      })
    : Promise.resolve(null);
  const stockPromise = (hasUserFs && config.edition === 'historical') ? loadStockModule() : null;
  stockPromise?.catch(() => {});
  const hapticsPromise = import(
    import.meta.url.endsWith('/native-boot.mjs') ? BASE + 'native-haptics.mjs' : './haptics.mjs'
  ).then(mod => ({ ok: true, mod }), error => ({ ok: false, error }));
  await confirmSelection();
  let screenshots = null;
  if (hasUserFs) {
    const mod = await screenshotsPromise;
    assertCurrent();
    if (mod?.createScreenshotExporter) screenshots = mod.createScreenshotExporter({ revokeDelayMs: 60_000 });
  }
  startup?.phase(sharedGpu ? 'Preparing temporary settings…' : 'Restoring your profile…');
  // SWGUSERFS stages inputs before enabling write tracking. Keep the
  // short-lived sign-in out of the ordinary config/report collection.
  const signIn = sharedGpu ? null : await takeStartPageSignIn(bootSignal);
  assertCurrent();
  const stagedInputs = hasUserFs && signIn ? { ...inputs, [ACCOUNT_CFG]: new TextEncoder().encode(signIn) } : inputs;
  userProfile = await telemetry.measure('profileMs', () => attachUserProfile(Module, config, stagedInputs, { screenshots, stockPromise, signal: bootSignal }));
  let onPagehide;
  const detachProfile = () => {
    if (activeProfile === userProfile) activeProfile = undefined;
    const detach = profileDetach.get(userProfile);
    if (!detach) return;
    profileDetach.delete(userProfile);
    try { detach(); } catch (error) { console.warn('native client: profile detach failed:', safeErrorText(error)); }
  };
  if (!isCurrent()) {
    detachProfile();
    throw SUPERSEDED;
  }
  activeProfile = userProfile;
  try {
    if (!sharedGpu && await openFilesPanel(doc, Module, config, bootSignal)) {
      assertCurrent();
      input.focus({ preventScroll: true });
    }
    assertCurrent();
    const size = installedDisplay(['options.cfg', 'user.cfg'].map(n => inputs[n])), k = size.uiScale || 1;
    if (!sharedGpu && size.width && size.height) carryLayouts(FS, size, [Math.round(size.width / k), Math.round(size.height / k)]);
    if (!hasUserFs && signIn) FS.writeFile('/swg/' + ACCOUNT_CFG, signIn);
    if (hasSelectedServer(config)) {
      const want = inputs[LOGIN_CFG];
      let staged;
      try { staged = FS.readFile('/swg/' + LOGIN_CFG); } catch { staged = null; }
      if (!(want instanceof Uint8Array) || !want.length || !(staged instanceof Uint8Array) ||
          staged.length !== want.length || want.some((b, i) => b !== staged[i]))
        throw Error('Cannot confirm the selected server login settings. Reload the page.');
    }
    telemetry.setProfileMode(userProfile?.mode);
    const hapticsLoaded = await hapticsPromise;
    assertCurrent();
    if (hapticsLoaded.ok && typeof hapticsLoaded.mod?.createHapticsController === 'function') {
      try {
        const controller = hapticsLoaded.mod.createHapticsController();
        controller.bindModuleHaptics(Module);
        haptics = controller;
      } catch (error) {
        console.warn('native client: haptics unavailable:', safeErrorText(error));
      }
    } else {
      console.warn('native client: haptics unavailable:', hapticsLoaded.ok ? 'missing export' : safeErrorText(hapticsLoaded.error));
    }
    if (adapter) {
      await telemetry.measure('archiveBindMs', () => bindArchives(Module, catalog, info => {
        telemetry.setMemory64(memory64 || info.memory64);
        telemetry.setArchiveCount(info.archiveCount);
      }));
      const mode = new URLSearchParams(globalThis.location?.search ?? '').get('opfs');
      if (!sharedGpu && (mode === '1' || mode === 'import' || mode === 'fit') && globalThis.navigator?.storage?.getDirectory &&
          typeof Module._swg_archive_opfs_pin === 'function' && typeof Module._swg_archive_opfs_enable === 'function' &&
          catalog.files.some(row => row.sha256)) {
        assertCurrent();
        try {
          const { attachArchiveCache } = await import(
            import.meta.url.endsWith('/native-boot.mjs') ? BASE + 'native-opfs-import.mjs' : './opfs-import.mjs'
          );
          assertCurrent();
          await attachArchiveCache(Module, catalog.files, {
            mode, signal: bootSignal, beforeEnable: confirmSelection,
            consent: bytes => globalThis.confirm?.(
              `Cache up to ${(bytes / 1073741824).toFixed(2)} GiB of game archives in this browser? ` +
              (mode === 'fit' ? 'Files that do not fit will load from the installation. ' : '') +
              'Cancel to play from the installed files.'
            ),
            onSelection: ({ selected, eligible }) => {
              if (mode === 'fit' && selected < eligible)
                notice += ` Cached ${selected} of ${eligible} archives. Others will load from installed files.`;
            },
            progress: ({ phase, number, total, at, size }) => say(
              `${phase === 'copy' ? 'Copying' : 'Checking'} archive ${number} of ${total} · ${Math.floor(at * 100 / size)}%`
            ),
          });
        } catch (error) {
          assertCurrent();
          console.warn('native client: browser archive cache unavailable:', safeErrorText(error));
          notice += ' Browser archive cache unavailable. Using installed files.';
        }
      }
    }
    // For a managed launch, check again just before staging its settings below.
    if (!mods && !requirements) await confirmSelection();
    if (!crashed && !runtimeEnded) {
      onPagehide = () => { perf?.stop(); unwatchCrash(); unwatchFullscreen(); detachFrame(); stopHaptics(); save(); };
      if (activePagehide) globalThis.removeEventListener?.('pagehide', activePagehide);
      activePagehide = onPagehide;
      globalThis.addEventListener?.('pagehide', onPagehide);
    }
    if (!adapter) {
      notice = ' This build has no game archive adapter.';
      setBootTitle('SWG native client — game archives unavailable');
      console.warn('native client:' + notice + ' TRE archives are not bound.');
    }
    FS.chdir('/swg');
    const runningText = (config.edition === 'source'
      ? 'Running.' + (config.historicalNotUsed ? ' Historical Preservation applies to the browser view only: this client needs your server archives, so it uses them.' : '')
      : 'Running (' + config.edition + ').') + (gameFiles.start ? ' ' + gameFiles.start : '');
    const showRunning = () => {
      if (!crashed && !runtimeEnded) say(runningText, 'running');
      if (config.selectedServer) watchBlockedServer(() => isCurrent() && !crashed && !runtimeEnded, text => say(text, 'error'));
    };
    // Reserve the viewport for the game before it measures the canvas.
    if (requirements) say('Checking the mounted galaxy files…', 'running');
    else showRunning();
    publishTelemetry();
    if (config.present === 'draw') {
      installScreenReader(Module, screenEpoch);
      if (!crashed && !runtimeEnded) {
        frameDetach = fitNativeFrame(input);
        activeFrameDetach = frameDetach;
      }
    }
    const launchArgs = [...config.args];
    if (signIn) launchArgs.push('@' + ACCOUNT_CFG);
    // With -sJSPI callMain returns a promise. Not awaited: under PROXY_TO_PTHREAD the game runs
    // on its own thread, and boot must not wait for main to finish. A rejection is reported
    // like an abort instead of becoming an unhandled rejection.
    perf = await startPerfRecorder(Module, doc, { config, jspi });
    assertCurrent();
    if ((mods || requirements) && !crashed && !runtimeEnded) await confirmSelection(true);
    if (crashed || runtimeEnded) {
      if (onPagehide && activePagehide === onPagehide) {
        globalThis.removeEventListener?.('pagehide', onPagehide);
        activePagehide = undefined;
      }
      perf?.stop();
      unwatchCrash();
      return Module;
    }
    startup?.phase(requirements ? 'Checking the mounted galaxy files…' : 'Preparing the first frame…');
    const stagedMods = mods && stageOutpost(Module, mods);
    if (requirements) stageGalaxyRequirements(Module,requirements);
    if (userProfile.managed) userProfile.running = () => !runtimeEnded;
    const ran = Module.callMain(launchArgs);
    if (startup && !requirements) {
      if (config.present === 'draw' && !crashed && !runtimeEnded) startup.running(() => screenSnapshot(Module));
      else startup.finish();
    }
    if (!requirements && !runtimeEnded) perf?.mark('running');
    if (ran && typeof ran.then === 'function') {
      ran.then(undefined, error => crash(Module, error));
    }
    if (!crashed && !runtimeEnded && isCurrent()) {
      const detachRuntime = watchRuntimeErrors(config, what => crash(Module, what));
      let detachContext;
      try {
        detachContext = watchContextLoss(
          [input, draw],
          event => event?.detail?.wait ? waitForCard(Module) : stopForLostCard(Module, event?.detail?.again || undefined),
          cardIsBack,
        );
      } catch (error) {
        try { detachRuntime(); } catch {}
        throw error;
      }
      const receipt = stagedMods || requirements ? new AbortController() : null;
      let crashDetached = false;
      const detachCrash = () => {
        runtimeEnded = true;
        receipt?.abort();
        art?.stop();
        startup?.finish();
        if (!crashDetached) {
          crashDetached = true;
          try { detachRuntime(); } catch {}
          try { detachContext(); } catch {}
          if (activeCrashDetach === detachCrash) activeCrashDetach = undefined;
        }
        try { unwatchFullscreen(); } catch {}
        try { detachFrame(); } catch {}
      };
      unwatchCrash = detachCrash;
      if (crashed || runtimeEnded || !isCurrent()) unwatchCrash();
      else {
        activeCrashDetach = detachCrash;
        if (receipt) (async () => {
          // Presentation slots can register at main's seal. A personal
          // profile must never be acknowledged on a refused galaxy launch.
          if (requirements) {
            while (!receipt.signal.aborted && isCurrent()) {
              const state = admissionStatus();
              if (state === 2) break;
              if (state !== 1) {
                refusal = admissionError(state);
                throw Error(refusal);
              }
              await new Promise(done => setTimeout(done, 200));
            }
            if (receipt.signal.aborted || !isCurrent()) return;
            showRunning();
            startup?.phase('Preparing the first frame…');
            startup?.running(() => screenSnapshot(Module));
            perf?.mark('running');
          }
          if (stagedMods) await acknowledgeOutpost(Module, config, stagedMods, receipt.signal,
            stagedMods.typography && layoutNotice(doc, receipt.signal,
              () => !doc.hidden && (!sharedGpu || sharedGpu.active)),
            error => { if (isCurrent()) say(safeText(error), 'error'); });
        })().catch(error => {
          if (!receipt.signal.aborted && isCurrent()) say(safeText(error), 'error');
        });
      }
    }
    return Module;
  } catch (error) {
    if (onPagehide && activePagehide === onPagehide) {
      globalThis.removeEventListener?.('pagehide', onPagehide);
      activePagehide = undefined;
    }
    perf?.stop();
    unwatchCrash();
    unwatchFullscreen();
    detachFrame();
    if (isCurrent()) installScreenReader(null, screenEpoch);
    stopHaptics();
    // A synchronous callMain failure can follow an onAbort save. Its
    // failed or pending writes must remain reachable by the exit controls.
    if (!dirtySettings(userProfile)) detachProfile();
    else if (userProfile.saving) userProfile.saving.then(() => {
      if (!dirtySettings(userProfile)) detachProfile();
    });
    endThreads(Module);
    throw error;
  }
  } catch (err) {
    sharedGpu?.dispose();
    unwatchCrash();
    unwatchFullscreen();
    if (crashedModule) endThreads(crashedModule);
    if (err === SUPERSEDED || (!isCurrent() && bootSignal?.aborted)) return null;
    throw err;
  } finally {
    if (leaveSharedPage) globalThis.removeEventListener?.('pagehide', leaveSharedPage);
    if (activeBootAbort === bootAbort) activeBootAbort = undefined;
    publishTelemetry();
  }
}

if (globalThis.document?.getElementById('status')) {
  boot().catch(error => {
    const status = document.getElementById('status');
    if (status) {
      setNativeStatus(status, safeErrorText(error), 'error');
      clientEnded = true;
      const epoch = screenReaderEpoch;
      offerWayOn(document, status, true,
        saveBeforeLeaving(document, status, () => activeProfile, () => screenReaderEpoch === epoch));
    }
  });
}
