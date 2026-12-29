// windows.h / tchar.h / lmcons.h additions for the client libraries
//. Exit 0 = pass. Runs under node.
#include <windows.h>
#include <tchar.h>
#include <lmcons.h>
#include <winver.h>
#include <imm.h>
#include <stdio.h>
#include <string.h>
#include <errno.h>
extern "C" {
#include <windows.h>   // blat includes windows.h inside extern "C"
}

static int fails;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

// stands in for clientUserInterface WasmImm32.cpp
static HIMC WINAPI fakeImmGetContext(HWND) { return 0; }
extern "C" FARPROC swg_imm32_get_proc(const char *name)
{
	return !strcmp(name, "ImmGetContext") ? reinterpret_cast<FARPROC>(fakeImmGetContext) : 0;
}

static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l) { return DefWindowProcA(h, m, w, l); }

int main()
{
	// headers
	char far *farPointer = 0; (void)farPointer;
	CHECK(max(2, 9) == 9 && min(2, 9) == 2 && isdigit('4'));
	TCHAR t[16]; _tcscpy(t, _T("Ab")); CHECK(_tcslen(t) == 2 && _tcsicmp(t, _T("aB")) == 0);
	CHECK(UNLEN == 256 && CNLEN == 15);
	VS_FIXEDFILEINFO vi; CHECK(sizeof(vi) == 52);
	CHECK(GCS_COMPATTR == 0x10 && GCS_CURSORPOS == 0x80 && SCS_SETSTR == 9 && NI_COMPOSITIONSTR == 0x15 && CPS_CANCEL == 4);
	CHECK(IMN_SETOPENSTATUS == 8 && IMN_SETCONVERSIONMODE == 6 && IMN_OPENCANDIDATE == 5 && IMN_CLOSECANDIDATE == 4 && IMN_CHANGECANDIDATE == 3 && IMN_PRIVATE == 14);
	CHECK(sizeof(CANDIDATELIST) == 28 && sizeof(HIMC) == sizeof(void *));
	CHECK(MAKELCID(MAKELANGID(LANG_CHINESE, SUBLANG_CHINESE_SIMPLIFIED), SORT_DEFAULT) == 0x0804 && MAKELANGID(LANG_KOREAN, 1) == 0x0412 && LANG_JAPANESE == 0x11);

	// wsprintf
	char w[1100];
	CHECK(wsprintfA(w, "%d|%5u|%-4x|%04X|%s|%ls|%c", -12, 7u, 255u, 0xABu, "s", L"wide", 'z') == 28 && !strcmp(w, "-12|    7|ff  |00AB|s|wide|z"));
	char longText[2000]; memset(longText, 'x', sizeof(longText)); longText[1999] = 0;
	CHECK(wsprintf(w, "%s", longText) == 1023 && strlen(w) == 1023);

	// std handles (GUI process: none), file types, OpenFile
	CHECK(GetStdHandle(STD_OUTPUT_HANDLE) == 0 && GetStdHandle(STD_INPUT_HANDLE) == 0);
	CHECK(GetStdHandle(5) == INVALID_HANDLE_VALUE);
	CreateDirectoryA("Z:\\t", 0);
	HANDLE f = CreateFileA("Z:\\t\\map.bin", GENERIC_READ | GENERIC_WRITE, 0, 0, CREATE_ALWAYS, 0, 0);
	CHECK(f != INVALID_HANDLE_VALUE && GetFileType(f) == FILE_TYPE_DISK);
	static char data[200000];
	for (int i = 0; i < (int)sizeof(data); ++i) data[i] = (char)(i * 7);
	DWORD written = 0; CHECK(WriteFile(f, data, sizeof(data), &written, 0) && written == sizeof(data));
	CHECK(GetFileType((HANDLE)0x7777) == FILE_TYPE_UNKNOWN && GetLastError() == ERROR_INVALID_HANDLE);
	OFSTRUCT of;
	CHECK(OpenFile("Z:\\t\\MAP.BIN", &of, OF_EXIST) != HFILE_ERROR && !_stricmp(of.szPathName, "Z:\\t\\map.bin"));
	CHECK(OpenFile("Z:\\t\\none.bin", &of, OF_EXIST) == HFILE_ERROR && of.nErrCode == ERROR_FILE_NOT_FOUND);

	// read-only file mapping
	HANDLE m = CreateFileMappingA(f, 0, PAGE_READONLY | SEC_COMMIT, 0, 0, 0);
	CHECK(m != 0);
	CloseHandle(f);   // the mapping keeps the file
	const char *v = (const char *)MapViewOfFile(m, FILE_MAP_READ, 0, 0, 0);
	CHECK(v && !memcmp(v, data, sizeof(data)));
	const char *v2 = (const char *)MapViewOfFile(m, FILE_MAP_READ, 0, 65536, 100);
	CHECK(v2 && !memcmp(v2, data + 65536, 100));
	CHECK(MapViewOfFile(m, FILE_MAP_READ, 0, 100, 10) == 0 && GetLastError() == ERROR_MAPPED_ALIGNMENT);
	CHECK(MapViewOfFile(m, FILE_MAP_WRITE, 0, 0, 0) == 0 && GetLastError() == ERROR_ACCESS_DENIED);
	CHECK(UnmapViewOfFile(v) && UnmapViewOfFile(v2) && !UnmapViewOfFile(v2));
	CHECK(CloseHandle(m));
	HANDLE ro = CreateFileA("Z:\\t\\map.bin", GENERIC_READ, FILE_SHARE_READ, 0, OPEN_EXISTING, 0, 0);
	CHECK(CreateFileMappingA(ro, 0, PAGE_READWRITE, 0, 0, 0) == 0);
	CloseHandle(ro);

	// heap
	int *h = (int *)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, 64);
	CHECK(h && h[15] == 0 && HeapSize(GetProcessHeap(), 0, h) >= 64 && HeapFree(GetProcessHeap(), 0, h));

	// system directory, imm32 and absent DLLs
	char sys[MAX_PATH];
	CHECK(GetSystemDirectoryA(sys, sizeof(sys)) == 19 && !strcmp(sys, "C:\\Windows\\system32"));
	CHECK(GetSystemDirectoryA(sys, 5) == 20);
	strcat(sys, "\\IMM32.DLL");
	HMODULE imm = LoadLibraryA(sys);
	CHECK(imm != 0 && GetModuleHandleA("imm32") == imm);
	CHECK(GetProcAddress(imm, "ImmGetContext") == (FARPROC)fakeImmGetContext);
	CHECK(GetProcAddress(imm, "ImmNoSuchExport") == 0 && GetLastError() == ERROR_PROC_NOT_FOUND);
	CHECK(LoadLibraryExA("imm32.dll", 0, LOAD_WITH_ALTERED_SEARCH_PATH) == imm && FreeLibrary(imm) && FreeLibrary(imm));
	CHECK(GetModuleHandleA("imm32.dll") == 0);
	// version.dll exists on every Windows (gap audit 2026-12-21): IMEManager's sequence, no version resources
	HMODULE ver = LoadLibraryA("C:\\Windows\\system32\\version.dll");
	CHECK(ver != 0 && GetModuleHandleA("version.dll") == ver && LoadLibraryExA("VERSION", 0, 0) == ver);
	typedef DWORD (WINAPI *SizeFn)(LPCSTR, LPDWORD);
	typedef BOOL (WINAPI *InfoFn)(LPCSTR, DWORD, DWORD, LPVOID);
	typedef BOOL (WINAPI *QueryFn)(const LPVOID, LPCSTR, LPVOID *, PUINT);
	SizeFn verSize = (SizeFn)GetProcAddress(ver, "GetFileVersionInfoSizeA");
	InfoFn verInfo = (InfoFn)GetProcAddress(ver, "GetFileVersionInfoA");
	QueryFn verQuery = (QueryFn)GetProcAddress(ver, "VerQueryValueA");
	CHECK(verSize && verInfo && verQuery && GetProcAddress(ver, "VerFindFileA") == 0 && GetLastError() == ERROR_PROC_NOT_FOUND);
	DWORD verHandle = 7;
	CHECK(verSize("C:\\Windows\\system32\\TINTLGNT.IME", &verHandle) == 0 && verHandle == 0 && GetLastError() == ERROR_FILE_NOT_FOUND);
	char verBlock[16]; LPVOID verData = verBlock; UINT verLength = 5;
	CHECK(!verInfo("C:\\Windows\\system32\\TINTLGNT.IME", 0, sizeof(verBlock), verBlock) && GetLastError() == ERROR_FILE_NOT_FOUND);
	CHECK(!verQuery(verBlock, "\\", &verData, &verLength) && verData == 0 && verLength == 0);
	CHECK(FreeLibrary(ver) && FreeLibrary(ver) && GetModuleHandleA("version.dll") == 0 && !FreeLibrary(ver));
	CHECK(LoadLibraryA("VTuneAPI") == 0);

	// CompareString, CharNext
	CHECK(CompareStringA(MAKELCID(MAKELANGID(LANG_ENGLISH, SUBLANG_ENGLISH_US), SORT_DEFAULT), NORM_IGNORECASE, "Hello\xC9", -1, "hELLO\xE9", -1) == CSTR_EQUAL);
	CHECK(CompareStringA(LOCALE_USER_DEFAULT, 0, "abc", -1, "abd", -1) == CSTR_LESS_THAN && CompareStringA(LOCALE_USER_DEFAULT, 0, "abc", 2, "ab", -1) == CSTR_EQUAL);
	CHECK(CompareStringA(LOCALE_USER_DEFAULT, 0x40000000, "a", -1, "a", -1) == 0 && GetLastError() == ERROR_INVALID_FLAGS);
	const char *text = "ab";
	CHECK(CharNextA(text) == text + 1 && CharNextA(text + 2) == text + 2 && CharPrev(text, text + 1) == text);

	// time zone
	TIME_ZONE_INFORMATION tz;
	DWORD const id = GetTimeZoneInformation(&tz);
	CHECK(id == TIME_ZONE_ID_UNKNOWN || id == TIME_ZONE_ID_STANDARD || id == TIME_ZONE_ID_DAYLIGHT);
	CHECK(tz.Bias >= -14 * 60 && tz.Bias <= 12 * 60);
	fprintf(stderr, "time zone: id %lu bias %ld daylight bias %ld, DST starts month %u week %u\n", (unsigned long)id, (long)tz.Bias, (long)tz.DaylightBias, tz.DaylightDate.wMonth, tz.DaylightDate.wDay);

	// registry RegGetValue
	HKEY k;
	CHECK(RegCreateKeyExA(HKEY_CURRENT_USER, "Software\\Test", 0, 0, 0, KEY_ALL_ACCESS, 0, &k, 0) == ERROR_SUCCESS);
	DWORD dv = 1234; CHECK(RegSetValueExA(k, "d", 0, REG_DWORD, (BYTE *)&dv, 4) == ERROR_SUCCESS);
	CHECK(RegSetValueExA(k, "s", 0, REG_SZ, (const BYTE *)"str", 3) == ERROR_SUCCESS);   // stored without terminator
	RegCloseKey(k);
	DWORD type = 0, out = 0, size = 4;
	CHECK(RegGetValueA(HKEY_CURRENT_USER, "Software\\Test", "d", RRF_RT_ANY, &type, &out, &size) == ERROR_SUCCESS && type == REG_DWORD && out == 1234);
	size = 4; CHECK(RegGetValueA(HKEY_CURRENT_USER, "Software\\Test", "d", RRF_RT_REG_SZ, &type, &out, &size) == ERROR_UNSUPPORTED_TYPE);
	char sv[8]; size = sizeof(sv);
	CHECK(RegGetValueA(HKEY_CURRENT_USER, "Software\\Test", "s", RRF_RT_REG_SZ, 0, sv, &size) == ERROR_SUCCESS && !strcmp(sv, "str") && size == 4);
	size = 4; CHECK(RegGetValueA(HKEY_CURRENT_USER, "Software\\Nope", "d", RRF_RT_ANY, 0, &out, &size) == ERROR_FILE_NOT_FOUND);

	// windows: class name, window info, caret, metrics, keybd_event
	WNDCLASSEXA wc; memset(&wc, 0, sizeof(wc)); wc.cbSize = sizeof(wc); wc.lpfnWndProc = proc; wc.lpszClassName = "TestClass";
	CHECK(RegisterClassExA(&wc) != 0);
	HWND hwnd = CreateWindowExA(0, "TestClass", "t", WS_OVERLAPPEDWINDOW, 10, 20, 300, 200, 0, 0, 0, 0);
	CHECK(hwnd != 0);
	char cn[6]; CHECK(GetClassNameA(hwnd, cn, sizeof(cn)) == 5 && !strcmp(cn, "TestC"));
	WINDOWINFO wi; wi.cbSize = sizeof(wi);
	CHECK(GetWindowInfo(hwnd, &wi) && wi.rcWindow.left == 10 && wi.rcClient.left > wi.rcWindow.left && (wi.dwStyle & WS_CAPTION) == WS_CAPTION && wi.cxWindowBorders == 8);
	CHECK(GetCaretBlinkTime() == 530 && GetSystemMetrics(SM_CXMINTRACK) == 136 && GetSystemMetrics(SM_CYMINTRACK) == 39);
	ShowWindow(hwnd, SW_SHOW);
	SetActiveWindow(hwnd);
	SetFocus(hwnd);
	MSG msg;
	while (PeekMessageA(&msg, 0, 0, 0, PM_REMOVE)) DispatchMessageA(&msg);
	keybd_event('A', 0, 0, 0);
	keybd_event('A', 0, KEYEVENTF_KEYUP, 0);
	int keyDown = 0, keyUp = 0, ch = 0;
	while (PeekMessageA(&msg, 0, 0, 0, PM_REMOVE))
	{
		if (msg.message == WM_KEYDOWN && msg.wParam == 'A') { ++keyDown; CHECK(((msg.lParam >> 16) & 0xFF) == 0x1E); }
		if (msg.message == WM_KEYUP && msg.wParam == 'A') ++keyUp;
		if (msg.message == WM_CHAR) { ch = (int)msg.wParam; }
		TranslateMessage(&msg);
		DispatchMessageA(&msg);
	}
	CHECK(keyDown == 1 && keyUp == 1 && ch == 'a');
	CHECK(!(GetAsyncKeyState('A') & 0x8000));
	DestroyWindow(hwnd);

	// GDI (gdi32 subset, Win32Gdi.cpp): memory DC with Windows' defaults; null DC rejected; MulDiv, secure CRT,
	// extern "C" include of windows.h templates
	HDC mdc = CreateCompatibleDC(0); CHECK(mdc != 0);
	void *bits = 0; BITMAPINFO bi; memset(&bi, 0, sizeof(bi));
	bi.bmiHeader.biSize = sizeof(bi.bmiHeader); bi.bmiHeader.biWidth = 160; bi.bmiHeader.biHeight = -43; bi.bmiHeader.biPlanes = 1;
	bi.bmiHeader.biBitCount = 8; bi.bmiHeader.biCompression = BI_RGB;
	HBITMAP dib = CreateDIBSection(mdc, &bi, DIB_RGB_COLORS, &bits, 0, 0); CHECK(dib != 0 && bits != 0);
	HGDIOBJ old = SelectObject(mdc, dib); BITMAP bm; memset(&bm, 0, sizeof(bm));   // a new memory DC holds a 1x1 monochrome bitmap
	CHECK(old != 0 && GetObject(old, sizeof(bm), &bm) == sizeof(bm) && bm.bmWidth == 1 && bm.bmHeight == 1 && bm.bmBitsPixel == 1);
	CHECK(SelectObject(mdc, old) == dib);
	LOGFONT lf; memset(&lf, 0, sizeof(lf)); CHECK(GetObject(GetStockObject(DEFAULT_GUI_FONT), sizeof(lf), &lf) == sizeof(lf));
	HFONT font = CreateFontIndirect(&lf); CHECK(font != 0);
	CHECK(DeleteObject(font) && DeleteObject(dib) && DeleteDC(mdc));
	SetLastError(0); CHECK(SetTextColor(0, RGB(1, 2, 3)) == CLR_INVALID && GetLastError() == ERROR_INVALID_HANDLE);
	CHECK(MulDiv(10, 3, 4) == 8 && MulDiv(-10, 3, 4) == -8 && MulDiv(9, 96, 72) == 12 && MulDiv(1, 2, 0) == -1 && MulDiv(0x7FFFFFFF, 2, 1) == -1);
	char small[4];
	CHECK(strcpy_s(small, sizeof(small), "abc") == 0 && !strcmp(small, "abc") && strcpy_s(small, sizeof(small), "abcd") == ERANGE && small[0] == 0);
	CHECK(strncpy_s(small, sizeof(small), "abcdef", _TRUNCATE) == 80 && !strcmp(small, "abc"));
	CHECK(LoadStringA(0, 1, small, 4) == 0 && small[0] == 0);

	fprintf(stderr, "win32add_test %s (%d failures)\n", fails ? "FAILED" : "passed", fails);
	return fails ? 1 : 0;
}
