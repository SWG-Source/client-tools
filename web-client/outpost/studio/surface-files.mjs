// Read the two link outputs as data. Nothing from the selected folder is
// imported, instantiated, passed to a shell or interpreted as a file name.
import { createHash } from 'node:crypto';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { formatStamp, OPEN_READ } from '../../lib/native-archive-handles.js';
import { importsSharedMemory64, WIDTH_PREFIX } from '../../lib/native-width.js';

const MiB = 1024 * 1024;
const loaderHead = 16 * MiB; // Match MAX_HEAD in lib/native-app.js.
const members = [
  { key: 'loader', file: 'SwgClient.mjs', limit: 32 * MiB },
  { key: 'wasm', file: 'SwgClient.wasm', limit: 256 * MiB }
];
const statOptions = { bigint: true };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

// Bind the two physical digests to their observed mode. Caller preferences
// never relabel a link. An incomplete pair has no publishable identity.
export function buildSha256(files, loaderMode, wasmMode) {
  if (!['solo', 'multi'].includes(loaderMode) || loaderMode !== wasmMode ||
      !files.loader?.sha256 || !files.wasm?.sha256) return null;
  return sha256(Buffer.from(['outpost-client/1', loaderMode, files.loader.sha256, files.wasm.sha256, ''].join('\n'), 'utf8'));
}

class InputIssue extends Error {}
function requireInput(ok, issue) {
  if (!ok) throw new InputIssue(issue);
}

function localPath(path) {
  return path && Buffer.byteLength(path) <= 4096 &&
    !/^(?:[/\\]{2}|[a-z][a-z0-9+.-]*:\/\/)|[\x00-\x1f]/i.test(path);
}

async function directory(input) {
  requireInput(localPath(input), 'Choose one local build directory per argument.');
  const selected = resolve(input);
  // Resolve parent aliases such as macOS /tmp, while keeping the last
  // component direct. Match the gateway's exact case even on macOS.
  const path = join(await realpath(dirname(selected)), basename(selected));
  requireInput(localPath(path), 'Choose a local directory with a shorter path.');
  const info = await lstat(path, statOptions);
  requireInput(info.isDirectory(), 'Choose a direct build directory, without a link.');
  const names = new Set();
  let count = 0;
  for await (const item of await opendir(path)) {
    requireInput(++count <= 4096, 'Choose a build directory with at most 4096 entries.');
    if (members.some(member => member.file === item.name)) names.add(item.name);
  }
  return { path, names, info };
}

function memberStamp(info, file = 'Each build output') {
  // The gateway's readHead rejects extra links for both build prefixes.
  requireInput(info.isFile() && info.nlink === 1n, file + ' must be a regular file without symbolic or additional hard links.');
  return formatStamp(info);
}

async function member(directory, { file, limit }) {
  requireInput(directory.names.has(file), file + ' is missing or has different capitalization.');
  const path = join(directory.path, file);
  const info = await lstat(path, statOptions);
  const stamp = memberStamp(info, file);
  requireInput(info.size > 0n && info.size <= BigInt(limit), file + ' must contain data and fit within ' + limit / MiB + ' MiB.');
  return { path, bytes: Number(info.size), stamp };
}

async function readPinned({ path, bytes, stamp }) {
  const handle = await open(path, OPEN_READ);
  try {
    requireInput(memberStamp(await handle.stat(statOptions)) === stamp, 'Build changed before inspection.');
    const data = Buffer.allocUnsafe(bytes);
    for (let done = 0; done < bytes;) {
      const { bytesRead } = await handle.read(data, done, Math.min(bytes - done, MiB), done);
      requireInput(bytesRead > 0, 'Build changed during inspection.');
      done += bytesRead;
    }
    requireInput(memberStamp(await handle.stat(statOptions)) === stamp, 'Build changed during inspection.');
    return data;
  } finally {
    await handle.close();
  }
}

function inspectMember(key, data, names) {
  const result = { bytes: data.length, sha256: sha256(data) };
  if (key === 'loader') {
    // The Multi link leaves a sentinel until its canvas rewrite succeeds.
    // Check the complete bounded file, even when symbol discovery uses a prefix.
    if (data.includes('SWG_SHARED_GPU_PAGE_ONLY')) {
      result.issue = 'Unfinished shared GPU loader. Complete the Multi build including the page canvas rewrite.';
      return result;
    }
    const prefix = data.subarray(0, loaderHead);
    result.scannedBytes = prefix.length;
    result.literals = names.filter(name => prefix.includes(name));
    return result;
  }
  result.sharedMemory64 = importsSharedMemory64(data.subarray(0, WIDTH_PREFIX), data.length);
  try {
    // Compilation checks binary structure without creating an instance, linking
    // imports, allocating guest memory or calling the start function.
    const exports = WebAssembly.Module.exports(new WebAssembly.Module(data));
    result.exports = Object.fromEntries(names.map(name => [name.slice(1), 'missing']));
    for (const { name, kind } of exports)
      if (Object.hasOwn(result.exports, name)) result.exports[name] = kind;
  } catch {
    result.issue = 'Cannot inspect Wasm exports. Check the binary and Node support for its features.';
  }
  return result;
}

export async function readBuild(input, names) {
  const result = {}, pinned = new Map();
  try {
    const folder = await directory(input);
    for (const spec of members) {
      try {
        pinned.set(spec.key, await member(folder, spec));
      } catch (error) {
        result[spec.key] = { issue: error instanceof InputIssue ? error.message : 'Cannot inspect ' + spec.file + '.' };
      }
    }
    // Pin both identities before hashing either file. Retain only the measured
    // evidence between reads and check both names again before returning it.
    for (const [key, file] of pinned) result[key] = inspectMember(key, await readPinned(file), names);
    for (const { path, stamp } of pinned.values())
      requireInput(memberStamp(await lstat(path, statOptions)) === stamp, 'Build changed during inspection.');
    const current = await lstat(folder.path, statOptions);
    const before = folder.info;
    requireInput(current.isDirectory() && current.dev === before.dev && current.ino === before.ino &&
      current.mtimeNs === before.mtimeNs && current.ctimeNs === before.ctimeNs, 'Build directory changed during inspection.');
    return result;
  } catch (error) {
    return { issue: error instanceof InputIssue ? error.message : 'Cannot read a stable local build. Check the folder and file permissions.' };
  }
}
