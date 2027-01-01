// Second TU of crt_snprintf_msvc_test: a platform emulation TU that opts out keeps the C library's C99 snprintf.
#define SWG_CRT_C99_SNPRINTF 1
#include "sharedFoundation/FirstSharedFoundation.h"
#include "win32api/WasmCrtSnprintf.h"
#include <stdio.h>
#ifdef snprintf
#error "SWG_CRT_C99_SNPRINTF must leave snprintf unmapped"
#endif
int c99_snprintf_probe(char *b, size_t n, const char *s) { return snprintf(b, n, "%s", s); }
