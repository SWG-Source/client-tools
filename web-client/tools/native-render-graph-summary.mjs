#!/usr/bin/env node
// Zero-dependency, strictly read-only CLI that inspects
// public/native/render-graph-v4.mjs and emits deterministic Markdown
// or JSON summaries of passes, texture units, UBO slots, VRAM tiers
// (1080p/1440p/4k), and validateGraphV4() status.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GRAPH_MODULE_REL = 'public/native/render-graph-v4.mjs';
const MAX_MODULE_BYTES = 4 * 1024 * 1024;

function safeText(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try { return String(value); } catch { return '[unserializable]'; }
}

function redactSecrets(text) {
  const redactUrl = url => {
    const schemeEnd = url.indexOf('://') + 3;
    let rest = url.slice(schemeEnd);
    const slash = rest.search(/[/\\?#]/);
    const authority = slash >= 0 ? rest.slice(0, slash) : rest;
    const at = authority.lastIndexOf('@');
    if (at >= 0) rest = '[REDACTED]@' + rest.slice(at + 1);
    const qf = rest.search(/[?#]/);
    if (qf >= 0) rest = rest.slice(0, qf) + '[REDACTED]';
    return url.slice(0, schemeEnd) + rest;
  };
  return safeText(text)
    .replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c\x9d]*(?:\x07|\x1b\\|\x9c)/g, '')
    .replace(/(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[^\x1b\x90\x98\x9c\x9e\x9f]*(?:\x1b\\|\x9c)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '')
    .replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^\s'"`<>]*)/gi, redactUrl)
    .replace(/(?<=--)([a-z][a-z0-9+.]*(?:-[a-z0-9+.]+)*:\/\/[^\s'"`<>]*)/gi, redactUrl)
    .replace(/(?<![^\s@:/'"`<>])[^\s@:/'"`<>]+:[^\s@:/'"`<>]+@/g, '[REDACTED]@')
    .replace(/((?:Authorization|Proxy-Authorization)\s*:\s*)(?:(?:Basic|Bearer|Digest|Token|ApiKey)\s+)?[^\r\n]+/gi, (m, prefix) => {
      const scheme = /^(?:Basic|Bearer|Digest|Token|ApiKey)\s+/i.exec(m.slice(prefix.length));
      return scheme ? `${prefix}${scheme[0]}[REDACTED]` : `${prefix}[REDACTED]`;
    })
    .replace(/((?:Authorization|Proxy-Authorization)"\s*:\s*")(?:\\.|[^\r\n"\\])*/gi, (m, prefix) => {
      const scheme = /^(?:Basic|Bearer|Digest|Token|ApiKey)\s+/i.exec(m.slice(prefix.length));
      return scheme ? `${prefix}${scheme[0]}[REDACTED]` : `${prefix}[REDACTED]`;
    })
    .replace(/((?:Authorization|Proxy-Authorization)'\s*:\s*')(?:\\.|[^\r\n'\\])*/gi, (m, prefix) => {
      const scheme = /^(?:Basic|Bearer|Digest|Token|ApiKey)\s+/i.exec(m.slice(prefix.length));
      return scheme ? `${prefix}${scheme[0]}[REDACTED]` : `${prefix}[REDACTED]`;
    })
    .replace(/((?:Set-)?Cookie\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/((?:X-Api-Key|Api-Key)\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|access_token|auth|key|api_key|apikey|secret|client_secret|password|passwd|pwd|sig|signature|jwt|session|security_token)=)[^&\s'"`<>#]+/gi, '$1[REDACTED]')
    .replace(/(^|[\s'"`(\[\x7b<,;]|--)((?:token|access_token|api_key|apikey|client_secret|password|passwd|pwd|secret|sig|signature|jwt|session|security_token|x-amz-signature|x-amz-credential|x-amz-security-token)=)[^\s&'"`<>#,;\])\x7d]+/gi, '$1$2[REDACTED]')
    .replace(/(file:\/\/)[^\s'"`<>)]+/gi, '$1[REDACTED]')
    .replace(/(,\s*[a-z]{2,16}\s+|->\s+)'(?:\/|[A-Za-z]:[\\/]|\\\\)(?:[^'\r\n]|'(?![\r\n]|$| -> '|[,;.)\]]))*(?:'|(?=\r|\n|$))/gi, "$1'[PATH]'")
    .replace(/(^|[\s'"`(\[\x7b<=,:;])(?:\/(?!\/)[^\s/'"`<>#,;\])\x7d]+(?:\/[^\s/'"`<>#,;\])\x7d]*)+|[A-Za-z]:[\\/][^\s'"`<>#,;\])\x7d]*|\\\\[^\s\\'"`<>#,;\])\x7d]+\\[^\s'"`<>#,;\])\x7d]*)/g, '$1[PATH]')
    .replace(/[\r\n]+/g, '');
}

function scrubPaths(text, ...roots) {
  let out = safeText(text);
  const filtered = roots
    .filter((r) => typeof r === 'string' && r.length > 1 && r !== sep && r !== dirname(r))
    .sort((a, b) => b.length - a.length);
  for (const r of filtered) {
    out = out.split(r).join('.');
  }
  return redactSecrets(out);
}

function scrubRootError(err, realRoot, resolvedRoot) {
  return new Error(scrubPaths(err instanceof Error ? err.message : err, realRoot, resolvedRoot));
}

function safeNonNegInt(value, fallback = 0) {
  return Number.isSafeInteger(value) && value >= 0 ? (value === 0 ? 0 : value) : fallback;
}

function finiteNonNeg(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? (value === 0 ? 0 : value) : fallback;
}

function fileStamp(st) {
  return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
}

function safeIssueText(issue) {
  if (issue?.message !== undefined) return safeText(issue.message);
  try { return JSON.stringify(issue); } catch { return safeText(issue); }
}
export const VALID_PRESETS = Object.freeze(['1080p', '1440p', '4k']);
const TIER_ORDER = Object.freeze([
  'core',
  'optional',
  'optional_v3',
  'optional_v3_asset',
  'optional_v4_ibl_asset',
]);

const USAGE = `Usage: node tools/native-render-graph-summary.mjs [options]

Strictly read-only summary and validation CLI for ${GRAPH_MODULE_REL}.
Reports deterministic summaries of passes, texture units, UBO slots, VRAM
tiers (1080p/1440p/4k), and validateGraphV4() status.

Options:
  --json                 Print deterministic JSON summary to stdout
  --preset <tier>        Filter VRAM summary to one tier: 1080p, 1440p, or 4k
  --check                Exit 0 only if validateGraphV4().ok === true && warnings.length === 0 (else 1)
  --root <dir>           Override repository root directory (default: parent of tools/)
  -h, --help             Show this help message
`;

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function roundMib(bytes) {
  return Math.round((bytes / (1024 * 1024)) * 100) / 100;
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function formatNumber(value, decimals = 2) {
  return Number.isFinite(value) ? value.toFixed(decimals) : 'n/a';
}

function formatRangeList(nums) {
  if (!Array.isArray(nums) || nums.length === 0) return 'none';
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  const parts = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i <= sorted.length; i++) {
    const cur = sorted[i];
    if (cur === prev + 1) {
      prev = cur;
      continue;
    }
    parts.push(start === prev ? String(start) : `${start}..${prev}`);
    start = cur;
    prev = cur;
  }
  return parts.join(', ');
}

function normalizePreset(raw) {
  if (typeof raw !== 'string') {
    throw new UsageError('Missing value for --preset');
  }
  const value = raw.trim().toLowerCase();
  if (!VALID_PRESETS.includes(value)) {
    throw new UsageError(
      `Invalid --preset "${redactSecrets(raw)}" (expected one of: ${VALID_PRESETS.join(', ')})`,
    );
  }
  return value;
}

export function parseArgs(argv) {
  const out = {
    json: false,
    check: false,
    help: false,
    preset: null,
    root: DEFAULT_ROOT,
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (raw === '-h' || raw === '--help') {
      out.help = true;
      continue;
    }
    if (raw === '--json') {
      out.json = true;
      continue;
    }
    if (raw === '--check') {
      out.check = true;
      continue;
    }
    if (raw === '--preset' || raw.startsWith('--preset=')) {
      const value = raw === '--preset' ? argv[++i] : raw.slice('--preset='.length);
      if (!value || (raw === '--preset' && value.startsWith('-'))) {
        throw new UsageError('Missing value for --preset');
      }
      out.preset = normalizePreset(value);
      continue;
    }
    if (raw === '--root' || raw.startsWith('--root=')) {
      const value = raw === '--root' ? argv[++i] : raw.slice('--root='.length);
      const trimmed = typeof value === 'string' ? value.trim() : '';
      if (!trimmed || trimmed.includes('\0') || (raw === '--root' && trimmed.startsWith('-'))) {
        throw new UsageError('Missing value for --root');
      }
      out.root = resolve(trimmed);
      continue;
    }
    if (raw.startsWith('-')) {
      throw new UsageError(`Unknown option: ${redactSecrets(raw)}`);
    }
    throw new UsageError(`Unexpected argument: ${redactSecrets(raw)}`);
  }
  return out;
}

function setOwnDataProperty(obj, key, value) {
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function escapesBase(baseDir, targetPath) {
  const rel = relative(baseDir, targetPath);
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

function resolveGraphPathNoSymlink(realRoot) {
  let cur = realRoot;
  let stat = null;
  const relParts = GRAPH_MODULE_REL.split('/');
  for (let i = 0; i < relParts.length; i++) {
    cur = join(cur, relParts[i]);
    let st;
    try {
      st = lstatSync(cur, { bigint: true });
    } catch {
      throw new Error(`Missing ${GRAPH_MODULE_REL}`);
    }
    if (st.isSymbolicLink()) {
      throw new Error(`${GRAPH_MODULE_REL} must not traverse symlinks`);
    }
    if (i < relParts.length - 1 ? !st.isDirectory() : !st.isFile()) {
      throw new Error(`Missing ${GRAPH_MODULE_REL}`);
    }
    stat = st;
  }
  return { path: cur, stat };
}

function readRegularBuffer(filePath, maxBytes = MAX_MODULE_BYTES) {
  const fd = openSync(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  let hasError = false;
  try {
    const st = fstatSync(fd, { bigint: true });
    if (st.isDirectory()) throw Object.assign(new Error(`EISDIR: illegal operation on a directory, read '${basename(filePath)}'`), { code: 'EISDIR' });
    if (!st.isFile()) throw new Error(`Not a regular file: ${basename(filePath)}`);
    if (st.size > BigInt(maxBytes)) throw new Error(`File exceeds ${maxBytes} bytes: ${basename(filePath)}`);
    const allocSize = Math.min(Number(st.size) + 1, maxBytes + 1);
    const buf = Buffer.allocUnsafe(allocSize);
    let total = 0;
    while (total < buf.length) {
      const got = readSync(fd, buf, total, buf.length - total, total);
      if (got <= 0) break;
      total += got;
    }
    if (total > maxBytes) throw new Error(`File exceeds ${maxBytes} bytes: ${basename(filePath)}`);
    const post = fstatSync(fd, { bigint: true });
    const stamp = fileStamp(st);
    if (!post.isFile() || fileStamp(post) !== stamp || BigInt(total) !== st.size) {
      throw new Error(`${GRAPH_MODULE_REL} changed while reading`);
    }
    return { buf: buf.subarray(0, total), stamp };
  } catch (err) {
    hasError = true;
    throw err;
  } finally {
    try { closeSync(fd); } catch (closeErr) { if (!hasError) throw closeErr; }
  }
}

function normalizeIssueList(list) {
  if (!Array.isArray(list)) return [];
  return list.map((item) => {
    if (typeof item === 'string') return { code: null, message: item };
    if (item && typeof item === 'object') {
      const out = {};
      for (const key of Object.keys(item).sort(compareStrings)) {
        setOwnDataProperty(out, key, item[key]);
      }
      return out;
    }
    return { code: null, message: safeText(item) };
  });
}

function summarizeVramTier(preset, budget) {
  const targets = Array.isArray(budget.targets) ? budget.targets : [];
  const byTier = Object.create(null);
  for (const tier of TIER_ORDER) {
    byTier[tier] = { count: 0, bytes: 0, mib: 0 };
  }
  const normalizedTargets = targets.map((t, idx) => {
    if (!t || typeof t !== 'object' || Array.isArray(t)) {
      throw new Error(`Invalid vram target entry at index ${idx} for preset "${preset}" in ${GRAPH_MODULE_REL} (expected object)`);
    }
    const tier = typeof t.tier === 'string' ? t.tier : 'unknown';
    const bytes = safeNonNegInt(t.bytes, 0);
    if (!byTier[tier]) {
      byTier[tier] = { count: 0, bytes: 0, mib: 0 };
    }
    byTier[tier].count += 1;
    byTier[tier].bytes += bytes;
    return {
      name: t.name ?? '',
      tier,
      dims: t.resolution ?? t.dims ?? '',
      format: t.format ?? '',
      bytes,
      mib: roundMib(bytes),
      origin: t.origin ?? '',
    };
  });
  for (const tier of Object.keys(byTier)) {
    byTier[tier].mib = roundMib(byTier[tier].bytes);
  }
  const orderedByTier = {};
  for (const tier of Object.keys(byTier).sort((a, b) => {
    const ia = TIER_ORDER.indexOf(a);
    const ib = TIER_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return compareStrings(a, b);
  })) {
    setOwnDataProperty(orderedByTier, tier, byTier[tier]);
  }

  const coreHdrBytes = safeNonNegInt(budget.coreHdrBytes, 0);
  const optionalV2NextgenBytes = safeNonNegInt(budget.optionalV2NextgenBytes, 0);
  const optionalV3RtBytes = safeNonNegInt(budget.optionalV3RtBytes, 0);
  const optionalV3AssetBytes = safeNonNegInt(budget.optionalV3AssetBytes, 0);
  const totalV3RtBytes = safeNonNegInt(budget.totalV3RtBytes, 0);
  const totalFullV3Bytes = safeNonNegInt(budget.totalFullV3Bytes, 0);
  const optionalV4IblBytes = safeNonNegInt(budget.optionalV4IblBytes, 0);
  const totalFullV4Bytes = safeNonNegInt(budget.totalFullV4Bytes, 0);

  return {
    preset,
    width: safeNonNegInt(budget.width, null),
    height: safeNonNegInt(budget.height, null),
    targetCount: normalizedTargets.length,
    coreHdrBytes,
    coreHdrMib: finiteNonNeg(budget.coreHdrMib, roundMib(coreHdrBytes)),
    csm4kDeltaMib: budget.csm4kDeltaMib === null || budget.csm4kDeltaMib === undefined
      ? null
      : finiteNonNeg(budget.csm4kDeltaMib, null),
    optionalV2NextgenBytes,
    optionalV2NextgenMib: finiteNonNeg(budget.optionalV2NextgenMib, roundMib(optionalV2NextgenBytes)),
    optionalV3RtBytes,
    optionalV3RtMib: finiteNonNeg(budget.optionalV3RtMib, roundMib(optionalV3RtBytes)),
    optionalV3AssetBytes,
    optionalV3AssetMib: finiteNonNeg(budget.optionalV3AssetMib, roundMib(optionalV3AssetBytes)),
    totalV3RtBytes,
    totalV3RtMib: finiteNonNeg(budget.totalV3RtMib, roundMib(totalV3RtBytes)),
    totalFullV3Bytes,
    totalFullV3Mib: finiteNonNeg(budget.totalFullV3Mib, roundMib(totalFullV3Bytes)),
    optionalV4IblBytes,
    optionalV4IblMib: finiteNonNeg(budget.optionalV4IblMib, roundMib(optionalV4IblBytes)),
    totalFullV4Bytes,
    totalFullV4Mib: finiteNonNeg(budget.totalFullV4Mib, roundMib(totalFullV4Bytes)),
    byTier: orderedByTier,
    targets: normalizedTargets,
  };
}

export function buildSummaryFromModule(mod, meta = {}, options = {}) {
  const { preset = null, check = false } = options;
  if (!mod || typeof mod.validateGraphV4 !== 'function') {
    throw new Error(`${GRAPH_MODULE_REL} does not export validateGraphV4()`);
  }

  const graph = mod.RENDER_GRAPH_V4 ?? {};
  const hw = mod.HARDWARE_LIMITS_V4 ?? graph.hardwareLimits ?? {};
  const totalsRaw = mod.VERIFICATION_TOTALS_V4 ?? graph.verificationTotals ?? {};
  const moduleIds = Array.isArray(mod.MODULE_IDS_V4 ?? graph.moduleIds)
    ? [...(mod.MODULE_IDS_V4 ?? graph.moduleIds)]
    : [];
  const reservedModules = Array.isArray(mod.RESERVED_IN_PROGRESS_MODULES_V4 ?? graph.reservedInProgressModules)
    ? [...(mod.RESERVED_IN_PROGRESS_MODULES_V4 ?? graph.reservedInProgressModules)]
    : [];
  const rawTextures = Array.isArray(mod.TEXTURE_UNITS_V4 ?? graph.textureUnits)
    ? (mod.TEXTURE_UNITS_V4 ?? graph.textureUnits)
    : [];
  const rawUbos = Array.isArray(mod.UBO_BINDINGS_V4 ?? graph.uboBindings)
    ? (mod.UBO_BINDINGS_V4 ?? graph.uboBindings)
    : [];
  const rawPasses = Array.isArray(mod.RENDER_GRAPH_V4_PASSES ?? graph.passes)
    ? (mod.RENDER_GRAPH_V4_PASSES ?? graph.passes)
    : [];
  const rawVram = mod.VRAM_BUDGETS_V4 ?? graph.vramBudgets ?? {};

  const validationRaw = mod.validateGraphV4();
  const hasErrorsArray = Array.isArray(validationRaw?.errors);
  const hasWarningsArray = Array.isArray(validationRaw?.warnings);
  const validationErrors = normalizeIssueList(validationRaw?.errors);
  const validationWarnings = normalizeIssueList(validationRaw?.warnings);
  const validationOk = validationRaw?.ok === true && hasErrorsArray && validationErrors.length === 0;
  const checkPassed = validationOk && hasWarningsArray && validationWarnings.length === 0;
  const topologicalOrder = Array.isArray(validationRaw?.topologicalOrder)
    ? [...validationRaw.topologicalOrder]
    : [];
  const validationStats = validationRaw?.stats && typeof validationRaw.stats === 'object' && !Array.isArray(validationRaw.stats)
    ? Object.fromEntries(
        Object.keys(validationRaw.stats)
          .sort(compareStrings)
          .map((k) => [k, validationRaw.stats[k]]),
      )
    : null;

  // Passes sorted deterministically by order then id.
  const passes = [...rawPasses]
    .map((p, idx) => {
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        throw new Error(`Invalid pass entry at index ${idx} in ${GRAPH_MODULE_REL} (expected object)`);
      }
      const inputsObj = p.inputs && typeof p.inputs === 'object' ? p.inputs : {};
      const inputUnits = Object.keys(inputsObj)
        .filter((k) => /^\d+$/.test(k))
        .map((k) => Number(k))
        .sort((a, b) => a - b);
      const sortedInputs = {};
      for (const u of inputUnits) {
        sortedInputs[String(u)] = inputsObj[String(u)];
      }
      return {
        id: p.id ?? '',
        order: Number.isInteger(p.order) ? p.order : null,
        optional: Boolean(p.optional),
        resolution: p.resolution ?? '',
        fboFormat: p.fboFormat ?? '',
        modules: Array.isArray(p.modules) ? [...p.modules].sort(compareStrings) : [],
        dependsOn: Array.isArray(p.dependsOn) ? [...p.dependsOn].sort(compareStrings) : [],
        inputUnits,
        inputs: sortedInputs,
        outputs: Array.isArray(p.outputs) ? [...p.outputs] : [],
        ubos: Array.isArray(p.ubos) ? [...p.ubos] : [],
        uboBlocks: Array.isArray(p.uboBlocks) ? [...p.uboBlocks] : [],
      };
    })
    .sort((a, b) => {
      const oa = a.order ?? Number.MAX_SAFE_INTEGER;
      const ob = b.order ?? Number.MAX_SAFE_INTEGER;
      return oa !== ob ? oa - ob : compareStrings(a.id, b.id);
    });

  // Track which passes reference each texture unit.
  const texUsage = new Map();
  for (const pass of passes) {
    for (const unit of pass.inputUnits) {
      if (!texUsage.has(unit)) texUsage.set(unit, []);
      texUsage.get(unit).push(pass.id);
    }
  }

  const textureUnits = [...rawTextures]
    .map((t, idx) => {
      if (!t || typeof t !== 'object' || Array.isArray(t)) {
        throw new Error(`Invalid texture unit entry at index ${idx} in ${GRAPH_MODULE_REL} (expected object)`);
      }
      return {
        unit: t.unit,
        scope: t.scope ?? '',
        canonicalResource: t.canonicalResource ?? '',
        samplerTypes: Array.isArray(t.samplerTypes) ? [...t.samplerTypes] : [],
        notes: t.notes ?? '',
        usedByPasses: texUsage.get(t.unit) ?? [],
      };
    })
    .sort((a, b) => (a.unit ?? 0) - (b.unit ?? 0));

  // UBO slot grouping across 0..(maxUboBindings - 1).
  const maxUboSlots = Number.isInteger(mod.MAX_UBO_BINDINGS)
    ? mod.MAX_UBO_BINDINGS
    : Number.isInteger(hw.maxUboBindingsWebgl2Min)
      ? hw.maxUboBindingsWebgl2Min
      : 24;
  if (maxUboSlots < 0 || maxUboSlots > 4096) {
    throw new Error(`Invalid UBO slot limit (${maxUboSlots}) in ${GRAPH_MODULE_REL}`);
  }
  const dedicatedSlots = Array.isArray(mod.DEDICATED_UBO_SLOTS)
    ? [...mod.DEDICATED_UBO_SLOTS].sort((a, b) => a - b)
    : [];
  const dedicatedV2Slots = Array.isArray(mod.DEDICATED_UBO_SLOTS_V2)
    ? [...mod.DEDICATED_UBO_SLOTS_V2].sort((a, b) => a - b)
    : [];
  const dedicatedV4Slots = Array.isArray(mod.DEDICATED_UBO_SLOTS_V4)
    ? [...mod.DEDICATED_UBO_SLOTS_V4].sort((a, b) => a - b)
    : [];
  const stageDisjointSlots = Array.isArray(mod.STAGE_DISJOINT_UBO_SLOTS)
    ? [...mod.STAGE_DISJOINT_UBO_SLOTS].sort((a, b) => a - b)
    : [];
  const reservedSlots = Array.isArray(mod.RESERVED_UBO_SLOTS)
    ? [...mod.RESERVED_UBO_SLOTS].sort((a, b) => a - b)
    : [];

  const blocksBySlot = new Map();
  let activeUboBlocks = 0;
  let reservedUboBlocks = 0;
  let activeUboBytes = 0;
  for (let idx = 0; idx < rawUbos.length; idx++) {
    const entry = rawUbos[idx];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Invalid UBO binding entry at index ${idx} in ${GRAPH_MODULE_REL} (expected object)`);
    }
    const slot = entry.binding;
    if (!blocksBySlot.has(slot)) blocksBySlot.set(slot, []);
    const sizeBytes = safeNonNegInt(entry.sizeBytes, 0);
    const block = {
      blockName: entry.blockName ?? '',
      ownerModule: entry.ownerModule ?? '',
      origin: entry.origin ?? '',
      status: entry.status ?? 'active',
      aliasingMode: entry.aliasingMode ?? 'dedicated',
      declarationStatus: entry.declarationStatus ?? '',
      layout: entry.layout ?? 'std140',
      sizeBytes,
      vec4Slots: safeNonNegInt(entry.vec4Slots, 0),
      passes: Array.isArray(entry.passes) ? [...entry.passes].sort(compareStrings) : null,
    };
    blocksBySlot.get(slot).push(block);
    if (block.status === 'active') {
      activeUboBlocks += 1;
      activeUboBytes += block.sizeBytes;
    } else {
      reservedUboBlocks += 1;
    }
  }

  const uboSlotList = [];
  for (let s = 0; s < maxUboSlots; s++) {
    const blocks = (blocksBySlot.get(s) ?? []).sort((a, b) =>
      compareStrings(a.blockName, b.blockName),
    );
    let mode = 'unused';
    if (blocks.length > 0) {
      if (blocks.every((b) => b.aliasingMode === 'stage_disjoint')) mode = 'stage_disjoint';
      else if (blocks.every((b) => b.aliasingMode === 'dedicated')) mode = 'dedicated';
      else mode = 'mixed';
    } else if (reservedSlots.includes(s)) {
      mode = 'reserved';
    }
    uboSlotList.push({
      binding: s,
      mode,
      blockCount: blocks.length,
      totalBytes: safeNonNegInt(blocks.reduce((sum, b) => sum + b.sizeBytes, 0), 0),
      blocks,
    });
  }

  // VRAM tiers ordered canonically: 1080p, 1440p, 4k, then any extras sorted.
  const vramMap = rawVram && typeof rawVram === 'object' && !Array.isArray(rawVram) ? rawVram : {};
  const allPresetKeys = Object.keys(vramMap).sort((a, b) => {
    const ia = VALID_PRESETS.indexOf(a);
    const ib = VALID_PRESETS.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return compareStrings(a, b);
  });

  let selectedKeys = allPresetKeys;
  if (preset !== null) {
    if (!Object.prototype.hasOwnProperty.call(vramMap, preset)) {
      throw new Error(`VRAM preset "${preset}" not found in ${GRAPH_MODULE_REL}`);
    }
    selectedKeys = [preset];
  }

  const vramTiers = selectedKeys.map((key) => summarizeVramTier(key, vramMap[key] ?? {}));
  const requiredPasses = passes.filter((p) => !p.optional).length;
  const optionalPasses = passes.length - requiredPasses;
  const passLocalTexUnits = textureUnits.filter((t) => t.scope === 'pass_local').length;
  const globalBusTexUnits = textureUnits.filter((t) => t.scope === 'global_bus').length;
  const uboSlotsUsed = uboSlotList.filter((s) => s.blockCount > 0).length;

  return {
    schemaVersion: mod.RENDER_GRAPH_V4_SCHEMA_VERSION ?? graph.schemaVersion ?? null,
    worker: mod.RENDER_GRAPH_V4_WORKER ?? graph.worker ?? null,
    targetApi: mod.RENDER_GRAPH_V4_TARGET_API ?? graph.targetApi ?? null,
    supersedes: mod.RENDER_GRAPH_V4_SUPERSEDES ?? graph.supersedes ?? null,
    sourceSha256: mod.RENDER_GRAPH_V4_SOURCE_SHA256 ?? graph.sourceSha256 ?? null,
    modulePath: GRAPH_MODULE_REL,
    moduleBytes: meta.bytes ?? null,
    moduleSha256: meta.sha256 ?? null,
    exportCount: meta.exportCount ?? null,
    preset,
    checkMode: Boolean(check),
    checkPassed,
    validation: {
      ok: validationOk,
      errorCount: validationErrors.length,
      warningCount: validationWarnings.length,
      errors: validationErrors,
      warnings: validationWarnings,
      topologicalOrder,
      stats: validationStats,
    },
    totals: {
      completedModules: totalsRaw.totalCompletedModules ?? moduleIds.length,
      reservedModules: reservedModules.length,
      passes: passes.length,
      requiredPasses,
      optionalPasses,
      textureUnits: textureUnits.length,
      passLocalTextureUnits: passLocalTexUnits,
      globalBusTextureUnits: globalBusTexUnits,
      uboSlotLimit: maxUboSlots,
      uboSlotsUsed,
      dedicatedUboSlots: dedicatedSlots.length,
      stageDisjointUboSlots: stageDisjointSlots.length,
      reservedUboSlots: reservedSlots.length,
      activeUboBlocks,
      reservedUboBlocks,
      activeUboBytes,
      totalFilesHashed: totalsRaw.totalFilesHashed ?? null,
      totalFileBytes: totalsRaw.totalFileBytes ?? null,
      totalGlslangChecks: totalsRaw.totalGlslangChecks ?? null,
      totalGlslangCompiles: totalsRaw.totalGlslangCompiles ?? null,
      totalGlslangLinks: totalsRaw.totalGlslangLinks ?? null,
    },
    passes,
    textureUnits,
    uboSlots: {
      dedicated: dedicatedSlots,
      dedicatedV2: dedicatedV2Slots,
      dedicatedV4: dedicatedV4Slots,
      stageDisjoint: stageDisjointSlots,
      reserved: reservedSlots,
      slots: uboSlotList,
    },
    vram: {
      presetCount: allPresetKeys.length,
      selectedPreset: preset,
      tiers: vramTiers,
      iblTierNotes: mod.VRAM_IBL_TIER_NOTES_E5_54_V4 ?? graph.vramIblTierNotesE554 ?? null,
    },
  };
}

export async function summarizeRenderGraph(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('Options must be an object');
  }
  const { root = DEFAULT_ROOT, preset = null, check = false } = options;
  if (typeof root !== 'string' || !root || root.includes('\0')) {
    throw new Error('Invalid root directory');
  }
  const resolvedRoot = resolve(root);
  let realRoot;
  try {
    realRoot = realpathSync(resolvedRoot);
    if (!statSync(realRoot).isDirectory()) {
      throw new Error(`Missing ${GRAPH_MODULE_REL}`);
    }
  } catch {
    throw new Error(`Missing ${GRAPH_MODULE_REL}`);
  }
  const { path: cur } = resolveGraphPathNoSymlink(realRoot);
  let raw;
  let mod;
  try {
    const realFull = realpathSync(cur);
    if (escapesBase(realRoot, realFull)) {
      throw new Error(`${GRAPH_MODULE_REL} escapes repository root`);
    }
    const readResult = readRegularBuffer(realFull, MAX_MODULE_BYTES);
    raw = readResult.buf;
    const post = resolveGraphPathNoSymlink(realRoot);
    const postReal = realpathSync(post.path);
    if (post.stat.isSymbolicLink() || !post.stat.isFile() || escapesBase(realRoot, postReal) || postReal !== realFull) {
      throw new Error(`${GRAPH_MODULE_REL} must not traverse symlinks`);
    }
    if (fileStamp(post.stat) !== readResult.stamp) {
      throw new Error(`${GRAPH_MODULE_REL} changed while reading`);
    }
    mod = await import(pathToFileURL(realFull).href);
  } catch (err) {
    throw scrubRootError(err, realRoot, resolvedRoot);
  }
  const exportCount = Object.keys(mod).length;
  try {
    return buildSummaryFromModule(
      mod,
      { bytes: raw.byteLength, sha256: sha256Hex(raw), exportCount },
      { preset, check },
    );
  } catch (err) {
    throw scrubRootError(err, realRoot, resolvedRoot);
  }
}

export function formatMarkdown(summary) {
  const lines = [];
  const t = summary.totals;
  const v = summary.validation;

  lines.push('# Render Graph v4 Summary');
  lines.push('');
  lines.push(`- **Schema:** \`${summary.schemaVersion ?? 'unknown'}\` (worker \`${summary.worker ?? 'unknown'}\`, target \`${summary.targetApi ?? 'unknown'}\`)`);
  lines.push(`- **Module:** \`${summary.modulePath}\`${summary.moduleBytes !== null ? ` (${summary.moduleBytes} B, ${summary.exportCount ?? '?'} exports` : ''}${summary.moduleSha256 ? `, sha256:\`${summary.moduleSha256.slice(0, 12)}\`` : ''}${summary.moduleBytes !== null ? ')' : ''}`);
  if (summary.sourceSha256) {
    lines.push(`- **Source SHA-256:** \`${summary.sourceSha256}\``);
  }
  lines.push(`- **Modules:** ${t.completedModules} completed, ${t.reservedModules} reserved`);
  if (t.totalGlslangChecks !== null) {
    lines.push(`- **Shader Verification:** ${t.totalGlslangChecks} glslang checks (${t.totalGlslangCompiles} compiles, ${t.totalGlslangLinks} links)`);
  }
  lines.push(`- **validateGraphV4():** \`${v.ok ? 'PASS' : 'FAIL'}\` (${v.errorCount} error(s), ${v.warningCount} warning(s), ${v.topologicalOrder.length} topo pass(es))`);
  if (summary.checkMode) {
    lines.push(`- **Check Gate:** \`${summary.checkPassed ? 'PASS' : 'FAIL'}\` (requires \`ok === true && warnings.length === 0\`)`);
  }
  if (summary.preset) {
    lines.push(`- **Preset Filter:** \`${summary.preset}\``);
  }
  lines.push('');

  if (v.errors.length > 0 || v.warnings.length > 0) {
    lines.push('## Validation Issues');
    lines.push('');
    for (const err of v.errors) {
      lines.push(`- **ERROR**${err?.code ? ` (\`${safeText(err.code)}\`)` : ''}: ${safeIssueText(err)}`);
    }
    for (const warn of v.warnings) {
      lines.push(`- **WARN**${warn?.code ? ` (\`${safeText(warn.code)}\`)` : ''}: ${safeIssueText(warn)}`);
    }
    lines.push('');
  }

  lines.push(`## Passes (${t.passes} total — ${t.requiredPasses} required, ${t.optionalPasses} optional)`);
  lines.push('');
  lines.push('| Order | Pass ID | Opt | Resolution | Tex Units | UBO Slots | UBO Blocks | Depends On |');
  lines.push('| ---: | --- | :---: | --- | --- | --- | --- | --- |');
  for (const p of summary.passes) {
    const texStr = p.inputUnits.length > 0 ? p.inputUnits.join(', ') : '-';
    const uboSlotStr = p.ubos.length > 0 ? p.ubos.join(', ') : '-';
    const uboBlockStr = p.uboBlocks.length > 0 ? p.uboBlocks.join(', ') : '-';
    const depStr = p.dependsOn.length > 0 ? p.dependsOn.join(', ') : '-';
    lines.push(
      `| ${p.order ?? '-'} | \`${p.id}\` | ${p.optional ? 'yes' : 'no'} | ${p.resolution || '-'} | ${texStr} | ${uboSlotStr} | ${uboBlockStr} | ${depStr} |`,
    );
  }
  lines.push('');

  lines.push(`## Texture Units (${t.textureUnits} — ${t.passLocalTextureUnits} pass-local, ${t.globalBusTextureUnits} global bus)`);
  lines.push('');
  lines.push('| Unit | Scope | Canonical Resource | Sampler Types | Used By (count) |');
  lines.push('| ---: | --- | --- | --- | --- |');
  for (const tu of summary.textureUnits) {
    const used = tu.usedByPasses.length > 0 ? `${tu.usedByPasses.length}: ${tu.usedByPasses.join(', ')}` : '0';
    lines.push(
      `| ${tu.unit} | \`${tu.scope}\` | \`${tu.canonicalResource}\` | \`${tu.samplerTypes.join(' \\| ')}\` | ${used} |`,
    );
  }
  lines.push('');

  lines.push(`## UBO Slots (${t.uboSlotsUsed}/${t.uboSlotLimit} used — ${t.activeUboBlocks} active blocks, ${t.activeUboBytes} B, ${t.reservedUboBlocks} reserved)`);
  lines.push('');
  lines.push(`- Dedicated v2: \`${formatRangeList(summary.uboSlots.dedicatedV2)}\``);
  lines.push(`- Dedicated v4: \`${formatRangeList(summary.uboSlots.dedicatedV4)}\``);
  lines.push(`- Stage-disjoint: \`${formatRangeList(summary.uboSlots.stageDisjoint)}\``);
  lines.push(`- Reserved: \`${formatRangeList(summary.uboSlots.reserved)}\``);
  lines.push('');
  lines.push('| Slot | Mode | Blocks | Total Bytes | Block Names (size B) |');
  lines.push('| ---: | --- | ---: | ---: | --- |');
  for (const slot of summary.uboSlots.slots) {
    const details = slot.blocks.length > 0
      ? slot.blocks.map((b) => `\`${b.blockName}\` (${b.sizeBytes})`).join(', ')
      : '-';
    lines.push(`| ${slot.binding} | \`${slot.mode}\` | ${slot.blockCount} | ${slot.totalBytes} | ${details} |`);
  }
  lines.push('');

  const presetLabel = summary.preset ? `preset: ${summary.preset}` : `${summary.vram.tiers.length} presets`;
  lines.push(`## VRAM Budgets (${presetLabel})`);
  lines.push('');
  lines.push('| Preset | Resolution | Core HDR (MiB) | Opt v2 (MiB) | Opt v3 RT (MiB) | Opt v3 Asset (MiB) | Opt v4 IBL (MiB) | Full v4 (MiB) | Targets |');
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const vt of summary.vram.tiers) {
    const res = vt.width && vt.height ? `${vt.width}x${vt.height}` : '-';
    lines.push(
      `| \`${vt.preset}\` | ${res} | ${formatNumber(vt.coreHdrMib)} | ${formatNumber(vt.optionalV2NextgenMib)} | ${formatNumber(vt.optionalV3RtMib)} | ${formatNumber(vt.optionalV3AssetMib)} | ${formatNumber(vt.optionalV4IblMib)} | ${formatNumber(vt.totalFullV4Mib)} | ${vt.targetCount} |`,
    );
  }
  lines.push('');

  if (summary.preset && summary.vram.tiers.length === 1) {
    const vt = summary.vram.tiers[0];
    lines.push(`### VRAM Tier Breakdown (\`${vt.preset}\`)`);
    lines.push('');
    lines.push('| Tier | Targets | Bytes | MiB |');
    lines.push('| --- | ---: | ---: | ---: |');
    for (const [tierName, info] of Object.entries(vt.byTier)) {
      lines.push(`| \`${tierName}\` | ${info.count} | ${info.bytes} | ${formatNumber(info.mib)} |`);
    }
    lines.push('');
    lines.push(`### Render Targets (\`${vt.preset}\` — ${vt.targetCount} targets)`);
    lines.push('');
    lines.push('| Name | Tier | Dimensions | Format | Bytes | MiB | Origin |');
    lines.push('| --- | --- | --- | --- | ---: | ---: | --- |');
    for (const target of vt.targets) {
      lines.push(
        `| \`${target.name}\` | \`${target.tier}\` | ${target.dims || '-'} | \`${target.format || '-'}\` | ${target.bytes} | ${formatNumber(target.mib)} | \`${target.origin || '-'}\` |`,
      );
    }
    lines.push('');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

export async function main(argv = process.argv.slice(2), io = { stdout: process.stdout, stderr: process.stderr }) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    io.stderr.write(`${redactSecrets(err?.message ?? err)}\n`);
    return 2;
  }
  if (opts.help) {
    io.stdout.write(USAGE);
    return 0;
  }
  let summary;
  try {
    summary = await summarizeRenderGraph({
      root: opts.root,
      preset: opts.preset,
      check: opts.check,
    });
  } catch (err) {
    const message = scrubPaths(err instanceof Error ? err.message : err, opts.root);
    if (opts.json) {
      io.stdout.write(`${JSON.stringify({ ok: false, checkPassed: false, error: message }, null, 2)}\n`);
    } else {
      io.stderr.write(`ERROR: ${message}\n`);
    }
    return 1;
  }
  try {
    if (opts.json) {
      io.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    } else {
      io.stdout.write(formatMarkdown(summary));
    }
  } catch (err) {
    const message = scrubPaths(err instanceof Error ? err.message : err, opts.root);
    if (opts.json) {
      io.stdout.write(`${JSON.stringify({ ok: false, checkPassed: false, error: message }, null, 2)}\n`);
    } else {
      io.stderr.write(`ERROR: ${message}\n`);
    }
    return 1;
  }
  if (opts.check) {
    return summary.checkPassed ? 0 : 1;
  }
  return 0;
}

const isMain = import.meta.main ?? (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isMain) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`ERROR: ${redactSecrets(err instanceof Error ? err.message : err)}\n`);
      process.exitCode = 1;
    },
  );
}
