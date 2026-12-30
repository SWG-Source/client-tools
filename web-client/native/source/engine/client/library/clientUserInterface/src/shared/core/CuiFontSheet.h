//======================================================================
//
// CuiFontSheet.h
//
// Makes a sheet of letters 2, 3 or 4 times larger with clean edges, from the player's own sheet. Every letter keeps its
// place and its width: texel (x, y) of the old sheet is the block (x * n, y * n) of the new one. Needs no engine header.
//
// The old letters are drawn dot by dot. Between four dots the ink runs straight along edges, square around lone corners,
// and as a band where two dots meet at their corners, so slanted strokes no longer look like stairs.
//
//======================================================================

#ifndef INCLUDED_CuiFontSheet_H
#define INCLUDED_CuiFontSheet_H

#include <cstring>
#include <vector>

//----------------------------------------------------------------------

namespace CuiFontSheet
{
	typedef unsigned char Byte;

	enum { MAX_FACTOR = 4 };

	// 1 means: keep the old sheet
	inline int getFactor (float const scale)
	{
		if (!(scale > 1.0f))
			return 1;
		int n = static_cast<int> (scale);
		if (static_cast<float> (n) < scale - 0.01f)
			++n;
		return n < 2 ? 2 : (n > MAX_FACTOR ? static_cast<int> (MAX_FACTOR) : n);
	}

	inline float smaller (float const a, float const b) { return a < b ? a : b; }
	inline float larger  (float const a, float const b) { return a > b ? a : b; }

	// ink at (u, v) between the dots a (0,0), b (1,0), c (0,1), d (1,1)
	inline float ink (float const a, float const b, float const c, float const d, float const u, float const v)
	{
		float const plain = (a * (1.0f - u) + b * u) * (1.0f - v) + (c * (1.0f - u) + d * u) * v;
		float const shift = u - v;
		float const band  = 1.0f - (shift < 0.0f ? -shift : shift);
		float const cross = u + v - 1.0f;
		float const other = 1.0f - (cross < 0.0f ? -cross : cross);

		// two dots touching at their corners
		float const falling = smaller (a, d) - larger (b, c);
		if (falling > 0.0f)
			return plain + falling * (band - ((1.0f - u) * (1.0f - v) + u * v));
		float const rising = smaller (b, c) - larger (a, d);
		if (rising > 0.0f)
			return plain + rising * (other - (u * (1.0f - v) + (1.0f - u) * v));

		// halfway between a rounded and a square corner, so dots keep their weight
		float const lone = larger (larger (a, d), larger (b, c));
		float square = plain;
		if (a == lone && b + c + d < a * 0.5f)      square = a * smaller (1.0f - u, 1.0f - v);
		else if (b == lone && a + c + d < b * 0.5f) square = b * smaller (u, 1.0f - v);
		else if (c == lone && a + b + d < c * 0.5f) square = c * smaller (1.0f - u, v);
		else if (d == lone && a + b + c < d * 0.5f) square = d * smaller (u, v);
		return (plain + square) * 0.5f;
	}

	// in: width * height pixels, 4 bytes each, alpha last. False when the sheet is not a sheet of white letters or when
	// the letters would become clearly lighter or heavier; the old sheet is used then.
	inline bool enlarge (Byte const * const in, int const width, int const height, int const n, std::vector<Byte> & out)
	{
		if (n < 2 || n > MAX_FACTOR || width < 2 || height < 2)
			return false;

		int i;
		int const count = width * height;
		double before = 0.0;
		for (i = 0; i < count; ++i)
		{
			Byte const * const p = in + i * 4;
			if (p [3] && (p [0] != 255 || p [1] != 255 || p [2] != 255))
				return false;
			before += p [3];
		}
		if (before == 0.0)
			return false;

		int const samples = 4;
		float const step = 1.0f / static_cast<float> (samples);
		int const outWidth = width * n;
		out.assign (static_cast<size_t> (outWidth) * static_cast<size_t> (height * n) * 4, 255);

		// With an even factor a new texel lies between the same four dots throughout, and most sheets only know ink and no
		// ink: 16 patterns per place, worked out once each.
		int known [16][MAX_FACTOR * MAX_FACTOR];
		memset (known, -1, sizeof (known));

		double after = 0.0;
		for (int y = 0; y < height * n; ++y)
		{
			Byte * const row = &out [static_cast<size_t> (y) * outWidth * 4];
			for (int x = 0; x < outWidth; ++x)
			{
				int const blockX = x / n, blockY = y / n;
				int const x0 = blockX > 0 ? blockX - 1 : 0, x1 = blockX < width - 1 ? blockX + 1 : blockX;
				int const y0 = blockY > 0 ? blockY - 1 : 0, y1 = blockY < height - 1 ? blockY + 1 : blockY;
				Byte const own = in [(blockY * width + blockX) * 4 + 3];
				bool flat = true;
				for (int ny = y0; ny <= y1 && flat; ++ny)
					for (int nx = x0; nx <= x1 && flat; ++nx)
						flat = in [(ny * width + nx) * 4 + 3] == own;
				if (flat)
				{
					row [x * 4 + 3] = own;
					after += own;
					continue;
				}

				int * remembered = 0;
				if ((n & 1) == 0)
				{
					int const left = x % n < n / 2 ? blockX - 1 : blockX, up = y % n < n / 2 ? blockY - 1 : blockY;
					int pattern = 0;
					bool plain = true;
					for (int corner = 0; corner < 4; ++corner)
					{
						int cx = left + (corner & 1), cy = up + (corner >> 1);
						cx = cx < 0 ? 0 : (cx > width - 1 ? width - 1 : cx);
						cy = cy < 0 ? 0 : (cy > height - 1 ? height - 1 : cy);
						Byte const alpha = in [(cy * width + cx) * 4 + 3];
						plain = plain && (alpha == 0 || alpha == 255);
						pattern |= (alpha & 1) << corner;
					}
					if (plain)
						remembered = &known [pattern][(y % n) * n + x % n];
					if (remembered && *remembered >= 0)
					{
						row [x * 4 + 3] = static_cast<Byte> (*remembered);
						after += *remembered;
						continue;
					}
				}

				float sum = 0.0f;

				for (int sy = 0; sy < samples; ++sy)
				{
					float const fy = (static_cast<float> (y) + (static_cast<float> (sy) + 0.5f) * step) / static_cast<float> (n) - 0.5f;
					int const iy = fy < 0.0f ? -1 : static_cast<int> (fy);
					int const ya = iy < 0 ? 0 : iy, yb = iy + 1 > height - 1 ? height - 1 : iy + 1;
					for (int sx = 0; sx < samples; ++sx)
					{
						float const fx = (static_cast<float> (x) + (static_cast<float> (sx) + 0.5f) * step) / static_cast<float> (n) - 0.5f;
						int const ix = fx < 0.0f ? -1 : static_cast<int> (fx);
						int const xa = ix < 0 ? 0 : ix, xb = ix + 1 > width - 1 ? width - 1 : ix + 1;
						float const value = ink (
							in [(ya * width + xa) * 4 + 3] / 255.0f, in [(ya * width + xb) * 4 + 3] / 255.0f,
							in [(yb * width + xa) * 4 + 3] / 255.0f, in [(yb * width + xb) * 4 + 3] / 255.0f,
							fx - static_cast<float> (ix), fy - static_cast<float> (iy));
						float const hard = (value - 0.5f) * 8.0f + 0.5f;
						sum += hard < 0.0f ? 0.0f : (hard > 1.0f ? 1.0f : hard);
					}
				}
				row [x * 4 + 3] = static_cast<Byte> (sum * step * step * 255.0f + 0.5f);
				after += row [x * 4 + 3];
				if (remembered)
					*remembered = row [x * 4 + 3];
			}
		}

		double const weight = after / (before * n * n);
		return weight > 0.92 && weight < 1.08;
	}
}

//======================================================================

#endif
