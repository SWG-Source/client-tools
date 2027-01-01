import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as stockMod from '../public/native/stock.mjs';

const STOCK_URL = new URL('../public/native/stock.mjs', import.meta.url);
const STOCK_PATH = fileURLToPath(STOCK_URL);
const STOCK_SOURCE = readFileSync(STOCK_PATH, 'utf8');

const EXPECTED_EXPORTS = Object.freeze({
  filterStockConfig: Object.freeze({ type: 'function', arity: 3 }),
  mapStockRestore: Object.freeze({ type: 'function', arity: 2 }),
  stockLines: Object.freeze({ type: 'function', arity: 1 }),
});

const STARTUP_CFGS = Object.freeze([
  'client.cfg',
  'live.cfg',
  'login.cfg',
  'preload.cfg',
  'options.cfg',
  'user.cfg',
]);

// Strip JS comments into two views (preserving line breaks for accurate diagnostics):
// - withoutComments: string/template literal text preserved (for specifier/URL checks)
// - codeOnly: string/template literal text blanked, template `${...}` expressions kept as code
function stripJsSource(source) {
  const withoutComments = [];
  const codeOnly = [];
  const push = (str, isCode) => {
    withoutComments.push(str);
    codeOnly.push(isCode ? str : str.replace(/[^\r\n]/g, ' '));
  };
  const pushComment = str => {
    const blank = str.replace(/[^\r\n]/g, ' ');
    withoutComments.push(blank);
    codeOnly.push(blank);
  };

  let i = 0;
  const n = source.length;
  const templateBraceStack = [];

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === '}' && templateBraceStack.length > 0 && templateBraceStack[templateBraceStack.length - 1] === 0) {
      templateBraceStack.pop();
      push('}', true);
      i += 1;
      const tailStart = i;
      while (i < n) {
        if (source[i] === '\\' && i + 1 < n) i += 2;
        else if (source[i] === '`') {
          i += 1;
          push(source.slice(tailStart, i), false);
          break;
        } else if (source[i] === '$' && source[i + 1] === '{') {
          push(source.slice(tailStart, i), false);
          push('${', true);
          i += 2;
          templateBraceStack.push(0);
          break;
        } else {
          i += 1;
        }
      }
      if (i === n && tailStart < n && source[i - 1] !== '`') {
        push(source.slice(tailStart, n), false);
      }
      continue;
    }

    if (templateBraceStack.length > 0) {
      if (ch === '{') templateBraceStack[templateBraceStack.length - 1] += 1;
      else if (ch === '}') templateBraceStack[templateBraceStack.length - 1] -= 1;
    }

    if (ch === '/' && next === '/') {
      const start = i;
      i += 2;
      while (i < n && source[i] !== '\n' && source[i] !== '\r') i += 1;
      pushComment(source.slice(start, i));
      continue;
    }

    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      if (i < n) i += 2;
      pushComment(source.slice(start, i));
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i += 1;
      while (i < n) {
        if (source[i] === '\\' && i + 1 < n) i += 2;
        else if (source[i] === quote) { i += 1; break; }
        else i += 1;
      }
      push(source.slice(start, i), false);
      continue;
    }

    if (ch === '`') {
      const start = i;
      i += 1;
      let closed = false;
      while (i < n) {
        if (source[i] === '\\' && i + 1 < n) i += 2;
        else if (source[i] === '`') {
          i += 1;
          push(source.slice(start, i), false);
          closed = true;
          break;
        } else if (source[i] === '$' && source[i + 1] === '{') {
          push(source.slice(start, i), false);
          push('${', true);
          i += 2;
          templateBraceStack.push(0);
          closed = true;
          break;
        } else {
          i += 1;
        }
      }
      if (!closed) push(source.slice(start, n), false);
      continue;
    }

    push(ch, true);
    i += 1;
  }

  return {
    withoutComments: withoutComments.join(''),
    codeOnly: codeOnly.join(''),
  };
}

function assertDeepImmutable(value, label, seen = new WeakSet()) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return;
  if (seen.has(value)) return;
  seen.add(value);

  assert.equal(Object.isFrozen(value), true, `${label} must be frozen`);
  if (value instanceof Set || value instanceof Map) {
    assert.fail(`${label} must not expose a mutable ${value.constructor.name}`);
  }
  for (const key of Reflect.ownKeys(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc) continue;
    assert.equal(desc.configurable, false, `${label}.${String(key)} must be non-configurable`);
    if ('value' in desc) {
      assert.equal(desc.writable, false, `${label}.${String(key)} must be non-writable`);
      assertDeepImmutable(desc.value, `${label}.${String(key)}`, seen);
    }
  }
}

function snapshotOwnDescriptors(target, { ignoreUndiciSymbols = false } = {}) {
  const keys = Reflect.ownKeys(target)
    .filter(k => !(ignoreUndiciSymbols && typeof k === 'symbol' && String(k).startsWith('Symbol(undici.')))
    .sort((a, b) => String(a).localeCompare(String(b)));
  return keys.map(key => {
    const desc = Object.getOwnPropertyDescriptor(target, key);
    return {
      key,
      enumerable: desc.enumerable,
      configurable: desc.configurable,
      writable: desc.writable,
      hasGet: typeof desc.get === 'function',
      hasSet: typeof desc.set === 'function',
      sameValue: 'value' in desc ? desc.value : undefined,
      hasValue: 'value' in desc,
    };
  });
}

function assertDescriptorSnapshotEqual(actual, expected, label) {
  assert.equal(actual.length, expected.length, `${label} own property count changed`);
  for (let i = 0; i < expected.length; i += 1) {
    const a = actual[i];
    const e = expected[i];
    assert.equal(a.key, e.key, `${label} own key mismatch at index ${i}`);
    assert.equal(a.enumerable, e.enumerable, `${label}.${String(a.key)} enumerable changed`);
    assert.equal(a.configurable, e.configurable, `${label}.${String(a.key)} configurable changed`);
    assert.equal(a.writable, e.writable, `${label}.${String(a.key)} writable changed`);
    assert.equal(a.hasGet, e.hasGet, `${label}.${String(a.key)} getter changed`);
    assert.equal(a.hasSet, e.hasSet, `${label}.${String(a.key)} setter changed`);
    assert.equal(a.hasValue, e.hasValue, `${label}.${String(a.key)} value descriptor changed`);
    if (e.hasValue) {
      assert.equal(Object.is(a.sameValue, e.sameValue), true, `${label}.${String(a.key)} value changed`);
    }
  }
}

function asciiBytes(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

function decodeLatin1(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
}

test('stock.mjs parses cleanly via node --check and has exact locked exports', () => {
  assert.doesNotThrow(
    () => execFileSync(process.execPath, ['--check', STOCK_PATH], { stdio: 'pipe', encoding: 'utf8' }),
    'node --check failed for public/native/stock.mjs',
  );

  const exportNames = Object.keys(stockMod).sort();
  const expectedNames = Object.keys(EXPECTED_EXPORTS).sort();
  assert.deepEqual(exportNames, expectedNames);
  assert.equal('default' in stockMod, false, 'stock.mjs must not have a default export');

  const ownNames = Reflect.ownKeys(stockMod).filter(k => k !== Symbol.toStringTag).sort();
  assert.deepEqual(ownNames, expectedNames);

  for (const name of expectedNames) {
    const spec = EXPECTED_EXPORTS[name];
    const value = stockMod[name];
    assert.equal(typeof value, spec.type, `export ${name} must have typeof ${spec.type}`);
    assert.equal(value.length, spec.arity, `export ${name} must have arity ${spec.arity}`);
    const desc = Object.getOwnPropertyDescriptor(stockMod, name);
    assert.equal(desc.configurable, false, `namespace binding ${name} must be non-configurable`);
    assert.equal(desc.get, undefined, `namespace binding ${name} must not expose a custom getter`);
    assert.equal(desc.set, undefined, `namespace binding ${name} must not expose a setter`);
    assert.throws(() => { stockMod[name] = null; }, TypeError, `namespace binding ${name} must be read-only`);
  }
});

test('stock.mjs exposes zero mutable sets, arrays, or tables (deep immutability)', () => {
  for (const [name, value] of Object.entries(stockMod)) {
    if (typeof value === 'function') {
      const extraProps = Reflect.ownKeys(value).filter(
        k => k !== 'length' && k !== 'name' && k !== 'prototype',
      );
      assert.deepEqual(extraProps, [], `exported function ${name} must not attach state properties`);
      continue;
    }
    assertDeepImmutable(value, `stockMod.${name}`);
  }
  assert.equal(
    Object.values(stockMod).every(v => typeof v === 'function'),
    true,
    'internal startup and enhancedTerrain sets must remain module-private',
  );
});

test('stock.mjs is zero-dependency, browser-safe, and free of Node/host globals or stateful regexes', () => {
  const { withoutComments, codeOnly } = stripJsSource(STOCK_SOURCE);

  assert.doesNotMatch(withoutComments, /\bimport\s+(?:[\s\S]*?\s+from\s+)?['"`]/, 'no static import declarations');
  assert.doesNotMatch(withoutComments, /\bexport\s+(?:\*|\{[\s\S]*?\})\s+from\s+['"`]/, 'no re-export declarations');
  assert.doesNotMatch(withoutComments, /\bimport\s*\(/, 'no dynamic import()');
  assert.doesNotMatch(withoutComments, /['"`]node:/i, 'no node:* built-in specifiers');
  assert.doesNotMatch(withoutComments, /https?:\/\//i, 'no external URLs');

  const forbiddenGlobals = [
    ['require(', /(?<![\w$.])require\s*\(/],
    ['process', /(?<![\w$.])process\b/],
    ['Buffer', /(?<![\w$.])Buffer\b/],
    ['__dirname', /(?<![\w$.])__dirname\b/],
    ['__filename', /(?<![\w$.])__filename\b/],
    ['module', /(?<![\w$.])module\b/],
    ['exports', /(?<![\w$.])exports\b/],
    ['global', /(?<![\w$.])global\b/],
    ['globalThis', /(?<![\w$.])globalThis\b/],
    ['window', /(?<![\w$.])window\b/],
    ['document', /(?<![\w$.])document\b/],
    ['self', /(?<![\w$.])self\b/],
    ['TextDecoder', /(?<![\w$.])TextDecoder\b/],
    ['TextEncoder', /(?<![\w$.])TextEncoder\b/],
    ['fetch', /(?<![\w$.])fetch\b/],
    ['console', /(?<![\w$.])console\b/],
    ['setTimeout', /(?<![\w$.])setTimeout\b/],
    ['setInterval', /(?<![\w$.])setInterval\b/],
    ['URL', /(?<![\w$.])URL\b/],
    ['Date', /(?<![\w$.])Date\b/],
    ['crypto', /(?<![\w$.])crypto\b/],
    ['Math.random', /\bMath\s*\.\s*random\b/],
  ];
  for (const [label, re] of forbiddenGlobals) {
    assert.doesNotMatch(codeOnly, re, `stock.mjs must not reference ${label}`);
  }

  // Ensure no regex literal uses stateful /g or /y flags (which keep mutable lastIndex).
  assert.doesNotMatch(codeOnly, /\/(?:\\.|[^/\\\r\n])+\/[a-z]*[gy][a-z]*/, 'no stateful /g or /y regex literals');
});

test('stockLines returns deterministic fresh arrays without leaking state across calls', () => {
  const sample = '  # comment\r\n; semi\r// slash\n  [ClientGame]  \r\nfoo=1\n\n  bar=2  ';
  const first = stockMod.stockLines(sample);
  const second = stockMod.stockLines(sample);

  assert.deepEqual(first, ['[ClientGame]', 'foo=1', 'bar=2']);
  assert.deepEqual(second, first);
  assert.notEqual(first, second, 'each call must return a distinct array');

  // Mutating caller's returned array must never affect subsequent calls.
  first.push('mutated=1');
  first[0] = 'corrupted';
  const third = stockMod.stockLines(sample);
  assert.deepEqual(third, ['[ClientGame]', 'foo=1', 'bar=2']);
});

test('filterStockConfig is deterministic across interleaved calls and preserves policy invariants', () => {
  const mixed = [
    '.include "login.cfg" ; stock include',
    '.include "custom.cfg"',
    '.include "user.cfg" # A & B',
    '[ClientTerrain]',
    'radialFlora=1',
    'terrainHexBlend=1',
    'GROUNDCOVERBATCH=1',
    '[NextGen]',
    'enabled=1',
    '[ThirdParty]',
    'mode=ultra',
    '[ClientGraphics/PostProcessing]',
    'enableHdr=1',
    '[ClientGraphics/PostProcessingEffectsManager]',
    'enabled=1',
    '[ClientGame/Bloom]',
    'enabled=1',
    '[ClientGraphics]',
    'squarePixelWorldCamera=1',
    'screenWidth=1280',
    '[SharedFile]',
    'TOCTreePath=alt',
    'searchPath_00=data',
    'useFileCaching=1',
    '[ClientAudio]',
    'host=bad',
    'uploadBudget=999',
    'music=1',
    '[ClientGame]',
    'sceneGrade=1',
    'badPath="../secret"',
    'winPath="C:\\alt\\file"',
    'chained=1 & other=2',
    'quotedAmp="a&b"',
    'nullByte=1\0extra',
    'keep=42',
  ].join('\r\n') + '\r\n';

  const expected = [
    '.include "login.cfg"',
    '.include "user.cfg"',
    '[ClientTerrain]',
    'radialFlora=1',
    '[ClientGraphics/PostProcessingEffectsManager]',
    'enabled=1',
    '[ClientGame/Bloom]',
    'enabled=1',
    '[ClientGraphics]',
    'screenWidth=1280',
    '[SharedFile]',
    'useFileCaching=1',
    '[ClientAudio]',
    'music=1',
    '[ClientGame]',
    'quotedAmp="a&b"',
    'keep=42',
    '',
  ].join('\n');

  const out1 = stockMod.filterStockConfig('client.cfg', mixed);
  // Interleave an unrelated section/file to catch any leaked section state.
  const otherOut = stockMod.filterStockConfig('user.cfg', '[NextGen]\nsecret=1\n');
  const out2 = stockMod.filterStockConfig('client.cfg', mixed);

  assert.equal(out1, expected);
  assert.equal(out2, expected);
  assert.equal(otherOut, '');

  // Slash-commented assignments must not pass through via the unchanged fast path.
  const slashAssign = '[SharedFile]\r\n// notes=example\r\n';
  assert.equal(stockMod.filterStockConfig('user.cfg', slashAssign), '[SharedFile]\n');
  assert.equal(stockMod.filterStockConfig('user.cfg', slashAssign), '[SharedFile]\n');

  // Unchanged input returns the exact original string.
  const clean = '[ClientGame]\r\nkeep=1\r\nlabels="a&b"';
  assert.equal(stockMod.filterStockConfig('user.cfg', clean), clean);

  // Overridden predicate only ever receives primitive string or undefined args.
  const seenCalls = [];
  const overridden = (section, key) => {
    assert.ok(section === undefined || typeof section === 'string');
    assert.ok(key === undefined || typeof key === 'string');
    seenCalls.push([section, key]);
    return section === 'ClientGame' && key === 'blocked';
  };
  assert.equal(
    stockMod.filterStockConfig('user.cfg', '[ClientGame]\nblocked=1\nallowed=2\n', overridden),
    '[ClientGame]\nallowed=2\n',
  );
  assert.deepEqual(seenCalls, [
    ['ClientGame', 'blocked'],
    ['ClientGame', 'allowed'],
  ]);
});

test('mapStockRestore preserves caller Uint8Array views, handles >8 KiB Latin-1 bytes, and is deterministic', () => {
  // Build a backing buffer with sentinel bytes before and after the passed view.
  const sentinelBefore = 0xde;
  const sentinelAfter = 0xad;
  const latin1Payload = `[ClientGame]\n// note\nlabel="caf\u00e9\u0080\u009f\u00ff"\n` + 'x'.repeat(9000) + '=1\n';
  const body = asciiBytes(latin1Payload);
  const backing = new Uint8Array(body.length + 16);
  backing.fill(sentinelBefore, 0, 8);
  backing.set(body, 8);
  backing.fill(sentinelAfter, 8 + body.length);
  const view = backing.subarray(8, 8 + body.length);
  const backingSnapshot = new Uint8Array(backing);

  // Unchanged startup config returns the exact same Uint8Array reference and preserves 0x80..0x9F bytes.
  const sameRef = stockMod.mapStockRestore('USER.CFG', view);
  assert.equal(sameRef, view);
  assert.deepEqual(backing, backingSnapshot);

  // Non-startup paths return the exact same reference even if they contain EXTRA settings.
  const dirtyText = '[ClientTerrain]\nterrainHexBlend=1\nradialFlora=1\n';
  const dirtyBytes = asciiBytes(dirtyText);
  assert.equal(stockMod.mapStockRestore('profiles/user.cfg', dirtyBytes), dirtyBytes);
  assert.equal(stockMod.mapStockRestore('custom.cfg', dirtyBytes), dirtyBytes);
  assert.equal(stockMod.mapStockRestore('ignored.cfg', dirtyBytes), dirtyBytes);

  // Modified startup config allocates a fresh Uint8Array and never mutates caller's backing buffer.
  const modText = `[ClientTerrain]\nterrainHexBlend=1\nradialFlora=1\nlabel="caf\u00e9\u0080\u009f\u00ff"\n` + 'k'.repeat(9000) + '=1\n';
  const modRaw = asciiBytes(modText);
  const modBacking = new Uint8Array(modRaw.length + 16);
  modBacking.fill(0xaa, 0, 8);
  modBacking.set(modRaw, 8);
  modBacking.fill(0xbb, 8 + modRaw.length);
  const modView = modBacking.subarray(8, 8 + modRaw.length);
  const modBackingSnapshot = new Uint8Array(modBacking);

  const expectedText = `[ClientTerrain]\nradialFlora=1\nlabel="caf\u00e9\u0080\u009f\u00ff"\n` + 'k'.repeat(9000) + '=1\n';
  for (const name of STARTUP_CFGS) {
    const out1 = stockMod.mapStockRestore(name.toUpperCase(), modView);
    const out2 = stockMod.mapStockRestore(name, modView);
    assert.ok(out1 instanceof Uint8Array);
    assert.notEqual(out1, modView, 'modified result must be a new Uint8Array');
    assert.notEqual(out1.buffer, modView.buffer, 'modified result must not alias caller ArrayBuffer');
    assert.notEqual(out1, out2, 'repeated modified calls must not share mutable output buffer');
    assert.deepEqual(out1, out2, 'repeated calls must produce identical bytes');
    assert.equal(decodeLatin1(out1), expectedText, `exact Latin-1 round-trip mismatch for ${name}`);
    assert.deepEqual(modBacking, modBackingSnapshot, 'caller backing buffer and sentinels must stay untouched');
  }
});

test('stock.mjs causes zero prototype or globalThis pollution under adversarial keys', () => {
  const targets = [
    ['Object.prototype', Object.prototype, {}],
    ['Array.prototype', Array.prototype, {}],
    ['Set.prototype', Set.prototype, {}],
    ['Map.prototype', Map.prototype, {}],
    ['String.prototype', String.prototype, {}],
    ['Uint8Array.prototype', Uint8Array.prototype, {}],
    ['RegExp.prototype', RegExp.prototype, {}],
    ['Function.prototype', Function.prototype, {}],
    // Node may lazily attach internal Symbol(undici.*) dispatchers during runtime init.
    ['globalThis', globalThis, { ignoreUndiciSymbols: true }],
  ];
  const before = targets.map(([label, obj, opts]) => [label, obj, opts, snapshotOwnDescriptors(obj, opts)]);

  const adversarial = [
    '[__proto__]',
    '__proto__=polluted',
    'constructor=polluted',
    'prototype=polluted',
    'toString=polluted',
    'valueOf=polluted',
    'hasOwnProperty=polluted',
    '[constructor]',
    '__proto__[polluted]=1',
  ].join('\n');

  stockMod.stockLines(adversarial);
  stockMod.filterStockConfig('client.cfg', adversarial, (s, k) => s === 'constructor' && k === 'x');
  stockMod.mapStockRestore('client.cfg', asciiBytes(adversarial));
  stockMod.mapStockRestore('user.cfg', asciiBytes('[ClientTerrain]\nterrainHexBlend=1\n' + adversarial));

  for (const [label, obj, opts, snap] of before) {
    assertDescriptorSnapshotEqual(snapshotOwnDescriptors(obj, opts), snap, label);
  }
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});
