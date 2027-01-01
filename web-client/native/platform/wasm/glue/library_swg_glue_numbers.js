// library_swg_glue_numbers.js (Emscripten --js-library, browser build only): the JavaScript half of SwgGlueNumbers.cpp.
// Each function does what Emscripten's function of the same WebGL call does (glBufferData and glBufferSubData: what
// library_swg_webgl_views.js does), but its arguments are plain numbers.
addToLibrary({
  swg_gl_vertex_attrib_pointer__sig: 'viiiiid',
  swg_gl_vertex_attrib_pointer__deps: ['$GL'],
  swg_gl_vertex_attrib_pointer: (index, size, type, normalized, stride, offset) =>
    GLctx.vertexAttribPointer(index, size, type, !!normalized, stride, offset),

  swg_gl_draw_elements__sig: 'viiid',
  swg_gl_draw_elements__deps: ['$GL'],
  swg_gl_draw_elements: (mode, count, type, offset) => GLctx.drawElements(mode, count, type, offset),

  swg_gl_uniform4fv__sig: 'viid',
  swg_gl_uniform4fv__deps: ['$GL', '$swgGlViews', '$webglGetUniformLocation'],
  swg_gl_uniform4fv: (location, count, value) => {
    var at = value / 4;
    if (swgGlViews.direct()) GLctx.uniform4fv(webglGetUniformLocation(location), HEAPF32, at, count * 4);
    else GLctx.uniform4fv(webglGetUniformLocation(location), HEAPF32.subarray(at, at + count * 4));
  },

  // for the switch: the pair of library_swg_webgl_views.js, with pointers
  swg_gl_buffer_data_pointer__sig: 'vippi',
  swg_gl_buffer_data_pointer__deps: ['swg_gl_buffer_data'],
  swg_gl_buffer_data_pointer: (target, size, data, usage) => _swg_gl_buffer_data(target, size, data, usage),
  swg_gl_buffer_sub_data_pointer__sig: 'vippp',
  swg_gl_buffer_sub_data_pointer__deps: ['swg_gl_buffer_sub_data'],
  swg_gl_buffer_sub_data_pointer: (target, offset, size, data) => _swg_gl_buffer_sub_data(target, offset, size, data),

  swg_gl_buffer_data__sig: 'viddi',
  swg_gl_buffer_data__deps: ['$GL', '$swgGlViews'],
  swg_gl_buffer_data: (target, size, data, usage) => {
    if (!data || !size) GLctx.bufferData(target, size, usage);
    else if (swgGlViews.direct()) GLctx.bufferData(target, HEAPU8, usage, data, size);
    else GLctx.bufferData(target, HEAPU8.subarray(data, data + size), usage);
  },

  swg_gl_buffer_sub_data__sig: 'viddd',
  swg_gl_buffer_sub_data__deps: ['$GL', '$swgGlViews'],
  swg_gl_buffer_sub_data: (target, offset, size, data) => {
    if (!size) return;
    if (swgGlViews.direct()) GLctx.bufferSubData(target, offset, HEAPU8, data, size);
    else GLctx.bufferSubData(target, offset, HEAPU8.subarray(data, data + size));
  },

  swg_gl_gen_buffer__sig: 'i',
  swg_gl_gen_buffer__deps: ['$GL'],
  swg_gl_gen_buffer: () => {
    var buffer = GLctx.createBuffer();
    if (!buffer) {
      GL.recordError(0x502 /* GL_INVALID_OPERATION */);
      return 0;
    }
    var id = GL.getNewId(GL.buffers);
    buffer.name = id;
    GL.buffers[id] = buffer;
    return id;
  },

  swg_gl_delete_buffer__sig: 'vi',
  swg_gl_delete_buffer__deps: ['$GL'],
  swg_gl_delete_buffer: (id) => {
    var buffer = GL.buffers[id];
    if (!buffer) return;
    GLctx.deleteBuffer(buffer);
    buffer.name = 0;
    GL.buffers[id] = null;
    if (id == GLctx.currentPixelPackBufferBinding) GLctx.currentPixelPackBufferBinding = 0;
    if (id == GLctx.currentPixelUnpackBufferBinding) GLctx.currentPixelUnpackBufferBinding = 0;
  },
});
