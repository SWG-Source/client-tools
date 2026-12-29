import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ExamineAttributeModel,
  RADIAL_MENU_FLAGS,
  RADIAL_MENU_TYPES,
  RADIAL_MENU_TYPE_NAMES,
  RadialMenuTree,
  SlotArrangementValidator,
  WAYPOINT_COLORS,
  WaypointManagerModel,
  escapeHtml,
  parseNumericStat,
} from '../lib/parity/radial-examine-models.js';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));

function parseMenuInfoTypes() {
  const path = join(
    repoRoot,
    'native/source/engine/client/library/clientUserInterface/src/shared/core/CuiMenuInfoTypes.h',
  );
  const src = readFileSync(path, 'utf8');
  const match = /enum\s+Type\s*\{([^}]*)\}/.exec(src);
  assert.ok(match, 'enum Type not found in CuiMenuInfoTypes.h');
  const map = {};
  let val = 0;
  for (const line of match[1].split(/\r?\n/)) {
    const code = line.replace(/\/\/.*/, '').trim().replace(/,$/, '').trim();
    if (!code) continue;
    if (code.includes('=')) {
      const [name, expr] = code.split('=', 2).map((s) => s.trim());
      const resolved = expr.replace(/[A-Z_][A-Z0-9_]*/g, (tok) => String(map[tok]));
      const parts = resolved.split('+').map((p) => Number.parseInt(p.trim(), 0));
      val = parts.reduce((a, b) => a + b, 0);
      map[name] = val;
    } else {
      map[code] = val;
    }
    val += 1;
  }
  return map;
}

test('RADIAL_MENU_TYPES and RADIAL_MENU_TYPE_NAMES match native CuiMenuInfoTypes.h', () => {
  const native = parseMenuInfoTypes();
  assert.deepEqual(RADIAL_MENU_TYPES, native);
  assert.equal(Object.keys(RADIAL_MENU_TYPES).length, 115);
  assert.equal(RADIAL_MENU_TYPES.EXAMINE, 7);
  assert.equal(RADIAL_MENU_TYPES.ITEM_USE, 21);
  assert.equal(RADIAL_MENU_TYPES.CONVERSE_START, 26);
  assert.equal(RADIAL_MENU_TYPES.CLIENT_MENU_LAST, 110);
  assert.equal(RADIAL_MENU_TYPES.SERVER_MENU1, 111);
  assert.equal(RADIAL_MENU_TYPES.SERVER_PET_MOUNT, 288);
  assert.equal(RADIAL_MENU_TYPES.SERVER_VEHICLE_ENTER_EXIT, 293);
  for (const [name, code] of Object.entries(RADIAL_MENU_TYPES)) {
    if (name === 'CLIENT_MENU_LAST') continue;
    assert.equal(RADIAL_MENU_TYPE_NAMES[code], name);
  }
  assert.equal(Object.isFrozen(RADIAL_MENU_TYPES), true);
  assert.equal(Object.isFrozen(RADIAL_MENU_TYPE_NAMES), true);
});

test('RadialMenuTree validates cycles, orphans, duplicates, depth, flags, and label safety', () => {
  // Valid creature menu with parent/child and server label trickery
  const tree = RadialMenuTree.build(
    [
      { id: 1, parent: 0, menuItemType: RADIAL_MENU_TYPES.EXAMINE, flags: RADIAL_MENU_FLAGS.F_enabled, label: '<b>Examine</b>' },
      { id: 2, parent: 0, menuItemType: RADIAL_MENU_TYPES.CONVERSE_START, flags: RADIAL_MENU_FLAGS.F_enabled, label: 'Talk' },
      // Server label says "Examine" on UNKNOWN type — MUST NOT become examine action
      { id: 3, parent: 0, menuItemType: RADIAL_MENU_TYPES.UNKNOWN, flags: RADIAL_MENU_FLAGS.F_enabled | RADIAL_MENU_FLAGS.F_serverNotify, label: 'Examine' },
      // Disabled parent blocks child action
      { id: 4, parent: 0, menuItemType: RADIAL_MENU_TYPES.ITEM_ROTATE, flags: 0, label: 'Rotate' },
      { id: 5, parent: 4, menuItemType: RADIAL_MENU_TYPES.EXAMINE, flags: RADIAL_MENU_FLAGS.F_enabled, label: 'Child' },
    ],
    { targetCategory: 'Creature', range: 3 },
  );
  assert.equal(tree.size, 5);
  assert.deepEqual(tree.rejectedReasons, []);
  assert.equal(tree.findById(1).action, 'examine');
  assert.equal(tree.findById(1).labelSafe, '&lt;b&gt;Examine&lt;/b&gt;');
  assert.equal(tree.findById(2).action, 'converse');
  assert.equal(tree.findById(3).action, null);
  assert.equal(tree.findById(5).blocked, true);
  assert.equal(tree.findById(5).action, null);
  assert.equal(tree.findActionable('converse').length, 1);
  assert.equal(tree.flatten().length, 5);
  assert.equal(tree.roots().length, 4);
  assert.equal(tree.childrenOf(4).length, 1);

  // Range check blocks converse beyond 6 m
  const farTree = RadialMenuTree.build(
    [{ id: 1, parent: 0, menuItemType: RADIAL_MENU_TYPES.CONVERSE_START, flags: RADIAL_MENU_FLAGS.F_enabled, label: 'Talk' }],
    { targetCategory: 'Creature', range: 9 },
  );
  assert.equal(farTree.findById(1).action, null);
  assert.equal(farTree.findById(1).reason, 'Move within 6 m');

  // Owned item menu allows notify items as 'select'
  const owned = RadialMenuTree.build(
    [
      { id: 1, parent: 0, menuItemType: RADIAL_MENU_TYPES.EXAMINE, flags: RADIAL_MENU_FLAGS.F_enabled, label: 'Examine' },
      { id: 2, parent: 0, menuItemType: RADIAL_MENU_TYPES.ITEM_USE, flags: RADIAL_MENU_FLAGS.F_enabled | RADIAL_MENU_FLAGS.F_serverNotify, label: 'Use' },
    ],
    { owned: true },
  );
  assert.equal(owned.findById(1).action, 'examine');
  assert.equal(owned.findById(2).action, 'select');

  // Duplicate ID guard
  const dup = RadialMenuTree.build([
    { id: 1, parent: 0, menuItemType: 7, flags: 1, label: 'A' },
    { id: 1, parent: 0, menuItemType: 7, flags: 1, label: 'B' },
  ]);
  assert.equal(dup.size, 0);
  assert.ok(dup.rejectedReasons.includes('duplicateId'));

  // Cycle & orphan guards
  const bad = RadialMenuTree.build([
    { id: 1, parent: 2, menuItemType: 7, flags: 1, label: 'A' },
    { id: 2, parent: 1, menuItemType: 7, flags: 1, label: 'B' },
    { id: 3, parent: 99, menuItemType: 7, flags: 1, label: 'Orphan' },
    { id: 4, parent: 0, menuItemType: 7, flags: 1, label: 'Root' },
  ]);
  assert.equal(bad.size, 1);
  assert.ok(bad.rejectedReasons.includes('cycle'));
  assert.ok(bad.rejectedReasons.includes('orphan'));

  // Max depth guard
  const deep = RadialMenuTree.build(
    [
      { id: 1, parent: 0, menuItemType: 7, flags: 1, label: '0' },
      { id: 2, parent: 1, menuItemType: 7, flags: 1, label: '1' },
      { id: 3, parent: 2, menuItemType: 7, flags: 1, label: '2' },
    ],
    { maxDepth: 1 },
  );
  assert.ok(deep.rejectedReasons.includes('maxDepthExceeded'));
  assert.equal(deep.findById(3).blocked, true);
});

test('ExamineAttributeModel caches revisions, rejects stale, groups, escapes HTML, and diffs', () => {
  assert.deepEqual(parseNumericStat('42'), { kind: 'number', value: 42 });
  assert.deepEqual(parseNumericStat('12.5%'), { kind: 'percent', value: 12.5 });
  assert.deepEqual(parseNumericStat('80/100'), { kind: 'ratio', current: 80, max: 100, ratio: 0.8 });
  assert.equal(parseNumericStat('Blaster Rifle'), null);
  assert.equal(escapeHtml('<img src="x" onerror=\'y\'>&'), '&lt;img src=&quot;x&quot; onerror=&#39;y&#39;&gt;&amp;');

  const model = new ExamineAttributeModel({ maxObjects: 2 });
  const r1 = model.update({
    objectId: '100',
    lifetime: 'L1',
    revision: 2,
    rows: [
      ['condition', '90/100'],
      ['cat_armor.kinetic', '45%'],
      ['notes', '<script>x</script>\x07'],
    ],
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.rowCount, 3);

  // Stale revision rejected
  assert.deepEqual(
    model.update({ objectId: '100', lifetime: 'L1', revision: 1, rows: [['condition', '1/100']] }),
    { ok: false, reason: 'staleRevision' },
  );

  // Diff on newer revision
  const r2 = model.update({
    objectId: '100',
    lifetime: 'L1',
    revision: 3,
    rows: [
      ['condition', '80/100'],
      ['cat_armor.kinetic', '45%'],
      ['weight', '12'],
    ],
  });
  assert.equal(r2.diff.added.map((r) => r.key).join(','), 'weight');
  assert.equal(r2.diff.removed.map((r) => r.key).join(','), 'notes');
  assert.deepEqual(r2.diff.changed, [{ key: 'condition', before: '90/100', after: '80/100' }]);
  assert.equal(r2.diff.unchanged.length, 1);

  const cached = model.get('100', 'L1');
  assert.ok(cached.groups.cat_armor);
  assert.equal(cached.groups.general.find((r) => r.key === 'condition').numeric.ratio, 0.8);
  assert.equal(model.get('100', 'OLD_LIFE'), null);

  // LRU bound
  model.update({ objectId: '200', lifetime: 'L2', revision: 1, rows: [['a', '1']] });
  model.update({ objectId: '300', lifetime: 'L3', revision: 1, rows: [['b', '2']] });
  assert.equal(model.size, 2);
  assert.equal(model.get('100'), null);

  // Evict stale lifetimes
  assert.equal(model.evictStale(new Map([['200', 'L2'], ['300', 'NEW_LIFE']])), 1);
  assert.equal(model.size, 1);
});

test('SlotArrangementValidator checks single-slot and multi-slot exclusions and eviction lists', () => {
  const v = new SlotArrangementValidator();

  assert.equal(v.assign({ itemId: '10', arrangement: ['chest1'] }).ok, true);
  assert.equal(v.assign({ itemId: '20', arrangement: ['pants1'] }).ok, true);

  // Multi-slot robe conflicts with BOTH jacket (chest1) and pants (pants1)
  const check = v.checkAssign({ itemId: '30', arrangement: ['chest1', 'chest2', 'pants1'] });
  assert.equal(check.ok, false);
  assert.equal(check.reason, 'slotConflict');
  assert.deepEqual(check.evictionList.sort(), ['10', '20']);

  // Without evictConflicts it refuses
  assert.equal(v.assign({ itemId: '30', arrangement: ['chest1', 'pants1'] }).ok, false);
  assert.equal(v.getOccupant('chest1'), '10');

  // With evictConflicts it evicts both and occupies all 3 slots
  const assigned = v.assign({ itemId: '30', arrangement: ['chest1', 'chest2', 'pants1'], evictConflicts: true });
  assert.equal(assigned.ok, true);
  assert.deepEqual(assigned.evicted.sort(), ['10', '20']);
  assert.equal(v.getOccupant('chest1'), '30');
  assert.equal(v.getOccupant('pants1'), '30');
  assert.deepEqual(v.getItemSlots('10'), []);

  // chooseFirstValidArrangement picks the free alternative slot
  const chosen = v.chooseFirstValidArrangement('40', [['chest1'], ['ring_l'], ['ring_r']]);
  assert.deepEqual(chosen, { index: 1, slots: ['ring_l'] });

  // Invalid/duplicate slot guards
  assert.equal(v.checkAssign({ itemId: '50', arrangement: ['chest1', 'chest1'] }).reason, 'invalidArrangement');
  assert.equal(v.checkAssign({ itemId: '50', arrangement: ['bad slot!'] }).reason, 'invalidArrangement');
  assert.equal(v.unequip('30'), true);
  assert.equal(v.getOccupant('chest1'), null);
});

test('WaypointManagerModel manages active toggle, colors, bounds, distance, and bearing', () => {
  assert.ok(WAYPOINT_COLORS.includes('blue'));
  const wpm = new WaypointManagerModel({ maxWaypoints: 2, singleActiveMode: true });

  assert.equal(wpm.add({ id: '1', name: 'North Gate', planet: 'tatooine', x: 0, y: 0, z: 100, color: 'green', active: true }).ok, true);
  assert.equal(wpm.add({ id: '2', name: 'East Camp', planet: 'tatooine', x: 100, y: 30, z: 0, color: 'orange', active: true }).ok, true);
  // singleActiveMode deactivated waypoint 1
  assert.deepEqual(wpm.getActive().map((w) => w.id), ['2']);

  // Max cap & invalid color
  assert.equal(wpm.add({ id: '3', name: 'Overflow', planet: 'naboo', x: 0, z: 0 }).reason, 'maxWaypointsReached');
  assert.equal(wpm.setColor('1', 'neonpink').reason, 'invalidColor');
  assert.equal(wpm.setColor('1', 'purple').ok, true);
  assert.equal(wpm.rename('1', 'New Name').ok, true);

  // Exact cardinal bearings & 2D/3D distances
  const north = wpm.distanceAndBearing({ planet: 'tatooine', x: 0, y: 0, z: 0 }, '1');
  assert.equal(north.samePlanet, true);
  assert.equal(north.distance2d, 100);
  assert.equal(north.bearingDeg, 0);

  const east = wpm.distanceAndBearing({ planet: 'tatooine', x: 0, y: 0, z: 0 }, '2');
  assert.equal(east.distance2d, 100);
  assert.ok(Math.abs(east.distance3d - Math.hypot(100, 30)) < 1e-6);
  assert.equal(east.bearingDeg, 90);

  // Cross-planet guard
  const cross = wpm.distanceAndBearing({ planet: 'naboo', x: 0, y: 0, z: 0 }, '1');
  assert.equal(cross.samePlanet, false);
  assert.equal(cross.distance2d, null);
  assert.equal(cross.bearingDeg, null);

  assert.equal(wpm.remove('1'), true);
  assert.equal(wpm.list({ planet: 'tatooine' }).length, 1);
});

test('ExamineAttributeModel handles __proto__ and constructor attribute groups safely', () => {
  const model = new ExamineAttributeModel();
  const res = model.update({
    objectId: '42',
    rows: [
      ['__proto__.x', '1'],
      ['constructor.y', '2'],
      ['toString.z', '3'],
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.rowCount, 3);
  const entry = model.get('42');
  assert.equal(entry.groups.__proto__.length, 1);
  assert.equal(entry.groups.constructor.length, 1);
  assert.equal(entry.groups.toString.length, 1);
  assert.equal(({}).x, undefined);
});
