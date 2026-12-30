// The dark side of bodies that take no shadow from their own volume (BodyMark.inc). After all volumes the kept parts are
// drawn once more, all in one go, and only multiply the picture: full darkness where the surface is turned clearly away from
// the sun, none where it faces it. Only where the body's number stands and no other shadow falls; that point is then
// cleared, so nothing is darkened twice, neither by the darkening of the frame nor by a second layer of cloth.
// The vertices are those of the ordinary draw, still on the card. Included in Buffers.inc.
namespace BodyShade {
struct Body {unsigned number;float rows[7][4],side[3];}; // c0..c6 of the draw; direction to the sun
struct Part {int body;GlCullMode cull;Buffer*b;GLuint vao;GLenum mode;GLsizei n;size_t at;};
static std::vector<Body> bodies;static std::vector<Part> parts;
static GLuint program=0;static bool failed=false;static GLint atRows,atSide,atRaster,atDark;
// The passage in N*L: From is still lit, To is fully dark. Under a low sun arms and head throw long shadows on the body
// itself in the original; there the passage begins earlier, so that a body stays as bright as it was (test/passage.py).
constexpr float From=.60f,FromLow=1.f,To=-.10f; // FromLow: sun 10 degrees up; From: 30 degrees and more
static bool link(){
 static char const*const text[2]={R"(#version 300 es
precision highp float;
layout(location=0) in vec4 position;
layout(location=1) in vec3 normal;
uniform vec4 vc[7];
uniform vec3 uRaster;
out vec3 N;
void main(){
 vec4 clip=vec4(dot(vc[0],position),dot(vc[1],position),dot(vc[2],position),dot(vc[3],position));
 N=vec3(dot(vc[4].xyz,normal),dot(vc[5].xyz,normal),dot(vc[6].xyz,normal));
 clip.xy+=uRaster.xy*clip.w;
 clip.y*=uRaster.z;
 clip.z=2.*clip.z-clip.w;
 clip.z-=2e-6*clip.w; // sixteen steps of the depth buffer (1 mm at 10 m): another program may round differently
 gl_Position=clip;
}
)",R"(#version 300 es
precision highp float;
uniform vec3 uSide;uniform float uDark;
in vec3 N;
layout(location=0) out vec4 color;
void main(){
 float l=dot(N,uSide)*inversesqrt(max(dot(N,N),1e-12));
 float from=mix(FROM,LOW,clamp((.5-uSide.y)/.33,0.,1.)),p=smoothstep(0.,1.,(from-l)/(from-(TO)));
 color=vec4(1.-uDark*p*p);
}
)"};
 program=glCreateProgram();
 for(int i=0;i<2;i++){
  char limits[96];snprintf(limits,sizeof limits,"#define FROM %.3f\n#define LOW %.3f\n#define TO %.3f\n",From,FromLow,To);
  std::string code=text[i];if(i)code.insert(code.find('\n')+1,limits);
  GLuint const s=glCreateShader(i?GL_FRAGMENT_SHADER:GL_VERTEX_SHADER);char const*p=code.c_str();
  glShaderSource(s,1,&p,nullptr);glCompileShader(s);glAttachShader(program,s);glDeleteShader(s);
 }
 glLinkProgram(program);GLint ok=0;glGetProgramiv(program,GL_LINK_STATUS,&ok);
 if(!ok){char why[300]={};glGetProgramInfoLog(program,sizeof why,nullptr,why);fprintf(stderr,"SWG WebGL: no dark side of bodies: %s\n",why);failed=true;return false;}
 atRows=glGetUniformLocation(program,"vc[0]");atSide=glGetUniformLocation(program,"uSide");
 atRaster=glGetUniformLocation(program,"uRaster");atDark=glGetUniformLocation(program,"uDark");
 return true;
}
static void clear(){for(auto&p:parts)if(p.b)p.b->release();parts.clear();bodies.clear();}
static void forget(){clear();program=0;failed=false;} // the context is gone
static int bodyOf(float const rows[7][4]){
 Body b;b.number=BodyMark::body;memcpy(b.rows,rows,sizeof b.rows);memcpy(b.side,BodyMark::side,sizeof b.side);
 for(size_t i=bodies.size();i-->0;)if(!memcmp(&bodies[i],&b,sizeof b))return int(i);
 bodies.push_back(b);return int(bodies.size())-1;
}
// raster: half a pixel in x and y, and which way up the target is, as for every program (uRaster).
static void draw(float dark,float const raster[3]){
 if(parts.empty()||dark<=0.f||failed||(!program&&!link()))return;
 std::sort(parts.begin(),parts.end(),[](Part const&a,Part const&b){return a.body!=b.body?a.body<b.body:a.cull<b.cull;});
 glUseProgram(program);glUniform3fv(atRaster,1,raster);glUniform1f(atDark,dark);
 glEnable(GL_DEPTH_TEST);glDepthFunc(GL_LEQUAL);glDepthMask(GL_FALSE);
 glEnable(GL_BLEND);glBlendEquation(GL_FUNC_ADD);glBlendFunc(GL_ZERO,GL_SRC_COLOR);glColorMask(1,1,1,0);glDisable(GL_DITHER);
 glEnable(GL_STENCIL_TEST);glStencilMask(~0u);BodyMark::written=-1;glStencilOpSeparate(GL_FRONT_AND_BACK,GL_KEEP,GL_KEEP,GL_ZERO);
 int body=-1;GlCullMode const before=g.cull;unsigned number=0;
 for(auto const&p:parts){
  if(p.body!=body){
   Body const&b=bodies[body=p.body];
   if(b.number!=number)glStencilFuncSeparate(GL_FRONT_AND_BACK,GL_EQUAL,GLint((number=b.number)<<BodyMark::Shift),0xFF);
   glUniform4fv(atRows,7,b.rows[0]);glUniform3fv(atSide,1,b.side);
  }
  if(p.cull!=g.cull)setCull(p.cull);
  glBindVertexArray(p.vao);glDrawElements(p.mode,p.n,GL_UNSIGNED_SHORT,reinterpret_cast<void const*>(p.at));
 }
 if(g.cull!=before)setCull(before);
}
}
