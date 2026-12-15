//===================================================================
//
// DecorCamera.h
//
// The ground scene's free camera (CI_free). It behaves exactly like
// FreeCamera; while decoration mode has a gizmo target it also draws, after
// the world:
//   - a selection box around the target (and a dim one around the hovered item),
//   - move arrows along the target's cell axes, or rotation rings around the
//     target's own axes.
// Everything is drawn with the release-safe Graphics immediate-mode calls
// (the DebugPrimitive path only renders in _DEBUG builds).
//
//===================================================================

#ifndef INCLUDED_DecorCamera_H
#define INCLUDED_DecorCamera_H

#include "clientGame/FreeCamera.h"
#include "sharedFoundation/NetworkId.h"

class Object;
class Transform;
class Vector;

//===================================================================

class DecorCamera : public FreeCamera
{
public:

	enum GizmoMode
	{
		GM_move,
		GM_rotate
	};

	//-- the gizmo handles; H_none when nothing is under the cursor
	enum Handle
	{
		H_none,
		H_x,
		H_y,
		H_z
	};

	DecorCamera ();
	virtual ~DecorCamera ();

	static void       setGizmoTarget (NetworkId const & target);
	static void       setHoverTarget (NetworkId const & hover);
	static void       clearGizmo     ();

	static void       setGizmoMode   (GizmoMode mode);
	static GizmoMode  getGizmoMode   ();

	static void       setActiveHandle (Handle handle);

	//-- pitch/roll rings (X, Z) are drawn greyed out and cannot be picked
	//-- unless the player may tilt furniture (force_shui_tier_02 or god)
	static void       setPitchRollAllowed (bool allowed);
	static bool       isHandleEnabled     (Handle handle);

	//-- the handle within a few pixels of the screen point, or H_none
	Handle            pickHandle (int screenX, int screenY) const;

	//-- gizmo geometry for the current target, in world space.
	//-- Returns false when there is no target.
	//-- origin: the target's position; axis[0..2]: unit X/Y/Z axes of the handles
	//-- (cell axes in move mode, the target's own axes in rotate mode);
	//-- size: arrow length / ring radius in metres.
	bool              getGizmoFrame (Vector & origin, Vector * axes, float & size) const;

protected:

	virtual void drawScene () const;

private:

	DecorCamera (DecorCamera const &);
	DecorCamera & operator= (DecorCamera const &);

	void         drawGizmo (Object const & target, bool occludedPass) const;
};

//===================================================================

#endif
