// Strict wire decoders and pure state store for SWG character, sheet, faction,
// collection server-first, money, edit, and character-lifecycle messages.
// All layouts are little-endian Archive streams matching GameNetworkMessage and
// AutoByteStream in the native C++ client sources.
import { opcode, Reader, LoginError } from '../login.js';
import { asBytes, readUtf16LE, readUtf8 } from './_bytes.js';

export const CHARACTER_MESSAGE_NAMES = Object.freeze([
  'CharacterSheetResponseMessage',
  'CharacterSheetResponseResLoc',
  'FactionResponseMessage',
  'CollectionServerFirstListResponse',
  'EditAppearanceMessage',
  'EditStatsMessage',
  'DeleteCharacterReplyMessage',
  'CharacterNameChanged',
  'CharacterChangedNormal',
  'CharacterChangedUnlocked',
  'PlayerMoneyResponse',
]);

export const CHARACTER_OPCODES = Object.freeze(
  Object.fromEntries(CHARACTER_MESSAGE_NAMES.map((name) => [name, opcode(name)])),
);

const OPCODE_TO_NAME = new Map(
  CHARACTER_MESSAGE_NAMES.map((name) => [CHARACTER_OPCODES[name], name]),
);

// DeleteCharacterReplyMessage::ResultCode (DeleteCharacterReplyMessage.h:23)
export const DELETE_CHARACTER_RESULT = Object.freeze({
  rc_OK: 0,
  rc_ALREADY_IN_PROGRESS: 1,
  rc_CLUSTER_DOWN: 2,
});

const DELETE_RESULT_NAMES = Object.freeze([
  'rc_OK',
  'rc_ALREADY_IN_PROGRESS',
  'rc_CLUSTER_DOWN',
]);

const MAX_COLLECTION_ENTRIES = 4096;
const MIN_COLLECTION_ENTRY_BYTES = 4 + 2 + 8 + 4; // int32 + strLen + NetworkId + wideLen
const MAX_SCENE_ID_LENGTH = 99; // char sceneId[100] in SwgCuiCharacterSheet.cpp:863
const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const RES_LOC_RE = /^\s*(\S+)\s+([+-]?\d+)\s+([+-]?\d+)\s+([+-]?\d+)(?:\s|$)/;

function protocolError() {
  return new LoginError('protocol');
}

function toBuffer(packet) {
  try {
    return asBytes(packet);
  } catch {
    throw protocolError();
  }
}

function readHeader(packet, expectedName, expectedMembers) {
  const buf = toBuffer(packet);
  const r = new Reader(buf);
  const memberCount = r.u16();
  const cmd = r.u32();
  const name = OPCODE_TO_NAME.get(cmd);
  if (expectedName !== undefined) {
    if (name !== expectedName || memberCount !== expectedMembers) {
      throw protocolError();
    }
  }
  return { r, buf, memberCount, cmd, name };
}

function assertExactEnd(r, buf) {
  if (r.pos !== buf.length) throw protocolError();
}

function readVector(r) {
  return { x: r.float(), y: r.float(), z: r.float() };
}

function readBoundedString(r) {
  const n = r.u16();
  const len = n === 65535 ? r.u32() : n;
  if (len > r.packet.length - r.pos) throw protocolError();
  return readUtf8(r.take(len));
}

function readBoundedWide(r) {
  const chars = r.u32();
  const byteLen = chars * 2;
  if (byteLen > r.packet.length - r.pos) throw protocolError();
  return readUtf16LE(r.take(byteLen));
}

function readBoundedArray(r, readItem, minItemBytes = 1, maxCount = 1024) {
  const count = r.u32();
  if (count > maxCount) throw protocolError();
  if (count * minItemBytes > r.packet.length - r.pos) throw protocolError();
  return Array.from({ length: count }, readItem);
}

function parseResidenceLocString(raw) {
  if (!raw) return null;
  const match = RES_LOC_RE.exec(raw);
  if (!match) return null;
  const planet = match[1];
  if (planet.length > MAX_SCENE_ID_LENGTH) return null;
  const x = Number(match[2]);
  const y = Number(match[3]);
  const z = Number(match[4]);
  if (
    !Number.isInteger(x) || x < INT32_MIN || x > INT32_MAX ||
    !Number.isInteger(y) || y < INT32_MIN || y > INT32_MAX ||
    !Number.isInteger(z) || z < INT32_MIN || z > INT32_MAX
  ) {
    return null;
  }
  return { planet, x, y, z };
}

function decodeCharacterSheetResponseMessage(r, buf, memberCount) {
  if (memberCount !== 12) throw protocolError();
  const bornDate = r.int();
  const played = r.int();
  const bindLoc = readVector(r);
  const bindPlanet = readBoundedString(r);
  const bankLoc = readVector(r);
  const bankPlanet = readBoundedString(r);
  const residenceLoc = readVector(r);
  const residencePlanet = readBoundedString(r);
  const citizensOf = readBoundedString(r);
  const spouseName = readBoundedWide(r);
  const lotsUsed = r.int();
  assertExactEnd(r, buf);
  return {
    type: 'CharacterSheetResponseMessage',
    opcode: CHARACTER_OPCODES.CharacterSheetResponseMessage,
    bornDate,
    played,
    bindLoc,
    bindPlanet,
    bankLoc,
    bankPlanet,
    residenceLoc,
    residencePlanet,
    citizensOf,
    spouseName,
    lotsUsed,
  };
}

function decodeCharacterSheetResponseResLoc(r, buf, memberCount) {
  if (memberCount !== 2) throw protocolError();
  const residenceLoc = readBoundedString(r);
  const citizensOf = readBoundedString(r);
  assertExactEnd(r, buf);
  return {
    type: 'CharacterSheetResponseResLoc',
    opcode: CHARACTER_OPCODES.CharacterSheetResponseResLoc,
    residenceLoc,
    citizensOf,
    parsedResidence: parseResidenceLocString(residenceLoc),
  };
}

function decodeFactionResponseMessage(r, buf, memberCount) {
  if (memberCount !== 6) throw protocolError();
  const rebel = r.int();
  const imperial = r.int();
  const criminal = r.int();
  const npcFactionNames = readBoundedArray(r, () => readBoundedString(r), 2, 1024);
  const npcFactionValues = readBoundedArray(r, () => r.float(), 4, 1024);
  assertExactEnd(r, buf);
  const npcFactions =
    npcFactionNames.length === npcFactionValues.length
      ? npcFactionNames.map((name, i) => ({ name, value: npcFactionValues[i] }))
      : null;
  return {
    type: 'FactionResponseMessage',
    opcode: CHARACTER_OPCODES.FactionResponseMessage,
    rebel,
    imperial,
    criminal,
    npcFactionNames,
    npcFactionValues,
    npcFactions,
  };
}

function decodeCollectionServerFirstListResponse(r, buf, memberCount) {
  if (memberCount !== 2) throw protocolError();
  const version = readBoundedString(r);
  const count = r.int(); // Archive::get(std::set<A>) reads signed int32
  if (count < 0 || count > MAX_COLLECTION_ENTRIES) throw protocolError();
  if (count * MIN_COLLECTION_ENTRY_BYTES > buf.length - r.pos) throw protocolError();
  const entries = new Array(count);
  for (let i = 0; i < count; i++) {
    const claimTime = r.int();
    const collectionName = readBoundedString(r);
    const claimantId = r.id();
    const claimantName = readBoundedWide(r);
    entries[i] = { claimTime, collectionName, claimantId, claimantName };
  }
  assertExactEnd(r, buf);
  return {
    type: 'CollectionServerFirstListResponse',
    opcode: CHARACTER_OPCODES.CollectionServerFirstListResponse,
    version,
    entries,
  };
}

function decodeEditAppearanceMessage(r, buf, memberCount) {
  if (memberCount !== 2) throw protocolError();
  const targetId = r.id();
  assertExactEnd(r, buf);
  return {
    type: 'EditAppearanceMessage',
    opcode: CHARACTER_OPCODES.EditAppearanceMessage,
    targetId,
  };
}

function decodeEditStatsMessage(r, buf, memberCount) {
  if (memberCount !== 2) throw protocolError();
  const targetId = r.id();
  assertExactEnd(r, buf);
  return {
    type: 'EditStatsMessage',
    opcode: CHARACTER_OPCODES.EditStatsMessage,
    targetId,
  };
}

function decodeDeleteCharacterReplyMessage(r, buf, memberCount) {
  if (memberCount !== 2) throw protocolError();
  const resultCode = r.int();
  assertExactEnd(r, buf);
  const resultName =
    resultCode >= 0 && resultCode < DELETE_RESULT_NAMES.length
      ? DELETE_RESULT_NAMES[resultCode]
      : 'Unknown';
  return {
    type: 'DeleteCharacterReplyMessage',
    opcode: CHARACTER_OPCODES.DeleteCharacterReplyMessage,
    resultCode,
    resultName,
    ok: resultCode === DELETE_CHARACTER_RESULT.rc_OK,
  };
}

function decodeCharacterNameChanged(r, buf, memberCount) {
  if (memberCount !== 2) throw protocolError();
  const clusterName = readBoundedString(r);
  const characterId = r.id();
  const newName = readBoundedWide(r);
  assertExactEnd(r, buf);
  return {
    type: 'CharacterNameChanged',
    opcode: CHARACTER_OPCODES.CharacterNameChanged,
    clusterName,
    characterId,
    newName,
  };
}

function decodeCharacterChangedNormal(r, buf, memberCount) {
  if (memberCount !== 2) throw protocolError();
  const clusterName = readBoundedString(r);
  const characterId = r.id();
  assertExactEnd(r, buf);
  return {
    type: 'CharacterChangedNormal',
    opcode: CHARACTER_OPCODES.CharacterChangedNormal,
    clusterName,
    characterId,
  };
}

function decodeCharacterChangedUnlocked(r, buf, memberCount) {
  if (memberCount !== 2) throw protocolError();
  const clusterName = readBoundedString(r);
  const characterId = r.id();
  assertExactEnd(r, buf);
  return {
    type: 'CharacterChangedUnlocked',
    opcode: CHARACTER_OPCODES.CharacterChangedUnlocked,
    clusterName,
    characterId,
  };
}

function decodePlayerMoneyResponse(r, buf, memberCount) {
  if (memberCount !== 3) throw protocolError();
  const cash = r.int();
  const bank = r.int();
  assertExactEnd(r, buf);
  return {
    type: 'PlayerMoneyResponse',
    opcode: CHARACTER_OPCODES.PlayerMoneyResponse,
    cash,
    bank,
  };
}

const DECODERS = {
  CharacterSheetResponseMessage: decodeCharacterSheetResponseMessage,
  CharacterSheetResponseResLoc: decodeCharacterSheetResponseResLoc,
  FactionResponseMessage: decodeFactionResponseMessage,
  CollectionServerFirstListResponse: decodeCollectionServerFirstListResponse,
  EditAppearanceMessage: decodeEditAppearanceMessage,
  EditStatsMessage: decodeEditStatsMessage,
  DeleteCharacterReplyMessage: decodeDeleteCharacterReplyMessage,
  CharacterNameChanged: decodeCharacterNameChanged,
  CharacterChangedNormal: decodeCharacterChangedNormal,
  CharacterChangedUnlocked: decodeCharacterChangedUnlocked,
  PlayerMoneyResponse: decodePlayerMoneyResponse,
};

export function parseCharacterSheetResponseMessage(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'CharacterSheetResponseMessage', 12);
  return decodeCharacterSheetResponseMessage(r, buf, memberCount);
}

export function parseCharacterSheetResponseResLoc(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'CharacterSheetResponseResLoc', 2);
  return decodeCharacterSheetResponseResLoc(r, buf, memberCount);
}

export function parseFactionResponseMessage(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'FactionResponseMessage', 6);
  return decodeFactionResponseMessage(r, buf, memberCount);
}

export function parseCollectionServerFirstListResponse(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'CollectionServerFirstListResponse', 2);
  return decodeCollectionServerFirstListResponse(r, buf, memberCount);
}

export function parseEditAppearanceMessage(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'EditAppearanceMessage', 2);
  return decodeEditAppearanceMessage(r, buf, memberCount);
}

export function parseEditStatsMessage(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'EditStatsMessage', 2);
  return decodeEditStatsMessage(r, buf, memberCount);
}

export function parseDeleteCharacterReplyMessage(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'DeleteCharacterReplyMessage', 2);
  return decodeDeleteCharacterReplyMessage(r, buf, memberCount);
}

export function parseCharacterNameChanged(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'CharacterNameChanged', 2);
  return decodeCharacterNameChanged(r, buf, memberCount);
}

export function parseCharacterChangedNormal(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'CharacterChangedNormal', 2);
  return decodeCharacterChangedNormal(r, buf, memberCount);
}

export function parseCharacterChangedUnlocked(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'CharacterChangedUnlocked', 2);
  return decodeCharacterChangedUnlocked(r, buf, memberCount);
}

export function parsePlayerMoneyResponse(packet) {
  const { r, buf, memberCount } = readHeader(packet, 'PlayerMoneyResponse', 3);
  return decodePlayerMoneyResponse(r, buf, memberCount);
}

export function parseCharacterMessage(packet) {
  const { r, buf, memberCount, name } = readHeader(packet);
  if (!name) return null;
  return DECODERS[name](r, buf, memberCount);
}

function cloneVector(v) {
  return v ? { x: v.x, y: v.y, z: v.z } : null;
}

function characterKey(clusterName, characterId) {
  return `${clusterName}\0${characterId}`;
}

export class CharacterStateStore {
  #sheet = null;
  #factions = null;
  #npcStandings = new Map();
  #collectionsVersion = null;
  #collectionsEntries = [];
  #collectionsByName = new Map();
  #money = null;
  #editAppearanceTarget = null;
  #editStatsTarget = null;
  #lastDeleteReply = null;
  #characters = new Map();

  reset() {
    this.#sheet = null;
    this.#factions = null;
    this.#npcStandings.clear();
    this.#collectionsVersion = null;
    this.#collectionsEntries = [];
    this.#collectionsByName.clear();
    this.#money = null;
    this.#editAppearanceTarget = null;
    this.#editStatsTarget = null;
    this.#lastDeleteReply = null;
    this.#characters.clear();
  }

  receive(packet) {
    const message = parseCharacterMessage(packet);
    if (!message) return null;
    this.apply(message);
    return message;
  }

  apply(message) {
    if (!message || typeof message !== 'object') return false;
    switch (message.type) {
      case 'CharacterSheetResponseMessage':
        this.#sheet = {
          bornDate: message.bornDate,
          played: message.played,
          bindLoc: cloneVector(message.bindLoc),
          bindPlanet: message.bindPlanet,
          bankLoc: cloneVector(message.bankLoc),
          bankPlanet: message.bankPlanet,
          residenceLoc: cloneVector(message.residenceLoc),
          residencePlanet: message.residencePlanet,
          citizensOf: message.citizensOf,
          spouseName: message.spouseName,
          lotsUsed: message.lotsUsed,
          residenceLocRaw: this.#sheet?.residenceLocRaw ?? null,
          parsedResidence: this.#sheet?.parsedResidence ?? null,
        };
        return true;

      case 'CharacterSheetResponseResLoc': {
        if (!this.#sheet) {
          this.#sheet = {
            bornDate: null,
            played: null,
            bindLoc: null,
            bindPlanet: null,
            bankLoc: null,
            bankPlanet: null,
            residenceLoc: null,
            residencePlanet: null,
            citizensOf: '',
            spouseName: '',
            lotsUsed: null,
            residenceLocRaw: null,
            parsedResidence: null,
          };
        }
        this.#sheet.residenceLocRaw = message.residenceLoc;
        const parsed = message.parsedResidence
          ? { ...message.parsedResidence }
          : parseResidenceLocString(message.residenceLoc);
        this.#sheet.parsedResidence = parsed;
        if (parsed) {
          this.#sheet.citizensOf = message.citizensOf;
          this.#sheet.residencePlanet = parsed.planet;
          this.#sheet.residenceLoc = { x: parsed.x, y: parsed.y, z: parsed.z };
        }
        return true;
      }

      case 'FactionResponseMessage': {
        // Matches SwgCuiCharacterSheet.cpp:757 — only replace NPC faction
        // standings when the name and value vectors have equal length.
        if (
          Array.isArray(message.npcFactionNames) &&
          Array.isArray(message.npcFactionValues) &&
          message.npcFactionNames.length === message.npcFactionValues.length
        ) {
          for (let i = 0; i < message.npcFactionNames.length; i++) {
            if (!Object.hasOwn(message.npcFactionNames, i) || !Object.hasOwn(message.npcFactionValues, i)) {
              return false;
            }
          }
          this.#npcStandings.clear();
          for (let i = 0; i < message.npcFactionNames.length; i++) {
            this.#npcStandings.set(message.npcFactionNames[i], message.npcFactionValues[i]);
          }
        }
        this.#factions = {
          rebel: message.rebel,
          imperial: message.imperial,
          criminal: message.criminal,
        };
        return true;
      }

      case 'CollectionServerFirstListResponse': {
        this.#collectionsVersion = message.version;
        const entries = [];
        if (Array.isArray(message.entries)) {
          for (let i = 0; i < message.entries.length; i++) {
            if (!Object.hasOwn(message.entries, i)) continue;
            const entry = message.entries[i];
            if (!entry || typeof entry !== 'object') continue;
            entries.push({
              claimTime: entry.claimTime,
              collectionName: entry.collectionName,
              claimantId: entry.claimantId,
              claimantName: entry.claimantName,
            });
          }
        }
        this.#collectionsEntries = entries;
        this.#collectionsByName.clear();
        for (const entry of this.#collectionsEntries) {
          this.#collectionsByName.set(entry.collectionName, entry);
        }
        return true;
      }

      case 'EditAppearanceMessage':
        this.#editAppearanceTarget = message.targetId;
        return true;

      case 'EditStatsMessage':
        this.#editStatsTarget = message.targetId;
        return true;

      case 'DeleteCharacterReplyMessage':
        this.#lastDeleteReply = {
          resultCode: message.resultCode,
          resultName: message.resultName,
          ok: message.ok,
        };
        return true;

      case 'CharacterNameChanged': {
        const key = characterKey(message.clusterName, message.characterId);
        const existing = this.#characters.get(key) ?? {
          clusterName: message.clusterName,
          characterId: message.characterId,
          name: null,
          characterType: null,
        };
        existing.name = message.newName;
        this.#characters.set(key, existing);
        return true;
      }

      case 'CharacterChangedNormal': {
        const key = characterKey(message.clusterName, message.characterId);
        const existing = this.#characters.get(key) ?? {
          clusterName: message.clusterName,
          characterId: message.characterId,
          name: null,
          characterType: null,
        };
        existing.characterType = 'Normal';
        this.#characters.set(key, existing);
        return true;
      }

      case 'CharacterChangedUnlocked': {
        const key = characterKey(message.clusterName, message.characterId);
        const existing = this.#characters.get(key) ?? {
          clusterName: message.clusterName,
          characterId: message.characterId,
          name: null,
          characterType: null,
        };
        existing.characterType = 'Jedi';
        this.#characters.set(key, existing);
        return true;
      }

      case 'PlayerMoneyResponse':
        this.#money = {
          cash: message.cash,
          bank: message.bank,
        };
        return true;

      default:
        return false;
    }
  }

  getFactionStanding(name) {
    return this.#npcStandings.get(name);
  }

  getServerFirst(collectionName) {
    const entry = this.#collectionsByName.get(collectionName);
    return entry ? { ...entry } : null;
  }

  getCharacter(clusterName, characterId) {
    const entry = this.#characters.get(characterKey(clusterName, characterId));
    return entry ? { ...entry } : null;
  }

  clearEdits() {
    this.#editAppearanceTarget = null;
    this.#editStatsTarget = null;
  }

  snapshot() {
    return {
      sheet: this.#sheet
        ? {
            ...this.#sheet,
            bindLoc: cloneVector(this.#sheet.bindLoc),
            bankLoc: cloneVector(this.#sheet.bankLoc),
            residenceLoc: cloneVector(this.#sheet.residenceLoc),
            parsedResidence: this.#sheet.parsedResidence
              ? { ...this.#sheet.parsedResidence }
              : null,
          }
        : null,
      factions: this.#factions
        ? {
            ...this.#factions,
            npc: Array.from(this.#npcStandings, ([name, value]) => ({ name, value })),
          }
        : null,
      collections:
        this.#collectionsVersion !== null
          ? {
              version: this.#collectionsVersion,
              entries: this.#collectionsEntries.map((entry) => ({ ...entry })),
            }
          : null,
      money: this.#money ? { ...this.#money } : null,
      edits: {
        appearanceTargetId: this.#editAppearanceTarget,
        statsTargetId: this.#editStatsTarget,
      },
      lastDeleteReply: this.#lastDeleteReply ? { ...this.#lastDeleteReply } : null,
      characters: Array.from(this.#characters.values(), (entry) => ({ ...entry })),
    };
  }
}
