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
	CHECK(SurfaceCopy::copy(actual, &to, source, &from) == S_OK);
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
			// Unpremultiplying DXT2/4 can differ by one rounding unit.
			if ((src == D3DFMT_DXT2 || src == D3DFMT_DXT4) && i%4 != 3 &&
				abs(static_cast<BYTE *>(a.pBits)[i]-static_cast<BYTE *>(b.pBits)[i]) == 1)
				continue;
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

// Compression is lossy. Compare both encoders through the same legacy decoder,
// including pixels outside the requested subrectangle and nontrivial pitches.
static void compareCompression(IDirect3DDevice9 *device, D3DFORMAT src, D3DFORMAT dst)
{
	IDirect3DSurface9 *source = makeSurface(device, src, 136, 7);
	IDirect3DSurface9 *blocks = makeSurface(device, dst, 140, 9);
	IDirect3DSurface9 *decoded = makeSurface(device, D3DFMT_A8R8G8B8, 128, 0);
	RECT from = {4, 4, 132, 132};
	RECT to = {8, 4, 136, 132};
	int const stride = SurfaceCopy::bytesPerUnit(src);
	D3DLOCKED_RECT data;
	CHECK(SUCCEEDED(source->LockRect(&data, &from, 0)));
	srand(12345);
	for (int y = 0; y < 128; ++y)
		for (int x = 0; x < 128; ++x)
		{
			BYTE *p = static_cast<BYTE *>(data.pBits) + y*data.Pitch + x*stride;
			for (int c = 0; c < 3; ++c)
				p[c] = BYTE(y < 32 ? (x/32)*85 : y < 64 ? x + c*y : y < 96 ? rand() : (x/2+y/2+c)%2*255);
			if (stride == 4)
				p[3] = BYTE(y < 8 ? (y < 4 ? 0 : 255) : y < 96 ? x*2 + (y&1) : (x*113+y*47));
		}
	CHECK(SUCCEEDED(source->UnlockRect()));
	RECT partial = {0, 0, 3, 4};
	CHECK(SurfaceCopy::tryCopy(blocks, &partial, source, &partial) == S_FALSE);
	double error[2] = {};
	int maxAlpha[2] = {};
	for (int pass = 0; pass < 2; ++pass)
	{
		if (pass == 0)
		{
			CHECK(SurfaceCopy::tryCopy(blocks, &to, source, &from) == S_OK);
			CHECK(SUCCEEDED(blocks->LockRect(&data, NULL, D3DLOCK_READONLY)));
			int const bytes = SurfaceCopy::bytesPerUnit(dst);
			for (int y = 0; y < 35; ++y)
				for (int x = 0; x < 35*bytes; ++x)
					if (y < 1 || y >= 33 || x < 2*bytes || x >= 34*bytes)
						CHECK(static_cast<BYTE *>(data.pBits)[y*data.Pitch+x] == BYTE(9 + 37*x + 19*y));
			CHECK(SUCCEEDED(blocks->UnlockRect()));
		}
		else
			CHECK(SUCCEEDED(D3DXLoadSurfaceFromSurface(blocks, NULL, &to, source, NULL, &from, D3DX_FILTER_NONE, 0)));
		CHECK(SUCCEEDED(D3DXLoadSurfaceFromSurface(decoded, NULL, NULL, blocks, NULL, &to, D3DX_FILTER_NONE, 0)));
		D3DLOCKED_RECT original;
		CHECK(SUCCEEDED(source->LockRect(&original, &from, D3DLOCK_READONLY)));
		CHECK(SUCCEEDED(decoded->LockRect(&data, NULL, D3DLOCK_READONLY)));
		for (int y = 0; y < 128; ++y)
			for (int x = 0; x < 128; ++x)
			{
				BYTE const *p = static_cast<BYTE *>(original.pBits) + y*original.Pitch + x*stride;
				BYTE const *q = static_cast<BYTE *>(data.pBits) + y*data.Pitch + x*4;
				int alpha = src == D3DFMT_A8R8G8B8 ? p[3] : 255;
				if (dst == D3DFMT_DXT1)
					alpha = alpha < 128 ? 0 : 255;
				int const delta = abs(alpha-q[3]);
				if (delta > maxAlpha[pass])
					maxAlpha[pass] = delta;
				if (alpha)
					for (int c = 0; c < 3; ++c)
						error[pass] += (p[c]-q[c])*(p[c]-q[c]);
			}
		CHECK(SUCCEEDED(decoded->UnlockRect()));
		CHECK(SUCCEEDED(source->UnlockRect()));
	}
	printf("RGB %d -> DXT%c squared color error %.0f vs %.0f, peak alpha error %d vs %d\n",
		src, int(dst)>>24, error[0], error[1], maxAlpha[0], maxAlpha[1]);
	CHECK(maxAlpha[0] <= (dst == D3DFMT_DXT1 ? 0 : dst == D3DFMT_DXT3 ? 8 : 18));
	CHECK(error[0] <= error[1]*1.05);
	decoded->Release();
	blocks->Release();
	source->Release();
}

static void checkGpu(IDirect3DDevice9 *device)
{
	IDirect3DSurface9 *src = NULL, *dst = NULL;
	CHECK(SUCCEEDED(device->CreateRenderTarget(16, 16, D3DFMT_A8R8G8B8, D3DMULTISAMPLE_NONE, 0, FALSE, &src, NULL)));
	CHECK(SUCCEEDED(device->CreateRenderTarget(16, 16, D3DFMT_A8R8G8B8, D3DMULTISAMPLE_NONE, 0, FALSE, &dst, NULL)));
	CHECK(SUCCEEDED(device->ColorFill(src, NULL, 0xff123456)));
	CHECK(SUCCEEDED(device->ColorFill(dst, NULL, 0xffabcdef)));
	RECT area = {2, 3, 13, 15};
	CHECK(SUCCEEDED(device->BeginScene()));
	CHECK(SurfaceCopy::copy(dst, &area, src, &area) == S_OK);
	CHECK(SUCCEEDED(device->EndScene()));
	auto readback = makeSurface(device, D3DFMT_A8R8G8B8, 16, 0, D3DPOOL_SYSTEMMEM);
	CHECK(SUCCEEDED(device->GetRenderTargetData(dst, readback)));
	D3DLOCKED_RECT lock;
	CHECK(SUCCEEDED(readback->LockRect(&lock, NULL, D3DLOCK_READONLY)));
	for (int y = 0; y < 16; ++y)
		for (int x = 0; x < 16; ++x)
		{
			DWORD const *row = reinterpret_cast<DWORD const *>(static_cast<BYTE *>(lock.pBits)+y*lock.Pitch);
			CHECK(row[x] == (x >= 2 && x < 13 && y >= 3 && y < 15 ? 0xff123456 : 0xffabcdef));
		}
	CHECK(SUCCEEDED(readback->UnlockRect()));
	CHECK(SurfaceCopy::copy(readback, NULL, src, NULL) == S_OK);
	CHECK(SurfaceCopy::copy(dst, &area, readback, &area) == S_OK);
	CHECK(SUCCEEDED(device->GetRenderTargetData(dst, readback)));
	CHECK(SUCCEEDED(readback->LockRect(&lock, NULL, D3DLOCK_READONLY)));
	CHECK(*static_cast<DWORD *>(lock.pBits) == 0xffabcdef);
	CHECK(reinterpret_cast<DWORD *>(static_cast<BYTE *>(lock.pBits)+3*lock.Pitch)[2] == 0xff123456);
	CHECK(SUCCEEDED(readback->UnlockRect()));
	readback->Release();
	src->Release();
	dst->Release();
}

static void checkMips(IDirect3DDevice9 *device)
{
	IDirect3DTexture9 *texture = NULL;
	CHECK(SUCCEEDED(device->CreateTexture(8, 8, 4, 0, D3DFMT_DXT1, D3DPOOL_MANAGED, &texture, NULL)));
	auto src = makeSurface(device, D3DFMT_A8R8G8B8, 4, 0);
	D3DLOCKED_RECT lock;
	CHECK(SUCCEEDED(src->LockRect(&lock, NULL, 0)));
	memset(lock.pBits, 255, lock.Pitch*4);
	CHECK(SUCCEEDED(src->UnlockRect()));
	for (int level = 2; level <= 3; ++level)
	{
		IDirect3DSurface9 *mip = NULL;
		CHECK(SUCCEEDED(texture->GetSurfaceLevel(level, &mip)));
		CHECK(SurfaceCopy::copy(mip, NULL, src, NULL) == S_OK);
		auto out = makeSurface(device, D3DFMT_A8R8G8B8, 4, 1);
		CHECK(SurfaceCopy::copy(out, NULL, mip, NULL) == S_OK);
		CHECK(SUCCEEDED(out->LockRect(&lock, NULL, D3DLOCK_READONLY)));
		for (int y = 0; y < 4; ++y)
			for (int x = 0; x < 4; ++x)
			{
				DWORD const *row = reinterpret_cast<DWORD const *>(static_cast<BYTE *>(lock.pBits)+y*lock.Pitch);
				CHECK(row[x] == (x < (8>>level) && y < (8>>level) ? 0xffffffffu : 0));
			}
		CHECK(SUCCEEDED(out->UnlockRect()));
		out->Release();
		mip->Release();
	}
	src->Release();
	texture->Release();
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
	for (auto src : formats)
		for (auto dst : formats)
			if (SurfaceCopy::rgb(src) && SurfaceCopy::canDecode(dst))
				compareCompression(device, src, dst);
	compare(device, D3DFMT_DXT2, D3DFMT_A8R8G8B8, 264);
	compare(device, D3DFMT_DXT4, D3DFMT_A8R8G8B8, 264);
	compare(device, D3DFMT_A8, D3DFMT_A8R8G8B8);
	compare(device, D3DFMT_L8, D3DFMT_A8R8G8B8);
	compare(device, D3DFMT_A8R8G8B8, D3DFMT_A8);
	compare(device, D3DFMT_A8R8G8B8, D3DFMT_L8);
	checkGpu(device);
	checkMips(device);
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
