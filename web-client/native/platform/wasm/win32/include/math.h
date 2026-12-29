// <math.h> shim (win32 worker): the C library header, then the MSVC CRT names
// MSVC's <math.h> declares (win32api/WasmCrtNames.h). STLport's own C wrappers
// reach the C library through win32/include/crt, which adds the same names.
#ifndef SWG_SHIM_MATH_H
#define SWG_SHIM_MATH_H
#include_next <math.h>
#include "win32api/WasmCrtNames.h"

#endif
