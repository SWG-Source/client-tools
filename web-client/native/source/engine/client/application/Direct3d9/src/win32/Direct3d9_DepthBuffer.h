// ======================================================================
//
// Direct3d9_DepthBuffer.h
// Next-Gen Direct3D9 readable depth (INTZ), shadow depth targets,
// NULL color RT fallback, and windowed MSAA StretchRect resolve helper.
//
// ======================================================================

#ifndef INCLUDED_Direct3d9_DepthBuffer_H
#define INCLUDED_Direct3d9_DepthBuffer_H

// ======================================================================

#include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation/Tag.h"
#include <d3d9.h>

// ======================================================================

class Direct3d9_DepthBuffer
{
public:

	static Tag const            cms_primaryDepthTag;
	static D3DFORMAT const      cms_formatIntz;
	static D3DFORMAT const      cms_formatNull;

	static void                 install();
	static void                 remove();

	static void                 lostDevice();
	static void                 restoreDevice();
	static bool                 resize(int width, int height);

	// Capability probes
	static bool                 isIntzSupported();
	static bool                 isNullRenderTargetSupported();
	static D3DFORMAT            getDepthFormat();
	static D3DFORMAT            getNullFallbackFormat();

	// Primary readable scene depth texture (TAG(_,D,P,T))
	static Tag                  getPrimaryDepthTag();
	static IDirect3DTexture9 *  getPrimaryDepthTexture();
	static IDirect3DSurface9 *  getPrimaryDepthSurface();
	static int                  getPrimaryDepthWidth();
	static int                  getPrimaryDepthHeight();
	static bool                 isPrimaryDepthActive();
	static bool                 bindPrimaryDepthTexture(int sampler);

	// Offscreen shadow-map depth textures for CSM (e.g., 2048 / 4096)
	// Caller owns the returned IDirect3DTexture9* and must release it on lostDevice()/shutdown.
	static IDirect3DTexture9 *  createShadowDepthTexture(int width, int height);
	static IDirect3DTexture9 *  createShadowDepthTexture(int width, int height, IDirect3DSurface9 **outDepthSurface);
	static IDirect3DSurface9 *  getDepthSurface(IDirect3DTexture9 *depthTexture);

	// Depth-only color render target helpers (MAKEFOURCC('N','U','L','L') with fallback)
	static IDirect3DSurface9 *  getDummyColorSurface1x1();
	static IDirect3DSurface9 *  getNullColorSurface(int minWidth, int minHeight);

	// Optional windowed MSAA offscreen color/depth surfaces + StretchRect resolve
	static bool                 configureMsaa(
	                                int width,
	                                int height,
	                                D3DFORMAT colorFormat,
	                                D3DFORMAT depthFormat,
	                                D3DMULTISAMPLE_TYPE requestedType,
	                                DWORD requestedQuality);
	static void                 releaseMsaaTargets();
	static bool                 isMsaaActive();
	static IDirect3DSurface9 *  getMsaaColorSurface();
	static IDirect3DSurface9 *  getMsaaDepthSurface();
	static D3DMULTISAMPLE_TYPE  getMsaaType();
	static DWORD                getMsaaQuality();
	static bool                 beginMsaaPass();
	static bool                 resolveMsaaToSurface(
	                                IDirect3DSurface9 *destSurface,
	                                RECT const *srcRect = NULL,
	                                RECT const *dstRect = NULL,
	                                D3DTEXTUREFILTERTYPE filter = D3DTEXF_NONE);
	static bool                 resolveMsaaToBackBuffer();
	static bool                 endMsaaPass(IDirect3DSurface9 *resolveTarget = NULL);

private:

	Direct3d9_DepthBuffer();
	Direct3d9_DepthBuffer(Direct3d9_DepthBuffer const &);
	Direct3d9_DepthBuffer &operator =(Direct3d9_DepthBuffer const &);
};

// ======================================================================

#endif
