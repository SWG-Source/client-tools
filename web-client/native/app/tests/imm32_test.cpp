// imm32_test.cpp: the direct wasm64 test of clientUserInterface WasmImm32.cpp.
// run-wasm64.sh links the set's tree copy of WasmImm32.cpp into this test (no stand-in swg_imm32_get_proc),
// and the test reaches imm32 exactly as native IMEManager.cpp InitializeImm does (IMEManager.cpp:419-458):
// LoadLibraryA("<system dir>\imm32.dll") + GetProcAddress for each of the 19 names, then calls through those
// pointers, with the win32 layer's input context (Win32User.cpp) and the fake DOM of win32input_test
// (win32input_dom.js: SWG_IME page, composition events, candidate source).
//
// Per export, the native imm32 semantics checked (Windows SDK imm.h / ImmXxx documentation, as IMEManager uses
// them; IMEManager.cpp line numbers from the reference source):
//   ImmGetContext/ImmReleaseContext/ImmAssociateContext: the window's context; NULL for a window without one;
//     associate returns the previous context and NULL disables the IME for the window.
//   ImmGetCompositionStringW: GCS_COMPSTR/RESULTSTR byte counts, GCS_COMPATTR one byte per character,
//     GCS_CURSORPOS in characters, NULL/0 buffer -> size needed (IMEManager.cpp:775-812).
//   ImmSetCompositionStringW(SCS_SETSTR): sets the composition the client reads back (IMEManager.cpp:926).
//   ImmGet/SetOpenStatus: IMN_SETOPENSTATUS only on a change.  ImmGet/SetConversionStatus: round trip.
//   ImmNotifyIME: NI_COMPOSITIONSTR CPS_COMPLETE (result = the composition, then WM_IME_ENDCOMPOSITION) and
//     CPS_CANCEL (WM_IME_COMPOSITION lParam 0, WM_IME_ENDCOMPOSITION; IMEManager.cpp:749);
//     NI_SELECTCANDIDATESTR / NI_SETCANDIDATE_PAGESTART / PAGESIZE (IMN_CHANGECANDIDATE), NI_CLOSECANDIDATE
//     (IMN_CLOSECANDIDATE), NI_OPENCANDIDATE; each fails without an open list or for an out-of-range value.
//   ImmGetCandidateListW: CANDIDATELIST layout (IMEManager.cpp:835-845 reads it so).
//   ImmIsIME: TRUE with an IME layout, FALSE without (IMEManager.cpp:566).
//   The 7 "not available from a browser" exports, as for an IME without them: ImmGetIMEFileNameA -> 0 and an
//     empty name (IMEManager.cpp:536/672 then loads no reading-window DLL), ImmGetDefaultIMEWnd -> NULL,
//     ImmLockIMCC -> NULL, ImmUnlockIMC/ImmUnlockIMCC -> FALSE, ImmSimulateHotKey -> FALSE, ImmGetVirtualKey -> 0.
// Exit 0 = pass. Last line: "imm32_test: N checks, M failures (19 exports)".
#include <windows.h>
#include <emscripten.h>
#include <emscripten/threading.h>
#include <stdio.h>
#include <string.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

extern "C" void swg_win32_input_ime_available(int available);   // Win32User.cpp: the page's SWG_IME report

// IMEManager.cpp:126-149 pointer types
static BOOL   (WINAPI *pImmUnlockIMC)(HIMC);
static LPVOID (WINAPI *pImmLockIMCC)(HIMCC);
static BOOL   (WINAPI *pImmUnlockIMCC)(HIMCC);
static LONG   (WINAPI *pImmGetCompositionStringW)(HIMC, DWORD, LPVOID, DWORD);
static BOOL   (WINAPI *pImmSetCompositionStringW)(HIMC, DWORD, LPVOID, DWORD, LPVOID, DWORD);
static DWORD  (WINAPI *pImmGetCandidateListW)(HIMC, DWORD, LPCANDIDATELIST, DWORD);
static HIMC   (WINAPI *pImmGetContext)(HWND);
static BOOL   (WINAPI *pImmReleaseContext)(HWND, HIMC);
static HIMC   (WINAPI *pImmAssociateContext)(HWND, HIMC);
static BOOL   (WINAPI *pImmGetOpenStatus)(HIMC);
static BOOL   (WINAPI *pImmSetOpenStatus)(HIMC, BOOL);
static BOOL   (WINAPI *pImmGetConversionStatus)(HIMC, LPDWORD, LPDWORD);
static HWND   (WINAPI *pImmGetDefaultIMEWnd)(HWND);
static UINT   (WINAPI *pImmGetIMEFileNameA)(HKL, LPSTR, UINT);
static UINT   (WINAPI *pImmGetVirtualKey)(HWND);
static BOOL   (WINAPI *pImmNotifyIME)(HIMC, DWORD, DWORD, DWORD);
static BOOL   (WINAPI *pImmSetConversionStatus)(HIMC, DWORD, DWORD);
static BOOL   (WINAPI *pImmSimulateHotKey)(HWND, DWORD);
static BOOL   (WINAPI *pImmIsIME)(HKL);

static int js(char const *code)
{
	return MAIN_THREAD_EM_ASM_INT({ return eval(UTF8ToString($0)) | 0; }, code);
}

static void waitJs(char const *expr, int ms)
{
	for (int i = 0; i < ms && !js(expr); ++i)
		emscripten_thread_sleep(1);
}

// ---------------------------------------------------------------- the client's IME hook, through the pointers
struct Rec { UINT m; WPARAM w; LPARAM l; };
static Rec s_rec[256];
static int s_count;
static unsigned short s_comp[64], s_result[64];
static int s_compLength = -1, s_resultLength = -1, s_cursor = -1;
static DWORD s_candCount, s_candSelection, s_candPageStart, s_candPageSize;
static unsigned short s_cand1[16];

static void readCandidates(HWND h)
{
	// IMEManager.cpp:835-845
	HIMC const c = pImmGetContext(h);
	DWORD const need = pImmGetCandidateListW(c, 0, 0, 0);
	static char buffer[1024];
	if (need && need <= sizeof(buffer) && pImmGetCandidateListW(c, 0, reinterpret_cast<LPCANDIDATELIST>(buffer), need) == need)
	{
		CANDIDATELIST const *const l = reinterpret_cast<CANDIDATELIST const *>(buffer);
		CHECK(l->dwSize == need && l->dwStyle == IME_CAND_READ);
		s_candCount = l->dwCount; s_candSelection = l->dwSelection; s_candPageStart = l->dwPageStart; s_candPageSize = l->dwPageSize;
		CHECK(l->dwCount >= 2 && l->dwOffset[0] >= sizeof(CANDIDATELIST) && l->dwOffset[1] > l->dwOffset[0] && l->dwOffset[1] < need);
		if (l->dwCount >= 2)
			memcpy(s_cand1, buffer + l->dwOffset[1], sizeof(s_cand1) - 2);
	}
	pImmReleaseContext(h, c);
}

static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l)
{
	if (s_count < 256 && (m == WM_IME_STARTCOMPOSITION || m == WM_IME_COMPOSITION || m == WM_IME_ENDCOMPOSITION || m == WM_IME_NOTIFY))
	{
		s_rec[s_count].m = m; s_rec[s_count].w = w; s_rec[s_count].l = l; ++s_count;
	}
	if (m == WM_IME_COMPOSITION)
	{
		// IMEManager.cpp:760-818
		HIMC const c = pImmGetContext(h);
		if (l & GCS_RESULTSTR)
			s_resultLength = static_cast<int>(pImmGetCompositionStringW(c, GCS_RESULTSTR, s_result, sizeof(s_result)) / 2);
		if (l & GCS_COMPSTR)
			s_compLength = static_cast<int>(pImmGetCompositionStringW(c, GCS_COMPSTR, s_comp, sizeof(s_comp)) / 2);
		s_cursor = pImmGetCompositionStringW(c, GCS_CURSORPOS, 0, 0);
		pImmReleaseContext(h, c);
		return 0;
	}
	if (m == WM_IME_NOTIFY && (w == IMN_OPENCANDIDATE || w == IMN_CHANGECANDIDATE))
	{
		readCandidates(h);
		return 0;
	}
	if (m == WM_IME_NOTIFY && w == IMN_CLOSECANDIDATE)
	{
		s_candCount = 0;
		return 0;
	}
	if (m == WM_IME_STARTCOMPOSITION || m == WM_IME_ENDCOMPOSITION || m == WM_IME_NOTIFY)
		return 0;
	return DefWindowProcA(h, m, w, l);
}

static void pump()
{
	MSG msg;
	while (PeekMessageA(&msg, 0, 0, 0, PM_REMOVE))
	{
		TranslateMessage(&msg);
		DispatchMessageA(&msg);
	}
}

static void reset() { pump(); s_count = 0; }

static int find(UINT m, WPARAM w, int from = 0)
{
	for (int i = from; i < s_count; ++i)
		if (s_rec[i].m == m && s_rec[i].w == w)
			return i;
	return -1;
}

static int findM(UINT m, int from = 0)
{
	for (int i = from; i < s_count; ++i)
		if (s_rec[i].m == m)
			return i;
	return -1;
}

static int countOf(UINT m)
{
	int n = 0;
	for (int i = 0; i < s_count; ++i)
		n += s_rec[i].m == m;
	return n;
}

// ---------------------------------------------------------------- module and exports
static HMODULE s_imm;
static int s_resolved;

template <typename T> static void resolve(T &p, char const *name)
{
	p = reinterpret_cast<T>(GetProcAddress(s_imm, name));
	CHECK(p != 0);
	s_resolved += p != 0;
}

static void module()
{
	// IMEManager.cpp:419-458: GetSystemDirectoryA + "\imm32.dll", then GETPROCADDRESS per name
	char path[MAX_PATH + 16];
	UINT const n = GetSystemDirectoryA(path, MAX_PATH);
	CHECK(n > 0 && n < MAX_PATH);
	strcat(path, "\\imm32.dll");
	s_imm = LoadLibraryA(path);
	CHECK(s_imm != 0);
#define R(name) resolve(p##name, #name)
	R(ImmUnlockIMC); R(ImmLockIMCC); R(ImmUnlockIMCC); R(ImmGetCompositionStringW); R(ImmSetCompositionStringW);
	R(ImmGetCandidateListW); R(ImmGetContext); R(ImmReleaseContext); R(ImmAssociateContext); R(ImmGetOpenStatus);
	R(ImmSetOpenStatus); R(ImmGetConversionStatus); R(ImmGetDefaultIMEWnd); R(ImmGetIMEFileNameA); R(ImmGetVirtualKey);
	R(ImmNotifyIME); R(ImmSetConversionStatus); R(ImmSimulateHotKey); R(ImmIsIME);
#undef R
	CHECK(s_resolved == 19);
	// names imm32 does not export here (IMEManager.cpp:438/442 keep ImmLockIMC / ImmDisableTextFrameService
	// commented out) and an ordinal: GetProcAddress fails, as for a missing export
	CHECK(GetProcAddress(s_imm, "ImmLockIMC") == 0 && GetProcAddress(s_imm, "ImmDisableTextFrameService") == 0);
	CHECK(GetProcAddress(s_imm, "ImmGetContextX") == 0 && GetProcAddress(s_imm, MAKEINTRESOURCEA(1)) == 0);
	// the module is the same handle by name while loaded
	CHECK(GetModuleHandleA("imm32.dll") == s_imm);
}

static void notAvailable(HWND hwnd, HKL hkl)
{
	// the 7 exports a browser cannot provide, answered as for an IME without them
	char name[64];
	memset(name, 'x', sizeof(name));
	CHECK(pImmGetIMEFileNameA(hkl, name, sizeof(name) - 1) == 0 && name[0] == '\0');   // IMEManager.cpp:536
	CHECK(pImmGetIMEFileNameA(hkl, 0, 0) == 0);
	CHECK(pImmGetDefaultIMEWnd(hwnd) == 0);
	CHECK(pImmLockIMCC(reinterpret_cast<HIMCC>(0x1234)) == 0);
	CHECK(pImmUnlockIMCC(reinterpret_cast<HIMCC>(0x1234)) == FALSE);
	CHECK(pImmUnlockIMC(pImmGetContext(hwnd)) == FALSE);
	CHECK(pImmSimulateHotKey(hwnd, 0x30 /* IME_JHOTKEY_CLOSE_OPEN */) == FALSE);
	CHECK(pImmGetVirtualKey(hwnd) == 0);
}

static void contexts(HWND hwnd, HWND other, HKL hkl)
{
	HIMC const ctx = pImmGetContext(hwnd);
	CHECK(ctx != 0 && pImmIsIME(hkl) == TRUE);
	CHECK(pImmReleaseContext(hwnd, ctx) == TRUE);
	CHECK(pImmGetContext(other) == ctx);   // one input context for the thread's windows (the default IMC)
	// ImmAssociateContext: previous context back, NULL disables, restoring gives back NULL
	CHECK(pImmAssociateContext(other, 0) == ctx && pImmGetContext(other) == 0);
	CHECK(pImmAssociateContext(other, ctx) == 0 && pImmGetContext(other) == ctx);
	CHECK(pImmAssociateContext(0, ctx) == 0);   // no window
	// open status: IMN_SETOPENSTATUS only on a change
	CHECK(pImmGetOpenStatus(ctx) == TRUE);
	reset();
	CHECK(pImmSetOpenStatus(ctx, TRUE) == TRUE);
	pump();
	CHECK(find(WM_IME_NOTIFY, IMN_SETOPENSTATUS) < 0);
	CHECK(pImmSetOpenStatus(ctx, FALSE) == TRUE && pImmGetOpenStatus(ctx) == FALSE);
	pump();
	CHECK(find(WM_IME_NOTIFY, IMN_SETOPENSTATUS) >= 0);
	// a closed IME reports alphanumeric conversion
	DWORD cm = 0xFFFF, sm = 0xFFFF;
	CHECK(pImmGetConversionStatus(ctx, &cm, &sm) == TRUE && cm == IME_CMODE_ALPHANUMERIC);
	CHECK(pImmSetOpenStatus(ctx, TRUE) == TRUE && pImmGetOpenStatus(ctx) == TRUE);
	pump();
	// conversion status round trip (and NULL out-pointers are allowed)
	CHECK(pImmSetConversionStatus(ctx, IME_CMODE_NATIVE | IME_CMODE_FULLSHAPE, 0x0008 /* IME_SMODE_PHRASEPREDICT */) == TRUE);
	CHECK(pImmGetConversionStatus(ctx, &cm, &sm) == TRUE && cm == (IME_CMODE_NATIVE | IME_CMODE_FULLSHAPE) && sm == 0x0008);
	CHECK(pImmGetConversionStatus(ctx, 0, 0) == TRUE);
	// a context that is not the system's: every call fails
	HIMC const bogus = reinterpret_cast<HIMC>(0x5150);
	DWORD n = 0;
	CHECK(pImmGetOpenStatus(bogus) == FALSE && pImmSetOpenStatus(bogus, TRUE) == FALSE);
	CHECK(pImmGetConversionStatus(bogus, &n, &n) == FALSE && pImmSetConversionStatus(bogus, 0, 0) == FALSE);
	CHECK(pImmNotifyIME(bogus, NI_COMPOSITIONSTR, CPS_CANCEL, 0) == FALSE && pImmGetCandidateListW(bogus, 0, 0, 0) == 0);
	CHECK(pImmGetCompositionStringW(bogus, GCS_COMPSTR, 0, 0) < 0);   // IMM_ERROR_GENERAL
	CHECK(pImmAssociateContext(hwnd, bogus) == 0 && pImmGetContext(hwnd) == ctx);
	reset();
}

static void composition(HWND hwnd)
{
	HIMC const ctx = pImmGetContext(hwnd);
	// a page composition, read through ImmGetCompositionStringW as IMEManager does
	reset();
	js("swgT.comp('compositionstart', ''); swgT.comp('compositionupdate', swgT.s.ni); swgT.comp('compositionupdate', swgT.s.nihon)");
	pump();
	CHECK(find(WM_IME_STARTCOMPOSITION, 0) >= 0 && countOf(WM_IME_COMPOSITION) == 2);
	CHECK(s_compLength == 2 && s_comp[0] == 0x65E5 && s_comp[1] == 0x672C && s_cursor == 2);
	CHECK(pImmGetCompositionStringW(ctx, GCS_COMPSTR, 0, 0) == 4);   // bytes
	unsigned short two[1] = { 0 };
	CHECK(pImmGetCompositionStringW(ctx, GCS_COMPSTR, two, sizeof(two)) == 2 && two[0] == 0x65E5);   // truncated copy
	BYTE attr[8];
	CHECK(pImmGetCompositionStringW(ctx, GCS_COMPATTR, attr, sizeof(attr)) == 2 && attr[0] == ATTR_INPUT && attr[1] == ATTR_INPUT);
	CHECK(pImmGetCompositionStringW(ctx, GCS_COMPCLAUSE, 0, 0) == 0 && pImmGetCompositionStringW(ctx, GCS_COMPREADSTR, 0, 0) == 0);

	// candidates from the page: open, select, page start/size, close (ImmNotifyIME NI_*)
	CHECK(pImmGetCandidateListW(ctx, 0, 0, 0) == 0);
	CHECK(pImmNotifyIME(ctx, NI_SELECTCANDIDATESTR, 0, 0) == FALSE && pImmNotifyIME(ctx, NI_CLOSECANDIDATE, 0, 0) == FALSE);
	CHECK(pImmNotifyIME(ctx, NI_OPENCANDIDATE, 0, 0) == FALSE);
	reset();
	js("SWGWIN32.imeCandidates(swgT.s.cands, 0)");
	pump();
	CHECK(find(WM_IME_NOTIFY, IMN_OPENCANDIDATE) >= 0 && s_candCount == 3 && s_candSelection == 0 && s_cand1[0] == 0x4E8C);
	CHECK(pImmNotifyIME(ctx, NI_OPENCANDIDATE, 0, 0) == TRUE && pImmNotifyIME(ctx, NI_OPENCANDIDATE, 1, 0) == FALSE);
	char small[8];
	CHECK(pImmGetCandidateListW(ctx, 0, reinterpret_cast<LPCANDIDATELIST>(small), sizeof(small)) == 0);
	CHECK(pImmGetCandidateListW(ctx, 1, 0, 0) == 0);
	reset();
	CHECK(pImmNotifyIME(ctx, NI_SELECTCANDIDATESTR, 0, 2) == TRUE);
	CHECK(pImmNotifyIME(ctx, NI_SELECTCANDIDATESTR, 0, 3) == FALSE && pImmNotifyIME(ctx, NI_SELECTCANDIDATESTR, 1, 0) == FALSE);
	pump();
	CHECK(find(WM_IME_NOTIFY, IMN_CHANGECANDIDATE) >= 0 && s_candSelection == 2);
	reset();
	CHECK(pImmNotifyIME(ctx, NI_SETCANDIDATE_PAGESTART, 0, 1) == TRUE && pImmNotifyIME(ctx, NI_SETCANDIDATE_PAGESTART, 0, 3) == FALSE);
	CHECK(pImmNotifyIME(ctx, NI_SETCANDIDATE_PAGESIZE, 0, 5) == TRUE && pImmNotifyIME(ctx, NI_SETCANDIDATE_PAGESIZE, 0, 0) == FALSE);
	pump();
	CHECK(countOf(WM_IME_NOTIFY) == 2 && s_candPageStart == 1 && s_candPageSize == 5);
	reset();
	CHECK(pImmNotifyIME(ctx, NI_CLOSECANDIDATE, 0, 0) == TRUE);
	pump();
	CHECK(find(WM_IME_NOTIFY, IMN_CLOSECANDIDATE) >= 0 && s_candCount == 0 && pImmGetCandidateListW(ctx, 0, 0, 0) == 0);
	CHECK(pImmNotifyIME(ctx, NI_CLOSECANDIDATE, 0, 0) == FALSE);
	CHECK(pImmNotifyIME(ctx, 0x7777, 0, 0) == FALSE);   // an unknown action

	// NI_COMPOSITIONSTR CPS_COMPLETE: the composition becomes the result, then WM_IME_ENDCOMPOSITION
	reset();
	s_resultLength = -1;
	CHECK(pImmNotifyIME(ctx, NI_COMPOSITIONSTR, CPS_COMPLETE, 0) == TRUE);
	pump();
	int const r = findM(WM_IME_COMPOSITION), e = find(WM_IME_ENDCOMPOSITION, 0);
	CHECK(r >= 0 && (s_rec[r].l & GCS_RESULTSTR) && e > r);
	CHECK(s_resultLength == 2 && s_result[0] == 0x65E5 && s_result[1] == 0x672C);
	CHECK(pImmGetCompositionStringW(ctx, GCS_RESULTSTR, 0, 0) == 4 && pImmGetCompositionStringW(ctx, GCS_COMPSTR, 0, 0) == 0);
	// the browser's own commit after the completion is not delivered twice
	s_resultLength = -1;
	js("swgT.comp('compositionend', swgT.s.nihon)");
	pump();
	CHECK(s_resultLength == -1 && countOf(WM_IME_ENDCOMPOSITION) == 1);
	// with no composition: nothing to complete, no messages
	reset();
	CHECK(pImmNotifyIME(ctx, NI_COMPOSITIONSTR, CPS_COMPLETE, 0) == TRUE);
	pump();
	CHECK(s_count == 0);

	// NI_COMPOSITIONSTR CPS_CANCEL (IMEManager::ResetCompositionString, IMEManager.cpp:749)
	reset();
	js("swgT.comp('compositionstart', ''); swgT.comp('compositionupdate', 'ab')");
	pump();
	reset();
	CHECK(pImmNotifyIME(ctx, NI_COMPOSITIONSTR, CPS_CANCEL, 0) == TRUE);
	pump();
	int const z = findM(WM_IME_COMPOSITION);
	CHECK(z >= 0 && s_rec[z].l == 0 && find(WM_IME_ENDCOMPOSITION, 0) > z);
	CHECK(pImmGetCompositionStringW(ctx, GCS_COMPSTR, 0, 0) == 0);
	js("swgT.comp('compositionend', 'ab')");
	pump();
	CHECK(pImmNotifyIME(ctx, NI_COMPOSITIONSTR, 0x0099, 0) == FALSE);   // an unknown index

	// ImmSetCompositionStringW(SCS_SETSTR) then the client's WM_IME_COMPOSITION (IMEManager.cpp:926-927)
	reset();
	unsigned short ch = 0x30A2;
	CHECK(pImmSetCompositionStringW(ctx, SCS_SETSTR, &ch, sizeof(ch), 0, 0) == TRUE);
	PostMessageA(hwnd, WM_IME_COMPOSITION, 0, GCS_COMPSTR);
	pump();
	CHECK(s_compLength == 1 && s_comp[0] == 0x30A2 && s_cursor == 1);
	CHECK(pImmSetCompositionStringW(ctx, SCS_CHANGEATTR, &ch, sizeof(ch), 0, 0) == FALSE);
	CHECK(pImmSetCompositionStringW(ctx, SCS_SETSTR, 0, 0, 0, 0) == TRUE && pImmGetCompositionStringW(ctx, GCS_COMPSTR, 0, 0) == 0);
	reset();
}

static void noIme(HWND hwnd, HKL hkl)
{
	// a page without SWG_IME is an English layout: no context, ImmIsIME FALSE (IMEManager.cpp:566-572)
	swg_win32_input_ime_available(0);
	CHECK(pImmIsIME(hkl) == FALSE && pImmGetContext(hwnd) == 0);
	HIMC const none = reinterpret_cast<HIMC>(0x5150);
	CHECK(pImmGetOpenStatus(none) == FALSE && pImmGetCandidateListW(none, 0, 0, 0) == 0);
	swg_win32_input_ime_available(1);
	CHECK(pImmIsIME(hkl) == TRUE && pImmGetContext(hwnd) != 0);
}

int main()
{
	char load[1024];
	char const *const file = __FILE__;
	char const *const slash = strrchr(file, '/');
	snprintf(load, sizeof(load), "(0, eval)(require('fs').readFileSync('%.*s/win32input_dom.js', 'utf8')), 1",
	         static_cast<int>(slash ? slash - file : 1), slash ? file : ".");
	js(load);

	module();
	if (s_resolved != 19)
	{
		printf("imm32_test: %d checks, %d failures (19 exports)\n", checks, fails);
		return 1;
	}

	WNDCLASSEXA wc; memset(&wc, 0, sizeof(wc));
	wc.cbSize = sizeof(wc); wc.lpfnWndProc = proc; wc.lpszClassName = "Imm32Test";
	CHECK(RegisterClassExA(&wc) != 0);
	HWND const hwnd = CreateWindowExA(0, "Imm32Test", "imm32", WS_POPUP, 0, 0, 800, 600, 0, 0, 0, 0);
	HWND const other = CreateWindowExA(0, "Imm32Test", "imm32b", WS_POPUP, 0, 0, 10, 10, 0, 0, 0, 0);
	CHECK(hwnd != 0 && other != 0);
	SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 800, 600, SWP_NOCOPYBITS | SWP_SHOWWINDOW);
	SetForegroundWindow(hwnd);
	SetFocus(hwnd);
	pump();
	HKL const hkl = GetKeyboardLayout(0);

	notAvailable(hwnd, hkl);
	contexts(hwnd, other, hkl);
	composition(hwnd);
	noIme(hwnd, hkl);

	CHECK(FreeLibrary(s_imm) == TRUE);
	printf("imm32_test: %d checks, %d failures (19 exports)\n", checks, fails);
	return fails ? 1 : 0;
}
