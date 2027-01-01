// xinputhaptics_test: div-branch-alter-9b737464d6f1 (controller rumble).
// Native fact (checked statically by logs/p11/xinputhaptics.sh against the upstream spec): no SwgClient TU calls
// GameFeelNextGenWireBridge::initialize() or XInputHaptics::initialize(), so XInputHaptics::m_setStateFn stays 0 and
// pushMotorState() returns before XInputSetState on native x64; the client never rumbles a controller.
// This test drives the same bridge the native hooks call (ClientCombatPlaybackManager onCombatHit, ClientEffect
// onClientEffectImpact, GameCamera tickFrame) through the published wasm64 clientObject.a XInputHaptics.o and shows
// the identical outcome: envelopes mix as native, no XInput library is bound, no controller write happens.
#include "nextgen/Wave3Integration/GameFeelNextGenWire.h"
#include <stdio.h>
#include <string.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

using namespace swg::nextgen;

int main()
{
	wave3::GameFeelNextGenWireBridge &bridge = wave3::GameFeelNextGenWireBridge::instance();
	gamefeel::XInputHaptics &h = bridge.getHaptics();

	// the bridge as native leaves it: constructed, never initialize()d
	CHECK(h.isEnabled());
	CHECK(!h.isLibraryLoaded());
	CHECK(h.getLoadedDllName() && h.getLoadedDllName()[0] == 0);
	CHECK(!h.isControllerConnected());

	// combat hits and an explosion via the native hook entry points
	bridge.onCombatHit(1, 2, true, false, 100);
	bridge.onCombatHit(3, 1, false, true, 900);
	bridge.onClientEffectImpact(1.0f, 10.0f, 0.85f);
	CHECK(h.getActiveEffectCount() == 3);

	gamefeel::CameraBasis basis;
	float peakL = 0.0f, peakR = 0.0f;
	for (int f = 0; f < 120; ++f)
	{
		bridge.tickFrame(1.0f / 60.0f, basis);
		if (h.getCurrentLeftMotor() > peakL) peakL = h.getCurrentLeftMotor();
		if (h.getCurrentRightMotor() > peakR) peakR = h.getCurrentRightMotor();
		CHECK(!h.isLibraryLoaded() && !h.isControllerConnected());   // pushMotorState returned before any write
	}
	CHECK(peakL > 0.0f && peakR > 0.0f);   // the shared envelope mixer ran (native computes the same values)
	CHECK(peakL <= 1.0f && peakR <= 1.0f);

	// initialize() on this platform binds nothing (native would try xinput1_4.dll, but no native TU calls it)
	CHECK(h.initialize() == false);
	CHECK(!h.isLibraryLoaded() && !h.isControllerConnected());
	h.shutdown();
	CHECK(h.getActiveEffectCount() == 0);

	printf("xinputhaptics_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
