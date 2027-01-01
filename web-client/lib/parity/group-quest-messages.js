// Customer Service ticket, comment, category, and knowledge base wire codecs
// plus a pure SupportTicketModel.
// Derived strictly from the C++ message and archive definitions under:
//   engine/shared/library/sharedNetworkMessages/src/shared/customerService/
//   external/ours/library/archive/src/shared/Archive.h
//   external/ours/library/archive/src/shared/AutoByteStream.h
//   external/ours/library/unicodeArchive/src/shared/UnicodeArchive.cpp
//
// Browser/Node-safe ESM: imports opcode, Reader, LoginError from ../login.js and _bytes.js.
// Client-to-server encoders produce Uint8Array via DataView/TextEncoder with zero
// Node built-in or Buffer dependencies.
import { opcode, Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encU8,
  encU16LE,
  encU32LE,
  writeUtf16LE,
  writeUtf8,
} from './_bytes.js';

const MAX_ARRAY_LEN = 4096;
const MAX_CATEGORY_DEPTH = 16;
const MAX_TOTAL_CATEGORIES = 4096;
const MAX_ENCODE_STRING_BYTES = 65536;
const MAX_ENCODE_WIDE_CHARS = 32768;

export const GROUP_QUEST_MESSAGE_NAMES = Object.freeze([
  'RequestCategoriesMessage',
  'RequestCategoriesResponseMessage',
  'CreateTicketMessage',
  'CreateTicketResponseMessage',
  'CancelTicketMessage',
  'CancelTicketResponseMessage',
  'AppendCommentMessage',
  'AppendCommentResponseMessage',
  'GetTicketsMessage',
  'GetTicketsResponseMessage',
  'GetCommentsMessage',
  'GetCommentsResponseMessage',
  'NewTicketActivityMessage',
  'NewTicketActivityResponseMessage',
  'SearchKnowledgeBaseMessage',
  'SearchKnowledgeBaseResponseMessage',
  'GetArticleMessage',
  'GetArticleResponseMessage',
]);

const OPCODES = Object.freeze(
  Object.fromEntries(GROUP_QUEST_MESSAGE_NAMES.map((name) => [name, opcode(name)])),
);

const NAME_BY_OPCODE = new Map(GROUP_QUEST_MESSAGE_NAMES.map((name) => [OPCODES[name], name]));

function protocolError() {
  return new LoginError('protocol');
}

function invalidMessageError() {
  return new LoginError('invalidMessage');
}

function requireObject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalidMessageError();
  return input;
}

function optionalObject(input) {
  if (input === undefined) return {};
  return requireObject(input);
}

function positiveIntOption(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function isByteArray(value) {
  return value instanceof Uint8Array;
}

function toBuffer(packet) {
  try {
    return asBytes(packet);
  } catch {
    throw protocolError();
  }
}

function openMessage(packet, expectedName, expectedMembers) {
  const buf = toBuffer(packet);
  if (buf.length < 6) throw protocolError();
  const r = new Reader(buf);
  const memberCount = r.u16();
  const command = r.u32();
  if (command !== OPCODES[expectedName] || memberCount !== expectedMembers) {
    throw protocolError();
  }
  return r;
}

function ensureEnd(r) {
  if (r.pos !== r.packet.length) throw protocolError();
}

function remaining(r) {
  return r.packet.length - r.pos;
}

function readBool(r) {
  const value = r.byte();
  if (value > 1) throw protocolError();
  return value === 1;
}

function readI16(r) {
  const bytes = r.take(2);
  const raw = bytes[0] | (bytes[1] << 8);
  return raw >= 0x8000 ? raw - 0x10000 : raw;
}

function readUnsignedCount(r, maxCount, minItemBytes = 1) {
  const count = r.u32();
  if (count > maxCount || count > Math.floor(remaining(r) / minItemBytes)) {
    throw protocolError();
  }
  return count;
}

function readSignedCount(r, maxCount, minItemBytes = 1) {
  const count = r.int();
  if (count < 0 || count > maxCount || count > Math.floor(remaining(r) / minItemBytes)) {
    throw protocolError();
  }
  return count;
}

function readArray(r, readItem, maxCount = MAX_ARRAY_LEN, minItemBytes = 1) {
  const count = readUnsignedCount(r, maxCount, minItemBytes);
  const out = new Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = readItem(r);
  }
  return out;
}

// Pure Uint8Array/DataView encoder helpers for GameNetworkMessage payloads.
class Writer {
  #chunks = [];
  #total = 0;

  u8(value) {
    this.#push(encU8(value & 0xff));
  }

  bool(value) {
    if (typeof value !== 'boolean') throw invalidMessageError();
    this.u8(value ? 1 : 0);
  }

  u16(value) {
    if (!Number.isInteger(value) || value < 0 || value > 0xffff) throw invalidMessageError();
    this.#push(encU16LE(value));
  }

  u32(value) {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw invalidMessageError();
    this.#push(encU32LE(value));
  }

  text(value) {
    if (typeof value !== 'string' || value.length > MAX_ENCODE_STRING_BYTES) {
      throw invalidMessageError();
    }
    if (typeof value.isWellFormed === 'function' && !value.isWellFormed()) {
      throw invalidMessageError();
    }
    const bytes = writeUtf8(value);
    if (bytes.length > MAX_ENCODE_STRING_BYTES) throw invalidMessageError();
    if (bytes.length < 65535) {
      this.u16(bytes.length);
    } else {
      this.u16(65535);
      this.u32(bytes.length);
    }
    this.#push(bytes);
  }

  wide(value) {
    if (typeof value !== 'string' || value.length > MAX_ENCODE_WIDE_CHARS) {
      throw invalidMessageError();
    }
    if (typeof value.isWellFormed === 'function' && !value.isWellFormed()) {
      throw invalidMessageError();
    }
    this.u32(value.length);
    if (value.length === 0) return;
    this.#push(writeUtf16LE(value));
  }

  #push(chunk) {
    this.#chunks.push(chunk);
    this.#total += chunk.length;
  }

  finish() {
    return concatBytes(this.#chunks);
  }
}

function encodeMessage(name, fieldCount, writeFields) {
  const w = new Writer();
  w.u16(fieldCount + 1); // GameNetworkMessage includes cmd opcode in member count.
  w.u32(OPCODES[name]);
  writeFields(w);
  return w.finish();
}

function validateU32(value, fallback) {
  const resolved = value === undefined ? fallback : value;
  if (!Number.isInteger(resolved) || resolved < 0 || resolved > 0xffffffff) {
    throw invalidMessageError();
  }
  return resolved;
}

// Minimum serialized CustomerServiceCategory size:
//   categoryName(4) + categoryId(4) + subSize(4) + isBugType(1) + isServiceType(1) = 14 bytes.
const MIN_CATEGORY_BYTES = 14;

function readCategory(r, depth, budget) {
  if (depth > MAX_CATEGORY_DEPTH) throw protocolError();
  budget.count += 1;
  if (budget.count > MAX_TOTAL_CATEGORIES) throw protocolError();

  const categoryName = r.wide();
  const categoryId = r.int();
  const subCount = readSignedCount(r, MAX_TOTAL_CATEGORIES, MIN_CATEGORY_BYTES);
  const subCategories = new Array(subCount);
  for (let i = 0; i < subCount; i += 1) {
    subCategories[i] = readCategory(r, depth + 1, budget);
  }
  const isBugType = readBool(r);
  const isServiceType = readBool(r);

  return {
    categoryName,
    categoryId,
    subCategories,
    isBugType,
    isServiceType,
  };
}

// RequestCategoriesMessage.{h,cpp} — Members (2): cmd, m_language.
export function encodeRequestCategoriesMessage(input) {
  const { language = '' } = optionalObject(input);
  return encodeMessage('RequestCategoriesMessage', 1, (w) => {
    w.text(language);
  });
}

export function parseRequestCategoriesMessage(packet) {
  const r = openMessage(packet, 'RequestCategoriesMessage', 2);
  const language = r.text();
  ensureEnd(r);
  return { type: 'RequestCategoriesMessage', language };
}

// RequestCategoriesResponseMessage.{h,cpp} — Members (3): cmd, m_result, m_categories.
export function parseRequestCategoriesResponseMessage(packet) {
  const r = openMessage(packet, 'RequestCategoriesResponseMessage', 3);
  const result = r.int();
  const budget = { count: 0 };
  const categories = readArray(
    r,
    (reader) => readCategory(reader, 0, budget),
    MAX_TOTAL_CATEGORIES,
    MIN_CATEGORY_BYTES,
  );
  ensureEnd(r);
  return {
    type: 'RequestCategoriesResponseMessage',
    result,
    categories,
  };
}

// CreateTicketMessage.{h,cpp} — Members (10): cmd, m_characterName, m_category,
//   m_subCategory, m_details, m_hiddenDetails, m_harassingPlayerName, m_language,
//   m_stationId, m_isBug.
export function encodeCreateTicketMessage(input) {
  const {
    characterName,
    category,
    subCategory = 0,
    details = '',
    hiddenDetails = '',
    harassingPlayerName = '',
    language = '',
    stationId = 0,
    isBug = false,
  } = requireObject(input);
  return encodeMessage('CreateTicketMessage', 9, (w) => {
    w.text(characterName);
    w.u32(validateU32(category));
    w.u32(validateU32(subCategory, 0));
    w.wide(details);
    w.wide(hiddenDetails);
    w.wide(harassingPlayerName);
    w.text(language);
    w.u32(validateU32(stationId, 0));
    w.bool(isBug);
  });
}

export function parseCreateTicketMessage(packet) {
  const r = openMessage(packet, 'CreateTicketMessage', 10);
  const characterName = r.text();
  const category = r.u32();
  const subCategory = r.u32();
  const details = r.wide();
  const hiddenDetails = r.wide();
  const harassingPlayerName = r.wide();
  const language = r.text();
  const stationId = r.u32();
  const isBug = readBool(r);
  ensureEnd(r);
  return {
    type: 'CreateTicketMessage',
    characterName,
    category,
    subCategory,
    details,
    hiddenDetails,
    harassingPlayerName,
    language,
    stationId,
    isBug,
  };
}

// CreateTicketResponseMessage.{h,cpp} — Members (3): cmd, m_result, m_ticketId.
export function parseCreateTicketResponseMessage(packet) {
  const r = openMessage(packet, 'CreateTicketResponseMessage', 3);
  const result = r.int();
  const ticketId = r.u32();
  ensureEnd(r);
  return {
    type: 'CreateTicketResponseMessage',
    result,
    ticketId,
  };
}

// CancelTicketMessage.{h,cpp} — Members (4): cmd, m_ticketId, m_comment, m_stationId.
export function encodeCancelTicketMessage(input) {
  const { ticketId, comment = '', stationId = 0 } = requireObject(input);
  return encodeMessage('CancelTicketMessage', 3, (w) => {
    w.u32(validateU32(ticketId));
    w.wide(comment);
    w.u32(validateU32(stationId, 0));
  });
}

export function parseCancelTicketMessage(packet) {
  const r = openMessage(packet, 'CancelTicketMessage', 4);
  const ticketId = r.u32();
  const comment = r.wide();
  const stationId = r.u32();
  ensureEnd(r);
  return {
    type: 'CancelTicketMessage',
    ticketId,
    comment,
    stationId,
  };
}

// CancelTicketResponseMessage.{h,cpp} — Members (3): cmd, m_result, m_ticketId.
export function parseCancelTicketResponseMessage(packet) {
  const r = openMessage(packet, 'CancelTicketResponseMessage', 3);
  const result = r.int();
  const ticketId = r.u32();
  ensureEnd(r);
  return {
    type: 'CancelTicketResponseMessage',
    result,
    ticketId,
  };
}

// AppendCommentMessage.{h,cpp} — Members (5): cmd, m_ticketId, m_characterName,
//   m_comment, m_stationId.
export function encodeAppendCommentMessage(input) {
  const {
    ticketId,
    characterName,
    comment = '',
    stationId = 0,
  } = requireObject(input);
  return encodeMessage('AppendCommentMessage', 4, (w) => {
    w.u32(validateU32(ticketId));
    w.text(characterName);
    w.wide(comment);
    w.u32(validateU32(stationId, 0));
  });
}

export function parseAppendCommentMessage(packet) {
  const r = openMessage(packet, 'AppendCommentMessage', 5);
  const ticketId = r.u32();
  const characterName = r.text();
  const comment = r.wide();
  const stationId = r.u32();
  ensureEnd(r);
  return {
    type: 'AppendCommentMessage',
    ticketId,
    characterName,
    comment,
    stationId,
  };
}

// AppendCommentResponseMessage.{h,cpp} — Members (3): cmd, m_result, m_ticketId.
export function parseAppendCommentResponseMessage(packet) {
  const r = openMessage(packet, 'AppendCommentResponseMessage', 3);
  const result = r.int();
  const ticketId = r.u32();
  ensureEnd(r);
  return {
    type: 'AppendCommentResponseMessage',
    result,
    ticketId,
  };
}

// GetTicketsMessage.{h,cpp} — Members (4): cmd, m_start, m_count, m_stationId.
export function encodeGetTicketsMessage(input) {
  const { start = 0, count = 20, stationId = 0 } = optionalObject(input);
  return encodeMessage('GetTicketsMessage', 3, (w) => {
    w.u32(validateU32(start, 0));
    w.u32(validateU32(count, 20));
    w.u32(validateU32(stationId, 0));
  });
}

export function parseGetTicketsMessage(packet) {
  const r = openMessage(packet, 'GetTicketsMessage', 4);
  const start = r.u32();
  const count = r.u32();
  const stationId = r.u32();
  ensureEnd(r);
  return {
    type: 'GetTicketsMessage',
    start,
    count,
    stationId,
  };
}

// Minimum CustomerServiceTicket size:
//   categoryId(4) + subCategoryId(4) + characterNameLen(2) + detailsLen(4) +
//   languageLen(2) + ticketId(4) + modifiedDate(8) + read(1) + closed(1) = 30 bytes.
const MIN_TICKET_BYTES = 30;

// GetTicketsResponseMessage.{h,cpp} — Members (4): cmd, m_result, m_totalNumTickets, m_tickets.
// CustomerServiceTicketArchive.cpp order: categoryId, subCategoryId, characterName,
//   details, language, ticketId, modifiedDate(int64), read(bool), closed(bool).
export function parseGetTicketsResponseMessage(packet) {
  const r = openMessage(packet, 'GetTicketsResponseMessage', 4);
  const result = r.int();
  const totalNumTickets = r.u32();
  const tickets = readArray(
    r,
    (reader) => ({
      categoryId: reader.u32(),
      subCategoryId: reader.u32(),
      characterName: reader.text(),
      details: reader.wide(),
      language: reader.text(),
      ticketId: reader.u32(),
      modifiedDate: reader.id(),
      read: readBool(reader),
      closed: readBool(reader),
    }),
    MAX_ARRAY_LEN,
    MIN_TICKET_BYTES,
  );
  ensureEnd(r);
  return {
    type: 'GetTicketsResponseMessage',
    result,
    totalNumTickets,
    tickets,
  };
}

// GetCommentsMessage.{h,cpp} — Members (2): cmd, m_ticketId.
export function encodeGetCommentsMessage(input) {
  const { ticketId } = requireObject(input);
  return encodeMessage('GetCommentsMessage', 1, (w) => {
    w.u32(validateU32(ticketId));
  });
}

export function parseGetCommentsMessage(packet) {
  const r = openMessage(packet, 'GetCommentsMessage', 2);
  const ticketId = r.u32();
  ensureEnd(r);
  return {
    type: 'GetCommentsMessage',
    ticketId,
  };
}

// Minimum CustomerServiceComment size:
//   ticketId(4) + commentId(4) + fromCsr(1) + commentLen(4) + commentorNameLen(2) = 15 bytes.
const MIN_COMMENT_BYTES = 15;

// GetCommentsResponseMessage.{h,cpp} — Members (3): cmd, m_result, m_comments.
// CustomerServiceCommentArchive.cpp order: ticketId, commentId, fromCsr(bool),
//   comment(wide), commentorName(string).
export function parseGetCommentsResponseMessage(packet) {
  const r = openMessage(packet, 'GetCommentsResponseMessage', 3);
  const result = r.int();
  const comments = readArray(
    r,
    (reader) => ({
      ticketId: reader.u32(),
      commentId: reader.u32(),
      fromCsr: readBool(reader),
      comment: reader.wide(),
      commentorName: reader.text(),
    }),
    MAX_ARRAY_LEN,
    MIN_COMMENT_BYTES,
  );
  ensureEnd(r);
  return {
    type: 'GetCommentsResponseMessage',
    result,
    comments,
  };
}

// NewTicketActivityMessage.{h,cpp} — Members (2): cmd, m_stationId.
export function encodeNewTicketActivityMessage(input) {
  const { stationId = 0 } = optionalObject(input);
  return encodeMessage('NewTicketActivityMessage', 1, (w) => {
    w.u32(validateU32(stationId, 0));
  });
}

export function parseNewTicketActivityMessage(packet) {
  const r = openMessage(packet, 'NewTicketActivityMessage', 2);
  const stationId = r.u32();
  ensureEnd(r);
  return {
    type: 'NewTicketActivityMessage',
    stationId,
  };
}

// NewTicketActivityResponseMessage.{h,cpp} — Members (3): cmd, m_newActivity, m_ticketCount.
export function parseNewTicketActivityResponseMessage(packet) {
  const r = openMessage(packet, 'NewTicketActivityResponseMessage', 3);
  const newActivity = readBool(r);
  const ticketCount = r.u32();
  ensureEnd(r);
  return {
    type: 'NewTicketActivityResponseMessage',
    newActivity,
    ticketCount,
  };
}

// SearchKnowledgeBaseMessage.{h,cpp} — Members (3): cmd, m_searchString, m_language.
export function encodeSearchKnowledgeBaseMessage(input) {
  const { searchString = '', language = '' } = optionalObject(input);
  return encodeMessage('SearchKnowledgeBaseMessage', 2, (w) => {
    w.wide(searchString);
    w.text(language);
  });
}

export function parseSearchKnowledgeBaseMessage(packet) {
  const r = openMessage(packet, 'SearchKnowledgeBaseMessage', 3);
  const searchString = r.wide();
  const language = r.text();
  ensureEnd(r);
  return {
    type: 'SearchKnowledgeBaseMessage',
    searchString,
    language,
  };
}

// Minimum CustomerServiceSearchResult size:
//   titleLen(4) + idLen(2) + matchPercent(2) = 8 bytes.
const MIN_SEARCH_RESULT_BYTES = 8;

// SearchKnowledgeBaseResponseMessage.{h,cpp} — Members (3): cmd, m_result, m_searchResults.
// CustomerServiceSearchResultArchive.cpp order: title(wide), id(string), matchPercent(int16).
export function parseSearchKnowledgeBaseResponseMessage(packet) {
  const r = openMessage(packet, 'SearchKnowledgeBaseResponseMessage', 3);
  const result = r.int();
  const searchResults = readArray(
    r,
    (reader) => ({
      title: reader.wide(),
      id: reader.text(),
      matchPercent: readI16(reader),
    }),
    MAX_ARRAY_LEN,
    MIN_SEARCH_RESULT_BYTES,
  );
  ensureEnd(r);
  return {
    type: 'SearchKnowledgeBaseResponseMessage',
    result,
    searchResults,
  };
}

// GetArticleMessage.{h,cpp} — Members (3): cmd, m_id, m_language.
export function encodeGetArticleMessage(input) {
  const { id, language = '' } = requireObject(input);
  return encodeMessage('GetArticleMessage', 2, (w) => {
    w.text(id);
    w.text(language);
  });
}

export function parseGetArticleMessage(packet) {
  const r = openMessage(packet, 'GetArticleMessage', 3);
  const id = r.text();
  const language = r.text();
  ensureEnd(r);
  return {
    type: 'GetArticleMessage',
    id,
    language,
  };
}

// GetArticleResponseMessage.{h,cpp} — Members (3): cmd, m_result, m_article.
export function parseGetArticleResponseMessage(packet) {
  const r = openMessage(packet, 'GetArticleResponseMessage', 3);
  const result = r.int();
  const article = r.wide();
  ensureEnd(r);
  return {
    type: 'GetArticleResponseMessage',
    result,
    article,
  };
}

const PARSERS = new Map([
  ['RequestCategoriesMessage', parseRequestCategoriesMessage],
  ['RequestCategoriesResponseMessage', parseRequestCategoriesResponseMessage],
  ['CreateTicketMessage', parseCreateTicketMessage],
  ['CreateTicketResponseMessage', parseCreateTicketResponseMessage],
  ['CancelTicketMessage', parseCancelTicketMessage],
  ['CancelTicketResponseMessage', parseCancelTicketResponseMessage],
  ['AppendCommentMessage', parseAppendCommentMessage],
  ['AppendCommentResponseMessage', parseAppendCommentResponseMessage],
  ['GetTicketsMessage', parseGetTicketsMessage],
  ['GetTicketsResponseMessage', parseGetTicketsResponseMessage],
  ['GetCommentsMessage', parseGetCommentsMessage],
  ['GetCommentsResponseMessage', parseGetCommentsResponseMessage],
  ['NewTicketActivityMessage', parseNewTicketActivityMessage],
  ['NewTicketActivityResponseMessage', parseNewTicketActivityResponseMessage],
  ['SearchKnowledgeBaseMessage', parseSearchKnowledgeBaseMessage],
  ['SearchKnowledgeBaseResponseMessage', parseSearchKnowledgeBaseResponseMessage],
  ['GetArticleMessage', parseGetArticleMessage],
  ['GetArticleResponseMessage', parseGetArticleResponseMessage],
]);

// Dispatch any CS/support message; returns undefined for unrecognized opcodes
// and throws LoginError('protocol') on malformed packets.
export function parseGroupQuestMessage(packet) {
  const buf = toBuffer(packet);
  if (buf.length < 6) throw protocolError();
  const r = new Reader(buf);
  r.u16();
  const command = r.u32();
  const name = NAME_BY_OPCODE.get(command);
  if (!name) return undefined;
  return PARSERS.get(name)(buf);
}

function compareText(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function cloneCategory(category, depth = 0, budget = { count: 0 }) {
  if (depth > MAX_CATEGORY_DEPTH || !category || typeof category !== 'object' || !Array.isArray(category.subCategories)) {
    throw protocolError();
  }
  if (++budget.count > MAX_TOTAL_CATEGORIES) {
    throw protocolError();
  }
  const subCategories = new Array(category.subCategories.length);
  for (let i = 0; i < category.subCategories.length; i += 1) {
    if (!Object.hasOwn(category.subCategories, i)) throw protocolError();
    subCategories[i] = cloneCategory(category.subCategories[i], depth + 1, budget);
  }
  return {
    categoryName: category.categoryName,
    categoryId: category.categoryId,
    subCategories,
    isBugType: category.isBugType,
    isServiceType: category.isServiceType,
  };
}

function findCategoryInTree(categories, categoryId, depth = 0) {
  if (depth > MAX_CATEGORY_DEPTH) return undefined;
  for (const cat of categories) {
    if (cat.categoryId === categoryId) return cat;
    const nested = findCategoryInTree(cat.subCategories, categoryId, depth + 1);
    if (nested) return nested;
  }
  return undefined;
}

function safeBigInt(value) {
  try {
    return typeof value === 'bigint' ? value : BigInt(value);
  } catch {
    return 0n;
  }
}

// Pure client-side state model for Customer Service categories, tickets,
// comments, activity badges, knowledge base search results, and articles.
export class SupportTicketModel {
  #categories = [];
  #ticketsById = new Map();
  #totalNumTickets = 0;
  #commentsByTicket = new Map();
  #newActivity = false;
  #activityTicketCount = 0;
  #searchResults = [];
  #article = null;
  #lastResponses = new Map();
  #maxTickets;
  #maxCommentTickets;
  #maxCommentsPerTicket;

  constructor(options) {
    const opts = options && typeof options === 'object' ? options : {};
    this.#maxTickets = positiveIntOption(opts.maxTickets, 1024);
    this.#maxCommentTickets = positiveIntOption(opts.maxCommentTickets, 1024);
    this.#maxCommentsPerTicket = positiveIntOption(opts.maxCommentsPerTicket, 1024);
    this.reset();
  }

  reset() {
    this.#categories = [];
    this.#ticketsById = new Map();
    this.#totalNumTickets = 0;
    this.#commentsByTicket = new Map();
    this.#newActivity = false;
    this.#activityTicketCount = 0;
    this.#searchResults = [];
    this.#article = null;
    this.#lastResponses = new Map();
  }

  applyPacket(packet) {
    const message = parseGroupQuestMessage(packet);
    if (!message) return undefined;
    this.apply(message);
    return message;
  }

  apply(message) {
    if (!message || typeof message.type !== 'string') throw protocolError();
    switch (message.type) {
      case 'RequestCategoriesResponseMessage':
        if (message.result === 0 && !Array.isArray(message.categories)) throw protocolError();
        this.#lastResponses.set('categories', { result: message.result });
        if (message.result === 0) {
          const budget = { count: 0 };
          const nextCategories = new Array(message.categories.length);
          for (let i = 0; i < message.categories.length; i += 1) {
            if (!Object.hasOwn(message.categories, i)) throw protocolError();
            nextCategories[i] = cloneCategory(message.categories[i], 0, budget);
          }
          this.#categories = nextCategories;
        }
        return true;

      case 'CreateTicketResponseMessage':
        this.#lastResponses.set('create', { ...message });
        return true;

      case 'CancelTicketResponseMessage':
        this.#lastResponses.set('cancel', { ...message });
        if (message.result === 0) {
          const existing = this.#ticketsById.get(message.ticketId);
          if (existing) existing.closed = true;
        }
        return true;

      case 'AppendCommentResponseMessage':
        this.#lastResponses.set('appendComment', { ...message });
        return true;

      case 'GetTicketsResponseMessage':
        if (message.result === 0 && !Array.isArray(message.tickets)) throw protocolError();
        this.#lastResponses.set('tickets', {
          result: message.result,
          totalNumTickets: message.totalNumTickets,
        });
        if (message.result === 0) {
          this.#totalNumTickets = message.totalNumTickets;
          const next = new Map();
          for (let i = 0; i < message.tickets.length; i += 1) {
            if (!Object.hasOwn(message.tickets, i)) throw protocolError();
            const ticket = message.tickets[i];
            if (!ticket || typeof ticket !== 'object') throw protocolError();
            if (!next.has(ticket.ticketId) && next.size >= this.#maxTickets) {
              next.delete(next.keys().next().value);
            }
            next.set(ticket.ticketId, { ...ticket });
          }
          this.#ticketsById = next;
          // Prune orphan comment caches for tickets no longer present.
          for (const ticketId of this.#commentsByTicket.keys()) {
            if (!this.#ticketsById.has(ticketId)) {
              this.#commentsByTicket.delete(ticketId);
            }
          }
        }
        return true;

      case 'GetCommentsResponseMessage':
        if (message.result === 0 && !Array.isArray(message.comments)) throw protocolError();
        this.#lastResponses.set('comments', { result: message.result });
        if (message.result === 0) {
          const grouped = new Map();
          for (let i = 0; i < message.comments.length; i += 1) {
            if (!Object.hasOwn(message.comments, i)) throw protocolError();
            const comment = message.comments[i];
            if (!comment || typeof comment !== 'object') throw protocolError();
            if (!grouped.has(comment.ticketId)) grouped.set(comment.ticketId, []);
            const bucket = grouped.get(comment.ticketId);
            if (bucket.length < this.#maxCommentsPerTicket) bucket.push({ ...comment });
          }
          for (const [ticketId, list] of grouped) {
            list.sort((a, b) => a.commentId - b.commentId);
            this.#commentsByTicket.delete(ticketId);
            this.#commentsByTicket.set(ticketId, list);
            while (this.#commentsByTicket.size > this.#maxCommentTickets) {
              this.#commentsByTicket.delete(this.#commentsByTicket.keys().next().value);
            }
          }
        }
        return true;

      case 'NewTicketActivityResponseMessage':
        this.#newActivity = message.newActivity;
        this.#activityTicketCount = message.ticketCount;
        return true;

      case 'SearchKnowledgeBaseResponseMessage':
        if (message.result === 0 && !Array.isArray(message.searchResults)) throw protocolError();
        this.#lastResponses.set('search', { result: message.result });
        if (message.result === 0) {
          const results = new Array(message.searchResults.length);
          for (let i = 0; i < message.searchResults.length; i += 1) {
            if (!Object.hasOwn(message.searchResults, i)) throw protocolError();
            const entry = message.searchResults[i];
            if (!entry || typeof entry !== 'object') throw protocolError();
            results[i] = { ...entry };
          }
          this.#searchResults = results
            .sort(
              (a, b) =>
                b.matchPercent - a.matchPercent ||
                compareText(a.title, b.title) ||
                compareText(a.id, b.id),
            );
        }
        return true;

      case 'GetArticleResponseMessage':
        this.#lastResponses.set('article', { result: message.result });
        this.#article = message.result === 0 ? message.article : null;
        return true;

      default:
        return false;
    }
  }

  getCategories() {
    const budget = { count: 0 };
    return this.#categories.map((cat) => cloneCategory(cat, 0, budget));
  }

  findCategory(categoryId) {
    const found = findCategoryInTree(this.#categories, categoryId);
    return found ? cloneCategory(found) : undefined;
  }

  getTicket(ticketId) {
    const ticket = this.#ticketsById.get(ticketId);
    return ticket ? { ...ticket } : undefined;
  }

  getTickets(options) {
    const { includeClosed = true, unreadOnly = false } = options && typeof options === 'object' ? options : {};
    const out = [];
    for (const ticket of this.#ticketsById.values()) {
      if (!includeClosed && ticket.closed) continue;
      if (unreadOnly && ticket.read) continue;
      out.push({ ...ticket });
    }
    out.sort((a, b) => {
      const da = safeBigInt(a.modifiedDate);
      const db = safeBigInt(b.modifiedDate);
      if (da > db) return -1;
      if (da < db) return 1;
      return a.ticketId - b.ticketId;
    });
    return out;
  }

  getTotalNumTickets() {
    return this.#totalNumTickets;
  }

  getComments(ticketId) {
    const list = this.#commentsByTicket.get(ticketId);
    return list ? list.map((c) => ({ ...c })) : [];
  }

  getActivity() {
    return {
      newActivity: this.#newActivity,
      ticketCount: this.#activityTicketCount,
    };
  }

  getSearchResults() {
    return this.#searchResults.map((entry) => ({ ...entry }));
  }

  getArticle() {
    return this.#article;
  }

  getLastResponse(action) {
    const value = this.#lastResponses.get(action);
    return value ? { ...value } : undefined;
  }

  snapshot() {
    const tickets = this.getTickets();
    let unreadCount = 0;
    let openCount = 0;
    for (const t of tickets) {
      if (!t.read) unreadCount += 1;
      if (!t.closed) openCount += 1;
    }
    return {
      categoriesCount: this.#categories.length,
      totalNumTickets: this.#totalNumTickets,
      ticketCount: tickets.length,
      openCount,
      unreadCount,
      activity: this.getActivity(),
      searchResultCount: this.#searchResults.length,
      hasArticle: this.#article !== null,
    };
  }
}
