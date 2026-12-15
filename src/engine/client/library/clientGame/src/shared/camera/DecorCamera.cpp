//===================================================================
//
// DecorCamera.cpp
//
//===================================================================

#include "clientGame/FirstClientGame.h"
#include "clientGame/DecorCamera.h"

#include "clientGraphics/DynamicVertexBuffer.h"
#include "clientGraphics/Graphics.h"
#include "clientGraphics/ShaderTemplateList.h"
#include "sharedMath/Transform.h"
#include "sharedMath/Vector.h"
#include "sharedMath/VectorArgb.h"
#include "sharedObject/Appearance.h"
#include "sharedObject/NetworkIdManager.h"
#include "sharedObject/Object.h"

#include <algorithm>
#include <cmath>
#include <vector>

//===================================================================

namespace DecorCameraNamespace
{
	NetworkId             s_target;
	NetworkId             s_hover;
	DecorCamera::GizmoMode s_mode         = DecorCamera::GM_move;
	DecorCamera::Handle   s_activeHandle  = DecorCamera::H_none;
	bool                  s_pitchRollAllowed = false;

	//-- how close (pixels) the cursor must be to a handle to grab it
	float const cs_pickPixels = 12.0f;

	int const   cs_ringTessellation = 48;

	//-- the gizmo never gets smaller than this on screen (fraction of camera distance)
	float const cs_minScreenFraction = 0.12f;
	float const cs_minSize           = 0.25f;

	//-- The frame buffer's alpha channel is the bloom (glow) mask, so the opaque
	//-- passes write this instead of 1.0. Without blending it does not change the
	//-- colour; 0 means no glow at all.
	float const cs_glowAlpha         = 0.0f;

	//-- alpha of the pass that shows through walls and furniture
	float const cs_occludedAlpha     = 0.35f;

	//-- thickness, as fractions of the gizmo size
	float const cs_ringBandWidth     = 0.07f;
	float const cs_shaftWidth        = 0.045f;
	float const cs_coneLength        = 0.22f;
	float const cs_coneRadius        = 0.08f;
	int const   cs_coneSides         = 12;

	typedef std::vector<Vector> Triangles;

	//-- one draw call per handle: a triangle list in world space, single colour
	void drawTriangles (Triangles const & triangles, VectorArgb const & color)
	{
		if (triangles.empty ())
			return;

		VertexBufferFormat format;
		format.setPosition ();
		format.setColor0 ();
		DynamicVertexBuffer vertexBuffer (format);

		vertexBuffer.lock (static_cast<int> (triangles.size ()));
		{
			VertexBufferWriteIterator v = vertexBuffer.begin ();
			for (Triangles::const_iterator i = triangles.begin (); i != triangles.end (); ++i, ++v)
			{
				v.setPosition (*i);
				v.setColor0 (color);
			}
		}
		vertexBuffer.unlock ();

		Graphics::setVertexBuffer (vertexBuffer);
		Graphics::drawTriangleList ();
	}

	void addQuad (Triangles & out, Vector const & a, Vector const & b, Vector const & c, Vector const & d)
	{
		out.push_back (a); out.push_back (b); out.push_back (c);
		out.push_back (a); out.push_back (c); out.push_back (d);
	}

	//-- a strip of constant world width through the points that always faces the eye
	void addRibbon (Triangles & out, std::vector<Vector> const & points, bool closed, Vector const & eye, float halfWidth)
	{
		size_t const count = points.size ();
		if (count < 2)
			return;

		std::vector<Vector> sides (count);
		for (size_t i = 0; i < count; ++i)
		{
			size_t const prev = (i == 0) ? (closed ? count - 1 : 0) : i - 1;
			size_t const next = (i == count - 1) ? (closed ? 0 : count - 1) : i + 1;
			Vector const tangent = points [next] - points [prev];
			Vector side = tangent.cross (points [i] - eye);
			if (!side.normalize ())
				side = Vector::unitY;
			sides [i] = side * halfWidth;
		}

		size_t const segments = closed ? count : count - 1;
		for (size_t i = 0; i < segments; ++i)
		{
			size_t const j = (i + 1) % count;
			addQuad (out, points [i] - sides [i], points [i] + sides [i], points [j] + sides [j], points [j] - sides [j]);
		}
	}

	//-- solid cone with its base on base, pointing along axis
	void addCone (Triangles & out, Vector const & base, Vector const & axis, float length, float radius)
	{
		Vector u = axis.cross (fabsf (axis.y) < 0.9f ? Vector::unitY : Vector::unitX);
		IGNORE_RETURN (u.normalize ());
		Vector w = axis.cross (u);
		IGNORE_RETURN (w.normalize ());

		Vector const tip = base + axis * length;
		for (int i = 0; i < cs_coneSides; ++i)
		{
			float const a0 = PI_TIMES_2 * static_cast<float> (i) / static_cast<float> (cs_coneSides);
			float const a1 = PI_TIMES_2 * static_cast<float> (i + 1) / static_cast<float> (cs_coneSides);
			Vector const p0 = base + (u * cosf (a0) + w * sinf (a0)) * radius;
			Vector const p1 = base + (u * cosf (a1) + w * sinf (a1)) * radius;
			out.push_back (tip);  out.push_back (p0); out.push_back (p1);
			out.push_back (base); out.push_back (p1); out.push_back (p0);
		}
	}

	VectorArgb axisColor (int axis, float alpha, bool active, bool enabled)
	{
		if (!enabled)
			return VectorArgb (alpha, 0.35f, 0.35f, 0.35f);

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

void DecorCamera::setPitchRollAllowed (bool const allowed)
{
	s_pitchRollAllowed = allowed;
}

//-------------------------------------------------------------------

bool DecorCamera::isHandleEnabled (Handle const handle)
{
	if (handle == H_none)
		return false;

	if (s_mode == GM_rotate && (handle == H_x || handle == H_z))
		return s_pitchRollAllowed;

	return true;
}

//-------------------------------------------------------------------

DecorCamera::Handle DecorCamera::pickHandle (int const screenX, int const screenY) const
{
	Vector origin;
	Vector axes [3];
	float size = 0.0f;
	if (!getGizmoFrame (origin, axes, size))
		return H_none;

	float const mx = static_cast<float> (screenX);
	float const my = static_cast<float> (screenY);

	Handle best = H_none;
	float bestDistance = cs_pickPixels;

	for (int i = 0; i < 3; ++i)
	{
		Handle const handle = static_cast<Handle> (H_x + i);
		if (!isHandleEnabled (handle))
			continue;

		//-- the handle as a polyline in world space
		std::vector<Vector> points;
		bool closed = false;
		if (s_mode == GM_move)
		{
			points.push_back (origin);
			points.push_back (origin + axes [i] * size);
		}
		else
		{
			Vector const & u = axes [(i + 1) % 3];
			Vector const & w = axes [(i + 2) % 3];
			for (int k = 0; k < cs_ringTessellation; ++k)
			{
				float const angle = PI_TIMES_2 * static_cast<float> (k) / static_cast<float> (cs_ringTessellation);
				points.push_back (origin + (u * cosf (angle) + w * sinf (angle)) * size);
			}
			closed = true;
		}

		//-- distance from the cursor to each projected segment
		size_t const segments = closed ? points.size () : points.size () - 1;
		for (size_t k = 0; k < segments; ++k)
		{
			float ax, ay, bx, by;
			if (!projectInWorldSpace (points [k], &ax, &ay, 0, false) || !projectInWorldSpace (points [(k + 1) % points.size ()], &bx, &by, 0, false))
				continue;

			float const dx = bx - ax;
			float const dy = by - ay;
			float const lengthSquared = dx * dx + dy * dy;
			float t = lengthSquared > 0.0f ? ((mx - ax) * dx + (my - ay) * dy) / lengthSquared : 0.0f;
			t = std::max (0.0f, std::min (1.0f, t));
			float const px = ax + dx * t - mx;
			float const py = ay + dy * t - my;
			float const distance = sqrtf (px * px + py * py);
			if (distance < bestDistance)
			{
				bestDistance = distance;
				best = handle;
			}
		}
	}

	return best;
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
		Graphics::setStaticShader (ShaderTemplateList::get3dVertexColorZStaticShader ());
		drawBoxAround (*hover, VectorArgb (cs_glowAlpha, 0.55f, 0.6f, 0.6f));
	}

	Object const * const target = NetworkIdManager::getObjectById (s_target);
	if (!target)
		return;

	//-- selected item: box shows faintly through geometry, then solid where visible
	Graphics::setStaticShader (ShaderTemplateList::get3dVertexColorAStaticShader ());
	drawBoxAround (*target, VectorArgb (cs_occludedAlpha, 1.0f, 0.85f, 0.2f));
	Graphics::setStaticShader (ShaderTemplateList::get3dVertexColorZStaticShader ());
	drawBoxAround (*target, VectorArgb (cs_glowAlpha, 1.0f, 0.85f, 0.2f));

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

	float const alpha = occludedPass ? cs_occludedAlpha : cs_glowAlpha;
	Vector const eye = getPosition_w ();

	GlCullMode const oldCullMode = Graphics::getCullMode ();
	Graphics::setCullMode (GCM_none);
	Graphics::setStaticShader (occludedPass ? ShaderTemplateList::get3dVertexColorAStaticShader () : ShaderTemplateList::get3dVertexColorZStaticShader ());
	Graphics::setObjectToWorldTransformAndScale (Transform::identity, Vector::xyz111);

	for (int i = 0; i < 3; ++i)
	{
		bool const active = (s_activeHandle == static_cast<Handle> (H_x + i));
		Triangles triangles;

		if (s_mode == GM_move)
		{
			//-- shaft ribbon from the origin to the cone base, then the cone
			float const coneLength = size * cs_coneLength;
			Vector const coneBase = origin + axes [i] * (size - coneLength);

			std::vector<Vector> shaft;
			shaft.push_back (origin);
			shaft.push_back (coneBase);
			addRibbon (triangles, shaft, false, eye, size * cs_shaftWidth * 0.5f);
			addCone (triangles, coneBase, axes [i], coneLength, size * cs_coneRadius);
		}
		else
		{
			//-- band in the plane of the other two axes (normal = axes[i])
			Vector const & u = axes [(i + 1) % 3];
			Vector const & w = axes [(i + 2) % 3];

			std::vector<Vector> ring (cs_ringTessellation);
			for (int k = 0; k < cs_ringTessellation; ++k)
			{
				float const angle = PI_TIMES_2 * static_cast<float> (k) / static_cast<float> (cs_ringTessellation);
				ring [k] = origin + (u * cosf (angle) + w * sinf (angle)) * size;
			}
			addRibbon (triangles, ring, true, eye, size * cs_ringBandWidth * 0.5f);
		}

		drawTriangles (triangles, axisColor (i, alpha, active, isHandleEnabled (static_cast<Handle> (H_x + i))));
	}

	Graphics::setCullMode (oldCullMode);
}

//===================================================================
