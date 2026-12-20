// Run from the x86 developer prompt with the renderer and DirectX includes.
// Link d3d9.lib, the baseline d3dx9.lib, user32, advapi32, gdi32 and legacy_stdio_definitions.
#include <d3dx9.h>
#include "SurfaceCopy.h"
#include <stdio.h>
#include <stdlib.h>

#define CHECK(expr) do { if (!(expr)) { fprintf(stderr, "Failed line %d: %s\n", __LINE__, #expr); exit(1); } } while (0)

static IDirect3DSurface9 *makeSurface(IDirect3DDevice9 *device, D3DFORMAT format, int size, int seed, D3DPOOL pool = D3DPOOL_SCRATCH)
{
	IDirect3DSurface9 *surface = NULL;
	CHECK(SUCCEEDED(device->CreateOffscreenPlainSurface(size, size, format, pool, &surface, NULL)));
	D3DLOCKED_RECT data;
	CHECK(SUCCEEDED(surface->LockRect(&data, NULL, 0)));
	int const rows = format >= D3DFMT_DXT1 ? size/4 : size;
	for (int y = 0; y < rows; ++y)
		for (int i = 0; i < data.Pitch; ++i)
			static_cast<BYTE *>(data.pBits)[y*data.Pitch+i] = BYTE(seed + 37*i + 19*y);
	CHECK(SUCCEEDED(surface->UnlockRect()));
	return surface;
}

static void compare(IDirect3DDevice9 *device, D3DFORMAT src, D3DFORMAT dst, int size = 16)
{
	IDirect3DSurface9 *source = makeSurface(device, src, size+4, 17);
	IDirect3DSurface9 *expected = makeSurface(device, dst, size, 3);
	IDirect3DSurface9 *actual = makeSurface(device, dst, size, 3);
	if (size > 16)
	{
		D3DLOCKED_RECT lock;
		CHECK(SUCCEEDED(source->LockRect(&lock, NULL, 0)));
		int const lines = src >= D3DFMT_DXT1 ? (size+4)/4 : size+4;
		for (int i = 0; i < lines*lock.Pitch; ++i)
			static_cast<BYTE *>(lock.pBits)[i] = BYTE(rand());
		// Cover every five-bit midpoint tie in the legacy DXT palette.
		if (src == D3DFMT_DXT1)
			for (unsigned a = 0; a < 32; ++a)
			{
				WORD const block[4] = {WORD(a), WORD(0x8000 + 31-a), 0xaaaa, 0xaaaa};
				memcpy(static_cast<BYTE *>(lock.pBits) + lock.Pitch + (a+2)*8, block, sizeof(block));
			}
		CHECK(SUCCEEDED(source->UnlockRect()));
	}
	RECT from = {8, 4, size, size};
	RECT to = {4, 0, size-4, size-4};
	CHECK(SUCCEEDED(D3DXLoadSurfaceFromSurface(expected, NULL, &to, source, NULL, &from, D3DX_FILTER_NONE, 0)));
	CHECK(SurfaceCopy::tryCopy(actual, &to, source, &from) == S_OK);
	CHECK(SurfaceCopy::tryCopy(actual, NULL, source, &from) == S_FALSE);
	CHECK(SurfaceCopy::tryCopy(actual, &to, actual, &to) == S_FALSE);
	if (SurfaceCopy::canDecode(src))
	{
		RECT const partial = {0, 0, 2, 2};
		CHECK(SurfaceCopy::tryCopy(actual, &partial, source, &partial) == S_FALSE);
	}
	D3DLOCKED_RECT a, b;
	CHECK(SUCCEEDED(expected->LockRect(&a, NULL, D3DLOCK_READONLY)));
	CHECK(SUCCEEDED(actual->LockRect(&b, NULL, D3DLOCK_READONLY)));
	int const rows = dst >= D3DFMT_DXT1 ? size/4 : size;
	CHECK(a.Pitch == b.Pitch);
	for (int i = 0; i < a.Pitch*rows; ++i)
		if (static_cast<BYTE *>(a.pBits)[i] != static_cast<BYTE *>(b.pBits)[i])
		{
			fprintf(stderr, "%d -> %d byte %d expected %u got %u\n", src, dst, i,
				static_cast<BYTE *>(a.pBits)[i], static_cast<BYTE *>(b.pBits)[i]);
			exit(1);
		}
	CHECK(SUCCEEDED(expected->UnlockRect()));
	CHECK(SUCCEEDED(actual->UnlockRect()));
	actual->Release();
	expected->Release();
	source->Release();
}

int main()
{
	IDirect3D9 *api = Direct3DCreate9(D3D_SDK_VERSION);
	CHECK(api);
	D3DPRESENT_PARAMETERS params = {};
	params.Windowed = TRUE;
	params.SwapEffect = D3DSWAPEFFECT_DISCARD;
	params.hDeviceWindow = GetDesktopWindow();
	params.BackBufferWidth = params.BackBufferHeight = 16;
	IDirect3DDevice9 *device = NULL;
	CHECK(SUCCEEDED(api->CreateDevice(0, D3DDEVTYPE_HAL, params.hDeviceWindow,
		D3DCREATE_SOFTWARE_VERTEXPROCESSING, &params, &device)));
	D3DFORMAT const formats[] = {D3DFMT_R8G8B8, D3DFMT_A8R8G8B8, D3DFMT_X8R8G8B8,
		D3DFMT_A4R4G4B4, D3DFMT_A1R5G5B5, D3DFMT_R5G6B5, D3DFMT_A8, D3DFMT_L8,
		D3DFMT_A16B16G16R16F, D3DFMT_A32B32G32R32F, D3DFMT_DXT1, D3DFMT_DXT2,
		D3DFMT_DXT3, D3DFMT_DXT4, D3DFMT_DXT5};
	for (auto src : formats)
		for (auto dst : formats)
			if (src == dst || (SurfaceCopy::rgb(src) && SurfaceCopy::rgb(dst)))
				compare(device, src, dst);
	for (auto format : formats)
	{
		if (SurfaceCopy::packed(format) || SurfaceCopy::canDecode(format))
			compare(device, format, D3DFMT_A8R8G8B8, 264);
		if (SurfaceCopy::packed(format))
			for (auto input : formats)
				if (SurfaceCopy::rgb(input))
					compare(device, input, format, 264);
	}
	// Exercise the baked texture path with a managed destination and no explicit rectangles.
	IDirect3DSurface9 *source = makeSurface(device, D3DFMT_X8R8G8B8, 16, 17, D3DPOOL_SYSTEMMEM);
	IDirect3DTexture9 *texture = NULL;
	CHECK(SUCCEEDED(device->CreateTexture(16, 16, 1, 0, D3DFMT_A8R8G8B8, D3DPOOL_MANAGED, &texture, NULL)));
	IDirect3DSurface9 *target = NULL;
	CHECK(SUCCEEDED(texture->GetSurfaceLevel(0, &target)));
	CHECK(SurfaceCopy::tryCopy(target, NULL, source, NULL) == S_OK);
	D3DLOCKED_RECT data;
	CHECK(SUCCEEDED(target->LockRect(&data, NULL, D3DLOCK_READONLY)));
	for (int y = 0; y < 16; ++y)
		for (int i = 0; i < 64; ++i)
			CHECK(static_cast<BYTE *>(data.pBits)[y*data.Pitch+i] ==
				(i%4 == 3 ? 255 : BYTE(17 + 37*i + 19*y)));
	CHECK(SUCCEEDED(target->UnlockRect()));
	IDirect3DSurface9 *packed = makeSurface(device, D3DFMT_A4R4G4B4, 16, 3);
	CHECK(SurfaceCopy::tryCopy(packed, NULL, source, NULL) == S_OK);
	CHECK(SurfaceCopy::tryCopy(target, NULL, packed, NULL) == S_OK);
	CHECK(SurfaceCopy::tryCopy(source, NULL, packed, NULL) == S_FALSE);
	CHECK(SUCCEEDED(SurfaceCopy::copy(source, NULL, packed, NULL)));
	packed->Release();
	target->Release();
	texture->Release();
	source->Release();
	device->Release();
	api->Release();
	puts("Win32 surface copy comparisons passed");
}
