#pragma once
#include <stddef.h>
#include <GLES3/gl3.h>
#ifdef __cplusplus
extern "C" {
#else
#include <stdbool.h>
#endif
// Single GL context. Sources retain caller ownership; lengths are bytes.
// Returns 0 with swg_program_error() on unsupported or failed compilation.
GLuint swg_program_link(const char* vsName,const void* vsData,size_t vsBytes,const char* psName,const void* psData,size_t psBytes);
// Float4 register counts from c0. Textures use D3D sN -> texture unit N.
// 0 position, 1 normal, 2 and 3 BGRA normalized colors, 4..11 texcoords.
void swg_program_viewport(int width,int height);
void swg_program_tests(int fog,unsigned fogARGB,int alphaCmp,unsigned alphaRef);
void swg_program_target(int offscreen);
void swg_program_point(int sprite,float size);
// Pass actual slot masks immediately before every link. PS1.x infers sampler
// dimensions from these masks. PS2.0 declares them in the bytecode.
void swg_program_sampler_cubes(unsigned mask);
void swg_program_sampler_volumes(unsigned mask);
void swg_program_opacity(float alpha);
bool swg_program_bind(GLuint program,const float* vsRegisters,int vsCount,const float* psRegisters,int psCount);
// Off by default. While on, linked programs keep their shader text so that an instanced variant can be made later.
void swg_program_keep_sources(int on);
// The same program with the object registers read per copy from the uniform block at binding 0, or 0 if there is none.
// The block holds SWG_INSTANCE_MAX copies of c0..c6, c40, c41 (std140). Pixel c0, a copy of c41, comes from there too.
#define SWG_INSTANCE_REGISTERS 9
#define SWG_INSTANCE_MAX 113
GLuint swg_program_instanced(GLuint program);
void swg_program_release(GLuint program);
void swg_program_forget_all(void);
// R5-MATS-10 link ahead. Off until swg_ahead_enable(1).
void swg_ahead_enable(int on);
// Between begin and end the link functions only start the work and return 1, or 0 if the pair cannot be translated.
void swg_ahead_begin(void);
void swg_ahead_end(void);
int swg_ahead_waiting(void); // links started and not finished
// Finishes at most one background link: uniform locations and one draw that covers no pixel. Returns 0 if none was done.
// ask=1 takes only a link that reports done (needs KHR_parallel_shader_compile); 0 takes the oldest and may wait for it.
// Call with the canvas as framebuffer. Restores the program and vertex array.
int swg_ahead_finish_one(int ask);
void swg_ahead_dispose(void);
// Buffer with the values of vertex inputs that have no array: vec4 (0,0,0,1) at 0 and (1,1,1,1) at 16. 0 unless swg_ahead_inputs(1).
// Read with this divisor every vertex and every copy gets the first element.
#define SWG_CONSTANT_DIVISOR 0x7fffffffu
void swg_ahead_inputs(int on);
unsigned swg_ahead_constants(void);
// R5 CHARS-04: programs that bend character parts on the card (program/Bend.inc). asks: KHR_parallel_shader_compile is there.
void swg_bend_enable(int on,int asks);
GLuint swg_bend_program(GLuint id,unsigned dot3Inputs);
void swg_bend_rigid(int rigid);
void swg_ahead_step(float ms);
void*swg_shader_block(void);
const char* swg_program_error(void);
#ifdef __cplusplus
}
#endif
