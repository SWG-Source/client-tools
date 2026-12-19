//======================================================================
//
// SwgCuiOptExtraToolbars.cpp
//
// Options page for the extra vertical action toolbars. All widget
// lookups are optional so the client still runs against UI data that
// predates this page.
//
//======================================================================

#include "swgClientUserInterface/FirstSwgClientUserInterface.h"
#include "swgClientUserInterface/SwgCuiOptExtraToolbars.h"

#include "UICheckbox.h"
#include "UIPage.h"
#include "clientUserInterface/CuiPreferences.h"

//======================================================================

SwgCuiOptExtraToolbars::SwgCuiOptExtraToolbars (UIPage & page) :
SwgCuiOptBase ("SwgCuiOptExtraToolbars", page)
{
	UICheckbox * checkbox = 0;

	getCodeDataObject (TUICheckbox, checkbox, "checkVerticalToolbar1", true);
	if (checkbox)
		registerCheckbox (*checkbox, CuiPreferences::setShowVerticalToolbar1, CuiPreferences::getShowVerticalToolbar1, SwgCuiOptBase::getFalse);

	checkbox = 0;
	getCodeDataObject (TUICheckbox, checkbox, "checkVerticalToolbar2", true);
	if (checkbox)
		registerCheckbox (*checkbox, CuiPreferences::setShowVerticalToolbar2, CuiPreferences::getShowVerticalToolbar2, SwgCuiOptBase::getFalse);

	checkbox = 0;
	getCodeDataObject (TUICheckbox, checkbox, "checkVerticalToolbar3", true);
	if (checkbox)
		registerCheckbox (*checkbox, CuiPreferences::setShowVerticalToolbar3, CuiPreferences::getShowVerticalToolbar3, SwgCuiOptBase::getFalse);
}

//----------------------------------------------------------------------

SwgCuiOptExtraToolbars::~SwgCuiOptExtraToolbars ()
{
}

//======================================================================
