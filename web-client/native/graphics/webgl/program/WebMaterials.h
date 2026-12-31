#pragma once
// A specialization retains the translated shader pair, including its alpha
// test, authored masks, texture stages, lighting, fog and clip position.
#include "Translator.h"
#include <float.h>
#include <stdio.h>
#include <string.h>
#include <string>

namespace WebMaterials {
enum Kind : unsigned { None, LocalProbe, WorldProbe, Water };
inline unsigned key(Kind kind,unsigned unit){return (unsigned(kind)<<4)|unit;}
inline Kind kindOf(unsigned id){return static_cast<Kind>(id>>4);}
inline uint64_t signature(void const*bytes,size_t length){
 auto const*p=static_cast<unsigned char const*>(bytes);
 uint64_t h=14695981039346656037ULL;
 for(size_t i=0;i<length;++i)h=(h^p[i])*1099511628211ULL;
 return h;
}

// Stock shader names alone can select a player override. Check the same
// vertex source and PEXE bytes received by the translator. The bump variants
// already compute the reflection in world space. Other ENVM pairs use the
// local eye and normal. The cbmp variant declaring ENVM as a 2D stage is
// intentionally absent. It must keep the renderer's dimension-mismatch path.
inline unsigned identify(char const*vn,void const*v,size_t nv,char const*pn,void const*p,size_t np,unsigned cubes){
 if(!vn||!pn||!v||!p||!nv||!np||!cubes||(cubes&(cubes-1)))return 0;
 if(!strcmp(vn,"vertex_program/water_pass2_ps20.vsh")){
  return cubes==8&&nv==2501&&np==968&&!strcmp(pn,"pixel_program/water_pass2_ps20.psh")&&
   signature(v,nv)==0x3c2ace228ef311f0ULL&&signature(p,np)==0x260866fcbd910b00ULL?key(Water,3):0;
 }
 if(strncmp(vn,"vertex_program/",15)||strncmp(pn,"pixel_program/",14))return 0;
 struct Pair {uint64_t vertex,pixel;unsigned slot;Kind kind;};
 static Pair const supported[]={
  {0xbb4dd94e2131de8dULL,0x2c981b10681913b3ULL,2,LocalProbe},
  {0xbb4dd94e2131de8dULL,0x0dbc7b066e878ffaULL,2,LocalProbe},
  {0xbb4dd94e2131de8dULL,0x89b4690d206e3b09ULL,1,LocalProbe},
  {0xbb4dd94e2131de8dULL,0x0e4b8185f592c776ULL,3,LocalProbe},
  {0xbb4dd94e2131de8dULL,0x227c91baede012edULL,2,LocalProbe},
  {0x68a6a197491437a8ULL,0xe256480769a28a80ULL,3,LocalProbe},
  {0x68a6a197491437a8ULL,0x6a9cace4febb36b0ULL,2,LocalProbe},
  {0x68a6a197491437a8ULL,0x41ad0f159b01e875ULL,1,LocalProbe},
  {0x68a6a197491437a8ULL,0x2440861f67179d81ULL,1,LocalProbe},
  {0x68a6a197491437a8ULL,0x6c46735ee4e58913ULL,2,LocalProbe},
  {0x629aad4efe11a376ULL,0x77b066f4488b67bbULL,4,WorldProbe},
  {0x629aad4efe11a376ULL,0x135b38b120b17671ULL,3,WorldProbe},
  {0x794642ca7185382dULL,0x5ba33e8258671c86ULL,2,LocalProbe},
  {0x794642ca7185382dULL,0xf54ba986c188f5a4ULL,2,LocalProbe},
  {0x0f9072c52313e04dULL,0x4f841e0fca4a6d36ULL,3,LocalProbe},
  {0x0f9072c52313e04dULL,0x156e4bd50031a718ULL,3,LocalProbe},
  {0x18b59d7a6d362692ULL,0x521add84b6517167ULL,1,LocalProbe},
  {0xcc1df435a0cbd71cULL,0x990a68e5717c22d1ULL,1,LocalProbe},
  {0x5ac3f5968dae55c8ULL,0x20c61cb51c9557c5ULL,1,LocalProbe},
  {0x3ca601187cc0f102ULL,0x0f2f17702273705dULL,1,LocalProbe},
  {0xd7022210076f7ec0ULL,0x5ed44d786ae3be22ULL,1,LocalProbe},
  {0xd7022210076f7ec0ULL,0x19ef9a9fc22954a6ULL,1,LocalProbe},
  {0x2de3d5a1c354c983ULL,0x2e1bfcd46b6b1104ULL,1,LocalProbe},
  {0x2de3d5a1c354c983ULL,0x1a287c1ec3ae05a2ULL,1,LocalProbe},
  {0xfe255872983cb860ULL,0x0393c8d478f69cf1ULL,1,LocalProbe}
 };
 uint64_t const vertex=signature(v,nv),pixel=signature(p,np);
 for(auto const&pair:supported)if(vertex==pair.vertex&&pixel==pair.pixel&&cubes==(1u<<pair.slot))
  return key(pair.kind,pair.slot);
 return 0;
}

// effect/water.eft is also used by the glowing lava pool on Lok.
inline bool stockWater(char const*name){
 if(!name||strncmp(name,"shader/",7))return false;
 static char const*const names[]={
  "water_anim_bump_shader.sht","water_test.sht","watr_dath_tar.sht","watr_muddyswamp_spec.sht",
  "wter_acid_yellow.sht","wter_agrlt_swamp.sht","wter_aqua.sht","wter_black_spec.sht",
  "wter_brightblue.sht","wter_corl.sht","wter_dant_lake.sht","wter_dath_mistyfalls.sht",
  "wter_dirtygreen.sht","wter_dsrt_bright.sht","wter_green_spec.sht","wter_lok_sulp_yellow.sht",
  "wter_nboo.sht","wter_nboo_beach.sht","wter_rori_swampbrown_spec.sht","wter_shallow.sht",
  "wter_spec.sht","wter_spec_dark.sht","wter_swampbrown.sht","wter_swampbrown_spec.sht","wter_yavin_aqua.sht"
 };
 for(auto const*s:names)if(!strcmp(name+7,s))return true;
 return false;
}

inline bool validProbe(float const*p){
 if(!p||p[3]!=1.f||p[7]!=1.f)return false;
 for(int i=0;i<3;++i)if(!(-FLT_MAX<=p[i]&&p[i]<p[8+i]&&p[8+i]<p[4+i]&&p[4+i]<=FLT_MAX))return false;
 return true;
}

// Only the active cell's original ENVM lookup changes. The intersection
// is the first exit along the reflected ray from a point inside the room.
inline char const*probeShader(){
 return R"GLSL(
uniform highp vec4 swgMaterial[3];
vec3 swgBoxDirection(vec3 original){
 vec3 low=swgMaterial[0].xyz,high=swgMaterial[1].xyz;
 if(any(lessThan(swgSurface,low))||any(greaterThan(swgSurface,high)))return original;
 vec3 d=swgWorldDirection(original);
 if(dot(d,d)<1e-12)return original;
 d=normalize(d);
 bvec3 parallel=lessThan(abs(d),vec3(1e-6));
 vec3 wall=mix(low,high,greaterThanEqual(d,vec3(0.)));
 vec3 dist=mix((wall-swgSurface)/mix(d,vec3(1.),parallel),vec3(1e20),parallel);
 float t=min(min(dist.x,dist.y),dist.z);
 vec3 corrected=swgSurface+d*t-swgMaterial[2].xyz;
 return t>0.&&dot(corrected,corrected)>1e-12?normalize(corrected):original;
}
vec4 swgEnvironment(highp samplerCube env,vec3 original){
 return texture(env,swgBoxDirection(original));
}
)GLSL";
}

// Keep both authored detail normals. Recover their combined normal from
// the incident and reflected rays, then add the four Gerstner slopes. Only
// the environment contribution changes. No scene depth or color copy.
inline char const*waterShader(){
 return R"GLSL(
uniform highp vec4 swgMaterial[8];
in vec3 swgToEye;
flat in vec3 swgLightColor;
vec3 swgUnit(vec3 v,vec3 fallback){
 float n=dot(v,v);
 return n>1e-10?v*inversesqrt(n):fallback;
}
vec4 swgEnvironment(highp samplerCube env,vec3 original){
 vec3 up=vec3(0.,1.,0.);
 vec3 view=swgUnit(swgToEye,up);
 vec3 normal=swgUnit(swgUnit(original,up)+view,up);
 vec2 pos=swgSurface.xz;
 float footprint=max(length(dFdx(pos)),length(dFdy(pos)));
 vec2 slope=vec2(0.);
 for(int i=0;i<4;i++){
  vec4 wave=swgMaterial[4+i];
  float k=6.28318530718/max(wave.w,.5);
  float phase=k*(dot(pos,wave.xy)-sqrt(9.81/k)*swgMaterial[3].x);
  float weight=1.-smoothstep(.25,1.,footprint*k);
  slope+=wave.xy*(wave.z*.25*cos(phase)*weight);
 }
 slope*=1.+.45*swgMaterial[3].z;
 normal=swgUnit(normal-vec3(slope.x,0.,slope.y),up);
 vec4 reflected=texture(env,reflect(-view,normal));
 float facing=clamp(dot(normal,view),0.,1.);
 float fresnel=.02+.98*pow(1.-facing,5.);
 vec3 tint=mix(swgMaterial[1].rgb,swgMaterial[0].rgb,facing);
 float strength=clamp(swgMaterial[1].w,0.,1.);
 vec3 key=swgUnit(swgMaterial[2].xyz,up);
 float gloss=max(dot(normal,swgUnit(key+view,up)),0.);
 vec3 glint=swgLightColor*max(key.y,0.)*pow(gloss,128.);
 vec3 color=mix(tint,reflected.rgb,strength*(.75+.25*fresnel))+.45*glint;
 return vec4(color,reflected.a);
}
)GLSL";
}

// Specialize only a recognized translator layout. Do not publish a
// half-edited stage on failure or write into the shared vertex source cache.
inline bool apply(SwgGLSL&vs,SwgGLSL&ps,unsigned id){
 Kind const kind=kindOf(id);
 unsigned const unit=id&15;
 if(kind<LocalProbe||kind>Water||!vs.bytes||!ps.bytes||ps.samplers[unit]!=3)return false;
 if(kind==Water&&(unit!=3||ps.samplers[0]!=2||ps.samplers[1]!=2||ps.samplers[2]!=2))return false;
 std::string v(vs.bytes,vs.used),p(ps.bytes,ps.used);
 char sample[32];snprintf(sample,sizeof sample,"texture(s%u,",unit);
 size_t const vert=v.find("void main(){"),frag=p.find("void main(){"),lookup=p.find(sample);
 if(vert==std::string::npos||frag==std::string::npos||lookup==std::string::npos||lookup<frag||
    p.find(sample,lookup+1)!=std::string::npos||p.find("swgMaterial")!=std::string::npos)return false;
 std::string vo="out vec3 swgSurface;\n",pi="in vec3 swgSurface;\n";
 std::string setup="vec4 swgP=position;\n";
 if(kind==Water){
  vo+="out vec3 swgToEye;\nflat out vec3 swgLightColor;\n";
  setup+="swgP=vec4(clamp(position.xyz+vc[54].xyz,vc[55].xyz,vc[56].xyz),1.);\n";
  pi+=waterShader();
 }else{
  if(kind==LocalProbe){
   vo+="flat out vec3 swgX,swgY,swgZ;\n";
   pi+="flat in vec3 swgX,swgY,swgZ;\nvec3 swgWorldDirection(vec3 d){return mat3(swgX,swgY,swgZ)*d;}\n";
   setup+="swgX=unit(axis(vec3(1.,0.,0.)));swgY=unit(axis(vec3(0.,1.,0.)));swgZ=unit(axis(vec3(0.,0.,1.)));\n";
  }else pi+="vec3 swgWorldDirection(vec3 d){return d;}\n";
  pi+=probeShader();
 }
 setup+="swgSurface=vec3(dot(vc[4],swgP),dot(vc[5],swgP),dot(vc[6],swgP));\n";
 if(kind==Water)setup+="swgToEye=vc[8].xyz-swgSurface;swgLightColor=vc[18].rgb;\n";
 v.insert(vert+strlen("void main(){"),setup);
 v.insert(vert,vo);
 p.replace(lookup,strlen("texture"),"swgEnvironment");
 p.insert(frag,pi);
 if(v.size()>=vs.cap||p.size()>=ps.cap)return false;
 memcpy(vs.bytes,v.c_str(),v.size()+1);vs.used=v.size();
 memcpy(ps.bytes,p.c_str(),p.size()+1);ps.used=p.size();
 return true;
}
}
