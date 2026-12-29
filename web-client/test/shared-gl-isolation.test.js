// Private broker isolation tests. A deliberately small GL state ledger,
// with no real browser context, GPU, account, gameplay or network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSharedGl } from '../public/native/shared-gl.mjs';

function context() {
  const maps=new Map(), buffers=new Map(), elements=new Map(), pixel=new Map(), indexed=new Map();
  const samplers=new Map(), attributes=new Map();
  const errors=[], hits={read:0,errors:0,uniform:0,draw:0};
  let attr=null, unit=0, program=null, seq=100000, clip=[0,0,64,64];
  const GL={
    canvas:new EventTarget(),NO_ERROR:0,INVALID_OPERATION:0x502,INVALID_ENUM:0x500,INVALID_VALUE:0x501,
    TEXTURE_2D:0x0de1,TEXTURE_CUBE_MAP:0x8513,TEXTURE0:0x84c0,TEXTURE_BINDING_2D:0x8069,
    TEXTURE_BINDING_CUBE_MAP:0x8514,RGBA8:0x8058,RGBA:0x1908,UNSIGNED_BYTE:0x1401,
    STATIC_DRAW:0x88e4,ARRAY_BUFFER:0x8892,ELEMENT_ARRAY_BUFFER:0x8893,PIXEL_UNPACK_BUFFER:0x88ec,
    PIXEL_UNPACK_BUFFER_BINDING:0x88ef,COPY_WRITE_BUFFER:0x8f37,COPY_WRITE_BUFFER_BINDING:0x8f37,
    ELEMENT_ARRAY_BUFFER_BINDING:0x8895,ARRAY_BUFFER_BINDING:0x8894,UNPACK_ALIGNMENT:0x0cf5,
    UNPACK_ROW_LENGTH:0x0cf2,UNPACK_IMAGE_HEIGHT:0x806e,UNPACK_SKIP_ROWS:0x0cf3,
    UNPACK_SKIP_IMAGES:0x806d,UNPACK_SKIP_PIXELS:0x0cf4,UNPACK_COLORSPACE_CONVERSION_WEBGL:0x9243,
    UNPACK_FLIP_Y_WEBGL:0x9240,UNPACK_PREMULTIPLY_ALPHA_WEBGL:0x9241,BROWSER_DEFAULT_WEBGL:0x9244,
    getError() { ++hits.errors; return errors.shift() ?? 0; }, isContextLost() {return false;},
    failStorage:false,
    renderbufferStorage(){if(gl.failStorage)errors.push(gl.OUT_OF_MEMORY);},
    checkFramebufferStatus(){return gl.failStorage?gl.FRAMEBUFFER_INCOMPLETE_ATTACHMENT:gl.FRAMEBUFFER_COMPLETE;},
    activeTexture(n) {
      if(n < gl.TEXTURE0 || n >= gl.TEXTURE0+8) { errors.push(gl.INVALID_ENUM); return; }
      unit=n-gl.TEXTURE0;
    },
    bindTexture(t,v) {
      if(v && v.target && v.target!==t){errors.push(gl.INVALID_OPERATION);return;}
      if(v)v.target=t;
      maps.set(unit+':'+t,v);
    },
    texSubImage2D(t,l,x,y,w,h,f,c,b) {
      const handle=maps.get(unit+':'+t);
      if (!handle) { errors.push(gl.INVALID_OPERATION);return; }
      handle.pixels=b.slice();
    },
    getParameter(n) {
      ++hits.read;
      if(n===gl.TEXTURE_BINDING_2D)return maps.get(unit+':'+gl.TEXTURE_2D)??null;
      if(n===gl.TEXTURE_BINDING_CUBE_MAP)return maps.get(unit+':'+gl.TEXTURE_CUBE_MAP)??null;
      if(n===gl.ELEMENT_ARRAY_BUFFER_BINDING)return elements.get(attr)??null;
      if(n===gl.ARRAY_BUFFER_BINDING)return buffers.get(gl.ARRAY_BUFFER)??null;
      if(n===gl.COPY_WRITE_BUFFER_BINDING)return buffers.get(gl.COPY_WRITE_BUFFER)??null;
      if(n===gl.PIXEL_UNPACK_BUFFER_BINDING)return buffers.get(gl.PIXEL_UNPACK_BUFFER)??null;
      if(n===gl.CURRENT_PROGRAM)return program;
      if(n===gl.SAMPLER_BINDING)return samplers.get(unit)??null;
      if(n===gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS)return 8;
      if(n===gl.MAX_UNIFORM_BUFFER_BINDINGS)return 12;
      if(n===gl.UNIFORM_BUFFER_OFFSET_ALIGNMENT)return 256;
      if(n===gl.MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS)return 4;
      if(n===gl.MAX_VERTEX_ATTRIBS)return 16;
      if(n===gl.SCISSOR_BOX)return clip;
      if(n===gl.ACTIVE_TEXTURE)return gl.TEXTURE0+unit;
      return pixel.get(n)??0;
    },
    pixelStorei(k,v){
      if (k === gl.UNPACK_ALIGNMENT && ![1,2,4,8].includes(v)) {errors.push(gl.INVALID_VALUE);return;}
      pixel.set(k,v);
    },
    drawArrays(){++hits.draw;},
    getUniformLocation(p,key){return {kind:'UniformLocation',p,key};},
    uniform1i(location){ if(location?.p!==program) errors.push(gl.INVALID_OPERATION); else ++hits.uniform; },
    attachShader(p,s){ p.attached??=[];p.attached.push(s); },
    getAttachedShaders(p){ return p.attached ?? []; },
    getUniform(p,location){ return location?.p === p ? 4 : 0; },
    bindVertexArray(v){ attr=v; },
    bindBuffer(t,v){ if(t===gl.ELEMENT_ARRAY_BUFFER)elements.set(attr,v);else buffers.set(t,v); },
    bufferData(t,data){ (t===gl.ELEMENT_ARRAY_BUFFER?elements.get(attr):buffers.get(t)).contents=data.slice(); },
    bufferSubData(t,index,data){ (t===gl.ELEMENT_ARRAY_BUFFER?elements.get(attr):buffers.get(t)).contents.set(data,index); },
    linkProgram(v){v.linked=!v.fail;},
    getProgramParameter(v,key){if(key===gl.LINK_STATUS){++hits.read;return !!v.linked;}},
    useProgram(v){
      if(v&&!v.linked){errors.push(gl.INVALID_OPERATION);return;}
      if(program && program!==v && program.pendingDelete)program.deleted=true;
      program=v;
    },
    deleteProgram(v){if(v===program)v.pendingDelete=true;else v.deleted=true;},
    scissor(x,y,w,h){if(w<0||h<0)errors.push(gl.INVALID_VALUE);else clip=[x,y,w,h];},
    bindSampler(index,v){
      index>>>=0;
      if(index>=8)errors.push(gl.INVALID_VALUE);else samplers.set(index,v);
    },
    bindBufferBase(t,index,v){
      index>>>=0;
      if(index>=(t===gl.UNIFORM_BUFFER?12:4)){errors.push(gl.INVALID_VALUE);return;}
      indexed.set(t+':'+index,v);
      buffers.set(t,v);
    },
    bindBufferRange(t,index,v,offset,size){
      if(v && (offset<0||size<=0||(t===gl.UNIFORM_BUFFER?offset%256:(offset%4||size%4)))){
        errors.push(gl.INVALID_VALUE);return;
      }
      this.bindBufferBase(t,index,v);
    },
    getIndexedParameter(binding,index){
      const target=binding===gl.UNIFORM_BUFFER_BINDING?gl.UNIFORM_BUFFER:gl.TRANSFORM_FEEDBACK_BUFFER;
      return indexed.get(target+':'+index)??null;
    },
    vertexAttrib4f(index,...args){
      index>>>=0;
      if(index>=16)errors.push(gl.INVALID_VALUE);else attributes.set(index,args);
    },
    getVertexAttrib(index){return attributes.get(index>>>0);},
  };
  const gl=new Proxy(GL,{get(o,k){
    if(k in o) return o[k];
    if(typeof k!=='string')return undefined;
    if(/^[A-Z0-9_]+$/.test(k)) return o[k]=++seq;
    if(k.startsWith('create'))return o[k]=()=>({kind:k.slice(6),id:++seq});
    if(k.startsWith('delete'))return o[k]=v=>{if(v)v.deleted=true;};
    if(k.startsWith('is'))return o[k]=v=>v && v.kind===k.slice(2)&&!v.deleted;
    return o[k]=()=>{};
  }});
  const hub=createSharedGl(gl);
  const realms = [], sessions=[];
  function attach() {
    const realm={Array, WebGLTexture:class {}, WebGLBuffer:class {}, WebGLProgram:class {},
      WebGLShader:class {}, WebGLUniformLocation:class {}, WebGLSync:class {}};
    realms.push(realm);
    const session=hub.attach({width:64,height:64,ownerDocument:{defaultView:realm},getContext:()=>({})},{});
    sessions.push(session);
    session.setPlanet('rori');
    return session.context;
  }
  const a=attach(), b=attach();
  return {a,b,gl,hub,hits,realms,sessions,attach};
}
function texture(g) {
  const t=g.createTexture();
  g.bindTexture(g.TEXTURE_2D,t);g.swgMarkStatic('texture');
  g.texStorage2D(g.TEXTURE_2D,1,g.RGBA8,1,1);
  g.texSubImage2D(g.TEXTURE_2D,0,0,0,1,1,g.RGBA,g.UNSIGNED_BYTE,Uint8Array.of(3,4,5,6));
  return t;
}
function geometry(g) {
  const buf=g.createBuffer();
  g.bindBuffer(g.ELEMENT_ARRAY_BUFFER,buf);
  g.swgMarkStatic('buffer');
  g.bufferData(g.ELEMENT_ARRAY_BUFFER,Uint8Array.of(1,2,3,4),g.STATIC_DRAW);
  return buf;
}
function check(label,fn) {
  test(label, () => {
    const ctx=context();
    try { fn(ctx); }
    finally { ctx.hub.dispose(); }
  });
}
check('failed cube-to-2D bind cannot redirect later writes into the sibling texture',({a,b,gl,hub})=>{
  texture(a);const original=gl.getParameter(gl.TEXTURE_BINDING_2D);
  texture(b);assert.equal(hub.stats().savedBytes,4,'fixture needs identical pooled 2D texture');
  const wrong=b.createTexture();
  b.bindTexture(b.TEXTURE_CUBE_MAP,wrong);
  b.bindTexture(b.TEXTURE_2D,wrong);
  assert.equal(b.getError(),gl.INVALID_OPERATION,'invalid cube-to-2D bind must fail');
  b.texSubImage2D(b.TEXTURE_2D,0,0,0,1,1,b.RGBA,b.UNSIGNED_BYTE,Uint8Array.of(9,9,9,9));
  assert.deepEqual([...original.pixels],[3,4,5,6],'a rejected bind corrupted the sibling texture');
});
check('invalid activeTexture cannot suppress copy-on-write for the previously bound unit',({a,b,gl,hub})=>{
  texture(a);const original=gl.getParameter(gl.TEXTURE_BINDING_2D);
  texture(b);assert.equal(hub.stats().savedBytes,4);
  b.activeTexture(gl.TEXTURE0+8);
  assert.equal(b.getError(),gl.INVALID_ENUM);
  b.texSubImage2D(b.TEXTURE_2D,0,0,0,1,1,b.RGBA,b.UNSIGNED_BYTE,Uint8Array.of(9,9,9,9));
  assert.deepEqual([...original.pixels],[3,4,5,6],'invalid activeTexture corrupted the sibling texture');
});
check('index copy-on-write via COPY_WRITE_BUFFER preserves unrelated current VAO',({a,b,hub})=>{
  geometry(a);const source=geometry(b);
  assert.equal(hub.stats().savedBytes,4,'fixture needs shared indices');
  const v=b.createVertexArray();b.bindVertexArray(v);
  const other=b.createBuffer();
  b.bindBuffer(b.ELEMENT_ARRAY_BUFFER,other);
  b.bufferData(b.ELEMENT_ARRAY_BUFFER,Uint8Array.of(8,7,6,5),b.STATIC_DRAW);
  b.bindBuffer(b.COPY_WRITE_BUFFER,source);
  b.bufferSubData(b.COPY_WRITE_BUFFER,0,Uint8Array.of(7));
  assert.equal(b.getParameter(b.ELEMENT_ARRAY_BUFFER_BINDING),other,'index replay overwrote unrelated VAO element binding');
});
check('attachment replay does not leave a hidden binding on a previously untouched unit',({a,b,hub})=>{
  texture(a);const t=texture(b);assert.equal(hub.stats().savedBytes,4);
  const fb=b.createFramebuffer(); b.bindFramebuffer(b.FRAMEBUFFER,fb);
  b.activeTexture(b.TEXTURE0+5);
  assert.equal(b.getParameter(b.TEXTURE_BINDING_2D),null);
  b.framebufferTexture2D(b.FRAMEBUFFER,b.COLOR_ATTACHMENT0,b.TEXTURE_2D,t,0);
  assert.equal(b.getParameter(b.TEXTURE_BINDING_2D),null,'framebuffer COW left a texture bound on a fresh unit');
});
check('programs, shaders, uniform locations and returned names stay in their own realm',({a,b,gl,hits,realms})=>{
  const p=a.createProgram(), q=b.createProgram();
  assert.ok(p instanceof realms[0].WebGLProgram);
  assert.ok(!(p instanceof realms[1].WebGLProgram));
  p.name=q.name=17;
  a.linkProgram(p); b.linkProgram(q);
  a.useProgram(p); b.useProgram(q);
  assert.equal(a.getParameter(a.CURRENT_PROGRAM),p);
  assert.equal(b.getParameter(b.CURRENT_PROGRAM),q);
  b.useProgram(p);
  assert.equal(b.getError(),gl.INVALID_OPERATION);
  assert.equal(b.getParameter(b.CURRENT_PROGRAM),q);
  const shader=a.createShader(a.VERTEX_SHADER);
  b.attachShader(q,shader); assert.equal(b.getError(),gl.INVALID_OPERATION);
  a.attachShader(p,shader);
  assert.equal(a.getAttachedShaders(p)[0],shader);
  const loc=a.getUniformLocation(p,'paint');
  assert.ok(loc instanceof realms[0].WebGLUniformLocation);
  a.uniform1i(loc,4); assert.equal(a.getUniform(p,loc),4);
  b.uniform1i(loc,4); assert.equal(b.getError(),gl.INVALID_OPERATION);
  assert.equal(hits.uniform,1);
  a.currentProgram=p; b.currentProgram=q;
  assert.equal(a.currentProgram,p); assert.equal(b.currentProgram,q);
  b.deleteProgram(p); assert.equal(b.getError(),gl.INVALID_OPERATION);
  assert.equal(a.isProgram(p),true); assert.equal(b.isProgram(p),false);
  a.deleteProgram(p); a.deleteProgram(p); assert.equal(a.getError(),gl.NO_ERROR);
});
check('virtual texture handles and numeric SDK names never escape to a sibling',({a,b,gl,realms,hub})=>{
  const one=texture(a), two=texture(b);
  one.name=4; two.name=9;
  assert.ok(one instanceof realms[0].WebGLTexture);
  assert.equal(hub.stats().savedBytes,4);
  assert.equal(b.getParameter(b.TEXTURE_BINDING_2D).name,9);
  assert.equal(a.getParameter(a.TEXTURE_BINDING_2D).name,4);
  assert.equal(a.isTexture(two),false);
  a.bindTexture(a.TEXTURE_2D,two); assert.equal(a.getError(),gl.INVALID_OPERATION);
  assert.equal(a.getParameter(a.TEXTURE_BINDING_2D),one);
  a.deleteTexture(two); assert.equal(a.getError(),gl.INVALID_OPERATION);
  assert.equal(b.isTexture(two),true);
});
check('rejected pixel-store alignment never enters another session or a later restore',({a,b,gl})=>{
  a.pixelStorei(a.UNPACK_ALIGNMENT,1);
  a.pixelStorei(a.UNPACK_ALIGNMENT,3);
  assert.equal(a.getError(),gl.INVALID_VALUE);
  assert.equal(b.getParameter(b.UNPACK_ALIGNMENT),4);
  assert.equal(a.getParameter(a.UNPACK_ALIGNMENT),1);
  assert.equal(a.getError(),gl.NO_ERROR);
});
check('pre-attached textures stay private even if later marked as static storage',({a,b,hub})=>{
  for (const g of [a,b]) {
    const t=g.createTexture();
    g.bindTexture(g.TEXTURE_2D,t);
    g.bindFramebuffer(g.FRAMEBUFFER,g.createFramebuffer());
    g.framebufferTexture2D(g.FRAMEBUFFER,g.COLOR_ATTACHMENT0,g.TEXTURE_2D,t,0);
    g.swgMarkStatic('texture');
    g.texStorage2D(g.TEXTURE_2D,1,g.RGBA8,1,1);
    g.texSubImage2D(g.TEXTURE_2D,0,0,0,1,1,g.RGBA,g.UNSIGNED_BYTE,Uint8Array.of(3,4,5,6));
  }
  assert.equal(hub.stats().activeRefs,0);
});
check('ordinary texture, element and vertex binds and draw calls do not synchronize with the driver',({a,hits})=>{
  const t=texture(a), ib=geometry(a), vb=a.createBuffer();
  const ubo=a.createBuffer();
  a.bindBuffer(a.UNIFORM_BUFFER,ubo);
  a.bufferData(a.UNIFORM_BUFFER,new Uint8Array(256),a.STREAM_DRAW);
  const before={...hits};
  for (let i=0;i<100;i++){
    a.activeTexture(a.TEXTURE0);
    a.bindTexture(a.TEXTURE_2D,t);
    a.bindBuffer(a.ELEMENT_ARRAY_BUFFER,ib);
    a.bindBuffer(a.ARRAY_BUFFER,vb);
    a.bindBuffer(a.UNIFORM_BUFFER,ubo);
    a.bufferSubData(a.UNIFORM_BUFFER,0,Uint8Array.of(i,0,0,0));
    a.bindBufferRange(a.UNIFORM_BUFFER,0,ubo,0,256);
    a.drawArrays(a.TRIANGLES,0,3);
  }
  assert.deepEqual(hits,{...before,draw:100});
});

check('a mark does not follow a different binding or promote a second allocation',({a,b,hub})=>{
  for (const g of [a,b]) {
    const first=g.createBuffer(), next=g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER,first);
    g.swgMarkStatic('buffer');
    g.bindBuffer(g.ARRAY_BUFFER,next);
    g.bufferData(g.ARRAY_BUFFER,Uint8Array.of(1,2,3,4),g.STATIC_DRAW);
    g.swgMarkStatic('buffer');
    g.bufferData(g.ARRAY_BUFFER,Uint8Array.of(1,2,3,4),g.STATIC_DRAW);
  }
  assert.equal(hub.stats().activeRefs,0);
});

function linked(g) {
  const p=g.createProgram();
  g.linkProgram(p);
  assert.equal(g.getProgramParameter(p,g.LINK_STATUS),true);
  g.useProgram(p);
  return p;
}
check('ordinary deletion of the active program clears the physical binding',({a,gl})=>{
  const p=linked(a), physical=gl.getParameter(gl.CURRENT_PROGRAM);
  a.deleteProgram(p);
  assert.equal(gl.getParameter(gl.CURRENT_PROGRAM),null);
  assert.equal(physical.deleted,true);
});
check('closing a client retires its active program without a subsequent draw',({a,gl,sessions,attach})=>{
  linked(a);
  const physical=gl.getParameter(gl.CURRENT_PROGRAM);
  attach(); // attach yields the dispatch slot, the actual program is still bound
  sessions[0].dispose();
  assert.equal(gl.getParameter(gl.CURRENT_PROGRAM),null);
  assert.equal(physical.deleted,true);
});
check('disposing an inactive client preserves its sibling program and pending error',({a,b,gl,sessions})=>{
  linked(a);
  const p=linked(b), loc=b.getUniformLocation(p,'paint');
  b.useProgram(null);
  b.uniform1i(loc,4);
  b.useProgram(p);
  sessions[0].dispose();
  assert.equal(b.getParameter(gl.CURRENT_PROGRAM),p);
  assert.equal(b.getError(),gl.INVALID_OPERATION);
  assert.equal(b.getError(),gl.NO_ERROR);
});
check('undrained driver errors die with the session',({a,b,gl,sessions})=>{
  const loc=a.getUniformLocation(linked(a),'paint');
  a.useProgram(null);
  a.uniform1i(loc,4); // raw driver rejects the write, no getError before close
  sessions[0].dispose();
  assert.equal(b.getError(),gl.NO_ERROR);
});
check('failed useProgram cannot expose the sibling program on reactivation',({a,b,gl})=>{
  const p=linked(a), bad=a.createProgram();
  a.useProgram(bad);
  assert.equal(a.getError(),gl.INVALID_OPERATION);
  linked(b);
  const sibling=gl.getParameter(gl.CURRENT_PROGRAM);
  const restored=a.getParameter(a.CURRENT_PROGRAM);
  assert.notEqual(restored,sibling,'raw sibling program escaped');
  assert.equal(restored,p);
  assert.equal(a.getError(),gl.NO_ERROR);
});
check('normal program switches do not read the driver after link status',({a,hits})=>{
  const p=linked(a), q=linked(a);
  const before={...hits};
  for(let i=0;i<100;i++)a.useProgram(i%2?p:q);
  assert.deepEqual(hits,before);
});
check('invalid scissor cannot adopt the sibling clip on reactivation',({a,b,gl})=>{
  a.scissor(4,6,8,10);
  a.scissor(0,0,-1,8);
  assert.equal(a.getError(),gl.INVALID_VALUE);
  b.scissor(1,2,3,4);
  assert.deepEqual(a.getParameter(a.SCISSOR_BOX),[4,6,8,10]);
  assert.equal(a.getError(),gl.NO_ERROR);
});
for (const [op,issue] of [
  ['sampler',g=>g.bindSampler(8,null)],
  ['uniform block',g=>g.bindBufferRange(g.UNIFORM_BUFFER,12,null,0,256)],
  ['transform feedback',g=>g.bindBufferBase(g.TRANSFORM_FEEDBACK_BUFFER,4,null)],
  ['attribute',g=>g.vertexAttrib4f(16,1,1,1,1)],
]) check('rejected '+op+' index stays out of the shared restore set',({a,b,gl,sessions})=>{
  issue(a);
  assert.equal(a.getError(),gl.INVALID_VALUE);
  sessions[0].dispose();
  assert.equal(b.getError(),gl.NO_ERROR);
});

check('re-link failure of a current program cannot select the next client program',({a,b,gl})=>{
  const p=linked(a);
  gl.getParameter(gl.CURRENT_PROGRAM).fail=true;
  a.linkProgram(p);
  assert.equal(a.getProgramParameter(p,a.LINK_STATUS),false);
  linked(b);
  assert.equal(a.getParameter(a.CURRENT_PROGRAM),null);
  assert.equal(a.getError(),gl.NO_ERROR);
});
check('link status cache expires on relink and implicit first use validates once',({a,gl,hits})=>{
  const p=linked(a), physical=gl.getParameter(gl.CURRENT_PROGRAM);
  const q=linked(a);
  physical.fail=true;
  a.linkProgram(p);
  a.useProgram(p);
  assert.equal(a.getError(),gl.INVALID_OPERATION);
  assert.equal(a.getParameter(a.CURRENT_PROGRAM),q);
  physical.fail=false;
  a.linkProgram(p);
  a.useProgram(p);
  assert.equal(a.getParameter(a.CURRENT_PROGRAM),p);
  const before={...hits};
  a.useProgram(q);
  a.useProgram(p);
  assert.deepEqual(hits,before);
});

check('a failed attach does not charge its allocation error to a live sibling',({a,b,gl,attach})=>{
  const p=linked(a), loc=a.getUniformLocation(p,'paint');
  a.useProgram(null);
  a.uniform1i(loc,4);
  gl.failStorage=true;
  assert.throws(attach,/Incomplete Web Client render surface/);
  gl.failStorage=false;
  assert.equal(b.getError(),gl.NO_ERROR);
  assert.equal(a.getError(),gl.INVALID_OPERATION);
  assert.equal(a.getError(),gl.NO_ERROR);
});
check('a failed resize retains its own allocation error and leaves siblings clean',({a,b,gl})=>{
  linked(a);
  a.canvas.width++;
  gl.failStorage=true;
  assert.throws(()=>a.viewport(0,0,65,64),/Incomplete Web Client render surface/);
  gl.failStorage=false;
  assert.equal(b.getError(),gl.NO_ERROR);
  assert.equal(a.getError(),gl.OUT_OF_MEMORY);
  assert.equal(a.getError(),gl.NO_ERROR);
});

for (const [label,type,offset,size] of [
  ['unaligned uniform offset','UNIFORM_BUFFER',4,256],
  ['zero size','UNIFORM_BUFFER',0,0],
  ['negative offset','UNIFORM_BUFFER',-256,256],
  ['unaligned feedback size','TRANSFORM_FEEDBACK_BUFFER',0,6],
]) check('failed range cannot return the raw sibling buffer after '+label,({a,b,gl})=>{
  function allocate(g){
    const buffer=g.createBuffer();
    g.bindBuffer(g[type],buffer);
    g.bufferData(g[type],new Uint8Array(512),g.STREAM_DRAW);
    g.bindBufferRange(g[type],0,buffer,256,256);
    return buffer;
  }
  const prior=allocate(a), binding=gl[type+'_BINDING'];
  a.bindBufferRange(a[type],0,prior,offset,size);
  assert.equal(a.getError(),gl.INVALID_VALUE);
  allocate(b);
  const sibling=gl.getIndexedParameter(binding,0);
  const restored=a.getIndexedParameter(binding,0);
  assert.notEqual(restored,sibling);
  assert.equal(restored,prior);
  assert.equal(a.getError(),gl.NO_ERROR);
});

// WebIDL converts GLuint indices to unsigned 32-bit values. The second
// client touches the same physical slot through its ordinary integer name.
check('wrapped sampler index restores a single slot after a client switch',({a,b})=>{
  const sampler=a.createSampler();
  a.activeTexture(a.TEXTURE0+1);
  a.bindSampler(2**32+1,sampler);
  assert.equal(a.getParameter(a.SAMPLER_BINDING),sampler);
  b.bindSampler(1,b.createSampler());
  assert.equal(a.getParameter(a.SAMPLER_BINDING),sampler);
});
for (const method of ['bindBufferBase','bindBufferRange']) {
  check(method+' restores a wrapped uniform index after a client switch',({a,b})=>{
    function set(g,index){
      const buffer=g.createBuffer();
      g.bindBuffer(g.UNIFORM_BUFFER,buffer);
      g.bufferData(g.UNIFORM_BUFFER,new Uint8Array(256),g.STREAM_DRAW);
      if(method==='bindBufferBase')g.bindBufferBase(g.UNIFORM_BUFFER,index,buffer);
      else g.bindBufferRange(g.UNIFORM_BUFFER,index,buffer,0,256);
      return buffer;
    }
    const first=set(a,2**32+1);
    assert.equal(a.getIndexedParameter(a.UNIFORM_BUFFER_BINDING,1),first);
    set(b,1);
    assert.equal(a.getIndexedParameter(a.UNIFORM_BUFFER_BINDING,1),first);
  });
}
check('wrapped constant attribute restores its value after a client switch',({a,b})=>{
  a.vertexAttrib4f(2**32+1,3,4,5,6);
  assert.deepEqual(a.getVertexAttrib(1,a.CURRENT_VERTEX_ATTRIB),[3,4,5,6]);
  b.vertexAttrib4f(1,9,8,7,6);
  assert.deepEqual(a.getVertexAttrib(1,a.CURRENT_VERTEX_ATTRIB),[3,4,5,6]);
});
