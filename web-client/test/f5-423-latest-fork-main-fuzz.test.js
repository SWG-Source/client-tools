import assert from 'node:assert/strict';
import test from 'node:test';
import { LoginError, opcode } from '../lib/login.js';
import { parseCharacterMessage, CharacterStateStore } from '../lib/parity/character-messages.js';
import { parseObjControllerMessage, parseControllerPayload, CM_CODES } from '../lib/parity/controller-messages.js';
import { parseEconomyMessage, BazaarSurveyModel } from '../lib/parity/economy-messages.js';
import { parseGalaxyMessage, GalaxyMapTravelModel } from '../lib/parity/galaxy-messages.js';
import { parseHudMessage } from '../lib/parity/hud-messages.js';
import { parseSpaceMessage, SpaceFlightTracker } from '../lib/parity/space-messages.js';
import { parseTradeMessage } from '../lib/parity/trade-messages.js';
import { EnvironmentClock, WorldSpatialIndex } from '../lib/parity/world-tier0.js';

function makeOffsetView(bytes, lead = 3, tail = 4) {
  const raw = new Uint8Array(lead + bytes.length + tail);
  raw.set(bytes, lead);
  return raw.subarray(lead, lead + bytes.length);
}

function packetHeader(name, memberCount = 1) {
  const out = new Uint8Array(6);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, memberCount, true);
  dv.setUint32(2, opcode(name), true);
  return out;
}

test('parity decoders: economy-messages and galaxy-messages accept plain and offset Uint8Array views', () => {
  for (const [label, fn, name] of [
    ['economy unknown', parseEconomyMessage, null],
    ['economy known', parseEconomyMessage, 'BidAuctionResponseMessage'],
    ['galaxy unknown', parseGalaxyMessage, null],
    ['galaxy known', parseGalaxyMessage, 'PlanetTravelPointListResponse'],
  ]) {
    const raw = name ? packetHeader(name) : new Uint8Array(6);
    for (const input of [raw, makeOffsetView(raw)]) {
      if (name === null) {
        const result = fn(input);
        assert.ok(result === undefined || result === null, `${label} expected unknown result`);
      } else {
        assert.throws(() => fn(input), error => {
          assert.ok(error instanceof LoginError, `${label} threw ${error.constructor.name}: ${error.message}`);
          assert.equal(error.code, 'protocol');
          return true;
        });
      }
    }
  }
});

test('parity decoders: deterministic fuzzing across all 7 Wave-1 modules rejects malformed inputs with LoginError only', () => {
  let seed = 0x5f3759df;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const codes = Object.values(CM_CODES);

  const cases = [
    [parseCharacterMessage, ['CharacterSheetResponseMessage', 'FactionResponseMessage', 'PlayerMoneyResponse']],
    [parseEconomyMessage, ['AuctionQueryResponseMessage', 'SurveyMessage', 'IsVendorOwnerResponseMessage']],
    [parseGalaxyMessage, ['PlanetTravelPointListResponse', 'MapLocationsMessage', 'SetWaypointsMessage']],
    [parseHudMessage, ['UpdatePostureMessage', 'ConGenericMessage', 'ExecuteConsoleCommand']],
    [parseSpaceMessage, ['ShipUpdateTransformMessage', 'CreateMissileMessage', 'DestroyShipMessage']],
    [parseTradeMessage, ['AcceptTransactionMessage', 'GiveMoneyMessage', 'ConsentRequestMessage']],
  ];

  for (const [fn, names] of cases) {
    for (let i = 0; i < 250; i++) {
      const len = rand() % 72;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = rand() & 0xff;
      if (len >= 6 && (rand() & 1)) {
        const dv = new DataView(buf.buffer);
        dv.setUint16(0, rand() % 5, true);
        dv.setUint32(2, opcode(names[rand() % names.length]), true);
      }
      const input = (i & 1) ? makeOffsetView(buf) : Buffer.from(buf);
      try { fn(input); } catch (error) {
        assert.ok(error instanceof LoginError, `unexpected ${error.constructor.name}: ${error.message}`);
      }
    }
    for (const bad of [null, undefined, 'x', 42, {}, [], new ArrayBuffer(8)]) {
      assert.throws(() => fn(bad), LoginError);
    }
  }

  for (let i = 0; i < 250; i++) {
    const len = rand() % 72;
    const buf = new Uint8Array(len);
    for (let j = 0; j < len; j++) buf[j] = rand() & 0xff;
    if (len >= 18 && (rand() & 1)) {
      const dv = new DataView(buf.buffer);
      dv.setUint16(0, 5, true);
      dv.setUint32(2, opcode('ObjControllerMessage'), true);
      dv.setUint32(6, rand() % 4, true);
      dv.setUint32(10, codes[rand() % codes.length], true);
    }
    try { parseObjControllerMessage((i & 1) ? makeOffsetView(buf) : Buffer.from(buf)); } catch (error) {
      assert.ok(error instanceof LoginError, `controller unexpected ${error.constructor.name}: ${error.message}`);
    }
  }

  for (const bad of ['__proto__', 'constructor', 'prototype', 'toString', NaN, Infinity]) {
    assert.throws(() => parseControllerPayload(bad, Buffer.alloc(0)), LoginError);
  }
  assert.equal(parseControllerPayload(-1, Buffer.alloc(0)).decoded, false);
});

test('parity models: prototype keys and boundary limits fail safely without Object.prototype pollution', () => {
  const before = Object.getOwnPropertyNames(Object.prototype).join(',');
  const protoKeys = ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty'];
  const galaxy = new GalaxyMapTravelModel();
  const bazaar = new BazaarSurveyModel();
  const chars = new CharacterStateStore();
  const space = new SpaceFlightTracker({ maxLightningEvents: 2 });

  for (const key of protoKeys) {
    galaxy.apply({
      type: 'PlanetTravelPointListResponse',
      planetName: key,
      travelPointNameList: [key],
      travelPointPointList: [{ x: 0, y: 0, z: 0 }],
      travelPointCostList: [0],
      travelPointInterplanetaryList: [false],
    });
    bazaar.apply({
      type: 'SurveyMessage',
      data: [{ x: 0, y: 0, z: 0, efficiency: 0.5 }],
    });
    chars.apply({
      type: 'CharacterNameChanged',
      clusterName: key,
      characterId: key,
      newName: key,
    });
    space.apply({
      type: 'CreateNebulaLightningMessage',
      lightningId: key, nebulaId: 1, syncStampStart: 0, syncStampEnd: 1,
      endpoint0: { x: 0, y: 0, z: 0 }, endpoint1: { x: 1, y: 1, z: 1 },
    });
  }

  assert.equal(Object.getOwnPropertyNames(Object.prototype).join(','), before);
  assert.equal(space.snapshot().lightningEvents.length, 2);
  assert.throws(() => new WorldSpatialIndex({ maxNodes: 0 }), /positive integer/);
  assert.throws(() => new EnvironmentClock().advance(NaN), /finite/);
});
