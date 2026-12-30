// save_checkpoint_app_test (R2-FILES-01): app/src/SaveCheckpoint.cpp runs ClientMain.cpp:500-515's calls in its order,
// then the two later savers, inside one hold; never without a character in the world. The snapshot functions are cut
// from the tree's CuiSettings.cpp / CuiChatHistory.cpp by the runner: the running client's map is left untouched.
#include "../src/SaveCheckpoint.cpp"
#include <map>
#include <stdio.h>
std::string g_log;
bool g_over, g_loading, g_player = true, g_needHud, g_ground = true, g_haveWorkspace = true;
static GroundScene s_ground; static Scene s_other; static CuiWorkspace s_workspace; static SwgCuiChatWindow s_chat;
Scene *Game::getScene() { return g_ground ? static_cast<Scene *>(&s_ground) : &s_other; }
CuiWorkspace *CuiWorkspace::getGameWorkspace() { return g_haveWorkspace ? &s_workspace : 0; }
CuiMediator *CuiWorkspace::findMediatorByType(std::type_info const &) { return &s_chat; }
extern "C" void swg_userfs_hold(int on) { g_log += on ? "[ " : "] "; }
typedef std::map<std::string, int> DataMap;
#define SNAPSHOT(ns, file) namespace ns { DataMap s_map; DataMap *s_dataMaps[] = { &s_map }; bool ms_dirty; }
SNAPSHOT(settings, 0) SNAPSHOT(history, 0)
#define swgBrowserCheckpointCuiSettings snapSettings
#define swgBrowserCheckpointCuiChatHistory snapHistory
namespace settings {
#include "snapshot_CuiSettings.inc"
}
namespace history {
#include "snapshot_CuiChatHistory.inc"
}
#undef swgBrowserCheckpointCuiSettings
#undef swgBrowserCheckpointCuiChatHistory
void swgBrowserCheckpointCuiSettings(bool b) { g_log += b ? "s+ " : "s- "; }
void swgBrowserCheckpointCuiChatHistory(bool b) { g_log += b ? "h+ " : "h- "; }
static int checks, fails;
static void check(bool ok, char const *what) { ++checks; fails += !ok; printf("%s %s\n", ok ? "ok  " : "FAIL", what); }
static bool refused(bool &flag, bool v) { bool const old = flag; g_log.clear(); flag = v; swg_browser_save_checkpoint(); flag = old; return g_log.empty(); }
int main()
{
	swg_browser_save_checkpoint();
	check(g_log == "log [ s+ h+ all chat uis cht opt lmo ca h- s- ] ", g_log.c_str());
	check(refused(g_loading, true), "zoning: refused");
	check(refused(g_player, false), "no character: refused");
	check(refused(g_needHud, true), "HUD not built for this character: refused");
	check(refused(g_ground, false), "no ground scene (login, character select): refused");
	check(refused(g_haveWorkspace, false), "no workspace: refused");
	check(refused(g_over, true), "client already closing: refused");
	settings::s_map["a"] = 1; settings::ms_dirty = true;
	settings::snapSettings(true); settings::s_map["a"] = 2; settings::s_map["tab_9"] = 3; settings::ms_dirty = false; settings::snapSettings(false);
	check(settings::s_map.size() == 1 && settings::s_map["a"] == 1 && settings::ms_dirty, "CuiSettings map and dirty flag restored");
	history::s_map["t"] = 1;
	history::snapHistory(true); history::s_map["closed window"] = 5; history::ms_dirty = true; history::snapHistory(false);
	check(history::s_map.size() == 1 && !history::ms_dirty, "CuiChatHistory map and dirty flag restored");
	printf("save_checkpoint_app_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
