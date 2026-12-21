#include "../../src/engine/client/library/clientGraphics/src/shared/NativeSceneHandles.h"
#include "visibility/PortalVisibility.h"
#include <cassert>

#include <iostream>
#include <stdexcept>

// Test the on-demand walk from every camera cell. The reference search
// follows open edges without reusing the production traversal implementation.
static void checkLayouts()
{
	using namespace Visibility;
	unsigned n, edges, layouts = 0, starts = 0;
	while (std::cin >> n >> edges)
	{
		if (!n || n > 1024 || edges > 65536) throw std::runtime_error("Invalid graph size");
		std::vector<Cell> original(n);
		while (edges--)
		{
			unsigned a, b;
			if (!(std::cin >> a >> b) || a >= n || b >= n) throw std::runtime_error("Invalid edge");
			original[a].exits.push_back({b,{{-1,-1,1,1},2},true});
		}
		for (unsigned start = 0; start < n; ++start)
		{
			std::vector<int> distance(n, -1);
			distance[start] = 0;
			for (int step = 0; step < 8; ++step)
				for (unsigned a = 0; a < n; ++a)
					if (distance[a] == step)
						for (auto const &edge : original[a].exits)
							if (distance[edge.target] < 0) distance[edge.target] = step + 1;

			PortalWalk walk;
			std::vector<Cell> graph(1);
			std::vector<size_t> ids(1, start);
			std::vector<int> lookup(n, -1);
			lookup[start] = 0;
			auto pad = [](Rect r) { return r; };
			size_t room = 0;
			PortalWalk::Result result;
			while ((result = walk.next(graph,1,pad,room)) == PortalWalk::Result::NeedExits)
			{
				if (room >= ids.size() || walk.expanded > n) throw std::runtime_error("Invalid expansion");
				for (auto edge : original[ids[room]].exits)
				{
					auto &index = lookup[edge.target];
					if (index < 0)
					{
						index = static_cast<int>(ids.size());
						ids.push_back(edge.target);
						graph.emplace_back();
					}
					edge.target = index;
					graph[room].exits.push_back(edge);
				}
			}
			if (result != PortalWalk::Result::Done) throw std::runtime_error("Walk failed");
			for (unsigned i = 0; i < n; ++i)
			{
				bool const reached = lookup[i] >= 0 && !walk.paths[lookup[i]].empty();
				if (reached != (distance[i] >= 0)) throw std::runtime_error("Reachability mismatch");
			}
			++starts;
		}
		++layouts;
	}
	if (!layouts || !std::cin.eof()) throw std::runtime_error("Missing or invalid layouts");
	std::cout << layouts << " layouts and " << starts << " camera cells passed\n";
}

int main(int argc, char **)
{
	if (argc > 1) checkLayouts();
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
