// Emscripten platform layer (client-libraries worker): compiles the native TU.
// Listed in this library's vcxproj (ClCompile ../../../../../../nextgen/GameFeelNextGen/XInputHaptics.cpp).
#include "../../../../../../nextgen/GameFeelNextGen/XInputHaptics.cpp"

// Controller vibration in the browser: an option of its own ([ClientGame] controllerVibration, off by default), and the
// way from the mixed motor levels to the page's vibration module (public/native/haptics.mjs, Module.SWGHAPTICS).
// While the option is off nothing is mixed and nothing is sent. Without a controller the page does nothing.
#include "clientObject/FirstClientObject.h"
#include "sharedUtility/LocalMachineOptionManager.h"
#include "../../../../../../nextgen/Wave3Integration/GameFeelNextGenWire.h"

#include <emscripten.h>

namespace
{
	bool   s_vibration = false;
	double s_sentAt = 0.0;
	float  s_sent = 0.0f;
	float const cms_rise = 0.15f;        // a clearly stronger level (a new hit) goes out at once
	double const cms_spacing = 50.0;     // otherwise one message in 50 ms
	int const cms_piece = 150;           // ms; a lost "stop", a hidden tab or a stalled game ends by itself

	void apply()
	{
		swg::nextgen::gamefeel::XInputHaptics & haptics = swg::nextgen::wave3::GameFeelNextGenWireBridge::instance().getHaptics();
		if (s_vibration)
			haptics.initialize();
		haptics.setEnabled(s_vibration);
		if (!s_vibration)
			haptics.shutdown();
	}
}

// Returns false when the message was held back.
bool swgBrowserRumble(float const strong, float const weak, bool const stop)
{
	double const now = emscripten_get_now();
	float const level = strong > weak ? strong : weak;
	if (!stop && now - s_sentAt < cms_spacing && level < s_sent + cms_rise)
		return false;
	s_sentAt = now;
	s_sent = stop ? 0.0f : level;
	// Asynchronous: the game never waits for the page.
	MAIN_THREAD_ASYNC_EM_ASM ({ var h = Module["SWGHAPTICS"]; if (h) h.rumble(null, $0, $1, $2); },
		static_cast<double>(stop ? 0.0f : weak), static_cast<double>(stop ? 0.0f : strong), stop ? 0 : cms_piece);
	return true;
}

bool swgGetControllerVibration()
{
	return s_vibration;
}

void swgSetControllerVibration(bool const enabled)
{
	s_vibration = enabled;
	apply();
}

void swgInstallControllerVibration()
{
	LocalMachineOptionManager::registerOption(s_vibration, "ClientGame", "controllerVibration");
	apply();
}
