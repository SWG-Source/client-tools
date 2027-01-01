// UdpLibrary.cpp, ManagerHandler.cpp and Service.cpp from the Linux server.
// LoginServer and ConnectionServer send reliable game messages on channel 1.
import { crc32, inflateSync } from 'node:zlib';
import { LoginError } from './login.js';

const MAX_PACKET = 496;
const MAX_MESSAGE = 128 * 1024;
// Native SharedNetwork oldestUnacknowledgedTimeout (ConfigSharedNetwork) is 90 s; a lag
// spike the native client survives must not end the web session.
export const UNACKNOWLEDGED_TIMEOUT_MS = 90000;
export const OP = {
  connect: 1, confirm: 2, multi: 3, terminate: 5, keepAlive: 6,
  clock: 7, reflect: 8, data: 9, fragment: 13, ack: 17, ackAll: 21, group: 25, unreachable: 29,
};

function requirePacket(test) {
  if (!test) throw new LoginError('protocol');
}

export function connect(code) {
  const packet = Buffer.alloc(14);
  packet[1] = OP.connect;
  packet.writeUInt32BE(2, 2); // UdpManager::cProtocolVersion
  packet.writeUInt32BE(code, 6);
  packet.writeUInt32BE(MAX_PACKET, 10);
  return packet;
}

export function terminate(code) {
  const packet = Buffer.alloc(8);
  packet[1] = OP.terminate;
  packet.writeUInt32BE(code, 2);
  packet.writeUInt16BE(6, 6); // cDisconnectReasonApplication
  return packet;
}

function asBuffer(packet) {
  if (Buffer.isBuffer(packet)) return packet;
  if (packet instanceof Uint8Array) return Buffer.from(packet.buffer, packet.byteOffset, packet.byteLength);
  throw new LoginError('protocol');
}

// The UDP checksum covers the little-endian seed followed by the wire bytes.
// Only the low crcBytes of the result are sent, in network order.
export function confirmation(packet, code) {
  packet = asBuffer(packet);
  if (packet.length !== 17 || packet.readUInt16BE() !== OP.confirm ||
      packet.readUInt32BE(2) !== code) return;
  const seed = packet.readUInt32BE(6);
  const crcBytes = packet[10];
  const methods = packet.readUInt16BE(11);
  const mtu = packet.readUInt32BE(13);
  requirePacket(crcBytes <= 4 && (methods === 0 || methods === 0x0104));
  requirePacket(mtu >= 64 && mtu <= MAX_PACKET);
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(seed);
  return { seed, crcBytes, initialCrc: crc32(prefix), compressed: methods === 0x0104, mtu };
}

function checksum(body, session) {
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body, session.initialCrc));
  return crc.subarray(4 - session.crcBytes);
}

// UdpLibrary's XOR is a wire encoding, not secure encryption.
function xor(body, seed, decode) {
  let pos = body[0] === 0 ? 2 : 1;
  while (pos + 4 <= body.length) {
    const input = body.readUInt32LE(pos);
    const output = (input ^ seed) >>> 0;
    body.writeUInt32LE(output, pos);
    seed = decode ? input : output;
    pos += 4;
  }
  while (pos < body.length) body[pos++] ^= seed & 0xff;
}

export function encode(packet, session) {
  packet = asBuffer(packet);
  // Login requests and ACKs are small. Flag 0 is the native uncompressed
  // representation within the negotiated zlib envelope.
  const body = session.compressed ? Buffer.concat([packet, Buffer.of(0)]) : Buffer.from(packet);
  requirePacket(body.length + session.crcBytes <= session.mtu);
  if (session.compressed) xor(body, session.seed, false);
  return Buffer.concat([body, checksum(body, session)]);
}

export function decode(packet, session) {
  packet = asBuffer(packet);
  if (packet.length > session.mtu || packet.length < 2 + session.crcBytes) return;
  const end = packet.length - session.crcBytes;
  const body = packet.subarray(0, end);
  if (!checksum(body, session).equals(packet.subarray(end))) return; // let the peer retry
  if (!session.compressed) return body;
  const plain = Buffer.from(body);
  const skip = plain[0] === 0 ? 2 : 1;
  requirePacket(plain.length > skip);
  xor(plain, session.seed, true);
  if (plain.at(-1) === 0) return plain.subarray(0, -1);
  requirePacket(plain.at(-1) === 1);
  let payload;
  try {
    payload = inflateSync(plain.subarray(skip, -1), { maxOutputLength: MAX_PACKET });
  } catch {
    throw new LoginError('protocol');
  }
  return Buffer.concat([plain.subarray(0, skip), payload]);
}

function sequence(op, id) {
  const header = Buffer.of(0, op, 0, 0);
  header.writeUInt16BE(id & 0xffff, 2);
  return header;
}

export function request(message) {
  return Buffer.concat([sequence(OP.data, 0), message]);
}

// Split at the negotiated packet boundary. Only the first fragment has a
// four-byte total length. Retries reuse the original sequence and payload.
export class ReliableSender {
  #next = 0;
  #pending = new Map();
  constructor(session, send) {
    this.session = session;
    this.send = send;
  }
  write(message, now = performance.now()) {
    message = asBuffer(message);
    requirePacket(Number.isFinite(now));
    const room = this.session.mtu - this.session.crcBytes - Number(this.session.compressed) - 4;
    requirePacket(Number.isSafeInteger(room) && room > 4);
    const fragmented = message.length > room;
    requirePacket(message.length > 0 && message.length <= MAX_MESSAGE);
    const count = Math.ceil((message.length + (fragmented ? 4 : 0)) / room);
    if (this.#pending.size + count > 128) throw new LoginError('busy');
    for (let i = 0; i < count; i++) {
      if (this.#pending.has((this.#next + i) & 0xffff)) throw new LoginError('busy');
    }
    const startNext = this.#next;
    const batch = [];
    for (let offset = 0; offset < message.length;) {
      const index = (startNext + batch.length) & 0xffff;
      const parts = [sequence(fragmented ? OP.fragment : OP.data, index)];
      let size = room;
      if (fragmented && !offset) {
        const total = Buffer.alloc(4);
        total.writeUInt32BE(message.length);
        parts.push(total);
        size -= 4;
      }
      parts.push(message.subarray(offset, offset + size));
      batch.push({ index, packet: encode(Buffer.concat(parts), this.session) });
      offset += size;
    }
    this.#next = startNext + batch.length;
    for (const { index, packet } of batch) {
      this.#pending.set(index, { packet, started: now, due: now + 400, delay: 400 });
    }
    let sentCount = 0;
    try {
      for (const { packet } of batch) {
        this.send(packet);
        sentCount++;
      }
    } catch (error) {
      if (sentCount === 0) {
        this.#next = startNext;
        for (const { index } of batch) this.#pending.delete(index);
      }
      throw error;
    }
  }
  ack(id, cumulative) {
    if (!Number.isInteger(id)) return false;
    if (!cumulative) return this.#pending.delete(id & 0xffff);
    if (this.#pending.size === 0 || ((this.#next - 1 - id) & 0xffff) >= 0x8000) return false;
    let removed = false;
    for (const index of this.#pending.keys()) {
      if (((id - index) & 0xffff) < 0x8000) {
        this.#pending.delete(index);
        removed = true;
      }
    }
    return removed;
  }
  tick(now) {
    if (!Number.isFinite(now)) return;
    for (const entry of this.#pending.values()) {
      if (now < entry.due) continue;
      if (now - entry.started > UNACKNOWLEDGED_TIMEOUT_MS) throw new LoginError('unacknowledged');
      this.send(entry.packet);
      entry.delay = Math.min(3000, entry.delay * 2);
      entry.due = now + entry.delay;
    }
  }
}

function* children(packet, group) {
  let pos = 2;
  while (pos < packet.length) {
    let length = packet[pos++];
    if (group && length === 255) {
      requirePacket(pos + 2 <= packet.length);
      length = packet.readUInt16BE(pos);
      pos += 2;
      if (length === 65535) {
        requirePacket(pos + 4 <= packet.length);
        length = packet.readUInt32BE(pos);
        pos += 4;
      }
    }
    requirePacket(length > 0 && pos + length <= packet.length);
    yield packet.subarray(pos, pos + length);
    pos += length;
  }
}

// Bound the reorder window, total reassembly size and nesting. A long-lived
// world connection wraps the 16-bit wire sequence many times.
export class LoginChannel {
  acknowledged = false;
  #next = 0;
  #pending = new Map();
  #fragment;
  #offset = 0;
  #orderedLast;
  #orderedLast2;
  #connectCode;
  #receiveError;
  #lastErrorReliable = false;

  constructor(send, receive, onAck = () => {}, onClock = () => {}, options = {}) {
    this.send = send;
    this.receive = receive;
    this.onAck = onAck;
    this.onClock = onClock;
    this.#connectCode = Number.isInteger(options?.connectCode) ? (options.connectCode >>> 0) : undefined;
  }

  get reliableError() {
    return this.#lastErrorReliable;
  }

  #deliver(data) {
    this.#receiveError = undefined;
    try {
      return this.receive(data);
    } catch (error) {
      this.#receiveError = error;
      throw error;
    }
  }

  process(packet, depth = 0, insideReliable = false) {
    if (depth === 0) {
      this.#receiveError = undefined;
      this.#lastErrorReliable = false;
    }
    packet = asBuffer(packet);
    requirePacket(depth < 6 && packet.length >= 2);
    if (packet[0] !== 0) return this.#deliver(packet);
    const op = packet[1];
    switch (op) {
      case OP.multi:
      case OP.group:
        for (const child of children(packet, op === OP.group)) {
          this.process(child, depth + 1, insideReliable);
        }
        break;
      case OP.ack:
      case OP.ackAll: {
        requirePacket(packet.length >= 4);
        const ackId = packet.readUInt16BE(2);
        const cumulative = op === OP.ackAll;
        const accepted = this.onAck(ackId, cumulative);
        if (accepted !== false && (ackId === 0 || (cumulative && ackId < 0x8000))) this.acknowledged = true;
        break;
      }
      case OP.reflect:
      case OP.clock:
        if (packet.length === 40) this.onClock(packet);
        break;
      case 26:
      case 27: {
        if (packet.length <= 4) break;
        const stamp = packet.readUInt16BE(2);
        const last = op === 26 ? this.#orderedLast : this.#orderedLast2;
        if (last !== undefined) {
          const diff = (stamp - last) & 0xffff;
          if (diff === 0 || diff >= 30000) break;
        }
        this.#deliver(packet.subarray(4));
        if (op === 26) this.#orderedLast = stamp;
        else this.#orderedLast2 = stamp;
        break;
      }
      case OP.terminate:
        if (this.#connectCode !== undefined &&
            (packet.length < 6 || packet.readUInt32BE(2) !== this.#connectCode)) {
          break;
        }
        throw new LoginError('closed');
      case OP.data:
      case OP.fragment: {
        requirePacket(!insideReliable && packet.length > 4);
        const distance = (packet.readUInt16BE(2) - this.#next) & 0xffff;
        const id = this.#next + (distance >= 0x8000 ? distance - 65536 : distance);
        if (id >= this.#next + 400) return;
        if (id >= this.#next && !this.#pending.has(id)) this.#pending.set(id, packet);
        let firstError;
        while (this.#pending.has(this.#next)) {
          const next = this.#pending.get(this.#next);
          this.#pending.delete(this.#next++);
          const data = next.subarray(4);
          try {
            if (next[1] === OP.data) {
              if (this.#fragment) {
                this.#fragment = undefined;
                this.#offset = 0;
                throw new LoginError('protocol');
              }
              this.process(data, depth + 1, true);
            } else {
              this.#append(data, depth + 1);
            }
          } catch (error) {
            if (error instanceof LoginError && error.code === 'protocol' && error !== this.#receiveError) {
              this.#fragment = undefined;
              this.#offset = 0;
              this.#lastErrorReliable = true;
              firstError ??= error;
              continue;
            }
            if (id < this.#next && this.#next > 0) this.send(sequence(OP.ackAll, this.#next - 1));
            throw error;
          }
        }
        if (id < this.#next) {
          if (this.#next > 0) this.send(sequence(OP.ackAll, this.#next - 1));
        } else {
          this.send(sequence(OP.ack, id));
        }
        if (firstError) throw firstError;
        break;
      }
      case 0: this.#deliver(packet.subarray(1)); break; // escaped leading zero
      default: break;
    }
  }

  #append(data, depth) {
    if (!this.#fragment) {
      requirePacket(data.length >= 4);
      const length = data.readUInt32BE(0);
      requirePacket(length > 0 && length <= MAX_MESSAGE);
      this.#fragment = Buffer.alloc(length);
      this.#offset = 0;
      data = data.subarray(4);
    }
    if (this.#offset + data.length > this.#fragment.length) {
      this.#fragment = undefined;
      this.#offset = 0;
      throw new LoginError('protocol');
    }
    this.#offset += data.copy(this.#fragment, this.#offset);
    if (this.#offset === this.#fragment.length) {
      const complete = this.#fragment;
      this.#fragment = undefined;
      this.#offset = 0;
      this.process(complete, depth, true);
    }
  }
}
