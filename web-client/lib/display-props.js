import { createHash } from 'node:crypto';
import { chunks } from './iff.js';
import { propFrame } from './tangent-frame.js';

// The uncolored station shell, control panel and chest use ordinary materials.
// The two screens switch MAIN on the existing full-emission shader.
const surfaces=new Map([
  ['shader/ksk_metl_decal_asb14.sht','ksk_metl_decal'],
  ['shader/ksk_metl_decal_bank_asb14.sht','ksk_metl_decal_bank'],
  ['shader/ksk_metl_keybrd_asb14.sht','ksk_metl_keybrd'],
  ['shader/frn_all_tech_chest_s01.sht','frn_all_tech_chest_s01'],
]);
const displays=new Map([
  ['shader/anim_bank_terminal.sht',['anim_bank_terminal',1]],
  ['shader/anim_bank_side_screen.sht',['anim_bank_side_screen',0]],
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
const path=b=>b.toString('latin1').split('\0')[0].replaceAll('\\','/').toLowerCase();

// These stock PP2 (emissive PP1.1) effects were checked against the mounted
// shader programs. Other bindings and unrelated content use normal fallback.
const originalEffects=new Map([
  ['a_specmap_bump','04bf768b2ae4171ab91284edc28029043a6c27b3427c8149cb0b692666c4945c'],
  ['a_envmask_spec','54aed47a52e0bc03af9ff81cffa0b8b7fbabb0373a28a86c0a3bf6488305f839'],
  ['a_envmask_specmap','b0dd6472453c03920a7b91155877d2ad99c7fb47fff5a4f14e1b44dfd1dd6daf'],
  ['a_emis_full','ed7d095f8d6659743fc8adfac410c58a32d38f4ecc7fe84530897f6ebde936f9']
]);
function originalEffect(read,role) {
  const bytes=asBuffer(read('effect/'+role+'.eft'));
  return !!bytes && createHash('sha256').update(bytes).digest('hex')===originalEffects.get(role);
}

function display(read,register,shader,[name,first]){
  const frames=[];
  let template,count,seconds,valid=true;
  try{
    chunks(shader,(tag,b,p,form)=>{
      if(form || p[0]!=='SWTS' || p[1]!=='0000')return;
      if(tag==='NAME' && p.length===2){
        if(template!==undefined)valid=false;
        template=path(b);
      }else if(tag==='0000' && p[2]==='DTST' && b.length===8){
        if(count!==undefined)valid=false;
        count=b.readInt32LE();seconds=b.readFloatLE(4);
      }else if(tag==='TEXT' && p.length===2 && b.length>=4 && b.toString('latin1',0,4)==='NIAM'){
        if(frames.length>=8){valid=false;return;}
        const expected='texture/'+name+'_0'+(first+frames.length)+'.dds';
        if(path(b.subarray(4))!==expected)valid=false;
        frames.push(expected);
      }else valid=false;
    });
  }catch{return;}
  if(!valid || template!=='shader/defaultemis.sht' || count!==8 || frames.length!==8 ||
      !(Number.isFinite(seconds) && Math.abs(seconds-0.1)<0.00001))return;
  const base=asBuffer(read(template));
  if(!base)return;
  let effect;
  try{
    chunks(base,(tag,b,p)=>{
      if(tag==='NAME' && p.at(-2)==='SSHT')effect=path(b);
    });
  }catch{return;}
  if(effect!=='effect/a_emis_full.eft' || !originalEffect(read,'a_emis_full'))return;
  const keys=frames.map(name=>register(name));
  return {texture:keys[0],screen:{keys,seconds}};
}

function surface(read,register,shader,atlas,vertices,count,flags) {
  const ballot=atlas==='eqp_mun_ballot_base';
  const terminal=!ballot && atlas!=='frn_all_tech_chest_s01';
  if(flags!==(terminal?0xd205:0x1105))return;
  const uv=new Map(),maps=new Map();
  let effect,slot,material,valid=true;
  try{
    chunks(shader,(tag,b,p,form)=>{
      if(form)return;
      if(p.at(-1)==='TCSS' && tag==='0000'){
        if(b.length%5)valid=false;
        for(let i=0;i+5<=b.length;i+=5){
          const channel=b.toString('latin1',i,i+4);
          if(uv.has(channel))valid=false;
          uv.set(channel,b[i+4]);
        }
      }else if(p.includes('TXM ')){
        if(tag==='DATA'){
          if(b.length<4){valid=false;return;}
          slot=b.toString('latin1',0,4);
        }
        if(tag==='NAME'){
          if(!slot || maps.has(slot))valid=false;
          maps.set(slot,path(b));slot=undefined;
        }
      }else if(tag==='NAME' && p.at(-2)==='SSHT'){
        if(effect)valid=false;
        effect=path(b);
      }else if(tag==='MATL' && p.includes('MATS')){
        if(material || b.length!==68)valid=false;
        else material=Array.from({length:17},(_,i)=>b.readFloatLE(i*4));
      }
    });
  }catch{return;}
  const stem='texture/'+atlas;
  if(!valid || !material || maps.get('NIAM')!==stem+'.dds' || uv.get('NIAM')!==0)return;
  if(terminal){
    if(effect!=='effect/a_specmap_bump.eft' || maps.get('LMRN')!==stem+'_n.dds' ||
       uv.get('LMRN')!==0 || uv.get('3TOD')!==1)return;
  }else if(ballot){
    if(effect!=='effect/a_envmask_specmap.eft' || maps.get('MVNE')!=='texture/env_theed.dds' ||
       maps.get('CEPS')!==maps.get('NIAM'))return;
  }else if(effect!=='effect/a_envmask_spec.eft' || maps.get('MVNE')!=='texture/env_jabbapalace.dds')return;
  // MATL carries ambient, diffuse, emission and specular in A,R,G,B order.
  const specular=material.slice(13,16),power=material[16];
  if(!material.slice(0,8).every(x=>x===1) || !material.slice(8,12).every(x=>x===0) ||
      !specular.every(x=>x>=0 && x<=1) || !(power>=1 && power<=128))return;
  const basis=propFrame(vertices,count,terminal);
  if(!basis)return;
  const family=terminal?'a_specmap_bump':ballot?'a_envmask_specmap':'a_envmask_spec';
  if(!originalEffect(read,family))return;
  // ENVM is a global cell slot. The static shader holds a placeholder.
  return {basis,cellProp:{family,terminal,specular,power},
    ...(terminal && {normal:register(maps.get('LMRN'))})};
}

export function displayProp(read,register,name,vertices,count,flags) {
  if(typeof read!=='function' || typeof register!=='function' ||
     !Number.isInteger(count) || count<1 || count>65535)return;
  const surfaceName=name==='shader/eqp_mun_ballot_box_base.sht'
    ? 'eqp_mun_ballot_base' : surfaces.get(name);
  if(!displays.has(name) && !surfaceName)return;
  const shader=asBuffer(read(name));
  vertices=asBuffer(vertices);
  if(!shader || !vertices)return;
  if(displays.has(name)){
    if(flags===0x1105 && vertices.length===32*count)return display(read,register,shader,displays.get(name));
    return;
  }
  return surface(read,register,shader,surfaceName,vertices,count,flags);
}
