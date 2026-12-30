// Only the stock non-baked skinned effects exercised on the Hall 8 fixtures.
// The caller supplies its trusted Historical Assets reader and key registrar.
import {createHash} from 'node:crypto';
import {chunks} from './iff.js';
const families = new Map([
  ['h_simple_bump',         ['none',false,false]],
  ['h_color2_specmap_bump_aniso',['normal',true,false]],
  ['h_specmap_bump',        ['main',false,false]],
  ['h_color2_bump',         ['none',true,false]],
  ['h_color2_specmap_bump', ['normal',true,false]],
  ['h_specmap_cbmp',        ['main',false,true]],
  ['h_color2_specmap_cbmp', ['separate',true,true]]
]);
const text=b=>b.toString('latin1').split('\0')[0].replaceAll('\\','/').toLowerCase();
const texturePath=p=>/^texture\/[a-z0-9_/ -]+\.dds$/.test(p);
function matches(effect,name,tag,dual,mask){
  if(!effect)return false;
  const slots=['0NIAM','1'+tag];
  if(mask==='separate')slots.push('2CEPS');
  let baked,pass,vs,ps,first=false,seen=false;
  const bindings=[];
  chunks(effect,(t,b,f,sub)=>{
    if(sub){
      if(t==='PASS'){first=!seen;seen=true;}
      return;
    }
    if(t==='DATA' && f.join('/')==='EFCT/0001')baked=b[1];
    if(!first)return;
    if(t==='DATA' && f.at(-2)==='PASS' && f.at(-1)==='0009')pass=b;
    if(f.at(-1)==='PVSH')vs=text(b);
    if(t==='DATA' && f.at(-2)==='PPSH')ps=text(b.subarray(1));
    if(f.at(-1)==='PTXM' && b.length===5)bindings.push(b[0]+b.toString('ascii',1));
  });
  if(name==='a_envmask_specmap'){
    return baked===0&&vs==='vertex_program/a_envmask_spec_vs20_for_ps20.vsh'&&
      ps==='pixel_program/a_envmask_specmap_ps20.psh'&&bindings.join(',')==='0NIAM,1CEPS,2MVNE'&&
      pass?.[4]===1&&pass[5]===1&&pass[7]===0&&pass[11]===0;
  }
  const vsName=mask==='none'?'a_simple':'a_specmap';
  return baked===0 && vs==='vertex_program/'+vsName+'_bump_vs20_for_ps20.vsh' &&
    ps==='pixel_program/'+name+'_ps20.psh' && bindings.join(',')===slots.join(',') &&
    pass?.toString('ascii',18,22)==='NIAM' && (!dual||pass.toString('ascii',22,26)==='BEUH');
}

// The remaining three Historical field outfit sections use NIDX alone.
// Keep the pre-alpha two-mask material separate from a_specmap and the visor.
const verifiedPlain=new Set([
  '28614ed3a123495ab7da04d165b4c282563d003d755c63cb3f03c743f0caa43d', // Twi'lek mouth/eyes
  '8efa6d5386e0102e5d39411bbd314b3f812132ca4e8471b9c8d1adf25d302672', // teeth
  '558a9988af967914cd829c7c0ab40b828828530c90067dbdcc831f960ed00dd5'  // formal jacket trim
]);
const asBuffer=v=>{
  if(!(v instanceof Uint8Array))return undefined;
  try{return Buffer.isBuffer(v)?v:Buffer.from(v.buffer,v.byteOffset,v.byteLength);}
  catch{return undefined;}
};
const digest=b=>{b=asBuffer(b);return b && createHash('sha256').update(b).digest('hex');};

export function originalActorInfo(shader,read,register) {
  shader=asBuffer(shader);
  if(!shader || typeof read!=='function' || typeof register!=='function')return;
  try {
    const maps=new Map(),uv=new Map();
    let name,slot,mat,tag,invalid=false;
    chunks(shader,(t,b,f,sub)=>{
      if(sub)return;
      if(f.includes('TXM ')){
        if(t==='DATA')slot=b.toString('ascii',0,4);
        if(t==='NAME'){
          if(!slot||maps.has(slot))invalid=true;
          maps.set(slot,text(b));slot=undefined;
        }
      }else if(t==='NAME' && f.at(-2)==='SSHT'){
        if(name)invalid=true;
        name=text(b);
      }else if(t==='TAG ' && f.includes('MATS')){
        tag=b.toString('ascii',0,4);
      }else if(t==='MATL' && f.includes('MATS') && tag==='NIAM'){
        if(mat||b.length!==68)invalid=true;
        mat=b;
      }else if(t==='0000' && f.at(-1)==='TCSS'){
        if(b.length%5)invalid=true;
        for(let i=0;i+5<=b.length;i+=5){
          const key=b.toString('ascii',i,i+4);
          if(uv.has(key))invalid=true;
          uv.set(key,b[i+4]);
        }
      }
    });
    const family=/^effect\/(\w+)\.eft$/.exec(name)?.[1];
    if(invalid||!mat)return;
    const layered=family==='h_alpha_color2_envmask_specmap_prealpha';
    if(layered || family==='a_specmap'){
      if(!verifiedPlain.has(digest(shader)))return;
      const identity=layered?'1de0d5ad920929b383ff69387a26ed01822e36dc4385f0e5ee7cf17f214159e8':
        '8cda0bc8fc25d4950003eb8272ddcb52bea21262507c395d3ed375ad4d941496';
      if(digest(read(name))!==identity)return;
      const specMap=register(maps.get('CEPS')),hueMap=layered&&register(maps.get('BEUH'));
      if(!specMap || (layered&&!hueMap))return;
      const v=Array.from({length:17},(_,i)=>mat.readFloatLE(i*4));
      return {actor:{family,plain:true,exteriorOnly:true,specular:v.slice(13,16),power:v[16],
        specMap,...(layered&&{hueMap})}};
    }
    if(family==='a_envmask_specmap'){
      // MAIN.a doubles as SPEC.a on this pass. The ENVM filename is only
      // an editor placeholder. The active cell owns its environment map.
      if(uv.size!==1||uv.get('NIAM')!==0||maps.size!==3||!maps.has('MVNE')||
          !texturePath(maps.get('NIAM'))||maps.get('NIAM')!==maps.get('CEPS')||
          !matches(read(name),family))return;
      const v=Array.from({length:17},(_,i)=>mat.readFloatLE(i*4));
      if(!v.every(Number.isFinite)||v[16]<=0||v[16]>1024)return;
      return {actor:{family,mask:'main',envmask:true,exteriorOnly:true,
        specular:v.slice(13,16),power:v[16],emissive:v.slice(9,12)}};
    }
    if(!families.has(family))return;
    const [mask,dual,compressed]=families.get(family);
    const nib=compressed?'MRNC':'LMRN',normal=maps.get(nib),main=maps.get('NIAM'),spec=maps.get('CEPS');
    if(!texturePath(main)||!texturePath(normal)||main===normal||
      (mask==='separate' && (!texturePath(spec)||spec===normal||spec===main)))return;
    if(uv.get('NIAM')!==0||uv.get('LMRN')!==0||uv.get('3TOD')!==1)return;
    if(!matches(read(name),family,nib,dual,mask))return;
    const v=Array.from({length:17},(_,i)=>mat.readFloatLE(i*4));
    if(!v.every(Number.isFinite)||v[16]<0||v[16]>1024)return;
    const actor={family,mask,dual,compressed,specular:v.slice(13,16),power:v[16],emissive:v.slice(9,12)};
    // Additional Original armor paths are qualified for outdoor lighting.
    // Leave portal lighting unchanged until it is independently checked.
    if(family==='h_simple_bump'||family==='h_color2_specmap_bump_aniso')actor.exteriorOnly=true;
    const key=register(normal);
    if(!key)return;
    if(mask==='separate'){
      actor.specMap=register(spec);
      if(!actor.specMap)return;
    }
    return {actor,normal:key};
  }catch{return;}
}

// Environment-only sections have NIDX but no tangent stream. Preserve
// authored normals across UV splits and reflect the native Z coordinate.
export function originalEnvironmentNormals(fields,section,count){
  if(!fields||typeof fields!=='object'||!section||typeof section!=='object')return;
  const n=asBuffer(fields.NORM),idx=asBuffer(section.NIDX);
  if(!Number.isInteger(count)||count<=0||count>65535||
     !n||!idx||idx.length!==4*count||n.length%12)return;
  const normals=Buffer.alloc(count*3);
  for(let i=0;i<count;i++){
    const p=12*idx.readUInt32LE(i*4);
    if(p+12>n.length)return;
    const xyz=[n.readFloatLE(p),n.readFloatLE(p+4),-n.readFloatLE(p+8)];
    if(!(Math.abs(Math.hypot(...xyz)-1)<.01))return;
    xyz.forEach((v,j)=>normals.writeInt8(Math.max(-127,Math.min(127,Math.round(v*127))),3*i+j));
  }
  return normals.toString('base64');
}

// Historical opaque actor sections only, after the normal skinFrame failed.
// Native Vector::normalize leaves lengths below 1e-5 untouched. Such a
// tangent rounds to zero on all three signed-byte channels. Do not normalize
// it, reconstruct a direction from its neighbours, or alter the source data.
export function originalActorBasis(fields,section,count) {
  if(!fields||typeof fields!=='object'||!section||typeof section!=='object')return;
  const n=asBuffer(fields.NORM),t=asBuffer(fields.DOT3);
  const ni=asBuffer(section.NIDX),ti=asBuffer(section.DOT3),info=asBuffer(section.TXCI);
  if(!Number.isInteger(count)||count<1||count>65536||
     ![n,t,ni,ti,info].every(Boolean)||n.length%12||t.length<4||
     t.length!==4+16*t.readUInt32LE(0)||ni.length!==count*4||ti.length!==count*4||
     info.length!==8||info.readUInt32LE(0)!==1||info.readUInt32LE(4)!==2)return;
  const basis=Buffer.alloc(count*7);
  const snorm=x=>Math.max(-127,Math.min(127,Math.round(127*x)));
  let tiny=0;
  for(let i=0;i<count;i++){
    const a=12*ni.readUInt32LE(i*4),b=4+16*ti.readUInt32LE(i*4);
    if(a+12>n.length||b+16>t.length)return;
    const x=n.readFloatLE(a),y=n.readFloatLE(a+4),z=n.readFloatLE(a+8);
    const u=t.readFloatLE(b),v=t.readFloatLE(b+4),r=t.readFloatLE(b+8),w=t.readFloatLE(b+12);
    const len2=u*u+v*v+r*r;
    if(!(Math.abs(w)===1&&Math.abs(x*x+y*y+z*z-1)<.05&&Math.abs(x*u+y*v+z*r)<.1))return;
    if(len2<1e-10)tiny++;
    else if(!(Math.abs(len2-1)<.05))return;
    basis.set([snorm(x),snorm(y),snorm(-z),snorm(u),snorm(v),snorm(-r),-127*w],7*i);
  }
  // Leave ordinarily valid or fully collapsed sections to the existing path.
  if(tiny>0&&tiny<count)return basis.toString('base64');
}
