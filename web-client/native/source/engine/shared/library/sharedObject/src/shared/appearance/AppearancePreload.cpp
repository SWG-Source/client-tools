// ======================================================================
// AppearancePreload.cpp
// ======================================================================

#include "sharedObject/FirstSharedObject.h"
#include "sharedObject/AppearancePreload.h"

#include "sharedObject/AppearanceTemplate.h"
#include "sharedObject/AppearanceTemplateList.h"

// ======================================================================

AppearancePreload::AppearancePreload (char const * const fileName) :
	m_found (false),
	m_template (AppearanceTemplateList::fetchWorld (fileName, m_found))
{
	m_template->preloadAssets ();
}

// ----------------------------------------------------------------------

AppearancePreload::~AppearancePreload ()
{
	AppearanceTemplateList::release (m_template);
}

// ======================================================================
