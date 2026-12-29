import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTerrain} from '../lib/terrain/index.js';
import {MultiFractal,Noise,RandomGenerator} from '../lib/terrain/fractal.js';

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
const fractal=(id,op,scale)=>form('AHFR',form('0003',ihdr('f'),form('DATA',chunk('PARM',i32(id,op),f32(scale)))));
const slope=(lo,hi)=>form('FSLP',form('0002',ihdr('s'),chunk('DATA',f32(lo,hi),i32(0),f32(0))));
const layer=(...items)=>form('LAYR',form('0003',ihdr('l'),chunk('ADTA',i32(0,0,0),str('')),...items));
function terrain(layers,families=[]){
  const fam=families.map(([id,seed])=>form('MFAM',chunk('DATA',i32(id),str('f'+id)),
    form('MFRC',form('0001',chunk('DATA',i32(seed,0),f32(.5),i32(0),f32(.7),i32(3),f32(4,.5,.01,.01,0,0),i32(0))))));
  const tgen=form('TGEN',form('0000',form('SGRP',form('0006')),form('MGRP',form('0000',...fam)),
    form('MGRP',form('0000')),form('LYRS',...layers)));
  const data=chunk('DATA',str('test'),f32(16384,8),i32(2,1),f32(5,2),str('water'),f32(60));
  return form('PTAT',form('0015',data,tgen));
}
const load=bytes=>loadTerrain(async p=>p==='terrain/test.trn'?bytes:undefined,'terrain/test.trn');

test('Template info and constant height layers follow boundaries',async()=>{
  const t=await load(terrain([layer(constant(0,10)),layer(circle(100,-100,20),constant(1,5))]));
  assert.deepEqual([t.info.mapWidth,t.info.chunkWidth,t.info.tilesPerChunk,t.info.waterHeight,t.info.useGlobalWater],
    [16384,8,2,5,true]);
  assert.equal(t.height(100,-100),15);
  assert.equal(t.height(100,-60),10);
  assert.equal(t.height(-3000.5,7000.25),10);
});

test('Feathered circles ramp between the inner and outer radius',async()=>{
  const t=await load(terrain([layer(circle(0,0,40,0,.5),constant(0,20))]));
  assert.equal(t.height(10,0),20);
  assert.equal(t.height(60,0),0);
  // Pole at 30 m: 1 - (900-400)/(1600-400).
  assert(Math.abs(t.height(30,0)-20*(1-500/1200))<1e-4);
  for(let x=20;x<40;x+=.5)assert(t.height(x,0)<=t.height(x-.5,0)+1e-6);
});

test('Heights interpolate the eight-triangle tile fans and stay continuous',async()=>{
  const t=await load(terrain([layer(fractal(1,0,60))],[[1,1234]]));
  const pole=(x,z)=>{
    const cx=t.chunkIndex(x),cz=t.chunkIndex(z),h=t.chunk(cx,cz);
    return h[((z-cz*8)/2+2)*t.poles+(x-cx*8)/2+2];
  };
  for(const [x,z] of [[0,0],[2,2],[6,4],[-8,-2],[4094,-4096]])assert.equal(t.height(x,z),pole(x,z));
  // Inside one fan triangle: centre (2,2), edge (4,2), corner (4,4).
  const h=t.height(3,2.5);
  assert(Math.abs(h-(.5*pole(2,2)+.25*pole(4,2)+.25*pole(4,4)))<1e-4);
  for(const x of [8,16,-8,-16])for(const z of [1,3.3,-5]){
    assert(Math.abs(t.height(x-1e-6,z)-t.height(x+1e-6,z))<1e-3);
    assert(Math.abs(t.height(z,x-1e-6)-t.height(z,x+1e-6))<1e-3);
  }
});

test('Skipping pad poles leaves every vertex pole unchanged',async()=>{
  const t=await load(terrain([layer(fractal(1,0,80)),layer(circle(5,9,30,3,.6),constant(1,7))],[[1,99]]));
  for(const [cx,cz] of [[0,0],[1,-2],[-3,3]]){
    const full=t.generator.generate(cx*8-4,cz*8-4,8,2), part=t.chunk(cx,cz);
    for(let j=2;j<=6;j++)for(let i=2;i<=6;i++)assert.equal(part[j*8+i],full[j*8+i]);
  }
});

test('Slope filters read normals of the heights generated so far',async()=>{
  // A ramp from 30 m down to 0, then a layer adding 100 m on 10-80 degrees.
  // The interval is open, so perfectly flat ground never passes a 0 degree minimum.
  const t=await load(terrain([layer(circle(0,0,120,0,.5),constant(0,30)),layer(slope(10,80),constant(1,100))]));
  assert.equal(t.height(0,0),30);
  assert.equal(t.height(200,0),0);
  assert(t.height(90,0)>100);
  const full=t.generator.generate(84,-4,8,2);
  for(let j=2;j<=6;j++)for(let i=2;i<=6;i++)assert.equal(t.chunk(11,0)[j*8+i],full[j*8+i]);
});

test('Negative coordinates use the native chunk numbering',async()=>{
  const t=await load(terrain([layer(constant(0,1))]));
  assert.deepEqual([t.chunkIndex(3),t.chunkIndex(0),t.chunkIndex(-.5),t.chunkIndex(-8),t.chunkIndex(-8.1)],[0,0,-1,-2,-2]);
});

test('Perlin lattice and float noise stay within native bounds',()=>{
  const n=new Noise(42);
  assert.equal(n.value(3,7),0);
  for(let i=0;i<500;i++){const v=n.value(i*.37,-i*.11);assert(v>=-1&&v<=1);}
  const a=new RandomGenerator(7),b=new RandomGenerator(7);
  for(let i=0;i<10;i++){const v=a.random();assert.equal(v,b.random());assert(v>=0);}
  const m=new MultiFractal({seed:5,octaves:1,scaleX:1,scaleY:1});
  assert.equal(m.value(12,-3),.5);
});
