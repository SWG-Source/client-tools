import assert from 'node:assert/strict';
import test from 'node:test';
import { activityGraphic } from '../tools/activity-graphic.mjs';

function baseActivityReport() {
  const bin = {
    commits: 2,
    added: 12,
    removed: 4,
    binaryFiles: 1,
    bulkCommits: 1,
    bulkLines: 10,
    testLines: 2,
    docLines: 1,
    otherLines: 3,
  };
  return {
    base: '0'.repeat(40),
    tip: 'f'.repeat(40),
    first: 1_700_000_000,
    last: 1_700_000_900,
    start: 1_699_999_200,
    binSeconds: 900,
    authorRate: 8,
    totals: { ...bin },
    bins: [{ ...bin }],
  };
}

test('activityGraphic enforces per-bin invariants and reconciles bin sums against totals', () => {
  const valid = baseActivityReport();
  const svg = activityGraphic(valid);
  assert.match(svg, /^<svg /);

  // Totals line-sum mismatch.
  assert.throws(() => activityGraphic({
    ...valid,
    totals: { ...valid.totals, otherLines: valid.totals.otherLines + 1 },
  }), /^Error: Invalid activity totals\.$/);

  // Per-bin added + removed safe-integer overflow.
  const halfPlus = Math.floor(Number.MAX_SAFE_INTEGER / 2) + 1;
  const overflowBin = {
    commits: 1,
    added: halfPlus,
    removed: halfPlus,
    binaryFiles: 0,
    bulkCommits: 0,
    bulkLines: 0,
    testLines: 0,
    docLines: 0,
    otherLines: 0,
  };
  assert.throws(() => activityGraphic({
    ...valid,
    bins: [overflowBin],
  }), /^Error: Invalid activity bins\.$/);

  // Per-bin bulkLines > added + removed.
  assert.throws(() => activityGraphic({
    ...valid,
    bins: [{ ...valid.bins[0], bulkLines: 17, otherLines: 0 }],
  }), /^Error: Invalid activity bins\.$/);

  // Per-bin bulkCommits > commits.
  assert.throws(() => activityGraphic({
    ...valid,
    bins: [{ ...valid.bins[0], bulkCommits: 3 }],
  }), /^Error: Invalid activity bins\.$/);

  // Per-bin line breakdown does not match added + removed.
  assert.throws(() => activityGraphic({
    ...valid,
    bins: [{ ...valid.bins[0], otherLines: 2 }],
  }), /^Error: Invalid activity bins\.$/);

  // Bin-sum overflow across two valid bins.
  const bigBin = {
    commits: 1,
    added: Number.MAX_SAFE_INTEGER,
    removed: 0,
    binaryFiles: 0,
    bulkCommits: 1,
    bulkLines: Number.MAX_SAFE_INTEGER,
    testLines: 0,
    docLines: 0,
    otherLines: 0,
  };
  assert.throws(() => activityGraphic({
    ...valid,
    totals: { ...bigBin },
    bins: [bigBin, { ...bigBin }],
  }), /^Error: Invalid activity bins\.$/);

  // Individually valid bins whose sum does not match totals.
  const b1 = {
    commits: 1, added: 6, removed: 0, binaryFiles: 0,
    bulkCommits: 0, bulkLines: 0, testLines: 2, docLines: 0, otherLines: 4,
  };
  const b2 = {
    commits: 1, added: 6, removed: 4, binaryFiles: 1,
    bulkCommits: 1, bulkLines: 10, testLines: 0, docLines: 0, otherLines: 0,
  };
  assert.throws(() => activityGraphic({
    ...valid,
    bins: [b1, b2],
  }), /^Error: Invalid activity totals\.$/);

  // Valid two-bin report whose sum matches totals exactly.
  const okTotals = {
    commits: 2, added: 12, removed: 4, binaryFiles: 1,
    bulkCommits: 1, bulkLines: 10, testLines: 2, docLines: 0, otherLines: 4,
  };
  const svg2 = activityGraphic({ ...valid, totals: okTotals, bins: [b1, b2] });
  assert.match(svg2, /2 commits/);
});

