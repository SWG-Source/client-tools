import assert from 'node:assert/strict';
import test from 'node:test';
import {gunzipSync} from 'node:zlib';
import {Assets} from '../lib/assets.js';

const game=process.env.RIVERBANK_TEST_GAME;
const portal='object/building/general/shared_npe_space_dungeon.iff';

test('the R28 lower walkway keeps its grate texture and its cutout',
  {skip:!game && 'set RIVERBANK_TEST_GAME to a game folder to run this check'},()=>{
    for(const edition of process.env.SWG_UNKNOWN_LIBRARY?['historical','extra']:['historical']){
      const a=new Assets(undefined,game,edition);
      const parts=JSON.parse(gunzipSync(a.resource(a.building(portal)[28].model).bytes));
      const grate=parts[8];
      assert.equal(a.sourceFor(grate.texture),'texture/bunk_mine_walkgrate_a1.dds',edition);
      assert.equal(grate.cutout,true,edition);
      assert(parts.some(p=>!p.cutout),edition+': solid parts must stay solid');
    }
  });
