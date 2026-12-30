// audio_exit_order_test (audio): the wasm64 SetupClientAudio TU (platform forwarder -> upstream win32 source)
// installs and removes clientAudio in native's order. Native compiles SetupClientAudio with CLIENT_MILES_DEV_FACADE:
// Audio::remove, SoundTemplateList::remove, ClientMilesDevelopment::removeAudioCache, SoundId::remove.
// The expected order is parsed from the upstream source (read-only), not hard-coded. The real TU is compiled against
// recording stubs (stub/). Also checks that the wasm Audio.cpp releases the sample cache in removeAudioCache (after the
// templates), not in Audio::remove, as native does.
#include "stub/rec.h"
#include "stub/sharedFoundation/ExitChain.h"

#include <stdio.h>
#include <string.h>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

static std::vector<std::string> calls;
void rec(char const *name) { calls.push_back(name); }
ExitChain::Fn ExitChain::fn = 0;
namespace ClientMilesDevelopment { void removeAudioCache() { rec("ClientMilesDevelopment::removeAudioCache"); } }
void SetupClientAudio_install_entry();

static int checks = 0, failures = 0;
#define CHECK(c) do { ++checks; if (!(c)) { ++failures; printf("check broken: %s (line %d)\n", #c, __LINE__); } } while (0)

static std::string slurp(char const *p) { std::ifstream f(p); std::stringstream s; s << f.rdbuf(); return s.str(); }

// Calls "X::y();" in [from, to) of text, in order.
static std::vector<std::string> callsIn(std::string const &t, size_t from, size_t to)
{
	std::vector<std::string> out;
	std::istringstream in(t.substr(from, to - from));
	std::string line;
	while (std::getline(in, line))
	{
		size_t a = line.find_first_not_of(" \t");
		size_t b = line.find("();");
		if (a == std::string::npos || b == std::string::npos || line[a] == '/' || line[a] == '#') continue;
		out.push_back(line.substr(a, b - a));
	}
	return out;
}

int main(int argc, char **argv)
{
	if (argc != 2) return 2;
	std::string const audioDir(argv[1]);
	std::string const up = slurp((audioDir + "/SetupClientAudio.cpp").c_str());
	CHECK(!up.empty());
	size_t const ib = up.find("void SetupClientAudio::install()"), ie = up.find("ExitChain::add", ib);
	size_t const rb = up.find("void SetupClientAudio::remove()");
	size_t const fb = up.find("#if defined(CLIENT_MILES_DEV_FACADE)", rb), fe = up.find("#else", fb);
	size_t const ee = up.find("#endif", fe), re = up.find("}", ee);
	CHECK(ib != std::string::npos && rb != std::string::npos && fb != std::string::npos && ee != std::string::npos);
	std::vector<std::string> wantInstall = callsIn(up, ib, ie);
	std::vector<std::string> wantRemove = callsIn(up, fb, fe);
	std::vector<std::string> const tail = callsIn(up, ee, re);
	wantRemove.insert(wantRemove.end(), tail.begin(), tail.end());
	CHECK(wantInstall.size() == 7);
	CHECK(wantRemove.size() == 4 && wantRemove[0] == "Audio::remove" && wantRemove[1] == "SoundTemplateList::remove"
		&& wantRemove[2] == "ClientMilesDevelopment::removeAudioCache" && wantRemove[3] == "SoundId::remove");

	SetupClientAudio_install_entry();
	CHECK(calls == wantInstall);
	CHECK(ExitChain::fn != 0);
	calls.clear();
	if (ExitChain::fn) ExitChain::fn();
	CHECK(calls == wantRemove);
	for (size_t i = 0; i < calls.size(); ++i) printf("exit %u: %s\n", (unsigned)i, calls[i].c_str());

	// The wasm Audio.cpp side of the pairing: cache released in removeAudioCache, not in Audio::remove.
	std::string const w = slurp((audioDir + "/Audio.cpp").c_str());
	size_t const ar = w.find("void Audio::remove()"), ae = w.find("\n}\n", ar);
	size_t const cc = w.find("clearSampleCache();", ar);
	CHECK(ar != std::string::npos && cc != std::string::npos && cc < ae);
	CHECK(w.rfind("#if !defined(CLIENT_MILES_DEV_FACADE) && !defined(SWG_MINIAUDIO)", cc) > ar);
	size_t const rd = w.find("void ClientMilesDevelopment::removeAudioCache()");
	CHECK(rd != std::string::npos && w.rfind("#if defined(CLIENT_MILES_DEV_FACADE) || defined(SWG_MINIAUDIO)", rd) > ae);
	CHECK(rd != std::string::npos && w.find("clearSampleCache();", rd) < w.find("}", rd));

	printf("audio_exit_order_test: %d checks, %d failures\n", checks, failures);
	return failures ? 1 : 0;
}
