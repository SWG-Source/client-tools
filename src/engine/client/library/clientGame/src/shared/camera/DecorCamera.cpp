//===================================================================
//
// DecorCamera.cpp
//
//===================================================================

#include "clientGame/FirstClientGame.h"
#include "clientGame/DecorCamera.h"

#include "clientGraphics/Graphics.h"
#include "clientGraphics/ShaderTemplateList.h"
#include "sharedMath/Transform.h"
#include "sharedMath/Vector.h"
#include "sharedMath/VectorArgb.h"
#include "sharedObject/Appearance.h"
#include "sharedObject/NetworkIdManager.h"
#include "sharedObject/Object.h"

#include <algorithm>

//===================================================================

namespace DecorCameraNamespace
{
	NetworkId             s_target;
	NetworkId             s_hover;
	DecorCamera::GizmoMode s_mode         = DecorCamera::GM_move;
	DecorCamera::Handle   s_activeHandle  = DecorCamera::H_none;

	int const   cs_ringTessellation = 48;

	//-- the gizmo never gets smaller than this on screen (fraction of camera distance)
	float const cs_minScreenFraction = 0.12f;
	float const cs_minSize           = 0.25f;

	//-- alpha of the pass that shows through walls and furniture
	float const cs_occludedAlpha     = 0.35f;

	VectorArgb axisColor (int axis, float alpha, bool active)
	{
		if (active)
			return VectorArgb (alpha, 1.0f, 1.0f, 0.2f);

		switch (axis)
		{
		case 0:  return VectorArgb (alpha, 1.0f, 0.25f, 0.25f);
		case 1:  return VectorArgb (alpha, 0.3f, 1.0f, 0.3f);
		default: return VectorArgb (alpha, 0.35f, 0.55f, 1.0f);
		}
	}

	Vector safeNormal (Vector v, Vector const & fallback)
	{
		return v.normalize () ? v : fallback;
	}

	void drawBoxAround (Object const & object, VectorArgb const & color)
	{
		Appearance const * const appearance = object.getAppearance ();
		if (!appearance || !appearance->getExtent ())
			return;

		Graphics::setObjectToWorldTransformAndScale (object.getTransform_o2w (), Vector::xyz111);
		Graphics::drawExtent (appearance->getExtent (), color);
	}
}

using namespace DecorCameraNamespace;

//===================================================================

DecorCamera::DecorCamera () :
	FreeCamera ()
{
}

//-------------------------------------------------------------------

DecorCamera::~DecorCamera ()
{
}

//-------------------------------------------------------------------

void DecorCamera::setGizmoTarget (NetworkId const & target)
{
	s_target = target;
	s_activeHandle = H_none;
}

//-------------------------------------------------------------------

void DecorCamera::setHoverTarget (NetworkId const & hover)
{
	s_hover = hover;
}

//-------------------------------------------------------------------

void DecorCamera::clearGizmo ()
{
	s_target = NetworkId::cms_invalid;
	s_hover = NetworkId::cms_invalid;
	s_activeHandle = H_none;
}

//-------------------------------------------------------------------

void DecorCamera::setGizmoMode (GizmoMode const mode)
{
	s_mode = mode;
	s_activeHandle = H_none;
}

//-------------------------------------------------------------------

DecorCamera::GizmoMode DecorCamera::getGizmoMode ()
{
	return s_mode;
}

//-------------------------------------------------------------------

void DecorCamera::setActiveHandle (Handle const handle)
{
	s_activeHandle = handle;
}

//-------------------------------------------------------------------

bool DecorCamera::getGizmoFrame (Vector & origin, Vector * const axes, float & size) const
{
	Object const * const target = NetworkIdManager::getObjectById (s_target);
	if (!target || !axes)
		return false;

	Transform const & o2w = target->getTransform_o2w ();
	origin = o2w.getPosition_p ();

	//-- move along the cell's axes (what the server stores), rotate about the item's own
	Transform frame = o2w;
	if (s_mode == GM_move)
	{
		Object const * const parent = target->getAttachedTo ();
		frame = parent ? parent->getTransform_o2w () : Transform::identity;
	}

	axes [0] = safeNormal (frame.getLocalFrameI_p (), Vector::unitX);
	axes [1] = safeNormal (frame.getLocalFrameJ_p (), Vector::unitY);
	axes [2] = safeNormal (frame.getLocalFrameK_p (), Vector::unitZ);

	float const distance = origin.magnitudeBetween (getPosition_w ());
	size = std::max (std::max (target->getAppearanceSphereRadius () * 1.3f, cs_minSize), distance * cs_minScreenFraction);
	return true;
}

//-------------------------------------------------------------------

void DecorCamera::drawScene () const
{
	FreeCamera::drawScene ();

	if (!s_target.isValid () && !s_hover.isValid ())
		return;

	//-- hovered item: dim box, depth-tested
	Object const * const hover = (s_hover.isValid () && s_hover != s_target) ? NetworkIdManager::getObjectById (s_hover) : 0;
	if (hover)
	{
		Graphics::setStaticShader (ShaderTemplateList::get3dVertexColorAZStaticShader ());
		drawBoxAround (*hover, VectorArgb (0.6f, 0.8f, 0.8f, 0.8f));
	}

	Object const * const target = NetworkIdManager::getObjectById (s_target);
	if (!target)
		return;

	//-- selected item: box shows faintly through geometry, then solid where visible
	Graphics::setStaticShader (ShaderTemplateList::get3dVertexColorAStaticShader ());
	drawBoxAround (*target, VectorArgb (cs_occludedAlpha, 1.0f, 0.85f, 0.2f));
	Graphics::setStaticShader (ShaderTemplateList::get3dVertexColorZStaticShader ());
	drawBoxAround (*target, VectorArgb (1.0f, 1.0f, 0.85f, 0.2f));

	drawGizmo (*target, true);
	drawGizmo (*target, false);
}

//-------------------------------------------------------------------

void DecorCamera::drawGizmo (Object const & target, bool const occludedPass) const
{
	UNREF (target);

	Vector origin;
	Vector axes [3];
	float size = 0.0f;
	if (!getGizmoFrame (origin, axes, size))
		return;

	float const alpha = occludedPass ? cs_occludedAlpha : 1.0f;
	Graphics::setStaticShader (occludedPass ? ShaderTemplateList::get3dVertexColorAStaticShader () : ShaderTemplateList::get3dVertexColorZStaticShader ());

	if (s_mode == GM_move)
	{
		Graphics::setObjectToWorldTransformAndScale (Transform::identity, Vector::xyz111);
		for (int i = 0; i < 3; ++i)
		{
			bool const active = (s_activeHandle == static_cast<Handle> (H_x + i));
			VectorArgb const color = axisColor (i, alpha, active);
			Vector const tip = origin + axes [i] * size;
			Graphics::drawLine (origin, tip, color);
			Graphics::drawOctahedron (tip, size * 0.07f, color);
		}
	}
	else
	{
		//-- drawXZCircle draws in the local XZ plane (normal = local Y):
		//-- Y ring as is, X ring rolled 90 degrees, Z ring pitched 90 degrees
		Transform frame;
		frame.setLocalFrameIJK_p (axes [0], axes [1], axes [2]);
		frame.setPosition_p (origin);

		for (int i = 0; i < 3; ++i)
		{
			Transform ring = frame;
			if (i == 0)
				ring.roll_l (PI_OVER_2);
			else if (i == 2)
				ring.pitch_l (PI_OVER_2);

			bool const active = (s_activeHandle == static_cast<Handle> (H_x + i));
			Graphics::setObjectToWorldTransformAndScale (ring, Vector::xyz111);
			Graphics::drawXZCircle (Vector::zero, size, cs_ringTessellation, axisColor (i, alpha, active));
		}
	}
}

//===================================================================
