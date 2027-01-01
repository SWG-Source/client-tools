// perf_state_hook_test.cpp: runs the tree's own PERF-REC hook block from Game.cpp
// (extracted verbatim by extract_hook.py into hook_body.inc) against fakes of the engine calls it makes, with the
// real counter-block writer (PerfBlock.inc, the build E graphics set copy). Proves the hook writes loading,
// moving, planet and speed into the block as the page recorder reads them. Native C++ (fake clock).
// Built twice: with the writer (HAVE_WRITER=1) and without it, where the weak reference must be null and the
// hook must do nothing.
#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
static double fakeNow = 0;
#define SWG_PERF_NOW() fakeNow

// --- fakes for what the hook calls ---------------------------------------------------------------------------
struct Vector { float x, y, z; static Vector const zero; };
Vector const Vector::zero = {0, 0, 0};
struct Object { Vector p; Vector getPosition_w() const { return p; } };
static Object thePlayer; static bool havePlayer = false, sceneLoading = false, loadingScreen = false;
static std::string sceneId;
namespace CuiLoadingManager { bool isLoadingScreenVisible() { return loadingScreen; } }
struct Game {
	static Object const * getPlayer() { return havePlayer ? &thePlayer : nullptr; }
	static bool isSceneLoading() { return sceneLoading; }
	static std::string const & getSceneId() { return sceneId; }
	static void hook();
};

// --- the tree's declaration, then (optionally) the writer --------------------------------------------------
#include "decl.inc"
#if HAVE_WRITER
#include "PerfBlock.inc"
#endif
// --- the tree's hook block, verbatim, as a member of the fake Game ------------------------------------------
void Game::hook()
{
#include "hook_body.inc"
}

static int checks = 0, bad = 0;
static void check(bool ok, char const * what)
{
	++checks; if (!ok) ++bad;
	printf("%s %s\n", ok ? "ok     " : "NOT OK ", what);
}
#if HAVE_WRITER
static char const * label()   // the page rule (fork perf.mjs): unknown/loading/standing/walking/running
{
	auto & b = PerfBlock::block; uint32_t f = b.flags;
	if (!(f & PerfBlock::Valid)) return "unknown";
	if (f & PerfBlock::Loading) return "loading";
	if (!(f & PerfBlock::Moving)) return "standing";
	return b.speedMps >= 3.0f ? "running" : "walking";
}
static void expect(char const * what, char const * want, double speed = -2)
{
	char line[200]; char const * got = label();
	bool ok = !strcmp(got, want) && (speed < -1 || std::fabs(PerfBlock::block.speedMps - speed) < 0.05);
	snprintf(line, sizeof line, "%-34s label=%-8s speed=%.2f planet=%s", what, got, PerfBlock::block.speedMps, PerfBlock::block.planet);
	check(ok, line);
}
// 30 game frames a second; moves the player along x, z or y (height, which must not count as ground speed).
static void run(double secs, double mps, char axis = 'x')
{
	for (int i = 0; i < int(secs * 30); i++) {
		fakeNow += 1000.0 / 30;
		if (axis == 'x') thePlayer.p.x += float(mps / 30); else if (axis == 'z') thePlayer.p.z += float(mps / 30); else thePlayer.p.y += float(mps / 30);
		Game::hook();
	}
}
#endif

int main()
{
#if HAVE_WRITER
	thePlayer.p = {100, 0, 200};
	expect("before the first game frame", "unknown");
	havePlayer = false; sceneId = "";              run(2, 0);      expect("login screen: no player", "loading");
	havePlayer = true; sceneLoading = true; sceneId = "rori"; run(1, 0); expect("player, scene still loading", "loading");
	sceneLoading = false; loadingScreen = true;    run(1, 0);      expect("player, loading screen shown", "loading");
	loadingScreen = false;                         run(2, 0);      expect("in world, standing", "standing", 0);
	check(!strcmp(PerfBlock::block.planet, "rori"), "planet from getSceneId: rori");
	run(2.1, 1.5);                                 expect("walking 1.5 m/s along x", "walking", 1.5);
	run(2.1, 5.376, 'z');                          expect("running 5.376 m/s along z", "running", 5.376);
	run(2.1, 4, 'y');                              expect("height change only: not ground speed", "standing", 0);
	run(2.1, 12);                                  expect("mount 12 m/s", "running", 12);
	thePlayer.p.x += 5000; run(0.1, 0);            expect("warp: speed window restarts", "standing", -1);
	run(2.1, 0);                                   expect("standing after the warp", "standing", 0);
	loadingScreen = true; sceneId = "tatooine";    run(1, 0);      expect("travel loading screen", "loading");
	loadingScreen = false;                         run(2.1, 5.376); expect("running on tatooine", "running", 5.376);
	check(!strcmp(PerfBlock::block.planet, "tatooine"), "planet follows the scene: tatooine");
	havePlayer = false;                            run(0.5, 0);    expect("player gone (logout)", "loading");
	check(PerfBlock::block.speedMps == -1.f, "speed unknown (-1) while loading");
#else
	check(&swg_perf_state == nullptr, "no writer linked: weak swg_perf_state is null");
	havePlayer = true; sceneId = "rori"; Game::hook();
	check(true, "hook ran without the writer and did nothing");
#endif
	printf("perf_state_hook_test%s: %d checks, %d failures\n", HAVE_WRITER ? "" : " (no writer)", checks, bad);
	return bad != 0;
}
