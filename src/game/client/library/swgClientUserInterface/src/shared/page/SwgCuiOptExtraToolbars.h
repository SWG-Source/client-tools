//======================================================================
//
// SwgCuiOptExtraToolbars.h
//
//======================================================================

#ifndef INCLUDED_SwgCuiOptExtraToolbars_H
#define INCLUDED_SwgCuiOptExtraToolbars_H

#include "swgClientUserInterface/SwgCuiOptBase.h"

//======================================================================

class SwgCuiOptExtraToolbars :
public SwgCuiOptBase
{
public:
	explicit SwgCuiOptExtraToolbars (UIPage & page);

private:

	~SwgCuiOptExtraToolbars ();
	SwgCuiOptExtraToolbars & operator=(const SwgCuiOptExtraToolbars & rhs);
	SwgCuiOptExtraToolbars            (const SwgCuiOptExtraToolbars & rhs);
};

//======================================================================

#endif
