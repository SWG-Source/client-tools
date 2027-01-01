import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError, opcode } from '../lib/login.js';
import {
  parseParityControllerPayload,
  parseParityMessage,
  parseParityObjectMessage,
} from '../lib/parity/index.js';
import { CM_CODES } from '../lib/parity/controller-messages.js';
import { CONTROLLER_WAVE2_CODES } from '../lib/parity/controller-wave2.js';
import { CONTROLLER_WAVE3_CODES } from '../lib/parity/controller-wave3.js';
import { CONTROLLER_WAVE4_CODES } from '../lib/parity/controller-wave4.js';
import { CONTROLLER_WAVE5_CODES } from '../lib/parity/controller-wave5.js';
import {
  SCENARIO_BUILDERS,
  buildAllScenarios,
  buildBazaarSurveyScenario,
  buildChatSocialScenario,
  buildCombatScenario,
  buildIndoorDungeonScenario,
  buildOutdoorWorldScenario,
  buildSpaceFlightScenario,
  buildTradeScenario,
  listScenarios,
  runScenarioRoundTrip,
} from '../lib/parity/protocol-simulator.js';

const OPCODE_BASELINES = opcode('BaselinesMessage');
const OPCODE_DELTAS = opcode('DeltasMessage');
const OPCODE_OBJ_CONTROLLER = opcode('ObjControllerMessage');

function decodePacket(packet) {
  const { bytes } = packet;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const cmd = view.getUint32(2, true);
  if (cmd === OPCODE_BASELINES || cmd === OPCODE_DELTAS) {
    return parseParityObjectMessage(bytes);
  }
  if (cmd === OPCODE_OBJ_CONTROLLER) {
    const cmCode = view.getInt32(10, true);
    return { cmCode, payload: parseParityControllerPayload(cmCode, bytes.subarray(26)) };
  }
  return parseParityMessage(bytes);
}

function assertPacketListIdentical(a, b, label) {
  assert.equal(a.name, b.name, `${label}: scenario name mismatch`);
  assert.equal(a.description, b.description, `${label}: description mismatch`);
  assert.deepEqual(a.expected, b.expected, `${label}: expected metadata mismatch`);
  assert.equal(a.packets.length, b.packets.length, `${label}: packet count mismatch`);
  for (let i = 0; i < a.packets.length; i += 1) {
    assert.equal(a.packets[i].opcode, b.packets[i].opcode, `${label}[${i}]: opcode mismatch`);
    assert.equal(a.packets[i].name, b.packets[i].name, `${label}[${i}]: name mismatch`);
    assert.deepEqual(a.packets[i].bytes, b.packets[i].bytes, `${label}[${i}]: bytes not identical`);
  }
}

function assertCleanRoundTrip(scenario) {
  assert.ok(scenario.packets.length > 0, `${scenario.name}: expected non-empty packet list`);
  for (const [i, pkt] of scenario.packets.entries()) {
    assert.ok(pkt.bytes instanceof Uint8Array, `${scenario.name}[${i}] ${pkt.name}: must be Uint8Array`);
    assert.equal(Buffer.isBuffer(pkt.bytes), false, `${scenario.name}[${i}] ${pkt.name}: must be plain Uint8Array`);
    assert.ok(pkt.bytes.byteLength >= 6, `${scenario.name}[${i}] ${pkt.name}: packet too short`);
    assert.equal(pkt.opcode, opcode(pkt.name), `${scenario.name}[${i}] ${pkt.name}: opcode mismatch`);
  }
  const report = runScenarioRoundTrip(scenario);
  assert.equal(report.name, scenario.name);
  assert.equal(report.total, scenario.packets.length);
  assert.equal(report.failed, 0, `${scenario.name}: round-trip errors: ${JSON.stringify(report.errors)}`);
  assert.equal(report.decoded, report.total);
  assert.deepEqual(report.errors, []);
  assert.ok(report.opcodes.length > 0);
  return report;
}

test('registry exports all 7 scenario builders and buildAllScenarios builds them all', () => {
  const names = listScenarios();
  assert.deepEqual(names, [
    'indoor-dungeon',
    'outdoor-world',
    'trade',
    'combat',
    'bazaar-survey',
    'space-flight',
    'chat-social',
  ]);
  for (const name of names) {
    assert.equal(typeof SCENARIO_BUILDERS[name], 'function');
  }
  const all = buildAllScenarios();
  assert.equal(all.length, 7);
  assert.deepEqual(all.map((s) => s.name), names);
});

test('all 7 scenarios (plus trade abort variant) are deterministic and round-trip cleanly', () => {
  const cases = [
    ['indoor-dungeon', () => buildIndoorDungeonScenario()],
    ['outdoor-world', () => buildOutdoorWorldScenario()],
    ['trade', () => buildTradeScenario()],
    ['trade-abort', () => buildTradeScenario({ abort: true })],
    ['combat', () => buildCombatScenario()],
    ['bazaar-survey', () => buildBazaarSurveyScenario()],
    ['space-flight', () => buildSpaceFlightScenario()],
    ['chat-social', () => buildChatSocialScenario()],
  ];

  for (const [label, build] of cases) {
    const first = build();
    const second = build();
    assertPacketListIdentical(first, second, label);
    assertCleanRoundTrip(first);
  }
});

test('indoor dungeon covers BUIO, SCLT, CREO, TANO, PLAY, containment, movement, posture, deltas, and destroy', () => {
  const s = buildIndoorDungeonScenario();
  const decoded = s.packets.map(decodePacket);
  const tags = new Set(decoded.map((d) => d?.tagName ?? d?.objectType).filter(Boolean));
  assert.deepEqual([...tags].sort(), ['BUIO', 'CREO', 'PLAY', 'SCLT', 'TANO']);

  const cmCodes = decoded.filter((d) => d?.cmCode !== undefined).map((d) => d.cmCode);
  assert.ok(cmCodes.includes(CM_CODES.CM_netUpdateTransformWithParent));
  assert.ok(cmCodes.includes(CM_CODES.CM_setPosture));

  const names = s.packets.map((p) => p.name);
  assert.ok(names.includes('SceneCreateObjectByCrc'));
  assert.ok(names.includes('UpdateContainmentMessage'));
  assert.ok(names.includes('CmdStartScene'));
  assert.ok(names.includes('CmdSceneReady'));
  assert.ok(names.includes('DeltasMessage'));
  assert.ok(names.includes('SceneDestroyObject'));
});

test('outdoor world covers time, weather, WAYP, CREO, TANO, VEHO, movement, and destroy', () => {
  const s = buildOutdoorWorldScenario();
  const decoded = s.packets.map(decodePacket);
  const tags = new Set(decoded.map((d) => d?.tagName ?? d?.objectType).filter(Boolean));
  assert.deepEqual([...tags].sort(), ['CREO', 'TANO', 'VEHO', 'WAYP']);

  const weather = decoded.find((d) => d?.type === 'ServerWeatherMessage');
  assert.equal(weather.index, s.expected.weatherIndex);
  const names = s.packets.map((p) => p.name);
  assert.ok(names.includes('ServerTimeMessage'));
  assert.ok(names.includes('ServerNowEpochTime'));
  assert.ok(names.includes('ClientMfdStatusUpdateMessage'));
  assert.ok(names.includes('SceneDestroyObject'));
});

test('trade supports both commit and abort variants', () => {
  const commit = buildTradeScenario({ abort: false });
  const abort = buildTradeScenario({ abort: true });
  assert.equal(commit.expected.outcome, 'completed');
  assert.equal(commit.expected.aborted, false);
  assert.equal(abort.expected.outcome, 'aborted');
  assert.equal(abort.expected.aborted, true);

  const commitNames = commit.packets.map((p) => p.name);
  assert.ok(commitNames.includes('BeginTradeMessage'));
  assert.ok(commitNames.includes('AddItemMessage'));
  assert.ok(commitNames.includes('GiveMoneyMessage'));
  assert.ok(commitNames.includes('AcceptTransactionMessage'));
  assert.ok(commitNames.includes('BeginVerificationMessage'));
  assert.ok(commitNames.includes('VerifyTradeMessage'));
  assert.ok(commitNames.includes('TradeCompleteMessage'));
  assert.equal(commitNames.includes('AbortTradeMessage'), false);

  const abortNames = abort.packets.map((p) => p.name);
  assert.ok(abortNames.includes('BeginTradeMessage'));
  assert.ok(abortNames.includes('AbortTradeMessage'));
  assert.equal(abortNames.includes('TradeCompleteMessage'), false);

  const commitReport = assertCleanRoundTrip(commit);
  const abortReport = assertCleanRoundTrip(abort);
  assert.ok(commitReport.opcodes.includes(opcode('TradeCompleteMessage')));
  assert.ok(abortReport.opcodes.includes(opcode('AbortTradeMessage')));
});

test('combat covers targeting, command queue, combat action/damage/spam/text, effects, and incapacitation recovery', () => {
  const s = buildCombatScenario();
  const decoded = s.packets.map(decodePacket);
  const cmCodes = decoded.filter((d) => d?.cmCode !== undefined).map((d) => d.cmCode);
  assert.ok(cmCodes.includes(CONTROLLER_WAVE5_CODES.CM_clientLookAtTarget));
  assert.ok(cmCodes.includes(CM_CODES.CM_commandQueueEnqueue));
  assert.ok(cmCodes.includes(CONTROLLER_WAVE4_CODES.CM_combatAction));
  assert.ok(cmCodes.includes(CONTROLLER_WAVE4_CODES.CM_combatDamage));
  assert.ok(cmCodes.includes(CONTROLLER_WAVE4_CODES.CM_opponentInfo));
  assert.ok(cmCodes.includes(CM_CODES.CM_combatSpam));
  assert.ok(cmCodes.includes(CONTROLLER_WAVE2_CODES.CM_showCombatText));
  assert.ok(cmCodes.includes(CM_CODES.CM_setPosture));

  const postures = decoded.filter((d) => d?.type === 'UpdatePostureMessage').map((d) => d.posture);
  assert.deepEqual(postures, [13, 0]);
});

test('bazaar-survey covers auction lifecycle, vendor ownership, harvester, survey results, and RCNO', () => {
  const s = buildBazaarSurveyScenario();
  const decoded = s.packets.map(decodePacket);
  const names = s.packets.map((p) => p.name);
  for (const required of [
    'CommoditiesItemTypeListRequest',
    'CommoditiesResourceTypeListRequest',
    'AuctionQueryHeadersMessage',
    'AuctionQueryHeadersResponseMessage',
    'CreateAuctionMessage',
    'CreateAuctionResponseMessage',
    'BidAuctionMessage',
    'BidAuctionResponseMessage',
    'RetrieveAuctionItemMessage',
    'RetrieveAuctionItemResponseMessage',
    'IsVendorOwnerResponseMessage',
    'ResourceHarvesterActivatePageMessage::MESSAGE_TYPE',
    'ResourceListForSurveyMessage',
    'SurveyMessage',
  ]) {
    assert.ok(names.includes(required), `missing ${required}`);
  }
  const survey = decoded.find((d) => d?.type === 'SurveyMessage');
  assert.equal(survey.data.length, 2);
  const rcno = decoded.filter((d) => d?.objectType === 'RCNO');
  assert.equal(rcno.length, 2);
  const cmCodes = decoded.filter((d) => d?.cmCode !== undefined).map((d) => d.cmCode);
  assert.ok(cmCodes.includes(CONTROLLER_WAVE3_CODES.CM_clientResourceHarvesterActivate));
  assert.ok(cmCodes.includes(CONTROLLER_WAVE3_CODES.CM_clientResourceHarvesterSurvey));
});

test('space-flight covers SHIP pkg 1/3/4/6, MSCO 3/6/7, transforms, targeting, weapons, missiles, hyperspace, and destroy', () => {
  const s = buildSpaceFlightScenario();
  const decoded = s.packets.map(decodePacket);
  const shipPkgs = decoded
    .filter((d) => d?.objectType === 'SHIP' && d?.messageType !== 'DeltasMessage' && d?.fields)
    .map((d) => d.packageId)
    .sort((a, b) => a - b);
  assert.deepEqual(shipPkgs, [1, 3, 4, 6]);

  const mscoPkgs = decoded
    .filter((d) => d?.tagName === 'MSCO')
    .map((d) => d.packageId)
    .sort((a, b) => a - b);
  assert.deepEqual(mscoPkgs, [3, 6, 7]);

  const names = s.packets.map((p) => p.name);
  for (const required of [
    'ShipUpdateTransformMessage',
    'ShipUpdateTransformCollisionMessage',
    'CreateMissileMessage',
    'UpdateMissileMessage',
    'DestroyShipComponentMessage',
    'HyperspaceMessage',
    'DestroyShipMessage',
  ]) {
    assert.ok(names.includes(required), `missing ${required}`);
  }
});

test('chat-social covers room lifecycle, friend/ignore, mail, voice, SUI, ticket, and holocron', () => {
  const s = buildChatSocialScenario();
  const names = s.packets.map((p) => p.name);
  for (const required of [
    'ChatCreateRoom',
    'ChatRequestRoomList',
    'ChatQueryRoom',
    'ChatEnterRoomById',
    'ChatSendToRoom',
    'ChatOnLeaveRoom',
    'ChatDestroyRoom',
    'ChatChangeFriendStatus',
    'ChatChangeIgnoreStatus',
    'ChatPersistentMessageToServer',
    'VoiceChatGetChannel',
    'VoiceChatKick',
    'SuiCreatePageMessage',
    'SuiEventNotification',
    'SuiForceClosePage',
    'CreateTicketMessage',
    'OpenHolocronToPageMessage',
    'CloseHolocronMessage',
  ]) {
    assert.ok(names.includes(required), `missing ${required}`);
  }
});

test('invalid options and malformed round-trip inputs are rejected safely', () => {
  for (const bad of [null, 'bad', 42, []]) {
    assert.throws(() => buildIndoorDungeonScenario(bad), (err) => err instanceof LoginError && err.code === 'invalid');
    assert.throws(() => buildOutdoorWorldScenario(bad), (err) => err instanceof LoginError && err.code === 'invalid');
    assert.throws(() => buildTradeScenario(bad), (err) => err instanceof LoginError && err.code === 'invalid');
    assert.throws(() => buildCombatScenario(bad), (err) => err instanceof LoginError && err.code === 'invalid');
    assert.throws(() => buildBazaarSurveyScenario(bad), (err) => err instanceof LoginError && err.code === 'invalid');
    assert.throws(() => buildSpaceFlightScenario(bad), (err) => err instanceof LoginError && err.code === 'invalid');
    assert.throws(() => buildChatSocialScenario(bad), (err) => err instanceof LoginError && err.code === 'invalid');
    assert.throws(() => buildAllScenarios(bad), (err) => err instanceof LoginError && err.code === 'invalid');
  }
  assert.throws(() => buildTradeScenario({ abort: 'yes' }), (err) => err instanceof LoginError && err.code === 'invalid');
  assert.throws(() => runScenarioRoundTrip(null), (err) => err instanceof LoginError && err.code === 'invalid');
  assert.throws(() => runScenarioRoundTrip({ name: 'bad' }), (err) => err instanceof LoginError && err.code === 'invalid');

  // Corrupt packet inside runScenarioRoundTrip is reported as failed rather than crashing.
  const broken = runScenarioRoundTrip({
    name: 'broken',
    packets: [
      { opcode: opcode('LogoutMessage'), name: 'LogoutMessage', bytes: new Uint8Array([1, 2]) },
      { opcode: 0, name: 'BadType', bytes: 'not-bytes' },
      { opcode: opcode('CompletelyUnknownWireMsg'), name: 'Unknown', bytes: new Uint8Array([1, 0, 0xaa, 0xbb, 0xcc, 0xdd]) },
    ],
  });
  assert.equal(broken.total, 3);
  assert.equal(broken.decoded, 0);
  assert.equal(broken.failed, 3);
  assert.equal(broken.errors.length, 3);
});
