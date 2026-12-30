// Load one home operator's reviewed client package at startup. HTTP inputs
// can select exactly five named parts. No request ever reaches a filesystem.
import { createHash } from 'node:crypto';
import {
  closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, realpathSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseData } from '../../public/outpost/parse.mjs';
import { parseIff } from '../../public/outpost/tools/iff-format.mjs';
import { readStf } from '../../public/outpost/tools/stf-format.mjs';
import { readTreIndex, treLimits } from '../../public/outpost/tools/tre-format.mjs';
import index from '../../public/outpost/resources/kit-index.json' with { type: 'json' };

const MiB = 1024 * 1024;
const ARCHIVE = 'razor-crest-pob.tre';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function requireFile(ok, message) {
  if (!ok) throw new Error(message);
}

function directory(path) {
  requireFile(isAbsolute(path) && basename(path) === 'client' && lstatSync(path).isDirectory(),
    'Choose the absolute path to the generated client directory.');
  const dir = realpathSync.native(path);
  const web = resolve(import.meta.dirname, '../..');
  const source = existsSync(join(dirname(web), '.git')) ? dirname(web) : web;
  const rel = relative(realpathSync.native(source), dir);
  requireFile(basename(dir) === 'client' && (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)),
    'Keep the player package outside the source tree.');
  return dir;
}

// Static names only. Do not open the legacy source patch, host resources,
// files named by the descriptor or any extras found next to the package.
function read(dir, name, limit = 65536) {
  const path = join(dir, name);
  const error = `Expected the original standalone player file ${name}.`;
  const before = lstatSync(path, { bigint: true });
  requireFile(before.isFile() && before.nlink === 1n && before.size > 0 && before.size <= limit &&
    !relative(path, realpathSync.native(path)), error);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    function unchanged() {
      const current = fstatSync(fd, { bigint: true });
      requireFile(current.isFile() && current.nlink === 1n && current.size === before.size &&
        current.ino === before.ino && current.dev === before.dev && current.mtimeNs === before.mtimeNs &&
        current.ctimeNs === before.ctimeNs, error);
    }
    unchanged();
    const bytes = Buffer.alloc(Number(before.size));
    for (let at = 0; at < bytes.length;) {
      const n = readSync(fd, bytes, at, bytes.length - at);
      requireFile(n, error);
      at += n;
    }
    unchanged();
    return bytes;
  } finally { closeSync(fd); }
}

async function verifyTree(bytes, release) {
  const count = index.outputs.client.length;
  const names = index.outputs.client.reduce((size, path) => size + path.length + 1, 0);
  const error = 'Use an unmodified player TRE from the galaxy packer.';
  requireFile(bytes.length >= 36 && bytes.length === release.archive.bytes && sha256(bytes) === release.archive.sha256,
    'The player archive size or SHA-256 differs from client.json.');
  const word = offset => bytes.readUInt32LE(offset);
  requireFile(bytes.toString('latin1', 0, 8) === 'EERT5000' && word(8) === count &&
    word(16) === 0 && word(20) === 24 * count && word(24) === 0 && word(28) === names && word(32) === names &&
    word(12) <= treLimits.total + 36 && word(12) + count * 40 + names === bytes.length, error);
  const tree = await readTreIndex(new Blob([bytes]));
  requireFile(tree.sorted && !tree.crcErrors && tree.checksums && tree.entries.size === count, error);
  const expected = new Map(release.files.map(file => [file.path, file.sha256]));
  const allowed = new Set(index.outputs.client);
  const nameStart = tree.tableOffset + tree.tableBytes;
  let offset = 36, label = 0, i = 0;
  for (const entry of tree.entries.values()) {
    const { path, size } = entry;
    const row = tree.tableOffset + i++ * 24;
    requireFile(allowed.delete(path) && !entry.marker && !entry.method && size <= treLimits.perFile &&
      entry.offset === offset && word(row + 16) === 0 && word(row + 20) === label &&
      bytes.toString('latin1', nameStart + label, nameStart + label + path.length + 1) === path + '\0', error);
    const data = bytes.subarray(offset, offset + size);
    // SHA-256 compares member bytes with the operator descriptor.
    // TREE 0005 additionally requires its legacy 16-byte storage checksum.
    const digest = sha256(data);
    requireFile(digest === expected.get(path) &&
      createHash('md5').update(data).digest('hex') === entry.storedMd5, `Player data changed at ${path}.`);
    if (Object.hasOwn(index.art, path)) requireFile(index.art[path] === digest, 'The original kit art changed.');
    else if (path.endsWith('.stf')) readStf(data);
    else if (path.endsWith('.iff')) {
      const { roots, nodes } = parseIff(data);
      requireFile(roots.length === 1 && nodes[0].kind === 'form', error);
    } else throw new Error(error);
    offset += size;
    label += path.length + 1;
  }
  requireFile(!allowed.size && offset === tree.tableOffset && label === names, error);
}

function attachment(name, bytes, type = 'text/plain; charset=utf-8') {
  // Buffers remain private for the entire lifetime of this server snapshot.
  return Object.freeze({ name, type, size: bytes.length, send: res => res.end(bytes) });
}

export async function readPlayer(path, catalog) {
  const { validateClient } = await import('../../public/outpost/client.mjs');
  const { notes } = await import('../studio/galaxy.mjs');
  const dir = directory(path);
  const descriptor = read(dir, 'client.json', 2 * MiB);
  const release = validateClient(parseData(new TextDecoder('utf-8', { fatal: true }).decode(descriptor)));
  const { id, galaxy, version, credit, kit, archive } = release;
  const feature = catalog.features.find(item => item.id === id);
  requireFile(id === index.id && archive.name === ARCHIVE && kit === index.kit && feature?.delivery?.kit === kit,
    'The player files require a matching project and source kit in this catalog.');
  const license = read(dir, 'LICENSE');
  const notice = read(dir, 'NOTICE.txt');
  const readme = read(dir, 'README.txt');
  const text = notes(release);
  requireFile(sha256(license) === index.sha256.LICENSE && notice.equals(Buffer.from(text.notice)) &&
    readme.equals(Buffer.from(text.player)), 'Restore the original player license, notice and instructions.');
  const bytes = read(dir, ARCHIVE, treLimits.total + MiB);
  await verifyTree(bytes, release);
  const info = Object.freeze({
    id, galaxy, version, credit, kit, archive: Object.freeze({ ...archive }),
    descriptorBytes: descriptor.length, descriptorSha256: sha256(descriptor),
  });
  const parts = Object.freeze({
    archive: attachment(ARCHIVE, bytes, 'application/octet-stream'),
    descriptor: attachment('client.json', descriptor, 'application/json; charset=utf-8'),
    license: attachment('LICENSE', license),
    notice: attachment('NOTICE.txt', notice),
    readme: attachment('README.txt', readme),
  });
  return Object.freeze({ info, parts });
}
