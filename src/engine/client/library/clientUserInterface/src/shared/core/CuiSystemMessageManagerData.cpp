//======================================================================
//
// CuiSystemMessageManagerData.cpp
// copyright (c) 2002 Sony Online Entertainment
//
//======================================================================

#include "clientUserInterface/FirstClientUserInterface.h"
#include "clientUserInterface/CuiSystemMessageManagerData.h"

#include "UIManager.h"

//======================================================================

CuiSystemMessageManagerData::CuiSystemMessageManagerData (uint32 _flags, const Unicode::String & _msg, const Unicode::String & _oob) :
flags      (_flags),
msg        (_msg),
oob        (_oob),
translated (),
gcwBaseAnnouncement (false)
{
	static const Unicode::String prefix = Unicode::narrowToWide("[GCW BASE] ");
	if ((flags & F_broadcast) != 0 && msg.compare(0, prefix.size(), prefix) == 0)
	{
		gcwBaseAnnouncement = true;
		flags |= F_chatBoxOnly;
		msg.erase(0, prefix.size());
	}
	UIManager::gUIManager ().CreateLocalizedString (msg, translated);
}

//======================================================================
