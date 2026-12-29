import test from 'node:test';
import assert from 'node:assert/strict';
import { readSnapshot, Statics } from '../lib/snapshot.js';

const chunk = (tag, data) => { const h = Buffer.alloc(8); h.write(tag, 0, 'latin1'); h.writeUInt32BE(data.length, 4); return Buffer.concat([h, data]); };
const form = (tag, ...kids) => chunk('FORM', Buffer.concat([Buffer.from(tag, 'latin1'), ...kids]));
function nodeData(id, container, name, [x, y, z]) {
  const b = Buffer.alloc(52); let o = 0;
  for (const v of [id, container, name, 0]) { b.writeInt32LE(v, o); o += 4; }
  for (const v of [1, 0, 0, 0, x, y, z, 6]) { b.writeFloatLE(v, o); o += 4; }
  b.writeUInt32LE(0, o);
  return b;
}
const node = (data, ...kids) => form('NODE', form('0000', chunk('DATA', data), ...kids));

test('world snapshot roots, contained children and range queries follow WorldSnapshotReaderWriter', () => {
  const names = Buffer.concat([Buffer.alloc(4), Buffer.from('object\\building\\a.iff\0object/static/b.iff\0', 'latin1')]);
  names.writeInt32LE(2, 0);
  const file = form('WSNP', form('0001',
    form('NODS', node(nodeData(10, 0, 0, [100, 5, 200]), node(nodeData(11, 10, 1, [1, 0, 1]))), node(nodeData(12, 0, 1, [900, 0, 900]))),
    chunk('OTNL', names)));
  const nodes = readSnapshot(file);
  assert.deepEqual(nodes.map(n => [n.id, n.parent, n.template]), [
    [10, 0, 'object/building/a.iff'], [11, 10, 'object/static/b.iff'], [12, 0, 'object/static/b.iff']]);
  assert.deepEqual(nodes[0].rotation, [0, 0, 0, 1]);
  const statics = new Statics(nodes);
  assert.equal(statics.count, 2);
  assert.deepEqual(statics.near(110, 210, 50).map(n => n.id), [10]);
  assert.deepEqual(statics.near(0, 0, 50), []);
  assert.throws(() => readSnapshot(form('XXXX')), /world snapshot/);
});

import { DataTable } from '../lib/datatable.js';
import { buildoutAreas, buildoutNodes } from '../lib/buildout.js';

function table(columns, types, rows) {
  const z = s => Buffer.from(s + '\0', 'latin1');
  const cols = Buffer.concat([Buffer.alloc(4), ...columns.map(z)]); cols.writeInt32LE(columns.length, 0);
  const type = Buffer.concat(types.map(z));
  const cells = [Buffer.alloc(4)]; cells[0].writeInt32LE(rows.length, 0);
  for (const row of rows) row.forEach((v, i) => {
    if (types[i][0] === 's') cells.push(z(v));
    else { const b = Buffer.alloc(4); types[i][0] === 'f' ? b.writeFloatLE(v) : b.writeInt32LE(v); cells.push(b); }
  });
  return form('DTII', form('0001', chunk('COLS', cols), chunk('TYPE', type), chunk('ROWS', Buffer.concat(cells))));
}

test('buildout areas and v1 rows follow SharedBuildoutAreaManager and WorldSnapshot::load', () => {
  const crc = new Map([[1, 'object/building/hall.iff'], [2, 'object/cell/shared_cell.iff'], [3, 'object/tangible/chair.iff'], [4, 'object/static/tree.iff']]);
  const cols = ['shared_template_crc','cell_index','px','py','pz','qw','qx','qy','qz','radius','portal_layout_crc'];
  const types = ['h','i','f','f','f','f','f','f','f','f','i'];
  const files = {
    'datatables/buildout/buildout_scenes.iff': table(['sceneName','adjust_map_coordinates'], ['s','b'], [['tatooine',0],['corellia',0]]),
    'datatables/buildout/areas_corellia.iff': table(['area','x1','z1','x2','z2','eventRequired'], ['s','f','f','f','f','s'],
      [['corellia_1_1', -8192, -8192, -7168, -7168, ''], ['corellia_1_2', -7168, -8192, -6144, -7168, 'halloween']]),
    'datatables/buildout/corellia/corellia_1_1.iff': table(cols, types, [
      [1,0, 10,5,20, 1,0,0,0, 30, 77], [2,1, 0,0,0, 1,0,0,0, 0, 0], [3,1, 1,0,1, 1,0,0,0, 1, 0], [4,0, 50,2,60, 1,0,0,0, 4, 0]]),
  };
  const read = p => files[p];
  const areas = buildoutAreas(read, 'corellia');
  assert.deepEqual(areas.map(a => [a.areaIndex, a.areaName, a.sharedBaseId, a.requiredEvent]),
    [[100, 'corellia_1_1', -3030000n, ''], [101, 'corellia_1_2', -3060000n, 'halloween']]);
  const nodes = buildoutNodes(read, 'corellia', areas[0], c => crc.get(c));
  assert.deepEqual(nodes.map(n => [n.id, n.parent, n.template, n.position]), [
    [-3030000n, 0, 'object/building/hall.iff', [-8182, 5, -8172]],
    [-3029999n, -3030000n, 'object/cell/shared_cell.iff', [0, 0, 0]],
    [-3028000n, -3029999n, 'object/tangible/chair.iff', [1, 0, 1]],
    [-3027999n, 0, 'object/static/tree.iff', [-8142, 2, -8132]]]);
  assert.equal(new DataTable(files['datatables/buildout/buildout_scenes.iff']).value('sceneName', 1), 'corellia');
  assert.throws(() => buildoutNodes(read, 'corellia', areas[0], () => undefined), /unknown template/);
});
