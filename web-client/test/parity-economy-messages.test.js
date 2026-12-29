import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import {
  ECONOMY_MESSAGE_NAMES,
  AUCTION_FLAGS,
  AUCTION_RESULT_NAMES,
  VENDOR_OWNER_RESULT_NAMES,
  AUCTION_SEARCH_TYPES,
  SURVEY_THRESHOLD_MIN,
  SURVEY_MAP_BUFFER,
  parseEconomyMessage,
  parseAuctionQueryHeadersResponseMessage,
  parseCreateAuctionResponseMessage,
  parseBidAuctionResponseMessage,
  parseAcceptAuctionResponseMessage,
  parseCancelLiveAuctionResponseMessage,
  parseRetrieveAuctionItemResponseMessage,
  parseGetAuctionDetailsResponse,
  parseCommoditiesItemTypeListResponse,
  parseCommoditiesResourceTypeListResponse,
  parseIsVendorOwnerResponseMessage,
  parseSurveyMessage,
  parseResourceListForSurveyMessage,
  parseResourceHarvesterActivatePageMessage,
  BazaarSurveyModel,
} from '../lib/parity/economy-messages.js';

const cat = (...parts) => Buffer.concat(parts);
const u8 = (n) => Buffer.of(n & 0xff);
const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n >>> 0);
  return b;
};
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};
const i32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeInt32LE(n | 0);
  return b;
};
const f32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeFloatLE(n);
  return b;
};
const id64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(n));
  return b;
};
const text = (s) => {
  const bytes = Buffer.from(s, 'utf8');
  return bytes.length < 65535 ? cat(u16(bytes.length), bytes) : cat(u16(65535), u32(bytes.length), bytes);
};
const wide = (s) => {
  const bytes = Buffer.from(s, 'utf16le');
  return cat(u32(s.length), bytes);
};
const arr = (items) => cat(u32(items.length), ...items);
const msg = (name, ...fields) => cat(u16(fields.length + 1), u32(opcode(name)), ...fields);
const stringId = (table, index, name) => cat(text(table), u32(index), text(name));

function buildAuctionHeadersPacket({
  requestId = 7,
  typeFlag = AUCTION_SEARCH_TYPES.AST_ByAll,
  headers = [],
  queryOffset = 0,
  hasMorePages = false,
} = {}) {
  const strPalette = [];
  const widePalette = [];
  const keyOf = (palette, val) => {
    const idx = palette.indexOf(val);
    if (idx !== -1) return idx;
    palette.push(val);
    return palette.length - 1;
  };
  const encoded = headers.map((h) =>
    cat(
      id64(h.itemId),
      u8(keyOf(widePalette, h.itemName)),
      i32(h.highBid),
      i32(h.timer),
      i32(h.buyNowPrice),
      u16(keyOf(strPalette, h.location)),
      id64(h.ownerId),
      u16(keyOf(strPalette, h.ownerName)),
      id64(h.highBidderId),
      u16(keyOf(strPalette, h.highBidderName)),
      i32(h.maxProxyBid),
      i32(h.myBid),
      i32(h.itemType),
      i32(h.resourceContainerClassCrc),
      i32(h.flags),
      i32(h.entranceCharge),
    ),
  );
  return msg(
    'AuctionQueryHeadersResponseMessage',
    i32(requestId),
    i32(typeFlag),
    arr(strPalette.map(text)),
    arr(widePalette.map(wide)),
    arr(encoded),
    u16(queryOffset),
    u8(hasMorePages ? 1 : 0),
  );
}

function assertProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    label,
  );
}

function makeAllValidPackets() {
  const headersPacket = buildAuctionHeadersPacket({
    requestId: 42,
    typeFlag: AUCTION_SEARCH_TYPES.AST_ByAll,
    queryOffset: 100,
    hasMorePages: true,
    headers: [
      {
        itemId: '10000000001',
        itemName: 'Composite Chest Plate',
        highBid: 50000,
        timer: 3600,
        buyNowPrice: 75000,
        location: 'tatooine.mos_eisley.bazaar_1.12345',
        ownerId: '20000000001',
        ownerName: 'Armorsmith',
        highBidderId: '30000000001',
        highBidderName: 'BuyerOne',
        maxProxyBid: 60000,
        myBid: 50000,
        itemType: 0x00010002,
        resourceContainerClassCrc: 0,
        flags: AUCTION_FLAGS.ACTIVE | AUCTION_FLAGS.PREMIUM_AUCTION | AUCTION_FLAGS.MAGIC_ITEM,
        entranceCharge: 250,
      },
      {
        itemId: '10000000002',
        itemName: 'Composite Chest Plate',
        highBid: 12000,
        timer: 0,
        buyNowPrice: 0,
        location: 'tatooine.mos_eisley.bazaar_1.12345',
        ownerId: '20000000001',
        ownerName: 'Armorsmith',
        highBidderId: '0',
        highBidderName: '',
        maxProxyBid: 0,
        myBid: 0,
        itemType: -42,
        resourceContainerClassCrc: 0x12345678,
        flags: AUCTION_FLAGS.VENDOR_TRANSFER | AUCTION_FLAGS.OFFERED_ITEM,
        entranceCharge: 0,
      },
    ],
  });

  const createPacket = msg('CreateAuctionResponseMessage', id64('10000000001'), i32(28), text('restricted_reason'));
  const bidPacket = msg('BidAuctionResponseMessage', id64('10000000001'), i32(23));
  const acceptPacket = msg('AcceptAuctionResponseMessage', id64('10000000001'), i32(0));
  const cancelPacket = msg('CancelLiveAuctionResponseMessage', id64('10000000002'), i32(21), u8(1));
  const retrievePacket = msg('RetrieveAuctionItemResponseMessage', id64('10000000003'), i32(0));
  const detailsPacket = msg(
    'GetAuctionDetailsResponse',
    cat(
      id64('10000000001'),
      wide('Master crafted armor.'),
      arr([
        cat(text('condition'), wide('100/100')),
        cat(text('kinetic'), wide('80%')),
      ]),
      text('object/tangible/wearables/armor/composite/shared_armor_composite_chest_plate.iff'),
      text('cust_blob'),
    ),
  );

  const itemTypeListPacket = msg(
    'CommoditiesItemTypeListResponse',
    cat(
      text('v1.2.3'),
      u32(2),
      i32(256),
      u32(2),
      i32(101), i32(101), stringId('wearables_name', 0, 'composite_chest'),
      i32(102), i32(102), stringId('wearables_name', 7, 'composite_helmet'),
      i32(512),
      u32(1),
      i32(201), i32(201), stringId('weapon_name', 3, 'carbine_e11'),
    ),
  );

  const resourceTypeListPacket = msg(
    'CommoditiesResourceTypeListResponse',
    cat(
      text('rv9'),
      u32(2),
      i32(opcode('iron')),
      i32(2), text('ferrum'), text('doonium'),
      i32(opcode('copper')),
      i32(1), text('polysteel'),
    ),
  );

  const vendorOwnerPacket = msg(
    'IsVendorOwnerResponseMessage',
    i32(0),
    i32(0),
    id64('90000000001'),
    text('tatooine.coronet.junk_shop.90000000001'),
    u16(50),
  );

  const surveyPacket = msg(
    'SurveyMessage',
    arr([
      cat(f32(10.0), f32(2.0), f32(20.0), f32(0.05)),
      cat(f32(110.0), f32(4.0), f32(20.0), f32(0.75)),
      cat(f32(10.0), f32(3.0), f32(80.0), f32(0.45)),
    ]),
  );

  const resourceListPacket = msg(
    'ResourceListForSurveyMessage',
    arr([
      cat(text('Zed'), id64('5003'), text('mineral')),
      cat(text('Alpha'), id64('5001'), text('chemical')),
      cat(text('Beta'), id64('5002'), text('mineral')),
    ]),
    text('mineral'),
    id64('70000000001'),
  );

  const harvesterPacket = msg(
    'ResourceHarvesterActivatePageMessage::MESSAGE_TYPE',
    id64('80000000001'),
  );

  return [
    ['AuctionQueryHeadersResponseMessage', headersPacket, parseAuctionQueryHeadersResponseMessage],
    ['CreateAuctionResponseMessage', createPacket, parseCreateAuctionResponseMessage],
    ['BidAuctionResponseMessage', bidPacket, parseBidAuctionResponseMessage],
    ['AcceptAuctionResponseMessage', acceptPacket, parseAcceptAuctionResponseMessage],
    ['CancelLiveAuctionResponseMessage', cancelPacket, parseCancelLiveAuctionResponseMessage],
    ['RetrieveAuctionItemResponseMessage', retrievePacket, parseRetrieveAuctionItemResponseMessage],
    ['GetAuctionDetailsResponse', detailsPacket, parseGetAuctionDetailsResponse],
    ['CommoditiesItemTypeListResponse', itemTypeListPacket, parseCommoditiesItemTypeListResponse],
    ['CommoditiesResourceTypeListResponse', resourceTypeListPacket, parseCommoditiesResourceTypeListResponse],
    ['IsVendorOwnerResponseMessage', vendorOwnerPacket, parseIsVendorOwnerResponseMessage],
    ['SurveyMessage', surveyPacket, parseSurveyMessage],
    ['ResourceListForSurveyMessage', resourceListPacket, parseResourceListForSurveyMessage],
    ['ResourceHarvesterActivatePageMessage::MESSAGE_TYPE', harvesterPacket, parseResourceHarvesterActivatePageMessage],
  ];
}

test('ECONOMY_MESSAGE_NAMES covers all 13 exact C++ wire names', () => {
  assert.equal(ECONOMY_MESSAGE_NAMES.length, 13);
  assert.ok(ECONOMY_MESSAGE_NAMES.includes('ResourceHarvesterActivatePageMessage::MESSAGE_TYPE'));
  assert.equal(AUCTION_RESULT_NAMES.length, 30);
  assert.equal(VENDOR_OWNER_RESULT_NAMES.length, 3);
  assert.equal(SURVEY_THRESHOLD_MIN, Math.fround(0.1));
  assert.equal(SURVEY_MAP_BUFFER, Math.fround(1.333333));
});

test('all 13 economy messages decode byte-accurately via direct parser and dispatcher', () => {
  const cases = makeAllValidPackets();
  assert.equal(cases.length, 13);

  for (const [name, packet, parser] of cases) {
    const direct = parser(packet);
    const viaDispatch = parseEconomyMessage(packet);
    assert.deepEqual(viaDispatch, direct, `dispatch mismatch for ${name}`);
    assert.equal(direct.type, name);
  }

  const byName = Object.fromEntries(cases.map(([name, packet]) => [name, parseEconomyMessage(packet)]));

  // AuctionQueryHeadersResponseMessage
  const headers = byName.AuctionQueryHeadersResponseMessage;
  assert.equal(headers.requestId, 42);
  assert.equal(headers.typeFlag, AUCTION_SEARCH_TYPES.AST_ByAll);
  assert.equal(headers.queryOffset, 100);
  assert.equal(headers.hasMorePages, true);
  assert.equal(headers.auctionData.length, 2);
  assert.equal(headers.auctionData[0].itemName, 'Composite Chest Plate');
  assert.equal(headers.auctionData[0].location, 'tatooine.mos_eisley.bazaar_1.12345');
  assert.equal(headers.auctionData[0].ownerName, 'Armorsmith');
  assert.equal(headers.auctionData[0].highBidderName, 'BuyerOne');
  assert.equal(headers.auctionData[0].isPremium, true);
  assert.equal(headers.auctionData[0].isActive, true);
  assert.equal(headers.auctionData[0].isMagicItem, true);
  assert.equal(headers.auctionData[0].isVendorTransfer, false);
  assert.equal(headers.auctionData[0].isOfferedItem, false);
  assert.equal(headers.auctionData[0].entranceCharge, 250);
  assert.equal(headers.auctionData[1].itemType, -42);
  assert.equal(headers.auctionData[1].resourceContainerClassCrc, 0x12345678);
  assert.equal(headers.auctionData[1].isVendorTransfer, true);
  assert.equal(headers.auctionData[1].isOfferedItem, true);
  assert.equal(headers.auctionData[1].isActive, false);

  // Create / Bid / Accept / Cancel / Retrieve
  assert.equal(byName.CreateAuctionResponseMessage.result, 28);
  assert.equal(byName.CreateAuctionResponseMessage.resultName, 'ar_ITEM_RESTRICTED');
  assert.equal(byName.CreateAuctionResponseMessage.itemRestrictedRejectionMessage, 'restricted_reason');

  assert.equal(byName.BidAuctionResponseMessage.result, 23);
  assert.equal(byName.BidAuctionResponseMessage.resultName, 'ar_BID_OUTBID');

  assert.equal(byName.AcceptAuctionResponseMessage.result, 0);
  assert.equal(byName.AcceptAuctionResponseMessage.resultName, 'ar_OK');

  assert.equal(byName.CancelLiveAuctionResponseMessage.resultName, 'ar_NOT_ALLOWED');
  assert.equal(byName.CancelLiveAuctionResponseMessage.vendorRefusal, true);

  assert.equal(byName.RetrieveAuctionItemResponseMessage.itemId, '10000000003');
  assert.equal(byName.RetrieveAuctionItemResponseMessage.resultName, 'ar_OK');

  // GetAuctionDetailsResponse
  const details = byName.GetAuctionDetailsResponse.details;
  assert.equal(details.itemId, '10000000001');
  assert.equal(details.userDescription, 'Master crafted armor.');
  assert.deepEqual(details.propertyList, [
    { name: 'condition', value: '100/100' },
    { name: 'kinetic', value: '80%' },
  ]);
  assert.equal(details.appearanceString, 'cust_blob');

  // CommoditiesItemTypeListResponse
  const itemList = byName.CommoditiesItemTypeListResponse;
  assert.equal(itemList.version, 'v1.2.3');
  assert.equal(itemList.itemTypes.length, 2);
  assert.deepEqual(itemList.itemTypes[0].entries[1], {
    key: 102,
    itemType: 102,
    nameId: { table: 'wearables_name', index: 7, text: 'composite_helmet' },
  });

  // CommoditiesResourceTypeListResponse
  const resList = byName.CommoditiesResourceTypeListResponse;
  assert.equal(resList.version, 'rv9');
  assert.deepEqual(resList.resourceTypes, [
    { resourceClassCrc: opcode('iron') | 0, names: ['ferrum', 'doonium'] },
    { resourceClassCrc: opcode('copper') | 0, names: ['polysteel'] },
  ]);

  // IsVendorOwnerResponseMessage
  const vendor = byName.IsVendorOwnerResponseMessage;
  assert.equal(vendor.ownerResultName, 'vor_IsOwner');
  assert.equal(vendor.resultName, 'ar_OK');
  assert.equal(vendor.containerId, '90000000001');
  assert.equal(vendor.maxPageSize, 50);

  // SurveyMessage
  const survey = byName.SurveyMessage;
  assert.equal(survey.data.length, 3);
  assert.equal(survey.data[1].location.x, 110);
  assert.ok(Math.abs(survey.data[1].efficiency - 0.75) < 1e-6);

  // ResourceListForSurveyMessage
  const resForSurvey = byName.ResourceListForSurveyMessage;
  assert.equal(resForSurvey.surveyType, 'mineral');
  assert.equal(resForSurvey.surveyToolId, '70000000001');
  assert.equal(resForSurvey.data.length, 3);

  // ResourceHarvesterActivatePageMessage::MESSAGE_TYPE
  assert.equal(
    byName['ResourceHarvesterActivatePageMessage::MESSAGE_TYPE'].harvesterId,
    '80000000001',
  );
});

test('unknown opcode returns undefined and unrelated packets do not throw', () => {
  const unknown = msg('DefinitelyNotAnEconomyMessage', u32(12345));
  assert.equal(parseEconomyMessage(unknown), undefined);
});

test('unknown result codes map cleanly to ar_UNKNOWN / vor_UNKNOWN', () => {
  const bid = parseBidAuctionResponseMessage(msg('BidAuctionResponseMessage', id64('1'), i32(999)));
  assert.equal(bid.resultName, 'ar_UNKNOWN');
  const vendor = parseIsVendorOwnerResponseMessage(
    msg('IsVendorOwnerResponseMessage', i32(-1), i32(-5), id64('2'), text('m'), u16(10)),
  );
  assert.equal(vendor.ownerResultName, 'vor_UNKNOWN');
  assert.equal(vendor.resultName, 'ar_UNKNOWN');
});

test('long Archive string (>=65535 bytes) decodes strictly', () => {
  const big = 'A'.repeat(65540);
  const packet = msg('CreateAuctionResponseMessage', id64('5'), i32(0), text(big));
  const parsed = parseCreateAuctionResponseMessage(packet);
  assert.equal(parsed.itemRestrictedRejectionMessage.length, 65540);
});

test('adversarial truncation on EVERY byte offset and trailing byte fail for all 13 messages', () => {
  for (const [name, packet, parser] of makeAllValidPackets()) {
    for (let len = 0; len < packet.length; len += 1) {
      const truncated = packet.subarray(0, len);
      assertProtocolError(() => parser(truncated), `${name} truncated at ${len}`);
      assertProtocolError(() => parseEconomyMessage(truncated), `${name} dispatch truncated at ${len}`);
    }
    const extra = cat(packet, Buffer.of(0x00));
    assertProtocolError(() => parser(extra), `${name} trailing byte`);
    assertProtocolError(() => parseEconomyMessage(extra), `${name} dispatch trailing byte`);

    const badCount = Buffer.from(packet);
    badCount.writeUInt16LE(badCount.readUInt16LE(0) + 1, 0);
    assertProtocolError(() => parser(badCount), `${name} bad memberCount`);
  }
});

test('adversarial invalid inputs, palette OOB, bad booleans, huge counts, negative set counts, NaN floats', () => {
  // Non-byte inputs
  for (const bad of [null, undefined, 'hello', 123, {}, []]) {
    assertProtocolError(() => parseEconomyMessage(bad), `bad input ${typeof bad}`);
    assertProtocolError(() => parseSurveyMessage(bad), `bad survey input ${typeof bad}`);
  }

  // Wrong opcode passed to direct parser
  assertProtocolError(
    () => parseBidAuctionResponseMessage(msg('AcceptAuctionResponseMessage', id64('1'), i32(0))),
    'wrong opcode',
  );

  // Invalid boolean values
  assertProtocolError(
    () => parseCancelLiveAuctionResponseMessage(msg('CancelLiveAuctionResponseMessage', id64('1'), i32(0), u8(2))),
    'vendorRefusal=2',
  );
  assertProtocolError(
    () =>
      parseAuctionQueryHeadersResponseMessage(
        msg('AuctionQueryHeadersResponseMessage', i32(1), i32(2), arr([]), arr([]), arr([]), u16(0), u8(255)),
      ),
    'hasMorePages=255',
  );

  // Palette OOB for each palette key (itemNameKey uint8, locationKey/ownerNameKey/highBidderNameKey uint16)
  for (const [label, keys] of [
    ['itemNameKey OOB', [1, 0, 0, 0]],
    ['locationKey OOB', [0, 1, 0, 0]],
    ['ownerNameKey OOB', [0, 0, 1, 0]],
    ['highBidderNameKey OOB', [0, 0, 0, 1]],
  ]) {
    const packet = msg(
      'AuctionQueryHeadersResponseMessage',
      i32(1),
      i32(2),
      arr([text('s0')]),
      arr([wide('w0')]),
      arr([
        cat(
          id64('1'),
          u8(keys[0]),
          i32(0),
          i32(0),
          i32(0),
          u16(keys[1]),
          id64('2'),
          u16(keys[2]),
          id64('3'),
          u16(keys[3]),
          i32(0),
          i32(0),
          i32(0),
          i32(0),
          i32(0),
          i32(0),
        ),
      ]),
      u16(0),
      u8(0),
    );
    assertProtocolError(() => parseAuctionQueryHeadersResponseMessage(packet), label);
  }

  // Negative & huge std::set length in CommoditiesResourceTypeListResponse
  assertProtocolError(
    () =>
      parseCommoditiesResourceTypeListResponse(
        msg('CommoditiesResourceTypeListResponse', cat(text('v1'), u32(1), i32(10), i32(-1))),
      ),
    'negative set length',
  );
  assertProtocolError(
    () =>
      parseCommoditiesResourceTypeListResponse(
        msg('CommoditiesResourceTypeListResponse', cat(text('v1'), u32(1), i32(10), i32(0x7fffffff))),
      ),
    'huge set length',
  );

  // Huge array/map counts
  assertProtocolError(
    () => parseSurveyMessage(msg('SurveyMessage', u32(0xffffffff))),
    'huge survey array count',
  );
  assertProtocolError(
    () =>
      parseCommoditiesItemTypeListResponse(
        msg('CommoditiesItemTypeListResponse', cat(text('v1'), u32(0x10000))),
      ),
    'huge outer map count',
  );
  assertProtocolError(
    () =>
      parseCommoditiesItemTypeListResponse(
        msg('CommoditiesItemTypeListResponse', cat(text('v1'), u32(1), i32(1), u32(0x10000))),
      ),
    'huge inner map count',
  );

  // NaN / Infinity floats in SurveyMessage
  for (const badFloat of [NaN, Infinity, -Infinity]) {
    assertProtocolError(
      () => parseSurveyMessage(msg('SurveyMessage', arr([cat(f32(badFloat), f32(0), f32(0), f32(0.5))]))),
      `bad float ${badFloat}`,
    );
    assertProtocolError(
      () => parseSurveyMessage(msg('SurveyMessage', arr([cat(f32(0), f32(0), f32(0), f32(badFloat))]))),
      `bad efficiency ${badFloat}`,
    );
  }
});

test('deterministic fuzzing never throws unexpected errors', () => {
  let seed = 0x13579bdf;
  const nextU32 = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  const validPackets = makeAllValidPackets().map(([, packet]) => packet);

  for (let i = 0; i < 400; i += 1) {
    const base = validPackets[nextU32() % validPackets.length];
    const mutated = Buffer.from(base);
    const flips = 1 + (nextU32() % 4);
    for (let f = 0; f < flips; f += 1) {
      const idx = 6 + (nextU32() % Math.max(1, mutated.length - 6));
      if (idx < mutated.length) mutated[idx] ^= nextU32() & 0xff;
    }
    try {
      const res = parseEconomyMessage(mutated);
      assert.ok(res === undefined || typeof res.type === 'string');
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol');
    }
  }

  for (let i = 0; i < 100; i += 1) {
    const len = nextU32() % 64;
    const buf = Buffer.alloc(len);
    for (let j = 0; j < len; j += 1) buf[j] = nextU32() & 0xff;
    try {
      const res = parseEconomyMessage(buf);
      assert.ok(res === undefined || typeof res.type === 'string');
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol');
    }
  }
});

test('BazaarSurveyModel handles pagination, details, vendor ownership, catalogs, survey, resources, and harvester', () => {
  const model = new BazaarSurveyModel();

  // Details arrive before headers -> cached and attached when headers arrive
  model.applyPacket(
    msg(
      'GetAuctionDetailsResponse',
      cat(id64('1001'), wide('Pre-cached desc'), arr([]), text('shared_item.iff'), text('')),
    ),
  );
  assert.equal(model.getDetails('1001').userDescription, 'Pre-cached desc');

  // Page 1 of AST_ByAll with hasMorePages=true
  model.applyPacket(
    buildAuctionHeadersPacket({
      requestId: 1,
      typeFlag: AUCTION_SEARCH_TYPES.AST_ByAll,
      queryOffset: 0,
      hasMorePages: true,
      headers: [
        {
          itemId: '1001',
          itemName: 'Item A',
          highBid: 100,
          timer: 600,
          buyNowPrice: 500,
          location: 'loc1',
          ownerId: '2001',
          ownerName: 'Seller',
          highBidderId: '0',
          highBidderName: '',
          maxProxyBid: 0,
          myBid: 0,
          itemType: 1,
          resourceContainerClassCrc: 0,
          flags: AUCTION_FLAGS.ACTIVE,
          entranceCharge: 0,
        },
        {
          itemId: '1002',
          itemName: 'Item B',
          highBid: 200,
          timer: 600,
          buyNowPrice: 0,
          location: 'loc1',
          ownerId: '2001',
          ownerName: 'Seller',
          highBidderId: '0',
          highBidderName: '',
          maxProxyBid: 0,
          myBid: 0,
          itemType: 1,
          resourceContainerClassCrc: 0,
          flags: AUCTION_FLAGS.ACTIVE,
          entranceCharge: 0,
        },
      ],
    }),
  );

  const allPage1 = model.getList('all');
  assert.equal(allPage1.valid, true);
  assert.equal(allPage1.pageSize, 2);
  assert.equal(allPage1.hasMorePages, true);
  assert.equal(model.getNextPageOffset('all'), 2);
  assert.equal(allPage1.items[0].hasDetails, true);
  assert.equal(allPage1.items[0].details.userDescription, 'Pre-cached desc');

  // Mutating returned snapshot must not affect model internal state
  allPage1.items[0].header.highBid = 999999;
  assert.equal(model.getListing('1001').header.highBid, 100);

  // AST_ByVendorSelling populates both vendorSelling and location and syncs volatile fields in all
  model.applyPacket(
    buildAuctionHeadersPacket({
      requestId: 2,
      typeFlag: AUCTION_SEARCH_TYPES.AST_ByVendorSelling,
      queryOffset: 0,
      hasMorePages: false,
      headers: [
        {
          itemId: '1001',
          itemName: 'Item A',
          highBid: 250,
          timer: 500,
          buyNowPrice: 500,
          location: 'loc1',
          ownerId: '2001',
          ownerName: 'Seller',
          highBidderId: '3001',
          highBidderName: 'Bidder',
          maxProxyBid: 300,
          myBid: 250,
          itemType: 1,
          resourceContainerClassCrc: 0,
          flags: AUCTION_FLAGS.ACTIVE,
          entranceCharge: 0,
        },
      ],
    }),
  );
  assert.equal(model.getList('vendorSelling').items.length, 1);
  assert.equal(model.getList('location').items.length, 1);
  assert.equal(model.getList('all').items[0].header.highBid, 250);
  assert.equal(model.getNextPageOffset('vendorSelling'), null);

  // Failed cancel keeps item; OK cancel removes it from active selling lists
  model.applyPacket(msg('CancelLiveAuctionResponseMessage', id64('1001'), i32(21), u8(1)));
  assert.equal(model.getList('mySales').items.length, 0);
  assert.equal(model.getList('all').items.length, 2);
  assert.equal(model.getLastResponse('cancel').vendorRefusal, true);

  model.applyPacket(msg('CancelLiveAuctionResponseMessage', id64('1001'), i32(0), u8(0)));
  assert.equal(model.getList('all').items.length, 1);
  assert.equal(model.getList('vendorSelling').items.length, 0);
  assert.equal(model.getList('location').items.length, 0);

  // Retrieve removes from stockroom only on ar_OK
  model.applyPacket(
    buildAuctionHeadersPacket({
      requestId: 3,
      typeFlag: AUCTION_SEARCH_TYPES.AST_ByVendorStockroom,
      headers: [
        {
          itemId: '2005',
          itemName: 'Stock',
          highBid: 0,
          timer: 0,
          buyNowPrice: 0,
          location: 'v1',
          ownerId: '2001',
          ownerName: 'Seller',
          highBidderId: '0',
          highBidderName: '',
          maxProxyBid: 0,
          myBid: 0,
          itemType: 1,
          resourceContainerClassCrc: 0,
          flags: 0,
          entranceCharge: 0,
        },
      ],
    }),
  );
  model.applyPacket(msg('RetrieveAuctionItemResponseMessage', id64('2005'), i32(12)));
  assert.equal(model.getList('vendorStockroom').items.length, 1);
  model.applyPacket(msg('RetrieveAuctionItemResponseMessage', id64('2005'), i32(0)));
  assert.equal(model.getList('vendorStockroom').items.length, 0);

  // Commodities catalogs: version-gated update + sorted output
  model.applyPacket(
    msg(
      'CommoditiesItemTypeListResponse',
      cat(text('v1'), u32(1), i32(256), u32(2), i32(20), i32(20), stringId('t', 0, 'b'), i32(10), i32(10), stringId('t', 0, 'a')),
    ),
  );
  assert.equal(model.getItemTypeListVersion(), 'v1');
  assert.deepEqual(model.getItemTypes(256).map((e) => e.key), [10, 20]);
  // Same version ignored even if payload changes
  model.applyPacket(
    msg(
      'CommoditiesItemTypeListResponse',
      cat(text('v1'), u32(1), i32(256), u32(1), i32(99), i32(99), stringId('t', 0, 'z')),
    ),
  );
  assert.deepEqual(model.getItemTypes(256).map((e) => e.key), [10, 20]);

  model.applyPacket(
    msg(
      'CommoditiesResourceTypeListResponse',
      cat(text('rv1'), u32(1), i32(55), i32(3), text('z_res'), text('a_res'), text('a_res')),
    ),
  );
  assert.deepEqual(
    model.getResourceTypes(55),
    [
      { name: 'a_res', crc: opcode('a_res') },
      { name: 'z_res', crc: opcode('z_res') },
    ],
  );

  // Vendor ownership
  model.applyPacket(msg('IsVendorOwnerResponseMessage', i32(0), i32(0), id64('901'), text('my_vendor'), u16(40)));
  model.applyPacket(msg('IsVendorOwnerResponseMessage', i32(1), i32(0), id64('902'), text('other_vendor'), u16(20)));
  assert.equal(model.getVendorOwnership('901').isOwner, true);
  assert.equal(model.getVendorOwnership('902').isOwner, false);
  assert.equal(model.getVendorOwnership().containerId, '902');

  // Survey samples: range, displayRange, center, threshold filtering, sorting
  model.applyPacket(
    msg(
      'SurveyMessage',
      arr([
        cat(f32(0), f32(0), f32(0), f32(0.1)), // NOT > thresholdMin (0.1)
        cat(f32(100), f32(0), f32(0), f32(0.8)),
        cat(f32(0), f32(0), f32(60), f32(0.5)),
      ]),
    ),
  );
  const survey = model.getSurvey();
  assert.equal(survey.hasSurvey, true);
  assert.equal(survey.foundAny, true);
  assert.equal(survey.samples.length, 3);
  assert.equal(survey.visibleSamples.length, 2);
  assert.equal(survey.baseRange, 100);
  assert.equal(survey.displayRange, Math.trunc(100 * SURVEY_MAP_BUFFER));
  assert.ok(Math.abs(survey.center.x - 100 / 3) < 1e-5);
  assert.ok(Math.abs(survey.center.z - 20) < 1e-5);
  assert.ok(Math.abs(survey.minEfficiency - 0.1) < 1e-6);
  assert.ok(Math.abs(survey.maxEfficiency - 0.8) < 1e-6);
  assert.equal(model.getSurveySamples({ visibleOnly: true, sortBy: 'efficiency' })[0].efficiency > 0.7, true);
  assert.equal(model.getSurveySamples({ sortBy: 'z' })[2].location.z, 60);

  // Empty survey
  model.applyPacket(msg('SurveyMessage', arr([])));
  assert.equal(model.getSurvey().hasSurvey, true);
  assert.equal(model.getSurvey().foundAny, false);
  assert.equal(model.getSurvey().center, null);

  // Resource list sorting and grouping
  model.applyPacket(
    msg(
      'ResourceListForSurveyMessage',
      arr([
        cat(text('Zed'), id64('30'), text('mineral')),
        cat(text('Beta'), id64('10'), text('chemical')),
        cat(text('Alpha'), id64('20'), text('mineral')),
      ]),
      text('mineral'),
      id64('777'),
    ),
  );
  assert.deepEqual(model.getSurveyTool(), { surveyType: 'mineral', surveyToolId: '777' });
  assert.deepEqual(model.getSurveyResources({ sortBy: 'parent' }).map((r) => r.resourceName), ['Beta', 'Alpha', 'Zed']);
  assert.deepEqual(model.getSurveyResources({ sortBy: 'name' }).map((r) => r.resourceName), ['Alpha', 'Beta', 'Zed']);
  assert.deepEqual(model.getSurveyResources({ sortBy: 'id' }).map((r) => r.resourceId), ['10', '20', '30']);
  assert.deepEqual(model.getSurveyResourceGroups().map((g) => g.parentClassName), ['chemical', 'mineral']);
  assert.deepEqual(model.getSurveyResourceGroups()[1].resources.map((r) => r.resourceName), ['Alpha', 'Zed']);

  // Harvester active page state
  assert.deepEqual(model.getHarvesterPage(), { active: false, harvesterId: null, activatedCount: 0 });
  model.applyPacket(msg('ResourceHarvesterActivatePageMessage::MESSAGE_TYPE', id64('888')));
  assert.deepEqual(model.getHarvesterPage(), { active: true, harvesterId: '888', activatedCount: 1 });
  model.applyPacket(msg('ResourceHarvesterActivatePageMessage::MESSAGE_TYPE', id64('889')));
  assert.deepEqual(model.getHarvesterPage(), { active: true, harvesterId: '889', activatedCount: 2 });
  model.closeHarvesterPage();
  assert.deepEqual(model.getHarvesterPage(), { active: false, harvesterId: null, activatedCount: 2 });

  // Snapshot & reset
  const snap = model.snapshot();
  assert.equal(snap.detailsCount, 1);
  assert.equal(snap.itemTypeListVersion, 'v1');
  model.reset();
  assert.equal(model.getDetails('1001'), undefined);
  assert.equal(model.getItemTypeListVersion(), '');
  assert.equal(model.getHarvesterPage().active, false);
});
