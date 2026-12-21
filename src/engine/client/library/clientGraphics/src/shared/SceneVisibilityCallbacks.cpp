#include "clientGraphics/FirstClientGraphics.h"
#include "SceneVisibilityCallbacks.h"
#include "SceneVisibility.h"

#include "clientGraphics/Graphics.h"
#include "clientGraphics/ShaderPrimitiveSorter.h"
#include "sharedDebug/DebugFlags.h"
#include "sharedDebug/Profiler.h"
#include "sharedFoundation/Production.h"
#include "sharedObject/Appearance.h"
#include "sharedObject/CellProperty.h"
#include "sharedObject/Object.h"
#include <typeinfo>

namespace SceneVisibility
{
#if PRODUCTION == 0
	static bool profileRenderCall;
#endif

	Callbacks::Callbacks(CellReporter report)
	: m_report(report), m_scissor(Graphics::supportsScissorRect()), m_x(0), m_y(0), m_rendered()
	{
#if PRODUCTION == 0
		DebugFlags::registerFlag(profileRenderCall, "ClientGraphics/Dpvs", "profileInstanceVisibleRenderCall");
#endif
	}

	void Callbacks::begin(CellProperty const &origin, int viewportX, int viewportY)
	{
		m_x = viewportX;
		m_y = viewportY;
		m_rendered.clear();
		ShaderPrimitiveSorter::pushCell(origin);
	}

	void Callbacks::end()
	{
		ShaderPrimitiveSorter::popCell();
		if (m_scissor)
			Graphics::setScissorRect(false, 0, 0, 0, 0);
	}

	void Callbacks::cellVisible(CellProperty const &cell)
	{
		m_report(&cell);
		cell.callPreVisibilityTraversalRenderHookFunctions();
	}

	void Callbacks::enterPortal(CellProperty const &destination)
	{
		ShaderPrimitiveSorter::pushCell(destination);
	}

	void Callbacks::leavePortal()
	{
		ShaderPrimitiveSorter::popCell();
	}

	void Callbacks::setScissor(int left, int top, int right, int bottom)
	{
		if (m_scissor)
		{
			ClipRect const rect = clipRect(m_x, m_y, left, top, right, bottom);
			Graphics::setScissorRect(true, rect.x, rect.y, rect.width, rect.height);
		}
	}

	void Callbacks::region(Object const &object, bool enabled)
	{
		object.setRegionOfInfluenceEnabled(enabled);
	}

	void Callbacks::prepare(Appearance const &appearance, Object const &owner, Transform const *overridePose)
	{
		m_rendered.insert(owner.getNetworkId());
		appearance.setTransform_w(overridePose ? *overridePose : owner.getTransform_o2w());
	}

	void Callbacks::immediate(Appearance const &appearance, Transform const *overridePose)
	{
		if (Object const *owner = appearance.getOwner())
			prepare(appearance, *owner, overridePose);
		appearance.preRender();
		appearance.setRenderedThisFrame();
	}

	bool Callbacks::visible(Appearance const &appearance, Transform const *overridePose)
	{
		Object const *owner = appearance.getOwner();
		NOT_NULL(owner);
		if (!owner || !owner->isActive())
			return false;
		prepare(appearance, *owner, overridePose);
#if PRODUCTION == 0
		char const *const typeName = profileRenderCall ? typeid(appearance).name() : NULL;
		NP_PROFILER_BLOCK_DEFINE(profilerBlockRenderCall, typeName);
		if (typeName)
			NP_PROFILER_BLOCK_ENTER(profilerBlockRenderCall);
#endif
		appearance.render();
		appearance.setRenderedThisFrame();
#if PRODUCTION == 0
		if (typeName)
			NP_PROFILER_BLOCK_LEAVE(profilerBlockRenderCall);
#endif
		return true;
	}

	bool Callbacks::wasRendered(NetworkId const &id) const
	{
		return m_rendered.find(id) != m_rendered.end();
	}
}
