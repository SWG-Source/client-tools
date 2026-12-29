import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {gunzipSync} from 'node:zlib';
import {Assets} from '../lib/assets.js';
import {previewScene} from '../lib/scene.js';
import {createOriginalActorLighting} from '../public/original-actor.js';
import {textureCache,applyBasis} from '../public/materials.js';

const game=process.env.RIVERBANK_TEST_GAME;
test('previews bind the original material, room and UV. Other modes keep their own keys',
  {skip:'the code it checked was removed with the offline preview'},async()=>{
    const a=new Assets(undefined,game,'historical');
    const room=id=>previewScene(a,id).rooms.find(r=>r.index===id);
    const read=key=>JSON.parse(gunzipSync(a.resource(key).bytes));
    const cache=textureCache(THREE,k=>a.resource(k).bytes,false,1);
    const owners=[];
    const expected=['a_punchout','a_detail_specmap','a_detail_specmap','a_detail_specmap','a_simple','a_simple','a_spec'];
    const seen=[];
    for(const id of [25,41]){
      const p=room(id),owner=createOriginalActorLighting(THREE);
      assert(owner.set(p));
      owners.push(owner);
      const indices=id===25?[12,13,14,15]:[9,10,11];
      for(const i of indices){
        assert(p.props[i].localLighting && p.props[i].originalStatic);
        if(id===25)assert(!p.props[16].originalStatic);
        for(const part of read(p.props[i].model)){
          const s=part.originalProp;
          if(id===25)seen.push(s.family);
          const map=await cache.originalTexture(part.texture,1,owner,s.address);
          const detail=s.detail?await cache.originalTexture(s.detail,1,owner):null;
          const geo=new THREE.BufferGeometry(),n=part.v.length/32;
          geo.setAttribute('position',new THREE.BufferAttribute(new Float32Array(n*3),3));
          geo.setIndex(new THREE.BufferAttribute(new Uint16Array([0,1,2]),1));
          assert(applyBasis(THREE,geo,{basis:s.basis,cellProp:{terminal:false}}));
          if(s.uv1)geo.setAttribute('fixtureDetail',new THREE.BufferAttribute(new Float32Array(Uint8Array.from(Buffer.from(s.uv1,'base64')).buffer),2));
          const mat=owner.originalProp(s,map,detail,geo);
          assert(mat.defines.AK_SKU_PROP && !mat.defines.AK_CELL_LINEAR);
          assert.equal(!!mat.defines.AK_SKU_PUNCHOUT,s.family==='a_punchout');
          if(s.family==='a_punchout'){
            assert(mat.defines.AK_PUNCHOUT && mat.fragmentShader.includes('if(paint.a<.5)discard;'));
            assert.equal(map.wrapS,THREE.ClampToEdgeWrapping);
            assert.equal(map.wrapT,THREE.ClampToEdgeWrapping);
          }
          if(s.family==='a_detail_specmap')assert.equal(geo.attributes.fixtureDetail.count,n);
          if(s.family==='a_spec')assert(Math.abs(mat.uniforms.actorShine.value.x-.57024)<.001);
          assert(!geo.hasAttribute('tangent'));
          mat.dispose();geo.dispose();
        }
      }
    }
    assert.deepEqual(seen,expected);
    const key=read(room(25).props[15].model)[0].texture;
    const shared=await cache.originalTexture(key,1,owners[0]);
    assert.equal(await cache.originalTexture(key,1,owners[1]),shared);
    let retired=0;
    shared.addEventListener('dispose',()=>retired++);
    for(const owner of owners)cache.releaseProps(owner);
    await new Promise(r=>setImmediate(r));
    assert.equal(retired,1);
    assert.notEqual(await cache.originalTexture(key,1,owners[0]),shared);
    cache.dispose();
  });
