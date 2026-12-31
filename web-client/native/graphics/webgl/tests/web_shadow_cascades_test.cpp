// Synthetic perspective camera. The projection, matrix products, split placement
// and light-space tests are taken from the production sources by the test script.
#include <cassert>
#include <cfloat>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <vector>
using real = float;
using std::abs;
template<class T> struct stdvector { using fwd = std::vector<T>; };
float sqr(float x) { return x*x; }
#define CONST_REAL(x) static_cast<real>(x)
#include "sharedMath/Vector.h"
Vector const Vector::zero, Vector::unitY(0, 1, 0);
real const Vector::NORMALIZE_THRESHOLD = 1.e-5f;
#include "normalize.inc"

struct GlMatrix4x4 { float matrix[4][4]; };
class VectorRgba;
#include "manager.h"
class Transform {
public:
 Vector eye;
 Vector rotateTranslate_l2p(Vector const &p) const { return eye + Vector(p.z, p.y, -p.x); }
};
class Camera {
public:
 enum { FV_NearUpperLeft, FV_NearUpperRight, FV_NearLowerRight, FV_NearLowerLeft,
        FV_FarUpperLeft, FV_FarUpperRight, FV_FarLowerRight, FV_FarLowerLeft };
 Transform world;
 float farPlane = 8192.f;
 float getNearPlane() const { return .25f; }
 float getFarPlane() const { return farPlane; }
 Transform const &getTransform_o2w() const { return world; }
 Vector getFrustumVertex(int i) const {
  float z = i<4 ? getNearPlane() : getFarPlane();
  return Vector(i%4==0 || i%4==3 ? -z : z, (i&2) ? -.5f*z : .5f*z, z);
 }
};
#include "cascades.inc"
#include "mask.inc"

int main() {
 Camera camera;
 camera.world.eye = Vector(7000, 320, -6500);
 Maps::Config cfg;
 cfg.atlasSize = 2048;
 cfg.maxShadowDistance = 120.f;
 Maps::CascadeData maps[4], moved[4];
 assert(!Maps::computeCascades(camera, Vector::zero, cfg, maps));
 camera.farPlane = 76.f;
 assert(Maps::computeCascades(camera, Vector::unitY, cfg, maps));
 assert(std::fabs(maps[3].splitFar-76.f)<.001f);
 camera.farPlane = 8192.f;
 for (Vector sun : {Vector(.3f,.6f,.4f), Vector::unitY, Vector(-.9f,.02f,.1f)}) {
  assert(Maps::computeCascades(camera, sun, cfg, maps));
  float previous = camera.getNearPlane();
  for (int i=0; i<4; ++i) {
   auto const &m = maps[i];
   assert(m.splitNear==previous && m.splitFar>previous);
   previous = m.splitFar;
   for (float z : {m.splitNear,m.splitFar})
    for (float x : {-z,z}) for (float y : {-.5f*z,.5f*z}) {
     Vector w = camera.world.rotateTranslate_l2p(Vector(x,y,z));
     Vector q = Maps::transformPoint4x4(m.lightViewProj,w);
     assert(std::fabs(q.x)<=1 && std::fabs(q.y)<=1 && q.z>=0 && q.z<=1);
     assert(cascadeMask(maps,w,0) & (1u<<i));
    }
   Vector center = camera.world.rotateTranslate_l2p(Vector(0,0,(m.splitNear+m.splitFar)*.5f));
   assert(!(cascadeMask(maps,center+sun*2000.f,1) & (1u<<i)));
   assert(!(cascadeMask(maps,center-sun*2000.f,1) & (1u<<i)));
  }
  assert(std::fabs(previous-120)<.001f);
 }
 // With the sun overhead, moving along Z by less than half a texel keeps
 // the light grid still. A whole texel moves it by exactly 2 / tileWidth.
 camera.world.eye = Vector::zero;
 assert(Maps::computeCascades(camera, Vector::unitY, cfg, maps));
 // A sphere half a metre beyond a side or depth plane still intersects
 // when its radius reaches the tile. Points on that side alone miss it.
 auto const &near = maps[0];
 float const extent = 1.f / near.lightProj.matrix[0][0];
 for (Vector edge : {Vector(0,0,extent+.5f), Vector(0,near.lightView.matrix[3][2],0)}) {
  assert((cascadeMask(maps,edge,0.f)&1u)==0);
  assert((cascadeMask(maps,edge,1.f)&1u)!=0);
 }
 for (float step : {.25f,1.f}) {
  camera.world.eye.z = step*maps[0].texelWorldSize;
  assert(Maps::computeCascades(camera, Vector::unitY, cfg, moved));
  Vector d = Maps::transformPoint4x4(moved[0].lightViewProj,Vector::zero) -
             Maps::transformPoint4x4(maps[0].lightViewProj,Vector::zero);
  assert(std::fabs(d.magnitude()-(step<1.f ? 0.f : 2.f/1024.f)) < 1.e-6f);
 }
 assert(!cascadeMask(maps,Vector(0,0,5000),0.f));
 std::puts("Cascade splits, coverage, light-space culling and texel snapping passed");
}
