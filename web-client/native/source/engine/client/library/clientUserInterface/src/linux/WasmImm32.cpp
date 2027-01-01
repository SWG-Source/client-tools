// ======================================================================
//
// WasmImm32.cpp  (Emscripten platform layer; owner: client-libraries worker)
//
// imm32.dll for the browser. clientUserInterface IMEManager.cpp loads "<GetSystemDirectoryA>\imm32.dll" with
// LoadLibraryA and resolves its entry points with GetProcAddress (the win32 layer routes that module here through
// swg_imm32_get_proc), then calls some of them without a null check.
//
// The input context is the win32 layer's (Win32User.cpp swg_win32_imm_*, P11 2026-12-21): with page config
// SWG_IME the page composes in a hidden textarea and its composition events become WM_IME_* messages and the
// context's composition/result strings, so IMEManager's hook (ja locale) reads them as from a Windows IME.
// Without SWG_IME the layout has no IME: ImmGetContext -> NULL and ImmIsIME -> FALSE, as on an English layout.
//
// Semantics: ImmGetContext -> the window's context or NULL; ImmReleaseContext -> TRUE for it;
// ImmGetCompositionStringW -> GCS_COMPSTR/COMPATTR/CURSORPOS/RESULTSTR (bytes; GCS_CURSORPOS characters);
// ImmSetCompositionStringW(SCS_SETSTR); ImmGet/SetOpenStatus (IMN_SETOPENSTATUS on a change);
// ImmGet/SetConversionStatus; ImmNotifyIME(NI_COMPOSITIONSTR CPS_CANCEL/CPS_COMPLETE, NI_SELECTCANDIDATESTR,
// NI_SETCANDIDATE_PAGESTART/PAGESIZE, NI_CLOSECANDIDATE); ImmGetCandidateListW (list 0 as a CANDIDATELIST, fed by
// the page's candidate source: IMN_OPEN/CHANGE/CLOSECANDIDATE); ImmAssociateContext (per window, returns the
// previous context; NULL disables the IME for the window); ImmIsIME. Not available from a browser, so as for an
// IME without them: ImmGetIMEFileNameA -> 0 (no reading-window DLL), ImmGetDefaultIMEWnd -> NULL,
// ImmLockIMCC -> NULL, ImmUnlockIMC/IMCC -> FALSE, ImmSimulateHotKey -> FALSE, ImmGetVirtualKey -> 0.
//
// ======================================================================

#include <windows.h>
#include <string.h>

// Win32User.cpp (sharedFoundation): the input method context
extern "C" HIMC swg_win32_imm_get_context(HWND hwnd);
extern "C" BOOL swg_win32_imm_is_ime();
extern "C" LONG swg_win32_imm_get_composition_string(HIMC himc, DWORD index, void *buffer, DWORD bytes);
extern "C" BOOL swg_win32_imm_set_composition_string(HIMC himc, DWORD index, void const *comp, DWORD bytes);
extern "C" BOOL swg_win32_imm_get_open_status(HIMC himc);
extern "C" BOOL swg_win32_imm_set_open_status(HIMC himc, BOOL open);
extern "C" BOOL swg_win32_imm_get_conversion_status(HIMC himc, LPDWORD conversion, LPDWORD sentence);
extern "C" BOOL swg_win32_imm_set_conversion_status(HIMC himc, DWORD conversion, DWORD sentence);
extern "C" BOOL swg_win32_imm_notify(HIMC himc, DWORD action, DWORD index, DWORD value);
extern "C" DWORD swg_win32_imm_get_candidate_list(HIMC himc, DWORD index, void *buffer, DWORD bytes);
extern "C" HIMC swg_win32_imm_associate_context(HWND hwnd, HIMC himc);

namespace WasmImm32Namespace
{
	typedef void * HIMC_t;
	typedef void * HIMCC_t;

	BOOL   WINAPI ImmUnlockIMC(HIMC_t)                                         { return FALSE; }
	LPVOID WINAPI ImmLockIMCC(HIMCC_t)                                         { return 0; }
	BOOL   WINAPI ImmUnlockIMCC(HIMCC_t)                                       { return FALSE; }
	LONG   WINAPI ImmGetCompositionStringW(HIMC_t c, DWORD i, LPVOID b, DWORD n) { return swg_win32_imm_get_composition_string(static_cast<HIMC>(c), i, b, n); }
	BOOL   WINAPI ImmSetCompositionStringW(HIMC_t c, DWORD i, LPVOID comp, DWORD n, LPVOID, DWORD) { return swg_win32_imm_set_composition_string(static_cast<HIMC>(c), i, comp, n); }
	DWORD  WINAPI ImmGetCandidateListW(HIMC_t c, DWORD i, void *b, DWORD n)    { return swg_win32_imm_get_candidate_list(static_cast<HIMC>(c), i, b, n); }
	HIMC_t WINAPI ImmGetContext(HWND w)                                        { return swg_win32_imm_get_context(w); }
	BOOL   WINAPI ImmReleaseContext(HWND w, HIMC_t c)                          { return (c && c == swg_win32_imm_get_context(w)) ? TRUE : FALSE; }
	HIMC_t WINAPI ImmAssociateContext(HWND w, HIMC_t c)                        { return swg_win32_imm_associate_context(w, static_cast<HIMC>(c)); }
	BOOL   WINAPI ImmGetOpenStatus(HIMC_t c)                                   { return swg_win32_imm_get_open_status(static_cast<HIMC>(c)); }
	BOOL   WINAPI ImmSetOpenStatus(HIMC_t c, BOOL open)                        { return swg_win32_imm_set_open_status(static_cast<HIMC>(c), open); }
	BOOL   WINAPI ImmGetConversionStatus(HIMC_t c, LPDWORD cm, LPDWORD sm)     { return swg_win32_imm_get_conversion_status(static_cast<HIMC>(c), cm, sm); }
	HWND   WINAPI ImmGetDefaultIMEWnd(HWND)                                    { return 0; }
	UINT   WINAPI ImmGetIMEFileNameA(HKL, LPSTR buffer, UINT bufferLength)     { if (buffer && bufferLength) buffer[0] = '\0'; return 0; }
	UINT   WINAPI ImmGetVirtualKey(HWND)                                       { return 0; }
	BOOL   WINAPI ImmNotifyIME(HIMC_t c, DWORD a, DWORD i, DWORD v)            { return swg_win32_imm_notify(static_cast<HIMC>(c), a, i, v); }
	BOOL   WINAPI ImmSetConversionStatus(HIMC_t c, DWORD cm, DWORD sm)         { return swg_win32_imm_set_conversion_status(static_cast<HIMC>(c), cm, sm); }
	BOOL   WINAPI ImmSimulateHotKey(HWND, DWORD)                               { return FALSE; }
	BOOL   WINAPI ImmIsIME(HKL)                                                { return swg_win32_imm_is_ime(); }

	struct Entry { char const * name; FARPROC proc; };
}

using namespace WasmImm32Namespace;

// GetProcAddress for the emulated imm32.dll module: the entry point, or NULL for a name imm32 does not export
// here (as GetProcAddress fails for an unknown export).
extern "C" FARPROC swg_imm32_get_proc(char const * name)
{
#define SWG_IMM32_ENTRY(n) { #n, reinterpret_cast<FARPROC>(&n) }
	static Entry const s_entries[] =
	{
		SWG_IMM32_ENTRY(ImmUnlockIMC), SWG_IMM32_ENTRY(ImmLockIMCC), SWG_IMM32_ENTRY(ImmUnlockIMCC),
		SWG_IMM32_ENTRY(ImmGetCompositionStringW), SWG_IMM32_ENTRY(ImmSetCompositionStringW),
		SWG_IMM32_ENTRY(ImmGetCandidateListW), SWG_IMM32_ENTRY(ImmGetContext), SWG_IMM32_ENTRY(ImmReleaseContext),
		SWG_IMM32_ENTRY(ImmAssociateContext), SWG_IMM32_ENTRY(ImmGetOpenStatus), SWG_IMM32_ENTRY(ImmSetOpenStatus),
		SWG_IMM32_ENTRY(ImmGetConversionStatus), SWG_IMM32_ENTRY(ImmGetDefaultIMEWnd),
		SWG_IMM32_ENTRY(ImmGetIMEFileNameA), SWG_IMM32_ENTRY(ImmGetVirtualKey), SWG_IMM32_ENTRY(ImmNotifyIME),
		SWG_IMM32_ENTRY(ImmSetConversionStatus), SWG_IMM32_ENTRY(ImmSimulateHotKey), SWG_IMM32_ENTRY(ImmIsIME),
	};
#undef SWG_IMM32_ENTRY
	if (!name)
		return 0;
	for (unsigned i = 0; i < sizeof(s_entries) / sizeof(s_entries[0]); ++i)
		if (strcmp(s_entries[i].name, name) == 0)
			return s_entries[i].proc;
	return 0;
}
