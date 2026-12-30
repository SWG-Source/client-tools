// The archives and settings files the game itself would use, read from the player's own settings files.
// The native client has no list of its own: it opens client.cfg, follows its includes and mounts what they name. A name
// that is not there is skipped, except an archive listed inside a mounted .toc, without which the game stops.
// Windows ignores upper and lower case in file names; so does this. A link in the folder is followed once, to the real file.
// Only names in the folder itself are looked up, and files are only read.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { extractCfgIncludes } from './native-cfg-includes.js';
import { parseSharedFileCfg } from './native-archives.js';
import { FIXED_LOOSE_SIZES, parseSearchEntries } from './native-loose.js';

export const ARCHIVE_NAME = /^[a-z0-9_][a-z0-9_.-]{0,90}\.(tre|toc)$/;
export const SETTINGS_NAME = /^[a-z0-9_][a-z0-9_.-]{0,60}\.(cfg|inc)$/;
// Files the page writes itself.
export const RESERVED = new Set(['historical.cfg', 'display_fit.cfg', 'start_page_sign_in.cfg']);
const MAX_CFG = 1024 * 1024, MAX_SETTINGS = 32, MAX_ARCHIVES = 512, MAX_DIRECTORY = 64 * 1024 * 1024;
// Separate game files in the folder (texture/x.dds) win over the archives. Only the types the game's own archives hold.
export const LOOSE_NAME = /^(?:[a-z0-9_-][a-z0-9_.-]*\/)+[a-z0-9_-][a-z0-9_.-]*\.(?:iff|dds|msh|sht|mgn|stf|ans|wav|snd|lod|cdf|apt|flr|lmg|sat|prt|cef|spr|psh|qst|vsh|eft|pal|mp3|tga|pob|inc|skt|ilf|lat|cmp|sfp|swh|trn|lay|ltn|ssa|lsb|pst|ffe|pln|mkr|ws|ash|trt|ui)$/;
const FIXED = new Map([...FIXED_LOOSE_SIZES.keys()].map(name => [name.toLowerCase(), name]));
const MAX_LOOSE = 3584, MAX_SEEN = 200000, MAX_DEPTH = 16;   // the client holds 4096 names, archives included
const DEFAULT_MAX_PRIORITY = 20;   // as the game, when no settings file has maxSearchPriority
// A server archive normally provides this table at startup.
export const SERVER_TABLE = 'datatables/commodity/advanced_search_attribute.iff';
// Any game needs this table, and stops at once without it. The usual game has it only through sku0_client.toc.
export const START_TABLE = 'datatables/manifest/skufree.iff', MAIN_TOC = 'sku0_client.toc';

// Lower-case name -> the names on disk. More than one: they differ only in case.
export function folderNames(folder) {
  const names = new Map();
  for (const name of readdirSync(folder)) {
    const key = name.toLowerCase();
    if (names.has(key)) names.get(key).push(name); else names.set(key, [name]);
  }
  return names;
}

const baseName = raw => String(raw).replace(/^(?:\.[\\/]+)+/, '');

const validSettingsName = name => SETTINGS_NAME.test(name) && !name.includes('..') && !RESERVED.has(name);

// ConfigFile::processLine loads includes in place, then restores the caller's section.
// The three-argument getKeyInt in TreeFile::install uses the last value in that order.
// Cache each file's final override so repeated includes still apply without expanding cycles.
export function classicSearchPriority(settings) {
  const names = new Map([...settings.keys()].map(name => [name.toLowerCase(), name]));
  const overrides = new Map();
  function visit(rawName) {
    const key = baseName(rawName).toLowerCase();
    if (!validSettingsName(key)) return;
    const name = settings.has(key) ? key : names.get(key);
    if (overrides.has(name)) return overrides.get(name);
    if (!name || overrides.size >= MAX_SETTINGS) return;
    overrides.set(name, undefined);
    const data = settings.get(name);
    const includes = new Map(extractCfgIncludes(data).includes.map(({ line, raw }) => [line, raw]));
    let shared = false, max, number = 0;
    for (const raw of data.toString('latin1').split(/\r\n?|\n/)) {
      const include = includes.get(++number);
      if (include) {
        max = visit(include) ?? max;
        continue;
      }
      const line = raw.replace(/^\xef\xbb\xbf/, '').trimStart();
      if (line.startsWith('[')) shared = line.startsWith('[SharedFile]');
      if (!shared || !line.includes('maxSearchPriority')) continue;

      // Values can be quoted, repeated or followed by another assignment after '&'.
      let key, assigned = false;
      for (const [token, quoted] of line.matchAll(/"([^"]*)"|[#;&=]|[^\s"#;&=]+/g)) {
        if (token === '#' || token === ';') break;
        if (token === '&') { key = undefined; assigned = false; }
        else if (key === undefined) key = token;
        else if (token === '=') assigned = true;
        else if (assigned && key === 'maxSearchPriority') {
          const value = quoted ?? token;
          max = Number.parseInt(value, value.startsWith('0x') ? 16 : 10) || 0;
        }
      }
    }
    overrides.set(name, max);
    return max;
  }
  const maxSearchPriority = visit('client.cfg') ?? DEFAULT_MAX_PRIORITY;
  return { maxSearchPriority, active: new Set(overrides.keys()) };
}

// Follow only the settings included from client.cfg and use lower-case names on the page.
export function playerSettings(folder, names) {
  const files = new Map(), clash = [], skipped = [];
  let unstable = false;
  const queue = new Set(['client.cfg']);
  for (const name of queue) {
    if (files.size >= MAX_SETTINGS) break;
    const disk = names.get(name);
    if (!disk) continue;
    if (disk.length > 1 && !clash.includes(name)) clash.push(name);
    let buffer;
    try {
      buffer = readPart(realFile(folder, pick(disk, name)), (at, size) => {
        if (size > MAX_CFG) throw Error('size');
        return at(0, size);
      });
    } catch (error) {
      unstable ||= error?.message === 'changed';
      skipped.push(name);
      continue;
    }
    let lines;
    for (const { raw, line } of extractCfgIncludes(buffer).includes) {
      const want = baseName(raw).toLowerCase();
      if (!validSettingsName(want)) { skipped.push(raw.slice(0, 80)); continue; }
      if (names.has(want)) queue.add(want);
      // Rewrite just the original include line, preserving comments and line endings.
      if (raw !== want) {
        lines ??= buffer.toString('latin1').split(/(\r\n?|\n)/);
        const index = (line - 1) * 2;
        lines[index] = lines[index].replace(raw, () => want);
      }
    }
    if (lines) buffer = Buffer.from(lines.join(''), 'latin1');
    files.set(name, buffer);
  }
  return { files, clash, skipped, unstable };
}

// The exact name first, as Windows has only one; otherwise the first in a fixed order.
const pick = (disk, name) => disk.includes(name) ? name : [...disk].sort()[0];

export const realFile = (folder, disk) => realpathSync.native(join(folder, disk));

function readPart(path, read) {
  const before = lstatSync(path, { bigint: true });
  if (!before.isFile()) throw Error('file');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (fstatSync(fd, { bigint: true }).ino !== before.ino) throw Error('changed');
    const size = Number(before.size);
    const result = read((offset, bytes) => {
      if (offset < 0 || bytes < 0 || offset + bytes > size || bytes > MAX_DIRECTORY) throw Error('range');
      const buf = Buffer.allocUnsafe(bytes);
      for (let n = 0; n < bytes;) {
        const got = readSync(fd, buf, n, bytes - n, offset + n);
        if (got <= 0) throw Error('changed');
        n += got;
      }
      return buf;
    }, size);
    const after = fstatSync(fd, { bigint: true });
    if (after.size !== before.size || after.mtimeNs !== before.mtimeNs) throw Error('changed');
    return result;
  } finally { closeSync(fd); }
}

// The archives a .toc refers to: null-terminated names behind its 36-byte header.
export function tocMembers(path) {
  return readPart(path, at => {
    const head = at(0, 36);
    if (head.toString('latin1', 0, 8) !== ' COT1000') throw Error('toc');
    return at(36, head.readUInt32LE(32)).toString('latin1').split('\0').filter(Boolean);
  });
}

// Whether a .tre has this file. null: its directory cannot be read.
export function treeHas(path, member) {
  try {
    return readPart(path, at => {
      const head = at(0, 36);
      if (head.toString('latin1', 0, 8) !== 'EERT5000') return null;
      const [start, , tableSize, method, nameSize, expanded] = [12, 16, 20, 24, 28, 32].map(o => head.readUInt32LE(o));
      if (expanded > MAX_DIRECTORY) return null;
      const packed = at(start + tableSize, nameSize);
      const names = method ? inflateSync(packed, { maxOutputLength: MAX_DIRECTORY }) : packed;
      return ('\0' + names.toString('latin1').toLowerCase().replaceAll('\\', '/')).includes('\0' + member + '\0');
    });
  } catch { return null; }
}

// Whether a .toc lists this file. null: it cannot be read.
export function tocHas(path, member) {
  try {
    return readPart(path, at => {
      const head = at(0, 36);
      if (head.toString('latin1', 0, 8) !== ' COT1000') return null;
      const [files, tableSize, nameSize, expanded, , archives] = [12, 16, 20, 24, 28, 32].map(o => head.readUInt32LE(o));
      if (expanded > MAX_DIRECTORY) return null;
      const packed = at(36 + archives + (head[8] ? tableSize : 24 * files), nameSize);
      const names = head[9] ? inflateSync(packed, { maxOutputLength: MAX_DIRECTORY }) : packed;
      return ('\0' + names.toString('latin1').toLowerCase().replaceAll('\\', '/')).includes('\0' + member + '\0');
    });
  } catch { return null; }
}

// Separate files win over all archives. A search path below an active archive
// cannot be represented that way, so report it and leave its contents unmounted.
function searchFolders(folder, settings, rows, skipped) {
  const { maxSearchPriority, active } = classicSearchPriority(settings);
  const paths = [];
  for (const [name, buffer] of settings) {
    if (!active.has(name)) continue;
    const { entries, rejected } = parseSearchEntries(buffer.toString('latin1'));
    paths.push(...entries.filter(e => e.kind === 'path' && e.priority <= maxSearchPriority));
    for (const item of rejected) skipped.push(String(item.relPath).slice(0, 80));
  }
  const top = Math.max(-1, ...rows.map(row => row.priority ?? -1));
  const roots = [folder];
  for (const { parts, relPath, priority } of paths.sort((a, b) => b.priority - a.priority)) {
    let at = folder;
    try { for (const part of parts) at = realFile(at, pick(folderNames(at).get(part.toLowerCase()), part)); } catch { continue; }
    if (priority < top) { skipped.push(relPath); continue; }
    roots.push(at);
  }
  return roots;
}

function looseHas(folder, settings, rows, member) {
  return searchFolders(folder, settings, rows, []).some(root => {
    let at = root;
    try {
      for (const part of member.split('/')) at = realFile(at, pick(folderNames(at).get(part.toLowerCase()), part));
      const info = statSync(at);
      return info.isFile() && info.size > 0 && info.size <= 0x7fffffff;
    } catch { return false; }
  });
}

// rows: what to serve ({ name, path, priority }). missing: archives a mounted .toc needs, and a .toc without which the
// game has no START_TABLE. absent: other named archives that
// are not there (the game skips them). clash: names that exist
// twice, differing only in case. skipped: names we cannot serve. serverTable: false if no server archive has SERVER_TABLE.
export function playerArchives(folder, names, settings) {
  const rows = new Map(), missing = [], absent = [], clash = [], skipped = [];
  const { maxSearchPriority: max, active } = classicSearchPriority(settings);
  const entries = [];
  for (const [name, buffer] of settings) {
    if (active.has(name)) entries.push(...parseSharedFileCfg(buffer).entries);
  }
  const add = (raw, priority, need) => {
    const name = baseName(raw).toLowerCase();
    const have = rows.get(name);
    if (have) {
      if (priority !== null && (have.priority === null || priority > have.priority)) have.priority = priority;
      return null;
    }
    if (!ARCHIVE_NAME.test(name) || name.includes('..') || (need && !name.endsWith('.tre')) || rows.size >= MAX_ARCHIVES) {
      if (!skipped.includes(name)) skipped.push(name);
      return null;
    }
    const disk = names.get(name);
    let path;
    try { path = disk && realFile(folder, pick(disk, name)); } catch {}   // a link to nothing is an absent file
    if (!path) {
      const list = need ? missing : absent;
      if (!list.includes(name)) list.push(name);
      return null;
    }
    if (disk.length > 1) clash.push(name);
    const row = { name, path, priority };
    rows.set(name, row);
    return row;
  };
  for (const { rawPath, priority, kind } of entries) {
    if (priority > max) continue;   // the game does not look at these either
    const row = add(rawPath, priority <= 99 ? priority : null, false);
    if (!row || kind !== 'toc') continue;
    try { for (const member of tocMembers(row.path)) add(member, null, true); }
    catch {}      // unreadable: named when the catalog is made
  }
  const trees = [...rows.values()].filter(row => row.priority !== null && row.name.endsWith('.tre'));
  const serverTable = !rows.size || trees.some(row => treeHas(row.path, SERVER_TABLE) !== false);
  // The game skips a named .toc that is not there. If then nothing that can be read has START_TABLE, that .toc is what is
  // missing. An archive that cannot be read leaves the decision to the game.
  const gone = absent.filter(name => name.endsWith('.toc'));
  if (gone.length && ![...rows.values()].some(row => row.priority !== null &&
      (row.name.endsWith('.toc') ? tocHas : treeHas)(row.path, START_TABLE) !== false) && !looseHas(folder, settings, [...rows.values()], START_TABLE)) {
    const named = gone.includes(MAIN_TOC) ? [MAIN_TOC] : gone;
    missing.push(...named);
    absent.splice(0, absent.length, ...absent.filter(name => !named.includes(name)));
  }
  return { rows: [...rows.values()], missing: missing.sort(), absent, clash, skipped, serverTable };
}

// The separate game files the game would use: those in the folder itself, then those in the folders of searchPath lines.
// files: [{ name, path }]. more: how many did not fit. skipped: searchPath folders this page cannot use: outside the game
// folder, or below an archive (all files here win over every archive).
export function looseFiles(folder, settings, rows) {
  const files = new Map(), skipped = [], over = new Set();
  let seen = 0;
  const walk = (dir, prefix, parents) => {
    let real, list;
    try { real = realpathSync.native(dir); list = readdirSync(real, { withFileTypes: true }); } catch { return; }
    if (parents.includes(real) || parents.length >= MAX_DEPTH) return;
    for (const entry of list.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (++seen > MAX_SEEN) return;
      const low = prefix + entry.name.toLowerCase(), path = join(real, entry.name);
      const fixed = FIXED.get(low), wanted = fixed || LOOSE_NAME.test(low) && !low.includes('..') && low.length < 260;
      let info = entry;
      if (entry.isSymbolicLink() || wanted) { try { info = statSync(path); } catch { continue; } }
      if (info.isDirectory()) {
        // The player's saved characters and pictures are not game files.
        if (!(parents.length === 0 && ['profiles', 'screenshots'].includes(low))) walk(path, low + '/', [...parents, real]);
      } else if (wanted && info.isFile() && info.size > 0 && info.size <= 0x7fffffff && !files.has(fixed ?? low)) {
        if (fixed && info.size !== FIXED_LOOSE_SIZES.get(fixed)) continue;
        if (files.size >= MAX_LOOSE) { over.add(low); continue; }
        try { files.set(fixed ?? low, realpathSync.native(path)); } catch { /* the file disappeared */ }
      }
    }
  };
  for (const root of searchFolders(folder, settings, rows, skipped)) walk(root, '', []);
  return { files: [...files].map(([name, path]) => ({ name, path })), more: over.size, skipped };
}
