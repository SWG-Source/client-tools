#pragma once

#include <d3dx9tex.h>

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
		if (!db || !sb || width != from.right - from.left || rows != from.bottom - from.top ||
			(d.Format != s.Format && !(rgb(d.Format) && rgb(s.Format))))
			return S_FALSE;

		// Copy only whole compressed blocks. Leave partial blocks and small mips to D3DX.
		if (s.Format >= D3DFMT_DXT1 && s.Format <= D3DFMT_DXT5)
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
			BYTE const *in = static_cast<BYTE const *>(input.pBits) + y * input.Pitch;
			BYTE *out = static_cast<BYTE *>(output.pBits) + y * output.Pitch;
			if (s.Format == d.Format)
				memcpy(out, in, width * sb);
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
