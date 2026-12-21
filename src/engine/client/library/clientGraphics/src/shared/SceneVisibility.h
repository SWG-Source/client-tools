#pragma once

class CellProperty;
class RenderWorldCamera;
class Transform;

// Client-owned camera boundary. No backend handles or graphics library types.
namespace SceneVisibility
{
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
	};
}
