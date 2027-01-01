// SwgGlueNumbers.cpp (browser build only)
//
// In a 64 bit build every pointer or size that crosses from wasm to JavaScript becomes a BigInt, which the browser
// allocates and later collects. A frame in a town makes over four thousand of them, nearly all from the few calls
// below. Here those calls hand over plain numbers. The WebGL calls, their order and their values stay the same.
//
// swg_glue_plain_numbers ([ClientGraphics] plainGlueNumbers, default on): 0 takes the stock Emscripten functions.

#include <GLES3/gl3.h>
#include <emscripten.h>
#include <emscripten/html5.h>
#include <errno.h>
#include <math.h>
#include <stdint.h>
#include <time.h>
#include <wasi/api.h>

extern "C"
{
	int swg_glue_plain_numbers = 1;

	// library_swg_glue_numbers.js. An address in memory is below 2^53, so a double holds it exactly.
	void swg_gl_vertex_attrib_pointer(int index, int size, int type, int normalized, int stride, double offset);
	void swg_gl_draw_elements(int mode, int count, int type, double offset);
	void swg_gl_uniform4fv(int location, int count, double value);
	void swg_gl_buffer_data(int target, double size, double data, int usage);
	void swg_gl_buffer_sub_data(int target, double offset, double size, double data);
	int  swg_gl_gen_buffer(void);
	void swg_gl_delete_buffer(int id);

	// the stock functions under the names Emscripten keeps for getProcAddress
	void emscripten_glVertexAttribPointer(GLuint, GLint, GLenum, GLboolean, GLsizei, void const *);
	void emscripten_glDrawElements(GLenum, GLsizei, GLenum, void const *);
	void emscripten_glUniform4fv(GLint, GLsizei, GLfloat const *);
	void emscripten_glGenBuffers(GLsizei, GLuint *);
	void emscripten_glDeleteBuffers(GLsizei, GLuint const *);

	// as in library_swg_webgl_views.js
	void swg_gl_buffer_data_pointer(GLenum, GLsizeiptr, void const *, GLenum);
	void swg_gl_buffer_sub_data_pointer(GLenum, GLintptr, GLsizeiptr, void const *);
}

namespace
{
	double number(void const * const p) { return static_cast<double>(reinterpret_cast<uintptr_t>(p)); }
}

// ----------------------------------------------------------------------

extern "C" void glVertexAttribPointer(GLuint index, GLint size, GLenum type, GLboolean normalized, GLsizei stride, void const *offset)
{
	if (swg_glue_plain_numbers)
		swg_gl_vertex_attrib_pointer(index, size, type, normalized, stride, number(offset));
	else
		emscripten_glVertexAttribPointer(index, size, type, normalized, stride, offset);
}

extern "C" void glDrawElements(GLenum mode, GLsizei count, GLenum type, void const *offset)
{
	if (swg_glue_plain_numbers)
		swg_gl_draw_elements(mode, count, type, number(offset));
	else
		emscripten_glDrawElements(mode, count, type, offset);
}

extern "C" void glUniform4fv(GLint location, GLsizei count, GLfloat const *value)
{
	if (swg_glue_plain_numbers && count > 0)
		swg_gl_uniform4fv(location, count, number(value));
	else
		emscripten_glUniform4fv(location, count, value);
}

extern "C" void glBufferData(GLenum target, GLsizeiptr size, void const *data, GLenum usage)
{
	if (swg_glue_plain_numbers)
		swg_gl_buffer_data(target, static_cast<double>(size), number(data), usage);
	else
		swg_gl_buffer_data_pointer(target, size, data, usage);
}

extern "C" void glBufferSubData(GLenum target, GLintptr offset, GLsizeiptr size, void const *data)
{
	if (swg_glue_plain_numbers)
		swg_gl_buffer_sub_data(target, static_cast<double>(offset), static_cast<double>(size), number(data));
	else
		swg_gl_buffer_sub_data_pointer(target, offset, size, data);
}

extern "C" void glGenBuffers(GLsizei n, GLuint *buffers)
{
	if (swg_glue_plain_numbers)
		for (GLsizei i = 0; i < n; ++i)
			buffers[i] = swg_gl_gen_buffer();
	else
		emscripten_glGenBuffers(n, buffers);
}

extern "C" void glDeleteBuffers(GLsizei n, GLuint const *buffers)
{
	if (swg_glue_plain_numbers)
		for (GLsizei i = 0; i < n; ++i)
			swg_gl_delete_buffer(buffers[i]);
	else
		emscripten_glDeleteBuffers(n, buffers);
}

// ----------------------------------------------------------------------
// The clock, about 600 times a frame. Same sources, same rounding to a nanosecond as Emscripten's clock_time_get; only
// the three BigInts are gone. Replaces both names of musl's clock_gettime.c.

extern "C" int __clock_gettime(clockid_t clk, struct timespec *ts)
{
	if (clk > __WASI_CLOCKID_THREAD_CPUTIME_ID || clk < 0)
	{
		errno = EINVAL;
		return -1;
	}
	int64_t ns;
	if (swg_glue_plain_numbers)
	{
		double const t = (clk == CLOCK_REALTIME ? emscripten_date_now() : emscripten_get_now()) * 1e6;
		double const whole = floor(t);
		ns = static_cast<int64_t>(whole) + (t - whole >= 0.5 ? 1 : 0);    // Math.round
	}
	else
	{
		__wasi_timestamp_t stamp;
		__wasi_errno_t const error = __wasi_clock_time_get(static_cast<__wasi_clockid_t>(clk), 1, &stamp);
		if (error)
		{
			errno = error;
			return -1;
		}
		ns = static_cast<int64_t>(stamp);
	}
	ts->tv_sec = ns / 1000000000;
	ts->tv_nsec = ns % 1000000000;
	return 0;
}

extern "C" int clock_gettime(clockid_t clk, struct timespec *ts) { return __clock_gettime(clk, ts); }
