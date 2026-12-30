// porch.cpp: a building's closed occluder hull covers its porch as well. The doorway at the back of the porch and a person in the porch must
// be found from outside, at every distance; what stands behind the building, and the doorway behind ANOTHER building, must stay hidden.
#include "SwgVisibility.h"
#include <cstdio>
#include <set>
#include <vector>
using namespace DPVS;
struct Eye : Commander
{
	std::set<void *> seen;
	void command(Command c) override
	{
		if (c == INSTANCE_VISIBLE) seen.insert(getInstance()->getObject()->getUserPointer());
		if (c == CELL_IMMEDIATE_REPORT) seen.insert(getCell()->getUserPointer());
	}
};
static Matrix4x4 at(float x, float y, float z) { Matrix4x4 m = {}; for (int i = 0; i < 4; ++i) m.m[i][i] = 1; m.m[0][3] = x; m.m[1][3] = y; m.m[2][3] = z; return m; }
static MeshModel *box(float x, float y, float z)   // closed, -x..x, 0..y, 0..z, seen from outside
{
	std::vector<Vector3> v; for (int k = 0; k < 8; ++k) { Vector3 p; p.v[0] = k&1 ? x : -x; p.v[1] = k&2 ? y : 0; p.v[2] = k&4 ? z : 0; v.push_back(p); }
	int const q[6][4] = {{0,2,3,1},{5,7,6,4},{4,6,2,0},{1,3,7,5},{2,6,7,3},{4,0,1,5}};
	std::vector<Vector3i> t; for (int f = 0; f < 6; ++f) for (int k = 0; k < 2; ++k) { Vector3i i; i.v[0] = q[f][0]; i.v[1] = q[f][k+1]; i.v[2] = q[f][k+2]; t.push_back(i); }
	return MeshModel::create(&v[0],&t[0],8,12,true);
}
static Object *put(Cell *c, float x, float y, float z, float half, float high, char *name)
{
	Vector3 lo, hi; lo.v[0] = lo.v[2] = -half; lo.v[1] = 0; hi.v[0] = hi.v[2] = half; hi.v[1] = high;
	Object *o = Object::create(OBBModel::create(lo,hi)); o->setCell(c); o->setObjectToCellMatrix(at(x,y,z)); o->setUserPointer(name); return o;
}
int main()
{
	char outside, room, person, behind; int bad = 0;
	Cell *world = Cell::create(), *in = Cell::create();
	world->setUserPointer(&outside); in->setUserPointer(&room); world->setCellToWorldMatrix(at(0,0,0)); in->setCellToWorldMatrix(at(0,0,0));
	Object *shell = put(world,0,0,0,30,12,&outside); shell->setWriteModel(box(20,10,20));                 // hull front at z = 0
	put(world,1,0,2,.4f,1.8f,&person); put(world,0,0,60,1,2,&behind);
	Vector3 v[4]; float const c[4][2] = {{-2,0},{-2,4},{2,4},{2,0}}; for (int i = 0; i < 4; ++i) { v[i].v[0] = c[i][0]; v[i].v[1] = c[i][1]; v[i].v[2] = 4; }
	Vector3i t[2]; int const f[2][3] = {{0,1,2},{0,2,3}}; for (int k = 0; k < 2; ++k) for (int i = 0; i < 3; ++i) t[k].v[i] = f[k][i];
	PhysicalPortal *door = PhysicalPortal::create(MeshModel::create(v,t,4,2,true),in); door->setCell(world); door->setObjectToCellMatrix(at(0,0,0));
	Object *other = put(world,0,0,-14,12,12,&outside);
	Camera *camera = Camera::create(); camera->setParameters(1920,1080,Camera::OCCLUSION_CULLING | Camera::VIEWFRUSTUM_CULLING,1,1);
	Frustum fr; fr.type = Frustum::PERSPECTIVE; fr.left = -.2f; fr.right = .2f; fr.top = .1125f; fr.bottom = -.1125f; fr.zNear = .25f; fr.zFar = 2048; camera->setFrustum(fr); camera->setCell(world);
	for (int wall = 0; wall < 2; ++wall)
	{
		if (wall) other->setWriteModel(box(12,12,4));                                                       // another house in front
		float const far[] = {1,3,6,9,20,40,80};
		for (float d : far)
		{
			if (wall && (d < 16 || d > 50)) continue;   // farther off, the feet of the house show under its edge
			for (int again = 0; again < 2; ++again)                                                            // the second answer comes from what was kept
			{
				camera->setCameraToCellMatrix(at(0,1.7f,-d)); Eye e; camera->resolveVisibility(&e,8,0);
				bool const r = e.seen.count(&room), p = e.seen.count(&person), b = e.seen.count(&behind), ok = r == !wall && p == !wall && !b;
				if (!ok) { ++bad; printf("%s, eye %.0f m before the hull: room %s, person %s, behind the house %s   WRONG\n",wall ? "house in front" : "open view",d,r ? "drawn" : "MISSING",p ? "drawn" : "MISSING",b ? "drawn" : "hidden"); }
			}
		}
	}
	puts(bad ? "FAILED" : "porch: doorway and person drawn at 7 distances, hidden behind another house: PASSED");
	return bad != 0;
}
