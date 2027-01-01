// FloatingPointUnit.cpp 
// Compiles the native client's win32 FloatingPointUnit.cpp unchanged, x64 branch (MXCSR via _mm_getcsr/_mm_setcsr).
// _M_X64 is defined only after every header the TU needs, so it selects the native x64 branch of this TU and nothing
// else. wasm has no MXCSR: _mm_getcsr reports the x64 power-on value 0x1F80 and _mm_setcsr is a no-op
// (platform/wasm/include/xmmintrin.h); wasm float math is always what MXCSR 0x1F80 gives on x64 (round to nearest,
// exceptions masked, no FTZ/DAZ), which is the state install() selects natively. See app/tests/r3_fpu_test.cpp.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFoundation/FloatingPointUnit.h"
#include "sharedFoundation/ConfigSharedFoundation.h"
#include <xmmintrin.h>
#define _M_X64 1
#include "../win32/FloatingPointUnit.cpp"
