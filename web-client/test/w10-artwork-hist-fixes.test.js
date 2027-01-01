import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseUniqueJson } from '../lib/unique-json.js';
import { historicalFiles } from '../lib/native-historical.js';

test('W10 parseUniqueJson enforces maxLength and maxDepth without stack overflow', () => {
  // Default maxDepth = 128 rejects deeply nested JSON cleanly without RangeError.
  const nestedOk = '['.repeat(128) + ']'.repeat(128);
  const nestedBad = '['.repeat(129) + ']'.repeat(129);
  const nestedHuge = '['.repeat(20_000) + ']'.repeat(20_000);
  assert.doesNotThrow(() => parseUniqueJson(nestedOk));
  assert.throws(() => parseUniqueJson(nestedBad), /Invalid JSON/);
  assert.throws(() => parseUniqueJson(nestedHuge), /Invalid JSON/);

  // Custom maxDepth / maxLength.
  assert.deepEqual(parseUniqueJson('{"a":1}', { maxDepth: 1, maxLength: 7 }), { a: 1 });
  assert.throws(() => parseUniqueJson('{"a":{}}', { maxDepth: 1 }), /Invalid JSON/);
  assert.throws(() => parseUniqueJson('{"a":1}', { maxLength: 6 }), /Invalid JSON/);
  assert.throws(() => parseUniqueJson('{"a":1}', { maxDepth: -1 }), /Invalid JSON/);
  assert.throws(() => parseUniqueJson('{"a":1}', { maxLength: -1 }), /Invalid JSON/);

  // Braces/brackets inside JSON strings do not count toward nesting depth.
  assert.deepEqual(parseUniqueJson(`{"s":"${'[{'.repeat(200)}"}`, { maxDepth: 1 }), { s: '[{'.repeat(200) });

  // SyntaxError preserved for BOM-prefixed JSON.
  assert.throws(() => parseUniqueJson('\ufeff{"version":1,"files":[]}'), SyntaxError);
});

test('W10 historical: case-insensitive [SharedFile], spread-free maxSearchPriority, and hardened displayFile', () => {
  // Case-insensitive [SharedFile] mount discovery.
  for (const header of ['[sharedfile]', '[SHAREDFILE]', '[ShArEdFiLe]']) {
    const out = historicalFiles(
      new Map([['live.cfg', Buffer.from(`${header}\nsearchTree_03_4=other.tre\n`)]]),
      [{ role: 'stock', name: 'other.tre', priority: 4 }],
    );
    assert.equal(
      out.get('historical.cfg').toString('latin1'),
      '[SharedFile]\nmaxSearchPriority=4\nsearchTree_03_4=other.tre\n',
      `failed for header ${header}`,
    );
  }

  // Spread-free maxSearchPriority handles >130k active pins without stack overflow.
  const manyPins = Array.from({ length: 150_000 }, (_, i) => ({
    role: 'stock',
    name: 'sku0_client.toc',
    priority: i === 123_456 ? 999_999 : i % 10,
  }));
  const manyOut = historicalFiles(new Map(), manyPins).get('historical.cfg').toString('latin1');
  assert.ok(manyOut.startsWith('[SharedFile]\nmaxSearchPriority=999999\n'));

  // displayFile rejects // lines disguised with UTF-8 Latin-1 / Unicode bidi & format invisibles.
  const baseline = '[SharedFile]\nmaxSearchPriority=0\nsearchTOC_00_0=sku0_client.toc\n';
  const pins = [{ role: 'stock', name: 'sku0_client.toc', priority: 0 }];
  for (const prefix of ['\xe2\x80\x8b', '\xe2\x80\x8e', '\xe2\x80\xae', '\xe2\x81\xa0', '\xc2\x85', '\xc2\xa0', '\u200e', '\u202e', '\u2066', '\u00ad']) {
    const body = `[ClientGraphics]\nscreenWidth=1920\n${prefix}// hidden=1\n`;
    const out = historicalFiles(new Map([['unlisted.cfg', Buffer.from(body, 'latin1')]]), pins);
    assert.equal(out.get('historical.cfg').toString('latin1'), baseline, `displayFile bypassed with ${JSON.stringify(prefix)}`);
  }
});
