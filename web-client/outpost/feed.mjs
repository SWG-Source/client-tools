// Only check() performs I/O after startup. The catalog host receives a bare
// GET, never a gateway request, player identifier, installed list or profile.
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { validateUpgrade } from '../public/outpost/model.mjs';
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
  if (!raw && !path) return {};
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
    return { url, key, keyId: fingerprint(key) };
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
    const bytes = Buffer.alloc(MAX_BYTES);
    let used = 0;
    for await (const chunk of response) {
      if (chunk.length > MAX_BYTES - used) throw new Error();
      used += chunk.copy(bytes, used);
    }
    if (!response.complete) throw new Error();
    return bytes.subarray(0, used);
  } finally {
    response.destroy();
  }
}

function timestamp(value) {
  return typeof value === 'string' && value.length === 24 && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value ? value : null;
}

export function createFeed() {
  const bundled = readCatalog();
  const { url, key, keyId, error } = settings();

  function inspect(saved) {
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
      return { previous, error: 'Check for a catalog compatible with this Web Client.' };
    }
    return { previous, current: previous, error: failure };
  }

  function describe(saved) {
    const state = inspect(saved);
    const configured = !state.blocked;
    const checkedAt = configured ? timestamp(saved?.checkedAt) : null;
    if (state.error) {
      const fallback = state.current ? 'Showing the last verified catalog.' : 'Showing the bundled catalog.';
      return { configured, status: 'offline', checkedAt, repairable: !!state.repairable, error: `${state.error} ${fallback}` };
    }
    return { configured, status: !configured ? 'bundled' : state.current ? 'current' : 'unchecked', checkedAt };
  }

  function catalog(saved) {
    // Local imports must never become part of either trusted baseline.
    return structuredClone(inspect(saved).current ?? bundled);
  }

  async function check(saved, repair = false) {
    const state = inspect(saved);
    // Explicit recovery is limited to an unreadable cache for this same
    // configured publisher. Never replace history on a failed download.
    if (state.blocked && !(repair && state.repairable)) return saved ?? null;
    let failure = 'network';
    try {
      const bytes = await download(url);
      failure = 'invalid';
      const envelope = parseData(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      const next = verifyEnvelope(envelope, key);
      failure = 'history';
      validateUpgrade(bundled, next);
      if (state.previous) validateUpgrade(state.previous, next);
      return { keyId, envelope, checkedAt: new Date().toISOString(), failure: null };
    } catch {
      // Never persist remote messages or pass through exceptions containing
      // addresses, filenames or untrusted listing text.
      const envelope = saved?.envelope ?? null;
      return { keyId: envelope ? keyId : null, envelope, checkedAt: new Date().toISOString(), failure };
    }
  }

  const communityURL = key && url.pathname === '/outpost/v1/catalog.json' ? url.origin + '/outpost/' : undefined;
  return { describe, catalog, check, communityURL };
}
