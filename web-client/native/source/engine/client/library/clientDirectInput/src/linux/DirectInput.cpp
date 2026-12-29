// Emscripten platform layer: compiles the native win32 translation unit
// byte-for-byte (clientDirectInput/src/win32/DirectInput.cpp is unchanged).
#include "../win32/DirectInput.cpp"

// ======================================================================
// R2-INP-07: natively an attached stick is found by DirectInput::install. A browser hides a pad from the page until
// the player presses something on it, which is after install, so the first time a pad shows up it is added then, with
// the settings install gives a stick. This runs from the client's message pump (a WM_TIMER with a callback, which
// DispatchMessage calls), never inside DirectInput::update, which iterates the device list.

namespace DirectInputNamespace
{
	void CALLBACK padAppeared(HWND, UINT, UINT_PTR, DWORD)
	{
		if (!ms_installed || !ms_directInput)
			return;
		int const first = ms_numberOfJoysticksAvailable;
		DirectInput::reaquireJoystick();
		for (int i = first; i < ms_numberOfJoysticksAvailable; ++i)
			if (DirectInput::isJoystickAvailable(i))
			{
				// as DirectInput::install
				DirectInput::setJoystickTranslationRange(i, 0.0f, 1.0f, false, 0.0f, 1.0f, false, 0.0f, 1.0f, false);
				DirectInput::setJoystickTranslationDeadZone(i, 10.0f, 10.0f, 10.0f);
				DirectInput::setJoystickTranslationSaturation(i, 90.0f, 90.0f, 90.0f);
				DirectInput::setJoystickRotationRange(i, 0.0f, 1.0f, false, 0.0f, 1.0f, false, 0.0f, 1.0f, false);
				DirectInput::setJoystickRotationDeadZone(i, 10.0f, 10.0f, 10.0f);
				DirectInput::setJoystickRotationSaturation(i, 90.0f, 90.0f, 90.0f);
				DirectInput::setJoystickSliderRange(i, 0, 0.5, 0.5, true);
			}
	}
}

// main thread (dinput_web.cpp swg_dinput_web_pad_connect)
extern "C" void swg_dinput_pad_appeared(void)
{
	if (DirectInputNamespace::ms_installed)
		PostMessageA(DirectInputNamespace::ms_window, WM_TIMER, 0x53574750, reinterpret_cast<LPARAM>(DirectInputNamespace::padAppeared));
}
