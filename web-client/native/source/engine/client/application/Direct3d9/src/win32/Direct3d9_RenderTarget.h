// ======================================================================
//
// Direct3d9_RenderTarget.h
// copyright 2001 Sony Online Entertainment
//
// ======================================================================

#ifndef INCLUDED_Direct3d9_RenderTarget_H
#define INCLUDED_Direct3d9_RenderTarget_H

// ======================================================================

class Texture;
struct IDirect3DSurface9;
struct IDirect3DTexture9;
#include "clientGraphics/Texture.def"

// ======================================================================

class Direct3d9_RenderTarget
{
public:

	enum
	{
		cms_maxRenderTargets = 4
	};

	static void install();
	static void remove();

	static void setRenderTargetToPrimary();
	static void setRenderTarget(Texture *texture, CubeFace cubeFace, int mipmapLevel);
	static bool copyRenderTargetToNonRenderTargetTexture();

	static void setDepthStencilSurface(IDirect3DSurface9 *depthStencilSurface);
	static void restorePrimaryDepthSurface();
	static bool setDepthOnlyTarget(IDirect3DTexture9 *depthTex, int width, int height);

	static void setMultipleRenderTargets(IDirect3DSurface9 * const *extraTargets, int count);
	static void clearExtraRenderTargets();

	static IDirect3DSurface9 *getPrimarySurface();
	static IDirect3DSurface9 *getPrimaryDepthStencilSurface();
	static int                getMaxSimultaneousRenderTargets();

	static void lostDevice();
	static void restoreDevice();
};

// ======================================================================

#endif
