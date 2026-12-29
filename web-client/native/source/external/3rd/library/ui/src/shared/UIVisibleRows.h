#ifndef __UIVISIBLEROWS_H__
#define __UIVISIBLEROWS_H__

#include "UICanvas.h"

//----------------------------------------------------------------------
// Which rows of a list can reach the picture. One whole row is kept above and below the clip, because a letter may be
// taller than its row. A turned or sheared canvas does not clip letters, so there every row is drawn as before.
//----------------------------------------------------------------------

namespace UIVisibleRows
{
	enum Place { above, inside, below };

	inline bool canSkip (const UICanvasState & state)
	{
		return state.TranslationOnly ||
			(state.TransformationMatrix [0][1] == 0.0f && state.TransformationMatrix [1][0] == 0.0f &&
			 state.mShear.x == 0.0f && state.mShear.y == 0.0f);
	}

	// y is the row's top in the canvas's present units, rowHeight includes the gap to the next row
	inline Place getPlace (const UICanvasState & state, const long y, const long rowHeight)
	{
		const long top = y + state.Translation.y;
		if (top + 2L * rowHeight <= state.ClippingRect.top)
			return above;
		if (top - rowHeight >= state.ClippingRect.bottom)
			return below;
		return inside;
	}
}

#endif
