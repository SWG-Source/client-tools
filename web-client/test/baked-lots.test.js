import test from 'node:test';
import assert from 'node:assert/strict';
import { Terrain, waterLots } from '../lib/terrain/index.js';

function mask() {
  const data=Buffer.alloc(16), bits=Buffer.alloc(32);
  data.writeFloatLE(128,0);
  data.writeFloatLE(8,4);
  data.writeInt32LE(2,8);
  data.writeInt32LE(16,12);
  bits[0]=1; bits[8*2+1]=1; bits[8*2]=128; bits[31]=128;
  return { kids:[{tag:'DATA',data},{tag:'WMAP',data:bits}] };
}
test('baked water uses its own origin, signed lots, least significant bit first and full rows',()=>{
  const baked=mask();
  const water=waterLots(baked);
  baked.kids[1].data.fill(0);
  for (const [x,z] of [[-8,-8],[-1,0],[0,0],[7,7]]) assert.equal(water(x,z),true);
  for (const [x,z] of [[-9,-8],[-8,-9],[-7,-8],[-8,-7],[0,-1],[1,0],[8,7],[7,8]])
    assert.equal(water(x,z),false);
});
test('older maps can lack baked data, malformed water is rejected',()=>{
  assert.equal(waterLots(undefined),undefined);
  const empty={kids:[{tag:'DATA',data:Buffer.alloc(16)},{tag:'WMAP',data:Buffer.alloc(0)}]};
  assert.equal(waterLots(empty),undefined);
  assert.equal(new Terrain({chunkWidth:8,tilesPerChunk:2},{unsupported:[]}).waterLot,undefined);
  empty.kids[0].data.writeFloatLE(256,0);
  assert.throws(()=>waterLots(empty),/dimensions/);
  assert.throws(()=>waterLots({kids:[]}),/Missing baked/);
  const malformed=mask();
  malformed.kids[1].data=malformed.kids[1].data.subarray(1);
  assert.throws(()=>waterLots(malformed),/dimensions/);
});
test('lot reads all playable poles, ignoring padding, and shares the existing cache',()=>{
  let count=0;
  const generator={unsupported:[],generate(){
    count++;
    const data=new Float32Array(64).fill(999);
    for(let j=2;j<=6;j++)data.fill(1,j*8+2,j*8+7);
    data[3*8+3]=11;
    data[6*8+6]=-1;
    return data;
  }};
  const terrain=new Terrain({mapWidth:64,chunkWidth:8,tilesPerChunk:2},generator,{wet:waterLots(mask())});
  assert.deepEqual(terrain.lotExtent(0,0),[-1,11]);
  assert.equal(terrain.height(2,2),11);
  assert.equal(terrain.waterLot(0,0),true);
  assert.equal(terrain.lotExtent(4,0),undefined);
  assert.equal(terrain.lotExtent(0,-5),undefined);
  assert.equal(count,1);
  assert.deepEqual(terrain.lotExtent(-4,3),[-1,11]);
  terrain.chunk(1,0)[2*8+3]=NaN;
  assert.equal(terrain.lotExtent(1,0),undefined);
});
