// arrivals.cpp: 1. an object without an occluder that enters the world must not make the library ask again in which houses everybody stands
// (the engine sets the write model "none" on every arrival). 2. Houses that come, go or move between pictures: the answer must be that of
// a world built afresh in the same state.
#include "SwgVisibility.h"
#include <cstdio>
#include <set>
#include <vector>
using namespace DPVS;
long asked = 0;
struct Eye : Commander { std::set<size_t> seen; void command(Command c) override { if (c == INSTANCE_VISIBLE) seen.insert(size_t(getInstance()->getObject()->getUserPointer())); } };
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
static unsigned rng = 5; static float rnd(float a, float b) { rng = rng*1664525u+1013904223u; return a+(b-a)*float(rng >> 8)/16777216.f; }
struct Place { float x, z; bool hull; };
struct Village
{
	Cell *world; std::vector<Object *> houses; Camera *camera; MeshModel *shape; char name;
	Village(std::vector<Place> const &h, std::vector<Place> const &p)
	{
		world = Cell::create(); world->setUserPointer(&name); world->setCellToWorldMatrix(at(0,0,0)); shape = box(8,7,12);
		for (size_t i = 0; i < h.size(); ++i) { houses.push_back(put(world,h[i].x,0,h[i].z,16,9,(char *)(100000+i))); if (h[i].hull) houses[i]->setWriteModel(shape); }
		for (size_t i = 0; i < p.size(); ++i) put(world,p[i].x,0,p[i].z,.4f,1.8f,(char *)(1+i));
		camera = Camera::create(); camera->setParameters(1920,1080,Camera::OCCLUSION_CULLING | Camera::VIEWFRUSTUM_CULLING,1,1);
		Frustum fr; fr.type = Frustum::PERSPECTIVE; fr.left = -.2f; fr.right = .2f; fr.top = .1125f; fr.bottom = -.1125f; fr.zNear = .25f; fr.zFar = 2048; camera->setFrustum(fr); camera->setCell(world);
	}
	std::set<size_t> look(float x, float z) { Eye e; camera->setCameraToCellMatrix(at(x,1.7f,z)); camera->resolveVisibility(&e,8,0); return e.seen; }
};
int main()
{
	std::vector<Place> houses, people; int bad = 0;
	for (int i = 0; i < 150; ++i) { Place p = {rnd(-150,150),rnd(20,320),true}; houses.push_back(p); }
	for (int i = 0; i < 4000; ++i) { Place p = {rnd(-150,150),rnd(5,340),false}; people.push_back(p); }
	Village v(houses,people);
	v.look(0,-20);
	long count[2] = {0,0};                                   // the same twenty steps, without and with arrivals
	for (int with = 0; with < 2; ++with)
	{
		for (int i = 0; i < 20; ++i) v.look(0,-20+.1f*i);        // everybody on this way has been asked once
		asked = 0;
		for (int i = 0; i < 20; ++i) { Object *o = with ? put(v.world,rnd(-20,20),0,rnd(5,60),.4f,1.8f,(char *)(90000+i)) : 0; if (o) o->setWriteModel(0); v.look(0,-20+.1f*i); if (o) o->release(); }
		count[with] = asked;
	}
	printf("hulls asked in 20 pictures: %ld, with an arrival in each %ld\n",count[0],count[1]);
	if (count[1] > count[0]+20*3*150) { ++bad; puts("every arrival asks for everybody   WRONG"); }
	int wrong = 0, hidden = 0;
	for (int round = 0; round < 60; ++round)
	{
		for (int k = 0; k < 1+round%4; ++k)
		{
			size_t const i = size_t(rnd(0,149.9f)); int const what = int(rnd(0,3));
			if (what == 0) { houses[i].hull = !houses[i].hull; v.houses[i]->setWriteModel(houses[i].hull ? v.shape : 0); }
			else if (what == 1) { houses[i].x += rnd(-9,9); houses[i].z += rnd(-9,9); v.houses[i]->setObjectToCellMatrix(at(houses[i].x,0,houses[i].z)); }
			else { v.houses[i]->release(); v.houses[i] = put(v.world,houses[i].x,0,houses[i].z,16,9,(char *)(100000+i)); if (houses[i].hull) v.houses[i]->setWriteModel(v.shape); }
		}
		Village fresh(houses,people); float const x = rnd(-60,60), z = rnd(-20,120);
		std::set<size_t> const a = v.look(x,z), b = fresh.look(x,z);
		if (a != b) ++wrong; hidden += int(b.size() < 4150);
	}
	printf("60 rounds of houses that come, go or move: %d differ from a fresh world\n",wrong); bad += wrong;
	puts(bad ? "FAILED" : "PASSED"); return bad != 0;
}
