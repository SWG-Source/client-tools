// ======================================================================
//
// WasmCom.h  (Emscripten platform layer for the WASM port)
//
// The one shared COM base for the wasm build (owner: sharedFoundation
// platform layer). Used by every emulated COM/DirectX header (dinput,
// d3d9, ...) instead of private copies: GUID/IID/CLSID, REFGUID/REFIID,
// IsEqualGUID and ==/!=, IUnknown, calling-convention macros (empty: wasm
// has one convention), and the winerror.h HRESULT/ERROR_* values in use.
// Layouts are the Win32 ones; see the static_asserts at the end.
//
// Guards are the Microsoft ones (GUID_DEFINED, __IUnknown_INTERFACE_DEFINED__,
// per-macro #ifndef), so headers that follow the same convention coexist.
// Moved here from the input worker's directx9/include/swg_wasm_com.h
// (which now includes this file). Add values only as uses are found.
//
// Include as "sharedFoundation/WasmCom.h".
//
// ======================================================================

#ifndef INCLUDED_WasmCom_H
#define INCLUDED_WasmCom_H

#include "sharedFoundation/WasmWin32Types.h"
#include <stddef.h>
#include <string.h>

// ----------------------------------------------------------------------
// calling conventions (windef.h / objbase.h); wasm has a single convention

#ifndef CALLBACK
#define CALLBACK
#endif
#ifndef WINAPI
#define WINAPI
#endif
#ifndef PASCAL
#define PASCAL
#endif
#ifndef FAR
#define FAR
#endif
#ifndef STDMETHODCALLTYPE
#define STDMETHODCALLTYPE
#endif
#ifndef EXTERN_C
#ifdef __cplusplus
#define EXTERN_C extern "C"
#else
#define EXTERN_C extern
#endif
#endif

// ----------------------------------------------------------------------
// GUID (guiddef.h); 16 bytes, 4-byte aligned, as on Win32

#ifndef GUID_DEFINED
#define GUID_DEFINED
typedef struct _GUID
{
#if defined(__wasm64__)
	unsigned int   Data1;   // native x64: unsigned long (32-bit, LLP64)
#else
	unsigned long  Data1;
#endif
	unsigned short Data2;
	unsigned short Data3;
	unsigned char  Data4[8];
} GUID;
#endif

#ifndef __LPGUID_DEFINED__
#define __LPGUID_DEFINED__
typedef GUID *LPGUID;
#endif
#ifndef __LPCGUID_DEFINED__
#define __LPCGUID_DEFINED__
typedef const GUID *LPCGUID;
#endif

#ifndef __IID_DEFINED__
#define __IID_DEFINED__
typedef GUID IID;
typedef IID *LPIID;
typedef GUID CLSID;
#endif

#ifndef _REFGUID_DEFINED
#define _REFGUID_DEFINED
#define REFGUID const GUID &
#endif
#ifndef _REFIID_DEFINED
#define _REFIID_DEFINED
#define REFIID const IID &
#endif

#ifndef _SYS_GUID_OPERATOR_EQ_
#define _SYS_GUID_OPERATOR_EQ_
// guiddef.h (C++): memberwise compare of the 16 bytes
inline int IsEqualGUID(REFGUID rguid1, REFGUID rguid2) { return !memcmp(&rguid1, &rguid2, sizeof(GUID)); }
inline bool operator==(REFGUID guidOne, REFGUID guidOther) { return !!IsEqualGUID(guidOne, guidOther); }
inline bool operator!=(REFGUID guidOne, REFGUID guidOther) { return !(guidOne == guidOther); }
#endif

// ----------------------------------------------------------------------
// IUnknown (unknwn.h)

#ifndef __IUnknown_INTERFACE_DEFINED__
#define __IUnknown_INTERFACE_DEFINED__
struct IUnknown
{
	virtual HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void **ppvObject) = 0;
	virtual ULONG   STDMETHODCALLTYPE AddRef() = 0;
	virtual ULONG   STDMETHODCALLTYPE Release() = 0;
};
typedef IUnknown *LPUNKNOWN;
#endif

// ----------------------------------------------------------------------
// winerror.h: the macros and generic HRESULTs the DirectInput codes are built from

#ifndef HRESULT_CODE
#define HRESULT_CODE(hr) ((hr) & 0xFFFF)
#endif
#ifndef SEVERITY_ERROR
#define SEVERITY_ERROR 1
#endif
#ifndef FACILITY_WIN32
#define FACILITY_WIN32 7
#endif
#ifndef MAKE_HRESULT
#define MAKE_HRESULT(sev,fac,code) ((HRESULT) (((unsigned long)(sev)<<31) | ((unsigned long)(fac)<<16) | ((unsigned long)(code))) )
#endif

#ifndef E_NOTIMPL
#define E_NOTIMPL             ((HRESULT)0x80004001L)
#endif
#ifndef E_NOINTERFACE
#define E_NOINTERFACE         ((HRESULT)0x80004002L)
#endif
#ifndef E_POINTER
#define E_POINTER             ((HRESULT)0x80004003L)
#endif
#ifndef E_FAIL
#define E_FAIL                ((HRESULT)0x80004005L)
#endif
#ifndef E_ACCESSDENIED
#define E_ACCESSDENIED        ((HRESULT)0x80070005L)
#endif
#ifndef E_OUTOFMEMORY
#define E_OUTOFMEMORY         ((HRESULT)0x8007000EL)
#endif
#ifndef E_INVALIDARG
#define E_INVALIDARG          ((HRESULT)0x80070057L)
#endif
#ifndef E_PENDING
#define E_PENDING             ((HRESULT)0x8000000AL)
#endif
#ifndef CLASS_E_NOAGGREGATION
#define CLASS_E_NOAGGREGATION ((HRESULT)0x80040110L)
#endif
#ifndef REGDB_E_CLASSNOTREG
#define REGDB_E_CLASSNOTREG   ((HRESULT)0x80040154L)
#endif

// Win32 error numbers used by the DIERR_* definitions (winerror.h)
#ifndef ERROR_FILE_NOT_FOUND
#define ERROR_FILE_NOT_FOUND      2L
#endif
#ifndef ERROR_INVALID_ACCESS
#define ERROR_INVALID_ACCESS      12L
#endif
#ifndef ERROR_NOT_READY
#define ERROR_NOT_READY           21L
#endif
#ifndef ERROR_READ_FAULT
#define ERROR_READ_FAULT          30L
#endif
#ifndef ERROR_BAD_DRIVER_LEVEL
#define ERROR_BAD_DRIVER_LEVEL    119L
#endif
#ifndef ERROR_BUSY
#define ERROR_BUSY                170L
#endif
#ifndef ERROR_OLD_WIN_VERSION
#define ERROR_OLD_WIN_VERSION     1150L
#endif
#ifndef ERROR_RMODE_APP
#define ERROR_RMODE_APP           1153L
#endif
#ifndef ERROR_ALREADY_INITIALIZED
#define ERROR_ALREADY_INITIALIZED 1247L
#endif

// ----------------------------------------------------------------------
// Layout checks against Win32 (ILP32)

static_assert(sizeof(GUID) == 16 && alignof(GUID) == 4, "GUID layout (Win32)");
static_assert(offsetof(GUID, Data1) == 0 && offsetof(GUID, Data2) == 4 && offsetof(GUID, Data3) == 6 && offsetof(GUID, Data4) == 8, "GUID member offsets (Win32)");
static_assert(sizeof(IUnknown) == sizeof(void *), "IUnknown is a single vtable pointer");
static_assert(sizeof(HRESULT) == 4 && static_cast<HRESULT>(-1) < 0, "HRESULT is signed 32-bit");
static_assert(E_FAIL == static_cast<HRESULT>(0x80004005L) && MAKE_HRESULT(SEVERITY_ERROR, FACILITY_WIN32, ERROR_BUSY) == static_cast<HRESULT>(0x800700AAL), "winerror.h values");


#endif
