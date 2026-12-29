// Unified collision-free dispatcher & coverage index for all SWG parity modules.
// Aggregates:
//   - 20 wire GameNetworkMessage codec modules (250 unique opcodes, 22 resolved overlaps)
//   - 7 ObjControllerMessage CM_* codec waves (174 unique CM_* codes, 3 resolved overlaps)
//   - 3 BaselinesMessage / DeltasMessage schema modules (17 implemented object tags)
//   - 4 pure UI mediator state-model modules (30 SwgCui* state models)
//
// Zero hardcoded host paths, zero credentials, ESM-safe.
import { opcode, Reader, LoginError } from '../login.js';
import { asBytes } from './_bytes.js';

// --- Wire GameNetworkMessage modules (canonical precedence order) ---
import { HUD_MESSAGE_NAMES, parseHudMessage } from './hud-messages.js';
import { TRADE_MESSAGE_NAMES, parseTradeMessage } from './trade-messages.js';
import { COMBAT_MESSAGE_NAMES, parseCombatMessage } from './combat-messages.js';
import { CHARACTER_MESSAGE_NAMES, parseCharacterMessage } from './character-messages.js';
import { ECONOMY_MESSAGE_NAMES, parseEconomyMessage } from './economy-messages.js';
import { GALAXY_MESSAGE_NAMES, parseGalaxyMessage } from './galaxy-messages.js';
import { SPACE_MESSAGE_NAMES, parseSpaceMessage } from './space-messages.js';
import { ENVIRONMENT_MESSAGE_NAMES, parseEnvironmentMessage } from './environment-messages.js';
import { CORE_WORLD_MESSAGE_NAMES, parseCoreWorldMessage } from './core-world-messages.js';
import { TUTORIAL_HOLOCRON_MESSAGE_NAMES, parseTutorialHolocronMessage } from './tutorial-holocron-messages.js';
import { WIRE_LOGIN_SESSION_MESSAGE_NAMES, parseLoginSessionMessage } from './login-session-messages.js';
import { LOGIN_CENTRAL_MESSAGE_NAMES, parseLoginCentralMessage } from './login-central-messages.js';
import { CHAT_ROOM_MESSAGE_NAMES, parseChatRoomMessage } from './chat-room-messages.js';
import { CHAT_SOCIAL_MESSAGE_NAMES, parseChatSocialMessage } from './chat-social-messages.js';
import { MAIL_MISC_MESSAGE_NAMES, parseMailMiscMessage } from './mail-misc-messages.js';
import { GROUP_QUEST_MESSAGE_NAMES, parseGroupQuestMessage } from './group-quest-messages.js';
import { CLIENT_REQUEST_MESSAGE_NAMES, parseClientRequestMessage } from './client-request-messages.js';
import { CRAFTING_BUFF_MESSAGE_NAMES, parseCraftingBuffMessage } from './crafting-buff-messages.js';
import { CHAT_VOICE_MESSAGE_NAMES, parseChatVoiceMessage } from './chat-voice-messages.js';
import { CLIENT_MISC_MESSAGE_NAMES, parseClientMiscMessage } from './client-misc-messages.js';

// --- ObjControllerMessage CM_* codec waves (wave2 wins over controller-messages on 277/1089/1114) ---
import { CONTROLLER_WAVE2_CODES, parseControllerWave2Payload } from './controller-wave2.js';
import { CONTROLLER_WAVE3_CODES, parseControllerWave3Payload } from './controller-wave3.js';
import { CONTROLLER_WAVE4_CODES, parseControllerWave4Payload } from './controller-wave4.js';
import { CONTROLLER_WAVE5_CODES, parseControllerWave5Payload } from './controller-wave5.js';
import { CONTROLLER_WAVE6_CODES, parseControllerWave6Payload } from './controller-wave6.js';
import { CONTROLLER_WAVE7_CODES, parseControllerWave7Payload } from './controller-wave7.js';
import { SUPPORTED_CM_CODES, parseControllerPayload } from './controller-messages.js';

// --- Object Baselines / Deltas schema modules ---
import { OBJECT_TAGS, parseObjectMessage } from './object-baselines.js';
import { EXT_OBJECT_SCHEMAS, parseExtObjectMessage } from './object-baselines-ext.js';
import { SHIP_OBJECT_TAGS, parseShipObjectMessage } from './object-baselines-ship.js';

// BuffBuilderStartMessage / BuffBuilderChangeMessage are ObjControllerMessage payloads,
// not standalone GameNetworkMessages on the wire.
const NON_WIRE_SKIP = new Set([
  'BuffBuilderStartMessage',
  'BuffBuilderChangeMessage',
]);

const WIRE_MODULES = [
  { module: 'hud-messages', names: HUD_MESSAGE_NAMES, parse: parseHudMessage },
  { module: 'trade-messages', names: TRADE_MESSAGE_NAMES, parse: parseTradeMessage },
  { module: 'combat-messages', names: COMBAT_MESSAGE_NAMES, parse: parseCombatMessage },
  { module: 'character-messages', names: CHARACTER_MESSAGE_NAMES, parse: parseCharacterMessage },
  { module: 'economy-messages', names: ECONOMY_MESSAGE_NAMES, parse: parseEconomyMessage },
  { module: 'galaxy-messages', names: GALAXY_MESSAGE_NAMES, parse: parseGalaxyMessage },
  { module: 'space-messages', names: SPACE_MESSAGE_NAMES, parse: parseSpaceMessage },
  { module: 'environment-messages', names: ENVIRONMENT_MESSAGE_NAMES, parse: parseEnvironmentMessage },
  { module: 'core-world-messages', names: CORE_WORLD_MESSAGE_NAMES, parse: parseCoreWorldMessage },
  { module: 'tutorial-holocron-messages', names: TUTORIAL_HOLOCRON_MESSAGE_NAMES, parse: parseTutorialHolocronMessage },
  { module: 'login-session-messages', names: WIRE_LOGIN_SESSION_MESSAGE_NAMES, parse: parseLoginSessionMessage },
  { module: 'login-central-messages', names: LOGIN_CENTRAL_MESSAGE_NAMES, parse: parseLoginCentralMessage },
  { module: 'chat-room-messages', names: CHAT_ROOM_MESSAGE_NAMES, parse: parseChatRoomMessage },
  { module: 'chat-social-messages', names: CHAT_SOCIAL_MESSAGE_NAMES, parse: parseChatSocialMessage },
  { module: 'mail-misc-messages', names: MAIL_MISC_MESSAGE_NAMES, parse: parseMailMiscMessage },
  { module: 'group-quest-messages', names: GROUP_QUEST_MESSAGE_NAMES, parse: parseGroupQuestMessage },
  { module: 'client-request-messages', names: CLIENT_REQUEST_MESSAGE_NAMES, parse: parseClientRequestMessage },
  { module: 'crafting-buff-messages', names: CRAFTING_BUFF_MESSAGE_NAMES, parse: parseCraftingBuffMessage },
  { module: 'chat-voice-messages', names: CHAT_VOICE_MESSAGE_NAMES, parse: parseChatVoiceMessage },
  { module: 'client-misc-messages', names: CLIENT_MISC_MESSAGE_NAMES, parse: parseClientMiscMessage },
];

const WIRE_DISPATCH = new Map();
const wireNames = [];
const wireOverlaps = [];

for (const spec of WIRE_MODULES) {
  for (const name of spec.names) {
    if (NON_WIRE_SKIP.has(name)) continue;
    const cmd = opcode(name);
    const existing = WIRE_DISPATCH.get(cmd);
    if (existing) {
      wireOverlaps.push(Object.freeze({
        opcode: cmd,
        name,
        winner: existing.module,
        shadowed: spec.module,
      }));
    } else {
      WIRE_DISPATCH.set(cmd, Object.freeze({
        name,
        module: spec.module,
        parse: spec.parse,
      }));
      wireNames.push(name);
    }
  }
}

export const PARITY_WIRE_MESSAGE_NAMES = Object.freeze([...wireNames].sort());
export const PARITY_WIRE_OVERLAPS = Object.freeze(wireOverlaps);

const CM_MODULES = [
  { module: 'controller-wave2', codes: Object.values(CONTROLLER_WAVE2_CODES), parse: parseControllerWave2Payload },
  { module: 'controller-wave3', codes: Object.values(CONTROLLER_WAVE3_CODES), parse: parseControllerWave3Payload },
  { module: 'controller-wave4', codes: Object.values(CONTROLLER_WAVE4_CODES), parse: parseControllerWave4Payload },
  { module: 'controller-wave5', codes: Object.values(CONTROLLER_WAVE5_CODES), parse: parseControllerWave5Payload },
  { module: 'controller-wave6', codes: Object.values(CONTROLLER_WAVE6_CODES), parse: parseControllerWave6Payload },
  { module: 'controller-wave7', codes: Object.values(CONTROLLER_WAVE7_CODES), parse: parseControllerWave7Payload },
  { module: 'controller-messages', codes: SUPPORTED_CM_CODES, parse: parseControllerPayload },
];

const CM_DISPATCH = new Map();
const cmOverlaps = [];

for (const spec of CM_MODULES) {
  for (const code of spec.codes) {
    const existing = CM_DISPATCH.get(code);
    if (existing) {
      cmOverlaps.push(Object.freeze({
        code,
        winner: existing.module,
        shadowed: spec.module,
      }));
    } else {
      CM_DISPATCH.set(code, Object.freeze({
        module: spec.module,
        parse: spec.parse,
      }));
    }
  }
}

export const PARITY_CM_CODEC_CODES = Object.freeze([...CM_DISPATCH.keys()].sort((a, b) => a - b));
export const PARITY_CM_OVERLAPS = Object.freeze(
  [...new Set(cmOverlaps.map((entry) => entry.code))].sort((a, b) => a - b),
);

const BASE_OBJECT_TAGS = [
  OBJECT_TAGS.CREO,
  OBJECT_TAGS.TANO,
  OBJECT_TAGS.PLAY,
  OBJECT_TAGS.SCLT,
  OBJECT_TAGS.GRUP,
];
const EXT_TAG_LIST = Object.keys(EXT_OBJECT_SCHEMAS);
const SHIP_TAG_LIST = Object.values(SHIP_OBJECT_TAGS);

const OBJECT_DISPATCH_BY_TAG = new Map();
for (const tag of BASE_OBJECT_TAGS) OBJECT_DISPATCH_BY_TAG.set(tag, parseObjectMessage);
for (const tag of EXT_TAG_LIST) OBJECT_DISPATCH_BY_TAG.set(tag, parseExtObjectMessage);
for (const tag of SHIP_TAG_LIST) OBJECT_DISPATCH_BY_TAG.set(tag, parseShipObjectMessage);

export const PARITY_OBJECT_TAGS = Object.freeze([...OBJECT_DISPATCH_BY_TAG.keys()].sort());

export const UI_MEDIATOR_MODEL_NAMES = Object.freeze([
  // ui-mediators.js (6)
  'HudCooldownTracker',
  'BuffDisplayModel',
  'GroundRadarModel',
  'CombatTargetModel',
  'InventoryActionBuilder',
  'ToolbarSlotModel',
  // ui-mediators-wave2.js (8)
  'AuctionBazaarModel',
  'CraftingSessionModel',
  'SurveyToolModel',
  'QuestJournalModel',
  'MissionBrowserModel',
  'GuildRosterModel',
  'GroupPartyModel',
  'PlanetMapModel',
  // ui-mediators-space-custom.js (8)
  'ShipComponentModel',
  'SpaceRadarModel',
  'WeaponGroupModel',
  'HyperspaceMapModel',
  'ImageDesignerModel',
  'CyberneticsModel',
  'ExpertiseRoadmapModel',
  'BiographyCollectionsModel',
  // ui-mediators-tier6.js (8)
  'VendorHarvesterModel',
  'TicketTravelModel',
  'CommunitySocialModel',
  'GcwStatusModel',
  'ChatTabWindowModel',
  'PersistentMailModel',
  'DroidCommandModel',
  'LootLotteryModel',
]);

const OPCODE_BASELINES = opcode('BaselinesMessage');
const OPCODE_DELTAS = opcode('DeltasMessage');

function toBuffer(packet) {
  try {
    return asBytes(packet);
  } catch {
    throw new LoginError('protocol');
  }
}

// ---------------------------------------------------------------------------
// 1. Canonical collision-free GameNetworkMessage dispatcher
// ---------------------------------------------------------------------------
export function parseParityMessage(packet) {
  const buf = toBuffer(packet);
  if (buf.byteLength < 6) throw new LoginError('protocol');
  const r = new Reader(buf);
  r.u16();
  const cmd = r.u32();
  const entry = WIRE_DISPATCH.get(cmd);
  if (!entry) return undefined;
  const parsed = entry.parse(buf);
  return parsed === null ? undefined : parsed;
}

// ---------------------------------------------------------------------------
// 2. Canonical collision-free ObjControllerMessage CM_* payload dispatcher
// ---------------------------------------------------------------------------
export function parseParityControllerPayload(code, readerOrBuf) {
  if (!Number.isInteger(code)) return undefined;
  const entry = CM_DISPATCH.get(code);
  if (!entry) return undefined;
  const input = readerOrBuf instanceof Uint8Array ? toBuffer(readerOrBuf) : readerOrBuf;
  const parsed = entry.parse(code, input);
  return parsed === null ? undefined : parsed;
}

// ---------------------------------------------------------------------------
// 3. Unified BaselinesMessage / DeltasMessage schema dispatcher
// ---------------------------------------------------------------------------
export function parseParityObjectMessage(packet) {
  const buf = toBuffer(packet);
  if (buf.byteLength < 6) throw new LoginError('protocol');
  const r = new Reader(buf);
  const memberCount = r.u16();
  const cmd = r.u32();
  if (cmd !== OPCODE_BASELINES && cmd !== OPCODE_DELTAS) return undefined;
  if (memberCount !== 5 || buf.byteLength < 18) throw new LoginError('protocol');
  r.id(); // target NetworkId (8B)
  const wireTag = String.fromCharCode(
    buf[r.pos],
    buf[r.pos + 1],
    buf[r.pos + 2],
    buf[r.pos + 3],
  );
  const parser = OBJECT_DISPATCH_BY_TAG.get(wireTag);
  if (!parser) return undefined;
  const parsed = parser(buf);
  return parsed === null ? undefined : parsed;
}

export function getParityWireOwner(nameOrOpcode) {
  if (typeof nameOrOpcode !== 'number' && typeof nameOrOpcode !== 'string') return null;
  const cmd = typeof nameOrOpcode === 'number' ? nameOrOpcode : opcode(nameOrOpcode);
  return WIRE_DISPATCH.get(cmd)?.module ?? null;
}

export function getParityControllerOwner(code) {
  return CM_DISPATCH.get(code)?.module ?? null;
}

export function getParityCoverageSummary() {
  return Object.freeze({
    wireMessages: PARITY_WIRE_MESSAGE_NAMES.length,
    wireOverlapsResolved: PARITY_WIRE_OVERLAPS.length,
    controllerCodecs: PARITY_CM_CODEC_CODES.length,
    controllerOverlapsResolved: PARITY_CM_OVERLAPS.length,
    objectTags: PARITY_OBJECT_TAGS.length,
    uiMediatorModels: UI_MEDIATOR_MODEL_NAMES.length,
  });
}
