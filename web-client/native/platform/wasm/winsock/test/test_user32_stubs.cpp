// test_user32_stubs.cpp (shared-libs worker, TEST ONLY): weak stand-ins for user32 functions that
// sharedFoundation/sharedDebug objects reference but the win32 layer has not built yet. Not reached
// by the tests; each aborts if called. Never linked into the client.
#include <windows.h>
#include <stdlib.h>
extern "C" {
__attribute__((weak)) BOOL OpenClipboard(HWND) { abort(); }
__attribute__((weak)) BOOL CloseClipboard() { abort(); }
__attribute__((weak)) BOOL EmptyClipboard() { abort(); }
__attribute__((weak)) HANDLE SetClipboardData(UINT, HANDLE) { abort(); }
__attribute__((weak)) int MessageBoxA(HWND, LPCSTR, LPCSTR, UINT) { abort(); }
}
