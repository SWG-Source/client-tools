import assert from 'node:assert/strict';
import test from 'node:test';
import { LOT, Lots, footprintLots, readFootprint, rotationOf } from '../lib/placement.js';

// Tiny invented asymmetric FOOT, with the first text row on the far side.
// The expected world coordinates below come from rotating the printed offsets.
function plan(lines, pivot = [0,0], rect) {
  const block = (tag, bytes) => {
    const b=Buffer.alloc(8);
    b.write(tag);
    b.writeUInt32BE(bytes.length,4);
    return Buffer.concat([b, bytes]);
  };
  const data = Buffer.alloc(24);
  [lines[0].length, lines.length, ...pivot].forEach((v,i) => data.writeInt32LE(v, i*4));
  data.writeFloatLE(1,16);
  data.writeFloatLE(8,20);
  const content = [Buffer.from('0000'), block('INFO', data)];
  if (rect) {
    const r = Buffer.alloc(16);
    rect.forEach((v,i) => r.writeInt32LE(v, i*4));
    content.push(block('DATA',r));
  }
  content.push(block('PRNT', Buffer.from(lines.join('\0')+'\0')));
  return readFootprint(block('FORM',Buffer.concat([Buffer.from('FOOT'),block('FORM',Buffer.concat(content))])));
}
const flat = {extent:()=>[6,6]};
const one = plan(['F']);
const sort = cells=>cells.sort(([x,z],[a,b])=>x-a || z-b);
test('Printed asymmetric hard and structure reservations stay on the correct world edge after each turn',()=>{
  const fp = plan(['F..','..H'],[1,0]);
  const cases = [
    [[-1,1,LOT.structure],[1,0,LOT.hard]],
    [[1,1,LOT.structure],[0,-1,LOT.hard]],
    [[1,-1,LOT.structure],[-1,0,LOT.hard]],
    [[-1,-1,LOT.structure],[0,1,LOT.hard]]
  ];
  for (const [turn, expected] of cases.entries()) {
    const angle = turn*Math.PI/4;
    assert.equal(rotationOf([0,Math.sin(angle),0,Math.cos(angle)]),turn);
    const cells = footprintLots(fp,3,-5,turn).filter(l=>l.type);
    assert.deepEqual(sort(cells.map(l=>[l.x-3,l.z+5,l.type])),sort(expected));
    const map = new Lots(8);
    map.add(fp,[28,0,-36],turn);
    for (const [dx,dz,t] of expected) {
      assert.equal(map.typeAt(3+dx,-5+dz),t);
      assert.equal(map.evaluate(one,28+dx*8,-36+dz*8,0,flat).reason,'occupied');
    }
    assert.equal(map.evaluate(one,28,-36,0,flat).ok,true);
  }
});

test('Signed lot boundaries use native chunk indexing and the submitted position lies inside the same lot',()=>{
  const map = new Lots(8);
  for(const [value, expected] of [[-16,-3],[-8,-2],[-7.999,-1],[-0.001,-1],[0,0],[7.999,0],[8,1],[16,2]]) {
    assert.equal(map.lot(value),expected);
    const r = map.evaluate(one, value, value, 0, flat);
    assert.deepEqual(r.lot,[expected,expected]);
    assert.deepEqual(r.at,[(expected+.51)*8,6,(expected+.49)*8]);
    assert.equal(map.lot(r.at[0]),expected);
    assert.equal(map.lot(r.at[2]),expected);
  }
});

test('No-build spheres include a center exactly on their radius, ignoring altitude. Map bounds are half-open',()=>{
  const map = new Lots(8,64);
  map.noBuild([1,1000,0],5);
  assert.equal(map.evaluate(one,4,4,0,flat).reason,'noBuild');
  assert.equal(map.typeAt(1,0),LOT.nothing);
  for (const [v,expected] of [[-5,LOT.illegal],[-4,LOT.nothing],[3,LOT.nothing],[4,LOT.illegal]]) {
    assert.equal(map.typeAt(v,2),expected);
    assert.equal(map.typeAt(2,v),expected);
  }
});

test('A valid lot needs a finite terrain extent for every chunk, including holes. Invalid extents cannot supply a green preview',()=>{
  const map = new Lots();
  const edge = plan(['F.']);
  for (const e of [undefined,[],[1],[1,NaN],[Infinity,1],[4,3]]) {
    const check = map.evaluate(edge,0,0,0,{ extent:x=>x===1 ? e : [0,1] });
    assert.equal(check.ok,false);
    assert.equal(check.reason,'noTerrain');
  }
  assert.equal(map.evaluate(edge,0,0,0).ok,false);
  assert.equal(map.evaluate(edge,0,0,0,{...flat,water:x=>x===1}).reason,'water');
  assert.equal(map.evaluate(plan(['.']),0,0,0,flat).ok,false);
});

test('Only nonempty reservations inside the inclusive DATA rectangle grow the elevation bounds',()=>{
  const map = new Lots();
  const edge = plan(['F?H.'],[0,0],[2,0,1,0]);
  assert.equal(edge.cells[1],LOT.hard);
  const ask = peak=>map.evaluate(edge,0,0,0,{extent:x=>[[0,70],[4,5],[6,peak],[-50,90]][x]});
  assert.deepEqual(ask(12).at,[4.08,12,3.92]);
  assert.equal(ask(12).ok,true);
  assert.equal(ask(12).rise,8);
  assert.equal(ask(12.001).reason,'slope');
});
