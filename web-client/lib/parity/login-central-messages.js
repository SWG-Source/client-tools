// Byte-accurate Login, Cluster & Character-Creation wire codecs derived
// directly from native/source/ (little-endian GameNetworkMessage / Archive).
//
// Deliberately excluded (already owned elsewhere):
//   LoginClientToken, LoginIncorrectClientId, SetSessionKey,
//   DeleteCharacterMessage, ClientCreateCharacter.
//
// Supported GameNetworkMessage types (16 verified in native/source/):
//   - LoginClientId                    (memberCount=4 or 5; optional guid)
//   - LoginEnumCluster                 (memberCount=3)
//   - LoginClusterStatus               (memberCount=2; 14-field ClusterData)
//   - LoginClusterStatusEx             (memberCount=2)
//   - EnumerateCharacterId             (memberCount=2)
//   - SelectCharacter                  (memberCount=2)
//   - ClientIdMsg                      (memberCount=4)
//   - ClientCreateCharacterSuccess     (memberCount=2)
//   - ClientCreateCharacterFailed      (memberCount=3)
//   - RefreshCharacterList             (memberCount=1)
//   - ClientRandomNameRequest          (memberCount=2)
//   - ClientVerifyAndLockNameRequest   (memberCount=3)
//   - ClientRandomNameResponse         (memberCount=4)
//   - ClientVerifyAndLockNameResponse  (memberCount=3)
//   - ErrorMessage                     (memberCount=4)
//   - 28afefcc187a11dc888b001          (memberCount=2; obfuscated ClientInactivityMessage)
//
// Non-wire / absent items:
//   - PingMessage: absent from sharedNetworkMessages/swgSharedNetworkMessages.
//   - ConnectionServerConnectionOpened/Closed: local MessageConnectionCallback
//     events (ConnectionServerConnection.cpp:56,72), not wire messages.
import { opcode, Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encI32LE,
  encI64LE,
  encU8,
  encU16LE,
  encU32LE,
  writeUtf8,
  writeUtf16LE,
} from './_bytes.js';

export const CLIENT_INACTIVITY_WIRE_NAME = '28afefcc187a11dc888b001';

export const LOGIN_CENTRAL_MESSAGE_NAMES = Object.freeze([
  'LoginClientId',
  'LoginEnumCluster',
  'LoginClusterStatus',
  'LoginClusterStatusEx',
  'EnumerateCharacterId',
  'SelectCharacter',
  'ClientIdMsg',
  'ClientCreateCharacterSuccess',
  'ClientCreateCharacterFailed',
  'RefreshCharacterList',
  'ClientRandomNameRequest',
  'ClientVerifyAndLockNameRequest',
  'ClientRandomNameResponse',
  'ClientVerifyAndLockNameResponse',
  'ErrorMessage',
  CLIENT_INACTIVITY_WIRE_NAME,
]);

// LoginClusterStatus.h:17
export const LOGIN_CLUSTER_STATUS = Object.freeze({
  S_down: 0,
  S_loading: 1,
  S_up: 2,
  S_locked: 3,
  S_restricted: 4,
  S_full: 5,
});

// LoginClusterStatus.h:20
export const LOGIN_POPULATION_STATUS = Object.freeze({
  PS_very_light: 0,
  PS_light: 1,
  PS_medium: 2,
  PS_heavy: 3,
  PS_very_heavy: 4,
  PS_extremely_heavy: 5,
  PS_full: 6,
});

// ClientCentralMessages.h:75
export const CHARACTER_TYPE = Object.freeze({
  CT_normal: 1,
  CT_jedi: 2,
  CT_spectral: 3,
});

const OPCODES = Object.freeze(
  Object.fromEntries(LOGIN_CENTRAL_MESSAGE_NAMES.map((name) => [name, opcode(name)])),
);

const MIN_INT64 = -(1n << 63n);
const MAX_INT64 = (1n << 63n) - 1n;
const MIN_INT32 = -0x80000000;
const MAX_INT32 = 0x7fffffff;
const MAX_UINT32 = 0xffffffff;
const MAX_ARRAY_LEN = 1024;

function toBytes(packet) {
  try {
    return asBytes(packet);
  } catch {
    throw new LoginError('protocol');
  }
}

function readBool(r) {
  const value = r.byte();
  if (value > 1) throw new LoginError('protocol');
  return value === 1;
}

// StringIdArchive.cpp:24-54 (table: string, textIndex: uint32, text: string).
// Note: C++ StringIdArchive::get discards textIndex to 0 after reading it.
// We preserve the decoded wire uint32 so byte-for-byte round-trips stay exact.
function readStringId(r) {
  const table = r.text();
  const textIndex = r.u32();
  const text = r.text();
  return { table, textIndex, text };
}

function readHeader(packet, expectedName) {
  const buf = toBytes(packet);
  if (buf.length < 6) throw new LoginError('protocol');
  const r = new Reader(buf);
  const memberCount = r.u16();
  const cmd = r.u32();
  if (cmd !== OPCODES[expectedName]) throw new LoginError('protocol');
  return { r, memberCount, length: buf.length };
}

function assertEnd(r, length) {
  if (r.pos !== length) throw new LoginError('protocol');
}

function assertInt(value, min, max) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new LoginError('invalid');
  }
  return value;
}

function assertBool(value) {
  if (typeof value !== 'boolean') throw new LoginError('invalid');
  return value;
}

function assertString(value) {
  if (typeof value !== 'string' || !value.isWellFormed()) throw new LoginError('invalid');
  return value;
}

function assertArray(value) {
  if (!Array.isArray(value) || value.length > MAX_ARRAY_LEN) {
    throw new LoginError('invalid');
  }
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) throw new LoginError('invalid');
  }
  return value;
}

function requireObject(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    throw new LoginError('invalid');
  }
  return msg;
}

function parseInt64Value(value) {
  if (typeof value === 'bigint') {
    if (value < MIN_INT64 || value > MAX_INT64) throw new LoginError('invalid');
    return value;
  }
  if (typeof value === 'string' && /^-?\d{1,20}$/.test(value)) {
    const id = BigInt(value);
    if (id < MIN_INT64 || id > MAX_INT64) throw new LoginError('invalid');
    return id;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  throw new LoginError('invalid');
}

const encBool = (b) => encU8(assertBool(b) ? 1 : 0);
const encU16 = (n) => encU16LE(assertInt(n, 0, 0xffff));
const encU32 = (n) => encU32LE(assertInt(n, 0, MAX_UINT32));
const encI32 = (n) => encI32LE(assertInt(n, MIN_INT32, MAX_INT32));
const encI64 = (v) => encI64LE(parseInt64Value(v));
const encText = (s) => {
  const bytes = writeUtf8(assertString(s));
  return bytes.length < 0xffff
    ? concatBytes([encU16(bytes.length), bytes])
    : concatBytes([encU16(0xffff), encU32(bytes.length), bytes]);
};
const encWide = (s) => {
  const str = assertString(s);
  return concatBytes([encU32(str.length), writeUtf16LE(str)]);
};
const encStringId = (sid) => {
  if (!sid || typeof sid !== 'object' || Array.isArray(sid)) throw new LoginError('invalid');
  return concatBytes([encText(sid.table), encU32(sid.textIndex ?? 0), encText(sid.text)]);
};
const encArray = (items, encodeItem) => {
  const arr = assertArray(items);
  return concatBytes([encU32(arr.length), ...Array.from(arr, encodeItem)]);
};
const encByteArray = (bytes) => {
  try {
    const view = asBytes(bytes);
    if (view.byteLength > MAX_ARRAY_LEN) throw new LoginError('invalid');
    return concatBytes([encU32(view.byteLength), view]);
  } catch (err) {
    if (err instanceof LoginError) throw err;
    throw new LoginError('invalid');
  }
};

function encodeMessage(name, ...fields) {
  return concatBytes([encU16(fields.length + 1), encU32(OPCODES[name]), ...fields]);
}

// ---------------------------------------------------------------------------
// 1. LoginClientId (ClientLoginMessages.cpp:17-58)
//    memberCount=4: id (string), key (string), version (string)
//    memberCount=5: id (string), key (string), version (string), guid (string)
// ---------------------------------------------------------------------------
function readLoginClientId(r, memberCount, length) {
  if (memberCount !== 4 && memberCount !== 5) throw new LoginError('protocol');
  const id = r.text();
  const key = r.text();
  const version = r.text();
  const result = { type: 'LoginClientId', id, key, version };
  if (memberCount === 5) result.guid = r.text();
  assertEnd(r, length);
  return result;
}

export function parseLoginClientId(packet) {
  const { r, memberCount, length } = readHeader(packet, 'LoginClientId');
  return readLoginClientId(r, memberCount, length);
}

export function encodeLoginClientId(msg) {
  const { id, key, version, guid } = requireObject(msg);
  const fields = [encText(id), encText(key), encText(version)];
  if (guid !== undefined) fields.push(encText(guid));
  return encodeMessage('LoginClientId', ...fields);
}

// ---------------------------------------------------------------------------
// 2. LoginEnumCluster (LoginEnumCluster.h:50-63, .cpp:13-35)
//    memberCount=3: data (vector<{clusterId u32, clusterName string, timeZone i32}>),
//                   maxCharactersPerAccount (i32)
// ---------------------------------------------------------------------------
function readLoginEnumCluster(r, memberCount, length) {
  if (memberCount !== 3) throw new LoginError('protocol');
  const data = r.array(() => ({
    clusterId: r.u32(),
    clusterName: r.text(),
    timeZone: r.int(),
  }));
  const maxCharactersPerAccount = r.int();
  assertEnd(r, length);
  return { type: 'LoginEnumCluster', data, maxCharactersPerAccount };
}

export function parseLoginEnumCluster(packet) {
  const { r, memberCount, length } = readHeader(packet, 'LoginEnumCluster');
  return readLoginEnumCluster(r, memberCount, length);
}

export function encodeLoginEnumCluster(msg) {
  const { data, maxCharactersPerAccount } = requireObject(msg);
  return encodeMessage(
    'LoginEnumCluster',
    encArray(data, (c) => {
      if (!c || typeof c !== 'object') throw new LoginError('invalid');
      return concatBytes([encU32(c.clusterId), encText(c.clusterName), encI32(c.timeZone)]);
    }),
    encI32(maxCharactersPerAccount),
  );
}

// ---------------------------------------------------------------------------
// 3. LoginClusterStatus (LoginClusterStatus.h:82-120, .cpp:13-31)
//    memberCount=2: data (vector<14-field ClusterData>)
// ---------------------------------------------------------------------------
function readLoginClusterStatus(r, memberCount, length) {
  if (memberCount !== 2) throw new LoginError('protocol');
  const data = r.array(() => ({
    clusterId: r.u32(),
    connectionServerAddress: r.text(),
    connectionServerPort: r.u16(),
    connectionServerPingPort: r.u16(),
    populationOnline: r.int(),
    populationOnlineStatus: r.int(),
    maxCharactersPerAccount: r.int(),
    timeZone: r.int(),
    status: r.int(),
    dontRecommend: readBool(r),
    onlinePlayerLimit: r.u32(),
    onlineFreeTrialLimit: r.u32(),
    isAdmin: readBool(r),
    isSecret: readBool(r),
  }));
  assertEnd(r, length);
  return { type: 'LoginClusterStatus', data };
}

export function parseLoginClusterStatus(packet) {
  const { r, memberCount, length } = readHeader(packet, 'LoginClusterStatus');
  return readLoginClusterStatus(r, memberCount, length);
}

export function encodeLoginClusterStatus(msg) {
  const { data } = requireObject(msg);
  return encodeMessage(
    'LoginClusterStatus',
    encArray(data, (c) => {
      if (!c || typeof c !== 'object') throw new LoginError('invalid');
      return concatBytes([
        encU32(c.clusterId),
        encText(c.connectionServerAddress),
        encU16(c.connectionServerPort),
        encU16(c.connectionServerPingPort),
        encI32(c.populationOnline),
        encI32(c.populationOnlineStatus),
        encI32(c.maxCharactersPerAccount),
        encI32(c.timeZone),
        encI32(c.status),
        encBool(c.dontRecommend),
        encU32(c.onlinePlayerLimit),
        encU32(c.onlineFreeTrialLimit),
        encBool(c.isAdmin),
        encBool(c.isSecret),
      ]);
    }),
  );
}

// ---------------------------------------------------------------------------
// 4. LoginClusterStatusEx (LoginClusterStatusEx.h:59-82, .cpp:13-31)
//    memberCount=2: data (vector<ClusterData>)
// ---------------------------------------------------------------------------
function readLoginClusterStatusEx(r, memberCount, length) {
  if (memberCount !== 2) throw new LoginError('protocol');
  const data = r.array(() => ({
    clusterId: r.u32(),
    branch: r.text(),
    networkVersion: r.text(),
    version: r.u32(),
    reserved1: r.u32(),
    reserved2: r.u32(),
    reserved3: r.u32(),
    reserved4: r.u32(),
  }));
  assertEnd(r, length);
  return { type: 'LoginClusterStatusEx', data };
}

export function parseLoginClusterStatusEx(packet) {
  const { r, memberCount, length } = readHeader(packet, 'LoginClusterStatusEx');
  return readLoginClusterStatusEx(r, memberCount, length);
}

export function encodeLoginClusterStatusEx(msg) {
  const { data } = requireObject(msg);
  return encodeMessage(
    'LoginClusterStatusEx',
    encArray(data, (c) => {
      if (!c || typeof c !== 'object') throw new LoginError('invalid');
      return concatBytes([
        encU32(c.clusterId),
        encText(c.branch),
        encText(c.networkVersion),
        encU32(c.version),
        encU32(c.reserved1),
        encU32(c.reserved2),
        encU32(c.reserved3),
        encU32(c.reserved4),
      ]);
    }),
  );
}

// ---------------------------------------------------------------------------
// 5. EnumerateCharacterId (ClientCentralMessages.h:73-131, .cpp:72-118)
//    memberCount=2: data (vector<{name wide, objectTemplateId int32,
//                                 networkId int64, clusterId u32, characterType int32}>)
// ---------------------------------------------------------------------------
function readEnumerateCharacterId(r, memberCount, length) {
  if (memberCount !== 2) throw new LoginError('protocol');
  const data = r.array(() => ({
    name: r.wide(),
    objectTemplateId: r.int(),
    networkId: r.id(),
    clusterId: r.u32(),
    characterType: r.int(),
  }));
  assertEnd(r, length);
  return { type: 'EnumerateCharacterId', data };
}

export function parseEnumerateCharacterId(packet) {
  const { r, memberCount, length } = readHeader(packet, 'EnumerateCharacterId');
  return readEnumerateCharacterId(r, memberCount, length);
}

export function encodeEnumerateCharacterId(msg) {
  const { data } = requireObject(msg);
  return encodeMessage(
    'EnumerateCharacterId',
    encArray(data, (c) => {
      if (!c || typeof c !== 'object') throw new LoginError('invalid');
      return concatBytes([
        encWide(c.name),
        encI32(c.objectTemplateId),
        encI64(c.networkId),
        encU32(c.clusterId),
        encI32(c.characterType),
      ]);
    }),
  );
}

// ---------------------------------------------------------------------------
// 6. SelectCharacter (ClientCentralMessages.h:135-150, .cpp:122-137)
//    memberCount=2: m_id (NetworkId)
// ---------------------------------------------------------------------------
function readSelectCharacter(r, memberCount, length) {
  if (memberCount !== 2) throw new LoginError('protocol');
  const id = r.id();
  assertEnd(r, length);
  return { type: 'SelectCharacter', id };
}

export function parseSelectCharacter(packet) {
  const { r, memberCount, length } = readHeader(packet, 'SelectCharacter');
  return readSelectCharacter(r, memberCount, length);
}

export function encodeSelectCharacter(msg) {
  const { id } = requireObject(msg);
  return encodeMessage('SelectCharacter', encI64(id));
}

// ---------------------------------------------------------------------------
// 7. ClientIdMsg (ClientCentralMessages.h:20-40, .cpp:18-61)
//    memberCount=4: m_gameBitsToClear (u32), token (AutoArray<u8>), version (string)
// ---------------------------------------------------------------------------
function readClientIdMsg(r, memberCount, length) {
  if (memberCount !== 4) throw new LoginError('protocol');
  const gameBitsToClear = r.u32();
  const tokenLen = r.u32();
  if (tokenLen > MAX_ARRAY_LEN) throw new LoginError('protocol');
  const token = asBytes(r.take(tokenLen), { copy: true });
  const version = r.text();
  assertEnd(r, length);
  return { type: 'ClientIdMsg', gameBitsToClear, token, version };
}

export function parseClientIdMsg(packet) {
  const { r, memberCount, length } = readHeader(packet, 'ClientIdMsg');
  return readClientIdMsg(r, memberCount, length);
}

export function encodeClientIdMsg(msg) {
  const { gameBitsToClear, token, version } = requireObject(msg);
  return encodeMessage('ClientIdMsg', encU32(gameBitsToClear), encByteArray(token), encText(version));
}

// ---------------------------------------------------------------------------
// 8. ClientCreateCharacterSuccess (ClientCentralMessages.cpp:228-247)
//    memberCount=2: m_networkId (NetworkId)
// ---------------------------------------------------------------------------
function readClientCreateCharacterSuccess(r, memberCount, length) {
  if (memberCount !== 2) throw new LoginError('protocol');
  const networkId = r.id();
  assertEnd(r, length);
  return { type: 'ClientCreateCharacterSuccess', networkId };
}

export function parseClientCreateCharacterSuccess(packet) {
  const { r, memberCount, length } = readHeader(packet, 'ClientCreateCharacterSuccess');
  return readClientCreateCharacterSuccess(r, memberCount, length);
}

export function encodeClientCreateCharacterSuccess(msg) {
  const { networkId } = requireObject(msg);
  return encodeMessage('ClientCreateCharacterSuccess', encI64(networkId));
}

// ---------------------------------------------------------------------------
// 9. ClientCreateCharacterFailed (ClientCentralMessages.cpp:257-274)
//    memberCount=3: m_name (Unicode), m_errorMessage (StringId)
// ---------------------------------------------------------------------------
function readClientCreateCharacterFailed(r, memberCount, length) {
  if (memberCount !== 3) throw new LoginError('protocol');
  const name = r.wide();
  const errorMessage = readStringId(r);
  assertEnd(r, length);
  return { type: 'ClientCreateCharacterFailed', name, errorMessage };
}

export function parseClientCreateCharacterFailed(packet) {
  const { r, memberCount, length } = readHeader(packet, 'ClientCreateCharacterFailed');
  return readClientCreateCharacterFailed(r, memberCount, length);
}

export function encodeClientCreateCharacterFailed(msg) {
  const { name, errorMessage } = requireObject(msg);
  return encodeMessage('ClientCreateCharacterFailed', encWide(name), encStringId(errorMessage));
}

// ---------------------------------------------------------------------------
// 10. RefreshCharacterList (ClientCentralMessages.cpp:284-295)
//     memberCount=1: no fields
// ---------------------------------------------------------------------------
function readRefreshCharacterList(r, memberCount, length) {
  if (memberCount !== 1) throw new LoginError('protocol');
  assertEnd(r, length);
  return { type: 'RefreshCharacterList' };
}

export function parseRefreshCharacterList(packet) {
  const { r, memberCount, length } = readHeader(packet, 'RefreshCharacterList');
  return readRefreshCharacterList(r, memberCount, length);
}

export function encodeRefreshCharacterList() {
  return encodeMessage('RefreshCharacterList');
}

// ---------------------------------------------------------------------------
// 11. ClientRandomNameRequest (ClientCentralMessages.cpp:305-321)
//     memberCount=2: m_creatureTemplate (string)
// ---------------------------------------------------------------------------
function readClientRandomNameRequest(r, memberCount, length) {
  if (memberCount !== 2) throw new LoginError('protocol');
  const creatureTemplate = r.text();
  assertEnd(r, length);
  return { type: 'ClientRandomNameRequest', creatureTemplate };
}

export function parseClientRandomNameRequest(packet) {
  const { r, memberCount, length } = readHeader(packet, 'ClientRandomNameRequest');
  return readClientRandomNameRequest(r, memberCount, length);
}

export function encodeClientRandomNameRequest(msg) {
  const { creatureTemplate } = requireObject(msg);
  return encodeMessage('ClientRandomNameRequest', encText(creatureTemplate));
}

// ---------------------------------------------------------------------------
// 12. ClientVerifyAndLockNameRequest (ClientCentralMessages.cpp:331-350)
//     memberCount=3: m_templateName (string), m_characterName (Unicode)
// ---------------------------------------------------------------------------
function readClientVerifyAndLockNameRequest(r, memberCount, length) {
  if (memberCount !== 3) throw new LoginError('protocol');
  const templateName = r.text();
  const characterName = r.wide();
  assertEnd(r, length);
  return { type: 'ClientVerifyAndLockNameRequest', templateName, characterName };
}

export function parseClientVerifyAndLockNameRequest(packet) {
  const { r, memberCount, length } = readHeader(packet, 'ClientVerifyAndLockNameRequest');
  return readClientVerifyAndLockNameRequest(r, memberCount, length);
}

export function encodeClientVerifyAndLockNameRequest(msg) {
  const { templateName, characterName } = requireObject(msg);
  return encodeMessage(
    'ClientVerifyAndLockNameRequest',
    encText(templateName),
    encWide(characterName),
  );
}

// ---------------------------------------------------------------------------
// 13. ClientRandomNameResponse (ClientCentralMessages.cpp:360-384)
//     memberCount=4: m_creatureTemplate (string), m_name (Unicode), m_errorMessage (StringId)
// ---------------------------------------------------------------------------
function readClientRandomNameResponse(r, memberCount, length) {
  if (memberCount !== 4) throw new LoginError('protocol');
  const creatureTemplate = r.text();
  const name = r.wide();
  const errorMessage = readStringId(r);
  assertEnd(r, length);
  return { type: 'ClientRandomNameResponse', creatureTemplate, name, errorMessage };
}

export function parseClientRandomNameResponse(packet) {
  const { r, memberCount, length } = readHeader(packet, 'ClientRandomNameResponse');
  return readClientRandomNameResponse(r, memberCount, length);
}

export function encodeClientRandomNameResponse(msg) {
  const { creatureTemplate, name, errorMessage } = requireObject(msg);
  return encodeMessage(
    'ClientRandomNameResponse',
    encText(creatureTemplate),
    encWide(name),
    encStringId(errorMessage),
  );
}

// ---------------------------------------------------------------------------
// 14. ClientVerifyAndLockNameResponse (ClientCentralMessages.cpp:394-414)
//     memberCount=3: m_characterName (Unicode), m_errorMessage (StringId)
// ---------------------------------------------------------------------------
function readClientVerifyAndLockNameResponse(r, memberCount, length) {
  if (memberCount !== 3) throw new LoginError('protocol');
  const characterName = r.wide();
  const errorMessage = readStringId(r);
  assertEnd(r, length);
  return { type: 'ClientVerifyAndLockNameResponse', characterName, errorMessage };
}

export function parseClientVerifyAndLockNameResponse(packet) {
  const { r, memberCount, length } = readHeader(packet, 'ClientVerifyAndLockNameResponse');
  return readClientVerifyAndLockNameResponse(r, memberCount, length);
}

export function encodeClientVerifyAndLockNameResponse(msg) {
  const { characterName, errorMessage } = requireObject(msg);
  return encodeMessage(
    'ClientVerifyAndLockNameResponse',
    encWide(characterName),
    encStringId(errorMessage),
  );
}

// ---------------------------------------------------------------------------
// 15. ErrorMessage (ErrorMessage.h:14-28, .cpp:7-30)
//     memberCount=4: errorName (string), description (string), fatal (bool)
// ---------------------------------------------------------------------------
function readErrorMessage(r, memberCount, length) {
  if (memberCount !== 4) throw new LoginError('protocol');
  const errorName = r.text();
  const description = r.text();
  const fatal = readBool(r);
  assertEnd(r, length);
  return { type: 'ErrorMessage', errorName, description, fatal };
}

export function parseErrorMessage(packet) {
  const { r, memberCount, length } = readHeader(packet, 'ErrorMessage');
  return readErrorMessage(r, memberCount, length);
}

export function encodeErrorMessage(msg) {
  const { errorName, description, fatal = false } = requireObject(msg);
  return encodeMessage('ErrorMessage', encText(errorName), encText(description), encBool(fatal));
}

// ---------------------------------------------------------------------------
// 16. ClientInactivityMessage (obfuscated wire name, InputActivityManager.cpp:76-78)
//     GenericValueTypeMessage<bool>("28afefcc187a11dc888b001", inactive)
//     memberCount=2: value (bool)
// ---------------------------------------------------------------------------
function readClientInactivityMessage(r, memberCount, length) {
  if (memberCount !== 2) throw new LoginError('protocol');
  const inactive = readBool(r);
  assertEnd(r, length);
  return { type: CLIENT_INACTIVITY_WIRE_NAME, inactive };
}

export function parseClientInactivityMessage(packet) {
  const { r, memberCount, length } = readHeader(packet, CLIENT_INACTIVITY_WIRE_NAME);
  return readClientInactivityMessage(r, memberCount, length);
}

export function encodeClientInactivityMessage(msg) {
  const { inactive } = requireObject(msg);
  return encodeMessage(CLIENT_INACTIVITY_WIRE_NAME, encBool(inactive));
}

// ---------------------------------------------------------------------------
// GameNetworkMessage dispatcher
// ---------------------------------------------------------------------------
const DISPATCH = new Map([
  [OPCODES.LoginClientId, readLoginClientId],
  [OPCODES.LoginEnumCluster, readLoginEnumCluster],
  [OPCODES.LoginClusterStatus, readLoginClusterStatus],
  [OPCODES.LoginClusterStatusEx, readLoginClusterStatusEx],
  [OPCODES.EnumerateCharacterId, readEnumerateCharacterId],
  [OPCODES.SelectCharacter, readSelectCharacter],
  [OPCODES.ClientIdMsg, readClientIdMsg],
  [OPCODES.ClientCreateCharacterSuccess, readClientCreateCharacterSuccess],
  [OPCODES.ClientCreateCharacterFailed, readClientCreateCharacterFailed],
  [OPCODES.RefreshCharacterList, readRefreshCharacterList],
  [OPCODES.ClientRandomNameRequest, readClientRandomNameRequest],
  [OPCODES.ClientVerifyAndLockNameRequest, readClientVerifyAndLockNameRequest],
  [OPCODES.ClientRandomNameResponse, readClientRandomNameResponse],
  [OPCODES.ClientVerifyAndLockNameResponse, readClientVerifyAndLockNameResponse],
  [OPCODES.ErrorMessage, readErrorMessage],
  [OPCODES[CLIENT_INACTIVITY_WIRE_NAME], readClientInactivityMessage],
]);

export function parseLoginCentralMessage(packet) {
  const buf = toBytes(packet);
  if (buf.length < 6) throw new LoginError('protocol');
  const r = new Reader(buf);
  const memberCount = r.u16();
  const cmd = r.u32();
  const reader = DISPATCH.get(cmd);
  if (!reader) return undefined;
  return reader(r, memberCount, buf.length);
}
