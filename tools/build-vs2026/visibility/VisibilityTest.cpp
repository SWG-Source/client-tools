#include "PortalVisibility.h"
#include "DepthChecks.h"
#include "MaskedOcclusionCulling.h"
#include <cstdio>
#include <cstdlib>
#include <limits>

using namespace Visibility;
using MOC = MaskedOcclusionCulling;
#define CHECK(x) do { if (!(x)) { std::fprintf(stderr, "Failed line %d: %s\n", __LINE__, #x); std::exit(1); } } while (0)

static void run(MOC::Implementation requested)
{
	MOC *m = MOC::Create(requested);
	CHECK(m);
	m->SetResolution(512, 256);
	m->SetNearClipPlane(1);
	m->ClearBuffer();
	// A solid wall in the exterior cell covers the center half of the screen at W=4.
	float const vertices[] = {-2,-2,0,4, 2,-2,0,4, 2,2,0,4, -2,2,0,4};
	using VisibilityProbe::blocksRay;
	CHECK(blocksRay(vertices, vertices+4, vertices+8, 0, 0, 5));
	CHECK(blocksRay(vertices+8, vertices+4, vertices, .3, -.2, 5));
	CHECK(!blocksRay(vertices, vertices+4, vertices+8, .3, -.2, 4));
	CHECK(!blocksRay(vertices, vertices+4, vertices+8, .8, -.2, 10));
	CHECK(!blocksRay(vertices, vertices, vertices, 0, 0, 10));
	float const sloped[] = {-1,-1,0,2, 1,-1,0,2, 0,2,0,8};
	CHECK(blocksRay(sloped, sloped+4, sloped+8, 0, 0, 4.01));
	CHECK(!blocksRay(sloped, sloped+4, sloped+8, 0, 0, 3.99));
	VisibilityProbe::Matrix a = {}, b = {};
	b.m[1][3] = .005f;
	CHECK(!VisibilityProbe::differentTransform(a,b));
	b.m[1][3] = .03f;
	CHECK(VisibilityProbe::differentTransform(a,b));
	b.m[1][3] = 0;
	b.m[0][1] = .01f;
	CHECK(VisibilityProbe::differentTransform(a,b));
	unsigned const triangles[] = {0,1,2, 0,2,3};
	auto wall = [&]() { CHECK(m->RenderTriangles(vertices, triangles, 2, nullptr, MOC::BACKFACE_NONE) == MOC::VISIBLE); };
	auto hidden = [&](size_t cell, Rect r, float w) {
		// Only the exterior has a depth buffer. Never leak its occluders into interiors.
		return cell == 0 && m->TestRect(r.left, r.bottom, r.right, r.top, w) == MOC::OCCLUDED;
	};
	Bounds const center = {{-.1f,-.1f,.1f,.1f},8};
	Bounds const left = {{-.9f,-.1f,-.7f,.1f},8};
	Bounds const right = {{.7f,-.1f,.9f,.1f},8};
	Bounds const off = {{1.2f,0,1.4f,.1f},8};
	Bounds const crossing = {{.4f,-.1f,.6f,.1f},8};
	Bounds const near = {center.rect,.5f};
	Bounds const invalid = {center.rect,std::numeric_limits<float>::quiet_NaN()};
	std::vector<Cell> cells(3);
	cells[0].objects = {center, {center.rect,2}, {center.rect,4}, crossing, near, invalid, off};
	cells[0].exits = {{1,left,true}, {1,right,false}};
	cells[1].objects = {left, right, center};
	cells[1].exits = {{0,left,true}, {2,right,true}};
	cells[2].objects = {left, right};
	Candidates visible;
	auto check = [&]() { CHECK(query(cells,0,1,hidden,visible)); };
	check();
	CHECK(visible[0][0]);
	wall();
	check();
	CHECK(!visible[0][0] && visible[0][1] && visible[0][2] && visible[0][3]);
	CHECK(visible[0][4] && visible[0][5] && !visible[0][6]);
	CHECK(visible[1][0] && !visible[1][1] && !visible[1][2] && !visible[2][1]);
	cells[0].exits[1].open = true;
	check();
	CHECK(visible[1][0] && visible[1][1] && !visible[1][2] && !visible[2][0] && visible[2][1]);
	Windows paths;
	auto allClear = [](size_t, Rect, float) { return false; };
	auto graph = cells;
	for (auto &cell : graph)
		cell.objects.clear();
	Candidates empty;
	CHECK(query(graph, 0, 1, allClear, empty, 4096, &paths));
	CHECK(paths.size() == 3 && paths[1].size() == 2);
	CHECK(inWindows(paths[1], left, 1) && inWindows(paths[1], right, 1));
	CHECK(!inWindows(paths[1], center, 1) && inWindows(paths[1], invalid, 1));
	CHECK(!inWindows(paths[2], left, 1) && inWindows(paths[2], right, 1));
	graph[0].exits[1].open = false;
	CHECK(query(graph, 0, 1, allClear, empty, 4096, &paths));
	CHECK(paths[2].empty() && !inWindows(paths[2], invalid, 1));
	CHECK(!query(graph, 0, 1, allClear, empty, 1, &paths) && paths.empty());
	auto pad = [](Rect r) { return r; };
	size_t source = 0;
	using Result = PortalWalk::Result;
	PortalWalk single;
	CHECK(single.next(graph, 1, pad, source) == Result::NeedExits && source == 0);
	CHECK(single.next(graph, 1, pad, source) == Result::NeedExits && source == 1);
	CHECK(single.next(graph, 1, pad, source) == Result::Done && single.paths[2].empty());
	// A later route opens a second window into an already expanded room.
	graph.resize(4);
	graph[0].exits.push_back({3, right, true});
	graph[3].exits.push_back({1, right, true});
	PortalWalk multiple;
	for (size_t expected : {0u, 1u, 3u, 2u})
		CHECK(multiple.next(graph, 1, pad, source) == Result::NeedExits && source == expected);
	CHECK(multiple.next(graph, 1, pad, source) == Result::Done && multiple.expanded == 4);
	CHECK(multiple.paths[1].size() == 2 && !multiple.paths[2].empty());
	CHECK(query(graph, 0, 1, allClear, empty, 4096, &paths) && multiple.paths == paths);
	paths[1][1].right -= 0.01f;
	CHECK(multiple.paths != paths);
	static_assert(Rect{0,0,1,1} == Rect{0,0,1,1}, "matching doorway");
	static_assert(!(Rect{0,0,1,1} == Rect{0,0,0.9f,1}), "same cell, different doorway");
	PortalWalk limited;
	CHECK(limited.next(graph, 1, pad, source, 1) == Result::NeedExits);
	CHECK(limited.next(graph, 1, pad, source, 1) == Result::Invalid);
	cells[0].exits[0].opening = near;
	check();
	CHECK(visible[1][2]);
	cells[0].exits[0].open = cells[0].exits[1].open = false;
	check();
	CHECK(!visible[1][0] && !visible[1][1] && !visible[2][1]);
	CHECK(query(cells,1,1,hidden,visible) && visible[1][2]);
	m->ClearBuffer();
	check();
	CHECK(visible[0][0]);

	// Compare against an analytic rectangle. Include the silhouette, coplanar
	// samples, and rectangles that straddle the edge. False visibility costs
	// work, but rejecting a potentially visible sample is a correctness failure.
	wall();
	unsigned tested = 0, culled = 0;
	for (int y = -30; y <= 30; ++y)
		for (int x = -30; x <= 30; ++x)
			for (int w = 2; w <= 10; w += 2)
			{
				Rect r = {(x-1)/32.f,(y-1)/32.f,(x+1)/32.f,(y+1)/32.f};
				++tested;
				if (hidden(0,r,float(w)))
				{
					CHECK(w > 4 && r.left >= -.5f && r.right <= .5f && r.bottom >= -.5f && r.top <= .5f);
					++culled;
				}
			}
	CHECK(culled > 0);
	cells[0].exits.push_back({99,center,true});
	CHECK(!query(cells,0,1,hidden,visible) && visible.empty());
	cells.assign(10, Cell{});
	for (size_t i = 0; i < 9; ++i)
		cells[i].exits.push_back({i+1,center,true});
	cells[8].objects.push_back(center);
	cells[9].objects.push_back(center);
	CHECK(query(cells,0,1,hidden,visible) && visible[8][0] && !visible[9][0]);
	PortalWalk chain;
	for (size_t i = 0; i < 8; ++i)
		CHECK(chain.next(cells, 1, pad, source) == Result::NeedExits && source == i);
	CHECK(chain.next(cells, 1, pad, source) == Result::Done);
	CHECK(!chain.paths[8].empty() && chain.paths[9].empty());
	cells[8].exits.clear();
	CHECK(query(cells,0,1,hidden,visible));
	CHECK(!query(cells,0,1,hidden,visible,2) && visible.empty());
	std::printf("SIMD %d: %u wall queries, %u culled, portal checks passed\n", int(m->GetImplementation()), tested, culled);
	MOC::Destroy(m);
}

// Each input row contains only a cell count and directed edges. Give every
// doorway a full-screen opening to isolate traversal from geometric tests.
static void testGraphs()
{
	unsigned n, edges, graphs = 0, starts = 0;
	Bounds const full = {{-1,-1,1,1}, 2};
	auto clear = [](size_t, Rect, float) { return false; };
	while (scanf_s("%u%u", &n, &edges) == 2)
	{
		CHECK(n && n <= 1024 && edges <= 65536);
		std::vector<Cell> cells(n);
		for (auto &c : cells)
			c.objects.push_back(full);
		for (unsigned i = 0; i < edges; ++i)
		{
			unsigned a, b;
			CHECK(scanf_s("%u%u", &a, &b) == 2 && a < n && b < n);
			cells[a].exits.push_back({b, full, true});
		}
		for (unsigned start = 0; start < n; ++start)
		{
			std::vector<bool> reached(n, false);
			reached[start] = true;
			for (int step = 0; step < 8; ++step)
			{
				auto next = reached;
				for (size_t i = 0; i < n; ++i)
					if (reached[i])
						for (auto const &edge : cells[i].exits)
							next[edge.target] = true;
				reached.swap(next);
			}
			Candidates result;
			CHECK(query(cells, start, 1, clear, result));
			for (unsigned i = 0; i < n; ++i)
				CHECK(result[i][0] == reached[i]);
			++starts;
		}
		++graphs;
	}
	CHECK(std::feof(stdin) && graphs);
	std::printf("%u portal layouts, %u camera cells matched eight-step reachability\n", graphs, starts);
}

int main(int argc, char **)
{
	static_assert(sizeof(void*) == 4, "Use the Win32 developer prompt");
	if (argc > 1)
		testGraphs();
	run(MOC::SSE2);
	run(MOC::AVX512); // Runtime dispatch, with experimental AVX-512 disabled in the build.
}
