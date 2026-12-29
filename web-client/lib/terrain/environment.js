// Outdoor environment selection. Archive access stays in the server process.
// This is a separate leaf generator; never mutate the movement height cache.
import {environmentShaderMap} from './surface.js';
import {DataTable} from '../datatable.js';
import {Generator,Reader,child,iffTree} from './generator.js';

const f = Math.fround;
function requireData(valid) { if (!valid) throw Error('Unsupported world environment'); }
function active(item) {
  return child(child(item.kids[0],'IHDR').kids[0],'DATA').data.readInt32LE() !== 0;
}
function normalized(name) { return name.toLowerCase().replaceAll('\\','/'); }

function readTable(source) {
  requireData(Buffer.isBuffer(source) && source.length <= 1024*1024);
  // A copy keeps the private legacy DTII integer aliases out of shared assets.
  const bytes=Buffer.from(source), body=iffTree(bytes)[0]?.kids?.[0];
  const cols=body&&child(body,'COLS')?.data, types=body&&child(body,'TYPE')?.data, rows=body&&child(body,'ROWS')?.data;
  requireData(body?.tag==='0001' && cols?.length>=4 && rows?.length>=4 && types && cols.readUInt32LE(0)===25 && rows.readUInt32LE(0)<=1024);
  const formats=types.toString('latin1').split('\0');
  requireData(formats.length===26 && formats.every((s,i)=>s.length===(i===25?0:1)) &&
    formats.join('').toLowerCase()==='sissffsffsiiffssssssssssf');
  for (const i of [1,10,11]) types[2*i]=105;
  const table=new DataTable(bytes);
  requireData(table.columns[0]==='Environment Family Name' && table.columns[1]==='Weather Index' &&
    table.columns[11]==='Fog Enabled' && table.columns[13]==='Maximum Fog Density');
  return table.rows;
}

// EnvironmentGroup::load_0002 and AffectorEnvironment::load_0000.
function familiesOf(defs) {
  const group=child(defs,'EGRP').kids[0], families=new Map();
  requireData(group.tag==='0002');
  for (const item of group.kids) {
    const data=child(item,'DATA')?.data;
    requireData(data);
    const r=new Reader(data);
    const id=r.i32(), name=r.str().toLowerCase();
    r.o+=3;
    const clamp=r.f32();
    requireData(item.tag==='EFAM' && r.o===data.length && id>0 && id<65536 &&
      !families.has(id) && name.length>0 && name.length<=128 && clamp>=0 && clamp<=1);
    families.set(id,{name,clamp});
  }
  return families;
}
function needsShaderMap(items,filtered=false,depth=0) {
  requireData(depth<=128);
  return items.some(item=>{
    if(item.tag!=='LAYR' || !active(item))return false;
    const list=item.kids[0].kids;
    const required=filtered || list.some(p=>p.tag==='FSHD'&&active(p));
    return (required && list.some(p=>p.tag==='AENV'&&active(p))) || needsShaderMap(list,required,depth+1);
  });
}
function bind(layers,items,families,map,depth=0) {
  requireData(depth<=128);
  let index=0;
  for (const item of items) {
    if (item.tag!=='LAYR'||!active(item)) continue;
    const layer=layers[index++], body=item.kids[0];
    for (const p of body.kids) {
      if (p.tag!=='AENV'||!active(p)) continue;
      const v=p.kids[0], data=child(v,'DATA').data, r=new Reader(data);
      const id=r.i32(), override=r.i32(), limit=r.f32(), family=families.get(id);
      const clamp=override?limit:family?.clamp;
      requireData(v.tag==='0000' && data.length===12 && family && clamp>=0 && clamp<=1);
      layer.affectors.push({affect(x,z,i,a){ if(a>0 && a>=clamp)map[i]=id; }});
    }
    bind(layer.layers,body.kids,families,map,depth+1);
  }
  requireData(index===layers.length);
}

// EnvironmentBlock::loadColorRamps, top-down RGBA. Return only interpreted
// color samples. Never send an archive member, TGA header or asset path.
function lighting(bytes) {
  const h=[0,0,2,0,0,0,0,0,0,0,0,0,0,1,10,0,32,8];
  requireData(bytes && [10258,10284].includes(bytes.length) && h.every((b,i)=>bytes[i]===b));
  const out=Buffer.alloc(10240);
  for(let y=0;y<10;y++)for(let x=0;x<256;x++){
    const start=18+4*(256*(9-y)+x), i=4*(256*y+x);
    out[i]=bytes[start+2];out[i+1]=bytes[start+1];out[i+2]=bytes[start];out[i+3]=bytes[start+3];
  }
  return out.toString('base64');
}
function skyMap(assets,name) {
  if(!/^texture\/grad_sky_[a-z0-9_-]+\.dds$/.test(name))return;
  try{
    const b=assets.file(name);
    if (b && b.length>=128 && b.length<=1048576 && b.toString('ascii',0,4)==='DDS ' &&
      b.readUInt32LE(16)===256 && b.readUInt32LE(12)===32)return assets.register(name);
  }catch{ /* The ramp still supplies clear color when a gradient is absent. */ }
}

function makeEnvironment(assets,planet,t) {
  const [root]=iffTree(assets.file('terrain/'+planet+'.trn')), body=root.kids[0];
  requireData(['PTAT','MPTA'].includes(root.tag) && ['0013','0014','0015'].includes(body.tag));
  const {chunkWidth:w,tilesPerChunk:tiles,mapWidth}=t.info;
  const r=new Reader(child(body,'DATA').data);
  r.str();
  requireData(Number.isFinite(mapWidth) && mapWidth>0 && Number.isFinite(w) && w>0 &&
    r.f32()===mapWidth && r.f32()===w && r.i32()===tiles && tiles>0 && tiles<=64);
  r.o+=12;r.str();
  const cycle=r.f32();
  requireData(Number.isFinite(cycle) && cycle>0);
  const [env]=iffTree(assets.file('terrain/environment/'+planet+'.iff'));
  requireData(env.tag==='ENVM' && env.kids[0]?.tag==='0000');
  const lock=child(env.kids[0],'TLOK')?.data;
  const locked=lock?.[0] ? (requireData(lock.length>=5),lock.readFloatLE(1)) : undefined;
  requireData(locked==null || (locked>=0 && locked<=1));
  const rows=readTable(assets.environmentTable(planet));
  const rowIndex=new Map();
  for(let i=0;i<rows.length;i++){
    const row=rows[i];
    const key=row[0].toLowerCase();
    let byWeather=rowIndex.get(key);
    if(!byWeather){byWeather=new Map();rowIndex.set(key,byWeather);}
    if(!byWeather.has(row[1]))byWeather.set(row[1],row);
  }
  const tgen=child(body,'TGEN'), defs=child(tgen,'0000'), families=familiesOf(defs);
  const generator=new Generator(tgen,t.generator.bitmaps);
  const n=t.poles, d=t.spacing, map=new Uint16Array(n*n);
  const items=child(defs,'LYRS').kids;
  // FSHD is a no-op in a height-only generator. Install the matching
  // shader layer interpreter first, only for maps that actually need it.
  const shader=needsShaderMap(items)?environmentShaderMap(defs,generator,n):undefined;
  bind(generator.layers,items,families,map);
  let lastX,lastZ,previous,lights,gradient;
  function familyAt(x,z) {
    if(!Number.isFinite(x) || !Number.isFinite(z) || x< -mapWidth/2 || z< -mapWidth/2 ||
      x>=mapWidth/2 || z>=mapWidth/2)return;
    const cx=t.chunkIndex(x), cz=t.chunkIndex(z);
    if(!Number.isSafeInteger(cx) || !Number.isSafeInteger(cz))return;
    const x0=f(f(cx*w)-f(2*d)), z0=f(f(cz*w)-f(2*d));
    if(!Number.isFinite(x0) || !Number.isFinite(z0))return;
    if(cx!==lastX || cz!==lastZ){
      lastX=lastZ=undefined;
      map.fill(0);
      shader?.fill(0);
      generator.generate(x0,z0,n,d,2,2+2*tiles);
      lastX=cx;lastZ=cz;
    }
    // ProceduralTerrainAppearance::Chunk::_findMapXz truncates, not rounds.
    const cell=delta=>2+Math.floor(Math.max(0,Math.min(1,f(f(delta)/w)))*2*tiles);
    return families.get(map[cell(f(z)-cz*w)*n+cell(f(x)-cx*w)])?.name;
  }
  function sample({x,z,timeSeconds,weather=0,farPlane=8192}={}) {
    try {
      if(locked==null && !(Number.isFinite(timeSeconds) && timeSeconds>=0))return;
      if(!Number.isInteger(weather) || weather<0 || weather>65535 ||
        !Number.isFinite(farPlane) || farPlane<=0)return;
      const family=familyAt(x,z);
      if (!family)return;
      const byWeather=rowIndex.get(family);
      const row=byWeather?.get(weather)||(weather!==0?byWeather?.get(0):undefined);
      if(!row)return;
      if(row!==previous){
        const file=normalized(row[9]);
        requireData(/^terrain\/colorramp\/[a-z0-9_-]+\.tga$/.test(file));
        lights=lighting(assets.file(file));
        gradient=skyMap(assets,normalized(row[2]));
        previous=row;
      }
      const fog=row[11]?row[12]+(row[13]-row[12])*Math.max(0,Math.min(1,(farPlane-512)/1536)):0;
      if(!Number.isFinite(fog)||fog<0)return;
      const seconds=(locked==null?timeSeconds%cycle:locked*cycle)||0;
      return {planet,family,weather:row[1],cycle,seconds,locked:locked!=null,fog:fog||0,lights,gradient};
    } catch { return; }
  }
  return {sample};
}

export function worldEnvironment(assets,scene,terrain) {
  if(!terrain || typeof scene!=='string')return;
  const name=normalized(scene);
  const id=/^[a-z0-9_]+$/.test(name) ? name : /^terrain\/([a-z0-9_]+)\.trn$/.exec(name)?.[1];
  if(!id)return;
  try{return makeEnvironment(assets,id,terrain);}
  catch{ /* Preserve the installed fallback on absent or unsupported world data. */ }
}
