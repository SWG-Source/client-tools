// Optional integration test. Requires a working Direct3D 9 display device.
#include "ScreenshotBmp.h"
#include <d3dx9.h>
#include <stdlib.h>

#define CHECK(expr) do { if (!(expr)) { fprintf(stderr, "BMP check failed at line %d: %s\n", __LINE__, #expr); exit(1); } } while (0)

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

	RECT const area = {2, 1, 7, 4};
	RECT const outside = {2, 1, 10, 4};
	for (int k = 0; k < 2; ++k)
	{
		IDirect3DSurface9 *surface = NULL;
		CHECK(SUCCEEDED(device->CreateOffscreenPlainSurface(9, 6,
			k ? D3DFMT_X8R8G8B8 : D3DFMT_A8R8G8B8, D3DPOOL_SCRATCH, &surface, NULL)));
		D3DLOCKED_RECT lock;
		CHECK(SUCCEEDED(surface->LockRect(&lock, NULL, 0)));
		for (int y = 0; y < 6; ++y)
		{
			DWORD *row = reinterpret_cast<DWORD *>(static_cast<BYTE *>(lock.pBits) + y * lock.Pitch);
			for (int x = 0; x < 9; ++x)
				row[x] = D3DCOLOR_ARGB(40 + x, 10 * x, 20 * y, x + y);
		}
		CHECK(SUCCEEDED(surface->UnlockRect()));
		CHECK(!ScreenshotBmp::save("invalid.bmp", device, surface, outside));
		CHECK(!ScreenshotBmp::save("missing-dir/bad.bmp", device, surface, area));
		CHECK(ScreenshotBmp::save(k ? "x.bmp" : "a.bmp", device, surface, area));
		CHECK(SUCCEEDED(D3DXSaveSurfaceToFileA(k ? "ref-x.bmp" : "ref-a.bmp",
			D3DXIFF_BMP, surface, NULL, &area)));
		surface->Release();
	}

	for (int k = 0; k < 2; ++k)
	{
		D3DMULTISAMPLE_TYPE const samples = k ? D3DMULTISAMPLE_2_SAMPLES : D3DMULTISAMPLE_NONE;
		if (k && FAILED(api->CheckDeviceMultiSampleType(0, D3DDEVTYPE_HAL,
			D3DFMT_A8R8G8B8, TRUE, samples, NULL)))
		{
			puts("2x MSAA unavailable");
			continue;
		}
		IDirect3DSurface9 *target = NULL;
		CHECK(SUCCEEDED(device->CreateRenderTarget(16, 16, D3DFMT_A8R8G8B8,
			samples, 0, FALSE, &target, NULL)));
		CHECK(SUCCEEDED(device->ColorFill(target, NULL, 0xff123456)));
		CHECK(ScreenshotBmp::save(k ? "msaa.bmp" : "target.bmp", device, target, area));
		target->Release();
	}
	device->Release();
	api->Release();
}
