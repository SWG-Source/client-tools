import assert from 'node:assert/strict';
import test from 'node:test';
import { displayProp, ownEffect } from './fixtures/display-props-own-effect.mjs';
import { screenTracks } from '../public/materials.js';

const cat=(...parts)=>Buffer.concat(parts.map(p=>typeof p==='string'?Buffer.from(p):p));
function u32(n){const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;}
function f(...n){const b=Buffer.alloc(4*n.length);n.forEach((x,i)=>b.writeFloatLE(x,4*i));return b;}
function chunk(tag,...parts){const b=cat(...parts);return cat(tag,u32(b.length).reverse(),b);}
const form=(tag,...parts)=>chunk('FORM',tag,...parts);
const id=x=>x;

function sequence({side=false,lum='a_emis_full',delta=.1,tag='NIAM',first=side?0:1,effect=ownEffect}={}){
  const stem=side?'anim_bank_side_screen':'anim_bank_terminal';
  const root=form('SSHT',form('0001',chunk('NAME','effect/'+lum+'.eft\0')));
  const sw=form('SWTS',form('0000',chunk('NAME','shader/defaultemis.sht\0'),
    form('DTST',chunk('0000',u32(8),f(delta))),
    ...Array.from({length:8},(_,i)=>chunk('TEXT',tag,'texture/'+stem+'_0'+(i+first)+'.dds\0'))));
  return displayProp(key=>key==='effect/a_emis_full.eft'?effect:key==='shader/defaultemis.sht'?root:sw,id,
    'shader/'+stem+'.sht',Buffer.alloc(32),1,0x1105);
}

test('fixed-duration screens start at their own frame zero and reject incompatible switches',()=>{
  for(const side of [false,true]){
    const p=sequence({side});
    assert.equal(p.screen.keys.length,8);
    assert.equal(p.texture,p.screen.keys[0]);
    assert(p.texture.endsWith(side?'_00.dds':'_01.dds'));
  }
  for(const bad of [{first:0},{tag:'CEPS'},{delta:NaN},{delta:0},{lum:'ambiguous'},{effect:Buffer.from('another effect')},{effect:null}])assert(!sequence(bad));
});

test('switches advance on scene time, wrap, freeze on missing images and stop at release',async()=>{
  const image=[{},{}],mat={map:image[0]};
  const track=screenTracks(async k=>image[k]);
  track.add(mat,{keys:[0,1],seconds:.1},1);
  const broken={map:image[0]};
  track.add(broken,{keys:[0,2],seconds:.1},1);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(track.advance(.09),false);
  assert(track.advance(.02));assert.equal(mat.map,image[1]);assert.equal(broken.map,image[0]);
  assert(track.advance(.3));assert.equal(mat.map,image[0]);
  track.dispose();assert(!track.advance(.11));assert.equal(mat.map,image[0]);
});

