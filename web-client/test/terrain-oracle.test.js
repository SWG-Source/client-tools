import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {Assets} from '../lib/assets.js';
import {loadTerrain} from '../lib/terrain/index.js';

// Native heights need a local installation (SWG_CLIENT) and, for Rori, an
// Ofen survey export (SWG_RORI_TERRAIN_SURVEY, a rori-terrain.tsv) taken with
// every chunk at leaf detail and no LOD stitching (rori-layers stitch=0).
const game=process.env.SWG_CLIENT;
const installed=!!game&&existsSync(join(game,'sku0_client.toc'));
const survey=process.env.SWG_RORI_TERRAIN_SURVEY;
let assets;
const open=name=>loadTerrain(async p=>(assets??=new Assets(undefined,game)).file(p),'terrain/'+name+'.trn');

test('Corellia matches where a native player stood',{skip:!installed&&
  'set SWG_CLIENT to a game folder with sku0_client.toc to run this check'},async()=>{
  const t=await open('corellia');
  assert.equal(t.info.chunkWidth,8);
  assert.equal(t.info.waterHeight,0);
  // Exact native position from a live session, off the pole grid.
  assert(Math.abs(t.height(3394.7605,3781.8623)-13.6717)<.001);
  // The HUD rounds this one to whole metres.
  assert.equal(Math.round(t.height(3401,3741)),15);
});

test('Rori matches every leaf sample of a native terrain survey',
  {skip:(!installed||!survey||!existsSync(survey))&&
    'set SWG_CLIENT to a game folder and SWG_RORI_TERRAIN_SURVEY to a survey export to run this check'},async()=>{
    const t=await open('rori');
    assert.equal(t.info.waterHeight,75);
    const rows=readFileSync(survey,'utf8').trimEnd().split(/\r?\n/).slice(1).map(l=>l.split('\t'));
    let max=0,sum=0,n=0;
    for(const r of rows){
      if(r[5]!=='1')continue; // Coarse LOD chunks use wider pole spacing.
      const e=Math.abs(t.height(+r[2],+r[3])-r[4]);
      max=Math.max(max,e);sum+=e;n++;
    }
    assert(n>1000);
    assert(max<.01,'max error '+max);
    assert(sum/n<.001,'mean error '+sum/n);
  });
