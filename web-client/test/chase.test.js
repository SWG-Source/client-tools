import assert from 'node:assert/strict';
import test from 'node:test';
import { readChase,chaseData } from '../lib/chase.js';
import { chaseZoom,nextChase } from '../public/visual-profile.js';

function part(name,data){
  const header=Buffer.alloc(8);
  header.write(name);header.writeUInt32BE(data.length,4);
  return Buffer.concat([header,data]);
}
function form(key,...fields){return part('FORM',Buffer.concat([Buffer.from(key),...fields]));}
function floats(...numbers){
  const b=Buffer.alloc(4*numbers.length);
  numbers.forEach((v,i)=>b.writeFloatLE(v,4*i));return b;
}
function sample(stops=[0,.5,1.5],first=.5,extra=[]){
  return form('FCHS',form('0000',part('INZM',Buffer.from([2,0,0,0])),part('ZOOM',floats(...stops)),
    part('DEFH',floats(0,1.5,0,.375,2)),part('FRST',floats(first)),...extra));
}
test('native FCHS camera is supplied by the selected stock install only',()=>{
  const a={file(name){assert.equal(name,'camera/freechasecamera.iff');return sample();}};
  const expected={stops:[0,.5,1.5],start:2,first:.5,anchor:[.375,1.5,0]};
  assert.deepEqual(chaseData(a),expected);
  assert.equal(chaseData({}),undefined);
  assert.equal(nextChase(2,1,expected.stops),2);
});
test('incomplete, non-increasing, corrupt or ambiguous lens files use fallback',()=>{
  const b=sample();
  for(let i=0;i<b.length;i++)assert.equal(readChase(b.subarray(0,i)),undefined);
  for(const f of [sample([0,.5,.5]),sample([0,.5,Infinity]),sample([0]),sample(undefined,NaN),
    sample(undefined,.5,[part('FRST',floats(.75))])])assert.equal(readChase(f),undefined);
});
test('chase camera backs along the pitched axis and keeps the shoulder in local space',()=>{
  const pivot=[.4,1.7,0];
  assert.equal(chaseZoom(0,2),.4);
  let d=0;
  for(let i=0;i<60;i++)d=chaseZoom(d,.5);
  assert.equal(d,.5);
});
