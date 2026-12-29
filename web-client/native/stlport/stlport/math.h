/*
 * Copyright (c) 1999 
 * Boris Fomitchev
 *
 * This material is provided "as is", with absolutely no warranty expressed
 * or implied. Any use is at your own risk.
 *
 * Permission to use or copy this software for any purpose is hereby granted 
 * without fee, provided the above notices are retained on all copies.
 * Permission to modify the code and to distribute modified code is granted,
 * provided the above notices are retained, and a notice that the code was
 * modified is included with the above copyright notice.
 *
 */

# if !defined (_STLP_OUTERMOST_HEADER_ID)
#  define _STLP_OUTERMOST_HEADER_ID 0x244
#  include <stl/_prolog.h>
# elif (_STLP_OUTERMOST_HEADER_ID == 0x244) && ! defined (_STLP_DONT_POP_0x244)
#  define _STLP_DONT_POP_0x244
# endif

# if ! defined (exception) && (! defined (__KCC) || (__KCC_VERSION < 4000)) && \
   ! (defined(__IBMCPP__) && (500 <= __IBMCPP__))
#  define __EXCEPTION_WAS_REDEFINED 1
#  define exception __math_exception
# endif

# include _STLP_NATIVE_C_HEADER(math.h)

# if defined (__EXCEPTION_WAS_REDEFINED)
#  undef exception
#  undef __EXCEPTION_WAS_REDEFINED
# endif

/* Emscripten (musl): C99 classification macros -> C++ functions, as libc++ <math.h> does.
   musl defines isfinite/isnan/isinf/isnormal/fpclassify/signbit as macros, which break
   std::isnan(x) and overloads. Replace them with inline functions in the global namespace
   and import them into std (_STL), for float/double/long double and integral arguments
   (integers are classified as double, as C++11 specifies). Results are the macros' results.
   Native: VS2013 <cmath>/<float.h> (_finite/_isnan/_fpclass); same IEEE classification. */
# if defined (__EMSCRIPTEN__) && defined (__cplusplus) && !defined (_STLP_EMSCRIPTEN_FPCLASSIFY)
#  define _STLP_EMSCRIPTEN_FPCLASSIFY 1
#  define _STLP_FPC_LIST(_M) _M(fpclassify, int) _M(isfinite, bool) _M(isinf, bool) _M(isnan, bool) _M(isnormal, bool) _M(signbit, bool)
#  define _STLP_FPC_CAPTURE(_N, _R) \
     template <class _Tp> inline _R __stlp_##_N(_Tp __x) { return _N(__x); }
_STLP_FPC_LIST(_STLP_FPC_CAPTURE)
#  undef fpclassify
#  undef isfinite
#  undef isinf
#  undef isnan
#  undef isnormal
#  undef signbit
#  define _STLP_FPC_DEFINE(_N, _R) \
     inline _R _N(float __x)       { return __stlp_##_N(__x); } \
     inline _R _N(double __x)      { return __stlp_##_N(__x); } \
     inline _R _N(long double __x) { return __stlp_##_N(__x); } \
     inline _R _N(int __x)                { return __stlp_##_N(static_cast<double>(__x)); } \
     inline _R _N(unsigned int __x)       { return __stlp_##_N(static_cast<double>(__x)); } \
     inline _R _N(long __x)               { return __stlp_##_N(static_cast<double>(__x)); } \
     inline _R _N(unsigned long __x)      { return __stlp_##_N(static_cast<double>(__x)); } \
     inline _R _N(long long __x)          { return __stlp_##_N(static_cast<double>(__x)); } \
     inline _R _N(unsigned long long __x) { return __stlp_##_N(static_cast<double>(__x)); }
_STLP_FPC_LIST(_STLP_FPC_DEFINE)
#  define _STLP_FPC_USING(_N, _R) using ::_N;
namespace _STL { _STLP_FPC_LIST(_STLP_FPC_USING) }
#  undef _STLP_FPC_USING
#  undef _STLP_FPC_DEFINE
#  undef _STLP_FPC_CAPTURE
#  undef _STLP_FPC_LIST
# endif

# if (_STLP_OUTERMOST_HEADER_ID == 0x244)
#  if ! defined (_STLP_DONT_POP_0x244)
#   include <stl/_epilog.h>
#   undef  _STLP_OUTERMOST_HEADER_ID
#   endif
#   undef  _STLP_DONT_POP_0x244
# endif

// Local Variables:
// mode:C++
// End:
