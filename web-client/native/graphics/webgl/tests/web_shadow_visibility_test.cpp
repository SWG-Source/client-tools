// Exercise the mesh eligibility predicate against the Web Client's real
// visibility hierarchy, without depending on a particular camera or game file.
#include "SwgVisibility.h"
#include <cassert>
#include <cstdio>

struct MeshAppearance {
 DPVS::Object *m_dpvsObject;
 bool loaded=true,m_obeyOpaqueAlpha=false,m_obeyAlphaAlpha=false;
 bool isLoaded() const {return loaded;}
 bool canCastWebShadow() const;
#include "fade.inc"
};
#include "eligible.inc"

int main(){
 auto *root=DPVS::Object::create(nullptr);
 auto *part=DPVS::Object::create(nullptr);
 auto *leaf=DPVS::Object::create(nullptr);
 part->setVisibilityParent(root);
 leaf->setVisibilityParent(part);
 MeshAppearance mesh{leaf};
 assert(mesh.canCastWebShadow()); // enabled even before a camera sees it
 for(auto *node:{root,part,leaf}){
  node->set(DPVS::Object::ENABLED,false);
  assert(!mesh.canCastWebShadow());
  node->set(DPVS::Object::ENABLED,true);
  assert(mesh.canCastWebShadow());
 }
 mesh.m_obeyOpaqueAlpha=true;
 assert(!mesh.canCastWebShadow());
 mesh.m_obeyOpaqueAlpha=false;mesh.m_obeyAlphaAlpha=true;
 assert(!mesh.canCastWebShadow());
 mesh.m_obeyAlphaAlpha=false;mesh.loaded=false;
 assert(!mesh.canCastWebShadow());
 mesh.loaded=true;mesh.m_dpvsObject=nullptr;
 assert(!mesh.canCastWebShadow());
 leaf->release();part->release();root->release();
 std::puts("Shadow visibility and fade tests passed");
}
