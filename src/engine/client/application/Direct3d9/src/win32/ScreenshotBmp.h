#pragma once

#include <d3d9.h>
#include <stdio.h>

namespace ScreenshotBmp
{
	// D3D9 X8R8G8B8 and A8R8G8B8 already have the BMP byte order on Windows.
	inline bool writePixels(char const *path, D3DLOCKED_RECT const &lock, UINT width, UINT height)
	{
		if (!path || !lock.pBits || lock.Pitch <= 0 || !width || !height ||
			width > static_cast<UINT>(lock.Pitch) / 4 || height > MAXDWORD / lock.Pitch)
			return false;

		BITMAPFILEHEADER fileHeader = {};
		BITMAPINFOHEADER info = {};
		WORD const padding = 0; // D3DX9 rounds the complete file up to four bytes.
		DWORD const rowBytes = width * 4;
		fileHeader.bfType = 0x4d42;
		fileHeader.bfOffBits = sizeof(fileHeader) + sizeof(info);
		if (height > (MAXDWORD - fileHeader.bfOffBits - sizeof(padding)) / rowBytes)
			return false;
		fileHeader.bfSize = fileHeader.bfOffBits + height * rowBytes + sizeof(padding);
		info.biSize = sizeof(info);
		info.biWidth = width;
		info.biHeight = height;
		info.biPlanes = 1;
		info.biBitCount = 32;
		info.biCompression = BI_RGB;
		info.biXPelsPerMeter = info.biYPelsPerMeter = 2834;

		FILE *file = NULL;
		if (fopen_s(&file, path, "wb") != 0)
			return false;
		bool ok = fwrite(&fileHeader, sizeof(fileHeader), 1, file) == 1 &&
			fwrite(&info, sizeof(info), 1, file) == 1;
		BYTE const *pixels = static_cast<BYTE const *>(lock.pBits);
		for (UINT y = height; ok && y > 0; --y)
			ok = fwrite(pixels + (y - 1) * lock.Pitch, rowBytes, 1, file) == 1;
		if (ok)
			ok = fwrite(&padding, sizeof(padding), 1, file) == 1;
		return fclose(file) == 0 && ok;
	}

	// A non-lockable back buffer must be copied to system memory. Resolve
	// multisampling first because GetRenderTargetData requires single samples.
	inline HRESULT readBack(IDirect3DDevice9 *device, IDirect3DSurface9 *source,
		D3DSURFACE_DESC const &desc, IDirect3DSurface9 **copy)
	{
		IDirect3DSurface9 *resolved = NULL;
		HRESULT hr = S_OK;
		if (desc.MultiSampleType != D3DMULTISAMPLE_NONE)
		{
			hr = device->CreateRenderTarget(desc.Width, desc.Height, desc.Format,
				D3DMULTISAMPLE_NONE, 0, FALSE, &resolved, NULL);
			if (SUCCEEDED(hr))
				hr = device->StretchRect(source, NULL, resolved, NULL, D3DTEXF_NONE);
		}
		if (SUCCEEDED(hr))
			hr = device->CreateOffscreenPlainSurface(desc.Width, desc.Height, desc.Format,
				D3DPOOL_SYSTEMMEM, copy, NULL);
		if (SUCCEEDED(hr))
			hr = device->GetRenderTargetData(resolved ? resolved : source, *copy);
		if (resolved)
			resolved->Release();
		return hr;
	}

	inline bool save(char const *path, IDirect3DDevice9 *device, IDirect3DSurface9 *surface, RECT const &area)
	{
		D3DSURFACE_DESC desc;
		if (FAILED(surface->GetDesc(&desc)) ||
			(desc.Format != D3DFMT_A8R8G8B8 && desc.Format != D3DFMT_X8R8G8B8) ||
			area.left < 0 || area.top < 0 || area.right <= area.left || area.bottom <= area.top ||
			static_cast<UINT>(area.right) > desc.Width || static_cast<UINT>(area.bottom) > desc.Height)
			return false;

		D3DLOCKED_RECT lock;
		IDirect3DSurface9 *copy = NULL;
		HRESULT hr = surface->LockRect(&lock, &area, D3DLOCK_READONLY);
		if (FAILED(hr) && (desc.Usage & D3DUSAGE_RENDERTARGET))
		{
			hr = readBack(device, surface, desc, &copy);
			if (SUCCEEDED(hr))
			{
				surface = copy;
				hr = surface->LockRect(&lock, &area, D3DLOCK_READONLY);
			}
		}
		bool saved = false;
		if (SUCCEEDED(hr))
		{
			saved = writePixels(path, lock, area.right - area.left, area.bottom - area.top);
			if (FAILED(surface->UnlockRect()))
				saved = false;
		}
		if (copy)
			copy->Release();
		return saved;
	}
}
