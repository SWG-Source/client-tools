// ======================================================================
//
// FirstPlatform.h
// jeff grills
//
// copyright 1998 Bootprint Entertainment
//
// ======================================================================

#ifndef FIRST_PLATFORM_H
#define FIRST_PLATFORM_H

// ======================================================================

#include <cstdlib>

#define DLLEXPORT

// ======================================================================

// C4514 unreferenced inline function has been removed
// C4710 inline function not expanded
// C4291 no matching operator delete found; memory will not be freed if initialization throws an exception

#include <float.h>
#include <math.h>
#if defined(__wasm64__)
#include <cmath>
using std::abs;
// wasm64 integrator: the rest of MSVC <math.h>'s C++ float overloads that STLport leaves out of the global namespace
// (float/long double fabs, floor, ceil, exp, log, fmod, atan, log10, sinh, cosh, tanh, modf, ldexp, frexp; native
// calls on a float get the float function, here they got the double one). sqrt/pow/sin/cos/tan/asin/acos/atan2 already
// resolve to float. Checked by app/tests/mathoverload_test.cpp.
using std::fabs; using std::floor; using std::ceil; using std::exp; using std::log; using std::fmod; using std::atan;
using std::log10; using std::sinh; using std::cosh; using std::tanh; using std::modf; using std::ldexp; using std::frexp;
#line 26
#endif
#include <ctype.h>
#include <pthread.h>
#include <semaphore.h>
#include <stdarg.h>
#include <string.h>
#include <wchar.h>

#include "sharedFoundation/PlatformGlue.h"



// ======================================================================

template <class T>
inline int ComGetReferenceCount(T *t)
{
	t->AddRef();
	return t->Release();
}

// ======================================================================

#define FATAL_HR(a,b)       FATAL(FAILED(b), (a, HRESULT_CODE(b)))
#define DEBUG_FATAL_HR(a,b) DEBUG_FATAL(FAILED(b), (a, HRESULT_CODE(b)))

// ======================================================================

#endif
