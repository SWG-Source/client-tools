// ======================================================================
//
// swg_wasm_com.h  (Emscripten platform layer, clientDirectInput owner)
//
// The COM base now lives in the shared platform header
// sharedFoundation/WasmCom.h (GUID, IUnknown, HRESULT/winerror codes,
// Microsoft guard macros), shared with the d3d9 emulation. This file is
// kept so existing includes keep working.
//
// ======================================================================

#ifndef INCLUDED_swg_wasm_com_H
#define INCLUDED_swg_wasm_com_H

#include "sharedFoundation/WasmCom.h"

#endif
