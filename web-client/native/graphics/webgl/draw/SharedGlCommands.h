#pragma once
#if defined(SWG_SHARED_GPU) && SWG_SHARED_GPU
// Classic shared WebGL2. This runtime's page thread owns the context. Keep
// the worker's GL order and the SDK's exact argument types, including the
// 64-bit pointers and offsets. No script strings or numeric dispatch ABI.
#include <GLES3/gl3.h>
#include <emscripten/html5.h>
#include <emscripten/threading.h>
#include <stdint.h>

// These two C declarations mirror emscripten/proxying.h. Its C++ section
// includes libc++ thread wrappers which cannot be mixed with STLport.
extern "C" {
struct em_proxying_queue;
em_proxying_queue *emscripten_proxy_get_system_queue(void);
bool emscripten_proxy_sync(em_proxying_queue *, pthread_t, void (*)(void *), void *);
}

namespace SwgSharedCommands {
static_assert(sizeof(void *) == 8, "Shared GPU commands require a 64-bit client");
namespace Detail {
struct Command {
 void (*execute)(Command const &);
 uint64_t word[10]; // glBlitFramebuffer has ten scalar arguments
};
template<class T, unsigned Size> struct UniformData {
 unsigned used;
 T values[Size];
};
struct Batch {
 unsigned count;
 Command commands[512];
 // 20 KiB per submitting thread. No caller pointer survives a uniform call.
 UniformData<GLfloat,4096> floats;
 UniformData<GLint,1024> integers;
};

// One queue per submitting pthread across the draw and program archives.
// An internal-linkage queue here would allow a program bind to overtake a draw.
inline Batch &batch() {
 static thread_local Batch q = {};
 return q;
}
// One sticky bit per client module. Empty worker queues alone say nothing
// about uploads or full batches already dispatched by this or another thread.
inline unsigned &activity() {
 static unsigned value = 1;
 return value;
}
inline void submitted() { __atomic_store_n(&activity(), 1u, __ATOMIC_RELEASE); }
inline bool &maintenance() {
 static thread_local bool value = false;
 return value;
}
inline bool page() {
 static thread_local const bool here = emscripten_is_main_runtime_thread();
 return here;
}
inline void requirePage() {
 if (!emscripten_is_main_browser_thread()) __builtin_trap();
}
inline void drain(Batch &q) {
 for (unsigned i = 0; i < q.count; ++i) {
  Command const &cmd = q.commands[i];
  cmd.execute(cmd);
 }
 q.count = 0;
 q.floats.used = q.integers.used = 0;
}
template<class F> struct Request {
 Batch &pending;
 F &action;
 bool checking;
 static void dispatch(void *ptr) {
  requirePage();
  Request &r = *static_cast<Request *>(ptr);
  if (!r.checking) submitted();
  drain(r.pending);
  r.action();
 }
};
} // Detail

// The page executes both the pending writes and the requested call in one
// synchronous message. The worker stack and borrowed upload data stay alive
// until then. A canceled proxy cannot safely be retried on the worker.
template<class F> inline void sync(F action) {
 if (Detail::page()) {
  Detail::requirePage();
  Detail::submitted();
  action();
  return;
 }
 Detail::Request<F> request = {Detail::batch(), action, Detail::maintenance()};
 if (!emscripten_proxy_sync(emscripten_proxy_get_system_queue(), emscripten_main_runtime_thread_id(),
                            &Detail::Request<F>::dispatch, &request)) __builtin_trap();
}
inline void flush() {
 if (!Detail::page() && Detail::batch().count) sync([]{});
}

// Only the game worker consumes this, just before a real completion test.
// Page work dispatched after the exchange leaves another bit for next time.
inline bool takeSubmissions() {
 return __atomic_exchange_n(&Detail::activity(), 0u, __ATOMIC_ACQ_REL) != 0 ||
        Detail::batch().count != 0;
}
// Testing a fence may drain commands queued by a callback during its wait.
// Never clear that activity or use the old fence as proof of the new work.
inline bool hasSubmissions() {
 return Detail::batch().count != 0 || __atomic_load_n(&Detail::activity(), __ATOMIC_ACQUIRE) != 0;
}
// Exempt only our own synchronous fence/readback calls. No JS yield, nap or
// user callback may be inside this scope. Probes after a yield must account
// for new queued work they might drain. The initial marker covers the batch
// already seen by takeSubmissions().
struct Maintenance {
 bool const previous;
 explicit Maintenance(bool batchCounted=false) : previous(Detail::maintenance()) {
  Detail::maintenance() = previous || batchCounted || !Detail::batch().count;
 }
 ~Maintenance() { Detail::maintenance() = previous; }
 Maintenance(Maintenance const &) = delete;
 Maintenance &operator=(Maintenance const &) = delete;
};

namespace Detail {
template<class R> struct Return {
 template<class F> static R wait(F const &f) {
  R result = {};
  sync([&]{ result = f(); });
  return result;
 }
};
template<> struct Return<void> {
 template<class F> static void wait(F const &f) { sync(f); }
};
template<class Signature> struct Immediate;
template<class R, class... Args> struct Immediate<R (*)(Args...)> {
 template<R (*fn)(Args...)> static R call(Args... args) {
  return Return<R>::wait([&]() -> R { return fn(args...); });
 }
};

template<unsigned... N> struct Sequence {};
template<unsigned Count, unsigned... N> struct Indices : Indices<Count-1, Count-1, N...> {};
template<unsigned... N> struct Indices<0, N...> { typedef Sequence<N...> Type; };

template<class T> inline void put(uint64_t &dest, T value) {
 static_assert(sizeof(T) <= sizeof(dest), "GL argument does not fit");
 __builtin_memcpy(&dest, &value, sizeof(T));
}
template<class T> inline T get(uint64_t const &src) {
 T value;
 __builtin_memcpy(&value, &src, sizeof(T));
 return value;
}

template<class Signature> struct Deferred;
// Only void GL functions can use this path. Four vertex/index offset
// arguments have pointer types in GLES headers but reference GPU buffers,
// never worker memory. All actual pointers to client data use Immediate.
template<class... Args> struct Deferred<void (*)(Args...)> {
 template<void (*fn)(Args...), unsigned... N>
 static void invoke(Command const &cmd, Sequence<N...>) {
  fn(get<Args>(cmd.word[N])...);
 }
 template<void (*fn)(Args...)> static void execute(Command const &cmd) {
  invoke<fn>(cmd, typename Indices<sizeof...(Args)>::Type{});
 }
 template<void (*fn)(Args...)> static void call(Args... args) {
  if (page()) {
   requirePage();
   submitted();
   fn(args...);
   return;
  }
  Batch &q = batch();
  unsigned const capacity = sizeof(q.commands)/sizeof(q.commands[0]);
  if (q.count >= capacity) {
   if (q.count != capacity) __builtin_trap();
   flush();
   if (q.count != 0) __builtin_trap();
  }
  Command &cmd = q.commands[q.count++];
  static_assert(sizeof...(Args) <= sizeof(cmd.word)/sizeof(cmd.word[0]), "Too many GL arguments");
  cmd.execute = &execute<fn>;
  unsigned i = 0;
  int const ordered[] = {0, (put(cmd.word[i++], args), 0)...};
  (void)ordered;
 }
};
inline UniformData<GLfloat,4096> &arena(Batch &q, GLfloat const *) { return q.floats; }
inline UniformData<GLint,1024> &arena(Batch &q, GLint const *) { return q.integers; }

// SwgProgram changes at most 68 vertex or 32 pixel registers per call.
// Snapshot the exact bytes (including NaN payloads and signed zero). The
// old synchronous path handles invalid input and larger future shaders.
template<class T, unsigned Width, void (*fn)(GLint, GLsizei, T const *)>
inline void uniform(GLint location, GLsizei count, T const *values) {
 using Signature = void (*)(GLint, GLsizei, T const *);
 if (page() || !values || location < 0 || count <= 0 || count > 68) {
  Immediate<Signature>::template call<fn>(location, count, values);
  return;
 }
 Batch &q = batch();
 auto &data = arena(q, values);
 unsigned const n = unsigned(count) * Width;
 unsigned const capacity = sizeof(data.values) / sizeof(T);
 static_assert(Width == 3 || Width == 4, "Invalid vector width");
 static_assert(68 * Width <= capacity, "Missing uniform storage");
 // Flush first, including when only the command slots are full. Otherwise
 // Deferred::call could reset the cursor immediately after we copied.
 if (q.count >= sizeof(q.commands)/sizeof(q.commands[0]) || data.used > capacity - n)
  flush();
 T *copy = data.values + data.used;
 __builtin_memcpy(copy, values, n * sizeof(T));
 data.used += n;
 Deferred<Signature>::template call<fn>(location, count, copy);
}
} // Detail

// Instantiate before defining the GL name macros. This binds the renderer
// to the SDK prototypes and keeps all real entry points on the page thread.
#define SWG_GPU_QUEUE(name) static constexpr auto call_##name = &Detail::Deferred<decltype(&::name)>::template call<&::name>
#define SWG_GPU_WAIT(name) static constexpr auto call_##name = &Detail::Immediate<decltype(&::name)>::template call<&::name>
#define SWG_GPU_VECTOR(name,type,width) static constexpr auto call_##name = &Detail::uniform<type, width, &::name>
SWG_GPU_QUEUE(glActiveTexture);
SWG_GPU_QUEUE(glAttachShader);
SWG_GPU_QUEUE(glBindBuffer);
SWG_GPU_QUEUE(glBindBufferBase);
SWG_GPU_QUEUE(glBindBufferRange);
SWG_GPU_QUEUE(glBindFramebuffer);
SWG_GPU_QUEUE(glBindRenderbuffer);
SWG_GPU_QUEUE(glBindSampler);
SWG_GPU_QUEUE(glBindTexture);
SWG_GPU_QUEUE(glBindVertexArray);
SWG_GPU_QUEUE(glBlendEquation);
SWG_GPU_QUEUE(glBlendEquationSeparate);
SWG_GPU_QUEUE(glBlendFunc);
SWG_GPU_QUEUE(glBlendFuncSeparate);
SWG_GPU_QUEUE(glBlitFramebuffer);
SWG_GPU_QUEUE(glClear);
SWG_GPU_QUEUE(glClearColor);
SWG_GPU_QUEUE(glClearDepthf);
SWG_GPU_QUEUE(glClearStencil);
SWG_GPU_QUEUE(glColorMask);
SWG_GPU_QUEUE(glCompileShader);
SWG_GPU_QUEUE(glCopyBufferSubData);
SWG_GPU_QUEUE(glCopyTexSubImage2D);
SWG_GPU_QUEUE(glCullFace);
SWG_GPU_QUEUE(glDeleteProgram);
SWG_GPU_QUEUE(glDeleteShader);
SWG_GPU_QUEUE(glDepthFunc);
SWG_GPU_QUEUE(glDepthMask);
SWG_GPU_QUEUE(glDepthRangef);
SWG_GPU_QUEUE(glDetachShader);
SWG_GPU_QUEUE(glDisable);
SWG_GPU_QUEUE(glDisableVertexAttribArray);
SWG_GPU_QUEUE(glDrawArrays);
SWG_GPU_QUEUE(glDrawElements);
SWG_GPU_QUEUE(glDrawElementsInstanced);
SWG_GPU_QUEUE(glEnable);
SWG_GPU_QUEUE(glEnableVertexAttribArray);
SWG_GPU_QUEUE(glFramebufferRenderbuffer);
SWG_GPU_QUEUE(glFramebufferTexture2D);
SWG_GPU_QUEUE(glFrontFace);
SWG_GPU_QUEUE(glLinkProgram);
SWG_GPU_QUEUE(glPixelStorei);
SWG_GPU_QUEUE(glPolygonOffset);
SWG_GPU_QUEUE(glReadBuffer);
SWG_GPU_WAIT(glDrawBuffers);
SWG_GPU_QUEUE(glRenderbufferStorage);
SWG_GPU_QUEUE(glRenderbufferStorageMultisample);
SWG_GPU_QUEUE(glSamplerParameterf);
SWG_GPU_QUEUE(glSamplerParameteri);
SWG_GPU_QUEUE(glScissor);
SWG_GPU_QUEUE(glStencilFuncSeparate);
SWG_GPU_QUEUE(glStencilMask);
SWG_GPU_QUEUE(glStencilOpSeparate);
SWG_GPU_QUEUE(glTexParameteri);
SWG_GPU_QUEUE(glTexStorage2D);
SWG_GPU_QUEUE(glTexStorage3D);
SWG_GPU_QUEUE(glUniform1f);
SWG_GPU_QUEUE(glUniform1i);
SWG_GPU_QUEUE(glUniform2f);
SWG_GPU_QUEUE(glUniform2i);
SWG_GPU_QUEUE(glUniform4f);
SWG_GPU_QUEUE(glUniformBlockBinding);
SWG_GPU_QUEUE(glUseProgram);
SWG_GPU_QUEUE(glVertexAttrib2f);
SWG_GPU_QUEUE(glVertexAttrib3f);
SWG_GPU_QUEUE(glVertexAttrib4f);
SWG_GPU_QUEUE(glVertexAttribDivisor);
SWG_GPU_QUEUE(glVertexAttribIPointer);
SWG_GPU_QUEUE(glVertexAttribPointer);
SWG_GPU_QUEUE(glViewport);
SWG_GPU_WAIT(glBufferData);
SWG_GPU_WAIT(glBufferSubData);
SWG_GPU_WAIT(glCheckFramebufferStatus);
SWG_GPU_WAIT(glClientWaitSync);
SWG_GPU_WAIT(glCompressedTexSubImage2D);
SWG_GPU_WAIT(glCompressedTexSubImage3D);
SWG_GPU_WAIT(glCreateProgram);
SWG_GPU_WAIT(glCreateShader);
SWG_GPU_WAIT(glDeleteBuffers);
SWG_GPU_WAIT(glDeleteFramebuffers);
SWG_GPU_WAIT(glDeleteRenderbuffers);
SWG_GPU_WAIT(glDeleteSamplers);
SWG_GPU_WAIT(glDeleteSync);
SWG_GPU_WAIT(glDeleteTextures);
SWG_GPU_WAIT(glDeleteVertexArrays);
SWG_GPU_WAIT(glFenceSync);
SWG_GPU_WAIT(glFlush);
SWG_GPU_WAIT(glGenBuffers);
SWG_GPU_WAIT(glGenFramebuffers);
SWG_GPU_WAIT(glGenRenderbuffers);
SWG_GPU_WAIT(glGenSamplers);
SWG_GPU_WAIT(glGenTextures);
SWG_GPU_WAIT(glGenVertexArrays);
SWG_GPU_WAIT(glGetActiveUniform);
SWG_GPU_WAIT(glGetBooleanv);
SWG_GPU_WAIT(glGetError);
SWG_GPU_WAIT(glGetFloatv);
SWG_GPU_WAIT(glGetIntegerv);
SWG_GPU_WAIT(glGetProgramInfoLog);
SWG_GPU_WAIT(glGetProgramiv);
SWG_GPU_WAIT(glGetShaderInfoLog);
SWG_GPU_WAIT(glGetShaderiv);
SWG_GPU_WAIT(glGetString);
SWG_GPU_WAIT(glGetSynciv);
SWG_GPU_WAIT(glGetUniformBlockIndex);
SWG_GPU_WAIT(glGetUniformLocation);
SWG_GPU_WAIT(glGetUniformfv);
SWG_GPU_WAIT(glGetUniformiv);
SWG_GPU_WAIT(glGetVertexAttribPointerv);
SWG_GPU_WAIT(glGetVertexAttribfv);
SWG_GPU_WAIT(glGetVertexAttribiv);
SWG_GPU_WAIT(glIsEnabled);
SWG_GPU_WAIT(glReadPixels);
SWG_GPU_WAIT(glShaderSource);
SWG_GPU_WAIT(glTexImage2D);
SWG_GPU_WAIT(glTexImage3D);
SWG_GPU_WAIT(glTexSubImage2D);
SWG_GPU_WAIT(glTexSubImage3D);
SWG_GPU_VECTOR(glUniform3fv, GLfloat, 3);
SWG_GPU_VECTOR(glUniform4fv, GLfloat, 4);
SWG_GPU_VECTOR(glUniform4iv, GLint, 4);
SWG_GPU_WAIT(emscripten_set_canvas_element_size);
SWG_GPU_WAIT(emscripten_set_webglcontextlost_callback_on_thread);
SWG_GPU_WAIT(emscripten_set_webglcontextrestored_callback_on_thread);
SWG_GPU_WAIT(emscripten_webgl_create_context);
SWG_GPU_WAIT(emscripten_webgl_destroy_context);
SWG_GPU_WAIT(emscripten_webgl_enable_extension);
SWG_GPU_WAIT(emscripten_webgl_get_current_context);
SWG_GPU_WAIT(emscripten_webgl_get_drawing_buffer_size);
SWG_GPU_WAIT(emscripten_webgl_init_context_attributes);
SWG_GPU_WAIT(emscripten_webgl_make_context_current);
#undef SWG_GPU_QUEUE
#undef SWG_GPU_WAIT
#undef SWG_GPU_VECTOR
} // SwgSharedCommands

#define glActiveTexture SwgSharedCommands::call_glActiveTexture
#define glAttachShader SwgSharedCommands::call_glAttachShader
#define glBindBuffer SwgSharedCommands::call_glBindBuffer
#define glBindBufferBase SwgSharedCommands::call_glBindBufferBase
#define glBindBufferRange SwgSharedCommands::call_glBindBufferRange
#define glBindFramebuffer SwgSharedCommands::call_glBindFramebuffer
#define glBindRenderbuffer SwgSharedCommands::call_glBindRenderbuffer
#define glBindSampler SwgSharedCommands::call_glBindSampler
#define glBindTexture SwgSharedCommands::call_glBindTexture
#define glBindVertexArray SwgSharedCommands::call_glBindVertexArray
#define glBlendEquation SwgSharedCommands::call_glBlendEquation
#define glBlendEquationSeparate SwgSharedCommands::call_glBlendEquationSeparate
#define glBlendFunc SwgSharedCommands::call_glBlendFunc
#define glBlendFuncSeparate SwgSharedCommands::call_glBlendFuncSeparate
#define glBlitFramebuffer SwgSharedCommands::call_glBlitFramebuffer
#define glBufferData SwgSharedCommands::call_glBufferData
#define glBufferSubData SwgSharedCommands::call_glBufferSubData
#define glCheckFramebufferStatus SwgSharedCommands::call_glCheckFramebufferStatus
#define glClear SwgSharedCommands::call_glClear
#define glClearColor SwgSharedCommands::call_glClearColor
#define glClearDepthf SwgSharedCommands::call_glClearDepthf
#define glClearStencil SwgSharedCommands::call_glClearStencil
#define glClientWaitSync SwgSharedCommands::call_glClientWaitSync
#define glColorMask SwgSharedCommands::call_glColorMask
#define glCompileShader SwgSharedCommands::call_glCompileShader
#define glCompressedTexSubImage2D SwgSharedCommands::call_glCompressedTexSubImage2D
#define glCompressedTexSubImage3D SwgSharedCommands::call_glCompressedTexSubImage3D
#define glCopyBufferSubData SwgSharedCommands::call_glCopyBufferSubData
#define glCopyTexSubImage2D SwgSharedCommands::call_glCopyTexSubImage2D
#define glCreateProgram SwgSharedCommands::call_glCreateProgram
#define glCreateShader SwgSharedCommands::call_glCreateShader
#define glCullFace SwgSharedCommands::call_glCullFace
#define glDeleteBuffers SwgSharedCommands::call_glDeleteBuffers
#define glDeleteFramebuffers SwgSharedCommands::call_glDeleteFramebuffers
#define glDeleteProgram SwgSharedCommands::call_glDeleteProgram
#define glDeleteRenderbuffers SwgSharedCommands::call_glDeleteRenderbuffers
#define glDeleteSamplers SwgSharedCommands::call_glDeleteSamplers
#define glDeleteShader SwgSharedCommands::call_glDeleteShader
#define glDeleteSync SwgSharedCommands::call_glDeleteSync
#define glDeleteTextures SwgSharedCommands::call_glDeleteTextures
#define glDeleteVertexArrays SwgSharedCommands::call_glDeleteVertexArrays
#define glDepthFunc SwgSharedCommands::call_glDepthFunc
#define glDepthMask SwgSharedCommands::call_glDepthMask
#define glDepthRangef SwgSharedCommands::call_glDepthRangef
#define glDetachShader SwgSharedCommands::call_glDetachShader
#define glDisable SwgSharedCommands::call_glDisable
#define glDisableVertexAttribArray SwgSharedCommands::call_glDisableVertexAttribArray
#define glDrawArrays SwgSharedCommands::call_glDrawArrays
#define glDrawElements SwgSharedCommands::call_glDrawElements
#define glDrawElementsInstanced SwgSharedCommands::call_glDrawElementsInstanced
#define glEnable SwgSharedCommands::call_glEnable
#define glEnableVertexAttribArray SwgSharedCommands::call_glEnableVertexAttribArray
#define glFenceSync SwgSharedCommands::call_glFenceSync
#define glFlush SwgSharedCommands::call_glFlush
#define glFramebufferRenderbuffer SwgSharedCommands::call_glFramebufferRenderbuffer
#define glFramebufferTexture2D SwgSharedCommands::call_glFramebufferTexture2D
#define glFrontFace SwgSharedCommands::call_glFrontFace
#define glGenBuffers SwgSharedCommands::call_glGenBuffers
#define glGenFramebuffers SwgSharedCommands::call_glGenFramebuffers
#define glGenRenderbuffers SwgSharedCommands::call_glGenRenderbuffers
#define glGenSamplers SwgSharedCommands::call_glGenSamplers
#define glGenTextures SwgSharedCommands::call_glGenTextures
#define glGenVertexArrays SwgSharedCommands::call_glGenVertexArrays
#define glGetActiveUniform SwgSharedCommands::call_glGetActiveUniform
#define glGetBooleanv SwgSharedCommands::call_glGetBooleanv
#define glGetError SwgSharedCommands::call_glGetError
#define glGetFloatv SwgSharedCommands::call_glGetFloatv
#define glGetIntegerv SwgSharedCommands::call_glGetIntegerv
#define glGetProgramInfoLog SwgSharedCommands::call_glGetProgramInfoLog
#define glGetProgramiv SwgSharedCommands::call_glGetProgramiv
#define glGetShaderInfoLog SwgSharedCommands::call_glGetShaderInfoLog
#define glGetShaderiv SwgSharedCommands::call_glGetShaderiv
#define glGetString SwgSharedCommands::call_glGetString
#define glGetSynciv SwgSharedCommands::call_glGetSynciv
#define glGetUniformBlockIndex SwgSharedCommands::call_glGetUniformBlockIndex
#define glGetUniformLocation SwgSharedCommands::call_glGetUniformLocation
#define glGetUniformfv SwgSharedCommands::call_glGetUniformfv
#define glGetUniformiv SwgSharedCommands::call_glGetUniformiv
#define glGetVertexAttribPointerv SwgSharedCommands::call_glGetVertexAttribPointerv
#define glGetVertexAttribfv SwgSharedCommands::call_glGetVertexAttribfv
#define glGetVertexAttribiv SwgSharedCommands::call_glGetVertexAttribiv
#define glIsEnabled SwgSharedCommands::call_glIsEnabled
#define glLinkProgram SwgSharedCommands::call_glLinkProgram
#define glPixelStorei SwgSharedCommands::call_glPixelStorei
#define glPolygonOffset SwgSharedCommands::call_glPolygonOffset
#define glReadBuffer SwgSharedCommands::call_glReadBuffer
#define glDrawBuffers SwgSharedCommands::call_glDrawBuffers
#define glReadPixels SwgSharedCommands::call_glReadPixels
#define glRenderbufferStorage SwgSharedCommands::call_glRenderbufferStorage
#define glRenderbufferStorageMultisample SwgSharedCommands::call_glRenderbufferStorageMultisample
#define glSamplerParameterf SwgSharedCommands::call_glSamplerParameterf
#define glSamplerParameteri SwgSharedCommands::call_glSamplerParameteri
#define glScissor SwgSharedCommands::call_glScissor
#define glShaderSource SwgSharedCommands::call_glShaderSource
#define glStencilFuncSeparate SwgSharedCommands::call_glStencilFuncSeparate
#define glStencilMask SwgSharedCommands::call_glStencilMask
#define glStencilOpSeparate SwgSharedCommands::call_glStencilOpSeparate
#define glTexImage2D SwgSharedCommands::call_glTexImage2D
#define glTexImage3D SwgSharedCommands::call_glTexImage3D
#define glTexParameteri SwgSharedCommands::call_glTexParameteri
#define glTexStorage2D SwgSharedCommands::call_glTexStorage2D
#define glTexStorage3D SwgSharedCommands::call_glTexStorage3D
#define glTexSubImage2D SwgSharedCommands::call_glTexSubImage2D
#define glTexSubImage3D SwgSharedCommands::call_glTexSubImage3D
#define glUniform1f SwgSharedCommands::call_glUniform1f
#define glUniform1i SwgSharedCommands::call_glUniform1i
#define glUniform2f SwgSharedCommands::call_glUniform2f
#define glUniform2i SwgSharedCommands::call_glUniform2i
#define glUniform3fv SwgSharedCommands::call_glUniform3fv
#define glUniform4f SwgSharedCommands::call_glUniform4f
#define glUniform4fv SwgSharedCommands::call_glUniform4fv
#define glUniform4iv SwgSharedCommands::call_glUniform4iv
#define glUniformBlockBinding SwgSharedCommands::call_glUniformBlockBinding
#define glUseProgram SwgSharedCommands::call_glUseProgram
#define glVertexAttrib2f SwgSharedCommands::call_glVertexAttrib2f
#define glVertexAttrib3f SwgSharedCommands::call_glVertexAttrib3f
#define glVertexAttrib4f SwgSharedCommands::call_glVertexAttrib4f
#define glVertexAttribDivisor SwgSharedCommands::call_glVertexAttribDivisor
#define glVertexAttribIPointer SwgSharedCommands::call_glVertexAttribIPointer
#define glVertexAttribPointer SwgSharedCommands::call_glVertexAttribPointer
#define glViewport SwgSharedCommands::call_glViewport
#define emscripten_set_canvas_element_size SwgSharedCommands::call_emscripten_set_canvas_element_size
#define emscripten_set_webglcontextlost_callback_on_thread SwgSharedCommands::call_emscripten_set_webglcontextlost_callback_on_thread
#define emscripten_set_webglcontextrestored_callback_on_thread SwgSharedCommands::call_emscripten_set_webglcontextrestored_callback_on_thread
#define emscripten_webgl_create_context SwgSharedCommands::call_emscripten_webgl_create_context
#define emscripten_webgl_destroy_context SwgSharedCommands::call_emscripten_webgl_destroy_context
#define emscripten_webgl_enable_extension SwgSharedCommands::call_emscripten_webgl_enable_extension
#define emscripten_webgl_get_current_context SwgSharedCommands::call_emscripten_webgl_get_current_context
#define emscripten_webgl_get_drawing_buffer_size SwgSharedCommands::call_emscripten_webgl_get_drawing_buffer_size
#define emscripten_webgl_init_context_attributes SwgSharedCommands::call_emscripten_webgl_init_context_attributes
#define emscripten_webgl_make_context_current SwgSharedCommands::call_emscripten_webgl_make_context_current
#endif // SWG_SHARED_GPU
