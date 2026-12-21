#include "../../src/engine/client/library/clientGraphics/src/shared/NativeSceneHandles.h"
#include "visibility/PortalVisibility.h"
#include <cassert>

int main()
{
	static_assert(sizeof(void *) == 4, "Test Release Win32");
	auto *model = DPVS::SphereModel::create({1,2,3}, 2);
	auto *room = DPVS::Cell::create();
	auto *parent = DPVS::Object::create(model);
	auto *child = DPVS::Object::create(model);
	auto *region = DPVS::RegionOfInfluence::create(model);
	model->release();
	parent->setCell(room);
	child->setCell(room);
	region->setCell(room);
	child->setVisibilityParent(parent);
	parent->set(DPVS::Object::ENABLED, false);
	assert(!child->enabled());
	parent->set(DPVS::Object::ENABLED, true);
	assert(child->enabled());
	DPVS::Matrix4x4 pose;
	pose.m[0][0] = 3;
	pose.m[1][3] = 10;
	child->setObjectToCellMatrix(pose);
	DPVS::Vector3 center;
	float radius;
	child->getSphere(center, radius);
	assert(center.v[0] == 3 && center.v[1] == 12 && radius == 6);
	auto token = child->life;
	child->release();
	assert(!*token && room->members.size() == 2);
	region->setCell(nullptr);
	assert(room->members.size() == 1);
	auto location = room->life;
	room->release();
	assert(!*location && !parent->getCell());
	parent->release();
	region->release();

	using namespace Visibility;
	std::vector<Cell> graph(3);
	graph[0].exits.push_back({1,{{-1,-1,-.4f,1},3},true});
	graph[1].exits.push_back({2,{{.4f,-1,1,1},4},true});
	PortalWalk walk;
	auto pad = [](Rect r) { return r; };
	size_t cell = 0;
	assert(walk.next(graph, 1, pad, cell) == PortalWalk::Result::NeedExits && cell == 0);
	assert(walk.next(graph, 1, pad, cell) == PortalWalk::Result::NeedExits && cell == 1);
	assert(walk.next(graph, 1, pad, cell) == PortalWalk::Result::Done && walk.paths[2].empty());
}
