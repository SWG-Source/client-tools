// acp_test.cpp: the ANSI code page follows the system locale, as natively. A page whose
// browser language is Polish gets ACP 1250 (OEM 852, LANGID 0x0415): Os.cpp WM_CHAR converts the typed byte with
// MultiByteToWideChar(CP_ACP), so U+0142 'l with stroke' survives the WM_CHAR round trip instead of becoming '?'.
// Explicit code pages still convert as themselves; the en-US default stays 1252 (checked by sysparity/win32add).
// Red (before): GetACP 1252 and LANGID 0x0409 whatever the browser language, U+0142 -> '?'.
#include <windows.h>
#include <emscripten.h>
#include <stdio.h>
#include <string.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

extern "C" FARPROC swg_imm32_get_proc(const char *) { return 0; }

int main()
{
	// before any conversion: the browser reports Polish
	MAIN_THREAD_EM_ASM({ Object.defineProperty(globalThis.navigator, 'language', { value: 'pl-PL', configurable: true }); });
	CHECK(GetACP() == 1250);
	CHECK(GetOEMCP() == 852);
	CHECK(GetUserDefaultLangID() == 0x0415 && GetUserDefaultLCID() == 0x0415);

	// Os.cpp WM_CHAR path: byte 0xB3 in the ACP is U+0142
	char const cp[2] = { static_cast<char>(0xB3), 0 };
	WCHAR w[2] = { 0, 0 };
	CHECK(MultiByteToWideChar(CP_ACP, MB_PRECOMPOSED, cp, sizeof(cp), w, 2) == 2 && w[0] == 0x0142);
	// and back: U+0142 -> 0xB3, no default char used
	WCHAR const lw[2] = { 0x0142, 0 };
	char out[4] = { 0 }; BOOL used = TRUE;
	CHECK(WideCharToMultiByte(CP_ACP, 0, lw, 2, out, sizeof(out), 0, &used) == 2 && static_cast<unsigned char>(out[0]) == 0xB3 && !used);
	// U+0104/U+017B/U+015A (A ogonek, Z dot, S acute) all map in 1250
	WCHAR const pl[4] = { 0x0104, 0x017B, 0x015A, 0 };
	char pb[8] = { 0 };
	CHECK(WideCharToMultiByte(CP_ACP, 0, pl, 4, pb, sizeof(pb), 0, &used) == 4 && !used &&
	      static_cast<unsigned char>(pb[0]) == 0xA5 && static_cast<unsigned char>(pb[1]) == 0xAF && static_cast<unsigned char>(pb[2]) == 0x8C);
	// a character outside 1250 still becomes the default char
	WCHAR const cy[2] = { 0x0416, 0 };
	CHECK(WideCharToMultiByte(CP_ACP, 0, cy, 2, out, sizeof(out), 0, &used) == 2 && out[0] == '?' && used);
	// explicit code pages convert as themselves: 0xB3 is U+00B3 in 1252, U+0456 in 1251
	CHECK(MultiByteToWideChar(1252, 0, cp, 2, w, 2) == 2 && w[0] == 0x00B3);
	CHECK(MultiByteToWideChar(1251, 0, cp, 2, w, 2) == 2 && w[0] == 0x0456);
	CHECK(MultiByteToWideChar(1253, 0, "\xE1", 1, w, 1) == 1 && w[0] == 0x03B1);   // Greek alpha
	CHECK(MultiByteToWideChar(932, 0, "a", 1, w, 1) == 0 && GetLastError() == ERROR_INVALID_PARAMETER);
	// UTF-8 unchanged
	CHECK(MultiByteToWideChar(CP_UTF8, 0, "\xC5\x82", 2, w, 1) == 1 && w[0] == 0x0142);

	printf("acp_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
