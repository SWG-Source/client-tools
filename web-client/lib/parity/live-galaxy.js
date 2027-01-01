// Tier-6 Live Galaxy & Social runtime wiring real wire codecs and state models
// from lib/parity/ into a single reactive session with binary outgoing packet builders.
//
// Zero DOM globals, zero external deps, ESM-safe.
import { opcode } from '../login.js';
import { parseParityMessage } from './index.js';
import { GALAXY_MESSAGE_NAMES, GalaxyMapTravelModel } from './galaxy-messages.js';
import { GROUP_QUEST_MESSAGE_NAMES, SupportTicketModel } from './group-quest-messages.js';
import {
  CHAT_ROOM_MESSAGE_NAMES,
  ChatRoomStateModel,
  encodeChatEnterRoom,
  encodeChatEnterRoomById,
  encodeChatSendToRoom,
} from './chat-room-messages.js';
import { CHAT_SOCIAL_MESSAGE_NAMES } from './chat-social-messages.js';
import { CHAT_VOICE_MESSAGE_NAMES, ChatVoiceStateModel } from './chat-voice-messages.js';
import {
  TUTORIAL_HOLOCRON_MESSAGE_NAMES,
  TutorialHolocronModel,
} from './tutorial-holocron-messages.js';
import {
  CM_CODES,
  CM_FLAGS,
  OBJ_CONTROLLER_MESSAGE_OPCODE,
  encodeObjControllerMessage,
  parseObjControllerMessage,
} from './controller-messages.js';
import {
  GroupPartyModel,
  GuildRosterModel,
  MissionBrowserModel,
  PlanetMapModel,
  QuestJournalModel,
} from './ui-mediators-wave2.js';
import {
  ChatTabWindowModel,
  CommunitySocialModel,
  GcwStatusModel,
  TicketTravelModel,
} from './ui-mediators-tier6.js';

const DEFAULT_PLANET = 'tatooine';
const DEFAULT_MAX_CHAT_LOG = 200;
const DEFAULT_MAX_GUILDS = 512;
const DEFAULT_MAX_TICKET_REQUESTS = 32;
const SAFE_KEY_RE = /^[a-z0-9_-]{1,64}$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const GALAXY_SET = new Set(GALAXY_MESSAGE_NAMES);
const CHAT_ROOM_SET = new Set(CHAT_ROOM_MESSAGE_NAMES);
const CHAT_SOCIAL_SET = new Set(CHAT_SOCIAL_MESSAGE_NAMES);
const CHAT_VOICE_SET = new Set(CHAT_VOICE_MESSAGE_NAMES);
const SUPPORT_SET = new Set(GROUP_QUEST_MESSAGE_NAMES);
const TUTORIAL_SET = new Set(TUTORIAL_HOLOCRON_MESSAGE_NAMES);

const SUPPORT_RESPONSE_TYPES = new Set([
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

// Numeric MapLocation categories fallback to PlanetMapModel category strings.
const MAP_CATEGORY_BY_CODE = Object.freeze({
  1: 'city',
  2: 'cantina',
  3: 'cloning',
  4: 'medical',
  5: 'poi',
  6: 'starport',
  7: 'shuttleport',
  8: 'gcw',
  9: 'waypoint',
  10: 'mission',
});

function toPlainKey(raw, prefix = 'k') {
  const base = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const candidate = base || `${prefix}_0`;
  const bounded = candidate.length > 64 ? candidate.slice(0, 64) : candidate;
  if (!SAFE_KEY_RE.test(bounded) || FORBIDDEN_KEYS.has(bounded)) {
    return `${prefix}_item`;
  }
  return bounded;
}

function mapLocationCategory(category) {
  if (typeof category === 'string') return category.toLowerCase();
  return MAP_CATEGORY_BY_CODE[category] ?? 'other';
}

function formatAvatarName(avatar) {
  if (typeof avatar === 'string') return avatar;
  if (!avatar || typeof avatar !== 'object') return '';
  return typeof avatar.name === 'string' ? avatar.name : '';
}

function isUint32(value) {
  return Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
}

function isByteView(bytes) {
  if (!(bytes instanceof Uint8Array)) return false;
  try {
    return !bytes.buffer?.detached;
  } catch {
    return false;
  }
}

function readEnvelopeOpcode(bytes) {
  if (bytes.byteLength < 6) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(2, true);
}

/**
 * Normalize ChatOnCreateRoom / ChatOnDestroyRoom / ChatOnChangeFriendStatus /
 * ChatOnChangeIgnoreStatus from the winning canonical decoders (resultCode, no `ok`)
 * into the shape expected by ChatVoiceStateModel.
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

function flattenNestedMap(nested, formatLeaf) {
  const out = [];
  if (!(nested instanceof Map)) return out;
  for (const [outerKey, inner] of nested) {
    if (!(inner instanceof Map)) continue;
    for (const [innerKey, value] of inner) {
      out.push(formatLeaf(outerKey, innerKey, value));
    }
  }
  return out;
}

function parseFactionScores(groupName, entryMap) {
  let rebel = null;
  let imperial = null;
  for (const [key, score] of entryMap) {
    if (typeof score !== 'number' || !Number.isFinite(score)) continue;
    const lower = String(key).toLowerCase();
    if (lower.includes('rebel')) rebel = (rebel ?? 0) + Math.max(0, score);
    else if (lower.includes('imperial')) imperial = (imperial ?? 0) + Math.max(0, score);
  }
  if (rebel === null && imperial === null) return null;
  return {
    key: toPlainKey(groupName, 'gcw'),
    rebel: rebel ?? 0,
    imperial: imperial ?? 0,
  };
}

function cloneAndDeepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    return Object.freeze(value.map((item) => cloneAndDeepFreeze(item, seen)));
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    out[key] = cloneAndDeepFreeze(value[key], seen);
  }
  return Object.freeze(out);
}

function safeCloneObjectMap(obj) {
  const out = Object.create(null);
  if (!obj || typeof obj !== 'object') return Object.freeze(out);
  for (const [key, val] of Object.entries(obj)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    out[key] = val && typeof val === 'object' ? cloneAndDeepFreeze(val) : val;
  }
  return Object.freeze(out);
}

export function createGalaxyRuntime(opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const defaultPlanet = typeof options.planet === 'string' && options.planet.trim()
    ? options.planet.trim().toLowerCase()
    : DEFAULT_PLANET;
  const playerId = options.playerId !== undefined ? String(options.playerId) : '0';
  const maxChatLog = Number.isInteger(options.maxChatLog) && options.maxChatLog > 0
    ? options.maxChatLog
    : DEFAULT_MAX_CHAT_LOG;
  const whoCommandHash = opcode('who');
  const clock = typeof options.clock === 'function' ? options.clock : undefined;

  const listeners = new Set();

  let activePlanet = defaultPlanet;
  let seq = 0;
  let chatConnected = false;
  let chatServerOnline = null;
  let lastWhoQuery = null;
  let chatLog = [];
  let roomInvitations = [];
  let pendingTickets = [];
  let guildsById = new Map();
  let roomPathById = new Map();
  let stats = {
    packetsApplied: 0,
    packetsIgnored: 0,
    packetsInvalid: 0,
    messagesApplied: 0,
    lastMessageType: null,
  };

  let galaxyModel = new GalaxyMapTravelModel(options.galaxy);
  let planetMap = new PlanetMapModel({ planet: defaultPlanet });
  let ticketTravel = new TicketTravelModel();
  let missionBrowser = new MissionBrowserModel();
  let questJournal = new QuestJournalModel({ clock });
  let groupParty = new GroupPartyModel({ clock });
  let guildRoster = new GuildRosterModel();
  let chatRooms = new ChatRoomStateModel(options.chatRooms);
  let chatVoice = new ChatVoiceStateModel(options.chatVoice);
  let chatTabs = new ChatTabWindowModel();
  let community = new CommunitySocialModel();
  let gcwStatus = new GcwStatusModel({ clock });
  let supportTickets = new SupportTicketModel(options.supportTickets);
  let tutorialHolocron = new TutorialHolocronModel(options.tutorial);

  function initDefaultTabs() {
    chatTabs.createTab('galaxy', { title: 'Galaxy', channels: ['galaxy', 'system', 'spatial'] });
  }
  initDefaultTabs();

  function nextSeq() {
    seq = (seq + 1) >>> 0;
    if (seq === 0) seq = 1;
    return seq;
  }

  function pushChatLog(entry) {
    chatLog.push(Object.freeze(entry));
    if (chatLog.length > maxChatLog) {
      chatLog.splice(0, chatLog.length - maxChatLog);
    }
    const channel = entry.channel || 'galaxy';
    chatTabs.postMessage({
      channel,
      sender: entry.sender || 'System',
      text: entry.text || '',
    });
  }

  function syncRoomMapping(roomData) {
    if (!roomData || typeof roomData !== 'object') return;
    if (Number.isInteger(roomData.id) && typeof roomData.path === 'string' && roomData.path) {
      roomPathById.set(roomData.id, roomData.path);
    }
  }

  function syncPlanetMapFromGalaxy(planetName) {
    const locations = galaxyModel.getMapLocations(planetName);
    planetMap.setPlanet(planetName);
    for (let i = 0; i < locations.length; i += 1) {
      const loc = locations[i];
      if (!loc || typeof loc !== 'object') continue;
      const key = toPlainKey(`loc_${loc.locationId ?? i}`, 'loc');
      planetMap.upsertLocation({
        key,
        name: loc.locationName || key,
        category: mapLocationCategory(loc.category),
        x: loc.x,
        z: loc.y,
        active: Boolean(loc.active && !loc.inactive),
      });
    }
  }

  function applySyntheticMessage(msg) {
    switch (msg.type) {
      case 'MissionBrowserUpdate': {
        if (!Array.isArray(msg.missions)) return false;
        missionBrowser.setMissions(msg.missions);
        return true;
      }
      case 'QuestUpdate':
      case 'QuestJournalUpdate': {
        if (Array.isArray(msg.quests)) {
          for (const q of msg.quests) questJournal.upsertQuest(q);
          return true;
        }
        if (msg.quest) return Boolean(questJournal.upsertQuest(msg.quest));
        return false;
      }
      case 'QuestTaskUpdate': {
        return questJournal.updateTaskProgress(msg.questKey, msg.taskKey, msg.currentCount).ok;
      }
      case 'QuestComplete': {
        return questJournal.completeQuest(msg.questKey);
      }
      case 'GroupMemberAdd': {
        return groupParty.addMember(msg.member).ok;
      }
      case 'GroupMemberRemove': {
        return groupParty.removeMember(msg.key);
      }
      case 'GroupLootRule': {
        return groupParty.setLootRule(msg.rule, { masterLooterKey: msg.masterLooterKey }).ok;
      }
      case 'GroupInvite': {
        return groupParty.sendInvite(msg.key, msg.name).ok;
      }
      case 'GroupLeader': {
        return groupParty.setLeader(msg.key);
      }
      case 'LfgProfileUpdate': {
        return Boolean(community.upsertLfgProfile(msg.profile));
      }
      case 'GuildMemberUpdate': {
        return Boolean(guildRoster.upsertMember(msg.member));
      }
      case 'GcwRegionUpdate': {
        return Boolean(gcwStatus.updateRegion(msg.regionKey, {
          planet: msg.planet ?? activePlanet,
          rebel: msg.rebel ?? 0,
          imperial: msg.imperial ?? 0,
          contested: Boolean(msg.contested),
        }));
      }
      case 'ChatRoomMessage': {
        const roomId = isUint32(msg.fromRoom) ? msg.fromRoom : (isUint32(msg.roomId) ? msg.roomId : null);
        const roomLabel = (typeof msg.roomName === 'string' && msg.roomName)
          ? msg.roomName
          : (roomId !== null ? (roomPathById.get(roomId) ?? `room:${roomId}`) : 'galaxy');
        const sender = formatAvatarName(msg.fromName ?? msg.sender) || 'System';
        const text = typeof msg.message === 'string'
          ? msg.message
          : (typeof msg.text === 'string' ? msg.text : '');
        pushChatLog({
          roomId,
          roomName: roomLabel,
          channel: 'galaxy',
          sender,
          text,
          sequence: msg.sequence ?? null,
          direction: msg.direction || 'in',
        });
        return true;
      }
      default:
        return false;
    }
  }

  function applyMessageInternal(msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return false;
    const type = msg.type;
    let handled = false;

    // 1. Galaxy / Map / Travel / Mission / Guild / GCW / Who / Regions / LoopTimes
    if (GALAXY_SET.has(type)) {
      if (galaxyModel.apply(msg)) {
        handled = true;
        if (type === 'GetMapLocationsResponseMessage') {
          activePlanet = String(msg.planetName || activePlanet).toLowerCase();
          syncPlanetMapFromGalaxy(activePlanet);
        } else if (type === 'GetSpecificMapLocationsResponseMessage' && Array.isArray(msg.entries)) {
          for (const entry of msg.entries) {
            if (!entry || !entry.location) continue;
            if (String(entry.planetName).toLowerCase() === activePlanet) {
              const key = toPlainKey(`spec_${entry.location.locationId ?? entry.planetName}`, 'spec');
              planetMap.upsertLocation({
                key,
                name: entry.location.locationName || key,
                category: mapLocationCategory(entry.location.category),
                x: entry.location.x,
                z: entry.location.y,
                active: Boolean(entry.location.active && !entry.location.inactive),
              });
            }
          }
        } else if (type === 'PlanetTravelPointListResponse') {
          const pl = String(msg.planetName || activePlanet).toLowerCase();
          const names = Array.isArray(msg.travelPointNameList) ? msg.travelPointNameList : [];
          const costs = Array.isArray(msg.travelPointCostList) ? msg.travelPointCostList : [];
          const inter = Array.isArray(msg.travelPointInterplanetaryList) ? msg.travelPointInterplanetaryList : [];
          for (let i = 0; i < names.length; i += 1) {
            ticketTravel.registerPoint({
              key: toPlainKey(`tp_${pl}_${names[i]}`, 'tp'),
              planet: pl,
              name: names[i],
              cost: costs[i] ?? 0,
              interplanetary: Boolean(inter[i]),
            });
          }
        } else if (type === 'PopulateMissionBrowserMessage') {
          const ids = Array.isArray(msg.missions) ? msg.missions : [];
          missionBrowser.setMissions(ids.map((id) => ({
            key: toPlainKey(`m_${id}`, 'm'),
            type: 'other',
            creator: 'Terminal',
            title: `Mission ${id}`,
            planet: activePlanet,
            difficulty: 0,
            payment: 0,
            distance: 0,
          })));
        } else if (type === 'GuildResponseMessage') {
          const id = String(msg.targetId ?? '');
          if (id) {
            guildsById.set(id, {
              targetId: id,
              guildName: String(msg.guildName ?? ''),
              memberTitle: String(msg.memberTitle ?? ''),
            });
            while (guildsById.size > DEFAULT_MAX_GUILDS) {
              guildsById.delete(guildsById.keys().next().value);
            }
            guildRoster.upsertMember({
              key: toPlainKey(`g_${id}`, 'g'),
              name: String(msg.memberTitle || id),
              title: String(msg.guildName || ''),
              online: true,
              rank: 0,
              level: 1,
            });
          }
        } else if (type === 'GcwGroupsRsp' && msg.groups instanceof Map) {
          for (const [groupName, inner] of msg.groups) {
            if (!(inner instanceof Map)) continue;
            const parsed = parseFactionScores(groupName, inner);
            if (parsed) {
              gcwStatus.updateRegion(parsed.key, {
                planet: activePlanet,
                rebel: parsed.rebel,
                imperial: parsed.imperial,
              });
            }
          }
        }
      }
    }

    // 2. Chat rooms & moderation
    if (CHAT_ROOM_SET.has(type)) {
      if (chatRooms.apply(msg)) {
        handled = true;
        if (type === 'ChatOnCreateRoom' && msg.resultCode === 0) {
          syncRoomMapping(msg.roomData);
        } else if (type === 'ChatSendToRoom') {
          const path = roomPathById.get(msg.roomId) ?? `room:${msg.roomId}`;
          pushChatLog({
            roomId: msg.roomId,
            roomName: path,
            channel: 'galaxy',
            sender: 'You',
            text: String(msg.message ?? ''),
            sequence: msg.sequence ?? null,
            direction: 'out',
          });
        }
      }
    }

    // 3. Chat social (connection, status, invites, friend/ignore responses)
    if (CHAT_SOCIAL_SET.has(type)) {
      if (type === 'ChatOnConnectAvatar') {
        chatConnected = true;
        handled = true;
      } else if (type === 'ChatServerStatus') {
        chatServerOnline = Boolean(msg.status);
        handled = true;
      } else if (type === 'ChatOnReceiveRoomInvitation') {
        roomInvitations.push(Object.freeze({
          invitor: formatAvatarName(msg.invitorAvatar),
          roomName: String(msg.roomName ?? ''),
        }));
        if (roomInvitations.length > 64) roomInvitations.shift();
        handled = true;
      } else if (type === 'ChatChangeFriendStatus' || type === 'ChatChangeIgnoreStatus') {
        // Outgoing request packet; acknowledge without mutating confirmed server lists.
        handled = true;
      } else if (
        type === 'ChatInviteAvatarToRoom' ||
        type === 'ChatOnInviteToRoom' ||
        type === 'ChatInviteGroupMembersToRoom' ||
        type === 'ChatInviteGroupToRoom' ||
        type === 'ChatOnInviteGroupToRoom' ||
        type === 'ChatOnSendRoomInvitation' ||
        type === 'ChatOnUninviteFromRoom' ||
        type === 'ChatPutAvatarInRoom' ||
        type === 'ChatRemoveAvatarFromRoom' ||
        type === 'ChatRequestLog' ||
        type === 'ChatOnRequestLog'
      ) {
        handled = true;
      }
    }

    // 4. Chat voice, room lists, membership, friends/ignores
    if (CHAT_VOICE_SET.has(type)) {
      const normalized = normalizeForChatVoice(msg);
      if (chatVoice.apply(normalized)) {
        handled = true;
        if (type === 'ChatRoomList' && Array.isArray(msg.rooms)) {
          for (const rd of msg.rooms) syncRoomMapping(rd);
        } else if (type === 'ChatQueryRoomResults') {
          syncRoomMapping(msg.roomData);
        } else if (type === 'ChatOnCreateRoom' && normalized.ok) {
          syncRoomMapping(msg.roomData);
        } else if (type === 'ChatOnEnteredRoom' && normalized.ok) {
          const path = roomPathById.get(msg.roomId);
          if (path && msg.characterName) chatRooms.addMember(path, msg.characterName);
        } else if (type === 'ChatOnLeaveRoom' && normalized.ok) {
          const path = roomPathById.get(msg.roomId);
          if (path && msg.characterName) chatRooms.removeMember(path, msg.characterName);
        } else if (type === 'ChatOnGetFriendsList' && Array.isArray(msg.friends)) {
          for (const f of msg.friends) {
            const name = formatAvatarName(f);
            if (name && !community.isIgnored(name)) {
              const existing = community.getFriends().find((e) => e.name.toLowerCase() === name.toLowerCase());
              community.addFriend(name, { online: existing?.online ?? false, planet: existing?.planet ?? null });
            }
          }
        } else if (type === 'ChatFriendsListUpdate') {
          const name = formatAvatarName(msg.characterName);
          if (name && !community.isIgnored(name)) {
            if (!community.setFriendOnline(name, Boolean(msg.isOnline))) {
              community.addFriend(name, { online: Boolean(msg.isOnline) });
            }
          }
        } else if (type === 'ChatOnGetIgnoreList' && Array.isArray(msg.ignores)) {
          for (const ig of msg.ignores) {
            const name = formatAvatarName(ig);
            if (name) community.addIgnore(name);
          }
        } else if (type === 'ChatOnChangeFriendStatus' && normalized.ok) {
          const name = formatAvatarName(msg.friendName);
          if (name) {
            if (msg.add) community.addFriend(name, { online: false });
            else community.removeFriend(name);
          }
        } else if (type === 'ChatOnChangeIgnoreStatus' && normalized.ok) {
          const name = formatAvatarName(msg.ignoreName);
          if (name) {
            if (msg.ignore) community.addIgnore(name);
            else community.removeIgnore(name);
          }
        }
      }
    }

    // 5. Support tickets & KB
    if (SUPPORT_SET.has(type)) {
      if (SUPPORT_RESPONSE_TYPES.has(type)) {
        if (supportTickets.apply(msg)) handled = true;
      } else if (type === 'CreateTicketMessage') {
        pendingTickets.push(Object.freeze({
          characterName: String(msg.characterName ?? ''),
          category: msg.category ?? 0,
          subCategory: msg.subCategory ?? 0,
          details: String(msg.details ?? ''),
          isBug: Boolean(msg.isBug),
        }));
        if (pendingTickets.length > DEFAULT_MAX_TICKET_REQUESTS) pendingTickets.shift();
        handled = true;
      } else {
        handled = true;
      }
    }

    // 6. Tutorial & Holocron
    if (TUTORIAL_SET.has(type)) {
      if (tutorialHolocron.apply(msg)) handled = true;
    }

    // 7. High-level synthetic updates for Wave-2 / Tier-6 UI mediators
    if (!handled) {
      handled = applySyntheticMessage(msg);
    }

    if (handled) {
      stats.messagesApplied += 1;
      stats.lastMessageType = type;
    }
    return handled;
  }

  function mergeRooms() {
    const byKey = new Map();
    for (const room of chatRooms.listRooms()) {
      const key = room.id !== null ? `id:${room.id}` : `path:${room.path}`;
      byKey.set(key, {
        id: room.id,
        path: room.path,
        title: room.title || room.path,
        roomType: room.roomType,
        moderated: Boolean(room.moderated),
        owner: formatAvatarName(room.owner),
        memberCount: room.members.length,
        moderatorCount: room.moderators.length,
        bannedCount: room.banned.length,
        inviteeCount: room.invitees.length,
        members: room.members.map(formatAvatarName).filter(Boolean),
      });
    }
    for (const vRoom of chatVoice.snapshot().rooms) {
      const path = vRoom.data?.path ?? roomPathById.get(vRoom.roomId) ?? '';
      const key = `id:${vRoom.roomId}`;
      const existing = byKey.get(key);
      const vMembers = vRoom.avatars.map(formatAvatarName).filter(Boolean);
      if (existing) {
        const mergedMembers = [...new Set([...existing.members, ...vMembers])];
        byKey.set(key, {
          ...existing,
          path: existing.path || path,
          title: existing.title || vRoom.data?.title || path,
          memberCount: mergedMembers.length,
          members: mergedMembers,
          moderatorCount: Math.max(existing.moderatorCount, vRoom.moderators.length),
          bannedCount: Math.max(existing.bannedCount, vRoom.banned.length),
          inviteeCount: Math.max(existing.inviteeCount, vRoom.invitees.length),
        });
      } else {
        byKey.set(key, {
          id: vRoom.roomId,
          path,
          title: vRoom.data?.title || path || `Room ${vRoom.roomId}`,
          roomType: vRoom.data?.roomType ?? null,
          moderated: Boolean(vRoom.data?.moderated),
          owner: formatAvatarName(vRoom.data?.owner),
          memberCount: vMembers.length,
          moderatorCount: vRoom.moderators.length,
          bannedCount: vRoom.banned.length,
          inviteeCount: vRoom.invitees.length,
          members: vMembers,
        });
      }
    }
    return [...byKey.values()];
  }

  function getSnapshot() {
    const galaxySnap = galaxyModel.snapshot();
    const voiceSnap = chatVoice.snapshot();
    const supportTicketsList = supportTickets.getTickets();
    const commentsByTicket = Object.create(null);
    for (const t of supportTicketsList) {
      commentsByTicket[String(t.ticketId)] = supportTickets.getComments(t.ticketId);
    }
    const holoSnap = tutorialHolocron.snapshot();
    const travelPointsByPlanet = Object.create(null);
    for (const pl of galaxySnap.travelPlanets) {
      if (FORBIDDEN_KEYS.has(pl)) continue;
      travelPointsByPlanet[pl] = galaxyModel.getTravelPoints(pl);
    }

    const gcwRegions = flattenNestedMap(galaxyModel.getGcwRegions(), (planet, name, val) => ({
      planet,
      name,
      x: val?.x ?? 0,
      z: val?.z ?? 0,
      size: val?.size ?? 0,
    }));
    const gcwGroups = flattenNestedMap(galaxyModel.getGcwGroups(), (group, key, score) => ({
      group,
      key,
      score,
    }));

    return Object.freeze({
      planet: activePlanet,
      planets: Object.freeze([...galaxySnap.planets]),
      mapLocations: Object.freeze(galaxyModel.getMapLocations(activePlanet)),
      planetMapLocations: planetMap.getVisibleLocations(),
      travelPoints: Object.freeze(galaxyModel.getTravelPoints(activePlanet)),
      travelPointsByPlanet: Object.freeze(travelPointsByPlanet),
      ticketPurchaseMode: galaxyModel.getTicketPurchaseMode(),
      missions: Object.freeze({
        rawIds: Object.freeze(galaxyModel.getMissions()),
        browser: missionBrowser.getFiltered(),
        selected: missionBrowser.getSelected(),
        count: galaxySnap.missionCount,
      }),
      quests: questJournal.getSnapshot(),
      group: groupParty.getSnapshot(),
      lfg: community.searchLfg(),
      guilds: Object.freeze([...guildsById.values()].map((g) => ({ ...g }))),
      guildRoster: guildRoster.query(),
      chat: Object.freeze({
        rooms: Object.freeze(mergeRooms()),
        messages: Object.freeze(chatLog.map((m) => ({ ...m }))),
        activeTab: chatTabs.getTabView(),
        invitations: Object.freeze([...roomInvitations]),
        voice: cloneAndDeepFreeze(voiceSnap.voice),
        connected: chatConnected,
        serverOnline: chatServerOnline,
        roomCount: mergeRooms().length,
      }),
      social: Object.freeze({
        friends: community.getFriends(),
        ignored: Object.freeze(community.getIgnored().map((e) => e.name)),
        who: Object.freeze(galaxyModel.getWhoList()),
        lastWhoQuery,
      }),
      gcw: Object.freeze({
        regions: Object.freeze(gcwRegions),
        groups: Object.freeze(gcwGroups),
        summary: gcwStatus.getPlanetSummary(activePlanet),
        regionCount: gcwRegions.length,
        groupCount: gcwGroups.length,
      }),
      regions: Object.freeze(galaxyModel.getRegions()),
      loopTimes: galaxyModel.getLoopTimes(),
      support: Object.freeze({
        categories: Object.freeze(supportTickets.getCategories()),
        tickets: Object.freeze(supportTicketsList),
        summary: cloneAndDeepFreeze(supportTickets.snapshot()),
        commentsByTicket: cloneAndDeepFreeze(commentsByTicket),
        searchResults: cloneAndDeepFreeze(supportTickets.getSearchResults()),
        article: cloneAndDeepFreeze(supportTickets.getArticle()),
        activity: cloneAndDeepFreeze(supportTickets.getActivity()),
        pendingCreateRequests: Object.freeze([...pendingTickets]),
      }),
      holocron: Object.freeze({
        open: Boolean(holoSnap.holocron?.open),
        page: holoSnap.holocron?.page ?? null,
        lastRequest: holoSnap.lastRequest ?? null,
        highlightCount: holoSnap.highlights.length,
        highlights: Object.freeze(holoSnap.highlights),
        hudElements: safeCloneObjectMap(holoSnap.hudElements),
        toolbarSlots: safeCloneObjectMap(holoSnap.toolbarSlots),
        clientPath: Object.freeze(holoSnap.clientPath),
      }),
      stats: Object.freeze({ ...stats }),
    });
  }

  function notify() {
    if (listeners.size === 0) return;
    const snap = getSnapshot();
    for (const fn of [...listeners]) {
      fn(snap);
    }
  }

  function applyMessage(msg) {
    const applied = applyMessageInternal(msg);
    if (applied) notify();
    return applied;
  }

  function applyPacket(bytes) {
    if (!isByteView(bytes)) {
      stats.packetsInvalid += 1;
      return false;
    }
    const cmd = readEnvelopeOpcode(bytes);
    if (cmd === null) {
      stats.packetsInvalid += 1;
      return false;
    }
    if (cmd === OBJ_CONTROLLER_MESSAGE_OPCODE) {
      try {
        const ctrl = parseObjControllerMessage(bytes);
        if (ctrl.code === CM_CODES.CM_commandQueueEnqueue && ctrl.decoded && ctrl.payload?.commandHash === whoCommandHash) {
          lastWhoQuery = String(ctrl.payload.params ?? '');
          stats.packetsApplied += 1;
          stats.lastMessageType = 'WhoQuery';
          notify();
          return true;
        }
        stats.packetsIgnored += 1;
        return false;
      } catch {
        stats.packetsInvalid += 1;
        return false;
      }
    }
    let decoded;
    try {
      decoded = parseParityMessage(bytes);
    } catch {
      stats.packetsInvalid += 1;
      return false;
    }
    if (!decoded) {
      stats.packetsIgnored += 1;
      return false;
    }
    const applied = applyMessageInternal(decoded);
    if (applied) {
      stats.packetsApplied += 1;
      notify();
    } else {
      stats.packetsIgnored += 1;
    }
    return applied;
  }

  function buildChatSend(roomId, text) {
    if (!isUint32(roomId)) {
      throw new TypeError('roomId must be an unsigned 32-bit integer');
    }
    if (typeof text !== 'string') {
      throw new TypeError('text must be a string');
    }
    const packet = encodeChatSendToRoom({
      message: text,
      outOfBand: '',
      roomId,
      sequence: nextSeq(),
    });
    return new Uint8Array(packet.buffer, packet.byteOffset, packet.byteLength);
  }

  function buildRoomJoin(roomId) {
    if (isUint32(roomId)) {
      const roomName = roomPathById.get(roomId) ?? '';
      const packet = encodeChatEnterRoomById({
        sequence: nextSeq(),
        roomId,
        roomName,
      });
      return new Uint8Array(packet.buffer, packet.byteOffset, packet.byteLength);
    }
    if (typeof roomId === 'string' && roomId.length > 0) {
      const existing = chatRooms.getRoom(roomId);
      const packet = existing && isUint32(existing.id)
        ? encodeChatEnterRoomById({ sequence: nextSeq(), roomId: existing.id, roomName: roomId })
        : encodeChatEnterRoom({ sequence: nextSeq(), roomName: roomId });
      return new Uint8Array(packet.buffer, packet.byteOffset, packet.byteLength);
    }
    throw new TypeError('roomId must be a uint32 room id or non-empty room path');
  }

  function buildWhoQuery(query = '') {
    const cleanQuery = String(query ?? '');
    const packet = encodeObjControllerMessage({
      flags: CM_FLAGS.SEND | CM_FLAGS.RELIABLE | CM_FLAGS.DEST_AUTH_SERVER,
      code: CM_CODES.CM_commandQueueEnqueue,
      target: playerId,
      value: 0,
      payload: {
        sequenceId: nextSeq(),
        commandHash: whoCommandHash,
        targetId: '0',
        params: cleanQuery,
      },
    });
    lastWhoQuery = cleanQuery;
    return new Uint8Array(packet.buffer, packet.byteOffset, packet.byteLength);
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('subscribe listener must be a function');
    }
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }

  function reset() {
    activePlanet = defaultPlanet;
    seq = 0;
    chatConnected = false;
    chatServerOnline = null;
    lastWhoQuery = null;
    chatLog = [];
    roomInvitations = [];
    pendingTickets = [];
    guildsById = new Map();
    roomPathById = new Map();
    stats = {
      packetsApplied: 0,
      packetsIgnored: 0,
      packetsInvalid: 0,
      messagesApplied: 0,
      lastMessageType: null,
    };

    galaxyModel = new GalaxyMapTravelModel(options.galaxy);
    planetMap = new PlanetMapModel({ planet: defaultPlanet });
    ticketTravel = new TicketTravelModel();
    missionBrowser = new MissionBrowserModel();
    questJournal = new QuestJournalModel({ clock });
    groupParty = new GroupPartyModel({ clock });
    guildRoster = new GuildRosterModel();
    chatRooms = new ChatRoomStateModel(options.chatRooms);
    chatVoice = new ChatVoiceStateModel(options.chatVoice);
    chatTabs = new ChatTabWindowModel();
    community = new CommunitySocialModel();
    gcwStatus = new GcwStatusModel({ clock });
    supportTickets = new SupportTicketModel(options.supportTickets);
    tutorialHolocron = new TutorialHolocronModel(options.tutorial);
    initDefaultTabs();
    notify();
  }

  return Object.freeze({
    applyPacket,
    applyMessage,
    buildChatSend,
    buildRoomJoin,
    buildWhoQuery,
    getSnapshot,
    subscribe,
    reset,
  });
}
