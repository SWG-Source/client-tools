import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError, loginMessage, NETWORK_VERSION } from '../lib/login.js';
import {
  CLIENT_INACTIVITY_WIRE_NAME,
  LOGIN_CENTRAL_MESSAGE_NAMES,
  LOGIN_CLUSTER_STATUS,
  LOGIN_POPULATION_STATUS,
  CHARACTER_TYPE,
  parseLoginCentralMessage,
  parseLoginClientId,
  encodeLoginClientId,
  parseLoginEnumCluster,
  encodeLoginEnumCluster,
  parseLoginClusterStatus,
  encodeLoginClusterStatus,
  parseLoginClusterStatusEx,
  encodeLoginClusterStatusEx,
  parseEnumerateCharacterId,
  encodeEnumerateCharacterId,
  parseSelectCharacter,
  encodeSelectCharacter,
  parseClientIdMsg,
  encodeClientIdMsg,
  parseClientCreateCharacterSuccess,
  encodeClientCreateCharacterSuccess,
  parseClientCreateCharacterFailed,
  encodeClientCreateCharacterFailed,
  parseRefreshCharacterList,
  encodeRefreshCharacterList,
  parseClientRandomNameRequest,
  encodeClientRandomNameRequest,
  parseClientVerifyAndLockNameRequest,
  encodeClientVerifyAndLockNameRequest,
  parseClientRandomNameResponse,
  encodeClientRandomNameResponse,
  parseClientVerifyAndLockNameResponse,
  encodeClientVerifyAndLockNameResponse,
  parseErrorMessage,
  encodeErrorMessage,
  parseClientInactivityMessage,
  encodeClientInactivityMessage,
} from '../lib/parity/login-central-messages.js';

const cat = (...parts) => Buffer.concat(parts);
const u8 = (n) => Buffer.of(n);
const u16 = (n) => {
  const b = Buffer.allocUnsafe(2);
  b.writeUInt16LE(n, 0);
  return b;
};
const u32 = (n) => {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32LE(n, 0);
  return b;
};
const i32 = (n) => {
  const b = Buffer.allocUnsafe(4);
  b.writeInt32LE(n, 0);
  return b;
};
const i64 = (n) => {
  const b = Buffer.allocUnsafe(8);
  b.writeBigInt64LE(BigInt(n), 0);
  return b;
};
const ascii = (s) => {
  const bytes = Buffer.from(s, 'utf8');
  return bytes.length < 0xffff
    ? cat(u16(bytes.length), bytes)
    : cat(u16(0xffff), u32(bytes.length), bytes);
};
const wide = (s) => cat(u32(s.length), Buffer.from(s, 'utf16le'));
const stringId = (sid) => cat(ascii(sid.table), u32(sid.textIndex), ascii(sid.text));
const msg = (name, memberCount, ...fields) => cat(u16(memberCount), u32(opcode(name)), ...fields);

function assertProtocolError(fn, label) {
  assert.throws(fn, (err) => err instanceof LoginError && err.code === 'protocol', label);
}

function assertInvalidError(fn, label) {
  assert.throws(fn, (err) => err instanceof LoginError && err.code === 'invalid', label);
}

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('LOGIN_CENTRAL_MESSAGE_NAMES excludes delegated/absent messages and handles unknown opcodes', () => {
  assert.equal(LOGIN_CENTRAL_MESSAGE_NAMES.length, 16);
  assert.ok(Object.isFrozen(LOGIN_CENTRAL_MESSAGE_NAMES));
  for (const excluded of [
    'LoginClientToken',
    'LoginIncorrectClientId',
    'SetSessionKey',
    'DeleteCharacterMessage',
    'ClientCreateCharacter',
    'PingMessage',
    'ConnectionServerConnectionOpened',
    'ConnectionServerConnectionClosed',
    'ClientInactivityMessage',
  ]) {
    assert.ok(!LOGIN_CENTRAL_MESSAGE_NAMES.includes(excluded));
    assert.equal(parseLoginCentralMessage(msg(excluded, 1)), undefined);
  }
  assertProtocolError(() => parseLoginCentralMessage(null), 'null');
  assertProtocolError(() => parseLoginCentralMessage(Buffer.alloc(5)), 'short');
});

test('LoginClientId parses 3-field (interops with login.js) and 4-field (with guid) variants', () => {
  // Interop directly with lib/login.js loginMessage().
  const fromLoginJs = loginMessage({ username: 'pilot' });
  assert.deepEqual(parseLoginCentralMessage(fromLoginJs), {
    type: 'LoginClientId',
    id: 'pilot',
    key: '',
    version: NETWORK_VERSION,
  });
  assert.deepEqual(
    Buffer.from(encodeLoginClientId({ id: 'pilot', key: '', version: NETWORK_VERSION })),
    fromLoginJs,
  );

  const withGuid = msg(
    'LoginClientId',
    5,
    ascii('pilot'),
    ascii('secret'),
    ascii(NETWORK_VERSION),
    ascii('guid-123'),
  );
  assert.deepEqual(parseLoginClientId(withGuid), {
    type: 'LoginClientId',
    id: 'pilot',
    key: 'secret',
    version: NETWORK_VERSION,
    guid: 'guid-123',
  });
  assert.deepEqual(
    Buffer.from(encodeLoginClientId({ id: 'pilot', key: 'secret', version: NETWORK_VERSION, guid: 'guid-123' })),
    withGuid,
  );

  for (let len = 0; len < withGuid.length; len++) {
    assertProtocolError(() => parseLoginClientId(withGuid.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseLoginClientId(cat(withGuid, u8(0))), 'trailing');
  assertProtocolError(() => parseLoginClientId(msg('LoginClientId', 3, ascii('a'), ascii('b'))), 'mc=3');
  assertProtocolError(() => parseLoginClientId(msg('LoginClientId', 6, ascii('a'), ascii('b'), ascii('c'), ascii('d'))), 'mc=6');
});

test('LoginEnumCluster round-trip and truncation', () => {
  const raw = msg(
    'LoginEnumCluster',
    3,
    u32(2),
    u32(1), ascii('Bria'), i32(-28800),
    u32(2), ascii('Ahazi'), i32(-18000),
    i32(10),
  );
  const expected = {
    type: 'LoginEnumCluster',
    data: [
      { clusterId: 1, clusterName: 'Bria', timeZone: -28800 },
      { clusterId: 2, clusterName: 'Ahazi', timeZone: -18000 },
    ],
    maxCharactersPerAccount: 10,
  };
  assert.deepEqual(parseLoginCentralMessage(raw), expected);
  assert.deepEqual(parseLoginEnumCluster(raw), expected);
  assert.deepEqual(Buffer.from(encodeLoginEnumCluster(expected)), raw);

  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseLoginEnumCluster(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseLoginEnumCluster(cat(raw, u8(0))), 'trailing');
});

test('LoginClusterStatus exact 14-field native ClusterData layout and strict bools', () => {
  const cluster = {
    clusterId: 7,
    connectionServerAddress: '127.0.0.1',
    connectionServerPort: 44463,
    connectionServerPingPort: 44462,
    populationOnline: -1,
    populationOnlineStatus: LOGIN_POPULATION_STATUS.PS_medium,
    maxCharactersPerAccount: 8,
    timeZone: -21600,
    status: LOGIN_CLUSTER_STATUS.S_up,
    dontRecommend: false,
    onlinePlayerLimit: 2500,
    onlineFreeTrialLimit: 500,
    isAdmin: true,
    isSecret: false,
  };
  const raw = msg(
    'LoginClusterStatus',
    2,
    u32(1),
    u32(cluster.clusterId),
    ascii(cluster.connectionServerAddress),
    u16(cluster.connectionServerPort),
    u16(cluster.connectionServerPingPort),
    i32(cluster.populationOnline),
    i32(cluster.populationOnlineStatus),
    i32(cluster.maxCharactersPerAccount),
    i32(cluster.timeZone),
    i32(cluster.status),
    u8(0),
    u32(cluster.onlinePlayerLimit),
    u32(cluster.onlineFreeTrialLimit),
    u8(1),
    u8(0),
  );
  const expected = { type: 'LoginClusterStatus', data: [cluster] };
  assert.deepEqual(parseLoginCentralMessage(raw), expected);
  assert.deepEqual(parseLoginClusterStatus(raw), expected);
  assert.deepEqual(Buffer.from(encodeLoginClusterStatus(expected)), raw);

  // Strict bool check on trailing isSecret byte.
  const badBool = Buffer.from(raw);
  badBool[badBool.length - 1] = 2;
  assertProtocolError(() => parseLoginClusterStatus(badBool), 'isSecret=2');

  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseLoginClusterStatus(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseLoginClusterStatus(cat(raw, u8(0))), 'trailing');
});

test('LoginClusterStatusEx round-trip and truncation', () => {
  const raw = msg(
    'LoginClusterStatusEx',
    2,
    u32(1),
    u32(7),
    ascii('main'),
    ascii(NETWORK_VERSION),
    u32(12345),
    u32(1), u32(2), u32(3), u32(4),
  );
  const expected = {
    type: 'LoginClusterStatusEx',
    data: [{
      clusterId: 7,
      branch: 'main',
      networkVersion: NETWORK_VERSION,
      version: 12345,
      reserved1: 1,
      reserved2: 2,
      reserved3: 3,
      reserved4: 4,
    }],
  };
  assert.deepEqual(parseLoginCentralMessage(raw), expected);
  assert.deepEqual(parseLoginClusterStatusEx(raw), expected);
  assert.deepEqual(Buffer.from(encodeLoginClusterStatusEx(expected)), raw);
  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseLoginClusterStatusEx(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseLoginClusterStatusEx(cat(raw, u8(0))), 'trailing');
});

test('EnumerateCharacterId uses signed int32 objectTemplateId (native ClientCentralMessages.h:78)', () => {
  const raw = msg(
    'EnumerateCharacterId',
    2,
    u32(1),
    wide('Luke Skywalker'),
    i32(-123456789),
    i64('1000000000000'),
    u32(7),
    i32(CHARACTER_TYPE.CT_jedi),
  );
  const expected = {
    type: 'EnumerateCharacterId',
    data: [{
      name: 'Luke Skywalker',
      objectTemplateId: -123456789,
      networkId: '1000000000000',
      clusterId: 7,
      characterType: CHARACTER_TYPE.CT_jedi,
    }],
  };
  assert.deepEqual(parseLoginCentralMessage(raw), expected);
  assert.deepEqual(parseEnumerateCharacterId(raw), expected);
  assert.deepEqual(Buffer.from(encodeEnumerateCharacterId(expected)), raw);

  for (let len = 0; len < raw.length; len++) {
    assertProtocolError(() => parseEnumerateCharacterId(raw.subarray(0, len)), `trunc ${len}`);
  }
  assertProtocolError(() => parseEnumerateCharacterId(cat(raw, u8(0))), 'trailing');
});

test('SelectCharacter, ClientIdMsg, RefreshCharacterList, ClientCreateCharacterSuccess', () => {
  const selRaw = msg('SelectCharacter', 2, i64('9988776655'));
  assert.deepEqual(parseSelectCharacter(selRaw), { type: 'SelectCharacter', id: '9988776655' });
  assert.deepEqual(Buffer.from(encodeSelectCharacter({ id: '9988776655' })), selRaw);
  assertProtocolError(() => parseSelectCharacter(selRaw.subarray(0, selRaw.length - 1)), 'sel trunc');

  const tok = Buffer.from([1, 2, 3, 255]);
  const cidRaw = msg('ClientIdMsg', 4, u32(0x10), u32(tok.length), tok, ascii(NETWORK_VERSION));
  const cidParsed = parseLoginCentralMessage(cidRaw);
  assert.deepEqual({ ...cidParsed, token: Buffer.from(cidParsed.token) }, {
    type: 'ClientIdMsg',
    gameBitsToClear: 0x10,
    token: tok,
    version: NETWORK_VERSION,
  });
  assert.deepEqual(Buffer.from(encodeClientIdMsg(cidParsed)), cidRaw);
  // Decoded token buffer must be isolated from input buffer mutations.
  cidParsed.token[0] = 0xee;
  assert.equal(cidRaw[14], 1);
  assertProtocolError(() => parseClientIdMsg(msg('ClientIdMsg', 4, u32(0), u32(1025))), 'token > 1024');
  assertInvalidError(() => encodeClientIdMsg({ gameBitsToClear: 0, token: Buffer.alloc(1025), version: '' }), 'encode token > 1024');

  const refRaw = msg('RefreshCharacterList', 1);
  assert.deepEqual(parseRefreshCharacterList(refRaw), { type: 'RefreshCharacterList' });
  assert.deepEqual(Buffer.from(encodeRefreshCharacterList()), refRaw);
  assertProtocolError(() => parseRefreshCharacterList(msg('RefreshCharacterList', 2)), 'ref mc');
  assertProtocolError(() => parseRefreshCharacterList(cat(refRaw, u8(0))), 'ref trailing');

  const okRaw = msg('ClientCreateCharacterSuccess', 2, i64('424242'));
  assert.deepEqual(parseClientCreateCharacterSuccess(okRaw), { type: 'ClientCreateCharacterSuccess', networkId: '424242' });
  assert.deepEqual(Buffer.from(encodeClientCreateCharacterSuccess({ networkId: '424242' })), okRaw);
  assertProtocolError(() => parseClientCreateCharacterSuccess(okRaw.subarray(0, 6)), 'ok trunc');
});

test('Character name/create failure StringId messages round-trip accurately', () => {
  const errId = { table: 'ui/ui_chars', textIndex: 0, text: 'name_declined_in_use' };

  const failRaw = msg('ClientCreateCharacterFailed', 3, wide('Han'), stringId(errId));
  const fail = { type: 'ClientCreateCharacterFailed', name: 'Han', errorMessage: errId };
  assert.deepEqual(parseLoginCentralMessage(failRaw), fail);
  assert.deepEqual(parseClientCreateCharacterFailed(failRaw), fail);
  assert.deepEqual(Buffer.from(encodeClientCreateCharacterFailed(fail)), failRaw);

  const randReqRaw = msg('ClientRandomNameRequest', 2, ascii('object/creature/player/human_male.iff'));
  assert.deepEqual(parseClientRandomNameRequest(randReqRaw), {
    type: 'ClientRandomNameRequest',
    creatureTemplate: 'object/creature/player/human_male.iff',
  });
  assert.deepEqual(
    Buffer.from(encodeClientRandomNameRequest({ creatureTemplate: 'object/creature/player/human_male.iff' })),
    randReqRaw,
  );

  const randResRaw = msg(
    'ClientRandomNameResponse',
    4,
    ascii('object/creature/player/human_male.iff'),
    wide('Taro'),
    stringId({ table: 'ui', textIndex: 5, text: 'ok' }),
  );
  const randRes = {
    type: 'ClientRandomNameResponse',
    creatureTemplate: 'object/creature/player/human_male.iff',
    name: 'Taro',
    errorMessage: { table: 'ui', textIndex: 5, text: 'ok' },
  };
  assert.deepEqual(parseClientRandomNameResponse(randResRaw), randRes);
  assert.deepEqual(Buffer.from(encodeClientRandomNameResponse(randRes)), randResRaw);

  const lockReqRaw = msg('ClientVerifyAndLockNameRequest', 3, ascii('tmpl'), wide('Leia'));
  assert.deepEqual(parseClientVerifyAndLockNameRequest(lockReqRaw), {
    type: 'ClientVerifyAndLockNameRequest',
    templateName: 'tmpl',
    characterName: 'Leia',
  });
  assert.deepEqual(
    Buffer.from(encodeClientVerifyAndLockNameRequest({ templateName: 'tmpl', characterName: 'Leia' })),
    lockReqRaw,
  );

  const lockResRaw = msg('ClientVerifyAndLockNameResponse', 3, wide('Leia'), stringId(errId));
  assert.deepEqual(parseClientVerifyAndLockNameResponse(lockResRaw), {
    type: 'ClientVerifyAndLockNameResponse',
    characterName: 'Leia',
    errorMessage: errId,
  });
  assert.deepEqual(
    Buffer.from(encodeClientVerifyAndLockNameResponse({ characterName: 'Leia', errorMessage: errId })),
    lockResRaw,
  );

  for (let len = 0; len < randResRaw.length; len++) {
    assertProtocolError(() => parseClientRandomNameResponse(randResRaw.subarray(0, len)), `randRes trunc ${len}`);
  }
  assertProtocolError(() => parseClientVerifyAndLockNameResponse(cat(lockResRaw, u8(0))), 'lockRes trailing');
});

test('ErrorMessage and obfuscated ClientInactivityMessage round-trip with strict bools', () => {
  const errRaw = msg('ErrorMessage', 4, ascii('LoginFailed'), ascii('Bad account'), u8(1));
  assert.deepEqual(parseLoginCentralMessage(errRaw), {
    type: 'ErrorMessage',
    errorName: 'LoginFailed',
    description: 'Bad account',
    fatal: true,
  });
  assert.deepEqual(
    Buffer.from(encodeErrorMessage({ errorName: 'LoginFailed', description: 'Bad account', fatal: true })),
    errRaw,
  );
  const badFatal = msg('ErrorMessage', 4, ascii('a'), ascii('b'), u8(2));
  assertProtocolError(() => parseErrorMessage(badFatal), 'fatal=2');

  const inactRaw = msg(CLIENT_INACTIVITY_WIRE_NAME, 2, u8(1));
  assert.deepEqual(parseLoginCentralMessage(inactRaw), {
    type: CLIENT_INACTIVITY_WIRE_NAME,
    inactive: true,
  });
  assert.deepEqual(parseClientInactivityMessage(inactRaw), {
    type: CLIENT_INACTIVITY_WIRE_NAME,
    inactive: true,
  });
  assert.deepEqual(Buffer.from(encodeClientInactivityMessage({ inactive: true })), inactRaw);
  assertProtocolError(() => parseClientInactivityMessage(msg(CLIENT_INACTIVITY_WIRE_NAME, 2, u8(9))), 'bool=9');
  assertProtocolError(() => parseClientInactivityMessage(cat(inactRaw, u8(0))), 'trailing');
});

test('adversarial fuzzing never leaks unexpected exceptions', () => {
  const rng = makeRng(0x1091c500);
  const validPackets = [
    encodeLoginClientId({ id: 'u', key: 'k', version: 'v' }),
    encodeLoginClientId({ id: 'u', key: 'k', version: 'v', guid: 'g' }),
    encodeLoginEnumCluster({ data: [{ clusterId: 1, clusterName: 'c', timeZone: 0 }], maxCharactersPerAccount: 2 }),
    encodeLoginClusterStatus({
      data: [{
        clusterId: 1, connectionServerAddress: 'a', connectionServerPort: 1, connectionServerPingPort: 2,
        populationOnline: 0, populationOnlineStatus: 0, maxCharactersPerAccount: 1, timeZone: 0, status: 2,
        dontRecommend: false, onlinePlayerLimit: 10, onlineFreeTrialLimit: 5, isAdmin: false, isSecret: false,
      }],
    }),
    encodeLoginClusterStatusEx({ data: [{ clusterId: 1, branch: 'b', networkVersion: 'v', version: 1, reserved1: 0, reserved2: 0, reserved3: 0, reserved4: 0 }] }),
    encodeEnumerateCharacterId({ data: [{ name: 'n', objectTemplateId: -1, networkId: '1', clusterId: 1, characterType: 1 }] }),
    encodeSelectCharacter({ id: '1' }),
    encodeClientIdMsg({ gameBitsToClear: 0, token: Buffer.from([1, 2]), version: 'v' }),
    encodeClientCreateCharacterSuccess({ networkId: '1' }),
    encodeClientCreateCharacterFailed({ name: 'n', errorMessage: { table: 't', textIndex: 0, text: 'e' } }),
    encodeRefreshCharacterList(),
    encodeClientRandomNameRequest({ creatureTemplate: 't' }),
    encodeClientVerifyAndLockNameRequest({ templateName: 't', characterName: 'n' }),
    encodeClientRandomNameResponse({ creatureTemplate: 't', name: 'n', errorMessage: { table: 't', textIndex: 0, text: 'e' } }),
    encodeClientVerifyAndLockNameResponse({ characterName: 'n', errorMessage: { table: 't', textIndex: 0, text: 'e' } }),
    encodeErrorMessage({ errorName: 'e', description: 'd', fatal: false }),
    encodeClientInactivityMessage({ inactive: false }),
  ];

  for (let i = 0; i < 400; i++) {
    let sample;
    if (i < 200) {
      const copy = Buffer.from(validPackets[i % validPackets.length]);
      const idx = Math.floor(rng() * copy.length);
      copy[idx] ^= 1 << Math.floor(rng() * 8);
      const mode = Math.floor(rng() * 3);
      sample =
        mode === 0
          ? copy.subarray(0, Math.floor(rng() * (copy.length + 1)))
          : mode === 1
            ? cat(copy, Buffer.alloc(1 + Math.floor(rng() * 8)))
            : copy;
    } else {
      const len = Math.floor(rng() * 64);
      sample = Buffer.from(Array.from({ length: len }, () => Math.floor(rng() * 256)));
      if (len >= 6 && rng() < 0.7) {
        const name = LOGIN_CENTRAL_MESSAGE_NAMES[Math.floor(rng() * LOGIN_CENTRAL_MESSAGE_NAMES.length)];
        sample.writeUInt32LE(opcode(name), 2);
      }
    }

    try {
      const parsed = parseLoginCentralMessage(sample);
      if (parsed !== undefined) {
        assert.ok(LOGIN_CENTRAL_MESSAGE_NAMES.includes(parsed.type));
      }
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol', `Unexpected error: ${err}`);
    }
  }
});
