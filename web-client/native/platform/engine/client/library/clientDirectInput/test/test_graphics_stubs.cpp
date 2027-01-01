// Test-only stand-ins for the graphics side (Codex). Weak, so a test linked
// with the real graphics library uses the real ones. Not part of the client.
extern "C"
{
	int g_testDisplayModeCalls = 0;

	__attribute__((weak)) void swg_graphics_display_mode_changed(void) { ++g_testDisplayModeCalls; }
}

// PlatformGlue.cpp needs the STLport build flags; the test links Win32User.cpp
// without it, so its one PlatformGlue dependency gets a weak test stand-in.
#include <strings.h>
__attribute__((weak)) int _stricmp(const char *a, const char *b) { return strcasecmp(a, b); }

// Win32User.cpp references swg_win32_js_attach weakly; a weak undefined import
// is not resolved from --js-library, so without a strong reference the win32
// DOM listeners are never attached (found 2026-12-21; reported to the win32
// owner). The test makes one strong reference so the real win32 JS runs.
extern "C" void swg_win32_js_attach();
extern "C" void (*volatile g_testForceWin32Attach)() = &swg_win32_js_attach;
