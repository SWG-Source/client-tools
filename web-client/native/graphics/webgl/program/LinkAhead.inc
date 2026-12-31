// R5-MATS-10 (was MOD-SHD-90): link ahead. A shader pair the browser has not cached costs a median of 27 ms (72 ms at
// worst) to compile and link on OpenGL, plus a few ms at its first draw. With KHR_parallel_shader_compile the driver does
// the work on its own threads. A start hands over the text and asks nothing; swg_ahead_finish_one() completes a program
// that reports done and draws it once without covering a pixel. The translation depends only on what Key holds, and a
// program is used only for an equal Key, so the picture cannot depend on it. A draw that needs a pair before it is done
// waits for it, as every new pair did before. Nothing is left out. Passes with equal inputs share one program.
#include <string>
#include <vector>
extern "C" double emscripten_get_now(void);
extern "C" __attribute__((weak)) void swg_job_mark(char const*kind,char const*name,void*store,int begin);
namespace Ahead {
bool on=false,starting=false,inputs=false;
// For the page's recorder. Totals since the page was loaded; missed counts with link ahead off as well.
struct Block{
 unsigned magic,version;
 unsigned started,ready;     // links started early, and those finished before a draw asked for them
 unsigned used,late,missed;  // first use by a pass: found ready, had to wait for its link, linked on the spot
 float lateMs,missedMs;      // how long frames waited in those two cases
 float stepMaxMs;            // longest single step after a frame
} block={0x44414853u,2u,0,0,0,0,0,0.f,0.f,0.f};
struct Timer{
 unsigned&n;float&ms;double const t=emscripten_get_now();
 alignas(16) char trace[256]; // for the record of the last jobs (JobTrace.h), if the engine has it
 Timer(unsigned&count,float&sum):n(count),ms(sum){if(&swg_job_mark)swg_job_mark("draw waits for a program",&count==&block.late?"started early":"not started early",trace,1);}
 ~Timer(){++n;ms+=float(emscripten_get_now()-t);if(&swg_job_mark)swg_job_mark("",0,trace,0);}
};
// Everything a translated pair depends on. The two programs are compared byte for byte.
struct Key{
 const void*v;size_t nv;const void*p;size_t np;
 unsigned cubes,volumes;bool cloud,untested,skyNoise;unsigned material;
 bool same(Key const&o)const{
  return nv==o.nv&&np==o.np&&cubes==o.cubes&&volumes==o.volumes&&
   cloud==o.cloud&&untested==o.untested&&skyNoise==o.skyNoise&&material==o.material&&
   !memcmp(p,o.p,np)&&!memcmp(v,o.v,nv);
 }
};
struct Entry{
 Key key;std::string v,p;unsigned samplers;
 GLuint vsh,psh,id;Program*program;bool failed;
 std::string vText,pText; // the translated text until the program is made, only with swg_program_keep_sources
};
static std::vector<Entry*> list;static GLuint blank=0,constants=0;static size_t done=0;static int waiting=0;
static Entry*find(Key const&k){
 for(Entry*e:list)if(e->key.same(k))return e;
 return nullptr;
}
static GLuint begin(GLenum stage,SwgGLSL const&text){
 GLuint const h=glCreateShader(stage);GLint const n=GLint(text.used);char const*code=text.bytes;
 if(h){glShaderSource(h,1,&code,&n);glCompileShader(h);}
 return h;
}
static Entry*start(Key const&k,SwgGLSL const&vs,SwgGLSL const&ps){
 Entry*const kept=new Entry{k,std::string((char const*)k.v,k.nv),std::string((char const*)k.p,k.np),0,0,0,0,nullptr,false,{},{}};
 Entry&e=*kept;e.key.v=e.v.data();e.key.p=e.p.data();
 for(int i=0;i<16;i++)if(ps.samplers[i])e.samplers|=1u<<i;
 e.vsh=begin(GL_VERTEX_SHADER,vs);e.psh=begin(GL_FRAGMENT_SHADER,ps);e.id=glCreateProgram();
 if(!e.vsh||!e.psh||!e.id){glDeleteShader(e.vsh);glDeleteShader(e.psh);glDeleteProgram(e.id);delete kept;return nullptr;}
 glAttachShader(e.id,e.vsh);glAttachShader(e.id,e.psh);glLinkProgram(e.id);
 if(keepSources&&!k.cloud){e.vText.assign(vs.bytes,vs.used);e.pText.assign(ps.bytes,ps.used);}
 list.push_back(kept);++waiting;
 return kept;
}
// Waits if the link is still running.
static bool finish(Entry&e){
 if(e.program||e.failed)return e.program!=nullptr;
 --waiting;
 GLint ok=0;glGetProgramiv(e.id,GL_LINK_STATUS,&ok);
 glDetachShader(e.id,e.vsh);glDetachShader(e.id,e.psh);glDeleteShader(e.vsh);glDeleteShader(e.psh);
 if(ok)e.program=makeProgram(e.id,e.samplers);else glDeleteProgram(e.id);
 if(e.program)e.program->refs=1;else e.failed=true;
 if(e.program&&!e.vText.empty()){e.program->vText=strndup(e.vText.data(),e.vText.size());e.program->pText=strndup(e.pText.data(),e.pText.size());}
 std::string().swap(e.vText);std::string().swap(e.pText);
 return e.program!=nullptr;
}
// For a draw: one more user. The first one puts the program into the list of programs in use.
static GLuint use(Entry&e){
 Program*r=e.program;
 if(++r->refs==2){r->next=head;head=r;}
 return r->id;
}
// NVIDIA's OpenGL compiles a program again, 4 to 13 ms, for every new set of vertex inputs whose array is off. With this
// on no array is off: inputs the vertex format lacks read their usual constant from this buffer instead. At byte 0
// the value (0,0,0,1), at 16 the white of input 2, from 32 three equal corners for the first draw.
static GLuint constantBuffer(){
 if(!on||!inputs)return 0;
 if(!constants){
  static float const data[]={0,0,0,1, 1,1,1,1, 0,0,0,1, 0,0,0,1, 0,0,0,1};
  GLint previous=0;glGetIntegerv(GL_ARRAY_BUFFER_BINDING,&previous);
  glGenBuffers(1,&constants);glBindBuffer(GL_ARRAY_BUFFER,constants);glBufferData(GL_ARRAY_BUFFER,sizeof data,data,GL_STATIC_DRAW);
  glBindBuffer(GL_ARRAY_BUFFER,GLuint(previous));
 }
 return constants;
}
static void forget(){
 for(Entry*e:list){if(e->program&&e->program->refs==1)freeProgram(e->program,true);delete e;} // the others' programs are in the list of programs in use
 list.clear();blank=0;constants=0;done=0;waiting=0;starting=false;
}
}
extern "C" void swg_ahead_enable(int on){Ahead::on=on!=0;}
extern "C" void swg_ahead_inputs(int on){Ahead::inputs=on!=0;}
extern "C" GLuint swg_ahead_constants(){return Ahead::constantBuffer();}
extern "C" void swg_ahead_begin(){Ahead::starting=true;}
extern "C" void swg_ahead_end(){Ahead::starting=false;}
extern "C" int swg_ahead_waiting(){return Ahead::waiting;}
extern "C" int swg_ahead_finish_one(int ask){
 using namespace Ahead;
 while(done<list.size()&&(list[done]->program||list[done]->failed))++done;
 int looked=0;
 for(size_t i=done;i<list.size()&&looked<4;i++){
  Entry&e=*list[i];if(e.program||e.failed)continue;
  ++looked;
  if(ask){
   GLint complete=0;glGetProgramiv(e.id,0x91B1,&complete); // COMPLETION_STATUS_KHR never waits
   if(!complete)continue;
  }
  if(!finish(e))return 1;
  // The driver leaves some work to the first draw. The three corners are the same point, so the triangle has no area and
  // changes no colour, depth or stencil. With the constant buffer all arrays are on, as in every draw then; without it all are off.
  GLint program=0,array=0;glGetIntegerv(GL_CURRENT_PROGRAM,&program);glGetIntegerv(GL_VERTEX_ARRAY_BINDING,&array);
  GLuint const values=constantBuffer();
  if(blank)glBindVertexArray(blank);
  else{
   GLint buffer=0;glGetIntegerv(GL_ARRAY_BUFFER_BINDING,&buffer);
   glGenVertexArrays(1,&blank);glBindVertexArray(blank);glBindBuffer(GL_ARRAY_BUFFER,values);
   if(values)for(int i=0;i<13;i++){
    glEnableVertexAttribArray(i);glVertexAttribPointer(i,4,GL_FLOAT,GL_FALSE,0,reinterpret_cast<void const*>(size_t(i==0?32:i==2?16:0)));
    if(i)glVertexAttribDivisor(i,SWG_CONSTANT_DIVISOR);
   }
   glBindBuffer(GL_ARRAY_BUFFER,GLuint(buffer));
  }
  glUseProgram(e.id);
  for(int s=0;s<16;s++)if(e.program->sampler[s]>=0)glUniform1i(e.program->sampler[s],s);
  glDrawArrays(GL_TRIANGLES,0,3);
  glUseProgram(GLuint(program));glBindVertexArray(GLuint(array));
  ++block.ready;
  return 1;
 }
 return 0;
}
extern "C" void swg_ahead_step(float ms){if(ms>Ahead::block.stepMaxMs)Ahead::block.stepMaxMs=ms;}
extern "C" void swg_ahead_dispose(){
 using namespace Ahead;
 for(Entry*kept:list){
  Entry&e=*kept;
  if(e.failed);
  else if(!e.program){glDeleteShader(e.vsh);glDeleteShader(e.psh);glDeleteProgram(e.id);}
  else if(e.program->refs==1){if(e.program->instanced)swg_program_release(e.program->instanced);glDeleteProgram(e.id);freeProgram(e.program,false);}
  else --e.program->refs;
  delete kept;
 }
 list.clear();done=0;waiting=0;
 if(blank)glDeleteVertexArrays(1,&blank);
 if(constants)glDeleteBuffers(1,&constants);
 blank=constants=0;
}
extern "C" __attribute__((used)) void*swg_shader_block(){return &Ahead::block;}
