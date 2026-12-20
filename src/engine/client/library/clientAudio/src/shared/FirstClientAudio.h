// ======================================================================
//
// FirstClientAudio.h
// Copyright Sony Online Entertainment
//
// ======================================================================

#ifndef INCLUDED_FirstClientAudio_H
#define INCLUDED_FirstClientAudio_H

// ======================================================================

#include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation/FirstSharedFoundation.h"
#include "sharedDebug/FirstSharedDebug.h"
#include "sharedMemoryManager/FirstSharedMemoryManager.h"

#ifdef SWG_MINIAUDIO
#include "../win32/GameAudio.h"
#else
#pragma warning(push, 3)
#include <mss.h>
#pragma warning(pop)
#endif

// ======================================================================

#endif // INCLUDED_FirstClientAudio_H
