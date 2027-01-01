// Compile the production mesh registry with a controlled loader and no game data.
// test_mesh_template_lifetime.py supplies the include tree.
#include <algorithm>
#include <cassert>
#include <cstring>
#include <map>
#include <mutex>
#include <string>
#include <thread>

// Include the registry's diagnostic path so a failed lookup must also
// restore the stack of assets being inspected.
#ifndef _DEBUG
#define _DEBUG
#endif
#define DEBUG_REPORT_LOG(condition, message) ((void)0)
#define DEBUG_FATAL(condition, message) assert(!(condition))
#define FATAL(condition, message) assert(!(condition))
#define NOT_NULL(p) assert(p)
#define DEBUG_WARNING(condition, message) ((void)0)
#define WARNING(condition, message) ((void)0)
#define IGNORE_RETURN(result) ((void)(result))

using Tag = unsigned;
constexpr Tag TAG_NAME = 1;
constexpr Tag meshTag = 2;

static void ConvertTagToString(Tag, char *) {}
struct DataLint {
    static inline thread_local int depth = 0;
    static void pushAsset(char const *) { ++depth; }
    static void popAsset() { assert(depth > 0); --depth; }
};

class CrcString {
public:
    CrcString(char const *s, bool = false) : name(s) {}
    char const *getString() const { return name.c_str(); }
    std::string name;
};
using PersistentCrcString = CrcString;
using TemporaryCrcString = CrcString;

class LessPointerComparator {
public:
    bool operator()(CrcString const *a, CrcString const *b) const { return a->name < b->name; }
};

struct PointerDeleterPairSecond {
    template <typename Pair> void operator()(Pair const &item) const { delete item.second; }
};

struct ExitChain {
    static inline void (*cleanup)() = nullptr;
    static void add(void (*callback)(), char const *) { cleanup = callback; }
};

class Iff {
public:
    Tag getCurrentName() const { return meshTag; }
    void enterChunk(Tag) { assert(false); }
    void exitChunk(Tag) { assert(false); }
    void read_string(char *, std::size_t) { assert(false); }
    bool open(char const *, bool) { assert(false); return false; }
};

struct AsynchronousLoader {
    static inline void const *(*fetch)(char const *) = nullptr;
    static inline void (*release)(void const *) = nullptr;
    static bool isEnabled() { return true; }
    static bool isInstalled() { return true; }
    static void bindFetchReleaseFunctions(char const *extension, decltype(fetch) take, decltype(release) drop) {
        assert(std::strcmp(extension, "mgn") == 0);
        fetch = take;
        release = drop;
    }
};

// The Windows implementation uses a recursive critical section. Schedule one
// lookup at the precise boundary before the release thread acquires it.
struct Mutex {
    std::recursive_mutex mutex;
    static inline thread_local unsigned depth = 0;
    static inline thread_local void (*beforeLock)() = nullptr;
    void enter() {
        if (beforeLock) {
            auto callback = beforeLock;
            beforeLock = nullptr;
            std::thread worker(callback);
            worker.join();
        }
        mutex.lock();
        ++depth;
    }
    void leave() {
        assert(depth);
        --depth;
        mutex.unlock();
    }
};

#include "clientSkeletalAnimation/MeshGeneratorTemplate.cpp"
#include "clientSkeletalAnimation/MeshGeneratorTemplateList.cpp"

struct Mesh final : MeshGeneratorTemplate {
    explicit Mesh(CrcString const &name) : MeshGeneratorTemplate(name) {}
    static inline unsigned destroyed = 0;
    static inline void (*onDestroy)() = nullptr;
    ~Mesh() override {
        assert(Mutex::depth == 0);
        ++destroyed;
        if (onDestroy) {
            auto callback = onDestroy;
            onDestroy = nullptr;
            callback();
        }
    }
    int getDetailCount() const override { return 1; }
    BasicMeshGeneratorTemplate const *fetchBasicMeshGeneratorTemplate(int) const override { return nullptr; }
    void preloadAssets() const override {}
    void garbageCollect() const override {}
};

static MeshGeneratorTemplate *create(Iff *, CrcString const &name) { return new Mesh(name); }

int main() {
    using Registry = MeshGeneratorTemplateList;
    using Loader = AsynchronousLoader;
    Registry::install();
    bool const registered = Registry::registerMeshGeneratorTemplate(meshTag, create, true, "mgn");
    assert(registered);
    Registry::assignAsynchronousLoaderFunctions();
    static char const *const name = "test.mgn";
    static void const *borrowed;
    static MeshGeneratorTemplate const *replacement;

    for (unsigned round = 0; round < 64; ++round) {
        unsigned const before = Mesh::destroyed;
        auto const *mesh = Registry::fetch(name);
        assert(mesh->getReferenceCount() == 1);

        // Formerly the last release decided to delete before taking the lock.
        Mutex::beforeLock = [] { borrowed = Loader::fetch(name); };
        mesh->release();
        assert(Mesh::destroyed == before);
        assert(!Mutex::beforeLock && borrowed == mesh);
        assert(mesh->getReferenceCount() == 1);
        Loader::release(borrowed);
        assert(Mesh::destroyed == before + 1 && !Loader::fetch(name));

        // Releasing an untracked object must not evict a different resident.
        mesh = Registry::fetch(name);
        auto *other = new Mesh(name);
        other->fetch();
        other->release();
        borrowed = Loader::fetch(name);
        assert(borrowed == mesh && mesh->getReferenceCount() == 2);
        Loader::release(borrowed);

        // The old name must be gone before a destructor can reenter the list.
        Mesh::onDestroy = [] {
            assert(!Loader::fetch(name));
            replacement = Registry::fetch(name);
        };
        mesh->release();
        assert(!Mesh::onDestroy && Mesh::destroyed == before + 3);
        borrowed = Loader::fetch(name);
        assert(borrowed == replacement);
        Loader::release(borrowed);
        replacement->release();

        Iff embedded;
        auto const *unnamed = Registry::fetch(embedded);
        unnamed->fetch();
        unnamed->release();
        assert(unnamed->getReferenceCount() == 1);
        unnamed->release();
        assert(Mesh::destroyed == before + 5 && Mutex::depth == 0);
        assert(DataLint::depth == 0);
    }

    bool const removed = Registry::deregisterMeshGeneratorTemplate(meshTag);
    assert(removed);
    ExitChain::cleanup();
}
