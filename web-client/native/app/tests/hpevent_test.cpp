// hpevent_test.cpp: "hpevent_<hardpoint>_<event>" animation messages must play the event at
// the named hardpoint. Compiles the tree's GameAnimationMessageCallback.cpp and records what reaches playEvent. The
// messages are the ones in the shipped .ans files.
#include "clientGame/FirstClientGame.h"
#include "sharedFoundation/MemoryBlockManager.h"
#include "sharedFoundation/PersistentCrcString.h"
#include <string>
#include <cstdio>
#include HPEVENT_CPP
extern "C" { char _ZTI12WeaponObject[64]; }   // clientGame.a is not linked; only the unreached hit branch names it
static std::string s_event, s_hardpoint; static int s_calls;
bool ClientEventManager::playEvent(CrcLowerString const & e, Object *, CrcLowerString const & h) { ++s_calls; s_event = e.getString(); s_hardpoint = h.getString(); return true; }
int main()
{
	MemoryBlockManager::install(false); PersistentCrcString::install();
	static char const * const t[][3] = {
		{ "hpevent_root_takeoff", "root", "takeoff" }, { "hpevent_root_land", "root", "land" }, { "hpevent_root_touchdown", "root", "touchdown" },
		{ "hpevent_root_idlground", "root", "idlground" }, { "hpevent_root_idlsky", "root", "idlsky" }, { "hpevent_root_smoketrail", "root", "smoketrail" },
		{ "hpevent_root_explode", "root", "explode" }, { "event_test", "", "test" } };
	int bad = 0, n = 0; int dummy = 0;
	for (size_t i = 0; i < sizeof(t) / sizeof(t[0]); ++i)
	{
		s_calls = 0; s_event = s_hardpoint = "?";
		GameAnimationMessageCallback::animationMessageToClientEventCallback(&dummy, CrcLowerString(t[i][0]), 0);
		bool const ok = s_calls == 1 && s_hardpoint == t[i][1] && s_event == t[i][2]; ++n; bad += !ok;
		printf("%s %s: event '%s' at hardpoint '%s'%s%s\n", ok ? "ok" : "FAIL", t[i][0], s_event.c_str(), s_hardpoint.c_str(), ok ? "" : ", want ", ok ? "" : t[i][1]);
	}
	// engine hardpoints: names with underscores
	for (int e = 1; e <= 4; ++e)
	{
		char m[64], h[64]; sprintf(m, "hpevent_hp_engine_%d_start", e); sprintf(h, "hp_engine_%d", e); s_calls = 0; s_hardpoint = "?";
		GameAnimationMessageCallback::animationMessageToClientEventCallback(&dummy, CrcLowerString(m), 0);
		bool const ok = s_calls == 1 && s_hardpoint == h && s_event == "start"; ++n; bad += !ok;
		printf("%s %s: event '%s' at hardpoint '%s'\n", ok ? "ok" : "FAIL", m, s_event.c_str(), s_hardpoint.c_str());
	}
	printf("hpevent_test: %d checks, %d failures\n", n, bad);
	return bad ? 1 : 0;
}
