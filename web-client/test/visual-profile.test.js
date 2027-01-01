import test from 'node:test';
import assert from 'node:assert/strict';
import { chaseStops, nextChase, sceneProfile } from '../public/visual-profile.js';


test('the scene is drawn as the original client draws it, and nothing can change that',()=>{
  assert(Object.isFrozen(sceneProfile));
  assert.deepEqual({...sceneProfile},{antialias:false,simpleCamera:false,contactShadow:false,horizontalFov:60});
});

test('the stock chase camera uses the authored zoom stops, not a lab multiplier',()=>{
  assert.equal(chaseStops[3],1.25);
  let index=3;
  for(let i=0;i<20;i++)index=nextChase(index,120);
  assert.equal(chaseStops[index],14);
  for(let i=0;i<20;i++)index=nextChase(index,-100);
  assert.equal(index,0);
  assert.equal(chaseStops[nextChase(0,100)],.5);
  assert.equal(nextChase(5,0),5);
});
