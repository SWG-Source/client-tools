// library_swg_webgl_views.js (Emscripten --js-library, browser build only; TOWN-CPU lane)
//
// Stock Emscripten makes a new typed array view (HEAPU8.subarray) for every glBufferData and glBufferSubData. The
// browser keeps each view alive until a garbage collection has copied it,
// and that copying is the pause on the game thread. WebGL2 can read straight from the whole heap view at an offset.
// Emscripten has that code too, but switches it off at link time, because old browsers refuse large views
// (Chrome before 126, crbug.com/324992397; Firefox before 151, bugzil.la/1838218). Here the choice is made while
// running: those browsers, and any other, get the small view as before once the heap is 2 GiB.
//
// Same bytes, same sizes, same order of GL calls.
//
// Sync markers (one per picture) get names of their own that are used again. Stock Emscripten takes every name from the one
// counter of all GL objects and never uses it twice, so the markers alone lengthened every table by 216,000 entries an
// hour. Nothing else than the holder of a marker knows its name. Textures, buffers and programs keep names that are never
// reused: caches of the renderer are keyed by them.
addToLibrary({
  $swgGlSyncs: { free: [] },
  glFenceSync__deps: ['$GL', '$swgGlSyncs'],
  glFenceSync: (condition, flags) => {
    var sync = GLctx.fenceSync(condition, flags);
    if (!sync) return 0;
    var id = swgGlSyncs.free.pop() || GL.syncs.length || 1;   // 0 means "none"
    if (!GL.syncs.length) GL.syncs[0] = null;
    sync.name = id;
    GL.syncs[id] = sync;
    return id;
  },
  glDeleteSync__deps: ['$GL', '$swgGlSyncs'],
  glDeleteSync: (id) => {
    if (!id) return;
    var sync = GL.syncs[id];
    if (!sync) { GL.recordError(0x501 /* GL_INVALID_VALUE */); return; }
    GLctx.deleteSync(sync);
    sync.name = 0;
    GL.syncs[id] = null;
    swgGlSyncs.free.push(id);
  },

  $swgGlViews__deps: ['$GL'],
  $swgGlViews: {
    limit: 0,   // the whole view may be passed while the heap is smaller than this (bytes); 0: not looked up yet
    findLimit() {
      var ua = globalThis.navigator?.userAgent || '';
      var chrome = /Chrom(?:e|ium)\/(\d+)/.exec(ua), firefox = /Firefox\/(\d+)/.exec(ua);
      return this.limit = (chrome && +chrome[1] >= 126) || (firefox && +firefox[1] >= 151) ? Infinity : 2 ** 31;
    },
    // The old browsers' limit is on the length of the view passed, not on the offset, so the heap size decides.
    // Those browsers may refuse a length over 2^31 - 1, so a heap of exactly 2 GiB counts as too large.
    // Another thread can grow the heap past the limit between this test and the call. Such an old browser
    // would then throw on that one call, uncaught on the game thread. Reading HEAPU8 once per call would close the gap.
    direct() { return HEAPU8.byteLength < (this.limit || this.findLimit()); },
  },

  glBufferData__deps: ['$swgGlViews'],
  glBufferData: (target, size, data, usage) => {
    if (!data || !size) GLctx.bufferData(target, size, usage);   // a size of 0 with an offset would mean "the whole heap"
    else if (swgGlViews.direct()) GLctx.bufferData(target, HEAPU8, usage, data, size);
    else GLctx.bufferData(target, HEAPU8.subarray(data, data + size), usage);
  },

  glBufferSubData__deps: ['$swgGlViews'],
  glBufferSubData: (target, offset, size, data) => {
    if (!size) return;
    if (swgGlViews.direct()) GLctx.bufferSubData(target, offset, HEAPU8, data, size);
    else GLctx.bufferSubData(target, offset, HEAPU8.subarray(data, data + size));
  },
});
