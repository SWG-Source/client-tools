// ======================================================================
//
// Direct3d9_DepthBuffer.cpp
// Next-Gen Direct3D9 readable depth (INTZ), shadow depth targets,
// NULL color RT fallback, and windowed MSAA StretchRect resolve helper.
//
// ======================================================================

#include "FirstDirect3d9.h"
#include "Direct3d9_DepthBuffer.h"

#include "Direct3d9.h"

// ======================================================================

Tag const       Direct3d9_DepthBuffer::cms_primaryDepthTag = TAG(_,D,P,T);
D3DFORMAT const Direct3d9_DepthBuffer::cms_formatIntz      = static_cast<D3DFORMAT>(MAKEFOURCC('I','N','T','Z'));
D3DFORMAT const Direct3d9_DepthBuffer::cms_formatNull      = static_cast<D3DFORMAT>(MAKEFOURCC('N','U','L','L'));

// ======================================================================

namespace Direct3d9_DepthBufferNamespace
{
	bool                 ms_installed                = false;
	bool                 ms_capsProbed               = false;
	bool                 ms_intzSupported            = false;
	bool                 ms_nullRtSupported          = false;
	D3DFORMAT            ms_depthFormat              = D3DFMT_UNKNOWN;
	D3DFORMAT            ms_nullFallbackFormat       = D3DFMT_UNKNOWN;

	IDirect3DTexture9 *  ms_primaryDepthTexture      = NULL;
	IDirect3DSurface9 *  ms_primaryDepthSurface      = NULL;
	int                  ms_primaryDepthWidth        = 0;
	int                  ms_primaryDepthHeight       = 0;

	IDirect3DSurface9 *  ms_dummyColorSurface1x1     = NULL;
	IDirect3DSurface9 *  ms_nullColorSurface         = NULL;
	int                  ms_nullColorWidth           = 0;
	int                  ms_nullColorHeight          = 0;

	bool                 ms_msaaRequested            = false;
	bool                 ms_msaaActive               = false;
	IDirect3DSurface9 *  ms_msaaColorSurface         = NULL;
	IDirect3DSurface9 *  ms_msaaDepthSurface         = NULL;
	int                  ms_msaaWidth                = 0;
	int                  ms_msaaHeight               = 0;
	D3DFORMAT            ms_msaaColorFormat          = D3DFMT_UNKNOWN;
	D3DFORMAT            ms_msaaDepthFormat          = D3DFMT_UNKNOWN;
	D3DMULTISAMPLE_TYPE  ms_msaaRequestedType        = D3DMULTISAMPLE_NONE;
	DWORD                ms_msaaRequestedQuality     = 0;
	D3DMULTISAMPLE_TYPE  ms_msaaActiveType           = D3DMULTISAMPLE_NONE;
	DWORD                ms_msaaActiveQuality        = 0;

	// ------------------------------------------------------------------

	template <typename T>
	void safeReleaseCom(T *&ptr)
	{
		if (ptr)
		{
			IGNORE_RETURN(ptr->Release());
			ptr = NULL;
		}
	}

	// ------------------------------------------------------------------

	void probeFormats()
	{
		ms_intzSupported      = false;
		ms_nullRtSupported    = false;
		ms_depthFormat        = Direct3d9::getDepthStencilFormat();
		ms_nullFallbackFormat = D3DFMT_UNKNOWN;

		IDirect3D9 *const d3d = Direct3d9::getDirect3d();
		if (!d3d)
			return;

		int const adapter         = Direct3d9::getAdapter();
		D3DDEVTYPE const devType  = Direct3d9::getDeviceType();
		D3DFORMAT const adapterFmt = Direct3d9::getAdapterFormat();

		// Probe readable depth texture support: MAKEFOURCC('I','N','T','Z')
		if (SUCCEEDED(d3d->CheckDeviceFormat(
				adapter,
				devType,
				adapterFmt,
				D3DUSAGE_DEPTHSTENCIL,
				D3DRTYPE_TEXTURE,
				Direct3d9_DepthBuffer::cms_formatIntz)))
		{
			ms_intzSupported = true;
			ms_depthFormat   = Direct3d9_DepthBuffer::cms_formatIntz;
		}

		// Probe NULL color render target support: MAKEFOURCC('N','U','L','L')
		if (SUCCEEDED(d3d->CheckDeviceFormat(
				adapter,
				devType,
				adapterFmt,
				D3DUSAGE_RENDERTARGET,
				D3DRTYPE_SURFACE,
				Direct3d9_DepthBuffer::cms_formatNull)))
		{
			ms_nullRtSupported = true;
		}

		// Choose smallest supported fallback RT format for depth-only rendering
		// when NULL FourCC is unavailable.
		D3DFORMAT const fallbackCandidates[] =
		{
			D3DFMT_R5G6B5,
			D3DFMT_X8R8G8B8,
			D3DFMT_A8R8G8B8,
			adapterFmt
		};

		int const candidateCount = static_cast<int>(sizeof(fallbackCandidates) / sizeof(fallbackCandidates[0]));
		for (int i = 0; i < candidateCount; ++i)
		{
			D3DFORMAT const fmt = fallbackCandidates[i];
			if (fmt == D3DFMT_UNKNOWN)
				continue;

			if (SUCCEEDED(d3d->CheckDeviceFormat(
					adapter,
					devType,
					adapterFmt,
					D3DUSAGE_RENDERTARGET,
					D3DRTYPE_SURFACE,
					fmt)))
			{
				ms_nullFallbackFormat = fmt;
				break;
			}
		}

		ms_capsProbed = true;
	}

	// ------------------------------------------------------------------

	void releasePrimaryDepth()
	{
		safeReleaseCom(ms_primaryDepthSurface);
		safeReleaseCom(ms_primaryDepthTexture);
		ms_primaryDepthWidth  = 0;
		ms_primaryDepthHeight = 0;
	}

	// ------------------------------------------------------------------

	void releaseNullColorSurfaces()
	{
		safeReleaseCom(ms_dummyColorSurface1x1);
		safeReleaseCom(ms_nullColorSurface);
		ms_nullColorWidth  = 0;
		ms_nullColorHeight = 0;
	}

	// ------------------------------------------------------------------

	bool createPrimaryDepthInternal(int width, int height)
	{
		releasePrimaryDepth();

		if (!ms_intzSupported || width <= 0 || height <= 0)
			return false;

		IDirect3DDevice9 *const device = Direct3d9::getDevice();
		if (!device)
			return false;

		HRESULT hr = device->CreateTexture(
			static_cast<UINT>(width),
			static_cast<UINT>(height),
			1,
			D3DUSAGE_DEPTHSTENCIL,
			Direct3d9_DepthBuffer::cms_formatIntz,
			D3DPOOL_DEFAULT,
			&ms_primaryDepthTexture,
			NULL);

		if (FAILED(hr) || !ms_primaryDepthTexture)
		{
			DEBUG_WARNING(true, ("Direct3d9_DepthBuffer: INTZ primary depth CreateTexture(%dx%d) failed (0x%08lx)", width, height, static_cast<unsigned long>(hr)));
			ms_primaryDepthTexture = NULL;
			return false;
		}

		hr = ms_primaryDepthTexture->GetSurfaceLevel(0, &ms_primaryDepthSurface);
		if (FAILED(hr) || !ms_primaryDepthSurface)
		{
			DEBUG_WARNING(true, ("Direct3d9_DepthBuffer: INTZ GetSurfaceLevel(0) failed (0x%08lx)", static_cast<unsigned long>(hr)));
			releasePrimaryDepth();
			return false;
		}

		ms_primaryDepthWidth  = width;
		ms_primaryDepthHeight = height;
		return true;
	}

	// ------------------------------------------------------------------

	IDirect3DSurface9 *createColorSurfaceForDepthOnly(int width, int height)
	{
		if (width <= 0 || height <= 0)
			return NULL;

		IDirect3DDevice9 *const device = Direct3d9::getDevice();
		if (!device)
			return NULL;

		IDirect3DSurface9 *surface = NULL;

		if (ms_nullRtSupported)
		{
			HRESULT const hr = device->CreateRenderTarget(
				static_cast<UINT>(width),
				static_cast<UINT>(height),
				Direct3d9_DepthBuffer::cms_formatNull,
				D3DMULTISAMPLE_NONE,
				0,
				FALSE,
				&surface,
				NULL);

			if (SUCCEEDED(hr) && surface)
				return surface;

			DEBUG_WARNING(true, ("Direct3d9_DepthBuffer: NULL RT CreateRenderTarget(%dx%d) failed (0x%08lx), falling back", width, height, static_cast<unsigned long>(hr)));
			safeReleaseCom(surface);
		}

		if (ms_nullFallbackFormat != D3DFMT_UNKNOWN)
		{
			HRESULT const hr = device->CreateRenderTarget(
				static_cast<UINT>(width),
				static_cast<UINT>(height),
				ms_nullFallbackFormat,
				D3DMULTISAMPLE_NONE,
				0,
				FALSE,
				&surface,
				NULL);

			if (SUCCEEDED(hr) && surface)
				return surface;

			DEBUG_WARNING(true, ("Direct3d9_DepthBuffer: fallback color RT CreateRenderTarget(%dx%d, fmt=%d) failed (0x%08lx)", width, height, static_cast<int>(ms_nullFallbackFormat), static_cast<unsigned long>(hr)));
			safeReleaseCom(surface);
		}

		return NULL;
	}

	// ------------------------------------------------------------------

	bool createMsaaTargetsInternal(
		int width,
		int height,
		D3DFORMAT colorFormat,
		D3DFORMAT depthFormat,
		D3DMULTISAMPLE_TYPE requestedType,
		DWORD requestedQuality)
	{
		safeReleaseCom(ms_msaaColorSurface);
		safeReleaseCom(ms_msaaDepthSurface);
		ms_msaaActive        = false;
		ms_msaaActiveType    = D3DMULTISAMPLE_NONE;
		ms_msaaActiveQuality = 0;

		if (width <= 0 || height <= 0 || requestedType == D3DMULTISAMPLE_NONE)
			return false;

		IDirect3D9 *const d3d          = Direct3d9::getDirect3d();
		IDirect3DDevice9 *const device = Direct3d9::getDevice();
		if (!d3d || !device)
			return false;

		int const adapter        = Direct3d9::getAdapter();
		D3DDEVTYPE const devType = Direct3d9::getDeviceType();

		DWORD colorQualityLevels = 0;
		DWORD depthQualityLevels = 0;

		// Probe windowed MSAA compatibility for both offscreen color and depth surfaces.
		if (FAILED(d3d->CheckDeviceMultiSampleType(adapter, devType, colorFormat, TRUE, requestedType, &colorQualityLevels)))
			return false;

		if (FAILED(d3d->CheckDeviceMultiSampleType(adapter, devType, depthFormat, TRUE, requestedType, &depthQualityLevels)))
			return false;

		DWORD const maxQuality = (colorQualityLevels < depthQualityLevels) ? colorQualityLevels : depthQualityLevels;
		if (maxQuality == 0)
			return false;

		DWORD actualQuality = requestedQuality;
		if (actualQuality >= maxQuality)
			actualQuality = maxQuality - 1;

		HRESULT hr = device->CreateRenderTarget(
			static_cast<UINT>(width),
			static_cast<UINT>(height),
			colorFormat,
			requestedType,
			actualQuality,
			FALSE,
			&ms_msaaColorSurface,
			NULL);

		if (FAILED(hr) || !ms_msaaColorSurface)
		{
			DEBUG_WARNING(true, ("Direct3d9_DepthBuffer: MSAA color CreateRenderTarget(%dx%d, type=%d, q=%lu) failed (0x%08lx)", width, height, static_cast<int>(requestedType), static_cast<unsigned long>(actualQuality), static_cast<unsigned long>(hr)));
			safeReleaseCom(ms_msaaColorSurface);
			return false;
		}

		hr = device->CreateDepthStencilSurface(
			static_cast<UINT>(width),
			static_cast<UINT>(height),
			depthFormat,
			requestedType,
			actualQuality,
			TRUE,
			&ms_msaaDepthSurface,
			NULL);

		if (FAILED(hr) || !ms_msaaDepthSurface)
		{
			DEBUG_WARNING(true, ("Direct3d9_DepthBuffer: MSAA depth CreateDepthStencilSurface(%dx%d, type=%d, q=%lu) failed (0x%08lx)", width, height, static_cast<int>(requestedType), static_cast<unsigned long>(actualQuality), static_cast<unsigned long>(hr)));
			safeReleaseCom(ms_msaaColorSurface);
			safeReleaseCom(ms_msaaDepthSurface);
			return false;
		}

		ms_msaaWidth         = width;
		ms_msaaHeight        = height;
		ms_msaaColorFormat   = colorFormat;
		ms_msaaDepthFormat   = depthFormat;
		ms_msaaActiveType    = requestedType;
		ms_msaaActiveQuality = actualQuality;
		ms_msaaActive        = true;
		return true;
	}
}

using namespace Direct3d9_DepthBufferNamespace;

// ======================================================================

void Direct3d9_DepthBuffer::install()
{
	DEBUG_FATAL(ms_installed, ("Direct3d9_DepthBuffer already installed"));

	ms_installed = true;
	probeFormats();
	restoreDevice();
}

// ----------------------------------------------------------------------

void Direct3d9_DepthBuffer::remove()
{
	if (!ms_installed)
		return;

	lostDevice();
	ms_msaaRequested        = false;
	ms_msaaRequestedType    = D3DMULTISAMPLE_NONE;
	ms_msaaRequestedQuality = 0;
	ms_capsProbed           = false;
	ms_installed            = false;
}

// ----------------------------------------------------------------------

void Direct3d9_DepthBuffer::lostDevice()
{
	releasePrimaryDepth();
	releaseNullColorSurfaces();

	safeReleaseCom(ms_msaaColorSurface);
	safeReleaseCom(ms_msaaDepthSurface);
	ms_msaaActive        = false;
	ms_msaaActiveType    = D3DMULTISAMPLE_NONE;
	ms_msaaActiveQuality = 0;
}

// ----------------------------------------------------------------------

void Direct3d9_DepthBuffer::restoreDevice()
{
	if (!ms_capsProbed)
		probeFormats();

	IDirect3DDevice9 *const device = Direct3d9::getDevice();
	if (!device)
		return;

	// Query current backbuffer dimensions to size the primary INTZ depth buffer.
	int width  = 0;
	int height = 0;

	IDirect3DSurface9 *backBuffer = NULL;
	if (SUCCEEDED(device->GetRenderTarget(0, &backBuffer)) && backBuffer)
	{
		D3DSURFACE_DESC desc;
		if (SUCCEEDED(backBuffer->GetDesc(&desc)))
		{
			width  = static_cast<int>(desc.Width);
			height = static_cast<int>(desc.Height);
		}
		IGNORE_RETURN(backBuffer->Release());
	}

	if (width > 0 && height > 0)
	{
		IGNORE_RETURN(createPrimaryDepthInternal(width, height));

		if (ms_msaaRequested)
		{
			IGNORE_RETURN(createMsaaTargetsInternal(
				width,
				height,
				ms_msaaColorFormat,
				ms_msaaDepthFormat,
				ms_msaaRequestedType,
				ms_msaaRequestedQuality));
		}
	}
}

// ----------------------------------------------------------------------

bool Direct3d9_DepthBuffer::resize(int width, int height)
{
	if (!ms_installed)
		return false;

	if (!ms_capsProbed)
		probeFormats();

	if (width <= 0 || height <= 0)
		return false;

	bool ok = true;
	if (ms_intzSupported)
	{
		if (width != ms_primaryDepthWidth || height != ms_primaryDepthHeight || !ms_primaryDepthTexture)
			ok = createPrimaryDepthInternal(width, height);
	}

	if (ms_msaaRequested)
	{
		if (width != ms_msaaWidth || height != ms_msaaHeight || !ms_msaaActive)
		{
			IGNORE_RETURN(createMsaaTargetsInternal(
				width,
				height,
				ms_msaaColorFormat,
				ms_msaaDepthFormat,
				ms_msaaRequestedType,
				ms_msaaRequestedQuality));
		}
	}

	return ok;
}

// ----------------------------------------------------------------------

bool Direct3d9_DepthBuffer::isIntzSupported()
{
	return ms_intzSupported;
}

// ----------------------------------------------------------------------

bool Direct3d9_DepthBuffer::isNullRenderTargetSupported()
{
	return ms_nullRtSupported;
}

// ----------------------------------------------------------------------

D3DFORMAT Direct3d9_DepthBuffer::getDepthFormat()
{
	return ms_depthFormat;
}

// ----------------------------------------------------------------------

D3DFORMAT Direct3d9_DepthBuffer::getNullFallbackFormat()
{
	return ms_nullFallbackFormat;
}

// ----------------------------------------------------------------------

Tag Direct3d9_DepthBuffer::getPrimaryDepthTag()
{
	return cms_primaryDepthTag;
}

// ----------------------------------------------------------------------

IDirect3DTexture9 *Direct3d9_DepthBuffer::getPrimaryDepthTexture()
{
	return ms_primaryDepthTexture;
}

// ----------------------------------------------------------------------

IDirect3DSurface9 *Direct3d9_DepthBuffer::getPrimaryDepthSurface()
{
	return ms_primaryDepthSurface;
}

// ----------------------------------------------------------------------

int Direct3d9_DepthBuffer::getPrimaryDepthWidth()
{
	return ms_primaryDepthWidth;
}

// ----------------------------------------------------------------------

int Direct3d9_DepthBuffer::getPrimaryDepthHeight()
{
	return ms_primaryDepthHeight;
}

// ----------------------------------------------------------------------

bool Direct3d9_DepthBuffer::isPrimaryDepthActive()
{
	return ms_primaryDepthTexture != NULL && ms_primaryDepthSurface != NULL;
}

// ----------------------------------------------------------------------

bool Direct3d9_DepthBuffer::bindPrimaryDepthTexture(int sampler)
{
	if (!ms_primaryDepthTexture || sampler < 0)
		return false;

	IDirect3DDevice9 *const device = Direct3d9::getDevice();
	if (!device)
		return false;

	return SUCCEEDED(device->SetTexture(static_cast<DWORD>(sampler), ms_primaryDepthTexture));
}

// ----------------------------------------------------------------------

IDirect3DTexture9 *Direct3d9_DepthBuffer::createShadowDepthTexture(int width, int height)
{
	return createShadowDepthTexture(width, height, NULL);
}

// ----------------------------------------------------------------------

IDirect3DTexture9 *Direct3d9_DepthBuffer::createShadowDepthTexture(int width, int height, IDirect3DSurface9 **outDepthSurface)
{
	if (outDepthSurface)
		*outDepthSurface = NULL;

	if (width <= 0 || height <= 0)
		return NULL;

	if (!ms_capsProbed)
		probeFormats();

	if (!ms_intzSupported)
		return NULL;

	IDirect3DDevice9 *const device = Direct3d9::getDevice();
	if (!device)
		return NULL;

	IDirect3DTexture9 *shadowTex = NULL;
	HRESULT hr = device->CreateTexture(
		static_cast<UINT>(width),
		static_cast<UINT>(height),
		1,
		D3DUSAGE_DEPTHSTENCIL,
		cms_formatIntz,
		D3DPOOL_DEFAULT,
		&shadowTex,
		NULL);

	if (FAILED(hr) || !shadowTex)
	{
		DEBUG_WARNING(true, ("Direct3d9_DepthBuffer: shadow INTZ CreateTexture(%dx%d) failed (0x%08lx)", width, height, static_cast<unsigned long>(hr)));
		return NULL;
	}

	if (outDepthSurface)
	{
		hr = shadowTex->GetSurfaceLevel(0, outDepthSurface);
		if (FAILED(hr) || !*outDepthSurface)
		{
			DEBUG_WARNING(true, ("Direct3d9_DepthBuffer: shadow INTZ GetSurfaceLevel(0) failed (0x%08lx)", static_cast<unsigned long>(hr)));
			*outDepthSurface = NULL;
			IGNORE_RETURN(shadowTex->Release());
			return NULL;
		}
	}

	return shadowTex;
}

// ----------------------------------------------------------------------

IDirect3DSurface9 *Direct3d9_DepthBuffer::getDepthSurface(IDirect3DTexture9 *depthTexture)
{
	if (!depthTexture)
		return NULL;

	IDirect3DSurface9 *surface = NULL;
	if (FAILED(depthTexture->GetSurfaceLevel(0, &surface)))
		return NULL;

	return surface;
}

// ----------------------------------------------------------------------

IDirect3DSurface9 *Direct3d9_DepthBuffer::getDummyColorSurface1x1()
{
	if (!ms_installed)
		return NULL;

	if (!ms_dummyColorSurface1x1)
		ms_dummyColorSurface1x1 = createColorSurfaceForDepthOnly(1, 1);

	return ms_dummyColorSurface1x1;
}

// ----------------------------------------------------------------------

IDirect3DSurface9 *Direct3d9_DepthBuffer::getNullColorSurface(int minWidth, int minHeight)
{
	if (!ms_installed || minWidth <= 0 || minHeight <= 0)
		return NULL;

	if (ms_nullColorSurface && ms_nullColorWidth >= minWidth && ms_nullColorHeight >= minHeight)
		return ms_nullColorSurface;

	int const targetWidth  = (minWidth  > ms_nullColorWidth)  ? minWidth  : ms_nullColorWidth;
	int const targetHeight = (minHeight > ms_nullColorHeight) ? minHeight : ms_nullColorHeight;

	safeReleaseCom(ms_nullColorSurface);
	ms_nullColorWidth  = 0;
	ms_nullColorHeight = 0;

	ms_nullColorSurface = createColorSurfaceForDepthOnly(targetWidth, targetHeight);
	if (ms_nullColorSurface)
	{
		ms_nullColorWidth  = targetWidth;
		ms_nullColorHeight = targetHeight;
	}

	return ms_nullColorSurface;
}

// ----------------------------------------------------------------------

bool Direct3d9_DepthBuffer::configureMsaa(
	int width,
	int height,
	D3DFORMAT colorFormat,
	D3DFORMAT depthFormat,
	D3DMULTISAMPLE_TYPE requestedType,
	DWORD requestedQuality)
{
	ms_msaaRequested        = (requestedType != D3DMULTISAMPLE_NONE);
	ms_msaaWidth            = width;
	ms_msaaHeight           = height;
	ms_msaaColorFormat      = colorFormat;
	ms_msaaDepthFormat      = depthFormat;
	ms_msaaRequestedType    = requestedType;
	ms_msaaRequestedQuality = requestedQuality;

	if (!ms_msaaRequested)
	{
		releaseMsaaTargets();
		return true;
	}

	return createMsaaTargetsInternal(
		width,
		height,
		colorFormat,
		depthFormat,
		requestedType,
		requestedQuality);
}

// ----------------------------------------------------------------------

void Direct3d9_DepthBuffer::releaseMsaaTargets()
{
	safeReleaseCom(ms_msaaColorSurface);
	safeReleaseCom(ms_msaaDepthSurface);
	ms_msaaActive        = false;
	ms_msaaActiveType    = D3DMULTISAMPLE_NONE;
	ms_msaaActiveQuality = 0;
}

// ----------------------------------------------------------------------

bool Direct3d9_DepthBuffer::isMsaaActive()
{
	return ms_msaaActive && ms_msaaColorSurface != NULL && ms_msaaDepthSurface != NULL;
}

// ----------------------------------------------------------------------

IDirect3DSurface9 *Direct3d9_DepthBuffer::getMsaaColorSurface()
{
	return ms_msaaColorSurface;
}

// ----------------------------------------------------------------------

IDirect3DSurface9 *Direct3d9_DepthBuffer::getMsaaDepthSurface()
{
	return ms_msaaDepthSurface;
}

// ----------------------------------------------------------------------

D3DMULTISAMPLE_TYPE Direct3d9_DepthBuffer::getMsaaType()
{
	return ms_msaaActiveType;
}

// ----------------------------------------------------------------------

DWORD Direct3d9_DepthBuffer::getMsaaQuality()
{
	return ms_msaaActiveQuality;
}

// ----------------------------------------------------------------------

bool Direct3d9_DepthBuffer::beginMsaaPass()
{
	if (!isMsaaActive())
		return false;

	IDirect3DDevice9 *const device = Direct3d9::getDevice();
	if (!device)
		return false;

	if (FAILED(device->SetRenderTarget(0, ms_msaaColorSurface)))
		return false;

	if (FAILED(device->SetDepthStencilSurface(ms_msaaDepthSurface)))
		return false;

	return true;
}

// ----------------------------------------------------------------------

bool Direct3d9_DepthBuffer::resolveMsaaToSurface(
	IDirect3DSurface9 *destSurface,
	RECT const *srcRect,
	RECT const *dstRect,
	D3DTEXTUREFILTERTYPE filter)
{
	if (!ms_msaaColorSurface || !destSurface)
		return false;

	IDirect3DDevice9 *const device = Direct3d9::getDevice();
	if (!device)
		return false;

	HRESULT const hr = device->StretchRect(ms_msaaColorSurface, srcRect, destSurface, dstRect, filter);
	if (hr == D3DERR_DEVICELOST)
		return false;

	if (FAILED(hr))
	{
		DEBUG_WARNING(true, ("Direct3d9_DepthBuffer: StretchRect MSAA resolve failed (0x%08lx)", static_cast<unsigned long>(hr)));
		return false;
	}

	return true;
}

// ----------------------------------------------------------------------

bool Direct3d9_DepthBuffer::resolveMsaaToBackBuffer()
{
	if (!ms_msaaColorSurface)
		return false;

	IDirect3DDevice9 *const device = Direct3d9::getDevice();
	if (!device)
		return false;

	IDirect3DSurface9 *backBuffer = NULL;
	HRESULT const hr = device->GetBackBuffer(0, 0, D3DBACKBUFFER_TYPE_MONO, &backBuffer);
	if (FAILED(hr) || !backBuffer)
		return false;

	bool const resolved = resolveMsaaToSurface(backBuffer, NULL, NULL, D3DTEXF_NONE);
	IGNORE_RETURN(backBuffer->Release());
	return resolved;
}

// ----------------------------------------------------------------------

bool Direct3d9_DepthBuffer::endMsaaPass(IDirect3DSurface9 *resolveTarget)
{
	if (!isMsaaActive())
		return false;

	if (resolveTarget)
		return resolveMsaaToSurface(resolveTarget, NULL, NULL, D3DTEXF_NONE);

	return resolveMsaaToBackBuffer();
}

// ======================================================================
