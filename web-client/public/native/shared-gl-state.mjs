// State needed by the Classic WebGL 2 renderer. Keep the raw context private
// to the dispatcher. Pass physical objects here *after* each successful call.
// Programs, samplers, framebuffers and VAOs are per client. Only immutable
// buffers and textures may share storage, until the dispatcher makes a copy.
const contexts = new WeakMap()

function context(gl) {
  let c = contexts.get(gl)
  if (!c) {
    // Track the union of slots written by the clients, including a client
    // since closed. Do not rebind hundreds of untouched units every switch.
    c = {
      current: null, units: new Map([[0, new Set([gl.TEXTURE_2D])]]),
      samplers: new Set([0]), indexed: new Map(), attributes: new Set(),
      full: false,
    }
    contexts.set(gl, c)
  }
  return c
}

function slots(map, key) {
  if (!map.has(key)) map.set(key, new Set())
  return map.get(key)
}

// Call after unrecorded rendering on the raw context if it may touch units,
// indexed buffers or generic attributes outside the clients' known set.
export function invalidateGlState(gl) {
  const c = context(gl)
  c.current = null
  c.full = true
}

function initial(gl, width, height) {
  return {
    viewport: [0, 0, width, height], scissor: [0, 0, width, height],
    clearColor: [0, 0, 0, 0], clearDepth: [1], clearStencil: [0],
    colorMask: [true, true, true, true], depthMask: [true], depthFunc: [gl.LESS],
    depthRange: [0, 1], cullFace: [gl.BACK], frontFace: [gl.CCW],
    polygonOffset: [0, 0], lineWidth: [1], sampleCoverage: [1, false],
    blendColor: [0, 0, 0, 0], blendEquationSeparate: [gl.FUNC_ADD, gl.FUNC_ADD],
    blendFuncSeparate: [gl.ONE, gl.ZERO, gl.ONE, gl.ZERO],
  }
}

function stencil(gl) {
  return { func: [gl.ALWAYS, 0, 0xffffffff], mask: 0xffffffff, op: [gl.KEEP, gl.KEEP, gl.KEEP] }
}

function pixelDefaults(gl) {
  return new Map([
    [gl.UNPACK_FLIP_Y_WEBGL, false], [gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false],
    [gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL],
    [gl.PACK_ALIGNMENT, 4], [gl.UNPACK_ALIGNMENT, 4],
    [gl.PACK_ROW_LENGTH, 0], [gl.PACK_SKIP_ROWS, 0], [gl.PACK_SKIP_PIXELS, 0],
    [gl.UNPACK_ROW_LENGTH, 0], [gl.UNPACK_IMAGE_HEIGHT, 0], [gl.UNPACK_SKIP_ROWS, 0],
    [gl.UNPACK_SKIP_PIXELS, 0], [gl.UNPACK_SKIP_IMAGES, 0],
  ])
}

// Reverse edges keep a copy-on-write replacement proportional to the VAOs
// using the buffer, not the total number of meshes in a populated city.
function reference(index, slot, object) {
  if (slot.object === object) return
  if (slot.object) {
    const old = index.get(slot.object)
    old.delete(slot)
    if (!old.size) index.delete(slot.object)
  }
  slot.object = object
  if (object) slots(index, object).add(slot)
}

export function createGlState(gl, {
  defaultFramebuffer = null,
  width = gl.drawingBufferWidth, height = gl.drawingBufferHeight,
} = {}) {
  const c = context(gl)
  const defaultVertexArray = gl.createVertexArray()
  if (!defaultVertexArray) throw new Error('Cannot allocate a client vertex array')
  const owner = {}
  let disposed = false, relinked = false
  let vao = defaultVertexArray, program = null, renderbuffer = null
  let read = defaultFramebuffer, draw = defaultFramebuffer, unit = 0
  const values = initial(gl, width, height)
  const front = stencil(gl), back = stencil(gl)
  const caps = new Map([
    [gl.BLEND, false], [gl.CULL_FACE, false], [gl.DEPTH_TEST, false],
    [gl.DITHER, true], [gl.POLYGON_OFFSET_FILL, false], [gl.RASTERIZER_DISCARD, false],
    [gl.SAMPLE_ALPHA_TO_COVERAGE, false], [gl.SAMPLE_COVERAGE, false],
    [gl.SCISSOR_TEST, false], [gl.STENCIL_TEST, false],
  ])
  const stores = pixelDefaults(gl)
  const buffers = new Map([gl.ARRAY_BUFFER, gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER,
    gl.PIXEL_PACK_BUFFER, gl.PIXEL_UNPACK_BUFFER, gl.UNIFORM_BUFFER,
    gl.TRANSFORM_FEEDBACK_BUFFER].map(target => [target, null]))
  const indexed = new Map(), textures = new Map(), samplers = new Map(), attributes = new Map()
  const arrays = new Map(), bufferRefs = new Map(), dirtyPointers = new Set()
  const frames = new Map(), textureRefs = new Map(), dirtyAttachments = new Set()

  function live() {
    if (disposed) throw new Error('Client GL state disposed')
  }

  function arraySlot(index) {
    if (!arrays.has(vao)) arrays.set(vao, new Map())
    const layout = arrays.get(vao)
    if (!layout.has(index)) layout.set(index, { vao, index, enabled: false, suppressed: false })
    return layout.get(index)
  }

  function pointer(index, object, method, args) {
    const p = arraySlot(index)
    p.method = method
    p.args = args
    reference(bufferRefs, p, object)
    dirtyPointers.delete(p)
    // Classic caches the logical enable even after invalidating the pointer.
    if (object && p.suppressed) {
      p.suppressed = false
      if (p.enabled) gl.enableVertexAttribArray(index)
    }
  }

  function framebuffer(target) {
    const object = target === gl.READ_FRAMEBUFFER ? read : draw
    if (!frames.has(object)) frames.set(object, { attachments: new Map() })
    return frames.get(object)
  }

  function attach(method, args, object) {
    const [target, point] = args
    const fb = target === gl.READ_FRAMEBUFFER ? read : draw
    if (fb === defaultFramebuffer) return // compositor owns these attachments
    const { attachments } = framebuffer(target)
    if (!attachments.has(point)) attachments.set(point, { fb, point })
    const a = attachments.get(point)
    a.method = method
    a.args = Array.from(args)
    a.args[0] = gl.DRAW_FRAMEBUFFER
    a.args[method === 'framebufferTextureLayer' ? 2 : 3] = null
    reference(textureRefs, a, object)
    dirtyAttachments.delete(a)
    if (!object) attachments.delete(point)
  }

  function repairArrays() {
    for (const p of dirtyPointers) {
      gl.bindVertexArray(p.vao)
      if (p.index === -1) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, p.object)
      else if (p.object) {
        gl.bindBuffer(gl.ARRAY_BUFFER, p.object)
        gl[p.method](...p.args)
      } else {
        // A shared buffer can still exist physically after the client
        // releases its name. Never draw with a pointer to the old pool.
        gl.disableVertexAttribArray(p.index)
        p.suppressed = true
      }
    }
    dirtyPointers.clear()
  }

  function repairAttachments() {
    for (const a of dirtyAttachments) {
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, a.fb)
      a.args[a.method === 'framebufferTextureLayer' ? 2 : 3] = a.object
      gl[a.method](...a.args)
      a.args[a.method === 'framebufferTextureLayer' ? 2 : 3] = null
    }
    dirtyAttachments.clear()
  }

  function restoreFrames() {
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read)
    const r = frames.get(read), d = frames.get(draw)
    if (r?.readBuffer !== undefined) gl.readBuffer(r.readBuffer)
    if (d?.drawBuffers) gl.drawBuffers(d.drawBuffers)
  }

  function restoreBuffers(all) {
    if (all) {
      for (let i = 0, n = gl.getParameter(gl.MAX_UNIFORM_BUFFER_BINDINGS); i < n; ++i)
        gl.bindBufferBase(gl.UNIFORM_BUFFER, i, null)
    }
    for (const [target, indices] of c.indexed) {
      const points = indexed.get(target)
      for (const index of indices) {
        const entry = points?.get(index)
        if (entry?.range && entry.object)
          gl.bindBufferRange(target, index, entry.object, entry.offset, entry.size)
        else gl.bindBufferBase(target, index, entry?.object ?? null)
      }
    }
    // Base and range binds also update the generic target. Restore it last.
    for (const [target, object] of buffers) gl.bindBuffer(target, object)
  }

  function restoreTextures(all) {
    if (all) {
      const max = gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS)
      for (let i = 0; i < max; ++i) {
        gl.activeTexture(gl.TEXTURE0 + i)
        gl.bindTexture(gl.TEXTURE_2D, null)
        gl.bindTexture(gl.TEXTURE_CUBE_MAP, null)
        gl.bindTexture(gl.TEXTURE_3D, null)
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null)
        gl.bindSampler(i, null)
      }
    }
    for (const [index, targets] of c.units) {
      gl.activeTexture(gl.TEXTURE0 + index)
      const local = textures.get(index)
      for (const target of targets) gl.bindTexture(target, local?.get(target) ?? null)
    }
    for (const index of c.samplers) gl.bindSampler(index, samplers.get(index) ?? null)
    gl.activeTexture(gl.TEXTURE0 + unit)
  }

  function restoreAttributes(all) {
    // Current (constant) attribute values are context state, not VAO state.
    if (all) {
      for (let i = 0, n = gl.getParameter(gl.MAX_VERTEX_ATTRIBS); i < n; ++i)
        gl.vertexAttrib4f(i, 0, 0, 0, 1)
    }
    for (const index of c.attributes) {
      const value = attributes.get(index)
      if (value) gl[value.method](index, ...value.args)
      else gl.vertexAttrib4f(index, 0, 0, 0, 1)
    }
  }

  function activate() {
    live()
    // Never short-circuit on owner equality. A compositor may have rendered
    // since the previous dispatch or a shared object may have been replaced.
    c.current = null
    repairArrays()
    repairAttachments()
    restoreFrames()
    gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer)
    gl.bindVertexArray(vao)
    restoreBuffers(c.full)
    restoreAttributes(c.full)
    restoreTextures(c.full)
    // A failed re-link can keep the old executable live until the next
    // switch. It cannot be rebound after a sibling takes the context.
    if (relinked && program && !gl.getProgramParameter(program, gl.LINK_STATUS)) program = null
    relinked = false
    gl.useProgram(program)
    for (const [cap, enabled] of caps) enabled ? gl.enable(cap) : gl.disable(cap)
    for (const method in values) gl[method](...values[method])
    for (const [face, s] of [[gl.FRONT, front], [gl.BACK, back]]) {
      gl.stencilFuncSeparate(face, ...s.func)
      gl.stencilMaskSeparate(face, s.mask)
      gl.stencilOpSeparate(face, ...s.op)
    }
    for (const [key, value] of stores) gl.pixelStorei(key, value)
    c.current = owner
    c.full = false
  }

  function record(method, args) {
    live()
    const a = args[0], b = args[1], d = args[2]
    switch (method) {
      case 'enable': case 'disable': caps.set(a, method === 'enable'); break
      case 'pixelStorei': stores.set(a, b); break
      case 'linkProgram': if (a === program) relinked = true; break
      case 'useProgram': program = a; relinked = false; break
      case 'bindRenderbuffer': renderbuffer = b; break
      case 'bindFramebuffer':
        if (a !== gl.DRAW_FRAMEBUFFER) read = b ?? defaultFramebuffer
        if (a !== gl.READ_FRAMEBUFFER) draw = b ?? defaultFramebuffer
        break
      case 'readBuffer':
        framebuffer(gl.READ_FRAMEBUFFER).readBuffer = a
        break
      case 'drawBuffers':
        framebuffer(gl.DRAW_FRAMEBUFFER).drawBuffers = Array.from(a)
        break
      case 'framebufferTexture2D': attach(method, args, args[3]); break
      case 'framebufferTextureLayer': attach(method, args, d); break
      case 'framebufferRenderbuffer': attach(method, args, null); break
      case 'bindVertexArray':
        vao = a ?? defaultVertexArray
        if (a == null) gl.bindVertexArray(vao)
        break
      case 'bindBuffer':
        if (a === gl.ELEMENT_ARRAY_BUFFER) pointer(-1, b, method, null)
        else buffers.set(a, b)
        break
      case 'enableVertexAttribArray': case 'disableVertexAttribArray': {
        const p = arraySlot(a)
        p.enabled = method === 'enableVertexAttribArray'
        if (p.enabled && p.suppressed) gl.disableVertexAttribArray(a)
        break
      }
      case 'vertexAttribPointer': case 'vertexAttribIPointer':
        pointer(a, buffers.get(gl.ARRAY_BUFFER), method, Array.from(args))
        break
      case 'vertexAttrib1f': case 'vertexAttrib2f': case 'vertexAttrib3f': case 'vertexAttrib4f':
      case 'vertexAttribI4i': case 'vertexAttribI4ui':
        c.attributes.add(a)
        attributes.set(a, { method, args: Array.prototype.slice.call(args, 1) })
        break
      case 'vertexAttrib1fv': case 'vertexAttrib2fv': case 'vertexAttrib3fv': case 'vertexAttrib4fv':
      case 'vertexAttribI4iv': case 'vertexAttribI4uiv': {
        c.attributes.add(a)
        const size = Number(method.charAt(12)) || 4
        attributes.set(a, { method: method.slice(0, -1), args: Array.from(b).slice(0, size) })
        break
      }
      case 'bindBufferBase': case 'bindBufferRange':
        slots(c.indexed, a).add(b)
        if (!indexed.has(a)) indexed.set(a, new Map())
        indexed.get(a).set(b, { object: d, range: method === 'bindBufferRange', offset: args[3], size: args[4] })
        buffers.set(a, d)
        break
      case 'activeTexture': unit = a - gl.TEXTURE0; break
      case 'bindTexture':
        slots(c.units, unit).add(a)
        if (!textures.has(unit)) textures.set(unit, new Map())
        textures.get(unit).set(a, b)
        break
      case 'bindSampler': c.samplers.add(a); samplers.set(a, b); break
      case 'blendFunc': values.blendFuncSeparate = [a, b, a, b]; break
      case 'blendEquation': values.blendEquationSeparate = [a, a]; break
      case 'stencilOp': case 'stencilFunc': case 'stencilMask':
      case 'stencilOpSeparate': case 'stencilFuncSeparate': case 'stencilMaskSeparate': {
        const separate = method.endsWith('Separate')
        const face = separate ? a : gl.FRONT_AND_BACK
        const name = method.startsWith('stencilOp') ? 'op' : method.startsWith('stencilFunc') ? 'func' : 'mask'
        const value = name === 'mask' ? (separate ? b : a) : Array.prototype.slice.call(args, separate ? 1 : 0)
        if (face !== gl.BACK) front[name] = value
        if (face !== gl.FRONT) back[name] = value
        break
      }
      case 'deleteVertexArray': case 'deleteTexture': case 'deleteBuffer': case 'deleteProgram':
      case 'deleteFramebuffer': case 'deleteRenderbuffer': case 'deleteSampler':
        forget(method.slice(6), a)
        break
      default:
        if (Object.hasOwn(values, method)) values[method] = Array.from(args)
        // Uniforms, texture parameters, sampler parameters, divisors, enabled
        // arrays and element bindings persist in their owning GL objects.
    }
  }

  function replace(kind, previous, next) {
    live()
    if (previous === next || (previous == null && kind !== 'Framebuffer')) return false
    const current = c.current === owner
    let changed = false
    switch (kind) {
      case 'Texture':
        for (const [index, map] of textures) {
          for (const [target, object] of map) {
            if (object !== previous) continue
            changed = true
            map.set(target, next)
            if (current) {
              gl.activeTexture(gl.TEXTURE0 + index)
              gl.bindTexture(target, next)
            }
          }
        }
        for (const a of Array.from(textureRefs.get(previous) ?? [])) {
          reference(textureRefs, a, next)
          dirtyAttachments.add(a)
          changed = true
        }
        if (current && changed) {
          gl.activeTexture(gl.TEXTURE0 + unit)
          if (dirtyAttachments.size) {
            repairAttachments()
            restoreFrames()
          }
        }
        break
      case 'Buffer':
        for (const [target, object] of buffers) {
          if (object === previous) {
            changed = true
            buffers.set(target, next)
          }
        }
        for (const points of indexed.values()) {
          for (const entry of points.values()) {
            if (entry.object === previous) {
              changed = true
              entry.object = next
            }
          }
        }
        for (const p of Array.from(bufferRefs.get(previous) ?? [])) {
          reference(bufferRefs, p, next)
          dirtyPointers.add(p)
          changed = true
        }
        if (current && changed) {
          repairArrays()
          gl.bindVertexArray(vao)
          restoreBuffers(false)
        }
        break
      case 'Framebuffer': {
        const wasDefault = previous === defaultFramebuffer
        const fb = frames.get(previous)
        if (wasDefault) {
          defaultFramebuffer = next
          changed = true
        }
        if (read === previous) { read = next ?? defaultFramebuffer; changed = true }
        if (draw === previous) { draw = next ?? defaultFramebuffer; changed = true }
        if (fb) {
          changed = true
          frames.delete(previous)
          for (const a of fb.attachments.values()) {
            if (next && !wasDefault) {
              a.fb = next
              dirtyAttachments.add(a)
            } else {
              reference(textureRefs, a, null)
              dirtyAttachments.delete(a)
            }
          }
          if (next) frames.set(next, fb)
        }
        if (current && changed) {
          repairAttachments()
          restoreFrames()
        }
        break
      }
      case 'Sampler':
        for (const [index, object] of samplers) {
          if (object !== previous) continue
          samplers.set(index, next)
          if (current) gl.bindSampler(index, next)
          changed = true
        }
        break
      case 'Program':
        if (program === previous) {
          program = next
          if (current) gl.useProgram(program)
          changed = true
        }
        break
      case 'Renderbuffer':
        if (renderbuffer === previous) {
          renderbuffer = next
          if (current) gl.bindRenderbuffer(gl.RENDERBUFFER, next)
          changed = true
        }
        break
      case 'VertexArray':
        if (next || previous === defaultVertexArray) throw new Error('VAOs belong to one client')
        if (arrays.has(previous)) {
          for (const p of arrays.get(previous).values()) {
            reference(bufferRefs, p, null)
            dirtyPointers.delete(p)
          }
          arrays.delete(previous)
          changed = true
        }
        if (vao === previous) {
          vao = defaultVertexArray
          if (current) gl.bindVertexArray(vao)
          changed = true
        }
        break
    }
    return changed
  }

  function forget(kind, object) {
    if (object == null) return false
    return replace(kind, object, null)
  }

  function dispose() {
    if (disposed) return
    disposed = true
    if (c.current === owner) {
      // deleteProgram defers physical deletion while the program is bound.
      if (program && !gl.isContextLost()) gl.useProgram(null)
      c.current = null
    }
    gl.deleteVertexArray(defaultVertexArray)
    for (const data of [buffers, indexed, arrays, frames, attributes, textures, samplers,
      bufferRefs, textureRefs, dirtyPointers, dirtyAttachments]) data.clear()
    read = draw = defaultFramebuffer = program = renderbuffer = vao = null
  }

  return {
    activate, record, forget, replace, dispose, defaultVertexArray,
    bound(target) {
      if (target === gl.TEXTURE_2D) return textures.get(unit)?.get(target) ?? null
      if (target === gl.ELEMENT_ARRAY_BUFFER) return arrays.get(vao)?.get(-1)?.object ?? null
      return buffers.get(target) ?? null
    },
    get defaultRead() { return read === defaultFramebuffer },
    get defaultDraw() { return draw === defaultFramebuffer },
    // Presentation only touches scissor and the read/draw framebuffers.
    resumePresentation() {
      restoreFrames()
      if (caps.get(gl.SCISSOR_TEST)) gl.enable(gl.SCISSOR_TEST)
    },
    get defaultFramebuffer() { return defaultFramebuffer },
    replaceTexture: (previous, next) => replace('Texture', previous, next),
    replaceBuffer: (previous, next) => replace('Buffer', previous, next),
    replaceFramebuffer: (previous, next) => replace('Framebuffer', previous, next),
  }
}
