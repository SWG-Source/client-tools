// asteroid_order_test.cpp: R2-GU-04. The tree's AsteroidGenerationManager.cpp against the
// values the native x64 code itself produces (asteroid_native.txt, from asteroid_native.py: SwgClient_r.exe under unicorn).
#include "sharedGame/FirstSharedGame.h"
#include <vector>
#include <map>
#include <set>
#include <string>
#include <algorithm>
#include <cstdio>
#include <cstring>
#include "sharedMath/SphereTree.h"
#include "sharedMath/WaveForm3D.h"
#define private public
#include "sharedGame/AsteroidGenerationManager.h"
#undef private
#include ASTEROID_CPP
static char const s_native[] = {
#include "asteroid_native.inc"
, 0 };
int main()
{
	std::vector<std::pair<uint32, float> > c; c.push_back(std::make_pair(0x11111111u, .25f)); c.push_back(std::make_pair(0x22222222u, .25f)); c.push_back(std::make_pair(0x33333333u, .5f));
	WaveForm3D w; w.insert(0.0f, Vector(0.f,0.f,0.f)); w.insert(1.0f, Vector(9000.f,1000.f,-4000.f));
	int n = 0, bad = 0, badF[11] = {0};
	for (char const * p = s_native; *p; p = strchr(p, '\n') + 1)
	{
		char kind[16]; unsigned seed; int i; unsigned v[11];
		sscanf(p, "%15s %u %d %x %x %x %x %x %x %x %x %x %x %x", kind, &seed, &i, v, v+1, v+2, v+3, v+4, v+5, v+6, v+7, v+8, v+9, v+10);
		if (i == 0) s_randomGenerator.setSeed(seed);
		AsteroidGenerationManager::AsteroidData const d = kind[0] == 'c'
			? AsteroidGenerationManager::generateAsteroidDataCube(Vector(100.f,-200.f,300.f), 40000.f, .5f, 4.f, -.3f, .7f, c)
			: AsteroidGenerationManager::generateAsteroidDataSpline(w, 40000.f, kind[0] == 's' ? -1.f : 30000.f, Vector(5.f,90000.f,7.f), .5f, 4.f, -.3f, .7f, c);
		unsigned g[11]; memcpy(g, &d, 44); bool ok = true;
		for (int k = kind[0] == 'c' ? 0 : 3; k < 11; ++k) if (g[k] != v[k]) { ok = false; ++badF[k]; }   // spline positions depend on the emulated waveform: not compared
		++n; if (!ok && bad++ == 0) printf("FAIL first: %s seed %u #%d orientation.x native %08x browser %08x\n", kind, seed, i, v[3], g[3]);
	}
	printf("differing fields: pos %d %d %d, orientation %d %d %d, crc %d, scale %d, spin %d %d %d\n", badF[0], badF[1], badF[2], badF[3], badF[4], badF[5], badF[6], badF[7], badF[8], badF[9], badF[10]);
	printf("asteroid_order_test: %d checks, %d failures\n", n, bad);
	return n == 180 && !bad ? 0 : 1;
}
