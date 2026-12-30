import assert from 'node:assert/strict';
import test from 'node:test';
import { LOT, Lots, rotationOf } from '../lib/placement.js';

test('Quarter-turn quaternions map to their rotation indices',()=>{
  for (let turn=0;turn<4;turn++) {
    const angle = turn*Math.PI/4;
    assert.equal(rotationOf([0,Math.sin(angle),0,Math.cos(angle)]),turn);
  }
});

test('Signed lot boundaries use native chunk indexing',()=>{
  const map = new Lots(8);
  for(const [value, expected] of [[-16,-3],[-8,-2],[-7.999,-1],[-0.001,-1],[0,0],[7.999,0],[8,1],[16,2]]) {
    assert.equal(map.lot(value),expected);
  }
});

test('Map bounds are half-open',()=>{
  const map = new Lots(8,64);
  for (const [v,expected] of [[-5,LOT.illegal],[-4,LOT.nothing],[3,LOT.nothing],[4,LOT.illegal]]) {
    assert.equal(map.typeAt(v,2),expected);
    assert.equal(map.typeAt(2,v),expected);
  }
});
