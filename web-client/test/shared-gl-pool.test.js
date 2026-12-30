import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createPool } from '../public/native/shared-gl-pool.mjs';

class Fake {
  canvas = new EventTarget();
  lost = false; calls = 0; deleted = []; count = 0;
  textures = new Set(); buffers = new Set();
  make(kind = 'texture') {
    const v = { id: ++this.count };
    (kind === 'texture' ? this.textures : this.buffers).add(v);
    return v;
  }
  destroy(v) {
    this.check();
    assert.ok(this.textures.delete(v) || this.buffers.delete(v));
    this.deleted.push(v);
  }
  isContextLost() { ++this.calls; return this.lost; }
  check() { ++this.calls; assert.equal(this.lost, false); }
  isTexture(v) { this.check(); return this.textures.has(v); }
  isBuffer(v) { this.check(); return this.buffers.has(v); }
  lose() {
    this.lost = true; this.buffers.clear(); this.textures.clear();
    this.canvas.dispatchEvent(new Event('webglcontextlost'));
  }
  restore() {
    this.lost = false; this.count = 0;
    this.canvas.dispatchEvent(new Event('webglcontextrestored'));
  }
}
const bytes = (...x) => Uint8Array.of(...x);
function request(g, o = {}) {
  return { zone:'rori', kind:'texture', key:'layout', bytes:[bytes(1,2,3,4)],
    create: () => g.make(o.kind), destroy: v => g.destroy(v), ...o };
}
function setup(options) {
  const gl = new Fake(), pool = createPool(gl,options);
  return { gl, pool, take: o => pool.acquire(request(gl,o)), read: pool.stats };
}
function empty(read) {
  for (const n of ['logicalBytes','uniqueBytes','activeRefs','activeObjects',
                   'witnessBytes','metadataBytes','witnessEntries','savedBytes']) assert.equal(read()[n], 0, n);
}

test('shares one physical object with first destructor and accounts backing separately', () => {
  const { gl, take, read } = setup();
  const a = take({sizeBytes:16}), b = take({sizeBytes:16,destroy: () => assert.fail()});
  assert.equal(a.reused, false); assert.equal(b.reused, true);
  const v = a.value;
  assert.equal(v, b.value);
  const {logicalBytes,uniqueBytes,savedBytes,hits,activeRefs,witnessBytes,misses} = read();
  assert.deepEqual([logicalBytes,uniqueBytes,savedBytes,hits,activeRefs,witnessBytes,misses],
    [32,16,16,1,2,4,1]);
  assert.ok(Object.isFrozen(read()));
  assert.equal(a.release(), true); assert.equal(a.release(), false);
  assert.equal(a.value, null); assert.deepEqual(gl.deleted, []);
  assert.equal(b.value,v); assert.equal(read().savedBytes,0);
  assert.equal(b.release(),true); assert.equal(b.release(),false);
  assert.deepEqual(gl.deleted,[v]); empty(read); assert.equal(read().peakSavedBytes,16);
});

test('reverse lookup stays unique per virtual owner and owner tokens are reusable after release', () => {
  const { take, read } = setup();
  const alice = Symbol(), bob = Symbol(), carol = {};
  const a = take({owner:alice}), a2 = take({owner:alice});
  const b = take({owner:bob}), b2 = take({owner:bob});
  assert.notEqual(a.value,a2.value); assert.notEqual(b.value,b2.value);
  assert.equal(b.reused,true); assert.equal(b2.reused,true);
  assert.equal(read().activeObjects,2);
  const c = take({owner:carol}); assert.equal(c.reused,true);
  const v = a.value; a.release();
  const a3 = take({owner:alice});
  assert.equal(a3.reused,true); assert.equal(a3.value,v);
  for (const l of [a2,b,b2,c,a3]) l.release();
  empty(read);
});

test('pool, GL context, exact planet, kind, layout, size and ordered upload regions isolate objects', () => {
  const { gl, take } = setup();
  const all = [take(),take({zone:'yavin4'}),take({zone:'Rori'}),take({key:'other'}),
    take({kind:'buffer'}),take({sizeBytes:5}),take({bytes:[bytes(1,2),bytes(3,4)]}),
    take({bytes:[bytes(3,4),bytes(1,2)]}),createPool(gl).acquire(request(gl)),setup().take()];
  assert.equal(new Set(all.map(a=>a.value)).size,all.length);
  for (const a of all) a.release();
});

test('cross-realm genuine views, Buffer offsets, detached witnesses and unaligned tails', () => {
  const { take, read } = setup();
  const original = vm.runInNewContext('Uint8Array.of(9,1,2,3,4,9).subarray(1,5)');
  const a = take({bytes:[original]}); original[0] = 8;
  const other = Buffer.from([9,1,2,3,4,9]).subarray(1,5);
  const b = take({bytes:[other]}); assert.equal(a.value,b.value);
  const c = take({bytes:[original]}); assert.notEqual(a.value,c.value);
  const large = new Uint8Array(202).fill(1);
  const parts = [large.subarray(0,1),large.subarray(1,136),large.subarray(136)];
  const d = take({bytes:parts}), e = take({bytes:parts});
  assert.equal(e.value,d.value);
  large[133] = 7;
  const f = take({bytes:parts}); assert.notEqual(d.value,f.value);
  for (const l of [a,b,c,d,e,f]) l.release();
  empty(read);
});

test('same sampled hash cannot alias different bytes, collision buckets bounded', () => {
  const { take,read } = setup();
  const make = n => { const b = new Uint8Array(128); b[1] = n; return take({bytes:[b]}); };
  const list = Array.from({length:9},(_,i)=>make(i));
  assert.equal(new Set(list.map(l=>l.value)).size,9);
  assert.equal(read().witnessEntries,8); assert.equal(read().bypasses,1);
  assert.ok(read().collisions >= 8);
  const b = make(0); assert.equal(b.value,list[0].value);
  for (const l of [...list,b]) l.release();
  empty(read);
});

test('unknown zones, private flags, shared heap, empty payloads and invalid layouts bypass reuse', () => {
  const { take,read } = setup();
  for (const o of [{zone:null},{zone:''},{zone:' a'},{zone:'a\n'},{key:''},{key:'a'.repeat(8193)},
    {scope:'inventory'},{dynamic:true},{personal:true},{ui:true},{private:true},{mutable:true},
    {shareable:false},{immutable:false},{bytes:[]},{bytes:[new Uint8Array(0)]},
    {bytes:[new Uint8Array(new SharedArrayBuffer(4))]}]) {
    const a = take(o), b = take(o);
    assert.notEqual(a.value,b.value); assert.equal(read().witnessBytes,0);
    a.release(); b.release();
  }
  empty(read);
});

test('witness and metadata budgets bound memory, allow existing hits, return capacity', () => {
  for (const config of [{maxWitnessBytes:4},{maxEntries:1},{maxMetadataBytes:24}]) {
    const {take,read} = setup(config);
    const a = take(), b = take({zone:'yavin4'}), c = take();
    assert.equal(a.value,c.value); assert.equal(read().witnessEntries,1);
    assert.equal(read().bypasses,1); b.release(); a.release(); c.release(); empty(read);
    const d = take(); assert.equal(read().witnessEntries,1); d.release(); empty(read);
  }
  const {take,read} = setup({maxMetadataBytes:0});
  const x = take(); assert.equal(read().witnessEntries,0); x.release();
  assert.throws(()=>setup({maxEntries:Infinity}));
});

test('wrong type, spoofing, duplicate handle, foreign object and allocation errors are atomic', () => {
  const {gl,take,read} = setup();
  const live = take();
  const fake = new Uint16Array(2); Object.defineProperty(fake,Symbol.toStringTag,{value:'Uint8Array'});
  for (const o of [{kind:'program'},{bytes:[fake]},{bytes:[{[Symbol.toStringTag]:'Uint8Array'}]},
    {bytes:null},{sizeBytes:-1},{sizeBytes:Number.MAX_SAFE_INTEGER},{create:()=>null},
    {create:()=>live.value},{create:()=>new Fake().make()},{create:()=>gl.make('buffer')},
    {create:()=>{throw Error('driver failed');}},{create:()=>take().value},{destroy:null}])
    assert.throws(()=>take({zone:'naboo',...o}));
  assert.equal(read().activeRefs,1); assert.equal(read().activeObjects,1);
  assert.equal(read().failures,13); live.release(); empty(read);
  const failing = take({destroy:()=>{throw Error('cleanup');}});
  assert.throws(()=>failing.release(),/cleanup/); empty(read); assert.equal(failing.release(),false);
});

test('mutated or detached uploads are private, stale deleted objects never double-destroy', () => {
  const { gl,take,read } = setup();
  for (const mutate of [b=>b.fill(8), b=>structuredClone(b.buffer,{transfer:[b.buffer]})]) {
    const b = bytes(1,2,3,4);
    const a = take({bytes:[b],create:()=>{mutate(b);return gl.make();}});
    assert.equal(read().witnessEntries,0); a.release();
  }
  const a = take(), b = take();
  gl.destroy(a.value); gl.count = 0;
  const c = take();
  assert.equal(a.value,null); assert.equal(b.value,null); assert.equal(c.reused,false);
  assert.equal(a.release(),false); assert.equal(b.release(),false);
  assert.equal(read().invalidations,1); c.release(); empty(read);
});

test('loss never calls the driver during purge, restore cannot recycle stale lease identities', () => {
  const {gl,take,read,pool} = setup();
  const a = take(), b = take(), c = take({kind:'buffer',ui:true});
  gl.lose(); const n = gl.calls;
  pool.purge(); empty(read); assert.equal(read().lost,true);
  assert.throws(()=>take(),/lost/); assert.equal(a.release(),false); assert.equal(b.release(),false);
  assert.equal(c.value,null); assert.equal(gl.calls,n); assert.equal(gl.deleted.length,0);
  gl.restore(); assert.equal(read().generation,2);
  const d = take(); assert.equal(d.reused,false); assert.equal(c.release(),false); d.release();
  assert.throws(()=>take({create:()=>{const v=gl.make();gl.lose();return v;}}),/changed/);
  empty(read);
});

test('deterministic concurrent churn independently checks current and peak accounting', () => {
  let r = 17;
  const next = () => (r = Math.imul(1664525,r)+1013904223 >>> 0);
  const {take,read} = setup(), leases = [];
  let peak = 0;
  for (let i=0; i<700; ++i) {
    if (leases.length && ((next()>>>9)%2 || leases.length>32)) {
      const [v] = leases.splice(next()%leases.length,1); v.lease.release();
    } else {
      const id = next()%9, size = id + 4;
      const lease = take({bytes:[bytes(id)],owner:next()%4,sizeBytes:size});
      leases.push({lease,size});
    }
    const physical = new Map(leases.map(x=>[x.lease.value,x.size]));
    const logical = leases.reduce((a,b)=>a+b.size,0), unique = [...physical.values()].reduce((a,b)=>a+b,0);
    peak = Math.max(peak,logical-unique);
    const m = read();
    assert.deepEqual([m.logicalBytes,m.uniqueBytes,m.savedBytes,m.activeObjects,m.activeRefs,m.peakSavedBytes],
      [logical,unique,logical-unique,physical.size,leases.length,peak]);
  }
  for (const x of leases) x.lease.release();
  empty(read);
});

test('a changed region list during creation cannot qualify an unrelated allocation',()=>{
  const {gl,pool,read}=setup();
  const r=request(gl,{create:()=>{r.bytes[0]=bytes(9,8,7,6);return gl.make();}});
  const a=pool.acquire(r);
  assert.equal(read().witnessEntries,0);
  const b=pool.acquire(request(gl)); assert.notEqual(a.value,b.value);
  a.release(); b.release(); empty(read);
});

test('takeExclusive refuses shared objects without dropping either ref and transfers sole ownership exactly once',()=>{
  const {gl,read,take}=setup();
  const owner=Symbol(), a=take({owner}), b=take({owner:Symbol()});
  const original=a.value;
  assert.equal(a.takeExclusive(),null);
  assert.equal(b.takeExclusive(),null);
  assert.equal(read().activeRefs,2); assert.equal(read().witnessBytes,4);
  assert.equal(b.release(),true);
  assert.equal(a.takeExclusive(),original);
  assert.equal(a.value,null); assert.equal(a.takeExclusive(),null); assert.equal(a.release(),false);
  assert.equal(b.takeExclusive(),null);
  empty(read);
  assert.deepEqual(gl.deleted,[]);
  assert.equal(gl.isTexture(original),true);
  const next=take({owner});
  assert.notEqual(next.value,original); assert.equal(next.reused,false);
  gl.destroy(original); next.release(); empty(read);
});

test('takeExclusive respects invalidation, context loss and unindexed private leases',()=>{
  const {gl,read,take}=setup();
  const a=take({kind:'buffer',ui:true}), v=a.value;
  assert.equal(a.takeExclusive(),v); assert.equal(gl.isBuffer(v),true);
  gl.destroy(v); empty(read);
  const b=take(); gl.destroy(b.value);
  assert.equal(b.takeExclusive(),null); assert.equal(b.release(),false);
  assert.equal(read().invalidations,1); empty(read);
  const c=take();
  gl.lose(); const calls=gl.calls;
  assert.equal(c.takeExclusive(),null); assert.equal(c.release(),false);
  assert.equal(gl.calls,calls); empty(read);
  gl.restore(); assert.equal(c.takeExclusive(),null);
});
