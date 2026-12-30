// Leaf terrain's base texture. The .trn owns the family, its children and
// their weights. The actual diffuse DDS is the selected SHT's MAIN binding.
import {child,Generator,iffTree,Reader} from './generator.js';

const f=Math.fround;
const read=node=>new Reader(child(node,'DATA').data);
const active=node=>read(child(node.kids[0],'IHDR').kids[0]).i32()!==0;
const requireData=(ok,what)=>{if(!ok)throw Error('Invalid terrain surface '+what);};

function readFamilies(group){
  const families=new Map();
  requireData(group?.tag==='0006','SGRP version');
  for(const node of group.kids){
    requireData(node.tag==='SFAM','family');
    const r=new Reader(node.data), id=r.i32(), name=r.str();
    r.str(); // surface-properties IFF
    r.o+=3; // colour used on the terrain map
    const size=r.f32(), clamp=r.f32(), count=r.i32(), children=[];
    requireData(id>0&&id<=255&&!families.has(id)&&count>=0&&count<=256&&Number.isFinite(size)&&Number.isFinite(clamp),'family data');
    let sum=0;
    for(let i=0;i<count;i++){
      const stem=r.str().toLowerCase(), weight=r.f32();
      requireData(Number.isFinite(weight)&&weight>=0,'child weight');
      children.push({stem,weight});
      sum=f(sum+weight);
    }
    requireData(Number.isFinite(sum)&&r.o===r.b.length,'family length');
    families.set(id,{id,name,size,clamp,children,sum,priority:families.size});
  }
  return families;
}

function diffuse(assets,stem,role='NIAM'){
  if(!/^[a-z0-9_ -]+$/.test(stem))return;
  const shader=assets.file('shader/'+stem+'.sht');
  if(!shader)return;
  // Keep DATA and NAME scoped to one texture stage. Never use specular,
  // detail, normal or an unrelated texture as an implicit fallback.
  function visit(node,stage=false,depth=0){
    if(!node.kids||depth>128)return;
    stage ||=node.tag==='TXM ';
    if(stage&&child(node,'DATA')?.data?.toString('ascii',0,4)===role){
      const data=child(node,'NAME')?.data;
      if(data)return data.toString('latin1').split('\0')[0].toLowerCase().replaceAll('\\','/');
    }
    for(const c of node.kids){
      const result=visit(c,stage,depth+1);
      if(result)return result;
    }
  }
  const [root]=iffTree(shader);
  if(!root)return;
  const path=visit(root);
  if(!/^texture\/(?:[a-z0-9_ -]+\/)*[a-z0-9_ -]+\.dds$/.test(path))return;
  let bytes=assets.file(path);
  if(!(bytes instanceof Uint8Array)||bytes.length<=128)return;
  if(!Buffer.isBuffer(bytes)){
    try{bytes=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);}catch{return;}
  }
  if(bytes.toString('ascii',0,4)==='DDS '&&bytes.readUInt32LE(4)===124&&
     bytes.readUInt32LE(12)&&bytes.readUInt32LE(16))return assets.register(path);
}

// CoordinateHash::hashTuple and the first draw of FastRandomGenerator.
// Replacements retain the same quantized per-pole child choice.
function mix(x){
  x+=x<<12;x^=x>>>22;
  x+=x<<4;x^=x>>>9;
  x+=x<<10;x^=x>>>2;
  x+=x<<7;return x^(x>>>12);
}
const scalar=new Float32Array(1), bits=new Uint32Array(scalar.buffer);
function variant(x,z,group){
  scalar[0]=x;
  const hx=mix(bits[0]);
  scalar[0]=z;
  const seed=(mix(hx^mix(bits[0]^0xa5a5a5a5))&0x7fffffff)||123459876;
  const random=((seed*16807%2147483647)>>>8)/8388608;
  const byte=Math.trunc(f(random*255));
  let t=f(f(byte/255)*group.sum);
  for(const option of group.children){
    if(t<=option.weight)return option;
    t=f(t-option.weight);
  }
  return group.children[0];
}

function spline(item,path,map){
  const r=read(child(item.kids[0],'DATA')), road=item.tag==='AROA';
  const points=r.i32();
  requireData(points>=0&&points<=Math.floor((r.b.length-r.o)/8),'spline points');
  r.o+=8*points; // point coordinates
  if(road&&item.kids[0].tag==='0006'){
    const heights=r.i32();
    requireData(heights>=0&&heights<=Math.floor((r.b.length-r.o)/4),'spline heights');
    r.o+=4*heights;
  }
  const half=f(r.f32()*.5), family=r.i32();
  const bottom=road?family:r.i32();
  r.i32();r.f32(); // height feather
  if(road)r.i32();
  const fraction=road?f(1-r.f32()):f(1-path.fd);
  requireData(Number.isFinite(half)&&Number.isFinite(fraction),'spline params');
  return {affect(x,z,i,a){
    if(!(a>0&&half>0&&Number.isFinite(half)&&fraction>=0))return;
    const e=path.extent;
    if(x<e.x0||x>e.x1||z<e.y0||z>e.y1)return;
    const hit=path.find(x,z,half);
    if(!hit)return;
    const width=road?half:f(half*path.fractal.value1(hit.t)), d=Math.abs(hit.distance);
    if(d<=f(width*fraction)){if(bottom>=0&&bottom<=255)map[i]=bottom;}
    else if(!road&&d<=width){if(family>=0&&family<=255)map[i]=family;}
  }};
}

// Use a private generator so height, normal, bitmap and boundary evaluation
// stays in the same native layer order without mutating the height cache.
function bind(layers,items,families,map,n,depth=0){
  requireData(depth<=128,'layer depth');
  let index=0;
  for(const item of items){
    if(item.tag!=='LAYR'||!active(item))continue;
    const layer=layers[index++], body=item.kids[0];
    const height=layer.affectors, all=[];
    let ai=0, fi=0, stamp=false;
    for(const part of body.kids){
      const tag=part.tag;
      if(!part.kids||!['A','F'].includes(tag[0])||!active(part))continue;
      const v=part.kids[0];
      if(tag[0]==='F'){
        if(tag==='FSHD'){
          requireData(v.tag==='0000','FSHD');
          const wanted=read(v).i32();
          layer.filters[fi]={fn:0,within:(x,z,i)=>map[i]===wanted?1:0};
          stamp=true;
        }
        fi++;
      }else if(tag==='ASCN'||tag==='ASRP'){
        requireData(v.tag==='0000'||v.tag==='0001',tag);
        const r=read(v), source=tag==='ASRP'?r.i32():-1, target=r.i32();
        const limit=v.tag==='0001'&&r.i32()?r.f32():families.get(target)?.clamp;
        requireData(limit===undefined||Number.isFinite(limit),tag+' limit');
        all.push({affect(x,z,i,a){
          if(a>0&&a>=limit&&target>=0&&target<=255&&(source===-1||map[i]===source))map[i]=target;
        }});
      }else if(tag==='AROA'||tag==='ARIV'){
        const path=height[ai++];
        all.push(path,spline(part,path,map));
      }else if(tag==='AHCN'||tag==='AHFR'||tag==='AHTR')all.push(height[ai++]);
    }
    requireData(ai===height.length&&fi===layer.filters.length,'layer layout');
    layer.affectors=all;
    if(stamp&&layer.hasAffectors){
      // synchronizeShaders copies family priority from each 4x4-pole
      // block's (+2,+2) pole, retaining local child choice.
      const affect=layer.affect;
      layer.affect=function(prev,c){
        for(let z=0;z<n-1;z++){
          const row=Math.min(n-1,(z&~3)+2)*n;
          for(let x=0;x<n-1;x++)map[z*n+x]=map[row+Math.min(n-1,(x&~3)+2)];
        }
        affect.call(this,prev,c);
      };
    }
    bind(layer.layers,body.kids,families,map,n,depth+1);
  }
  requireData(index===layers.length,'inactive layer');
}

// The environment sampler can contain FSHD under a parent of AENV.
// Bind the original SFAM writes and shader filters to its dedicated generator.
export function environmentShaderMap(defs,generator,n) {
  const families=readFamilies(child(defs,'SGRP')?.kids[0]);
  const map=new Uint8Array(n*n);
  bind(generator.layers,child(defs,'LYRS').kids,families,map,n);
  return map;
}

export function loadSurface(assets,path,terrain){
  requireData(/^terrain\/[a-z0-9_]+\.trn$/.test(path),'path');
  const raw=assets.file(path);
  requireData(raw instanceof Uint8Array,'file');
  const [root]=iffTree(raw), body=root?.kids?.[0];
  requireData(body&&child(body,'DATA')?.data,'body');
  const r=read(body);
  const {mapWidth,chunkWidth:w,tilesPerChunk:t,tileWidth:tw}=terrain.info;
  r.str();
  requireData(Number.isFinite(mapWidth)&&mapWidth>0&&Number.isFinite(w)&&w>0&&Number.isFinite(tw)&&tw>0&&
    r.f32()===mapWidth&&r.f32()===w&&r.i32()===t&&t>=2&&t<=64&&!(t%2),'grid');
  const tgen=child(body,'TGEN'), defs=child(tgen,'0000');
  const families=readFamilies(child(defs,'SGRP')?.kids[0]);
  // Batch adjoining leaf chunks. Keep the native pole pitch, padding,
  // modulo-4 synchronization and 2-pole neighborhoods at the outer edges.
  const batch=t===2?4:1, width=batch*t, n=2*width+4, d=terrain.spacing;
  const generator=new Generator(tgen,terrain.generator.bitmaps);
  const map=new Uint8Array(n*n), cache=new Map(), known=new Map();
  bind(generator.layers,child(defs,'LYRS').kids,families,map,n);
  function chunk(cx,cz){
    const key=`${cx},${cz}`;
    if(cache.has(key))return cache.get(key);
    const left=cx*batch*w, bottom=cz*batch*w;
    const x0=f(f(left)-f(2*d)), z0=f(f(bottom)-f(2*d));
    if(!Number.isFinite(left)||!Number.isFinite(bottom)||!Number.isFinite(x0)||!Number.isFinite(z0))return;
    map.fill(0);
    generator.generate(x0,z0,n,d,2,2*width+2);
    const result=[];
    for(let z=0;z<width;z++)for(let x=0;x<width;x++){
      // ClientChunk::createTileShader samples the southwest pole after
      // final synchronization. Child variant still uses this tile's pole.
      const id=map[(2+((z+1)&~1)*2)*n+2+((x+1)&~1)*2], family=families.get(id);
      result.push(family&&variant(left+x*tw,bottom+z*tw,family));
    }
    if(cache.size>=Math.max(1,Math.floor(32768/(width*width))))cache.delete(cache.keys().next().value);
    cache.set(key,result);
    return result;
  }
  for(const group of families.values())for(const entry of group.children)entry.group=group;
  function entryAt(x,z){
    if(!(Math.abs(x)<mapWidth/2&&Math.abs(z)<mapWidth/2))return;
    const cx=terrain.chunkIndex(x), cz=terrain.chunkIndex(z);
    if(!Number.isSafeInteger(cx)||!Number.isSafeInteger(cz))return;
    const tx=Math.max(0,Math.min(t-1,Math.floor((x-cx*w)/tw))), tz=Math.max(0,Math.min(t-1,Math.floor((z-cz*w)/tw)));
    const bx=Math.floor(cx/batch), bz=Math.floor(cz/batch);
    return chunk(bx,bz)?.[((cz-bz*batch)*t+tz)*width+(cx-bx*batch)*t+tx];
  }
  function material(entry){
    if(!entry)return;
    if(!known.has(entry)){
      const texture=diffuse(assets,entry.stem);
      const {id,name}=entry.group;
      // Native leaf UVs repeat every 4m independently of SFAM metadata.
      known.set(entry,texture?Object.freeze({family:id,name,texture,tileSize:4}):undefined);
    }
    return known.get(entry);
  }
  const at=(x,z)=>material(entryAt(x,z));
  function grid(x0,z0,nx,nz,step=tw){
    requireData([x0,z0,step].every(Number.isFinite)&&step>0&&[nx,nz].every(Number.isInteger)&&
      nx>0&&nz>0&&nx*nz<=262144,'request');
    const materials=[], tiles=[], used=new Map();
    for(let z=0;z<nz;z++)for(let x=0;x<nx;x++){
      const mat=at(x0+(x+.5)*step,z0+(z+.5)*step);
      if(mat&&!used.has(mat)){used.set(mat,materials.length);materials.push(mat);}
      tiles.push(used.get(mat)??-1);
    }
    return {x0:x0||0,z0:z0||0,nx,nz,step:step||0,materials,tiles};
  }
  // Resolve only the actual halo and upper materials. Keep grid() free
  // of extra maps, registrations and bytes when blending isn't requested.
  let masks;
  const normals=new Map();
  function blendedGrid(x0,z0,nx,nz,step=tw){
    const base=grid(x0,z0,nx,nz,step);
    if(step!==tw||step!==4||x0%tw||z0%tw||base.tiles.includes(-1)||base.materials.length>maxLayers)return base;
    const stride=nx+2, halo=[];
    for(let z=-1;z<=nz;z++)for(let x=-1;x<=nx;x++)halo.push(entryAt(x0+(x+.5)*tw,z0+(z+.5)*tw));
    const cells=Buffer.alloc(8*nx*nz), materials=base.materials.slice();
    const ids=new Map(materials.map((m,i)=>[m,i+1]));
    let transitions=0;
    for(let z=0;z<nz;z++)for(let x=0;x<nx;x++){
      const tile=z*nx+x, i=(z+1)*stride+x+1, p=8*tile;
      cells[p]=base.tiles[tile]+1;
      // 4 m native leaves. Keep metadata byte 4 compatible with log2(span).
      cells[p+4]=2;
      const center=halo[i].group.priority;
      const around=[halo[i+stride-1],halo[i+stride],halo[i+stride+1],
        halo[i-1],halo[i],halo[i+1],halo[i-stride-1],halo[i-stride],halo[i-stride+1]];
      const upper=[];
      for(const child of around){
        if(child&&child.group.priority>center&&!upper.includes(child.group))upper.push(child.group);
      }
      if(upper.length>3)return base;
      if(!upper.length)continue;
      upper.sort((a,b)=>a.priority-b.priority);
      for(let k=0;k<upper.length;k++){
        const family=upper[k];
        const [,which,turns]=patterns.find(([a,b])=>around[a]?.group===family&&around[b]?.group===family);
        // Native keeps the neighbor's weighted child for the highest
        // priority pass. Intermediate passes use the first child.
        const child=k+1===upper.length?around[which]:family.children[0];
        const m=material(child);
        if(!m)return base;
        if(!ids.has(m)){
          if(materials.length>=maxLayers)return base;
          ids.set(m,materials.push(m));
        }
        cells[p+1+k]=ids.get(m);
        cells[p+5+k]=turns;
        transitions++;
      }
    }
    if(!transitions)return base;
    masks??=['onequarter','onehalf','threequarter'].map(s=>diffuse(assets,'blnd_'+s));
    if(!masks.every(Boolean))return base;
    const layered=materials.map(m=>{
      if(!normals.has(m)){
        const entry=Array.from(known.keys()).find(key=>known.get(key)===m);
        normals.set(m,diffuse(assets,entry.stem,'LMRN')??null);
      }
      return {...m,normal:normals.get(m)};
    });
    return {...base,materials:layered,blend:{v:1,masks:[...masks],cells:cells.toString('base64')}};
  }
  return {at,grid,blendedGrid};
}


// Native createTileShader. Neighbor order NW,N,NE,W,C,E,SW,S,SE.
// [required A, required B and donor, quarter count | (quarter turns << 2)].
const maxLayers=64;
const patterns=[
  [3,1,3],[5,1,15],[5,7,11],[3,7,7],
  [3,3,2],[1,1,14],[5,5,10],[7,7,6],
  [0,0,1],[2,2,13],[8,8,9],[6,6,5],
];
