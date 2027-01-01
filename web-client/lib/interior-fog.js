// Native portal environments are a separate 13-column DTII/0001 table.
// Parse only the known layout. Audio and environment paths never leave the reader.
import {chunks} from './iff.js';

export const interiorTable = 'datatables/interior/interior.iff';

const fogNames=['Fog Enabled','Fog Density','Fog Color R','Fog Color G','Fog Color B'];
const u8Proto=Object.getPrototypeOf(Uint8Array.prototype);
const u8Tag=Object.getOwnPropertyDescriptor(u8Proto,Symbol.toStringTag).get;
const u8Buf=Object.getOwnPropertyDescriptor(u8Proto,'buffer').get;
const u8Off=Object.getOwnPropertyDescriptor(u8Proto,'byteOffset').get;
const u8Len=Object.getOwnPropertyDescriptor(u8Proto,'byteLength').get;
const abLen=Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'byteLength')?.get;
const abDetached=Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'detached')?.get;
function isDetached(buf){
  try{if(abLen?.call(buf)>=0)return !!abDetached?.call(buf);}catch{}
  return false;
}
function asBuffer(value){
  if(!ArrayBuffer.isView(value)||u8Tag.call(value)!=='Uint8Array')return;
  const buf=u8Buf.call(value);
  if(isDetached(buf))return;
  try{return Buffer.from(buf,u8Off.call(value),u8Len.call(value));}catch{return;}
}

export function readInteriorFog(table) {
  const raw=asBuffer(table);
  if(!raw||raw.length<32||raw.length>2*1024*1024)return;
  try{
    const fields=new Map();
    chunks(raw,(tag,b,p,form)=>{
      if(form)return;
      if(p.join('/')!=='DTII/0001'||fields.has(tag))throw Error('Layout');
      fields.set(tag,b);
    });
    const cols=fields.get('COLS'),types=fields.get('TYPE'),rows=fields.get('ROWS');
    if(!cols||!types||!rows||cols.length<4||rows.length<4||cols.readUInt32LE(0)!==13)return;
    const names=cols.toString('latin1',4).split('\0'), desc=types.toString('latin1').split('\0');
    if(names.length!==14||desc.length!==14||names[13]!==''||desc[13]!==''||
       names[0]!=='PobName'||names[1]!=='Cell Name'||
       !fogNames.every((v,i)=>names[6+i]===v)||
       desc.slice(0,13).map(v=>v[0]).join('')!=='ssssssIffffse')return;
    // One integer and four floats precede the path in the shipped table.
    // Retain the padded fog-only layout for older abbreviated tables.
    const named=names[11]==='Environment Map (dds)' && names[12]==='Room Type';
    const tailBytes=named?20:24;
    const count=rows.readUInt32LE(0);
    if(count>4096||4+count*(tailBytes+11)>rows.length)return;
    let at=4;
    function string(){
      const end=rows.indexOf(0,at);
      if(end<at||end-at>1024)throw Error('Missing string');
      const value=rows.toString('latin1',at,end);at=end+1;return value;
    }
    const blocks=new Map();
    for(let i=0;i<count;i++){
      const building=string(),cell=string();
      for(let j=0;j<4;j++)string();
      if(at+tailBytes>rows.length)return;
      const flag=rows.readInt32LE(at),density=rows.readFloatLE(at+4);
      const color=[8,12,16].map(n=>rows.readFloatLE(at+n));
      if((flag!==0&&flag!==1)||!Number.isFinite(density)||density<0||!color.every(Number.isFinite))return;
      at+=tailBytes;
      const path=string().replaceAll('\\','/').toLowerCase();
      if(at+4>rows.length)return;
      at+=4;
      const environment=named&&/^texture\/env_[a-z0-9_]+\.dds$/.test(path)?path:undefined;
      const key=building+'\0'+cell;
      if(!blocks.has(key))blocks.set(key,{enabled:!!flag,density,color,environment});
    }
    if(at!==rows.length)return;
    return (ref,cell,register)=>{
      const pob=typeof ref==='string' && ref.replaceAll('\\','/').split('/').at(-1).replace(/\.pob$/i,'');
      if(!pob||typeof cell!=='string')return;
      const fog=blocks.get(pob+'\0'+cell)??blocks.get(pob+'\0default')??blocks.get('default\0default');
      if(!fog)return;
      const {enabled,density,color,environment}=fog;
      const id=environment && typeof register==='function' ? register(environment) : undefined;
      return {enabled,density,color:color.slice(),...(id && {environment:id})};
    };
  }catch{return;}
}
