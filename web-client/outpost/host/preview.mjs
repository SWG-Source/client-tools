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
const limits = { json: 5 * MiB, dds: 24 * MiB, webp: 3 * MiB, jpg: 4 * MiB };
const types = { json: 'application/json', dds: 'application/octet-stream', webp: 'image/webp', jpg: 'image/jpeg' };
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

// Accept still frames with bounded decoded dimensions. A scene has equal-size
// windows. A small, declared vertical shift can compensate for player height.
// Surface maps of different resolutions share a single proportional crop.
function dimensions(bytes, ext) {
  if (ext === 'webp') {
    check(bytes.length >= 25 && bytes.toString('latin1', 0, 4) === 'RIFF' &&
      bytes.toString('latin1', 8, 12) === 'WEBP' && bytes.readUInt32LE(4) + 8 === bytes.length);
    const tag = bytes.toString('latin1', 12, 16);
    if (tag === 'VP8L') {
      check(bytes[20] === 0x2f);
      const packed = bytes.readUInt32LE(21);
      return [(packed & 16383) + 1, ((packed >>> 14) & 16383) + 1];
    }
    check(bytes.length >= 30);
    if (tag === 'VP8X') {
      check(!(bytes[20] & 2), 'Use a single still image.');
      return [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1];
    }
    check(tag === 'VP8 ' && bytes.readUIntLE(23, 3) === 0x2a019d);
    return [bytes.readUInt16LE(26) & 16383, bytes.readUInt16LE(28) & 16383];
  }
  check(bytes.length >= 16 && bytes.readUInt16BE(0) === 0xffd8 &&
    bytes.readUInt16BE(bytes.length - 2) === 0xffd9);
  for (let at = 2; at + 9 < bytes.length;) {
    const marker = bytes.readUInt16BE(at), length = bytes.readUInt16BE(at + 2);
    check((marker & 0xff00) === 0xff00 && length >= 2 && at + 2 + length <= bytes.length);
    if (marker === 0xffc0 || marker === 0xffc2) {
      check(length >= 8 && bytes[at + 4] === 8);
      return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)];
    }
    check(marker !== 0xffda && marker !== 0xffe1, 'Choose a game capture without personal metadata.');
    at += 2 + length;
  }
  throw Error('Choose a readable JPEG capture.');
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
    check(typeof name === 'string' && /^[a-z][a-z0-9-]{0,63}\.(json|dds|webp|jpg)$/.test(name) &&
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
    const resource = { bytes, type: types[ext], count, digest: createHash('sha256').update(bytes).digest() };
    if (ext === 'webp' || ext === 'jpg') {
      resource.size = dimensions(bytes, ext);
      check(resource.size.every(v => v >= 1 && v <= 4096) && resource.size[0] * resource.size[1] <= 9 * MiB);
    }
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
      const flat = row?.kind === 'scene' || row?.kind === 'surface';
      if (flat) fields(row, ['id', 'title', 'kind', 'original', 'hd'], ['frame', 'poster', 'note', 'hdOffsetY']);
      else fields(row, ['id', 'title', 'parts', 'referenceParts', 'hd', 'originals'],
        ['normal', 'poster', 'note', 'camera', 'layers', 'zoom']);
      if (Object.hasOwn(row, 'camera'))
        check(Array.isArray(row.camera) && row.camera.length === 2 && row.camera.every(Number.isFinite) &&
          Math.abs(row.camera[0]) <= 360 && Math.abs(row.camera[1]) <= 89);
      if (Object.hasOwn(row, 'note'))
        check(typeof row.note === 'string' && row.note.length <= 260 && !/[\p{Cc}\p{Cf}]/u.test(row.note));
      check(!ids.has(assertId(row.id)) && typeof row.title === 'string' && row.title.trim() === row.title &&
        row.title.length && row.title.length <= 96 && !/[\p{Cc}\p{Cf}]/u.test(row.title));
      ids.add(row.id);
      if (Object.hasOwn(row, 'poster'))
        include(row.poster, row.kind === 'scene' && row.poster === row.hd ? 'jpg' : 'webp');
      if (flat) {
        const ext = row.kind === 'scene' ? 'jpg' : 'webp';
        include(row.original, ext);
        include(row.hd, ext);
        const [w, h] = files.get(row.hd).size, [pw, ph] = files.get(row.original).size;
        check(w * ph === pw * h && (ext !== 'jpg' || w === pw), 'Use matching views for the comparison.');
        if (Object.hasOwn(row, 'frame')) {
          check(Array.isArray(row.frame) && row.frame.length === 4 && row.frame.every(Number.isSafeInteger));
          const [x, y, width, height] = row.frame;
          check(x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= w && y + height <= h);
          revision.update(JSON.stringify(row.frame));
        }
        if (Object.hasOwn(row, 'hdOffsetY')) {
          check(row.kind === 'scene' && row.frame && Number.isSafeInteger(row.hdOffsetY),
            'Use a whole-pixel vertical offset with a scene frame.');
          const [, y, , height] = row.frame;
          const top = y + row.hdOffsetY;
          check(Math.abs(row.hdOffsetY) <= Math.min(64, height * .08) && top >= 0 && top + height <= h,
            'Keep both frames inside their images and move the HD view by at most 64 pixels or 8% of the frame height.');
          revision.update('offset-y:' + row.hdOffsetY);
        }
        continue;
      }
      if (Object.hasOwn(row, 'zoom')) check(Number.isFinite(row.zoom) && row.zoom >= 1 && row.zoom <= 4);
      if (Object.hasOwn(row, 'layers')) check(Array.isArray(row.layers) && row.layers.length <= 7);
      const enhanced = [row.hd, ...(row.layers || [])];
      check(Array.isArray(row.originals) && row.originals.length && row.originals.length <= 8);
      include(row.parts, 'json', enhanced.length);
      include(row.referenceParts, 'json', row.originals.length);
      // Each diffuse slot is decoded separately, even for a repeated file.
      let texels = 0;
      for (const name of [...enhanced, ...row.originals]) {
        const dds = include(name, 'dds');
        texels += dds.readUInt32LE(12) * dds.readUInt32LE(16);
        check(texels <= 32 * MiB, 'Choose smaller diffuse textures for this pair.');
      }
      if (Object.hasOwn(row, 'normal')) include(row.normal, 'dds');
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
