#include "SwgProgram.h"
#include "Translator.h"
#include <stdio.h>
#include <stdarg.h>
#include <stdlib.h>
#include <math.h>
#include <string.h>

namespace {
struct Program {
 GLuint id;
 GLint v,p,raster,fog,alpha,opacity,sampler[16];
 int vsCount,psCount;
 Program *next;
};
Program *head=nullptr;
char error[1024]={};
int width=0,height=0;
unsigned samplerCubes=0,samplerVolumes=0;
float point=-1.f,target=1,opacity=1,fog[4]={};
int alpha=0,ref=0;
bool fail(const char *fmt,...){
 va_list args;va_start(args,fmt);vsnprintf(error,sizeof error,fmt,args);va_end(args);
 return false;
}
GLuint compile(GLenum stage,SwgGLSL& text){
 GLuint h=glCreateShader(stage);
 if(!h){fail("glCreateShader failed");return 0;}
 GLint n=GLint(text.used);const char* code=text.bytes;
 glShaderSource(h,1,&code,&n);glCompileShader(h);
 GLint ok=0;glGetShaderiv(h,GL_COMPILE_STATUS,&ok);
 if(!ok){glGetShaderInfoLog(h,sizeof(error),nullptr,error);glDeleteShader(h);return 0;}
 return h;
}
int active(GLuint id,const char* base,int count){
 char name[32];while(count){snprintf(name,sizeof(name),"%s[%d]",base,count-1);if(glGetUniformLocation(id,name)>=0)return count;--count;}
 return 0;
}
}
extern "C" const char* swg_program_error(){return error;}
extern "C" void swg_program_viewport(int w,int h){width=w;height=h;}
// uRaster.w sign selects semantics. Magnitude is the GL point footprint in pixels.
extern "C" void swg_program_point(int sprite,float size){
 point=(sprite?1.f:-1.f)*(isfinite(size)&&size>0.f?size:1.f);
}
extern "C" void swg_program_target(int offscreen){target=offscreen?-1.f:1.f;}
extern "C" void swg_program_sampler_cubes(unsigned mask){samplerCubes=mask;}
extern "C" void swg_program_sampler_volumes(unsigned mask){samplerVolumes=mask;}
extern "C" void swg_program_tests(int enabled,unsigned argb,int cmp,unsigned test){
 for(int i=0;i<3;i++)fog[i]=float(argb>>(16-8*i)&255)/255.f;
 fog[3]=enabled?1.f:0.f;alpha=cmp;ref=test>255?-1:int(test);
}
extern "C" void swg_program_opacity(float a){opacity=a;}
extern "C" GLuint swg_program_link(const char* vn,const void* v,size_t nv,const char* pn,const void* p,size_t np){
 error[0]=0;
 SwgGLSL vs,ps;ps.cubes=samplerCubes;ps.volumes=samplerVolumes;
 if((ps.cubes&ps.volumes)||((ps.cubes|ps.volumes)>>16)){fail("invalid sampler dimensions");return 0;}
 if(!swg_convert_vs(vs,(const unsigned char*)v,nv)){fail("VS %.180s: %s",vn?vn:"?",vs.error);return 0;}
 if(!swg_convert_ps(ps,(const unsigned char*)p,np)){fail("PS %.180s: %s",pn?pn:"?",ps.error);return 0;}
 for(int i=0;i<16;i++){
  if(ps.samplers[i]&&(((ps.volumes>>i&1)&&ps.samplers[i]!=4)||((ps.cubes>>i&1)&&ps.samplers[i]!=3))){
   fail("sampler dimension mismatch at s%d",i);return 0;
  }
 }
 GLuint vsh=compile(GL_VERTEX_SHADER,vs);if(!vsh)return 0;
 GLuint psh=compile(GL_FRAGMENT_SHADER,ps);if(!psh){glDeleteShader(vsh);return 0;}
 GLuint id=glCreateProgram();
 if(id){glAttachShader(id,vsh);glAttachShader(id,psh);glLinkProgram(id);glDetachShader(id,vsh);glDetachShader(id,psh);}
 glDeleteShader(vsh);glDeleteShader(psh);
 if(!id){fail("glCreateProgram failed");return 0;}
 GLint ok=0;glGetProgramiv(id,GL_LINK_STATUS,&ok);
 if(!ok){glGetProgramInfoLog(id,sizeof(error),nullptr,error);glDeleteProgram(id);return 0;}
 Program *r=(Program*)calloc(1,sizeof(Program));
 if(!r){glDeleteProgram(id);fail("out of memory");return 0;}
 r->id=id;r->next=head;head=r;
 r->v=glGetUniformLocation(id,"vc[0]");r->p=glGetUniformLocation(id,"pc[0]");
 r->vsCount=r->v<0?0:active(id,"vc",68);r->psCount=r->p<0?0:active(id,"pc",32);
 r->raster=glGetUniformLocation(id,"uRaster");r->fog=glGetUniformLocation(id,"uFog");r->alpha=glGetUniformLocation(id,"uAlpha");r->opacity=glGetUniformLocation(id,"uOpacity");
 for(int i=0;i<16;i++){char name[8];snprintf(name,sizeof(name),"s%d",i);r->sampler[i]=ps.samplers[i]?glGetUniformLocation(id,name):-1;}
 return id;
}
extern "C" bool swg_program_bind(GLuint id,const float *v,int vc,const float *p,int pc){
 error[0]=0;
 Program*r=head;while(r&&r->id!=id)r=r->next;
 if(!r)return fail("unknown or released program");
 if(width<=0||height<=0||!(opacity>=0.f&&opacity<=1.f)||ref<0||alpha<0||alpha>8)return fail("bad viewport or draw tests");
 if((!v&&r->vsCount)||(!p&&r->psCount)||vc<r->vsCount||pc<r->psCount)return fail("short VS/PS constants: need %d/%d got %d/%d",r->vsCount,r->psCount,vc,pc);
 glUseProgram(id);
 if(r->vsCount)glUniform4fv(r->v,r->vsCount,v);
 if(r->psCount)glUniform4fv(r->p,r->psCount,p);
 glUniform4f(r->raster,1.f/width,-1.f/height,target,point);
 glUniform4fv(r->fog,1,fog);glUniform2i(r->alpha,alpha,ref);glUniform1f(r->opacity,opacity);
 for(int i=0;i<16;i++)if(r->sampler[i]>=0)glUniform1i(r->sampler[i],i);
 return true;
}
extern "C" void swg_program_release(GLuint id){
 Program**p=&head;
 while(*p&&(*p)->id!=id)p=&(*p)->next;
 if(*p){Program*r=*p;*p=r->next;glDeleteProgram(id);free(r);}
}
// Called only after the context is gone. Never send stale names to a new GL instance.
extern "C" void swg_program_forget_all(){
 while(head){Program*p=head;head=head->next;free(p);}
 width=0;height=0;point=-1.f;target=1.f;opacity=1.f;alpha=ref=0;samplerCubes=samplerVolumes=0;
 memset(fog,0,sizeof fog);error[0]=0;
}
