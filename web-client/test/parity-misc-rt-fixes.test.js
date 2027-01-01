import test from 'node:test';
import assert from 'node:assert/strict';
import { LoginError } from '../lib/login.js';
import {
  ArchiveWriter,
  encodeArchiveString,
  encodeAutoDeltaByteStream,
  decodeAutoDeltaByteStream,
} from '../lib/parity/swg-archive-codecs.js';
import {
  diffWorldSnapshots,
  evaluateWaterSurfaceAt,
} from '../lib/parity/terrain-flora-water.js';

test('RT-19-12: AutoDeltaByteStream rejects duplicate dirty member indices on encode and decode', () => {
  const codecs = [
    { write: (w, v) => w.u8(v), read: (r) => r.u8() },
    { write: (w, v) => w.u8(v), read: (r) => r.u8() },
  ];

  assert.throws(
    () => encodeAutoDeltaByteStream(codecs, [{ index: 0, value: 1 }, { index: 0, value: 2 }]),
    (err) => err instanceof LoginError && err.code === 'invalid',
  );

  const dupPayload = new ArchiveWriter()
    .u16(2)
    .u16(0).u8(1)
    .u16(0).u8(2)
    .toUint8Array();
  assert.throws(
    () => decodeAutoDeltaByteStream(dupPayload, codecs),
    (err) => err instanceof LoginError && err.code === 'protocol',
  );

  const valid = encodeAutoDeltaByteStream(codecs, [{ index: 0, value: 1 }, { index: 1, value: 2 }]);
  assert.deepEqual(decodeAutoDeltaByteStream(valid, codecs), [
    { index: 0, value: 1 },
    { index: 1, value: 2 },
  ]);
});

test('RT-27-08: writeArchiveString / encodeArchiveString rejects lone UTF-16 surrogates', () => {
  assert.throws(
    () => encodeArchiveString('\ud800'),
    (err) => err instanceof LoginError && err.code === 'invalid',
  );
  assert.throws(
    () => encodeArchiveString('ok\udc00bad'),
    (err) => err instanceof LoginError && err.code === 'invalid',
  );
  // Valid surrogate pair still encodes cleanly
  assert.ok(encodeArchiveString('SWG \u{1F680}').byteLength > 0);
});

test('RT-19-13 & RT-19-21: diffWorldSnapshots normalizes root parent/cell types and ignores non-matching invalid local water height', () => {
  const diff = diffWorldSnapshots(
    [{ id: 1, parent: 0, cell: 0, position: [0, 0, 0] }],
    [{ id: 1, parent: 0n, cell: null, position: [0, 0, 0] }],
  );
  assert.equal(diff.hasChanges, false);
  assert.equal(diff.moved.length, 0);
  assert.equal(diff.unchangedCount, 1);

  const water = evaluateWaterSurfaceAt(0, 0, 10, {
    useGlobalWater: true,
    globalWaterHeight: 0,
    localWaters: [
      { height: Number.NaN, rect: [500, 500, 600, 600], waterType: 'lake' },
    ],
  });
  assert.equal(water.source, 'global');
  assert.equal(water.waterHeight, 0);

  // Matching local water volume with non-finite height still throws
  assert.throws(
    () => evaluateWaterSurfaceAt(550, 550, 10, {
      localWaters: [{ height: Number.NaN, rect: [500, 500, 600, 600], waterType: 'lake' }],
    }),
    RangeError,
  );
});
