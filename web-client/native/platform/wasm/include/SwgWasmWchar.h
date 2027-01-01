/* SwgWasmWchar.h: native wchar_t layout for every TU.
 *
 * The native x64 client and its STLport are built with /Zc:wchar_t- (SwgClient.vcxproj Release|x64
 * TreatWChar_tAsBuiltInType=false): wchar_t is a typedef of unsigned short, L"..." is an unsigned short
 * array, and the MSVC CRT's wint_t is unsigned short too. flags.sh matches it with
 *   -fshort-wchar          L"..."/L'x' are 16-bit, __WCHAR_TYPE__ is unsigned short (C and C++)
 *   -Xclang -fno-wchar     C++: wchar_t is not a built-in type (no keyword, no distinct overloads)
 *   -include <this file>   the typedef, first thing in every C and C++ translation unit
 * (all in WASMFLAGS, so engine, STLport, udplibrary, zlib, pcre and libxml2 all see it).
 *
 * Defining musl's __DEFINED_wchar_t/__DEFINED_wint_t and clang's _WCHAR_T/_WINT_T guards makes the later
 * libc and compiler typedefs no-ops, so there is exactly one definition. wint_t = unsigned short, as in
 * MSVC's CRT, so STLport char_traits<wchar_t>::int_type is unsigned short, as natively.
 * The 16-bit wide CRT itself is the win32 worker's (win32/include/wchar.h, wctype.h -> win32api/WasmWide.h).
 */
#ifndef SWG_WASM_WCHAR_H
#define SWG_WASM_WCHAR_H

#if !defined(__SIZEOF_WCHAR_T__) || __SIZEOF_WCHAR_T__ != 2
#error "SwgWasmWchar.h needs -fshort-wchar (native /Zc:wchar_t-: 16-bit wchar_t)"
#endif

#ifdef __cplusplus
typedef unsigned short wchar_t;   /* an error here means -Xclang -fno-wchar is missing */
#else
typedef __WCHAR_TYPE__ wchar_t;   /* unsigned short under -fshort-wchar */
#endif
typedef unsigned short wint_t;

#define __DEFINED_wchar_t 1
#define __DEFINED_wint_t 1
#define _WCHAR_T 1
#define _WINT_T 1
#define _WCHAR_T_DEFINED 1        /* MSVC CRT: wchar_t typedef present (not _NATIVE_WCHAR_T_DEFINED) */

#endif
