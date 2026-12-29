import {readInteriorFog} from '../lib/interior-fog.js';
import assert from 'node:assert/strict';
import test from 'node:test';
function entry(t,...parts){
 const payload=Buffer.concat(parts.map(x=>Buffer.from(x))),head=Buffer.alloc(8);
 head.write(t);head.writeUInt32BE(payload.length,4);return Buffer.concat([head,payload]);
}
const form=(t,...parts)=>entry('FORM',t,...parts);
function table(){
 const names=['PobName','Cell Name','s','s','s','s','Fog Enabled','Fog Density','Fog Color R','Fog Color G','Fog Color B','e','r'];
 const head=entry('COLS',[13,0,0,0],names.join('\0')+'\0');
 const type=entry('TYPE','ssssssIffffse'.split('').join('\0')+'\0');
 function row(b,c,enable,density){
  const tail=Buffer.alloc(29);tail.writeUInt32LE(enable);tail.writeFloatLE(density,4);tail.writeFloatLE(.25,8);
  return Buffer.concat([Buffer.from(b+'\0'+c+'\0'.repeat(5)),tail]);
 }
 const rows=entry('ROWS',[4,0,0,0],row('default','default',0,.01),row('hall','default',1,.002),
                    row('hall','bright',1,.025),row('hall','bright',0,.1));
 return form('DTII',form('0001',head,type,rows));
}
test('Cell-specific, building, global, duplicate priority and no stale array alias',()=>{
 const get=readInteriorFog(table());
 assert.equal(get('appearance/hall.pob','bright').density,Math.fround(.025));
 assert.equal(get('appearance\\hall.pob','plain').density,Math.fround(.002));
 assert.equal(get('unrelated.pob','plain').enabled,false);
 get('hall','plain').color.fill(1);
 assert.equal(get('hall','plain').color[0],.25);
});
test('Invalid or missing data never guesses fog from arbitrary table fields',()=>{
 const raw=table();
 for(let i=0;i<raw.length;i++)assert.equal(readInteriorFog(raw.subarray(0,i)),undefined);
 assert.equal(readInteriorFog(),undefined);
 const bad=Buffer.from(raw);bad.writeFloatLE(NaN,bad.length-25);
 assert.equal(readInteriorFog(bad),undefined);
 raw[raw.indexOf('Fog Density')]=0;assert.equal(readInteriorFog(raw),undefined);
});
