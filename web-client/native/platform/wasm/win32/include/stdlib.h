// <stdlib.h> shim (win32 worker): the C library header, then the MSVC CRT names
// MSVC's <stdlib.h> declares (win32api/WasmCrtNames.h). STLport's own C wrappers
// reach the C library through win32/include/crt, which adds the same names.
#ifndef SWG_SHIM_STDLIB_H
#define SWG_SHIM_STDLIB_H
#include_next <stdlib.h>
#include "win32api/WasmCrtNames.h"
#if !defined(__cplusplus) && !defined(NOMINMAX)
/* MSVC <stdlib.h>: min/max macros in C */
#ifndef max
#define max(a,b) (((a) > (b)) ? (a) : (b))
#endif
#ifndef min
#define min(a,b) (((a) < (b)) ? (a) : (b))
#endif
#endif
#endif
