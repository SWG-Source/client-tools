import { timingSafeEqual } from 'node:crypto';
import { clientPaths, clientId, clientKit } from '../public/outpost/client.mjs';
import { inspectCoverage } from './coverage.mjs';
import { openLibrary } from './library.mjs';
import { UserError, requireState } from './storage.mjs';
import { serveSite } from './site.mjs';
import { parseData } from '../public/outpost/parse.mjs';

async function action(req) {
  const chunks = [];
  let count = 0;
  for await (const part of req) {
    count += part.length;
    requireState(count <= 2097152, 'Use a smaller package. The limit is 2 MiB.');
    chunks.push(part);
  }
  try {
    const data = parseData(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    if (!data || Array.isArray(data) || typeof data !== 'object') throw Error();
    return data;
  } catch { throw new UserError('Use a valid JAFFM Outpost JSON request.'); }
}

function matches(req, name, value) {
  return req.headersDistinct[name]?.length === 1 && req.headers[name] === value;
}

function authorized(req, origin, token) {
  const actual = Buffer.from(req.headers['x-outpost-token'] || '');
  const expected = Buffer.from(token);
  return matches(req, 'origin', origin) &&
    matches(req, 'content-type', 'application/json') &&
    req.headersDistinct['x-outpost-token']?.length === 1 &&
    actual.length === expected.length && timingSafeEqual(actual, expected);
}

// The gateway already checks loopback addresses and the exact Host header.
// This surface has its own nonce and never shares the launcher sign-in token.
export function createOutpost(options) {
  let library;
  try { library = openLibrary(options); }
  catch (error) {
    // Never prevent stock play because a private library is inaccessible.
    console.warn('JAFFM Outpost unavailable.', error instanceof UserError ? error.message : 'Check your private storage and catalog settings.');
  }
  async function handle(req, res, origin, json) {
    const path = req.url.split('?', 1)[0];
    try {
      if (await serveSite(req, res)) return;
      if (!path.startsWith('/outpost/api/')) return json(404, { error: 'Unknown resource.' });
      if (req.headers.origin !== undefined && !matches(req, 'origin', origin) ||
          req.headers['sec-fetch-site'] !== undefined && !matches(req, 'sec-fetch-site', 'same-origin') ||
          req.headers['sec-fetch-mode'] === 'navigate') return json(403, { error: 'Open Mods from the local start page.' });
      if (!library) return json(503, { error: 'JAFFM Outpost could not open the library. Check the gateway terminal and restart.' });
      if (req.method === 'GET' && req.url === '/outpost/api/summary') return json(200, library.summary());
      if (req.method === 'GET' && req.url === '/outpost/api/state') return json(200, await library.view());
      if (req.method === 'POST' && req.url === '/outpost/api/coverage') {
        if (!authorized(req, origin, library.token))
          return json(403, { error: 'Reload Mods before checking the game folder.' });
        const data = await action(req);
        requireState(data.id === clientId && data.kit === clientKit && Object.keys(data).length === 2,
          'Choose a supported set of client files.');
        const current = await options.context();
        requireState(current?.folder && current.edition === 'source', 'Select your patched client folder from the start page.');
        const result = await inspectCoverage(current, clientPaths);
        const after = await options.context();
        requireState(after?.folder === current.folder && after.dataFingerprint === current.dataFingerprint &&
          after.mode === current.mode && after.edition === current.edition &&
          after.selectedServer?.ip === current.selectedServer?.ip && after.selectedServer?.port === current.selectedServer?.port,
          'The selected game, server or file set changed during the check. Try again.');
        return json(200, result);
      }
      if (req.method === 'POST' && ['/outpost/api/download', '/outpost/api/registry-preview'].includes(req.url)) {
        if (!authorized(req, origin, library.token))
          return json(403, { error: 'Reload Mods before checking this publisher.' });
        const data = await action(req);
        if (req.url.endsWith('/registry-preview')) return json(200, library.preview(data));
        const transfer = new AbortController();
        res.once('close', () => transfer.abort());
        const { filename, bytes } = await library.download(data, transfer.signal);
        if (res.destroyed) return;
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8', 'Content-Length': bytes.length,
          'Content-Disposition': 'attachment; filename="' + filename + '"',
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'Referrer-Policy': 'no-referrer'
        });
        return res.end(bytes);
      }
      if (req.method === 'POST' && req.url === '/outpost/api/action') {
        if (!authorized(req, origin, library.token))
          return json(403, { error: 'Reload this page after restarting the gateway.' });
        return json(200, await library.act(await action(req)));
      }
      return json(404, { error: 'Unknown library action.' });
    } catch (error) {
      if (error instanceof UserError) return json(409, { error: error.message.slice(0, 600) });
      if (res.headersSent) return res.destroy();
      json(503, { error: 'Cannot read or save your library. Check the selected folder and free space, then reopen Mods.' });
    }
  }
  return { handle, hooks: library?.hooks };
}
