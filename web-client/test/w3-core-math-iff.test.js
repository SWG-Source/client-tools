// Browser-pure unit tests (zero node:* imports) for W3 fixes in:
//   - lib/parity/sui-page-model.js
//   - lib/parity/world-tier0.js
//   - lib/parity/iff-format-helpers.js

import {
  SUI_COMMAND_TYPES,
  MAX_SANE_COORDINATE,
  SuiPageState,
  SuiPageRegistry,
  isWithinRange,
} from '../lib/parity/sui-page-model.js';

import {
  evalFeather,
  FEATHER_FUNCTIONS,
  ExclusionIndex,
  computeChunkLodLevel,
  computeChunkLodFromBox,
  computeNeighborLargerFlags,
  validateStitchedChunk,
  stitchChunkEdges,
  EnvironmentClock,
} from '../lib/parity/world-tier0.js';

import {
  parseStfTable,
  encodeStfTable,
  formatStfToken,
} from '../lib/parity/iff-format-helpers.js';

function assert(cond, msg) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function assertEqual(actual, expected, msg = '') {
  if (!Object.is(actual, expected)) {
    throw new Error(`${msg ? `${msg}: ` : ''}expected ${String(expected)}, got ${String(actual)}`);
  }
}

function assertThrows(fn, ErrorCtor, msg = '') {
  let threw = false;
  try {
    fn();
  } catch (err) {
    threw = true;
    if (ErrorCtor && !(err instanceof ErrorCtor)) {
      throw new Error(`${msg ? `${msg}: ` : ''}expected ${ErrorCtor.name}, got ${err?.constructor?.name ?? err}`);
    }
  }
  if (!threw) {
    throw new Error(`${msg ? `${msg}: ` : ''}expected function to throw`);
  }
}

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
}

function detachBuffer(buf) {
  if (typeof buf.transfer === 'function') {
    buf.transfer();
    return true;
  }
  return false;
}

// =====================================================================
// sui-page-model.js
// =====================================================================

check('RT-19-08: isLocationSet uses Math.abs for all coordinates', () => {
  const max = MAX_SANE_COORDINATE;
  const basePage = { associatedObjectId: '0', maxRangeFromObject: 10 };

  // Negative coords with |coord| >= MAX_SANE_COORDINATE are treated as unset -> in range (true).
  for (const axis of ['x', 'y', 'z']) {
    const atLimit = { x: 0, y: 0, z: 0, [axis]: -max };
    assertEqual(isWithinRange({ x: 0, y: 0, z: 0 }, { ...basePage, associatedLocation: atLimit }), true, `-${axis} at limit`);
    const beyondLimit = { x: 0, y: 0, z: 0, [axis]: -(max + 100) };
    assertEqual(isWithinRange({ x: 0, y: 0, z: 0 }, { ...basePage, associatedLocation: beyondLimit }), true, `-${axis} beyond limit`);
    const insideLimit = { x: 0, y: 0, z: 0, [axis]: -(max - 1) };
    assertEqual(isWithinRange({ x: 0, y: 0, z: 0 }, { ...basePage, associatedLocation: insideLimit }), false, `-${axis} inside limit is set and out of range`);
  }
});

check('SuiPageState.buildEventResponse returns non-aliased subscribedProperties copy', () => {
  const page = new SuiPageState({
    pageId: 5,
    pageName: 'TestPage',
    commands: [
      { type: SUI_COMMAND_TYPES.SCT_setProperty, parametersNarrow: ['lbl', 'Text'], parametersWide: ['hello'] },
      { type: SUI_COMMAND_TYPES.SCT_subscribeToEvent, parametersNarrow: ['btn', '\x09', 'onOk', 'lbl', 'Text'], parametersWide: [] },
    ],
  });
  const resp = page.buildEventResponse(0);
  assert(resp.subscribedProperties !== resp.values, 'subscribedProperties must not alias values');
  assertEqual(resp.subscribedProperties.length, 1);
  assertEqual(resp.subscribedProperties[0], 'hello');
  assertEqual(resp.values[0], 'hello');
  resp.subscribedProperties[0] = 'mutated';
  assertEqual(resp.values[0], 'hello', 'mutating subscribedProperties must not mutate values');
});

check('SuiPageState and SuiPageRegistry normalize -0 pageId to +0', () => {
  const page = new SuiPageState({
    pageId: -0,
    pageName: 'ZeroPage',
    commands: [
      { type: SUI_COMMAND_TYPES.SCT_subscribeToEvent, parametersNarrow: ['btn', '\x09', 'onOk'], parametersWide: [] },
    ],
  });
  assertEqual(Object.is(page.pageId, 0), true, 'page.pageId is +0');
  assertEqual(Object.is(page.snapshot().pageId, 0), true, 'snapshot pageId is +0');
  assertEqual(Object.is(page.buildEventResponse(0).pageId, 0), true, 'event response pageId is +0');

  const reg = new SuiPageRegistry();
  const created = reg.apply({
    type: 'SuiCreatePageMessage',
    pageData: { pageId: -0, pageName: 'ZeroPage', commands: [] },
  });
  assertEqual(created.applied, true);
  assertEqual(Object.is(created.pageId, 0), true, 'create result pageId is +0');
  assertEqual(Object.is(reg.getPage(-0).pageId, 0), true, 'stored page.pageId is +0');

  const updated = reg.apply({
    type: 'SuiUpdatePageMessage',
    pageData: { pageId: -0, commands: [] },
  });
  assertEqual(updated.applied, true);
  assertEqual(Object.is(updated.pageId, 0), true, 'update result pageId is +0');

  const closed = reg.apply({
    type: 'SuiForceClosePage',
    clientPageId: -0,
  });
  assertEqual(closed.applied, true);
  assertEqual(closed.closed, true);
  assertEqual(Object.is(closed.pageId, 0), true, 'close result pageId is +0');
});

// =====================================================================
// world-tier0.js
// =====================================================================

check('RT-19-10: polygon feather uses relative epsilon and guards zero/non-finite featherDistanceSquared', () => {
  // Small feather distance (0.005) on unit square: previously swallowed by fixed 0.0001 epsilon.
  const idxSmall = new ExclusionIndex();
  idxSmall.add({
    id: 'small',
    type: 'polygon',
    points: [[0, 0], [1, 0], [1, 1], [0, 1]],
    featherDistance: 0.005,
    featherFunction: FEATHER_FUNCTIONS.LINEAR,
  });
  const mid = idxSmall.sampleAmount(0.5, 0.0025);
  assert(mid > 0.4 && mid < 0.6, `expected feathered mid ~0.5, got ${mid}`);
  assertEqual(idxSmall.sampleAmount(0.5, 0.5), 1, 'deep interior is 1');

  // Underflow featherDistance (1e-25 => featherDistanceSquared === 0).
  const idxTiny = new ExclusionIndex();
  idxTiny.add({
    id: 'tiny',
    type: 'polygon',
    points: [[0, 0], [1, 0], [1, 1], [0, 1]],
    featherDistance: 1e-25,
    featherFunction: FEATHER_FUNCTIONS.LINEAR,
  });
  assertEqual(idxTiny.sampleAmount(0.5, 0.5), 1, 'tiny feather interior should be 1');

  // Overflow featherDistance (1e20 => featherDistanceSquared === Infinity).
  const idxHuge = new ExclusionIndex();
  idxHuge.add({
    id: 'huge',
    type: 'polygon',
    points: [[0, 0], [10, 0], [10, 10], [0, 10]],
    featherDistance: 1e20,
    featherFunction: FEATHER_FUNCTIONS.LINEAR,
  });
  const hugeAmt = idxHuge.sampleAmount(5, 5);
  assert(Number.isFinite(hugeAmt) && hugeAmt >= 0 && hugeAmt < 1, `expected finite feather in [0,1), got ${hugeAmt}`);
});

check('evalFeather guards NaN -> 0 and ExclusionIndex validates circle/rect finite params', () => {
  assertEqual(evalFeather(FEATHER_FUNCTIONS.LINEAR, NaN), 0);
  assertEqual(evalFeather(FEATHER_FUNCTIONS.EASE_IN, undefined), 0);
  assertEqual(evalFeather(FEATHER_FUNCTIONS.EASE_OUT, NaN), 0);
  assertEqual(evalFeather(FEATHER_FUNCTIONS.EASE_IN_OUT, NaN), 0);

  const idx = new ExclusionIndex();
  assertThrows(() => idx.add({ type: 'circle', x: 0, z: 0, radius: 10, featherDistance: NaN }), RangeError);
  assertThrows(() => idx.add({ type: 'circle', x: 0, z: 0, radius: 10, featherDistance: Infinity }), RangeError);
  assertThrows(() => idx.add({ type: 'circle', x: 0, z: 0, radius: 10, featherDistance: '0.5' }), RangeError);

  assertThrows(() => idx.add({ type: 'rect', x0: 0, z0: 0, x1: 10, z1: 10, featherDistance: NaN }), RangeError);
  assertThrows(() => idx.add({ type: 'rect', x0: 0, z0: 0, x1: 10, z1: 10, featherDistance: Infinity }), RangeError);
  assertThrows(() => idx.add({ type: 'rect', x0: 0, z0: 0, x1: 10, z1: 10, featherDistance: '0.5' }), RangeError);

  assertThrows(() => idx.add({ type: 'rect', x0: 0, z0: 0, x1: 10, z1: 10, centerX: NaN }), RangeError);
  assertThrows(() => idx.add({ type: 'rect', x0: 0, z0: 0, x1: 10, z1: 10, centerX: Infinity }), RangeError);
  assertThrows(() => idx.add({ type: 'rect', x0: 0, z0: 0, x1: 10, z1: 10, centerX: '5' }), RangeError);
  assertThrows(() => idx.add({ type: 'rect', x0: 0, z0: 0, x1: 10, z1: 10, centerZ: NaN }), RangeError);
  assertThrows(() => idx.add({ type: 'rect', x0: 0, z0: 0, x1: 10, z1: 10, centerZ: Infinity }), RangeError);
  assertThrows(() => idx.add({ type: 'rect', x0: 0, z0: 0, x1: 10, z1: 10, centerZ: '5' }), RangeError);
});

check('computeChunkLodLevel validates nodeSize and non-finite heightBiasInternal/deltaY', () => {
  assertThrows(() => computeChunkLodLevel(10, 8, { nodeSize: 0 }), RangeError);
  assertThrows(() => computeChunkLodLevel(10, 8, { nodeSize: -2 }), RangeError);
  assertThrows(() => computeChunkLodLevel(10, 8, { nodeSize: NaN }), RangeError);
  assertThrows(() => computeChunkLodLevel(10, 8, { nodeSize: Infinity }), RangeError);
  assertThrows(() => computeChunkLodLevel(10, 8, { nodeSize: '1' }), RangeError);

  const infBias = computeChunkLodLevel(100, 8, {
    useHeightBias: true,
    heightBiasFactor: 1e38,
    minY: 0,
    maxY: 100,
  });
  assertEqual(infBias.heightBiasApplied, 0, 'non-finite heightBiasInternal yields bias 0');

  const infDelta = computeChunkLodLevel(100, 8, {
    useHeightBias: true,
    heightBiasFactor: 8,
    minY: -1e38,
    maxY: 1e38,
  });
  assertEqual(infDelta.heightBiasApplied, 0, 'non-finite deltaY yields bias 0');
});

check('computeChunkLodFromBox rejects non-finite / non-number box bounds before Math.fround', () => {
  const validBox = { minX: 0, minZ: 0, maxX: 8, maxZ: 8 };
  assert(computeChunkLodFromBox([0, 0, 0], validBox, { chunkWidth: 8 }) !== null);
  for (const field of ['minX', 'minZ', 'maxX', 'maxZ']) {
    for (const bad of ['0', null, undefined, NaN, Infinity]) {
      assertThrows(
        () => computeChunkLodFromBox([0, 0, 0], { ...validBox, [field]: bad }, { chunkWidth: 8 }),
        RangeError,
        `box.${field}=${String(bad)}`,
      );
    }
  }
});

check('RT-19-18: computeNeighborLargerFlags validates x, z, and size', () => {
  assertThrows(() => computeNeighborLargerFlags([{ x: NaN, z: 0, size: 1 }]), RangeError);
  assertThrows(() => computeNeighborLargerFlags([{ x: 0, z: Infinity, size: 1 }]), RangeError);
  assertThrows(() => computeNeighborLargerFlags([{ x: '0', z: 0, size: 1 }]), RangeError);
  assertThrows(() => computeNeighborLargerFlags([{ x: 0, z: 0, size: 0 }]), RangeError);
  assertThrows(() => computeNeighborLargerFlags([{ x: 0, z: 0, size: -1 }]), RangeError);
  assertThrows(() => computeNeighborLargerFlags([{ x: 0, z: 0, size: NaN }]), RangeError);
  assertThrows(() => computeNeighborLargerFlags([{ x: 0, z: 0, size: '1' }]), RangeError);
  const res = computeNeighborLargerFlags([
    { x: 0, z: 0, size: 1 },
    { x: 1, z: 0, size: 2 },
  ]);
  assertEqual(res[0].larger[1], true, 'east neighbor is larger');
});

check('validateStitchedChunk checks detached TypedArrays and non-integer/invalid indices & patterns', () => {
  const stitched = stitchChunkEdges({ tilesPerChunk: 2, flags: 0 });
  assertEqual(validateStitchedChunk({
    tilesPerChunk: 2,
    flags: 0,
    indices: stitched.indices,
    patterns: stitched.patterns,
  }).ok, true);

  // Non-integer index
  const badIndices = [0, 1.5, 2];
  const badIdxRes = validateStitchedChunk({ tilesPerChunk: 1, flags: 0, indices: badIndices });
  assertEqual(badIdxRes.ok, false);
  assertEqual(badIdxRes.outOfRangeIndices, 1);

  // NaN index
  const nanIdxRes = validateStitchedChunk({ tilesPerChunk: 1, flags: 0, indices: [0, NaN, 2] });
  assertEqual(nanIdxRes.ok, false);
  assertEqual(nanIdxRes.outOfRangeIndices, 1);

  // Non-integer / NaN pattern
  const badPatRes = validateStitchedChunk({
    tilesPerChunk: 1,
    flags: 0,
    indices: [0, 1, 2],
    patterns: [1.5],
  });
  assertEqual(badPatRes.ok, false);
  assert(badPatRes.errors.some((e) => e.includes('invalid pattern')), 'flags non-integer pattern');

  // Detached indices buffer
  const idxBuf = new ArrayBuffer(12);
  const idxView = new Uint16Array(idxBuf);
  if (detachBuffer(idxBuf)) {
    const detIdxRes = validateStitchedChunk({ tilesPerChunk: 1, flags: 0, indices: idxView });
    assertEqual(detIdxRes.ok, false);
    assert(detIdxRes.errors.some((e) => e.includes('detached')), 'reports detached indices');
  }

  // Detached patterns buffer
  const patBuf = new ArrayBuffer(4);
  const patView = new Uint8Array(patBuf);
  if (detachBuffer(patBuf)) {
    const detPatRes = validateStitchedChunk({
      tilesPerChunk: 2,
      flags: 0,
      indices: stitched.indices,
      patterns: patView,
    });
    assertEqual(detPatRes.ok, false);
    assert(detPatRes.errors.some((e) => e.includes('detached')), 'reports detached patterns');
  }
});

check('euclidMod rounding edge, hour % 24, and EnvironmentClock.fromSnapshot anchor guard', () => {
  const clock = new EnvironmentClock({ dayCycleSeconds: 3600 });
  const s = clock.applyServerTime({ timeSeconds: -1e-20 }, 0);
  assertEqual(s.secondsInCycle, 0, 'negative sub-ulp wraps to 0, not dayCycleSeconds');
  assertEqual(s.timeRatio, 0);
  assertEqual(s.hour, 0, 'hour wraps within [0, 23]');

  const nearEnd = clock.applyServerTime({ timeSeconds: 3600 - 1e-13 }, 0);
  assert(nearEnd.hour >= 0 && nearEnd.hour < 24, `hour out of range: ${nearEnd.hour}`);

  assertThrows(() => EnvironmentClock.fromSnapshot({
    dayCycleSeconds: 3600,
    timeSeconds: 0,
    epochSeconds: 1000,
    epochAnchorLocal: null,
  }), RangeError);

  const okNoEpoch = EnvironmentClock.fromSnapshot({
    dayCycleSeconds: 3600,
    timeSeconds: 0,
    epochSeconds: null,
    epochAnchorLocal: null,
  });
  assertEqual(okNoEpoch.sample().epochSeconds, null);

  const okWithAnchor = EnvironmentClock.fromSnapshot({
    dayCycleSeconds: 3600,
    timeSeconds: 0,
    localSeconds: 15,
    epochSeconds: 1000,
    epochAnchorLocal: 10,
  });
  assertEqual(okWithAnchor.sample().epochSeconds, 1005);
});

// =====================================================================
// iff-format-helpers.js
// =====================================================================

check('RT-19-11a: duplicateKeyPolicy opt-in for parseStfTable and encodeStfTable', () => {
  const dupEntries = [
    { id: 1, crc: 0, key: 'Greeting', value: 'First' },
    { id: 2, crc: 0, key: 'greeting', value: 'Second' },
  ];
  const encodedDefault = encodeStfTable(dupEntries);
  const parsedDefault = parseStfTable(encodedDefault);
  assertEqual(parsedDefault.ok, true);
  assertEqual(parsedDefault.entries.get('greeting'), 'Second', 'default policy is last-wins');
  assertEqual(parsedDefault.rawEntries.length, 2);

  const parsedErr = parseStfTable(encodedDefault, { duplicateKeyPolicy: 'error' });
  assertEqual(parsedErr.ok, false);
  assertEqual(parsedErr.error, 'duplicate_key');

  const parsedBadOpt = parseStfTable(encodedDefault, { duplicateKeyPolicy: 'unknown' });
  assertEqual(parsedBadOpt.ok, false);
  assertEqual(parsedBadOpt.error, 'invalid_options');

  assertThrows(() => encodeStfTable(dupEntries, { duplicateKeyPolicy: 'error' }), RangeError);
  assertThrows(() => encodeStfTable(dupEntries, { duplicateKeyPolicy: 'unknown' }), RangeError);
});

check('RT-19-11b: encodeStfTable pre-validates item.id as uint32 before autoId update', () => {
  assertThrows(() => encodeStfTable([{ id: '1', key: 'a', value: 'v' }, { key: 'b', value: 'w' }]), RangeError);
  assertThrows(() => encodeStfTable([{ id: NaN, key: 'a', value: 'v' }]), RangeError);
  assertThrows(() => encodeStfTable([{ id: -1, key: 'a', value: 'v' }]), RangeError);
  assertThrows(() => encodeStfTable([{ id: 1.5, key: 'a', value: 'v' }]), RangeError);
  assertThrows(() => encodeStfTable([{ id: 0x100000000, key: 'a', value: 'v' }]), RangeError);

  // Preserve f5-516 contract: id === 0xffffffff with omitted nextUid fails closed with RangeError.
  assertThrows(() => encodeStfTable([{ id: 0xffffffff, crc: 0, key: 'max_id', value: 'val' }]), RangeError);
  assertThrows(() => encodeStfTable([{ id: 0xffffffff, key: 'a', value: '1' }, { key: 'b', value: '2' }]), RangeError);
  const okMax = encodeStfTable([{ id: 0xffffffff, crc: 0, key: 'max_id', value: 'val' }], { nextUid: 0xffffffff });
  const parsedMax = parseStfTable(okMax);
  assertEqual(parsedMax.ok, true);
  assertEqual(parsedMax.nextUid, 0xffffffff);
  assertEqual(parsedMax.entries.get('max_id'), 'val');
});

check('safeLookup blocks mixed-case forbidden prototype keys', () => {
  const table = {
    CONSTRUCTOR: 'EVIL_1',
    Constructor: 'EVIL_2',
    PROTOTYPE: 'EVIL_3',
    __PROTO__: 'EVIL_4',
    template: '{CONSTRUCTOR}-{Prototype}-{__PROTO__}-{ok}',
  };
  assertEqual(formatStfToken(table, 'CONSTRUCTOR'), '');
  assertEqual(formatStfToken(table, 'Constructor'), '');
  assertEqual(formatStfToken(table, 'PROTOTYPE'), '');
  assertEqual(formatStfToken(table, '__PROTO__'), '');
  assertEqual(
    formatStfToken(table, 'template', { CONSTRUCTOR: 'BAD', Prototype: 'BAD', __PROTO__: 'BAD', ok: 'GOOD' }),
    '{CONSTRUCTOR}-{Prototype}-{__PROTO__}-GOOD',
  );
});

assert(passed === 13, `expected 13 checks, got ${passed}`);
