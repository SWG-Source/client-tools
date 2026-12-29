import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTerrain} from '../lib/terrain/index.js';
import {loadSurface} from "../lib/terrain/surface.js";

// A minimal IFF writer for synthetic terrains. SWG chunks are unpadded.
function chunk(tag,...parts){
  const data=Buffer.concat(parts);
  const head=Buffer.alloc(8);
  head.write(tag,0,'latin1');head.writeUInt32BE(data.length,4);
  return Buffer.concat([head,data]);
}
const form=(tag,...kids)=>{
  const body=Buffer.concat([Buffer.from(tag,'latin1'),...kids]);
  const head=Buffer.alloc(8);
  head.write('FORM',0,'latin1');head.writeUInt32BE(body.length,4);
  return Buffer.concat([head,body]);
};
const i32=(...v)=>Buffer.concat(v.map(n=>{const b=Buffer.alloc(4);b.writeInt32LE(n);return b;}));
const f32=(...v)=>Buffer.concat(v.map(n=>{const b=Buffer.alloc(4);b.writeFloatLE(n);return b;}));
const str=s=>Buffer.from(s+'\0','latin1');
const ihdr=(name,active=1)=>form('IHDR',form('0001',chunk('DATA',i32(active),str(name))));
const circle=(x,z,r,fn=0,fd=0)=>form('BCIR',form('0002',ihdr('c'),chunk('DATA',f32(x,z,r),i32(fn),f32(fd))));
const constant=(op,h)=>form('AHCN',form('0000',ihdr('h'),chunk('DATA',i32(op),f32(h))));
const layer=(...items)=>form('LAYR',form('0003',ihdr('l'),chunk('ADTA',i32(0,0,0),str('')),...items));

const stage=(tag,path)=>form('TXM ',form('0001',chunk('DATA',Buffer.from(tag)),chunk('NAME',str(path))));
const shader=(id,active=1)=>form('ASCN',form('0001',ihdr('s',active),chunk('DATA',i32(id,0),f32(0))));
const replace=(src,dst,threshold=1)=>form('ASRP',form('0001',ihdr('r'),chunk('DATA',i32(src,dst,1),f32(threshold))));
const when=id=>form('FSHD',form('0000',ihdr('f'),chunk('DATA',i32(id))));
const family=(id,stem,opts=[[stem,1]])=>chunk('SFAM',i32(id),str(stem),str(''),Buffer.alloc(3),f32(2,1),i32(opts.length),
  ...opts.flatMap(([key,w])=>[str(key),f32(w)]));
const path='terrain/sample.trn';
async function setup(layers,families=[family(1,'base'),family(2,'mud')]){
  const tgen=form('TGEN',form('0000',form('SGRP',form('0006',...families)),form('MGRP',form('0000')),
    form('MGRP',form('0000')),form('LYRS',...layers)));
  const files=new Map([[path,form('PTAT',form('0015',
    chunk('DATA',str('sample'),f32(16384,8),i32(2,0),f32(0)),tgen))]]);
  const dds=Buffer.alloc(144);
  dds.write('DDS ');dds.writeUInt32LE(124,4);dds.writeUInt32LE(4,12);dds.writeUInt32LE(4,16);
  const names=['base','mud','moss'];
  for(const name of names){
    files.set('shader/'+name+'.sht',form('SSHT',stage('0XUA','texture/spec.dds'),
      stage('NIAM','texture/'+name+'.dds'),stage('LMRN','texture/normal.dds')));
    files.set('texture/'+name+'.dds',dds);
  }
  const calls=[];
  const assets={file:k=>files.get(k),register(k){calls.push(k);return 'asset'+calls.length;}};
  const terrain=await loadTerrain(assets.file,path);
  return {surface:loadSurface(assets,path,terrain),files,calls,assets,terrain};
}

test('Directed shader filtering and replacement do not mutate the height generator',async()=>{
  const {surface,calls,terrain}=await setup([layer(constant(0,5),shader(1)),
    layer(when(2),shader(2)),layer(when(1),replace(1,2)),layer(shader(1,0))]);
  const t=terrain.chunk(0,0);
  const g=surface.grid(0,0,2,2);
  assert.deepEqual(g.materials,[{family:2,name:'mud',texture:'asset1',tileSize:4}]);
  assert.deepEqual(g.tiles,[0,0,0,0]);
  assert.deepEqual(calls,['texture/mud.dds']);
  assert.ok(terrain.generator.layers.every(l=>l.affectors.length===0||l===terrain.generator.layers[0]));
  assert.equal(t,terrain.chunk(0,0));
  assert.equal(terrain.height(3,2),5);
  assert.deepEqual(g,surface.grid(0,0,2,2));
  assert.equal(calls.length,1);
});

test('Stamp at (8,0) reaches 4 m and 8 m columns, independent of query order and cache borders',async()=>{
  for(const center of [-32,0,8,32]){
    const {surface}=await setup([layer(shader(1)),layer(circle(center,0,1),shader(2)),layer(when(1),replace(2,1))]);
    const g=surface.grid(center-8,-4,4,3);
    assert.deepEqual(g.tiles.map(i=>g.materials[i].family),[1,2,2,1,1,2,2,1,1,1,1,1]);
    for(let x=3;x>=0;x--)assert.equal(surface.at(center-6+4*x,2).family,[1,2,2,1][x]);
  }
});

test('Variant weights and inherited child choice survive replacement, including negative positions',async()=>{
  const {surface,calls}=await setup([layer(shader(1)),layer(when(1),replace(1,2))],
    [family(1,'base'),family(2,'green',[['mud',1],['moss',3]])]);
  const grid=surface.grid(-64,-64,32,32);
  const split=grid.tiles.map(i=>calls[Number(grid.materials[i].texture.slice(5))-1]);
  assert.equal(split.filter(x=>x==='texture/mud.dds').length,237);
  assert.ok(split.includes('texture/moss.dds'));
  assert.equal(calls.length,2);
});

test('Missing MAIN or DDS never registers a specular or normal map',async()=>{
  for(const missing of ['main','dds','truncated']){
    const {surface,calls,files}=await setup([layer(shader(1))]);
    if(missing==='main')files.set('shader/base.sht',form('SSHT',stage('0XUA','texture/mud.dds')));
    else if(missing==='dds')files.delete('texture/base.dds');
    else files.set('texture/base.dds',Buffer.alloc(10));
    const g=surface.grid(-4,0,2,1);
    assert.deepEqual(g.tiles,[-1,-1]);
    assert.deepEqual(g.materials,[]);
    assert.deepEqual(calls,[]);
  }
});

test('Bounded grid, malformed families and empty areas fail closed',async()=>{
  const {surface,terrain,assets}=await setup([layer(shader(1,0))]);
  assert.throws(()=>loadSurface(assets,'terrain/../sample.trn',terrain),/path/);
  for(const bad of [[0,0,1,-1],[NaN,0,1,1],[0,0,1024,1024],[0,0,1,1,0]])assert.throws(()=>surface.grid(...bad),/request/);
  assert.equal(surface.at(-1,8),undefined);
  assert.deepEqual(surface.grid(9000,9000,2,1).tiles,[-1,-1]);
  await assert.rejects(setup([],[family(1,'base'),family(1,'mud')]),/family data/);
});

test('Feather clamp override applies only at its source family and when the amount reaches its threshold',async()=>{
  const {surface}=await setup([layer(shader(1)),layer(circle(0,0,10,0,1),replace(1,2,.5))]);
  assert.equal(surface.at(1,1).family,2);
  assert.equal(surface.at(9,1).family,1);
});

test('AROA honours shader feather separately from heights and fixed ramp data',async()=>{
  for(const [version,extra] of [['0005',Buffer.alloc(0)],['0006',Buffer.concat([i32(2),f32(3,5)])]]){
    const road=form('AROA',form(version,ihdr('r'),form('DATA',chunk('DATA',
      i32(2),f32(-64,0,64,0),extra,f32(24),i32(2,0),f32(0),i32(0),f32(.5),i32(1)))));
    const {surface}=await setup([layer(shader(1)),layer(road)]);
    assert.equal(surface.at(1,1).family,2);
    assert.equal(surface.at(1,9).family,1);
  }
});

test('ARIV uses its bottom family on the centreline and leaves dry ground alone',async()=>{
  const river=form('ARIV',form('0006',ihdr('r'),form('DATA',chunk('DATA',
    i32(2),f32(-64,0,64,0,12),i32(1,2,0),f32(.5,2)))));
  const {surface}=await setup([layer(shader(1)),layer(river)]);
  assert.equal(surface.at(1,1).family,2);
  assert.equal(surface.at(1,33).family,1);
});

// Optional layered renderer. The same .trn and floor sampler are used.
const blendStages=['blnd_onequarter','blnd_onehalf','blnd_threequarter'];
function mount(files,stem,normal=false){
  const stages=[stage('NIAM','texture/'+stem+'.dds')];
  if(normal)stages.push(stage('LMRN','texture/'+stem+'_n.dds'));
  files.set('shader/'+stem+'.sht',form('SSHT',...stages));
  for(const suffix of normal?['','_n']:['']){
    const src=files.get('texture/base.dds');
    files.set('texture/'+stem+suffix+'.dds',src);
  }
}

test('Upper layers follow SFAM priority order, use clamped edge coverage and fetch authored NRML',async()=>{
  // Corner crossings on the 8m shader lattice. Numeric family IDs are
  // deliberately unrelated to the authored SFAM priority.
  const {surface,files,calls}=await setup([
    layer(shader(9)),layer(circle(8,8,1),shader(3)),
    layer(circle(0,8,1),shader(7)),layer(circle(8,0,1),shader(2)),
  ],[family(9,'base'),family(7,'mud'),family(2,'moss'),family(3,'slate')]);
  for(const k of blendStages)mount(files,k);
  for(const k of ['base','slate','moss'])mount(files,k,true);
  const base=surface.grid(0,0,1,1),g=surface.blendedGrid(0,0,1,1);
  assert.deepEqual(g.tiles,base.tiles);
  assert.deepEqual(g.materials.map(m=>m.family),[9,7,2,3]);
  assert.equal(g.materials[1].normal,null);
  assert.deepEqual(g.blend.masks.map(k=>calls[+k.slice(5)-1]),blendStages.map(k=>'texture/'+k+'.dds'));
  assert.deepEqual(g.materials.filter(m=>m.normal).map(m=>calls[+m.normal.slice(5)-1]),
    ['texture/base_n.dds','texture/moss_n.dds','texture/slate_n.dds']);
  assert.deepEqual([...Buffer.from(g.blend.cells,'base64')],[1,2,3,4,2,14,10,13]);
  assert.deepEqual(surface.grid(0,0,1,1),base);
});

test('Corner, edge and joined-edge assignments exercise every native rotation',async()=>{
  for(const [tx,tz,quarter,westEast,southNorth,joined] of [
    [0,0,13,10,14,15],[4,0,1,2,14,3],[4,4,5,2,6,7],[0,4,9,10,6,11],
  ]){
    const x=tx?0:8,z=tz?0:8,ix=8-x,iz=8-z;
    for(const [points,turn] of [
      [[[x,z]],quarter],[[[x,iz]],westEast],[[[ix,z]],southNorth],[[[x,iz],[ix,z]],joined]
    ]){
      const {surface,files}=await setup([layer(shader(1)),...points.map(([a,b])=>layer(circle(a,b,1),shader(2)))]);
      for(const k of blendStages)mount(files,k);
      const g=surface.blendedGrid(tx,tz,1,1);
      assert.deepEqual([...Buffer.from(g.blend.cells,'base64')],[1,2,0,0,2,turn,0,0]);
    }
  }
});

test('No blend or stale, unaligned, incomplete, or unmounted transition sets keep the base contract',async()=>{
  const {surface,files}=await setup([layer(shader(1)),layer(circle(8,8,1),shader(2))]);
  for(const k of blendStages.slice(0,2))mount(files,k);
  for(const p of [[0,0,1,1],[1,1,1,1],[0,0,1,1,8],[32,32,2,2],[8999,8999,2,2]])
    assert.deepEqual(surface.blendedGrid(...p),surface.grid(...p));
});
