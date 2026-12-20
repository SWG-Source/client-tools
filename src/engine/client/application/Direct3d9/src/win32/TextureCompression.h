#pragma once

#include <d3d9.h>
#include <string.h>
#include <limits.h>

// Encode one complete 4x4 block. All color channels below are in BGR order.
namespace TextureCompression
{
	struct Pixel
	{
		BYTE bgr[3];
		BYTE alpha;
	};

	inline int distanceSquared(Pixel const &a, Pixel const &b)
	{
		int const b0 = a.bgr[0] - b.bgr[0];
		int const g0 = a.bgr[1] - b.bgr[1];
		int const r0 = a.bgr[2] - b.bgr[2];
		return b0*b0 + g0*g0 + r0*r0;
	}

	inline WORD rgb565(Pixel const &p)
	{
		return WORD(((p.bgr[2]*31+127)/255 << 11) | ((p.bgr[1]*63+127)/255 << 5) | ((p.bgr[0]*31+127)/255));
	}

	inline BYTE fit(int numerator, int denominator)
	{
		if (numerator <= 0)
			return 0;
		if (numerator >= 255*denominator)
			return 255;
		return BYTE((numerator + denominator/2) / denominator);
	}

	inline void encodeColors(Pixel const *pixels, bool cutout, BYTE *out)
	{
		// Start with the most distant visible pair. Transparent DXT1 pixels
		// have a reserved index and must not influence the fitted colors.
		int longest = -1;
		WORD a = 0, b = 0;
		for (int i = 0; i < 16; ++i)
		{
			if (cutout && pixels[i].alpha < 128)
				continue;
			for (int j = i; j < 16; ++j)
			{
				if (cutout && pixels[j].alpha < 128)
					continue;
				int const distance = distanceSquared(pixels[i], pixels[j]);
				if (distance > longest)
				{
					longest = distance;
					a = rgb565(pixels[i]);
					b = rgb565(pixels[j]);
				}
			}
		}

		int const scale = cutout ? 2 : 3;
		int best = INT_MAX;
		for (int pass = 0; pass < 4; ++pass)
		{
			if (cutout ? a > b : a < b)
			{
				WORD const tmp = a;
				a = b;
				b = tmp;
			}
			// Always select the four-color mode for opaque and explicit-alpha blocks.
			if (!cutout && a == b)
			{
				if (a < 65535)
					++a;
				else
					--b;
			}
			Pixel palette[4] = {};
			for (int c = 0; c < 3; ++c)
			{
				int const shift = c == 0 ? 0 : c == 1 ? 5 : 11;
				int const mask = c == 1 ? 63 : 31;
				int const u = (a >> shift) & mask;
				int const v = (b >> shift) & mask;
				for (int k = 0; k <= scale; ++k)
					palette[k].bgr[c] = BYTE((((scale-k)*u + k*v)*255 + scale*mask/2) / (scale*mask));
			}

			// Assign nearest palette entries, then solve the two-endpoint
			// least-squares problem for those assignments. Keep the best quantized fit.
			DWORD indices = 0;
			int error = 0, aa = 0, ab = 0, bb = 0;
			int left[3] = {}, right[3] = {};
			for (int i = 0; i < 16; ++i)
			{
				Pixel const &p = pixels[i];
				if (cutout && p.alpha < 128)
				{
					indices |= DWORD(3) << (2*i);
					continue;
				}
				int k = 0;
				int nearest = distanceSquared(p, palette[0]);
				for (int j = 1; j <= scale; ++j)
				{
					int const distance = distanceSquared(p, palette[j]);
					if (distance < nearest)
					{
						nearest = distance;
						k = j;
					}
				}
				error += nearest;
				indices |= DWORD(k == 0 ? 0 : k == scale ? 1 : k+1) << (2*i);
				int const u = scale-k;
				aa += u*u;
				ab += u*k;
				bb += k*k;
				for (int c = 0; c < 3; ++c)
				{
					left[c] += u*p.bgr[c]*scale;
					right[c] += k*p.bgr[c]*scale;
				}
			}
			if (error >= best)
				break;
			best = error;
			memcpy(out, &a, 2);
			memcpy(out+2, &b, 2);
			memcpy(out+4, &indices, 4);
			int const determinant = aa*bb - ab*ab;
			if (!determinant || !error)
				break;
			Pixel first = {}, last = {};
			for (int c = 0; c < 3; ++c)
			{
				first.bgr[c] = fit(bb*left[c] - ab*right[c], determinant);
				last.bgr[c] = fit(aa*right[c] - ab*left[c], determinant);
			}
			WORD const nextA = rgb565(first), nextB = rgb565(last);
			if (a == nextA && b == nextB)
				break;
			a = nextA;
			b = nextB;
		}
	}

	inline void encodeAlpha(Pixel const *pixels, BYTE *out)
	{
		BYTE low = 255, high = 0;
		for (int i = 0; i < 16; ++i)
		{
			if (pixels[i].alpha < low)
				low = pixels[i].alpha;
			if (pixels[i].alpha > high)
				high = pixels[i].alpha;
		}
		out[0] = high;
		out[1] = low;
		unsigned __int64 indices = 0;
		if (high != low)
			for (int i = 0; i < 16; ++i)
			{
				unsigned const k = ((high-pixels[i].alpha)*7 + (high-low)/2) / (high-low);
				unsigned __int64 const index = k == 0 ? 0 : k == 7 ? 1 : k+1;
				indices |= index << (3*i);
			}
		memcpy(out+2, &indices, 6);
	}

	inline void encodeBlock(BYTE const *in, int pitch, D3DFORMAT src, BYTE *out, D3DFORMAT dst)
	{
		Pixel pixels[16];
		bool cutout = false;
		for (int i = 0; i < 16; ++i)
		{
			BYTE const *p = in + (i/4)*pitch + (i%4)*(src == D3DFMT_R8G8B8 ? 3 : 4);
			memcpy(pixels[i].bgr, p, 3);
			pixels[i].alpha = src == D3DFMT_A8R8G8B8 ? p[3] : 255;
			if (pixels[i].alpha < 128)
				cutout = true;
		}
		if (dst == D3DFMT_DXT3)
			for (int i = 0; i < 8; ++i)
				out[i] = BYTE((pixels[2*i].alpha+8)/17 | (((pixels[2*i+1].alpha+8)/17) << 4));
		else if (dst == D3DFMT_DXT5)
			encodeAlpha(pixels, out);
		encodeColors(pixels, cutout && dst == D3DFMT_DXT1, out + (dst == D3DFMT_DXT1 ? 0 : 8));
	}
}
