// library_swg_userfs.js (worker): the writable game folder of the browser client.
//
// Native SwgClient runs with the game folder as its current directory and writes into it with
// CreateFile/fopen (Os::writeFile, Iff::write, StdioFile, ChatLogManager, ScreenShotHelper, ...):
// local_machine_options.iff, profiles/<login>/<galaxy>/..., screenshots/, logs. It reads those files
// back through TreeFile -> OsFile (CreateFile again), and they are still there after a restart.
//
// SWGUSERFS is an Emscripten (legacy JS) file system type for that folder, mounted at the client's
// current directory (/swg). It is MEMFS plus three native file-system properties:
//  1. Durable: every create, write+close, truncate, unlink, rmdir and rename is written through to
//     IndexedDB (one database per game folder: 'swg-userfs:<namespace>'), and attach() restores it
//     before the client starts, so writes round-trip across a page reload as they do across restarts.
//     Inputs the page stages (the loose cfgs) are not persisted unless the client itself rewrites them.
//  2. Case-insensitive, case-preserving names, as NTFS: "Profiles/X" and "profiles/x" are one entry.
//  3. Visible to OsFile: every change of the set of names bumps a generation counter in wasm memory
//     (swg_userfs_generation, sharedFile OsFile.cpp). OsFile rescans the folder only when it changed,
//     so TreeFile's SearchAbsolute sees client-written files without a proxied stat per lookup.
// The JS file system lives on the browser main thread (syscalls from the PROXY_TO_PTHREAD worker are
// proxied there synchronously), so all of this runs on one thread; no locking is needed here.
//
// Page use (main thread, after the module resolves, before callMain):
//   const ufs = Module.SWGUSERFS;
//   await ufs.attach({ mountpoint: '/swg', namespace: 'swg-v1-source-<hex>',
//                      ignoreRootConfigs: true, inputs: { 'client.cfg': bytes, ... } });   // or [[name, bytes], ...] or a Map
//   ufs.onFileWritten = path => { /* e.g. offer screenshots/ files: ufs.download(path) */ };
//   pagehide: FS.syncfs(false, ...) also flushes this mount (or await ufs.flush()).
// Link: --js-library <this file> -sDEFAULT_LIBRARY_FUNCS_TO_INCLUDE='$SWGUSERFS'
// The page must not FS.mkdir/FS.writeFile into the mountpoint before attach (a mount hides them).

addToLibrary({
  $SWGUSERFS__deps: ['$FS', '$MEMFS', '$PATH', '$stringToUTF8', '$lengthBytesUTF8', 'swg_userfs_generation'],
  $SWGUSERFS__postset: "Module['SWGUSERFS'] = SWGUSERFS;",
  $SWGUSERFS: {
    STORE: 'files',
    MEMORY_ONLY_CFG: 'start_page_sign_in.cfg',
    mounts: [],
    onFileWritten: null,

    // ---- file system type interface ----------------------------------------------------------
    mount(mount) {
      var root = MEMFS.mount(mount);
      var state = mount.swg = {
        mountpoint: mount.mountpoint, namespace: mount.opts?.namespace || '', tracking: false,
        db: null, ops: [], timer: 0, flushing: null, waiters: [], keys: new Set(), inputs: new Map(), failures: 0,
        chunks: new Map(),   // lowercase path -> chunk rows persisted for a large file (FILES-14)
        stats: { puts: 0, deletes: 0, flushes: 0, skipped: 0, failed: 0, bytes: 0 },
      };
      var memDir = root.node_ops;
      var dirOps = { ...memDir };
      var wrapFile = node => {
        var memStream = node.stream_ops, memNode = node.node_ops;
        node.stream_ops = { ...memStream };
        // FILES-10: native data is in the OS cache once WriteFile returns, so it survives the process. Every write
        // is now persisted with its turn's batch ('sync': no onFileWritten), not only at close; close still queues
        // 'write' (onFileWritten fires for complete files only). FILES-14: the lowest offset written since the
        // last persisted batch (swgDirtyFrom) lets a large file rewrite only its chunks from there on.
        node.stream_ops.write = (stream, buffer, offset, length, position, canOwn) => {
          var n = stream.node;
          n.swgDirty = true;
          var at = typeof position === 'number' && position >= 0 ? position : 0;
          at = Math.min(at, n.usedBytes ?? 0);   // R2-FILES-03: a write past the end also fills the gap before it
          if (state.tracking) n.swgDirtyFrom = Math.min(n.swgDirtyFrom ?? Infinity, at);   // restore/staging: already stored
          var wrote = memStream.write(stream, buffer, offset, length, position, canOwn);
          if (!n.swgPending && state.tracking) { n.swgPending = true; SWGUSERFS.queue(state, 'sync', n); }
          return wrote;
        };
        node.stream_ops.close = stream => {
          var n = stream.node;
          if (n.swgDirty) { n.swgDirty = false; SWGUSERFS.queue(state, 'write', n); }
          if (memStream.close) return memStream.close(stream);
        };
        node.node_ops = { ...memNode };
        node.node_ops.setattr = (n, attr) => {
          var before = n.usedBytes ?? 0;
          memNode.setattr(n, attr);
          // A truncate changes bytes from the shorter of the two sizes on (growing fills zeros).
          if (attr.size !== undefined) { n.swgDirtyFrom = Math.min(n.swgDirtyFrom ?? Infinity, before, attr.size); SWGUSERFS.queue(state, 'write', n); }
        };
      };
      // NTFS: names compare case-insensitively. FS.lookupNode tries the exact name in its hash first
      // and calls this only on a miss.
      dirOps.lookup = (parent, name) => {
        var lower = name.toLowerCase();
        for (var key in parent.contents) if (Object.prototype.hasOwnProperty.call(parent.contents, key) && key.toLowerCase() === lower) return parent.contents[key];
        return memDir.lookup(parent, name);
      };
      dirOps.mknod = (parent, name, mode, dev) => {
        var node = memDir.mknod(parent, name, mode, dev);
        if (FS.isDir(node.mode)) node.node_ops = dirOps;
        else if (FS.isFile(node.mode)) wrapFile(node);
        SWGUSERFS.queue(state, 'put', node);
        SWGUSERFS.bump(state, FS.isFile(node.mode) ? 'add' : 'none', SWGUSERFS.relative(state, FS.getPath(parent), name));
        return node;
      };
      // FS found the node case-insensitively; MEMFS removes parent.contents[name], so pass the stored name.
      var stored = (parent, name) => {
        if (Object.prototype.hasOwnProperty.call(parent.contents, name)) return name;
        var lower = name.toLowerCase();
        for (var key in parent.contents) if (Object.prototype.hasOwnProperty.call(parent.contents, key) && key.toLowerCase() === lower) return key;
        return name;
      };
      dirOps.unlink = (parent, name) => {
        name = stored(parent, name);
        var path = SWGUSERFS.relative(state, FS.getPath(parent), name);
        memDir.unlink(parent, name);
        SWGUSERFS.queue(state, 'del', path);
        SWGUSERFS.bump(state, 'del', path);
      };
      dirOps.rmdir = (parent, name) => {
        name = stored(parent, name);
        var path = SWGUSERFS.relative(state, FS.getPath(parent), name);
        memDir.rmdir(parent, name);
        SWGUSERFS.queue(state, 'del', path);
        SWGUSERFS.bump(state, 'none', path);   // MEMFS rmdir needs an empty directory: no file leaves the index
      };
      dirOps.rename = (oldNode, newDir, newName) => {
        var oldPath = SWGUSERFS.relative(state, FS.getPath(oldNode.parent), oldNode.name);
        // MoveFileEx onto a name that differs only in case replaces that entry.
        var lower = newName.toLowerCase();
        for (var key in newDir.contents) {
          if (!Object.prototype.hasOwnProperty.call(newDir.contents, key)) continue;
          var other = newDir.contents[key];
          if (key !== newName && key.toLowerCase() === lower && other !== oldNode) {
            if (FS.isDir(other.mode)) for (var _ in other.contents) if (Object.prototype.hasOwnProperty.call(other.contents, _)) throw new FS.ErrnoError({{{ cDefs.ENOTEMPTY }}});
            FS.hashRemoveNode(other);
            delete newDir.contents[key];
            SWGUSERFS.queue(state, 'del', SWGUSERFS.relative(state, FS.getPath(newDir), key));
            SWGUSERFS.bump(state, FS.isFile(other.mode) ? 'del' : 'full', SWGUSERFS.relative(state, FS.getPath(newDir), key));
          }
        }
        var isFile = FS.isFile(oldNode.mode);
        memDir.rename(oldNode, newDir, newName);
        SWGUSERFS.queue(state, 'del', oldPath);
        SWGUSERFS.queue(state, 'tree', oldNode);
        // A file moves as one delete and one add; a directory moves its whole subtree: full rescan.
        if (isFile) {
          SWGUSERFS.bump(state, 'del', oldPath);
          SWGUSERFS.bump(state, 'add', SWGUSERFS.relative(state, FS.getPath(newDir), newName));
        } else SWGUSERFS.bump(state, 'full');
      };
      dirOps.symlink = () => { throw new FS.ErrnoError({{{ cDefs.EPERM }}}); };
      root.node_ops = dirOps;
      SWGUSERFS.mounts.push(state);
      return root;
    },

    syncfs(mount, populate, callback) {
      if (populate || !mount.swg) return callback(null);
      SWGUSERFS.flushState(mount.swg).then(() => callback(null), e => callback(e));
    },

    // ---- page API --------------------------------------------------------------------------------
    // Mounts the folder, stages the page's input files (not persisted), restores the persisted
    // writes over them, then starts tracking. Resolves to { restored, persistent }.
    async attach({ mountpoint = '/swg', namespace, inputs = [], ignoredRootNames = [], ignoreRootConfigs = false, mapRestoredFile } = {}) {
      if (typeof ignoreRootConfigs !== 'boolean') throw Error('SWGUSERFS: invalid root configuration policy');
      if (mapRestoredFile !== undefined && typeof mapRestoredFile !== 'function')
        throw Error('SWGUSERFS: invalid restore mapper');
      // Reserved startup names can come from the current launch only. Skip
      // restoration without invalidating saves or changing later native writes.
      if (!Array.isArray(ignoredRootNames) || !ignoredRootNames.every(name =>
          typeof name === 'string' && /^[a-z0-9_-]+\.cfg$/i.test(name)))
        throw Error('SWGUSERFS: invalid reserved config name');
      const ignored = new Set(ignoredRootNames.map(name => name.toLowerCase()));
      ignored.add(SWGUSERFS.MEMORY_ONLY_CFG); // includes broadcasts from older tabs
      if (typeof namespace !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(namespace))
        throw Error('SWGUSERFS: a game-folder namespace is required');
      FS.mkdirTree(mountpoint);
      FS.mount(SWGUSERFS, { namespace }, mountpoint);
      var state = SWGUSERFS.mounts[SWGUSERFS.mounts.length - 1];
      // inputs: [[name, bytes], ...], a Map, or a plain { name: bytes } object (the gateway's boot.mjs form).
      if (!Array.isArray(inputs) && !(inputs instanceof Map)) inputs = Object.entries(inputs || {});
      for (var [name, bytes] of inputs) {
        var rel = SWGUSERFS.clean(name);
        if (!rel) throw Error('SWGUSERFS: input outside the game folder: ' + name);
        var path = PATH.join2(mountpoint, rel);
        FS.mkdirTree(PATH.dirname(path));
        FS.writeFile(path, bytes);
        if (rel.toLowerCase() === SWGUSERFS.MEMORY_ONLY_CFG) {
          FS.lookupPath(path).node.swgLaunchOnly = true;
        } else state.inputs.set(rel.toLowerCase(), SWGUSERFS.digest(bytes));
      }
      var restored = 0, persistent = false, stale = [];
      state.ignored = ignored; state.ignoreRootConfigs = ignoreRootConfigs; state.mapFile = mapRestoredFile;
      if (typeof indexedDB !== 'undefined') {
        SWGUSERFS.share(state);   // before reading: what another tab stores from here on is told to this one
        SWGUSERFS.useDb(state, await SWGUSERFS.openDb(namespace));
        var rows = await SWGUSERFS.readAll(state.db);
        rows.sort((a, b) => {
          var ap = typeof a?.path === 'string' ? a.path : '';
          var bp = typeof b?.path === 'string' ? b.path : '';
          return ap.split('/').length - bp.split('/').length || (ap < bp ? -1 : ap > bp ? 1 : 0);
        });
        // FILES-14: a large file is one row { kind: 'file', size, chunks: n } plus n rows { kind: 'chunk', path,
        // index, bytes } keyed '<lowercase path>\0<index>'. Reassemble; a file missing a chunk is dropped whole.
        var chunkRows = new Map(), used = new Set();
        for (var row of rows) if (row?.kind === 'chunk' && typeof row.path === 'string' && Number.isInteger(row.index) && row.index >= 0 && SWGUSERFS.bytes(row.bytes)) {
          var ck = row.path.toLowerCase();
          if (!chunkRows.has(ck)) chunkRows.set(ck, []);
          chunkRows.get(ck)[row.index] = SWGUSERFS.bytes(row.bytes);
        }
        for (var row of rows) {
          if (row?.kind === 'chunk') continue;
          // Delete the exact launch-only row. Its chunk keys become
          // orphans below. Leave ordinary reserved root configs intact.
          if (typeof row?.path === 'string' && row.path.toLowerCase() === SWGUSERFS.MEMORY_ONLY_CFG) {
            stale.push(row.path);
            continue;
          }
          if (row?.kind === 'file' && Number.isInteger(row.chunks) && row.chunks > 0 && !row.contents) {
            var parts = chunkRows.get(String(row.path).toLowerCase()) || [], total = 0, whole = null;
            for (var i = 0; i < row.chunks && parts[i]; i++) total += parts[i].length;
            if (i === row.chunks && total === row.size) {
              whole = new Uint8Array(total);
              for (var i = 0, at = 0; i < row.chunks; at += parts[i].length, i++) whole.set(parts[i], at);
            }
            row = { ...row, contents: whole };
          } else if (row?.kind === 'file') row = { ...row, contents: SWGUSERFS.bytes(row.contents) };
          // Rows only ever name paths inside the folder; anything else is not ours to restore.
          var rel = SWGUSERFS.clean(row?.path);
          if (!rel || rel !== row.path || (row.kind !== 'dir' && !(row.contents instanceof Uint8Array))) { stale.push(row?.path); continue; }
          // Keep reserved files and all of their chunks on disk. Only the current launch can supply them.
          if (SWGUSERFS.reserved(state, rel)) {
            if (row.kind === 'file' && row.chunks) used.add(rel.toLowerCase());
            continue;
          }
          // A staged file changed on disk since the last client write. Prefer the newer input.
          var input = state.inputs.get(rel.toLowerCase());
          if (input !== undefined && row.base !== input) { stale.push(row.path); state.stats.skipped++; continue; }
          if (row.kind === 'file' && row.chunks) { used.add(rel.toLowerCase()); state.chunks.set(rel.toLowerCase(), row.chunks); }
          var full = PATH.join2(mountpoint, row.path);
          if (row.kind === 'dir') FS.mkdirTree(full);
          else {
            FS.mkdirTree(PATH.dirname(full));
            // Map a private copy for this mount only, before write tracking starts.
            // Later saves still use the digest of the staged input as their base.
            const contents = mapRestoredFile ? mapRestoredFile(rel, new Uint8Array(row.contents)) : row.contents;
            if (!(contents instanceof Uint8Array)) throw Error('SWGUSERFS: invalid mapped file');
            FS.writeFile(full, contents);
            FS.lookupPath(full).node.swgRow = contents.length === row.contents.length ? rel.toLowerCase() : undefined;
            restored++;
          }
          if (row.mtime) FS.utime(full, row.mtime, row.mtime);
          state.keys.add(row.path.toLowerCase());
          for (var i = 0; i < (row.chunks || 0); i++) state.keys.add(row.path.toLowerCase() + '\0' + i);
        }
        // Only orphaned or excess chunks are stale. Reserved rows remain untouched.
        for (var [ck, parts] of chunkRows) parts.forEach((_, i) => {
          if (!used.has(ck) || i >= state.chunks.get(ck)) stale.push(ck + '\0' + i);
        });
        if (stale.length) await SWGUSERFS.dropRows(state.db, stale.filter(p => typeof p === 'string').map(p => p.toLowerCase()));
        // R2-FILES-07: ask, but do not wait: Firefox shows a question and answers only when the player does.
        SWGUSERFS.askPersist(state, true).catch(() => {});
        var late, has = null;
        try { has = globalThis.navigator?.storage?.persisted?.(); } catch (_) {}
        persistent = (await Promise.race([Promise.resolve(has).catch(() => false), new Promise(ok => { late = setTimeout(ok, 250); })])) === true || !!state.persistent;
        clearTimeout(late);
        if (persistent) state.persistent = true;
      }
      state.tracking = true;
      SWGUSERFS.bump(state, 'full');
      if (state.db) SWGUSERFS.takeIn(state);
      return { restored, persistent, rows: state.keys.size, skipped: stale.length };
    },

    // Waits until every change so far is in IndexedDB.
    flush() { return Promise.all(SWGUSERFS.mounts.map(SWGUSERFS.flushState)); },

    // Files of the folder: [{ path, size, mtime }], optionally below a prefix ('screenshots/').
    list(prefix = '', state = SWGUSERFS.mounts[0]) {
      var out = [], lower = prefix.toLowerCase();
      var walk = (dir, rel) => {
        for (var name of FS.readdir(dir)) {
          if (name === '.' || name === '..') continue;
          var full = dir + '/' + name, path = rel ? rel + '/' + name : name, st = FS.stat(full);
          if (FS.isDir(st.mode)) walk(full, path);
          else if (FS.isFile(st.mode) && path.toLowerCase().startsWith(lower) &&
                   path.toLowerCase() !== SWGUSERFS.MEMORY_ONLY_CFG && !FS.lookupPath(full).node.swgLaunchOnly)
            out.push({ path, size: st.size, mtime: +st.mtime });
        }
      };
      if (state) walk(state.mountpoint, '');
      return out;
    },

    readFile(path, state = SWGUSERFS.mounts[0]) {
      if (!state) throw Error('SWGUSERFS: not mounted');
      var rel = SWGUSERFS.clean(path);
      if (!rel) throw Error('SWGUSERFS: path outside the game folder: ' + path);
      const full = PATH.join2(state.mountpoint, rel);
      if (rel.toLowerCase() === SWGUSERFS.MEMORY_ONLY_CFG || FS.lookupPath(full).node.swgLaunchOnly)
        throw Error('SWGUSERFS: launch file is unavailable');
      return FS.readFile(full);
    },

    // Hands a written file to the user (native: it is in the game folder), e.g. a screenshot.
    download(path, state = SWGUSERFS.mounts[0]) {
      if (!state) throw Error('SWGUSERFS: not mounted');
      var rel = SWGUSERFS.clean(path);
      if (!rel) throw Error('SWGUSERFS: path outside the game folder: ' + path);
      var blob = new Blob([SWGUSERFS.readFile(rel, state)], { type: 'application/octet-stream' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = PATH.basename(rel);
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    },

    // Deletes a game folder's persisted writes (a fresh install, e.g. for parity runs). Not while mounted.
    erase(namespace) {
      return new Promise((ok, bad) => {
        var req = indexedDB.deleteDatabase('swg-userfs:' + namespace);
        req.onsuccess = () => ok(); req.onerror = () => bad(req.error); req.onblocked = () => bad(Error('database in use'));
      });
    },

    // ---- internals -------------------------------------------------------------------------------
    // Publishes one change of the set of names to OsFile (FILES-17): the journal entry for the next generation
    // (OsFile.cpp userfs::Change {int seq; int op; char path[512]}, kJournal entries), then the generation itself.
    // op: 'add' / 'del' (a regular file, path relative to the mount), 'none' (a directory), anything else or no
    // state = full rescan. Paths are only usable when the mount is OsFile's current directory.
    JOURNAL: 256, JOURNAL_PATH: 512,
    bump(state, op, path) {
      // A fresh view each time: the shared memory may have grown since the last bump.
      var g = Number(_swg_userfs_generation()) / 4;
      var hasMem = typeof wasmMemory !== 'undefined';
      var i32 = hasMem ? new Int32Array(wasmMemory.buffer) : HEAP32;
      var next = (Atomics.load(i32, g) + 1) | 0;
      // An OsFile without the journal export (older sharedFile) just sees the generation and rescans.
      var journal = wasmExports['swg_userfs_journal'];
      if (typeof journal !== 'function') { Atomics.store(i32, g, next); return; }
      var code = op === 'add' ? 1 : op === 'del' ? 2 : op === 'none' ? 0 : 3;
      if (code === 1 || code === 2) {
        if (!state || FS.cwd() !== state.mountpoint || typeof path !== 'string' || !path ||
            lengthBytesUTF8(path) >= SWGUSERFS.JOURNAL_PATH) code = 3;
      }
      var size = 8 + SWGUSERFS.JOURNAL_PATH;
      var entry = Number(journal()) + (((next % SWGUSERFS.JOURNAL) + SWGUSERFS.JOURNAL) % SWGUSERFS.JOURNAL) * size;
      i32 = hasMem ? new Int32Array(wasmMemory.buffer) : HEAP32;
      Atomics.store(i32, entry / 4, -1);   // torn while rewritten
      i32[entry / 4 + 1] = code;
      if (code === 1 || code === 2) {
        if (hasMem) {
          var u8 = new Uint8Array(wasmMemory.buffer, entry + 8, SWGUSERFS.JOURNAL_PATH);
          var out = 0, end = SWGUSERFS.JOURNAL_PATH - 1;
          for (var i = 0; i < path.length && out < end; i++) {
            var c = path.charCodeAt(i);
            if (c < 0x80) {
              u8[out++] = c;
            } else if (c < 0x800) {
              if (out + 2 > end) break;
              u8[out++] = 0xc0 | (c >> 6);
              u8[out++] = 0x80 | (c & 0x3f);
            } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < path.length) {
              var c2 = path.charCodeAt(i + 1);
              if (c2 >= 0xdc00 && c2 <= 0xdfff) {
                if (out + 4 > end) break;
                var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
                u8[out++] = 0xf0 | (cp >> 18);
                u8[out++] = 0x80 | ((cp >> 12) & 0x3f);
                u8[out++] = 0x80 | ((cp >> 6) & 0x3f);
                u8[out++] = 0x80 | (cp & 0x3f);
                i++;
              } else {
                if (out + 3 > end) break;
                u8[out++] = 0xe0 | (0xfffd >> 12);
                u8[out++] = 0x80 | ((0xfffd >> 6) & 0x3f);
                u8[out++] = 0x80 | (0xfffd & 0x3f);
              }
            } else {
              if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
              if (out + 3 > end) break;
              u8[out++] = 0xe0 | (c >> 12);
              u8[out++] = 0x80 | ((c >> 6) & 0x3f);
              u8[out++] = 0x80 | (c & 0x3f);
            }
          }
          u8[out] = 0;
        } else {
          stringToUTF8(path, entry + 8, SWGUSERFS.JOURNAL_PATH);
        }
      }
      Atomics.store(i32, entry / 4, next);
      Atomics.store(i32, g, next);
    },

    // Apply the same launch rules to IndexedDB and changes arriving from another tab.
    reserved(state, path) {
      var root = path.split('/', 1)[0].toLowerCase();
      return state.ignored?.has(root) || (state.ignoreRootConfigs && /\.(cfg|inc)$/.test(root));
    },

    // A relative folder path in canonical '/' form, or '' if it is empty, absolute or leaves the folder.
    // Separators follow the native client's Windows rules (OsFile.cpp userfs key, Win32Kernel path translation):
    // '\\' and '/' both separate, so '.\\user.cfg' is 'user.cfg' and '..\\x' leaves the folder. A stored row whose
    // name is not already canonical (rel !== row.path in attach) is not one this layer wrote, and is dropped
    // (SYS sweep, F5-444: such a row would otherwise dodge ignoredRootNames and still be read as user.cfg).
    clean(path) {
      if (typeof path !== 'string' || !path || path[0] === '/' || path[0] === '\\' || /^[A-Za-z]:/.test(path) || path.includes('\0')) return '';
      var parts = path.split(/[\\/]/).filter(p => p && p !== '.');
      if (!parts.length || parts.includes('..')) return '';
      return parts.join('/');
    },

    // FNV-1a 64 of an input's bytes: identifies the folder copy a client write replaced.
    digest(bytes) {
      var h = 0xcbf29ce484222325n, p = 0x100000001b3n, m = 0xffffffffffffffffn;
      for (var i = 0; i < bytes.length; i++) h = ((h ^ BigInt(bytes[i])) * p) & m;
      return h.toString(16) + ':' + bytes.length;
    },

    dropRows(db, keys) {
      return new Promise((ok, bad) => {
        var tx = db.transaction(SWGUSERFS.STORE, 'readwrite'), store = tx.objectStore(SWGUSERFS.STORE);
        for (var k of keys) store.delete(k);
        tx.oncomplete = () => ok(); tx.onerror = tx.onabort = () => bad(tx.error);
      });
    },

    relative(state, dirPath, name) {
      var full = PATH.join2(dirPath, name);
      return full.slice(state.mountpoint.length + 1);
    },

    queue(state, op, what) {
      if (!state.tracking) return;
      state.ops.push([op, what]);
      // One transaction per main-loop turn, like IDBFS autoPersist: a burst of writes is one flush.
      if (!state.flushing) SWGUSERFS.schedule(state);
    },

    // A timer-started flush has no caller to report to; its failure is already logged by flushState.
    // delay: 0 for a new turn's batch; the retry backoff after a failed batch (a pending retry timer is kept).
    schedule(state, delay) {
      if (!state.db || state.timer || !state.ops.length) return;
      state.due = performance.now() + (delay || 0);
      state.timer = setTimeout(() => { state.timer = 0; SWGUSERFS.flushState(state).catch(() => {}); }, delay || 0);
      // HIDDEN-05: in a hidden page that timer may come a minute late; the game thread's tick (library_swg_frame.js) does it then.
      if (!SWGUSERFS.ticks) {
        SWGUSERFS.ticks = true;
        (Module['swgPageTick'] = Module['swgPageTick'] || []).push(() => {
          for (var s of SWGUSERFS.mounts) if (s.timer && !s.flushing && performance.now() >= s.due) SWGUSERFS.flushState(s).catch(() => {});
        });
      }
    },

    // FILES-13: native files persist on disk; IndexedDB without persist() is best-effort storage the browser may evict.
    // Browsers grant persist() on engagement (time on site, interaction), which a game session builds up, so a
    // refusal at attach is not final: ask again after a successful save, at most every PERSIST_MS, until granted.
    // state.persistent and the onPersistChange(granted) hook tell the page.
    PERSIST_MS: 60000,
    async askPersist(state, now) {
      if (state.persistent) return true;
      if (state.persistAsking) return false;   // the question is still open
      var t = Date.now();
      if (!now && t - (state.persistAsked || 0) < SWGUSERFS.PERSIST_MS) return false;
      state.persistAsked = t;
      var granted = false;
      state.persistAsking = true;
      try {
        var nav = globalThis.navigator, box = nav?.storage;
        // Firefox puts the question on the screen again at every call: once per start is enough, then only look.
        granted = (await (now || !/firefox/i.test(nav?.userAgent || '') ? box?.persist?.() : box?.persisted?.())) === true;
      } catch (_) {}
      state.persistAsking = false;
      if (granted && !state.persistent) { state.persistent = true; try { SWGUSERFS.onPersistChange?.(true); } catch (_) {} }
      return granted;
    },

    // FILES-14: files above this size persist as chunk rows of this size.
    // FILES-27: MEMFS keeps a file first written at offset 0 as HEAP8.slice(), an Int8Array. Rows always store a
    // Uint8Array; restore also takes any byte view, so rows saved by 200516 (Int8Array) still come back.
    bytes: v => ArrayBuffer.isView(v) && v.BYTES_PER_ELEMENT === 1 && !(v instanceof DataView)
      ? (v instanceof Uint8Array ? v : new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) : null,
    CHUNK: 16384,

    // FILES-12 retry backoff after the n-th consecutive failed batch: RETRY_MS, doubling, at most 30 s.
    RETRY_MS: 250,
    retryDelay(n) {
      return Math.min(30000, SWGUSERFS.RETRY_MS * 2 ** Math.min(n - 1, 16));
    },

    flushState(state) {
      if (!state.db) { state.ops.length = 0; return Promise.resolve(); }
      if (state.flushing) return state.flushing.then(() => SWGUSERFS.flushState(state));
      if (state.dbGone) return SWGUSERFS.reopen(state).then(() => SWGUSERFS.flushState(state));
      clearTimeout(state.timer); state.timer = 0;
      if (!state.ops.length) return Promise.resolve();
      state.chunks ||= new Map();
      var ops = state.ops.splice(0), written = [], removed = [], dirty = [], chunkCounts = [], done = new Set(), touched = new Set();
      state.flushing = new Promise((ok, bad) => {
        var tx = state.db.transaction(SWGUSERFS.STORE, 'readwrite'), store = tx.objectStore(SWGUSERFS.STORE);
        var del = path => {
          var lower = path.toLowerCase(), below = lower + '/', chunk = lower + '\0';
          for (var key of [...state.keys]) if (key === lower || key.startsWith(below) || key.startsWith(chunk)) { store.delete(key); state.keys.delete(key); removed.push(key); state.stats.deletes++; }
          for (var ck of [...state.chunks.keys()]) if (ck === lower || ck.startsWith(below)) { chunkCounts.push([ck, state.chunks.get(ck)]); state.chunks.delete(ck); }
        };
        var put = (node, notify) => {
          var full = FS.getPath(node);
          var path = full.slice(state.mountpoint.length + 1);
          // Skip nodes that are gone (unlinked or replaced) by the time this turn flushes.
          var current; try { current = FS.lookupPath(full).node; } catch (_) {}
          if (!path || current !== node) return;
          var lower = path.toLowerCase();
          // sync, close, rename and retry all arrive here. A staged
          // launch file stays private even if its MEMFS node moves.
          if (lower === SWGUSERFS.MEMORY_ONLY_CFG || node.swgLaunchOnly) { node.swgPending = false; return; }
          if (notify && FS.isFile(node.mode)) written.push(path);
          if (done.has(node)) return;   // one row per node per batch ('sync' + 'write' of one turn)
          done.add(node);
          var row = { path, kind: FS.isDir(node.mode) ? 'dir' : 'file', mtime: node.mtime };
          var input = state.inputs.get(lower);
          if (input !== undefined) row.base = input;
          if (row.kind === 'file') {
            var data = SWGUSERFS.bytes(MEMFS.getFileDataAsTypedArray(node)), from = node.swgDirtyFrom ?? 0, C = SWGUSERFS.CHUNK;
            node.swgPending = false; dirty.push([node, from, node.swgRow]); node.swgDirtyFrom = Infinity;
            // R2-FILES-03: chunks stored under this name may belong to the file that was here before (a rename over it).
            if (node.swgRow !== lower) from = 0;
            node.swgRow = lower;
            var had = state.chunks.get(lower) || 0;
            if (data.length <= C) {
              row.contents = data.slice(); state.stats.bytes += data.length;
              for (var i = 0; i < had; i++) { var ck = lower + '\0' + i; store.delete(ck); state.keys.delete(ck); removed.push(ck); }
              if (had) { chunkCounts.push([lower, had]); state.chunks.delete(lower); }
            } else {
              // FILES-14: only the chunks from the first changed byte on are rewritten (a chat log append rewrites
              // its last chunk, not the whole log). A file not chunked before writes every chunk.
              var n = Math.ceil(data.length / C), first = had ? Math.min(Math.floor(Math.max(0, from) / C), n - 1) : 0;
              if (state.shared) from = 0;   // another tab may have stored other chunks meanwhile
              if (state.shared) first = 0;
              if (!state.shared && !Number.isFinite(from)) first = Math.min(had ? n - 1 : 0, n - 1);   // no write since: mtime/size only
              first = Math.min(first, had);   // chunks the store does not have yet are always written
              row.size = data.length; row.chunks = n;
              for (var i = first; i < n; i++) {
                var bytes = data.slice(i * C, Math.min(data.length, (i + 1) * C));
                store.put({ path, kind: 'chunk', index: i, bytes }, lower + '\0' + i); state.keys.add(lower + '\0' + i);
                state.stats.bytes += bytes.length;
              }
              for (var i = n; i < had; i++) { store.delete(lower + '\0' + i); state.keys.delete(lower + '\0' + i); }
              chunkCounts.push([lower, had]); state.chunks.set(lower, n);
            }
          }
          store.put(row, lower); state.keys.add(lower); state.stats.puts++; touched.add(lower);
        };
        var tree = node => { put(node); if (FS.isDir(node.mode)) for (var k in node.contents) if (Object.prototype.hasOwnProperty.call(node.contents, k)) tree(node.contents[k]); };
        // R2-FILES-04: puts store what is there now, so every delete goes first. In the order of the calls, 'write new, a -> a.bak,
        // new -> a' in one turn stored the new 'a' and then deleted it.
        for (var [op, what] of ops) if (op === 'del') del(what);
        for (var [op, what] of ops) {
          if (op === 'del') continue;
          else if (op === 'tree') tree(what);
          else put(what, op === 'write');   // onFileWritten: after a write+close or truncate, not a bare create or 'sync'
        }
        tx.oncomplete = () => ok();
        tx.onerror = tx.onabort = () => bad(tx.error || Error('SWGUSERFS: IndexedDB write failed'));
        // Commit now rather than when this task ends, so a flush started from pagehide reaches the disk sooner.
        try { tx.commit?.(); } catch (_) {}
      }).then(() => {
        state.flushing = null; state.stats.flushes++; state.failures = 0; state.reopenNow = true;
        SWGUSERFS.saveTrouble?.(state, false);
        for (var key of removed) if (!key.includes('\0')) touched.add(key);
        if (touched.size) try { state.channel?.postMessage({ from: state.id, paths: [...touched] }); } catch (_) {}
        if (state.incoming?.size) SWGUSERFS.takeIn(state);
        SWGUSERFS.askPersist?.(state)?.catch(() => {});
        for (var path of new Set(written)) try { SWGUSERFS.onFileWritten?.(path); } catch (e) { err('SWGUSERFS.onFileWritten: ' + e); }
        if (state.ops.length) return SWGUSERFS.flushState(state);
      }, e => {
        state.flushing = null;
        // FILES-12: native WriteFile either lands or fails to the caller; here the engine already saw success, so
        // the failed batch (quota, abort) must not be dropped, or those files revert at the next reload. It goes
        // back to the head of the queue, ahead of the ops queued while it ran (queue() starts no timer during a
        // flush), and the keys its deletes removed come back so the replay deletes them again. The retry waits a
        // doubling backoff (retryDelay) so a persistent failure does not spin; an explicit flush() retries at once.
        for (var key of removed) state.keys.add(key);
        // The replay must rewrite what this batch would have: dirty offsets and persisted chunk counts come back.
        for (var [node, from, was] of dirty) { node.swgRow = was; node.swgDirtyFrom = Math.min(node.swgDirtyFrom ?? Infinity, from); node.swgPending = false; }
        for (var i = chunkCounts.length - 1; i >= 0; i--) { var [ck, had] = chunkCounts[i]; if (had) state.chunks.set(ck, had); else state.chunks.delete(ck); }
        state.ops.unshift(...ops);
        state.failures++; state.stats.failed++;
        // R2-FILES-05: the browser closed the connection. Open it again and repeat this batch at once (the first time;
        // after that with the backoff below).
        if (e?.name === 'InvalidStateError') state.dbGone = true;
        if (state.dbGone && state.reopenNow) {
          state.reopenNow = false;
          return SWGUSERFS.flushState(state);
        }
        if (state.failures > 1) SWGUSERFS.saveTrouble?.(state, true);
        SWGUSERFS.schedule(state, SWGUSERFS.retryDelay(state.failures));
        err('[userfs] ' + state.namespace + ': ' + e + ' (batch of ' + ops.length + ' kept; retry ' + state.failures + ')');
        throw e;
      });
      return state.flushing;
    },

    // R2-FILES-05: the browser may close an open connection (storage error, site data cleared); every later save through it
    // fails. Native opens the file afresh for each save. So: note it, open the store again, repeat what was not stored.
    useDb(state, db) {
      state.db = db; state.dbGone = false; state.reopenNow ??= true;
      db.onclose = () => {
        if (state.db !== db) return;
        state.dbGone = true;
        err('[userfs] ' + state.namespace + ': the browser closed the store; opening it again');
        SWGUSERFS.flushState(state).catch(() => {});   // now, not at the next save: a page that is being left cannot wait for it
      };
    },
    reopen(state) {
      return state.reopening ||= (async () => {
        var late, db = await Promise.race([SWGUSERFS.openDb(state.namespace), new Promise((_, bad) => { late = setTimeout(() => bad(Error('no answer')), 10000); })]).finally(() => clearTimeout(late)), stored = new Set(await new Promise((ok, bad) => {
          var tx = db.transaction(SWGUSERFS.STORE, 'readonly'), req = tx.objectStore(SWGUSERFS.STORE).getAllKeys();
          req.onsuccess = () => ok(req.result); tx.onerror = tx.onabort = () => bad(tx.error || Error('SWGUSERFS: IndexedDB read failed'));
        }));
        // What the store has lost is written again, whole, from this session's copy. What it still has is left alone:
        // another tab may have saved it since.
        var again = (node, rel) => {
          for (var name of Object.keys(node.contents)) {
            var child = node.contents[name], path = rel + name, lower = path.toLowerCase();
            if (state.keys.has(lower) && !stored.has(lower)) { state.chunks.delete(lower); child.swgDirtyFrom = 0; state.ops.push(['sync', child]); }
            if (FS.isDir(child.mode)) again(child, path + '/');
          }
        };
        if (state.tracking) again(FS.lookupPath(state.mountpoint).node, '');
        SWGUSERFS.useDb(state, db);
      })().catch(e => {
        state.failures++; state.stats.failed++; state.reopenNow = false;
        SWGUSERFS.saveTrouble(state, true);
        clearTimeout(state.timer); state.timer = 0;
        SWGUSERFS.schedule(state, SWGUSERFS.retryDelay(state.failures));
        err('[userfs] ' + state.namespace + ': the store cannot be opened: ' + e + ' (retry ' + state.failures + ')');
        throw e;
      }).finally(() => { state.reopening = null; });
    },
    // One plain line for the player while saves are not being stored, taken away once they are. The page can show it
    // itself: onSaveTrouble(text), text = '' when it is over.
    saveTrouble(state, on) {
      if (!!state.trouble === on) return;
      var text = on ? 'Your game is not being saved right now: the browser refuses to store it. The game keeps trying. Please leave this tab open until this message goes away.' : '';
      if (SWGUSERFS.onSaveTrouble) { state.trouble = on; try { SWGUSERFS.onSaveTrouble(text); } catch (_) {} return; }
      if (state.trouble?.remove) state.trouble.remove();
      state.trouble = on;
      if (!on || typeof document === 'undefined' || !document.body?.appendChild) return;
      var bar = state.trouble = document.createElement('div');
      bar.setAttribute('role', 'alert'); bar.textContent = text;
      Object.assign(bar.style, { position: 'fixed', left: '0', right: '0', top: '0', zIndex: '2147483647', padding: '10px', background: '#222', color: '#fff', font: '16px sans-serif', textAlign: 'center' });
      document.body.appendChild(bar);
    },

    // Natively two clients share one game folder: each reads what the other wrote last. Here every tab holds its own
    // copy, and a tab with an old copy would write it over newer files. So a tab tells the others which files it has
    // stored, and they take those from the store, except where they have a change of their own waiting (last writer
    // wins, as on a disk). While another tab is known, a large file is stored whole, never as a few chunks.
    share(state) {
      if (typeof BroadcastChannel !== 'function') return;
      state.id = Math.random().toString(36).slice(2) + Date.now().toString(36);
      state.incoming = new Set();
      try { state.channel = new BroadcastChannel('swg-userfs:' + state.namespace); } catch (_) { return; }
      state.channel.unref?.();   // node tests
      state.channel.onmessage = e => {
        var m = e.data;
        if (!m || typeof m !== 'object' || typeof m.from !== 'string' || m.from === state.id) return;
        state.shared = true;
        if (m.hello) state.channel.postMessage({ from: state.id });
        if (Array.isArray(m.paths)) for (var p of m.paths) if (typeof p === 'string' && SWGUSERFS.clean(p) === p) state.incoming.add(p);
        if (state.tracking) SWGUSERFS.takeIn(state);
      };
      state.channel.postMessage({ from: state.id, hello: true });
    },
    find(state, path) {
      try { return FS.lookupPath(PATH.join2(state.mountpoint, path)).node; } catch (_) { return null; }
    },
    // A change of this tab that is not stored yet, at or below path.
    waiting(state, path) {
      var root = state.mountpoint.length + 1;
      return state.ops.some(([op, what]) => {
        var p = (op === 'del' ? what : FS.getPath(what).slice(root)).toLowerCase();
        return p === path || p.startsWith(path + '/') || (op === 'tree' && path.startsWith(p + '/'));
      });
    },
    takeIn(state) {
      if (!state.incoming?.size || state.taking || state.flushing || state.dbGone || !state.tracking) return;
      var paths = [...state.incoming].sort(), rows = new Map(), chunks = new Map(), tx;
      state.incoming.clear();
      try { tx = state.db.transaction(SWGUSERFS.STORE, 'readonly'); } catch (_) { for (var p of paths) state.incoming.add(p); return; }
      state.taking = true;
      var store = tx.objectStore(SWGUSERFS.STORE);
      var read = path => { var q = store.get(path); q.onsuccess = () => {
        var row = q.result;
        rows.set(path, row);
        if (row?.kind !== 'file' || !Number.isInteger(row.chunks) || !(row.chunks > 0)) return;
        var parts = []; chunks.set(path, parts);
        for (let i = 0; i < row.chunks; i++) { let c = store.get(path + '\0' + i); c.onsuccess = () => { parts[i] = SWGUSERFS.bytes(c.result?.bytes); }; }
      }; };
      for (var path of paths) read(path);
      var over = () => { state.taking = false; if (state.incoming.size) SWGUSERFS.takeIn(state); };
      tx.onerror = tx.onabort = over;
      tx.oncomplete = () => {
        // A save of this tab ran or runs since: read again afterwards.
        if (state.flushing) { for (var p of paths) state.incoming.add(p); state.taking = false; return; }
        if (!state.tracking) { state.taking = false; return; }
        state.tracking = false;   // these are stored already
        try {
          for (var path of paths) if (rows.get(path)) try { SWGUSERFS.takeRow(state, path, rows.get(path), chunks.get(path)); } catch (e) { err('[userfs] taking ' + path + ': ' + e); }
          for (var path of paths.reverse()) if (!rows.get(path)) try { SWGUSERFS.dropLocal(state, path); } catch (_) {}
        } finally { state.tracking = true; }
        over();
      };
    },
    takeRow(state, path, row, parts) {
      var rel = SWGUSERFS.clean(row.path), input = state.inputs.get(path);
      if (!rel || rel !== row.path || rel.toLowerCase() !== path || SWGUSERFS.waiting(state, path)) return;
      if (SWGUSERFS.reserved(state, path) || (input !== undefined && row.base !== input)) return;
      var full = PATH.join2(state.mountpoint, rel);
      if (row.kind === 'dir') { FS.mkdirTree(full); state.keys.add(path); return; }
      var bytes = SWGUSERFS.bytes(row.contents);
      if (!bytes && parts) {
        bytes = new Uint8Array(row.size);
        for (var i = 0, at = 0; i < row.chunks; at += parts[i].length, i++) { if (!parts[i] || at + parts[i].length > bytes.length) return; bytes.set(parts[i], at); }
        if (at !== bytes.length) return;
      }
      if (!bytes) return;
      var contents = state.mapFile ? state.mapFile(rel, new Uint8Array(bytes)) : bytes;
      if (!(contents instanceof Uint8Array)) return;
      FS.mkdirTree(PATH.dirname(full));
      FS.writeFile(full, contents);
      if (row.mtime) FS.utime(full, row.mtime, row.mtime);
      var node = FS.lookupPath(full).node;
      node.swgDirty = node.swgPending = false; node.swgDirtyFrom = Infinity; node.swgRow = path;
      for (var key of [...state.keys]) if (key.startsWith(path + '\0')) state.keys.delete(key);
      state.keys.add(path); state.chunks.delete(path);
      if (parts) { state.chunks.set(path, row.chunks); for (var i = 0; i < row.chunks; i++) state.keys.add(path + '\0' + i); }
    },
    dropLocal(state, path) {
      if (SWGUSERFS.reserved(state, path)) return;
      var node = SWGUSERFS.find(state, path);
      if (!node || !state.keys.has(path) || state.inputs.has(path) || SWGUSERFS.waiting(state, path)) return;
      var full = FS.getPath(node);
      if (FS.isDir(node.mode)) FS.rmdir(full); else FS.unlink(full);   // a folder with other files in it stays
      for (var key of [...state.keys]) if (key === path || key.startsWith(path + '\0')) state.keys.delete(key);
      state.chunks.delete(path);
    },

    openDb(namespace) {
      return new Promise((ok, bad) => {
        var req = indexedDB.open('swg-userfs:' + namespace, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(SWGUSERFS.STORE);
        req.onsuccess = () => ok(req.result);
        req.onerror = () => bad(req.error);
        req.onblocked = () => bad(Error('SWGUSERFS: IndexedDB open blocked'));
      });
    },

    readAll(db) {
      return new Promise((ok, bad) => {
        var tx = db.transaction(SWGUSERFS.STORE, 'readonly');
        var req = tx.objectStore(SWGUSERFS.STORE).getAll();
        req.onsuccess = () => ok(req.result);
        req.onerror = () => bad(req.error);
        tx.onabort = tx.onerror = () => bad(tx.error || Error('SWGUSERFS: IndexedDB read failed'));
      });
    },
  },
});
