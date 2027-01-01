import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VRAM_BUDGETS_V4,
  VRAM_IBL_TIER_NOTES_E5_54_V4,
  getVramBudgetV4,
} from '../public/native/render-graph-v4.mjs';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
const DECIMAL_MB = 1_000_000;
const CORE_HDR_CEILING_BYTES = 512 * MIB;
const FULL_V4_CEILING_BYTES = 1 * GIB;

const PRESETS = Object.freeze(['1080p', '1440p', '4k']);

const TIER_TO_BYTES_FIELD = Object.freeze({
  core: 'coreHdrBytes',
  optional: 'optionalV2NextgenBytes',
  optional_v3: 'optionalV3RtBytes',
  optional_v3_asset: 'optionalV3AssetBytes',
  optional_v4_ibl_asset: 'optionalV4IblBytes',
});

const KNOWN_TIERS = new Set(Object.keys(TIER_TO_BYTES_FIELD));

const EXPECTED_PRESET_SUMMARY = Object.freeze({
  '1080p': Object.freeze({
    width: 1920,
    height: 1080,
    coreHdrBytes: 116_972_912,
    coreHdrMib: 111.55,
    optionalV2NextgenBytes: 110_601_280,
    optionalV2NextgenMib: 105.48,
    optionalV3RtBytes: 60_937_216,
    optionalV3RtMib: 58.11,
    optionalV3AssetBytes: 20_971_520,
    optionalV3AssetMib: 20.0,
    totalV3RtBytes: 288_511_408,
    totalV3RtMib: 275.15,
    totalFullV3Bytes: 309_482_928,
    totalFullV3Mib: 295.15,
    optionalV4IblBytes: 4_458_736,
    optionalV4IblMib: 4.25,
    totalFullV4Bytes: 313_941_664,
    totalFullV4Mib: 299.4,
  }),
  '1440p': Object.freeze({
    width: 2560,
    height: 1440,
    coreHdrBytes: 194_905_232,
    coreHdrMib: 185.88,
    optionalV2NextgenBytes: 141_781_760,
    optionalV2NextgenMib: 135.21,
    optionalV3RtBytes: 107_708_416,
    optionalV3RtMib: 102.72,
    optionalV3AssetBytes: 20_971_520,
    optionalV3AssetMib: 20.0,
    totalV3RtBytes: 444_395_408,
    totalV3RtMib: 423.81,
    totalFullV3Bytes: 465_366_928,
    totalFullV3Mib: 443.81,
    optionalV4IblBytes: 4_458_736,
    optionalV4IblMib: 4.25,
    totalFullV4Bytes: 469_825_664,
    totalFullV4Mib: 448.06,
  }),
  '4k': Object.freeze({
    width: 3840,
    height: 2160,
    coreHdrBytes: 417_564_752,
    coreHdrMib: 398.22,
    optionalV2NextgenBytes: 230_862_400,
    optionalV2NextgenMib: 220.17,
    optionalV3RtBytes: 241_340_416,
    optionalV3RtMib: 230.16,
    optionalV3AssetBytes: 20_971_520,
    optionalV3AssetMib: 20.0,
    totalV3RtBytes: 889_767_568,
    totalV3RtMib: 848.55,
    totalFullV3Bytes: 910_739_088,
    totalFullV3Mib: 868.55,
    optionalV4IblBytes: 4_458_736,
    optionalV4IblMib: 4.25,
    totalFullV4Bytes: 915_197_824,
    totalFullV4Mib: 872.8,
  }),
});

const BYTE_MIB_PAIRS = Object.freeze([
  ['coreHdrBytes', 'coreHdrMib'],
  ['optionalV2NextgenBytes', 'optionalV2NextgenMib'],
  ['optionalV3RtBytes', 'optionalV3RtMib'],
  ['optionalV3AssetBytes', 'optionalV3AssetMib'],
  ['totalV3RtBytes', 'totalV3RtMib'],
  ['totalFullV3Bytes', 'totalFullV3Mib'],
  ['optionalV4IblBytes', 'optionalV4IblMib'],
  ['totalFullV4Bytes', 'totalFullV4Mib'],
]);

const SCALING_FIELDS = Object.freeze([
  'coreHdrBytes',
  'coreHdrMib',
  'optionalV2NextgenBytes',
  'optionalV2NextgenMib',
  'optionalV3RtBytes',
  'optionalV3RtMib',
  'totalV3RtBytes',
  'totalV3RtMib',
  'totalFullV3Bytes',
  'totalFullV3Mib',
  'totalFullV4Bytes',
  'totalFullV4Mib',
]);

const CONSTANT_FIELDS = Object.freeze([
  'optionalV3AssetBytes',
  'optionalV3AssetMib',
  'optionalV4IblBytes',
  'optionalV4IblMib',
  'csm4kDeltaMib',
]);

function round2(value) {
  return Math.round(value * 100) / 100;
}

test('getVramBudgetV4() normalizes preset keys, rejects unknown/non-string inputs, and returns frozen objects', () => {
  assert.deepEqual(Object.keys(VRAM_BUDGETS_V4), [...PRESETS]);

  for (const preset of PRESETS) {
    const budget = getVramBudgetV4(preset);
    assert.ok(budget, `expected preset ${preset}`);
    assert.equal(budget, VRAM_BUDGETS_V4[preset]);
    assert.equal(getVramBudgetV4(preset.toUpperCase()), budget);
    assert.equal(getVramBudgetV4(`  ${preset.toUpperCase()}\t`), budget);
    assert.equal(Object.isFrozen(budget), true);
    assert.equal(Object.isFrozen(budget.targets), true);
    for (const target of budget.targets) {
      assert.equal(Object.isFrozen(target), true);
    }
  }

  for (const invalid of ['720p', '8k', '', '   ', 'toString', '__proto__', 'constructor', null, undefined, 1080, {}]) {
    assert.equal(getVramBudgetV4(invalid), null, `expected null for ${String(invalid)}`);
  }
});

test('getVramBudgetV4() matches exact per-tier byte sums and cumulative rollups across 1080p, 1440p, and 4k', () => {
  let referenceTargetNames = null;

  for (const preset of PRESETS) {
    const budget = getVramBudgetV4(preset);
    const expected = EXPECTED_PRESET_SUMMARY[preset];

    assert.equal(budget.width, expected.width);
    assert.equal(budget.height, expected.height);
    assert.equal(budget.targets.length, 32);

    const seenNames = new Set();
    const tierSums = {
      core: 0,
      optional: 0,
      optional_v3: 0,
      optional_v3_asset: 0,
      optional_v4_ibl_asset: 0,
    };

    for (const target of budget.targets) {
      assert.equal(typeof target.name, 'string');
      assert.ok(target.name.length > 0, `${preset}: target name must be non-empty`);
      assert.equal(seenNames.has(target.name), false, `${preset}: duplicate target "${target.name}"`);
      seenNames.add(target.name);

      assert.ok(KNOWN_TIERS.has(target.tier), `${preset}: unknown tier "${target.tier}" on "${target.name}"`);
      assert.equal(Number.isSafeInteger(target.bytes), true, `${preset}: non-integer bytes on "${target.name}"`);
      assert.ok(target.bytes > 0, `${preset}: bytes must be > 0 on "${target.name}"`);

      tierSums[target.tier] += target.bytes;
    }

    if (referenceTargetNames === null) {
      referenceTargetNames = [...seenNames];
    } else {
      assert.deepEqual([...seenNames], referenceTargetNames, `${preset}: target list must match 1080p`);
    }

    for (const [tier, field] of Object.entries(TIER_TO_BYTES_FIELD)) {
      assert.equal(tierSums[tier], budget[field], `${preset}: ${tier} sum mismatch for ${field}`);
      assert.equal(budget[field], expected[field], `${preset}: unexpected pinned value for ${field}`);
    }

    const totalV3Rt = tierSums.core + tierSums.optional + tierSums.optional_v3;
    const totalFullV3 = totalV3Rt + tierSums.optional_v3_asset;
    const totalFullV4 = totalFullV3 + tierSums.optional_v4_ibl_asset;

    assert.equal(budget.totalV3RtBytes, totalV3Rt, `${preset}: totalV3RtBytes rollup mismatch`);
    assert.equal(budget.totalFullV3Bytes, totalFullV3, `${preset}: totalFullV3Bytes rollup mismatch`);
    assert.equal(budget.totalFullV4Bytes, totalFullV4, `${preset}: totalFullV4Bytes rollup mismatch`);
    assert.equal(budget.totalV3RtBytes, expected.totalV3RtBytes);
    assert.equal(budget.totalFullV3Bytes, expected.totalFullV3Bytes);
    assert.equal(budget.totalFullV4Bytes, expected.totalFullV4Bytes);
  }
});

test('getVramBudgetV4() matches E5-54 IBL tier notes and 4K CSM atlas delta math', () => {
  const { lowVramTier2To4Gib: low, fullTier6To16Gib: full } = VRAM_IBL_TIER_NOTES_E5_54_V4;

  const lowSum = low.globalIblSkyCube128Rgba16fBytes + low.analyticalDfgLutBytes + low.shL216ProbesBytes;
  assert.equal(lowSum, low.incrementalTotalBytes);
  assert.equal(low.incrementalTotalBytes, 1_050_864);
  assert.equal(low.incrementalTotalMib, round2(low.incrementalTotalBytes / MIB));
  assert.equal(low.incrementalTotalMib, 1.0);

  const fullSum = full.globalIblSkyCube256Rgba16fBytes + full.optionalBrdfLut256Rg16fBytes + full.shL216ProbesBytes;
  assert.equal(fullSum, full.incrementalTotalBytes);
  assert.equal(full.incrementalTotalBytes, 4_458_736);
  assert.equal(full.incrementalTotalMib, round2(full.incrementalTotalBytes / MIB));
  assert.equal(full.incrementalTotalMib, 4.25);

  const expectedCsm4kDeltaBytes = (4096 * 4096 - 2048 * 2048) * 4; // R32F = 4 B/texel
  assert.equal(expectedCsm4kDeltaBytes, 50_331_648);
  assert.equal(expectedCsm4kDeltaBytes / MIB, 48.0);

  for (const preset of PRESETS) {
    const budget = getVramBudgetV4(preset);
    assert.equal(budget.optionalV4IblBytes, full.incrementalTotalBytes);
    assert.equal(budget.optionalV4IblMib, full.incrementalTotalMib);
    assert.equal(budget.csm4kDeltaMib, 48.0);
  }
});

test('getVramBudgetV4() uses strict power-of-2 binary MiB (1024^2) rather than decimal MB (10^6)', () => {
  assert.equal(MIB, 1_048_576);
  assert.equal(GIB, 1_073_741_824);

  for (const preset of PRESETS) {
    const budget = getVramBudgetV4(preset);
    const expected = EXPECTED_PRESET_SUMMARY[preset];

    for (const [bytesField, mibField] of BYTE_MIB_PAIRS) {
      const bytes = budget[bytesField];
      const reportedMib = budget[mibField];
      const exactMib = bytes / MIB;
      const expectedMib = round2(exactMib);
      const decimalMb = round2(bytes / DECIMAL_MB);

      assert.equal(reportedMib, expectedMib, `${preset}: ${mibField} must equal round2(${bytes} / 1048576)`);
      assert.equal(reportedMib, expected[mibField], `${preset}: unexpected pinned ${mibField}`);
      assert.ok(Math.abs(exactMib - reportedMib) <= 0.005, `${preset}: ${mibField} rounding error exceeds 0.005 MiB`);
      assert.notEqual(reportedMib, decimalMb, `${preset}: ${mibField} must not match decimal MB (${decimalMb})`);
    }
  }
});

test('VRAM budgets scale monotonically (1080p < 1440p < 4k) with constant fixed-size asset tiers', () => {
  const b1080 = getVramBudgetV4('1080p');
  const b1440 = getVramBudgetV4('1440p');
  const b4k = getVramBudgetV4('4k');

  assert.ok(b1080.width < b1440.width && b1440.width < b4k.width);
  assert.ok(b1080.height < b1440.height && b1440.height < b4k.height);
  assert.ok(
    b1080.width * b1080.height < b1440.width * b1440.height &&
    b1440.width * b1440.height < b4k.width * b4k.height,
  );

  for (const field of SCALING_FIELDS) {
    assert.ok(
      b1080[field] < b1440[field] && b1440[field] < b4k[field],
      `expected strict monotonic scaling for ${field}: ${b1080[field]} < ${b1440[field]} < ${b4k[field]}`,
    );
  }

  for (const field of CONSTANT_FIELDS) {
    assert.equal(b1080[field], b1440[field], `expected constant ${field} between 1080p and 1440p`);
    assert.equal(b1440[field], b4k[field], `expected constant ${field} between 1440p and 4k`);
  }

  const byName1440 = new Map(b1440.targets.map((t) => [t.name, t]));
  const byName4k = new Map(b4k.targets.map((t) => [t.name, t]));

  for (const t1080 of b1080.targets) {
    const t1440 = byName1440.get(t1080.name);
    const t4k = byName4k.get(t1080.name);
    assert.ok(t1440 && t4k, `missing target "${t1080.name}" at higher resolution`);
    assert.equal(t1440.tier, t1080.tier, `tier changed for "${t1080.name}" at 1440p`);
    assert.equal(t4k.tier, t1080.tier, `tier changed for "${t1080.name}" at 4k`);

    const isConstant = t1080.bytes === t1440.bytes && t1440.bytes === t4k.bytes;
    const isStrictlyGrowing = t1080.bytes < t1440.bytes && t1440.bytes < t4k.bytes;
    assert.ok(
      isConstant || isStrictlyGrowing,
      `target "${t1080.name}" must be constant or strictly increasing: ${t1080.bytes}, ${t1440.bytes}, ${t4k.bytes}`,
    );
  }
});

test('core_hdr fits inside 512 MiB and full_v4 fits inside 1 GiB even at 4k', () => {
  for (const preset of PRESETS) {
    const budget = getVramBudgetV4(preset);
    assert.ok(
      budget.coreHdrBytes < CORE_HDR_CEILING_BYTES,
      `${preset}: core_hdr (${budget.coreHdrMib} MiB) must fit inside 512 MiB`,
    );
    assert.ok(
      budget.totalFullV4Bytes < FULL_V4_CEILING_BYTES,
      `${preset}: full_v4 (${budget.totalFullV4Mib} MiB) must fit inside 1 GiB`,
    );
  }

  const b4k = getVramBudgetV4('4k');
  assert.equal(b4k.coreHdrMib, 398.22);
  assert.equal(b4k.totalFullV4Mib, 872.8);

  const csm4kDeltaBytes = b4k.csm4kDeltaMib * MIB;
  assert.ok(
    b4k.coreHdrBytes + csm4kDeltaBytes < CORE_HDR_CEILING_BYTES,
    '4k core_hdr + 4K CSM atlas delta (+48 MiB) must still fit inside 512 MiB',
  );
  assert.ok(
    b4k.totalFullV4Bytes + csm4kDeltaBytes < FULL_V4_CEILING_BYTES,
    '4k full_v4 + 4K CSM atlas delta (+48 MiB) must still fit inside 1 GiB',
  );
});
