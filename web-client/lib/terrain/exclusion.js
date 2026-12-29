// Leaf cutouts and passability are independent. An excluded tile has no
// terrain fan. It can still be traversed on an authored object floor.
import {child,iffTree,Reader} from './generator.js';

const f=Math.fround;
const active=node=>{
  const ihdr=node?.kids?.[0]&&child(node.kids[0],'IHDR')?.kids?.[0];
  const data=ihdr&&child(ihdr,'DATA')?.data;
  requireData(data?.length>=4,'IHDR');
  return data.readInt32LE(0)!==0;
};
function requireData(ok,where) {
  if(!ok)throw Error('Invalid terrain exclusion '+where);
}

// Reuse the decoded boundaries and filter functions. Only the temporary
// prune flags, affector arrays and child lists belong to this evaluation.
// On the classic worlds no exclusion depends on height or slope, so no
// height affectors or unrelated layers are run a second time.
function evaluator(nodes,terrain,map) {
  let needHeight=false;
  function scan(raw,layers,depth) {
    requireData(depth<=64,'layer depth');
    const keys=raw.filter(n=>n.tag==='LAYR'&&active(n));
    requireData(keys.length===layers.length,'layer count');
    return keys.map((node,index)=>{
      const layer=layers[index], items=node.kids[0].kids;
      const children=scan(items,layer.layers,depth+1);
      const actions=[];
      for(const item of items){
        if((item.tag!=='AEXC'&&item.tag!=='APAS')||!active(item))continue;
        const body=item.kids[0], d=child(body,'DATA')?.data;
        requireData(body.tag==='0000'&&d?.length===(item.tag==='AEXC'?0:5),item.tag);
        if(item.tag==='AEXC'){
          // AffectorExclude only sets bits, including positive feather values.
          actions.push({affect(x,z,i,amount){if(amount>0)map[i]|=1;}});
        }else{
          // AffectorPassable overwrites at or above its feather threshold.
          const blocked=d[0]===0, threshold=d.readFloatLE(1);
          requireData(d[0]<=1&&Number.isFinite(threshold),'APAS');
          actions.push({affect(x,z,i,amount){
            if(amount>=threshold)map[i]=blocked?map[i]|2:map[i]&~2;
          }});
        }
      }
      const used=actions.length>0 || children.some(c=>c.used);
      if(used)for(const field of items){
        if(!field.tag.startsWith('F')||!field.kids?.[0]||!active(field))continue;
        const tag=field.tag;
        requireData(!terrain.generator.unsupported.has(tag+'/'+field.kids[0].tag),'unsupported '+tag);
        if(tag==='FHGT'||tag==='FSLP')needHeight=true;
      }
      return {used,layer,children,actions};
    });
  }
  const plan=scan(nodes,terrain.generator.layers,0);
  function instantiate(items) {
    const result=[];
    for(const {used,layer,children,actions} of items){
      if(!used&&!needHeight)continue;
      const layers=instantiate(children);
      const affectors=needHeight ? [...layer.affectors,...actions] : actions;
      if(!layers.length&&!affectors.length)continue;
      result.push(Object.assign(Object.create(layer),{affectors,layers}));
    }
    return result;
  }
  const layers=instantiate(plan);
  return Object.assign(Object.create(terrain.generator),{layers});
}

export async function loadExclusions(readMember,path,terrain) {
  const bytes=await readMember(path);
  requireData(bytes?.byteLength>0,'file');
  const [root]=iffTree(bytes);
  requireData(root?.tag==='PTAT'||root?.tag==='MPTA','type');
  const body=root.kids?.[0], data=body&&child(body,'DATA')?.data;
  requireData(data,'DATA');
  const r=new Reader(data);
  const {mapWidth,chunkWidth:w,tilesPerChunk:t,tileWidth:tw}=terrain.info;
  r.str();
  requireData(r.f32()===mapWidth&&r.f32()===w&&r.i32()===t&&
    Number.isInteger(t)&&t>0&&t*t<=32&&w>0&&Number.isFinite(w)&&tw===w/t,'size');
  const half=Math.floor(mapWidth/w/2), n=terrain.poles, d=terrain.spacing;
  requireData(half>0&&half<=32768&&n===2*t+4&&d===f(tw*.5),'pole layout');
  const raw=child(child(child(body,'TGEN'),'0000'),'LYRS')?.kids??[];
  const map=new Uint8Array(n*n), generator=evaluator(raw,terrain,map), cache=new Map();
  const make=bits=>bits?Object.freeze(Array.from({length:t*t},(_,i)=>(bits>>>i)&1)):undefined;
  const clear=Object.freeze({});
  function chunk(cx,cz) {
    if(!Number.isInteger(cx)||!Number.isInteger(cz)||cx< -half||cz< -half||cx>=half||cz>=half)return;
    if(!generator.layers.length)return clear;
    const key=cx*65536+cz;
    if(cache.has(key))return cache.get(key);
    map.fill(0);
    generator.generate(f(f(cx*w)-f(2*d)),f(f(cz*w)-f(2*d)),n,d);
    let holes=0, walls=0;
    for(let z=0;z<t;z++)for(let x=0;x<t;x++){
      // ClientChunk and ServerChunk use the first pole of each fan, not
      // its centre. Two pad poles precede the raw chunk in both axes.
      const value=map[(2+z*2)*n+2+x*2],bit=1<<(z*t+x);
      if(value&1)holes|=bit;
      if(value&2)walls|=bit;
    }
    const result=(holes||walls)?{mask:make(holes),blocked:make(walls)}:clear;
    if(cache.size>=8192)cache.delete(cache.keys().next().value);
    cache.set(key,result);
    return result;
  }
  function sample(field,x,z) {
    if(!Number.isFinite(x)||!Number.isFinite(z))return;
    x=f(x);z=f(z);
    const cx=terrain.chunkIndex(x),cz=terrain.chunkIndex(z), data=chunk(cx,cz);
    if(!data)return;
    const tile=(v,c)=>Math.max(0,Math.min(t-1,Math.trunc(f(f(v-f(c*w))/tw))));
    return data[field]?.[tile(z,cz)*t+tile(x,cx)]===1;
  }
  return {
    mask:(cx,cz)=>chunk(cx,cz)?.mask,
    blockedMask:(cx,cz)=>chunk(cx,cz)?.blocked,
    excluded:(x,z)=>sample('mask',x,z),
    blocked:(x,z)=>sample('blocked',x,z)
  };
}
