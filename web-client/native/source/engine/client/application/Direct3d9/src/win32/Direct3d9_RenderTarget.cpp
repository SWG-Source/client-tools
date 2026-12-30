// ======================================================================
//
// Direct3d9_RenderTarget.cpp
// copyright 2001 Sony Online Entertainment
//
// ======================================================================

#include "FirstDirect3d9.h"
#include "Direct3d9_RenderTarget.h"

#include "Direct3d9.h"
#include "Direct3d9_DepthBuffer.h"
#include "Direct3d9_StateCache.h"
#include "Direct3d9_TextureData.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/LessPointerComparator.h"
#include "sharedFoundation/PointerDeleter.h"
#include "clientGraphics/Texture.h"

#include <d3dx9.h>
#include <algorithm>
#include <map>

// ======================================================================

namespace Direct3d9_RenderTargetNamespace
{
	// Mirrors [ClientTextureRenderer] bakedTextureMaxDimension from ConfigClientTextureRenderer
	// without adding a cross-library dependency from Direct3d9.dll to clientTextureRenderer.lib.
	int                    ms_bakedTextureMaxDimension = 512;

	int sanitizeBakedTextureMaxDimension(int value, int maxDeviceDimension)
	{
		if (maxDeviceDimension > 4096)
			maxDeviceDimension = 4096;
		if (maxDeviceDimension < 256)
			maxDeviceDimension = 256;

		if (value < 256)
			value = 256;
		if (value > maxDeviceDimension)
			value = maxDeviceDimension;

		int powerOfTwo = 256;
		while ((powerOfTwo << 1) <= value)
			powerOfTwo <<= 1;

		return powerOfTwo;
	}

	bool                   ms_installed;
	bool                   ms_primaryTargetSet;
	bool                   ms_primaryDepthSet = true;
	bool                   ms_extraRenderTargetsBound = false;
	bool                   ms_depthOnlyActive = false;
	DWORD                  ms_savedColorWriteEnable = D3DCOLORWRITEENABLE_ALPHA | D3DCOLORWRITEENABLE_BLUE | D3DCOLORWRITEENABLE_GREEN | D3DCOLORWRITEENABLE_RED;
	int                    ms_maxSimultaneousRTs = 1;

	IDirect3DSurface9     *ms_primarySurface;
	IDirect3DSurface9     *ms_primaryDepthStencilSurface;

	IDirect3DTexture9     *ms_systemMemoryTexture;
	IDirect3DSurface9     *ms_systemMemorySurface;

	IDirect3DTexture9     *ms_renderTargetTexture;
	IDirect3DSurface9     *ms_renderSurface;

	IDirect3DSurface9     *ms_userSurface;

	int                    ms_copyWidth;
	int                    ms_copyHeight;

}
using namespace Direct3d9_RenderTargetNamespace;

// ======================================================================

void Direct3d9_RenderTarget::install()
{
	DEBUG_FATAL(ms_installed, ("Direct3d9_RenderTarget already installed"));

	ms_installed = true;
	restoreDevice();
}

// ----------------------------------------------------------------------

void Direct3d9_RenderTarget::remove()
{
	if (ms_installed)
	{
		lostDevice();
		ms_installed = false;
	}
}

// ----------------------------------------------------------------------

void Direct3d9_RenderTarget::restoreDevice()
{
	HRESULT hresult;

	IDirect3DDevice9 *device = NON_NULL(Direct3d9::getDevice());

	ms_primaryTargetSet = true;
	ms_primaryDepthSet = true;
	ms_extraRenderTargetsBound = false;
	ms_depthOnlyActive = false;
	ms_savedColorWriteEnable = D3DCOLORWRITEENABLE_ALPHA | D3DCOLORWRITEENABLE_BLUE | D3DCOLORWRITEENABLE_GREEN | D3DCOLORWRITEENABLE_RED;

	int maxDeviceDimension = 4096;
	{
		D3DCAPS9 caps;
		if (SUCCEEDED(device->GetDeviceCaps(&caps)))
		{
			DWORD numRts = caps.NumSimultaneousRTs;
			if (numRts > static_cast<DWORD>(Direct3d9_RenderTarget::cms_maxRenderTargets))
				numRts = static_cast<DWORD>(Direct3d9_RenderTarget::cms_maxRenderTargets);
			ms_maxSimultaneousRTs = (numRts >= 1) ? static_cast<int>(numRts) : 1;

			DWORD const minDim = (caps.MaxTextureWidth < caps.MaxTextureHeight) ? caps.MaxTextureWidth : caps.MaxTextureHeight;
			if (minDim > 0 && minDim < static_cast<DWORD>(maxDeviceDimension))
				maxDeviceDimension = static_cast<int>(minDim);
		}
		else
		{
			ms_maxSimultaneousRTs = 1;
		}
	}

	ms_bakedTextureMaxDimension = sanitizeBakedTextureMaxDimension(
		ConfigFile::getKeyInt("ClientTextureRenderer", "bakedTextureMaxDimension", 2048),
		maxDeviceDimension);

	hresult = device->GetRenderTarget(0, &ms_primarySurface);
	FATAL_DX_HR("GetRenderTarget() failed %s", hresult);

	// Use the same readable surface for world draws and restoration after
	// texture baking. Never pair a single-sample INTZ texture with MSAA.
#if defined(VSPS) && !defined(FFP)
	if (ConfigFile::getKeyBool("NextGen/PostProcessing","sceneContact",false) &&
	    ConfigFile::getKeyBool("NextGen/PostProcessing","sceneGrade",false))
	{
		IDirect3DSurface9 *z = Direct3d9_DepthBuffer::getPrimaryDepthSurface();
		D3DSURFACE_DESC color = {}, depth = {};
		if (z && SUCCEEDED(ms_primarySurface->GetDesc(&color)) && SUCCEEDED(z->GetDesc(&depth)) &&
		    color.MultiSampleType == D3DMULTISAMPLE_NONE && color.Width == depth.Width && color.Height == depth.Height)
			IGNORE_RETURN(device->SetDepthStencilSurface(z));
	}
#endif
	hresult = device->GetDepthStencilSurface(&ms_primaryDepthStencilSurface);
	FATAL_DX_HR("GetDepthStencilSurface() failed %s", hresult);

	if (!Direct3d9::isEx())
	{
		HRESULT const evictHr = device->EvictManagedResources();
		FATAL_DX_HR("EvictManagedResources failed %s", evictHr);
	}

	if (!ms_renderTargetTexture) 
	{
		HRESULT const createHr = device->CreateTexture(ms_bakedTextureMaxDimension, ms_bakedTextureMaxDimension, 0, D3DUSAGE_RENDERTARGET, D3DFMT_X8R8G8B8, D3DPOOL_DEFAULT, &ms_renderTargetTexture, NULL);
		FATAL_DX_HR("CreateTexture failed for render target texture %s", createHr);
		FATAL(ms_renderTargetTexture == NULL, ("RenderTarget renderTargetTexture is null"));
	}

	if (!ms_systemMemoryTexture) 
	{
		HRESULT const createHr = device->CreateTexture(ms_bakedTextureMaxDimension, ms_bakedTextureMaxDimension, 0, 0, D3DFMT_X8R8G8B8, D3DPOOL_SYSTEMMEM, &ms_systemMemoryTexture, NULL);
		FATAL_DX_HR("CreateTexture failed for system memory texture %s", createHr);
		FATAL(ms_systemMemoryTexture == NULL, ("RenderTarget systemMemoryTexture is null"));
	}
}

// ----------------------------------------------------------------------

void Direct3d9_RenderTarget::lostDevice()
{
	DEBUG_FATAL(!ms_primaryTargetSet, ("Direct3d9_RenderTarget::lostDevice() designed to be called outside of beginTextureFrame/endTextureFrame pair"));

	ms_primaryTargetSet = true;
	ms_primaryDepthSet = true;
	ms_extraRenderTargetsBound = false;
	ms_depthOnlyActive = false;
	ms_savedColorWriteEnable = D3DCOLORWRITEENABLE_ALPHA | D3DCOLORWRITEENABLE_BLUE | D3DCOLORWRITEENABLE_GREEN | D3DCOLORWRITEENABLE_RED;

	if (ms_primarySurface)
	{
		IGNORE_RETURN(ms_primarySurface->Release());
		ms_primarySurface = NULL;
	}

	if (ms_primaryDepthStencilSurface)
	{
		IGNORE_RETURN(ms_primaryDepthStencilSurface->Release());
		ms_primaryDepthStencilSurface = NULL;
	}

	//-- these shouldn't be set, as that would indicate a lost device in between a beginTextureFrame() and endTextureFrame(),
	//   but let's be safe since Direct3DDevice9::Reset will fail if we have any outstanding D3DPOOL_DEFAULT textures
	//   not released.
	if (ms_userSurface)
	{
		IGNORE_RETURN(ms_userSurface->Release());
		ms_userSurface = 0;
	}

	// release the render target surface
	if (ms_renderSurface)
	{
		ms_renderSurface->Release();
		ms_renderSurface = NULL;
	}

	// release the system memory surface
	if (ms_systemMemorySurface)
	{
		ms_systemMemorySurface->Release();
		ms_systemMemorySurface = NULL;
	}

	// release the render target texture
	if (ms_renderTargetTexture)
	{
		ms_renderTargetTexture->Release();
		ms_renderTargetTexture = NULL;
	}

	// release the system memory texture
	if (ms_systemMemoryTexture)
	{
		ms_systemMemoryTexture->Release();
		ms_systemMemoryTexture = NULL;
	}
}

// ----------------------------------------------------------------------

void Direct3d9_RenderTarget::setRenderTargetToPrimary()
{
	DEBUG_FATAL(!ms_installed, ("Direct3d9_RenderTarget not installed"));
	NOT_NULL(ms_primarySurface);
	NOT_NULL(ms_primaryDepthStencilSurface);

	if (ms_primaryTargetSet && ms_primaryDepthSet && !ms_extraRenderTargetsBound && !ms_depthOnlyActive)
		return;

	IDirect3DDevice9 *device = NON_NULL(Direct3d9::getDevice());

	if (ms_extraRenderTargetsBound)
		clearExtraRenderTargets();

	HRESULT hresult = device->SetRenderTarget(0, ms_primarySurface);
	FATAL_DX_HR("SetRenderTarget failed %s", hresult);

	hresult = device->SetDepthStencilSurface(ms_primaryDepthStencilSurface);
	FATAL_DX_HR("SetDepthStencilSurface failed %s", hresult);

	if (ms_depthOnlyActive)
	{
		Direct3d9_StateCache::setRenderState(D3DRS_COLORWRITEENABLE, ms_savedColorWriteEnable);
		ms_depthOnlyActive = false;
	}

	//-- success
	ms_primaryTargetSet = true;
	ms_primaryDepthSet = true;
}

// ----------------------------------------------------------------------

void Direct3d9_RenderTarget::setDepthStencilSurface(IDirect3DSurface9 *depthStencilSurface)
{
	DEBUG_FATAL(!ms_installed, ("Direct3d9_RenderTarget not installed"));

	IDirect3DDevice9 *const device = NON_NULL(Direct3d9::getDevice());
	HRESULT const hresult = device->SetDepthStencilSurface(depthStencilSurface);
	FATAL_DX_HR("SetDepthStencilSurface failed %s", hresult);

	ms_primaryDepthSet = (depthStencilSurface == ms_primaryDepthStencilSurface);
	if (!ms_primaryDepthSet)
		ms_primaryTargetSet = false;
}

// ----------------------------------------------------------------------

void Direct3d9_RenderTarget::restorePrimaryDepthSurface()
{
	DEBUG_FATAL(!ms_installed, ("Direct3d9_RenderTarget not installed"));
	NOT_NULL(ms_primaryDepthStencilSurface);

	if (ms_primaryDepthSet)
		return;

	IDirect3DDevice9 *const device = NON_NULL(Direct3d9::getDevice());
	HRESULT const hresult = device->SetDepthStencilSurface(ms_primaryDepthStencilSurface);
	FATAL_DX_HR("SetDepthStencilSurface failed %s", hresult);

	ms_primaryDepthSet = true;
}

// ----------------------------------------------------------------------

bool Direct3d9_RenderTarget::setDepthOnlyTarget(IDirect3DTexture9 *depthTex, int width, int height)
{
	DEBUG_FATAL(!ms_installed, ("Direct3d9_RenderTarget not installed"));

	if (!depthTex || width <= 0 || height <= 0)
		return false;

	IDirect3DSurface9 *nullColorSurface = Direct3d9_DepthBuffer::getNullColorSurface(width, height);
	if (!nullColorSurface)
		return false;

	IDirect3DSurface9 *depthSurface = NULL;
	HRESULT hresult = depthTex->GetSurfaceLevel(0, &depthSurface);
	if (FAILED(hresult) || !depthSurface)
	{
		DEBUG_WARNING(true, ("Direct3d9_RenderTarget::setDepthOnlyTarget GetSurfaceLevel(0) failed (0x%08lx)", static_cast<unsigned long>(hresult)));
		return false;
	}

	IDirect3DDevice9 *const device = NON_NULL(Direct3d9::getDevice());

	if (ms_extraRenderTargetsBound)
		clearExtraRenderTargets();

	if (!ms_depthOnlyActive)
	{
		ms_savedColorWriteEnable = Direct3d9_StateCache::getRenderState(D3DRS_COLORWRITEENABLE);
		ms_depthOnlyActive = true;
	}

	hresult = device->SetRenderTarget(0, nullColorSurface);
	if (FAILED(hresult))
	{
		IGNORE_RETURN(depthSurface->Release());
		DEBUG_WARNING(true, ("Direct3d9_RenderTarget::setDepthOnlyTarget SetRenderTarget(0) failed (0x%08lx)", static_cast<unsigned long>(hresult)));
		Direct3d9_StateCache::setRenderState(D3DRS_COLORWRITEENABLE, ms_savedColorWriteEnable);
		ms_depthOnlyActive = false;
		return false;
	}

	hresult = device->SetDepthStencilSurface(depthSurface);
	IGNORE_RETURN(depthSurface->Release());
	if (FAILED(hresult))
	{
		DEBUG_WARNING(true, ("Direct3d9_RenderTarget::setDepthOnlyTarget SetDepthStencilSurface failed (0x%08lx)", static_cast<unsigned long>(hresult)));
		Direct3d9_StateCache::setRenderState(D3DRS_COLORWRITEENABLE, ms_savedColorWriteEnable);
		ms_depthOnlyActive = false;
		return false;
	}

	// Disable color writes explicitly so fallback non-NULL surfaces incur no color traffic.
	Direct3d9_StateCache::setRenderState(D3DRS_COLORWRITEENABLE, static_cast<DWORD>(0));

	ms_primaryTargetSet = false;
	ms_primaryDepthSet = false;
	return true;
}

// ----------------------------------------------------------------------

void Direct3d9_RenderTarget::setMultipleRenderTargets(IDirect3DSurface9 * const *extraTargets, int count)
{
	DEBUG_FATAL(!ms_installed, ("Direct3d9_RenderTarget not installed"));

	if (ms_maxSimultaneousRTs <= 1)
		return;

	IDirect3DDevice9 *const device = NON_NULL(Direct3d9::getDevice());

	int const maxExtraSlots = ms_maxSimultaneousRTs - 1;
	int clampedCount = count;
	if (!extraTargets || clampedCount < 0)
		clampedCount = 0;
	if (clampedCount > maxExtraSlots)
		clampedCount = maxExtraSlots;

	bool anyNonNull = false;
	for (int i = 0; i < maxExtraSlots; ++i)
	{
		IDirect3DSurface9 *const surface = (i < clampedCount) ? extraTargets[i] : NULL;
		if (surface)
			anyNonNull = true;

		HRESULT const hresult = device->SetRenderTarget(static_cast<DWORD>(i + 1), surface);
		FATAL_DX_HR("SetRenderTarget MRT failed %s", hresult);
	}

	ms_extraRenderTargetsBound = anyNonNull;
	if (anyNonNull)
		ms_primaryTargetSet = false;
}

// ----------------------------------------------------------------------

void Direct3d9_RenderTarget::clearExtraRenderTargets()
{
	if (!ms_installed || ms_maxSimultaneousRTs <= 1)
	{
		ms_extraRenderTargetsBound = false;
		return;
	}

	IDirect3DDevice9 *const device = Direct3d9::getDevice();
	if (!device)
	{
		ms_extraRenderTargetsBound = false;
		return;
	}

	for (int i = 1; i < ms_maxSimultaneousRTs; ++i)
	{
		HRESULT const hresult = device->SetRenderTarget(static_cast<DWORD>(i), NULL);
		FATAL_DX_HR("SetRenderTarget clear MRT failed %s", hresult);
	}

	ms_extraRenderTargetsBound = false;
}

// ----------------------------------------------------------------------

IDirect3DSurface9 *Direct3d9_RenderTarget::getPrimarySurface()
{
	return ms_primarySurface;
}

// ----------------------------------------------------------------------

IDirect3DSurface9 *Direct3d9_RenderTarget::getPrimaryDepthStencilSurface()
{
	return ms_primaryDepthStencilSurface;
}

// ----------------------------------------------------------------------

int Direct3d9_RenderTarget::getMaxSimultaneousRenderTargets()
{
	return ms_maxSimultaneousRTs;
}

// ----------------------------------------------------------------------

void Direct3d9_RenderTarget::setRenderTarget(Texture *texture, CubeFace cubeFace, int mipmapLevel)
{
	NOT_NULL(ms_renderTargetTexture);
	NOT_NULL(ms_systemMemoryTexture);
	NOT_NULL(texture);

	//-- set the new surface as the render target
	HRESULT hresult;
	IDirect3DDevice9 * const device = NON_NULL(Direct3d9::getDevice());

	// save the primary surface
	ms_primaryTargetSet = false;

	if (!texture->isRenderTarget())
	{
		// keep track of user surface
		IDirect3DBaseTexture9 * d3dBaseTexture = safe_cast<Direct3d9_TextureData*>(texture->m_graphicsData)->getBaseTexture();
		if (cubeFace == CF_none)
		{
			hresult = static_cast<IDirect3DTexture9 *>(d3dBaseTexture)->GetSurfaceLevel(mipmapLevel, &ms_userSurface);
			FATAL_DX_HR("GetSurfaceLevel() failed for render d3dTexture %s", hresult);
		}
		else
		{
			hresult = static_cast<IDirect3DCubeTexture9 *>(d3dBaseTexture)->GetCubeMapSurface(Direct3d9::getD3dCubeFace(cubeFace), mipmapLevel, &ms_userSurface);
			FATAL_DX_HR("GetSurfaceLevel() failed for render d3dTexture %s", hresult);
		}
		NOT_NULL(ms_userSurface);

		// setup the copy rect (area within source which will be copied to dest)
		ms_copyWidth = std::max(1U, static_cast<uint>(texture->getWidth() >> mipmapLevel));
		ms_copyHeight = std::max(1U, static_cast<uint>(texture->getHeight() >> mipmapLevel));

		// select render target mip level based on maximum copy dimension
		// mip levels are used to reduce amount of data to be copied between render target and system texture
		// mip level is selected based on size of user texture.
		int mip = 0;
		{
			int const copyDimension = ms_copyWidth > ms_copyHeight ? ms_copyWidth : ms_copyHeight;
			if (copyDimension > ms_bakedTextureMaxDimension)
			{
				// oversize base texture is not currently treated as fatal error.  later, in end texture frame, the baked texture is just ignored.
				DEBUG_WARNING(true, ("render target too big %d %d", ms_copyWidth, ms_copyHeight));
			}

			int const maxMip = static_cast<int>(ms_renderTargetTexture->GetLevelCount()) - 1;
			while (mip < maxMip)
			{
				int const nextDimension = ms_bakedTextureMaxDimension >> (mip + 1);
				if (nextDimension < copyDimension || nextDimension < 64)
					break;
				++mip;
			}
		}

		// get the temporary system memory surface that will be used later in the call to GetRenderTargetData().
		//		this surface matches the dimensions and format of the render target surface
		hresult = ms_systemMemoryTexture->GetSurfaceLevel(mip, &ms_systemMemorySurface);
		FATAL_DX_HR("GetSurfaceLevel() failed for system memory surface %s", hresult);

		// get the render target surface
		hresult = ms_renderTargetTexture->GetSurfaceLevel(mip, &ms_renderSurface);
		FATAL_DX_HR("GetSurfaceLevel() failed for render target surface %s", hresult);
		NOT_NULL(ms_renderSurface);

		// set depth stencil surface to null
		hresult = device->SetDepthStencilSurface(NULL);
		FATAL_DX_HR("SetDepthStencilSurface() failed %s", hresult);
		ms_primaryDepthSet = false;
	}
	else
	{
		IDirect3DBaseTexture9 * d3dBaseTexture = safe_cast<Direct3d9_TextureData*>(texture->m_graphicsData)->getBaseTexture();

		if (cubeFace == CF_none)
		{
			hresult = static_cast<IDirect3DTexture9 *>(d3dBaseTexture)->GetSurfaceLevel(mipmapLevel, &ms_renderSurface);
			FATAL_DX_HR("GetSurfaceLevel() failed for render d3dTexture %s", hresult);
		}
		else
		{
			hresult = static_cast<IDirect3DCubeTexture9 *>(d3dBaseTexture)->GetCubeMapSurface(Direct3d9::getD3dCubeFace(cubeFace), mipmapLevel, &ms_renderSurface);
			FATAL_DX_HR("GetSurfaceLevel() failed for render d3dTexture %s", hresult);
		}
	}

	// set the render target
	hresult = device->SetRenderTarget(0, ms_renderSurface);
	FATAL_DX_HR("SetRenderTarget() failed %s", hresult);

	if (texture->isRenderTarget())
	{
		IGNORE_RETURN(ms_renderSurface->Release());
		ms_renderSurface = NULL;
	}
}

// ----------------------------------------------------------------------

bool Direct3d9_RenderTarget::copyRenderTargetToNonRenderTargetTexture()
{
	//-- if this ever occurs, the only thing I could think of is that the surface was lost between a
	//   beginTextureFrame() and endTextureFrame() call.
	DEBUG_FATAL(!ms_renderSurface, ("endTextureFrame() called with no matching beginTextureFrame()"));

	bool result = true;

	// if the user texture dimensions are within the size of the render target texture
	// copy the render target surface to the user surface
	if (ms_copyWidth <= ms_bakedTextureMaxDimension && ms_copyHeight <= ms_bakedTextureMaxDimension)
	{
		// get the device
		IDirect3DDevice9 *device = NON_NULL(Direct3d9::getDevice());

		// copy the render target data to the system memory surface
		HRESULT hresult = device->GetRenderTargetData(ms_renderSurface, ms_systemMemorySurface);
		if (hresult == D3DERR_DEVICELOST)
			result = false;
		else
		{
			FATAL_DX_HR("GetRenderTargetData failed %s", hresult);

			// get the copy size from upper left corner of the first pixel to the lower right corner of the last pixel
			RECT rMoveRect;
			rMoveRect.left = 0;
			rMoveRect.top = 0;
			rMoveRect.right = ms_copyWidth;
			rMoveRect.bottom = ms_copyHeight;

			// copy the system memory surface to the user surface
			hresult = D3DXLoadSurfaceFromSurface(ms_userSurface, NULL, &rMoveRect, ms_systemMemorySurface, NULL, &rMoveRect, D3DX_FILTER_NONE, 0);
			FATAL_DX_HR("D3DXLoadSurfaceFromSurface failed %s", hresult);
		}
	}
	
	//-- release references to user and render surface
	IGNORE_RETURN(ms_userSurface->Release());
	ms_userSurface = 0;

	IGNORE_RETURN(ms_systemMemorySurface->Release());
	ms_systemMemorySurface = 0;

	IGNORE_RETURN(ms_renderSurface->Release());
	ms_renderSurface = 0;

	//-- set the render target to the primary surface
	// -TRF- this probably could be lazily set within Direct3d9::beginScene() so
	//       that multiple texture rendering calls don't force flip-flopping between
	//       texture 1, primary surface, texture 2, primary surface, etc.
	setRenderTargetToPrimary();

	return result;
}

// ======================================================================
