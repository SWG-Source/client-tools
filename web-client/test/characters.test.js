import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { animation, characterModel, paletteColor, skeleton, skinParts } from '../lib/characters.js';
import { customization } from '../lib/world-messages.js';
import { Scene } from '../lib/scene.js';
import { MotionTrack } from '../public/motion.js';
import { createActor, prepareRig } from '../public/rig.js';

const cat=(...items)=>Buffer.concat(items.map(i=>typeof i==='string'?Buffer.from(i):i));
const u16=n=>{const b=Buffer.alloc(2);b.writeUInt16LE(n);return b;};
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n>>>0);return b;};
const f=n=>{const b=Buffer.alloc(4);b.writeFloatLE(n);return b;};
const chunk=(tag,...items)=>{const b=cat(...items);return cat(tag,u32(b.length).reverse(),b);};
const form=(tag,...items)=>chunk('FORM',tag,...items);
const q=cat(f(1),f(0),f(0),f(0));
const bone=form('SKTM',form('0002',chunk('NAME','Root\0'),chunk('PRNT',u32(-1)),
  chunk('BPTR',f(0),f(1),f(2)),chunk('BPRO',q),chunk('RPRE',q),chunk('RPST',q)));

test('customization decodes UTF-8, escapes, two-byte values and optional data without reading past the baseline',()=>{
  const baseline=bytes=>cat(u16(13),f(0),u16(1),'a',u32(0),u16(1),'b',u32(2),'A\0B\0',Buffer.alloc(12),u16(bytes.length),bytes);
  const fields=Buffer.of(2,3,20,255,1,2,255,2,0x86,5,1,255,3);
  const data=baseline(Buffer.from(fields.toString('latin1'),'utf8'));
  assert.deepEqual(customization(data),{20:0,2:255,6:261});
  assert.equal(customization(data.subarray(0,-1)),undefined);
  assert.equal(customization(baseline(Buffer.of(2,2,7,5))),undefined);
  assert.equal(customization(baseline(Buffer.of(1,1,3,255,4))),undefined);
});

test('skin, fitted clothing, layer occlusion, morphs and palette overrides use separate variables per item',()=>{
  const mesh=(name,layer)=>form('SKMG',form('0004',chunk('INFO',Buffer.alloc(42),u16(layer)),
    chunk('XFNM','root\0'),chunk('POSN',Buffer.alloc(36)),chunk('TWHD',u32(1),u32(1),u32(1)),
    chunk('TWDT',u32(0),f(1),u32(0),f(1),u32(0),f(1)),
    form('BLTS',form('BLT ',chunk('INFO',u32(1),u32(0),'blend_test\0'),chunk('POSN',u32(0),f(2),f(0),f(0)))),
    chunk('OZN ','chest\0'),chunk('OZC ',u16(1),u16(0)),chunk('ZTO ',layer?u16(0):Buffer.alloc(0)),
    form('PSDT',chunk('NAME','shader/'+name+'.sht\0'),chunk('PIDX',u32(3),u32(0),u32(1),u32(2)),
      chunk('TCSD',Buffer.alloc(24)),chunk('OITL',u32(1),u16(0),u32(0),u32(1),u32(2)))));
  const palette=cat('RIFF',u32(24),'PAL data',u32(12),u16(768),u16(2),Buffer.of(1,2,3,0,24,56,90,0));
  const fixtures={
    'pilot':Buffer.from('appearance/pilot_m.sat\0'),
    'appearance/pilot_m.sat':Buffer.from('appearance/mesh/pilot.mgn\0appearance/skeleton/test.skt\0'),
    'jacket':Buffer.from('appearance/jacket_f.sat\0'),
    'appearance/jacket_m.sat':Buffer.from('appearance/mesh/jacket_m.mgn\0'),
    'appearance/mesh/pilot.mgn':mesh('pilot',0),
    'appearance/mesh/jacket_m.mgn':mesh('jacket',2),
    'appearance/skeleton/test.skt':bone,
    'customization/customization_id_manager.iff':chunk('DATA',u16(3),'/shared_owner/blend_test\0',u16(2),'/private/index_color_1\0'),
    'shader/jacket.sht':form('TFAC',chunk('PAL ','index_color_1\0',Buffer.of(1),'NIAMpalette/test.pal\0',u32(0))),
    'palette/test.pal':palette,
    'appearance/hum_m.sat':Buffer.from('appearance/mesh/pilot.mgn\0appearance/skeleton/test.skt\0'),
  };
  const render=(template,gear,values)=>characterModel(n=>fixtures[n],name=>name,template,gear,values);
  const result=render('pilot',[{template:'jacket',values:{2:1}}],{3:255});
  assert.equal(result.parts.length,1);
  assert.equal(result.parts[0].texture,'shader/jacket.sht');
  assert.equal(result.parts[0].color,0x18385a);
  assert.equal(Buffer.from(result.parts[0].v,'base64').readFloatLE(),2);
  assert.equal(Buffer.from(result.parts[0].skin,'base64')[4],255);
  assert.equal(paletteColor(palette,4),undefined);
  assert.equal(Buffer.from(render('pilot',['jacket']).parts[0].v,'base64').readFloatLE(),0);
  assert.equal(render('missing',[]).parts[0].texture,'shader/pilot.sht');
});

test('hand and glove alpha masks stay opaque while actual cutout variants keep transparency',()=>{
  const cutout=name=>{
    const data=form('SKMG',form('0004',chunk('POSN',Buffer.alloc(36)),
      form('PSDT',chunk('NAME','shader/'+name+'.sht\0'),chunk('PIDX',u32(3),u32(0),u32(1),u32(2)),
        chunk('TCSD',Buffer.alloc(24)),chunk('ITL ',u32(1),u32(0),u32(1),u32(2)))));
    return skinParts(data,n=>n)[0].cutout;
  };
  for(const name of ['nautolan_hand_hcsc21','skin_hands','hand_a1_as8','armor_padded_glove_hcsb21'])
    assert.equal(cutout(name),false,name);
  for(const name of ['lashes_ha7','cloth_hsa15','fabric_hacsa28','edge_a1','eyelash'])
    assert.equal(cutout(name),true,name);
});

test('compressed joint keys loop independently on two actors sharing one mesh',()=>{
  const joints=skeleton(bone);
  assert.deepEqual(joints[0].t,[0,1,-2]);
  const clip=animation(form('CKAT',form('0001',chunk('INFO',f(30),u16(30)),
    form('XFRM',chunk('XFIN','root\0',Buffer.of(1),u16(0),Buffer.of(16),u16(0),u16(0),u16(0))),
    form('AROT',chunk('QCHN',u16(2),Buffer.of(254,254,254),u16(0),u32(0),u16(30),u32(256))),
    form('ATRN',chunk('CHNL',u16(2),u16(0),f(0),u16(30),f(0.8))),chunk('STRN',f(0)))),joints);
  assert.equal(clip.duration,1);
  assert.ok(Math.abs(clip.tracks[0].values[6]-256/511)<0.0001);
  const rig=prepareRig(THREE,{joints,clips:{walk:clip}});
  const mesh=new THREE.Mesh(new THREE.BufferGeometry().setAttribute('skinIndex',new THREE.Uint8BufferAttribute([0,0,0,0],4)));
  const a=createActor(THREE,[mesh],rig),b=createActor(THREE,[mesh],rig);
  a.animate(0.5,1.75);
  assert.ok(Math.abs(a.children[0].position.y-1.4)<1e-5);
  assert.equal(b.children[0].position.y,1);
  assert.notEqual(a.children[1].skeleton,b.children[1].skeleton);
  assert.equal(a.children[1].geometry,b.children[1].geometry);
  a.animate(0.05,0);
  assert.equal(a.children[0].position.y,1,'no idle clip must not leave a walking loop active');
  a.release();b.release();mesh.geometry.dispose();mesh.material.dispose();
});

test('directly worn items follow containment and nearby updates ignore stale sequences',()=>{
  const events=[],clothes='object/tangible/wearables/test.iff';
  const assets={template:s=>s,character:(template,gear,values)=>({template,gear,values})};
  const scene=new Scene(assets,{id:'1'},e=>events.push(e),{},{},()=>1);
  const add=(id,template,parent='0')=>scene.receive({type:'object',id,present:true,position:[0,0,0],rotation:[0,0,0,1],template,parent},1);
  add('1','object/creature/player/test.iff');
  add('2','object/mobile/guard.iff');
  add('3',clothes,'1');add('4',clothes,'3');
  scene.receive({type:'appearance',id:'3',values:{2:3}});
  scene.start();
  assert.deepEqual(events[0].player.gear,[{template:clothes,values:{2:3}}]);
  assert.equal(events[0].objects[0].model.template,'object/mobile/guard.iff');
  const send=(at,sequence,x)=>scene.receive({type:'motion',id:'2',sequence,position:[x,0,0]},at);
  send(10,0xffffffff,1);
  scene.tick(10);
  send(41,0,2);
  send(46,0xffffffff,1);
  scene.receive({type:'parent',id:'3',parent:'2'});
  scene.tick(60);
  assert.deepEqual(events.at(-1).player.gear,[]);
  assert.equal(events.at(-1).objects[0].model.gear.length,1);
  assert.equal(events.at(-1).objects[0].sampleAt,41);
  assert.equal(events.at(-1).objects[0].position[0],2);
});

test('irregular 3 Hz movement stays continuous at 30, 60 and 144 Hz, then stops without drifting',()=>{
  const times=[0,360,720,1060,1470,1810,2200,2580,2920,3320,3650,4050,4390,4800,5150,5450];
  for(const fps of [30,60,144]){
    const actor=new MotionTrack();
    let prev=0,j=0;
    for(let i=0;i<=fps*7;i++){
      const now=i*1000/fps;
      while(j<times.length && times[j]+[0,65,20,40,12][j%5]<=now){
        const at=times[j++];
        actor.push({position:[Math.round(at*.002*8)/8,0,0],sampleAt:at,speed:j===times.length?0:2},now);
      }
      const x=actor.sample(now,1/fps).position[0];
      if(now>900 && now<5360){
        assert.ok(x>prev && x-prev<2.5/fps);
        assert.ok(now*.002-x<1.05);
      }
      prev=x;
    }
    assert.ok(Math.abs(prev-10.875)<0.001);
    assert.ok(actor.speed<0.01);
  }
});

test('sparse packets, repeated timestamps, antipodal rotations and true teleports stay bounded',()=>{
  const m=new MotionTrack();
  const send=(at,x,sign=1)=>m.push({position:[x,0,0],rotation:[0,0,0,sign],sampleAt:at,speed:2},at+100);
  send(0,0);send(3450,7,-1);send(3450,10);send(2000,-1);
  assert.equal(m.samples.length,2);
  for(let frame=0;frame<240;frame++){
    const prev=m.position[0];
    m.sample(3550+frame*1000/60,1/60);
    assert.ok(Math.abs(m.position[0]-prev)<0.05);
    assert.ok(Math.abs(m.rotation[3])>0.999);
  }
  assert.ok(Math.abs(m.position[0]-7)<0.01);
  send(7600,75);
  assert.equal(m.position[0],75);
  assert.equal(m.samples.length,1);
});
