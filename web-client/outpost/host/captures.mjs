// Only the operator chooses the capture directory. Neither the catalog nor
// the index provides filenames, URLs, or paths for the host to resolve.
import { join } from 'node:path';
import { parseData } from '../../public/outpost/parse.mjs';
import { privateDir, readPrivate } from './preview.mjs';

const MiB = 1024 * 1024;

function exact(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function caption(text, limit) {
  return typeof text === 'string' && text.length > 0 && text.length <= limit &&
    text.trim() === text && !/[<>\p{Cc}\p{Cf}]/u.test(text);
}

function still(bytes) {
  if (bytes.length < 26 || bytes.toString('latin1', 0, 4) !== 'RIFF' ||
      bytes.readUInt32LE(4) + 8 !== bytes.length || bytes.toString('latin1', 8, 12) !== 'WEBP') return false;
  const length = bytes.readUInt32LE(16);
  if (length + (length & 1) + 20 > bytes.length) return false;
  const type = bytes.toString('latin1', 12, 16);
  if (type === 'VP8L') return length >= 5 && bytes[20] === 0x2f;
  if (type === 'VP8 ') return length >= 10 && bytes.readUIntLE(23, 3) === 0x2a019d;
  return type === 'VP8X' && length === 10 && bytes.length > 38 && !(bytes[20] & 2);
}

export function readCaptures(path, catalog) {
  let dir;
  function read(name, limit) {
    try {
      dir ??= privateDir(path);
      return readPrivate(join(dir, name), limit);
    } catch (error) {
      if (!error.code) throw error;
      throw new Error('Check the private capture directory and ' + name + '.');
    }
  }
  const index = parseData(new TextDecoder('utf-8', { fatal: true }).decode(read('captures.json', 64 * 1024)));
  if (!exact(index, ['format', 'items']) || index.format !== 1 || !Array.isArray(index.items) ||
      !index.items.length || index.items.length > 36)
    throw new Error('Use capture format 1 with 1 to 36 items.');

  const files = new Map(), seen = new Set();
  let remaining = 36 * MiB;
  const info = index.items.map((entry, i) => {
    const number = i + 1;
    if (!exact(entry, ['project', 'version', 'feature', 'source', 'description']) ||
        !caption(entry.source, 120) || !caption(entry.description, 320))
      throw new Error('Check the fields and plain-text captions for capture ' + number + '.');
    const { project, version, feature } = entry;
    const listing = catalog.projects.find(item => item.id === project);
    const manifest = listing?.releases.find(item => item.manifest.version === version)?.manifest;
    if (manifest?.capability !== 'web.hud/1' || !manifest.features.includes(feature))
      throw new Error('Match capture ' + number + ' to a HUD project, version and feature in this catalog.');
    const key = JSON.stringify([project, version, feature]);
    if (seen.has(key)) throw new Error('Use only one capture per project, version and HUD feature.');
    seen.add(key);
    const item = { ...entry };
    for (const role of ['cover', 'original', 'enabled']) {
      const name = number + '-' + role + '.webp';
      const bytes = read(name, Math.min(2 * MiB, remaining));
      if (!still(bytes)) throw new Error('Use a still WebP image for ' + name + '.');
      remaining -= bytes.length;
      item[role] = 'capture-' + name;
      files.set(item[role], { bytes, type: 'image/webp' });
    }
    return item;
  });
  return { info, files };
}
