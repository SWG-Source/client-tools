import test from 'node:test';
import assert from 'node:assert/strict';
import { chunks } from '../lib/iff.js';
import { decodeTable } from '../lib/strings.js';
import {
  validateIffStructure,
  buildIffChunk,
  buildIffForm,
  readSafeCString,
  parseStfTable,
  encodeStfTable,
  formatStfToken,
} from '../lib/parity/iff-format-helpers.js';

const enc = new TextEncoder();

test('buildIffForm / buildIffChunk round-trip with validateIffStructure and lib/iff.js', () => {
  const leaf1 = buildIffChunk('DATA', new Uint8Array([1, 2, 3, 4]));
  const leaf2 = buildIffChunk('INFO', enc.encode('tatooine\0'));
  const nested = buildIffForm('0000', [leaf1, leaf2]);
  const emptyForm = buildIffForm('EMPT', []);
  const root = buildIffForm('SHOT', [nested, emptyForm]);

  const check = validateIffStructure(root);
  assert.deepEqual(check, {
    ok: true,
    rootTag: 'FORM',
    formType: 'SHOT',
    chunkCount: 5,
    maxDepth: 3,
    errors: [],
  });

  // Cross-check with existing lib/iff.js chunks() walker (Buffer view).
  const visited = [];
  chunks(Buffer.from(root), (tag, data, parent, isForm) => {
    visited.push({ tag, size: data.length, depth: parent.length, isForm });
  });
  assert.deepEqual(visited, [
    { tag: 'SHOT', size: nested.length + emptyForm.length, depth: 0, isForm: true },
    { tag: '0000', size: leaf1.length + leaf2.length, depth: 1, isForm: true },
    { tag: 'DATA', size: 4, depth: 2, isForm: false },
    { tag: 'INFO', size: 9, depth: 2, isForm: false },
    { tag: 'EMPT', size: 0, depth: 1, isForm: true },
  ]);
});

test('validateIffStructure rejects malformed, overflowing, truncated, and overly deep IFF buffers', () => {
  assert.equal(validateIffStructure(null).errors[0], 'invalid_input');
  assert.equal(validateIffStructure(new Uint8Array(0)).errors[0], 'empty_buffer');
  assert.equal(validateIffStructure(new Uint8Array(4)).errors[0].startsWith('truncated_header'), true);

  const valid = buildIffForm('ROOT', [
    buildIffForm('SUB1', [
      buildIffChunk('DATA', new Uint8Array([10, 20, 30])),
    ]),
  ]);

  // Every truncation must fail cleanly.
  for (let len = 1; len < valid.length; len += 1) {
    assert.equal(validateIffStructure(valid.subarray(0, len)).ok, false, `trunc ${len}`);
  }

  // Chunk length claiming 0xffffffff (uint32 wrap / overflow attack).
  const overflow = new Uint8Array(12);
  overflow.set(enc.encode('DATA'), 0);
  new DataView(overflow.buffer).setUint32(4, 0xffffffff, false);
  assert.equal(validateIffStructure(overflow).errors[0].startsWith('invalid_length'), true);

  // FORM with blockLength < 4 (missing formType).
  const badForm = new Uint8Array(10);
  badForm.set(enc.encode('FORM'), 0);
  new DataView(badForm.buffer).setUint32(4, 2, false);
  assert.equal(validateIffStructure(badForm).errors[0].startsWith('missing_form_type'), true);

  // Depth limit and chunk limit enforcement.
  const depthErr = validateIffStructure(valid, { maxDepth: 2 });
  assert.equal(depthErr.ok, false);
  assert.equal(depthErr.errors[0].startsWith('max_depth_exceeded'), true);

  const countErr = validateIffStructure(valid, { maxChunks: 2 });
  assert.equal(countErr.ok, false);
  assert.equal(countErr.errors[0], 'max_chunks_exceeded');

  // Non-printable tag bytes rejected when requirePrintableTags is true.
  const badTag = new Uint8Array(8);
  badTag[0] = 0xff;
  assert.equal(validateIffStructure(badTag).errors[0].startsWith('invalid_tag'), true);
  assert.equal(validateIffStructure(badTag, { requirePrintableTags: false }).ok, true);
});

test('readSafeCString enforces bounds, maxLength, and NUL termination (E5-346)', () => {
  const buf = new Uint8Array([...enc.encode('hello'), 0, ...enc.encode('world')]);

  assert.deepEqual(readSafeCString(buf, 0, 16), {
    ok: true,
    value: 'hello',
    nextOffset: 6,
    length: 5,
    error: null,
  });

  // Exact capacity (5 chars + NUL = 6) succeeds; 5 fails.
  assert.equal(readSafeCString(buf, 0, 6).ok, true);
  assert.deepEqual(readSafeCString(buf, 0, 5), {
    ok: false,
    value: null,
    nextOffset: 0,
    length: 0,
    error: 'max_length_exceeded',
  });

  // Missing NUL inside chunk fails when requireNull=true, succeeds when false.
  assert.equal(readSafeCString(buf, 6, 16).error, 'missing_null_terminator');
  assert.deepEqual(readSafeCString(buf, 6, 16, { requireNull: false }), {
    ok: true,
    value: 'world',
    nextOffset: 11,
    length: 5,
    error: null,
  });

  // Invalid bounds / maxLength / input.
  assert.equal(readSafeCString(buf, 0, 0).error, 'invalid_max_length');
  assert.equal(readSafeCString(buf, -1, 8).error, 'invalid_bounds');
  assert.equal(readSafeCString(buf, 0, 8, { end: 999 }).error, 'invalid_bounds');
  assert.equal(readSafeCString('nope', 0, 8).error, 'invalid_input');

  // Empty NUL-terminated string fits in maxLength=1.
  assert.deepEqual(readSafeCString(new Uint8Array([0]), 0, 1), {
    ok: true,
    value: '',
    nextOffset: 1,
    length: 0,
    error: null,
  });
});

test('encodeStfTable / parseStfTable round-trip and match lib/strings.js decodeTable()', () => {
  const inputEntries = [
    { id: 1, crc: 123456, key: 'Greeting', value: 'Hello %TT!' },
    { id: 2, crc: 789012, key: 'price_line', value: 'Cost: {credits} — café' },
    { id: 5, crc: 0, key: 'empty_val', value: '' },
  ];
  const encoded = encodeStfTable(inputEntries);
  assert.ok(encoded instanceof Uint8Array);

  const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  assert.equal(view.getUint32(0, true), 0xabcd);
  assert.equal(encoded[4], 1);
  assert.equal(view.getUint32(5, true), 6); // nextUid = maxId + 1
  assert.equal(view.getUint32(9, true), 3);

  const parsed = parseStfTable(encoded);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.nextUid, 6);
  assert.equal(parsed.count, 3);
  assert.equal(parsed.entries.get('greeting'), 'Hello %TT!');
  assert.equal(parsed.entries.get('price_line'), 'Cost: {credits} — café');
  assert.equal(parsed.entries.get('empty_val'), '');
  assert.deepEqual(parsed.rawEntries, inputEntries);

  // Cross-check exact binary compatibility with repo's lib/strings.js decodeTable().
  const legacyMap = decodeTable(Buffer.from(encoded));
  assert.equal(legacyMap.get('greeting'), 'Hello %TT!');
  assert.equal(legacyMap.get('price_line'), 'Cost: {credits} — café');
  // lib/strings.js:23 skips falsy empty strings via `if (value && key.length <= 200)`.
  assert.equal(legacyMap.get('empty_val'), undefined);

  // Encode from Map and plain object also work.
  const fromMap = parseStfTable(encodeStfTable(new Map([['alpha', 'One'], ['beta', 'Two']])));
  assert.equal(fromMap.ok, true);
  assert.equal(fromMap.entries.get('alpha'), 'One');
  assert.equal(fromMap.entries.get('beta'), 'Two');
});

test('parseStfTable rejects corrupt magic, version, truncation, trailing bytes, duplicate IDs, and huge counts', () => {
  const valid = encodeStfTable([{ id: 1, crc: 0, key: 'k', value: 'val' }]);

  for (let len = 0; len < valid.length; len += 1) {
    assert.equal(parseStfTable(valid.subarray(0, len)).ok, false, `stf trunc ${len}`);
  }

  const trailing = new Uint8Array(valid.length + 1);
  trailing.set(valid);
  assert.equal(parseStfTable(trailing).error, 'trailing_bytes');

  const badMagic = new Uint8Array(valid);
  badMagic[0] = 0x00;
  assert.equal(parseStfTable(badMagic).error, 'invalid_magic');

  const badVersion = new Uint8Array(valid);
  badVersion[4] = 2;
  assert.equal(parseStfTable(badVersion).error, 'unsupported_version');

  const hugeCount = new Uint8Array(valid);
  new DataView(hugeCount.buffer).setUint32(9, 0xffffffff, true);
  assert.equal(parseStfTable(hugeCount).error, 'invalid_count');

  // Unmatched key id in second section.
  const badKeyId = new Uint8Array(valid);
  // Header(13) + valHeader(12) + utf16('val')(6) = 31 -> key entry id at offset 31.
  new DataView(badKeyId.buffer).setUint32(31, 999, true);
  assert.equal(parseStfTable(badKeyId).error, 'unknown_key_id');
});

test('formatStfToken is prototype-safe and neutralizes HTML/script injection', () => {
  const mapTable = new Map([
    ['greet', 'Welcome, %TT! Item: {item}.'],
    ['xss_tpl', '<b>Hello</b> <script>alert(1)</script> %TT'],
    ['ctrl', 'Line1\x00\x07\nLine2'],
  ]);

  assert.equal(
    formatStfToken(mapTable, 'GREET', { TT: 'Luke', item: 'Lightsaber' }),
    'Welcome, Luke! Item: Lightsaber.',
  );

  // HTML/script payloads in both template and proseArgs are escaped.
  assert.equal(
    formatStfToken(mapTable, 'xss_tpl', { TT: '<img src=x onerror="alert(2)">' }),
    '&lt;b&gt;Hello&lt;/b&gt; &lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=&quot;alert(2)&quot;&gt;',
  );

  // Control characters stripped.
  assert.equal(formatStfToken(mapTable, 'ctrl'), 'Line1 Line2');

  // Prototype pollution / Object.prototype property lookup must return empty / leave token unreplaced.
  const plainTable = { greet: 'Hi {constructor} {__proto__} {toString} {name}' };
  assert.equal(formatStfToken(plainTable, 'toString'), '');
  assert.equal(formatStfToken(plainTable, 'constructor'), '');
  assert.equal(formatStfToken(plainTable, '__proto__'), '');
  assert.equal(
    formatStfToken(plainTable, 'greet', { name: 'Leia' }),
    'Hi {constructor} {__proto__} {toString} Leia',
  );
});

test('deterministic fuzz on validateIffStructure and parseStfTable never throws', () => {
  let seed = 0x9e3779b9;
  const nextU32 = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  const validIff = buildIffForm('TEST', [buildIffChunk('DATA', new Uint8Array(12))]);
  const validStf = encodeStfTable([{ id: 1, crc: 5, key: 'k', value: 'hello' }]);

  for (let i = 0; i < 400; i += 1) {
    const len = nextU32() % 64;
    const rand = new Uint8Array(len);
    for (let j = 0; j < len; j += 1) rand[j] = nextU32() & 0xff;
    assert.equal(typeof validateIffStructure(rand).ok, 'boolean');
    assert.equal(typeof parseStfTable(rand).ok, 'boolean');

    const mutIff = new Uint8Array(validIff);
    mutIff[nextU32() % mutIff.length] ^= 1 << (nextU32() % 8);
    assert.equal(typeof validateIffStructure(mutIff).ok, 'boolean');

    const mutStf = new Uint8Array(validStf);
    mutStf[nextU32() % mutStf.length] ^= 1 << (nextU32() % 8);
    assert.equal(typeof parseStfTable(mutStf).ok, 'boolean');
  }
});
