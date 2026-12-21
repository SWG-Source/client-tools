#pragma once

namespace SceneVisibility
{
	struct Point { float x, y, z; };
	struct Bounds { Point low, high; };

	constexpr float sphereRadius(float radius)
	{
		return radius <= 0.f ? 0.1f : radius;
	}

	constexpr bool inverted(Bounds box)
	{
		return box.high.x < box.low.x || box.high.y < box.low.y || box.high.z < box.low.z;
	}

	constexpr Bounds boxBounds(Bounds box)
	{
		if (inverted(box))
			return {{-0.05f, -0.05f, -0.05f}, {0.05f, 0.05f, 0.05f}};

		// Preserve the upper face when expanding a zero-width axis.
		if (box.low.x == box.high.x)
			box.low.x -= 0.05f;
		if (box.low.y == box.high.y)
			box.low.y -= 0.05f;
		if (box.low.z == box.high.z)
			box.low.z -= 0.05f;
		return box;
	}
}
