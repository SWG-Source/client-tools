import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode, LoginError } from '../lib/login.js';
import {
  CLIENT_REQUEST_MESSAGE_NAMES,
  CLIENT_REQUEST_OPCODES,
  parseClientRequestMessage,
  encodeAuctionQueryHeadersMessage,
  parseAuctionQueryHeadersMessage,
  encodeAuctionQueryMessage,
  parseAuctionQueryMessage,
  encodeBidAuctionMessage,
  parseBidAuctionMessage,
  encodeAcceptAuctionMessage,
  parseAcceptAuctionMessage,
  encodeCancelLiveAuctionMessage,
  parseCancelLiveAuctionMessage,
  encodeCreateAuctionMessage,
  parseCreateAuctionMessage,
  encodeGetAuctionDetails,
  parseGetAuctionDetails,
  encodeRetrieveAuctionItemMessage,
  parseRetrieveAuctionItemMessage,
  encodeAddMapLocationMessage,
  parseAddMapLocationMessage,
  encodeGetMapLocationsMessage,
  parseGetMapLocationsMessage,
  encodePlanetTravelPointListRequest,
  parsePlanetTravelPointListRequest,
  encodeCancelTicketMessage,
  parseCancelTicketMessage,
  encodeConsentResponseMessage,
  parseConsentResponseMessage,
  encodeDeleteCharacterMessage,
  parseDeleteCharacterMessage,
  encodeClientCreateCharacter,
  parseClientCreateCharacter,
} from '../lib/parity/client-request-messages.js';

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32LE(n | 0); return b; };
const f32 = (n) => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const f64 = (n) => { const b = Buffer.alloc(8); b.writeDoubleLE(n); return b; };
const i64 = (n) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const text = (s) => {
  const raw = Buffer.from(s, 'utf8');
  return Buffer.concat([u16(raw.length), raw]);
};
const wide = (s) => Buffer.concat([u32(s.length), Buffer.from(s, 'utf16le')]);

function assertProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    label,
  );
}

function assertInvalidError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'invalid',
    label,
  );
}

function makeCases() {
  return [
    {
      name: 'AuctionQueryHeadersMessage',
      memberCount: 17,
      encode: encodeAuctionQueryHeadersMessage,
      parse: parseAuctionQueryHeadersMessage,
      value: {
        locationSearchType: 3, // ALS_Market
        requestId: 12,
        searchType: 7, // AST_ByVendorSelling
        itemType: 0x2000,
        itemTypeExactMatch: true,
        itemTemplateId: 42,
        textFilterAll: 'blaster',
        textFilterAny: 'e-11 dl-44',
        priceFilterMin: 100,
        priceFilterMax: 50000,
        priceFilterIncludesFee: false,
        advancedSearch: [
          { attributeNameCrc: 0x11223344, requiredAttribute: true, comparison: 0, intMin: 1, intMax: 10 },
          { attributeNameCrc: 0x55667788, requiredAttribute: false, comparison: 1, floatMin: 0.25, floatMax: 99.75 },
          { attributeNameCrc: 0xaabbccdd, requiredAttribute: true, comparison: 4, stringValue: 'kinetic' },
        ],
        advancedSearchMatchAllAny: 2,
        container: '9988776655443322',
        myVendorsOnly: true,
        queryOffset: 25,
      },
    },
    {
      name: 'AuctionQueryMessage',
      memberCount: 4,
      encode: encodeAuctionQueryMessage,
      parse: parseAuctionQueryMessage,
      value: { containerId: '1001', requestId: 5, itemType: 123 },
    },
    {
      name: 'BidAuctionMessage',
      memberCount: 4,
      encode: encodeBidAuctionMessage,
      parse: parseBidAuctionMessage,
      value: { itemId: '2002', bid: 1500, maxProxyBid: 2500 },
    },
    {
      name: 'AcceptAuctionMessage',
      memberCount: 2,
      encode: encodeAcceptAuctionMessage,
      parse: parseAcceptAuctionMessage,
      value: { itemId: '3003' },
    },
    {
      name: 'CancelLiveAuctionMessage',
      memberCount: 2,
      encode: encodeCancelLiveAuctionMessage,
      parse: parseCancelLiveAuctionMessage,
      value: { itemId: '4004' },
    },
    {
      name: 'CreateAuctionMessage',
      memberCount: 8,
      encode: encodeCreateAuctionMessage,
      parse: parseCreateAuctionMessage,
      value: {
        itemId: '5005',
        itemLocalizedName: 'Krayt Tissue',
        containerId: '6006',
        minimumBid: 500000,
        auctionLength: 604800,
        userDescription: 'Fresh loot — café',
        premium: true,
      },
    },
    {
      name: 'GetAuctionDetails',
      memberCount: 2,
      encode: encodeGetAuctionDetails,
      parse: parseGetAuctionDetails,
      value: { itemId: '7007' },
    },
    {
      name: 'RetrieveAuctionItemMessage',
      memberCount: 3,
      encode: encodeRetrieveAuctionItemMessage,
      parse: parseRetrieveAuctionItemMessage,
      value: { itemId: '8008', containerId: '9009' },
    },
    {
      name: 'AddMapLocationMessage',
      memberCount: 8,
      encode: encodeAddMapLocationMessage,
      parse: parseAddMapLocationMessage,
      value: {
        planetName: 'tatooine',
        locationId: '11223344',
        locationName: 'Mos Eisley Cantina',
        locationX: 3420.5,
        locationY: -4799.25,
        category: 3,
        subCategory: 12,
      },
    },
    {
      name: 'GetMapLocationsMessage',
      memberCount: 5,
      encode: encodeGetMapLocationsMessage,
      parse: parseGetMapLocationsMessage,
      value: {
        planetName: 'naboo',
        cacheVersionStatic: 1,
        cacheVersionDynamic: 2,
        cacheVersionPersist: 3,
      },
    },
    {
      name: 'PlanetTravelPointListRequest',
      memberCount: 3,
      encode: encodePlanetTravelPointListRequest,
      parse: parsePlanetTravelPointListRequest,
      value: { networkId: '556677', planetName: 'corellia' },
    },
    {
      name: 'CancelTicketMessage',
      memberCount: 4,
      encode: encodeCancelTicketMessage,
      parse: parseCancelTicketMessage,
      value: { ticketId: 0x80000005, comment: 'Never mind', stationId: 4242 },
    },
    {
      name: 'ConsentResponseMessage',
      memberCount: 4,
      encode: encodeConsentResponseMessage,
      parse: parseConsentResponseMessage,
      value: { networkId: '314159', id: 9, response: true },
    },
    {
      name: 'DeleteCharacterMessage',
      memberCount: 3,
      encode: encodeDeleteCharacterMessage,
      parse: parseDeleteCharacterMessage,
      value: { clusterId: 7, characterId: '9007199254740993' },
    },
    {
      name: 'ClientCreateCharacter',
      memberCount: 14,
      encode: encodeClientCreateCharacter,
      parse: parseClientCreateCharacter,
      value: {
        appearanceData: 'APP_DATA',
        characterName: 'Luke Sky',
        templateName: 'object/creature/player/human_male.iff',
        startingLocation: 'mos_eisley',
        hairTemplateName: 'object/tangible/hair/human/hair_human_male_s01.iff',
        hairAppearanceData: 'HAIR_DATA',
        profession: 'combat_brawler',
        jedi: false,
        scaleFactor: 1.0,
        biography: 'Moisture farmer.',
        useNewbieTutorial: true,
        skillTemplate: 'brawler_1a',
        workingSkill: 'combat_brawler_novice',
      },
    },
  ];
}

test('CLIENT_REQUEST_MESSAGE_NAMES and opcodes cover all 15 present messages (excluding absent GetSpecificMapLocationsMessage)', () => {
  assert.equal(CLIENT_REQUEST_MESSAGE_NAMES.length, 15);
  assert.ok(!CLIENT_REQUEST_MESSAGE_NAMES.includes('GetSpecificMapLocationsMessage'));
  for (const name of CLIENT_REQUEST_MESSAGE_NAMES) {
    assert.equal(CLIENT_REQUEST_OPCODES[name], opcode(name));
  }
});

test('all 15 messages encode/parse round-trip identically via direct and dispatch parsers', () => {
  for (const c of makeCases()) {
    const packet = c.encode(c.value);
    const pktBuf = Buffer.from(packet);
    assert.equal(pktBuf.readUInt16LE(0), c.memberCount, `${c.name} memberCount`);
    assert.equal(pktBuf.readUInt32LE(2), opcode(c.name), `${c.name} opcode`);

    const direct = c.parse(packet);
    const dispatched = parseClientRequestMessage(packet);
    assert.deepEqual(direct, { type: c.name, ...c.value }, `${c.name} direct round-trip`);
    assert.deepEqual(dispatched, direct, `${c.name} dispatch === direct`);

    // Plain Uint8Array input works too.
    const view = new Uint8Array(packet.length);
    view.set(packet);
    assert.deepEqual(parseClientRequestMessage(view), direct, `${c.name} Uint8Array`);
  }
});

test('wire order matches C++ addVariable for tricky reordered messages', () => {
  // AuctionQueryHeadersMessage: container is #14 on the wire (not #2).
  // SearchCondition floatMin/floatMax are 8-byte IEEE-754 doubles (not floats).
  const expectedAuh = Buffer.concat([
    u16(17), u32(opcode('AuctionQueryHeadersMessage')),
    i32(1), i32(2), i32(3), i32(4), Buffer.of(1), i32(6),
    wide('a'), wide('b'),
    i32(7), i32(8), Buffer.of(0),
    u32(1), // AutoList count (NO baseline counter)
    u32(0xdeadbeef), Buffer.of(1), Buffer.of(1), f64(1.125), f64(2.625),
    Buffer.of(3),
    i64('12345'),
    Buffer.of(1),
    u16(50),
  ]);
  const encodedAuh = encodeAuctionQueryHeadersMessage({
    locationSearchType: 1,
    requestId: 2,
    searchType: 3,
    itemType: 4,
    itemTypeExactMatch: true,
    itemTemplateId: 6,
    textFilterAll: 'a',
    textFilterAny: 'b',
    priceFilterMin: 7,
    priceFilterMax: 8,
    priceFilterIncludesFee: false,
    advancedSearch: [
      { attributeNameCrc: 0xdeadbeef, requiredAttribute: true, comparison: 1, floatMin: 1.125, floatMax: 2.625 },
    ],
    advancedSearchMatchAllAny: 3,
    container: '12345',
    myVendorsOnly: true,
    queryOffset: 50,
  });
  assert.deepEqual(Buffer.from(encodedAuh), expectedAuh);

  // PlanetTravelPointListRequest: memberCount=3 (m_sequenceId commented out in C++).
  const expectedTravel = Buffer.concat([
    u16(3), u32(opcode('PlanetTravelPointListRequest')),
    i64('42'), text('endor'),
  ]);
  assert.deepEqual(
    Buffer.from(encodePlanetTravelPointListRequest({ networkId: '42', planetName: 'endor' })),
    expectedTravel,
  );

  // ClientCreateCharacter: m_appearanceData is #1, m_scaleFactor is #9.
  const expectedCreate = Buffer.concat([
    u16(14), u32(opcode('ClientCreateCharacter')),
    text('ap'), wide('nm'), text('tpl'), text('loc'),
    text('htpl'), text('hap'), text('prof'), Buffer.of(1),
    f32(1.25), wide('bio'), Buffer.of(0), text('st'), text('ws'),
  ]);
  assert.deepEqual(
    Buffer.from(encodeClientCreateCharacter({
      appearanceData: 'ap',
      characterName: 'nm',
      templateName: 'tpl',
      startingLocation: 'loc',
      hairTemplateName: 'htpl',
      hairAppearanceData: 'hap',
      profession: 'prof',
      jedi: true,
      scaleFactor: 1.25,
      biography: 'bio',
      useNewbieTutorial: false,
      skillTemplate: 'st',
      workingSkill: 'ws',
    })),
    expectedCreate,
  );
});

test('strict validation rejects truncation, trailing bytes, bad memberCount, invalid bools, enums, and non-finite numbers', () => {
  for (const c of makeCases()) {
    const packet = c.encode(c.value);
    for (let len = 0; len < packet.length; len += 1) {
      assertProtocolError(() => c.parse(packet.subarray(0, len)), `${c.name} trunc ${len}`);
    }
    assertProtocolError(() => c.parse(Buffer.concat([packet, Buffer.of(0)])), `${c.name} extra byte`);

    const badCount = Buffer.from(packet);
    badCount.writeUInt16LE(c.memberCount + 1, 0);
    assertProtocolError(() => c.parse(badCount), `${c.name} bad memberCount`);
  }

  // PlanetTravelPointListRequest with memberCount 4 must be rejected.
  const badTravel = Buffer.from(encodePlanetTravelPointListRequest({ networkId: '1', planetName: 'tatooine' }));
  badTravel.writeUInt16LE(4, 0);
  assertProtocolError(() => parsePlanetTravelPointListRequest(badTravel), 'travel memberCount 4');

  // Unknown opcode returns null from dispatcher.
  assert.equal(parseClientRequestMessage(Buffer.concat([u16(1), u32(opcode('UnknownReq'))])), null);

  // Bool byte > 1 rejected.
  const badConsent = encodeConsentResponseMessage({ networkId: '1', id: 1, response: true });
  badConsent[badConsent.length - 1] = 2;
  assertProtocolError(() => parseConsentResponseMessage(badConsent), 'ConsentResponseMessage bool=2');

  // Invalid AuctionQueryHeadersMessage enums and non-finite double.
  const baseAuh = makeCases()[0].value;
  assertInvalidError(() => encodeAuctionQueryHeadersMessage({ ...baseAuh, locationSearchType: 9 }), 'bad locationSearchType');
  assertInvalidError(() => encodeAuctionQueryHeadersMessage({ ...baseAuh, searchType: 99 }), 'bad searchType');
  assertInvalidError(() => encodeAuctionQueryHeadersMessage({ ...baseAuh, advancedSearchMatchAllAny: 4 }), 'bad matchAllAny');
  assertInvalidError(
    () => encodeAuctionQueryHeadersMessage({
      ...baseAuh,
      advancedSearch: [{ attributeNameCrc: 1, requiredAttribute: false, comparison: 1, floatMin: NaN, floatMax: 1 }],
    }),
    'NaN double',
  );
  assertInvalidError(
    () => encodeAuctionQueryHeadersMessage({
      ...baseAuh,
      advancedSearch: [{ attributeNameCrc: 1, requiredAttribute: false, comparison: 6, stringValue: 'x' }],
    }),
    'bad comparison',
  );

  // Mutating floatMin to Infinity on wire must be rejected.
  const infAuh = Buffer.from(encodeAuctionQueryHeadersMessage({
    ...baseAuh,
    textFilterAll: '',
    textFilterAny: '',
    advancedSearch: [{ attributeNameCrc: 1, requiredAttribute: false, comparison: 1, floatMin: 0, floatMax: 1 }],
  }));
  // Header(6) + 4*i32(16) + bool(1) + i32(4) + 2*emptyWide(8) + 2*i32(8) + bool(1) + listLen(4) + crc(4) + req(1) + cmp(1) = 54
  infAuh.writeDoubleLE(Infinity, 54);
  assertProtocolError(() => parseAuctionQueryHeadersMessage(infAuh), 'Infinity double on wire');

  // Out-of-range int64 / uint32 / bool / float32-overflow encoder inputs rejected.
  assertInvalidError(() => encodeDeleteCharacterMessage({ clusterId: -1, characterId: '1' }), 'negative clusterId');
  assertInvalidError(() => encodeAcceptAuctionMessage({ itemId: '9223372036854775808' }), 'int64 overflow');
  assertInvalidError(() => encodeConsentResponseMessage({ networkId: '1', id: 1, response: 'yes' }), 'non-bool response');
  assertInvalidError(
    () => encodeAddMapLocationMessage({
      planetName: 'tatooine',
      locationId: '1',
      locationName: 'x',
      locationX: 1e40,
      locationY: 0,
      category: 1,
      subCategory: 1,
    }),
    'float32 overflow (1e40)',
  );
  assertInvalidError(
    () => encodeAddMapLocationMessage({
      planetName: 'tatooine',
      locationId: '1',
      locationName: 'x',
      locationX: 0,
      locationY: -1e40,
      category: 1,
      subCategory: 1,
    }),
    'float32 underflow (-1e40)',
  );
});

test('long ASCII string (>= 65535 bytes) round-trips using Archive 0xffff + u32 prefix', () => {
  const longData = 'x'.repeat(65540);
  const pkt = encodeClientCreateCharacter({
    appearanceData: longData,
    characterName: 'Tester',
    templateName: 'object/creature/player/human_male.iff',
    startingLocation: 'mos_eisley',
    profession: 'combat_brawler',
  });
  const pktBuf = Buffer.from(pkt);
  assert.equal(pktBuf.readUInt16LE(6), 0xffff);
  assert.equal(pktBuf.readUInt32LE(8), 65540);
  const parsed = parseClientCreateCharacter(pkt);
  assert.equal(parsed.appearanceData.length, 65540);
});

test('deterministic fuzz on client request dispatcher never throws non-LoginError', () => {
  let seed = 0x13579bdf;
  const nextU32 = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  const cases = makeCases();
  let rejected = 0;
  for (let i = 0; i < 400; i += 1) {
    const c = cases[nextU32() % cases.length];
    const pkt = Buffer.from(c.encode(c.value));
    const flips = 1 + (nextU32() % 3);
    for (let f = 0; f < flips; f += 1) {
      pkt[nextU32() % pkt.length] ^= 1 << (nextU32() % 8);
    }
    const input = i % 4 === 0 ? pkt.subarray(0, nextU32() % pkt.length) : pkt;
    try {
      parseClientRequestMessage(input);
    } catch (err) {
      assert.ok(err instanceof LoginError && err.code === 'protocol', `unexpected error: ${err}`);
      rejected += 1;
    }
  }
  assert.ok(rejected > 0, 'expected fuzz rejections');
});
