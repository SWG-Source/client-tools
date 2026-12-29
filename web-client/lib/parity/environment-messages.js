// Byte-accurate standalone encoders and strict decoders for SWG environment
// GameNetworkMessages (little-endian AutoByteStream framing).
// Browser/Node-safe ESM (Uint8Array + DataView only; zero Buffer/Node APIs).
//
// C++ references (under native/source/):
//   - engine/shared/library/sharedNetworkMessages/src/shared/clientGameServer/ServerTimeMessage.{h,cpp}
//       memberCount=2: int64 timeSeconds
//   - engine/shared/library/sharedNetworkMessages/src/shared/clientGameServer/ServerWeatherMessage.{h,cpp}
//       memberCount=3: int32 m_index, Vector m_windVelocity_w (float32 x, y, z)
//   - engine/client/library/clientGame/src/shared/network/GameNetwork.cpp:114,201-207
//       ServerNowEpochTime = GenericValueTypeMessage<int32>
//       memberCount=2: int32 value (epoch)
//
// Byte-for-byte compatible with lib/world-messages.js:380-383.
import { opcode, Reader, LoginError } from '../login.js';
import {
  asBytes as normalizeBytes,
  concatBytes,
  encF32LE,
  encI32LE,
  encI64LE,
  encU16LE,
  encU32LE,
} from './_bytes.js';

export const ENVIRONMENT_MESSAGE_NAMES = Object.freeze([
  'ServerTimeMessage',
  'ServerWeatherMessage',
  'ServerNowEpochTime',
]);

export const ENVIRONMENT_OPCODES = Object.freeze(
  Object.fromEntries(ENVIRONMENT_MESSAGE_NAMES.map((name) => [name, opcode(name)])),
);

const OPCODE_TO_NAME = new Map(
  ENVIRONMENT_MESSAGE_NAMES.map((name) => [ENVIRONMENT_OPCODES[name], name]),
);

function protocolError() {
  return new LoginError('protocol');
}

function invalidError() {
  return new LoginError('invalid');
}

function asBytes(packet) {
  try {
    return normalizeBytes(packet);
  } catch {
    throw protocolError();
  }
}

function readHeader(packet, expectedName, expectedMembers) {
  const bytes = asBytes(packet);
  const r = new Reader(bytes);
  const members = r.u16();
  const cmd = r.u32();
  if (members !== expectedMembers || cmd !== ENVIRONMENT_OPCODES[expectedName]) {
    throw protocolError();
  }
  return { r, length: bytes.byteLength };
}

function assertEnd(r, length) {
  if (r.pos !== length) throw protocolError();
}

function encI32(value) {
  try {
    return encI32LE(value);
  } catch {
    throw invalidError();
  }
}

function encI64(value) {
  try {
    return encI64LE(value);
  } catch {
    throw invalidError();
  }
}

function buildMessage(name, memberFields) {
  return concatBytes([
    encU16LE(memberFields.length + 1),
    encU32LE(ENVIRONMENT_OPCODES[name]),
    ...memberFields,
  ]);
}

// ---------------------------------------------------------------------------
// 1. ServerTimeMessage (memberCount = 2: int64 timeSeconds)
// ---------------------------------------------------------------------------
export function parseServerTimeMessage(packet) {
  const { r, length } = readHeader(packet, 'ServerTimeMessage', 2);
  const timeSeconds = r.id();
  assertEnd(r, length);
  return { type: 'ServerTimeMessage', timeSeconds };
}

export function encodeServerTimeMessage(input) {
  const value = input && typeof input === 'object' ? input.timeSeconds : input;
  return buildMessage('ServerTimeMessage', [encI64(value)]);
}

// ---------------------------------------------------------------------------
// 2. ServerWeatherMessage (memberCount = 3: int32 index, Vector windVelocity_w)
// ---------------------------------------------------------------------------
export function parseServerWeatherMessage(packet) {
  const { r, length } = readHeader(packet, 'ServerWeatherMessage', 3);
  const index = r.int();
  const windVelocity = { x: r.float(), y: r.float(), z: r.float() };
  assertEnd(r, length);
  return { type: 'ServerWeatherMessage', index, windVelocity };
}

function encVector(vec) {
  if (!vec || typeof vec !== 'object') throw invalidError();
  try {
    return concatBytes([encF32LE(vec.x), encF32LE(vec.y), encF32LE(vec.z)]);
  } catch {
    throw invalidError();
  }
}

export function encodeServerWeatherMessage(input) {
  if (!input || typeof input !== 'object') throw invalidError();
  const { index, windVelocity } = input;
  return buildMessage('ServerWeatherMessage', [
    encI32(index),
    encVector(windVelocity),
  ]);
}

// ---------------------------------------------------------------------------
// 3. ServerNowEpochTime (memberCount = 2: GenericValueTypeMessage<int32> epoch)
// ---------------------------------------------------------------------------
export function parseServerNowEpochTime(packet) {
  const { r, length } = readHeader(packet, 'ServerNowEpochTime', 2);
  const epoch = r.int();
  assertEnd(r, length);
  return { type: 'ServerNowEpochTime', epoch };
}

export function encodeServerNowEpochTime(input) {
  const value = input && typeof input === 'object' ? input.epoch : input;
  return buildMessage('ServerNowEpochTime', [encI32(value)]);
}

const PARSERS = {
  ServerTimeMessage: parseServerTimeMessage,
  ServerWeatherMessage: parseServerWeatherMessage,
  ServerNowEpochTime: parseServerNowEpochTime,
};

export function parseEnvironmentMessage(packet) {
  const bytes = asBytes(packet);
  if (bytes.byteLength < 6) throw protocolError();
  const r = new Reader(bytes);
  r.u16();
  const cmd = r.u32();
  const name = OPCODE_TO_NAME.get(cmd);
  if (!name) return undefined;
  return PARSERS[name](bytes);
}
