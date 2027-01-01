// WhiteNGold's GameNetworkMessage, AutoByteStream and the login archives.
// Unlike the outer datagrams these fields are little endian, even on Linux x64.
export const NETWORK_VERSION = '20100225-17:43';

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const EMPTY_BYTES = new Uint8Array(0);
const NETWORK_VERSION_BYTES = utf8Encoder.encode(NETWORK_VERSION);

function wrapOutput(bytes) {
  return typeof Buffer !== 'undefined'
    ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : bytes;
}

export class LoginError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// Crc::calculate, distinct from the reflected CRC32 on UDP datagrams.
export function opcode(name) {
  if (typeof name !== 'string') throw new TypeError('opcode name must be a string');
  let crc = -1;
  for (let i = 0; i < name.length; i++) {
    const byte = name.charCodeAt(i) & 0xff;
    crc ^= byte << 24;
    for (let j = 0; j < 8; j++) crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
  }
  return ~crc >>> 0;
}

const ids = Object.fromEntries([
  'LoginClientToken', 'LoginEnumCluster', 'LoginClusterStatus', 'EnumerateCharacterId',
  'LoginIncorrectClientId', 'ErrorMessage',
].map(name => [name, opcode(name)]));

export function loginMessage(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new LoginError('invalid');
  const { username, ...other } = input;
  if (Object.keys(other).length || typeof username !== 'string' ||
      !username.trim() || /[\x00-\x1f\x7f]/.test(username)) {
    throw new LoginError('invalid');
  }
  if (utf8Encoder.encode(username).byteLength > 64) throw new LoginError('invalid');
  // Only account-name sign-in is supported. Never send a password here.
  const fields = [utf8Encoder.encode(username.trim()), EMPTY_BYTES, NETWORK_VERSION_BYTES];
  const packet = new Uint8Array(6 + fields.reduce((n, b) => n + 2 + b.byteLength, 0));
  const view = new DataView(packet.buffer);
  view.setUint16(0, 4, true); // command + 3 Archive strings
  view.setUint32(2, opcode('LoginClientId'), true);
  let pos = 6;
  for (const field of fields) {
    view.setUint16(pos, field.byteLength, true);
    pos += 2;
    packet.set(field, pos);
    pos += field.byteLength;
  }
  return wrapOutput(packet);
}

function asPacketBytes(packet) {
  if (!(packet instanceof Uint8Array)) throw new LoginError('protocol');
  try {
    const backing = packet.buffer;
    if (!backing || backing.detached) throw new LoginError('protocol');
    const { byteOffset, byteLength } = packet;
    const bytes =
      typeof Buffer !== 'undefined'
        ? (Buffer.isBuffer(packet)
          ? packet
          : Buffer.from(backing, byteOffset, byteLength))
        : (Object.getPrototypeOf(packet) === Uint8Array.prototype
          ? packet
          : new Uint8Array(backing, byteOffset, byteLength));
    return { bytes, backing, byteOffset, byteLength };
  } catch {
    throw new LoginError('protocol');
  }
}

function decodeUtf16le(view, offset, byteLength) {
  const units = byteLength >>> 1;
  if (units === 0) return '';
  const parts = [];
  const CHUNK = 4096;
  for (let start = 0; start < units; start += CHUNK) {
    const end = Math.min(start + CHUNK, units);
    const codes = new Array(end - start);
    for (let i = start; i < end; i++) codes[i - start] = view.getUint16(offset + i * 2, true);
    parts.push(String.fromCharCode(...codes));
  }
  return parts.join('');
}

export class Reader {
  pos = 0;
  #view;
  constructor(packet) {
    const { bytes, backing, byteOffset, byteLength } = asPacketBytes(packet);
    this.packet = bytes;
    this.#view = new DataView(backing, byteOffset, byteLength);
  }
  #range(n) {
    if (!Number.isSafeInteger(n) || n < 0 || !Number.isSafeInteger(this.pos) || this.pos < 0) {
      throw new LoginError('protocol');
    }
    const end = this.pos + n;
    if (end > this.packet.length) throw new LoginError('protocol');
    const start = this.pos;
    this.pos = end;
    return start;
  }
  take(n) {
    const start = this.#range(n);
    return this.packet.subarray(start, this.pos);
  }
  u16() { return this.#view.getUint16(this.#range(2), true); }
  u32() { return this.#view.getUint32(this.#range(4), true); }
  int() { return this.#view.getInt32(this.#range(4), true); }
  byte() { return this.#view.getUint8(this.#range(1)); }
  id() { return this.#view.getBigInt64(this.#range(8), true).toString(); }
  wide() {
    const byteLen = this.u32() * 2;
    const start = this.#range(byteLen);
    return decodeUtf16le(this.#view, start, byteLen);
  }
  float() {
    const value = this.#view.getFloat32(this.#range(4), true);
    if (!Number.isFinite(value)) throw new LoginError('protocol');
    return value;
  }
  text() {
    const n = this.u16();
    const len = n === 65535 ? this.u32() : n;
    const start = this.#range(len);
    return utf8Decoder.decode(this.packet.subarray(start, this.pos));
  }
  array(readItem) {
    const length = this.u32();
    if (length > 1024) throw new LoginError('protocol');
    return Array.from({ length }, readItem);
  }
}

const states = ['Offline', 'Loading', 'Online', 'Locked', 'Restricted', 'Full'];
const loads = ['Very light', 'Light', 'Medium', 'Heavy', 'Very heavy', 'Extremely heavy', 'Full'];

// The roster contains the CRC of a player template name, not a species label.
// Match known server and shared templates. Leave unrecognized templates alone.
const playerTemplates = new Map();
for (const [file, species] of Object.entries({
  bothan: 'Bothan', human: 'Human', ithorian: 'Ithorian', moncal: 'Mon Calamari',
  rodian: 'Rodian', sullustan: 'Sullustan', trandoshan: 'Trandoshan',
  twilek: "Twi'lek", wookiee: 'Wookiee', zabrak: 'Zabrak',
})) {
  for (const sex of ['male', 'female']) {
    for (const prefix of ['', 'shared_']) {
      playerTemplates.set(opcode('object/creature/player/' + prefix + file + '_' + sex + '.iff'), species);
    }
  }
}

function readStatus(r, ports) {
  const id = r.u32();
  // The advertised ConnectionServer address stays on the gateway; the gateway decides
  // whether it may be used (server.js connectionHost), the browser never sees it.
  const address = r.text();
  ports.set(id, r.u16());
  ports.addresses?.set(id, address);
  r.u16(); // ping port
  const online = r.int();
  const population = loads[r.int()] ?? 'Unknown';
  const slots = r.int();
  r.take(4); // time zone
  const status = states[r.int()] ?? 'Unknown';
  r.take(9); // recommendation, player and trial limits
  return { id, status, population, online: online < 0 ? null : online, slots };
}

// SWG-Source adds two booleans per galaxy. Parse the entire array with one
// layout at a time so that a partial record cannot shift the next galaxy.
function readStatuses(r) {
  const start = r.pos;
  for (const extended of [false, true]) {
    r.pos = start;
    const ports = new Map();
    ports.addresses = new Map();
    try {
      const statuses = new Map(r.array(() => {
        const item = readStatus(r, ports);
        if (extended && (r.byte() > 1 || r.byte() > 1)) throw new LoginError('protocol');
        return [item.id, item];
      }));
      if (r.pos === r.packet.length) return { statuses, ports };
    } catch (error) {
      if (!(error instanceof LoginError) || extended) throw error;
    }
  }
  throw new LoginError('protocol');
}

// the ConnectionServer addresses a LoginClusterStatus names (lib/server-named.js).
// Anything else, or a message that does not parse, names none.
export function clusterAddresses(packet) {
  try {
    const r = new Reader(packet);
    r.u16();
    if (r.u32() !== ids.LoginClusterStatus) return [];
    const { ports } = readStatuses(r);
    return [...new Set(ports.addresses.values())].filter(a => typeof a === 'string' && a.length > 0 && a.length <= 253);
  } catch {
    return [];
  }
}

function readCharacter(r) {
  const name = r.wide();
  const template = r.u32();
  const id = r.id();
  const galaxyId = r.u32();
  const type = ['Unknown', 'Normal', 'Jedi', 'Spectral'][r.int()] ?? 'Unknown';
  return { name, template, id, galaxyId, type, species: playerTemplates.get(template) };
}

// One login returns a snapshot. No station ID, connection address, raw error
// message, password or login token is included in the browser response.
export class LoginSnapshot {
  #accepted = false;
  #consumed = false;
  #token;
  #ports = new Map();
  #clusters;
  #statuses;
  #characters;
  #maxCharacters;

  receive(packet) {
    const r = new Reader(packet);
    const members = r.u16();
    const command = r.u32();
    let commit;
    switch (command) {
      case ids.LoginIncorrectClientId: throw new LoginError('version');
      case ids.ErrorMessage: throw new LoginError('rejected');
      case ids.LoginClientToken: {
        if (this.#accepted || this.#consumed) throw new LoginError('protocol');
        const size = r.u32();
        if (members !== 4 || !size || size > 255) throw new LoginError('protocol');
        const tokenSlice = r.take(size);
        r.take(4);
        r.text();
        commit = () => {
          this.#token = wrapOutput(Uint8Array.prototype.slice.call(tokenSlice));
          this.#accepted = true;
        };
        break;
      }
      case ids.LoginEnumCluster: {
        if (this.#consumed) throw new LoginError('protocol');
        const clusters = r.array(() => ({ id: r.u32(), name: r.text(), timeZone: r.int() }));
        const maxCharacters = r.int();
        commit = () => {
          this.#clusters = clusters;
          this.#maxCharacters = maxCharacters;
        };
        break;
      }
      case ids.LoginClusterStatus: {
        if (this.#consumed) throw new LoginError('protocol');
        const { statuses, ports } = readStatuses(r);
        commit = () => {
          this.#statuses = statuses;
          this.#ports = ports;
        };
        break;
      }
      case ids.EnumerateCharacterId: {
        if (this.#consumed) throw new LoginError('protocol');
        const characters = r.array(() => readCharacter(r));
        commit = () => {
          this.#characters = characters;
        };
        break;
      }
      default: return; // e.g. server time, character creation flags and Jedi slot
    }
    if (r.pos !== r.packet.length) throw new LoginError('protocol');
    commit();
  }

  result() {
    if (!this.#accepted || !this.#clusters || !this.#statuses || !this.#characters) return;
    return {
      maxCharacters: this.#maxCharacters,
      galaxies: this.#clusters.map(cluster => ({
        ...cluster, status: 'Unknown', ...this.#statuses.get(cluster.id),
      })),
      characters: this.#characters.map(character => ({ ...character })),
    };
  }

  // Only the game gateway can consume this single-use handoff. Verify against
  // a fresh enumeration so a stale roster or a client-supplied ID cannot select
  // a character from another account or switch the destination.
  handoff(selection, port) {
    if (!selection || typeof selection !== 'object') throw new LoginError('character');
    const snapshot = this.result();
    const character = snapshot?.characters.find(c => c.id === selection.id && c.galaxyId === selection.galaxyId);
    const galaxy = snapshot?.galaxies.find(g => g.id === selection.galaxyId);
    if (!character || !galaxy || !this.#token) throw new LoginError('character');
    const gamePort = this.#ports.get(galaxy.id);
    const gameAddress = this.#ports.addresses?.get(galaxy.id);
    if (galaxy.status !== 'Online' || !gamePort || (port !== undefined && gamePort !== port)) {
      throw new LoginError('galaxy');
    }
    const token = this.#token;
    this.#token = undefined;
    this.#consumed = true;
    return { token, character, galaxy, gamePort, gameAddress };
  }

  clear() {
    this.#token?.fill(0);
    this.#token = undefined;
    this.#accepted = false;
    this.#consumed = true;
    this.#ports.addresses?.clear();
    this.#ports.clear();
    this.#clusters = undefined;
    this.#statuses = undefined;
    this.#characters = undefined;
    this.#maxCharacters = undefined;
  }
}
