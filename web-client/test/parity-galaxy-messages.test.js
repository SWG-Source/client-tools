import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, opcode } from '../lib/login.js';
import {
  GALAXY_MESSAGE_NAMES,
  MAP_LOCATION_FLAGS,
  GalaxyMapTravelModel,
  parseGalaxyMessage,
  parseGetMapLocationsResponseMessage,
  parseGetSpecificMapLocationsResponseMessage,
  parsePopulateMissionBrowserMessage,
  parseEnterTicketPurchaseModeMessage,
  parsePlanetTravelPointListResponse,
  parseGuildResponseMessage,
  parseGcwRegionsRsp,
  parseGcwGroupsRsp,
  parseWhoListMessage,
  parseUpdateCellPermissionMessage,
  parseMessageRegionListCircleResponse,
  parseMessageRegionListRectResponse,
  parseGalaxyLoopTimesResponse,
} from '../lib/parity/galaxy-messages.js';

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
const str = (s) => {
  const bytes = Buffer.from(s, 'utf8');
  return bytes.length < 65535
    ? cat(u16(bytes.length), bytes)
    : cat(u16(65535), u32(bytes.length), bytes);
};
const wide = (s) => {
  const bytes = Buffer.from(s, 'utf16le');
  return cat(u32(s.length), bytes);
};
const autoArray = (items) => cat(u32(items.length), ...items);
const stdVector = (items) => cat(i32(items.length), ...items);
const stdMap = (entries) => cat(u32(entries.length), ...entries.flat());
const vec3 = (x, y, z) => cat(f32(x), f32(y), f32(z));
const mapLoc = ({ id, name, x, y, category, subCategory, flags }) =>
  cat(id64(id), wide(name), f32(x), f32(y), u8(category), u8(subCategory), u8(flags));
const msg = (name, ...fields) => cat(u16(fields.length + 1), u32(opcode(name)), ...fields);

function expectProtocolError(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof LoginError && err.code === 'protocol',
    label ?? 'expected LoginError("protocol")',
  );
}

function makeSamples() {
  return [
    {
      name: 'GetMapLocationsResponseMessage',
      parser: parseGetMapLocationsResponseMessage,
      packet: msg(
        'GetMapLocationsResponseMessage',
        str('tatooine'),
        autoArray([
          mapLoc({
            id: '100001',
            name: 'Mos Eisley',
            x: 3528.5,
            y: -4804.25,
            category: 1,
            subCategory: 2,
            flags: MAP_LOCATION_FLAGS.active,
          }),
        ]),
        autoArray([
          mapLoc({
            id: '100002',
            name: 'Dynamic Outpost',
            x: -100,
            y: 200,
            category: 3,
            subCategory: 0,
            flags: MAP_LOCATION_FLAGS.inactive,
          }),
        ]),
        autoArray([
          mapLoc({
            id: '100003',
            name: 'Player City',
            x: 500,
            y: -600,
            category: 1,
            subCategory: 9,
            flags: MAP_LOCATION_FLAGS.active | MAP_LOCATION_FLAGS.inactive,
          }),
        ]),
        i32(11),
        i32(22),
        i32(33),
      ),
    },
    {
      name: 'GetSpecificMapLocationsResponseMessage',
      parser: parseGetSpecificMapLocationsResponseMessage,
      packet: msg(
        'GetSpecificMapLocationsResponseMessage',
        stdVector([
          cat(
            str('naboo'),
            mapLoc({
              id: '200001',
              name: 'Bestine Battle',
              x: -1200,
              y: -3500,
              category: 7,
              subCategory: 1,
              flags: MAP_LOCATION_FLAGS.active,
            }),
          ),
        ]),
      ),
    },
    {
      name: 'PopulateMissionBrowserMessage',
      parser: parsePopulateMissionBrowserMessage,
      packet: msg(
        'PopulateMissionBrowserMessage',
        autoArray([id64('50001'), id64('50002'), id64('9007199254740993')]),
      ),
    },
    {
      name: 'EnterTicketPurchaseModeMessage',
      parser: parseEnterTicketPurchaseModeMessage,
      packet: msg('EnterTicketPurchaseModeMessage', str('corellia'), str('Coronet'), u8(1)),
    },
    {
      name: 'PlanetTravelPointListResponse',
      parser: parsePlanetTravelPointListResponse,
      packet: msg(
        'PlanetTravelPointListResponse',
        str('tatooine'),
        autoArray([str('Mos Eisley'), str('Anchorhead')]),
        autoArray([vec3(3528, 5, -4804), vec3(40, 52, -5348)]),
        autoArray([i32(250), i32(50)]),
        autoArray([u8(1), u8(0)]),
      ),
    },
    {
      name: 'GuildResponseMessage',
      parser: parseGuildResponseMessage,
      packet: msg('GuildResponseMessage', id64('424242'), str('Rebel Guard'), str('Captain')),
    },
    {
      name: 'GcwRegionsRsp',
      parser: parseGcwRegionsRsp,
      packet: msg(
        'GcwRegionsRsp',
        stdMap([
          [
            str('tatooine'),
            stdMap([
              [str('gcw_bestine'), cat(f32(-1290), f32(-3590), f32(256))],
              [str('__proto__'), cat(f32(10), f32(20), f32(30))],
            ]),
          ],
        ]),
      ),
    },
    {
      name: 'GcwGroupsRsp',
      parser: parseGcwGroupsRsp,
      packet: msg(
        'GcwGroupsRsp',
        stdMap([
          [
            str('combat'),
            stdMap([
              [str('pvp_kills'), i32(15)],
              [str('constructor'), i32(-3)],
            ]),
          ],
        ]),
      ),
    },
    {
      name: 'WhoListMessage::MESSAGE_TYPE',
      parser: parseWhoListMessage,
      packet: msg(
        'WhoListMessage::MESSAGE_TYPE',
        autoArray([wide('Luke'), wide('Leia \u2605')]),
      ),
    },
    {
      name: 'UpdateCellPermissionMessage',
      parser: parseUpdateCellPermissionMessage,
      packet: msg('UpdateCellPermissionMessage', u8(1), id64('777888')),
    },
    {
      name: 'MessageRegionListCircleResponse',
      parser: parseMessageRegionListCircleResponse,
      packet: msg(
        'MessageRegionListCircleResponse',
        wide('Bestine'),
        str('tatooine'),
        f32(-1290),
        f32(-3590),
        i32(1),
        i32(0),
        i32(1),
        i32(1),
        i32(1),
        i32(0),
        i32(5),
        i32(80),
        f32(400),
      ),
    },
    {
      name: 'MessageRegionListRectResponse',
      parser: parseMessageRegionListRectResponse,
      packet: msg(
        'MessageRegionListRectResponse',
        wide('NoBuildZone'),
        str('naboo'),
        f32(100),
        f32(200),
        i32(0),
        i32(0),
        i32(0),
        i32(0),
        i32(0),
        i32(1),
        i32(10),
        i32(90),
        f32(0), // unused m_radius present on wire per C++ MessageRegionListRectResponse.cpp:40,76
        f32(500),
        f32(600),
      ),
    },
    {
      name: 'GalaxyLoopTimesResponse',
      parser: parseGalaxyLoopTimesResponse,
      packet: msg('GalaxyLoopTimesResponse', u32(48), u32(52)),
    },
  ];
}

test('GALAXY_MESSAGE_NAMES lists all 13 wire message names', () => {
  assert.equal(GALAXY_MESSAGE_NAMES.length, 13);
  assert.ok(Object.isFrozen(GALAXY_MESSAGE_NAMES));
  assert.equal(new Set(GALAXY_MESSAGE_NAMES.map(opcode)).size, 13);
  assert.ok(GALAXY_MESSAGE_NAMES.includes('WhoListMessage::MESSAGE_TYPE'));
});

test('all 13 decoders parse exact C++ wire layouts', () => {
  const samples = makeSamples();
  assert.equal(samples.length, 13);

  const parsed = new Map();
  for (const sample of samples) {
    const viaDispatch = parseGalaxyMessage(sample.packet);
    const viaDirect = sample.parser(sample.packet);
    assert.deepEqual(viaDispatch, viaDirect, sample.name);
    assert.equal(viaDispatch.type, sample.name);
    parsed.set(sample.name, viaDispatch);
  }

  const mapMsg = parsed.get('GetMapLocationsResponseMessage');
  assert.equal(mapMsg.planetName, 'tatooine');
  assert.equal(mapMsg.mapLocationsStatic[0].active, true);
  assert.equal(mapMsg.mapLocationsStatic[0].inactive, false);
  assert.equal(mapMsg.mapLocationsDynamic[0].inactive, true);
  assert.equal(mapMsg.mapLocationsPersist[0].active, true);
  assert.equal(mapMsg.mapLocationsPersist[0].inactive, true);
  assert.deepEqual(
    [mapMsg.versionStatic, mapMsg.versionDynamic, mapMsg.versionPersist],
    [11, 22, 33],
  );

  const specific = parsed.get('GetSpecificMapLocationsResponseMessage');
  assert.equal(specific.entries.length, 1);
  assert.equal(specific.entries[0].planetName, 'naboo');
  assert.equal(specific.entries[0].location.locationName, 'Bestine Battle');

  assert.deepEqual(parsed.get('PopulateMissionBrowserMessage').missions, [
    '50001',
    '50002',
    '9007199254740993',
  ]);

  assert.deepEqual(parsed.get('EnterTicketPurchaseModeMessage'), {
    type: 'EnterTicketPurchaseModeMessage',
    planetName: 'corellia',
    travelPointName: 'Coronet',
    instantTravel: true,
  });

  const travel = parsed.get('PlanetTravelPointListResponse');
  assert.deepEqual(travel.travelPointNameList, ['Mos Eisley', 'Anchorhead']);
  assert.deepEqual(travel.travelPointPointList[1], { x: 40, y: 52, z: -5348 });
  assert.deepEqual(travel.travelPointCostList, [250, 50]);
  assert.deepEqual(travel.travelPointInterplanetaryList, [true, false]);

  assert.deepEqual(parsed.get('GuildResponseMessage'), {
    type: 'GuildResponseMessage',
    targetId: '424242',
    guildName: 'Rebel Guard',
    memberTitle: 'Captain',
  });

  const gcwRegions = parsed.get('GcwRegionsRsp');
  assert.deepEqual(gcwRegions.regions.get('tatooine').get('gcw_bestine'), {
    x: -1290,
    z: -3590,
    size: 256,
  });
  assert.equal(({}).polluted, undefined);
  assert.deepEqual(gcwRegions.regions.get('tatooine').get('__proto__'), {
    x: 10,
    z: 20,
    size: 30,
  });

  const gcwGroups = parsed.get('GcwGroupsRsp');
  assert.equal(gcwGroups.groups.get('combat').get('pvp_kills'), 15);
  assert.equal(gcwGroups.groups.get('combat').get('constructor'), -3);

  assert.deepEqual(parsed.get('WhoListMessage::MESSAGE_TYPE').data, ['Luke', 'Leia \u2605']);

  assert.deepEqual(parsed.get('UpdateCellPermissionMessage'), {
    type: 'UpdateCellPermissionMessage',
    allowed: true,
    target: '777888',
  });

  const circle = parsed.get('MessageRegionListCircleResponse');
  assert.equal(circle.shape, 'circle');
  assert.equal(circle.name, 'Bestine');
  assert.equal(circle.radius, 400);
  assert.equal(circle.minDifficulty, 5);
  assert.equal(circle.maxDifficulty, 80);

  const rect = parsed.get('MessageRegionListRectResponse');
  assert.equal(rect.shape, 'rect');
  assert.equal(rect.name, 'NoBuildZone');
  assert.equal(rect.radius, 0);
  assert.equal(rect.urWorldX, 500);
  assert.equal(rect.urWorldZ, 600);

  assert.deepEqual(parsed.get('GalaxyLoopTimesResponse'), {
    type: 'GalaxyLoopTimesResponse',
    currentFrameMilliseconds: 48,
    lastFrameMilliseconds: 52,
  });
});

test('extended string lengths, duplicate map keys, and empty payloads decode accurately', () => {
  const longText = 'A'.repeat(70000);
  const pkt = msg('GuildResponseMessage', id64('1'), str(longText), str(''));
  const guild = parseGuildResponseMessage(pkt);
  assert.equal(guild.guildName.length, 70000);
  assert.equal(guild.memberTitle, '');

  const dupMapPkt = msg(
    'GcwGroupsRsp',
    stdMap([
      [str('g'), stdMap([[str('k'), i32(1)], [str('k'), i32(99)]])],
    ]),
  );
  assert.equal(parseGcwGroupsRsp(dupMapPkt).groups.get('g').get('k'), 99);

  const emptyMap = parseGetMapLocationsResponseMessage(
    msg(
      'GetMapLocationsResponseMessage',
      str('dantooine'),
      autoArray([]),
      autoArray([]),
      autoArray([]),
      i32(0),
      i32(0),
      i32(0),
    ),
  );
  assert.equal(emptyMap.mapLocationsStatic.length, 0);
  assert.equal(parseWhoListMessage(msg('WhoListMessage::MESSAGE_TYPE', autoArray([]))).data.length, 0);
  assert.equal(
    parseGetSpecificMapLocationsResponseMessage(
      msg('GetSpecificMapLocationsResponseMessage', stdVector([])),
    ).entries.length,
    0,
  );
});

test('GalaxyMapTravelModel projects state, enforces version rules, and tests containment', () => {
  const model = new GalaxyMapTravelModel();
  for (const sample of makeSamples()) {
    assert.ok(model.receive(sample.packet));
  }

  // Category lookup & mutation isolation
  const cat1 = model.getMapLocations('tatooine', 1);
  assert.equal(cat1.length, 2);
  cat1[0].locationName = 'MUTATED';
  assert.equal(model.getMapLocations('tatooine', 1)[0].locationName, 'Mos Eisley');

  // Same non-zero version does not overwrite existing layer
  const stalePkt = msg(
    'GetMapLocationsResponseMessage',
    str('tatooine'),
    autoArray([]),
    autoArray([]),
    autoArray([]),
    i32(11),
    i32(22),
    i32(33),
  );
  model.receive(stalePkt);
  assert.equal(model.getMapLocations('tatooine').length, 3);
  assert.deepEqual(model.getMapVersions('tatooine'), {
    versionStatic: 11,
    versionDynamic: 22,
    versionPersist: 33,
  });

  // Version 0 forces update even when previous version was 0
  const force0 = msg(
    'GetMapLocationsResponseMessage',
    str('tatooine'),
    autoArray([]),
    autoArray([
      mapLoc({
        id: '9',
        name: 'Forced',
        x: 0,
        y: 0,
        category: 4,
        subCategory: 0,
        flags: 0,
      }),
    ]),
    autoArray([]),
    i32(0),
    i32(0),
    i32(0),
  );
  model.receive(force0);
  assert.equal(model.getMapLocations('tatooine').length, 1);
  assert.equal(model.getMapLocations('tatooine', 4)[0].locationName, 'Forced');

  // Specific map locations replace previous snapshot
  assert.equal(model.getSpecificMapLocation('naboo').locationId, '200001');
  model.receive(msg('GetSpecificMapLocationsResponseMessage', stdVector([])));
  assert.equal(model.getSpecificMapLocation('naboo'), null);

  // Travel points & ticket purchase mode
  assert.equal(model.getTravelPoints('tatooine').length, 2);
  assert.equal(model.findTravelPoint('tatooine', 'Anchorhead').interplanetary, false);
  assert.equal(model.findTravelPoint('tatooine', 'Missing'), null);
  assert.deepEqual(model.getTicketPurchaseMode(), {
    planetName: 'corellia',
    travelPointName: 'Coronet',
    instantTravel: true,
  });

  // Missions, guild, GCW, who, cell permissions, loop times
  assert.deepEqual(model.getMissions(), ['50001', '50002', '9007199254740993']);
  assert.equal(model.getGuild('424242').guildName, 'Rebel Guard');
  assert.equal(model.getGuild('999'), null);
  assert.equal(model.gcwRegionsContaining('tatooine', -1290, -3590).length, 1);
  assert.equal(model.gcwRegionsContaining('tatooine', 0, 0)[0].name, '__proto__');
  assert.equal(model.gcwRegionsContaining('tatooine', 100, 100).length, 0);
  assert.equal(model.getGcwGroups('combat').get('pvp_kills'), 15);
  assert.deepEqual(model.getWhoList(), ['Luke', 'Leia \u2605']);
  assert.equal(model.getCellPermission('777888'), true);
  assert.equal(model.getCellPermission('111'), null);
  model.receive(msg('UpdateCellPermissionMessage', u8(0), id64('777888')));
  assert.equal(model.getCellPermission('777888'), false);
  assert.deepEqual(model.getLoopTimes(), {
    currentFrameMilliseconds: 48,
    lastFrameMilliseconds: 52,
  });

  // Circle region containment (interior, boundary, exterior, wrong planet, NaN)
  assert.equal(model.regionsContaining('tatooine', -1290, -3590).length, 1);
  assert.equal(model.regionsContaining('tatooine', -890, -3590).length, 1);
  assert.equal(model.regionsContaining('tatooine', -889.9, -3590).length, 0);
  assert.equal(model.regionsContaining('naboo', -1290, -3590).length, 0);
  assert.equal(model.regionsContaining('tatooine', Number.NaN, 0).length, 0);

  // Rect region containment (including inverted corners and negative circle radius)
  assert.equal(model.regionsContaining('naboo', 300, 400).length, 1);
  assert.equal(model.regionsContaining('naboo', 100, 600).length, 1);
  assert.equal(model.regionsContaining('naboo', 99.9, 400).length, 0);
  model.receive(
    msg(
      'MessageRegionListRectResponse',
      wide('Inverted'),
      str('naboo'),
      f32(50),
      f32(50),
      i32(0),
      i32(0),
      i32(0),
      i32(0),
      i32(0),
      i32(0),
      i32(0),
      i32(0),
      f32(0),
      f32(-50),
      f32(-50),
    ),
  );
  assert.equal(model.regionsContaining('naboo', 0, 0).length, 1);
  model.receive(
    msg(
      'MessageRegionListCircleResponse',
      wide('NegativeRadius'),
      str('rori'),
      f32(0),
      f32(0),
      i32(0),
      i32(0),
      i32(0),
      i32(0),
      i32(0),
      i32(0),
      i32(0),
      i32(0),
      f32(-10),
    ),
  );
  assert.equal(model.regionsContaining('rori', 0, 0).length, 0);

  const snap = model.snapshot();
  assert.equal(snap.regionCount, 4);
  assert.equal(snap.missionCount, 3);
});

test('adversarial truncation, trailing bytes, and header tampering fail strictly', () => {
  for (const sample of makeSamples()) {
    // Every prefix truncation must fail.
    for (let len = 0; len < sample.packet.length; len += 1) {
      expectProtocolError(
        () => parseGalaxyMessage(sample.packet.subarray(0, len)),
        `${sample.name} truncated at ${len}`,
      );
    }

    // Trailing byte must fail.
    expectProtocolError(
      () => parseGalaxyMessage(cat(sample.packet, u8(0))),
      `${sample.name} trailing byte`,
    );

    // Wrong memberCount must fail.
    const badMembers = Buffer.from(sample.packet);
    badMembers.writeUInt16LE(badMembers.readUInt16LE(0) + 1, 0);
    expectProtocolError(
      () => sample.parser(badMembers),
      `${sample.name} bad memberCount`,
    );

    // Wrong opcode must fail direct parser.
    const badOp = Buffer.from(sample.packet);
    badOp.writeUInt32LE(opcode('DefinitelyNotThisMessage'), 2);
    expectProtocolError(() => sample.parser(badOp), `${sample.name} wrong opcode`);
  }

  // Unknown opcode returns null from dispatcher.
  assert.equal(parseGalaxyMessage(msg('UnknownGalaxyMessage')), null);

  // Invalid inputs.
  for (const bad of [null, undefined, 'str', 123, {}]) {
    expectProtocolError(() => parseGalaxyMessage(bad));
  }
});

test('adversarial field validation rejects invalid bools, floats, lengths, and mismatched arrays', () => {
  // Invalid bool byte
  expectProtocolError(() =>
    parseEnterTicketPurchaseModeMessage(
      msg('EnterTicketPurchaseModeMessage', str('naboo'), str('Theed'), u8(2)),
    ),
  );
  expectProtocolError(() =>
    parseUpdateCellPermissionMessage(msg('UpdateCellPermissionMessage', u8(255), id64('1'))),
  );

  // NaN / Infinity floats
  expectProtocolError(() =>
    parseMessageRegionListCircleResponse(
      msg(
        'MessageRegionListCircleResponse',
        wide('Bad'),
        str('naboo'),
        f32(Number.NaN),
        f32(0),
        i32(0),
        i32(0),
        i32(0),
        i32(0),
        i32(0),
        i32(0),
        i32(0),
        i32(0),
        f32(10),
      ),
    ),
  );
  expectProtocolError(() =>
    parseMessageRegionListRectResponse(
      msg(
        'MessageRegionListRectResponse',
        wide('Bad'),
        str('naboo'),
        f32(0),
        f32(0),
        i32(0),
        i32(0),
        i32(0),
        i32(0),
        i32(0),
        i32(0),
        i32(0),
        i32(0),
        f32(Number.POSITIVE_INFINITY),
        f32(10),
        f32(10),
      ),
    ),
  );

  // Negative std::vector length
  expectProtocolError(() =>
    parseGetSpecificMapLocationsResponseMessage(
      msg('GetSpecificMapLocationsResponseMessage', i32(-1)),
    ),
  );

  // Forged huge AutoArray / std::map lengths
  expectProtocolError(() =>
    parsePopulateMissionBrowserMessage(msg('PopulateMissionBrowserMessage', u32(0xffffffff))),
  );
  expectProtocolError(() => parseGcwRegionsRsp(msg('GcwRegionsRsp', u32(100000))));
  expectProtocolError(() => parseGcwGroupsRsp(msg('GcwGroupsRsp', u32(20000))));
  expectProtocolError(() =>
    parseWhoListMessage(msg('WhoListMessage::MESSAGE_TYPE', u32(50000))),
  );

  // Mismatched parallel array lengths in PlanetTravelPointListResponse
  expectProtocolError(() =>
    parsePlanetTravelPointListResponse(
      msg(
        'PlanetTravelPointListResponse',
        str('naboo'),
        autoArray([str('Theed'), str('Moenia')]),
        autoArray([vec3(0, 0, 0)]),
        autoArray([i32(100), i32(100)]),
        autoArray([u8(1), u8(0)]),
      ),
    ),
  );

  // Non-canonical WhoListMessage opcode name must NOT dispatch
  assert.equal(parseGalaxyMessage(msg('WhoListMessage', autoArray([]))), null);

  // Deterministic PRNG fuzzing across all 13 opcodes
  let seed = 0x13579bdf;
  const nextByte = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 24;
  };
  for (let i = 0; i < 650; i += 1) {
    const name = GALAXY_MESSAGE_NAMES[i % GALAXY_MESSAGE_NAMES.length];
    const bodyLen = i % 64;
    const body = Buffer.alloc(bodyLen);
    for (let j = 0; j < bodyLen; j += 1) body[j] = nextByte();
    const pkt = cat(u16((i % 20) + 1), u32(opcode(name)), body);
    try {
      parseGalaxyMessage(pkt);
    } catch (err) {
      assert.ok(
        err instanceof LoginError && err.code === 'protocol',
        `unexpected error on fuzz #${i} (${name}): ${err}`,
      );
    }
  }
});
