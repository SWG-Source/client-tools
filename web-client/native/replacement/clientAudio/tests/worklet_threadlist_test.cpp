// Regression test for E5-304: a failed AudioWorklet start must not leave a dangling pointer in musl's thread list.
// emscripten_start_wasm_audio_worklet_thread_async() links the worklet's struct pthread (at the start of w->stack)
// into the thread list before addModule() can fail; GameAudio must therefore never free that stack after webStart.
// The page (worklet_threadlist_test.mjs) makes AudioWorklet.addModule reject while window.__swgFailAddModule is set.
// Each failed open must leave the ring intact even after the heap is reused and overwritten (0x5a), add exactly one
// live ring entry (the kept stack: one webStackSize block per failed open, bounded), and a later normal open must work.
#include "GameAudio.h"
#include <emscripten/emscripten.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>
extern "C" int swg_threadlist_walk(void);
static int checks = 0, failures = 0;
static void check(bool ok, const char *what, int a = 0, int b = 0)
{
    ++checks; failures += ok ? 0 : 1;
    printf("%s %s (%d, %d)\n", ok ? "ok  " : "FAIL", what, a, b);
}
static void clobberHeap()
{
    // Reuse freed blocks of the worklet stack's size and fill them, as later allocations would.
    std::vector<void *> blocks;
    for (int i = 0; i < 24; ++i) { void *p = malloc(1u << 20); if (p) { memset(p, 0x5a, 1u << 20); blocks.push_back(p); } }
    for (int i = 0; i < 24; ++i) { void *p = aligned_alloc(16, 1u << 20); if (p) { memset(p, 0x5a, 1u << 20); blocks.push_back(p); } }
    for (void *p : blocks) free(p);
}
int main()
{
    int const ring0 = swg_threadlist_walk();
    check(ring0 > 0, "thread ring intact at start", ring0);
    MAIN_THREAD_EM_ASM({ window.__swgFailAddModule = 1; });
    for (int i = 1; i <= 3; ++i)
    {
        HDIGDRIVER d = GameAudio::start(false, MSS_MC_STEREO);
        check(!d, "start fails when addModule rejects", i);
        clobberHeap();
        int const ring = swg_threadlist_walk();
        check(ring == ring0 + i, "ring intact after heap reuse; one kept entry per failed open", ring, ring0 + i);
    }
    MAIN_THREAD_EM_ASM({ window.__swgFailAddModule = 0; });
    HDIGDRIVER d = GameAudio::start(false, MSS_MC_STEREO);
    check(d != nullptr, "a later normal open works");
    GameAudio::shutdown();
    clobberHeap();
    int const ring = swg_threadlist_walk();
    check(ring > 0, "ring intact after the normal open and shutdown", ring);
    printf("worklet_threadlist_test: %d checks, %d failures\n", checks, failures);
    return failures != 0;
}
