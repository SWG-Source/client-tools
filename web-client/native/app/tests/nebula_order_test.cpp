// nebula_order_test.cpp: UB-02. The tree's own statement(s) that rotate a world-oriented nebula
// quad (cut out of ClientNebula.cpp by the .sh) against the native x64 instructions (nebula_native.txt).
#include "clientGame/FirstClientGame.h"
#include "sharedMath/Vector.h"
#include "sharedRandom/Random.h"
#include <cstdio>
#include <cmath>
#include <cstring>
static Vector quadRotation() {
#include "nebula_rotation.inc"
	return rotation; }
static char const s_native[] = {
#include "nebula_native.inc"
, 0 };
int main()
{
	Random::install(1); int n = 0, bad = 0;
	for (char const * p = s_native; *p; p = strchr(p, '\n') + 1)
	{
		unsigned seed; int i; float x, y, z; sscanf(p, "%u %d %f %f %f", &seed, &i, &x, &y, &z);
		if (i == 0) Random::setSeed(seed);
		Vector const v = quadRotation(); ++n;
		if (fabs(v.x - x) > 1e-5f || fabs(v.y - y) > 1e-5f || fabs(v.z - z) > 1e-5f)
			if (bad++ < 3) printf("FAIL seed %u #%d: native (%g %g %g) browser (%g %g %g)\n", seed, i, x, y, z, v.x, v.y, v.z);
	}
	printf("nebula_order_test: %d checks, %d failures\n", n, bad);
	return n == 60 && !bad ? 0 : 1;
}
