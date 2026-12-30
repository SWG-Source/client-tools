// varargs_nonpod_test: red/green test for the non-POD varargs sites of
// b695767e6. Each case #includes the statement copied verbatim from the tree (gen.sh), in a minimal environment
// with the tree's types where they matter: STLport std::string (the client's string) and the exact WARNING
// expansion of sharedFoundation Fatal.h:43 with a variadic Warning(). Before the patch clang compiles the
// std::string argument to `unreachable`, so the case traps and aborts the runtime (red); after the patch it must
// produce the expected text (green). One case per process: node varargs_nonpod_test.js <case>.
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <string>

#define NOP (static_cast<void>(0))                          // MacroFoundation.h:15
#define WARNING(a, b) ((a) ? Warning b : NOP)               // Fatal.h:43
static char s_out[512];
static void Warning(char const *format, ...)
{
	va_list ap; va_start(ap, format); vsnprintf(s_out, sizeof(s_out), format, ap); va_end(ap);
}

typedef unsigned int uint32;
typedef unsigned short uint16;
namespace Unicode
{
	typedef std::string String;                           // stand-in: only the narrow text is checked
	inline String narrowToWide(std::string const &s) { return s; }
	inline std::string wideToNarrow(String const &s) { return s; }
}
namespace Game
{
	inline void startChatInput(Unicode::String const &s) { snprintf(s_out, sizeof(s_out), "%s", s.c_str()); }
}
struct NetworkId
{
	std::string v;
	std::string getValueString() const { return v; }
};

// --- SwgCuiGroup.cpp: group window "Tell" ---
static void tell(char const *name)
{
	std::pair<int, std::string> const memberValue(1, name);
	std::pair<int, std::string> const &member = memberValue;
#include "tell.inc"
}
// --- CuiLoginManager.cpp: cluster status for an unknown cluster ---
static void login()
{
	struct { uint32 m_clusterId; std::string m_connectionServerAddress; uint16 m_connectionServerPort; } data;
	data.m_clusterId = 7; data.m_connectionServerAddress = "192.0.2.10"; data.m_connectionServerPort = 44463;
	{
#include "login.inc"
	}
}
// --- SwgCuiPlanetMap.cpp: map marker whose waypoint is missing ---
static void planetmap()
{
	struct { NetworkId m_locationId; Unicode::String m_locationName; } ml;
	ml.m_locationId.v = "1234567890"; ml.m_locationName = "Theed Spaceport";
	{
#include "planetmap.inc"
	}
}

static int check(char const *name, char const *want)
{
	bool const ok = strcmp(s_out, want) == 0;
	printf("%s %s: \"%s\"%s%s%s\n", ok ? "ok  " : "FAIL", name, s_out, ok ? "" : " want \"", ok ? "" : want, ok ? "" : "\"");
	return ok ? 0 : 1;
}

int main(int argc, char **argv)
{
	std::string const c = argc > 1 ? argv[1] : "";
	printf("case %s\n", c.c_str()); fflush(stdout);
	if (c == "tell-surname") { tell("Han Solo"); return check(c.c_str(), "/tell Han "); }
	if (c == "tell")         { tell("Luke");     return check(c.c_str(), "/tell Luke "); }
	if (c == "login")        { login();          return check(c.c_str(), "Received cluster status for unknown cluster 7, [192.0.2.10:44463]"); }
	if (c == "planetmap")    { planetmap();      return check(c.c_str(), "SwgCuiPlanetMap placing marker for waypoint [1234567890] [Theed Spaceport] but no such waypoint found."); }
	printf("unknown case\n");
	return 2;
}
