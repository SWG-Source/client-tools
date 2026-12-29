import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LoginError, LoginSnapshot, Reader, loginMessage, opcode } from '../lib/login.js';
import { connectionHost } from '../lib/destination.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
// Expand as additional lib/parity/*.js modules are migrated.
const BROWSER_PURE_FILES = [
  'lib/login.js',
  'lib/parity/swg-archive-codecs.js',
];

function stripCommentsPreserveLines(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '');
}

function findUnguardedBufferLines(src) {
  const lines = stripCommentsPreserveLines(src).split('\n');
  const unguarded = [];
  const guardStack = []; // brace depths where `if (typeof Buffer !== 'undefined') {` opened
  let braceDepth = 0;
  let pendingTernaryGuard = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hasGuardCheck = /typeof\s+Buffer\s*!==\s*'undefined'/.test(line);
    const strippedLine = line.replace(/typeof\s+Buffer\s*!==\s*'undefined'/g, '');
    const opensGuardBlock = /\bif\s*\(\s*typeof\s+Buffer\s*!==\s*'undefined'\s*\)\s*\{/.test(line);

    const insideGuardBlock = guardStack.length > 0;
    const isTernaryGuarded = pendingTernaryGuard && !hasGuardCheck;
    const hasBufferRef = /\bBuffer\b/.test(strippedLine);

    if (hasBufferRef && !insideGuardBlock && !isTernaryGuarded) {
      // Allow single-line ternary guard: `typeof Buffer !== 'undefined' ? Buffer.from(...) : ...`
      if (!(hasGuardCheck && /\?/.test(line))) {
        unguarded.push({ line: i + 1, text: line.trim() });
      }
    }

    if (opensGuardBlock) {
      guardStack.push(braceDepth + 1);
    }

    if (hasGuardCheck && !opensGuardBlock) {
      pendingTernaryGuard = !line.includes(';');
    } else if (pendingTernaryGuard && line.includes(';')) {
      pendingTernaryGuard = false;
    }

    for (let c = 0; c < line.length; c++) {
      if (line[c] === '{') {
        braceDepth++;
      } else if (line[c] === '}') {
        if (guardStack.length > 0 && braceDepth === guardStack[guardStack.length - 1]) {
          guardStack.pop();
        }
        braceDepth = Math.max(0, braceDepth - 1);
      }
    }
  }
  return unguarded;
}

function withoutBuffer(fn) {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'Buffer');
  Object.defineProperty(globalThis, 'Buffer', {
    value: undefined,
    configurable: true,
    writable: true,
    enumerable: desc?.enumerable ?? false,
  });
  try {
    return fn();
  } finally {
    if (desc) Object.defineProperty(globalThis, 'Buffer', desc);
    else delete globalThis.Buffer;
  }
}

function isPlainUint8(val) {
  return val instanceof Uint8Array && Object.getPrototypeOf(val) === Uint8Array.prototype;
}

const utf8Encoder = new TextEncoder();

function concatUint8(chunks) {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function u16le(v) {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, v, true);
  return out;
}

function u32le(v) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, v >>> 0, true);
  return out;
}

function i32le(v) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, v, true);
  return out;
}

function i64le(v) {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, BigInt(v), true);
  return out;
}

function utf16le(str) {
  const out = new Uint8Array(str.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < str.length; i++) view.setUint16(i * 2, str.charCodeAt(i), true);
  return out;
}

function makeTokenPacket(tokenBytes) {
  return concatUint8([
    u16le(4),
    u32le(opcode('LoginClientToken')),
    u32le(tokenBytes.length),
    tokenBytes,
    u32le(42),
    u16le(0),
  ]);
}

function makeClusterPacket() {
  const name = utf8Encoder.encode('Nebula');
  return concatUint8([
    u16le(3),
    u32le(opcode('LoginEnumCluster')),
    u32le(1), u32le(7), u16le(name.length), name, i32le(-8),
    i32le(10),
  ]);
}

function makeStatusPacket() {
  const addr = utf8Encoder.encode('gateway.invalid');
  return concatUint8([
    u16le(2),
    u32le(opcode('LoginClusterStatus')),
    u32le(1), u32le(7), u16le(addr.length), addr,
    u16le(44463), u16le(0), i32le(-1), i32le(2), i32le(8),
    new Uint8Array(4), i32le(2), new Uint8Array(9),
  ]);
}

function makeCharsPacket() {
  const nameWide = utf16le('Alex');
  return concatUint8([
    u16le(2),
    u32le(opcode('EnumerateCharacterId')),
    u32le(1), u32le(4), nameWide,
    u32le(0x060e51d5), i64le(9007199254740993n), u32le(7), i32le(1),
  ]);
}

test('core browser-pure modules have zero unguarded Buffer references', () => {
  for (const rel of BROWSER_PURE_FILES) {
    const src = readFileSync(join(REPO_ROOT, rel), 'utf8');
    const unguarded = findUnguardedBufferLines(src);
    assert.deepEqual(
      unguarded,
      [],
      `Unguarded Buffer in ${rel}: ${JSON.stringify(unguarded)}`,
    );
  }
});

test('static Buffer guard rejects unguarded Buffer outside guard block or after closing brace', () => {
  const badAfterBlock = [
    'function f(x) {',
    "  if (typeof Buffer !== 'undefined') {",
    '    return Buffer.isBuffer(x)',
    '      ? x',
    '      : Buffer.from(x);',
    '  }',
    '  return Buffer.from(x);',
    '}',
  ].join('\n');
  assert.deepEqual(
    findUnguardedBufferLines(badAfterBlock).map((x) => x.line),
    [7],
  );
});

test('lib/login.js preserves Node Buffer return types and isolates token copy', () => {
  const msg = loginMessage({ username: 'pilot' });
  assert.ok(Buffer.isBuffer(msg));
  const r = new Reader(msg);
  assert.ok(Buffer.isBuffer(r.take(2)));
  assert.equal(r.u32(), opcode('LoginClientId'));
  assert.equal(r.text(), 'pilot');

  const raw = makeTokenPacket(new Uint8Array([0x11, 0x22, 0x33, 0x44]));
  const callerPacket = Buffer.from(raw);
  const snap = new LoginSnapshot();
  snap.receive(callerPacket);
  snap.clear();
  // Buffer.prototype.slice() aliases the caller packet; Uint8Array.prototype.slice.call copies.
  assert.equal(callerPacket[10], 0x11);
  assert.equal(callerPacket[11], 0x22);
  assert.equal(callerPacket[12], 0x33);
  assert.equal(callerPacket[13], 0x44);

  const snap2 = new LoginSnapshot();
  snap2.receive(Buffer.from(raw));
  snap2.receive(Buffer.from(makeClusterPacket()));
  snap2.receive(Buffer.from(makeStatusPacket()));
  snap2.receive(Buffer.from(makeCharsPacket()));
  const handoff = snap2.handoff({ id: '9007199254740993', galaxyId: 7 }, 44463);
  assert.ok(Buffer.isBuffer(handoff.token));
  assert.deepEqual([...handoff.token], [0x11, 0x22, 0x33, 0x44]);
});

test('NET-24: the handoff carries the advertised ConnectionServer address; the gateway follows only trusted ones', () => {
  const snap = new LoginSnapshot();
  snap.receive(Buffer.from(makeTokenPacket(new Uint8Array([1, 2, 3, 4]))));
  snap.receive(Buffer.from(makeClusterPacket()));
  snap.receive(Buffer.from(makeStatusPacket()));
  snap.receive(Buffer.from(makeCharsPacket()));
  const handoff = snap.handoff({ id: '9007199254740993', galaxyId: 7 }, 44463);
  assert.equal(handoff.gameAddress, 'gateway.invalid');
  // Login host 203.0.113.5. Host names and untrusted public hosts keep the login host.
  assert.equal(connectionHost('203.0.113.5', handoff.gameAddress), '203.0.113.5');
  assert.equal(connectionHost('203.0.113.5', '198.51.100.9'), '203.0.113.5');
  assert.equal(connectionHost('203.0.113.5', undefined), '203.0.113.5');
  assert.equal(connectionHost('203.0.113.5', '0.0.0.0'), '203.0.113.5');
  assert.equal(connectionHost('203.0.113.5', '224.0.0.1'), '203.0.113.5');
  // Private, loopback and operator-listed addresses are followed, as native does.
  assert.equal(connectionHost('203.0.113.5', '10.0.0.7'), '10.0.0.7');
  assert.equal(connectionHost('127.0.0.1', '192.168.1.20'), '192.168.1.20');
  assert.equal(connectionHost('203.0.113.5', ' 198.51.100.9 ', ['198.51.100.0/24']), '198.51.100.9');
});

test('lib/login.js round-trips cleanly with globalThis.Buffer === undefined', () => {
  const prebuiltBuffer = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const res = withoutBuffer(() => {
    const crc = opcode('LoginClientId');
    const msg = loginMessage({ username: 'pilot' });

    const r = new Reader(msg);
    const members = r.u16();
    const cmd = r.u32();
    const user = r.text();
    const key = r.text();
    const ver = r.text();
    const endPos = r.pos;
    const msgLen = msg.byteLength;

    // Pre-existing Buffer passed under Buffer===undefined must yield plain Uint8Array slice.
    const rawReader = new Reader(prebuiltBuffer);
    const rawTake = rawReader.take(4);

    // Lone surrogate preservation in Reader.wide()
    const loneBytes = concatUint8([u32le(3), utf16le('a\ud800b')]);
    const wide = new Reader(loneBytes).wide();

    // LoginSnapshot token round-trip + clear() isolation
    const tokenPkt = makeTokenPacket(new Uint8Array([9, 8, 7, 6]));
    const snapClear = new LoginSnapshot();
    snapClear.receive(tokenPkt);
    snapClear.clear();
    const callerByteAfterClear = tokenPkt[10];

    const snap = new LoginSnapshot();
    snap.receive(tokenPkt);
    snap.receive(makeClusterPacket());
    snap.receive(makeStatusPacket());
    snap.receive(makeCharsPacket());
    const handoff = snap.handoff({ id: '9007199254740993', galaxyId: 7 }, 44463);
    snap.clear();

    let nonStringThrew = false;
    try {
      opcode(123);
    } catch (err) {
      nonStringThrew = err instanceof TypeError;
    }

    let detachedThrew = false;
    try {
      const ab = new ArrayBuffer(4);
      const detachedView = new Uint8Array(ab);
      ab.transfer();
      new Reader(detachedView);
    } catch (err) {
      detachedThrew = err instanceof LoginError && err.code === 'protocol';
    }

    return {
      crc, msgPlain: isPlainUint8(msg), members, cmd, user, key, ver, endPos, msgLen,
      rawTakePlain: isPlainUint8(rawTake), rawTakeArr: [...rawTake],
      wide,
      callerByteAfterClear,
      tokenPlain: isPlainUint8(handoff.token), tokenArr: [...handoff.token],
      gamePort: handoff.gamePort,
      nonStringThrew,
      detachedThrew,
    };
  });

  assert.equal(res.crc, 0x41131f96);
  assert.equal(res.msgPlain, true);
  assert.equal(res.members, 4);
  assert.equal(res.cmd, 0x41131f96);
  assert.equal(res.user, 'pilot');
  assert.equal(res.key, '');
  assert.ok(res.ver.length > 0);
  assert.equal(res.endPos, res.msgLen);
  assert.equal(res.rawTakePlain, true);
  assert.deepEqual(res.rawTakeArr, [1, 2, 3, 4]);
  assert.equal(res.wide, 'a\ud800b');
  assert.equal(res.callerByteAfterClear, 9);
  assert.equal(res.tokenPlain, true);
  assert.deepEqual(res.tokenArr, [9, 8, 7, 6]);
  assert.equal(res.gamePort, 44463);
  assert.equal(res.nonStringThrew, true);
  assert.equal(res.detachedThrew, true);
});
