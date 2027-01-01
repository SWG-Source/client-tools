// remotedebug_npos_test: RemoteDebug channel/variable names on wasm64.
// RemoteDebug.cpp keeps find()'s result in a uint32 and loops `while (restIndex != std::string::npos)`. Native x64
// STLport (MSVC config) has enum { npos = -1 }: a uint32 -1 equals it and a name without '\\' is one plain channel.
// On wasm64 (size_t npos 2^64-1) the compare was always true. Links the patched RemoteDebug.cpp (patches/ layer);
// checks registerStream / registerStaticView / registerVariable with and without a backslash. The source is included
// (not linked from R3-LINK) so its definitions precede sharedDebug.a's RemoteDebug.o; RD_SRC overrides it (negative control).
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedDebug/RemoteDebug.h"
// SYS sweep (21 Dec 2026): the default is the RemoteDebug.cpp of the tree under test (SWG_SRC_TREE, via sharedDebug's
// public include dir), not live patches/, so a stamped run proves the frozen tree's file.
#ifdef RD_SRC
#include RD_SRC
#else
#include "sharedDebug/../../../src/shared/RemoteDebug.cpp"
#endif
#include <cstdio>
#include <string>

namespace
{
	void rm() {}
	void op(const char *, uint16) {}
	void cl() {}
	void sd(void *, uint32) {}
	void rdy() {}
	int fail = 0, checks = 0;
	void check(bool ok, const char *what) { std::printf("%s %s\n", ok ? "ok  " : "FAIL", what); ++checks; if (!ok) ++fail; }
}

struct Probe : RemoteDebug
{
	using RemoteDebug::registerStream;
	using RemoteDebug::registerStaticView;
	using RemoteDebug::findStream;
	using RemoteDebug::findStaticView;
	using RemoteDebug::findVariable;
};

int main()
{
	RemoteDebug::install(rm, op, cl, sd, rdy);

	// No backslash: exactly one channel, stream number 0, nothing else created (native: the while loop never runs).
	uint32 const plain = Probe::registerStream("plain");
	check(plain == 0, "registerStream(\"plain\") == 0");
	check(Probe::findStream("plain") == 0, "findStream(\"plain\") == 0");
	check(Probe::findStream("") == -1 && Probe::findStream("p") == -1, "no stray channels for \"plain\"");

	// One backslash: parent "net" then child "net\\udp" (native: one loop pass).
	uint32 const child = Probe::registerStream("net\\udp");
	check(Probe::findStream("net") == 1, "registerStream(\"net\\\\udp\") made parent \"net\" = 1");
	check(child == 2 && Probe::findStream("net\\udp") == 2, "child \"net\\\\udp\" = 2");

	// Two backslashes: "a", "a\\b", "a\\b\\c".
	uint32 const deep = Probe::registerStream("a\\b\\c");
	check(Probe::findStream("a") == 3 && Probe::findStream("a\\b") == 4 && deep == 5, "registerStream(\"a\\\\b\\\\c\") = 3,4,5");

	// Static views, same splitting code.
	uint32 const v0 = Probe::registerStaticView("view");
	uint32 const v2 = Probe::registerStaticView("hud\\radar");
	check(v0 == 0 && Probe::findStaticView("view") == 0, "registerStaticView(\"view\") == 0");
	check(Probe::findStaticView("hud") == 1 && v2 == 2, "registerStaticView(\"hud\\\\radar\") = 1,2");

	// Variables, with and without a backslash.
	int a = 1, b = 2;
	RemoteDebug::registerVariable("speed", &a, RemoteDebug::INT, false);
	RemoteDebug::registerVariable("player\\speed", &b, RemoteDebug::INT, false);
	check(Probe::findVariable("speed") >= 0, "registerVariable(\"speed\") found");
	check(Probe::findVariable("player\\speed") >= 0, "registerVariable(\"player\\\\speed\") found");
	check(Probe::findVariable("speed") != Probe::findVariable("player\\speed"), "distinct variable numbers");

	std::printf("remotedebug_npos_test: %d checks, %d failures\n", checks, fail);
	return fail ? 1 : 0;
}
