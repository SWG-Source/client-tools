import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createPool } from '../public/native/shared-gl-pool.mjs';
import { createUploadTracker } from '../public/native/shared-gl-storage.mjs';

const TEX=0x0de1, A=0x8892, E=0x8893, STATIC=0x88e4, RGBA8=0x8058, RGBA=0x1908, U8=0x1401;
const F16=0x881a, F32=0x8814, HALF=0x140b, FLOAT=0x1406, PBO=0x88ec, BINDING=0x88ef, ALIGN=0x0cf5;
class Fake {
  canvas = new EventTarget();
  live = new Set();
  state = new Map([[BINDING,null],[ALIGN,4],[0x0cf2,0],[0x0cf3,0],[0x0cf4,0],[0x806d,0],[0x806e,0],
    [0x9240,false],[0x9241,false],[0x9243,0x9244]]);
  calls = [];
  create() { const x = {}; this.live.add(x); return x; }
  destroy(v) { assert.ok(this.live.delete(v)); }
  isTexture(v) { return this.live.has(v); }
  isBuffer(v) { return this.live.has(v); }
  isContextLost() { return false; }
  getParameter(k) { return this.state.get(k); }
  bindBuffer(k,b) { assert.equal(k,PBO); this.state.set(BINDING,b); }
  pixelStorei(k,v) { this.state.set(k,v); }
  texStorage2D(...a) { this.calls.push(['storage', ...a]); }
  texParameteri(...a) { this.calls.push(['param', ...a]); }
  texSubImage2D(...a) { this.calls.push(['sub', ...a]); }
  compressedTexSubImage2D(...a) { this.calls.push(['bc', ...a]); }
  bufferData(...a) { this.calls.push(['buffer', ...a]); }
}
const bytes = (...x) => Uint8Array.of(...x);
const tight = () => new Map([[ALIGN,1],[BINDING,null]]);
const setup = (options={},gl=new Fake()) => {
  const all = [];
  const tracker = createUploadTracker(gl, {onReady:(handle,d)=>all.push({handle,...d}),...options});
  return {gl,tracker,all,rec:(h,m,a,ps=tight())=>tracker.record(h,m,a,ps)};
};
const base = (w=1,h=1,n=1,fmt=RGBA8)=>[TEX,n,fmt,w,h];
const sub = (v=bytes(1,2,3,4),w=1,h=1,i=0,kind=U8)=>[TEX,i,0,0,w,h,RGBA,kind,v];
function chain(rec,h,heap=new Uint8Array(64).fill(3),filter=0x2601) {
  rec(h,'texStorage2D',base(4,2,3));
  rec(h,'texParameteri',[TEX,0x2801,0x2703]);
  rec(h,'texParameteri',[TEX,0x2800,filter]);
  rec(h,'texParameteri',[TEX,0x813d,2]);
  rec(h,'texSubImage2D',[...sub(heap,1,1,2),40]);
  rec(h,'texSubImage2D',[...sub(heap,4,2,0),0]);
  return rec(h,'texSubImage2D',[...sub(heap,2,1,1),32]);
}
test('complete 2D chain is canonical by level, supports SAB heap offsets and late full mip',()=>{
  const {gl,tracker,all,rec}=setup();
  const heap=new Uint8Array(new SharedArrayBuffer(1024)); heap.set(Array.from({length:64},(_,i)=>i));
  const h={}; assert.equal(chain(rec,h,heap),true);
  heap.fill(255);
  assert.equal(all.length,1); const d=all[0];
  assert.equal(d.handle,h); assert.equal(d.kind,'texture'); assert.equal(d.sizeBytes,44);
  assert.deepEqual(d.bytes.map(x=>x.length),[32,8,4]);
  assert.deepEqual(d.bytes.flatMap(x=>[...x]), Array.from({length:44},(_,i)=>i));
  assert.ok(d.bytes.every(x=>x.buffer instanceof ArrayBuffer));
  assert.deepEqual(tracker.stats(),{pending:0,pendingBytes:0});
  d.replay(gl);
  assert.deepEqual(gl.calls.map(a=>a[0]),['storage','param','param','param','sub','sub','sub']);
  assert.deepEqual(gl.calls[0],['storage',...base(4,2,3)]);
  assert.deepEqual(gl.calls.slice(-3).map(x=>x[2]),[0,1,2]);
  assert.equal(rec(h,'texSubImage2D',sub()),false);
  assert.equal(chain(rec,h),false); assert.equal(all.length,1);
  tracker.forget(h); assert.equal(chain(rec,h),true);
  assert.equal(all.length,2);
});

test('web buffers preserve exact subview and offset/length units across typed, raw and shared sources',()=>{
  const {gl,all,rec}=setup();
  const heap = new Uint16Array(new SharedArrayBuffer(24));
  heap.set([8,7,6,5,4,3,2,1]);
  const expect=new Uint8Array(heap.buffer,6,4).slice();
  assert.ok(rec(1,'bufferData',[A,heap.subarray(2,9),STATIC,1,2]));
  heap.fill(0); assert.deepEqual(all[0].bytes[0],expect);
  assert.ok(rec(2,'bufferData',[E,vm.runInNewContext('Uint8Array.of(1,2,3,4)'),STATIC,2,0]));
  assert.deepEqual(all[1].bytes[0],bytes(3,4)); assert.notEqual(all[0].key,all[1].key);
  assert.ok(rec(3,'bufferData',[A,bytes(9,8,7).buffer,STATIC]));
  assert.deepEqual(all[2].bytes[0],bytes(9,8,7));
  all[0].replay(gl); assert.deepEqual(gl.calls[0],['buffer',A,expect,STATIC]);
  assert.throws(()=>all[0].replay(new Fake()),/context/);
  assert.equal(rec(2,'bufferData',[A,bytes(9),STATIC]),false);
});

test('driver-supported compressed S3TC and BC5 allocations count full tail blocks and override lengths',()=>{
  const {gl,all,rec}=setup();
  for(const [fmt,block] of [[0x83f1,8],[0x83f2,16],[0x83f3,16],[0x8dbd,16]]){
    const h={},heap=new Uint8Array(128).fill(47);
    rec(h,'texStorage2D',base(8,4,4,fmt));
    for(let i=0; i<4; ++i) {
      const w=8>>i,height=Math.max(1,4>>i);
      assert.equal(rec(h,'compressedTexSubImage2D',[TEX,i,0,0,w,height,fmt,heap,3,i?block:2*block]),i===3);
    }
    const d=all.at(-1);
    assert.equal(d.sizeBytes,5*block); assert.deepEqual(d.bytes.map(x=>x.length),[2*block,block,block,block]);
    d.replay(gl); assert.equal(gl.calls.at(-1)[0],'bc'); assert.equal(gl.calls.at(-1).at(-1).length,block);
  }
  assert.equal(new Set(all.map(d=>d.key)).size,4);
});

test('Classic RGBA16F half and float conversions and RGBA32F preserve exact bytes and physical size',()=>{
  const {gl,all,rec}=setup();
  for(const [fmt,type,T,size] of [[F16,HALF,Uint16Array,8],[F16,FLOAT,Float32Array,8],[F32,FLOAT,Float32Array,16]]) {
    const data=new T([8,7,6,5,4,3,2,1]), h={};
    rec(h,'texStorage2D',base(1,1,1,fmt));
    assert.ok(rec(h,'texSubImage2D',[...sub(data,1,1,0,type),2]));
    const d=all.at(-1); assert.equal(d.sizeBytes,size); assert.equal(d.bytes[0].length,4*T.BYTES_PER_ELEMENT);
    d.replay(gl); assert.deepEqual(gl.calls.at(-1).at(-1),new T([6,5,4,3]));
  }
  assert.equal(new Set(all.map(d=>d.key)).size,3);
});

test('partial, duplicate, late-invalid, mutable, render-target, DOM and 3D texture writes stay private',()=>{
  const {rec,all,tracker}=setup();
  const bad=[
    ['texSubImage2D',sub(bytes(1,2,3,4),1,1)],['texSubImage2D',[TEX,0,1,0,2,1,RGBA,U8,new Uint8Array(8)]],
    ['texSubImage2D',sub(new Uint8Array(7),2)],['texSubImage2D',sub({},2)],
    ['texSubImage2D',sub(new Uint16Array(8),2)],['texSubImage2D',sub(8,2)],
    ['texSubImage2D',sub(new Uint8Array(8),2,1,0,HALF)],
    ['texSubImage2D',[...sub(new Uint8Array(8),2),1]],['texSubImage2D',[TEX,0,0,0,RGBA,U8,{}]],
    ['texParameteri',[TEX,0x813c,1]],['texParameteri',[TEX,0x2800,0x2703]],
    ['texParameterf',[TEX,0x84fe,2]],['framebufferTexture2D',[]],['generateMipmap',[TEX]],
    ['copyTexSubImage2D',[]],['texImage2D',[]],['texStorage2D',base()],['texSubImage3D',[]],
  ];
  for(const [method,args] of bad) {
    const h={}; rec(h,'texStorage2D',base(2,1,2));
    rec(h,method,args); rec(h,'texSubImage2D',sub(new Uint8Array(8),2)); rec(h,'texSubImage2D',sub(bytes(1,2,3,4),1,1,1));
    assert.equal(all.length,0,method); assert.equal(tracker.stats().pending,0);
  }
  const h={}; rec(h,'texStorage2D',base(2,1,2));
  rec(h,'texSubImage2D',sub(new Uint8Array(8),2));
  assert.deepEqual(tracker.stats(),{pending:1,pendingBytes:8});
  rec(h,'texSubImage2D',sub(new Uint8Array(8),2));
  assert.deepEqual(tracker.stats(),{pending:0,pendingBytes:0});
  for (const a of [[0x806f,1,RGBA8,1,1],[0x8513,1,RGBA8,1,1],base(3,3,1,0x83f1),base(1,1,2),base(1,1,1,0x81a5),base(0,2)]) {
    const h={}; rec(h,'texStorage2D',a); rec(h,'texSubImage2D',sub()); assert.equal(all.length,0);
  }
});

test('skip rows, PBO, flip, premultiplication and non-tight unpack state reject uploads',()=>{
  const {rec,all}=setup();
  for (const [k,v] of [[BINDING,{}],[ALIGN,8],[ALIGN,3],[0x0cf2,1],[0x0cf3,2],[0x0cf4,1],
    [0x806d,1],[0x806e,1],[0x9240,1],[0x9241,true],[0x9243,9]]) {
    const h={}; rec(h,'texStorage2D',base()); rec(h,'texSubImage2D',sub(),tight().set(k,v));
    assert.equal(all.length,0);
  }
});

test('compressed malformed offsets, short blocks or different formats are ineligible',()=>{
  const {rec,all}=setup();
  for (const a of [[0x83f1,bytes(0)],[0x83f1,new Uint8Array(11),1,9],[0x83f1,new Uint8Array(8),1,8],
    [0x83f3,new Uint8Array(8)],[0x83f1,8,32],[0x83f1,new Uint16Array(4)]]) {
    const h={}; rec(h,'texStorage2D',base(4,4,1,0x83f1));
    rec(h,'compressedTexSubImage2D',[TEX,0,0,0,4,4,...a]); assert.equal(all.length,0);
  }
});

test('invalid, streaming, partial, orphan and dynamic buffers do not qualify on later writes',()=>{
  const {rec,all}=setup();
  for (const a of [[A,32,STATIC],[A,null,STATIC],[A,bytes(1),0x88e0],[E,bytes(1),0x88e8],
    [A,bytes(1),STATIC,0,2],[A,bytes(1),STATIC,-1],[A,bytes(1),STATIC,1],[A,bytes(1),STATIC,0,1.5],
    [0x8a11,bytes(1),STATIC],[A,new Uint8Array(0),STATIC],[A,bytes(1).buffer,STATIC,0]]) {
    const h={}; rec(h,'bufferData',a); rec(h,'bufferData',[A,bytes(2),STATIC]); assert.equal(all.length,0);
  }
  const h={}; rec(h,'bufferSubData',[A,0,bytes(7)]); rec(h,'bufferData',[A,bytes(8),STATIC]);
  assert.equal(all.length,0);
});

test('bounded incomplete chains release on forget, failed upload or context loss',()=>{
  const {gl,tracker,rec,all}=setup({maxPendingBytes:8,maxObjectBytes:12,maxPending:1});
  rec(1,'texStorage2D',base(2,1,2)); rec(1,'texSubImage2D',sub(new Uint8Array(8),2));
  rec(2,'texStorage2D',base()); assert.equal(tracker.stats().pending,1);
  rec(1,'texSubImage2D',sub(bytes(1,2,3,4),1,1,1)); assert.equal(tracker.stats().pendingBytes,0);
  rec(3,'texStorage2D',base(2,2,1)); assert.equal(tracker.stats().pending,0);
  rec(4,'texStorage2D',base(2,1,2)); rec(4,'texSubImage2D',sub(new Uint8Array(8),2));
  tracker.forget(4); assert.equal(tracker.stats().pendingBytes,0);
  rec(5,'texStorage2D',base(2,1,2)); rec(5,'texSubImage2D',sub(new Uint8Array(8),2));
  gl.canvas.dispatchEvent(new Event('webglcontextlost')); assert.deepEqual(tracker.stats(),{pending:0,pendingBytes:0});
  rec(5,'texSubImage2D',sub(bytes(1,2,3,4),1,1,1)); assert.equal(all.length,0);
});

test('replay restores active unpack values and PBO on failure without changing virtual state',()=>{
  const {gl,all,rec}=setup(); chain(rec,{});
  gl.state.set(ALIGN,8).set(BINDING,{}).set(0x9240,true).set(0x0cf2,11).set(0x9243,0);
  const prior=new Map(gl.state); const d=all[0];
  assert.throws(()=>d.replay(new Fake()),/context/);
  gl.texSubImage2D=()=>{assert.equal(gl.state.get(BINDING),null);assert.equal(gl.state.get(0x0cf2),0);throw Error('lost write');};
  assert.throws(()=>d.replay(gl),/lost write/); assert.deepEqual(gl.state,prior);
});

test('two virtual owners consume one canonical replay witness, private fallback fails closed',()=>{
  const gl=new Fake(),pool=createPool(gl);
  const leases=[];
  const take = (owner,filter) => {
    const tracker = createUploadTracker(gl,{onReady:(handle,d)=>{
      leases.push(pool.acquire({...d,owner,zone:'dathomir',create:()=>gl.create(),destroy:v=>gl.destroy(v)}));
      for (const r of d.bytes) r.fill(0); // request is not the retained replay source
    }});
    chain((h,m,a)=>tracker.record(h,m,a,tight()),{},new Uint8Array(120).fill(61),filter);
    return tracker;
  };
  const ta=take(Symbol(),0x2601),tb=take(Symbol(),0x2601);
  const [a,b]=leases;
  assert.equal(a.value,b.value); assert.equal(b.reused,true);
  assert.equal(ta.stats().pendingBytes+tb.stats().pendingBytes,0);
  assert.equal(pool.stats().witnessBytes,44); assert.equal(pool.stats().savedBytes,44);
  assert.equal(a.replayable,true); a.release(); assert.equal(a.replayable,false); assert.equal(a.replay(gl),false);
  assert.throws(()=>b.replay(new Fake()),/Foreign/);
  assert.equal(b.replay(gl),true);
  assert.ok(gl.calls.slice(-3).every(c=>c.at(-1).every(x=>x===61)));
  take(Symbol(),0x2600); assert.notEqual(leases[2].value,b.value);
  b.release(); leases[2].release(); assert.equal(pool.stats().witnessBytes,0);
  const tiny=createPool(gl,{maxWitnessBytes:1});
  const {rec,all}=setup({},gl); chain(rec,{});
  const l=tiny.acquire({...all[0],zone:'rori',create:()=>gl.create(),destroy:v=>gl.destroy(v)});
  assert.equal(l.replayable,false); assert.equal(l.replay(gl),false); l.release();
});

test('disposing a virtual session drops staged bytes, unhooks loss listeners and stops admission',()=>{
  const { gl, rec, tracker, all } = setup();
  const h={};
  rec(h,'texStorage2D',base(2,1,2)); rec(h,'texSubImage2D',sub(new Uint8Array(8),2));
  let removed=0;
  const off=gl.canvas.removeEventListener.bind(gl.canvas);
  gl.canvas.removeEventListener=(...args)=>{++removed;off(...args);};
  tracker.dispose(); tracker.dispose();
  assert.equal(removed,1);
  assert.deepEqual(tracker.stats(),{pending:0,pendingBytes:0});
  assert.equal(rec({},'bufferData',[A,bytes(1),STATIC]),false); assert.equal(all.length,0);
});

test('taking the sole canonical allocation invalidates its replay plan and frees all CPU witnesses',()=>{
  const {gl,rec,all}=setup(); chain(rec,{});
  const pool=createPool(gl);
  const lease=pool.acquire({...all[0],zone:'rori',owner:Symbol(),create:()=>gl.create(),destroy:v=>gl.destroy(v)});
  const value=lease.value;
  assert.ok(lease.replayable);
  assert.equal(lease.takeExclusive(),value);
  assert.equal(lease.replayable,false); assert.equal(lease.replay(gl),false);
  assert.equal(pool.stats().witnessBytes,0); assert.equal(pool.stats().metadataBytes,0);
  assert.equal(pool.stats().activeRefs,0); assert.equal(gl.live.size,1);
  gl.destroy(value);
});

test('full-width Demand slices at arbitrary row boundaries reconstruct identical RGBA mip bytes',()=>{
  for(const [fmt,type,T,physical] of [[RGBA8,U8,Uint8Array,4],[F16,HALF,Uint16Array,8],
      [F16,FLOAT,Float32Array,8],[F32,FLOAT,Float32Array,16]]) {
    const {gl,all,rec,tracker}=setup();
    const w=5,h=19, data=new T(w*h*4), tail=new T(2*9*4);
    for(let i=0;i<data.length;++i) data[i]=(i*19)%241;
    for(let i=0;i<tail.length;++i) tail[i]=(i*23)%47;
    const a={},b={};
    for(const key of [a,b]) rec(key,'texStorage2D',base(w,h,2,fmt));
    rec(a,'texSubImage2D',sub(data,w,h,0,type));
    assert.equal(rec(a,'texSubImage2D',sub(tail,2,9,1,type)),true);
    const put=(i,from,rows,srcWidth=5,source=data)=>{
      const count=rows*srcWidth*4;
      const heap=new T(new SharedArrayBuffer((count+9)*T.BYTES_PER_ELEMENT));
      heap.set(source.subarray(from*srcWidth*4,(from+rows)*srcWidth*4),5);
      const result=rec(b,'texSubImage2D',[TEX,i,0,from,srcWidth,rows,RGBA,type,heap.subarray(1),4]);
      heap.fill(77);
      return result;
    };
    assert.equal(put(0,7,8),false);
    assert.equal(put(1,5,4,2,tail),false);
    assert.equal(put(0,15,4),false);
    assert.equal(put(1,0,5,2,tail),false);
    assert.equal(put(0,0,6),false); // one missing row
    assert.equal(all.length,1);
    assert.equal(tracker.stats().pendingBytes,(5*19+2*9)*4*T.BYTES_PER_ELEMENT);
    assert.equal(put(0,6,1),true);
    assert.equal(tracker.stats().pendingBytes,0);
    const [whole,fragmented]=all;
    assert.equal(fragmented.sizeBytes,(5*19+2*9)*physical);
    assert.equal(whole.key,fragmented.key);
    assert.deepEqual(fragmented.bytes,whole.bytes);
    fragmented.replay(gl);
    assert.deepEqual(gl.calls.slice(-2).map(x=>x.at(-1)),[data,tail]);
  }
});

test('sliced DXT1, DXT3, DXT5 and BC5 keep exact block rows, level ordering and small tails',()=>{
  for (const [fmt,block] of [[0x83f1,8],[0x83f2,16],[0x83f3,16],[0x8dbd,16]]) {
    const {gl,all,rec,tracker}=setup();
    const h={}, whole={}, packed=[];
    for (const key of [whole,h]) rec(key,'texStorage2D',base(16,32,6,fmt));
    for(let level=0;level<6;level++) {
      const w=Math.max(1,16>>level), height=Math.max(1,32>>level);
      const size=Math.ceil(w/4)*Math.ceil(height/4)*block;
      const bytes=Uint8Array.from({length:size},(_,i)=>(level*29+i)%253);
      packed.push(bytes);
      rec(whole,'compressedTexSubImage2D',[TEX,level,0,0,w,height,fmt,bytes]);
    }
    const put=(level,y,rows)=>{
      const w=Math.max(1,16>>level), stride=Math.ceil(w/4)*block;
      const n=Math.ceil(rows/4)*stride;
      const heap=new Uint8Array(new SharedArrayBuffer(n+20));
      heap.set(packed[level].subarray(y/4*stride,y/4*stride+n),11);
      const result=rec(h,'compressedTexSubImage2D',[TEX,level,0,y,w,rows,fmt,heap,11,n]);
      heap.fill(0);
      return result;
    };
    for(const [i,y,height] of [[0,20,12],[0,0,4],[2,4,4],[1,0,4],[5,0,1],[4,0,2],
        [2,0,4],[3,0,4],[0,4,16],[1,12,4]]) assert.equal(put(i,y,height),false);
    assert.equal(all.length,1); assert.equal(put(1,4,8),true);
    assert.deepEqual(all[1].bytes,packed);
    assert.deepEqual(all[0].bytes,all[1].bytes); assert.equal(all[0].key,all[1].key);
    all[1].replay(gl);
    assert.deepEqual(gl.calls.filter(c=>c[0]==='bc').map(c=>c.at(-1)),packed);
    assert.deepEqual(tracker.stats(),{pending:0,pendingBytes:0});
  }
});

test('a one-row hole, overlapping or mixed-component slices and invalid BC edges cannot be indexed',()=>{
  const {all,rec,tracker}=setup();
  const w=4,h=8;
  for (const [y,n,type] of [[1,2,U8],[2,1,U8],[7,2,U8],[-1,1,U8],[3.5,1,U8],[3,1.5,U8]]) {
    const key={};
    rec(key,'texStorage2D',base(w,h));
    rec(key,'texSubImage2D',[TEX,0,0,0,w,3,RGBA,U8,new Uint8Array(48)]);
    rec(key,'texSubImage2D',[TEX,0,0,y,w,n,RGBA,type,new Uint8Array(128)]);
    assert.equal(tracker.stats().pendingBytes,0);
    rec(key,'texSubImage2D',sub(new Uint8Array(128),w,h));
    assert.equal(all.length,0);
  }
  const half={};
  rec(half,'texStorage2D',base(w,h,1,F16));
  rec(half,'texSubImage2D',[TEX,0,0,0,w,4,RGBA,HALF,new Uint16Array(64)]);
  rec(half,'texSubImage2D',[TEX,0,0,4,w,4,RGBA,FLOAT,new Float32Array(64)]);
  assert.equal(all.length,0); assert.equal(tracker.stats().pendingBytes,0);
  for(const [y,n] of [[0,4],[3,4],[4,3],[4,5],[1,7]]) {
    const key={}; rec(key,'texStorage2D',base(4,8,1,0x8dbd));
    rec(key,'compressedTexSubImage2D',[TEX,0,0,0,4,4,0x8dbd,new Uint8Array(16)]);
    rec(key,'compressedTexSubImage2D',[TEX,0,0,y,4,n,0x8dbd,new Uint8Array(32),0,16]);
    assert.equal(all.length,0); assert.equal(tracker.stats().pendingBytes,0);
  }
  const gap={};
  rec(gap,'texStorage2D',base(1,4));
  rec(gap,'texSubImage2D',sub(bytes(1,2,3,4)));
  rec(gap,'texSubImage2D',[TEX,0,0,2,1,2,RGBA,U8,new Uint8Array(8)]);
  assert.equal(all.length,0); tracker.forget(gap); assert.equal(tracker.stats().pendingBytes,0);
});

test('first slice reserves the whole level once and enforces a shared pending budget across handles',()=>{
  const {all,rec,tracker}=setup({maxPendingBytes:32,maxObjectBytes:32});
  rec(1,'texStorage2D',base(2,4)); rec(2,'texStorage2D',base(2,4));
  rec(1,'texSubImage2D',sub(new Uint8Array(8),2));
  assert.equal(tracker.stats().pendingBytes,32);
  rec(2,'texSubImage2D',sub(new Uint8Array(8),2)); // no duplicate reservation
  assert.deepEqual(tracker.stats(),{pending:1,pendingBytes:32});
  rec(1,'texSubImage2D',[TEX,0,0,1,2,3,RGBA,U8,new Uint8Array(24)]);
  assert.equal(all.length,1); assert.equal(tracker.stats().pendingBytes,0);
  rec(3,'texStorage2D',base(2,4)); rec(3,'texSubImage2D',sub(new Uint8Array(8),2));
  tracker.forget(3); assert.equal(tracker.stats().pendingBytes,0);
});

test('engine-scoped file-backed sliced and ordinary uploads share one exact canonical replay across planets',()=>{
  const gl=new Fake(), pool=createPool(gl);
  const leases=[], approvedEngine='trusted-renderer-1';
  function upload(planet,sliced) {
    const tracker=createUploadTracker(gl,{onReady:(h,d)=>{
      leases.push(pool.acquire({...d,owner:Symbol(planet),zone:approvedEngine,create:()=>gl.create(),destroy:v=>gl.destroy(v)}));
    }});
    const k={},w=128,h=1024,src=Uint8Array.from({length:w*h*4},(_,i)=>((i>>>9)+i)&255);
    tracker.record(k,'texStorage2D',base(w,h),tight());
    const rows=sliced?64:h;
    for(let y=0;y<h;y+=rows) tracker.record(k,'texSubImage2D',
      [TEX,0,0,y,w,rows,RGBA,U8,src,y*w*4],tight());
    tracker.dispose();
    return src;
  }
  const expected=upload('rori',false); upload('tatooine',true);
  const [a,b]=leases;
  assert.equal(a.value,b.value); assert.equal(b.reused,true);
  assert.equal(pool.stats().witnessBytes,expected.length);
  assert.equal(pool.stats().savedBytes,expected.length);
  assert.equal(a.takeExclusive(),null); assert.ok(a.replay(gl));
  assert.deepEqual(gl.calls.at(-1).at(-1),expected);
  a.release(); b.release(); assert.equal(pool.stats().witnessBytes,0);
});
