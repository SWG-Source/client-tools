// ======================================================================
// WasmCrtSnprintf.cpp: native snprintf/vsnprintf for SWG C++ TUs. See win32api/WasmCrtSnprintf.h.
// Both are msvcr120 _vsnprintf (WasmCrt.cpp), which already has MSVC's truncation rules. Invalid parameters (NULL
// format, NULL buffer with a nonzero count) call the invalid parameter handler natively; the release client has none
// installed, so msvcr120 terminates (_invoke_watson). Here they are logged and return -1 with errno EINVAL, as the
// other secure-CRT shims do (WasmCrt.cpp secureFail), instead of writing through NULL.
// ======================================================================
#define SWG_CRT_C99_SNPRINTF 1
#include "../../../../../../wasm/win32/include/win32api/WasmCrtNames.h"
#include <errno.h>
#include <stdarg.h>
#include <stdio.h>

extern "C" int swg_crt_vsnprintf(char *buffer, size_t count, const char *format, va_list args)
{
	if (!format || (!buffer && count != 0))
	{
		fprintf(stderr, "[crt] _vsnprintf: invalid parameter (null format or buffer)\n");
		errno = EINVAL;
		return -1;
	}
	if (!buffer)   // count 0 and no buffer: msvcr120 writes nothing; -1 unless the output is empty
	{
		char none;
		return _vsnprintf(&none, 0, format, args);
	}
	return _vsnprintf(buffer, count, format, args);
}

extern "C" int swg_crt_snprintf(char *buffer, size_t count, const char *format, ...)
{
	va_list a;
	va_start(a, format);
	int const r = swg_crt_vsnprintf(buffer, count, format, a);
	va_end(a);
	return r;
}
