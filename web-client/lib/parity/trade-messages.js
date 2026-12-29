// SWG SecureTrade, container, consent, permission-list, and examine wire codecs.
// Layouts follow native C++ Archive::put/get definitions in sharedNetworkMessages,
// swgSharedNetworkMessages, sharedGame, localizationArchive, and GameNetwork.cpp.
// GameNetworkMessage header: u16 memberCount (includes command crc), u32 opcode(name).
// All multi-byte fields are little-endian.
import { opcode, Reader, LoginError } from '../login.js';
import {
  asBytes,
  concatBytes,
  encU16LE,
  encU32LE,
  encI32LE,
  encI64LE,
  readU32LE,
  writeUtf8,
} from './_bytes.js';

export const TRADE_MESSAGE_NAMES = Object.freeze([
  'BeginTradeMessage',
  'AbortTradeMessage',
  'AcceptTransactionMessage',
  'UnAcceptTransactionMessage',
  'BeginVerificationMessage',
  'VerifyTradeMessage',
  'TradeCompleteMessage',
  'DenyTradeMessage',
  'AddItemMessage',
  'AddItemFailedMessage',
  'RemoveItemMessage',
  'GiveMoneyMessage',
  'ClientOpenContainerMessage',
  'ConsentRequestMessage',
  'PermissionListCreateMessage',
  'OpenExamineWindow',
]);

export const TRADE_OPCODES = Object.freeze(
  Object.fromEntries(TRADE_MESSAGE_NAMES.map(name => [name, opcode(name)])),
);

const NAME_BY_OPCODE = new Map(TRADE_MESSAGE_NAMES.map(name => [TRADE_OPCODES[name], name]));

const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;
const INT32_MIN = -0x80000000;
const INT32_MAX = 0x7fffffff;

function asPacketBytes(packet) {
  try {
    return asBytes(packet);
  } catch {
    throw new LoginError('protocol');
  }
}

function u16(value) {
  return encU16LE(value);
}

function u32(value) {
  return encU32LE(value >>> 0);
}

function i32(value) {
  return encI32LE(value);
}

function i64(value) {
  return encI64LE(value);
}

function encodeText(str) {
  if (typeof str !== 'string' || !str.isWellFormed() || str.includes('\0')) {
    throw new LoginError('invalid');
  }
  const body = writeUtf8(str);
  if (body.length < 65535) return concatBytes([u16(body.length), body]);
  return concatBytes([u16(65535), u32(body.length), body]);
}

function buildMessage(name, ...fields) {
  const cmd = TRADE_OPCODES[name];
  if (cmd === undefined) throw new LoginError('invalid');
  return concatBytes([u16(fields.length + 1), u32(cmd), ...fields]);
}

function parseNetworkId(value, { allowZero = false } = {}) {
  let n;
  if (typeof value === 'bigint') {
    n = value;
  } else if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new LoginError('invalid');
    n = BigInt(value);
  } else if (typeof value === 'string') {
    if (!/^(?:0|-?[1-9]\d{0,18})$/.test(value)) throw new LoginError('invalid');
    n = BigInt(value);
  } else {
    throw new LoginError('invalid');
  }
  if (n < INT64_MIN || n > INT64_MAX) throw new LoginError('invalid');
  if (!allowZero && n <= 0n) throw new LoginError('invalid');
  return n;
}

function normalizePositiveId(value) {
  return parseNetworkId(value, { allowZero: false }).toString();
}

function readBool(r) {
  const v = r.byte();
  if (v > 1) throw new LoginError('protocol');
  return v === 1;
}

function readStringId(r) {
  // StringIdArchive.cpp: std::string table, unsigned long (u32 wire) index, std::string name.
  const table = r.text();
  const index = r.u32();
  const name = r.text();
  return { table, index, name };
}

function readProseParticipant(r) {
  // ProsePackageParticipantArchive.cpp: NetworkId id, StringId stringId, Unicode::String str.
  return {
    id: r.id(),
    stringId: readStringId(r),
    str: r.wide(),
  };
}

function readProsePackage(r) {
  // ProsePackageArchive.cpp: stringId, actor, target, other, digitInteger, digitFloat, complexGrammar.
  return {
    stringId: readStringId(r),
    actor: readProseParticipant(r),
    target: readProseParticipant(r),
    other: readProseParticipant(r),
    digitInteger: r.int(),
    digitFloat: r.float(),
    complexGrammar: readBool(r),
  };
}

function beginDecode(packet, expectedName, expectedMembers) {
  const buf = asPacketBytes(packet);
  const r = new Reader(buf);
  const members = r.u16();
  const cmd = r.u32();
  if (cmd !== TRADE_OPCODES[expectedName] || members !== expectedMembers) {
    throw new LoginError('protocol');
  }
  return { r, buf };
}

function finishDecode(r, buf, result) {
  if (r.pos !== buf.length) throw new LoginError('protocol');
  return result;
}

// ---------------------------------------------------------------------------
// Decoders (all 16 messages)
// ---------------------------------------------------------------------------

function decodeEmpty(packet, name) {
  const { r, buf } = beginDecode(packet, name, 1);
  return finishDecode(r, buf, { type: name });
}

function decodeNetworkId(packet, name, field) {
  const { r, buf } = beginDecode(packet, name, 2);
  const value = r.id();
  return finishDecode(r, buf, { type: name, [field]: value });
}

// SecureTradeMessages.h / .cpp
export const parseBeginTradeMessage = packet => decodeNetworkId(packet, 'BeginTradeMessage', 'playerId');
export const parseAbortTradeMessage = packet => decodeEmpty(packet, 'AbortTradeMessage');
export const parseAcceptTransactionMessage = packet => decodeEmpty(packet, 'AcceptTransactionMessage');
export const parseUnAcceptTransactionMessage = packet => decodeEmpty(packet, 'UnAcceptTransactionMessage');
export const parseBeginVerificationMessage = packet => decodeEmpty(packet, 'BeginVerificationMessage');
export const parseVerifyTradeMessage = packet => decodeEmpty(packet, 'VerifyTradeMessage');
export const parseTradeCompleteMessage = packet => decodeEmpty(packet, 'TradeCompleteMessage');
export const parseDenyTradeMessage = packet => decodeEmpty(packet, 'DenyTradeMessage');
export const parseAddItemMessage = packet => decodeNetworkId(packet, 'AddItemMessage', 'itemId');
export const parseAddItemFailedMessage = packet => decodeNetworkId(packet, 'AddItemFailedMessage', 'itemId');
export const parseRemoveItemMessage = packet => decodeNetworkId(packet, 'RemoveItemMessage', 'itemId');

export function parseGiveMoneyMessage(packet) {
  const { r, buf } = beginDecode(packet, 'GiveMoneyMessage', 2);
  const amount = r.int();
  return finishDecode(r, buf, { type: 'GiveMoneyMessage', amount });
}

// ClientOpenContainerMessage.h / .cpp: NetworkId containerId, std::string slot
export function parseClientOpenContainerMessage(packet) {
  const { r, buf } = beginDecode(packet, 'ClientOpenContainerMessage', 3);
  const containerId = r.id();
  const slot = r.text();
  return finishDecode(r, buf, { type: 'ClientOpenContainerMessage', containerId, slot });
}

// ConsentRequestMessage.h / .cpp: ProsePackage question, int id
export function parseConsentRequestMessage(packet) {
  const { r, buf } = beginDecode(packet, 'ConsentRequestMessage', 3);
  const question = readProsePackage(r);
  const id = r.int();
  return finishDecode(r, buf, { type: 'ConsentRequestMessage', question, id });
}

// PermissionListCreateMessage.h / .cpp:
// AutoArray<Unicode::String> currentMembers, AutoArray<Unicode::String> nearbyPeople, Unicode::String listName
export function parsePermissionListCreateMessage(packet) {
  const { r, buf } = beginDecode(packet, 'PermissionListCreateMessage', 4);
  const currentMembers = r.array(() => r.wide());
  const nearbyPeople = r.array(() => r.wide());
  const listName = r.wide();
  return finishDecode(r, buf, {
    type: 'PermissionListCreateMessage',
    currentMembers,
    nearbyPeople,
    listName,
  });
}

// GameNetwork.cpp:244-249: GenericValueTypeMessage<NetworkId>("OpenExamineWindow", id)
export const parseOpenExamineWindow = packet => decodeNetworkId(packet, 'OpenExamineWindow', 'objectId');

const PARSERS = {
  BeginTradeMessage: parseBeginTradeMessage,
  AbortTradeMessage: parseAbortTradeMessage,
  AcceptTransactionMessage: parseAcceptTransactionMessage,
  UnAcceptTransactionMessage: parseUnAcceptTransactionMessage,
  BeginVerificationMessage: parseBeginVerificationMessage,
  VerifyTradeMessage: parseVerifyTradeMessage,
  TradeCompleteMessage: parseTradeCompleteMessage,
  DenyTradeMessage: parseDenyTradeMessage,
  AddItemMessage: parseAddItemMessage,
  AddItemFailedMessage: parseAddItemFailedMessage,
  RemoveItemMessage: parseRemoveItemMessage,
  GiveMoneyMessage: parseGiveMoneyMessage,
  ClientOpenContainerMessage: parseClientOpenContainerMessage,
  ConsentRequestMessage: parseConsentRequestMessage,
  PermissionListCreateMessage: parsePermissionListCreateMessage,
  OpenExamineWindow: parseOpenExamineWindow,
};

// Dispatch a raw GameNetworkMessage packet. Returns null for unrelated opcodes;
// throws LoginError('protocol') for truncated packets or malformed known messages.
export function parseTradeMessage(packet) {
  const buf = asPacketBytes(packet);
  if (buf.length < 6) throw new LoginError('protocol');
  const cmd = readU32LE(buf, 2);
  const name = NAME_BY_OPCODE.get(cmd);
  if (!name) return null;
  return PARSERS[name](buf);
}

// ---------------------------------------------------------------------------
// Encoders (client-sent messages)
// ---------------------------------------------------------------------------

export const encodeAbortTradeMessage = () => buildMessage('AbortTradeMessage');
export const encodeAcceptTransactionMessage = () => buildMessage('AcceptTransactionMessage');
export const encodeUnAcceptTransactionMessage = () => buildMessage('UnAcceptTransactionMessage');
export const encodeVerifyTradeMessage = () => buildMessage('VerifyTradeMessage');
export const encodeDenyTradeMessage = () => buildMessage('DenyTradeMessage');

export function encodeAddItemMessage(itemId) {
  return buildMessage('AddItemMessage', i64(parseNetworkId(itemId)));
}

export function encodeRemoveItemMessage(itemId) {
  return buildMessage('RemoveItemMessage', i64(parseNetworkId(itemId)));
}

export function encodeGiveMoneyMessage(amount) {
  if (!Number.isInteger(amount) || amount < 0 || amount > INT32_MAX) {
    throw new LoginError('invalid');
  }
  return buildMessage('GiveMoneyMessage', i32(amount));
}

export function encodeClientOpenContainerMessage(containerId, slot = '') {
  return buildMessage('ClientOpenContainerMessage', i64(parseNetworkId(containerId)), encodeText(slot));
}

// ---------------------------------------------------------------------------
// Pure TradeSession state machine (mirrors ClientSecureTradeManager.cpp)
// ---------------------------------------------------------------------------

export class TradeSession {
  #selfId;
  #maxItems;
  #state = 'idle';
  #otherId = null;
  #selfItems = [];
  #otherItems = [];
  #selfMoney = 0;
  #otherMoney = 0;
  #selfAccepted = false;
  #otherAccepted = false;
  #selfVerified = false;
  #otherVerified = false;

  constructor(options) {
    const { selfId = null, maxItems = 1024 } = options && typeof options === 'object' ? options : {};
    this.#selfId = selfId === null ? null : normalizePositiveId(selfId);
    this.#maxItems =
      typeof maxItems === 'number' && Number.isFinite(maxItems) && maxItems > 0
        ? Math.min(Math.floor(maxItems), 4096)
        : 1024;
  }

  #resetOffers() {
    this.#selfItems = [];
    this.#otherItems = [];
    this.#selfMoney = 0;
    this.#otherMoney = 0;
    this.#invalidateAcceptance();
  }

  #invalidateAcceptance() {
    this.#selfAccepted = false;
    this.#otherAccepted = false;
    this.#selfVerified = false;
    this.#otherVerified = false;
  }

  #requireNegotiating() {
    if (this.#state !== 'negotiating') throw new LoginError('state');
  }

  #requireActive() {
    if (this.#state !== 'negotiating' && this.#state !== 'verifying') {
      throw new LoginError('state');
    }
  }

  get state() { return this.#state; }

  snapshot() {
    return {
      state: this.#state,
      selfId: this.#selfId,
      otherId: this.#otherId,
      selfItems: [...this.#selfItems],
      otherItems: [...this.#otherItems],
      selfMoney: this.#selfMoney,
      otherMoney: this.#otherMoney,
      selfAccepted: this.#selfAccepted,
      otherAccepted: this.#otherAccepted,
      selfVerified: this.#selfVerified,
      otherVerified: this.#otherVerified,
    };
  }

  // Client actions — validate state, update local model, and return the wire packet
  // to send (or null when an idempotent item add/remove requires no packet).

  addSelfItem(itemId) {
    this.#requireNegotiating();
    const id = normalizePositiveId(itemId);
    if (this.#selfItems.includes(id)) return null;
    if (this.#otherItems.includes(id)) throw new LoginError('invalid');
    if (this.#selfItems.length >= this.#maxItems) throw new LoginError('invalid');
    this.#selfItems.push(id);
    this.#invalidateAcceptance();
    return encodeAddItemMessage(id);
  }

  // Note: native ClientSecureTradeManager currently aborts on UI remove by CS policy,
  // while the wire protocol defines RemoveItemMessage.
  removeSelfItem(itemId) {
    this.#requireNegotiating();
    const id = normalizePositiveId(itemId);
    const idx = this.#selfItems.indexOf(id);
    if (idx < 0) return null;
    this.#selfItems.splice(idx, 1);
    this.#invalidateAcceptance();
    return encodeRemoveItemMessage(id);
  }

  setSelfMoney(amount) {
    this.#requireNegotiating();
    if (!Number.isInteger(amount) || amount < 0 || amount > INT32_MAX) {
      throw new LoginError('invalid');
    }
    this.#selfMoney = amount;
    this.#invalidateAcceptance();
    return encodeGiveMoneyMessage(amount);
  }

  accept() {
    this.#requireNegotiating();
    this.#selfAccepted = true;
    return encodeAcceptTransactionMessage();
  }

  unaccept() {
    this.#requireNegotiating();
    this.#selfAccepted = false;
    return encodeUnAcceptTransactionMessage();
  }

  verify() {
    if (this.#state !== 'verifying') throw new LoginError('state');
    this.#selfVerified = true;
    return encodeVerifyTradeMessage();
  }

  deny() {
    this.#requireActive();
    this.#invalidateAcceptance();
    this.#state = 'negotiating';
    return encodeDenyTradeMessage();
  }

  abort() {
    this.#requireActive();
    this.#resetOffers();
    this.#state = 'aborted';
    return encodeAbortTradeMessage();
  }

  // Server events — accept either a raw GameNetworkMessage packet or decoded object.
  applyServerMessage(input) {
    const msg = input instanceof Uint8Array
      ? parseTradeMessage(input)
      : input;
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      return { changed: false, event: 'ignored', state: this.snapshot() };
    }

    switch (msg.type) {
      case 'BeginTradeMessage': {
        const other = normalizePositiveId(msg.playerId);
        if (this.#selfId !== null && other === this.#selfId) {
          throw new LoginError('invalid');
        }
        if (this.#state === 'negotiating' || this.#state === 'verifying') {
          if (other !== this.#otherId) throw new LoginError('protocol');
          // Server re-sends BeginTradeMessage (e.g. after deny) to clear OK boxes.
          this.#invalidateAcceptance();
          this.#state = 'negotiating';
        } else {
          this.#otherId = other;
          this.#resetOffers();
          this.#state = 'negotiating';
        }
        return { changed: true, event: 'begin', state: this.snapshot() };
      }

      case 'AddItemMessage': {
        this.#requireNegotiating();
        const id = normalizePositiveId(msg.itemId);
        if (this.#otherItems.includes(id)) {
          return { changed: false, event: 'otherAddItem', state: this.snapshot() };
        }
        if (this.#selfItems.includes(id)) throw new LoginError('invalid');
        if (this.#otherItems.length >= this.#maxItems) throw new LoginError('invalid');
        this.#otherItems.push(id);
        this.#invalidateAcceptance();
        return { changed: true, event: 'otherAddItem', state: this.snapshot() };
      }

      case 'AddItemFailedMessage': {
        this.#requireActive();
        const id = normalizePositiveId(msg.itemId);
        const idx = this.#selfItems.indexOf(id);
        if (idx < 0) {
          return { changed: false, event: 'selfAddItemFailed', state: this.snapshot() };
        }
        this.#selfItems.splice(idx, 1);
        this.#invalidateAcceptance();
        if (this.#state === 'verifying') this.#state = 'negotiating';
        return { changed: true, event: 'selfAddItemFailed', state: this.snapshot() };
      }

      case 'RemoveItemMessage': {
        this.#requireNegotiating();
        const id = normalizePositiveId(msg.itemId);
        const idx = this.#otherItems.indexOf(id);
        if (idx < 0) {
          return { changed: false, event: 'otherRemoveItem', state: this.snapshot() };
        }
        this.#otherItems.splice(idx, 1);
        this.#invalidateAcceptance();
        return { changed: true, event: 'otherRemoveItem', state: this.snapshot() };
      }

      case 'GiveMoneyMessage': {
        this.#requireNegotiating();
        if (!Number.isInteger(msg.amount) || msg.amount < 0 || msg.amount > INT32_MAX) {
          throw new LoginError('invalid');
        }
        this.#otherMoney = msg.amount;
        this.#invalidateAcceptance();
        return { changed: true, event: 'otherMoney', state: this.snapshot() };
      }

      case 'AcceptTransactionMessage': {
        this.#requireNegotiating();
        this.#otherAccepted = true;
        return { changed: true, event: 'otherAccept', state: this.snapshot() };
      }

      case 'UnAcceptTransactionMessage': {
        this.#requireActive();
        this.#otherAccepted = false;
        this.#selfVerified = false;
        this.#otherVerified = false;
        if (this.#state === 'verifying') this.#state = 'negotiating';
        return { changed: true, event: 'otherUnaccept', state: this.snapshot() };
      }

      case 'BeginVerificationMessage': {
        this.#requireNegotiating();
        if (!this.#selfAccepted || !this.#otherAccepted) {
          throw new LoginError('state');
        }
        this.#selfVerified = false;
        this.#otherVerified = false;
        this.#state = 'verifying';
        return { changed: true, event: 'beginVerification', state: this.snapshot() };
      }

      case 'VerifyTradeMessage': {
        if (this.#state !== 'verifying') throw new LoginError('state');
        this.#otherVerified = true;
        return { changed: true, event: 'otherVerify', state: this.snapshot() };
      }

      case 'DenyTradeMessage': {
        this.#requireActive();
        this.#invalidateAcceptance();
        this.#state = 'negotiating';
        return { changed: true, event: 'otherDeny', state: this.snapshot() };
      }

      case 'TradeCompleteMessage': {
        if (this.#state !== 'verifying') throw new LoginError('state');
        this.#state = 'completed';
        return { changed: true, event: 'complete', state: this.snapshot() };
      }

      case 'AbortTradeMessage': {
        this.#requireActive();
        this.#resetOffers();
        this.#state = 'aborted';
        return { changed: true, event: 'abort', state: this.snapshot() };
      }

      default:
        return { changed: false, event: 'ignored', state: this.snapshot() };
    }
  }
}

export { INT32_MIN, INT32_MAX };
