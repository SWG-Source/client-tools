import test from 'node:test';
import assert from 'node:assert/strict';

import {gunzipSync} from 'node:zlib';
import {Assets} from '../lib/assets.js';
import {previewScene} from '../lib/scene.js';

const game=process.env.RIVERBANK_TEST_GAME;
test('installed original Office console has two native switches, tank and canister geometry and diffuse keys stay unchanged',
  {skip:'the code it checked was removed with the offline preview'},()=>{
    const portal='object/building/general/shared_npe_space_dungeon.iff';
    for(const first of [false,true]){
      const a=new Assets(undefined,game,'historical');
      const body=key=>JSON.parse(gunzipSync(a.resource(key).bytes));
      a.building(portal,first);
      const office=previewScene(a,25).rooms.find(r=>r.index===25);
      const standard=a.building(portal,false)[25].props[16];
      const original=a.object(standard.template);
      assert(!standard.previewModel && !standard.localLighting);
      assert.notEqual(office.props[16].model,original);
      assert(office.props[16].localLighting);
      const plain=body(original),animated=body(office.props[16].model);
      assert(plain.every(p=>!p.originalSectional && !p.screen));
      assert.deepEqual(plain.map(p=>[p.v,p.i]),animated.map(p=>[p.v,p.i]));
      assert.deepEqual(animated.map(p=>p.v.length/32),[4,304]);
      const [screen,consoleBody]=animated;
      const names=keys=>keys.map(k=>a.sourceFor(k));
      assert.deepEqual(names(screen.screen.keys),['texture/anim_console_screen_c_01.dds','texture/anim_console_screen_c_02.dds']);
      assert.deepEqual(names(consoleBody.originalSectional.keys),['texture/frn_tech_console_sectional_1.dds','texture/frn_tech_console_sectional_2.dds']);
      assert.equal(a.sourceFor(consoleBody.normal),'texture/frn_tech_console_sectional_n.mb.dds');
      assert(!consoleBody.sectional);
      const expected=[
        [[52,'thm_all_tankfarm_s01_details'],[82,'garage_tank_b'],[242,'garage_tank_a'],[884,'mine_tank_grey']],
        [[104,'con_gen_energy_liquid']],[[104,'con_gen_energy_liquid']],[[112,'edb_con_barrel_lg_s1']]
      ];
      for(const [i,expectedParts]of expected.entries()){
        const p=office.props[12+i];
        const live=a.object(a.building(portal,false)[25].props[12+i].template);
        assert.notEqual(p.model,live);
        const inputs=t=>[t.v,t.i,t.texture];
        assert.deepEqual(body(p.model).map(inputs),body(live).map(inputs));
        assert(body(p.model).every(t=>t.originalProp));
        assert(body(live).every(t=>!t.originalProp));
        assert.deepEqual(body(p.model).map(part=>[part.v.length/32,a.sourceFor(part.texture)]),
          expectedParts.map(([count,name])=>[count,'texture/'+name+'.dds']));
      }
    }
  });

test('original Lab 1 verifies every native switch and keeps the unlit zero-axis contribution',
  {skip:'the code it checked was removed with the offline preview'},()=>{
    const a=new Assets(undefined,game,'historical');
    const template='object/building/general/shared_npe_space_dungeon.iff';
    const r=previewScene(a,10).rooms.find(r=>r.index===10);
    const read=key=>JSON.parse(gunzipSync(a.resource(key).bytes));
    for(const i of [8,13,32]){
      const model=r.props[i].model;
      const base=read(a.object(a.building(template,false)[10].props[i].template));
      const parts=read(model);
      assert.deepEqual(parts.map(p=>[p.v,p.i]),base.map(p=>[p.v,p.i]));
      assert.deepEqual(parts.slice(0,-1).map(p=>p.screen.keys.length),i===8?[2,4]:[4,4,2,2]);
      const body=parts.at(-1);
      assert(!body.sectional && body.originalSectional.cell===10 && r.props[i].localLighting);
      assert.equal(body.originalSectional.keys.length,2);
      const b=Buffer.from(body.basis,'base64');
      assert.equal(b.length,(i===8?342:1199)*7);
      const zeros=[];
      for(let j=0;j<b.length;j+=7){
        const n=Math.hypot(b.readInt8(j),b.readInt8(j+1),b.readInt8(j+2));
        const t=Math.hypot(b.readInt8(j+3),b.readInt8(j+4),b.readInt8(j+5));
        assert(n>122 && Math.abs(b.readInt8(j+6))===127);
        if(t===0){
          zeros.push(j/7);
          assert.equal(b.readInt8(j+6),-127);
        }else assert(t>122);
      }
      assert.deepEqual(zeros,i===8?[315,323]:[1118,1126,1188,1196]);
    }
    class Missing extends Assets{
      file(name){if(name!=='texture/anim_console_screen_b_03.dds')return super.file(name);}
    }
    const broken=new Missing(undefined,game,'historical');
    const subset=previewScene(broken,10).rooms.find(r=>r.index===10);
    const fetch=i=>JSON.parse(gunzipSync(broken.resource(subset.props[i].model).bytes));
    assert(fetch(8).at(-1).originalSectional);
    assert(fetch(13).every(p=>!p.originalSectional&&!p.screen));
  });
