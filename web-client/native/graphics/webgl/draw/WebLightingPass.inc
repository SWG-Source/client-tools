// One receiver pass, between world geometry and HUD. Reconstruct from the
// final camera depth. Neither the player colour buffer nor stencil is copied.
namespace Web { namespace Lighting {
static char const receiverVS[]=R"GLSL(#version 300 es
void main(){
 vec2 xy=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
 gl_Position=vec4(xy*2.-1.,0.,1.);
}
)GLSL";

static char const receiverFS[]=R"GLSL(#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D sceneDepth;
uniform highp sampler2D shadowDepth;
uniform vec4 projection,eye,raster,features,sun,splits;
uniform vec4 camera[3],cascade[16],ao[2],samplesXY[8],fog[3];
out vec4 color;

// Vertex.cpp adds half a pixel before flipping render-target Y and converting
// D3D clip depth to GL. Undo those steps in the opposite order.
vec3 pointAt(ivec2 pixel,float d){
 vec2 p=(vec2(pixel)+.5)*raster.xy*2.-1.;
 p.y*=raster.z;
 p-=raster.xy*vec2(1.,-1.);
 float z=projection.w/(d-projection.z);
 return vec3(p*z/projection.xy,z);
}
vec3 neighbor(ivec2 pixel){
 pixel=clamp(pixel,ivec2(0),textureSize(sceneDepth,0)-1);
 return pointAt(pixel,texelFetch(sceneDepth,pixel,0).r);
}
vec3 closer(vec3 v1,vec3 v2){return abs(v1.z)<abs(v2.z)?v1:v2;}
float visibility(ivec2 pixel,vec3 p){
 if(p.z>=ao[1].y)return 1.;
 // Reject the farther side of each derivative at silhouettes. A depth
 // discontinuity outside the configured world radius cannot occlude p.
 vec3 dx=closer(neighbor(pixel+ivec2(1,0))-p,p-neighbor(pixel-ivec2(1,0)));
 vec3 dy=closer(neighbor(pixel+ivec2(0,1))-p,p-neighbor(pixel-ivec2(0,1)));
 vec3 normal=cross(dy,dx)*raster.z;
 float nn=dot(normal,normal);
 if(nn<1.e-18)return 1.;
 normal*=inversesqrt(nn);
 float radius=ao[0].x;
 vec2 extent=.5*projection.xy*radius/(raster.xy*p.z);
 extent.y*=raster.z;
 float sum=0.;
 for(int i=0;i<8;++i){
  for(int j=0;j<2;++j){
   vec2 delta=(j==0?samplesXY[i].xy:samplesXY[i].zw)*extent;
   vec3 v=neighbor(pixel+ivec2(round(delta)))-p;
   float r2=dot(v,v);
   float weight=max(0.,1.-r2/(radius*radius));
   sum+=weight*max(0.,dot(normal,v)*inversesqrt(max(1.e-8,r2))-ao[0].w);
  }
 }
 float fade=1.-smoothstep(ao[1].x,ao[1].y,p.z);
 return mix(1.,pow(clamp(1.-ao[0].y*sum/16.,.45,1.),ao[0].z),fade);
}

float coverage(int layer,vec3 world){
 int row=layer*4;
 vec4 clip=world.x*cascade[row]+world.y*cascade[row+1]+world.z*cascade[row+2]+cascade[row+3];
 vec3 p=clip.xyz/clip.w;
 if(any(greaterThan(abs(p.xy),vec2(1.)))||p.z<=0.||p.z>=1.)return 0.;
 vec2 tile=vec2(float(layer&1),float(layer>>1))*.5;
 vec2 uv=tile+.25*(p.xy+1.);
 float texel=features.w;
 float hits=0.;
 // Do not filter across the seam between adjacent cascade tiles.
 for(int y=-1;y<=1;++y)for(int x=-1;x<=1;++x){
  vec2 at=clamp(uv+texel*vec2(float(x),float(y)),tile+texel*.5,tile+.5-texel*.5);
  hits+=step(textureLod(shadowDepth,at,0.).r,p.z-texel*1.5);
 }
 return hits/9.;
}
float shadow(vec3 world,float z){
 if(z>=splits.w)return 1.;
 int layer=z<splits.x?0:z<splits.y?1:z<splits.z?2:3;
 float end=splits[layer];
 float fade=smoothstep(.9*end,end,z);
 float amount=coverage(layer,world);
 if(fade>0.)amount=mix(amount,layer==3?0.:coverage(layer+1,world),fade);
 return 1.-amount*.44*clamp(sun.w,0.,1.);
}

void main(){
 ivec2 pixel=ivec2(gl_FragCoord.xy);
 float d=texelFetch(sceneDepth,pixel,0).r;
 if(d>=1.||d<=0.)discard;
 vec3 p=pointAt(pixel,d);
 vec3 ray=vec3(dot(camera[0].xyz,p),dot(camera[1].xyz,p),dot(camera[2].xyz,p));
 float transmittance=1.;
 vec3 scatter=vec3(0.);
 if(features.x>.5)transmittance*=shadow(eye.xyz+ray,p.z);
 if(features.y>.5)transmittance*=visibility(pixel,p);
 if(features.z>.5){
  float distanceM=length(ray);
  float altitude=max(0.,eye.y+.5*ray.y-fog[1].y);
  float density=fog[0].w*mix(.18,1.,exp(-fog[1].x*altitude));
  float haze=1.-exp(-density*max(distanceM-fog[1].z,0.));
  float cosine=clamp(dot(ray/distanceM,sun.xyz),-1.,1.);
  float g=fog[1].w;
  float phase=(1.-g*g)/pow(max(.02,1.+g*g-2.*g*cosine),1.5);
  vec3 light=clamp(fog[2].rgb,vec3(0.),vec3(1.));
  vec3 tint=fog[0].rgb*(.12+.88*light)+light*min(.22,phase*.03);
  // Existing materials still supply their own distance fog.
  float amount=.55*haze;
  scatter=tint*amount;
  transmittance*=1.-amount;
 }
 // ONE,SRC_ALPHA adds in-scattered light while attenuating only the scene.
 color=vec4(scatter,transmittance);
}
)GLSL";

struct Receiver {
 GLuint program=0,vao=0,depth=0,fbo=0,failedSource=0;
 // Bloom alternates two render targets. The canvas and MSAA surface can
 // also be used at this size. Remember all four without a GL query per frame.
 GLuint sources[4]={};
 unsigned count=0,next=0;
 int w=0,h=0;
 bool failed=false,depthFailed=false;
 GLint projection,eye,raster,features,sun,splits,camera,cascade,ao,samples,fog;
};
static Receiver pass;
static void dropDepth(bool lost){
 if(!lost){
  if(pass.fbo)glDeleteFramebuffers(1,&pass.fbo);
  if(pass.depth)glDeleteTextures(1,&pass.depth);
 }
 pass.depth=pass.fbo=0;pass.count=pass.next=0;
}
static void release(bool lost){
 finish();ShadowAtlas::release(lost);
 dropDepth(lost);
 if(!lost){
  if(pass.vao)glDeleteVertexArrays(1,&pass.vao);
  if(pass.program)glDeleteProgram(pass.program);
 }
 pass=Receiver{};
}
static bool program(){
 if(pass.failed)return false;
 if(pass.program)return true;
 pass.failed=true;
 glDrain("world lighting (earlier)");
 GLuint const p=link(receiverVS,receiverFS,"world lighting");
 if(!p)return false;
 pass.program=p;
 glGenVertexArrays(1,&pass.vao);
 if(!pass.vao)return false;
 glUseProgram(p);
 glUniform1i(glGetUniformLocation(p,"sceneDepth"),0);
 glUniform1i(glGetUniformLocation(p,"shadowDepth"),1);
 pass.projection=glGetUniformLocation(p,"projection");
 pass.eye=glGetUniformLocation(p,"eye");
 pass.raster=glGetUniformLocation(p,"raster");
 pass.features=glGetUniformLocation(p,"features");
 pass.sun=glGetUniformLocation(p,"sun");
 pass.splits=glGetUniformLocation(p,"splits");
 pass.camera=glGetUniformLocation(p,"camera[0]");
 pass.cascade=glGetUniformLocation(p,"cascade[0]");
 pass.ao=glGetUniformLocation(p,"ao[0]");
 pass.samples=glGetUniformLocation(p,"samplesXY[0]");
 pass.fog=glGetUniformLocation(p,"fog[0]");
 pass.failed=!glCheckAlways("lighting uniforms");
 return !pass.failed;
}

static bool copyDepth(){
 // A settings change can replace the primary MSAA or postprocessing target
 // without changing dimensions. Validate the blit again on each such switch.
 if(pass.w!=width||pass.h!=height){
  dropDepth(false);
  pass.w=width;pass.h=height;
 }
 bool check=true;
 for(unsigned i=0;i<pass.count;++i)if(pass.sources[i]==targetFbo)check=false;
 pass.depthFailed=false;
 if(check){
  pass.failedSource=targetFbo;
  pass.depthFailed=true;
  glDrain("lighting depth (earlier)");
  glBindFramebuffer(GL_FRAMEBUFFER,targetFbo);
  GLint depth=0,stencil=0;
  glGetIntegerv(GL_DEPTH_BITS,&depth);glGetIntegerv(GL_STENCIL_BITS,&stencil);
  if(depth!=24||stencil!=8){
   std::fprintf(stderr,"SWG WebGL: world lighting needs 24/8 depth/stencil, found %d/%d\n",depth,stencil);
   return false;
  }
  pass.depthFailed=false;
 }
 if(!pass.depth){
  pass.depthFailed=true;
  glGenTextures(1,&pass.depth);
  glGenFramebuffers(1,&pass.fbo);
  if(!pass.depth||!pass.fbo){dropDepth(false);return false;}
  glBindTexture(GL_TEXTURE_2D,pass.depth);
  glTexStorage2D(GL_TEXTURE_2D,1,GL_DEPTH24_STENCIL8,width,height);
  glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MIN_FILTER,GL_NEAREST);
  glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MAG_FILTER,GL_NEAREST);
  glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_S,GL_CLAMP_TO_EDGE);
  glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_T,GL_CLAMP_TO_EDGE);
  glBindFramebuffer(GL_FRAMEBUFFER,pass.fbo);
  glFramebufferTexture2D(GL_FRAMEBUFFER,GL_DEPTH_STENCIL_ATTACHMENT,GL_TEXTURE_2D,pass.depth,0);
  GLenum const none=GL_NONE;glDrawBuffers(1,&none);glReadBuffer(GL_NONE);
  bool const complete=glCheckFramebufferStatus(GL_FRAMEBUFFER)==GL_FRAMEBUFFER_COMPLETE;
  if(!glCheckAlways("lighting depth storage")||!complete){
   std::fprintf(stderr,"SWG WebGL: lighting depth buffer unavailable at %d x %d\n",width,height);
   dropDepth(false);
   return false;
  }
  pass.depthFailed=false;
 }
 glBindFramebuffer(GL_READ_FRAMEBUFFER,targetFbo);
 glBindFramebuffer(GL_DRAW_FRAMEBUFFER,pass.fbo);
 glBlitFramebuffer(0,0,width,height,0,0,width,height,GL_DEPTH_BUFFER_BIT,GL_NEAREST);
 if(!(check?glCheckAlways("lighting depth copy"):glCheck("lighting depth copy"))){
  pass.depthFailed=true;pass.failedSource=targetFbo;
  pass.count=pass.next=0;
  return false;
 }
 if(check){
  pass.sources[pass.next]=targetFbo;
  pass.next=(pass.next+1)%4;
  if(pass.count<4)++pass.count;
 }
 glBindFramebuffer(GL_FRAMEBUFFER,targetFbo);
 return true;
}

static void composite(){
 unsigned const f=current.features;
 if(!(f&(WebLighting::SunShadows|WebLighting::Occlusion|WebLighting::Atmosphere)))return;
 Guard restore(false);
 if(!program()||!copyDepth())return;
 glUseProgram(pass.program);
 glBindTexture(GL_TEXTURE_2D,pass.depth);
 glActiveTexture(GL_TEXTURE1);glBindTexture(GL_TEXTURE_2D,atlas?atlas:pass.depth);
 glUniform4fv(pass.projection,1,current.projection);
 glUniform4fv(pass.eye,1,current.eye);
 glUniform4f(pass.raster,1.f/width,1.f/height,target?-1.f:1.f,0.f);
 glUniform4f(pass.features,atlas?1.f:0.f,(f&WebLighting::Occlusion)?1.f:0.f,
             (f&WebLighting::Atmosphere)?1.f:0.f,atlas?1.f/current.atlasSize:0.f);
 glUniform4fv(pass.camera,3,current.camera[0]);
 glUniform4fv(pass.sun,1,current.sun);
 if(atlas){
  glUniform4fv(pass.splits,1,current.splits);
  glUniform4fv(pass.cascade,16,current.cascade[0][0]);
 }
 if(f&WebLighting::Occlusion){
  glUniform4fv(pass.ao,2,current.ao[0]);
  glUniform4fv(pass.samples,8,current.samples[0]);
 }
 if(f&WebLighting::Atmosphere)glUniform4fv(pass.fog,3,current.fog[0]);
 glDisable(GL_CULL_FACE);glDisable(GL_DEPTH_TEST);glDisable(GL_STENCIL_TEST);glDisable(GL_POLYGON_OFFSET_FILL);
 glColorMask(GL_TRUE,GL_TRUE,GL_TRUE,GL_FALSE);glDepthMask(GL_FALSE);
 glEnable(GL_BLEND);glBlendEquation(GL_FUNC_ADD);glBlendFunc(GL_ONE,GL_SRC_ALPHA);
 glViewport(0,0,width,height);
 glBindVertexArray(pass.vao);
 glDrawArrays(GL_TRIANGLES,0,3);record(GL_TRIANGLES,3);
 if(glCheck("world lighting"))mark(f&(WebLighting::SunShadows|WebLighting::Occlusion|WebLighting::Atmosphere));
}
}}

extern "C" unsigned swgWebLightingOptions(){
 using namespace Web;
 using namespace Web::Lighting;
 if(!g.handle||g.lost||!g.scene||g.reset)return 0;
 unsigned mask=__atomic_load_n(&requested,__ATOMIC_ACQUIRE);
 if(!mask)return 0;
 // Stop collecting casters when there is no way to display the atlas.
 // A different target or size retries depth. Context restoration retries all.
 if(ShadowAtlas::s.failed)mask&=~WebLighting::SunShadows;
 if(pass.failed||(pass.depthFailed&&pass.w==g.w&&pass.h==g.h&&pass.failedSource==attached()))
  mask&=~(WebLighting::SunShadows|WebLighting::Occlusion|WebLighting::Atmosphere);
 return mask;
}

extern "C" bool swgWebLightingBegin(WebLighting::Frame const*frame,WebLighting::Caster const*casters,size_t count){
 using namespace Web;
 using namespace Web::Lighting;
 finish();
 if(!frame||!g.scene||g.lost||g.w<1||g.h<1)return false;
 current=*frame;
 current.features&=swgWebLightingOptions();
 target=g.target;targetFbo=attached();width=g.w;height=g.h;
 if(current.features&WebLighting::SunShadows){
  Guard restore(true);
  atlas=ShadowAtlas::draw(current,casters,count);
  if(!atlas)current.features&=~WebLighting::SunShadows;
 }
 active=current.features!=0;
 return active;
}

extern "C" void swgWebLightingEnd(){
 using namespace Web;
 using namespace Web::Lighting;
 if(activeFrame()&&g.scene&&attached()==targetFbo)composite();
 finish();
}
