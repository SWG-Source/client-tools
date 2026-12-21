#pragma once

class CellProperty;
class RenderWorldCamera;
class Transform;

// Client-owned camera boundary. No backend handles or graphics library types.
namespace SceneVisibility
{
	enum class PlacementChange { Registration, Cell, Transform };

	constexpr bool bindsCell(PlacementChange change)
	{
		return change != PlacementChange::Transform;
	}

	constexpr bool usesUnitScale(PlacementChange change, bool skeletal)
	{
		return change != PlacementChange::Registration && skeletal;
	}

	struct ClipRect
	{
		int x, y, width, height;
	};

	constexpr ClipRect clipRect(int x, int y, int left, int top, int right, int bottom)
	{
		return {x + left, y + top, right - left, bottom - top};
	}

	struct Viewport
	{
		int width, height;
		bool occlusion, frustum;

		constexpr bool matches(Viewport const &other) const
		{
			return width == other.width && height == other.height &&
				occlusion == other.occlusion && frustum == other.frustum;
		}
	};

	struct View
	{
		Viewport viewport;
		float left, bottom, right, top, nearZ, farZ;
		bool minimumCoverage;
		int portalDepth;
	};

	template<class Corner>
	constexpr View perspective(Viewport viewport, Corner const &upperLeft, Corner const &lowerRight,
		float farZ, bool minimumCoverage, bool traversePortals)
	{
		return {viewport, upperLeft.x, lowerRight.y, lowerRight.x, upperLeft.y,
			upperLeft.z, farZ, minimumCoverage, traversePortals ? 8 : 0};
	}

	// Setup precedes environment drawing. Resolution must deliver callbacks
	// synchronously before the caller restores exclusions and camera state.
	class Camera
	{
	public:
		virtual ~Camera() {}
		virtual void configure(RenderWorldCamera const &, CellProperty const &, Transform const &, View const &) = 0;
		virtual void resolve() = 0;
#ifdef _DEBUG
		virtual void reportMetrics() const = 0;
#endif
	};
}
