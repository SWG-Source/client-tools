// Raw UDP datagram relay over WebSocket for the native client compiled to WebAssembly.
//
// The native client carries its own SOE UDP protocol stack (udplibrary UdpManager). A browser
// cannot open UDP sockets, so UdpManager's socket seam (sendto/recvfrom) is bridged here:
// one WebSocket = one UDP socket; each binary frame is exactly one datagram, in both directions.
// The gateway does not parse or alter the payload, so the wire bytes are the native client's own.
//
// Frames from the browser carry a 6-byte header: IPv4 (4 bytes) + port (uint16 BE), then the payload.
// Frames to the browser carry the same header naming the datagram's source, then the payload.
// This mirrors sendto/recvfrom addressing, so one UdpManager can talk to the login server and
// later to a game server, as it does natively.
//
// By default only loopback and private (RFC 1918) destinations are relayed: this is a local
// gateway, not an open proxy. An operator may add the deployment's own login and game
// servers with an explicit allow-list (SWG_UDP_ALLOW: exact IPv4 addresses or CIDR blocks of
// /16 or narrower, see parseRelayAllowList). Everything else stays denied.
//
// The relay is the one live decision point for destinations. The page's Winsock shim
// asks about an address it would refuse with a control frame to 0.0.0.0:0, "SWG-ASK/1 a.b.c.d port",
// and every refused datagram or ask is recorded (onBlocked, which drives the approval bar). A page that
// sent "SWG-LIVE/1" (to 0.0.0.0:0, on every WebSocket open) or an ask gets the answers, "SWG-VERDICT/1
// allow|deny a.b.c.d" from 0.0.0.0:0; older pages get none. After policyChanged() each such session
// re-sends the verdicts that changed, so an approval or a revocation reaches a running page
// without a reload. The shim caches verdicts only; the relay checks every datagram regardless.
//
// Farewell: native ends its SOE connections with a Terminate when the game closes; a
// closed, reloaded or crashed tab never got that far, and the server kept the character in the
// world. The client's network library now hands the relay the finished Terminate datagram of every
// open connection (control frame to 0.0.0.0:0: "SWG-TERM/1" + IPv4 (4) + port (2) + datagram; an empty
// datagram withdraws it, and so does the client sending that exact datagram itself). When the
// WebSocket ends while a farewell is still held, the relay sends it from the same UDP port and only
// then closes the port. After a close frame (tab closed or reloaded) or a server-side close it is
// sent at once. After an abnormal end (crash, lost connection) the port is kept for FAREWELL_GRACE_MS:
// if a new session of the same page registers the identical farewell, nothing is sent; otherwise the
// farewell goes out then. A page that names itself ("SWG-RESUME/1 <id>") gets its UDP ports back when it
// returns in that time: the new session takes over the old one's sockets, and what the server sent
// meanwhile is handed on in order (up to MAX_GAP_BYTES). The server never sees another port, as with native.
import { createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_DATAGRAM = 65507;
const MAX_FRAGMENTS = 128;
const MAX_PEERS = 64;
const MAX_INFLIGHT_UDP = 64;
const UDP_LOW_WATER = 32;
const MAX_PENDING_UDP = 4096;
const MAX_PENDING_UDP_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_SESSIONS = 64;
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_WRITE_BUFFER = 4 * 1024 * 1024;
const CLOSE_DRAIN_MS = 1000;
const CLOSE_FLUSH_MS = 25;
const MAX_FAREWELL = 512;
const FAREWELL_GRACE_MS = 2000;
const FAREWELL_SEND_MS = 250;
const MAX_GAP_BYTES = 4 * 1024 * 1024;   // as much as the client's own socket buffer
// Native UdpManager asks for a 4 MiB socket receive buffer; the OS default
// (about 208 KiB on Linux) kept 166 of 400 burst datagrams while the gateway stalled.
export const RELAY_RECV_BUFFER = 4 * 1024 * 1024;
const READER_REUSE_LIMIT = 4096;
const UNREACH_COOLDOWN_MS = 250;
const UNREACH_BURST = 2;
const PENDING_WARN_INTERVAL_MS = 5000;
const RECOVERABLE_UDP_ERRORS = new Set(['EHOSTUNREACH', 'ENETUNREACH', 'EMSGSIZE', 'ENOBUFS', 'EAGAIN', 'EWOULDBLOCK']);
// The other computer answered that nobody listens on the port. Windows reports it as ECONNRESET.
const PORT_CLOSED_UDP_ERRORS = new Set(['ECONNREFUSED', 'ECONNRESET']);
const VERDICT_REPEAT_MS = 1000;
const HEALTH_LOG_MS = 5000;
const ASK_RE = /^SWG-ASK\/1 (\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}) (\d{1,5})$/;
const utf8Fatal = new TextDecoder('utf-8', { fatal: true });
const IS_LE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const ALLOW_IPV4_INT = Symbol('allowIpv4Int');

const WS_KEY_RE = /^[A-Za-z0-9+/]{21}[AQgw]==$/;
const STATUS_TEXT = {
  400: 'Bad Request',
  403: 'Forbidden',
  404: 'Not Found',
  503: 'Service Unavailable',
};

class FrameError extends Error {
  constructor(message, closeCode = 1002) {
    super(message);
    this.closeCode = closeCode;
  }
}

function isReservedOpcode(opcode) {
  return (opcode >= 3 && opcode <= 7) || (opcode >= 11 && opcode <= 15);
}

function isValidCloseCode(code) {
  return (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1011) || (code >= 3000 && code <= 4999);
}

function hasDuplicateHost(req) {
  const raw = req?.rawHeaders;
  if (!Array.isArray(raw)) return false;
  let seen = 0;
  for (let i = 0; i < raw.length; i += 2) {
    if (typeof raw[i] === 'string' && raw[i].toLowerCase() === 'host' && ++seen > 1) return true;
  }
  return false;
}

function isValidWsKey(key) {
  return typeof key === 'string' && WS_KEY_RE.test(key) && Buffer.from(key, 'base64').length === 16;
}

function hasUpgradeConnection(value) {
  if (typeof value !== 'string') return false;
  return value.split(',').some(part => part.trim().toLowerCase() === 'upgrade');
}

function isHttp11OrLater(req) {
  return typeof req?.httpVersionMajor === 'number' && typeof req?.httpVersionMinor === 'number' &&
    (req.httpVersionMajor > 1 || (req.httpVersionMajor === 1 && req.httpVersionMinor >= 1));
}

// Zero-alloc parser for canonical dotted-quad IPv4 (no leading zeros, no whitespace, octets 0..255).
// Returns an unsigned 32-bit integer, or -1 if invalid.
function parseStrictIpv4Int(ip) {
  if (typeof ip !== 'string') return -1;
  const len = ip.length;
  if (len < 7 || len > 15) return -1;
  let addr = 0;
  let i = 0;
  for (let octet = 0; octet < 4; octet++) {
    if (i >= len) return -1;
    const c0 = ip.charCodeAt(i);
    if (c0 < 48 || c0 > 57) return -1;
    let val = c0 - 48;
    i++;
    if (c0 !== 48) {
      let digits = 1;
      while (i < len) {
        const c = ip.charCodeAt(i);
        if (c < 48 || c > 57) break;
        if (++digits > 3) return -1;
        val = val * 10 + (c - 48);
        i++;
      }
      if (val > 255) return -1;
    }
    if (octet < 3) {
      if (i >= len || ip.charCodeAt(i) !== 46) return -1;
      i++;
    } else if (i !== len) {
      return -1;
    }
    addr = ((addr << 8) | val) >>> 0;
  }
  return addr;
}

export function relayAllowed(ip) {
  const addr = parseStrictIpv4Int(ip);
  return addr >= 0 && isAllowedIpv4Bytes(addr >>> 24, (addr >>> 16) & 0xff);
}

// Operator allow-list. spec: array or comma/whitespace-separated string of dotted IPv4
// addresses or CIDR blocks. Each entry must be /16 or narrower, canonical (no host bits set),
// unicast and routable as a server address: 0/8, 169.254/16 link-local, 224/4 multicast and
// 240/4 reserved/broadcast are refused. Invalid entries throw so a typo never fails open.
// Returns the normalized entries ("a.b.c.d/n"); empty or unset spec returns [].
export const RELAY_ALLOW_MAX = 32;
export function parseRelayAllowList(spec) {
  if (spec === undefined || spec === null) return [];
  const items = Array.isArray(spec) ? spec : typeof spec === 'string' ? spec.split(/[\s,]+/) : null;
  if (!items) throw Error('Invalid SWG_UDP_ALLOW.');
  const out = [];
  for (const raw of items) {
    if (typeof raw !== 'string') throw Error('Invalid SWG_UDP_ALLOW.');
    const item = raw.trim();
    if (!item) continue;
    const slash = item.indexOf('/');
    const ipPart = slash === -1 ? item : item.slice(0, slash);
    const addr = parseStrictIpv4Int(ipPart);
    if (addr < 0) throw Error(`Invalid SWG_UDP_ALLOW entry: ${item}`);
    let bits = 32;
    if (slash !== -1) {
      const maskPart = item.slice(slash + 1);
      if (maskPart.length < 1 || maskPart.length > 2) throw Error(`Invalid SWG_UDP_ALLOW entry: ${item}`);
      const c0 = maskPart.charCodeAt(0);
      if (c0 < 48 || c0 > 57) throw Error(`Invalid SWG_UDP_ALLOW entry: ${item}`);
      bits = c0 - 48;
      if (maskPart.length === 2) {
        const c1 = maskPart.charCodeAt(1);
        if (c1 < 48 || c1 > 57) throw Error(`Invalid SWG_UDP_ALLOW entry: ${item}`);
        bits = bits * 10 + (c1 - 48);
      }
    }
    if (bits < 16 || bits > 32) throw Error(`SWG_UDP_ALLOW entry wider than /16: ${item}`);
    const mask = bits === 32 ? 0xffffffff : (~(0xffffffff >>> bits)) >>> 0;
    if (((addr & mask) >>> 0) !== addr) throw Error(`SWG_UDP_ALLOW entry has host bits set: ${item}`);
    const a = addr >>> 24;
    const b = (addr >>> 16) & 0xff;
    if (a === 0 || a >= 224 || (a === 169 && b === 254) || (bits === 32 && (addr & 0xff) === 255))
      throw Error(`SWG_UDP_ALLOW entry is not a unicast server range: ${item}`);
    const norm = `${ipPart}/${bits}`;
    if (!out.includes(norm)) out.push(norm);
  }
  if (out.length > RELAY_ALLOW_MAX) throw Error(`SWG_UDP_ALLOW has more than ${RELAY_ALLOW_MAX} entries.`);
  return out;
}

// Destination policy for attachUdpRelay: built-in loopback/RFC 1918 plus the parsed list.
// With an empty list it is relayAllowed itself (the default-deny fast path).
export function relayPolicy(list = []) {
  const normalized = parseRelayAllowList(list);
  const count = normalized.length;
  if (count === 0) return relayAllowed;
  const nets = new Uint32Array(count);
  const masks = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const entry = normalized[i];
    const slash = entry.indexOf('/');
    const addr = parseStrictIpv4Int(entry.slice(0, slash));
    const bits = Number(entry.slice(slash + 1));
    nets[i] = addr;
    masks[i] = bits === 32 ? 0xffffffff : (~(0xffffffff >>> bits)) >>> 0;
  }
  const allowInt = addr => {
    if (isAllowedIpv4Bytes(addr >>> 24, (addr >>> 16) & 0xff)) return true;
    for (let i = 0; i < count; i++) {
      if (((addr & masks[i]) >>> 0) === nets[i]) return true;
    }
    return false;
  };
  const fn = ip => {
    const addr = parseStrictIpv4Int(ip);
    return addr >= 0 && allowInt(addr);
  };
  Object.defineProperty(fn, ALLOW_IPV4_INT, { value: allowInt });
  return fn;
}

function classifyIpv4Int(addr) {
  if (addr < 0) return 'invalid';
  const a = addr >>> 24;
  const b = (addr >>> 16) & 0xff;
  const d = addr & 0xff;
  if (a === 0) return 'reserved';
  if (addr === 0xffffffff || d === 255) return 'broadcast';
  if (a === 127) return 'loopback';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return 'private';
  if (a === 169 && b === 254) return 'link-local';
  if (a >= 224 && a <= 239) return 'multicast';
  if (a >= 240) return 'reserved';
  return 'public';
}

export function classifyIpv4(ip) {
  return classifyIpv4Int(parseStrictIpv4Int(ip));
}

export function isPublicUnicastIpv4(ip) {
  return classifyIpv4(ip) === 'public';
}

function compileAllowListInt(normalized) {
  const count = normalized.length;
  if (count === 0) return null;
  const nets = new Uint32Array(count);
  const masks = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const entry = normalized[i];
    const slash = entry.indexOf('/');
    nets[i] = parseStrictIpv4Int(entry.slice(0, slash));
    const bits = Number(entry.slice(slash + 1));
    masks[i] = bits === 32 ? 0xffffffff : (~(0xffffffff >>> bits)) >>> 0;
  }
  return addr => {
    for (let i = 0; i < count; i++) {
      if (((addr & masks[i]) >>> 0) === nets[i]) return true;
    }
    return false;
  };
}

export function relayListMatcher(list = []) {
  const matchInt = compileAllowListInt(parseRelayAllowList(list));
  if (!matchInt) return () => false;
  return ip => {
    const addr = parseStrictIpv4Int(ip);
    return addr >= 0 && matchInt(addr);
  };
}

export function createServerChoiceChecker(allowList = [], defaultHost = '') {
  const normalized = parseRelayAllowList(allowList);
  const inAllowListInt = compileAllowListInt(normalized);
  return (ip, options = undefined) => {
    const allowDefault = Boolean(options?.allowDefault);
    const addr = parseStrictIpv4Int(ip);
    const kind = classifyIpv4Int(addr);
    if (kind === 'invalid') return { ok: false, reason: 'invalid', message: 'Invalid IPv4 address.' };
    if (kind === 'reserved' || kind === 'link-local' || kind === 'multicast' || kind === 'broadcast') {
      return { ok: false, reason: kind, message: `Refused ${kind} address (${ip}).` };
    }
    if (inAllowListInt !== null) {
      if (!inAllowListInt(addr)) {
        return { ok: false, reason: 'not-in-allow-list', message: `Refused address (${ip}): not permitted by SWG_UDP_ALLOW.` };
      }
      return { ok: true, reason: 'allow-list' };
    }
    if (kind === 'public') return { ok: true, reason: 'public' };
    if (allowDefault && defaultHost && ip === defaultHost) return { ok: true, reason: 'default' };
    return { ok: false, reason: kind, message: `Refused ${kind} address (${ip}). Set SWG_UDP_ALLOW to allow ${kind} servers.` };
  };
}

export function checkServerChoiceIp(ip, allowList = [], defaultHost = '', options = undefined) {
  return createServerChoiceChecker(allowList, defaultHost)(ip, options);
}

function writeIpv4Bytes(buf, offset, ip) {
  let start = 0;
  let octet = 0;
  const len = ip.length;
  for (let i = 0; i <= len && octet < 4; i++) {
    if (i === len || ip.charCodeAt(i) === 46) {
      let val = 0;
      let valid = i > start;
      for (let j = start; j < i; j++) {
        const d = ip.charCodeAt(j) - 48;
        if (d < 0 || d > 9) { valid = false; break; }
        val = val * 10 + d;
      }
      buf[offset + octet++] = valid ? val : Number(ip.slice(start, i));
      start = i + 1;
    }
  }
  while (octet < 4) buf[offset + octet++] = 0;
}

function isAllowedIpv4Bytes(a, b) {
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function encodeFrame(payload, opcode = 2) {
  const n = payload.length;
  const headLen = n < 126 ? 2 : n < 65536 ? 4 : 10;
  const frame = Buffer.allocUnsafe(headLen + n);
  frame[0] = 0x80 | opcode;
  if (headLen === 2) {
    frame[1] = n;
  } else if (headLen === 4) {
    frame[1] = 126;
    frame[2] = n >>> 8;
    frame[3] = n & 0xff;
  } else {
    frame[1] = 127;
    frame.writeBigUInt64BE(BigInt(n), 2);
  }
  if (n > 0) frame.set(payload, headLen);
  return frame;
}

function encodeUdpFrameInt(msg, ipInt, port) {
  const msgLen = msg.length;
  const payloadLen = 6 + msgLen;
  const headLen = payloadLen < 126 ? 2 : payloadLen < 65536 ? 4 : 10;
  const frame = Buffer.allocUnsafe(headLen + payloadLen);
  frame[0] = 0x82;
  if (headLen === 2) {
    frame[1] = payloadLen;
  } else if (headLen === 4) {
    frame[1] = 126;
    frame[2] = payloadLen >>> 8;
    frame[3] = payloadLen & 0xff;
  } else {
    frame[1] = 127;
    frame.writeBigUInt64BE(BigInt(payloadLen), 2);
  }
  frame[headLen] = (ipInt >>> 24) & 0xff;
  frame[headLen + 1] = (ipInt >>> 16) & 0xff;
  frame[headLen + 2] = (ipInt >>> 8) & 0xff;
  frame[headLen + 3] = ipInt & 0xff;
  frame[headLen + 4] = (port >>> 8) & 0xff;
  frame[headLen + 5] = port & 0xff;
  if (msgLen > 0) frame.set(msg, headLen + 6);
  return frame;
}

function encodeUdpFrame(msg, ip, port) {
  const ipInt = parseStrictIpv4Int(ip);
  if (ipInt >= 0) return encodeUdpFrameInt(msg, ipInt, port);
  const payloadLen = 6 + msg.length;
  const headLen = payloadLen < 126 ? 2 : payloadLen < 65536 ? 4 : 10;
  const frame = Buffer.allocUnsafe(headLen + payloadLen);
  frame[0] = 0x82;
  if (headLen === 2) {
    frame[1] = payloadLen;
  } else if (headLen === 4) {
    frame[1] = 126;
    frame[2] = payloadLen >>> 8;
    frame[3] = payloadLen & 0xff;
  } else {
    frame[1] = 127;
    frame.writeBigUInt64BE(BigInt(payloadLen), 2);
  }
  writeIpv4Bytes(frame, headLen, ip);
  frame[headLen + 4] = (port >>> 8) & 0xff;
  frame[headLen + 5] = port & 0xff;
  if (msg.length > 0) frame.set(msg, headLen + 6);
  return frame;
}

function unmaskPayload(b, srcOff, len, m0, m1, m2, m3) {
  const data = Buffer.allocUnsafe(len);
  if (IS_LE && len >= 256) {
    if (Buffer.isBuffer(b)) b.copy(data, 0, srcOff, srcOff + len);
    else data.set(b.subarray(srcOff, srcOff + len), 0);
    const mis = (8 - (data.byteOffset & 7)) & 7;
    for (let k = 0; k < mis; k++) {
      const r = k & 3;
      data[k] ^= r === 0 ? m0 : r === 1 ? m1 : r === 2 ? m2 : m3;
    }
    const r0 = mis & 3;
    const mask32 = r0 === 0
      ? ((m0 | (m1 << 8) | (m2 << 16) | (m3 << 24)) >>> 0)
      : r0 === 1
        ? ((m1 | (m2 << 8) | (m3 << 16) | (m0 << 24)) >>> 0)
        : r0 === 2
          ? ((m2 | (m3 << 8) | (m0 << 16) | (m1 << 24)) >>> 0)
          : ((m3 | (m0 << 8) | (m1 << 16) | (m2 << 24)) >>> 0);
    const mask64 = (BigInt(mask32) << 32n) | BigInt(mask32);
    const qwords = (len - mis) >>> 3;
    const u64 = new BigUint64Array(data.buffer, data.byteOffset + mis, qwords);
    for (let q = 0; q < qwords; q++) u64[q] ^= mask64;
    for (let i = mis + (qwords << 3); i < len; i++) {
      const r = i & 3;
      data[i] ^= r === 0 ? m0 : r === 1 ? m1 : r === 2 ? m2 : m3;
    }
    return data;
  }
  let i = 0;
  const aligned = len & ~3;
  for (; i < aligned; i += 4) {
    data[i] = b[srcOff + i] ^ m0;
    data[i + 1] = b[srcOff + i + 1] ^ m1;
    data[i + 2] = b[srcOff + i + 2] ^ m2;
    data[i + 3] = b[srcOff + i + 3] ^ m3;
  }
  if (i < len) {
    data[i] = b[srcOff + i] ^ m0;
    if (i + 1 < len) {
      data[i + 1] = b[srcOff + i + 1] ^ m1;
      if (i + 2 < len) data[i + 2] = b[srcOff + i + 2] ^ m2;
    }
  }
  return data;
}

// Incremental RFC 6455 parser for client frames (always masked). Returns complete messages.
export class FrameReader {
  #buf = Buffer.alloc(0);
  #head = 0;
  #tail = 0;
  #parts = [];
  #fragOpcode = null;
  #fragBytes = 0;
  #append(chunk) {
    if (chunk.length === 0) return;
    const unread = this.#tail - this.#head;
    const need = unread + chunk.length;
    if (this.#tail + chunk.length > this.#buf.length) {
      if (need <= this.#buf.length) {
        this.#buf.copy(this.#buf, 0, this.#head, this.#tail);
      } else {
        const cap = Math.max(256, this.#buf.length * 2, need);
        const next = Buffer.allocUnsafe(cap);
        if (unread > 0) this.#buf.copy(next, 0, this.#head, this.#tail);
        this.#buf = next;
      }
      this.#head = 0;
      this.#tail = unread;
    }
    this.#buf.set(chunk, this.#tail);
    this.#tail += chunk.length;
  }
  pushEach(chunk, onFrame) {
    if (!(chunk instanceof Uint8Array)) throw new FrameError('frame', 1002);
    const direct = this.#head === this.#tail;
    let b, h, end;
    if (direct) {
      if (chunk.length === 0) return;
      b = chunk;
      h = 0;
      end = chunk.length;
    } else {
      this.#append(chunk);
      b = this.#buf;
      h = this.#head;
      end = this.#tail;
    }
    for (;;) {
      const avail = end - h;
      if (avail < 2) break;
      const b0 = b[h], b1 = b[h + 1];
      const fin = b0 & 0x80, rsv = b0 & 0x70, opcode = b0 & 0x0f, masked = b1 & 0x80;
      let len = b1 & 0x7f, off = 2;
      // Validate 2-byte header immediately before waiting for extended length bytes.
      if (!masked) throw new FrameError('unmasked', 1002);
      if (rsv !== 0) throw new FrameError('rsv', 1002);
      if (isReservedOpcode(opcode)) throw new FrameError('opcode', 1002);
      if (opcode >= 8 && (!fin || len > 125)) throw new FrameError('control', 1002);
      if (len === 126) {
        if (avail < 4) break;
        len = (b[h + 2] << 8) | b[h + 3];
        off = 4;
      } else if (len === 127) {
        if (avail < 10) break;
        if ((b[h + 2] | b[h + 3] | b[h + 4] | b[h + 5] | b[h + 6] | b[h + 7]) !== 0) {
          throw new FrameError('frame', 1009);
        }
        len = (b[h + 8] << 8) | b[h + 9];
        off = 10;
      }
      if (len > MAX_DATAGRAM + 6) throw new FrameError('frame', 1009);
      const total = off + 4 + len;
      if (avail < total) break;
      const maskOff = h + off;
      const data = unmaskPayload(b, maskOff + 4, len, b[maskOff], b[maskOff + 1], b[maskOff + 2], b[maskOff + 3]);
      h += total;
      if (opcode >= 8) {
        if (opcode === 8) {
          if (data.length === 1 || (data.length >= 2 && !isValidCloseCode((data[0] << 8) | data[1]))) {
            if (direct) {
              if (h < end) this.#append(chunk.subarray(h));
            } else {
              this.#head = h;
            }
            throw new FrameError('close', 1002);
          }
          if (data.length > 2) {
            try { utf8Fatal.decode(data.subarray(2)); }
            catch {
              if (direct) {
                if (h < end) this.#append(chunk.subarray(h));
              } else {
                this.#head = h;
              }
              throw new FrameError('close', 1007);
            }
          }
          onFrame(opcode, data);
          break;
        }
        if (onFrame(opcode, data) === false) break;
        continue;
      }
      if (fin && opcode !== 0 && this.#fragOpcode === null && this.#parts.length === 0) {
        if (onFrame(opcode, data) === false) break;
        continue;
      }
      if (opcode === 0 && this.#fragOpcode === null && this.#parts.length === 0) throw new FrameError('fragment', 1002);
      if (opcode !== 0 && (this.#fragOpcode !== null || this.#parts.length > 0)) throw new FrameError('fragment', 1002);
      if (opcode !== 0 && !fin) this.#fragOpcode = opcode;
      if (this.#parts.length >= MAX_FRAGMENTS) throw new FrameError('fragment', 1002);
      this.#parts.push(data);
      this.#fragBytes += data.length;
      if (this.#fragBytes > MAX_DATAGRAM + 6) throw new FrameError('frame', 1009);
      if (fin) {
        const msgOpcode = opcode === 0 ? this.#fragOpcode : opcode;
        const assembled = this.#parts.length === 1 ? this.#parts[0] : Buffer.concat(this.#parts);
        this.#parts.length = 0;
        this.#fragOpcode = null;
        this.#fragBytes = 0;
        if (onFrame(msgOpcode, assembled) === false) break;
      }
    }
    if (direct) {
      if (h < end) this.#append(chunk.subarray(h));
    } else if (h === end) {
      if (this.#buf.length > READER_REUSE_LIMIT) this.#buf = Buffer.alloc(0);
      this.#head = 0;
      this.#tail = 0;
    } else {
      this.#head = h;
    }
  }
  push(chunk) {
    const out = [];
    this.pushEach(chunk, (opcode, data) => { out.push({ opcode, data }); });
    return out;
  }
}

export function attachUdpRelay(server, {
  path = '/udp',
  allow = relayAllowed,
  maxSessions = DEFAULT_MAX_SESSIONS,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  log = null,
  onBlocked = null,
  observe = null,
} = {}) {
  let recvBufferLogged = false;
  // Call on a bound socket. Logs the OS grant once per relay.
  const sizeRecvBuffer = sock => {
    try { sock.setRecvBufferSize(RELAY_RECV_BUFFER); } catch {}
    // macOS caps a datagram at the send buffer, 9216 bytes by default. Raise it, never shrink it.
    try { if (sock.getSendBufferSize() < MAX_DATAGRAM) sock.setSendBufferSize(MAX_DATAGRAM); } catch {}
    if (recvBufferLogged || typeof log !== 'function') return;
    recvBufferLogged = true;
    let granted = 0;
    try { granted = sock.getRecvBufferSize(); } catch {}
    try { log(`udp relay: receive buffer requested ${RELAY_RECV_BUFFER} bytes, granted ${granted}`); } catch {}
  };
  const sessionLimit = Number.isInteger(maxSessions) && maxSessions >= 0 ? maxSessions : DEFAULT_MAX_SESSIONS;
  const allowInt = typeof allow === 'function' && typeof allow[ALLOW_IPV4_INT] === 'function' ? allow[ALLOW_IPV4_INT] : null;
  const idleLimitMs = Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0 ? idleTimeoutMs : 0;
  const counters = {
    activeSessions: 0,
    packetsIn: 0,
    packetsOut: 0,
    bytesIn: 0,
    bytesOut: 0,
    droppedPackets: 0,
    rejectedOrigins: 0,
  };
  // Where a datagram can be lost here, one number per cause. stats().droppedPackets stays the sum of the causes it
  // always counted; pageGone, awayFull and serverQueueCut were never in it.
  const losses = {
    refused: 0,          // the relay policy does not allow the address
    badFrame: 0,         // malformed or unknown frame from the page
    toServerFull: 0,     // page to server: the waiting queue is full
    toServerFailed: 0,   // page to server: no socket, or the system refused the send
    toServerCut: 0,      // page to server: still waiting when its peer was given up
    serverQueueCut: 0,   // page to server: still waiting when the page's link ended
    toPageFull: 0,       // server to page: the page does not read fast enough
    toPageUnknown: 0,    // server to page: from an address this page never spoke to
    awayFull: 0,         // server to page: more than MAX_GAP_BYTES while the page was away
    awayEnded: 0,        // server to page: kept while the page was away, but it did not return
    pageGone: 0,         // server to page: arrived while the page's link was closing
    controlFull: 0,      // a notice of the relay itself did not fit
  };
  // The link between page and relay, and the fullest each queue has been.
  const link = { breaks: 0, returns: 0, longestGapMs: 0 };
  const peaks = { toPageBytes: 0, toServerPackets: 0, toServerBytes: 0, awayBytes: 0 };
  let healthTimer = null;
  let healthText = '';
  // One line in the local log after something was lost or a link broke, at most every HEALTH_LOG_MS. Numbers only:
  // no address, name or id.
  const logHealth = () => {
    if (healthTimer !== null) { clearTimeout(healthTimer); healthTimer = null; }
    if (typeof log !== 'function') return;
    const lost = Object.entries(losses).filter(([, n]) => n > 0).map(([k, n]) => `${k}=${n}`).join(' ');
    const text = `lost since start: ${lost || 'nothing'}; link breaks ${link.breaks}, returns ${link.returns}, longest gap ${link.longestGapMs} ms`;
    if (text === healthText) return;
    healthText = text;
    try { log(`udp relay: ${text}; fullest queue to page ${peaks.toPageBytes} bytes, to server ${peaks.toServerPackets} packets`); } catch {}
  };
  const noteHealth = () => {
    if (healthTimer !== null || typeof log !== 'function') return;
    healthTimer = setTimeout(logHealth, HEALTH_LOG_MS);
    healthTimer.unref?.();
  };
  const lose = (cause, n = 1) => { losses[cause] += n; noteHealth(); };
  // The same for the causes that stats().droppedPackets has always counted.
  const drop = cause => { counters.droppedPackets++; lose(cause); };
  // When each page's link broke (id -> time), so that its return can be counted and timed.
  const brokenAt = new Map();
  const linkBroke = id => {
    link.breaks++;
    noteHealth();
    if (id === null) return;
    brokenAt.delete(id);
    if (brokenAt.size >= DEFAULT_MAX_SESSIONS) brokenAt.delete(brokenAt.keys().next().value);
    brokenAt.set(id, performance.now());
  };
  const linkBack = id => {
    const at = brokenAt.get(id);
    if (at === undefined) return;
    brokenAt.delete(id);
    link.returns++;
    link.longestGapMs = Math.max(link.longestGapMs, Math.round(performance.now() - at));
    noteHealth();
  };
  let pendingWarnAt = -Infinity;
  let pendingWarnSuppressed = 0;
  const warnPendingCap = (pendingLen, bytes) => {
    const now = performance.now();
    if (now - pendingWarnAt < PENDING_WARN_INTERVAL_MS) {
      pendingWarnSuppressed++;
      return;
    }
    const extra = pendingWarnSuppressed > 0 ? ` (${pendingWarnSuppressed} suppressed)` : '';
    pendingWarnAt = now;
    pendingWarnSuppressed = 0;
    console.warn(`[udp-relay] pending queue cap reached (count=${pendingLen}, bytes=${bytes}); dropping datagram${extra}`);
  };
  let lastBlocked = null;
  const recordBlocked = (ip, port) => {
    lastBlocked = { ip, port, at: Date.now() };
    if (typeof onBlocked === 'function') {
      try { onBlocked(ip, port); } catch {}
    }
  };
  const sessions = new Set();
  const policyListeners = new Set();
  // Farewells of sessions that ended abnormally wait FAREWELL_GRACE_MS for the same page
  // socket to come back. It comes back when, after the end, a session either names the same page
  // socket ("SWG-RESUME/1 <32 hex>", sent on every (re)open) or registers the identical
  // farewell again for that peer (the shim repeats them on reopen); where both sides carry an id the
  // ids must match. A copy already held by another live tab never suppresses a farewell (two tabs
  // on one PC are normal). parked: id -> record; parkedBytes: peer|datagram -> record.
  const parked = new Map();
  const parkedBytes = new Map();
  const parkedAnon = new Set();
  const farewellKey = (peerKey, datagram) => peerKey + '|' + datagram.toString('base64');
  const farewellCounts = { registered: 0, sent: 0, parked: 0, resumed: 0 };
  // Open session per resume id -> its close(). A page that returns before its old link was seen to end
  // closes that link here, so there is never more than one.
  const livePages = new Map();
  const keepForSeat = (seat, item, bytes) => {
    if (seat.gapBytes + bytes > MAX_GAP_BYTES) { lose('awayFull'); return; }
    seat.gapBytes += bytes;
    if (seat.gapBytes > peaks.awayBytes) peaks.awayBytes = seat.gapBytes;
    seat.gap.push(item);
  };
  // Collect what arrives on the kept sockets, in order, until the page is back or the time is over.
  const holdSeat = seat => {
    const keep = (item, bytes) => keepForSeat(seat, item, bytes);
    const known = new Set(seat.peers.map(p => p.peerKey));
    const hold = (sock, peer) => {
      sock.removeAllListeners('message');
      sock.removeAllListeners('error');
      sock.on('message', (msg, rinfo) => {
        if (known.has(`${rinfo.address}:${rinfo.port}`)) keep({ msg, rinfo }, msg.length + 64);
        else lose('toPageUnknown');
      });
      sock.on('error', err => { if (peer && PORT_CLOSED_UDP_ERRORS.has(err?.code)) keep({ ip: peer.ip, port: peer.port }, 64); });
    };
    hold(seat.udp, null);
    for (const peer of seat.peers) if (peer.sock) hold(peer.sock, peer);
  };
  // Send each farewell from its own socket, then close the sockets (after the sends or a short limit).
  const sendFarewells = (items, socks) => {
    let open = items.length;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(limit);
      for (const sock of socks) { try { sock.close(); } catch {} }
    };
    const limit = setTimeout(finish, FAREWELL_SEND_MS);
    limit.unref?.();
    const sent = () => { if (--open <= 0) finish(); };
    if (!open) return finish();
    for (const { sock, connected, datagram, port, ip } of items) {
      try {
        if (connected) sock.send(datagram, sent);
        else sock.send(datagram, port, ip, sent);
        farewellCounts.sent++;
      } catch { sent(); }
    }
  };
  const closeAll = () => {
    for (const fn of [...sessions]) fn(1001);
    for (const record of [...parked.values(), ...parkedAnon]) record.send();
    if (healthTimer !== null) logHealth();
  };
  server.once('close', closeAll);
  server.on('upgrade', (req, socket, head) => {
    const address = server.address();
    const reject = code => {
      socket.on('error', () => {});
      if (socket.destroyed || socket.writable === false) { socket.destroy?.(); return; }
      const timer = setTimeout(() => socket.destroy?.(), CLOSE_FLUSH_MS);
      timer.unref?.();
      socket.once?.('close', () => clearTimeout(timer));
      try {
        socket.end(`HTTP/1.1 ${code} ${STATUS_TEXT[code] ?? 'Error'}\r\nConnection: close\r\n\r\n`);
      } catch {
        clearTimeout(timer);
        socket.destroy?.();
      }
    };
    if (!address || typeof address !== 'object' || !Number.isInteger(address.port) || address.port < 1 || address.port > 65535) return reject(400);
    const local = '127.0.0.1:' + address.port;
    let parsedUrl;
    try {
      if (typeof req.url !== 'string' || !req.url) return reject(400);
      parsedUrl = new URL(req.url, 'http://' + local);
    } catch {
      return reject(400);
    }
    const rawPath = req.url.split('?', 1)[0];
    if (!req.url.startsWith('/') || rawPath !== path || parsedUrl.pathname !== path) return reject(404);
    if (req.socket?.remoteAddress !== '127.0.0.1') { counters.rejectedOrigins++; return reject(403); }
    if (hasDuplicateHost(req)) return reject(400);
    const site = req.headers?.['sec-fetch-site'];
    if (req.headers?.host !== local || req.headers?.origin !== 'http://' + local ||
        (site !== undefined && site !== 'same-origin')) { counters.rejectedOrigins++; return reject(403); }
    const key = req.headers['sec-websocket-key'];
    if (req.method !== 'GET' || !isHttp11OrLater(req) ||
        !hasUpgradeConnection(req.headers.connection) ||
        typeof req.headers.upgrade !== 'string' || req.headers.upgrade.toLowerCase() !== 'websocket' ||
        req.headers['sec-websocket-version'] !== '13' || !isValidWsKey(key)) return reject(400);
    if (counters.activeSessions >= sessionLimit) return reject(503);
    if (socket.destroyed || !socket.writable) return;
    const accept = createHash('sha1').update(key + GUID).digest('base64');
    let closed = false;
    let closing = false;
    let closingCode = 1000;
    let closeTimer = null;
    let drainTimer = null;
    let idleTimer = null;
    let bindSettled = false;
    let udp = null;
    let udpPortLocked = false;
    let udpPrimaryAssigned = false;
    let udpPrimaryPeer = null;
    let udpPrimaryReplied = false;
    let udpConnecting = false;
    let udpConnected = false;
    let udpConnectedPeer = null;
    let udpDisconnectPending = false;
    let udpInFlight = 0;
    let sessionCounted = false;
    let inFlightUdp = 0;
    let pendingUdpBytes = 0;
    let socketPaused = false;
    let lastMsgIp = '';
    let lastMsgPort = -1;
    let lastMsgKey = '';
    let lastMsgIpInt = -1;
    let lastOutIpInt = -1;
    let lastOutPort = -1;
    let lastOutIp = '';
    let lastOutKey = '';
    let lastActivityAt = 0;
    let mruPeer = null;
    const pendingUdp = [];
    let pendingUdpHead = 0;
    // Server to page: handed to this link, but still in this process because the page reads slowly.
    const unsent = [];
    let unsentHead = 0;
    const onSent = err => {
      if (err) return;
      if (++unsentHead === unsent.length || unsentHead === 4096) { unsent.splice(0, unsentHead); unsentHead = 0; }
    };
    const peers = new Map();
    const unreachState = new Map();
    const clearCloseTimer = () => { if (closeTimer !== null) { clearTimeout(closeTimer); closeTimer = null; } };
    const clearDrainTimer = () => { if (drainTimer !== null) { clearTimeout(drainTimer); drainTimer = null; } };
    const clearIdleTimer = () => { if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null; } };
    const pauseRead = () => {
      if (!socketPaused && !closed && !socket.destroyed && typeof socket.pause === 'function') {
        socketPaused = true;
        socket.pause();
      }
    };
    const maybeResumeRead = () => {
      if (socketPaused && !closed && !closing && !socket.destroyed && inFlightUdp + (pendingUdp.length - pendingUdpHead) <= UDP_LOW_WATER && typeof socket.resume === 'function') {
        socketPaused = false;
        socket.resume();
      }
    };
    const shiftPending = () => {
      const item = pendingUdp[pendingUdpHead];
      pendingUdp[pendingUdpHead++] = undefined;
      pendingUdpBytes -= item.payload.length;
      if (pendingUdpHead === pendingUdp.length) {
        pendingUdp.length = 0;
        pendingUdpHead = 0;
      } else if (pendingUdpHead >= 256 && pendingUdpHead * 2 >= pendingUdp.length) {
        const rem = pendingUdp.length - pendingUdpHead;
        pendingUdp.copyWithin(0, pendingUdpHead);
        pendingUdp.length = rem;
        pendingUdpHead = 0;
      }
      return item;
    };
    const dropPendingForPeer = peerKey => {
      let write = pendingUdpHead;
      for (let read = pendingUdpHead; read < pendingUdp.length; read++) {
        const item = pendingUdp[read];
        if (item.peerKey === peerKey) {
          pendingUdpBytes -= item.payload.length;
          drop('toServerCut');
        } else {
          pendingUdp[write++] = item;
        }
      }
      pendingUdp.length = write;
      if (pendingUdpHead === pendingUdp.length) {
        pendingUdp.length = 0;
        pendingUdpHead = 0;
      }
    };
    const maybeReleasePrimary = () => {
      if (udpPrimaryPeer === null && !udpConnected && !udpConnecting && udpInFlight === 0) {
        udpPrimaryAssigned = false;
        udpPrimaryReplied = false;
      }
    };
    const emitUnreach = (ip, port) => {
      if (closed || closing || socket.destroyed || !socket.writable) return;
      if (!Number.isInteger(port) || port < 1 || port > 65535 || parseStrictIpv4Int(ip) < 0) return;
      if (allow !== relayAllowed && !allow(ip)) return;
      if (socket.writableLength > MAX_WRITE_BUFFER) { drop('controlFull'); return; }
      const msg = Buffer.from(`SWG-ICMP/1 unreach ${ip} ${port}`);
      const payloadLen = 6 + msg.length;
      const headLen = payloadLen < 126 ? 2 : payloadLen < 65536 ? 4 : 10;
      if (socket.writableLength + headLen + payloadLen > MAX_WRITE_BUFFER) { drop('controlFull'); return; }
      const peerKey = `${ip}:${port}`;
      const now = Date.now();
      const state = unreachState.get(peerKey);
      if (state && now >= state.windowStart && now - state.windowStart < UNREACH_COOLDOWN_MS) {
        unreachState.delete(peerKey);
        unreachState.set(peerKey, state);
        if (state.count >= UNREACH_BURST) return;
        state.count++;
      } else {
        if (state) {
          unreachState.delete(peerKey);
        } else if (unreachState.size >= MAX_PEERS) {
          unreachState.delete(unreachState.keys().next().value);
        }
        unreachState.set(peerKey, { windowStart: now, count: 1 });
      }
      const frame = encodeUdpFrameInt(msg, 0, 0);
      try {
        socket.write(frame);
      } catch {
        return close();
      }
      touchIdle();
    };
    // Control frames from 0.0.0.0:0 to the page, and the verdicts this page has been told.
    const writeControl = text => {
      if (closed || closing || socket.destroyed || !socket.writable) return false;
      const msg = Buffer.from(text);
      const payloadLen = 6 + msg.length;
      const headLen = payloadLen < 126 ? 2 : 4;
      if (socket.writableLength + headLen + payloadLen > MAX_WRITE_BUFFER) { drop('controlFull'); return false; }
      try {
        socket.write(encodeUdpFrame(msg, '0.0.0.0', 0));
      } catch {
        close();
        return false;
      }
      return true;
    };
    const verdicts = new Map();
    // Verdicts that could not be written (page not reading); sent again when it reads.
    const unsentVerdicts = new Set();
    let wantsVerdicts = false;
    // This session's farewells (peerKey -> Terminate datagram) and whether the page said goodbye.
    const farewells = new Map();
    // the gateway's reader of the picked server's replies (lib/server-named.js), if any.
    let watcher = null;
    if (typeof observe === 'function') { try { watcher = observe() ?? null; } catch { watcher = null; } }
    const dropFarewell = peerKey => { farewells.delete(peerKey); };
    let pageId = null;
    const onResume = data => {
      const text = data.toString('latin1', 6);
      if (!/^SWG-RESUME\/1 [0-9a-f]{32}$/.test(text)) { drop('badFrame'); return; }
      if (pageId !== null) return;   // one id per session (the first)
      pageId = text.slice(13);
      // The same page socket is back after a drop. Its old link may not have been seen to end yet: end it now, so
      // its later close event finds nothing left to do.
      livePages.get(pageId)?.();
      livePages.set(pageId, close);
      linkBack(pageId);
      const waiting = parked.get(pageId);
      if (!waiting) return;
      // Only a session that has not sent anything yet can take the old sockets over (the page names itself first).
      if (waiting.seat && peers.size === 0 && pendingUdpHead === pendingUdp.length && !udpPrimaryAssigned) takeSeat(waiting.take());
      else waiting.cancel();
    };
    let goodbye = false;
    const onFarewell = data => {
      if (data.length < 22 || data.toString('latin1', 6, 16) !== 'SWG-TERM/1') { drop('badFrame'); return; }
      const ip = `${data[16]}.${data[17]}.${data[18]}.${data[19]}`;
      const port = (data[20] << 8) | data[21];
      const datagram = data.subarray(22);
      if (port === 0 || datagram.length > MAX_FAREWELL) { drop('badFrame'); return; }
      const peerKey = `${ip}:${port}`;
      if (!datagram.length) { dropFarewell(peerKey); return; }
      if (!verdictOf(ip)) { drop('refused'); return; }
      const copy = Buffer.from(datagram);
      dropFarewell(peerKey);
      if (farewells.size >= MAX_PEERS) dropFarewell(farewells.keys().next().value);
      farewells.set(peerKey, copy);
      farewellCounts.registered++;
      const waiting = parkedBytes.get(farewellKey(peerKey, copy));
      if (waiting && (waiting.id === null || pageId === null || waiting.id === pageId)) waiting.cancel();
    };
    const verdictOf = ip => (allow === relayAllowed ? relayAllowed(ip) : Boolean(allow(ip)));
    const sendVerdict = (ip, ok, now = Date.now()) => {
      if (!wantsVerdicts) return;
      const prev = verdicts.get(ip);
      if (prev && prev.ok === ok && now - prev.at < VERDICT_REPEAT_MS) return;
      if (!writeControl(`SWG-VERDICT/1 ${ok ? 'allow' : 'deny'} ${ip}`)) {
        if (unsentVerdicts.size < MAX_PEERS) unsentVerdicts.add(ip);
        return;
      }
      unsentVerdicts.delete(ip);
      if (prev) verdicts.delete(ip);
      else if (verdicts.size >= MAX_PEERS) verdicts.delete(verdicts.keys().next().value);
      verdicts.set(ip, { ok, at: now });
    };
    const refused = (ip, port) => {
      drop('refused');
      recordBlocked(ip, port);
      sendVerdict(ip, false);
    };
    const onAsk = data => {
      const m = ASK_RE.exec(data.toString('latin1', 6, Math.min(data.length, 64)));
      const port = m ? Number(m[2]) : 0;
      if (!m || parseStrictIpv4Int(m[1]) < 0 || port < 1 || port > 65535) { drop('badFrame'); return; }
      const ip = m[1];
      wantsVerdicts = true;
      const ok = verdictOf(ip);
      if (!ok) recordBlocked(ip, port);
      sendVerdict(ip, ok);
    };
    const retryVerdicts = () => {
      if (!unsentVerdicts.size || closed || closing || socket.writableLength > MAX_WRITE_BUFFER / 2) return;
      for (const ip of [...unsentVerdicts]) {
        unsentVerdicts.delete(ip);
        sendVerdict(ip, verdictOf(ip));
      }
    };
    const recheckPolicy = () => {
      if (closed || closing) return;
      for (const [ip, v] of [...verdicts]) {
        const ok = verdictOf(ip);
        if (ok !== v.ok) sendVerdict(ip, ok);
      }
    };
    const forwardInbound = (msg, rinfo, peerKey = `${rinfo.address}:${rinfo.port}`, ipInt = -1) => {
      if (closed || closing || socket.destroyed || !socket.writable) { lose('pageGone'); return; }
      const peer = touchPeer(peerKey);
      if (!peer || (allow !== relayAllowed && !(allowInt !== null ? allowInt(peer.ipInt) : allow(rinfo.address)))) {
        drop(peer ? 'refused' : 'toPageUnknown');
        return;
      }
      // Read before the page gets it, so an address the server names is allowed by the time the page uses it.
      if (watcher !== null) { try { watcher.in(rinfo.address, rinfo.port, msg); } catch {} }
      const payloadLen = 6 + msg.length;
      const headLen = payloadLen < 126 ? 2 : payloadLen < 65536 ? 4 : 10;
      const wl = socket.writableLength;
      if (wl > MAX_WRITE_BUFFER || wl + headLen + payloadLen > MAX_WRITE_BUFFER) { drop('toPageFull'); return; }
      const frame = encodeUdpFrameInt(msg, ipInt >= 0 ? ipInt : peer.ipInt, rinfo.port);
      try {
        unsent.push({ msg, rinfo });
        socket.write(frame, onSent);
      } catch {
        return close();
      }
      if (closed) return;
      if (wl + headLen + payloadLen > peaks.toPageBytes) peaks.toPageBytes = wl + headLen + payloadLen;
      counters.packetsOut++;
      counters.bytesOut += msg.length;
      touchIdle();
    };
    const disconnectPrimary = () => {
      if (!udp || !udpConnected || !udpPortLocked) return;
      if (udpInFlight > 0) {
        udpDisconnectPending = true;
        return;
      }
      try {
        udp.disconnect();
      } catch (err) {
        if (err?.code === 'ERR_SOCKET_DGRAM_NOT_CONNECTED') {
          udpConnected = false;
          udpConnectedPeer = null;
        }
        udpDisconnectPending = false;
        return;
      }
      udpConnected = false;
      udpConnectedPeer = null;
      udpDisconnectPending = false;
    };
    const evictPeer = entry => {
      if (!entry) return;
      if (entry.usePrimary) {
        entry.closed = true;
        if (udpConnected) disconnectPrimary();
        else if (udpConnecting) udpDisconnectPending = true;
        udpPrimaryPeer = null;
        maybeReleasePrimary();
        return;
      }
      entry.closed = true;
      if (entry.sock) {
        const sock = entry.sock;
        entry.sock = null;
        try { sock.close(); } catch {}
      }
    };
    const touchPeer = peerKey => {
      if (mruPeer !== null && mruPeer.peerKey === peerKey) return mruPeer;
      const entry = peers.get(peerKey);
      if (entry) {
        peers.delete(peerKey);
        peers.set(peerKey, entry);
        mruPeer = entry;
      }
      return entry;
    };
    const wirePeer = (entry, sock) => {
      const { peerKey } = entry;
      sock.on('message', (msg, rinfo) => {
        if (entry.closed) return;
        const same = rinfo.address === entry.ip && rinfo.port === entry.port;
        forwardInbound(msg, rinfo, same ? entry.peerKey : undefined, same ? entry.ipInt : -1);
      });
      sock.on('error', err => {
        if (entry.closed || closed) return;
        if (PORT_CLOSED_UDP_ERRORS.has(err?.code)) {
          emitUnreach(entry.ip, entry.port);
          return;
        }
        // "Host unreachable" and the like pass. The client's own library only counts them and goes on from the
        // same port; a new socket here would have a new port, and the server would no longer know the player.
        if (!entry.connecting && RECOVERABLE_UDP_ERRORS.has(err?.code)) return;
        if (peers.get(peerKey) === entry) {
          peers.delete(peerKey);
          if (mruPeer === entry) mruPeer = null;
        }
        evictPeer(entry);
        dropPendingForPeer(peerKey);
        drainUdp();
        maybeResumeRead();
      });
    };
    // The sockets of a session whose link broke, with what arrived on them since (see close()).
    const takeSeat = seat => {
      if (udp) { const own = udp; udp = null; try { own.close(); } catch {} }
      for (const old of seat.peers) {
        const entry = { ...old, closed: false };
        peers.set(entry.peerKey, entry);
        if (entry.sock) {
          entry.sock.removeAllListeners('message');
          entry.sock.removeAllListeners('error');
          wirePeer(entry, entry.sock);
        }
      }
      mruPeer = null;
      udpPrimaryAssigned = seat.primaryAssigned;
      udpPrimaryPeer = seat.primaryPeer;
      udpPrimaryReplied = seat.primaryReplied;
      for (const [peerKey, datagram] of seat.farewells) farewells.set(peerKey, datagram);
      if (seat.watcher !== null) {
        if (watcher !== null) { try { watcher.close(); } catch {} }
        watcher = seat.watcher;
      }
      seat.udp.removeAllListeners('message');
      seat.udp.removeAllListeners('error');
      usePrimary(seat.udp, seat.portLocked);
      for (const g of seat.gap) {
        if (closed) return;
        if (g.msg) forwardInbound(g.msg, g.rinfo);
        else emitUnreach(g.ip, g.port);
      }
    };
    const ensurePeer = (ip, port, peerKey, ipInt) => {
      let entry = touchPeer(peerKey);
      if (entry) return entry;
      if (peers.size >= MAX_PEERS) {
        const oldestKey = peers.keys().next().value;
        const oldest = peers.get(oldestKey);
        peers.delete(oldestKey);
        if (mruPeer === oldest) mruPeer = null;
        evictPeer(oldest);
      }
      if (!udpPrimaryAssigned) {
        udpPrimaryAssigned = true;
        udpPrimaryPeer = peerKey;
        entry = { ip, port, peerKey, ipInt, usePrimary: true, sock: null, connecting: false, closed: false };
      } else {
        entry = { ip, port, peerKey, ipInt, usePrimary: false, sock: null, connecting: true, closed: false };
        let sock;
        try {
          sock = createSocket('udp4');
        } catch {
          return null;
        }
        entry.sock = sock;
        wirePeer(entry, sock);
        sock.unref?.();
        try {
          sock.connect(port, ip, err => {
            if (entry.closed || closed) {
              try { sock.close(); } catch {}
              return;
            }
            entry.connecting = false;
            if (!err) sizeRecvBuffer(sock);
            if (err) {
              if (peers.get(peerKey) === entry) {
                peers.delete(peerKey);
                if (mruPeer === entry) mruPeer = null;
              }
              evictPeer(entry);
              dropPendingForPeer(peerKey);
              if (err?.code === 'ECONNREFUSED') emitUnreach(ip, port);
            }
            if (!closed) {
              drainUdp();
              maybeResumeRead();
            }
          });
        } catch {
          entry.connecting = false;
          entry.closed = true;
          try { sock.close(); } catch {}
          return null;
        }
      }
      peers.set(peerKey, entry);
      mruPeer = entry;
      return entry;
    };
    const sendDatagram = (entry, ip, port, payload) => {
      const isPrimary = entry.usePrimary;
      const targetSock = isPrimary ? udp : entry.sock;
      if (!targetSock) {
        drop('toServerFailed');
        return;
      }
      const useConnectedSend = isPrimary ? udpConnected : true;
      inFlightUdp++;
      if (isPrimary) udpInFlight++;
      const onSent = err => {
        inFlightUdp--;
        if (isPrimary) {
          udpInFlight--;
          if (udpDisconnectPending && udpInFlight === 0) disconnectPrimary();
          maybeReleasePrimary();
        }
        if (err) {
          if (!closed) {
            if (err.code === 'ECONNREFUSED') emitUnreach(ip, port);
            drop('toServerFailed');
          }
        } else {
          counters.packetsIn++;
          counters.bytesIn += payload.length;
        }
        if (!closed) {
          drainUdp();
          maybeResumeRead();
        }
      };
      try {
        if (useConnectedSend) {
          targetSock.send(payload, onSent);
        } else {
          targetSock.send(payload, port, ip, onSent);
        }
      } catch (err) {
        inFlightUdp--;
        if (isPrimary) {
          udpInFlight--;
          if (udpDisconnectPending && udpInFlight === 0) disconnectPrimary();
          maybeReleasePrimary();
        }
        if (err?.code === 'ECONNREFUSED') emitUnreach(ip, port);
        drop('toServerFailed');
      }
    };
    const drainUdp = () => {
      while (!closed && udp && inFlightUdp < MAX_INFLIGHT_UDP && pendingUdpHead < pendingUdp.length) {
        const item = pendingUdp[pendingUdpHead];
        // A live policy can withdraw an approval while datagrams wait here; check again.
        if (allow !== relayAllowed && allowInt === null && !allow(item.ip)) {
          shiftPending();
          refused(item.ip, item.port);
          continue;
        }
        let entry = touchPeer(item.peerKey);
        if (!entry) {
          entry = ensurePeer(item.ip, item.port, item.peerKey, item.ipInt);
          if (!entry) {
            shiftPending();
            drop('toServerFailed');
            continue;
          }
        }
        if (entry.usePrimary) {
          if (!udpConnected && !udpConnecting && !udpPrimaryReplied && udpPortLocked) {
            udpConnecting = true;
            udpConnectedPeer = { ip: item.ip, port: item.port, peerKey: item.peerKey };
            try {
              udp.connect(item.port, item.ip, err => {
                udpConnecting = false;
                if (closed) return;
                if (err) {
                  udpConnectedPeer = null;
                  udpDisconnectPending = false;
                  udpPrimaryReplied = true;
                } else {
                  udpConnected = true;
                  if (udpDisconnectPending) disconnectPrimary();
                }
                maybeReleasePrimary();
                drainUdp();
                maybeResumeRead();
              });
              break;
            } catch {
              udpConnecting = false;
              udpConnectedPeer = null;
              udpDisconnectPending = false;
              udpPrimaryReplied = true;
              maybeReleasePrimary();
              continue;
            }
          }
          if (udpConnecting) break;
        } else if (entry.connecting) {
          break;
        }
        shiftPending();
        sendDatagram(entry, item.ip, item.port, item.payload);
      }
      maybeResumeRead();
      maybeFinishGracefulClose();
    };
    const maybeFinishGracefulClose = () => {
      if (closing && !closed && bindSettled && pendingUdpHead === pendingUdp.length && inFlightUdp === 0) {
        close(closingCode);
      }
    };
    const beginGracefulClose = code => {
      if (closed || closing) return;
      closing = true;
      closingCode = code;
      clearIdleTimer();
      socket.removeListener?.('data', onData);
      pauseRead();
      if (bindSettled && pendingUdpHead === pendingUdp.length && inFlightUdp === 0) {
        return close(code);
      }
      drainTimer = setTimeout(() => {
        drainTimer = null;
        close(closingCode);
      }, CLOSE_DRAIN_MS);
      drainTimer.unref?.();
      drainUdp();
    };
    const close = closeCode => {
      if (closed) {
        if (!closeCode) { clearCloseTimer(); clearDrainTimer(); clearIdleTimer(); socket.destroy(); }
        return;
      }
      closed = true;
      closing = false;
      if (pendingUdp.length > pendingUdpHead) lose('serverQueueCut', pendingUdp.length - pendingUdpHead);
      pendingUdp.length = 0;
      pendingUdpHead = 0;
      pendingUdpBytes = 0;
      sessions.delete(close);
      policyListeners.delete(recheckPolicy);
      clearDrainTimer();
      clearIdleTimer();
      // Keep the sockets that still owe a farewell open until it is sent.
      const owed = [], held = new Set();
      if (!goodbye && !closeCode) linkBroke(pageId);
      if (pageId !== null && livePages.get(pageId) === close) livePages.delete(pageId);
      // The link broke (no close frame, not our own close) and the page can name itself again: keep all its sockets.
      let seat = null;
      const waiting = unsent.slice(unsentHead);
      unsent.length = unsentHead = 0;
      if (!goodbye && !closeCode && pageId !== null && udp && !udpConnecting && peers.size !== 0 &&
          (farewells.size !== 0 || parked.size < DEFAULT_MAX_SESSIONS)) {
        if (udpConnected) { try { udp.disconnect(); } catch {} udpConnected = false; }
        seat = {
          udp, portLocked: udpPortLocked, primaryAssigned: udpPrimaryAssigned, primaryPeer: udpPrimaryPeer,
          primaryReplied: udpPrimaryReplied, peers: [], farewells: new Map(farewells), watcher, gap: [], gapBytes: 0,
        };
        watcher = null;
        held.add(udp);
        for (const entry of peers.values()) {
          if (entry.closed || entry.connecting) continue;
          seat.peers.push({ ...entry });
          if (entry.sock) held.add(entry.sock);
        }
        // What the old link did not take goes first, then what arrives until the page is back.
        for (const item of waiting) keepForSeat(seat, item, item.msg.length + 64);
        holdSeat(seat);
      }
      if (!seat && !goodbye && !closeCode && waiting.length) lose('pageGone', waiting.length);
      if (watcher !== null) { try { watcher.close(); } catch {} watcher = null; }
      if (farewells.size !== 0) {
        for (const [peerKey, datagram] of farewells) {
          const entry = peers.get(peerKey);
          if (!entry || entry.closed) continue;
          if (entry.usePrimary) {
            if (!udp) continue;
            if (udpConnected && udpConnectedPeer !== entry) {
              try { udp.disconnect(); } catch {}
              udpConnected = false;
            }
            owed.push({ peerKey, sock: udp, connected: udpConnected, datagram, port: entry.port, ip: entry.ip });
            held.add(udp);
          } else if (entry.sock && !entry.connecting) {
            owed.push({ peerKey, sock: entry.sock, connected: true, datagram, port: entry.port, ip: entry.ip });
            held.add(entry.sock);
          }
        }
        farewells.clear();
      }
      for (const entry of peers.values()) {
        entry.closed = true;
        if (entry.sock) {
          const s = entry.sock;
          entry.sock = null;
          if (!held.has(s)) try { s.close(); } catch {}
        }
      }
      peers.clear();
      mruPeer = null;
      unreachState.clear();
      udpConnectedPeer = null;
      udpPrimaryPeer = null;
      udpPrimaryAssigned = false;
      udpConnected = false;
      udpConnecting = false;
      udpDisconnectPending = false;
      if (sessionCounted) { counters.activeSessions--; sessionCounted = false; }
      if (udp) {
        const udpSock = udp;
        udp = null;
        if (!held.has(udpSock)) try { udpSock.close(); } catch {}
      }
      if (owed.length || seat) {
        // A close frame (tab closed or reloaded) or our own close: say goodbye now. An abnormal end
        // (crash, lost connection) waits briefly for the same connection to come back.
        if (goodbye || closeCode) sendFarewells(owed, held);
        else {
          const id = pageId;
          const keys = owed.map(o => farewellKey(o.peerKey, o.datagram));
          let settled = false;
          // how: 'send' the farewells, 'quiet' (close the sockets, say nothing) or 'take' (hand the sockets over).
          const settle = how => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (id !== null && parked.get(id) === record) parked.delete(id);
            for (const key of keys) if (parkedBytes.get(key) === record) parkedBytes.delete(key);
            parkedAnon.delete(record);
            if (how !== 'take' && seat) {
              const lost = seat.gap.filter(g => g.msg).length;
              if (lost) lose('awayEnded', lost);
              seat.gap.length = 0;
              if (seat.watcher !== null) { try { seat.watcher.close(); } catch {} }
            }
            if (how === 'send') return sendFarewells(owed, held);
            farewellCounts.resumed += owed.length;
            if (how === 'quiet') {
              for (const sock of held) { try { sock.close(); } catch {} }
            }
          };
          const record = { id, seat, cancel: () => settle('quiet'), send: () => settle('send'), take: () => { settle('take'); return seat; } };
          const timer = setTimeout(() => settle('send'), FAREWELL_GRACE_MS);
          timer.unref?.();
          if (id !== null) { parked.get(id)?.send(); parked.set(id, record); }
          else parkedAnon.add(record);
          for (const key of keys) parkedBytes.set(key, record);
          farewellCounts.parked += owed.length;
        }
      }
      if (closeCode && !socket.destroyed && socket.writable && socket.writableLength <= MAX_WRITE_BUFFER) {
        const body = Buffer.allocUnsafe(2);
        body.writeUInt16BE(closeCode, 0);
        try {
          socket.end(encodeFrame(body, 8));
          if (!socket.destroyed) {
            closeTimer = setTimeout(() => { closeTimer = null; socket.destroy(); }, CLOSE_FLUSH_MS);
            closeTimer.unref?.();
          }
          return;
        } catch {}
      }
      socket.destroy();
    };
    const scheduleIdle = delay => {
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (closed || closing || !idleLimitMs) return;
        const rem = idleLimitMs - (Date.now() - lastActivityAt);
        if (rem > 0) {
          scheduleIdle(rem);
          return;
        }
        close(1000);
      }, delay);
      idleTimer.unref?.();
    };
    const touchIdle = () => {
      if (closed || closing || !idleLimitMs) return;
      lastActivityAt = Date.now();
      if (idleTimer === null) scheduleIdle(idleLimitMs);
    };
    socket.on('end', () => { if (!closed || closeTimer === null) close(); });
    socket.on('close', () => close());
    socket.on('error', () => close());
    try {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.setNoDelay(true);
    } catch {
      return close();
    }
    if (closed || socket.destroyed || !socket.writable) { close(); return; }
    const reader = new FrameReader();
    const bindLockedUdp = () => new Promise((resolve, reject) => {
      let attempt = 0;
      let settled = false;
      const fail = err => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      const attachTempErr = sock => {
        const tempErr = () => { if (!closed) close(); };
        sock.on('error', tempErr);
        return tempErr;
      };
      const tryBind = () => {
        if (closed) return fail(new Error('closed'));
        let probe;
        try {
          probe = createSocket('udp4');
        } catch (err) {
          return fail(err);
        }
        probe.unref?.();
        let probeFailed = false;
        const onProbeErr = err => {
          if (probeFailed) return;
          probeFailed = true;
          try { probe.close(); } catch {}
          fail(err);
        };
        probe.on('error', onProbeErr);
        try {
          probe.bind(0, '0.0.0.0', () => {
            if (probeFailed) return;
            try {
              const pickedPort = probe.address().port;
              probe.close(() => {
                if (probeFailed) return;
                probe.removeListener('error', onProbeErr);
                if (closed) return fail(new Error('closed'));
                let sock;
                try {
                  sock = createSocket('udp4');
                } catch (err) {
                  return fail(err);
                }
                sock.unref?.();
                let sockFailed = false;
                const onErr = err => {
                  if (sockFailed) return;
                  sockFailed = true;
                  try {
                    sock.removeListener('listening', onListen);
                    try { sock.close(); } catch {}
                    if (closed) return fail(new Error('closed'));
                    if (err?.code === 'EADDRINUSE' && ++attempt < 5) return tryBind();
                    const fallback = createSocket('udp4');
                    fallback.unref?.();
                    let fallbackFailed = false;
                    const onFallbackErr = ferr => {
                      if (fallbackFailed) return;
                      fallbackFailed = true;
                      try { fallback.close(); } catch {}
                      fail(ferr);
                    };
                    fallback.on('error', onFallbackErr);
                    try {
                      fallback.bind(0, '0.0.0.0', () => {
                        if (fallbackFailed) return;
                        const tempErr = attachTempErr(fallback);
                        fallback.removeListener('error', onFallbackErr);
                        if (settled) { try { fallback.close(); } catch {} return; }
                        settled = true;
                        resolve({ sock: fallback, locked: false, tempErr });
                      });
                    } catch (ferr) {
                      onFallbackErr(ferr);
                    }
                  } catch (e) {
                    fail(e);
                  }
                };
                const onListen = () => {
                  if (sockFailed) return;
                  const tempErr = attachTempErr(sock);
                  sock.removeListener('error', onErr);
                  if (settled) { try { sock.close(); } catch {} return; }
                  settled = true;
                  resolve({ sock, locked: true, tempErr });
                };
                sock.on('error', onErr);
                sock.once('listening', onListen);
                try {
                  sock.bind(pickedPort, '0.0.0.0');
                } catch (err) {
                  onErr(err);
                }
              });
            } catch (err) {
              onProbeErr(err);
            }
          });
        } catch (err) {
          onProbeErr(err);
        }
      };
      tryBind();
    });
    const usePrimary = (sock, locked) => {
      udp = sock;
      udpPortLocked = locked;
      sizeRecvBuffer(udp);
      udp.on('message', (msg, rinfo) => {
        if (closed || closing || socket.destroyed || !socket.writable) { lose('pageGone'); return; }
        let peerKey;
        let ipInt;
        if (rinfo.address === lastMsgIp && rinfo.port === lastMsgPort) {
          peerKey = lastMsgKey;
          ipInt = lastMsgIpInt;
        } else if (udpConnectedPeer && rinfo.address === udpConnectedPeer.ip && rinfo.port === udpConnectedPeer.port) {
          peerKey = udpConnectedPeer.peerKey;
          ipInt = parseStrictIpv4Int(rinfo.address);
          lastMsgIp = rinfo.address;
          lastMsgPort = rinfo.port;
          lastMsgKey = peerKey;
          lastMsgIpInt = ipInt;
        } else {
          peerKey = `${rinfo.address}:${rinfo.port}`;
          ipInt = parseStrictIpv4Int(rinfo.address);
          lastMsgIp = rinfo.address;
          lastMsgPort = rinfo.port;
          lastMsgKey = peerKey;
          lastMsgIpInt = ipInt;
        }
        forwardInbound(msg, rinfo, peerKey, ipInt);
        if (udpConnected && udpConnectedPeer && udpConnectedPeer.peerKey === peerKey) {
          udpPrimaryReplied = true;
          disconnectPrimary();
          maybeReleasePrimary();
        }
      });
      udp.on('error', err => {
        if (closed) return;
        const code = err?.code;
        if (PORT_CLOSED_UDP_ERRORS.has(code)) {
          if (udpConnectedPeer) emitUnreach(udpConnectedPeer.ip, udpConnectedPeer.port);
          return;
        }
        if (code && RECOVERABLE_UDP_ERRORS.has(code)) return;
        close();
      });
    };
    const bindPromise = bindLockedUdp();
    if (closed) {
      bindPromise.then(({ sock }) => { try { sock.close(); } catch {} }, () => {});
      return;
    }
    sessions.add(close);
    policyListeners.add(recheckPolicy);
    sessionCounted = true;
    counters.activeSessions++;
    touchIdle();
    bindPromise.then(({ sock, locked, tempErr }) => {
      bindSettled = true;
      if (closed) { try { sock.close(); } catch {} return; }
      if (udp) { try { sock.close(); } catch {} return; }   // took over the sockets of its earlier link meanwhile
      usePrimary(sock, locked);
      if (tempErr) udp.removeListener('error', tempErr);
      drainUdp();
    }, () => {
      bindSettled = true;
      if (!closed && !udp) close(closing ? closingCode : undefined);
    });
    let onDataTouched = false;
    const handleFrame = (opcode, data) => {
      if (closed || closing) return false;
      if (opcode === 8) {
        goodbye = true;
        const code = data.length >= 2 ? ((data[0] << 8) | data[1]) : 1000;
        beginGracefulClose(code);
        return false;
      }
      if (opcode === 9) {
        if (!socket.destroyed && socket.writable && socket.writableLength <= MAX_WRITE_BUFFER) {
          try { socket.write(encodeFrame(data, 10)); } catch { close(); return false; }
        }
        onDataTouched = true;
        return true;
      }
      if (opcode !== 2 || data.length < 6) { if (opcode === 2) drop('badFrame'); return true; }
      const b0 = data[0], b1 = data[1], b2 = data[2], b3 = data[3];
      const port = (data[4] << 8) | data[5];
      if (port === 0) {
        // Control frames to 0.0.0.0:0; others (such as SWG-RESUME) are dropped as before.
        if ((b0 | b1 | b2 | b3) === 0 && data.length >= 16 && data[6] === 0x53) {
          if (data[10] === 0x41) { onAsk(data); onDataTouched = true; return true; }   // "SWG-ASK/1 ..."
          if (data[10] === 0x54) { onFarewell(data); onDataTouched = true; return true; }   // "SWG-TERM/1"
          if (data[10] === 0x52) { onResume(data); onDataTouched = true; return true; }     // "SWG-RESUME/1 <id>"
          if (data.length === 16 && data.toString('latin1', 6) === 'SWG-LIVE/1') { wantsVerdicts = true; onDataTouched = true; return true; }
        }
        drop('badFrame');
        return true;
      }
      const ipInt = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
      if (allow === relayAllowed) {
        if (!isAllowedIpv4Bytes(b0, b1)) {
          refused(`${b0}.${b1}.${b2}.${b3}`, port);
          return true;
        }
      } else if (allowInt !== null) {
        if (!allowInt(ipInt)) {
          refused(`${b0}.${b1}.${b2}.${b3}`, port);
          return true;
        }
      }
      let ip, peerKey;
      if (ipInt === lastOutIpInt && port === lastOutPort) {
        ip = lastOutIp;
        peerKey = lastOutKey;
      } else {
        ip = `${b0}.${b1}.${b2}.${b3}`;
        peerKey = `${ip}:${port}`;
        lastOutIpInt = ipInt;
        lastOutPort = port;
        lastOutIp = ip;
        lastOutKey = peerKey;
      }
      if (allow !== relayAllowed && allowInt === null) {
        if (!allow(ip)) { refused(ip, port); return true; }
      }
      const payload = data.subarray(6);
      if (watcher !== null) { try { watcher.out(ip, port, payload); } catch {} }
      // The client sent its own Terminate for this connection; nothing is owed any more.
      if (farewells.size !== 0 && payload.length <= MAX_FAREWELL) {
        const owed = farewells.get(peerKey);
        if (owed && owed.equals(payload)) dropFarewell(peerKey);
      }
      if (udp && pendingUdpHead === pendingUdp.length && inFlightUdp < MAX_INFLIGHT_UDP) {
        const entry = ensurePeer(ip, port, peerKey, ipInt);
        if (!entry) {
          drop('toServerFailed');
          onDataTouched = true;
          return true;
        }
        const needsPrimaryConnect = entry.usePrimary && !udpConnected && !udpPrimaryReplied && udpPortLocked;
        const waitingConnect = entry.usePrimary ? (udpConnecting || needsPrimaryConnect) : entry.connecting;
        if (!waitingConnect) {
          sendDatagram(entry, ip, port, payload);
          if (inFlightUdp >= MAX_INFLIGHT_UDP) pauseRead();
          onDataTouched = true;
          return true;
        }
      }
      const pendingLen = pendingUdp.length - pendingUdpHead;
      if (pendingLen >= MAX_PENDING_UDP || pendingUdpBytes + payload.length > MAX_PENDING_UDP_BYTES) {
        drop('toServerFull');
        warnPendingCap(pendingLen, pendingUdpBytes);
        pauseRead();
        return true;
      }
      pendingUdp.push({ payload, port, ip, peerKey, ipInt });
      pendingUdpBytes += payload.length;
      if (pendingLen + 1 > peaks.toServerPackets) peaks.toServerPackets = pendingLen + 1;
      if (pendingUdpBytes > peaks.toServerBytes) peaks.toServerBytes = pendingUdpBytes;
      if (inFlightUdp + pendingLen + 1 >= MAX_INFLIGHT_UDP) pauseRead();
      drainUdp();
      onDataTouched = true;
      return true;
    };
    const onData = chunk => {
      if (closed || closing) return;
      onDataTouched = false;
      if (unsentVerdicts.size) retryVerdicts();
      try { reader.pushEach(chunk, handleFrame); } catch (err) { return close(err?.closeCode); }
      if (onDataTouched) touchIdle();
    };
    socket.on('data', onData);
    socket.on('drain', retryVerdicts);
    if (head && head.length > 0) onData(head);
  });
  return {
    stats: () => ({ ...counters }),
    // Farewell (Terminate) bookkeeping, kept apart from the pinned stats() shape.
    farewellStats: () => ({ ...farewellCounts, waiting: parked.size + parkedAnon.size }),
    // Losses by cause, link breaks and returns, and the fullest queues (also kept apart from stats()).
    health: () => ({ losses: { ...losses }, link: { ...link }, peaks: { ...peaks } }),
    lastBlocked: () => (lastBlocked ? { ...lastBlocked } : null),
    clearLastBlocked: () => { lastBlocked = null; },
    // The allow policy changed (approval, new server, cleared choice): every open
    // session re-sends the verdicts that changed, so running pages follow without a reload.
    policyChanged: () => { for (const fn of [...policyListeners]) fn(); },
    close: closeAll,
  };
}
