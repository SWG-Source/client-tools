// Only check() performs I/O after startup. The catalog host receives a bare
// GET, never a gateway request, player identifier, installed list or profile.
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { stable, validateUpgrade } from '../public/outpost/model.mjs';
import { checkFileIndex } from './registry-files.mjs';
import { parseData } from '../public/outpost/parse.mjs';
import { fingerprint, readCatalog, readPublicKey, verifyEnvelope } from './host/sign.mjs';

const MAX_BYTES = 2 * 1024 * 1024;
const failures = {
  network: 'The catalog did not respond with a complete file within the size and time limits.',
  invalid: 'The catalog or its signature could not be verified.',
  history: 'The catalog would roll back or change published content.'
};

function settings() {
  const raw = process.env.SWG_OUTPOST_CATALOG_URL;
  const path = process.env.SWG_OUTPOST_PUBLIC_KEY;
  const index = process.env.SWG_OUTPOST_FILE_INDEX_URL;
  if (!raw && !path && !index) return {};
  try {
    // Match the literal authority before URL normalization. In particular,
    // reject empty user info and alternate spellings of the loopback IP.
    const url = new URL(raw);
    const https = /^https:\/\/[^/?#@]+(?:[/?]|$)/i.test(raw) && url.protocol === 'https:';
    const local = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\//.test(raw) &&
      url.protocol === 'http:' && url.hostname === '127.0.0.1';
    if ((!https && !local) || /[\\#\s\p{Cc}]/u.test(raw) || url.username || url.password || url.port === '0')
      throw new Error();
    const key = readPublicKey(path);
    const files = index ? new URL(index) : null;
    if (files && (files.origin !== url.origin || files.username || files.password || files.hash ||
        files.href === url.href || /[\\#@\s\p{Cc}]/u.test(index))) throw new Error();
    return { url, key, files, keyId: fingerprint(key) };
  } catch {
    return { error: 'Check the catalog address and trusted public key, then restart the gateway.' };
  }
}

async function download(url) {
  // The native clients do not follow redirects or transparently decompress
  // replies. Apply one deadline across DNS, connection and the entire body.
  const get = url.protocol === 'https:' ? httpsGet : httpGet;
  const response = await new Promise((resolve, reject) => {
    get(url, {
      agent: false, rejectUnauthorized: true, signal: AbortSignal.timeout(10_000),
      headers: { Accept: 'application/json', 'Accept-Encoding': 'identity' }
    }, resolve).once('error', reject).once('close', () => reject(new Error()));
  });
  try {
    const encoding = response.headers['content-encoding'];
    if (response.statusCode !== 200 || (encoding && encoding !== 'identity') ||
        Number(response.headers['content-length']) > MAX_BYTES) throw new Error();
    const chunks = [];
    let used = 0;
    for await (const chunk of response) {
      if (chunk.length > MAX_BYTES - used) throw new Error();
      chunks.push(chunk);
      used += chunk.length;
    }
    if (!response.complete) throw new Error();
    return Buffer.concat(chunks, used);
  } finally {
    response.destroy();
  }
}

function timestamp(value) {
  return typeof value === 'string' && value.length === 24 && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value ? value : null;
}

const decode = bytes => parseData(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
const fileFailure = 'Could not verify this release’s file index. Check again after the publisher has updated both files.';

function protectPins(previous, next) {
  if (!previous) return;
  if (previous.sequence === next.sequence && stable(previous) !== stable(next)) throw new Error();
  const key = row => [row.kind, row.id, row.version].join('\0');
  const rows = new Map(next.files.map(row => [key(row), row]));
  for (const old of previous.files) {
    const replacement = rows.get(key(old));
    if (!replacement || stable(old) !== stable(replacement)) throw new Error();
  }
}

export function createFeed(descriptor, bundled = readCatalog()) {
  const { url, key, keyId, files, error } = descriptor ?? settings();

  // The library reads a fresh SQLite snapshot for each operation and
  // replaces a whole record on refresh. Reuse verification within a single
  // snapshot without retaining old catalogs across revisions.
  const inspected = new WeakMap();
  function inspect(saved) {
    if (!saved || typeof saved !== 'object') return verifySaved(saved);
    if (!inspected.has(saved)) inspected.set(saved, verifySaved(saved));
    return inspected.get(saved);
  }

  function verifySaved(saved) {
    if (!key) return { blocked: true, error };
    if (saved == null) return {};
    const failure = typeof saved.failure === 'string' && Object.hasOwn(failures, saved.failure)
      ? failures[saved.failure] : null;
    // An unsuccessful first request must not pin a mistyped public key.
    if (saved.envelope === null && saved.keyId === null && failure) return { error: failure };
    if (saved.keyId !== keyId)
      return { blocked: true, error: 'Restore the public key used for the saved catalog and restart the gateway.' };
    let previous;
    try {
      previous = verifyEnvelope(saved.envelope, key);
    } catch {
      return { blocked: true, repairable: true,
        error: 'The saved catalog failed verification. Review a fresh download from the configured publisher or restore a trusted backup.' };
    }
    // A client upgrade can ship a newer baseline. Retain the authenticated
    // history even when it can no longer supply the displayed catalog.
    try {
      validateUpgrade(bundled, previous);
    } catch {
      return { previous, error: saved.fileFailure
        ? 'The new catalog needs its matching verified file index. Check again when both are available.'
        : 'Check for a catalog compatible with this Web Client.' };
    }
    return { previous, current: previous, error: failure };
  }

  function describe(saved) {
    const state = inspect(saved);
    const configured = !state.blocked;
    const checkedAt = configured ? timestamp(saved?.checkedAt) : null;
    if (state.error) {
      const fallback = state.current ? 'Showing the last verified catalog.' :
        descriptor && !descriptor.official ? 'No verified listings are available from this publisher.' : 'Showing the bundled catalog.';
      return { configured, status: 'offline', checkedAt, repairable: !!state.repairable, error: `${state.error} ${fallback}` };
    }
    return { configured, status: !configured ? 'bundled' : state.current ? 'current' : 'unchecked', checkedAt };
  }

  function catalog(saved) {
    // Local imports must never become part of either trusted baseline.
    return structuredClone(inspect(saved).current ?? bundled);
  }

  function records(saved, current) {
    if (!files || !current || !saved?.fileEnvelope) return null;
    try { return checkFileIndex(saved.fileEnvelope, key, current); }
    catch { return null; }
  }

  // A stale or unreadable index can never authorize a download. It also
  // cannot make a bundled catalog or an existing library disappear.
  function publication(saved) {
    const { current } = inspect(saved);
    const index = records(saved, current);
    return { current, index, fileError: files && (saved?.fileFailure || (current && !index)) ? fileFailure : null };
  }

  async function check(saved, repair = false) {
    const state = inspect(saved);
    // Explicit recovery is limited to an unreadable cache for this same
    // configured publisher. Never replace history on a failed download.
    if (state.blocked && !(repair && state.repairable)) return saved ?? null;
    let failure = 'network';
    try {
      const [bytes, indexBytes] = await Promise.all([download(url), files ? download(files).catch(() => null) : null]);
      failure = 'invalid';
      const envelope = decode(bytes);
      const next = verifyEnvelope(envelope, key);
      failure = 'history';
      validateUpgrade(bundled, next);
      if (state.previous) validateUpgrade(state.previous, next);
      const checkedAt = new Date().toISOString();
      const accepted = { keyId, envelope, checkedAt, verifiedAt: checkedAt, failure: null };
      if (!files) return accepted;
      const previous = records(saved, state.previous);
      try {
        const fileEnvelope = decode(indexBytes);
        const index = checkFileIndex(fileEnvelope, key, next);
        protectPins(previous, index);
        return { ...accepted, fileEnvelope };
      } catch {
        // Two raw GitHub URLs can switch at different times. Retain the
        // authenticated pair, and never pair a new feed with an old index.
        if (previous) return { ...saved, checkedAt, fileFailure: true, failure: null };
        return { ...accepted, fileFailure: true };
      }
    } catch {
      // Never persist remote messages or pass through exceptions containing
      // addresses, filenames or untrusted listing text.
      const envelope = saved?.envelope ?? null;
      return { ...saved, keyId: envelope ? keyId : null, envelope, checkedAt: new Date().toISOString(), failure };
    }
  }

  const communityURL = descriptor ? descriptor.communityURL :
    key && url.pathname === '/outpost/v1/catalog.json' ? url.origin + '/outpost/' : undefined;
  return { describe, catalog, check, communityURL, publication, keyId, managed: !descriptor && !!(key || error),
    origin: descriptor?.origin ?? url?.origin };
}
