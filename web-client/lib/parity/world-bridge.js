// Zero-DOM wire-to-state bridge integrating lib/parity/index.js decoders with
// the hardened lib/parity/* subsystem stores.
//
// Zero external dependencies, zero DOM/window globals, ESM-safe.
// Handles plain Uint8Array (including subarrays with non-zero byteOffset) and
// Node Buffer inputs safely. Never throws from ingestRaw / ingestDecoded /
// ingestBatch on malformed, truncated, oversized, or unknown packets.
import { opcode, Reader } from '../login.js';
import { asBytes as normalizeBytes } from './_bytes.js';
import {
  parseParityMessage,
  parseParityObjectMessage,
  parseParityControllerPayload,
} from './index.js';
import { ParityEntityStore } from './world-entity-store.js';
import { CHARACTER_MESSAGE_NAMES, CharacterStateStore } from './character-messages.js';
import { TradeSession } from './trade-messages.js';
import { COMBAT_MESSAGE_NAMES, CombatEffectTracker } from './combat-messages.js';
import { ECONOMY_MESSAGE_NAMES, BazaarSurveyModel } from './economy-messages.js';
import { GALAXY_MESSAGE_NAMES, GalaxyMapTravelModel } from './galaxy-messages.js';
import { SPACE_MESSAGE_NAMES, SpaceFlightTracker } from './space-messages.js';
import { SuiPageRegistry } from './sui-page-model.js';
import { CHAT_ROOM_MESSAGE_NAMES, ChatRoomStateModel } from './chat-room-messages.js';
import { ChatVoiceStateModel } from './chat-voice-messages.js';
import { SupportTicketModel } from './group-quest-messages.js';
import {
  TUTORIAL_HOLOCRON_MESSAGE_NAMES,
  TutorialHolocronModel,
} from './tutorial-holocron-messages.js';
import { CommandQueueModel, CombatSpamLog } from './gameplay-workflows.js';
import { EnvironmentClock } from './world-tier0.js';
import { ENVIRONMENT_MESSAGE_NAMES } from './environment-messages.js';
import { decodePvpFlags, getPostureName } from './combat-state-rules.js';
import { CM_CODES, CM_NAMES, OBJ_CONTROLLER_MESSAGE_OPCODE } from './controller-messages.js';

const DEFAULT_MAX_PACKET_BYTES = 1_048_576; // 1 MiB safety cap per raw wire packet
const MAX_TRACKED_OPCODES = 1024;
const MAX_BASELINE_SLOTS_PER_ENTITY = 128;
const OBJ_CONTROLLER_HEADER_BYTES = 26; // u16(members) + u32(cmd) + u32(flags) + i32(code) + i64(target) + f32(value)

const OPCODE_BASELINES = opcode('BaselinesMessage');
const OPCODE_DELTAS = opcode('DeltasMessage');
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const ENTITY_WIRE_MESSAGES = new Set([
  'CmdStartScene',
  'SceneCreateObjectByName',
  'SceneCreateObjectByCrc',
  'SceneDestroyObject',
  'SceneEndBaselines',
  'UpdateContainmentMessage',
  'AttributeListMessage',
  'UpdatePostureMessage',
  'UpdatePvpStatusMessage',
]);

const CHARACTER_SET = new Set(CHARACTER_MESSAGE_NAMES);
const COMBAT_EFFECT_SET = new Set(COMBAT_MESSAGE_NAMES);
const ECONOMY_SET = new Set(ECONOMY_MESSAGE_NAMES);
const GALAXY_SET = new Set(GALAXY_MESSAGE_NAMES);
const SPACE_SET = new Set(SPACE_MESSAGE_NAMES);
const CHAT_ROOM_SET = new Set(CHAT_ROOM_MESSAGE_NAMES);
const TUTORIAL_SET = new Set(TUTORIAL_HOLOCRON_MESSAGE_NAMES);
const ENVIRONMENT_SET = new Set(ENVIRONMENT_MESSAGE_NAMES);

const TRADE_SERVER_MESSAGES = new Set([
  'BeginTradeMessage',
  'AddItemMessage',
  'AddItemFailedMessage',
  'RemoveItemMessage',
  'GiveMoneyMessage',
  'AcceptTransactionMessage',
  'UnAcceptTransactionMessage',
  'BeginVerificationMessage',
  'VerifyTradeMessage',
  'DenyTradeMessage',
  'TradeCompleteMessage',
  'AbortTradeMessage',
]);

const SUI_MESSAGES = new Set([
  'SuiCreatePageMessage',
  'SuiUpdatePageMessage',
  'SuiForceClosePage',
]);

const CHAT_VOICE_MESSAGES = new Set([
  'VCBroadcastMessage',
  'VoiceChatChannelInfo',
  'VoiceChatInvite',
  'VoiceChatKick',
  'VoiceChatOnGetAccount',
  'VoiceChatOnGetChannel',
  'VoiceChatStatus',
  'ChatRoomList',
  'ChatQueryRoomResults',
  'ChatOnCreateRoom',
  'ChatOnDestroyRoom',
  'ChatOnEnteredRoom',
  'ChatOnLeaveRoom',
  'ChatFriendsListUpdate',
  'ChatOnGetFriendsList',
  'ChatOnGetIgnoreList',
  'ChatOnChangeFriendStatus',
  'ChatOnChangeIgnoreStatus',
]);

const SUPPORT_TICKET_MESSAGES = new Set([
  'RequestCategoriesResponseMessage',
  'CreateTicketResponseMessage',
  'CancelTicketResponseMessage',
  'AppendCommentResponseMessage',
  'GetTicketsResponseMessage',
  'GetCommentsResponseMessage',
  'NewTicketActivityResponseMessage',
  'SearchKnowledgeBaseResponseMessage',
  'GetArticleResponseMessage',
]);

// Canonical list of wired store property names on ParityWorldSession.
export const BRIDGE_STORE_NAMES = Object.freeze([
  'entities',
  'character',
  'trade',
  'combatEffects',
  'economy',
  'galaxy',
  'space',
  'sui',
  'chatRooms',
  'chatVoice',
  'supportTickets',
  'tutorial',
  'commandQueue',
  'combatSpam',
  'environment',
]);

export const DEFAULT_BRIDGE_STATS = Object.freeze({
  received: 0,
  decoded: 0,
  handled: 0,
  unhandled: 0,
  errors: 0,
});

const ALL_SUPPORTED_NAMES = [
  ...ENTITY_WIRE_MESSAGES,
  ...CHARACTER_SET,
  ...TRADE_SERVER_MESSAGES,
  ...COMBAT_EFFECT_SET,
  ...ECONOMY_SET,
  ...GALAXY_SET,
  ...SPACE_SET,
  ...SUI_MESSAGES,
  ...CHAT_ROOM_SET,
  ...CHAT_VOICE_MESSAGES,
  ...SUPPORT_TICKET_MESSAGES,
  ...TUTORIAL_SET,
  ...ENVIRONMENT_SET,
  'BaselinesMessage',
  'DeltasMessage',
  'ObjControllerMessage',
];

export const BRIDGE_SUPPORTED_MESSAGE_NAMES = Object.freeze(
  [...new Set(ALL_SUPPORTED_NAMES)].sort(),
);

export const BRIDGE_SUPPORTED_OPCODES = Object.freeze(
  [...new Set(BRIDGE_SUPPORTED_MESSAGE_NAMES.map((name) => opcode(name)))].sort((a, b) => a - b),
);

function asOptions(options) {
  return options && typeof options === 'object' && !Array.isArray(options) ? options : {};
}

function asBytes(input) {
  if (!(input instanceof Uint8Array)) return null;
  return normalizeBytes(input);
}

function sanitizeFiniteNumber(value, fallback = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return value === 0 ? 0 : value;
}

function coerceEnvSeconds(value) {
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && /^-?\d{1,20}$/.test(value)) return Number(BigInt(value));
  if (value === 0) return 0;
  return value;
}

function sanitizeObjectKeys(value, depth = 0, seen = new Set(), stringifyBigInt = false) {
  if (depth > 16) return null;
  if (typeof value === 'bigint') return stringifyBigInt ? value.toString() : value;
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return null;
  if (value instanceof Uint8Array) return Uint8Array.from(value);
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => sanitizeObjectKeys(item, depth + 1, seen, stringifyBigInt));
    }
    if (value instanceof Map) {
      const out = {};
      for (const [k, v] of value.entries()) {
        const key = String(k);
        if (FORBIDDEN_KEYS.has(key)) continue;
        Object.defineProperty(out, key, {
          value: sanitizeObjectKeys(v, depth + 1, seen, stringifyBigInt),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return out;
    }
    if (value instanceof Set) {
      return [...value].map((item) => sanitizeObjectKeys(item, depth + 1, seen, stringifyBigInt));
    }
    const out = {};
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      Object.defineProperty(out, key, {
        value: sanitizeObjectKeys(value[key], depth + 1, seen, stringifyBigInt),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function unwrapControllerPayload(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  if (Object.hasOwn(parsed, 'decoded') && Object.hasOwn(parsed, 'payload')) {
    return parsed.decoded ? parsed.payload : null;
  }
  return parsed;
}

function hasOwnNonPrototype(obj, key) {
  return !FORBIDDEN_KEYS.has(key) && Object.hasOwn(obj, key);
}

/**
 * Normalize ChatOnCreateRoom / ChatOnDestroyRoom / ChatOnChangeFriendStatus /
 * ChatOnChangeIgnoreStatus from the canonical winning decoders (which return
 * resultCode without `ok`) into the shape expected by ChatVoiceStateModel.
 */
function normalizeForChatVoice(msg) {
  if (
    msg.type === 'ChatOnCreateRoom' ||
    msg.type === 'ChatOnDestroyRoom' ||
    msg.type === 'ChatOnChangeFriendStatus' ||
    msg.type === 'ChatOnChangeIgnoreStatus'
  ) {
    if (typeof msg.ok === 'boolean') return msg;
    return { ...msg, ok: msg.resultCode === 0 };
  }
  return msg;
}

/**
 * Pure, zero-DOM session bridge coordinating lib/parity/index.js decoders and
 * 15 hardened lib/parity/* subsystem stores.
 */
export class ParityWorldSession {
  #options;
  #maxPacketBytes;
  #byOpcode = new Map();
  #stats = { ...DEFAULT_BRIDGE_STATS };
  #nowSec = 0;
  #nowMs = 0;

  constructor(options = {}) {
    const opts = asOptions(sanitizeObjectKeys(asOptions(options)));
    this.#options = opts;
    this.#maxPacketBytes =
      typeof opts.maxPacketBytes === 'number' &&
      Number.isInteger(opts.maxPacketBytes) &&
      opts.maxPacketBytes >= 6 &&
      opts.maxPacketBytes <= 16_777_216
        ? opts.maxPacketBytes
        : DEFAULT_MAX_PACKET_BYTES;

    this.entities = new ParityEntityStore(asOptions(opts.entities));
    this.character = new CharacterStateStore();
    this.trade = new TradeSession(asOptions(opts.trade));
    this.combatEffects = new CombatEffectTracker(asOptions(opts.combatEffects));
    this.economy = new BazaarSurveyModel(asOptions(opts.economy));
    this.galaxy = new GalaxyMapTravelModel(asOptions(opts.galaxy));
    this.space = new SpaceFlightTracker(asOptions(opts.space));
    this.sui = new SuiPageRegistry(asOptions(opts.sui));
    this.chatRooms = new ChatRoomStateModel(asOptions(opts.chatRooms));
    this.chatVoice = new ChatVoiceStateModel(asOptions(opts.chatVoice));
    this.supportTickets = new SupportTicketModel(asOptions(opts.supportTickets));
    this.tutorial = new TutorialHolocronModel(asOptions(opts.tutorial));
    this.commandQueue = new CommandQueueModel(asOptions(opts.commandQueue));
    this.combatSpam = new CombatSpamLog(asOptions(opts.combatSpam));
    this.environment = new EnvironmentClock(asOptions(opts.environment));
  }

  #bumpOpcode(cmd) {
    if (typeof cmd !== 'number' || !Number.isInteger(cmd)) return;
    const key = cmd >>> 0;
    if (!this.#byOpcode.has(key) && this.#byOpcode.size >= MAX_TRACKED_OPCODES) return;
    this.#byOpcode.set(key, (this.#byOpcode.get(key) ?? 0) + 1);
  }

  #resolveTime(options) {
    const opts = asOptions(options);
    const nowSec = sanitizeFiniteNumber(opts.nowSec, this.#nowSec);
    const derivedMs = Number.isFinite(opts.nowSec) ? nowSec * 1000 : this.#nowMs;
    const fallbackMs = Number.isFinite(derivedMs) ? derivedMs : this.#nowMs;
    const nowMs = sanitizeFiniteNumber(opts.nowMs, fallbackMs);
    this.#nowSec = nowSec;
    this.#nowMs = nowMs;
    return { nowSec, nowMs };
  }

  #parseObjControllerEnvelope(bytes) {
    if (bytes.byteLength < OBJ_CONTROLLER_HEADER_BYTES) {
      throw new RangeError('Truncated ObjControllerMessage header');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const members = view.getUint16(0, true);
    if (members !== 5) {
      throw new RangeError('Invalid ObjControllerMessage memberCount');
    }
    const r = new Reader(bytes);
    r.u16(); // members
    r.u32(); // opcode
    const flags = r.u32();
    const code = r.int();
    const target = r.id();
    const value = r.float();
    const rawParsed = parseParityControllerPayload(code, r);
    const payload = unwrapControllerPayload(rawParsed);
    return {
      type: 'ObjControllerMessage',
      flags,
      code,
      name: Object.hasOwn(CM_NAMES, code) ? CM_NAMES[code] : null,
      target,
      value,
      decoded: payload !== null,
      payload,
    };
  }

  #ensureEntityForObjectUpdate(targetId, nowSec) {
    if (this.entities.snapshotEntity(targetId)) return true;
    return this.entities.spawn({ id: targetId, at: nowSec }).ok;
  }

  #routeEntityMessage(msg, nowSec) {
    switch (msg.type) {
      case 'CmdStartScene': {
        const res = this.entities.spawn({
          id: msg.objectId,
          template: msg.templateName,
          position: msg.startPosition ?? null,
          yaw: sanitizeFiniteNumber(msg.startYaw, 0),
          ready: true,
          at: nowSec,
        });
        return res.ok;
      }
      case 'SceneCreateObjectByName': {
        const res = this.entities.spawn({
          id: msg.networkId,
          template: msg.templateName,
          position: msg.transform?.position ?? null,
          rotation: msg.transform?.rotation ?? null,
          at: nowSec,
        });
        return res.ok;
      }
      case 'SceneCreateObjectByCrc': {
        const crc = Number.isInteger(msg.templateCrc) ? msg.templateCrc >>> 0 : 0;
        const res = this.entities.spawn({
          id: msg.networkId,
          template: `crc:${crc}`,
          position: msg.transform?.position ?? null,
          rotation: msg.transform?.rotation ?? null,
          at: nowSec,
        });
        return res.ok;
      }
      case 'SceneDestroyObject': {
        return this.entities.destroy(msg.networkId, { soft: false }).ok;
      }
      case 'SceneEndBaselines': {
        return this.entities.setSubsystem(
          msg.networkId,
          'baselines',
          { ready: true },
          { merge: true },
        ).ok;
      }
      case 'UpdateContainmentMessage': {
        return this.entities.setParent(msg.networkId, msg.containerId, {
          arrangement: msg.slotArrangement,
        }).ok;
      }
      case 'AttributeListMessage': {
        return this.entities.setSubsystem(msg.networkId, 'attributes', {
          staticItemName: typeof msg.staticItemName === 'string' ? msg.staticItemName : '',
          data: Array.isArray(msg.data) ? sanitizeObjectKeys(msg.data) : [],
          revision: Number.isInteger(msg.revision) ? msg.revision : 0,
        }).ok;
      }
      case 'UpdatePostureMessage': {
        return this.entities.setSubsystem(msg.target, 'posture', {
          posture: msg.posture,
          name: getPostureName(msg.posture),
        }).ok;
      }
      case 'UpdatePvpStatusMessage': {
        let decoded = null;
        try {
          decoded = decodePvpFlags(msg.flags);
        } catch {
          return false;
        }
        return this.entities.setSubsystem(msg.target, 'pvp', {
          flags: msg.flags,
          factionId: msg.factionId,
          decoded,
        }).ok;
      }
      case 'BaselinesMessage': {
        if (!this.#ensureEntityForObjectUpdate(msg.target, nowSec)) return false;
        const tag = typeof msg.wireTag === 'string' ? msg.wireTag : 'UNKNOWN';
        const pkg = Number.isInteger(msg.packageId) ? msg.packageId : 0;
        const slotKey = `${tag}:${pkg}`;
        if (FORBIDDEN_KEYS.has(tag) || FORBIDDEN_KEYS.has(slotKey)) return false;
        const prevSlot = this.entities.getSubsystem(msg.target, 'baselines');
        if (
          prevSlot &&
          !hasOwnNonPrototype(prevSlot, slotKey) &&
          Object.keys(prevSlot).length >= MAX_BASELINE_SLOTS_PER_ENTITY
        ) {
          return false;
        }
        const patch = Object.create(null);
        Object.defineProperty(patch, slotKey, {
          value: {
            wireTag: tag,
            packageId: pkg,
            objectType: msg.objectType ?? msg.tagName ?? null,
            fields: sanitizeObjectKeys(msg.fields),
          },
          enumerable: true,
          writable: true,
          configurable: true,
        });
        return this.entities.setSubsystem(msg.target, 'baselines', patch, { merge: true }).ok;
      }
      case 'DeltasMessage': {
        if (!this.#ensureEntityForObjectUpdate(msg.target, nowSec)) return false;
        const tag = typeof msg.wireTag === 'string' ? msg.wireTag : 'UNKNOWN';
        const pkg = Number.isInteger(msg.packageId) ? msg.packageId : 0;
        const slotKey = `${tag}:${pkg}`;
        if (FORBIDDEN_KEYS.has(tag) || FORBIDDEN_KEYS.has(slotKey)) return false;
        const prevSlot = this.entities.getSubsystem(msg.target, 'baselines');
        if (
          prevSlot &&
          !hasOwnNonPrototype(prevSlot, slotKey) &&
          Object.keys(prevSlot).length >= MAX_BASELINE_SLOTS_PER_ENTITY
        ) {
          return false;
        }
        const prevPkg = prevSlot && hasOwnNonPrototype(prevSlot, slotKey) ? prevSlot[slotKey] : null;
        const prevFieldsObj =
          prevPkg?.fields && typeof prevPkg.fields === 'object' && !Array.isArray(prevPkg.fields)
            ? prevPkg.fields
            : {};
        const nextFields =
          msg.fields && typeof msg.fields === 'object' && !Array.isArray(msg.fields)
            ? { ...prevFieldsObj, ...sanitizeObjectKeys(msg.fields) }
            : (prevPkg?.fields ?? null);
        const patch = Object.create(null);
        Object.defineProperty(patch, slotKey, {
          value: {
            wireTag: tag,
            packageId: pkg,
            objectType: msg.objectType ?? msg.tagName ?? prevPkg?.objectType ?? null,
            fields: nextFields,
            lastDelta: sanitizeObjectKeys(msg.updates ?? msg.fields ?? null),
          },
          enumerable: true,
          writable: true,
          configurable: true,
        });
        return this.entities.setSubsystem(msg.target, 'baselines', patch, { merge: true }).ok;
      }
      default:
        return false;
    }
  }

  #routeEnvironmentMessage(msg) {
    switch (msg.type) {
      case 'ServerTimeMessage':
        this.environment.applyServerTime({
          ...msg,
          timeSeconds: coerceEnvSeconds(msg.timeSeconds),
        });
        return true;
      case 'ServerNowEpochTime':
        this.environment.applyServerEpoch({
          ...msg,
          epoch: coerceEnvSeconds(msg.epoch),
        });
        return true;
      case 'ServerWeatherMessage': {
        const wind = Array.isArray(msg.wind)
          ? msg.wind
          : msg.windVelocity && typeof msg.windVelocity === 'object'
            ? [msg.windVelocity.x, msg.windVelocity.y, msg.windVelocity.z]
            : null;
        this.environment.applyServerWeather({ index: msg.index, wind });
        return true;
      }
      case 'CmdStartScene': {
        let applied = false;
        if (msg.timeSeconds !== undefined && msg.timeSeconds !== null) {
          this.environment.applyServerTime({ timeSeconds: coerceEnvSeconds(msg.timeSeconds) });
          applied = true;
        }
        if (msg.serverEpoch !== undefined && msg.serverEpoch !== null) {
          this.environment.applyServerEpoch({ epoch: coerceEnvSeconds(msg.serverEpoch) });
          applied = true;
        }
        return applied;
      }
      default:
        return false;
    }
  }

  #routeObjController(msg, nowSec, routed) {
    if (!msg.decoded || !msg.payload || typeof msg.payload !== 'object') return;
    const p = msg.payload;
    switch (msg.code) {
      case CM_CODES.CM_commandQueueEnqueue: {
        const res = this.commandQueue.enqueue({
          sequenceId: p.sequenceId,
          commandHash: p.commandHash,
          targetId: p.targetId,
          params: typeof p.params === 'string' ? p.params : '',
          now: nowSec,
        });
        if (res.ok) routed.push('commandQueue');
        break;
      }
      case CM_CODES.CM_commandQueueRemove: {
        this.commandQueue.remove({
          sequenceId: p.sequenceId,
          waitTime: p.waitTime,
          status: p.status,
          statusDetail: p.statusDetail,
          now: nowSec,
        });
        routed.push('commandQueue');
        break;
      }
      case CM_CODES.CM_commandTimer: {
        this.commandQueue.applyCommandTimer({
          sequenceId: p.sequenceId,
          cooldownGroup: p.cooldownGroup,
          cooldownGroup2: p.cooldownGroup2,
          times: p.times,
          now: nowSec,
        });
        routed.push('commandQueue');
        break;
      }
      case CM_CODES.CM_combatSpam: {
        if (this.combatSpam.recordCombatSpam(p, nowSec)) routed.push('combatSpam');
        break;
      }
      case CM_CODES.CM_showCombatText: {
        if (this.combatSpam.recordCombatText(p, nowSec)) routed.push('combatSpam');
        break;
      }
      case CM_CODES.CM_showFlyText: {
        if (this.combatSpam.recordFlyText(p, nowSec)) routed.push('combatSpam');
        break;
      }
      case CM_CODES.CM_setPosture: {
        const res = this.entities.setSubsystem(msg.target, 'posture', {
          posture: p.posture,
          name: getPostureName(p.posture),
          isClientImmediate: Boolean(p.isClientImmediate),
        });
        if (res.ok) routed.push('entities');
        break;
      }
      default:
        break;
    }
  }

  #routeDecoded(decoded, cmdHint, options) {
    const { nowSec, nowMs } = this.#resolveTime(options);
    const name = typeof decoded.type === 'string' ? decoded.type : null;
    const cmd =
      typeof cmdHint === 'number' && Number.isInteger(cmdHint)
        ? cmdHint >>> 0
        : name
          ? opcode(name)
          : null;
    const routed = [];

    if (!name || FORBIDDEN_KEYS.has(name)) {
      this.#stats.unhandled += 1;
      return { ok: true, opcode: cmd, name: null, message: decoded, routed };
    }

    try {
      if (name === 'ObjControllerMessage') {
        this.#routeObjController(decoded, nowSec, routed);
      } else {
        if (
          ENTITY_WIRE_MESSAGES.has(name) ||
          name === 'BaselinesMessage' ||
          name === 'DeltasMessage'
        ) {
          if (this.#routeEntityMessage(decoded, nowSec)) routed.push('entities');
        }
        if (CHARACTER_SET.has(name)) {
          if (this.character.apply(decoded)) routed.push('character');
        }
        if (TRADE_SERVER_MESSAGES.has(name)) {
          const res = this.trade.applyServerMessage(decoded);
          if (res?.event !== 'ignored') routed.push('trade');
        }
        if (COMBAT_EFFECT_SET.has(name)) {
          if (this.combatEffects.apply(decoded)?.applied) routed.push('combatEffects');
        }
        if (ECONOMY_SET.has(name)) {
          if (this.economy.apply(decoded)) routed.push('economy');
        }
        if (GALAXY_SET.has(name)) {
          if (this.galaxy.apply(decoded)) routed.push('galaxy');
        }
        if (SPACE_SET.has(name)) {
          if (this.space.apply(decoded)) routed.push('space');
        }
        if (SUI_MESSAGES.has(name)) {
          const res = this.sui.apply(decoded, { nowMs });
          if (res?.applied || res?.missing) routed.push('sui');
        }
        if (CHAT_ROOM_SET.has(name)) {
          if (this.chatRooms.apply(decoded)) routed.push('chatRooms');
        }
        if (CHAT_VOICE_MESSAGES.has(name)) {
          if (this.chatVoice.apply(normalizeForChatVoice(decoded))) routed.push('chatVoice');
        }
        if (SUPPORT_TICKET_MESSAGES.has(name)) {
          if (this.supportTickets.apply(decoded)) routed.push('supportTickets');
        }
        if (TUTORIAL_SET.has(name)) {
          if (this.tutorial.apply(decoded)) routed.push('tutorial');
        }
        if (ENVIRONMENT_SET.has(name) || name === 'CmdStartScene') {
          if (this.#routeEnvironmentMessage(decoded)) routed.push('environment');
        }
      }
    } catch (err) {
      this.#stats.errors += 1;
      return {
        ok: false,
        opcode: cmd,
        name,
        message: decoded,
        routed,
        error: err?.message || String(err),
      };
    }

    if (routed.length > 0) {
      this.#stats.handled += 1;
    } else {
      this.#stats.unhandled += 1;
    }
    return { ok: true, opcode: cmd, name, message: decoded, routed };
  }

  /**
   * Decode a raw wire GameNetworkMessage / BaselinesMessage / DeltasMessage /
   * ObjControllerMessage packet and route it into the matching store(s).
   */
  ingestRaw(bytes, options) {
    this.#stats.received += 1;
    let buf;
    let byteLength;
    let cmd;
    try {
      buf = asBytes(bytes);
      if (!buf) {
        this.#stats.errors += 1;
        return {
          ok: false,
          opcode: null,
          name: null,
          message: null,
          routed: [],
          error: 'Packet must be a Uint8Array',
        };
      }
      byteLength = buf.byteLength;
      if (byteLength > this.#maxPacketBytes) {
        this.#stats.errors += 1;
        return {
          ok: false,
          opcode: null,
          name: null,
          message: null,
          routed: [],
          error: `Packet exceeds maxPacketBytes (${this.#maxPacketBytes})`,
        };
      }
      if (byteLength < 6) {
        this.#stats.errors += 1;
        return {
          ok: false,
          opcode: null,
          name: null,
          message: null,
          routed: [],
          error: 'Packet truncated: fewer than 6 header bytes',
        };
      }

      const view = new DataView(buf.buffer, buf.byteOffset, byteLength);
      cmd = view.getUint32(2, true);
    } catch (err) {
      this.#stats.errors += 1;
      return {
        ok: false,
        opcode: null,
        name: null,
        message: null,
        routed: [],
        error: err?.message || String(err),
      };
    }
    this.#bumpOpcode(cmd);

    let decoded;
    try {
      if (cmd === OPCODE_BASELINES || cmd === OPCODE_DELTAS) {
        decoded = parseParityObjectMessage(buf);
      } else if (cmd === OBJ_CONTROLLER_MESSAGE_OPCODE) {
        decoded = this.#parseObjControllerEnvelope(buf);
      } else {
        decoded = parseParityMessage(buf);
      }
    } catch (err) {
      this.#stats.errors += 1;
      return {
        ok: false,
        opcode: cmd,
        name: null,
        message: null,
        routed: [],
        error: err?.message || String(err),
      };
    }

    if (!decoded) {
      this.#stats.unhandled += 1;
      return {
        ok: true,
        opcode: cmd,
        name: null,
        message: null,
        routed: [],
      };
    }

    this.#stats.decoded += 1;
    return this.#routeDecoded(decoded, cmd, options);
  }

  /**
   * Route an already-decoded parity message object (e.g. from
   * protocol-simulator or a custom harness) into the matching store(s).
   */
  ingestDecoded(decoded, options) {
    this.#stats.received += 1;
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      this.#stats.errors += 1;
      return {
        ok: false,
        opcode: null,
        name: null,
        message: null,
        routed: [],
        error: 'Decoded message must be a non-null object',
      };
    }
    let name;
    let cmd;
    try {
      name = typeof decoded.type === 'string' ? decoded.type : null;
      if (!name || FORBIDDEN_KEYS.has(name)) {
        this.#stats.unhandled += 1;
        return {
          ok: true,
          opcode: null,
          name: null,
          message: decoded,
          routed: [],
        };
      }
      cmd =
        typeof decoded.opcode === 'number' && Number.isInteger(decoded.opcode)
          ? decoded.opcode >>> 0
          : opcode(name);
    } catch (err) {
      this.#stats.errors += 1;
      return {
        ok: false,
        opcode: null,
        name: null,
        message: null,
        routed: [],
        error: err?.message || String(err),
      };
    }
    this.#bumpOpcode(cmd);
    this.#stats.decoded += 1;
    return this.#routeDecoded(decoded, cmd, options);
  }

  /**
   * Ingest an iterable/array of raw wire packets and return aggregate counts.
   */
  ingestBatch(packets, options) {
    const summary = { count: 0, ok: 0, errors: 0, handled: 0, unhandled: 0 };
    if (!packets || typeof packets === 'string') {
      return summary;
    }
    try {
      if (typeof packets[Symbol.iterator] !== 'function') {
        return summary;
      }
      for (const packet of packets) {
        summary.count += 1;
        const result = this.ingestRaw(packet, options);
        if (result.ok) {
          summary.ok += 1;
          if (result.routed.length > 0) summary.handled += 1;
          else summary.unhandled += 1;
        } else {
          summary.errors += 1;
        }
      }
    } catch {
      summary.errors += 1;
    }
    return summary;
  }

  /**
   * Return a plain, serializable deep snapshot of stats and every wired store
   * with no live mutable references leaked.
   */
  getSnapshot() {
    const byOpcode = {};
    for (const [cmd, count] of this.#byOpcode.entries()) {
      Object.defineProperty(byOpcode, String(cmd), {
        value: count,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return sanitizeObjectKeys({
      stats: {
        ...this.#stats,
        byOpcode,
      },
      stores: {
        entities: this.entities.stats(),
        character: this.character.snapshot(),
        trade: this.trade.snapshot(),
        combatEffects: this.combatEffects.getSnapshot(),
        economy: this.economy.snapshot(),
        galaxy: this.galaxy.snapshot(),
        space: this.space.snapshot(),
        sui: this.sui.snapshot(),
        chatRooms: this.chatRooms.snapshot(),
        chatVoice: this.chatVoice.snapshot(),
        supportTickets: this.supportTickets.snapshot(),
        tutorial: this.tutorial.snapshot(),
        commandQueue: this.commandQueue.snapshot(this.#nowSec),
        combatSpam: {
          size: this.combatSpam.size,
          dps: this.combatSpam.getDps(this.#nowSec),
          killMeter: this.combatSpam.getKillMeter(),
          entries: this.combatSpam.entries({ limit: 50 }),
        },
        environment: this.environment.snapshot(),
      },
    }, 0, new Set(), true);
  }

  /**
   * Reset all wired stores and session stats cleanly.
   */
  reset() {
    const opts = this.#options;
    this.#byOpcode.clear();
    this.#stats = { ...DEFAULT_BRIDGE_STATS };
    this.#nowSec = 0;
    this.#nowMs = 0;

    // ParityEntityStore.clear() preserves monotonic #nextLife across resets.
    this.entities.clear();
    this.character.reset();
    this.trade = new TradeSession(asOptions(opts.trade));
    this.combatEffects = new CombatEffectTracker(asOptions(opts.combatEffects));
    this.economy.reset();
    this.galaxy = new GalaxyMapTravelModel(asOptions(opts.galaxy));
    this.space.reset();
    this.sui.clear();
    this.chatRooms = new ChatRoomStateModel(asOptions(opts.chatRooms));
    this.chatVoice.reset();
    this.supportTickets.reset();
    this.tutorial = new TutorialHolocronModel(asOptions(opts.tutorial));
    this.commandQueue = new CommandQueueModel(asOptions(opts.commandQueue));
    this.combatSpam = new CombatSpamLog(asOptions(opts.combatSpam));
    this.environment = new EnvironmentClock(asOptions(opts.environment));
  }
}
