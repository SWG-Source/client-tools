// Byte-accurate standalone encoders and strict decoders for SWG core world,
// scene, containment, permissions, attribute, radial-select, and SUI messages.
// Wire layouts verified against C++ Archive::put/get (AutoByteStream::addVariable)
// order under sharedNetworkMessages/src/shared/ and sharedGame/src/shared/sui/.
// All fields are little-endian. Browser/Node-safe ESM (no node:* imports).
import { opcode, Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encF32LE,
  encI32LE,
  encI64LE,
  encU8,
  encU16LE,
  encU32LE,
  writeUtf16LE,
  writeUtf8,
} from './_bytes.js';

export const SUI_COMMAND_TYPES = Object.freeze({
  SCT_none: 0,
  SCT_clearDataSource: 1,
  SCT_addChildWidget: 2,
  SCT_setProperty: 3,
  SCT_addDataItem: 4,
  SCT_subscribeToEvent: 5,
  SCT_addDataSourceContainer: 6,
  SCT_clearDataSourceContainer: 7,
  SCT_addDataSource: 8,
});

const SUI_COMMAND_TYPE_MAX = SUI_COMMAND_TYPES.SCT_addDataSource;
const MAX_ARRAY_LENGTH = 1024;

// Wire MESSAGE_TYPE strings (note ObjectMenuSelectMessage::MESSAGE_TYPE).
export const CORE_WORLD_MESSAGE_NAMES = Object.freeze([
  'SuiCreatePageMessage',
  'SuiUpdatePageMessage',
  'SuiForceClosePage',
  'SuiEventNotification',
  'ObjectMenuSelectMessage::MESSAGE_TYPE',
  'EnterStructurePlacementModeMessage',
  'AttributeListMessage',
  'ClientPermissionsMessage',
  'CmdStartScene',
  'CmdSceneReady',
  'SceneEndBaselines',
  'SceneCreateObjectByName',
  'SceneCreateObjectByCrc',
  'SceneDestroyObject',
  'UpdateContainmentMessage',
  'LogoutMessage',
  'ErrorMessage',
]);

const opcodes = Object.fromEntries(CORE_WORLD_MESSAGE_NAMES.map((name) => [name, opcode(name)]));

function protocolError() {
  return new LoginError('protocol');
}

function invalidError() {
  return new LoginError('invalid');
}

function requireObject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalidError();
  return input;
}

function optionalObject(input) {
  if (input === undefined) return {};
  return requireObject(input);
}

function asReader(packet) {
  try {
    return new Reader(asBytes(packet));
  } catch {
    throw protocolError();
  }
}

function readHeader(packet, expectedName, expectedMembers) {
  const r = asReader(packet);
  const members = r.u16();
  const cmd = r.u32();
  if (members !== expectedMembers || cmd !== opcodes[expectedName]) {
    throw protocolError();
  }
  return r;
}

function finish(r) {
  if (r.pos !== r.packet.length) throw protocolError();
}

function readBool(r) {
  const value = r.byte();
  if (value > 1) throw protocolError();
  return value === 1;
}

function readVector(r) {
  return { x: r.float(), y: r.float(), z: r.float() };
}

function readQuaternion(r) {
  return { x: r.float(), y: r.float(), z: r.float(), w: r.float() };
}

// TransformArchive.h: Quaternion(x, y, z, w) followed by Vector(x, y, z).
function readTransform(r) {
  const rotation = readQuaternion(r);
  const position = readVector(r);
  return { rotation, position };
}

// SuiCommand.cpp:310-317: uint8 type, vector<Unicode::String> wide, vector<string> narrow.
function readSuiCommand(r) {
  const type = r.byte();
  if (type > SUI_COMMAND_TYPE_MAX) throw protocolError();
  const parametersWide = r.array(() => r.wide());
  const parametersNarrow = r.array(() => r.text());
  return { type, parametersWide, parametersNarrow };
}

// SuiPageData.cpp:211-219: pageId(i32), pageName(str), commands(vec), objId(id), loc(vec3), maxRange(f32).
function readSuiPageData(r) {
  const pageId = r.int();
  const pageName = r.text();
  const commands = r.array(() => readSuiCommand(r));
  const associatedObjectId = r.id();
  const associatedLocation = readVector(r);
  const maxRangeFromObject = r.float();
  return {
    pageId,
    pageName,
    commands,
    associatedObjectId,
    associatedLocation,
    maxRangeFromObject,
  };
}

function buildMessage(name, memberFields) {
  return concatBytes([
    encU16LE(memberFields.length + 1),
    encU32LE(opcodes[name]),
    ...memberFields,
  ]);
}

function encU8Field(value) {
  try {
    return encU8(value);
  } catch {
    throw invalidError();
  }
}

function encBool(value) {
  if (typeof value !== 'boolean') throw invalidError();
  return encU8(value ? 1 : 0);
}

function encU16(value) {
  try {
    return encU16LE(value);
  } catch {
    throw invalidError();
  }
}

function encU32(value) {
  try {
    return encU32LE(value);
  } catch {
    throw invalidError();
  }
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

function encFloat(value) {
  try {
    return encF32LE(value);
  } catch {
    throw invalidError();
  }
}

const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function isWellFormedString(value) {
  return typeof value.isWellFormed === 'function'
    ? value.isWellFormed()
    : !LONE_SURROGATE_RE.test(value);
}

function encText(value) {
  if (typeof value !== 'string' || !isWellFormedString(value)) throw invalidError();
  const utf8 = writeUtf8(value);
  if (utf8.length < 65535) return concatBytes([encU16(utf8.length), utf8]);
  return concatBytes([encU16(65535), encU32(utf8.length), utf8]);
}

function encWide(value) {
  if (typeof value !== 'string' || !isWellFormedString(value)) throw invalidError();
  return concatBytes([encU32(value.length), writeUtf16LE(value)]);
}

function encArray(items, encodeItem) {
  if (!Array.isArray(items) || items.length > MAX_ARRAY_LENGTH) throw invalidError();
  const encoded = new Array(items.length);
  for (let i = 0; i < items.length; i += 1) {
    if (!Object.hasOwn(items, i)) throw invalidError();
    encoded[i] = encodeItem(items[i]);
  }
  return concatBytes([encU32(items.length), ...encoded]);
}

function encVector(vec) {
  if (!vec || typeof vec !== 'object') throw invalidError();
  return concatBytes([encFloat(vec.x), encFloat(vec.y), encFloat(vec.z)]);
}

function encQuaternion(quat) {
  if (!quat || typeof quat !== 'object') throw invalidError();
  return concatBytes([encFloat(quat.x), encFloat(quat.y), encFloat(quat.z), encFloat(quat.w)]);
}

function encTransform(transform) {
  if (!transform || typeof transform !== 'object') throw invalidError();
  return concatBytes([encQuaternion(transform.rotation), encVector(transform.position)]);
}

function encSuiCommand(cmd) {
  if (!cmd || typeof cmd !== 'object') throw invalidError();
  if (!Number.isInteger(cmd.type) || cmd.type < 0 || cmd.type > SUI_COMMAND_TYPE_MAX) {
    throw invalidError();
  }
  return concatBytes([
    encU8Field(cmd.type),
    encArray(cmd.parametersWide ?? [], encWide),
    encArray(cmd.parametersNarrow ?? [], encText),
  ]);
}

function encSuiPageData(pageData) {
  if (!pageData || typeof pageData !== 'object') throw invalidError();
  return concatBytes([
    encI32(pageData.pageId),
    encText(pageData.pageName),
    encArray(pageData.commands ?? [], encSuiCommand),
    encI64(pageData.associatedObjectId ?? '0'),
    encVector(pageData.associatedLocation ?? { x: 0, y: 0, z: 0 }),
    encFloat(pageData.maxRangeFromObject ?? 0),
  ]);
}

// 1. SuiCreatePageMessage.h/.cpp (1 field + cmd = 2)
export function parseSuiCreatePageMessage(packet) {
  const r = readHeader(packet, 'SuiCreatePageMessage', 2);
  const pageData = readSuiPageData(r);
  finish(r);
  return { type: 'SuiCreatePageMessage', pageData };
}

export function encodeSuiCreatePageMessage(pageData) {
  const data = pageData?.pageData ?? pageData;
  return buildMessage('SuiCreatePageMessage', [encSuiPageData(data)]);
}

// 2. SuiUpdatePageMessage.h/.cpp (1 field + cmd = 2)
export function parseSuiUpdatePageMessage(packet) {
  const r = readHeader(packet, 'SuiUpdatePageMessage', 2);
  const pageData = readSuiPageData(r);
  finish(r);
  return { type: 'SuiUpdatePageMessage', pageData };
}

export function encodeSuiUpdatePageMessage(pageData) {
  const data = pageData?.pageData ?? pageData;
  return buildMessage('SuiUpdatePageMessage', [encSuiPageData(data)]);
}

// 3. ServerUserInterfaceMessages.h/.cpp: SuiForceClosePage (1 field + cmd = 2)
export function parseSuiForceClosePage(packet) {
  const r = readHeader(packet, 'SuiForceClosePage', 2);
  const clientPageId = r.int();
  finish(r);
  return { type: 'SuiForceClosePage', clientPageId };
}

export function encodeSuiForceClosePage(input) {
  const clientPageId = typeof input === 'number' ? input : input?.clientPageId;
  return buildMessage('SuiForceClosePage', [encI32(clientPageId)]);
}

// 4. SuiEventNotification.h/.cpp (3 fields + cmd = 4)
// AutoDeltaVector<Unicode::String> wire layout: u32 count, u32 baselineCommandCount, count * wide.
export function parseSuiEventNotification(packet) {
  const r = readHeader(packet, 'SuiEventNotification', 4);
  const pageId = r.int();
  const subscribedEventIndex = r.int();
  const count = r.u32();
  if (count > MAX_ARRAY_LENGTH) throw protocolError();
  const baselineCommandCount = r.u32();
  if (count * 4 > r.packet.length - r.pos) throw protocolError();
  const subscribedProperties = Array.from({ length: count }, () => r.wide());
  finish(r);
  return {
    type: 'SuiEventNotification',
    pageId,
    subscribedEventIndex,
    baselineCommandCount,
    subscribedProperties,
  };
}

export function encodeSuiEventNotification(input) {
  const {
    pageId,
    subscribedEventIndex,
    subscribedProperties = [],
    baselineCommandCount,
  } = requireObject(input);
  if (!Array.isArray(subscribedProperties) || subscribedProperties.length > MAX_ARRAY_LENGTH) {
    throw invalidError();
  }
  const encodedProps = new Array(subscribedProperties.length);
  for (let i = 0; i < subscribedProperties.length; i += 1) {
    if (!Object.hasOwn(subscribedProperties, i)) throw invalidError();
    encodedProps[i] = encWide(subscribedProperties[i]);
  }
  const bcc = baselineCommandCount ?? subscribedProperties.length;
  return buildMessage('SuiEventNotification', [
    encI32(pageId),
    encI32(subscribedEventIndex),
    concatBytes([encU32(subscribedProperties.length), encU32(bcc), ...encodedProps]),
  ]);
}

// 5. ObjectMenuSelectMessage.h/.cpp (2 fields + cmd = 3)
export function parseObjectMenuSelectMessage(packet) {
  const r = readHeader(packet, 'ObjectMenuSelectMessage::MESSAGE_TYPE', 3);
  const playerId = r.id();
  const selectedItemId = r.u16();
  finish(r);
  return {
    type: 'ObjectMenuSelectMessage::MESSAGE_TYPE',
    playerId,
    selectedItemId,
  };
}

export function encodeObjectMenuSelectMessage(input) {
  const { playerId, selectedItemId } = requireObject(input);
  return buildMessage('ObjectMenuSelectMessage::MESSAGE_TYPE', [
    encI64(playerId),
    encU16(selectedItemId),
  ]);
}

// 6. EnterStructurePlacementModeMessage.h/.cpp (2 fields + cmd = 3)
export function parseEnterStructurePlacementModeMessage(packet) {
  const r = readHeader(packet, 'EnterStructurePlacementModeMessage', 3);
  const deedNetworkId = r.id();
  const structureSharedObjectTemplateName = r.text();
  finish(r);
  return {
    type: 'EnterStructurePlacementModeMessage',
    deedNetworkId,
    structureSharedObjectTemplateName,
  };
}

export function encodeEnterStructurePlacementModeMessage(input) {
  const {
    deedNetworkId,
    structureSharedObjectTemplateName,
  } = requireObject(input);
  return buildMessage('EnterStructurePlacementModeMessage', [
    encI64(deedNetworkId),
    encText(structureSharedObjectTemplateName),
  ]);
}

// 7. AttributeListMessage.h/.cpp (4 fields + cmd = 5)
export function parseAttributeListMessage(packet) {
  const r = readHeader(packet, 'AttributeListMessage', 5);
  const networkId = r.id();
  const staticItemName = r.text();
  const data = r.array(() => ({ name: r.text(), value: r.wide() }));
  const revision = r.int();
  finish(r);
  return {
    type: 'AttributeListMessage',
    networkId,
    staticItemName,
    data,
    revision,
  };
}

export function encodeAttributeListMessage(input) {
  const {
    networkId = '0',
    staticItemName = '',
    data = [],
    revision = 0,
  } = optionalObject(input);
  return buildMessage('AttributeListMessage', [
    encI64(networkId),
    encText(staticItemName),
    encArray(data, (entry) => {
      if (!entry || typeof entry !== 'object') throw invalidError();
      return concatBytes([encText(entry.name), encWide(entry.value)]);
    }),
    encI32(revision),
  ]);
}

// 8. ClientPermissionsMessage.h/.cpp (5 bool fields + cmd = 6)
export function parseClientPermissionsMessage(packet) {
  const r = readHeader(packet, 'ClientPermissionsMessage', 6);
  const canLogin = readBool(r);
  const canCreateRegularCharacter = readBool(r);
  const canCreateJediCharacter = readBool(r);
  const canSkipTutorial = readBool(r);
  const isAdmin = readBool(r);
  finish(r);
  return {
    type: 'ClientPermissionsMessage',
    canLogin,
    canCreateRegularCharacter,
    canCreateJediCharacter,
    canSkipTutorial,
    isAdmin,
  };
}

export function encodeClientPermissionsMessage(input) {
  const {
    canLogin,
    canCreateRegularCharacter,
    canCreateJediCharacter,
    canSkipTutorial,
    isAdmin,
  } = requireObject(input);
  return buildMessage('ClientPermissionsMessage', [
    encBool(canLogin),
    encBool(canCreateRegularCharacter),
    encBool(canCreateJediCharacter),
    encBool(canSkipTutorial),
    encBool(isAdmin),
  ]);
}

// 9. CommandChannelMessages.h/.cpp: CmdStartScene (8 fields + cmd = 9)
export function parseCmdStartScene(packet) {
  const r = readHeader(packet, 'CmdStartScene', 9);
  const disableWorldSnapshot = readBool(r);
  const objectId = r.id();
  const sceneName = r.text();
  const startPosition = readVector(r);
  const startYaw = r.float();
  const templateName = r.text();
  const timeSeconds = r.id();
  const serverEpoch = r.int();
  finish(r);
  return {
    type: 'CmdStartScene',
    disableWorldSnapshot,
    objectId,
    sceneName,
    startPosition,
    startYaw,
    templateName,
    timeSeconds,
    serverEpoch,
  };
}

export function encodeCmdStartScene(input) {
  const {
    disableWorldSnapshot = false,
    objectId,
    sceneName,
    startPosition,
    startYaw,
    templateName,
    timeSeconds = '0',
    serverEpoch = 0,
  } = requireObject(input);
  return buildMessage('CmdStartScene', [
    encBool(disableWorldSnapshot),
    encI64(objectId),
    encText(sceneName),
    encVector(startPosition),
    encFloat(startYaw),
    encText(templateName),
    encI64(timeSeconds),
    encI32(serverEpoch),
  ]);
}

// 10. CommandChannelMessages.h/.cpp: CmdSceneReady (0 fields + cmd = 1)
export function parseCmdSceneReady(packet) {
  const r = readHeader(packet, 'CmdSceneReady', 1);
  finish(r);
  return { type: 'CmdSceneReady' };
}

export function encodeCmdSceneReady() {
  return buildMessage('CmdSceneReady', []);
}

// 11. SceneChannelMessages.h/.cpp: SceneEndBaselines (1 field + cmd = 2)
export function parseSceneEndBaselines(packet) {
  const r = readHeader(packet, 'SceneEndBaselines', 2);
  const networkId = r.id();
  finish(r);
  return { type: 'SceneEndBaselines', networkId };
}

export function encodeSceneEndBaselines(input) {
  const networkId = typeof input === 'object' && input !== null ? input.networkId : input;
  return buildMessage('SceneEndBaselines', [encI64(networkId)]);
}

// 12. SceneChannelMessages.h/.cpp: SceneCreateObjectByName (4 fields + cmd = 5)
export function parseSceneCreateObjectByName(packet) {
  const r = readHeader(packet, 'SceneCreateObjectByName', 5);
  const networkId = r.id();
  const transform = readTransform(r);
  const templateName = r.text();
  const hyperspace = readBool(r);
  finish(r);
  return {
    type: 'SceneCreateObjectByName',
    networkId,
    transform,
    templateName,
    hyperspace,
  };
}

export function encodeSceneCreateObjectByName(input) {
  const {
    networkId,
    transform,
    templateName,
    hyperspace = false,
  } = requireObject(input);
  return buildMessage('SceneCreateObjectByName', [
    encI64(networkId),
    encTransform(transform),
    encText(templateName),
    encBool(hyperspace),
  ]);
}

// 13. SceneChannelMessages.h/.cpp: SceneCreateObjectByCrc (4 fields + cmd = 5)
export function parseSceneCreateObjectByCrc(packet) {
  const r = readHeader(packet, 'SceneCreateObjectByCrc', 5);
  const networkId = r.id();
  const transform = readTransform(r);
  const templateCrc = r.u32();
  const hyperspace = readBool(r);
  finish(r);
  return {
    type: 'SceneCreateObjectByCrc',
    networkId,
    transform,
    templateCrc,
    hyperspace,
  };
}

export function encodeSceneCreateObjectByCrc(input) {
  const {
    networkId,
    transform,
    templateCrc,
    hyperspace = false,
  } = requireObject(input);
  return buildMessage('SceneCreateObjectByCrc', [
    encI64(networkId),
    encTransform(transform),
    encU32(templateCrc),
    encBool(hyperspace),
  ]);
}

// 14. SceneChannelMessages.h/.cpp: SceneDestroyObject (2 fields + cmd = 3)
export function parseSceneDestroyObject(packet) {
  const r = readHeader(packet, 'SceneDestroyObject', 3);
  const networkId = r.id();
  const hyperspace = readBool(r);
  finish(r);
  return {
    type: 'SceneDestroyObject',
    networkId,
    hyperspace,
  };
}

export function encodeSceneDestroyObject(input) {
  const { networkId, hyperspace = false } = requireObject(input);
  return buildMessage('SceneDestroyObject', [encI64(networkId), encBool(hyperspace)]);
}

// 15. UpdateContainmentMessage.h/.cpp (3 fields + cmd = 4)
export function parseUpdateContainmentMessage(packet) {
  const r = readHeader(packet, 'UpdateContainmentMessage', 4);
  const networkId = r.id();
  const containerId = r.id();
  const slotArrangement = r.int();
  finish(r);
  return {
    type: 'UpdateContainmentMessage',
    networkId,
    containerId,
    slotArrangement,
  };
}

export function encodeUpdateContainmentMessage(input) {
  const {
    networkId,
    containerId,
    slotArrangement = -1,
  } = requireObject(input);
  return buildMessage('UpdateContainmentMessage', [
    encI64(networkId),
    encI64(containerId),
    encI32(slotArrangement),
  ]);
}

// 16. LogoutMessage.h/.cpp (0 fields + cmd = 1)
export function parseLogoutMessage(packet) {
  const r = readHeader(packet, 'LogoutMessage', 1);
  finish(r);
  return { type: 'LogoutMessage' };
}

export function encodeLogoutMessage() {
  return buildMessage('LogoutMessage', []);
}

// 17. ErrorMessage.h/.cpp (3 fields + cmd = 4)
export function parseErrorMessage(packet) {
  const r = readHeader(packet, 'ErrorMessage', 4);
  const errorName = r.text();
  const description = r.text();
  const fatal = readBool(r);
  finish(r);
  return {
    type: 'ErrorMessage',
    errorName,
    description,
    fatal,
  };
}

export function encodeErrorMessage(input) {
  const { errorName, description = '', fatal = false } = requireObject(input);
  return buildMessage('ErrorMessage', [
    encText(errorName),
    encText(description),
    encBool(fatal),
  ]);
}

const parsersByOpcode = new Map([
  [opcodes.SuiCreatePageMessage, parseSuiCreatePageMessage],
  [opcodes.SuiUpdatePageMessage, parseSuiUpdatePageMessage],
  [opcodes.SuiForceClosePage, parseSuiForceClosePage],
  [opcodes.SuiEventNotification, parseSuiEventNotification],
  [opcodes['ObjectMenuSelectMessage::MESSAGE_TYPE'], parseObjectMenuSelectMessage],
  [opcodes.EnterStructurePlacementModeMessage, parseEnterStructurePlacementModeMessage],
  [opcodes.AttributeListMessage, parseAttributeListMessage],
  [opcodes.ClientPermissionsMessage, parseClientPermissionsMessage],
  [opcodes.CmdStartScene, parseCmdStartScene],
  [opcodes.CmdSceneReady, parseCmdSceneReady],
  [opcodes.SceneEndBaselines, parseSceneEndBaselines],
  [opcodes.SceneCreateObjectByName, parseSceneCreateObjectByName],
  [opcodes.SceneCreateObjectByCrc, parseSceneCreateObjectByCrc],
  [opcodes.SceneDestroyObject, parseSceneDestroyObject],
  [opcodes.UpdateContainmentMessage, parseUpdateContainmentMessage],
  [opcodes.LogoutMessage, parseLogoutMessage],
  [opcodes.ErrorMessage, parseErrorMessage],
]);

export function parseCoreWorldMessage(packet) {
  const r = asReader(packet);
  r.u16();
  const cmd = r.u32();
  const parser = parsersByOpcode.get(cmd);
  if (!parser) return undefined;
  return parser(r.packet);
}
