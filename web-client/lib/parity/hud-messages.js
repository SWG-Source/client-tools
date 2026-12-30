// Byte-accurate Tier-1 HUD wire decoders and encoders derived directly from
// native/source/ (little-endian GameNetworkMessage / Archive framing).
//
// Supported GameNetworkMessage types (verified in sharedNetworkMessages):
//   - UpdatePostureMessage           (memberCount=3)
//   - UpdatePvpStatusMessage         (memberCount=4)
//   - ClientMfdStatusUpdateMessage   (memberCount=4)
//   - ParametersMessage              (memberCount=2 or 3; custom unpack)
//   - ClientNotificationBoxMessage   (memberCount=9)
//   - ConGenericMessage              (memberCount=3)
//   - ExecuteConsoleCommand          (memberCount=2)
//
// Requested names that are NOT GameNetworkMessage classes in native/source/:
//   - SetCommandCooldown: local method ClientCommandQueue::setCommandCooldown;
//     actual wire message is ObjControllerMessage CM_commandTimer (1096) with
//     MessageQueueCommandTimer payload (provided via parseCommandTimerPayload).
//   - CommPlayerMessage: no GameNetworkMessage class; actual wire message is
//     ObjControllerMessage CM_commPlayer (1015) with pair<NetworkId, Unicode>
//     payload (provided via parseCommPlayerPayload).
//   - SetDefaultAction: local UI method SwgCuiToolbar::setDefaultAction; no
//     GameNetworkMessage or CM_* controller message exists in native/source/.
import { opcode, Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encF32LE,
  encI32LE,
  encI64LE,
  encU8 as encU8Byte,
  encU16LE,
  encU32LE,
  writeUtf8,
  writeUtf16LE,
} from './_bytes.js';

export const HUD_MESSAGE_NAMES = Object.freeze([
  'UpdatePostureMessage',
  'UpdatePvpStatusMessage',
  'ClientMfdStatusUpdateMessage',
  'ParametersMessage',
  'ClientNotificationBoxMessage',
  'ConGenericMessage',
  'ExecuteConsoleCommand',
]);

export const HUD_CONTROLLER_MESSAGE_IDS = Object.freeze({
  CM_commPlayer: 1015,
  CM_commandTimer: 1096,
});

export const COMMAND_TIMER_FLAGS = Object.freeze({
  F_warmup: 0,
  F_execute: 1,
  F_cooldown: 2,
  F_failed: 3,
  F_failedRetry: 4,
  F_cooldown2: 5,
  F_MAX: 6,
});

const COMMAND_TIMER_FLAG_NAMES = Object.freeze([
  'warmup',
  'execute',
  'cooldown',
  'failed',
  'failedRetry',
  'cooldown2',
]);
const COMMAND_TIMER_VALID_MASK = (1 << COMMAND_TIMER_FLAGS.F_MAX) - 1;
const NULL_COOLDOWN_GROUP = -1;

export const NOTIFICATION_ICON_STYLES = Object.freeze({
  IS_NONE: 0,
  IS_QUESTION: 1,
  IS_EXCLAMATION: 2,
  IS_MAX: 3,
});

export const NOTIFICATION_CHANNELS = Object.freeze({
  NC_HELP: 0,
  NC_SPECIAL_CANCEL_ALL: 0xfe,
  NC_SPECIAL_CANCEL: 0xff,
  NC_MAX: 0x100,
});

const OPCODES = Object.freeze(
  Object.fromEntries(HUD_MESSAGE_NAMES.map((name) => [name, opcode(name)])),
);

const MIN_INT64 = -(1n << 63n);
const MAX_INT64 = (1n << 63n) - 1n;
const MIN_INT32 = -0x80000000;
const MAX_INT32 = 0x7fffffff;
const MAX_UINT32 = 0xffffffff;
const DEFAULT_ENTERTAINER_CAPTCHA_PERCENT = 40;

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

function assertObject(value) {
  if (!value || typeof value !== 'object') {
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

function parseNetworkIdValue(value) {
  if (typeof value === 'bigint') {
    if (value < MIN_INT64 || value > MAX_INT64) throw new LoginError('invalid');
    return value;
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    const digits = (value.startsWith('-') ? value.slice(1) : value).replace(/^0+/, '');
    if (digits.length === 0) return 0n;
    if (digits.length > 19) throw new LoginError('invalid');
    const id = BigInt(value);
    if (id < MIN_INT64 || id > MAX_INT64) throw new LoginError('invalid');
    return id;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  throw new LoginError('invalid');
}

function assertFloat32(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new LoginError('invalid');
  }
  if (!Number.isFinite(Math.fround(value))) {
    throw new LoginError('invalid');
  }
  return value;
}

const encU8 = (n) => encU8Byte(assertInt(n, 0, 255));
const encBool = (b) => encU8Byte(assertBool(b) ? 1 : 0);
const encU16 = (n) => encU16LE(assertInt(n, 0, 0xffff));
const encU32 = (n) => encU32LE(assertInt(n, 0, MAX_UINT32));
const encI32 = (n) => encI32LE(assertInt(n, MIN_INT32, MAX_INT32));
const encF32 = (n) => encF32LE(assertFloat32(n));
const encId = (value) => encI64LE(parseNetworkIdValue(value));
const encText = (s) => {
  const bytes = writeUtf8(assertString(s));
  if (bytes.length < 0xffff) {
    return concatBytes([encU16(bytes.length), bytes]);
  }
  return concatBytes([encU16(0xffff), encU32(bytes.length), bytes]);
};
const encWide = (s) => {
  const str = assertString(s);
  return concatBytes([encU32(str.length), writeUtf16LE(str)]);
};

function encodeMessage(name, ...fields) {
  return concatBytes([encU16(fields.length + 1), encU32(OPCODES[name]), ...fields]);
}

// ---------------------------------------------------------------------------
// 1. UpdatePostureMessage
//    sharedNetworkMessages/src/shared/clientGameServer/UpdatePostureMessage.cpp
//    Wire order: m_posture (uint8), m_target (NetworkId int64LE)
//    Note: ctor arg order is (sourceObject, posture), reversed from wire order.
// ---------------------------------------------------------------------------
function readUpdatePosture(r, memberCount, length) {
  if (memberCount !== 3) throw new LoginError('protocol');
  const posture = r.byte();
  const target = r.id();
  assertEnd(r, length);
  return { type: 'UpdatePostureMessage', posture, target };
}

export function parseUpdatePostureMessage(packet) {
  const { r, memberCount, length } = readHeader(packet, 'UpdatePostureMessage');
  return readUpdatePosture(r, memberCount, length);
}

export function encodeUpdatePostureMessage(msg) {
  const { posture, target } = assertObject(msg);
  return encodeMessage('UpdatePostureMessage', encU8(posture), encId(target));
}

// ---------------------------------------------------------------------------
// 2. UpdatePvpStatusMessage
//    sharedNetworkMessages/src/shared/clientGameServer/UpdatePvpStatusMessage.cpp
//    Wire order: m_flags (uint32), m_factionId (uint32), m_target (NetworkId)
//    Note: ctor arg order is (sourceObject, flags, factionId).
// ---------------------------------------------------------------------------
function readUpdatePvpStatus(r, memberCount, length) {
  if (memberCount !== 4) throw new LoginError('protocol');
  const flags = r.u32();
  const factionId = r.u32();
  const target = r.id();
  assertEnd(r, length);
  return { type: 'UpdatePvpStatusMessage', flags, factionId, target };
}

export function parseUpdatePvpStatusMessage(packet) {
  const { r, memberCount, length } = readHeader(packet, 'UpdatePvpStatusMessage');
  return readUpdatePvpStatus(r, memberCount, length);
}

export function encodeUpdatePvpStatusMessage(msg) {
  const { flags, factionId, target } = assertObject(msg);
  return encodeMessage('UpdatePvpStatusMessage', encU32(flags), encU32(factionId), encId(target));
}

// ---------------------------------------------------------------------------
// 3. ClientMfdStatusUpdateMessage
//    sharedNetworkMessages/src/shared/clientGameServer/ClientMfdStatusUpdateMessage.cpp
//    VectorArchive.h: x (float), y (float), z (float)
//    Wire order: m_sceneName (string), m_sourceId (NetworkId), m_worldCoordinates (Vector)
// ---------------------------------------------------------------------------
function readClientMfdStatusUpdate(r, memberCount, length) {
  if (memberCount !== 4) throw new LoginError('protocol');
  const sceneName = r.text();
  const sourceId = r.id();
  const worldCoordinates = { x: r.float(), y: r.float(), z: r.float() };
  assertEnd(r, length);
  return { type: 'ClientMfdStatusUpdateMessage', sceneName, sourceId, worldCoordinates };
}

export function parseClientMfdStatusUpdateMessage(packet) {
  const { r, memberCount, length } = readHeader(packet, 'ClientMfdStatusUpdateMessage');
  return readClientMfdStatusUpdate(r, memberCount, length);
}

export function encodeClientMfdStatusUpdateMessage(msg) {
  const { sceneName, sourceId, worldCoordinates } = assertObject(msg);
  if (!worldCoordinates || typeof worldCoordinates !== 'object') {
    throw new LoginError('invalid');
  }
  const { x, y, z } = worldCoordinates;
  return encodeMessage(
    'ClientMfdStatusUpdateMessage',
    encText(sceneName),
    encId(sourceId),
    concatBytes([encF32(x), encF32(y), encF32(z)]),
  );
}

// ---------------------------------------------------------------------------
// 4. ParametersMessage
//    sharedNetworkMessages/src/shared/clientGameServer/ParametersMessage.cpp
//    Custom unpack loop: memberCount=2 omits m_entertainerCaptchaPercent (default 40);
//    memberCount=3 includes both int32 fields.
// ---------------------------------------------------------------------------
function readParameters(r, memberCount, length) {
  if (memberCount !== 2 && memberCount !== 3) throw new LoginError('protocol');
  const weatherUpdateInterval = r.int();
  const entertainerCaptchaPercent =
    memberCount >= 3 ? r.int() : DEFAULT_ENTERTAINER_CAPTCHA_PERCENT;
  assertEnd(r, length);
  return { type: 'ParametersMessage', weatherUpdateInterval, entertainerCaptchaPercent };
}

export function parseParametersMessage(packet) {
  const { r, memberCount, length } = readHeader(packet, 'ParametersMessage');
  return readParameters(r, memberCount, length);
}

export function encodeParametersMessage(msg) {
  const {
    weatherUpdateInterval,
    entertainerCaptchaPercent = DEFAULT_ENTERTAINER_CAPTCHA_PERCENT,
  } = assertObject(msg);
  return encodeMessage(
    'ParametersMessage',
    encI32(weatherUpdateInterval),
    encI32(entertainerCaptchaPercent),
  );
}

// ---------------------------------------------------------------------------
// 5. ClientNotificationBoxMessage
//    sharedNetworkMessages/src/shared/common/ClientNotificationBoxMessage.cpp
//    Wire order: m_sequenceId (int32), m_player (NetworkId), m_contents (Unicode),
//                m_useNotificationIcon (bool), m_iconStyle (int32), m_timeout (float),
//                m_channel (int32), m_sound (string)
// ---------------------------------------------------------------------------
function readClientNotificationBox(r, memberCount, length) {
  if (memberCount !== 9) throw new LoginError('protocol');
  const sequenceId = r.int();
  const player = r.id();
  const contents = r.wide();
  const useNotificationIcon = readBool(r);
  const iconStyle = r.int();
  const timeout = r.float();
  const channel = r.int();
  const sound = r.text();
  assertEnd(r, length);
  return {
    type: 'ClientNotificationBoxMessage',
    sequenceId,
    player,
    contents,
    useNotificationIcon,
    iconStyle,
    timeout,
    channel,
    sound,
  };
}

export function parseClientNotificationBoxMessage(packet) {
  const { r, memberCount, length } = readHeader(packet, 'ClientNotificationBoxMessage');
  return readClientNotificationBox(r, memberCount, length);
}

export function encodeClientNotificationBoxMessage(msg) {
  const {
    sequenceId,
    player,
    contents,
    useNotificationIcon,
    iconStyle,
    timeout,
    channel,
    sound,
  } = assertObject(msg);
  return encodeMessage(
    'ClientNotificationBoxMessage',
    encI32(sequenceId),
    encId(player),
    encWide(contents),
    encBool(useNotificationIcon),
    encI32(iconStyle),
    encF32(timeout),
    encI32(channel),
    encText(sound),
  );
}

// ---------------------------------------------------------------------------
// 6. ConGenericMessage
//    sharedNetworkMessages/src/shared/clientGameServer/ConsoleChannelMessages.cpp
//    Wire order: msg (string), msgId (uint32)
// ---------------------------------------------------------------------------
function readConGeneric(r, memberCount, length) {
  if (memberCount !== 3) throw new LoginError('protocol');
  const msg = r.text();
  const msgId = r.u32();
  assertEnd(r, length);
  return { type: 'ConGenericMessage', msg, msgId };
}

export function parseConGenericMessage(packet) {
  const { r, memberCount, length } = readHeader(packet, 'ConGenericMessage');
  return readConGeneric(r, memberCount, length);
}

export function encodeConGenericMessage(msgObj) {
  const { msg, msgId = 0 } = assertObject(msgObj);
  return encodeMessage('ConGenericMessage', encText(msg), encU32(msgId));
}

// ---------------------------------------------------------------------------
// 7. ExecuteConsoleCommand
//    sharedNetworkMessages/src/shared/clientGameServer/ConsoleChannelMessages.cpp
//    Wire order: m_command (string)
// ---------------------------------------------------------------------------
function readExecuteConsoleCommand(r, memberCount, length) {
  if (memberCount !== 2) throw new LoginError('protocol');
  const command = r.text();
  assertEnd(r, length);
  return { type: 'ExecuteConsoleCommand', command };
}

export function parseExecuteConsoleCommand(packet) {
  const { r, memberCount, length } = readHeader(packet, 'ExecuteConsoleCommand');
  return readExecuteConsoleCommand(r, memberCount, length);
}

export function encodeExecuteConsoleCommand(msg) {
  const { command } = assertObject(msg);
  return encodeMessage('ExecuteConsoleCommand', encText(command));
}

// ---------------------------------------------------------------------------
// ObjControllerMessage payload equivalents (NOT standalone GameNetworkMessages):
//   - CM_commPlayer (1015): std::pair<NetworkId, Unicode::String>
//     SetupSwgSharedNetworkMessages.cpp:275-290, 631
//   - CM_commandTimer (1096): MessageQueueCommandTimer
//     SetupSwgSharedNetworkMessages.cpp:501-588
// ---------------------------------------------------------------------------
export function parseCommPlayerPayload(payload) {
  const buf = toBytes(payload);
  const r = new Reader(buf);
  const senderId = r.id();
  const text = r.wide();
  assertEnd(r, buf.length);
  return { type: 'CM_commPlayer', senderId, text };
}

export function encodeCommPlayerPayload(msg) {
  const { senderId, text } = assertObject(msg);
  return concatBytes([encId(senderId), encWide(text)]);
}

export function parseCommandTimerPayload(payload) {
  const buf = toBytes(payload);
  const r = new Reader(buf);
  const flags = r.byte();
  if (flags & ~COMMAND_TIMER_VALID_MASK) throw new LoginError('protocol');
  const sequenceId = r.u32();
  const commandNameCrc = r.u32();

  const cooldownBit = 1 << COMMAND_TIMER_FLAGS.F_cooldown;
  const cooldown2Bit = 1 << COMMAND_TIMER_FLAGS.F_cooldown2;
  const cooldownGroup = flags & cooldownBit ? r.int() : NULL_COOLDOWN_GROUP;
  const cooldownGroup2 = flags & cooldown2Bit ? r.int() : NULL_COOLDOWN_GROUP;

  const timers = {};
  for (let i = 0; i < COMMAND_TIMER_FLAGS.F_MAX; i++) {
    if (flags & (1 << i)) {
      const current = r.float();
      const max = r.float();
      timers[COMMAND_TIMER_FLAG_NAMES[i]] = { current, max };
    }
  }
  assertEnd(r, buf.length);

  return {
    type: 'CM_commandTimer',
    flags,
    sequenceId,
    commandNameCrc,
    cooldownGroup,
    cooldownGroup2,
    timers,
  };
}

export function encodeCommandTimerPayload(msg) {
  const {
    flags,
    sequenceId,
    commandNameCrc,
    cooldownGroup = NULL_COOLDOWN_GROUP,
    cooldownGroup2 = NULL_COOLDOWN_GROUP,
    timers = {},
  } = assertObject(msg);
  assertInt(flags, 0, COMMAND_TIMER_VALID_MASK);
  if (!timers || typeof timers !== 'object') throw new LoginError('invalid');
  const parts = [encU8(flags), encU32(sequenceId), encU32(commandNameCrc)];
  if (flags & (1 << COMMAND_TIMER_FLAGS.F_cooldown)) {
    parts.push(encI32(cooldownGroup));
  }
  if (flags & (1 << COMMAND_TIMER_FLAGS.F_cooldown2)) {
    parts.push(encI32(cooldownGroup2));
  }
  for (let i = 0; i < COMMAND_TIMER_FLAGS.F_MAX; i++) {
    if (flags & (1 << i)) {
      const name = COMMAND_TIMER_FLAG_NAMES[i];
      if (!Object.hasOwn(timers, name)) throw new LoginError('invalid');
      const entry = timers[name];
      if (!entry || typeof entry !== 'object') throw new LoginError('invalid');
      parts.push(encF32(entry.current), encF32(entry.max));
    }
  }
  return concatBytes(parts);
}

export function parseHudControllerMessage(messageId, payload) {
  switch (messageId) {
    case HUD_CONTROLLER_MESSAGE_IDS.CM_commPlayer:
      return parseCommPlayerPayload(payload);
    case HUD_CONTROLLER_MESSAGE_IDS.CM_commandTimer:
      return parseCommandTimerPayload(payload);
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------
// GameNetworkMessage dispatcher
// ---------------------------------------------------------------------------
const DISPATCH = new Map([
  [OPCODES.UpdatePostureMessage, readUpdatePosture],
  [OPCODES.UpdatePvpStatusMessage, readUpdatePvpStatus],
  [OPCODES.ClientMfdStatusUpdateMessage, readClientMfdStatusUpdate],
  [OPCODES.ParametersMessage, readParameters],
  [OPCODES.ClientNotificationBoxMessage, readClientNotificationBox],
  [OPCODES.ConGenericMessage, readConGeneric],
  [OPCODES.ExecuteConsoleCommand, readExecuteConsoleCommand],
]);

export function parseHudMessage(packet) {
  const buf = toBytes(packet);
  if (buf.length < 6) throw new LoginError('protocol');
  const r = new Reader(buf);
  const memberCount = r.u16();
  const cmd = r.u32();
  const reader = DISPATCH.get(cmd);
  if (!reader) return undefined;
  return reader(r, memberCount, buf.length);
}
