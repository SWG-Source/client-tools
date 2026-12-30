import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import {
  CRAFTING_BUFF_MESSAGE_NAMES,
  BUFF_BUILDER_CONTROLLER_IDS,
  BUFF_BUILDER_ORIGIN,
  DEFAULT_CONTROLLER_FLAGS,
  parseCraftingBuffMessage,
  encodeBuffBuilderStartMessage,
  parseBuffBuilderStartMessage,
  encodeBuffBuilderChangeMessage,
  parseBuffBuilderChangeMessage,
  encodeCommoditiesItemTypeListRequest,
  parseCommoditiesItemTypeListRequest,
  encodeCommoditiesResourceTypeListRequest,
  parseCommoditiesResourceTypeListRequest,
  encodeCreateTicketMessage,
  parseCreateTicketMessage,
  encodeCancelTicketResponseMessage,
  parseCancelTicketResponseMessage,
  encodeAddMapLocationResponseMessage,
  parseAddMapLocationResponseMessage,
  encodeConnectPlayerMessage,
  parseConnectPlayerMessage,
  encodeConnectPlayerResponseMessage,
  parseConnectPlayerResponseMessage,
  encodeChatDeletePersistentMessage,
  parseChatDeletePersistentMessage,
  encodeChatDeleteAllPersistentMessages,
  parseChatDeleteAllPersistentMessages,
  encodeChatAddFriend,
  parseChatAddFriend,
  encodeChatOnAddFriend,
  parseChatOnAddFriend,
  encodeChatRemoveFriend,
  parseChatRemoveFriend,
  encodeChatGetFriendsList,
  parseChatGetFriendsList,
  encodeChatGetIgnoreList,
  parseChatGetIgnoreList,
} from '../lib/parity/crafting-buff-messages.js';

test('exports all 16 verified crafting/buff/chat/cs message names', () => {
  assert.equal(CRAFTING_BUFF_MESSAGE_NAMES.length, 16);
  assert.equal(new Set(CRAFTING_BUFF_MESSAGE_NAMES).size, 16);
  assert.equal(BUFF_BUILDER_CONTROLLER_IDS.CM_buffBuilderChange, 602);
  assert.equal(BUFF_BUILDER_CONTROLLER_IDS.CM_buffBuilderStart, 604);
});

test('BuffBuilderStartMessage round-trips both enveloped and raw controller payloads', () => {
  const pkt = encodeBuffBuilderStartMessage({
    bufferId: '100001',
    recipientId: '200002',
  });
  const parsed = parseCraftingBuffMessage(pkt);
  assert.deepEqual(parsed, {
    type: 'BuffBuilderStartMessage',
    controllerId: 604,
    bufferId: '100001',
    recipientId: '200002',
    envelope: {
      flags: DEFAULT_CONTROLLER_FLAGS,
      messageId: 604,
      receiverId: '100001',
      value: 0,
    },
  });

  // Raw 16-byte controller payload (without ObjControllerMessage header)
  const raw = pkt.subarray(26);
  assert.deepEqual(parseBuffBuilderStartMessage(raw), {
    type: 'BuffBuilderStartMessage',
    controllerId: 604,
    bufferId: '100001',
    recipientId: '200002',
  });

  // Truncated rejected
  assert.throws(() => parseBuffBuilderStartMessage(raw.subarray(0, 12)), LoginError);
});

test('BuffBuilderChangeMessage round-trips components, origin, and bool strictly', () => {
  const pkt = encodeBuffBuilderChangeMessage({
    bufferId: '1234567890123',
    recipientId: '9876543210987',
    startingTime: 1700000123,
    bufferRequiredCredits: 5000,
    accepted: true,
    origin: BUFF_BUILDER_ORIGIN.O_BUFFER,
    components: [
      { name: 'bm_strength', count: 5, expertiseModifier: 2 },
      { name: 'bm_precision', count: 3, expertiseModifier: 0 },
    ],
  });
  const parsed = parseCraftingBuffMessage(pkt);
  assert.deepEqual(parsed, {
    type: 'BuffBuilderChangeMessage',
    controllerId: 602,
    bufferId: '1234567890123',
    recipientId: '9876543210987',
    startingTime: 1700000123,
    bufferRequiredCredits: 5000,
    accepted: true,
    origin: 0,
    components: [
      { name: 'bm_strength', count: 5, expertiseModifier: 2 },
      { name: 'bm_precision', count: 3, expertiseModifier: 0 },
    ],
    envelope: {
      flags: DEFAULT_CONTROLLER_FLAGS,
      messageId: 602,
      receiverId: '1234567890123',
      value: 0,
    },
  });

  // Raw payload also parses
  const raw = pkt.subarray(26);
  const parsedRaw = parseBuffBuilderChangeMessage(raw);
  assert.equal(parsedRaw.envelope, undefined);
  assert.equal(parsedRaw.components.length, 2);

  // Invalid bool byte rejected (accepted sits at offset 8+8+4+4 = 24 in raw payload)
  const badBool = Buffer.from(raw);
  badBool[24] = 2;
  assert.throws(() => parseBuffBuilderChangeMessage(badBool), LoginError);

  // Invalid origin rejected (origin sits at offset 25..28 in raw payload)
  const badOrigin = Buffer.from(raw);
  badOrigin.writeInt32LE(9, 25);
  assert.throws(() => parseBuffBuilderChangeMessage(badOrigin), LoginError);

  // Invalid component count rejected
  assert.throws(
    () => encodeBuffBuilderChangeMessage({ bufferId: '1', recipientId: '2', origin: 9 }),
    LoginError,
  );
});

test('CommoditiesItemTypeListRequest and CommoditiesResourceTypeListRequest round-trip', () => {
  const itemPkt = encodeCommoditiesItemTypeListRequest({ version: '2026.1' });
  assert.equal(new DataView(itemPkt.buffer, itemPkt.byteOffset, itemPkt.byteLength).getUint16(0, true), 2);
  assert.equal(new DataView(itemPkt.buffer, itemPkt.byteOffset, itemPkt.byteLength).getUint32(2, true), opcode('CommoditiesItemTypeListRequest'));
  assert.deepEqual(parseCraftingBuffMessage(itemPkt), {
    type: 'CommoditiesItemTypeListRequest',
    version: '2026.1',
  });
  assert.deepEqual(parseCommoditiesItemTypeListRequest(itemPkt), {
    type: 'CommoditiesItemTypeListRequest',
    version: '2026.1',
  });

  const resPkt = encodeCommoditiesResourceTypeListRequest({ version: 'res-v4' });
  assert.equal(new DataView(resPkt.buffer, resPkt.byteOffset, resPkt.byteLength).getUint16(0, true), 2);
  assert.equal(new DataView(resPkt.buffer, resPkt.byteOffset, resPkt.byteLength).getUint32(2, true), opcode('CommoditiesResourceTypeListRequest'));
  assert.deepEqual(parseCraftingBuffMessage(resPkt), {
    type: 'CommoditiesResourceTypeListRequest',
    version: 'res-v4',
  });
  assert.deepEqual(parseCommoditiesResourceTypeListRequest(resPkt), {
    type: 'CommoditiesResourceTypeListRequest',
    version: 'res-v4',
  });
});

test('CreateTicketMessage and CancelTicketResponseMessage round-trip with UTF-16LE fields', () => {
  const ticketPkt = encodeCreateTicketMessage({
    characterName: 'Luke',
    category: 3,
    subCategory: 12,
    details: 'Stuck in Mos Eisley — help!',
    hiddenDetails: 'loc=(3528, 0, -4804)',
    harassingPlayerName: '',
    language: 'en',
    stationId: 424242,
    isBug: true,
  });
  assert.equal(new DataView(ticketPkt.buffer, ticketPkt.byteOffset, ticketPkt.byteLength).getUint16(0, true), 10);
  assert.deepEqual(parseCraftingBuffMessage(ticketPkt), {
    type: 'CreateTicketMessage',
    characterName: 'Luke',
    category: 3,
    subCategory: 12,
    details: 'Stuck in Mos Eisley — help!',
    hiddenDetails: 'loc=(3528, 0, -4804)',
    harassingPlayerName: '',
    language: 'en',
    stationId: 424242,
    isBug: true,
  });
  assert.deepEqual(parseCreateTicketMessage(ticketPkt).isBug, true);

  // Corrupt isBug byte
  const badTicket = Buffer.from(ticketPkt);
  badTicket[badTicket.length - 1] = 7;
  assert.throws(() => parseCreateTicketMessage(badTicket), LoginError);

  const cancelResp = encodeCancelTicketResponseMessage({ result: -1, ticketId: 9001 });
  assert.deepEqual(parseCraftingBuffMessage(cancelResp), {
    type: 'CancelTicketResponseMessage',
    result: -1,
    ticketId: 9001,
  });
  assert.deepEqual(parseCancelTicketResponseMessage(cancelResp).ticketId, 9001);
});

test('AddMapLocationResponseMessage, ConnectPlayerMessage, ConnectPlayerResponseMessage round-trip', () => {
  const mapPkt = encodeAddMapLocationResponseMessage({ locationId: '-5000000001' });
  assert.deepEqual(parseCraftingBuffMessage(mapPkt), {
    type: 'AddMapLocationResponseMessage',
    locationId: '-5000000001',
  });
  assert.equal(parseAddMapLocationResponseMessage(mapPkt).locationId, '-5000000001');

  const connPkt = encodeConnectPlayerMessage({ stationId: 0xdeadbeef });
  assert.deepEqual(parseCraftingBuffMessage(connPkt), {
    type: 'ConnectPlayerMessage',
    stationId: 0xdeadbeef,
  });
  assert.equal(parseConnectPlayerMessage(connPkt).stationId, 0xdeadbeef);

  const connResp = encodeConnectPlayerResponseMessage({ result: 0 });
  assert.deepEqual(parseCraftingBuffMessage(connResp), {
    type: 'ConnectPlayerResponseMessage',
    result: 0,
  });
  assert.equal(parseConnectPlayerResponseMessage(connResp).result, 0);
});

test('Chat persistent delete and friends/ignore list messages round-trip accurately', () => {
  const delOne = encodeChatDeletePersistentMessage({ messageId: 77 });
  assert.deepEqual(parseCraftingBuffMessage(delOne), {
    type: 'ChatDeletePersistentMessage',
    messageId: 77,
  });
  assert.equal(parseChatDeletePersistentMessage(delOne).messageId, 77);

  const delAll = encodeChatDeleteAllPersistentMessages({
    sourceNetworkId: '111',
    targetNetworkId: '222',
  });
  assert.deepEqual(parseCraftingBuffMessage(delAll), {
    type: 'ChatDeleteAllPersistentMessages',
    sourceNetworkId: '111',
    targetNetworkId: '222',
  });
  assert.equal(parseChatDeleteAllPersistentMessages(delAll).targetNetworkId, '222');

  const addFriend = encodeChatAddFriend({
    characterName: { gameCode: 'SWG', cluster: 'Bria', name: 'Han' },
    sequence: 19,
  });
  assert.deepEqual(parseCraftingBuffMessage(addFriend), {
    type: 'ChatAddFriend',
    characterName: { gameCode: 'SWG', cluster: 'Bria', name: 'Han' },
    sequence: 19,
  });
  assert.equal(parseChatAddFriend(addFriend).sequence, 19);

  // Also test shorthand string avatar encoding
  const addFriendShort = encodeChatAddFriend({ characterName: 'Chewie', sequence: 20 });
  assert.deepEqual(parseChatAddFriend(addFriendShort), {
    type: 'ChatAddFriend',
    characterName: { gameCode: '', cluster: '', name: 'Chewie' },
    sequence: 20,
  });

  const onAdd = encodeChatOnAddFriend({ result: 0, sequence: 19 });
  assert.deepEqual(parseCraftingBuffMessage(onAdd), {
    type: 'ChatOnAddFriend',
    result: 0,
    sequence: 19,
  });
  assert.equal(parseChatOnAddFriend(onAdd).result, 0);

  const remFriend = encodeChatRemoveFriend({
    characterName: { gameCode: 'SWG', cluster: 'Bria', name: 'Greedo' },
  });
  assert.deepEqual(parseCraftingBuffMessage(remFriend), {
    type: 'ChatRemoveFriend',
    characterName: { gameCode: 'SWG', cluster: 'Bria', name: 'Greedo' },
  });
  assert.equal(parseChatRemoveFriend(remFriend).characterName.name, 'Greedo');

  const getFriends = encodeChatGetFriendsList({
    characterName: { gameCode: 'SWG', cluster: 'Bria', name: 'Leia' },
  });
  assert.deepEqual(parseCraftingBuffMessage(getFriends), {
    type: 'ChatGetFriendsList',
    characterName: { gameCode: 'SWG', cluster: 'Bria', name: 'Leia' },
  });
  assert.equal(parseChatGetFriendsList(getFriends).characterName.name, 'Leia');

  const getIgnore = encodeChatGetIgnoreList({
    characterName: { gameCode: 'SWG', cluster: 'Bria', name: 'Leia' },
  });
  assert.deepEqual(parseCraftingBuffMessage(getIgnore), {
    type: 'ChatGetIgnoreList',
    characterName: { gameCode: 'SWG', cluster: 'Bria', name: 'Leia' },
  });
  assert.equal(parseChatGetIgnoreList(getIgnore).characterName.name, 'Leia');
});

test('strict framing checks reject trailing bytes, bad operand counts, and ignore unknown opcodes', () => {
  const valid = encodeChatDeletePersistentMessage({ messageId: 1 });
  // Trailing byte
  assert.throws(
    () => parseChatDeletePersistentMessage(Buffer.concat([valid, Buffer.from([0])])),
    LoginError,
  );
  // Wrong operandCount
  const badMembers = Buffer.from(valid);
  badMembers.writeUInt16LE(99, 0);
  assert.throws(() => parseChatDeletePersistentMessage(badMembers), LoginError);
  // Unknown opcode returns undefined
  const unknown = Buffer.alloc(6);
  unknown.writeUInt16LE(1, 0);
  unknown.writeUInt32LE(opcode('NonExistentTestMessage'), 2);
  assert.equal(parseCraftingBuffMessage(unknown), undefined);
  // Unknown controller message ID returns undefined
  const unknownCtrl = Buffer.alloc(26);
  unknownCtrl.writeUInt16LE(5, 0);
  unknownCtrl.writeUInt32LE(opcode('ObjControllerMessage'), 2);
  unknownCtrl.writeUInt32LE(99999, 10);
  assert.equal(parseCraftingBuffMessage(unknownCtrl), undefined);
  // Too short rejected
  assert.throws(() => parseCraftingBuffMessage(Buffer.from([1, 0])), LoginError);
});
