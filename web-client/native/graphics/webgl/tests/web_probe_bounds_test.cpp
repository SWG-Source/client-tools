// Exercise the sorter push/pop methods, AxialBox math, manager constants
// and renderer callbacks against a synthetic scene and phase draw recorder.
#include <array>
#include <bitset>
#include <cassert>
#include <cfloat>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <vector>
using real = float;
using uint32 = unsigned;
using std::abs;
template<class T> struct stdvector { using fwd = std::vector<T>; };
float sqr(float x) { return x*x; }
uint32 clamp(uint32 lo, uint32 v, uint32 hi) { return v < lo ? lo : v > hi ? hi : v; }
#define CONST_REAL(x) static_cast<real>(x)
#define DEBUG_FATAL(b, args) assert(!(b))
#define DEBUG_REPORT_PRINT(b, args)
#define NP_PROFILER_AUTO_BLOCK_DEFINE(name)
#include "clientGraphics/ShaderCapability.h"
#include "clientGraphics/WebLighting.h"
#include "NextGen/ReflectionProbeManager.h"
Vector const Vector::zero, Vector::maxXYZ(FLT_MAX,FLT_MAX,FLT_MAX), Vector::negativeMaxXYZ(-FLT_MAX,-FLT_MAX,-FLT_MAX);
#include "box.inc"

class Transform {
public:
 Vector offset;
 Vector getPosition_p() const { return offset; }
 Vector rotateTranslate_l2p(Vector v) const { return offset + Vector(.6f*v.x+.8f*v.z, v.y, -.8f*v.x+.6f*v.z); }
};
struct Object : Transform { Transform const &getTransform_o2w() const { return *this; } };
struct BaseExtent { AxialBox box; AxialBox getBoundingBox() const { return box; } };
class Texture {
public:
 bool cube=true, target=false;
 bool isCubeMap() const { return cube; }
 bool isRenderTarget() const { return target; }
};
class PackedArgb {};
class CellProperty {
public:
 Object owner;
 BaseExtent const *extent=nullptr;
 Texture const *texture=nullptr;
 bool world=false;
 mutable int reads=0;
 bool isWorldCell() const { return world; }
 Object const &getOwner() const { return owner; }
 BaseExtent const *getCollisionExtent() const { ++reads; return extent; }
 Texture const *getEnvironmentTexture() const { return texture; }
 bool isFogEnabled() const { return false; }
 float getFogDensity() const { return 0; }
 PackedArgb getFogColor() const { return {}; }
 void callEnterRenderHookFunctions() const {}
 void callExitRenderHookFunctions() const {}
 void callPreDrawRenderHookFunctions() const {}
};

using Box = std::array<float,12>;
struct Draw {
 Texture const *env=nullptr;
 Box box{};
 void expect(Texture const &texture, Box values={}) const { assert(env==&texture && box==values); }
} onPush, onPop;
Texture const *boundEnvironment;
Draw current();
Texture fallback;
struct Light { void setShaderPrimitiveSorterLightIndex(int) {} };
using LightList = std::vector<Light *>;
int const TAG_ENVM=1;
namespace Graphics {
 int capability;
 int getShaderCapability() { return capability; }
 void setGlobalTexture(int tag, Texture const &env) { assert(tag==TAG_ENVM); boundEnvironment=&env; }
 void setFog(bool,float,PackedArgb) {}
 void setLights(LightList const &) {}
}
#include "probe.inc"

namespace ShaderPrimitiveSorter {
 struct Phase {
  enum { D_unknown, D_beforeNextPush, D_beforeCurrentPop };
  int m_drawTime;
  std::vector<int> m_shaderPrimitives, m_stackOffsets;
  void sort() {}
  void draw() { (m_drawTime==D_beforeNextPush ? onPush : onPop)=current(); }
  void clear() {}
  void pushCell();
  void popCell();
 };
 std::vector<Phase> ms_phase{{Phase::D_beforeNextPush,{},{}},{Phase::D_beforeCurrentPop,{},{}}};
 Texture const *ms_defaultEnvironmentTexture=&fallback;
 std::vector<Texture const *> ms_environmentTextures{&fallback};
 std::vector<int> ms_lightListStackOffset{0};
 LightList ms_lightList, ms_activeLightList;
 std::bitset<1> ms_lightsAffectingShadersWithoutPrecalculatedVertexLighting, ms_lightsAffectingShadersWithPrecalculatedVertexLighting;
 bool ms_popped=true;
 int ms_pixelsCompositedThisFrame, ms_compositePasses;
 void pushCell(CellProperty const *, Texture const *, bool, float, PackedArgb const &);
 void pushCell(Texture const *, bool, float, PackedArgb const &);
 void pushCell(CellProperty const &);
 void popCell();
}
#include "sorter.inc"
#if WITH_HOOKS
namespace Web { namespace Lighting {
 WebLighting::Frame frame{};
 WebLighting::Frame const *activeFrame() { return &frame; }
 bool hasBox=false;
 float box[12];
}}
#include "renderer.inc"
#endif
Draw current() {
 Draw draw{boundEnvironment};
#if WITH_HOOKS
 if (Web::Lighting::hasBox) std::memcpy(draw.box.data(), Web::Lighting::box, sizeof(draw.box));
#endif
 return draw;
}

int main() {
 using namespace ShaderPrimitiveSorter;
 Graphics::capability=0x0200;
 assert(!ReflectionProbeManager::isSupported());
 Graphics::capability=0x0300;
 assert(ReflectionProbeManager::isSupported());
 ms_fogStack.emplace_back(false,0,PackedArgb{});
 BaseExtent room{AxialBox(Vector(-5,-3,-10),Vector(10,7,5))};
 CellProperty parent;
 parent.extent=&room;
 parent.owner.offset=Vector(100,20,-200);
#if WITH_HOOKS
 auto &features=Web::Lighting::frame.features;
 features=WebLighting::Probes;
#endif
 pushCell(parent);
#if WITH_HOOKS
 Box const outer{{89,17,-214,1, 110,27,-193,1, 99.5f,22,-203.5f,1}};
 Box const inner{{-11,-3,-14,1, 10,7,7,1, -.5f,2,-3.5f,1}};
 current().expect(fallback,outer);
 Texture cube, flat{false,false}, render{true,true};
 CellProperty child;
 child.texture=&cube;
 child.extent=&room;
 pushCell(child);
 onPush.expect(fallback,outer);
 current().expect(cube,inner);
 pushCell(&cube,false,0,{}); // UI preview inside a portal.
 onPush.expect(cube,inner);
 current().expect(cube);
 popCell();
 onPop.expect(cube);
 current().expect(cube,inner);
 popCell();
 onPop.expect(cube,inner);
 current().expect(fallback,outer);

 BaseExtent empty, plane{AxialBox(Vector(0,1,0),Vector(2,1,4))};
 auto reject=[&](Texture const &env, BaseExtent const *bounds, bool world=false) {
  child.world=world;
  child.texture=&env;
  child.extent=bounds;
  pushCell(child);
  current().expect(env);
  popCell();
  onPop.expect(env);
  current().expect(fallback,outer);
 };
 reject(cube,&room,true);
 reject(flat,&room);
 reject(render,&room);
 reject(cube,nullptr);
 reject(cube,&empty);
 reject(cube,&plane);
 child.owner.offset.x=NAN;
 reject(cube,&room);
 // A moving parent needs fresh bounds when the child's ENVM is popped.
 // Turning lighting off mid-stack must also drop the previous probe.
 int const childReads=child.reads;
 features=WebLighting::Water;
 pushCell(child);
 current().expect(cube);
 assert(child.reads==childReads);
 parent.owner.offset=Vector::zero;
 features=WebLighting::Probes;
 popCell();
 current().expect(fallback,inner);
 popCell();
 onPop.expect(fallback,inner);
 current().expect(fallback);
 features=0;
 int const reads=parent.reads;
 pushCell(parent);
 current().expect(fallback);
 popCell();
 assert(parent.reads==reads);
 std::puts("Probe bounds, nested phase draws, fallback, invalid cells and disabled path passed");
#else
 popCell();
 assert(parent.reads==0);
 std::puts("Unlinked WebGL probe hooks passed");
#endif
 assert(ms_cellPropertyStack.empty() && ms_environmentTextures.size()==1);
}
