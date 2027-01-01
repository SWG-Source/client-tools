// Saved window layouts: the engine places the windows itself, but not the toolbar and the pet bar. Those two keep their
// distance to the nearer edge from one size to another, and a layout from a start with an enlarged interface comes back whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// boot.mjs keeps a fixed export list, so its internal layout helpers are taken from the source as written.
const src = readFileSync(new URL('../public/native/boot.mjs', import.meta.url), 'utf8');
const piece = re => { const m = re.exec(src); assert.ok(m, String(re)); return m[0]; };
const fn = name => piece(new RegExp('^function ' + name + '\\([\\s\\S]*?^\\}$', 'm'));
const { carryLayouts, layoutParse, layoutCarry } = new Function([
  piece(/^const LAYOUT_REFERENCE = .*$/m), piece(/^const LAYOUT_RE = .*$/m), piece(/^const LAYOUT_NEAR = .*$/m), piece(/^const OPTIONS_WINDOW = .*$/m),
  piece(/^const LAYOUT_BARS = .*$/m), piece(/^const LAYOUT_EDGE = .*$/m), piece(/^const layoutPut = .*$/m), fn('layoutPlace'), fn('layoutBars'), fn('layoutMerge'), piece(/^const LAYOUT_HEAL = .*$/m), fn('layoutHeal'),
  piece(/^const sameBytes = .*$/m), 'const safeErrorText = e => String(e?.message ?? e);',
  fn('layoutReso'), fn('layoutParse'), fn('uiFactor'), fn('layoutUnits'), fn('layoutCarry'), fn('layoutNear'), fn('carryLayouts'),
  'return { carryLayouts, layoutParse, layoutCarry };'].join('\n'))();

const enlarged = { width: 3840, height: 2160, uiScale: 2 };   // the interface at 4K that earlier versions used
// a start of the game: the interface has one unit per picture point
const carry = (fs, width, height, units = [width, height]) => carryLayouts(fs, { width, height }, units);
// A layout file as CuiSettings writes it: FORM UIST > FORM 0006 > RESO, then one FORM OWNE per window.
function layout(width, height, windows, type = 'UIST', version = '0006') {
  const parts = [];
  const chunk = (tag, body) => { const b = Buffer.alloc(8 + body.length); b.write(tag, 0, 'latin1'); b.writeUInt32BE(body.length, 4); body.copy(b, 8); return b; };
  const form = (tag, body) => chunk('FORM', Buffer.concat([Buffer.from(tag, 'latin1'), body]));
  const ints = (...v) => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeInt32LE(x, 4 * i)); return b; };
  parts.push(chunk('RESO', ints(width, height)));
  for (const w of windows) {
    const inner = [chunk('NAME', Buffer.from(w.name + '\0', 'latin1'))];
    if (w.size) inner.push(chunk('SIZE', ints(...w.size)));
    if (w.at) inner.push(chunk('LOCA', ints(...w.at)));
    const int = (key, v) => chunk('DATA', Buffer.concat([Buffer.from(key + '\0', 'latin1'), ints(v)]));
    const text = Object.entries(w.strs ?? {}).map(([key, v]) => chunk('DATA', Buffer.concat([Buffer.from(key + '\0', 'latin1'), ints(v.length), Buffer.from(v, 'utf16le')])));
    const data = Object.entries(w.dats ?? {}).map(([key, v]) => chunk('DATA', Buffer.concat([Buffer.from(key + '\0', 'latin1'), ints(v.length), Buffer.from(v, 'latin1')])));
    if (w.strs || w.dats) inner.push(form('STRS', Buffer.concat(text)), form('DATS', Buffer.concat(data)));
    inner.push(form('INTS', Buffer.concat([int('opened', 1), ...Object.entries(w.ints ?? {}).map(([key, v]) => int(key, v))])));
    parts.push(form('OWNE', Buffer.concat(inner)));
  }
  return new Uint8Array(form(type, form(version, Buffer.concat(parts))));
}
function read(bytes) {
  const p = layoutParse(bytes), le = o => p.le(o);
  return { reso: [p.reso.width, p.reso.height], windows: p.windows.map(w => ({ size: w.size === null ? null : [le(w.size), le(w.size + 4)], at: w.loca === null ? null : [le(w.loca), le(w.loca + 4)] })) };
}
function memFs(files) {
  const map = new Map(Object.entries(files));
  const dirs = new Set();
  for (const p of map.keys()) for (let d = p.slice(0, p.lastIndexOf('/')); d; d = d.slice(0, d.lastIndexOf('/'))) dirs.add(d);
  const writes = [];
  return {
    writes, map,
    readdir(d) { if (!dirs.has(d)) throw Error('ENOENT'); const out = new Set(); for (const p of [...map.keys(), ...dirs]) if (p.startsWith(d + '/') && !p.slice(d.length + 1).includes('/')) out.add(p.slice(d.length + 1)); return ['.', '..', ...out]; },
    lstat(p) { if (dirs.has(p)) return { mode: 1, size: 0 }; if (!map.has(p)) throw Error('ENOENT'); return { mode: 2, size: map.get(p).length }; },
    stat(p) { return this.lstat(p); },
    isDir: m => m === 1, isFile: m => m === 2,
    readFile(p) { if (!map.has(p)) throw Error('ENOENT'); return map.get(p).slice(); },
    writeFile(p, data) { writes.push(p); map.set(p, new Uint8Array(data)); },
  };
}
const FILE = '/swg/profiles/acct/cluster/123.uis';
// a left window, a centred one, a right one and one at the bottom right; interface units at 1920x1080
const windows = [{ name: 'chat', size: [500, 300], at: [10, 700] }, { name: 'options', size: [651, 622], at: [634, 22] },
  { name: 'radar', size: [250, 250], at: [1660, 10] }, { name: 'toolbar', size: [400, 80], at: [1510, 990] }, { name: 'pos-only', at: [5, 5] }];
// The toolbar and the pet bar save their place as plain numbers, which the engine applies at any picture size.
const BAR_KEYS = ['toolbarLocationX', 'toolbarLocationY', 'petBarLocationX', 'petBarLocationY'];
const bars = (...at) => [{ name: 'SwgCuiToolbar', ints: { numPanes: 6, ...Object.fromEntries(BAR_KEYS.map((k, i) => [k, at[i]])), defaultActionSlot: 3 } }];
const places = bytes => BAR_KEYS.map(k => { const b = Buffer.from(bytes); return b.readInt32LE(b.indexOf(k + '\0', 0, 'latin1') + k.length + 1); });
const edge = [1350, 994, 1338, 967];                                                // where the game puts them at 1920x1080

test('bars: 1920x1080, then other sizes: both keep their distance to the right and the lower edge, and back', () => {
  for (const [w, h] of [[2560, 1440], [1280, 900], [1024, 768]]) {
    const saved = layout(1920, 1080, [...bars(...edge), ...windows]), fs = memFs({ [FILE]: saved });
    carry(fs, w, h);
    assert.deepEqual(places(fs.map.get(FILE)), edge.map((v, i) => v + (i % 2 ? h - 1080 : w - 1920)), w + 'x' + h);
    const now = read(fs.map.get(FILE)), before = read(saved);
    assert.deepEqual([now.reso, now.windows], [before.reso, before.windows], 'the engine puts the other windows back itself');
    carry(fs, 1920, 1080);
    assert.deepEqual(fs.map.get(FILE), saved, 'the game never saved: nothing is lost');
  }
});

test('bars: the interface size follows the units of this start, not its picture points', () => {
  const fs = memFs({ [FILE]: layout(1920, 1080, bars(...edge)) });
  carry(fs, 2560, 1440, [2048, 1152]);                                              // uiScalingFactor=1.25 in the player's options.cfg
  assert.deepEqual(places(fs.map.get(FILE)), [1350 + 128, 994 + 72, 1338 + 128, 967 + 72]);
});

test('bars: a layout from a start with an enlarged interface, then a small picture: both are on the screen', () => {
  const saved = layout(2788, 1746, [...bars(1155, 994, 1143, 967), ...windows]), fs = memFs({ [FILE]: saved });
  for (let i = 0; i < 3; i++) {                                                     // three starts that never enter the world
    carry(fs, 1024, 768);
    assert.deepEqual(places(fs.map.get(FILE)), [454, 682, 442, 655]);               // the places of the original at 1024x768
  }
  const now = read(fs.map.get(FILE)), before = read(saved);
  assert.deepEqual([now.reso, now.windows.slice(1)], [before.reso, before.windows.slice(1)], 'the engine puts the other windows back itself');
  assert.deepEqual(fs.map.get(FILE + '.pre-fit.bak'), saved);
});

test('bars: each size has its own places: what is moved at one stays there', () => {
  const save = (fs, w, h, at) => fs.map.set(FILE, layout(w, h, [...bars(...at), ...windows])), low = [20, 950, 1338, 967], other = [700, 300, 200, 100];
  const fs = memFs({ [FILE]: layout(1920, 1080, bars(...low)) });
  carry(fs, 1280, 900); save(fs, 1280, 900, other);
  for (let i = 0; i < 3; i++) {
    carry(fs, 1920, 1080); assert.deepEqual(places(fs.map.get(FILE)), low); save(fs, 1920, 1080, low);
    carry(fs, 1280, 900); assert.deepEqual(places(fs.map.get(FILE)), other); save(fs, 1280, 900, other);
  }
});

test('bars: the same picture again: a good place stays and nothing is written; a bar outside comes back', () => {
  for (const at of [edge, [0, 0, 700, 1025], [1354, 997, 1338, 967]]) {
    const fs = memFs({ [FILE]: layout(1920, 1080, bars(...at)) });
    assert.deepEqual(carry(fs, 1920, 1080), []); assert.deepEqual(fs.writes, []);
  }
  const broken = memFs({ [FILE]: layout(1280, 900, bars(...edge)) });
  carry(broken, 1280, 900);
  assert.deepEqual(places(broken.map.get(FILE)), [711, 816, 922, 845]);
  const empty = memFs({}); assert.deepEqual(carry(empty, 1920, 1080), []); assert.deepEqual(empty.writes, []);
});

test('layouts: a damaged file is left exactly as it is; a copy that cannot be confirmed leaves the live file untouched', () => {
  const bad = layout(2560, 1440, windows); bad[bad.length - 30] = 0xff; bad[46] = 0xff;   // an OWNE length past the end
  const fs = memFs({ [FILE]: bad, '/swg/profiles/acct/cluster/notes.txt': new Uint8Array(50) });
  carry(fs, 1920, 1080);
  assert.deepEqual(fs.map.get(FILE), bad); assert.deepEqual(fs.writes, []);
  const short = memFs({ [FILE]: bad.slice(0, 20) });
  carry(short, 1920, 1080); assert.deepEqual(short.writes, []);
  const original = layout(2560, 1440, bars(...edge)), half = memFs({ [FILE]: original }), write = half.writeFile, warn = console.warn;
  half.writeFile = (p, d) => write.call(half, p, p.endsWith('.fit') ? d.slice(0, 10) : d);
  console.warn = () => {}; try { carry(half, 1280, 900); } finally { console.warn = warn; }
  assert.deepEqual(half.map.get(FILE), original);
});

// Places and sizes as the game itself makes them at 1024x768 (ui_pda_exp_mon_skinned.inc, ui_ground_hud_buttonbar_skinned.inc).
const exp = (w, h) => ({ name: 'SwgCuiExpMonitor', size: [w - 10, 13], at: [6, h - 18] });
const buttons = (w, h) => ({ name: 'SwgCuiButtonBar', size: [260, 892], at: [w - 156, h - 698] });
const whole = (w, h) => ({ name: 'SwgCuiNotifications', size: [w, h], at: [0, 0] });
const game = (w, h) => [exp(w, h), buttons(w, h), whole(w, h)];

// Everything a player fills in: slots with commands and macros, chat tabs and history, options of windows. Read strictly, as
// the engine does (NAME, SIZE, LOCA, STRS, DATS, INTS; every length exact).
function strict(bytes) {
  const b = Buffer.from(bytes), tag = o => b.toString('latin1', o, o + 4), out = {};
  assert.equal(b.readUInt32BE(4) + 8, b.length); assert.equal(b.readUInt32BE(16) + 20, b.length);
  for (let at = 40; at < b.length;) {
    const end = at + 8 + b.readUInt32BE(at + 4), w = { content: {} }, order = [];
    assert.equal(tag(at) + tag(at + 8), 'FORMOWNE');
    let c = at + 12;
    for (; c < end; c += 8 + b.readUInt32BE(c + 4)) {
      const n = b.readUInt32BE(c + 4), kind = tag(c) === 'FORM' ? tag(c + 8) : tag(c);
      order.push(kind);
      if (kind === 'NAME') w.name = b.toString('latin1', c + 8, c + 7 + n);
      else if (kind === 'SIZE' || kind === 'LOCA') { assert.equal(n, 8); w[kind] = [b.readInt32LE(c + 8), b.readInt32LE(c + 12)]; }
      else for (let d = c + 12; d < c + 8 + n; d += 8 + b.readUInt32BE(d + 4)) {
        const z = b.indexOf(0, d + 8), key = b.toString('latin1', d + 8, z);
        if (BAR_KEYS.includes(key)) (w.bars ??= {})[key] = b.readInt32LE(z + 1);
        else w.content[kind + ' ' + key] = b.toString('hex', z + 1, d + 8 + b.readUInt32BE(d + 4));
      }
    }
    assert.equal(c, end);
    assert.deepEqual(order, ['NAME', 'SIZE', 'LOCA', 'STRS', 'DATS', 'INTS'].filter(x => order.includes(x)));
    assert.ok(!(w.name in out)); out[w.name] = w; at = end;
  }
  return out;
}
const contentOf = bytes => Object.fromEntries(Object.entries(strict(bytes)).map(([k, w]) => [k, w.content]));
const placesOf = bytes => Object.fromEntries(Object.entries(strict(bytes)).map(([k, w]) => [k, { SIZE: w.SIZE, LOCA: w.LOCA, bars: w.bars }]));
// The game saves: `n` stands for what the player did in this session.
function played(width, height, n, at) {
  const slots = Object.fromEntries(Array.from({ length: 5 + (n % 7) }, (_, i) => ['itemCmd_0_' + i, i % 2 ? '/macro mine' + n + 'x'.repeat(n % 5) : '/attack' + n]));
  return layout(width, height, [
    { name: 'SwgCuiToolbar', dats: slots, ints: { numPanes: 6, defaultActionSlot: n % 12, toolbarLocationX: at + 1, toolbarLocationY: 600 + at, petBarLocationX: at + 2, petBarLocationY: 500 + at } },
    { name: 'SwgCuiChatWindow', size: [400 + at, 200], at: [10 + at, 300], strs: { tabName_0: 'All ' + n, ['tabName_' + (n % 4 + 1)]: 'Guild \u00e9 ' + n }, dats: { subWindow_0: 'chat' + n }, ints: { tabCount: n % 4 + 2, userMovable: n % 2 } },
    { name: 'SwgCuiInventory', size: [500, 300 + at], at: [40, 50 + at], ints: { sort: n } },
    ...(n % 3 ? [{ name: 'opened once ' + n, size: [100, 100], at: [at, at], ints: { x: n } }] : []),
    ...(n % 2 ? [] : [{ name: 'SwgCuiQuestHelper', strs: { last: 'q' + n }, ints: { open: 1 } }])]);
}
const LOG = FILE.replace('.uis', '.cht');
const history = (width, height, n) => layout(width, height, [{ name: 'SwgCuiChatWindow', strs: Object.fromEntries(Array.from({ length: n + 1 }, (_, i) => ['line_' + i, 'said ' + i])), ints: { count: n + 1 } }], 'UIST', '0003');
const SIZES = [[3840, 2160], [2560, 1440], [1280, 900], [1024, 768], [1920, 1080]];

test('content: slots, macros, chat and options are always the newest, places of the bars are those of the size', () => {
  let seed = 7; const pick = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let round = 0; round < 12; round++) {
    const others = { '/swg/profiles/acct/cluster/123.opt': new Uint8Array([1, 2, 3]), '/swg/profiles/acct/macros.txt': new Uint8Array([4]), '/swg/profiles/acct/keys.iff': new Uint8Array(60).fill(5) };
    const fs = memFs({ [FILE]: played(3840, 2160, 1, 10), [LOG]: history(3840, 2160, 1), ...others });
    let newest = fs.map.get(FILE), newestLog = fs.map.get(LOG);
    for (let step = 2; step < 40; step++) {
      const [w, h] = SIZES[pick(SIZES.length)];
      carry(fs, w, h);
      const now = fs.map.get(FILE);
      assert.deepEqual(contentOf(now), contentOf(newest), 'step ' + step); assert.deepEqual(contentOf(fs.map.get(LOG)), contentOf(newestLog));
      const geometry = b => Object.entries(placesOf(b)).map(([name, p]) => [name, p.SIZE, p.LOCA]);
      assert.deepEqual(geometry(now), geometry(newest), 'the windows are left to the engine');
      for (const [i, v] of places(now).entries()) assert.ok(v >= 0 && v < (i % 2 ? h : w), 'step ' + step);
      if (Buffer.compare(now, newest)) assert.deepEqual(fs.map.get(FILE + '.before-start.bak'), newest, 'the newest file is kept');
      if (pick(3) === 0) continue;                                                  // a start that ends before the world
      newest = played(w, h, step, pick(150)); newestLog = history(w, h, step);
      fs.map.set(FILE, newest); fs.map.set(LOG, newestLog);
    }
    for (const [p, b] of Object.entries(others)) assert.deepEqual(fs.map.get(p), b);
  }
});

test('content: a toolbar moved by hand and nothing else is not taken for a game that never saved', () => {
  const at = x => layout(1920, 1080, bars(x, 994, 1143, 967)), fs = memFs({ [FILE]: at(1155) });
  carry(fs, 1024, 768); carry(fs, 1920, 1080);
  fs.map.set(FILE, at(300));
  carry(fs, 1920, 1080);
  assert.deepEqual(fs.map.get(FILE), at(300));
});

test('content: planted faults: a damaged copy, a damaged file, a full disk', () => {
  const newest = played(1280, 900, 2, 20), copy = FILE + '.3840x2160.fit';
  const start = () => { const fs = memFs({ [FILE]: played(3840, 2160, 1, 10) }); carry(fs, 1280, 900); fs.map.set(FILE, newest); return fs; };
  for (const damage of [b => b.slice(0, 200), b => new Uint8Array(b.length), () => new Uint8Array(0), b => { const x = b.slice(); x[46] = 0x7f; return x; }]) {
    const fs = start(); fs.map.set(copy, damage(fs.map.get(copy)));
    carry(fs, 3840, 2160);
    assert.deepEqual(contentOf(fs.map.get(FILE)), contentOf(newest));
    const broken = start(), bad = damage(newest); broken.map.set(FILE, bad); broken.writes.length = 0;
    carry(broken, 3840, 2160);
    assert.deepEqual(broken.map.get(FILE), bad); assert.deepEqual(broken.writes, []);
  }
  for (let fail = 1; fail < 9; fail++) {                                            // the n-th write is cut in half
    const fs = start(), write = fs.writeFile; let n = 0;
    fs.writeFile = (p, data) => write(p, ++n === fail ? data.slice(0, data.length >> 1) : data);
    const warn = console.warn; console.warn = () => {}; try { carry(fs, 3840, 2160); } finally { console.warn = warn; }
    assert.deepEqual(contentOf(fs.map.get(FILE)), contentOf(newest), 'write ' + fail);
    carry(fs, 3840, 2160);
    assert.deepEqual(contentOf(fs.map.get(FILE)), contentOf(newest), 'the next start after write ' + fail);
  }
});

test('content: a copy from an earlier version is kept once before it is replaced', () => {
  const old = played(1280, 900, 9, 20), fs = memFs({ [FILE]: played(1280, 900, 3, 20), [FILE + '.1280x900.fit']: old });
  carry(fs, 1920, 1080); carry(fs, 1920, 1080);
  assert.deepEqual(fs.map.get(FILE + '.1280x900.fit.bak'), old);
});

// Profiles that versions up to 27 left with a short experience bar and the round button pushed inside.
const at = (fs, ...names) => { const w = strict(fs.map.get(FILE)); return names.map(n => [w[n].SIZE, w[n].LOCA]); };
const BOTH = ['SwgCuiExpMonitor', 'SwgCuiButtonBar'], good = (w, h) => [exp(w, h), buttons(w, h)].map(x => [x.size, x.at]);
test('mending: a short experience bar and a pushed button bar of an earlier version are put right, and only those', () => {
  const before = layout(1024, 768, game(1024, 768)), old = layoutCarry(before, { width: 2788, height: 1746 }, enlarged, true);
  const files = () => ({ [FILE]: old, [FILE + '.1024x768.fit']: before, [FILE + '.pre-fit.bak']: before });
  const fs = memFs(files());
  assert.deepEqual(at(fs, ...BOTH), [[[1014, 13], [356, 1062]], [[260, 892], [1465, 188]]], 'as seen in the game');
  carry(fs, 1920, 1080);
  assert.deepEqual(at(fs, ...BOTH), good(1725, 1080)); assert.deepEqual(contentOf(fs.map.get(FILE)), contentOf(old));
  assert.deepEqual(fs.map.get(FILE + '.before-start.bak'), old);
  const alone = memFs({ [FILE]: old }), mine = at(alone, ...BOTH); carry(alone, 1920, 1080);
  assert.deepEqual(at(alone, ...BOTH), mine, 'without a copy that proves it nothing changes');
  const moved = old.slice(), w = layoutParse(moved).windows.find(x => x.name.startsWith(BOTH[0])); moved[w.loca] ^= 1;
  const own = memFs({ ...files(), [FILE]: moved }), kept = at(own, BOTH[0]); carry(own, 1920, 1080);
  assert.deepEqual(at(own, BOTH[0]), kept, 'what the player moved stays');
});
