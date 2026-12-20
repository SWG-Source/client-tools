#pragma once

#include <d3d9.h>
#pragma warning(push)
#pragma warning(disable: 4459)
#include <DirectXPackedVector.h>
#pragma warning(pop)
#include "TextureCompression.h"

namespace SurfaceCopy
{
	inline unsigned bytesPerUnit(D3DFORMAT format)
	{
		switch (format)
		{
		case D3DFMT_P8:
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
		bool const premultiplied = f == D3DFMT_DXT2 || f == D3DFMT_DXT4;
		float precise[4][3] = {};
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
			if (premultiplied)
			{
				// Divide before quantizing. A one-unit rounding error at low alpha
				// would otherwise be amplified when removing premultiplication.
				precise[0][c] = float(a)/mask;
				precise[1][c] = float(b)/mask;
				precise[2][c] = fourColors ? float(2*a+b)/(3*mask) : float(a+b)/(2*mask);
				precise[3][c] = fourColors ? float(a+2*b)/(3*mask) : 0.f;
			}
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
		float opacity[8] = {};
		unsigned __int64 indices = 0;
		if (f == D3DFMT_DXT5 || f == D3DFMT_DXT4)
		{
			alpha[0] = block[0];
			alpha[1] = block[1];
			unsigned const steps = alpha[0] > alpha[1] ? 7 : 5;
			alpha[7] = 255;
			for (unsigned i = 1; i < steps; ++i)
				alpha[i+1] = BYTE(((steps-i)*alpha[0] + i*alpha[1] + steps/2) / steps);
			if (premultiplied)
			{
				opacity[0] = alpha[0]/255.f;
				opacity[1] = alpha[1]/255.f;
				opacity[7] = 1.f;
				for (unsigned i = 1; i < steps; ++i)
					opacity[i+1] = float((steps-i)*alpha[0] + i*alpha[1])/(255*steps);
			}
			memcpy(&indices, block+2, 6);
		}
		for (int y = 0; y < 4; ++y)
			for (int x = 0; x < 4; ++x)
			{
				BYTE *pixel = out + y*pitch + 4*x;
				unsigned const index = (color[4+y] >> (2*x)) & 3;
				memcpy(pixel, palette[index], 4);
				float const a = f == D3DFMT_DXT4 ? opacity[indices & 7] : 0.f;
				if (f == D3DFMT_DXT3 || f == D3DFMT_DXT2)
					pixel[3] = BYTE(((block[2*y+x/2] >> (4*(x%2))) & 15) * 17);
				else if (f == D3DFMT_DXT5 || f == D3DFMT_DXT4)
				{
					pixel[3] = alpha[indices & 7];
					indices >>= 3;
				}
				if (premultiplied)
				{
					float const weight = f == D3DFMT_DXT2 ? pixel[3]/255.f : a;
					for (int c = 0; c < 3; ++c)
						pixel[c] = weight == 0 ? 0 : precise[index][c] >= weight ? 255 :
							BYTE(precise[index][c]*255/weight + 0.5f);
				}
			}
	}

	// S_FALSE means no bytes were written and the general converter can take over.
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

		// Copy only whole compressed blocks. Leave partial blocks and small mips to the general converter.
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

	inline bool compressed(D3DFORMAT f)
	{
		return f == D3DFMT_DXT1 || f == D3DFMT_DXT2 || f == D3DFMT_DXT3 ||
			f == D3DFMT_DXT4 || f == D3DFMT_DXT5;
	}

	inline bool floating(D3DFORMAT f)
	{
		return f == D3DFMT_A16B16G16R16F || f == D3DFMT_A32B32G32R32F;
	}

	inline void readFloat(BYTE const *p, D3DFORMAT f, float *rgba)
	{
		if (f == D3DFMT_A32B32G32R32F)
			memcpy(rgba, p, 16);
		else
			for (int i = 0; i < 4; ++i)
			{
				WORD half;
				memcpy(&half, p+2*i, 2);
				rgba[i] = DirectX::PackedVector::XMConvertHalfToFloat(half);
			}
	}

	inline void writeFloat(BYTE *p, D3DFORMAT f, float const *rgba)
	{
		if (f == D3DFMT_A32B32G32R32F)
			memcpy(p, rgba, 16);
		else
			for (int i = 0; i < 4; ++i)
			{
				WORD const half = DirectX::PackedVector::XMConvertFloatToHalf(rgba[i]);
				memcpy(p+2*i, &half, 2);
			}
	}

	inline BYTE normalized(float value)
	{
		return !(value > 0) ? 0 : value >= 1 ? 255 : BYTE(value*255 + 0.5f);
	}

	// Extended conversions use a single cached 4x4 source block. The common
	// aligned paths above never need a full image or intermediate surface.
	struct Reader
	{
		D3DLOCKED_RECT lock;
		D3DFORMAT format;
		BYTE const *last;
		BYTE tile[64];

		void read(int x, int y, BYTE *pixel)
		{
			BYTE const *base = static_cast<BYTE const *>(lock.pBits);
			if (compressed(format))
			{
				BYTE const *block = base + (y/4)*lock.Pitch + (x/4)*bytesPerUnit(format);
				if (last != block)
				{
					decodeBlock(block, format, tile, 16);
					last = block;
				}
				memcpy(pixel, tile + 16*(y%4) + 4*(x%4), 4);
				return;
			}
			BYTE const *p = base + y*lock.Pitch + x*bytesPerUnit(format);
			if (rgb(format))
			{
				memcpy(pixel, p, 3);
				pixel[3] = format == D3DFMT_A8R8G8B8 ? p[3] : 255;
			}
			else if (packed(format))
			{
				WORD v;
				memcpy(&v, p, 2);
				unpack(v, format, pixel);
			}
			else if (floating(format))
			{
				float rgba[4];
				readFloat(p, format, rgba);
				for (int i = 0; i < 4; ++i)
					pixel[i] = normalized(rgba[i == 3 ? 3 : 2-i]);
			}
			else
			{
				memset(pixel, format == D3DFMT_A8 ? 0 : *p, 3);
				pixel[3] = format == D3DFMT_A8 ? *p : 255;
			}
		}
	};

	inline void writePixel(BYTE *p, D3DFORMAT f, BYTE const *pixel)
	{
		if (rgb(f))
		{
			memcpy(p, pixel, 3);
			if (f != D3DFMT_R8G8B8)
				p[3] = f == D3DFMT_A8R8G8B8 ? pixel[3] : 0;
		}
		else if (packed(f))
		{
			WORD const value = pack(pixel, f);
			memcpy(p, &value, 2);
		}
		else if (floating(f))
		{
			float const rgba[] = {pixel[2]/255.f, pixel[1]/255.f, pixel[0]/255.f, pixel[3]/255.f};
			writeFloat(p, f, rgba);
		}
		else if (f == D3DFMT_A8)
			*p = pixel[3];
		else
			*p = BYTE((2126*pixel[2] + 7152*pixel[1] + 722*pixel[0] + 5000)/10000);
	}

	inline void encodeTile(BYTE *tile, BYTE *out, D3DFORMAT f)
	{
		if (f == D3DFMT_DXT2 || f == D3DFMT_DXT4)
		{
			for (int i = 0; i < 64; i += 4)
				for (int c = 0; c < 3; ++c)
					tile[i+c] = BYTE((tile[i+c]*tile[i+3]+127)/255);
			f = f == D3DFMT_DXT2 ? D3DFMT_DXT3 : D3DFMT_DXT5;
		}
		TextureCompression::encodeBlock(tile, 16, D3DFMT_A8R8G8B8, out, f);
	}

	inline void convert(Reader &src, RECT const &from, D3DLOCKED_RECT const &dst,
		D3DSURFACE_DESC const &desc, RECT const &to)
	{
		// FILTER_NONE copies the overlapping area and clears excess destination pixels.
		bool const blocks = compressed(desc.Format);
		int const unit = blocks ? 4 : 1;
		unsigned const bytes = bytesPerUnit(desc.Format);
		// Copy full mip levels losslessly, including the single block at 1x1 or 2x2.
		if (src.format == desc.Format && from.left == 0 && from.top == 0 &&
			to.left == 0 && to.top == 0 && to.right == LONG(desc.Width) && to.bottom == LONG(desc.Height) &&
			from.right == to.right && from.bottom == to.bottom)
		{
			for (int y = 0; y*unit < to.bottom; ++y)
				memcpy(static_cast<BYTE *>(dst.pBits) + y*dst.Pitch,
					static_cast<BYTE const *>(src.lock.pBits) + y*src.lock.Pitch, ((to.right+unit-1)/unit)*bytes);
			return;
		}
		for (int y = to.top/unit; y*unit < to.bottom; ++y)
			for (int x = to.left/unit; x*unit < to.right; ++x)
			{
				BYTE *out = static_cast<BYTE *>(dst.pBits) + y*dst.Pitch + x*bytes;
				BYTE tile[64] = {};
				if (blocks && (4*x < to.left || 4*y < to.top ||
					(4*x+4 > to.right && to.right < LONG(desc.Width)) ||
					(4*y+4 > to.bottom && to.bottom < LONG(desc.Height))))
					decodeBlock(out, desc.Format, tile, 16);
				for (int j = 0; j < unit; ++j)
					for (int i = 0; i < unit; ++i)
					{
						int const dx = unit*x+i, dy = unit*y+j;
						if (dx < to.left || dy < to.top || dx >= to.right || dy >= to.bottom)
							continue;
						int const sx = from.left + dx-to.left, sy = from.top + dy-to.top;
						BYTE *pixel = tile + j*16 + i*4;
						if (sx >= from.right || sy >= from.bottom)
							memset(pixel, 0, 4);
						else if (floating(src.format) && floating(desc.Format))
						{
							float rgba[4];
							readFloat(static_cast<BYTE const *>(src.lock.pBits) + sy*src.lock.Pitch +
								sx*bytesPerUnit(src.format), src.format, rgba);
							writeFloat(out, desc.Format, rgba);
							continue;
						}
						else
							src.read(sx, sy, pixel);
						if (!blocks)
							writePixel(out, desc.Format, pixel);
					}
				if (blocks)
				{
					// Replicate valid edge texels so tiny mip levels do not fade to black.
					for (int j = 0; j < 4; ++j)
						for (int i = 0; i < 4; ++i)
						{
							int const lastX = int(desc.Width)-1-4*x, lastY = int(desc.Height)-1-4*y;
							if (i > lastX || j > lastY)
								memcpy(tile + j*16 + i*4,
									tile + (j > lastY ? lastY : j)*16 + (i > lastX ? lastX : i)*4, 4);
						}
					encodeTile(tile, out, desc.Format);
				}
			}
	}

	inline HRESULT copy(IDirect3DSurface9 *dst, RECT const *dr, IDirect3DSurface9 *src, RECT const *sr)
	{
		if (!dst || !src || dst == src)
			return D3DERR_INVALIDCALL;
		HRESULT result = tryCopy(dst, dr, src, sr);
		if (result != S_FALSE)
			return result;

		D3DSURFACE_DESC s, d;
		if (FAILED(src->GetDesc(&s)) || FAILED(dst->GetDesc(&d)))
			return D3DERR_INVALIDCALL;
		RECT const from = sr ? *sr : RECT{0, 0, LONG(s.Width), LONG(s.Height)};
		RECT const to = dr ? *dr : RECT{0, 0, LONG(d.Width), LONG(d.Height)};
		if (!validRect(from, s) || !validRect(to, d))
			return D3DERR_INVALIDCALL;

		// Heat distortion copies a subrectangle between two GPU render targets.
		if (s.Pool == D3DPOOL_DEFAULT && d.Pool == D3DPOOL_DEFAULT &&
			(d.Usage & D3DUSAGE_RENDERTARGET) && from.right-from.left == to.right-to.left &&
			from.bottom-from.top == to.bottom-to.top)
		{
			IDirect3DDevice9 *device = NULL;
			result = dst->GetDevice(&device);
			if (FAILED(result))
				return result;
			result = device->StretchRect(src, sr, dst, dr, D3DTEXF_NONE);
			device->Release();
			return result;
		}
		// Render targets cannot generally be locked. Use a system-memory
		// surface for readback or upload when a direct GPU copy is unavailable.
		if ((s.Usage | d.Usage) & D3DUSAGE_RENDERTARGET)
		{
			bool const readback = (s.Usage & D3DUSAGE_RENDERTARGET) != 0;
			D3DSURFACE_DESC const &desc = readback ? s : d;
			IDirect3DDevice9 *device = NULL;
			result = (readback ? src : dst)->GetDevice(&device);
			if (FAILED(result))
				return result;
			IDirect3DSurface9 *staging = NULL;
			result = device->CreateOffscreenPlainSurface(desc.Width, desc.Height,
				desc.Format, D3DPOOL_SYSTEMMEM, &staging, NULL);
			if (SUCCEEDED(result))
			{
				if (readback)
				{
					result = device->GetRenderTargetData(src, staging);
					if (SUCCEEDED(result))
						result = copy(dst, dr, staging, sr);
				}
				else
				{
					result = copy(staging, dr, src, sr);
					POINT const offset = {to.left, to.top};
					if (SUCCEEDED(result))
						result = device->UpdateSurface(staging, &to, dst, &offset);
				}
				staging->Release();
			}
			device->Release();
			return result;
		}
		if (!bytesPerUnit(s.Format) || !bytesPerUnit(d.Format) ||
			((s.Format == D3DFMT_P8 || d.Format == D3DFMT_P8) && s.Format != d.Format))
			return D3DERR_NOTAVAILABLE;

		Reader reader = {};
		reader.format = s.Format;
		result = src->LockRect(&reader.lock, NULL, D3DLOCK_READONLY);
		if (FAILED(result))
			return result;
		D3DLOCKED_RECT output;
		result = dst->LockRect(&output, NULL, 0);
		if (SUCCEEDED(result))
		{
			convert(reader, from, output, d, to);
			result = dst->UnlockRect();
		}
		HRESULT const read = src->UnlockRect();
		return FAILED(result) ? result : read;
	}
}
