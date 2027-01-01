/* STLport configuration for clang targeting Emscripten (wasm32), added for the SWG WASM port.
 * It is internal STLport header - DO NOT include it directly.
 *
 * Selected from config/stlcomp.h before the __GNUC__ branch (clang defines __GNUC__ 4.2, which
 * would pick the gcc 2.x/3.x paths with hard-coded /usr/include/c++/3.2 locations).
 *
 * Native layering, mirroring what STLport does on MSVC (the native client's configuration):
 *  - C library headers come straight from the Emscripten (musl) sysroot, like MSVC's ../include CRT headers.
 *  - <new>, <exception>, <typeinfo> (C++ runtime support) come from the vendor runtime, here libc++,
 *    whose std::exception / bad_alloc / type_info live in the unversioned std namespace and are
 *    provided by libc++abi at link time.
 *  - Everything else (containers, strings, iostreams, locale) is STLport's own, in namespace _STL,
 *    with std redefined to it (STLport default, same as the native client).
 *
 * _STLP_EMSCRIPTEN_SYSROOT must be supplied on the command line (see flags.sh).
 */

#ifndef _STLP_EMSCRIPTEN_SYSROOT
# error "_STLP_EMSCRIPTEN_SYSROOT must point at the Emscripten sysroot (see flags.sh)"
#endif

#define _STLP_NATIVE_INCLUDE_PATH             _STLP_EMSCRIPTEN_SYSROOT/include/c++/v1
#define _STLP_NATIVE_CPP_RUNTIME_INCLUDE_PATH _STLP_EMSCRIPTEN_SYSROOT/include/c++/v1
#define _STLP_NATIVE_C_INCLUDE_PATH           _STLP_EMSCRIPTEN_SYSROOT/include
#define _STLP_NATIVE_CPP_C_INCLUDE_PATH       _STLP_EMSCRIPTEN_SYSROOT/include
#define _STLP_NATIVE_OLD_STREAMS_INCLUDE_PATH _STLP_EMSCRIPTEN_SYSROOT/include/c++/v1

/* C functions are declared by the C headers in the global namespace; STLport imports them. */
#define _STLP_HAS_NO_NEW_C_HEADERS 1
#define _STLP_VENDOR_GLOBAL_CSTD   1

#define _STLP_LONG_LONG long long
/* No _STLP_HAS_NATIVE_FLOAT_ABS: musl has no float/double abs overloads; STLport supplies them, as on MSVC. */
#define _STLP_LITTLE_ENDIAN 1
#define _STLP_CALL

/* Threads: Emscripten -pthread defines _REENTRANT; STLport then uses pthread locks like Linux. */
#if defined(_REENTRANT) || defined(__EMSCRIPTEN_PTHREADS__)
# define _PTHREADS
#else
# define _NOTHREADS
#endif

/* musl provides mbstate_t and the wide C functions; STLport's own wide streams are used. */
#define _STLP_NO_NATIVE_WIDE_STREAMS 1

/* Native wchar_t layout (/Zc:wchar_t-, as nextgen config/stl_msvc.h): wchar_t is unsigned short, so the
 * specialisations that would duplicate unsigned short ones are left out. Needs flags.sh WCHARFLAGS. */
#if !defined(__SIZEOF_WCHAR_T__) || __SIZEOF_WCHAR_T__ != 2
# error "STLport/Emscripten: build with flags.sh WCHARFLAGS (16-bit wchar_t, as the native client)"
#endif
#define _STLP_WCHAR_T_IS_USHORT 1

/* Static template data members are instantiated normally (wasm-ld supports COMDAT). */
#define _STLP_STATIC_TEMPLATE_DATA 1
