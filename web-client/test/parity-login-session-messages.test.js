import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import {
  LOGIN_SESSION_MESSAGE_NAMES,
  WIRE_LOGIN_SESSION_MESSAGE_NAMES,
  INTERNAL_SESSION_SIGNALS,
  parseLoginSessionMessage,
  parseLoginClientToken,
  parseLoginIncorrectClientId,
  parseSetSessionKey,
  encodeLoginClientToken,
  encodeLoginIncorrectClientId,
  encodeSetSessionKey,
  SessionLifecycleModel,
} from '../lib/parity/login-session-messages.js';

const cat = (...parts) => Buffer.concat(parts);
const u8 = (n) => { const b = Buffer.alloc(1); b.writeUInt8(n); return b; };
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const str = (s) => {
  const bytes = Buffer.from(s, 'utf8');
  return bytes.length < 65535
    ? cat(u16(bytes.length), bytes)
    : cat(u16(65535), u32(bytes.length), bytes);
};
const msg = (name, ...fields) => cat(u16(fields.length + 1), u32(opcode(name)), ...fields);

function assertProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    `Expected LoginError('protocol') for ${label}`,
  );
}

function assertInvalidError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'invalid',
    `Expected LoginError('invalid') for ${label}`,
  );
}

function makeRng(seed = 0x9e3779b9) {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

const WIRE_FIXTURES = [
  {
    name: 'LoginClientToken',
    parser: parseLoginClientToken,
    packet: () => encodeLoginClientToken({
      token: Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04]),
      stationId: 0x12345678,
      username: 'pilot_one',
    }),
    check(res) {
      assert.equal(res.type, 'LoginClientToken');
      assert.deepEqual(Array.from(res.token), [0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04]);
      assert.equal(res.stationId, 0x12345678);
      assert.equal(res.username, 'pilot_one');
    },
  },
  {
    name: 'LoginIncorrectClientId',
    parser: parseLoginIncorrectClientId,
    packet: () => encodeLoginIncorrectClientId({
      serverId: '20100225-17:43',
      serverApplicationVersion: '14.1.0',
    }),
    check(res) {
      assert.equal(res.type, 'LoginIncorrectClientId');
      assert.equal(res.serverId, '20100225-17:43');
      assert.equal(res.serverApplicationVersion, '14.1.0');
    },
  },
  {
    name: 'SetSessionKey',
    parser: parseSetSessionKey,
    packet: () => encodeSetSessionKey('override-session-key-value'),
    check(res) {
      assert.equal(res.type, 'SetSessionKey');
      assert.equal(res.sessionKey, 'override-session-key-value');
    },
  },
];

test('exports all 8 scope names split accurately between 3 wire messages and 5 internal signals', () => {
  assert.equal(LOGIN_SESSION_MESSAGE_NAMES.length, 8);
  assert.deepEqual([...WIRE_LOGIN_SESSION_MESSAGE_NAMES], [
    'LoginClientToken',
    'LoginIncorrectClientId',
    'SetSessionKey',
  ]);
  assert.deepEqual([...INTERNAL_SESSION_SIGNALS], [
    'LoginConnectionOpened',
    'LoginConnectionClosed',
    'ConnectionServerConnectionOpened',
    'ConnectionServerConnectionClosed',
    'GameConnectionClosed',
  ]);
  for (const name of WIRE_LOGIN_SESSION_MESSAGE_NAMES) {
    assert.ok(LOGIN_SESSION_MESSAGE_NAMES.includes(name));
  }
  for (const name of INTERNAL_SESSION_SIGNALS) {
    assert.ok(LOGIN_SESSION_MESSAGE_NAMES.includes(name));
    // Internal connection callbacks are NOT wire GameNetworkMessages.
    assert.equal(parseLoginSessionMessage(msg(name)), undefined);
  }
});

test('all 3 wire messages round-trip accurately via encoder, parser, and dispatcher', () => {
  for (const fx of WIRE_FIXTURES) {
    const pkt = fx.packet();
    const direct = fx.parser(pkt);
    const dispatched = parseLoginSessionMessage(pkt);
    fx.check(direct);
    assert.deepEqual(dispatched, direct);
  }

  // Verify LoginClientToken returns a detached copy of token bytes.
  const sourcePkt = encodeLoginClientToken({ token: Buffer.from([1, 2, 3, 4]), stationId: 42, username: 'u' });
  const parsed = parseLoginClientToken(sourcePkt);
  parsed.token[0] = 99;
  assert.equal(parseLoginClientToken(sourcePkt).token[0], 1);

  // Empty SetSessionKey is valid (LoginConnection.cpp clears override key with "").
  assert.equal(parseSetSessionKey(encodeSetSessionKey('')).sessionKey, '');
  assert.equal(parseSetSessionKey(encodeSetSessionKey({ sessionKey: 'abc' })).sessionKey, 'abc');

  // Max-size (255-byte) LoginClientToken succeeds.
  const maxToken = Buffer.alloc(255, 0xab);
  const maxParsed = parseLoginClientToken(encodeLoginClientToken({ token: maxToken, stationId: 7, username: '' }));
  assert.equal(maxParsed.token.byteLength, 255);
  assert.equal(maxParsed.token[254], 0xab);
});

test('every truncation length 0..len-1, trailing bytes, bad memberCount, and bad opcode are rejected', () => {
  for (const fx of WIRE_FIXTURES) {
    const pkt = fx.packet();
    for (let len = 0; len < pkt.length; len += 1) {
      const slice = pkt.subarray(0, len);
      assertProtocolError(() => fx.parser(slice), `${fx.name} truncated to ${len}/${pkt.length}`);
      assertProtocolError(() => parseLoginSessionMessage(slice), `dispatch ${fx.name} truncated to ${len}/${pkt.length}`);
    }
    assertProtocolError(() => fx.parser(cat(pkt, u8(0))), `${fx.name} trailing byte`);
    assertProtocolError(() => parseLoginSessionMessage(cat(pkt, u8(0))), `dispatch ${fx.name} trailing byte`);

    const badMembers = Buffer.from(pkt);
    badMembers.writeUInt16LE(badMembers.readUInt16LE(0) + 1, 0);
    assertProtocolError(() => fx.parser(badMembers), `${fx.name} bad memberCount`);

    const badOpcode = Buffer.from(pkt);
    badOpcode.writeUInt32LE((badOpcode.readUInt32LE(2) ^ 1) >>> 0, 2);
    assertProtocolError(() => fx.parser(badOpcode), `${fx.name} bad opcode`);
  }

  assert.equal(parseLoginSessionMessage(msg('UnrelatedMessage', u32(1))), undefined);
  for (const bad of [null, undefined, 'x', 42, {}]) {
    assertProtocolError(() => parseLoginSessionMessage(bad), `dispatch non-buffer ${typeof bad}`);
  }
});

test('LoginClientToken enforces token size bounds (1..255) on decode and encode', () => {
  const zeroPkt = msg('LoginClientToken', u32(0), u32(1), str('u'));
  assertProtocolError(() => parseLoginClientToken(zeroPkt), 'zero-length token');

  const overPkt = msg('LoginClientToken', cat(u32(256), Buffer.alloc(256, 1)), u32(1), str('u'));
  assertProtocolError(() => parseLoginClientToken(overPkt), '256-byte token');

  const bombPkt = msg('LoginClientToken', u32(0xffffffff));
  assertProtocolError(() => parseLoginClientToken(bombPkt), 'huge token length bomb');

  assertInvalidError(() => encodeLoginClientToken({ token: Buffer.alloc(0), stationId: 1, username: 'u' }), 'encode empty token');
  assertInvalidError(() => encodeLoginClientToken({ token: Buffer.alloc(256), stationId: 1, username: 'u' }), 'encode 256 token');
  assertInvalidError(() => encodeLoginClientToken({ token: Buffer.from([1]), stationId: -1, username: 'u' }), 'encode negative stationId');
  assertInvalidError(() => encodeSetSessionKey(123), 'encode non-string sessionKey');
});

test('extended string bomb in LoginIncorrectClientId and SetSessionKey fails without allocating', () => {
  assertProtocolError(
    () => parseLoginIncorrectClientId(msg('LoginIncorrectClientId', cat(u16(65535), u32(0xffffffff)))),
    'LoginIncorrectClientId string bomb',
  );
  assertProtocolError(
    () => parseSetSessionKey(msg('SetSessionKey', cat(u16(65535), u32(0xffffffff)))),
    'SetSessionKey string bomb',
  );
});

test('adversarial fuzzing of wire packets never throws unexpected errors', () => {
  const rng = makeRng(0xc0ffee11);
  for (let i = 0; i < 150; i += 1) {
    const fx = WIRE_FIXTURES[rng() % WIRE_FIXTURES.length];
    const buf = Buffer.from(fx.packet());
    buf[rng() % buf.length] ^= (1 + (rng() % 255)) & 0xff;
    try {
      const res = parseLoginSessionMessage(buf);
      assert.ok(res === undefined || WIRE_LOGIN_SESSION_MESSAGE_NAMES.includes(res.type));
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol');
    }
  }
  for (let i = 0; i < 150; i += 1) {
    const buf = Buffer.alloc(rng() % 96);
    for (let j = 0; j < buf.length; j += 1) buf[j] = rng() & 0xff;
    try {
      const res = parseLoginSessionMessage(buf);
      assert.ok(res === undefined || WIRE_LOGIN_SESSION_MESSAGE_NAMES.includes(res.type));
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol');
    }
  }
});

test('SessionLifecycleModel tracks login -> connection -> game transitions and redacts secrets', () => {
  const model = new SessionLifecycleModel({ maxHistory: 6 });
  assert.equal(model.getSnapshot().phase, 'disconnected');
  assert.equal(model.isInternalSignal('LoginConnectionOpened'), true);
  assert.equal(model.isInternalSignal('LoginClientToken'), false);

  model.apply('LoginConnectionOpened');
  assert.equal(model.getSnapshot().phase, 'login_open');
  assert.equal(model.getSnapshot().loginConnected, true);

  model.applyPacket(encodeSetSessionKey('super-secret-key'));
  model.applyPacket(encodeLoginClientToken({
    token: Buffer.from([10, 20, 30, 40]),
    stationId: 999,
    username: 'pilot',
  }));

  const authSnap = model.getSnapshot();
  assert.equal(authSnap.phase, 'login_authenticated');
  assert.equal(authSnap.hasToken, true);
  assert.equal(authSnap.tokenLength, 4);
  assert.equal(authSnap.stationId, 999);
  assert.equal(authSnap.username, 'pilot');
  assert.equal(authSnap.hasSessionKey, true);
  // Raw secrets must never appear in snapshot.
  assert.equal('token' in authSnap, false);
  assert.equal('sessionKey' in authSnap, false);

  // Closing login server preserves the token for ConnectionServer handoff.
  model.apply('LoginConnectionClosed');
  assert.equal(model.getSnapshot().phase, 'login_authenticated');
  assert.equal(model.getSnapshot().loginConnected, false);
  assert.equal(model.getSnapshot().hasToken, true);
  assert.equal(model.getSnapshot().lastCloseReason, 'LoginConnectionClosed');

  // Opening ConnectionServer and consuming single-use token.
  model.apply('ConnectionServerConnectionOpened');
  assert.equal(model.getSnapshot().phase, 'connection_open');
  assert.equal(model.getSnapshot().connectionServerConnected, true);
  const handedOff = model.consumeToken();
  assert.deepEqual(Array.from(handedOff), [10, 20, 30, 40]);
  assert.equal(model.consumeToken(), null);
  assert.equal(model.getSnapshot().hasToken, false);

  // Enter game, then close game, then close connection server.
  model.markGameConnected();
  assert.equal(model.getSnapshot().phase, 'game_active');
  assert.equal(model.getSnapshot().gameConnected, true);

  model.apply('GameConnectionClosed');
  assert.equal(model.getSnapshot().phase, 'connection_open');
  assert.equal(model.getSnapshot().gameConnected, false);
  assert.equal(model.getSnapshot().lastCloseReason, 'GameConnectionClosed');

  model.apply('ConnectionServerConnectionClosed');
  assert.equal(model.getSnapshot().phase, 'closed');
  assert.equal(model.getSnapshot().connectionServerConnected, false);
  assert.equal(model.getSnapshot().lastCloseReason, 'ConnectionServerConnectionClosed');
  assert.equal(model.getSnapshot().history.length, 6); // bounded

  // Rejection flow clears token and records version error.
  model.apply('LoginConnectionOpened');
  model.applyPacket(encodeLoginClientToken({ token: Buffer.from([1, 2]), stationId: 1, username: 'u' }));
  model.applyPacket(encodeLoginIncorrectClientId({ serverId: 'srv', serverApplicationVersion: 'v99' }));
  const rejSnap = model.getSnapshot();
  assert.equal(rejSnap.phase, 'login_rejected');
  assert.equal(rejSnap.hasToken, false);
  assert.deepEqual(rejSnap.lastError, {
    code: 'version',
    reason: 'LoginIncorrectClientId',
    serverId: 'srv',
    serverApplicationVersion: 'v99',
  });
  model.apply('LoginConnectionClosed');
  assert.equal(model.getSnapshot().phase, 'login_rejected');

  // Empty SetSessionKey clears stored session key.
  model.applyPacket(encodeSetSessionKey(''));
  assert.equal(model.getSnapshot().hasSessionKey, false);

  model.clear();
  assert.equal(model.getSnapshot().phase, 'disconnected');
  assert.equal(model.getSnapshot().history.length, 0);
  assert.throws(() => new SessionLifecycleModel({ maxHistory: 0 }), RangeError);
});
