import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { createPool } from '../public/native/shared-gl-pool.mjs';
import { createUploadTracker } from '../public/native/shared-gl-storage.mjs';

function fixture(limits) {
  const gl = { canvas:new EventTarget(), isTexture:()=>true, isBuffer:()=>true, isContextLost:()=>false };
  const pool = createPool(gl, limits);
  const leases = [];
  const tracker = createUploadTracker(gl, { mayWitness:pool.mayWitness, onReady(handle, d) {
    leases.push(pool.acquire({...d, owner:handle, zone:'world', create:()=>({}), destroy(){}}));
  }});
  function texture(bytes=12, w=1) {
    const h = {};
    tracker.record(h,'texStorage2D',[0xde1,1,0x8058,w,1]);
    if (!tracker.tracking(h)) return false;
    const ok = tracker.record(h,'texSubImage2D',
      [0xde1,0,0,0,w,1,0x1908,0x1401,new Uint8Array(4*w).fill(bytes)],new Map([[0x88ef,null]]));
    assert.equal(tracker.tracking(h),false);
    return ok;
  }
  function buffer(n=4) {
    return tracker.record({},'bufferData',[0x8892,new Uint8Array(n),0x88e4]);
  }
  return {pool,gl,leases,tracker,texture,buffer};
}

test('a saturated store rejects impossible admissions before copying, preserving later hits',()=>{
  const {pool,leases,tracker,texture,buffer}=fixture({maxWitnessBytes:4});
  assert.equal(texture(),true); assert.equal(texture(12,2),false);
  assert.equal(buffer(),false); assert.equal(texture(),true);
  assert.equal(pool.stats().hits,1); assert.equal(pool.stats().budgetSkipped,2);
  assert.equal(leases[0].value,leases[1].value);
  assert.equal(texture(13),true); // Same dimensions do not prove same bytes.
  assert.notEqual(leases[0].value,leases[2].value);
  assert.equal(pool.stats().bypasses,1);
  leases[0].release(); leases[1].release();
  assert.equal(buffer(),true);assert.equal(texture(),false);
  leases[2].release();leases[3].release();
  assert.equal(pool.stats().activeRefs,0); assert.equal(tracker.stats().pendingBytes,0);
});

test('matching-size index expires after last exclusive, loss or release',()=>{
  const {pool,gl,leases,buffer,texture}=fixture({maxEntries:2});
  buffer();buffer(8);assert.equal(texture(),false);
  assert.ok(leases[0].takeExclusive());texture();assert.equal(buffer(),false);
  gl.canvas.dispatchEvent(new Event('webglcontextlost'));
  gl.canvas.dispatchEvent(new Event('webglcontextrestored'));
  texture();texture(12,3);assert.equal(buffer(8),false);assert.equal(buffer(),false);
  assert.equal(pool.stats().activeRefs,2);
});

test('zero witness, index or metadata budgets admit no transient bytes',()=>{
  for (const key of ['maxWitnessBytes','maxEntries','maxMetadataBytes']) {
    const {pool,buffer,texture,tracker}=fixture({[key]:0});
    assert.equal(texture(),false);assert.equal(buffer(),false);
    assert.equal(pool.stats().budgetSkipped,2);
    assert.equal(pool.stats().activeRefs,0);
    assert.deepEqual(tracker.stats(),{pending:0,pendingBytes:0});
  }
});

test('disposal removes listeners and restoration cannot resurrect a dead pool',()=>{
  const {pool,gl,tracker,texture,leases}=fixture({});
  texture();tracker.dispose();leases[0].release();
  pool.dispose();pool.dispose();
  for(const event of ['webglcontextlost','webglcontextrestored']){
    assert.equal(getEventListeners(gl.canvas,event).length,0);
    gl.canvas.dispatchEvent(new Event(event));
  }
  assert.equal(pool.stats().lost,true);
  assert.equal(pool.mayWitness('buffer',4),false);
  assert.throws(()=>pool.acquire({}),/lost/);
});
