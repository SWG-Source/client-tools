import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {Terrain} from '../lib/terrain/index.js';
import {lodConfig,parseCfg,readLocalMachineOptions,selectChunks,chunkMesh,tilePattern} from '../lib/terrain/lod.js';

const f=Math.fround;
// A terrain whose generator samples an analytic field at each pole, so
// coarse and fine chunks agree exactly wherever their poles coincide.
const field=(x,z)=>f(10*Math.sin(x/97)+7*Math.cos(z/53)+x*.01);
function synthetic(mapWidth=2048){
  const generator={unsupported:[],generate(x0,z0,n,d){
    const h=new Float32Array(n*n);
    for(let j=0;j<n;j++)for(let i=0;i<n;i++)h[j*n+i]=field(f(x0+f(i*d)),f(z0+f(j*d)));
    return h;
  }};
  return new Terrain({mapWidth,chunkWidth:8,tilesPerChunk:2,useGlobalWater:false,waterHeight:0},generator);
}
const NESW=[[0,1],[1,0],[0,-1],[-1,0]];

// Leaf cell (chunk units) -> covering chunk, for adjacency checks.
function coverage(list){
  const at=new Map();
  for(const c of list)for(let z=c.z;z<c.z+c.size;z++)for(let x=c.x;x<c.x+c.size;x++){
    const k=x+','+z;
    assert(!at.has(k),'selected chunks overlap at '+k);
    at.set(k,c);
  }
  return at;
}

test('config resolves native defaults, local machine options, then ConfigFile',()=>{
  const d=lodConfig();
  assert.equal(d.threshold,4);
  assert.equal(d.forceHighThreshold,4.5);
  assert.equal(d.useHeightBias,false);
  assert.equal(d.heightBiasFactor,8);
  assert.equal(d.heightBiasMax,50);
  assert.equal(d.farTerrainRadius,0);
  assert.equal(d.cameraFarPlane,8192);
  const opt={ClientProceduralTerrainAppearance_LevelOfDetail:{threshold:9,useHeightBias:true},ClientGame:{cameraFarPlane:1536}};
  const cfg=parseCfg('[ClientProceduralTerrainAppearance_LevelOfDetail]\nthreshold=16\nforceHighThreshold=60\n[ClientTerrain]\nfarTerrainRadius=99999\nfarTerrainDetailPercent=-3\n[ClientGame]\ncameraFarPlane=4096\ncameraFarPlane=8192 # last wins\n');
  const c=lodConfig(cfg,opt);
  assert.equal(c.threshold,16);
  assert.equal(c.forceHighThreshold,60);
  assert.equal(c.useHeightBias,true);
  assert.equal(c.farTerrainRadius,8192);
  assert.equal(c.farTerrainDetailPercent,0);
  assert.equal(c.cameraFarPlane,8192);
  assert.match(c.sources.useHeightBias,/local_machine_options/);
});

test('tile index buffers follow getTilePatternIndex',()=>{
  const N=1,W=2,S=4,E=8;
  assert.equal(tilePattern(0,0,1,0),0);
  assert.equal(tilePattern(0,0,1,S|W),4);
  assert.equal(tilePattern(1,0,1,S|E),6);
  assert.equal(tilePattern(0,1,1,N|W),2);
  assert.equal(tilePattern(1,1,1,N|E),8);
  assert.equal(tilePattern(0,0,1,S),5);
  assert.equal(tilePattern(0,0,1,W),3);
  assert.equal(tilePattern(0,1,1,N),1);
  assert.equal(tilePattern(1,1,1,E),7);
  assert.equal(tilePattern(0,0,1,E|N),0);
});

test('leaf mesh is the fan Terrain.height interpolates',()=>{
  const t=synthetic(), m=chunkMesh(t,3,-2,1,[false,false,false,false]);
  assert.equal(m.positions.length/3,25);
  assert.equal(m.indices.length/3,32);
  const p=m.positions, I=m.indices;
  for(let k=0;k<I.length;k+=3){
    const [a,b,c]=[I[k],I[k+1],I[k+2]].map(i=>[p[3*i],p[3*i+1],p[3*i+2]]);
    // Triangle centroid height equals the terrain height there.
    const x=(a[0]+b[0]+c[0])/3, z=(a[2]+b[2]+c[2])/3, y=(a[1]+b[1]+c[1])/3;
    assert(Math.abs(t.height(x,z)-y)<1e-4,`triangle ${k/3}`);
  }
  assert.equal(p[0],24);
  assert.equal(p[2],-16);
});

test('selection is a restricted quadtree with native neighbour flags',()=>{
  const t=synthetic(), list=selectChunks(t,[37,0,-91]);
  const at=coverage(list);
  assert.equal(at.size,256*256,'selection tiles the whole map');
  for(const c of list){
    // Native never splits a node of the high detail range.
    for(let s=0;s<4;s++){
      const [dx,dz]=NESW[s];
      // A cell just across this side, at both ends of the edge.
      const probes=dx?[[dx>0?c.x+c.size:c.x-1,c.z],[dx>0?c.x+c.size:c.x-1,c.z+c.size-1]]
        :[[c.x,dz>0?c.z+c.size:c.z-1],[c.x+c.size-1,dz>0?c.z+c.size:c.z-1]];
      const ns=probes.map(([x,z])=>at.get(x+','+z)).filter(Boolean);
      for(const n of ns)assert(n.size<=2*c.size&&c.size<=2*n.size,'2:1 balance');
      const larger=ns.some(n=>n.size===2*c.size);
      assert.equal(c.larger[s],larger,`flag ${s} of ${c.size}@${c.x},${c.z}`);
    }
  }
  // Within forceHighRange (4.5 chunks) every chunk is a leaf.
  for(const c of list)if(c.size>1){
    const nx=Math.max(c.x*8,Math.min(37,(c.x+c.size)*8)), nz=Math.max(c.z*8,Math.min(-91,(c.z+c.size)*8));
    assert(Math.hypot(nx-37,nz+91)>36,'coarse chunk inside the forced high range');
  }
});

test('stitched edges leave no T-junctions',()=>{
  const t=synthetic(512), list=selectChunks(t,[5,0,7],{config:{...lodConfig(),threshold:1,forceHighThreshold:1}});
  const sizes=new Set(list.map(c=>c.size));
  assert(sizes.size>=4,'several levels selected');
  const at=coverage(list);
  // Referenced vertices on each chunk's boundary, keyed by world x,z.
  const edge=new Map();
  for(const c of list){
    const m=chunkMesh(t,c.x,c.z,c.size,c.larger), p=m.positions;
    const used=new Set(m.indices);
    const x0=c.x*8, z0=c.z*8, x1=x0+c.size*8, z1=z0+c.size*8;
    const v=[];
    for(const i of used){
      const x=p[3*i], z=p[3*i+2];
      if(x===x0||x===x1||z===z0||z===z1)v.push([x,z,p[3*i+1]]);
    }
    edge.set(c,v);
  }
  let checked=0;
  for(const c of list){
    const x0=c.x*8, z0=c.z*8, x1=x0+c.size*8, z1=z0+c.size*8;
    for(const [x,z,y] of edge.get(c)){
      // Every chunk sharing this boundary point must have a vertex there.
      for(const [ax,az] of [[x-1,z-1],[x+1,z-1],[x-1,z+1],[x+1,z+1]]){
        const n=at.get(Math.floor(ax/8)+','+Math.floor(az/8));
        if(!n||n===c)continue;
        const nx0=n.x*8, nz0=n.z*8, nx1=nx0+n.size*8, nz1=nz0+n.size*8;
        if(x<nx0||x>nx1||z<nz0||z>nz1)continue;
        const hit=edge.get(n).find(q=>q[0]===x&&q[1]===z);
        assert(hit,`T-junction at ${x},${z} between ${c.size}@${c.x},${c.z} and ${n.size}@${n.x},${n.z}`);
        assert.equal(hit[2],y);
        checked++;
      }
      assert(x>=x0&&x<=x1&&z>=z0&&z<=z1);
    }
  }
  assert(checked>1000);
});

test('build radius is the legacy 4096*sqrt(2) unless farTerrainRadius is larger',()=>{
  const t=synthetic(16384), pos=[-8000,0,-8000];
  const reach=(list)=>Math.max(...list.map(c=>{
    const nx=Math.max(c.x*8,Math.min(pos[0],(c.x+c.size)*8)), nz=Math.max(c.z*8,Math.min(pos[2],(c.z+c.size)*8));
    return Math.hypot(nx-pos[0],nz-pos[2]);
  }));
  const cfg={...lodConfig(),threshold:64,forceHighThreshold:0};
  const legacy=reach(selectChunks(t,pos,{config:cfg,farPlane:8192}));
  assert(legacy<=4096*Math.SQRT2&&legacy>5600,String(legacy));
  const far=reach(selectChunks(t,pos,{config:{...cfg,farTerrainRadius:8000},farPlane:8192}));
  assert(far<=8000&&far>7500,String(far));
  const capped=reach(selectChunks(t,pos,{config:{...cfg,farTerrainRadius:8000},farPlane:6000}));
  assert(capped<=6000&&capped>5900,String(capped));
});

// Native data: Corellia from a local installation (SWG_CLIENT), with the
// install's own cfg files and local machine options.
const game=process.env.SWG_CLIENT;
const installed=!!game&&existsSync(join(game,'sku0_client.toc'));
test('Corellia selection at a native standing point',{skip:!installed&&
  'set SWG_CLIENT to a game folder with sku0_client.toc to run this check'},async t=>{
  const {Assets}=await import('../lib/assets.js');
  const {loadTerrain}=await import('../lib/terrain/index.js');
  const assets=new Assets(undefined,game);
  const terrain=await loadTerrain(p=>assets.file(p),'terrain/corellia.trn');
  const cfg={};
  for(const name of ['client','login','live','preload','options','user','custom','unlisted']){
    const file=join(game,name+'.cfg');
    if(existsSync(file))parseCfg(readFileSync(file,'utf8'),cfg);
  }
  const lmo=join(game,'local_machine_options.iff');
  const config=lodConfig(cfg,existsSync(lmo)?readLocalMachineOptions(readFileSync(lmo)):{});
  const pos=[3401,15.3,3741];
  let t0=performance.now();
  const list=selectChunks(terrain,pos,{config});
  const selectMs=performance.now()-t0;
  coverage(list);
  const hist={};
  let radius=0, vertices=0, triangles=0;
  for(const c of list){
    hist[c.size]=(hist[c.size]??0)+1;
    for(const [x,z] of [[c.x,c.z],[c.x+c.size,c.z],[c.x,c.z+c.size],[c.x+c.size,c.z+c.size]])
      radius=Math.max(radius,Math.hypot(x*8-pos[0],z*8-pos[2]));
  }
  t0=performance.now();
  for(const c of list){
    const m=chunkMesh(terrain,c.x,c.z,c.size,c.larger);
    vertices+=m.positions.length/3;
    triangles+=m.indices.length/3;
  }
  const meshMs=performance.now()-t0;
  t.diagnostic(JSON.stringify({config:{...config,sources:undefined},sources:config.sources,chunks:list.length,hist,
    radius:Math.round(radius),selectMs:Math.round(selectMs),vertices,triangles,meshMs:Math.round(meshMs)}));
  assert.equal(list.reduce((s,c)=>s+c.size*c.size,0)>0,true);
  assert(radius>4096*Math.SQRT2);
  // The standing point's own chunk is a leaf.
  assert(list.some(c=>c.size===1&&c.x===terrain.chunkIndex(pos[0])&&c.z===terrain.chunkIndex(pos[2])));
});
