#pragma once

#include <d3dx9tex.h>
#include "TextureCompression.h"

namespace SurfaceCopy
{
	inline unsigned bytesPerUnit(D3DFORMAT format)
	{
		switch (format)
		{
		case D3DFMT_A8:
		case D3DFMT_L8: return 1;
		case D3DFMT_A1R5G5B5:
		case D3DFMT_A4R4G4B4:
		case D3DFMT_R5G6B5: return 2;
		case D3DFMT_R8G8B8: return 3;
		case D3DFMT_X8R8G8B8:
		case D3DFMT_A8R8G8B8: return 4;
		case D3DFMT_A16B16G16R16F:
		case D3DFMT_DXT1: return 8;
		case D3DFMT_A32B32G32R32F:
		case D3DFMT_DXT2:
		case D3DFMT_DXT3:
		case D3DFMT_DXT4:
		case D3DFMT_DXT5: return 16;
		default: return 0;
		}
	}

	inline bool validRect(RECT const &r, D3DSURFACE_DESC const &desc)
	{
		return r.left >= 0 && r.top >= 0 && r.right > r.left && r.bottom > r.top &&
			static_cast<UINT>(r.right) <= desc.Width && static_cast<UINT>(r.bottom) <= desc.Height;
	}

	inline bool rgb(D3DFORMAT f)
	{
		return f == D3DFMT_R8G8B8 || f == D3DFMT_X8R8G8B8 || f == D3DFMT_A8R8G8B8;
	}

	inline bool packed(D3DFORMAT f)
	{
		return f == D3DFMT_R5G6B5 || f == D3DFMT_A1R5G5B5 || f == D3DFMT_A4R4G4B4;
	}

	inline BYTE expand(unsigned value, unsigned maximum)
	{
		return BYTE((value * 255 + maximum / 2) / maximum);
	}

	inline void unpack(WORD v, D3DFORMAT f, BYTE *out)
	{
		if (f == D3DFMT_A4R4G4B4)
		{
			for (int i = 0; i < 4; ++i)
				out[i] = BYTE(((v >> (4*i)) & 15) * 17);
			return;
		}
		bool const green6 = f == D3DFMT_R5G6B5;
		out[0] = expand(v & 31, 31);
		out[1] = green6 ? expand((v >> 5) & 63, 63) : expand((v >> 5) & 31, 31);
		out[2] = expand((v >> (green6 ? 11 : 10)) & 31, 31);
		out[3] = green6 || (v & 0x8000) ? 255 : 0;
	}

	inline unsigned quantize(unsigned value, unsigned maximum)
	{
		return (value * maximum + 127) / 255;
	}

	inline WORD pack(BYTE const *in, D3DFORMAT f)
	{
		if (f == D3DFMT_A4R4G4B4)
			return WORD(quantize(in[0], 15) | (quantize(in[1], 15) << 4) |
				(quantize(in[2], 15) << 8) | (quantize(in[3], 15) << 12));
		if (f == D3DFMT_R5G6B5)
			return WORD(quantize(in[0], 31) | (quantize(in[1], 63) << 5) | (quantize(in[2], 31) << 11));
		return WORD(quantize(in[0], 31) | (quantize(in[1], 31) << 5) |
			(quantize(in[2], 31) << 10) | ((in[3] >> 7) << 15));
	}

	inline bool canDecode(D3DFORMAT f)
	{
		return f == D3DFMT_DXT1 || f == D3DFMT_DXT3 || f == D3DFMT_DXT5;
	}

	inline void decodeBlock(BYTE const *block, D3DFORMAT f, BYTE *out, int pitch)
	{
		BYTE const *color = f == D3DFMT_DXT1 ? block : block + 8;
		WORD endpoints[2];
		memcpy(endpoints, color, sizeof(endpoints));
		BYTE palette[4][4] = {};
		unpack(endpoints[0], D3DFMT_R5G6B5, palette[0]);
		unpack(endpoints[1], D3DFMT_R5G6B5, palette[1]);
		// Match the legacy reader's endpoint ordering even for explicit alpha blocks.
		bool const fourColors = endpoints[0] > endpoints[1];
		palette[2][3] = 255;
		palette[3][3] = fourColors ? 255 : 0;
		for (int c = 0; c < 3; ++c)
		{
			unsigned const shift = c == 0 ? 0 : c == 1 ? 5 : 11;
			unsigned const mask = c == 1 ? 63 : 31;
			unsigned const a = (endpoints[0] >> shift) & mask;
			unsigned const b = (endpoints[1] >> shift) & mask;
			if (fourColors)
			{
				palette[2][c] = expand(2*a+b, 3*mask);
				palette[3][c] = expand(a+2*b, 3*mask);
			}
			else
			{
				palette[2][c] = expand(a+b, 2*mask);
				// At exactly 127.5 the old floating point decoder rounded these
				// five-bit endpoint pairs down. Keep that result independent of FPU mode.
				static bool const roundDown[32] = {
					false,true,true,true,false,true,true,true, false,false,true,false,false,false,true,false,
					false,true,false,false,false,true,false,false, false,true,false,false,false,true,false,false};
				if (mask == 31 && a+b == 31 && roundDown[a])
					palette[2][c] = 127;
			}
		}

		BYTE alpha[8] = {};
		unsigned __int64 indices = 0;
		if (f == D3DFMT_DXT5)
		{
			alpha[0] = block[0];
			alpha[1] = block[1];
			unsigned const steps = alpha[0] > alpha[1] ? 7 : 5;
			alpha[7] = 255;
			for (unsigned i = 1; i < steps; ++i)
				alpha[i+1] = BYTE(((steps-i)*alpha[0] + i*alpha[1] + steps/2) / steps);
			memcpy(&indices, block+2, 6);
		}
		for (int y = 0; y < 4; ++y)
			for (int x = 0; x < 4; ++x)
			{
				BYTE *pixel = out + y*pitch + 4*x;
				memcpy(pixel, palette[(color[4+y] >> (2*x)) & 3], 4);
				if (f == D3DFMT_DXT3)
					pixel[3] = BYTE(((block[2*y+x/2] >> (4*(x%2))) & 15) * 17);
				else if (f == D3DFMT_DXT5)
				{
					pixel[3] = alpha[indices & 7];
					indices >>= 3;
				}
			}
	}

	// S_FALSE means no bytes were written and the original converter can take over.
	inline HRESULT tryCopy(IDirect3DSurface9 *dst, RECT const *dr, IDirect3DSurface9 *src, RECT const *sr)
	{
		D3DSURFACE_DESC d, s;
		if (dst == src || FAILED(dst->GetDesc(&d)) || FAILED(src->GetDesc(&s)) ||
			d.Pool == D3DPOOL_DEFAULT || s.Pool == D3DPOOL_DEFAULT)
			return S_FALSE;

		RECT const fullDst = {0, 0, LONG(d.Width), LONG(d.Height)};
		RECT const fullSrc = {0, 0, LONG(s.Width), LONG(s.Height)};
		RECT const &to = dr ? *dr : fullDst;
		RECT const &from = sr ? *sr : fullSrc;
		if (!validRect(to, d) || !validRect(from, s))
			return S_FALSE;
		LONG width = to.right - to.left;
		LONG rows = to.bottom - to.top;
		unsigned const db = bytesPerUnit(d.Format);
		unsigned const sb = bytesPerUnit(s.Format);
		bool const encode = rgb(s.Format) && canDecode(d.Format);
		bool const decode = canDecode(s.Format) && d.Format == D3DFMT_A8R8G8B8;
		bool const toPacked = rgb(s.Format) && packed(d.Format);
		bool const fromPacked = packed(s.Format) && d.Format == D3DFMT_A8R8G8B8;
		if (!db || !sb || width != from.right - from.left || rows != from.bottom - from.top ||
			(d.Format != s.Format && !encode && !decode && !toPacked && !fromPacked && !(rgb(d.Format) && rgb(s.Format))))
			return S_FALSE;

		// Copy only whole compressed blocks. Leave partial blocks and small mips to D3DX.
		if (encode || (s.Format >= D3DFMT_DXT1 && s.Format <= D3DFMT_DXT5))
		{
			if ((to.left | to.top | from.left | from.top | width | rows) & 3)
				return S_FALSE;
			width /= 4;
			rows /= 4;
		}

		D3DLOCKED_RECT input, output;
		if (FAILED(src->LockRect(&input, sr, D3DLOCK_READONLY)))
			return S_FALSE;
		if (FAILED(dst->LockRect(&output, dr, 0)))
		{
			HRESULT const hr = src->UnlockRect();
			return FAILED(hr) ? hr : S_FALSE;
		}

		for (LONG y = 0; y < rows; ++y)
		{
			BYTE const *in = static_cast<BYTE const *>(input.pBits) + y * (encode ? 4 : 1) * input.Pitch;
			BYTE *out = static_cast<BYTE *>(output.pBits) + y * (decode ? 4 : 1) * output.Pitch;
			if (s.Format == d.Format)
				memcpy(out, in, width * sb);
			else if (encode)
			{
				for (LONG x = 0; x < width; ++x)
					TextureCompression::encodeBlock(in + x*4*sb, input.Pitch, s.Format, out + x*db, d.Format);
			}
			else if (decode)
			{
				for (LONG x = 0; x < width; ++x)
					decodeBlock(in + x*sb, s.Format, out + 16*x, output.Pitch);
			}
			else if (toPacked || fromPacked)
			{
				for (LONG x = 0; x < width; ++x, in += sb, out += db)
				{
					WORD value;
					if (toPacked)
					{
						BYTE const pixel[4] = {in[0], in[1], in[2], s.Format == D3DFMT_A8R8G8B8 ? in[3] : BYTE(255)};
						value = pack(pixel, d.Format);
						memcpy(out, &value, sizeof(value));
					}
					else
					{
						memcpy(&value, in, sizeof(value));
						unpack(value, s.Format, out);
					}
				}
			}
			else
			{
				// Packed BGR channels are identical. An absent alpha channel is opaque.
				for (LONG x = 0; x < width; ++x, in += sb, out += db)
				{
					memcpy(out, in, 3);
					if (db == 4)
						out[3] = d.Format == D3DFMT_A8R8G8B8 ? 255 : 0;
				}
			}
		}
		HRESULT const write = dst->UnlockRect();
		HRESULT const read = src->UnlockRect();
		return FAILED(write) ? write : read;
	}

	inline HRESULT copy(IDirect3DSurface9 *dst, RECT const *dr, IDirect3DSurface9 *src, RECT const *sr)
	{
		HRESULT const result = tryCopy(dst, dr, src, sr);
		if (result != S_FALSE)
			return result;
		return D3DXLoadSurfaceFromSurface(dst, NULL, dr, src, NULL, sr, D3DX_FILTER_NONE, 0);
	}
}
