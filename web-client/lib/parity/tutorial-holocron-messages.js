// Byte-accurate wire decoders, encoders, and pure state model derived
// directly from native/source/ (little-endian GameNetworkMessage / Archive).
//
// Supported GameNetworkMessage types (12 verified in native/source/):
//   - NewbieTutorialEnableHudElement    (memberCount=4)
//   - NewbieTutorialHighlightUIElement  (memberCount=3; m_time before m_widgetPath)
//   - NewbieTutorialRequest             (memberCount=2)
//   - NewbieTutorialSetToolbarElement   (memberCount=4)
//   - OpenHolocronToPageMessage         (memberCount=2)
//   - CloseHolocronMessage              (memberCount=1)
//   - AINodeInfo::MESSAGE_TYPE          (memberCount=10)
//   - AIPathInfo::MESSAGE_TYPE          (memberCount=3)
//   - CreateClientPathMessage           (memberCount=2)
//   - DestroyClientPathMessage          (memberCount=1)
//   - DebugTransformMessage             (memberCount=3)
//   - GodClientSaveBuildoutArea         (memberCount=2; GenericValueTypeMessage)
//
// Requested names absent as GameNetworkMessage classes in native/source/:
//   - LaunchBrowserMessage: absent (only Os::launchBrowser exists in Win32 Os.cpp:1536).
//   - SaveTextOnClient: absent.
//   - IsFlattenedTheaterMessage: absent.
//   - AiDebugString: #ifdef _DEBUG helper class in sharedGame (AiDebugString.h:11,22),
//     not a GameNetworkMessage.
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
} from './_bytes.js';

export const TUTORIAL_HOLOCRON_MESSAGE_NAMES = Object.freeze([
  'NewbieTutorialEnableHudElement',
  'NewbieTutorialHighlightUIElement',
  'NewbieTutorialRequest',
  'NewbieTutorialSetToolbarElement',
  'OpenHolocronToPageMessage',
  'CloseHolocronMessage',
  'AINodeInfo::MESSAGE_TYPE',
  'AIPathInfo::MESSAGE_TYPE',
  'CreateClientPathMessage',
  'DestroyClientPathMessage',
  'DebugTransformMessage',
  'GodClientSaveBuildoutArea',
]);

// SwgCuiHudWindowManager.cpp:125-129
export const TUTORIAL_HUD_ELEMENTS = Object.freeze([
  'chatbox',
  'hambar',
  'toolbar',
  'buttonbar',
]);

// AIPathInfo_NodeInfo::eState (AIDebuggingMessages.h:318-327)
export const AI_PATH_NODE_STATE = Object.freeze({
  kReported: 1,
  kCanMove: 2,
  kTarget: 4,
  kPassed: 8,
  kFacingTarget: 16,
  kInCone: 32,
  kFinalTarget: 64,
});

const OPCODES = Object.freeze(
  Object.fromEntries(TUTORIAL_HOLOCRON_MESSAGE_NAMES.map((name) => [name, opcode(name)])),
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

function readVector(r) {
  return { x: r.float(), y: r.float(), z: r.float() };
}

function readQuaternion(r) {
  return { x: r.float(), y: r.float(), z: r.float(), w: r.float() };
}

function readTransform(r) {
  const orientation = readQuaternion(r);
  const position = readVector(r);
  return { orientation, position };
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

function assertFloat32(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
    throw new LoginError('invalid');
  }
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

function requireObject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new LoginError('invalid');
  }
  return input;
}

function isDenseArray(value) {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) return false;
  }
  return true;
}

function isFiniteVector(v) {
  return Boolean(v && typeof v === 'object' && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z));
}

function isFiniteQuaternion(q) {
  return Boolean(q && typeof q === 'object' && Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z) && Number.isFinite(q.w));
}

function toNullProtoMap(map, cloneValue) {
  const out = Object.create(null);
  for (const [k, v] of map.entries()) out[k] = cloneValue(v);
  return out;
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

const encU8 = (n) => encU8Byte(assertInt(n, 0, 255));
const encBool = (b) => encU8Byte(assertBool(b) ? 1 : 0);
const encU16 = (n) => encU16LE(assertInt(n, 0, 0xffff));
const encU32 = (n) => encU32LE(assertInt(n, 0, MAX_UINT32));
const encI32 = (n) => encI32LE(assertInt(n, MIN_INT32, MAX_INT32));
const encF32 = (n) => encF32LE(assertFloat32(n));
const encI64 = (v) => encI64LE(parseInt64Value(v));
const encText = (s) => {
  const bytes = writeUtf8(assertString(s));
  return bytes.length < 0xffff
    ? concatBytes([encU16(bytes.length), bytes])
    : concatBytes([encU16(0xffff), encU32(bytes.length), bytes]);
};
const encVector = (v) => {
  if (!v || typeof v !== 'object') throw new LoginError('invalid');
  return concatBytes([encF32(v.x), encF32(v.y), encF32(v.z)]);
};
const encQuaternion = (q) => {
  if (!q || typeof q !== 'object') throw new LoginError('invalid');
  return concatBytes([encF32(q.x), encF32(q.y), encF32(q.z), encF32(q.w)]);
};
const encTransform = (t) => {
  if (!t || typeof t !== 'object') throw new LoginError('invalid');
  return concatBytes([encQuaternion(t.orientation), encVector(t.position)]);
};
const encArray = (items, encodeItem) => {
  const arr = assertArray(items);
  return concatBytes([encU32(arr.length), ...Array.from(arr, encodeItem)]);
};

function encodeMessage(name, ...fields) {
  return concatBytes([encU16(fields.length + 1), encU32(OPCODES[name]), ...fields]);
}

// ---------------------------------------------------------------------------
// 1. NewbieTutorialEnableHudElement
//    sharedNetworkMessages/src/shared/clientGameServer/NewbieTutorialEnableHudElement.cpp
//    Wire order: m_name (string), m_enable (bool), m_blinkTime (float)
// ---------------------------------------------------------------------------
function readNewbieTutorialEnableHudElement(r, memberCount, length) {
  if (memberCount !== 4) throw new LoginError('protocol');
  const name = r.text();
  const enable = readBool(r);
  const blinkTime = r.float();
  assertEnd(r, length);
  return { type: 'NewbieTutorialEnableHudElement', name, enable, blinkTime };
}

export function parseNewbieTutorialEnableHudElement(packet) {
  const { r, memberCount, length } = readHeader(packet, 'NewbieTutorialEnableHudElement');
  return readNewbieTutorialEnableHudElement(r, memberCount, length);
}

export function encodeNewbieTutorialEnableHudElement(input) {
  const { name, enable, blinkTime } = requireObject(input);
  return encodeMessage(
    'NewbieTutorialEnableHudElement',
    encText(name),
    encBool(enable),
    encF32(blinkTime),
  );
}

// ---------------------------------------------------------------------------
// 2. NewbieTutorialHighlightUIElement
//    sharedNetworkMessages/src/shared/clientGameServer/NewbieTutorialHighlightUIElement.cpp
//    Wire order: m_time (float), m_widgetPath (string)
//    Note: ctor arg order is (widgetPath, time), reversed from wire order.
// ---------------------------------------------------------------------------
function readNewbieTutorialHighlightUIElement(r, memberCount, length) {
  if (memberCount !== 3) throw new LoginError('protocol');
  const time = r.float();
  const widgetPath = r.text();
  assertEnd(r, length);
  return { type: 'NewbieTutorialHighlightUIElement', time, widgetPath };
}

export function parseNewbieTutorialHighlightUIElement(packet) {
  const { r, memberCount, length } = readHeader(packet, 'NewbieTutorialHighlightUIElement');
  return readNewbieTutorialHighlightUIElement(r, memberCount, length);
}

export function encodeNewbieTutorialHighlightUIElement(input) {
  const { time, widgetPath } = requireObject(input);
  return encodeMessage('NewbieTutorialHighlightUIElement', encF32(time), encText(widgetPath));
}

// ---------------------------------------------------------------------------
// 3. NewbieTutorialRequest
//    sharedNetworkMessages/src/shared/clientGameServer/NewbieTutorialRequest.cpp
//    Wire order: m_request (string)
// ---------------------------------------------------------------------------
function readNewbieTutorialRequest(r, memberCount, length) {
  if (memberCount !== 2) throw new LoginError('protocol');
  const request = r.text();
  assertEnd(r, length);
  return { type: 'NewbieTutorialRequest', request };
}

export function parseNewbieTutorialRequest(packet) {
  const { r, memberCount, length } = readHeader(packet, 'NewbieTutorialRequest');
  return readNewbieTutorialRequest(r, memberCount, length);
}

export function encodeNewbieTutorialRequest(input) {
  const { request } = requireObject(input);
  return encodeMessage('NewbieTutorialRequest', encText(request));
}

// ---------------------------------------------------------------------------
// 4. NewbieTutorialSetToolbarElement
//    sharedNetworkMessages/src/shared/clientGameServer/NewbieTutorialSetToolbarElement.cpp
//    Wire order: m_slot (int32), m_commandName (string), m_object (int64)
// ---------------------------------------------------------------------------
function readNewbieTutorialSetToolbarElement(r, memberCount, length) {
  if (memberCount !== 4) throw new LoginError('protocol');
  const slot = r.int();
  const commandName = r.text();
  const object = r.id();
  assertEnd(r, length);
  return { type: 'NewbieTutorialSetToolbarElement', slot, commandName, object };
}

export function parseNewbieTutorialSetToolbarElement(packet) {
  const { r, memberCount, length } = readHeader(packet, 'NewbieTutorialSetToolbarElement');
  return readNewbieTutorialSetToolbarElement(r, memberCount, length);
}

export function encodeNewbieTutorialSetToolbarElement(input) {
  const { slot, commandName = '', object = '-1' } = requireObject(input);
  return encodeMessage(
    'NewbieTutorialSetToolbarElement',
    encI32(slot),
    encText(commandName),
    encI64(object),
  );
}

// ---------------------------------------------------------------------------
// 5. OpenHolocronToPageMessage
//    sharedNetworkMessages/src/shared/clientGameServer/OpenHolocronToPageMessage.cpp
//    Wire order: m_page (string)
// ---------------------------------------------------------------------------
function readOpenHolocronToPageMessage(r, memberCount, length) {
  if (memberCount !== 2) throw new LoginError('protocol');
  const page = r.text();
  assertEnd(r, length);
  return { type: 'OpenHolocronToPageMessage', page };
}

export function parseOpenHolocronToPageMessage(packet) {
  const { r, memberCount, length } = readHeader(packet, 'OpenHolocronToPageMessage');
  return readOpenHolocronToPageMessage(r, memberCount, length);
}

export function encodeOpenHolocronToPageMessage(input) {
  const { page } = requireObject(input);
  return encodeMessage('OpenHolocronToPageMessage', encText(page));
}

// ---------------------------------------------------------------------------
// 6. CloseHolocronMessage
//    sharedNetworkMessages/src/shared/clientGameServer/CloseHolocronMessage.cpp
//    memberCount=1, no fields
// ---------------------------------------------------------------------------
function readCloseHolocronMessage(r, memberCount, length) {
  if (memberCount !== 1) throw new LoginError('protocol');
  assertEnd(r, length);
  return { type: 'CloseHolocronMessage' };
}

export function parseCloseHolocronMessage(packet) {
  const { r, memberCount, length } = readHeader(packet, 'CloseHolocronMessage');
  return readCloseHolocronMessage(r, memberCount, length);
}

export function encodeCloseHolocronMessage() {
  return encodeMessage('CloseHolocronMessage');
}

// ---------------------------------------------------------------------------
// 7. AINodeInfo::MESSAGE_TYPE
//    sharedNetworkMessages/src/shared/clientGameServer/AIDebuggingMessages.cpp:18,110-157
//    Wire order: m_nodeId (int32), m_locationX/Y/Z (float x3), m_parent (int32),
//                m_children (vector<int32>), m_siblings (vector<int32>),
//                m_type (int32), m_level (int32)
// ---------------------------------------------------------------------------
function readAINodeInfo(r, memberCount, length) {
  if (memberCount !== 10) throw new LoginError('protocol');
  const nodeId = r.int();
  const location = readVector(r);
  const parent = r.int();
  const children = r.array(() => r.int());
  const siblings = r.array(() => r.int());
  const nodeType = r.int();
  const level = r.int();
  assertEnd(r, length);
  return {
    type: 'AINodeInfo::MESSAGE_TYPE',
    nodeId,
    location,
    parent,
    children,
    siblings,
    nodeType,
    level,
  };
}

export function parseAINodeInfo(packet) {
  const { r, memberCount, length } = readHeader(packet, 'AINodeInfo::MESSAGE_TYPE');
  return readAINodeInfo(r, memberCount, length);
}

export function encodeAINodeInfo(input) {
  const { nodeId, location, parent, children, siblings, nodeType, level } = requireObject(input);
  if (!location || typeof location !== 'object') throw new LoginError('invalid');
  return encodeMessage(
    'AINodeInfo::MESSAGE_TYPE',
    encI32(nodeId),
    encF32(location.x),
    encF32(location.y),
    encF32(location.z),
    encI32(parent),
    encArray(children, encI32),
    encArray(siblings, encI32),
    encI32(nodeType),
    encI32(level),
  );
}

// ---------------------------------------------------------------------------
// 8. AIPathInfo::MESSAGE_TYPE
//    sharedNetworkMessages/src/shared/clientGameServer/AIDebuggingMessages.cpp:19,195-214,241-254
//    Wire order: m_objectId (NetworkId), m_nodes (vector<{ int32 node, uint8 state }>)
// ---------------------------------------------------------------------------
function readAIPathInfo(r, memberCount, length) {
  if (memberCount !== 3) throw new LoginError('protocol');
  const objectId = r.id();
  const nodes = r.array(() => ({ node: r.int(), state: r.byte() }));
  assertEnd(r, length);
  return { type: 'AIPathInfo::MESSAGE_TYPE', objectId, nodes };
}

export function parseAIPathInfo(packet) {
  const { r, memberCount, length } = readHeader(packet, 'AIPathInfo::MESSAGE_TYPE');
  return readAIPathInfo(r, memberCount, length);
}

export function encodeAIPathInfo(input) {
  const { objectId, nodes } = requireObject(input);
  return encodeMessage(
    'AIPathInfo::MESSAGE_TYPE',
    encI64(objectId),
    encArray(nodes, (entry) => {
      if (!entry || typeof entry !== 'object') throw new LoginError('invalid');
      return concatBytes([encI32(entry.node), encU8(entry.state)]);
    }),
  );
}

// ---------------------------------------------------------------------------
// 9. CreateClientPathMessage
//    sharedNetworkMessages/src/shared/clientGameServer/CreateClientPathMessage.cpp
//    Wire order: m_pointList (vector<Vector>)
// ---------------------------------------------------------------------------
function readCreateClientPathMessage(r, memberCount, length) {
  if (memberCount !== 2) throw new LoginError('protocol');
  const pointList = r.array(() => readVector(r));
  assertEnd(r, length);
  return { type: 'CreateClientPathMessage', pointList };
}

export function parseCreateClientPathMessage(packet) {
  const { r, memberCount, length } = readHeader(packet, 'CreateClientPathMessage');
  return readCreateClientPathMessage(r, memberCount, length);
}

export function encodeCreateClientPathMessage(input) {
  const { pointList } = requireObject(input);
  return encodeMessage('CreateClientPathMessage', encArray(pointList, encVector));
}

// ---------------------------------------------------------------------------
// 10. DestroyClientPathMessage
//     sharedNetworkMessages/src/shared/clientGameServer/DestroyClientPathMessage.cpp
//     memberCount=1, no fields
// ---------------------------------------------------------------------------
function readDestroyClientPathMessage(r, memberCount, length) {
  if (memberCount !== 1) throw new LoginError('protocol');
  assertEnd(r, length);
  return { type: 'DestroyClientPathMessage' };
}

export function parseDestroyClientPathMessage(packet) {
  const { r, memberCount, length } = readHeader(packet, 'DestroyClientPathMessage');
  return readDestroyClientPathMessage(r, memberCount, length);
}

export function encodeDestroyClientPathMessage() {
  return encodeMessage('DestroyClientPathMessage');
}

// ---------------------------------------------------------------------------
// 11. DebugTransformMessage
//     sharedNetworkMessages/src/shared/clientGameServer/AIDebuggingMessages.cpp:258-277
//     TransformArchive.h:44-55, QuaternionArchive.h:39-57, VectorArchive.h:38-43
//     Wire order: m_transform (Quaternion xyzw, Vector xyz), m_cellId (NetworkId)
// ---------------------------------------------------------------------------
function readDebugTransformMessage(r, memberCount, length) {
  if (memberCount !== 3) throw new LoginError('protocol');
  const transform = readTransform(r);
  const cellId = r.id();
  assertEnd(r, length);
  return { type: 'DebugTransformMessage', transform, cellId };
}

export function parseDebugTransformMessage(packet) {
  const { r, memberCount, length } = readHeader(packet, 'DebugTransformMessage');
  return readDebugTransformMessage(r, memberCount, length);
}

export function encodeDebugTransformMessage(input) {
  const { transform, cellId } = requireObject(input);
  return encodeMessage('DebugTransformMessage', encTransform(transform), encI64(cellId));
}

// ---------------------------------------------------------------------------
// 12. GodClientSaveBuildoutArea
//     SwgGodClient/src/GodClientData.cpp:244,427-444 (GenericValueTypeMessage)
//     SharedBuildoutAreaManager.cpp:474-528 (Server/ClientBuildoutAreaRow)
//     memberCount=2: pair<pair<string scene, string area>,
//                         pair<vector<ServerBuildoutAreaRow>, vector<ClientBuildoutAreaRow>>>
// ---------------------------------------------------------------------------
function readServerBuildoutRow(r) {
  return {
    id: r.int(),
    container: r.int(),
    serverTemplateCrc: r.u32(),
    cellIndex: r.int(),
    position: readVector(r),
    orientation: readQuaternion(r),
    scripts: r.text(),
    objvars: r.text(),
  };
}

function readClientBuildoutRow(r) {
  return {
    id: r.int(),
    container: r.int(),
    type: r.u32(),
    sharedTemplateCrc: r.u32(),
    cellIndex: r.int(),
    position: readVector(r),
    orientation: readQuaternion(r),
    radius: r.float(),
    portalLayoutCrc: r.u32(),
  };
}

function encServerBuildoutRow(row) {
  if (!row || typeof row !== 'object') throw new LoginError('invalid');
  return concatBytes([
    encI32(row.id),
    encI32(row.container),
    encU32(row.serverTemplateCrc),
    encI32(row.cellIndex),
    encVector(row.position),
    encQuaternion(row.orientation),
    encText(row.scripts),
    encText(row.objvars),
  ]);
}

function encClientBuildoutRow(row) {
  if (!row || typeof row !== 'object') throw new LoginError('invalid');
  return concatBytes([
    encI32(row.id),
    encI32(row.container),
    encU32(row.type),
    encU32(row.sharedTemplateCrc),
    encI32(row.cellIndex),
    encVector(row.position),
    encQuaternion(row.orientation),
    encF32(row.radius),
    encU32(row.portalLayoutCrc),
  ]);
}

function readGodClientSaveBuildoutArea(r, memberCount, length) {
  if (memberCount !== 2) throw new LoginError('protocol');
  const scene = r.text();
  const area = r.text();
  const serverRows = r.array(() => readServerBuildoutRow(r));
  const clientRows = r.array(() => readClientBuildoutRow(r));
  assertEnd(r, length);
  return { type: 'GodClientSaveBuildoutArea', scene, area, serverRows, clientRows };
}

export function parseGodClientSaveBuildoutArea(packet) {
  const { r, memberCount, length } = readHeader(packet, 'GodClientSaveBuildoutArea');
  return readGodClientSaveBuildoutArea(r, memberCount, length);
}

export function encodeGodClientSaveBuildoutArea(input) {
  const { scene, area, serverRows, clientRows } = requireObject(input);
  return encodeMessage(
    'GodClientSaveBuildoutArea',
    concatBytes([
      encText(scene),
      encText(area),
      encArray(serverRows, encServerBuildoutRow),
      encArray(clientRows, encClientBuildoutRow),
    ]),
  );
}

// ---------------------------------------------------------------------------
// GameNetworkMessage dispatcher
// ---------------------------------------------------------------------------
const DISPATCH = new Map([
  [OPCODES.NewbieTutorialEnableHudElement, readNewbieTutorialEnableHudElement],
  [OPCODES.NewbieTutorialHighlightUIElement, readNewbieTutorialHighlightUIElement],
  [OPCODES.NewbieTutorialRequest, readNewbieTutorialRequest],
  [OPCODES.NewbieTutorialSetToolbarElement, readNewbieTutorialSetToolbarElement],
  [OPCODES.OpenHolocronToPageMessage, readOpenHolocronToPageMessage],
  [OPCODES.CloseHolocronMessage, readCloseHolocronMessage],
  [OPCODES['AINodeInfo::MESSAGE_TYPE'], readAINodeInfo],
  [OPCODES['AIPathInfo::MESSAGE_TYPE'], readAIPathInfo],
  [OPCODES.CreateClientPathMessage, readCreateClientPathMessage],
  [OPCODES.DestroyClientPathMessage, readDestroyClientPathMessage],
  [OPCODES.DebugTransformMessage, readDebugTransformMessage],
  [OPCODES.GodClientSaveBuildoutArea, readGodClientSaveBuildoutArea],
]);

export function parseTutorialHolocronMessage(packet) {
  const buf = toBytes(packet);
  if (buf.length < 6) throw new LoginError('protocol');
  const r = new Reader(buf);
  const memberCount = r.u16();
  const cmd = r.u32();
  const reader = DISPATCH.get(cmd);
  if (!reader) return undefined;
  return reader(r, memberCount, buf.length);
}

// ---------------------------------------------------------------------------
// Pure state model for tutorial HUD state, highlight queue, client path, and
// holocron panel state.
// ---------------------------------------------------------------------------
export class TutorialHolocronModel {
  #hudElements = new Map();
  #highlights = [];
  #toolbarSlots = new Map();
  #lastRequest = null;
  #holocron = { open: false, page: null };
  #clientPath = [];
  #aiNodes = new Map();
  #aiPaths = new Map();
  #debugTransform = null;
  #lastBuildoutSave = null;
  #maxHighlights;
  #maxHudElements;
  #maxToolbarSlots;
  #maxAiNodes;
  #maxAiPaths;

  constructor(options) {
    const {
      maxHighlights = 256,
      maxHudElements = 256,
      maxToolbarSlots = 256,
      maxAiNodes = 2048,
      maxAiPaths = 512,
    } = options && typeof options === 'object' ? options : {};
    this.#maxHighlights = Number.isInteger(maxHighlights) && maxHighlights > 0 ? maxHighlights : 256;
    this.#maxHudElements = Number.isInteger(maxHudElements) && maxHudElements > 0 ? maxHudElements : 256;
    this.#maxToolbarSlots = Number.isInteger(maxToolbarSlots) && maxToolbarSlots > 0 ? maxToolbarSlots : 256;
    this.#maxAiNodes = Number.isInteger(maxAiNodes) && maxAiNodes > 0 ? maxAiNodes : 2048;
    this.#maxAiPaths = Number.isInteger(maxAiPaths) && maxAiPaths > 0 ? maxAiPaths : 512;
  }

  #setBounded(map, key, value, maxSize) {
    map.delete(key);
    map.set(key, value);
    while (map.size > maxSize) {
      map.delete(map.keys().next().value);
    }
  }

  apply(message) {
    if (!message || typeof message !== 'object') return false;
    switch (message.type) {
      case 'NewbieTutorialEnableHudElement': {
        if (typeof message.name !== 'string' || !Number.isFinite(message.blinkTime)) return false;
        const targets = message.name === 'all' ? TUTORIAL_HUD_ELEMENTS : [message.name];
        for (const name of targets) {
          this.#setBounded(this.#hudElements, name, {
            enabled: Boolean(message.enable),
            blinkTime: message.blinkTime,
          }, this.#maxHudElements);
        }
        return true;
      }
      case 'NewbieTutorialHighlightUIElement': {
        if (typeof message.widgetPath !== 'string' || !Number.isFinite(message.time)) return false;
        this.#highlights.push({
          widgetPath: message.widgetPath,
          time: message.time,
          remaining: message.time,
        });
        if (this.#highlights.length > this.#maxHighlights) {
          this.#highlights.splice(0, this.#highlights.length - this.#maxHighlights);
        }
        return true;
      }
      case 'NewbieTutorialRequest': {
        if (typeof message.request !== 'string') return false;
        this.#lastRequest = message.request;
        return true;
      }
      case 'NewbieTutorialSetToolbarElement': {
        if (!Number.isInteger(message.slot) || typeof message.commandName !== 'string') return false;
        this.#setBounded(this.#toolbarSlots, message.slot, {
          commandName: message.commandName,
          object: message.object,
        }, this.#maxToolbarSlots);
        return true;
      }
      case 'OpenHolocronToPageMessage': {
        if (typeof message.page !== 'string') return false;
        this.#holocron = { open: true, page: message.page };
        return true;
      }
      case 'CloseHolocronMessage': {
        this.#holocron = { open: false, page: null };
        return true;
      }
      case 'CreateClientPathMessage': {
        if (!isDenseArray(message.pointList) || !message.pointList.every(isFiniteVector)) return false;
        this.#clientPath = message.pointList.map((p) => ({ x: p.x, y: p.y, z: p.z }));
        return true;
      }
      case 'DestroyClientPathMessage': {
        this.#clientPath = [];
        return true;
      }
      case 'AINodeInfo::MESSAGE_TYPE': {
        if (
          !isFiniteVector(message.location) ||
          !isDenseArray(message.children) ||
          !isDenseArray(message.siblings)
        ) {
          return false;
        }
        this.#setBounded(this.#aiNodes, message.nodeId, {
          nodeId: message.nodeId,
          location: { ...message.location },
          parent: message.parent,
          children: [...message.children],
          siblings: [...message.siblings],
          nodeType: message.nodeType,
          level: message.level,
        }, this.#maxAiNodes);
        return true;
      }
      case 'AIPathInfo::MESSAGE_TYPE': {
        if (!isDenseArray(message.nodes) || !message.nodes.every((n) => n && typeof n === 'object')) {
          return false;
        }
        this.#setBounded(
          this.#aiPaths,
          message.objectId,
          message.nodes.map((n) => ({ ...n })),
          this.#maxAiPaths,
        );
        return true;
      }
      case 'DebugTransformMessage': {
        if (
          !message.transform ||
          typeof message.transform !== 'object' ||
          !isFiniteQuaternion(message.transform.orientation) ||
          !isFiniteVector(message.transform.position)
        ) {
          return false;
        }
        this.#debugTransform = {
          cellId: message.cellId,
          transform: {
            orientation: { ...message.transform.orientation },
            position: { ...message.transform.position },
          },
        };
        return true;
      }
      case 'GodClientSaveBuildoutArea': {
        if (
          !isDenseArray(message.serverRows) ||
          !isDenseArray(message.clientRows) ||
          !message.serverRows.every((r) => r && typeof r === 'object' && isFiniteVector(r.position) && isFiniteQuaternion(r.orientation)) ||
          !message.clientRows.every((r) => r && typeof r === 'object' && isFiniteVector(r.position) && isFiniteQuaternion(r.orientation) && Number.isFinite(r.radius))
        ) {
          return false;
        }
        this.#lastBuildoutSave = {
          scene: message.scene,
          area: message.area,
          serverRows: message.serverRows.map((r) => ({
            ...r,
            position: { ...r.position },
            orientation: { ...r.orientation },
          })),
          clientRows: message.clientRows.map((r) => ({
            ...r,
            position: { ...r.position },
            orientation: { ...r.orientation },
          })),
        };
        return true;
      }
      default:
        return false;
    }
  }

  tick(deltaSeconds) {
    if (typeof deltaSeconds !== 'number' || !Number.isFinite(deltaSeconds) || deltaSeconds < 0) {
      throw new LoginError('invalid');
    }
    this.#highlights = this.#highlights.filter((entry) => {
      if (entry.time <= 0) return true;
      entry.remaining -= deltaSeconds;
      return entry.remaining > 0;
    });
  }

  clearHighlights() {
    this.#highlights = [];
  }

  snapshot() {
    return {
      hudElements: toNullProtoMap(this.#hudElements, (v) => ({ ...v })),
      highlights: this.#highlights.map((h) => ({ ...h })),
      toolbarSlots: toNullProtoMap(this.#toolbarSlots, (v) => ({ ...v })),
      lastRequest: this.#lastRequest,
      holocron: { ...this.#holocron },
      clientPath: this.#clientPath.map((p) => ({ ...p })),
      aiNodes: toNullProtoMap(this.#aiNodes, (v) => ({
        ...v,
        location: { ...v.location },
        children: [...v.children],
        siblings: [...v.siblings],
      })),
      aiPaths: toNullProtoMap(this.#aiPaths, (v) => v.map((n) => ({ ...n }))),
      debugTransform: this.#debugTransform
        ? {
            cellId: this.#debugTransform.cellId,
            transform: {
              orientation: { ...this.#debugTransform.transform.orientation },
              position: { ...this.#debugTransform.transform.position },
            },
          }
        : null,
      lastBuildoutSave: this.#lastBuildoutSave
        ? {
            scene: this.#lastBuildoutSave.scene,
            area: this.#lastBuildoutSave.area,
            serverRows: this.#lastBuildoutSave.serverRows.map((r) => ({
              ...r,
              position: { ...r.position },
              orientation: { ...r.orientation },
            })),
            clientRows: this.#lastBuildoutSave.clientRows.map((r) => ({
              ...r,
              position: { ...r.position },
              orientation: { ...r.orientation },
            })),
          }
        : null,
    };
  }
}
