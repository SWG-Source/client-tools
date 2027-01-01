import { originalActorBasis, originalEnvironmentNormals } from './original-actor.js';
import { skinFrame } from './tangent-frame.js';
import { chunks } from './iff.js';

const asBuffer = value => {
  if (!value || !(value instanceof Uint8Array)) return undefined;
  try {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  } catch { return undefined; }
};
const strings = b => asBuffer(b)?.toString('latin1').toLowerCase().split('\0').filter(Boolean) || [];
const refs = (file, pattern) => asBuffer(file)?.toString('latin1').replaceAll('\\','/').toLowerCase().match(pattern) || [];
const quat = (b,i) => [-b.readFloatLE(i+4),-b.readFloatLE(i+8),b.readFloatLE(i+12),b.readFloatLE(i)];

// Keep the highest detail SKTM in a skeleton LOD. Mirror Z once, just as
// the renderer does for positions. Files store rotations in WXYZ order.
export function skeleton(file) {
  file = asBuffer(file);
  if (!file) return [];
  const fields = Object.create(null);
  chunks(file, (tag,b,p,form) => {
    if (!form && p.includes('SKTM')) fields[tag] ??= b;
  });
  const { NAME, PRNT, BPTR, BPRO, RPRE, RPST } = fields;
  const names = strings(NAME);
  if (!names.length || names.length > 255 || ![PRNT,BPTR,BPRO,RPRE,RPST].every(Boolean)) return [];
  if (PRNT.length < names.length * 4 || BPTR.length < names.length * 12 ||
      BPRO.length < names.length * 16 || RPRE.length < names.length * 16 || RPST.length < names.length * 16) return [];
  return names.map((name,i) => {
    const p=i*12, q=i*16;
    const parent=PRNT.readInt32LE(i*4);
    if (parent >= i || parent < -1) throw Error('Invalid skeleton hierarchy');
    return {name, parent, t:[BPTR.readFloatLE(p),BPTR.readFloatLE(p+4),-BPTR.readFloatLE(p+8)],
      pre:quat(RPRE,q), post:quat(RPST,q), bind:quat(BPRO,q)};
  });
}

// CKAT stores three signed displacements from channel-specific midpoints.
// X and Y have 11 bits each, Z has 10. W is always nonnegative.
function component(format, raw, sign) {
  for (let count=1;count<=64;count*=2) {
    const first=256-2*count;
    if (format < first || format >= first+count) continue;
    const step=2/(count+1);
    return -1+(format-first+1)*step + (raw&sign ? -1 : 1)*(raw&(sign-1))*step/(sign-1);
  }
  throw Error('Invalid rotation precision');
}
function unpack(formats, value) {
  const x=component(formats[0],value>>>21,1024);
  const y=component(formats[1],value>>>10,1024);
  const z=component(formats[2],value,512);
  return [-x,-y,z,Math.sqrt(Math.max(0,1-x*x-y*y-z*z))];
}

// Retain sparse joint keys. Locomotion displacement belongs to the server,
// so the separate LOCT path supplies a stride speed only.
export function animation(file, joints) {
  file = asBuffer(file);
  if (!file || file.length < 12 || file.toString('ascii',8,12)!=='CKAT' || !Array.isArray(joints)) return;
  const bones=new Map();
  for(let i=0;i<joints.length;i++){
    const name=joints[i]?.name;
    if(typeof name==='string')bones.set(name,i);
  }
  const tracks=[], rotations=[], translations=[], channels=[];
  let fps, duration, speed, staticRot, staticPos;
  chunks(file,(tag,b,p,form)=>{
    if(form)return;
    if(tag==='INFO' && p.length===2 && b.length>=6){
      fps=b.readFloatLE();
      duration=fps>0 && Number.isFinite(fps) ? b.readUInt16LE(4)/fps : NaN;
    }
    if(tag==='XFIN'){
      const at=b.indexOf(0)+1;
      if(at>0 && at+10<=b.length){
        const bone=bones.get(b.toString('latin1',0,at-1).toLowerCase());
        if(bone!=null)channels.push({bone,animated:b[at],index:b.readUInt16LE(at+1),
          mask:b[at+3],axes:[0,1,2].map(k=>b.readUInt16LE(at+4+k*2))});
      }
    }
    if(tag==='SROT')staticRot=b;
    if(tag==='STRN')staticPos=b;
    if(tag==='QCHN' && p.includes('AROT'))rotations.push(b);
    if(tag==='CHNL' && p.includes('ATRN'))translations.push(b);
    if(tag==='LOCT' && b.length>=4){
      const v=b.readFloatLE();
      if(Number.isFinite(v))speed=v;
    }
  });
  if(!Number.isFinite(fps) || fps<=0 || !Number.isFinite(duration) || duration<=0 || !channels.length)return;
  for(const {bone,animated,index,mask,axes} of channels){
    const times=[],values=[],offsets=[];
    if(animated){
      const b=rotations[index];
      if(!b || b.length<2)continue;
      const count=b.readUInt16LE();
      if(5+count*6>b.length)continue;
      for(let i=0;i<count;i++){
        times.push(b.readUInt16LE(5+i*6)/fps);
        values.push(...unpack(b.subarray(2,5),b.readUInt32LE(7+i*6)));
      }
    }else{
      const at=index*7;
      if(!staticRot || at+7>staticRot.length)continue;
      times.push(0);
      values.push(...unpack(staticRot.subarray(at,at+3),staticRot.readUInt32LE(at+3)));
    }
    for(let axis=0;axis<3;axis++){
      const sign=axis===2?-1:1, id=axes[axis];
      if(mask & (8<<axis)){
        const t=[],v=[],b=translations[id];
        if(!b || b.length<2)continue;
        const count=b.readUInt16LE();
        if(2+6*count>b.length)continue;
        for(let k=0;k<count;k++){
          const val=b.readFloatLE(4+6*k);
          if(!Number.isFinite(val))continue;
          t.push(b.readUInt16LE(2+6*k)/fps);
          v.push(sign*val);
        }
        if(t.length)offsets.push({axis,t,v});
      }else{
        if(!staticPos || id*4+4>staticPos.length)continue;
        const amount=sign*staticPos.readFloatLE(id*4);
        if(amount && Number.isFinite(amount))offsets.push({axis,t:[0],v:[amount]});
      }
    }
    tracks.push({bone,times,values,offsets});
  }
  return {duration,speed,tracks};
}

function clips(read, rig, joints, female) {
  // The Ithorian SAT has its own skeleton but references the all_m LAT.
  if(rig==='ithorian')rig='all_b';
  const human=rig==='all_b';
  const find = candidates => {
    for(const name of candidates){
      const data=read('appearance/animation/'+rig+'_'+name+'.ans');
      if(!data)continue;
      try {
        const clip=animation(data,joints);
        if(clip)return clip;
      } catch { /* A missing or unsupported clip does not invalidate the mesh. */ }
    }
  };
  return {
    idle:find(human?['idl_standing_idle1','idl_breathe_normally']:['idl_stand_breathe','idl_float','idl_stand','idl_stand_combat','idl_idle','idl_look']),
    walk:find(human?[female?'loc_walk_female':'loc_walk_male']:['loc_walk','cbt_ranged_walk_ready_idle']),
    run:find(['loc_run','cbt_ranged_run_ready_idle']),
  };
}

// Transform weights are indexed by positions, while each material may
// duplicate a position at a UV seam. Remap its local skeleton by joint name.
function skinWeights(fields,joints) {
  const {XFNM,TWHD,TWDT}=fields;
  if(!joints.length||!XFNM||!TWHD||!TWDT||TWHD.length%4)return;
  const index=new Map(joints.map(({name},i)=>[name,i]));
  const fallback=index.get('head')??0;
  const bones=strings(XFNM).map(name=>index.get(name)??fallback);
  const weights=Buffer.alloc(TWHD.length*2);
  let pos=0;
  for(let i=0;i<TWHD.length;i+=4){
    const pairs=[],n=TWHD.readUInt32LE(i);
    if(pos+n*8>TWDT.length)return;
    for(let k=0;k<n;k++,pos+=8){
      const value=TWDT.readFloatLE(pos+4);
      if(Number.isFinite(value) && value>0)pairs.push([bones[TWDT.readUInt32LE(pos)]??fallback,value]);
    }
    if(!pairs.length)pairs.push([0,1]);
    pairs.sort((a,b)=>b[1]-a[1]);
    const total=pairs.slice(0,4).reduce((sum,p)=>sum+p[1],0);
    if(!Number.isFinite(total) || total<=0)continue;
    let left=255;
    for(let k=0;k<Math.min(4,pairs.length);k++){
      weights[2*i+k]=pairs[k][0];
      const w=k===Math.min(3,pairs.length-1)?left:Math.min(left,Math.round(255*pairs[k][1]/total));
      weights[2*i+k+4]=w;
      left-=w;
    }
  }
  return weights;
}

function zones(fields) {
  const names=strings(fields['OZN ']), table=fields['OZC '], covers=fields['ZTO '];
  const filters=[], hides=[];
  for(let i=0;table && i+2<=table.length;){
    const count=table.readUInt16LE(i), group=[];
    i+=2;
    if(i+count*2>table.length)break;
    for(let j=0;j<count;j++,i+=2)group.push(names[table.readUInt16LE(i)]);
    filters.push(group);
  }
  for(let i=0;covers && i+2<=covers.length;i+=2)hides.push(names[covers.readUInt16LE(i)]);
  return {filters,hides};
}

// Decode the installation's variable IDs once for this actor. Shader slots
// use separate private (wearable) and shared owner (body) namespaces.
export function customizationNames(data) {
  const names=new Map();
  data=asBuffer(data);
  if(data)chunks(data,(tag,b)=>{
    if(tag!=='DATA')return;
    for(let i=0;i+2<b.length;){
      const end=b.indexOf(0,i+2);
      if(end<0)break;
      names.set(b.readUInt16LE(i),b.toString('latin1',i+2,end).toLowerCase());
      i=end+1;
    }
  });
  return names;
}

function namedValues(names,values) {
  const result=Object.create(null);
  if(!values || typeof values!=='object')return result;
  for(const [id,value] of Object.entries(values)){
    const key=names.get(Number(id));
    if(key)result[key]=value;
  }
  return result;
}

function npcClothes(data,owner,meshes) {
  if(!data)return;
  let clothing;
  chunks(data,(tag,b,parents,form)=>{
    if(tag==='WEAR'&&form)clothing={};
    if(tag==='MESH'&&parents.includes('WEAR')){
      for(const path of meshRefs(b))meshes.set(path,clothing);
    }
    const target=tag==='WCSI'?clothing:tag==='CSSI'?owner:null;
    if(target&&b.length>=5){
      const key=strings(b)[0];
      if(key?.startsWith('/'))target[key]=b.readInt32LE(b.length-4);
    }
  });
}

// RIFF PAL entries contain RGB and a flags byte, not RGBA.
export function paletteColor(palette,index) {
  palette=asBuffer(palette);
  if(!palette||palette.length<24||palette.toString('ascii',0,4)!=='RIFF'||palette.toString('ascii',8,16)!=='PAL data'||
     !Number.isInteger(index)||index<0||index>=palette.readUInt16LE(22)||28+index*4>palette.length)return;
  return palette.readUIntBE(24+index*4,3);
}

function materialColor(read,shader,values) {
  const colors={};
  if(shader)chunks(shader,(tag,b)=>{
    if(tag!=='PAL ' || b.length<11)return;
    const end=b.indexOf(0);
    if(end<1 || end+7>=b.length)return;
    const key=(b[end+1]?'/private/':'/shared_owner/')+b.toString('latin1',0,end);
    const slot=b.toString('ascii',end+2,end+6);
    const path=strings(b.subarray(end+6))[0];
    const palette=read(path);
    const color=paletteColor(palette,values && typeof values==='object' ? values[key] : undefined)??paletteColor(palette,b.readInt32LE(b.length-4));
    if(color!=null)colors[slot]=color;
  });
  return {color:colors.NIAM,secondary:colors.BEUH};
}

function morph(fields,b,values) {
  let weight=0;
  const safeValues=values && typeof values==='object' ? values : {};
  chunks(b,(tag,bytes)=>{
    if(tag==='INFO' && bytes.length>8){
      const name=strings(bytes.subarray(8))[0];
      const raw=name ? (safeValues['/shared_owner/'+name]??safeValues['/private/'+name]??0) : 0;
      weight=Number.isFinite(raw) ? Math.max(0,Math.min(255,raw))/255 : 0;
    }
    if(tag!=='POSN' || !weight || !fields.POSN)return;
    // Apply sparse position deltas before building the GPU skin buffers.
    // Keep the original file bytes immutable even when reused for another actor.
    if(!fields.blended){fields.POSN=Buffer.from(fields.POSN);fields.blended=true;}
    for(let i=0;i+16<=bytes.length;i+=16){
      const offset=12*bytes.readUInt32LE(i);
      if(offset+12>fields.POSN.length)continue;
      for(let k=0;k<12;k+=4){
        const next=fields.POSN.readFloatLE(offset+k)+weight*bytes.readFloatLE(i+4+k);
        if(Number.isFinite(next))fields.POSN.writeFloatLE(next,offset+k);
      }
    }
  });
}

function readMesh(file,values={}) {
  const fields={},sections=[];
  chunks(file,(tag,b,p,form)=>{
    if(tag==='BLTS')return;
    if(tag==='BLT ' && form){morph(fields,b,values);return false;}
    if(p.length!==2)return;
    if(!form)fields[tag]=b;
    if(tag==='PSDT')sections.push(b);
    return false;
  });
  const info=fields.INFO;
  return {fields,sections,values,layer:info?.length>=44?info.readInt16LE(42):0,...zones(fields)};
}

// Only the final shader variant identifies an alpha-tested material.
// Matching "_ha" anywhere also classified "_hand_hcsc21" as transparent.
// Its diffuse alpha is a dye mask, so that erased every hand pixel.
const usesCutout = name => /_(?:a[18](?:simple)?|h(?:a|sa)[abcefsp]*\d+)\.sht$|eyelash/.test(name);

// Legacy filename hints mistake HSA (opaque anisotropic shine) for an
// alpha pass. Only override them for hair with a matching desktop pass.
// The Rodian wrap also uses MAIN.a, but as an ordered two-color dye.
function opaqueHair(read,shader,name,material){
  if(!shader || !Number.isInteger(material.color))return false;
  const wrap=name==='shader/rod_f_wrap_hac14.sht';
  if(!wrap && !/^shader\/[a-z0-9_]+_hair[a-z0-9_]*_hsa15\.sht$/.test(name))return false;
  if(wrap!==Number.isInteger(material.secondary))return false;
  const family=wrap?'h_color2':'h_specmap_aniso';
  const path='effect/'+family+'.eft';
  const text=b=>strings(b)[0]?.replaceAll('\\','/');
  try{
    let slot,effect,uv,invalid=false;
    const maps=new Map();
    chunks(shader,(tag,b,p,form)=>{
      if(form)return;
      if(p.includes('TXM ')){
        if(tag==='DATA')slot=b.toString('ascii',0,4);
        if(tag==='NAME'){
          if(!slot||maps.has(slot))invalid=true;
          maps.set(slot,text(b));slot=undefined;
        }
      }else if(tag==='NAME' && p.at(-2)==='SSHT'){
        if(effect)invalid=true;
        effect=text(b);
      }else if(tag==='0000' && p.at(-1)==='TCSS'){
        if(uv)invalid=true;
        uv=b;
      }
    });
    if(invalid || effect!==path || uv?.length!==5 || uv.toString('ascii',0,4)!=='NIAM' || uv[4]!==0 ||
       maps.size!==(wrap?1:3) || !maps.has('NIAM') || (!wrap&&(!maps.has('CEPS')||!maps.has('PUKL'))) ||
       [...maps.values()].some(v=>!/^texture\/[a-z0-9_]+\.dds$/.test(v)) ||
       (wrap && maps.get('NIAM')!=='texture/rod_f_wrap_hue.dds'))return false;
    const file=read(path);
    if(!file)return false;
    let impl=0,passes=0,state,program;
    const bindings=[];
    chunks(file,(tag,b,p,form)=>{
      if(form&&tag==='IMPL')impl++;
      if(impl!==1)return;
      if(form&&tag==='PASS')passes++;
      if(form)return;
      if(tag==='DATA' && p.at(-2)==='PASS' && p.at(-1)==='0009'){
        if(state)invalid=true;
        state=b;
      }else if(tag==='DATA' && p.at(-2)==='PPSH'){
        if(program)invalid=true;
        program=text(b.subarray(1));
      }else if(p.at(-1)==='PTXM' && b.length===5)bindings.push(b[0]+b.toString('ascii',1));
    });
    return !invalid && passes===1 && state?.length===56 && state[4]===1 && state[5]===1 &&
      state[7]===0 && state[11]===0 && state[17]===15 &&
      state.toString('ascii',18,wrap?26:22)===(wrap?'NIAMBEUH':'NIAM') &&
      program===(wrap?'pixel_program/h_color2_pp_ps20.psh':'pixel_program/h_specmap_aniso_ps20.psh') &&
      bindings.join(',')===(wrap?'0NIAM':'0NIAM,1CEPS,2PUKL');
  }catch{return false;}
}

function materialParts(piece,texture,joints,covered) {
  const {fields,sections,filters}=piece,positions=fields.POSN;
  if (!positions)return [];
  const weights=skinWeights(fields,joints),parts=[];
  const skip=filters.map(set=>set.length>0&&set.every(name=>covered.has(name)));
  for(const section of sections){
    let name,indices,uv;
    const basisFields={};
    chunks(section,(t,b)=>{
      if(t==='NAME')name=strings(b)[0];
      if(t==='PIDX')indices=b;
      if(t==='NIDX' || t==='DOT3' || t==='TXCI')basisFields[t]=b;
      if(t==='TCSD')uv??=b;
      if(!['ITL ','OITL'].includes(t) || !indices || indices.length<4 || b.length<4 || !name || !uv)return;
      const count=indices.readUInt32LE(), triangles=b.readUInt32LE(), stride=t==='ITL '?12:14;
      if(count>65535 || indices.length<count*4+4 || uv.length<count*8 ||
         !triangles || b.length!==triangles*stride+4)return;
      const faces=Buffer.alloc(triangles*6);
      let len=0;
      for(let i=0;i<triangles;i++){
        const start=4+i*stride;
        if(stride===14 && skip[b.readInt16LE(start)])continue;
        for(let k=0;k<3;k++){
          const index=b.readUInt32LE(start+stride-12+4*k);
          if(index>=count)return;
          faces.writeUInt16LE(index,len);
          len+=2;
        }
      }
      if(!len)return;
      const vertices=Buffer.alloc(count*24),skin=weights&&Buffer.alloc(count*8);
      for(let i=0;i<count;i++){
        const id=indices.readUInt32LE(4+i*4);
        if(id*12+12>positions.length || (weights && id*8+8>weights.length))return;
        positions.copy(vertices,i*24,id*12,id*12+12);
        uv.copy(vertices,i*24+12,i*8,i*8+8);
        vertices.writeUInt32LE(0xff696969,i*24+20);
        if(weights)weights.copy(skin,i*8,id*8,id*8+8);
      }
      const material=texture(name,piece.values);
      if(material?.actor?.envmask || material?.actor?.plain){
        const normals=skin&&!usesCutout(name)&&uv.length===count*8&&
          originalEnvironmentNormals(fields,basisFields,count);
        if(normals)material.basis=normals;
        else delete material.actor;
      }else if(material?.normal){
        const basis=skin && !usesCutout(name) && uv.length===count*8 &&
          (skinFrame(fields,basisFields,count) || (material.actor && originalActorBasis(fields,basisFields,count)));
        if(basis)material.basis=basis;
        else { delete material.normal; delete material.actor; }
      }
      parts.push({v:vertices.toString('base64'),i:faces.subarray(0,len).toString('base64'),
        skin:skin?.toString('base64'),...(typeof material==='object'?material:{texture:material}),
        lit:true,cutout:material?.cutout ?? usesCutout(name)});
    });
  }
  return parts;
}

export function skinParts(file,texture,joints=[]) {
  file=asBuffer(file);
  if(!file)return [];
  return materialParts(readMesh(file),name=>texture(name),joints,new Set());
}

// Higher occlusion layers hide matching triangles only on lower layers.
// Two pieces on the same layer (e.g. separate armor plates) coexist.
export function layeredParts(pieces,texture,joints) {
  const parts=[],covered=new Set();
  let layer,previous=[];
  for(const piece of [...pieces].sort((a,b)=>b.layer-a.layer)){
    if(piece.layer!==layer){
      for(const zone of previous)covered.add(zone);
      layer=piece.layer;
      previous=[];
    }
    parts.push(...materialParts(piece,texture,joints,covered));
    previous.push(...piece.hides);
  }
  return parts;
}

const meshRefs=file=>refs(file,/appearance\/mesh\/[\w./-]+\.(?:lmg|mgn)/g);
const appearance=file=>refs(file,/appearance\/[\w./-]+\.sat/g)[0];

function assemble(read,texture,sat,definition,wearables,customization){
  const base=read(sat);
  if(!base)return;
  const rigPath=refs(base,/appearance\/skeleton\/[\w./-]+\.skt/g)[0];
  const rig=rigPath?.split('/').pop().slice(0,-4);
  const joints=skeleton(read(rigPath));
  const female=/_f(?:_|\.)/.test(sat),sex=female?'f':'m';
  const ids=customizationNames(read('customization/customization_id_manager.iff'));
  const owner=namedValues(ids,customization);
  const meshes=new Map(meshRefs(base).map(path=>[path,owner]));
  const cdf=refs(definition,/clientdata\/[\w./-]+\.cdf/g)[0];
  if(cdf)npcClothes(read(cdf),owner,meshes);
  for(const wearable of wearables){
    const path=appearance(read(wearable.template||wearable));
    if(!path)continue;
    const fitted=path.replace(/_[mf]\.sat$/,'_'+sex+'.sat');
    const values=namedValues(ids,wearable.values);
    for(const ref of meshRefs(read(fitted)||read(path)))meshes.set(ref,values);
  }
  const pieces=[];
  const shared=Object.fromEntries(Object.entries(owner).filter(([k])=>k.startsWith('/shared_owner/')));
  const add=(ref,settings={})=>{
    const file=ref.endsWith('.mgn')?ref:refs(read(ref),/appearance\/mesh\/[\w./-]+\.mgn/g)[0];
    if(!file)return;
    const mesh=asBuffer(read(file));
    if(!mesh || mesh.length<12 || mesh.toString('ascii',8,12)!=='SKMG')return;
    const piece=readMesh(mesh,{...shared,...settings});
    if(piece.sections.length)pieces.push(piece);
  };
  for(const [ref,settings] of meshes)add(ref,settings);
  if(!pieces.length)return;
  // A partial outfit can arrive before the containment messages. Fill
  // missing slots with fitted pieces from this installation.
  if(['all_b','ithorian'].includes(rig) && [...meshes.keys()].some(ref=>/_body\.lmg$/.test(ref))){
    const hidden=new Set(pieces.flatMap(p=>p.hides));
    const wookiee=sat.includes('/wke_'), ithorian=rig==='ithorian';
    const top=wookiee?'wke_shirt_s02':ithorian?'ith_shirt_s01':'shirt_s38';
    const bottom=wookiee?'wke_skirt_s01':ithorian?'ith_pants_s05':'pants_s21';
    const outfit=slot=>add('appearance/mesh/'+slot+'_'+sex+'.lmg');
    if(!hidden.has('chest'))outfit(top);
    if(!hidden.has('waist_f'))outfit(bottom);
    if(!hidden.has('l_foot') && !wookiee && !ithorian && !sat.includes('/trn_'))outfit('boots_s03');
  }
  // OPST shaders on wearables borrow a material from the underlying body.
  const skin=sat.split('/').pop().slice(0,-4);
  const resolve=(name,values)=>{
    const slot=name.match(/^shader\/skin_(\w+)\.sht$/)?.[1];
    if(slot)name='shader/'+skin+'_'+slot+'.sht';
    let shader=read(name);
    if(slot && !shader)shader=read('shader/'+skin+'_head.sht')||read('shader/hum_'+sex+'_body.sht');
    const material=materialColor(read,shader,values);
    if(material.color==null && /_face\.sht$/.test(name)){
      const head=read('shader/'+skin+'_head.sht')||read('shader/'+skin+'_skull.sht');
      material.color=materialColor(read,head,values).color;
    }
    if(usesCutout(name) && opaqueHair(read,shader,name,material)){
      if(material.secondary!=null)material.mainFirst=true;
      return {texture:texture(name,shader),...material,cutout:false};
    }
    return {texture:texture(name,shader),...material,...texture.actor?.(shader)};
  };
  const parts=layeredParts(pieces,resolve,joints);
  return {parts,joints,clips:joints.length?clips(read,rig,joints,female):{}};
}


export function characterModel(read,texture,template,wearables=[],customization) {
  const source=read, cache=new Map();
  read=name=>{
    if(!name)return;
    if(!cache.has(name))cache.set(name,asBuffer(source(name)));
    return cache.get(name);
  };
  wearables=Array.isArray(wearables)?wearables:[];
  const definition=typeof template==='string' && template ? read(template) : undefined;
  const sat=appearance(definition);
  if(sat){
    try {
      const model=assemble(read,texture,sat,definition,wearables,customization);
      if(model?.parts.length)return model;
    } catch {
      // Some client builds use older chunk layouts. Retry the base outfit
      // before falling back to a known local species.
      if(wearables.length){
        try {
          const base=assemble(read,texture,sat,definition,[],customization);
          if(base?.parts.length)return base;
        } catch {}
      }
    }
  }
  const fallback=typeof template==='string' && /droid|bot_/.test(template)?'dz70':typeof template==='string' && /female/.test(template)?'hum_f':'hum_m';
  return assemble(read,texture,'appearance/'+fallback+'.sat',null,[]);
}
