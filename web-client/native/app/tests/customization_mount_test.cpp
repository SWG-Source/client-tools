// R3-LINK: ${SWG_PORT_ROOT}/build/current64/sharedObject.a ${SWG_PORT_ROOT}/build/current64/sharedMath.a ${SWG_PORT_ROOT}/build/current64/sharedMessageDispatch.a -sERROR_ON_UNDEFINED_SYMBOLS=0 -Wl,--unresolved-symbols=ignore-all
// customization_mount_test: the CustomizationData path that logs
// "designer bug: /shared_owner/ customization data missing" (shared_player_transport, right before the ~100 s
// silent game thread in online runs 1 and 3). CreatureObject_ContainerChange.cpp:145 mounts the owner's
// "/shared_owner/" into each wearable; when the owner has no /shared_owner directory the mount fails with that
// warning, and the matching dismount (line 173) fails too.
// Checks, on wasm64: the failing mount and dismount return false promptly (no spin), a mount of a present
// directory still succeeds, and 10,000 failing mounts take well under a second. Every npos comparison on this path
// (CustomizationData.cpp, CustomizationData_LocalDirectory.cpp) casts both sides to int, so LP64 and LLP64 agree.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedDebug/SetupSharedDebug.h"
#include "sharedFoundation/SetupSharedFoundation.h"
#include "sharedThread/SetupSharedThread.h"
#include "sharedObject/Object.h"
#include "sharedObject/CustomizationData.h"
#include "sharedObject/BasicRangedIntCustomizationVariable.h"
#include <emscripten.h>
#include <cstdio>
#include <string>

namespace
{
	int s_fail = 0, s_checks = 0;
	void check(bool ok, char const *what) { ++s_checks; if (!ok) { ++s_fail; printf("FAIL %s\n", what); } }
}

int main()
{
	SetupSharedThread::install();
	SetupSharedDebug::install(4096);
	SetupSharedFoundation::Data data(SetupSharedFoundation::Data::D_console);
	SetupSharedFoundation::install(data);
	CustomizationData::install();                    // as SetupSharedObject.cpp:107-108 (block managers)
	BasicRangedIntCustomizationVariable::install();

	Object owner, wearable, dressedOwner;
	CustomizationData *const ownerCd = new CustomizationData(owner);              // no /shared_owner (the designer bug)
	CustomizationData *const wearableCd = new CustomizationData(wearable);
	CustomizationData *const dressedCd = new CustomizationData(dressedOwner);     // has /shared_owner
	ownerCd->addVariableTakeOwnership("/private/index_color_1", new BasicRangedIntCustomizationVariable(0, 1, 8));
	wearableCd->addVariableTakeOwnership("/private/index_color_1", new BasicRangedIntCustomizationVariable(0, 2, 8));
	dressedCd->addVariableTakeOwnership("/shared_owner/blend_fat", new BasicRangedIntCustomizationVariable(0, 3, 255));

	double const t0 = emscripten_get_now();
	bool const mounted = wearableCd->mountRemoteCustomizationData(*ownerCd, "/shared_owner/", "/shared_owner");
	bool const dismounted = wearableCd->dismountRemoteCustomizationData("/shared_owner");
	double const t1 = emscripten_get_now();
	check(!mounted, "mount of a missing /shared_owner/ fails");
	check(!dismounted, "dismount of the failed mount fails");
	printf("missing /shared_owner/: mount=%d dismount=%d in %.3f ms\n", mounted, dismounted, t1 - t0);

	bool const ok = wearableCd->mountRemoteCustomizationData(*dressedCd, "/shared_owner/", "/shared_owner");
	bool const okOff = wearableCd->dismountRemoteCustomizationData("/shared_owner");
	check(ok && okOff, "mount and dismount of a present /shared_owner/ succeed");

	double const t2 = emscripten_get_now();
	int failures = 0;
	for (int i = 0; i < 10000; ++i)
		failures += wearableCd->mountRemoteCustomizationData(*ownerCd, "/shared_owner/", "/shared_owner", true) ? 0 : 1;
	double const t3 = emscripten_get_now();
	check(failures == 10000, "10,000 failing mounts all return false");
	check(t3 - t2 < 1000.0, "10,000 failing mounts take < 1 s");
	printf("10,000 failing mounts (warning suppressed): %.1f ms\n", t3 - t2);

	printf("customization_mount_test: %s (%d checks, %d failed)\n", s_fail ? "FAIL" : "PASS", s_checks, s_fail);
	return s_fail ? 1 : 0;
}
