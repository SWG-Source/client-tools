// Synthetic assembly and ps_2_0 bytecode exercise the same translation,
// GLSL specialization, program cache and uniform paths as a world draw.
#include "SwgProgram.h"
#include "WebMaterials.h"
#include "clientGraphics/WebLighting.h"
#include <EGL/egl.h>
#include <cassert>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>

extern "C" double emscripten_get_now(){
 return std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}
extern "C" GLuint swg_material_link(char const*,void const*,size_t,char const*,void const*,size_t,unsigned);
extern "C" bool swg_material_bind(GLuint,float const*,float const*,float const*,int);

namespace {
using namespace WebMaterials;
char const vertex[]="//asm\nmov oPos,v0\nmov oT0,v7\n";
uint32_t const pixel[]={
 0xffff0200,0x0200001f,0x80000000,0xb00f0000,
 0x0200001f,0x90000000,0xa00f0800,0x0200001f,0x90000000,0xa00f0801,
 0x0200001f,0x90000000,0xa00f0802,0x0200001f,0x98000000,0xa00f0803,
 0x03000042,0x800f0000,0xb0e40000,0xa0e40803,
 0x02000001,0x800f0800,0x80e40000,0x0000ffff
};
bool includeText(char const*,char const**,size_t*){return false;}
void save(std::string const&path,SwgGLSL const&stage){
 FILE*f=std::fopen(path.c_str(),"wb");
 assert(f&&std::fwrite(stage.bytes,1,stage.used,f)==stage.used&&std::fclose(f)==0);
}
void stage(std::string const&name,Kind kind){
 SwgGLSL vs,ps;
 assert(swg_convert_vs(vs,reinterpret_cast<unsigned char const*>(vertex),sizeof(vertex)-1));
 assert(swg_convert_ps(ps,reinterpret_cast<unsigned char const*>(pixel),sizeof(pixel)));
 std::string const v(vs.bytes),p(ps.bytes);
 assert(!apply(vs,ps,key(kind,0))); // s0 is a 2D stage
 assert(v==vs.bytes&&p==ps.bytes);
 if(kind!=None){
  assert(apply(vs,ps,key(kind,3)));
  assert(std::strstr(ps.bytes,"swgEnvironment(s3,"));
  assert(!apply(vs,ps,key(kind,3)));
  assert(p.substr(p.find(" o.a*="))==std::strstr(ps.bytes," o.a*="));
 }
 save(name+".vert",vs);save(name+".frag",ps);
}
struct Pixel {unsigned char r,g,b,a;};
float vc[68][4]={},pc[32][4]={};
// Exercise the actual per-draw selector with the public lighting contract.
// Supply only the engine fields it reads. Synthetic pairs are marked known
// here, so the test needs no game files or private shader source.
namespace Draw {
struct Name {char const*value;char const*getString() const{return value;}};
struct StaticShader {
 Name name;
 StaticShader const&getShaderTemplate()const{return *this;}
 Name const&getName()const{return name;}
};
struct ShaderImplementationPassVertexShader {Name m_fileName;char const*m_text;size_t m_textLength;};
struct ShaderImplementationPassPixelShaderProgram {Name m_fileName;};
struct PS {uint32_t const*data;size_t length;};
struct Pass {bool m_alphaTestEnable;};
struct Pair {
 Pass const*p;
 unsigned cubes=8,materialKey=0;
 GLuint materialId=0;
 bool materialKnown=true,materialAttempted=false;
};
struct Untested {explicit Untested(bool){}};
struct {float (*vs)[4],(*ps)[4];} g={vc,pc};
namespace Instances {bool issue=false,ready=false;}
namespace Lighting {
 WebLighting::Frame frame{};
 bool active=false,river=false;
 unsigned observed=0;
 void mark(unsigned features){observed|=features;}
 float const*room=nullptr;
 WebLighting::Frame const*activeFrame(){return active?&frame:nullptr;}
 bool waterDraw(){return river;}
 float const*probe(){return room;}
}
#include "WebMaterials.inc"
void check(float const*box,GLuint local,GLuint water){
 Pass pass{true};Pair pair{&pass};
 StaticShader shader{{"shader/wter_nboo.sht"}};
 ShaderImplementationPassVertexShader v{{"v"},vertex,sizeof(vertex)-1};
 ShaderImplementationPassPixelShaderProgram f{{"p"}};
 PS ps{pixel,sizeof(pixel)};
 auto bind=[&](unsigned maps){return bindWebMaterial(pair,shader,v,f,ps,maps);};
 pair.materialKey=key(LocalProbe,3);
 Lighting::room=box;
 Lighting::frame.features=WebLighting::Probes;
 assert(!bind(0)); // inactive world, e.g. preview
 Lighting::active=true;Lighting::frame.features=0;
 assert(!bind(0));
 Lighting::frame.features=WebLighting::Probes;Lighting::room=nullptr;
 assert(!bind(0)&&!pair.materialAttempted);
 Lighting::room=box;
 assert(bind(0)&&pair.materialId==local);
 assert(Lighting::observed==WebLighting::Probes);
 Lighting::room=nullptr;
 assert(!bind(0)); // leaving a cell must not reuse the last box
 swg_program_release(pair.materialId);
 pair=Pair{&pass};pair.materialKey=key(Water,3);
 Lighting::frame.features=WebLighting::Water;
 assert(!bind(7)); // outside the river draw scope
 Lighting::river=true;
 assert(!bind(3)); // missing second normal stage
 shader.name.value="shader/rock_lok_glowinglava_pool.sht";
 assert(!bind(7)&&!pair.materialAttempted);
 shader.name.value="shader/wter_nboo.sht";
 Lighting::frame.water[4][2]=.875f;Lighting::frame.waves[4][3]=7.f;
 assert(bind(7)&&pair.materialId==water);
 assert(Lighting::observed==(WebLighting::Probes|WebLighting::Water));
 float row[4];
 glGetUniformfv(water,glGetUniformLocation(water,"swgMaterial[2]"),row);assert(row[2]==.875f);
 glGetUniformfv(water,glGetUniformLocation(water,"swgMaterial[7]"),row);assert(row[3]==7.f);
 Lighting::river=false;
 assert(!bind(7));
 swg_program_release(pair.materialId);
}
}
Pixel draw(GLuint program,float const*params=nullptr,int rows=3){
 bool ok=params?swg_material_bind(program,vc[0],pc[0],params,rows):swg_program_bind(program,vc[0],68,pc[0],32);
 assert(ok);
 glClear(GL_COLOR_BUFFER_BIT);
 glDrawArrays(GL_TRIANGLES,0,3);
 Pixel result{};
 glReadPixels(16,15,1,1,GL_RGBA,GL_UNSIGNED_BYTE,&result);
 assert(glGetError()==GL_NO_ERROR);
 return result;
}
GLuint link(Kind kind){
 GLuint id=kind==None?swg_program_link("v",vertex,sizeof(vertex)-1,"p",pixel,sizeof(pixel)):
  swg_material_link("v",vertex,sizeof(vertex)-1,"p",pixel,sizeof(pixel),key(kind,3));
 if(!id)std::fprintf(stderr,"Program error %s\n",swg_program_error());
 assert(id);
 return id;
}
void exercise(){
 float const box[12]={-1,-1,-1,1, 1,1,1,1, 0,0,0,1};
 float const other[12]={-.25f,-1,-.5f,1, 1.75f,1,1.5f,1, .75f,0,.5f,1};
 assert(validProbe(box)&&validProbe(other)&&!validProbe(nullptr));
 float invalid[12]={};
 for(int i:{0,3,7,8}){
  std::memcpy(invalid,box,sizeof box);invalid[i]=i==0?NAN:i==8?2.f:0.f;
  assert(!validProbe(invalid));
 }
 assert(stockWater("shader/wter_nboo.sht")&&stockWater("shader/wter_rori_swampbrown_spec.sht"));
 assert(!stockWater("shader/rock_lok_glowinglava_pool.sht")&&!stockWater("shader/wter_custom.sht")&&!stockWater(nullptr));
 assert(!identify("vertex_program/water_pass2_ps20.vsh",vertex,sizeof(vertex)-1,
                  "pixel_program/water_pass2_ps20.psh",pixel,sizeof(pixel),8));
 swg_vertex_source_use(includeText);
 stage("stock",None);stage("local",LocalProbe);stage("world",WorldProbe);stage("water",Water);
 swg_program_viewport(32,32);swg_program_sampler_cubes(8);swg_program_keep_sources(1);
 swg_ahead_enable(1);
 GLuint const stock=link(None),local=link(LocalProbe),world=link(WorldProbe),water=link(Water);
 assert(local!=world&&stock!=local&&stock!=world&&water!=stock&&water!=local&&water!=world);
 assert(link(None)==stock&&link(LocalProbe)==local);
 swg_program_release(stock);swg_program_release(local);
 assert(!swg_material_link("v",vertex,sizeof(vertex)-1,"p",pixel,sizeof(pixel),key(LocalProbe,2)));
 assert(!swg_material_bind(stock,vc[0],pc[0],box,3));
 assert(!swg_material_bind(local,vc[0],pc[0],nullptr,3));
 float const wrongLayout[8][4]={};
 assert(!swg_material_bind(water,vc[0],pc[0],box,3));
 assert(!swg_material_bind(local,vc[0],pc[0],wrongLayout[0],8));
 assert(swg_program_instanced(local)); // also compiles with per-copy matrices
 Draw::check(box,local,water);
 GLuint vbo=0,cube=0;
 float const points[][4]={{-1,-1,.5f,1},{3,-1,.5f,1},{-1,3,.5f,1}};
 glGenBuffers(1,&vbo);glBindBuffer(GL_ARRAY_BUFFER,vbo);
 glBufferData(GL_ARRAY_BUFFER,sizeof points,points,GL_STATIC_DRAW);
 glEnableVertexAttribArray(0);glVertexAttribPointer(0,4,GL_FLOAT,GL_FALSE,0,nullptr);
 glVertexAttrib4f(4,.6f,0,1,1);
 glActiveTexture(GL_TEXTURE3);glGenTextures(1,&cube);glBindTexture(GL_TEXTURE_CUBE_MAP,cube);
 Pixel const faces[]={{255,0,0,128},{255,255,0,128},{0,255,0,128},{0,255,255,128},{0,0,255,128},{255,0,255,128}};
 for(int i=0;i<6;++i)glTexImage2D(GL_TEXTURE_CUBE_MAP_POSITIVE_X+i,0,GL_RGBA8,1,1,0,GL_RGBA,GL_UNSIGNED_BYTE,&faces[i]);
 glTexParameteri(GL_TEXTURE_CUBE_MAP,GL_TEXTURE_MIN_FILTER,GL_NEAREST);
 glTexParameteri(GL_TEXTURE_CUBE_MAP,GL_TEXTURE_MAG_FILTER,GL_NEAREST);
 glViewport(0,0,32,32);
 for(int i=0;i<3;++i)vc[4+i][i]=1.f;
 vc[4][3]=.75f;
 assert(draw(stock).b==255);
 Pixel hit=draw(local,box);
 assert(hit.r==255&&hit.a==128&&draw(world,box).r==255);
 assert(draw(world,other).b==255&&draw(world,box).r==255);
 vc[4][3]=3.f;assert(draw(world,box).b==255); // fragment outside
 vc[4][3]=0;vc[4][0]=vc[6][2]=0;vc[4][2]=1;vc[6][0]=-1;
 glVertexAttrib4f(4,0,0,1,1);
 assert(draw(local,box).r==255&&draw(world,box).b==255); // rotated object
 vc[4][0]=vc[6][2]=1;vc[4][2]=vc[6][0]=0;
 glVertexAttrib4f(4,0,1,0,1);
 vc[8][1]=3;vc[8][2]=.5f;
 for(int i=0;i<3;i++){vc[18][i]=1;vc[55][i]=-65536;vc[56][i]=65536;}
 float waves[8][4]={{.4f,.6f,.7f,.04f},{.1f,.1f,.2f,.8f},{0,1,0,0},{0,0,0,4}};
 for(int i=4;i<8;i++){waves[i][0]=1.f;waves[i][2]=.2f;waves[i][3]=6.2831853f;}
 Pixel still=draw(stock),a=draw(water,waves[0],8);
 waves[3][0]=.5015f;
 Pixel b=draw(water,waves[0],8);
 assert(still.g==255&&still.r==0&&a.r>0&&b.r>a.r+20&&a.a==still.a&&b.a==still.a);
 assert(draw(stock).r==0); // same pair back on the ordinary path
 swg_program_tests(0,0,5,250); // reject alpha below or equal to 250
 assert(draw(water,waves[0],8).a==0&&draw(stock).a==0);
 for(GLuint id:{stock,local,world,water})swg_program_release(id);
 swg_ahead_dispose();swg_program_forget_all();
 glDeleteBuffers(1,&vbo);glDeleteTextures(1,&cube);
 assert(glGetError()==GL_NO_ERROR);
}
}
int main(){
 EGLDisplay d=eglGetDisplay(EGL_DEFAULT_DISPLAY);
 assert(eglInitialize(d,nullptr,nullptr));
 EGLint const options[]={EGL_RENDERABLE_TYPE,EGL_OPENGL_ES3_BIT,EGL_SURFACE_TYPE,EGL_PBUFFER_BIT,
                         EGL_RED_SIZE,8,EGL_GREEN_SIZE,8,EGL_BLUE_SIZE,8,EGL_ALPHA_SIZE,8,EGL_NONE};
 EGLConfig config;EGLint count=0;
 assert(eglChooseConfig(d,options,&config,1,&count)&&count);
 EGLint const attrs[]={EGL_WIDTH,32,EGL_HEIGHT,32,EGL_NONE};
 EGLSurface surface=eglCreatePbufferSurface(d,config,attrs);
 EGLint const contextAttrs[]={EGL_CONTEXT_CLIENT_VERSION,3,EGL_NONE};
 EGLContext context=eglCreateContext(d,config,EGL_NO_CONTEXT,contextAttrs);
 assert(eglMakeCurrent(d,surface,surface,context));
 std::printf("Material shader test on %s\n",glGetString(GL_RENDERER));
 exercise();
 assert(eglMakeCurrent(d,EGL_NO_SURFACE,EGL_NO_SURFACE,EGL_NO_CONTEXT));
 eglDestroyContext(d,context);eglDestroySurface(d,surface);eglTerminate(d);
 std::puts("Material shader tests passed");
}
