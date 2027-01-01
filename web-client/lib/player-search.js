// Use one configuration walk for player folders, effective archive order
// and required-file admission. ConfigFile expands each include in place.
import { extractCfgIncludes } from './native-cfg-includes.js';
import { parseSharedFileCfg } from './native-archives.js';
import { parseSearchEntries } from './native-loose.js';

const MiB = 1024 * 1024;
export const MAX_SETTINGS = 32;
export const ARCHIVE_NAME = /^[a-z0-9_][a-z0-9_.-]{0,90}\.(tre|toc)$/;
export const SETTINGS_NAME = /^[a-z0-9_][a-z0-9_.-]{0,60}\.(cfg|inc)$/;
// Files the page writes itself.
export const RESERVED = new Set(['historical.cfg', 'display_fit.cfg', 'start_page_sign_in.cfg']);
const DEFAULT_MAX_PRIORITY = 20;   // as the game, when no settings file has maxSearchPriority

export const baseName = raw => String(raw).replace(/^(?:\.[\\/]+)+/, '');

export const validSettingsName = name => SETTINGS_NAME.test(name) && !name.includes('..') && !RESERVED.has(name);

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

// ConfigFile::processKeys appends repeated values. The non-indexed getters
// in ClientMain use the last one, including values from in-place includes.
function featureLine(section, line, features, requireFact) {
  if (section !== 'Station' && section !== 'ClientGame') return;
  if (!/gameFeatures|gameBitsToClear|setJtlRetailIfBetaIsSet/.test(line)) return;
  let key, assigned = false;
  for (const [token, quoted] of line.matchAll(/"([^"]*)"|[#;&=]|[^\s"#;&=]+/g)) {
    if (token === '#' || token === ';') break;
    if (token === '&') { key = undefined; assigned = false; continue; }
    if (key === undefined) { key = token; continue; }
    if (token === '=') { assigned = true; continue; }
    if (!assigned || (section === 'Station' ? key !== 'gameFeatures' :
        key !== 'gameBitsToClear' && key !== 'setJtlRetailIfBetaIsSet')) continue;
    const value = quoted ?? token;
    if (key === 'setJtlRetailIfBetaIsSet' && /^(?:true|false|yes|no)$/i.test(value)) {
      features[key] = /^(?:true|yes)$/i.test(value);
      continue;
    }
    requireFact(/^(?:0x[0-9a-fA-F]{1,8}|[+-]?\d+)$/.test(value), 'sku-settings');
    const bits = Number(value);
    requireFact(Number.isInteger(bits) && bits >= -0x80000000 && bits <= 0xffffffff, 'sku-settings');
    features[key] = bits;
  }
}

// PlatformFeatureBits.h defines game features separately from the four
// compact SKU bits passed by ClientMain to SetupSharedFile::install.
function installedMask({ gameFeatures, gameBitsToClear, setJtlRetailIfBetaIsSet }) {
  const bits = gameFeatures & ~gameBitsToClear;
  let mask = bits & 1;
  if ((bits & 16) || (setJtlRetailIfBetaIsSet && (bits & (4 | 8)))) mask |= 2;
  if (bits & (512 | 2048)) mask |= 4;
  if (bits & (32768 | 16384)) mask |= 8;
  return mask;
}

const strict = (ok, reason) => { if (!ok) throw Error(reason); };
const rank = { path:0, tre:1, toc:2 };

export function playerSearch(settings, sku = [], requireFact = strict) {
  let maxSearchPriority = DEFAULT_MAX_PRIORITY;
  const features = { gameFeatures: 0, gameBitsToClear: 0, setJtlRetailIfBetaIsSet: false };
  const stack = new Set(), placements = [], preloaded = new Set();
  let expanded = 0, visits = 0;
  function visit(name) {
    // ConfigFile::loadFile starts each child outside any section. The
    // caller's section resumes when that include finishes.
    let section = '';
    const bytes = settings.get(name);
    if (!bytes) return; // The gateway has no file for this optional include.
    requireFact(!stack.has(name) && ++visits <= 128 &&
      (expanded += bytes.length) <= 16 * MiB && !bytes.includes(0), 'settings');
    stack.add(name);
    const text = bytes.toString('latin1').replace(/^\xef\xbb\xbf/, '');
    const directives = extractCfgIncludes(bytes);
    const starts = new Map(directives.includes.map(({ line, raw }) => [line, raw]));
    const search = parseSearchEntries(text);
    requireFact(!directives.rejected.length && !search.rejected.length &&
      !parseSharedFileCfg(bytes).rejected.length, 'search-settings');
    let number = 0;
    for (const raw of text.split(/\r\n?|\n/)) {
      const include = starts.get(++number);
      const line = raw.trim();
      if (!line || /^[#;]/.test(line)) continue;
      if (include || line.startsWith('.include')) {
        requireFact(include && SETTINGS_NAME.test(include) && !include.includes('..') &&
          line.startsWith('.include "' + include + '"'), 'include-order');
        visit(include);
        continue;
      }
      if (line.startsWith('[')) {
        section = /^\[([^\]]*)\]/.exec(line)?.[1] ?? '';
        requireFact(section === 'SharedFile' || !/^\[\s*sharedfile\s*]/i.test(line), 'search-settings');
        continue;
      }
      requireFact(section || !line.includes('='), 'settings');
      if (section !== 'SharedFile') {
        featureLine(section, line, features, requireFact);
        continue;
      }
      const assignment = line.split(/[#;]/, 1)[0].trim();
      requireFact(!assignment.includes('&'), 'search-settings');
      if (/^maxSearchPriority/i.test(assignment)) {
        requireFact(/^maxSearchPriority\s*=\s*\d+$/.test(assignment), 'search-priority');
        maxSearchPriority = Number(assignment.split('=')[1]);
      } else if (/^preload\b/i.test(assignment)) {
        const match = /^preload\s*=\s*(?:"([^"]+)"|([^\s"]+))$/.exec(assignment);
        requireFact(match, 'preload');
        const key = (match[1] ?? match[2]).toLowerCase().replaceAll('\\', '/');
        requireFact(!key.split('/').some(p => !p || p === '.' || p === '..'), 'preload');
        preloaded.add(key);
      } else if (/^search/i.test(assignment)) {
        const key = assignment.split('=',1)[0].trim();
        // TreeFile formats each key literally. Unnumbered keys are only
        // consumed by the legacy pass when there are no feature bits.
        const m = /^search(Path|Tree|TOC)(?:_(\d\d)_)?(0|[1-9]\d*)$/.exec(key);
        requireFact(m && placements.length < 4096, 'search-settings');
        const legacy = m[2] === undefined, source = Number(m[2] ?? 0);
        const priority = Number(m[3]);
        if (priority > 99 || source > 3) continue;
        const normalized = 'search'+m[1]+'_'+(m[2] ?? '00')+'_'+m[3];
        const entry = '[SharedFile]\n'+normalized+assignment.slice(key.length);
        const layer = { priority, sku:source, legacy, order:placements.length };
        if (m[1] === 'Path') {
          const parsed = parseSearchEntries(entry);
          requireFact(parsed.entries.length === 1 && parsed.entries[0].kind === 'path', 'search-path');
          const { relPath, parts } = parsed.entries[0];
          placements.push({ ...layer, kind:'path', relPath, parts });
        } else {
          const { entries } = parseSharedFileCfg(entry);
          requireFact(entries.length === 1 && entries[0].key === normalized,'search-settings');
          const { rawPath, kind } = entries[0];
          const name = baseName(rawPath).toLowerCase();
          requireFact(ARCHIVE_NAME.test(name) && !name.includes('..') && name.endsWith('.'+kind),'search-settings');
          placements.push({ ...layer, kind, name, rawPath });
        }
      }
    }
    stack.delete(name);
  }
  visit('client.cfg');
  requireFact(Number.isSafeInteger(maxSearchPriority) && maxSearchPriority >= 0 &&
    maxSearchPriority <= 99,'search-priority');
  const bits = installedMask(features);
  requireFact(sku.every(id => (bits | 1) & (1 << id)), 'sku-missing');
  // TreeFile loads base and enabled expansions in ascending order. Within
  // a SKU it inserts paths, TREs, then TOCs. lower_bound puts later inserts
  // before earlier nodes of the same priority.
  const layers = placements.filter(p => p.priority <= maxSearchPriority &&
    (bits ? !p.legacy && ((bits | 1) & (1 << p.sku)) : p.legacy));
  layers.sort((a,b) => b.priority-a.priority || b.sku-a.sku || rank[b.kind]-rank[a.kind] || b.order-a.order);
  const archives = layers.filter(p=>p.kind !== 'path');
  return { order:[...new Set(archives.map(p=>p.name))], preloaded, layers, archives };
}
