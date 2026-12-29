import assert from 'node:assert/strict';
import test from 'node:test';
import { skinFrame } from '../lib/tangent-frame.js';
import { characterModel } from '../lib/characters.js';

// Minimal IFF records. No data files or running services required.
const concat=(...items)=>Buffer.concat(items.map(s=>typeof s==='string'?Buffer.from(s):s));
function ints(...values){
  const b=Buffer.alloc(4*values.length);
  values.forEach((n,i)=>b.writeUInt32LE(n>>>0,4*i));return b;
}
function floats(...values){
  const b=Buffer.alloc(4*values.length);
  values.forEach((n,i)=>b.writeFloatLE(n,4*i));return b;
}
function chunk(tag,...items){
  const b=concat(...items);
  return concat(tag,ints(b.length).reverse(),b);
}
const form=(tag,...items)=>chunk('FORM',tag,...items);
const tx=(tag,file)=>form('TXM ',form('0001',chunk('DATA',tag,Buffer.alloc(7)),chunk('NAME','texture/'+file+'.dds\0')));
const pal=(tag,i)=>chunk('PAL ','color_'+i+'\0',Buffer.of(1),tag,'palette/test.pal\0',ints(i));
const helmet='armor_mandalorian_helmet';
function shader({main=helmet,normal=main+'_n',effect='h_color2_specmap_bump',slot='LMRN',
                 set=1,uv=0,dual=true,duplicate=false}={}){
  return form('CSHD',form('0001',form('SSHT',form('0000',
    form('TXMS',tx('NIAM',main),tx(slot,normal),duplicate?tx(slot,'conflict'):Buffer.alloc(0)),
    form('TCSS',chunk('0000','NIAM\0',slot,Buffer.of(uv),'3TOD',Buffer.of(set))),
    chunk('NAME','effect\\'+effect+'.eft\0'))),
    pal('NIAM',0),dual?pal('BEUH',1):Buffer.alloc(0)));
}

test('NIDX and DOT3 indices are independent, with reflected Z and signed W',()=>{
  const fields={NORM:floats(0,0,1,0,1,0),DOT3:concat(ints(2),floats(1,0,0,1,0,1,0,-1))};
  const section={NIDX:ints(0,1),DOT3:ints(1,0),TXCI:ints(1,2)};
  const frame=skinFrame(fields,section,2);
  assert.deepEqual([...Buffer.from(frame,'base64')],[0,0,129,0,127,0,127,0,127,0,127,0,0,129]);
  for(const diff of [{DOT3:ints(0,2)},{NIDX:ints(1)},{TXCI:ints(1,3)},{DOT3:ints(0,1)}]){
    assert.equal(skinFrame(fields,{...section,...diff},2),undefined);
  }
});

function render(name,material,extra={}){
  const q=floats(1,0,0,0),binding=concat(ints(0),floats(1));
  const files={
    ...extra,
    pilot:Buffer.from('appearance/pilot_m.sat\0'),
    'appearance/pilot_m.sat':Buffer.from('appearance/mesh/kit.mgn\0appearance/skeleton/test.skt\0'),
    'appearance/skeleton/test.skt':form('SKTM',form('0002',chunk('NAME','Root\0'),chunk('PRNT',ints(-1)),
      chunk('BPTR',floats(0,0,0)),chunk('BPRO',q),chunk('RPRE',q),chunk('RPST',q))),
    'appearance/mesh/kit.mgn':form('SKMG',form('0004',chunk('INFO',Buffer.alloc(44)),
      chunk('XFNM','root\0'),chunk('POSN',floats(0,0,0,1,0,0,0,1,0)),chunk('TWHD',ints(1,1,1)),
      chunk('TWDT',binding,binding,binding),chunk('NORM',floats(0,0,1)),chunk('DOT3',ints(1),floats(1,0,0,1)),
      form('PSDT',chunk('NAME','shader/'+name+'.sht\0'),chunk('PIDX',ints(3,0,1,2)),
        chunk('NIDX',ints(0,0,0)),chunk('DOT3',ints(0,0,0)),chunk('TXCI',ints(1,2)),
        chunk('TCSD',floats(0,0,1,0,0,1)),chunk('ITL ',ints(1,0,1,2))))),
    ['shader/'+name+'.sht']:material,
    'palette/test.pal':concat('RIFF',ints(24),'PAL data',ints(12),Buffer.of(0,3,2,0,24,56,90,0,0,0,0,0)),
  };
  const texture=()=> 'shared-atlas';
  return characterModel(n=>files[n],texture,'pilot').parts[0];
}

test('helmet and visor share a diffuse image and the shell keeps both dyes',()=>{
  const shell=render(helmet+'_hcsb21',shader());
  assert.equal(shell.color,0x18385a);assert.equal(shell.secondary,0);
  const visor=render(helmet+'_aes17',shader({effect:'a_envmask_specmap',slot:'CEPS',dual:false}));
  assert.equal(visor.texture,shell.texture);assert.equal(visor.secondary,undefined);
  for(const part of [shell,visor])assert(!part.mainFirst && !part.basis && !part.normal);
});

test('dyed armour and the shared male face atlas keep both palette colours',()=>{
  for(const piece of ['arms','bracer','chest','leggings','shoes']){
    const main='armor_mandalorian_'+piece;
    const part=render(main+'_hcsb21',shader({main,effect:'h_color2_specmap_bump_aniso'}));
    assert.equal(part.color,0x18385a);assert.equal(part.secondary,0);
  }
  for(const name of ['hum_m_mouth','zab_m_mouth']){
    const part=render(name,shader({main:'hum_m_mouth',effect:'h_color2_specmap'}));
    assert.equal(part.color,0x18385a);assert.equal(part.secondary,0);assert(!part.normal);
  }
});

function hair(wrap=false,request={}){
  const main=wrap?'rod_f_wrap_hue':'braid';
  const path=wrap?'effect/h_color2.eft':'effect/h_specmap_aniso.eft';
  const name=wrap?'rod_f_wrap_hac14':'hum_f_hair_braids_hsa15';
  const shader=form('CSHD',form('0001',form('SSHT',form('0000',
    form('TXMS',tx('NIAM',request.main??main),
      wrap?Buffer.alloc(0):concat(tx('CEPS',main),tx('PUKL','lookup'))),
    form('TCSS',chunk('0000','NIAM',Buffer.of(request.uv??0))),
    chunk('NAME',(request.effect??path)+'\0'))),
    pal('NIAM',0),wrap?pal('BEUH',1):Buffer.alloc(0)));
  const state=Buffer.alloc(56);
  state[4]=state[5]=1;state[7]=+!!request.blend;state[11]=+!!request.alpha;
  state[17]=15;state.write(wrap?'NIAMBEUH':'NIAM',18);
  const program=wrap?'pixel_program/h_color2_pp_ps20.psh':'pixel_program/h_specmap_aniso_ps20.psh';
  const slots=wrap?['NIAM']:['NIAM',request.badSlot?'BEUH':'CEPS','PUKL'];
  const pass=form('PASS',form('0009',chunk('DATA',state),
    form('PPSH',form('0001',chunk('DATA',Buffer.of(slots.length),(request.program??program)+'\0'),
      ...slots.map((s,i)=>form('PTXM',chunk('0002',Buffer.of(i),s)))))));
  const effect=form('EFCT',form('0001',form('IMPL',form('0005',pass,request.extra?pass:Buffer.alloc(0)))));
  return render(request.name??name,shader,
    {[path]:request.truncated?effect.subarray(0,25):effect});
}

test('the game uses the mounted opaque hair pass and retain true strand alpha',()=>{
  for(const wrap of [false,true]){
    const opaque=hair(wrap);
    assert.equal(opaque.cutout,false);
    assert.equal(!!opaque.mainFirst,wrap);
    for(const wrong of [{blend:true},{alpha:true},{extra:true},{truncated:true},{uv:1},
      {effect:'effect/h_alpha_specmap_aniso.eft'},{program:'pixel_program/h_alpha.psh'},
      {name:'hum_f_hair_strand_hasa21'},{name:'hum_f_eyelash'}]){
      assert(hair(wrap,wrong).cutout);
    }
  }
  assert(hair(false,{badSlot:true}).cutout);
  assert(hair(true,{main:'unknown'}).cutout);
});
