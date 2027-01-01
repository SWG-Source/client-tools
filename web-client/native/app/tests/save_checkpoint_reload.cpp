// R2-FILES-01 review: the real CuiChatHistory.cpp / CuiSettings.cpp of the tree under test (TU, CLS, CKPT from reload_test.sh).
// login -> [checkpoint] -> the load() that SwgCuiHudFactory::createHudIfNeeded does at the next HUD check. argv[1]:
// native, checkpoint = this page; resave = a checkpoint, then an ordinary save; "read TEXT" = the next page load (the stored copy)
#include TU
#include "clientUserInterface/CuiPreferences.h"
#include "sharedFoundation/Os.h"
#include "sharedFile/FileStreamer.h"
#include "sharedFile/FileStreamerFile.h"
#include "sharedFile/MemoryFile.h"
#include "sharedFile/OsFile.h"
#include "sharedFile/TreeFile.h"
#include "sharedFile/ZlibFile.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/ExitChain.h"
#include <stdio.h>
#include <unistd.h>
#include <emscripten/emscripten.h>
extern "C" void swg_userfs_hold(int);
#include <string.h>
bool Game::getPlayerPath(std::string &l, std::string &c, Unicode::String &, NetworkId &id) { l="u"; c="g"; id=NetworkId(static_cast<NetworkId::NetworkIdType>(7)); return true; }
int Graphics::getCurrentRenderTargetWidth() { return 1024; }
int Graphics::getCurrentRenderTargetHeight() { return 768; }
bool ConfigClientUserInterface::getSettingsEnabled() { return true; }
float ConfigClientUserInterface::getNumberOfSecondsUntilCuiSave() { return 10.f; }
int CuiPreferences::getUiSettingsVersion() { return 1; }
int CuiPreferences::getDefaultUiSettingsVersion() { return 1; }
void CuiPreferences::setUiSettingsVersion(int) {}
static char const *const OWN = "SwgCuiChatWindowMediator";
int main(int argc, char **argv)
{
	char const *const mode = argc > 1 ? argv[1] : "native", *want = "last session";
	bool const resave = !strcmp(mode, "resave"), checkpoint = resave || !strcmp(mode, "checkpoint"), read = !strcmp(mode, "read");
	if (read) want = argv[2];
	typedef CLS C;
	ExitChain::install(); ConfigFile::install(); FileStreamerFile::install(); FileStreamer::install(false);
	OsFile::install(); MemoryFile::install(); ZlibFile::install(); TreeFile::addSearchAbsolute(0);
	if (!read) {
	C::load(); C::saveString(OWN, "text_0", Unicode::narrowToWide("last session")); C::save();   // last session's exit
	C::load(); C::setDirty(true); C::save();                                                     // login, new ground HUD
	}
	if (checkpoint) {
		swg_userfs_hold(1); CKPT(true);
		C::saveString(OWN, "text_0", Unicode::narrowToWide("this session")); C::saveLocation("SwgCuiInventory", UIPoint(5, 6));
		C::save();
		CKPT(false); swg_userfs_hold(0);
		usleep(200000);
		if (resave) { C::setDirty(true); C::save(); }   // e.g. SwgCuiHud::performDeactivate, autosave
	}
	C::load();                                                                                   // the next HUD check
	Unicode::String t; bool const got = C::loadString(OWN, "text_0", t); UIPoint p; bool const loc = C::loadLocation("SwgCuiInventory", p);
	std::string const s = Unicode::wideToNarrow(t);
	bool const ok = got && s == want && (read || !loc);
	printf("%s %s: text '%s' (want '%s')%s\n", ok ? "ok  " : "FAIL", mode, s.c_str(), want, !read && loc ? ", extra window entry" : "");
	fflush(stdout); usleep(300000); emscripten_force_exit(ok ? 0 : 1); return 0;
}
