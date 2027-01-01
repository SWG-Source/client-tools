// Shared device for the Classic renderer. The native gateway and the isolated
// browser fixture serve the same modules under different public names.
const prefix = import.meta.url.split('/').pop().startsWith('native-') ? 'native-' : '';
const [{createPool}, {createGlState, invalidateGlState}, {createUploadTracker}] =
  await Promise.all(['pool','state','storage'].map(name =>
    import('./' + prefix + 'shared-gl-' + name + '.mjs')));

const deletes = new Set(['Texture','Buffer','Program','Shader','Sampler','VertexArray',
  'Framebuffer','Renderbuffer','Query','TransformFeedback','Sync']);
// Handle positions for the WebGL2 core API. Wrappers and object names live
// in the caller's realm. A sibling must never supply a physical GL object.
const objectSlots = new Map();
function slot(kind, index, names) {
  for (const method of names.split(' ')) {
    const fields = objectSlots.get(method) ?? [];
    fields.push({kind, index});
    objectSlots.set(method, fields);
  }
}
for (const kind of deletes) slot(kind, 0, 'is' + kind);
slot('Texture', 1, 'bindTexture');
slot('Texture', 3, 'framebufferTexture2D');
slot('Texture', 2, 'framebufferTextureLayer');
slot('Buffer', 1, 'bindBuffer');
slot('Buffer', 2, 'bindBufferRange bindBufferBase');
slot('Sampler', 1, 'bindSampler');
slot('Sampler', 0, 'getSamplerParameter samplerParameteri samplerParameterf');
slot('VertexArray', 0, 'bindVertexArray');
slot('Renderbuffer', 1, 'bindRenderbuffer');
slot('Renderbuffer', 3, 'framebufferRenderbuffer');
slot('Framebuffer', 1, 'bindFramebuffer');
slot('TransformFeedback', 1, 'bindTransformFeedback');
slot('Query', 1, 'beginQuery');
slot('Query', 0, 'getQueryParameter');
slot('Sync', 0, 'clientWaitSync waitSync getSyncParameter');
slot('Shader', 0, 'compileShader shaderSource getShaderInfoLog getShaderParameter getShaderSource');
slot('Shader', 1, 'attachShader detachShader');
slot('Program', 0, 'useProgram attachShader detachShader bindAttribLocation getActiveAttrib ' +
  'getActiveUniform getActiveUniformBlockName getActiveUniformBlockParameter getActiveUniforms ' +
  'getAttachedShaders getAttribLocation getFragDataLocation getProgramInfoLog getProgramParameter ' +
  'getTransformFeedbackVarying getUniform getUniformBlockIndex getUniformIndices getUniformLocation ' +
  'linkProgram transformFeedbackVaryings uniformBlockBinding validateProgram');
slot('UniformLocation', 1, 'getUniform');
const uniformSlot = [{kind:'UniformLocation', index:0}];
const textureWrites = new Set(['texStorage2D','texParameteri','texParameterf','texImage2D',
  'texSubImage2D','compressedTexSubImage2D','compressedTexImage2D','copyTexSubImage2D',
  'copyTexImage2D','generateMipmap']);
const bufferWrites = new Set(['bufferData','bufferSubData','copyBufferSubData','readPixels']);
const renderAttachment = new Set(['framebufferTexture2D','framebufferTextureLayer']);
// Do not give a client a switch that can discard every other player's device.
const blocked = new Set(['webgl_lose_context','webgl_debug_renderer_info','webgl_debug_shaders']);

function freeSurface(gl, s) {
  if (!s) return;
  gl.deleteFramebuffer(s.frame);
  gl.deleteRenderbuffer(s.color);
  gl.deleteRenderbuffer(s.depth);
}

function surface(gl, width, height) {
  const s = { width, height, frame: gl.createFramebuffer(), color: gl.createRenderbuffer(),
    depth: gl.createRenderbuffer() };
  try {
    if (!s.frame || !s.color || !s.depth) throw Error('Cannot allocate Web Client render surface');
    gl.bindFramebuffer(gl.FRAMEBUFFER, s.frame);
    function target(object, format, point) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, object);
      gl.renderbufferStorage(gl.RENDERBUFFER, format, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, point, gl.RENDERBUFFER, object);
    }
    // State.inc requests alpha=false. Preserve its opaque destination alpha
    // for blending, the Gamma.inc copy and the RGB8 multisample resolve.
    target(s.color, gl.RGB8, gl.COLOR_ATTACHMENT0);
    target(s.depth, gl.DEPTH24_STENCIL8, gl.DEPTH_STENCIL_ATTACHMENT);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw Error('Incomplete Web Client render surface');
    return s;
  } catch (error) {
    freeSurface(gl, s);
    throw error;
  }
}

// Only fully witnessed file uploads are candidates. All clients within this
// host use the same engine and asset resolver. Scene identity deliberately
// does not divide the immutable pool. World state never goes into that pool.
export function createSharedGl(gl, options = {}) {
  const pool = createPool(gl, options);
  const sessions = new Set();
  const unitLimit = gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS);
  const attributeLimit = gl.getParameter(gl.MAX_VERTEX_ATTRIBS);
  const uniformLimit = gl.getParameter(gl.MAX_UNIFORM_BUFFER_BINDINGS);
  const uniformAlignment = gl.getParameter(gl.UNIFORM_BUFFER_OFFSET_ALIGNMENT);
  const feedbackLimit = gl.getParameter(gl.MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS);
  const texTargets = new Set([gl.TEXTURE_2D, gl.TEXTURE_CUBE_MAP, gl.TEXTURE_3D, gl.TEXTURE_2D_ARRAY]);
  const binding = new Map([[gl.TEXTURE_2D,gl.TEXTURE_BINDING_2D], [gl.ARRAY_BUFFER,gl.ARRAY_BUFFER_BINDING],
    [gl.ELEMENT_ARRAY_BUFFER,gl.ELEMENT_ARRAY_BUFFER_BINDING], [gl.COPY_READ_BUFFER,gl.COPY_READ_BUFFER_BINDING],
    [gl.COPY_WRITE_BUFFER,gl.COPY_WRITE_BUFFER_BINDING], [gl.PIXEL_PACK_BUFFER,gl.PIXEL_PACK_BUFFER_BINDING],
    [gl.PIXEL_UNPACK_BUFFER,gl.PIXEL_UNPACK_BUFFER_BINDING], [gl.UNIFORM_BUFFER,gl.UNIFORM_BUFFER_BINDING],
    [gl.TRANSFORM_FEEDBACK_BUFFER,gl.TRANSFORM_FEEDBACK_BUFFER_BINDING]]);
  const destroy = { 'Buffer': v => gl.deleteBuffer(v), Texture: v => gl.deleteTexture(v) };
  let current, closed = false;

  // Capture errors before another client's calls can see them.
  function yieldContext() {
    if (current) current.drain();
    current = null;
  }

  function attach(canvas) {
    if (closed || gl.isContextLost()) throw Error('Shared renderer unavailable');
    const win = canvas.ownerDocument?.defaultView ?? globalThis;
    const output = canvas.id === 'draw' ? canvas.ownerDocument.getElementById('canvas') : canvas;
    if (!output || gl.canvas === output) throw Error('Missing client display');
    const screen = output.getContext('2d', {alpha:false});
    if (!screen) throw Error('SWG Web Client needs an independent display canvas');
    const token = Symbol();
    const width = () => Math.max(1, canvas.width);
    const height = () => Math.max(1, canvas.height);
    yieldContext();
    const errors = new Set();
    let s, state;
    try {
      s = surface(gl, width(), height());
      state = createGlState(gl, { defaultFramebuffer:s.frame, width:s.width, height:s.height });
    } catch (error) {
      freeSurface(gl, s);
      // The failed session has no owner left to drain allocation errors.
      if (!gl.isContextLost()) drain();
      throw error;
    }
    const linked = new WeakSet();
    const objects = new Map(), handles = new Map(), reverse = new Map();
    const pixelStore = new Map();
    const names = new WeakMap(), wrappers = new WeakMap();
    const tracker = createUploadTracker(gl, {onReady, mayWitness:pool.mayWitness});
    let gone = false, planet = '', mark = null, frames = 0, draws = 0, copies = 0;
    const owner = {drain};

    function drain() {
      let bad = false, code;
      while ((code = gl.getError()) !== gl.NO_ERROR) {
        errors.add(code);
        bad = true;
        if (code === gl.CONTEXT_LOST_WEBGL) break;
      }
      return bad;
    }
    function activate() {
      if (gone) throw Error('Client has left the shared renderer');
      if (current !== owner) {
        yieldContext();
        state.activate();
        current = owner;
      }
    }
    function resize() {
      const w = width(), h = height();
      if (s.width === w && s.height === h) return;
      yieldContext();
      const old = s;
      try {
        s = surface(gl, w, h);
      } catch (error) {
        // yieldContext left no active owner. Keep this error with the caller.
        if (!gl.isContextLost()) drain();
        throw error;
      }
      state.replaceFramebuffer(old.frame, s.frame);
      freeSurface(gl, old);
      activate();
    }
    function create(kind, value) {
      if (value == null) return null;
      // The SDK uses both per-module .name and child-realm instanceof.
      // Uniform locations have no delete call. Keep only weak references.
      const prior = wrappers.get(value);
      if (prior) return prior;
      const handle = Object.create(win['WebGL' + kind]?.prototype ?? null);
      const item = {handle, kind, value, lease:null, eligible:false, target:null,
        first:true, binding:null};
      names.set(handle, item);
      if (Object.hasOwn(destroy, kind)) {
        handles.set(handle, item);
        reverse.set(value, item);
      } else {
        wrappers.set(value, handle);
        if (kind !== 'UniformLocation') objects.set(value, kind);
      }
      return handle;
    }
    function remove(kind, handle) {
      if (handle == null) return;
      const item = names.get(handle);
      if (!item || item.kind !== kind) { errors.add(gl.INVALID_OPERATION); return; }
      if (!item.value) return;
      if (handles.has(handle)) {
        tracker.forget(handle);
        state.forget(kind, item.value);
        handles.delete(handle);
        reverse.delete(item.value);
        if (item.lease) item.lease.release();
        else destroy[kind](item.value);
      } else {
        objects.delete(item.value);
        gl['delete' + kind](item.value);
        state.forget(kind, item.value);
      }
      item.value = item.lease = null;
    }
    function point(item, value) {
      state.replace(item.kind, item.value, value);
      reverse.delete(item.value);
      reverse.set(value, item);
      item.value = value;
    }
    function onReady(handle, description) {
      const item = handles.get(handle), previous = item.value;
      item.eligible = false;
      const lease = pool.acquire({...description, owner:token, zone:'classic-static-v1',
        create:() => previous, destroy:destroy[item.kind]});
      if (lease.reused) {
        point(item, lease.value);
        destroy[item.kind](previous);
      }
      item.lease = lease;
    }
    function detach(item) {
      item.eligible = false;
      tracker.forget(item.handle);
      const lease = item.lease;
      if (!lease) return;
      if (lease.takeExclusive()) { item.lease = null; return; }
      // A write through a different target or a framebuffer must preserve
      // the rest of the old object, including mip levels and all VAO links.
      const copy = gl['create' + item.kind]();
      if (!copy) throw Error('Cannot make private GL storage');
      drain();
      try {
        // An index write via COPY_WRITE_BUFFER can occur while a different
        // VAO is active. A framebuffer attach may likewise occur on an
        // untouched texture unit. Restore both before remapping owned links.
        const bind = 'bind' + item.kind, slot = binding.get(item.target);
        const old = gl.getParameter(slot);
        try {
          gl[bind](item.target, copy);
          if (gl.getParameter(slot) !== copy || drain() || !lease.replay(gl) || drain())
            throw Error('Cannot restore private GL storage');
        } finally {
          if (!gl.isContextLost()) gl[bind](item.target, old);
        }
        point(item, copy);
        item.lease = null;
        lease.release();
        ++copies;
      } catch (error) {
        destroy[item.kind](copy);
        throw error;
      } finally {
        current = null;
        state.activate();
        current = owner;
      }
    }

    function write(method, args) {
      const target = method === 'copyBufferSubData' ? args[1] :
        method === 'readPixels' ? gl.PIXEL_PACK_BUFFER : args[0];
      const texture = textureWrites.has(method);
      const initial = method === 'bufferData' || method === 'texStorage2D';
      const wanted = mark;
      mark = null;
      if (texture && target !== gl.TEXTURE_2D) return null;
      const physical = state.bound(target);
      const item = reverse.get(physical);
      // Verify the actual storage destination at admission and copy-on-write.
      // Ordinary draws, vertex binds and streamed writes have no readback.
      if (item?.lease || item?.eligible || (initial && wanted)) {
        const slot = binding.get(target);
        if (slot == null || gl.getParameter(slot) !== physical)
          throw Error('Shared GL write target diverged');
      }
      if (!item) return null;
      if (item.lease || (item.eligible && initial)) detach(item);
      if (item.first && initial && wanted === (texture ? 'texture' : 'buffer')) {
        item.target = target;
        item.eligible = true;
      }
      item.first = false;
      if (!item.eligible) return null;
      // Keep earlier GL errors available to this module. Failed allocations
      // and incomplete writes cannot seed the shared store.
      drain();
      return item;
    }

    function result(value) {
      if (value == null || typeof value !== 'object') return value;
      if (value === state.defaultVertexArray || value === s.frame ||
          value === s.color || value === s.depth) return null;
      const handle = wrappers.get(value);
      if (handle) return handle;
      const item = reverse.get(value);
      if (item) return item.handle;
      // The SDK uses instanceof in the child's realm for vector results.
      if (Array.isArray(value)) return win.Array.from(value, result);
      if (ArrayBuffer.isView(value) && win !== globalThis)
        return new win[value.constructor.name](value);
      return value;
    }

    function reject(method, code) {
      mark = null;
      if (method.startsWith('is')) return false;
      errors.add(code);
      if (method === 'clientWaitSync') return gl.WAIT_FAILED;
      if (method === 'getAttribLocation' || method === 'getFragDataLocation') return -1;
      if (method.startsWith('get')) return null;
    }

    function call(method, args) {
      // Native provenance is a one-shot hint for the very next allocation.
      if (mark && method !== 'texStorage2D' && method !== 'bufferData') mark = null;
      if (method === 'isContextLost') return gone || gl.isContextLost();
      activate();
      if (method === 'getError') {
        if (!errors.size) return gl.getError();
        const code = errors.values().next().value;
        errors.delete(code);
        return code;
      }
      if (method === 'getExtension' && blocked.has(String(args[0]).toLowerCase())) return null;
      if (method === 'getSupportedExtensions')
        return gl.getSupportedExtensions()?.filter(x => !blocked.has(x.toLowerCase())) ?? null;
      if (method.startsWith('delete') && deletes.has(method.slice(6)))
        return remove(method.slice(6), args[0]);
      if (method.startsWith('create') && deletes.has(method.slice(6)))
        return create(method.slice(6), gl[method](...args));
      if (method === 'fenceSync') return create('Sync', gl.fenceSync(...args));

      if (method === 'viewport' || method === 'clear' || method === 'bindFramebuffer' ||
          method === 'blitFramebuffer' || method === 'readPixels') resize();
      // Validate high-frequency bindings in JS. A rejected real bind must
      // never advance the state mirror and redirect a later shared write.
      const target = args[0];
      if (method === 'activeTexture' && (!Number.isInteger(target) ||
          target < gl.TEXTURE0 || target >= gl.TEXTURE0 + unitLimit))
        return reject(method, gl.INVALID_ENUM);
      if ((method === 'bindTexture' && !texTargets.has(target)) ||
          (method === 'bindBuffer' && (target === gl.TEXTURE_2D || !binding.has(target))) ||
          ((method === 'bindBufferRange' || method === 'bindBufferBase') &&
            target !== gl.UNIFORM_BUFFER && target !== gl.TRANSFORM_FEEDBACK_BUFFER))
        return reject(method, gl.INVALID_ENUM);
      // Mirror the GLuint value passed to WebGL. Distinct JS keys that
      // alias the same physical slot would overwrite it twice on restore.
      if (method === 'bindSampler' || method.startsWith('vertexAttrib') ||
          method === 'enableVertexAttribArray' || method === 'disableVertexAttribArray') {
        args[0] = target >>> 0;
        if (args[0] >= (method === 'bindSampler' ? unitLimit : attributeLimit))
          return reject(method, gl.INVALID_VALUE);
      } else if (method === 'bindBufferBase' || method === 'bindBufferRange') {
        args[1] = args[1] >>> 0;
        if (args[1] >= (target === gl.UNIFORM_BUFFER ? uniformLimit : feedbackLimit))
          return reject(method, gl.INVALID_VALUE);
      }
      if ((method === 'bindBufferRange' && args[2] != null &&
           (args[3] < 0 || args[4] <= 0 || (target === gl.UNIFORM_BUFFER ?
            args[3] % uniformAlignment : (args[3] % 4 || args[4] % 4)))) ||
          ((method === 'scissor' || method === 'viewport') && ((args[2] | 0) < 0 || (args[3] | 0) < 0)))
        return reject(method, gl.INVALID_VALUE);
      if ((renderAttachment.has(method) || method === 'framebufferRenderbuffer') &&
          (target === gl.READ_FRAMEBUFFER ? state.defaultRead : state.defaultDraw))
        return reject(method, gl.INVALID_OPERATION);
      const fields = objectSlots.get(method) ??
        (method.startsWith('uniform') ? uniformSlot : null);
      if (fields) for (const {kind,index} of fields) {
        if (args[index] == null) continue;
        const item = names.get(args[index]);
        if (!item?.value || item.kind !== kind) return reject(method, gl.INVALID_OPERATION);
        if (method === 'bindTexture') {
          if (item.binding != null && item.binding !== target) return reject(method, gl.INVALID_OPERATION);
          item.binding = target;
        } else if ((method === 'bindBuffer' || method === 'bindBufferBase' || method === 'bindBufferRange') &&
            target !== gl.COPY_READ_BUFFER && target !== gl.COPY_WRITE_BUFFER) {
          const element = target === gl.ELEMENT_ARRAY_BUFFER;
          if (item.binding != null && item.binding !== element) return reject(method, gl.INVALID_OPERATION);
          item.binding = element;
        }
        // Indexed buffers never enter the pool. In particular, Classic
        // streams a uniform block per instanced draw without a GL readback.
        if (renderAttachment.has(method) || (kind === 'Buffer' &&
            (target === gl.TRANSFORM_FEEDBACK_BUFFER || target === gl.UNIFORM_BUFFER))) {
          item.first = false;
          if (item.eligible || item.lease) detach(item);
        }
        args[index] = item.value;
      }
      // A failed bind leaves the previous physical program active. Replaying
      // it at a client switch would leave a sibling's program in use instead.
      // Classic already asks for LINK_STATUS, so normal use needs no readback.
      if (method === 'useProgram' && args[0] && !linked.has(args[0])) {
        if (!gl.getProgramParameter(args[0], gl.LINK_STATUS)) return reject(method, gl.INVALID_OPERATION);
        linked.add(args[0]);
      }
      if (method === 'bindFramebuffer' && args[1] == null) args[1] = s.frame;
      if (method === 'bindVertexArray' && args[0] == null) args[0] = state.defaultVertexArray;
      if (method === 'readBuffer' && state.defaultRead && args[0] === gl.BACK)
        args[0] = gl.COLOR_ATTACHMENT0;
      if (method === 'drawBuffers' && state.defaultDraw)
        args[0] = Array.from(args[0], v => v === gl.BACK ? gl.COLOR_ATTACHMENT0 : v);
      if (method === 'getParameter') {
        const v = gl.getParameter(...args);
        if (v === gl.COLOR_ATTACHMENT0 &&
          ((args[0] === gl.READ_BUFFER && state.defaultRead) ||
           (args[0] === gl.DRAW_BUFFER0 && state.defaultDraw))) return gl.BACK;
        return result(v);
      }
      // Preserve invalid pixel-store errors and the previous valid layout.
      if (method === 'pixelStorei') {
        drain();
        gl.pixelStorei(...args);
        if (drain()) return;
        pixelStore.set(args[0], args[1]);
        state.record(method, args);
        return;
      }
      const upload = textureWrites.has(method) || bufferWrites.has(method) ? write(method, args) : null;
      const value = gl[method](...args);
      if (upload) {
        if (drain()) detach(upload);
        else {
          tracker.record(upload.handle, method, args, pixelStore);
          // Rejected private storage stays private for its entire lifetime.
          // Do not keep interrogating GL for every remaining row of a rejected mip.
          upload.eligible = tracker.tracking(upload.handle);
        }
      }
      if (method === 'linkProgram') linked.delete(args[0]);
      if (method === 'getProgramParameter' && args[1] === gl.LINK_STATUS && value) linked.add(args[0]);
      if (method === 'getUniformLocation') return create('UniformLocation', value);
      if (method.startsWith('draw') && method !== 'drawBuffers') ++draws;
      state.record(method, args);
      return result(value);
    }
    const methods = new Map();
    const context = new Proxy(Object.create(win.WebGL2RenderingContext?.prototype ?? null), {
      get(target, key) {
        if (Object.hasOwn(target, key)) return target[key];
        if (key === 'canvas') return canvas;
        if (key === 'drawingBufferWidth') return width();
        if (key === 'drawingBufferHeight') return height();
        if (key === 'swgMarkStatic') return kind => { mark = kind; };
        if (methods.has(key)) return methods.get(key);
        const value = gl[key];
        if (typeof value !== 'function' || typeof key !== 'string') return value;
        const wrapper = (...args) => call(key, args);
        methods.set(key, wrapper);
        return wrapper;
      },
      set(target, key, value) {
        // SDK state such as currentProgram and buffer binding names belongs
        // to this Emscripten instance, even on a shared physical context.
        Object.defineProperty(target, key, {value, writable:true, configurable:true});
        return true;
      }
    });
    function present() {
      activate();
      resize();
      const {width:w, height:h} = s;
      if (gl.canvas.width !== w) gl.canvas.width = w;
      if (gl.canvas.height !== h) gl.canvas.height = h;
      try {
        gl.disable(gl.SCISSOR_TEST);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, s.frame);
        gl.readBuffer(gl.COLOR_ATTACHMENT0);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
        gl.blitFramebuffer(0,0,w,h,0,0,w,h,gl.COLOR_BUFFER_BIT,gl.NEAREST);
        if (output.width !== w) output.width = w;
        if (output.height !== h) output.height = h;
        screen.drawImage(gl.canvas,0,0,w,h);
        ++frames;
        return true;
      } finally {
        state.resumePresentation();
      }
    }
    function dispose() {
      if (gone) return;
      gone = true;
      sessions.delete(session);
      // Preserve a live sibling's pending errors before raw cleanup. Any
      // remaining driver errors belong to the departing session.
      if (current === owner) current = null;
      else current?.drain();
      tracker.dispose();
      for (const item of handles.values()) {
        if (item.lease) item.lease.release();
        else destroy[item.kind](item.value);
      }
      for (const [value, kind] of objects) gl['delete' + kind](value);
      state.dispose();
      freeSurface(gl, s);
      if (!gl.isContextLost()) drain();
      objects.clear(); handles.clear(); reverse.clear(); methods.clear();
    }
    const session = Object.freeze({context, present, dispose,
      setPlanet(id) {
        if (gone) return false;
        planet = typeof id === 'string' && /^[a-z0-9_]{1,96}$/i.test(id) ? id.toLowerCase() : '';
        return true;
      },
      stats:() => ({planet, frames, draws, copies, ...tracker.stats()})
    });
    sessions.add(session);
    return session;
  }

  return Object.freeze({attach, stats:() => ({clients:sessions.size, ...pool.stats()}),
    dispose() {
      closed = true;
      for (const session of sessions) session.dispose();
      pool.dispose();
      invalidateGlState(gl);
    }
  });
}
