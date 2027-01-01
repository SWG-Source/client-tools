// <sys/stat.h> shim (win32 worker): the C library header, then the MSVC CRT names
// MSVC's <sys/stat.h> declares (win32api/WasmCrtNames.h). STLport's own C wrappers
// reach the C library through win32/include/crt, which adds the same names.
#ifndef SWG_SHIM_SYS_STAT_H
#define SWG_SHIM_SYS_STAT_H
#include_next <sys/stat.h>
#include "../win32api/WasmCrtNames.h"
#include "../win32api/WasmCrt.h"
#endif
