// Exercise high addresses with real search objects in sparse Memory64 pages.
#include <emscripten/heap.h>
#include <cassert>
#include <cfloat>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <new>
#include <set>
#include <vector>
#include "PointerSortKey.h"

#ifdef NDEBUG
#error "pointer_width_test requires assertions"
#endif
static_assert(sizeof(void *) == 8 && sizeof(int) == 4, "Memory64 required");

// Only the shader identities participate in sort order.
struct ShaderEffect {
    void const *m_implementation;
    int getShaderImplementationSortKey() const;
};
struct StaticShader {
    char const &identity;
    char const &getStaticShaderTemplate() const { return identity; }
    int getShaderTemplateSortKey() const;
};
#include "sort.inc"

using uint = unsigned;
template<class T> struct stdvector { using fwd = std::vector<T>; };
constexpr float REAL_MAX = FLT_MAX;
struct Vector {
    float x, y, z;
    static const Vector zero;
    float magnitudeBetween(Vector const &other) const { return std::fabs(x - other.x); }
};
Vector const Vector::zero{};
struct Iff {
    int read_int32();
    float read_float();
    Vector read_floatVector();
    template<class T> void insertChunkData(T const &);
};
struct PerformanceTimer {
    void start() {}
    void stop() {}
    float getElapsedTime() const { return 0; }
};
float pathSearchTime = 0;
#include "PathNode.cpp"

// A bidirectional chain, a duplicate edge and an isolated node.
struct PathEdge { int to; int getIndexB() const { return to; } };
struct PathGraph {
    PathNode nodes[4];
    std::vector<PathEdge> edges[4] = {{{1}, {1}}, {{0}, {2}}, {{1}}, {}};
    PathGraph() {
        for (int i = 0; i < 4; ++i) {
            nodes[i].setIndex(i);
            nodes[i].setPosition_p({float(i), 0, 0});
            nodes[i].setType(PNT_CellWaypoint);
        }
    }
    PathGraphType getType() const { return PGT_Cell; }
    int getEdgeCount(int i) const { return edges[i].size(); }
    PathEdge const *getEdge(int i, int j) const { return &edges[i].at(j); }
    PathNode const *getNode(int i) const { return &nodes[i]; }
};

// Use the engine allocator hooks to force high addresses and catch leaked roots.
#define MEMORY_BLOCK_MANAGER_INTERFACE_WITH_INSTALL public: static void install() {} \
    static void *operator new(size_t); static void operator delete(void *)
#define MEMORY_BLOCK_MANAGER_IMPLEMENTATION_WITH_INSTALL(...)
#include "PathSearch.cpp"

static uintptr_t base;
static std::set<void *> live;

void *PathSearchNode::operator new(size_t size) {
    assert(0x1000 + 8 * size <= 65536);
    for (unsigned i = 0; i < 8; ++i) {
        void *slot = reinterpret_cast<void *>(base + i * size);
        if (live.insert(slot).second) return slot;
    }
    std::abort();
}
void PathSearchNode::operator delete(void *slot) {
    size_t removed = live.erase(slot);
    assert(removed == 1);
}

struct Search : PathSearch {
    void checkLookup(PathGraph const &g) {
        m_graph = &g;
        m_goal = g.getNode(2);
        PathSearchNode seed(this, &g, g.getNode(0));
        auto *allocated = seed.createSearchNode(g.getNode(1));
        assert(reinterpret_cast<uintptr_t>(allocated) == base);
        // Compare first so an incorrect reconstruction is never dereferenced.
        assert(seed.getSearchNode(g.getNode(1)) == allocated);
        cleanup();
        assert(live.empty());
    }
};

int main() {
    // Grow the virtual address range once. Only two high pages are touched.
    assert(emscripten_resize_heap((uintptr_t(1) << 32) + 65536));
    for (unsigned shift : {31, 32}) {
        base = (uintptr_t(1) << shift) + 0x1000;
        PathGraph graph;
        Search search;
        search.checkLookup(graph);
        for (int repeat = 0; repeat < 8; ++repeat) {
            assert(search.search(&graph, 0, 2) && search.getPath() == IndexList({0, 1, 2}));
            assert(live.empty());
            assert(search.search(&graph, 2, 0) && search.getPath() == IndexList({2, 1, 0}));
            assert(live.empty());
            assert(search.search(&graph, 0, IndexList{1, 2}) && search.getPath() == IndexList({0, 1}));
            assert(live.empty());
            assert(!search.search(&graph, 0, 3) && search.getPath().empty());
            assert(live.empty());
            assert(search.search(&graph, 0, 0) && search.getPath() == IndexList({0}));
            assert(live.empty());
        }
        char *id = new (reinterpret_cast<void *>(base)) char('x');
        uint32_t expected = shift == 31 ? 0x80001000u : 0x1001u;
        assert(uint32_t(ShaderEffect{id}.getShaderImplementationSortKey()) == expected);
        assert(uint32_t(StaticShader{*id}.getShaderTemplateSortKey()) == expected);
        std::printf("0x%llx: lookup, 40 searches, cleanup and two sort keys passed\n",
                    static_cast<unsigned long long>(base));
    }
    std::puts("pointer_width_test: OK");
}
