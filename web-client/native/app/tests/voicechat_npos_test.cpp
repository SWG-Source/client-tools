// voicechat_npos_test: the CuiVoiceChat display-name parse on wasm64.
// CuiVoiceChatEventHandler.cpp (ConvertParticipantToActiveSpeaker) and CuiVoiceChatManager.h (VoiceChatChannelData)
// do `uint32 pos = name.find_last_of('.'); if (pos != npos && pos + 1 < name.size()) name = name.substr(pos + 1);`.
// Native x64 STLport (MSVC config) has enum { npos = -1 }: the comparison is in 32 bits and a name without '.' is kept.
// The tree compares against SWG_NPOS32; the macro below is byte-identical to the tree's (rows/P11r3 check verifies).
// Each case is checked against the native 32-bit model of the same expression.
#include <cstdio>
#include <string>

#ifndef SWG_NPOS32
#if defined(__wasm64__)
#define SWG_NPOS32(S) static_cast<unsigned int>(S::npos)
#else
#define SWG_NPOS32(S) S::npos
#endif
#endif

typedef unsigned int uint32;
static int s_checks = 0, s_failures = 0;
#define CHECK(c, ...) do { ++s_checks; if (!(c)) { ++s_failures; std::printf("FAIL " __VA_ARGS__); std::printf("\n"); } } while (0)

// the tree's expression (both sites are this text with a different variable name)
static std::string ours(std::string displayName)
{
	uint32 pos = displayName.find_last_of('.');
	if(pos != SWG_NPOS32(std::string) && pos + 1 < displayName.size())
	{
		displayName = displayName.substr(pos + 1);
	}
	return displayName;
}

// native x64: find_last_of returns size_t, stored in uint32; npos is an int enum -1, promoted to uint32 0xFFFFFFFF
static std::string native(std::string const & s)
{
	enum { npos_native = -1 };
	size_t const found = s.rfind('.');
	uint32 const pos = static_cast<uint32>(found);
	if (pos != static_cast<uint32>(npos_native) && pos + 1 < s.size())
		return s.substr(pos + 1);
	return s;
}

int main()
{
	CHECK(SWG_NPOS32(std::string) == 0xFFFFFFFFu, "SWG_NPOS32 is the 32-bit npos");
	char const * const cases[] = { "NoDotName", "", "sip:confchan.swg.Galaxy.Player", "a.b", "trailing.", ".", "..x",
		"swg.Corellia.Coronet.Planet", "x" };
	for (char const * c : cases)
	{
		std::string got;
		bool threw = false;
		try { got = ours(c); } catch (...) { threw = true; }
		std::string const want = native(c);
		CHECK(!threw && got == want, "\"%s\": ours \"%s\"%s, native \"%s\"", c, got.c_str(), threw ? " (threw)" : "", want.c_str());
		if (!threw && got == want) std::printf("ok   \"%s\" -> \"%s\"\n", c, got.c_str());
	}
	std::printf("voicechat_npos_test: %d checks, %d failures\n", s_checks, s_failures);
	return s_failures ? 1 : 0;
}
