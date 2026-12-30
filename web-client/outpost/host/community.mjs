// Optional, catalog-host-only interactions. The game gateway never instantiates
// this module. No network requests, identifiers from the game or account login.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  compareVersions, validateCatalog, validateCollectionExport, validateProject,
} from '../../public/outpost/model.mjs';
import { parseData } from '../../public/outpost/parse.mjs';
import { openStore } from './community-store.mjs';

const PREFIX = '/outpost/community/';
const DAY = 86400000;
const WINDOW = 7;
const MAX_BODY = 8192;
const COOKIE_SECONDS = 365 * 86400;
const RELOAD = 'Reload this catalog and allow its first-party cookie before trying again.';

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function check(ok, status = 400, message = 'Check the listing and your selection.') {
  if (!ok) throw new RequestError(status, message);
}

function only(data, ...fields) {
  check(Object.keys(data).length === fields.length && fields.every(key => Object.hasOwn(data, key)));
}

function headers(res, status, type, size, name) {
  if (name) res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': size,
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
}

function reply(req, res, status, value, name) {
  const body = JSON.stringify(value);
  headers(res, status, 'application/json; charset=utf-8', Buffer.byteLength(body), name);
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function requestBody(req) {
  check(req.headersDistinct['content-type']?.length === 1 &&
    /^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type']) &&
    !req.headers['content-encoding'], 415, 'Send UTF-8 JSON.');
  const limit = bytes => check(bytes <= MAX_BODY, 413, 'Choose a smaller request.');
  limit(Number(req.headers['content-length'] ?? 0));
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    limit(bytes += chunk.length);
    chunks.push(chunk);
  }
  check(req.complete);
  let value;
  try { value = parseData(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new RequestError(400, 'Use a valid JSON object.'); }
  check(value && typeof value === 'object' && !Array.isArray(value));
  return value;
}

function readOrigin(origin) {
  let url;
  try { url = new URL(origin); } catch { /* handled below */ }
  if (!url || url.origin !== origin || !(url.protocol === 'https:' ||
      (url.protocol === 'http:' && url.hostname === '127.0.0.1')))
    throw new Error('Specify the exact HTTPS catalog origin without a trailing slash, or a loopback HTTP origin.');
  return url;
}

function equal(text, expected) {
  const bytes = Buffer.from(text || '');
  const right = Buffer.from(expected);
  return bytes.length === right.length && timingSafeEqual(bytes, right);
}

// One browser preference, not an identity claim. Use different keyed digests
// for cookie validation, CSRF, private votes, and one-day deduplication tags.
function sessions(store, site) {
  const secure = site.protocol === 'https:';
  const name = secure ? '__Host-Outpost' : 'OutpostLoopback' + (site.port || '80');
  const scope = secure ? 'Path=/; Secure' : 'Path=/outpost/community/';
  const derive = (...parts) => createHmac('sha256', store.secret).update(parts.join('\0')).digest();
  const mac = id => derive('cookie', id).toString('base64url');

  return (req, res, write) => {
    const cookies = (req.headers.cookie || '').split(';').map(s => s.trim()).filter(s => s.startsWith(name + '='));
    const value = cookies.length === 1 ? cookies[0].slice(name.length + 1) : '';
    const parts = /^(\d{10})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(value);
    const now = Math.floor(Date.now() / 1000);
    let id;
    if (parts && Number(parts[1]) > now && equal(parts[3], mac(parts[1] + '.' + parts[2]))) {
      id = parts[1] + '.' + parts[2];
    } else {
      check(!write, 403, RELOAD);
      id = (now + COOKIE_SECONDS) + '.' + randomBytes(32).toString('base64url');
      res.setHeader('Set-Cookie', `${name}=${id}.${mac(id)}; ${scope}; Max-Age=${COOKIE_SECONDS}; HttpOnly; SameSite=Strict`);
    }
    const token = derive('csrf', id).toString('base64url');
    if (write) check(req.headersDistinct['x-outpost-token']?.length === 1 &&
      equal(req.headers['x-outpost-token'], token), 403, RELOAD);
    return {
      token,
      visitor: derive('reaction', id),
      count(key, download) {
        const day = Math.floor(Date.now() / DAY);
        store.count(derive(download ? 'download' : 'refer', day, key, id), key, day, download);
      },
    };
  };
}

// Bound work and temporary state without retaining addresses or trusting
// proxy-supplied identities. A public reverse proxy can enforce tighter limits.
function limits() {
  let minute = -1, requests = 0, writes = 0;
  const browsers = new Map();
  return (visitor, write) => {
    const now = Math.floor(Date.now() / 60000);
    if (minute !== now) {
      minute = now;
      browsers.clear();
      requests = writes = 0;
    }
    const id = visitor.toString('base64url');
    const count = (browsers.get(id) ?? 0) + 1;
    check(++requests <= 3000 && (!write || ++writes <= 900) && count <= 120,
      429, 'Too many community requests. Try again in a minute.');
    browsers.set(id, count);
  };
}

function summary(store, listings, session) {
  const now = new Date();
  const day = Math.floor(now.getTime() / DAY);
  const rows = new Map(store.totals(session.visitor, day - WINDOW + 1, day).map(row => [row.listing, row]));
  const entries = {};
  for (const key of listings.keys()) {
    const row = rows.get(key);
    const recent = {
      ratings: row?.recentRatings ?? 0, endorsements: row?.recentEndorsements ?? 0,
      downloads: row?.recentDownloads ?? 0, referrals: row?.recentReferrals ?? 0,
    };
    entries[key] = {
      ratings: row?.ratings ?? 0, average: row?.ratings ? row.stars / row.ratings : null,
      endorsements: row?.endorsements ?? 0, downloads: row?.downloads ?? 0, referrals: row?.referrals ?? 0,
      recent, score: recent.downloads + 3 * recent.endorsements + 2 * recent.ratings,
      mine: { rating: row?.rating ?? null, endorsed: !!row?.endorsed },
    };
  }
  return { token: session.token, generatedAt: now.toISOString(), windowDays: WINDOW, entries };
}

function react(store, session, listing, data) {
  const { key, action, value } = data;
  if (action === 'refer') {
    only(data, 'key', 'action');
    check(!!listing.source);
    session.count(key, false);
    return;
  }
  only(data, 'key', 'action', 'value');
  if (action === 'rate') check(value === null || (Number.isInteger(value) && value >= 1 && value <= 5));
  else check(action === 'endorse' && typeof value === 'boolean');
  store.react(session.visitor, key, Math.floor(Date.now() / DAY), action, value);
}

function download(catalog, item, data) {
  if (data.key.startsWith('project/')) {
    only(data, 'key', 'version');
    const { version } = data;
    check(item.releases.some(row => row.manifest.version === version));
    const releases = item.releases.filter(row => compareVersions(row.manifest.version, version) <= 0);
    return { file: validateProject({ ...item, releases }), name: `${item.id}-${version}.project.json` };
  }
  check(data.key.startsWith('collection/'), 400, 'This listing has no hosted download.');
  only(data, 'key', 'revision', 'choices');
  const { revision, choices } = data;
  try {
    const file = validateCollectionExport({
      kind: 'outpost-collection', schema: 1, collection: item, revision, choices,
    }, catalog);
    return { file, name: `${item.id}.r${revision}.json` };
  } catch { throw new RequestError(400, 'Choose a published revision and its available extras.'); }
}

export function sendPlayerPart(req, res, attachment) {
  headers(res, 200, attachment.type, attachment.size, attachment.name);
  if (req.method === 'HEAD') res.end();
  else attachment.send(res);
}

function playerFile(player, data) {
  only(data, 'key', 'version', 'part');
  check(player && data.key === 'feature/' + player.info.id &&
    data.version === player.info.version && typeof data.part === 'string' &&
    Object.hasOwn(player.parts, data.part), 404, 'Reload the project to review the current player files.');
  return player.parts[data.part];
}

export function openCommunity({ catalog, path, origin, player }) {
  const site = readOrigin(origin);
  validateCatalog(catalog);
  const listings = new Map();
  for (const kind of ['project', 'collection', 'feature'])
    for (const item of catalog[kind + 's']) listings.set(kind + '/' + item.id, item);
  const store = openStore(path, site.origin);
  const sessionFor = sessions(store, site);
  const limit = limits();

  async function handle(req, res) {
    if (!req.url.startsWith(PREFIX)) return false;
    try {
      const route = req.url.slice(PREFIX.length);
      check(['state', 'action', 'download'].includes(route), 404, 'Unknown community route.');
      const write = route !== 'state';
      const method = write ? 'POST' : 'GET';
      if (req.method !== method) {
        res.setHeader('Allow', method);
        throw new RequestError(405, 'Method not allowed.');
      }
      const single = (header, expected) => req.headersDistinct[header]?.length === 1 && req.headers[header] === expected;
      check(single('host', site.host) &&
        ((!write && !req.headersDistinct.origin) || single('origin', site.origin)) &&
        (!req.headersDistinct['sec-fetch-site'] || single('sec-fetch-site', 'same-origin')) &&
        req.headers['sec-fetch-mode'] !== 'navigate', 403, 'Open the catalog on its own site.');
      const session = sessionFor(req, res, write);
      limit(session.visitor, write);
      if (write) {
        const data = await requestBody(req);
        const listing = listings.get(data.key);
        check(listing, 404, 'This listing is unavailable. Reload the catalog.');
        if (route === 'download') {
          const attachment = data.key.startsWith('feature/') ? playerFile(player, data) : null;
          const listingFile = attachment ? null : download(catalog, listing, data);
          // A finished response is a server transfer, not proof of an install.
          // Ignore a dropped connection. Read-only GETs never increment totals.
          if (!attachment || data.part === 'archive') res.once('finish', () => {
            if (req.aborted || !res.writableFinished || res.statusCode !== 200) return;
            try { session.count(data.key, true); }
            catch { console.warn('JAFFM Outpost could not record a completed transfer. Check the community database.'); }
          });
          if (attachment) sendPlayerPart(req, res, attachment);
          else reply(req, res, 200, listingFile.file, listingFile.name);
          return true;
        }
        react(store, session, listing, data);
      }
      reply(req, res, 200, summary(store, listings, session));
    } catch (error) {
      if (res.headersSent || req.aborted || res.destroyed) return true;
      if (!req.complete) {
        res.setHeader('Connection', 'close');
        req.resume();
      }
      if (error instanceof RequestError) {
        if (error.status === 429) res.setHeader('Retry-After', '60');
        reply(req, res, error.status, { error: error.message });
      } else reply(req, res, 503, { error: 'Community data is temporarily unavailable.' });
    }
    return true;
  }

  return { handle, close: store.close };
}
