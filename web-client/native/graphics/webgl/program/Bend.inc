// R5 CHARS-04 step 2: vertex programs that bend a character part on the card. A variant is the ordinary translated pair with
// position, normal and the direction vectors (dot3 sets, named by mask: bit k = input 4+k) bent before main() goes on, so
// lighting, fog and everything after it is the untouched program. Only pairs a part asks for get one.
// Links run in the background; until one is done the caller keeps bending on the processor.
#include <string>
#include <new>
struct BendRecipe{Ahead::Key key;std::string v,p;};            // what the pair was translated from, when link ahead does not keep it
struct BendVariant{unsigned mask,samplers;GLuint vsh,psh,id;Program*program;bool failed;double next;BendVariant*after;};
namespace Bend {
static bool on=false,asks=false;static double started=-1e9;static Program*pick=nullptr;
static char const*const inputs=R"(
layout(location=0) in vec4 restPosition;
layout(location=1) in vec3 restNormal;
layout(location=13) in uvec4 boneIndex;
layout(location=14) in vec4 boneWeightA;
layout(location=15) in vec4 boneWeightB;
layout(std140) uniform SwgBones{vec4 bone[384];};
uniform int boneRigid;
vec4 position;vec3 normal;
invariant gl_Position;
)";
// bone: three rows for each joint. boneIndex: joints 0..3 in the low bytes, 4..7 in the high ones.
static char const*const bend=R"(
 ivec4 ja=ivec4(boneIndex&255u)*3,jb=ivec4(boneIndex>>8u)*3;
 vec4 R0,R1,R2;
 if(boneRigid!=0){R0=bone[ja.x];R1=bone[ja.x+1];R2=bone[ja.x+2];}
 else{
  R0=bone[ja.x]*boneWeightA.x+bone[ja.y]*boneWeightA.y+bone[ja.z]*boneWeightA.z+bone[ja.w]*boneWeightA.w;
  R1=bone[ja.x+1]*boneWeightA.x+bone[ja.y+1]*boneWeightA.y+bone[ja.z+1]*boneWeightA.z+bone[ja.w+1]*boneWeightA.w;
  R2=bone[ja.x+2]*boneWeightA.x+bone[ja.y+2]*boneWeightA.y+bone[ja.z+2]*boneWeightA.z+bone[ja.w+2]*boneWeightA.w;
  if(boneWeightB!=vec4(0.)){
   R0+=bone[jb.x]*boneWeightB.x+bone[jb.y]*boneWeightB.y+bone[jb.z]*boneWeightB.z+bone[jb.w]*boneWeightB.w;
   R1+=bone[jb.x+1]*boneWeightB.x+bone[jb.y+1]*boneWeightB.y+bone[jb.z+1]*boneWeightB.z+bone[jb.w+1]*boneWeightB.w;
   R2+=bone[jb.x+2]*boneWeightB.x+bone[jb.y+2]*boneWeightB.y+bone[jb.z+2]*boneWeightB.z+bone[jb.w+2]*boneWeightB.w;
  }
 }
 vec4 rest=vec4(restPosition.x,restPosition.y,restPosition.z,1.);
 position=vec4(dot(R0,rest),dot(R1,rest),dot(R2,rest),1.);
 rest=vec4(restNormal.x,restNormal.y,restNormal.z,0.);
 normal=vec3(dot(R0,rest),dot(R1,rest),dot(R2,rest));
)";
static bool swap(std::string&t,std::string const&from,std::string const&to){
 size_t const at=t.find(from);
 if(at==std::string::npos||t.find(from,at+1)!=std::string::npos)return false;
 t.replace(at,from.size(),to);return true;
}
static bool text(std::string&t,unsigned mask){
 std::string head=inputs,body=bend;char a[160];
 for(int i=0;i<8;i++)if(mask>>i&1){
  snprintf(a,sizeof a,"layout(location=%d) in vec4 uv%d;",4+i,i);std::string const old=a;
  snprintf(a,sizeof a,"layout(location=%d) in vec4 restUv%d;vec4 uv%d;",4+i,i,i);
  if(!swap(t,old,a))return false;
  snprintf(a,sizeof a," rest=vec4(restUv%d.x,restUv%d.y,restUv%d.z,0.);uv%d=vec4(dot(R0,rest),dot(R1,rest),dot(R2,rest),restUv%d.w);\n",i,i,i,i,i);
  body+=a;
 }
 return swap(t,"layout(location=0) in vec4 position;","")&&swap(t,"layout(location=1) in vec3 normal;",head)&&swap(t,"void main(){","void main(){"+body);
}
static Ahead::Key const*source(Program const&r){
 if(r.recipe)return &r.recipe->key;
 for(Ahead::Entry const*e:Ahead::list)if(e->program==&r)return &e->key;
 return nullptr;
}
static void remember(Program&r,Ahead::Key const&k){
 if(!on||k.cloud||k.skyNoise)return;
 r.recipe=new BendRecipe{k,std::string((char const*)k.v,k.nv),std::string((char const*)k.p,k.np)};
 r.recipe->key.v=r.recipe->v.data();r.recipe->key.p=r.recipe->p.data();
}
static BendVariant*begin(Program&r,unsigned mask,double now){
 BendVariant*const v=new BendVariant{mask,0,0,0,0,nullptr,true,now+(asks?0.:1000.),r.bent};r.bent=v;
 Ahead::Key const*const k=source(r);
 if(!k||k->cloud||k->skyNoise)return v;
 SwgGLSL vs,ps;ps.cubes=k->cubes;ps.volumes=k->volumes;
 if(!swg_convert_vs(vs,(unsigned char const*)k->v,k->nv)||!swg_convert_ps(ps,(unsigned char const*)k->p,k->np))return v;
 std::string t(vs.bytes,vs.used);
 if(!text(t,mask))return v;
 for(int i=0;i<16;i++)if(ps.samplers[i])v->samplers|=1u<<i;
 v->vsh=glCreateShader(GL_VERTEX_SHADER);char const*code=t.c_str();GLint n=GLint(t.size());glShaderSource(v->vsh,1,&code,&n);glCompileShader(v->vsh);
 v->psh=Ahead::begin(GL_FRAGMENT_SHADER,ps);v->id=glCreateProgram();
 glAttachShader(v->id,v->vsh);glAttachShader(v->id,v->psh);glLinkProgram(v->id);
 v->failed=false;return v;
}
static bool finish(Program const&r,BendVariant&v,double now){
 if(now<v.next)return false;
 if(asks){GLint done=0;glGetProgramiv(v.id,0x91B1,&done);if(!done){v.next=now+30;return false;}} // COMPLETION_STATUS_KHR never waits
 GLint ok=0;glGetProgramiv(v.id,GL_LINK_STATUS,&ok);
 GLuint const block=ok?glGetUniformBlockIndex(v.id,"SwgBones"):GL_INVALID_INDEX;
 if(block==GL_INVALID_INDEX){
  char why[300]={};if(!ok)glGetShaderInfoLog(v.vsh,sizeof why,nullptr,why);
  fprintf(stderr,"SWG WebGL: no card bending for program %u: %s\n",r.id,why);
 }
 glDetachShader(v.id,v.vsh);glDetachShader(v.id,v.psh);glDeleteShader(v.vsh);glDeleteShader(v.psh);v.vsh=v.psh=0;
 if(block!=GL_INVALID_INDEX&&(v.program=makeProgram(v.id,v.samplers))){
  glUniformBlockBinding(v.id,block,1);v.program->rigid=glGetUniformLocation(v.id,"boneRigid");
  return true;
 }
 if(block==GL_INVALID_INDEX)glDeleteProgram(v.id);
 v.id=0;v.failed=true;return false;
}
}
// Frees a Program with its variants. gone: the context is lost, its names mean nothing any more.
static void freeProgram(Program*r,bool gone){
 for(BendVariant*v=r->bent;v;){
  BendVariant*const old=v;v=v->after;
  if(!gone&&old->id){
   if(!old->program){glDeleteShader(old->vsh);glDeleteShader(old->psh);}
   glDeleteProgram(old->id);swg_program_deleted(old->id);
  }
  if(Bend::pick==old->program)Bend::pick=nullptr;
  free(old->program);delete old;
 }
 delete r->recipe;free(r->vText);free(r->pText);free(r);
}
extern "C" void swg_bend_enable(int on,int asks){Bend::on=on!=0;Bend::asks=asks!=0;}
// The variant of a program for swg_program_bind, or 0 while there is none. Starts at most one link per 4 ms.
extern "C" GLuint swg_bend_program(GLuint id,unsigned mask){
 using namespace Bend;
 Program*const r=on?find(id):nullptr;
 if(!r)return 0;
 BendVariant*v=r->bent;while(v&&v->mask!=mask)v=v->after;
 if(!v||(!v->program&&!v->failed)){
  double const now=emscripten_get_now();
  if(!v){if(now-started<4)return 0;started=now;v=begin(*r,mask,now);}
  if(v->failed||!finish(*r,*v,now))return 0;
 }
 if(!v->program)return 0;
 pick=v->program;return pick->id;
}
// After swg_program_bind of a variant. rigid: every point follows its first joint fully, as hard skinning does.
extern "C" void swg_bend_rigid(int rigid){
 if(!Bend::pick||Bend::pick->rigidHeld==rigid+1)return;
 Bend::pick->rigidHeld=rigid+1;glUniform1i(Bend::pick->rigid,rigid);
}
