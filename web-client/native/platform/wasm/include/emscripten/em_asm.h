// emscripten/em_asm.h shadow (shared-libs worker): Emscripten's header specialises __em_asm_sig for both
// unsigned short and wchar_t, which is a redefinition under the native /Zc:wchar_t- layout (wchar_t is
// unsigned short; see SwgWasmWchar.h). The wchar_t specialisation is renamed to an unused type for the
// duration of the include; both mapped to 'i', so EM_ASM signatures are unchanged.
#pragma once
#if defined(__cplusplus) && defined(SWG_WASM_WCHAR_H)
struct SwgEmAsmUnusedWchar;
#define wchar_t SwgEmAsmUnusedWchar
#include_next <emscripten/em_asm.h>
#undef wchar_t
#else
#include_next <emscripten/em_asm.h>
#endif
