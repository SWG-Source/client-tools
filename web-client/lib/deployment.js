import { constants, realpathSync } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { destination } from './destination.js';
import { LoginError } from './login.js';
import { validHost } from '../public/endpoint.js';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseUniqueJson } from './unique-json.js';
import { sameRealPath } from './native-cfg-includes.js';

// Server Manager owns Docker. The local preset still requires the expected
// username-only profile. A standalone client needs no server files.
const deployment = process.env.SWG_DEPLOYMENT;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const maxConfigBytes = 256 * 1024;
const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const stamp = s => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');

function ownErrorCode(error) {
  if (error === null || typeof error !== 'object' || !Object.hasOwn(error, 'code')) return undefined;
  const { code } = error;
  return typeof code === 'string' ? code : undefined;
}

function fileError(message, error) {
  const out = new Error(message);
  const code = ownErrorCode(error);
  if (code !== undefined) out.code = code;
  return out;
}

function realPathOf(file) {
  try { return realpathSync.native(file); }
  catch (error) { throw fileError('Invalid local deployment file.', error); }
}

async function readRegularText(file, maxBytes = maxConfigBytes) {
  let target = file;
  if (file instanceof URL) {
    try { target = fileURLToPath(file); }
    catch (error) { throw fileError('Invalid local deployment file.', error); }
  }
  if (typeof target !== 'string' || !target || target.includes('\0') || !isAbsolute(target)) {
    throw new Error('Invalid local deployment file.');
  }
  let before;
  try { before = await lstat(target, { bigint: true }); }
  catch (error) { throw fileError('Invalid local deployment file.', error); }
  if (!before.isFile() || before.nlink !== 1n || before.size <= 0n || before.size > BigInt(maxBytes)) {
    throw new Error('Invalid local deployment file.');
  }
  const realBefore = realPathOf(target);
  if (!sameRealPath(target, realBefore)) throw new Error('Invalid local deployment file.');
  const id = stamp(before);
  let handle;
  try {
    handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    throw fileError('Invalid local deployment file.', error);
  }
  try {
    let info;
    try { info = await handle.stat({ bigint: true }); }
    catch (error) { throw fileError('Invalid local deployment file.', error); }
    if (!info.isFile() || info.nlink !== 1n || info.size <= 0n || info.size > BigInt(maxBytes) || stamp(info) !== id) {
      throw new Error('Invalid local deployment file.');
    }
    const expected = Number(info.size);
    const buf = Buffer.alloc(expected);
    let total = 0;
    while (total < expected) {
      let bytesRead;
      try {
        ({ bytesRead } = await handle.read(buf, total, expected - total, null));
      } catch (error) {
        throw fileError('Invalid local deployment file.', error);
      }
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total !== expected) throw new Error('Invalid local deployment file.');
    let afterFd, afterPath;
    try {
      afterFd = await handle.stat({ bigint: true });
      afterPath = await lstat(target, { bigint: true });
    } catch (error) {
      throw fileError('Invalid local deployment file.', error);
    }
    if (!afterFd.isFile() || afterFd.nlink !== 1n || stamp(afterFd) !== id ||
        !afterPath.isFile() || afterPath.nlink !== 1n || stamp(afterPath) !== id ||
        realPathOf(target) !== realBefore) {
      throw new Error('Invalid local deployment file.');
    }
    try { return utf8.decode(buf); }
    catch { throw new Error('Invalid local deployment file.'); }
  } finally {
    try { await handle?.close(); }
    catch { /* ignore close error so prior error or decoded read is not masked */ }
  }
}

export async function dockerTarget(directory = deployment) {
  if (typeof directory !== 'string' || !directory || directory.includes('\0') || !isAbsolute(directory)) {
    throw new Error('Set SWG_DEPLOYMENT to use a local deployment.');
  }
  if (!sameRealPath(directory, realPathOf(directory))) {
    throw new Error('Invalid local deployment file.');
  }
  const rawPorts = (await readRegularText(join(directory, 'ports.json'))).replace(/^\uFEFF/, '');
  let ports;
  try { ports = parseUniqueJson(rawPorts); }
  catch { throw new Error('Invalid Docker ports manifest.'); }
  if (!isPlainObject(ports) || !Object.hasOwn(ports, 'public_udp') || !isPlainObject(ports.public_udp) ||
      !Object.hasOwn(ports.public_udp, 'login') || !Array.isArray(ports.public_udp.login) ||
      !Object.hasOwn(ports.public_udp, 'connection') || !Array.isArray(ports.public_udp.connection) ||
      !Object.hasOwn(ports.public_udp.login, 0) || !Object.hasOwn(ports.public_udp.connection, 0)) {
    throw new Error('Invalid Docker ports manifest.');
  }
  const port = ports.public_udp.login[0];
  const gamePort = ports.public_udp.connection[0];
  const cfg = (await readRegularText(join(directory, 'runtime.cfg'))).replace(/^\uFEFF/, '');
  const loginSections = cfg.split(/^[ \t]*\[/m).slice(1).filter(section => /^LoginServer\][ \t]*$/i.test(section.split(/\r?\n/, 1)[0] ?? ''));
  if (loginSections.length !== 1) {
    throw new Error('Expected a local, password-free LoginServer in the Docker deployment.');
  }
  const body = loginSections[0];
  let sawValidate = false, sawSession = false;
  for (let pos = body.indexOf('\n'); pos !== -1 && ++pos < body.length;) {
    const end = body.indexOf('\n', pos);
    const stop = end === -1 ? body.length : end;
    const lineEnd = stop > pos && body.charCodeAt(stop - 1) === 13 ? stop - 1 : stop;
    if (lineEnd > pos) {
      const raw = body.slice(pos, lineEnd);
      if (raw.includes('=')) {
        const match = /^\s*(validateStationKey|doSessionLogin)\s*=\s*(.*)$/i.exec(raw);
        if (match) {
          const key = match[1].toLowerCase(), val = match[2].trim().toLowerCase();
          if (val !== 'false') {
            throw new Error('Expected a local, password-free LoginServer in the Docker deployment.');
          }
          if (key === 'validatestationkey') sawValidate = true;
          if (key === 'dosessionlogin') sawSession = true;
        }
      }
    }
    pos = end;
  }
  if (!sawValidate || !sawSession) {
    throw new Error('Expected a local, password-free LoginServer in the Docker deployment.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Docker login port.');
  if (!Number.isInteger(gamePort) || gamePort < 1 || gamePort > 65535 || gamePort === port) {
    throw new Error('Invalid Docker ConnectionServer port.');
  }
  return { host: '127.0.0.1', port, gamePort };
}

export async function clientTarget(directory = deployment, preset = new URL('../server-address.json', import.meta.url)) {
  // A portable copy may include an IP and login port, never credentials.
  try {
    const raw = (await readRegularText(preset)).replace(/^\uFEFF/, '');
    let saved;
    try { saved = parseUniqueJson(raw); }
    catch { throw new Error('Invalid server preset. Correct server-address.json, or delete the file and enter the server in the browser.'); }
    if (!isPlainObject(saved)) throw new Error('Invalid server preset. Correct server-address.json, or delete the file and enter the server in the browser.');
    const target = destination(null, saved);
    if (!validHost(target.host)) throw new LoginError('invalidServer');
    return target;
  } catch (error) {
    if (ownErrorCode(error) !== 'ENOENT') throw error;
  }
  try {
    if (directory) return await dockerTarget(directory);
  } catch (error) {
    // Keep manual server selection available when local Docker is missing or incompatible.
    const code = ownErrorCode(error);
    if (code !== 'ENOENT' || directory !== undefined) {
      console.warn('Local Docker preset unavailable (%s). Enter a login server in the browser.', code ?? 'error');
    }
  }
  return { host: '', port: '' };
}
