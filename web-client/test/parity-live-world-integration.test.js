import test from 'node:test';
import assert from 'node:assert/strict';
import { opcode } from '../lib/login.js';
import {
  ALL_CREATURE_STATES,
  CREATURE_STATES,
  decodeAllStates,
  statusOf,
} from '../lib/status.js';
import {
  CREATURE_STATE_NAMES,
  POSTURES,
  PVP_FACTIONS,
  PVP_FLAGS,
} from '../lib/parity/combat-state-rules.js';
import { World } from '../lib/world.js';
import {
  encodeCmdStartScene,
  encodeSceneCreateObjectByName,
  encodeSceneEndBaselines,
} from '../lib/parity/core-world-messages.js';
import {
  encodeUpdatePostureMessage,
  encodeUpdatePvpStatusMessage,
} from '../lib/parity/hud-messages.js';
import { encodeServerWeatherMessage } from '../lib/parity/environment-messages.js';

const cat = (...parts) => Buffer.concat(parts);
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const msg = (name, ...fields) => cat(u16(fields.length + 1), u32(opcode(name)), ...fields);

function makeSubarray(bytes, padBefore = 5, padAfter = 3) {
  const backing = new Uint8Array(bytes.byteLength + padBefore + padAfter);
  backing.fill(0xaa);
  backing.set(bytes, padBefore);
  return backing.subarray(padBefore, padBefore + bytes.byteLength);
}

function makeDetachedUint8(size = 16) {
  const ab = new ArrayBuffer(size);
  const view = new Uint8Array(ab);
  view.fill(0x55);
  structuredClone(ab, { transfer: [ab] });
  return view;
}

function createFakeWorld(t, actor = { id: '9007199254740993', name: 'Pilot', galaxyId: 1 }) {
  const events = [];
  const sent = [];
  const ended = [];
  let peer;
  const world = new World(
    { character: actor, token: Buffer.from('tok') },
    (ev) => events.push(ev),
    (reason) => ended.push(reason),
  );
  world.start({}, class {
    constructor(_target, callbacks) { peer = callbacks; }
    send(bytes) { sent.push(bytes); }
    close() {}
  });
  t.after(() => world.close());
  peer.open();
  return { world, events, sent, ended, receive: peer.receive, actor };
}

test('lib/status.js preserves legacy statusOf labels while exposing full 41-state lookup and wound helpers', () => {
  // Legacy contract locked by existing callers/tests.
  assert.deepEqual(statusOf({ states: 1n << 4n }).active, ['Meditating']);
  assert.deepEqual(
    statusOf({ states: String((1n << 12n) | (1n << 23n)), posture: 8, level: 74 }),
    {
      posture: 'Sitting',
      level: 74,
      cash: undefined,
      bank: undefined,
      pools: [
        { name: 'Health', current: undefined, maximum: undefined },
        { name: 'Action', current: undefined, maximum: undefined },
        { name: 'Mind', current: undefined, maximum: undefined },
      ],
      active: ['Stunned', 'Poisoned'],
    },
  );
  assert.deepEqual(statusOf({ states: '9'.repeat(50_000), posture: 0 }).active, []);

  // Full 41-state States.def table matches combat-state-rules.js exactly.
  assert.equal(Object.isFrozen(ALL_CREATURE_STATES), true);
  assert.equal(Object.keys(ALL_CREATURE_STATES).length, 41);
  assert.equal(CREATURE_STATES.NumberOfStates, 41);
  for (let bit = 0; bit < 41; bit += 1) {
    assert.equal(ALL_CREATURE_STATES[bit], CREATURE_STATE_NAMES[bit]);
  }
  assert.equal(ALL_CREATURE_STATES[4], 'alert');
  assert.equal(ALL_CREATURE_STATES[36], 'electricBurned');
  assert.equal(ALL_CREATURE_STATES[40], 'kineticBurned');

  // decodeAllStates handles all 41 bits, decimal strings, unknown high bits, and invalid inputs.
  const all41 = (1n << 41n) - 1n;
  const decodedAll = decodeAllStates(all41);
  assert.equal(decodedAll.bits.length, 41);
  assert.deepEqual(decodedAll.names, CREATURE_STATE_NAMES);
  assert.equal(decodedAll.hasUnknownBits, false);
  assert.equal(decodedAll.unknownMask, 0n);

  const highMask = (1n << 4n) | (1n << 40n) | (1n << 50n);
  const decodedHigh = decodeAllStates(highMask.toString());
  assert.deepEqual(decodedHigh.bits, [4, 40]);
  assert.deepEqual(decodedHigh.names, ['alert', 'kineticBurned']);
  assert.equal(decodedHigh.hasUnknownBits, true);
  assert.equal(decodedHigh.unknownMask, 1n << 50n);

  const decodedSafeInt = decodeAllStates((1 << 1) | (1 << 24));
  assert.deepEqual(decodedSafeInt.bits, [1, 24]);
  assert.deepEqual(decodedSafeInt.names, ['combat', 'bleeding']);

  for (const bad of ['9'.repeat(50_000), '-1', 'abc', -1, NaN, Infinity, {}, []]) {
    const empty = decodeAllStates(bad);
    assert.deepEqual(empty, { raw: 0n, bits: [], names: [], hasUnknownBits: false, unknownMask: 0n });
  }
});

test('World wires ParityWorldSession live without altering existing emitted events', (t) => {
  const { world, events, receive, actor } = createFakeWorld(t);

  const initial = world.paritySnapshot();
  assert.deepEqual(initial.stats, {
    received: 0,
    decoded: 0,
    handled: 0,
    unhandled: 0,
    errors: 0,
    byOpcode: {},
  });
  assert.equal(typeof JSON.stringify(initial), 'string');

  const permit = msg('ClientPermissionsMessage', Buffer.of(1), Buffer.of(1), Buffer.of(0), Buffer.of(1));
  const scene = encodeCmdStartScene({
    disableWorldSnapshot: false,
    objectId: actor.id,
    sceneName: 'tatooine',
    startPosition: { x: 10, y: 20, z: 30 },
    startYaw: 1.5,
    templateName: 'object/creature/player/shared_human_male.iff',
    timeSeconds: '1234',
    serverEpoch: 1700000000,
  });
  const npcCreate = encodeSceneCreateObjectByName({
    networkId: '2001',
    transform: {
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      position: { x: 1, y: 2, z: 3 },
    },
    templateName: 'object/mobile/shared_guard.iff',
    hyperspace: false,
  });
  const posture = encodeUpdatePostureMessage({ target: '2001', posture: POSTURES.Sitting });
  const pvp = encodeUpdatePvpStatusMessage({
    target: '2001',
    flags: PVP_FLAGS.YouCanAttack | PVP_FLAGS.IsEnemy,
    factionId: PVP_FACTIONS.Imperial,
  });
  const weather = encodeServerWeatherMessage({
    index: 3,
    windVelocity: { x: 1, y: 0, z: -2 },
  });
  const actorBaseline = encodeSceneEndBaselines(actor.id);

  // Feed packets including non-zero byteOffset subarrays and parity-only HUD packets.
  receive(permit);
  receive(makeSubarray(scene));
  receive(makeSubarray(npcCreate));
  receive(makeSubarray(posture));
  receive(makeSubarray(pvp));
  receive(weather);
  receive(actorBaseline);
  receive(msg('CmdSceneReady'));
  world.tick(performance.now() + 2000);

  // Existing World event stream stays completely free of unsolicited parity events.
  assert.equal(events.some((ev) => ev.type === 'parity'), false);
  assert.deepEqual(
    events.filter((ev) => ev.type === 'state').map((ev) => ev.phase),
    ['connecting', 'authorizing', 'selecting', 'loading', 'ready'],
  );
  assert.equal(events.some((ev) => ev.type === 'environment' && ev.weather?.index === 3), true);

  // Live parity snapshot reflects both shared and parity-only packets.
  const snap = world.paritySnapshot();
  assert.equal(typeof JSON.stringify(snap), 'string');
  assert.equal(snap.stats.received, 6);
  assert.equal(snap.stats.decoded, 6);
  assert.equal(snap.stats.handled, 6);
  assert.equal(snap.stats.errors, 0);
  assert.equal(snap.stores.environment.weatherIndex, 3);
  assert.ok(snap.stores.entities.activeCount >= 2);
});

test('World parity bridge counts, guards malformed/unknown packets, and supports sendParityPacket/resetParity', (t) => {
  const { world, events, receive, actor } = createFakeWorld(t);

  const scene = encodeCmdStartScene({
    disableWorldSnapshot: false,
    objectId: actor.id,
    sceneName: 'naboo',
    startPosition: { x: 0, y: 0, z: 0 },
    startYaw: 0,
    templateName: 'object/creature/player/shared_human_male.iff',
    timeSeconds: '500',
    serverEpoch: 1700001000,
  });
  const weather = encodeServerWeatherMessage({
    index: 2,
    windVelocity: { x: 2, y: 0, z: 1 },
  });
  const posture = encodeUpdatePostureMessage({ target: actor.id, posture: POSTURES.Prone });
  const pvp = encodeUpdatePvpStatusMessage({
    target: actor.id,
    flags: PVP_FLAGS.Declared | PVP_FLAGS.IsPlayer,
    factionId: PVP_FACTIONS.Rebel,
  });

  // Invalid/empty/detached inputs are ignored safely by the parity guard (wire.parseWorld still enforces its own protocol errors).
  for (const invalid of [null, new Uint8Array(0), new Uint8Array(4), makeDetachedUint8(16)]) {
    assert.throws(() => receive(invalid), { code: 'protocol' });
  }
  assert.doesNotThrow(() => receive(cat(u16(1), u32(0xdeadbeef))));
  assert.equal(world.paritySnapshot().stats.received, 0);

  // Malformed packet carrying a known parity opcode is caught safely and never drops real handling.
  const badParity = cat(u16(2), u32(opcode('UpdatePostureMessage')), Buffer.of(1));
  assert.doesNotThrow(() => receive(badParity));
  assert.equal(world.paritySnapshot().stats.errors, 1);

  // Real World transition still proceeds normally after malformed packets.
  receive(msg('ClientPermissionsMessage', Buffer.of(1), Buffer.of(1), Buffer.of(0), Buffer.of(1)));
  receive(scene);
  receive(makeSubarray(posture));
  receive(makeSubarray(pvp));
  receive(weather);
  receive(encodeSceneEndBaselines(actor.id));

  assert.equal(events.findLast((ev) => ev.type === 'state')?.phase, 'loading');
  const snap = world.paritySnapshot();
  assert.equal(snap.stats.received, 6);
  assert.equal(snap.stats.decoded, 5);
  assert.equal(snap.stats.handled, 5);
  assert.equal(snap.stats.errors, 1);
  assert.equal(snap.stores.environment.weatherIndex, 2);

  // sendParityPacket routes directly and handles malformed packets without throwing.
  const badDirect = world.sendParityPacket(new Uint8Array(2));
  assert.equal(badDirect.ok, false);
  assert.equal(world.paritySnapshot().stats.errors, 2);

  const directWeather = world.sendParityPacket(
    encodeServerWeatherMessage({ index: 4, windVelocity: { x: 0, y: 1, z: 0 } }),
    { nowSec: 42 },
  );
  assert.equal(directWeather.ok, true);
  assert.deepEqual(directWeather.routed, ['environment']);
  assert.equal(world.paritySnapshot().stores.environment.weatherIndex, 4);

  // Unknown opcode via sendParityPacket returns ok: true, routed: [].
  const unknownDirect = world.sendParityPacket(cat(u16(1), u32(0xcafebabe)));
  assert.equal(unknownDirect.ok, true);
  assert.deepEqual(unknownDirect.routed, []);

  // resetParity clears all stats and stores while World remains usable.
  world.resetParity();
  const afterReset = world.paritySnapshot();
  assert.equal(afterReset.stats.received, 0);
  assert.equal(afterReset.stats.decoded, 0);
  assert.equal(afterReset.stats.handled, 0);
  assert.equal(afterReset.stats.errors, 0);
  assert.equal(afterReset.stores.environment.weatherIndex, 0);
  assert.equal(afterReset.stores.entities.activeCount, 0);

  // World remains active after resetParity.
  const postReset = world.sendParityPacket(encodeSceneEndBaselines(actor.id));
  assert.equal(postReset.ok, true);
  assert.equal(world.paritySnapshot().stats.received, 1);
});
