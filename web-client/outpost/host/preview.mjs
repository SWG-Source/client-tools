// An opt-in, loopback-only review of owner-supplied display data. A signed
// catalog can identify a preview but cannot select a directory or any file.
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, realpathSync
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { assertId } from '../../public/outpost/model.mjs';
import { parseData } from '../../public/outpost/parse.mjs';

const MiB = 1024 * 1024;
const limits = { json: 5 * MiB, dds: 24 * MiB, webp: 3 * MiB };
const types = { json: 'application/json', dds: 'application/octet-stream', webp: 'image/webp' };
const prefix = '/outpost/preview-media/';
const decode = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

function check(value, message = 'Check the local preview index and media formats.') {
  if (!value) throw new Error(message);
}

function fields(value, required, optional = []) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    required.every(k => Object.hasOwn(value, k)) &&
    Object.keys(value).every(k => required.includes(k) || optional.includes(k)));
}

function privateDirectory(path) {
  check(typeof process.getuid === 'function' && constants.O_NOFOLLOW && isAbsolute(path),
    'Local previews require an absolute path on a system with POSIX file permissions.');
  const dir = realpathSync.native(path);
  const stat = lstatSync(dir);
  check(dir === resolve(path) && stat.isDirectory() && stat.uid === process.getuid() &&
    (stat.mode & 0o7777) === 0o700, 'Use a private, owned directory with mode 0700 and no links.');
  const web = resolve(import.meta.dirname, '../..');
  const source = existsSync(join(dirname(web), '.git')) ? dirname(web) : web;
  const rel = relative(realpathSync.native(source), dir);
  check(rel === '..' || rel.startsWith('..' + sep), 'Keep preview media outside the source tree.');
  return dir;
}

function read(path, limit) {
  const before = lstatSync(path, { bigint: true });
  const error = 'Choose regular, unlinked preview files with mode 0600, within the preview size limits.';
  check(before.isFile() && before.uid === BigInt(process.getuid()) && before.nlink === 1n &&
    (before.mode & 0o7777n) === 0o600n && before.size > 0n && before.size <= limit &&
    path === realpathSync.native(path), error);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const unchanged = () => {
      const now = fstatSync(fd, { bigint: true });
      check(now.isFile() && now.dev === before.dev && now.ino === before.ino &&
        now.nlink === 1n && now.size === before.size && now.mtimeNs === before.mtimeNs &&
        now.ctimeNs === before.ctimeNs, error);
    };
    unchanged();
    const bytes = Buffer.alloc(Number(before.size));
    for (let n = 0; n < bytes.length;) {
      const count = readSync(fd, bytes, n, bytes.length - n);
      check(count > 0, error);
      n += count;
    }
    unchanged();
    return bytes;
  } finally { closeSync(fd); }
}

// Only normalized display geometry may leave the host. Do not forward the
// original source document or accept a mesh with embedded material paths.
function geometry(bytes, count) {
  const parts = JSON.parse(decode(bytes));
  check(Array.isArray(parts) && parts.length && parts.length <= 256);
  for (const part of parts) {
    fields(part, ['v', 'i', 'texture'], ['light', 'cutout']);
    check(typeof part.texture === 'string' && /^[0-7]$/.test(part.texture) && Number(part.texture) < count);
    for (const key of ['light', 'cutout'])
      if (Object.hasOwn(part, key)) check(typeof part[key] === 'boolean');
    for (const [key, stride] of [['v', 24], ['i', 6]]) {
      check(typeof part[key] === 'string' && part[key].length);
      const data = Buffer.from(part[key], 'base64');
      check(data.length % stride === 0 && data.toString('base64') === part[key]);
    }
  }
  return Buffer.from(JSON.stringify(parts));
}

function snapshot(path, catalog) {
  const dir = privateDirectory(path);
  const index = parseData(decode(read(join(dir, 'index.json'), 64 * 1024)));
  fields(index, ['schema', 'previews']);
  check(index.schema === 1 && Array.isArray(index.previews) && index.previews.length &&
    index.previews.length <= 12);
  const allowed = new Set(catalog.previews?.map(item => item.id));
  const files = new Map();
  let remaining = 192 * MiB, subjects = 0;
  function load(name, ext, count = 0) {
    check(typeof name === 'string' && /^[a-z][a-z0-9-]{0,63}\.(json|dds|webp)$/.test(name) &&
      name !== 'index.json' && name.endsWith('.' + ext));
    const existing = files.get(name);
    if (existing) {
      check(existing.count === count);
      return existing;
    }
    let bytes = read(join(dir, name), Math.min(remaining, limits[ext]));
    remaining -= bytes.length;
    if (ext === 'json') bytes = geometry(bytes, count);
    if (ext === 'dds') check(bytes.length >= 128 && bytes.toString('latin1', 0, 4) === 'DDS ' &&
      bytes.readUInt32LE(4) === 124 && bytes.readUInt32LE(76) === 32 &&
      [12, 16].every(at => bytes.readUInt32LE(at) > 0 && bytes.readUInt32LE(at) <= 4096));
    if (ext === 'webp') check(bytes.length >= 20 && bytes.toString('latin1', 0, 4) === 'RIFF' &&
      bytes.toString('latin1', 8, 12) === 'WEBP' && bytes.readUInt32LE(4) + 8 === bytes.length);
    const resource = { bytes, type: types[ext], count, digest: createHash('sha256').update(bytes).digest() };
    files.set(name, resource);
    return resource;
  }
  for (const preview of index.previews) {
    fields(preview, ['id', 'subjects'], ['inventory']);
    if (Object.hasOwn(preview, 'inventory')) {
      const item = preview.inventory;
      const counts = ['packs', 'installedBytes', 'transferBytes', 'resources', 'meshes', 'skinned', 'textures', 'shaders'];
      fields(item, counts);
      check(counts.every(key => Number.isSafeInteger(item[key]) && item[key] >= 0) &&
        item.packs > 0 && item.installedBytes > 0 && item.resources > 0 &&
        item.meshes + item.skinned + item.textures + item.shaders <= item.resources,
        'Check the release inventory and unique path counts.');
    }
    check(allowed.delete(preview.id) && Array.isArray(preview.subjects) && preview.subjects.length &&
      (subjects += preview.subjects.length) <= 12, 'Match the catalog preview IDs and choose up to 12 subjects.');
    // Hash the served bytes once per file, then compose a fixed-width digest
    // for this preview in subject and slot order. Nothing is written to disk.
    const revision = createHash('sha256');
    function include(name, ext, count) {
      const resource = load(name, ext, count);
      revision.update(resource.digest);
      return resource.bytes;
    }
    const ids = new Set();
    for (const row of preview.subjects) {
      fields(row, ['id', 'title', 'parts', 'referenceParts', 'hd', 'originals'], ['normal', 'poster', 'note', 'camera']);
      if (Object.hasOwn(row, 'camera'))
        check(Array.isArray(row.camera) && row.camera.length === 2 && row.camera.every(Number.isFinite) &&
          Math.abs(row.camera[0]) <= 360 && Math.abs(row.camera[1]) <= 89);
      if (Object.hasOwn(row, 'note'))
        check(typeof row.note === 'string' && row.note.length <= 260 && !/[\p{Cc}\p{Cf}]/u.test(row.note));
      check(!ids.has(assertId(row.id)) && typeof row.title === 'string' && row.title.trim() === row.title &&
        row.title.length && row.title.length <= 96 && !/[\p{Cc}\p{Cf}]/u.test(row.title));
      ids.add(row.id);
      check(Array.isArray(row.originals) && row.originals.length && row.originals.length <= 8);
      include(row.parts, 'json', 1);
      include(row.referenceParts, 'json', row.originals.length);
      // Each diffuse slot is decoded separately, even for a repeated file.
      let texels = 0;
      for (const name of [row.hd, ...row.originals]) {
        const dds = include(name, 'dds');
        texels += dds.readUInt32LE(12) * dds.readUInt32LE(16);
        check(texels <= 32 * MiB, 'Choose smaller diffuse textures for this pair.');
      }
      if (Object.hasOwn(row, 'normal')) include(row.normal, 'dds');
      if (Object.hasOwn(row, 'poster')) include(row.poster, 'webp');
    }
    preview.contentRevision = revision.digest('hex');
  }
  return { info: index.previews, files };
}

export { read as readPrivate, privateDirectory as privateDir };

// Ship and HUD galleries supply validated, memory-backed files. All three
// galleries share the same loopback, origin and per-process cookie checks.
export function readPreviews(path, catalog, ...galleries) {
  let media;
  try {
    media = path ? snapshot(path, catalog) : { info: [], files: new Map() };
    for (const gallery of galleries) {
      for (const [file, resource] of gallery?.files ?? []) {
        check(!media.files.has(file), 'Choose distinct filenames across the local galleries.');
        media.files.set(file, resource);
      }
    }
  }
  catch (error) {
    if (error.code || error instanceof SyntaxError)
      throw new Error('Check the local preview directory and its index and media files.');
    throw error;
  }
  const key = randomBytes(32).toString('base64url');
  const cookie = req => 'OutpostPreview' + req.socket.localPort + '=' + key;
  return {
    info: media.info,
    permits(req) {
      const h = req.headersDistinct;
      const host = '127.0.0.1:' + req.socket.localPort;
      return req.socket.remoteAddress === '127.0.0.1' && req.socket.localAddress === '127.0.0.1' &&
        h.host?.length === 1 && req.headers.host === host &&
        (!h.origin || (h.origin.length === 1 && req.headers.origin === 'http://' + host)) &&
        !Object.keys(h).some(name => /^(?:forwarded$|via$|x-forwarded-|x-real-ip$|x-original-|proxy-|cf-)/.test(name));
    },
    handle(req, res, state, reply) {
      const route = req.url.split('?', 1)[0];
      if (route !== '/outpost/api/state' && !route.startsWith(prefix)) return false;
      const deny = () => { reply(req, res, 404, 'Not found.'); return true; };
      if (req.url !== route || req.headersDistinct['sec-fetch-site']?.length !== 1 ||
          req.headers['sec-fetch-site'] !== 'same-origin' || req.headers['sec-fetch-mode'] === 'navigate') return deny();
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      if (route === '/outpost/api/state') {
        res.setHeader('Set-Cookie', cookie(req) + '; Path=' + prefix + '; HttpOnly; SameSite=Strict');
        reply(req, res, 200, state, 'application/json');
        return true;
      }
      const file = media.files.get(route.slice(prefix.length));
      if (!file || !(req.headers.cookie || '').split(';').some(value => value.trim() === cookie(req))) return deny();
      res.writeHead(200, {
        'Content-Type': file.type, 'Content-Length': file.bytes.length,
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        'Referrer-Policy': 'no-referrer'
      });
      res.end(req.method === 'HEAD' ? undefined : file.bytes);
      return true;
    }
  };
}
