// CompositeDetail.h: size, levels and placement of a composed face, and which size a face gets.
// Arithmetic only, so that the tests use the same code as the game.
#ifndef INCLUDED_CompositeDetail_H
#define INCLUDED_CompositeDetail_H

namespace CompositeDetail
{
	// Small, Middle and Large are 1, 2 and 4 times the size written in the data (256, 512, 1024).
	// Off is the composition without levels, exactly as before.
	enum Size { Off = 0, Small = 1, Middle = 2, Large = 3 };

	int const cs_largest = 1024;

	inline void dimensions(int preferredWidth, int preferredHeight, int size, int &width, int &height)
	{
		int scale = 1 << (size - 1);
		while (scale > 1 && (preferredWidth * scale > cs_largest || preferredHeight * scale > cs_largest))
			scale >>= 1;
		width  = preferredWidth * scale;
		height = preferredHeight * scale;
	}

	inline int levelCount(int width, int height)
	{
		int count = 1;
		while ((width >> count) || (height >> count))
			++count;
		return count;
	}

	// A picture drawn over a whole canvas lands half a pixel to the right and below (Direct3D 9 counts from the
	// middle of the pixel). On the canvas of twice the data size this is 0.5 / (2 * preferred). Every level is moved
	// to that same place, so the levels lie exactly on each other and level 1 of Large is the canvas of scale 2.
	inline float shift(int preferred, int drawn)
	{
		return 0.5f / static_cast<float>(2 * preferred) - 0.5f / static_cast<float>(drawn);
	}

	// The move leaves the first row and column of the largest level empty. They are filled by a first round without it.
	inline int rounds(int preferredWidth, int preferredHeight, int width, int height)
	{
		return (width > 2 * preferredWidth || height > 2 * preferredHeight) ? 2 : 1;
	}

	// Pixels on the screen that a whole canvas would cover where a face stretches it most: 0.65 m
	// (measured on the eight head models: 0.31 to 0.33 m, one race 0.62 m).
	inline float pixels(float distance, float viewportHeight, float tangentOfHalfAngle)
	{
		float const cs_metersPerCanvas = 0.65f;
		float const nearest = distance > 0.2f ? distance : 0.2f;
		return cs_metersPerCanvas * viewportHeight / (2.0f * tangentOfHalfAngle * nearest);
	}

	int const cs_calmFrames = 90;

	// A larger canvas is asked for before its extra pixels can be seen, a smaller one only when they cannot be seen
	// any more, so a change shows no step. The gap between the limits and the calm frames stop changing to and fro.
	inline int wanted(int size, float seen, bool own, bool largeAllowed, int &calmFrames)
	{
		if (own)
			return Large;

		int const least = seen >= 448.0f ? Large : seen >= 224.0f ? Middle : Small;
		int const most  = seen >  320.0f ? Large : seen >  160.0f ? Middle : Small;

		if (least > size)
		{
			calmFrames = 0;
			return (least == Large && !largeAllowed) ? Middle : least;
		}

		if (most >= size)
			calmFrames = 0;
		else if (++calmFrames >= cs_calmFrames)
		{
			calmFrames = 0;
			return most;
		}
		return size;
	}
}

#endif
