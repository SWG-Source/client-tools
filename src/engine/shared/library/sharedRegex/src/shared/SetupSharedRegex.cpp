// ======================================================================
//
// SetupSharedRegex.cpp
// Copyright 2003 Sony Online Entertainment, Inc.
// All Rights Reserved.
//
// ======================================================================

#include "sharedRegex/FirstSharedRegex.h"
#include "sharedRegex/SetupSharedRegex.h"

#include "sharedDebug/InstallTimer.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedRegex/ConfigSharedRegex.h"
#ifndef SWG_PCRE2
#include "sharedRegex/RegexServices.h"
#include "pcre/pcre.h"
#endif

// ======================================================================

namespace SetupSharedRegexNamespace
{
	// - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

	void remove();

	// - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -

	bool  s_installed;

#ifndef SWG_PCRE2
	void *(*s_oldMalloc)(size_t);
	void (*s_oldFree)(void*);
#endif
}

using namespace SetupSharedRegexNamespace;

// ======================================================================

void SetupSharedRegexNamespace::remove()
{
	DEBUG_FATAL(!s_installed, ("SetupSharedRegex not installed."));
	s_installed = false;

#ifndef SWG_PCRE2
	//-- Restore malloc and free functions.
	pcre_malloc = s_oldMalloc;
	pcre_free   = s_oldFree;
#endif
}

// ======================================================================

void SetupSharedRegex::install()
{
	InstallTimer const installTimer("SetupSharedRegex::install");

	DEBUG_FATAL(s_installed, ("SetupSharedRegex already installed."));

	ConfigSharedRegex::install();

#ifndef SWG_PCRE2
	//-- Save old malloc and free functions.
	s_oldMalloc = pcre_malloc;
	s_oldFree   = pcre_free;

	//-- Hook up PCRE malloc and free to our memory manager.
	pcre_malloc = &RegexServices::allocateMemory;
	pcre_free   = &RegexServices::freeMemory;
#endif

	s_installed = true;
	ExitChain::add(remove, "SetupSharedRegex");
}

// ======================================================================
