import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTerrain} from '../lib/terrain/index.js';
import {loadExclusions} from '../lib/terrain/exclusion.js';

const join=(...parts)=>Buffer.concat(parts.map(p=>typeof p==='string'?Buffer.from(p):p));
function chunk(name,...data) {
  const b=join(...data), size=Buffer.alloc(4);
  size.writeUInt32BE(b.length);
  return join(name,size,b);
}
const form=(name,...items)=>chunk('FORM',name,...items);
const numbers=(type,vs)=>Buffer.concat(vs.map(v=>{
  const b=Buffer.alloc(4);b[type](v);return b;
}));
const i=(...v)=>numbers('writeInt32LE',v);
const f=(...v)=>numbers('writeFloatLE',v);
const head=(on=1)=>form('IHDR',form('0001',chunk('DATA',i(on),'test\0')));
const layer=(...kids)=>form('LAYR',form('0003',head(),chunk('ADTA',i(0,0,0),'\0'),...kids));
const circle=(x,z,r,fd=0)=>form('BCIR',form('0002',head(),chunk('DATA',f(x,z,r),i(0),f(fd))));
const hole=(on=1,version='0000')=>form('AEXC',form(version,head(on),chunk('DATA')));
const pass=(yes,limit)=>form('APAS',form('0000',head(),chunk('DATA',Buffer.of(yes),f(limit))));
const height=(y)=>form('AHCN',form('0000',head(),chunk('DATA',i(0),f(y))));
const above=y=>form('FHGT',form('0002',head(),chunk('DATA',f(y,100),i(0),f(0))));
async function load(...items) {
  const bytes=form('PTAT',form('0015',chunk('DATA','test\0',f(16384,8),i(2,0),f(0)),
    form('TGEN',form('0000',form('LYRS',...items)))));
  const path='terrain/test.trn',read=p=>p===path?bytes:undefined;
  const t=await loadTerrain(read,path);
  const before=t.chunk(0,0).slice();
  const e=await loadExclusions(read,path,t);
  e.mask(0,0);
  assert.deepEqual(t.generator.generate(-4,-4,8,2,2,6),before);
  return e;
}

test('tile SW poles, padding and X-fast serialization match leaf chunk indexing',async()=>{
  const e=await load(layer(circle(4,0,.2),hole()),layer(circle(2,2,.2),hole()));
  assert.deepEqual(e.mask(0,0),[0,1,0,0]);
  assert.equal(e.excluded(7.99,3.99),true);
  assert.equal(e.excluded(4,4),false);
  assert.equal(e.excluded(2,2),false);
  assert.equal(e.mask(1,0),undefined);
  assert.equal(e.blockedMask(0,0),undefined);
  assert.equal(e.blocked(4,0),false);
  assert.throws(()=>{e.mask(0,0)[1]=0;},TypeError);
});

test('negative exact chunk edges belong to the preceding chunk and clamp to its final tile',async()=>{
  const e=await load(layer(circle(-12,-4,.1),hole()));
  assert.deepEqual(e.mask(-2,-1),[0,0,0,1]);
  assert.equal(e.excluded(-8,-4),true);
  assert.equal(e.excluded(-7.99,-4),false);
  assert.equal(e.excluded(-8193,0),undefined);
  assert.equal(e.excluded(NaN,0),undefined);
  assert.equal(e.mask(.5,0),undefined);
});

test('ancestor masks intersect, inactive records are skipped and any positive feather excludes',async()=>{
  const e=await load(layer(circle(0,0,4.2,1),layer(circle(4,0,8),hole())),layer(hole(0)));
  assert.deepEqual(e.mask(0,0),[1,1,1,0]);
  const cut=await load(layer(circle(0,0,4,1),hole()));
  assert.deepEqual(cut.mask(0,0),[1,0,0,0]);
  assert.equal((await load()).mask(0,0),undefined);
  await assert.rejects(load(layer(hole(1,'0001'))),/AEXC/);
});

test('APAS overwrites only at the authored threshold, independent from positive AEXC',async()=>{
  const e=await load(layer(pass(0,0)),layer(circle(0,0,4.1,1),pass(1,.75),hole()));
  assert.deepEqual(e.mask(0,0),[1,1,1,0]);
  assert.deepEqual(e.blockedMask(0,0),[0,1,1,1]);
  const exact=await load(layer(pass(0,1)));
  assert.deepEqual(exact.blockedMask(0,0),[1,1,1,1]);
  assert.equal(exact.mask(0,0),undefined);
});

test('height-dependent passability uses preceding, not final, layer heights',async()=>{
  const e=await load(layer(circle(0,0,.1),height(10)),layer(above(5),pass(0,0)),layer(height(0)));
  assert.deepEqual(e.blockedMask(0,0),[1,0,0,0]);
  assert.equal(e.blockedMask(1,1),undefined);
});
