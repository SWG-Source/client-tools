// Standalone catalog with an optional community database. Never load the game gateway or its data.
import { createServer } from 'node:http';
import { checkFileIndex } from '../registry-files.mjs';
import { readPlayer } from './player.mjs';
import { readPreviews } from './preview.mjs';
import { readCaptures } from './captures.mjs';
import { openCommunity, sendPlayerPart } from './community.mjs';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import pkg from '../../package.json' with { type: 'json' };
import { stable, validateUpgrade } from '../../public/outpost/model.mjs';
import { checkUpdates } from '../../public/outpost/updates.mjs';
import { serveSite } from '../site.mjs';
import { fingerprint, parseHostOptions, readCatalog, readDocument, readEnvelope, readPublicKey } from './sign.mjs';

const HOST = '127.0.0.1';
const usage = `node outpost/host/serve.mjs [--port 8790] [--catalog SIGNED.json --public-key PUBLIC.pem [--files INDEX.json]]
  [--community DATABASE --origin ORIGIN] [--player-files DIRECTORY] [--local-previews DIRECTORY]
  [--local-ship KIT [--ship-props DIRECTORY] [--ship-posters DIRECTORY]]
  [--local-captures DIRECTORY]
Local previews, ship galleries and HUD captures are private to this computer.
Never forward their port or expose it through a proxy.`;

async function shipGallery(opts, catalog) {
  if (!opts['local-ship']) {
    if (opts['ship-props'] || opts['ship-posters']) throw new Error(usage);
    return null;
  }
  const { readShip } = await import('./ship.mjs');
  const ship = readShip(opts['local-ship'], opts['ship-props'], catalog);
  if (opts['ship-posters']) {
    const { privateDir, readPrivate } = await import('./preview.mjs');
    const dir = privateDir(opts['ship-posters']);
    ship.info.posters = {};
    for (const key of ['hull', 'cabin']) {
      const bytes = readPrivate(resolve(dir, key + '.webp'), 3 * 1024 * 1024);
      if (bytes.length < 20 || bytes.toString('latin1', 0, 4) !== 'RIFF' ||
          bytes.toString('latin1', 8, 12) !== 'WEBP' || bytes.readUInt32LE(4) + 8 !== bytes.length)
        throw new Error('The hull and cabin posters must both use WebP.');
      const file = 'ship-' + key + '.webp';
      ship.info.posters[key] = file;
      ship.files.set(file, { bytes, type: 'image/webp' });
    }
  }
  // Use the renderer already pinned by this Web Client. No CDN or extra
  // repository is involved, and a catalog without a ship needs no packages.
  for (const file of ['three.module.js', 'three.core.js']) {
    const src = new URL('../../node_modules/three/build/' + file, import.meta.url);
    const bytes = await readFile(src).catch(() => {
      throw new Error('Run npm ci in the Web Client folder before opening the local ship gallery.');
    });
    ship.files.set(file, { bytes, type: 'text/javascript' });
  }
  return ship;
}

async function snapshot(opts) {
  if (Boolean(opts.catalog) !== Boolean(opts['public-key']) || (opts.files && !opts.catalog)) throw new Error(usage);
  const key = opts.catalog ? readPublicKey(opts['public-key']) : null;
  const envelope = key ? readEnvelope(opts.catalog, key) : null;
  const bundled = readCatalog();
  const catalog = envelope ? envelope.catalog : bundled;
  if (envelope) {
    // Apply the same baseline as the receiving gateway before opening the
    // database or offering any file. A valid signature can outlive its build.
    try { validateUpgrade(bundled, catalog); }
    catch (error) {
      throw new Error(`Catalog ${catalog.sequence} is incompatible with bundled sequence ${bundled.sequence}. ${error.message} Publish an updated catalog or use the bundled one.`);
    }
  }
  const files = opts.files ? readDocument(opts.files) : null;
  if (opts.files) checkFileIndex(files, key, catalog);
  const player = opts['player-files'] ? await readPlayer(opts['player-files'], catalog) : null;
  const ship = await shipGallery(opts, catalog);
  const captures = opts['local-captures'] ? readCaptures(opts['local-captures'], catalog) : null;
  const previews = opts['local-previews'] || ship || captures
    ? readPreviews(opts['local-previews'], catalog, ship, captures) : null;
  const state = {
    ...(player && { player: player.info }),
    ...(previews && { localPreviews: previews.info }),
    ...(ship && { localShip: ship.info }),
    ...(captures && { localCaptures: captures.info }),
    mode: 'catalog', community: !!opts.community, catalog, profiles: [], selected: '', localIds: [], localCollectionIds: [],
    saved: [], following: [], seen: { projects: [], collections: [] }, clientVersion: pkg.version,
    feed: {
      configured: Boolean(key), status: key ? 'current' : 'bundled',
      checkedAt: key ? new Date().toISOString() : null
    },
    boot: {
      active: null, pending: null, previous: null, mode: 'none', available: false,
      reason: 'Open JAFFM Outpost in the local Web Client to apply a profile.'
    }
  };
  state.updates = checkUpdates(state);
  // A running host never rereads a changed catalog or starts serving a half-published release.
  return Object.freeze({
    previews,
    player: opts.community ? null : player,
    community: opts.community ? openCommunity({ catalog, path: opts.community, origin: opts.origin, player }) : null,
    sequence: catalog.sequence,
    fingerprint: key ? fingerprint(key) : null,
    state: JSON.stringify(state),
    files: files ? stable(files) : null,
    feed: envelope ? stable(envelope) : null
  });
}

function reply(req, res, code, body, type = 'text/plain') {
  res.writeHead(code, {
    'Content-Type': `${type}; charset=utf-8`,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function handle(req, res, data) {
  if (data.previews && !data.previews.permits(req)) return reply(req, res, 403, 'Local browser only.');
  if (data.community && req.url.startsWith('/outpost/community/') && await data.community.handle(req, res)) return;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return reply(req, res, 405, 'Read-only catalog.');
  }
  const path = req.url.split('?', 1)[0];
  if (data.previews?.handle(req, res, data.state, reply)) return;
  if (path.startsWith('/outpost/player/')) {
    // Only the named files from the in-memory snapshot are public. A stale
    // tab cannot accidentally download a file from a newer publication.
    const match = /^\/outpost\/player\/([0-9a-f]{64})\/([a-z]+)$/.exec(path);
    if (!data.player || !match || match[1] !== data.player.info.descriptorSha256 ||
        !Object.hasOwn(data.player.parts, match[2]))
      return reply(req, res, 404, 'Reload the galaxy page for the current package.');
    return sendPlayerPart(req, res, data.player.parts[match[2]]);
  }
  if (path === '/outpost/api/state') return reply(req, res, 200, data.state, 'application/json');
  if (path === '/outpost/v1/catalog.json' && data.feed)
    return reply(req, res, 200, data.feed, 'application/json');
  if (path === '/outpost/v1/files.json' && data.files)
    return reply(req, res, 200, data.files, 'application/json');
  if (path.startsWith('/outpost/api/') || path.startsWith('/outpost/v1/'))
    return reply(req, res, 404, 'Not found.');
  if (path === '/dds.js' || path === '/outpost' || path.startsWith('/outpost/')) {
    if (await serveSite(req, res)) return;
  }
  reply(req, res, 404, 'Not found.');
}

async function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) return console.log(usage);
  const opts = parseHostOptions(args, ['port', 'catalog', 'public-key', 'files', 'community', 'origin', 'player-files',
    'local-previews', 'local-ship', 'ship-props', 'ship-posters', 'local-captures']);
  const port = opts.port ?? '8790';
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)
    throw new Error('Use a port from 1 to 65535.');
  if (Boolean(opts.community) !== Boolean(opts.origin)) throw new Error(usage);
  const privateMedia = opts['local-previews'] || opts['local-ship'] || opts['local-captures'];
  if (privateMedia && opts.origin && opts.origin !== `http://${HOST}:${port}`)
    throw new Error('Local preview media requires the direct loopback origin. Disable all forwarding.');
  if (opts.origin?.startsWith('http:') && opts.origin !== `http://${HOST}:${port}`)
    throw new Error('The loopback community origin must match the host and port.');
  const data = await snapshot(opts);
  const server = createServer({ headersTimeout: 10000, requestTimeout: 15000 }, (req, res) => {
    handle(req, res, data).catch(() => {
      if (res.headersSent) res.destroy();
      else reply(req, res, 500, 'Catalog request failed.');
    });
  });
  server.once('close', () => data.community?.close());
  server.on('error', error => {
    console.error(`JAFFM Outpost could not listen on ${HOST}:${port} (${error.code}).`);
    process.exitCode = 1;
  });
  server.listen(Number(port), HOST, () => {
    console.log(`JAFFM Outpost catalog sequence ${data.sequence} at http://${HOST}:${port}/outpost/`);
    if (data.community) console.log('Community enabled at', opts.origin);
    if (data.player) console.log('Read-only player package enabled for', data.player.info.galaxy, data.player.info.version);
    if (data.previews) console.log('Private preview media enabled. Do not publish, proxy or forward this port.');
    console.log(data.fingerprint ? `Public key SHA-256 (SPKI DER) ${data.fingerprint}` :
      'Bundled catalog only. The signed update endpoint is disabled.');
  });
}

if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === import.meta.filename)) {
  try { await main(process.argv.slice(2)); }
  catch (error) {
    console.error(`JAFFM Outpost host failed to start. ${error.message}`);
    process.exitCode = 1;
  }
}
