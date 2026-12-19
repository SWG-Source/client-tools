// ======================================================================
//
// FirstDirect3d9.h
// copyright (c) 2001 Sony Online Entertainment
//
// ======================================================================

#ifndef INCLUDED_FirstDirect3d9_H
#define INCLUDED_FirstDirect3d9_H

// ======================================================================

#define COMPILE_DLL 1
#if defined(_MSC_VER) && _MSC_VER >= 1900
// Build the renderer's STLport containers from headers instead of loading the VC7.1 archive.
#define _STLP_NO_IOSTREAMS 1
// Legacy DirectX and JPEG libraries reference pre-UCRT stdio entry points.
#pragma comment(lib, "legacy_stdio_definitions.lib")
#endif
#include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation/FirstSharedFoundation.h"

// ======================================================================

#endif
