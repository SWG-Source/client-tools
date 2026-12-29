// FloatingPointUnit.h 
// The native client's win32 FloatingPointUnit.h, unchanged, with its x64 (_M_X64) declarations: the native x64 client
// drives MXCSR (no x87 precision control; P_fixedByType). _M_X64 is defined only around this include.
// Replaces SWG Source Linux FloatingPointUnit.h (x87 bit layout, no-op setControlWord).
#pragma push_macro("_M_X64")
#undef _M_X64
#define _M_X64 1
#include "../win32/FloatingPointUnit.h"
#pragma pop_macro("_M_X64")
