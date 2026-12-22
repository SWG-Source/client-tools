#include "../../src/engine/client/library/clientGraphics/src/shared/NativeDepth.h"
#include "visibility/PortalVisibility.h"
#include <cassert>
#include "../../src/engine/client/library/clientGraphics/src/shared/SceneChild.h"

#include <iostream>
#include <stdexcept>
#include "../../src/engine/client/library/clientGraphics/src/shared/NativeCoverage.h"
#include "../../src/engine/client/library/clientGraphics/src/shared/NativeStats.h"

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
			if (walk.entrances.size() + 1 != ids.size()) throw std::runtime_error("Missing entrance");
			std::vector<bool> entered(ids.size(), false);
			entered[0] = true;
			for (auto const &entry : walk.entrances)
			{
				auto target = graph.at(entry.source).exits.at(entry.exitIndex).target;
				if (!entered[entry.source] || entered[target]) throw std::runtime_error("Invalid entrance");
				entered[target] = true;
			}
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

// Exercise the wall and sphere depth ordering from the x64 regression
// scene, including the shared diagonal and the first frame after a move.
static void checkDepth()
{
	using namespace DPVS;
	SceneVisibility::NativeDepth buffer;
	SceneVisibility::View view = {{640,480,true,true},-1,-1,1,1,1,100,false,8};
	Vector3 vertices[] = {{-3,-3,5},{-3,3,5},{3,3,5},{3,-3,5}};
	Vector3i faces[] = {{0,1,2},{0,2,3}};
	auto identity = [](Vector3 v) { return v; };
	auto *wall = MeshModel::create(vertices,faces,4,2,true);
	assert(wall->mesh());
	for (int frame = 0; frame < 64; ++frame)
	{
		buffer.reset(view);
		assert(!buffer.hidden({0,0,6},.05f));
		buffer.add(*wall,identity);
		for (float z : {4.f,4.9f,4.99f,4.999f,5.001f,5.01f})
			assert(!buffer.hidden({0,0,z},.05f));
		assert(buffer.hidden({0,0,5.1f},.05f));
		assert(buffer.hidden({0,0,6},.05f));
		assert(!buffer.hidden({3.6f,0,6},.1f));
		assert(!buffer.hidden({0,0,6},1.1f));
	}
	buffer.reset(view);
	buffer.add(*wall,[](Vector3 v) { v.v[0] += 5; return v; });
	assert(!buffer.hidden({0,0,6},.05f));
	buffer.reset(view);
	buffer.add(*wall,[](Vector3 v) { v.v[2] = .5f; return v; });
	assert(!buffer.hidden({0,0,6},.05f));
	buffer.reset(view);
	auto *half = MeshModel::create(vertices,faces,4,1,true);
	buffer.add(*half,identity);
	assert(!buffer.hidden({0,0,6},.05f));
	assert(buffer.hidden({-1,1,6},.05f));
	assert(!buffer.hidden({1,-1,6},.05f));
	half->release();
	view.viewport.occlusion = false;
	buffer.reset(view);
	buffer.add(*wall,identity);
	assert(!buffer.hidden({0,0,6},.05f));
	wall->release();
	auto *disabled = MeshModel::create(vertices,faces,4,2,true,false);
	assert(!disabled->mesh());
	disabled->release();
	faces[1].v[2] = -1;
	auto *invalid = MeshModel::create(vertices,faces,4,2,true);
	assert(!invalid->mesh());
	invalid->release();
}

static void checkCoverage()
{
	using namespace SceneVisibility;
	assert(coverageOwner(true,false,false) == CoverageKind::Direct);
	assert(coverageOwner(false,true,true) == CoverageKind::Detail);
	assert(!skipCoverage(coverageOwner(false,true,false)));
	assert(!skipCoverage(coverageOwner(true,true,true)));
	assert(!skipCoverage(coverageOwner(false,false,true)));
	assert(!skipCoverage(CoverageKind::NonStatic));
	assert(!skipCoverage(CoverageKind::Protected));
	assert(skipCoverage(CoverageKind::Direct) && skipCoverage(CoverageKind::Detail));
	View v = {{800,600,true,true},-1,-1,1,1,1,1000,false,8};
	assert(belowCoverage(v,0,0,102,1,8,8));
	assert(!belowCoverage(v,0,0,101,1,8,8)); // exactly eight pixels wide
	assert(!belowCoverage(v,0,0,102,1,8,5));
	assert(!belowCoverage(v,80,0,102,1,8,8));
	assert(!belowCoverage(v,0,80,102,1,8,8));
	assert(!belowCoverage(v,0,0,2,1,8,8));
	assert(!belowCoverage(v,0,0,999,1,8,8));
	assert(!belowCoverage(v,0,0,102,1,0,8));
	v.viewport.frustum = false;
	assert(!belowCoverage(v,0,0,102,1,8,8));
	v.viewport.frustum = true;
	v.viewport.width = 1600;
	assert(!belowCoverage(v,0,0,102,1,8,8));
}

int main(int argc, char **argv)
{
	if (argc == 2 && !strcmp(argv[1],"--stats-test"))
	{
		SceneVisibility::NativeStats stats(true);
		assert(stats.frequency > 0);
		stats.counts.candidates = 7;
		stats.counts.depthSkipped = 2;
		stats.counts.smallSkipped = 1;
		stats.counts.sizeTested = 5;
		stats.counts.coverage[int(SceneVisibility::CoverageKind::NonStatic)] = 2;
		stats.counts.coverage[int(SceneVisibility::CoverageKind::Protected)] = 1;
		stats.counts.coverage[int(SceneVisibility::CoverageKind::Detail)] = 1;
		stats.counts.submitted = 4;
		stats.start = stats.now()-stats.frequency;
		stats.finish(true,true);
		assert(!stats.counts.views && !stats.counts.candidates);
		return 0;
	}
	checkCoverage();
	checkDepth();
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
	assert(child->visibilityParent() == parent);
	assert(!child->hasWriterAncestor());
	parent->setWriteModel(parent->model);
	assert(child->hasWriterAncestor());
	parent->setWriteModel(nullptr);
	assert(!child->hasWriterAncestor());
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
	assert(walk.entrances.size() == 1);
	graph[1].exits.push_back({2,{{-1,-1,-.5f,1},4},true});
	graph[2].exits.push_back({0,{{-1,-1,1,1},4},true});
	PortalWalk alternate;
	while (alternate.next(graph, 1, pad, cell) == PortalWalk::Result::NeedExits) {}
	assert(alternate.entrances.size() == 2);
	assert(alternate.entrances[1].source == 1 && alternate.entrances[1].exitIndex == 1);

	auto check = [](std::vector<Rect> const &windows, PixelBounds expected)
	{
		auto actual = cellScissor(windows, 101, 51);
		assert(actual.left == expected.left && actual.right == expected.right &&
			actual.top == expected.top && actual.bottom == expected.bottom);
	};
	check({}, {0,0,101,51});
	check({{-1,-1,1,1}}, {0,0,101,51});
	check({{-2,0,0,2}}, {0,0,51,26});
	check({{0,-1,1,0}}, {50,25,101,51});
	check({{-.5f,0,-.25f,.5f},{.25f,-.5f,.5f,0}}, {25,12,76,39});
	check({{0,0,.5f,.5f},{1,0,0,1}}, {0,0,101,51});
}
