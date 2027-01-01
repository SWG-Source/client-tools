import {createHash} from 'node:crypto';
import { chunks } from './iff.js';

// These are the stock prelit paths. A texture name or an _a1 suffix is
// insufficient to decide if the surface discards pixels or writes depth.
const passes = new Map([
  ['effect/c_simple.eft', ['simple','c_simple','a_simple']],
  ['effect/c_detail.eft', ['detail','tfcl_2uv','mul_mta']],
  ['effect/c_emismap.eft', ['lamp','tfcl','emismap']],
  ['effect/c_alpha.eft', ['alpha','tfcl','a_alpha']]
]);
const u8Proto=Object.getPrototypeOf(Uint8Array.prototype);
const u8Tag=Object.getOwnPropertyDescriptor(u8Proto,Symbol.toStringTag).get;
const u8Buf=Object.getOwnPropertyDescriptor(u8Proto,'buffer').get;
const u8Off=Object.getOwnPropertyDescriptor(u8Proto,'byteOffset').get;
const u8Len=Object.getOwnPropertyDescriptor(u8Proto,'byteLength').get;
const asBuffer=v=>{
  if(!ArrayBuffer.isView(v)||u8Tag.call(v)!=='Uint8Array')return undefined;
  try{return Buffer.from(u8Buf.call(v),u8Off.call(v),u8Len.call(v));}
  catch{return undefined;}
};
const nameOf=b=>b.toString('latin1').split('\0')[0].replaceAll('\\','/').toLowerCase();
const dds=name=>typeof name==='string' && /^texture\/[a-z0-9_./ -]+\.dds$/.test(name) && !name.includes('..');

function matchPass(effect,[kind,vertex,pixel]){
  let prelit,selected=false,seen=0,state,vs,ps;
  const samplers=[];
  effect=asBuffer(effect);
  if(!effect)return false;
  chunks(effect,(t,b,f,form)=>{
    if(form){
      if(t==='PASS')selected=seen++===0;
      return;
    }
    if(t==='DATA' && b.length>=2 && f.join('/')==='EFCT/0001')prelit=b[1];
    if(!selected)return;
    if(f.at(-2)==='PASS' && f.at(-1)===(kind==='alpha'?'0009':'0008') && t==='DATA')state=b;
    if(f.at(-1)==='PVSH')vs=nameOf(b);
    if(f.at(-2)==='PPSH' && t==='DATA' && b.length>=1)ps=nameOf(b.subarray(1));
    if(f.at(-1)==='PTXM' && b.length===5)samplers[b[0]]=b.toString('ascii',1);
  });
  const expected='NIAM'+(kind==='detail'?',ATED':'');
  if(prelit!==1 || !state || state.length<18 || vs!=='vertex_program/'+vertex+'.vsh' ||
     ps!=='pixel_program/'+pixel+'.psh' || samplers.join(',')!==expected)return false;
  const s=state;
  if(s[4]!==1 || s[6]!==3)return false;
  if(kind==='alpha')return s[5]===0 && s[7]===1 && s[9]===4 && s[10]===5 &&
    s[11]===1 && s[16]===4 && s[17]===7;
  return s[0]===0 && s[1]===1 && s[2]===0 && s[5]===1 && s[7]===0 && s[11]===0 && s[17]===15;
}

export function bakedSubset(shader,vertices,count,flags,read,register){
  shader=asBuffer(shader);vertices=asBuffer(vertices);
  if(!shader || !vertices || !(flags&8) || !Number.isInteger(count) || count<1 || count>65535 ||
     typeof read!=='function' || typeof register!=='function')return;
  try{
    let family,slot,material,reference;
    const maps=new Map(), uv=new Map();
    chunks(shader,(t,b,f,form)=>{
      if(form)return;
      if(t==='MATL')material=b;
      if(f.includes('TXM ')){
        if(t==='DATA'){
          if(b.length<4)throw Error('Invalid sampler slot');
          slot=b.toString('ascii',0,4);
        }
        if(t==='NAME'){
          if(!slot)throw Error('Missing sampler slot');
          maps.set(slot,nameOf(b));
          slot=undefined;
        }
      }else if(t==='NAME')family=nameOf(b);
      if(f.includes('TCSS') || f.includes('ARVS')){
        if(b.length%5)throw Error('Invalid sampler table');
        for(let i=0;i<b.length;i+=5){
          const tag=b.toString('ascii',i,i+4);
          if(f.includes('TCSS'))uv.set(tag,b[i+4]);
          else if(tag==='NIAM')reference=b[i+4];
        }
      }
    });
    const path=passes.get(family);
    if(!path || material?.length!==68 || ![9,10,11].every(i=>material.readFloatLE(4*i)===0) ||
       uv.get('NIAM')!==0 || !dds(maps.get('NIAM')) || !matchPass(read(family),path))return;
    const kind=path[0], paired=kind==='detail';
    const stride=paired?44:36;
    const format=paired?0x520d:0x110d;
    if(flags!==format || vertices.length!==count*stride)return;
    if(kind==='alpha' && !Number.isInteger(reference))return;
    const wall={kind};
    if(kind==='alpha')wall.threshold=reference;
    if(paired){
      if(uv.get('ATED')!==1 || !dds(maps.get('ATED')))return;
      const coords=Buffer.alloc(8*count);
      for(let i=0;i<count;i++){
        const offset=i*stride+36;
        if(!Number.isFinite(vertices.readFloatLE(offset)) || !Number.isFinite(vertices.readFloatLE(offset+4)))return;
        vertices.copy(coords,i*8,offset,offset+8);
      }
      wall.detail=register(maps.get('ATED'));
      if(!wall.detail)return;
      wall.uv=coords.toString('base64');
    }
    return {wall};
  }catch{return;}
}

// Meshes of a local tour use building coordinates.
// Check both the exact room lights and the ordered material list. A shared
// texture or a similar room name is insufficient for this path.
const digest=data=>{
  const buf=asBuffer(data);
  if(!buf)throw Error('Invalid digest input');
  return createHash('sha256').update(buf).digest('hex');
};
