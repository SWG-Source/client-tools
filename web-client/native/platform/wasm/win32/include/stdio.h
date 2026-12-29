// <stdio.h> shim (win32 worker): the C library header, then the MSVC CRT names
// MSVC's <stdio.h> declares (win32api/WasmCrtNames.h). STLport's own C wrappers
// reach the C library through win32/include/crt, which adds the same names.
#ifndef SWG_SHIM_STDIO_H
#define SWG_SHIM_STDIO_H
#include_next <stdio.h>
#include "win32api/WasmCrtNames.h"

#endif
