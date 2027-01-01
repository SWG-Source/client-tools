import test from 'node:test';
import assert from 'node:assert/strict';
import { filterStockConfig, mapStockRestore } from '../public/native/stock.mjs';
import { createHapticsController, MAX_HAPTIC_DURATION_MS } from '../public/native/haptics.mjs';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function pick(rng, list) {
  return list[randInt(rng, 0, list.length - 1)];
}

function toLatin1Bytes(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function fromLatin1Bytes(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function randomCase(rng, text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    out += rng() < 0.35 ? ch.toUpperCase() : rng() < 0.7 ? ch.toLowerCase() : ch;
  }
  return out;
}

const RAW_UTF8_INVISIBLES = [
  '\xef\xbb\xbf', // UTF-8 BOM
  '\xe2\x80\x8b', // ZWSP
  '\xe2\x80\x8c', // ZWNJ
  '\xe2\x80\x8d', // ZWJ
  '\xe2\x81\xa0', // WJ
  '\xc2\x85',     // NEL
  '\xc2\xa0',     // NBSP
];

const BIDI_INVISIBLES = [
  '\u200e', '\u200f', '\u202e', '\u00ad', '\xc2\xad', '\xe2\x80\x8e',
];

const DELIMITER_SUFFIXES = [
  '//', '#', ';', '&', '=', '\\', '/', ' ', '\t',
  '  ', ' // ', '\t#\t', ' ; ', ' & ', ' = ',
  '\\sub', '/sub', '//note', '#note', ';note', '&x=1', '=x',
];

const TARGET_SECTIONS = [
  { group: 'SharedFile', base: 'SharedFile', forbidden: 'TOCTreePath=alt', safe: 'useFileCaching=1', sectionBlocked: false },
  { group: 'ClientGraphics', base: 'ClientGraphics', forbidden: 'squarePixelWorldCamera=1', safe: 'screenWidth=1280', sectionBlocked: false },
  { group: 'ClientTerrain', base: 'ClientTerrain', forbidden: 'terrainHexBlend=1', safe: 'radialFlora=1', sectionBlocked: false },
  { group: 'ClientAudio', base: 'ClientAudio', forbidden: 'uploadBudget=999', safe: 'music=1', sectionBlocked: false },
  { group: 'PostProcessing', base: 'ClientGraphics/PostProcessing', forbidden: 'enableHdr=1', safe: null, sectionBlocked: true },
  { group: 'PostProcessing', base: 'ClientGraphics\\PostProcessing', forbidden: 'bloom=2', safe: null, sectionBlocked: true },
];

const CONFIG_NAMES = ['user.cfg', 'options.cfg', 'login.cfg', 'live.cfg', 'preload.cfg', 'client.cfg'];

function makeHeader(rng, section, { allowEq = true, allowSlashPrefix = true } = {}) {
  const delims = allowEq
    ? DELIMITER_SUFFIXES
    : DELIMITER_SUFFIXES.filter(d => !d.startsWith('=') && !d.trimStart().startsWith('='));
  const invisPool = ['', '', ...RAW_UTF8_INVISIBLES, ...BIDI_INVISIBLES];
  const leadInvis = pick(rng, invisPool);
  const preDelim = pick(rng, invisPool);
  const postDelim = pick(rng, invisPool);
  const trailInvis = pick(rng, invisPool);
  const delim = pick(rng, delims);
  const suffixTail = rng() < 0.5 ? pick(rng, ['', 'note', 'sub', '1', 'a&b', 'k=v']) : '';
  let name = randomCase(rng, section.base);
  if (rng() < 0.4) {
    const pos = randInt(rng, 1, Math.max(1, name.length - 1));
    name = name.slice(0, pos) + pick(rng, [...RAW_UTF8_INVISIBLES, ...BIDI_INVISIBLES]) + name.slice(pos);
  }
  const slashPrefix = allowSlashPrefix && rng() < 0.18 ? '//' + pick(rng, ['', ' ', '\t', ...RAW_UTF8_INVISIBLES]) : '';
  const headerLine = `${slashPrefix}[${leadInvis}${name}${preDelim}${delim}${postDelim}${suffixTail}${trailInvis}]`;
  return { headerLine, delim, suffixTail };
}

test('W10 fuzz stock.mjs: 300 randomized delimiter/invisible section headers (filterStockConfig & mapStockRestore) allow zero bypasses', () => {
  const rng = mulberry32(0x10a0c0de);
  const bypasses = [];
  const safeDrops = [];
  const restoreMismatches = [];

  for (let i = 0; i < 300; i++) {
    const section = TARGET_SECTIONS[i % TARGET_SECTIONS.length];
    const cfgName = pick(rng, CONFIG_NAMES);
    const { headerLine, delim } = makeHeader(rng, section, { allowEq: true, allowSlashPrefix: true });
    const lineEnd = rng() < 0.25 ? '\r\n' : '\n';
    const keyLead = rng() < 0.3 ? pick(rng, [...RAW_UTF8_INVISIBLES, '\u200b', ' ']) : '';
    const keyBody = section.forbidden.replace('=', `${rng() < 0.2 ? '\u200b' : ''}=`);
    const lines = [headerLine, `${keyLead}${keyBody}`];
    if (section.safe) lines.push(section.safe);
    const text = lines.join(lineEnd) + lineEnd;
    const forbiddenKeyName = section.forbidden.split('=')[0];

    const filtered = filterStockConfig(cfgName, text);
    if (filtered.toLowerCase().includes(forbiddenKeyName.toLowerCase())) {
      bypasses.push({ i, group: section.group, cfgName, delim, headerLine, filtered });
    }
    if (!section.sectionBlocked && section.safe && !filtered.includes(section.safe)) {
      safeDrops.push({ i, group: section.group, cfgName, headerLine, filtered });
    }

    // mapStockRestore operates on Latin-1 bytes (0x00..0xff). Use raw Latin-1 bytes
    // when testing byte-equivalence with filterStockConfig, keeping UTF-16 bidi chars
    // covered by the filterStockConfig check above.
    const latin1Header = makeHeader(rng, section, { allowEq: true, allowSlashPrefix: true }).headerLine
      .replaceAll('\u200e', '\xe2\x80\x8e')
      .replaceAll('\u200f', '\xe2\x80\x8f')
      .replaceAll('\u202e', '\xe2\x80\xae')
      .replaceAll('\u200b', '\xe2\x80\x8b');
    const latin1Text = [latin1Header, section.forbidden, ...(section.safe ? [section.safe] : [])].join(lineEnd) + lineEnd;
    const latin1Filtered = filterStockConfig(cfgName, latin1Text);
    const pathPrefix = rng() < 0.3 ? pick(rng, ['./', 'sub/../', '\xef\xbb\xbf', '']) : '';
    const pathSuffix = rng() < 0.25 ? pick(rng, ['.', ' ', '\xe2\x80\x8b', '']) : '';
    const restoredPath = `${pathPrefix}${rng() < 0.3 ? cfgName.toUpperCase() : cfgName}${pathSuffix}`;
    const mapped = mapStockRestore(restoredPath, toLatin1Bytes(latin1Text));
    const mappedText = fromLatin1Bytes(mapped);
    if (mappedText !== latin1Filtered) {
      restoreMismatches.push({ i, restoredPath, latin1Filtered, mappedText });
    }
    if (mappedText.toLowerCase().includes(forbiddenKeyName.toLowerCase())) {
      bypasses.push({ i, via: 'mapStockRestore', group: section.group, cfgName, headerLine: latin1Header, filtered: mappedText });
    }
  }

  assert.deepEqual(safeDrops, [], `safe keys dropped: ${JSON.stringify(safeDrops.slice(0, 3))}`);
  assert.deepEqual(restoreMismatches, [], `mapStockRestore diverged from filterStockConfig: ${JSON.stringify(restoreMismatches.slice(0, 3))}`);
  assert.equal(
    bypasses.length,
    0,
    `detected ${bypasses.length} section bypass(es); first 3: ${JSON.stringify(bypasses.slice(0, 3))}`,
  );
});

test('W10 fuzz stock.mjs: non-equals delimiters on PostProcessing and all delimiters on scoped sections block 100%, keeping PostProcessingEffectsManager', () => {
  const rng = mulberry32(0x10a0beef);
  const scoped = TARGET_SECTIONS.filter(s => !s.sectionBlocked);
  const post = TARGET_SECTIONS.filter(s => s.sectionBlocked);

  for (let i = 0; i < 160; i++) {
    const section = pick(rng, scoped);
    const { headerLine } = makeHeader(rng, section, { allowEq: true, allowSlashPrefix: true });
    const out = filterStockConfig('user.cfg', `${headerLine}\n${section.forbidden}\n${section.safe}\n`);
    const forbiddenKeyName = section.forbidden.split('=')[0];
    assert.equal(
      out.includes(forbiddenKeyName),
      false,
      `scoped bypass for ${section.group}: ${JSON.stringify(headerLine)} => ${JSON.stringify(out)}`,
    );
    assert.equal(
      out.includes(section.safe),
      true,
      `safe key dropped for ${section.group}: ${JSON.stringify(headerLine)} => ${JSON.stringify(out)}`,
    );
  }

  for (let i = 0; i < 140; i++) {
    const section = pick(rng, post);
    const { headerLine } = makeHeader(rng, section, { allowEq: false, allowSlashPrefix: true });
    const out = filterStockConfig('user.cfg', `${headerLine}\n${section.forbidden}\n`);
    assert.equal(
      out.includes(section.forbidden.split('=')[0]),
      false,
      `PostProcessing bypass: ${JSON.stringify(headerLine)} => ${JSON.stringify(out)}`,
    );
  }

  // Positive control: PostProcessingEffectsManager remains allowed.
  const manager = '[ClientGraphics/PostProcessingEffectsManager]\nenabled=1\n';
  assert.equal(filterStockConfig('user.cfg', manager), manager);
});

test('W10 fuzz stock.mjs: raw UTF-8 NBSP/NEL whitespace separators after section names must match UTF-16 whitespace blocking', () => {
  const cases = [
    ['SharedFile UTF-16 NBSP', '[SharedFile\u00a0sub]\nTOCTreePath=alt\nuseFileCaching=1\n', 'TOCTreePath'],
    ['SharedFile raw UTF-8 NBSP', '[SharedFile\xc2\xa0sub]\nTOCTreePath=alt\nuseFileCaching=1\n', 'TOCTreePath'],
    ['SharedFile raw UTF-8 NEL', '[SharedFile\xc2\x85sub]\nTOCTreePath=alt\nuseFileCaching=1\n', 'TOCTreePath'],
    ['PostProcessing UTF-16 NBSP', '[ClientGraphics/PostProcessing\u00a0sub]\nenableHdr=1\n', 'enableHdr'],
    ['PostProcessing raw UTF-8 NBSP', '[ClientGraphics/PostProcessing\xc2\xa0sub]\nenableHdr=1\n', 'enableHdr'],
    ['PostProcessing raw UTF-8 NEL', '[ClientGraphics/PostProcessing\xc2\x85sub]\nenableHdr=1\n', 'enableHdr'],
  ];
  const failures = [];
  for (const [label, input, forbidden] of cases) {
    const out = filterStockConfig('user.cfg', input);
    if (out.includes(forbidden)) failures.push({ label, out });
  }
  assert.equal(
    failures.length,
    0,
    `raw UTF-8 whitespace collapsed section token: ${JSON.stringify(failures)}`,
  );
});

test('W10 fuzz stock.mjs: overridden() receives unstripped section name on delimiter-suffixed headers', () => {
  const seen = [];
  const out = filterStockConfig(
    'user.cfg',
    '[SharedFile//note]\nuseFileCaching=1\n[ClientAudio=sub]\nmusic=1\n[ClientTerrain#x]\nradialFlora=1\n',
    (section, key) => {
      seen.push([section, key]);
      return key === 'music';
    },
  );
  assert.deepEqual(seen, [
    ['SharedFile//note', 'useFileCaching'],
    ['ClientAudio=sub', 'music'],
    ['ClientTerrain#x', 'radialFlora'],
  ]);
  assert.equal(out, '[SharedFile//note]\nuseFileCaching=1\n[ClientAudio=sub]\n[ClientTerrain#x]\nradialFlora=1\n');
});

test('W10 fuzz haptics.mjs: 250 randomized ticks switching perf/date clocks, pad churn, rejecting playEffect, throwing getters/clocks', async t => {
  const savedPerf = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const savedDateNow = Date.now;
  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => {
    process.off('unhandledRejection', onUnhandled);
    Date.now = savedDateNow;
    if (savedPerf) Object.defineProperty(globalThis, 'performance', savedPerf);
    else delete globalThis.performance;
  });

  const rng = mulberry32(0x10a1cafe);
  const PAD_IDS = ['pad-alpha', 'pad-beta', 'pad-gamma', undefined, ''];
  const SLOTS = 8;

  let mono = 1000;
  let wall = 1_700_000_000_000;
  let clockMode = 'perf'; // 'perf' | 'date' | 'perf-throw' | 'date-throw' | 'perf-nan' | 'perf-getter-throw'

  function applyClock() {
    if (clockMode === 'perf') {
      Object.defineProperty(globalThis, 'performance', {
        configurable: true,
        value: { now: () => mono },
      });
      Date.now = () => wall;
    } else if (clockMode === 'date') {
      Object.defineProperty(globalThis, 'performance', {
        configurable: true,
        value: undefined,
      });
      Date.now = () => wall;
    } else if (clockMode === 'perf-throw') {
      Object.defineProperty(globalThis, 'performance', {
        configurable: true,
        value: { now: () => { throw new Error('perf.now boom'); } },
      });
      Date.now = () => wall;
    } else if (clockMode === 'date-throw') {
      Object.defineProperty(globalThis, 'performance', {
        configurable: true,
        value: null,
      });
      Date.now = () => { throw new Error('Date.now boom'); };
    } else if (clockMode === 'perf-nan') {
      Object.defineProperty(globalThis, 'performance', {
        configurable: true,
        value: { now: () => (rng() < 0.5 ? Number.NaN : Infinity) },
      });
      Date.now = () => wall;
    } else {
      Object.defineProperty(globalThis, 'performance', {
        configurable: true,
        get() { throw new Error('performance getter boom'); },
      });
      Date.now = () => wall;
    }
  }

  let getPadsThrows = false;
  const padSlots = Array.from({ length: SLOTS }, () => null);
  const padRecords = new Map();
  let padSeq = 0;

  // Shadow tracker for exact pad-ID safety invariant on stopAll():
  // a pad with a known non-empty id that never received rumble in its slot must never receive reset().
  const activeSlotId = new Map();

  function createAdversarialPad(mode, idValue) {
    const uid = ++padSeq;
    const calls = [];
    const rec = { uid, idValue, calls, mode };
    padRecords.set(uid, rec);

    if (mode === 'throwing-proxy') {
      return {
        rec,
        pad: new Proxy({}, {
          get() { throw new Error('pad proxy boom'); },
        }),
      };
    }

    const actuator = {};
    if (mode === 'throwing-actuator-props') {
      Object.defineProperty(actuator, 'effects', { get() { throw new Error('effects boom'); } });
      Object.defineProperty(actuator, 'playEffect', { get() { throw new Error('playEffect getter boom'); } });
      Object.defineProperty(actuator, 'reset', { get() { throw new Error('reset getter boom'); } });
    } else if (mode === 'rejecting') {
      actuator.effects = ['dual-rumble'];
      actuator.playEffect = (effect, params) => {
        calls.push({ op: 'playEffect', effect, params });
        return Promise.reject(new Error('playEffect rejected'));
      };
      actuator.reset = () => {
        calls.push({ op: 'reset' });
        return Promise.reject(new Error('reset rejected'));
      };
    } else if (mode === 'sync-throw') {
      actuator.effects = ['dual-rumble'];
      actuator.playEffect = (effect, params) => {
        calls.push({ op: 'playEffect', effect, params });
        throw new Error('playEffect sync throw');
      };
      actuator.reset = () => {
        calls.push({ op: 'reset' });
        throw new Error('reset sync throw');
      };
    } else if (mode === 'bad-thenable') {
      actuator.effects = ['dual-rumble'];
      actuator.playEffect = (effect, params) => {
        calls.push({ op: 'playEffect', effect, params });
        return {
          get catch() { throw new Error('catch getter boom'); },
        };
      };
      actuator.reset = () => {
        calls.push({ op: 'reset' });
        return {
          catch() { throw new Error('catch fn boom'); },
        };
      };
    } else if (mode === 'legacy-no-reset') {
      actuator.type = 'dual-rumble';
      actuator.playEffect = (effect, params) => {
        calls.push({ op: 'playEffect', effect, params });
        return Promise.resolve('complete');
      };
    } else {
      actuator.effects = ['dual-rumble'];
      actuator.playEffect = (effect, params) => {
        calls.push({ op: 'playEffect', effect, params });
        return Promise.resolve('complete');
      };
      actuator.reset = () => {
        calls.push({ op: 'reset' });
        return Promise.resolve('complete');
      };
    }

    const pad = {
      connected: mode !== 'disconnected',
      vibrationActuator: mode === 'no-actuator' ? null : actuator,
    };
    if (mode === 'throwing-id') {
      Object.defineProperty(pad, 'id', { get() { throw new Error('id getter boom'); } });
    } else if (idValue !== undefined) {
      pad.id = idValue;
    }
    return { rec, pad };
  }

  function makeHostPads() {
    if (getPadsThrows) throw new Error('getGamepads boom');
    return padSlots.map(slot => (slot ? slot.pad : null));
  }

  applyClock();
  const haptics = createHapticsController({ getGamepads: makeHostPads });

  // Seed initial connected pads.
  for (let i = 0; i < 4; i++) {
    padSlots[i] = createAdversarialPad('normal', PAD_IDS[i]);
  }

  let tickCount = 0;
  let clockSwitches = 0;
  let prevClockDomain = 'perf';
  let sawReject = 0;
  let sawThrow = 0;

  for (let tick = 0; tick < 250; tick++) {
    tickCount++;

    // Advance clocks independently (including occasional backward jump).
    mono += rng() < 0.15 ? -randInt(rng, 10, 400) : randInt(rng, 0, 350);
    wall += rng() < 0.15 ? -randInt(rng, 1000, 60_000) : randInt(rng, 0, 120_000);

    // Frequently switch clock mode mid-rumble.
    if (rng() < 0.35) {
      clockMode = pick(rng, ['perf', 'date', 'perf', 'date', 'perf-throw', 'date-throw', 'perf-nan', 'perf-getter-throw']);
      applyClock();
      const curDomain = clockMode === 'perf' ? 'perf' : clockMode === 'date' ? 'date' : 'bad';
      if (curDomain !== prevClockDomain) {
        clockSwitches++;
        prevClockDomain = curDomain;
      }
    }

    getPadsThrows = rng() < 0.08;

    // Churn pad connections/replacements.
    const slotIdx = randInt(rng, 0, SLOTS - 1);
    const churn = rng();
    if (churn < 0.16) {
      padSlots[slotIdx] = null; // disconnect / unplug
    } else if (churn < 0.24 && padSlots[slotIdx] && padSlots[slotIdx].rec.mode !== 'throwing-proxy') {
      padSlots[slotIdx].pad.connected = rng() < 0.5;
    } else if (churn < 0.50) {
      const mode = pick(rng, [
        'normal', 'normal', 'rejecting', 'sync-throw', 'bad-thenable',
        'legacy-no-reset', 'throwing-actuator-props', 'throwing-id',
        'throwing-proxy', 'no-actuator', 'disconnected',
      ]);
      const idValue = pick(rng, PAD_IDS);
      if (mode === 'rejecting') sawReject++;
      if (mode === 'throwing-proxy' || mode === 'throwing-actuator-props' || mode === 'throwing-id' || mode === 'sync-throw') {
        sawThrow++;
      }
      padSlots[slotIdx] = createAdversarialPad(mode, idValue);
    }

    // Perform randomized controller operation.
    const opRoll = rng();
    if (opRoll < 0.58) {
      const useObj = rng() < 0.45;
      const target = rng() < 0.7 ? randInt(rng, 0, SLOTS - 1) : pick(rng, [undefined, null, -1, 64, 999, 1.5]);
      const weak = rng() < 0.1 ? pick(rng, [-1, 2, Number.NaN, Infinity]) : rng();
      const strong = rng() < 0.1 ? pick(rng, [-0.5, 3, Number.NaN]) : rng();
      const duration = rng() < 0.15 ? pick(rng, [0, -10, MAX_HAPTIC_DURATION_MS + 5000, Number.NaN]) : randInt(rng, 10, 800);

      const res = useObj
        ? haptics.rumble(
            rng() < 0.08
              ? { get index() { throw new Error('opt index boom'); }, weakMagnitude: weak, strongMagnitude: strong, durationMs: duration }
              : { index: target, weakMagnitude: weak, strongMagnitude: strong, durationMs: duration },
          )
        : haptics.rumble(target, weak, strong, duration);

      assert.equal(typeof res.ok, 'boolean');
      assert.equal(typeof res.reason, 'string');
      if (res.ok && Number.isInteger(target) && target >= 0 && target < SLOTS) {
        const slot = padSlots[target];
        if (slot && slot.rec.mode !== 'throwing-proxy' && slot.rec.mode !== 'throwing-id') {
          const normId = typeof slot.rec.idValue === 'string' && slot.rec.idValue.length > 0 ? slot.rec.idValue : undefined;
          if (duration > 0 && (weak > 0 || strong > 0)) activeSlotId.set(target, normId);
          else activeSlotId.delete(target);
        }
      }
    } else if (opRoll < 0.85) {
      const res = haptics.stopAll();
      assert.equal(res.ok, true);
      assert.equal(Number.isInteger(res.stopped), true);
      assert.ok(res.stopped >= 0 && res.stopped <= SLOTS, `unexpected stopped count: ${res.stopped}`);
      activeSlotId.clear();
    } else {
      const sup = haptics.isSupported(rng() < 0.5 ? undefined : pick(rng, [0, slotIdx, -1, 64, 'bad']));
      assert.equal(typeof sup, 'boolean');
    }
  }

  // Final stopAll on healthy clock + healthy pads must never throw.
  clockMode = 'perf';
  getPadsThrows = false;
  applyClock();
  const finalStop = haptics.stopAll();
  assert.equal(finalStop.ok, true);
  assert.equal(Number.isInteger(finalStop.stopped), true);

  // Flush microtasks so any unswallowed rejection surfaces.
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(tickCount, 250);
  assert.ok(clockSwitches >= 30, `expected frequent clock switches, got ${clockSwitches}`);
  assert.ok(sawReject > 0, 'expected rejecting playEffect pads to be exercised');
  assert.ok(sawThrow > 0, 'expected throwing getter/proxy pads to be exercised');
  assert.deepEqual(unhandled, [], `unhandled rejections detected: ${unhandled.length}`);
});

test('W10 fuzz haptics.mjs: deterministic cross-domain switch, distinct pad-ID isolation, and re-entrant stopAll during playEffect', async t => {
  const savedPerf = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const savedDateNow = Date.now;
  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => {
    process.off('unhandledRejection', onUnhandled);
    Date.now = savedDateNow;
    if (savedPerf) Object.defineProperty(globalThis, 'performance', savedPerf);
    else delete globalThis.performance;
  });

  let mono = 1000;
  let wall = 2_000_000_000_000;
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => mono } });
  Date.now = () => wall;

  const make = (id, playImpl) => {
    const calls = [];
    const pad = {
      connected: true,
      vibrationActuator: {
        effects: ['dual-rumble'],
        playEffect(e, p) {
          calls.push({ op: 'playEffect', e, p });
          return playImpl ? playImpl(e, p) : Promise.resolve('complete');
        },
        reset() {
          calls.push({ op: 'reset' });
          return Promise.resolve('complete');
        },
      },
    };
    if (id !== undefined) pad.id = id;
    return { pad, calls };
  };

  let haptics;
  const padA = make('id-A');
  const padB = make('id-B');
  const padAnon = make(undefined);
  const padReent = make('id-R', () => {
    haptics.stopAll();
    return Promise.reject(new Error('late reject after reentrant stop'));
  });
  let pads = [padA.pad, padReent.pad];
  haptics = createHapticsController({ getGamepads: () => pads });

  // Rumble pad 0 on perf clock, then switch to date clock with huge timestamp.
  assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 400), { ok: true, reason: 'ok' });
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: undefined });
  assert.deepEqual(haptics.rumble(1, 0.5, 0.5, 400), { ok: true, reason: 'ok' }); // triggers re-entrant stopAll

  // Re-entrant stopAll already cleared pad 0 and did not re-track pad 1.
  assert.equal(padA.calls.filter(c => c.op === 'reset').length, 1);
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });

  // Distinct pad ID in same slot must never receive reset.
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => mono } });
  pads = [padA.pad];
  assert.deepEqual(haptics.rumble(0, 0.6, 0.4, 500), { ok: true, reason: 'ok' });
  pads = [padB.pad];
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
  assert.equal(padB.calls.length, 0);

  // Identified pad replaced by anonymous pad must not receive reset.
  pads = [padA.pad];
  assert.deepEqual(haptics.rumble(0, 0.6, 0.4, 500), { ok: true, reason: 'ok' });
  pads = [padAnon.pad];
  assert.deepEqual(haptics.stopAll(), { ok: true, stopped: 0 });
  assert.equal(padAnon.calls.length, 0);

  // Re-checking expiry: extreme Number.MAX_VALUE clock loses precision (+duration === same value).
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => Number.MAX_VALUE } });
  pads = [padA.pad];
  assert.deepEqual(haptics.rumble(0, 0.5, 0.5, 500), { ok: true, reason: 'ok' });
  assert.equal(
    haptics.stopAll().stopped,
    1,
    'expected active pad to be stopped on same Number.MAX_VALUE tick (expiresAt = MAX_VALUE + 500 === MAX_VALUE)',
  );

  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(unhandled, []);
});
