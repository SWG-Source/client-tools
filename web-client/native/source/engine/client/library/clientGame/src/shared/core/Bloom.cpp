// ======================================================================
//
// Bloom.cpp
// Copyright 2004, Sony Online Entertainment Inc.
// All Rights Reserved.
//
// Upgraded for SWG Next-Gen HDR (TF_ABGR_16F) Dual-Kawase bloom with clean
// fallback to TF_ARGB_8888 and legacy 2d_downsample_4x4 / 2d_blur / 2d_bloom
// shaders when optional SM 3.0 .sht wrappers are absent.
//
// Runs strictly pre-UI via Bloom::preSceneRender() / Bloom::postSceneRender().
//
// ======================================================================

#include "clientGame/FirstClientGame.h"
#include "clientGame/Bloom.h"

#include "clientGraphics/DynamicVertexBuffer.h"
#include "clientGraphics/Graphics.h"
#include "clientGraphics/GraphicsOptionTags.h"
#include "clientGraphics/PostProcessingEffectsManager.h"
#include "clientGraphics/ShaderCapability.h"
#include "clientGraphics/ShaderTemplateList.h"
#include "clientGraphics/StaticShader.h"
#include "clientGraphics/Texture.h"
#include "clientGraphics/TextureFormatInfo.h"
#include "clientGraphics/TextureList.h"
#include "sharedDebug/DebugFlags.h"
#include "sharedDebug/InstallTimer.h"
#include "sharedFile/TreeFile.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFoundation/FloatMath.h"
#include "sharedMath/VectorRgba.h"
#include "sharedUtility/LocalMachineOptionManager.h"

// ======================================================================

namespace BloomNamespace
{
	enum
	{
		HDR_BLOOM_MIP_COUNT = 5
	};

	void deviceRestored();
	void deviceLost();
	void setBlurPixelShaderUserConstants(float xStep, float yStep);
	void drawFullscreenQuad(int width, int height);
	void releaseTexture(Texture * & tex);
	void releaseShader(StaticShader * & shader);
	StaticShader * fetchOptionalShader(char const * path);
	int maxInt(int a, int b);

	bool ms_enable = true;
	bool ms_enabled = false;
	bool ms_hdrActive = false;
	bool ms_lastHdrPreference = true;
#ifdef _DEBUG
	bool ms_viewOriginalAlpha = false;
	bool ms_viewBlurredAlpha = false;
#endif

	// Legacy quarter-res blur buffers (now HDR-capable TF_ABGR_16F with TF_ARGB_8888 fallback)
	Texture * ms_smallBackBuffer = NULL;
	Texture * ms_blurHorizontalTexture = NULL;
	Texture * ms_blurVerticalTexture = NULL;

	// Next-gen Dual-Kawase HDR mip pyramid (1/2 .. 1/32)
	// Separate upsample targets prevent D3D9 SRV/RTV feedback hazards on DXVK/native drivers.
	Texture * ms_mipChain[HDR_BLOOM_MIP_COUNT] = { NULL, NULL, NULL, NULL, NULL };
	Texture * ms_upMipChain[HDR_BLOOM_MIP_COUNT - 1] = { NULL, NULL, NULL, NULL };

	// Legacy shaders
	StaticShader * ms_downSampleShader = NULL;
	StaticShader * ms_blurShader = NULL;
	StaticShader * ms_bloomShader = NULL;

	// Optional next-gen HDR Dual-Kawase shaders
	StaticShader * ms_hdrDownsampleShader = NULL;
	StaticShader * ms_hdrUpsampleShader = NULL;

#ifdef _DEBUG
	StaticShader * ms_copyShader = NULL;
	StaticShader * ms_viewAlphaShader = NULL;
#endif

	float ms_standardDeviation = 6.0f;
	float ms_weightMultiplier = 1.75f;
	float ms_bloomThreshold = 1.0f;
	float ms_bloomKnee = 0.5f;
	float ms_bloomIntensity = 0.35f;
	bool  ms_enableAnamorphic = false;
}
using namespace BloomNamespace;

// ======================================================================

int BloomNamespace::maxInt(int const a, int const b)
{
	return (a > b) ? a : b;
}

// ----------------------------------------------------------------------

void BloomNamespace::releaseTexture(Texture * & tex)
{
	if (tex)
	{
		tex->release();
		tex = NULL;
	}
}

// ----------------------------------------------------------------------

void BloomNamespace::releaseShader(StaticShader * & shader)
{
	if (shader)
	{
		shader->release();
		shader = NULL;
	}
}

// ----------------------------------------------------------------------

StaticShader * BloomNamespace::fetchOptionalShader(char const * const path)
{
	if (!path || !TreeFile::exists(path))
		return NULL;

	return dynamic_cast<StaticShader *>(ShaderTemplateList::fetchModifiableShader(path));
}

// ----------------------------------------------------------------------

void BloomNamespace::drawFullscreenQuad(int const width, int const height)
{
	VertexBufferFormat format;
	format.setPosition();
	format.setTransformed();
	format.setNumberOfTextureCoordinateSets(1);
	format.setTextureCoordinateSetDimension(0, 2);

	DynamicVertexBuffer vertexBuffer(format);
	vertexBuffer.lock(4);
	{
		VertexBufferWriteIterator v = vertexBuffer.begin();

		v.setPosition(Vector(0.0f - 0.5f, 0.0f - 0.5f, 1.0f));
		v.setOoz(1.0f);
		v.setTextureCoordinates(0, 0.0f, 0.0f);
		++v;

		v.setPosition(Vector(static_cast<float>(width) - 0.5f, 0.0f - 0.5f, 1.0f));
		v.setOoz(1.0f);
		v.setTextureCoordinates(0, 1.0f, 0.0f);
		++v;

		v.setPosition(Vector(static_cast<float>(width) - 0.5f, static_cast<float>(height) - 0.5f, 1.0f));
		v.setOoz(1.0f);
		v.setTextureCoordinates(0, 1.0f, 1.0f);
		++v;

		v.setPosition(Vector(0.0f - 0.5f, static_cast<float>(height) - 0.5f, 1.0f));
		v.setOoz(1.0f);
		v.setTextureCoordinates(0, 0.0f, 1.0f);
	}
	vertexBuffer.unlock();

	Graphics::setVertexBuffer(vertexBuffer);
	Graphics::drawTriangleFan();
}

// ======================================================================

void Bloom::install()
{
	InstallTimer const installTimer("Bloom::install");

	ExitChain::add(Bloom::remove, "Bloom::remove");

#ifdef _DEBUG
	DebugFlags::registerFlag(ms_enable, "ClientGame/Bloom", "enabled");
	DebugFlags::registerFlag(ms_viewOriginalAlpha, "ClientGame/Bloom", "viewOriginalAlpha");
	DebugFlags::registerFlag(ms_viewBlurredAlpha,  "ClientGame/Bloom", "viewBlurredAlpha");
#endif

	LocalMachineOptionManager::registerOption(ms_enable, "ClientGame/Bloom", "enable");
	ms_standardDeviation = ConfigFile::getKeyFloat("ClientGame/Bloom", "standardDeviation", 6.0f);
	ms_weightMultiplier  = ConfigFile::getKeyFloat("ClientGame/Bloom", "weightMultiplier", 1.75f);
	ms_bloomThreshold    = ConfigFile::getKeyFloat("ClientGraphics/PostProcessing", "bloomThreshold", 1.0f);
	ms_bloomKnee         = ConfigFile::getKeyFloat("ClientGraphics/PostProcessing", "bloomKnee", 0.5f);
	ms_bloomIntensity    = PostProcessingEffectsManager::getBloomIntensity();
	ms_enableAnamorphic  = PostProcessingEffectsManager::isAnamorphicEnabled();

	// Respect [ClientGraphics/PostProcessing] enableBloom=0 as well as ClientGame/Bloom/enable
	if (!PostProcessingEffectsManager::isBloomEnabled())
		ms_enable = false;

	if (ms_enable)
		enable();
}

// ----------------------------------------------------------------------

void Bloom::remove()
{
	disable();
}

// ----------------------------------------------------------------------

bool Bloom::isSupported()
{
	return GraphicsOptionTags::get(TAG(P,O,S,T)) && Graphics::getShaderCapability() >= ShaderCapability(2, 0);
}

// ----------------------------------------------------------------------

bool Bloom::isEnabled()
{
	return ms_enable;
}

// ----------------------------------------------------------------------

void Bloom::setEnabled(bool const enable)
{
	ms_enable = enable;
	PostProcessingEffectsManager::setBloomEnabled(enable);
}

// ----------------------------------------------------------------------

bool Bloom::isHdrActive()
{
	return ms_hdrActive;
}

// ----------------------------------------------------------------------

float Bloom::getIntensity()
{
	return ms_bloomIntensity;
}

// ----------------------------------------------------------------------

void Bloom::setIntensity(float const intensity)
{
	ms_bloomIntensity = (intensity < 0.0f) ? 0.0f : ((intensity > 4.0f) ? 4.0f : intensity);
	PostProcessingEffectsManager::setBloomIntensity(ms_bloomIntensity);
}

// ----------------------------------------------------------------------

bool Bloom::isAnamorphicEnabled()
{
	return ms_enableAnamorphic;
}

// ----------------------------------------------------------------------

void Bloom::setAnamorphicEnabled(bool const enabled)
{
	ms_enableAnamorphic = enabled;
	PostProcessingEffectsManager::setAnamorphicEnabled(enabled);
}

// ----------------------------------------------------------------------

void Bloom::enable()
{
	if (!ms_enabled)
	{
		if (Bloom::isSupported())
		{
			Graphics::addDeviceLostCallback(BloomNamespace::deviceLost);
			Graphics::addDeviceRestoredCallback(BloomNamespace::deviceRestored);
			Graphics::setBloomEnabled(true);
			deviceRestored();
			ms_enabled = true;
		}
		else
		{
			ms_enable = false;
			ms_enabled = false;
		}
	}
}

// ----------------------------------------------------------------------

void Bloom::disable()
{
	if (ms_enabled)
	{
		deviceLost();
		Graphics::removeDeviceLostCallback(deviceLost);
		Graphics::removeDeviceRestoredCallback(deviceRestored);
		Graphics::setBloomEnabled(false);

		ms_enable = false;
		ms_enabled = false;
	}
}

// ----------------------------------------------------------------------

void BloomNamespace::deviceRestored()
{
	int const fullWidth   = Graphics::getFrameBufferMaxWidth();
	int const fullHeight  = Graphics::getFrameBufferMaxHeight();
	int const smallWidth  = maxInt(1, fullWidth / 4);
	int const smallHeight = maxInt(1, fullHeight / 4);

	bool const canUseHdr =
		PostProcessingEffectsManager::isHdrEnabled() &&
		Graphics::getShaderCapability() >= ShaderCapability(3, 0, true) &&
		TextureFormatInfo::getInfo(TF_ABGR_16F).supported;

	ms_lastHdrPreference = PostProcessingEffectsManager::isHdrEnabled();

	TextureFormat const hdrFormats[] = { TF_ABGR_16F, TF_ARGB_8888 };
	TextureFormat const ldrFormats[] = { TF_ARGB_8888 };
	TextureFormat const * const formats = canUseHdr ? hdrFormats : ldrFormats;
	int const formatCount = canUseHdr ? static_cast<int>(sizeof(hdrFormats) / sizeof(hdrFormats[0]))
	                                  : static_cast<int>(sizeof(ldrFormats) / sizeof(ldrFormats[0]));

	ms_downSampleShader = dynamic_cast<StaticShader *>(ShaderTemplateList::fetchModifiableShader("shader/2d_downsample_4x4.sht"));
	ms_smallBackBuffer  = TextureList::fetch(TCF_renderTarget, smallWidth, smallHeight, 1, formats, formatCount);

	ms_blurShader            = dynamic_cast<StaticShader *>(ShaderTemplateList::fetchModifiableShader("shader/2d_blur.sht"));
	ms_blurHorizontalTexture = TextureList::fetch(TCF_renderTarget, smallWidth, smallHeight, 1, formats, formatCount);
	ms_blurVerticalTexture   = TextureList::fetch(TCF_renderTarget, smallWidth, smallHeight, 1, formats, formatCount);

	ms_bloomShader = dynamic_cast<StaticShader *>(ShaderTemplateList::fetchModifiableShader("shader/2d_bloom.sht"));
	if (ms_bloomShader && ms_smallBackBuffer)
		ms_bloomShader->setTexture(TAG(S,M,A,L), *ms_smallBackBuffer);

	// Dual-Kawase HDR mip pyramid (1/2, 1/4, 1/8, 1/16, 1/32) + disjoint upsample chain (1/2 .. 1/16)
	int mipW = maxInt(1, fullWidth / 2);
	int mipH = maxInt(1, fullHeight / 2);
	for (int i = 0; i < HDR_BLOOM_MIP_COUNT; ++i)
	{
		ms_mipChain[i] = TextureList::fetch(TCF_renderTarget, mipW, mipH, 1, formats, formatCount);
		if (i < HDR_BLOOM_MIP_COUNT - 1)
			ms_upMipChain[i] = TextureList::fetch(TCF_renderTarget, mipW, mipH, 1, formats, formatCount);
		mipW = maxInt(1, mipW / 2);
		mipH = maxInt(1, mipH / 2);
	}

	ms_hdrDownsampleShader = fetchOptionalShader("shader/post_hdr_bloom_downsample.sht");
	ms_hdrUpsampleShader   = fetchOptionalShader("shader/post_hdr_bloom_upsample.sht");

	ms_hdrActive = (ms_smallBackBuffer && ms_smallBackBuffer->getNativeFormat() == TF_ABGR_16F);

#ifdef _DEBUG
	ms_copyShader      = dynamic_cast<StaticShader *>(ShaderTemplateList::fetchModifiableShader("shader/2d_texture.sht"));
	ms_viewAlphaShader = dynamic_cast<StaticShader *>(ShaderTemplateList::fetchModifiableShader("shader/2d_view_alpha.sht"));
#endif
}

// ----------------------------------------------------------------------

void BloomNamespace::deviceLost()
{
	releaseShader(ms_downSampleShader);
	releaseShader(ms_blurShader);
	releaseShader(ms_bloomShader);
	releaseShader(ms_hdrDownsampleShader);
	releaseShader(ms_hdrUpsampleShader);

#ifdef _DEBUG
	releaseShader(ms_copyShader);
	releaseShader(ms_viewAlphaShader);
#endif

	releaseTexture(ms_smallBackBuffer);
	releaseTexture(ms_blurHorizontalTexture);
	releaseTexture(ms_blurVerticalTexture);

	for (int i = 0; i < HDR_BLOOM_MIP_COUNT; ++i)
		releaseTexture(ms_mipChain[i]);
	for (int i = 0; i < HDR_BLOOM_MIP_COUNT - 1; ++i)
		releaseTexture(ms_upMipChain[i]);

	ms_hdrActive = false;
}

// ----------------------------------------------------------------------

void BloomNamespace::setBlurPixelShaderUserConstants(float const xStep, float const yStep)
{
	VectorRgba weights[17];

	weights[16].r = xStep;
	weights[16].g = yStep;
	weights[16].b = 0.0f;
	weights[16].a = 0.0f;

	int x;
	for (x = 0; x < 16; ++x)
	{
		float result = static_cast<float>(GaussianDistribution(static_cast<float>(x), ms_standardDeviation, 0.0f));

		// texel 0 will be sampled twice, so weight it half as much
		if (x == 0)
			result /= 2.0f;

		weights[x].r = result;
		weights[x].g = result;
		weights[x].b = result;
		weights[x].a = result;
	}

	// normalize and scale
	{
		float sum = 0.0f;

		for (x = 0; x < 16; ++x)
			sum += weights[x].r * 2.0f;

		float const effectiveWeight = ms_weightMultiplier * (ms_hdrActive ? (ms_bloomIntensity / 0.35f) : 1.0f);
		for (x = 0; x < 16; ++x)
		{
			float const result = (sum > 0.0f) ? ((weights[x].r / sum) * effectiveWeight) : 0.0f;
			weights[x].r = result;
			weights[x].g = result;
			weights[x].b = result;
			weights[x].a = result;
		}
	}

	Graphics::setPixelShaderUserConstants(weights, sizeof(weights) / sizeof(weights[0]));
}

// ----------------------------------------------------------------------

void Bloom::preSceneRender()
{
	// Keep in sync with [ClientGraphics/PostProcessing] knobs
	ms_bloomIntensity   = PostProcessingEffectsManager::getBloomIntensity();
	ms_enableAnamorphic = PostProcessingEffectsManager::isAnamorphicEnabled();

	// handle switching between bloom enabled & disabled
	if (ms_enabled && !ms_enable)
		disable();
	else if (!ms_enabled && ms_enable)
		enable();
	else if (ms_enabled && ms_lastHdrPreference != PostProcessingEffectsManager::isHdrEnabled())
	{
		deviceLost();
		deviceRestored();
	}
}

// ----------------------------------------------------------------------

void Bloom::postSceneRender()
{
	if (!ms_enabled || !PostProcessingEffectsManager::isBloomEnabled() || ms_bloomIntensity <= 0.0f)
		return;

	Texture * const primaryBuffer   = PostProcessingEffectsManager::getPrimaryBuffer();
	Texture * const secondaryBuffer = PostProcessingEffectsManager::getSecondaryBuffer();

	if (!primaryBuffer || !secondaryBuffer)
		return;

	GlFillMode const fillMode = Graphics::getFillMode();
	Graphics::setFillMode(GFM_solid);

	// Preferred path: SM 3.0 Dual-Kawase HDR bloom pyramid + optional horizontal anamorphic streak
	bool const canRunDualKawase =
		ms_hdrDownsampleShader && ms_hdrUpsampleShader &&
		ms_mipChain[0] && ms_mipChain[HDR_BLOOM_MIP_COUNT - 1] &&
		ms_upMipChain[0] && ms_upMipChain[HDR_BLOOM_MIP_COUNT - 2];

	if (canRunDualKawase)
	{
		// Progressive Dual-Kawase downsample (with Karis average + soft threshold on mip 0)
		Texture * src = primaryBuffer;
		for (int i = 0; i < HDR_BLOOM_MIP_COUNT; ++i)
		{
			Texture * const dst = ms_mipChain[i];
			if (!dst)
				break;

			VectorRgba downParams[2];
			downParams[0] = VectorRgba(
				1.0f / static_cast<float>(src->getWidth()),
				1.0f / static_cast<float>(src->getHeight()),
				(i == 0) ? 1.0f : 0.0f,                    // firstPass (Karis average + threshold)
				ms_enableAnamorphic ? 1.0f : 0.0f);        // anamorphic stretch flag
			downParams[1] = VectorRgba(ms_bloomThreshold, ms_bloomKnee, 1.0f, 0.0f); // threshold, knee, offset

			ms_hdrDownsampleShader->setTexture(TAG(M,A,I,N), *src);
			Graphics::setRenderTarget(dst, CF_none, 0);
			Graphics::setViewport(0, 0, dst->getWidth(), dst->getHeight(), 0.0f, 1.0f);
			Graphics::setPixelShaderUserConstants(downParams, 2);
			Graphics::setStaticShader(*ms_hdrDownsampleShader);
			drawFullscreenQuad(dst->getWidth(), dst->getHeight());

			src = dst;
		}

		// Progressive Dual-Kawase upsample back down to mip 0 using disjoint destination targets
		Texture * prevUp = ms_mipChain[HDR_BLOOM_MIP_COUNT - 1];
		for (int i = HDR_BLOOM_MIP_COUNT - 1; i > 0; --i)
		{
			Texture * const baseMip = ms_mipChain[i - 1];
			Texture * const dstUp   = ms_upMipChain[i - 1];
			if (!prevUp || !baseMip || !dstUp)
				continue;

			VectorRgba upParams[2];
			upParams[0] = VectorRgba(
				1.0f / static_cast<float>(prevUp->getWidth()),
				1.0f / static_cast<float>(prevUp->getHeight()),
				0.0f,                                      // finalComposite = 0 (add mip pyramid)
				ms_enableAnamorphic ? 1.0f : 0.0f);
			upParams[1] = VectorRgba(ms_bloomIntensity, 1.0f, 0.5f, 0.0f); // intensity, offset, energyWeight

			ms_hdrUpsampleShader->setTexture(TAG(M,A,I,N), *prevUp);
			ms_hdrUpsampleShader->setTexture(TAG(S,M,A,L), *baseMip);
			Graphics::setRenderTarget(dstUp, CF_none, 0);
			Graphics::setViewport(0, 0, dstUp->getWidth(), dstUp->getHeight(), 0.0f, 1.0f);
			Graphics::setPixelShaderUserConstants(upParams, 2);
			Graphics::setStaticShader(*ms_hdrUpsampleShader);
			drawFullscreenQuad(dstUp->getWidth(), dstUp->getHeight());

			prevUp = dstUp;
		}

		// Final additive HDR composite into secondaryBuffer
		{
			int const dstWidth  = primaryBuffer->getWidth();
			int const dstHeight = primaryBuffer->getHeight();
			Texture * const bloomTex = prevUp ? prevUp : ms_upMipChain[0];

			VectorRgba upParams[2];
			upParams[0] = VectorRgba(
				1.0f / static_cast<float>(bloomTex->getWidth()),
				1.0f / static_cast<float>(bloomTex->getHeight()),
				1.0f,                                      // finalComposite = 1
				ms_enableAnamorphic ? 1.0f : 0.0f);
			upParams[1] = VectorRgba(ms_bloomIntensity, 1.0f, 1.0f, 0.0f);

			ms_hdrUpsampleShader->setTexture(TAG(M,A,I,N), *bloomTex);
			ms_hdrUpsampleShader->setTexture(TAG(S,M,A,L), *primaryBuffer);
			Graphics::setRenderTarget(secondaryBuffer, CF_none, 0);
			Graphics::setViewport(0, 0, dstWidth, dstHeight, 0.0f, 1.0f);
			Graphics::setPixelShaderUserConstants(upParams, 2);
			Graphics::setStaticShader(*ms_hdrUpsampleShader);
			drawFullscreenQuad(dstWidth, dstHeight);

			PostProcessingEffectsManager::swapBuffers();
		}

		Graphics::setFillMode(fillMode);
		return;
	}

	// Fallback path: HDR-backed TF_ABGR_16F (or TF_ARGB_8888) legacy quarter-res separable Gaussian bloom
	if (!ms_smallBackBuffer || !ms_blurHorizontalTexture || !ms_blurVerticalTexture ||
		!ms_downSampleShader || !ms_blurShader || !ms_bloomShader)
	{
		Graphics::setFillMode(fillMode);
		return;
	}

	// downsample
	{
		int const destinationWidth  = ms_smallBackBuffer->getWidth();
		int const destinationHeight = ms_smallBackBuffer->getHeight();

		VectorRgba rgba[16];
		int index = 0;
		for (int y = 0; y < 4; ++y)
		{
			for (int x = 0; x < 4; ++x, ++index)
			{
				rgba[index].r = (static_cast<float>(x) - 1.5f) / static_cast<float>(primaryBuffer->getWidth());
				rgba[index].g = (static_cast<float>(y) - 1.5f) / static_cast<float>(primaryBuffer->getHeight());
				rgba[index].b = 0.0f;
				rgba[index].a = 0.0f;
			}
		}

		ms_downSampleShader->setTexture(TAG(M,A,I,N), *primaryBuffer);

		Graphics::setPixelShaderUserConstants(rgba, sizeof(rgba) / sizeof(rgba[0]));
		Graphics::setRenderTarget(ms_smallBackBuffer, CF_none, 0);
		Graphics::setViewport(0, 0, destinationWidth, destinationHeight, 0.0f, 1.0f);
		Graphics::setStaticShader(*ms_downSampleShader);
		drawFullscreenQuad(destinationWidth, destinationHeight);
	}

	// blur
	{
		DEBUG_FATAL(ms_smallBackBuffer->getWidth() != ms_blurHorizontalTexture->getWidth(), ("small and horiztonal blur widths do not match"));
		DEBUG_FATAL(ms_smallBackBuffer->getHeight() != ms_blurHorizontalTexture->getHeight(), ("small and horiztonal blur heights do not match"));
		DEBUG_FATAL(ms_blurHorizontalTexture->getWidth() != ms_blurVerticalTexture->getWidth(), ("horiztonal blur and vertical blur widths do not match"));
		DEBUG_FATAL(ms_blurHorizontalTexture->getHeight() != ms_blurVerticalTexture->getHeight(), ("horiztonal blur and vertical blur heights do not match"));

		int const width  = ms_smallBackBuffer->getWidth();
		int const height = ms_smallBackBuffer->getHeight();
		float const horizScale = ms_enableAnamorphic ? 2.5f : 1.0f;

		ms_blurShader->setTexture(TAG(M,A,I,N), *ms_smallBackBuffer);
		Graphics::setRenderTarget(ms_blurHorizontalTexture, CF_none, 0);
		Graphics::setViewport(0, 0, width, height, 0.0f, 1.0f);
		Graphics::clearViewport(true, 0, false, 0.0f, false, 0);
		Graphics::setStaticShader(*ms_blurShader);

		setBlurPixelShaderUserConstants( horizScale / static_cast<float>(width), 0.0f);
		drawFullscreenQuad(width, height);

		setBlurPixelShaderUserConstants(-horizScale / static_cast<float>(width), 0.0f);
		drawFullscreenQuad(width, height);

		ms_blurShader->setTexture(TAG(M,A,I,N), *ms_blurHorizontalTexture);
		Graphics::setRenderTarget(ms_blurVerticalTexture, CF_none, 0);
		Graphics::setViewport(0, 0, width, height, 0.0f, 1.0f);
		Graphics::clearViewport(true, 0, false, 0.0f, false, 0);
		Graphics::setStaticShader(*ms_blurShader);

		setBlurPixelShaderUserConstants(0.0f,  1.0f / static_cast<float>(height));
		drawFullscreenQuad(width, height);

		setBlurPixelShaderUserConstants(0.0f, -1.0f / static_cast<float>(height));
		drawFullscreenQuad(width, height);
	}

	// composite bloom onto primaryBuffer into secondaryBuffer
	{
		StaticShader const * shader = NULL;
		int const destinationWidth  = primaryBuffer->getWidth();
		int const destinationHeight = primaryBuffer->getHeight();

#ifdef _DEBUG
		if (ms_viewOriginalAlpha && ms_viewAlphaShader)
		{
			ms_viewAlphaShader->setTexture(TAG(M,A,I,N), *primaryBuffer);
			shader = ms_viewAlphaShader;
		}
		else if (ms_viewBlurredAlpha && ms_viewAlphaShader)
		{
			ms_viewAlphaShader->setTexture(TAG(M,A,I,N), *ms_blurVerticalTexture);
			shader = ms_viewAlphaShader;
		}
		else
#endif
		{
			ms_bloomShader->setTexture(TAG(M,A,I,N), *primaryBuffer);
			ms_bloomShader->setTexture(TAG(S,M,A,L), *ms_blurVerticalTexture);
			shader = ms_bloomShader;
		}

		Graphics::setRenderTarget(secondaryBuffer, CF_none, 0);
		Graphics::setViewport(0, 0, destinationWidth, destinationHeight, 0.0f, 1.0f);
		Graphics::setStaticShader(*shader);
		drawFullscreenQuad(destinationWidth, destinationHeight);

		//-- after rendering to the secondary buffer, make it the primary
		PostProcessingEffectsManager::swapBuffers();
	}

	Graphics::setFillMode(fillMode);
}

// ======================================================================
