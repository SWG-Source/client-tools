// ======================================================================
//
// AmbientOcclusionManager.cpp
// Next-Gen GL07 Rendering Manager — Screen-Space GTAO / Classic SSAO, Cross-Bilateral Blur & Bent Normals
// Target: VS2013 (v120) C++11
//
// ======================================================================

#include "clientGraphics/FirstClientGraphics.h"
#include "AmbientOcclusionManager.h"

#include "clientGraphics/Camera.h"
#include "clientGraphics/Graphics.h"
#include "clientGraphics/ShaderCapability.h"
#include "clientGraphics/Texture.h"
#include "clientGraphics/TextureList.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFoundation/Tag.h"

#include <cmath>

// ======================================================================

namespace AmbientOcclusionManagerNamespace
{
	float const kPi = 3.14159265359f;
	Tag const kAoFinalTag = TAG(N,A,O,T);

	bool ms_installed = false;
	bool ms_enabled = false;
	int  ms_targetWidth = 0;
	int  ms_targetHeight = 0;
	int  ms_frameIndex = 0;

	float ms_nearPlane = 0.25f;
	float ms_farPlane = 1000.0f;
	float ms_tanHalfFovX = 0.85f;
	float ms_tanHalfFovY = 0.55f;

	AmbientOcclusionManager::Config ms_config;
	Vector ms_ssaoKernel[AmbientOcclusionManager::kSsaoKernelSize];
	bool ms_kernelReady = false;

	Texture * ms_rawAOTexture = NULL;
	Texture * ms_blurTempTexture = NULL;
	Texture * ms_finalAOTexture = NULL;
	Texture const * ms_depthTexture = NULL;

	inline float ngClamp(float v, float lo, float hi)
	{
		if (v < lo) return lo;
		if (v > hi) return hi;
		return v;
	}

	// Deterministic LCG for reproducible VS2013-safe hemisphere samples
	unsigned int ngNextRand(unsigned int & state)
	{
		state = state * 1664525u + 1013904223u;
		return state;
	}

	float ngNextFloat01(unsigned int & state)
	{
		return static_cast<float>(ngNextRand(state) & 0x00ffffffu) / static_cast<float>(0x01000000u);
	}
}

using namespace AmbientOcclusionManagerNamespace;

// ======================================================================

AmbientOcclusionManager::Config::Config()
:	algorithm(A_gtao),
	quality(Q_high),
	intensity(1.15f),
	radiusWorld(1.2f),
	power(1.45f),
	bias(0.025f),
	blurDepthSharpness(22.0f),
	blurNormalPower(8.0f),
	fadeStart(85.0f),
	fadeEnd(160.0f),
	halfResolution(true),
	bentNormalsEnabled(true)
{
}

// ======================================================================

void AmbientOcclusionManager::install()
{
	if (ms_installed)
		return;

	ms_installed = true;
	ms_config = Config();
	ms_frameIndex = 0;
	generateSsaoKernel();

	ExitChain::add(AmbientOcclusionManager::remove, "AmbientOcclusionManager::remove");

	if (isSupported())
	{
		Graphics::addDeviceLostCallback(AmbientOcclusionManager::deviceLost);
		Graphics::addDeviceRestoredCallback(AmbientOcclusionManager::deviceRestored);
		ms_enabled = (ms_config.quality != Q_off && ms_config.algorithm != A_off);
		if (ms_enabled)
		{
			int w = Graphics::getFrameBufferMaxWidth();
			int h = Graphics::getFrameBufferMaxHeight();
			if (w < 64) w = 1280;
			if (h < 64) h = 720;
			allocateResources(w, h);
		}
	}
	else
	{
		ms_enabled = false;
	}
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::remove()
{
	if (!ms_installed)
		return;

	releaseResources();
	if (isSupported())
	{
		Graphics::removeDeviceLostCallback(AmbientOcclusionManager::deviceLost);
		Graphics::removeDeviceRestoredCallback(AmbientOcclusionManager::deviceRestored);
	}

	ms_depthTexture = NULL;
	ms_enabled = false;
	ms_installed = false;
}

// ----------------------------------------------------------------------

bool AmbientOcclusionManager::isInstalled()
{
	return ms_installed;
}

// ----------------------------------------------------------------------

bool AmbientOcclusionManager::isSupported()
{
	return Graphics::getShaderCapability() >= ShaderCapability(3, 0, true);
}

// ----------------------------------------------------------------------

bool AmbientOcclusionManager::isEnabled()
{
	return ms_installed && ms_enabled && ms_config.quality != Q_off && ms_config.algorithm != A_off;
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::setEnabled(bool enabled)
{
	ms_enabled = enabled && isSupported();
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::setAlgorithm(Algorithm algorithm)
{
	ms_config.algorithm = algorithm;
	if (algorithm == A_off)
		ms_enabled = false;
	else if (ms_config.quality != Q_off && isSupported())
		ms_enabled = true;
}

// ----------------------------------------------------------------------

AmbientOcclusionManager::Algorithm AmbientOcclusionManager::getAlgorithm()
{
	return ms_config.algorithm;
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::setQuality(Quality quality)
{
	ms_config.quality = quality;

	switch (quality)
	{
	case Q_off:
		ms_enabled = false;
		return;
	case Q_low:
		ms_config.halfResolution = true;
		ms_config.bentNormalsEnabled = false;
		break;
	case Q_medium:
		ms_config.halfResolution = true;
		ms_config.bentNormalsEnabled = true;
		break;
	case Q_high:
		ms_config.halfResolution = false;
		ms_config.bentNormalsEnabled = true;
		break;
	default:
		break;
	}

	ms_enabled = isSupported() && (ms_config.algorithm != A_off);
	if (ms_installed && ms_enabled)
	{
		releaseResources();
		int w = Graphics::getFrameBufferMaxWidth();
		int h = Graphics::getFrameBufferMaxHeight();
		if (w < 64) w = 1280;
		if (h < 64) h = 720;
		allocateResources(w, h);
	}
}

// ----------------------------------------------------------------------

AmbientOcclusionManager::Quality AmbientOcclusionManager::getQuality()
{
	return ms_config.quality;
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::setConfig(Config const & config)
{
	bool const resChanged = (config.halfResolution != ms_config.halfResolution);
	ms_config = config;
	ms_config.intensity = ngClamp(ms_config.intensity, 0.0f, 3.0f);
	ms_config.radiusWorld = ngClamp(ms_config.radiusWorld, 0.1f, 8.0f);
	ms_config.power = ngClamp(ms_config.power, 0.25f, 4.0f);
	ms_config.bias = ngClamp(ms_config.bias, 0.001f, 0.25f);
	if (ms_config.fadeEnd < ms_config.fadeStart + 1.0f)
		ms_config.fadeEnd = ms_config.fadeStart + 1.0f;

	if (resChanged && ms_installed && ms_enabled)
	{
		releaseResources();
		int w = Graphics::getFrameBufferMaxWidth();
		int h = Graphics::getFrameBufferMaxHeight();
		if (w < 64) w = 1280;
		if (h < 64) h = 720;
		allocateResources(w, h);
	}
}

// ----------------------------------------------------------------------

AmbientOcclusionManager::Config const & AmbientOcclusionManager::getConfig()
{
	return ms_config;
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::preSceneRender()
{
	preSceneRender(NULL, 0.016f);
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::preSceneRender(Camera const * camera, float elapsedSeconds)
{
	(void)elapsedSeconds;

	if (!isEnabled())
		return;

	ms_frameIndex = (ms_frameIndex + 1) & 63;

	int vw = Graphics::getFrameBufferMaxWidth();
	int vh = Graphics::getFrameBufferMaxHeight();

	if (camera)
	{
		ms_nearPlane = camera->getNearPlane();
		ms_farPlane = camera->getFarPlane();
		ms_tanHalfFovX = std::tan(camera->getHorizontalFieldOfView() * 0.5f);
		ms_tanHalfFovY = std::tan(camera->getVerticalFieldOfView() * 0.5f);
		if (camera->getViewportWidth() > 0 && camera->getViewportHeight() > 0)
		{
			vw = camera->getViewportWidth();
			vh = camera->getViewportHeight();
		}
	}

	if (vw >= 64 && vh >= 64)
	{
		int const desiredW = ms_config.halfResolution ? ((vw + 1) / 2) : vw;
		int const desiredH = ms_config.halfResolution ? ((vh + 1) / 2) : vh;
		if (!ms_rawAOTexture || desiredW != ms_targetWidth || desiredH != ms_targetHeight)
		{
			releaseResources();
			allocateResources(vw, vh);
		}
	}

	if (ms_finalAOTexture)
		Graphics::setGlobalTexture(kAoFinalTag, *ms_finalAOTexture);

	uploadAOPixelConstants();
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::postSceneRender()
{
	// Final AO render target remains bound on kAoFinalTag for lighting/composite shaders
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::setDepthBufferTexture(Texture const * depthTexture)
{
	ms_depthTexture = depthTexture;
}

// ----------------------------------------------------------------------

Texture const * AmbientOcclusionManager::getDepthBufferTexture()
{
	return ms_depthTexture;
}

// ----------------------------------------------------------------------

Texture * AmbientOcclusionManager::getRawAOTexture()
{
	return ms_rawAOTexture;
}

// ----------------------------------------------------------------------

Texture * AmbientOcclusionManager::getBlurTempTexture()
{
	return ms_blurTempTexture;
}

// ----------------------------------------------------------------------

Texture * AmbientOcclusionManager::getFinalAOTexture()
{
	return ms_finalAOTexture;
}

// ----------------------------------------------------------------------

int AmbientOcclusionManager::getTargetWidth()
{
	return ms_targetWidth;
}

// ----------------------------------------------------------------------

int AmbientOcclusionManager::getTargetHeight()
{
	return ms_targetHeight;
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::getSampleCounts(int & outSliceCount, int & outStepsPerSlice)
{
	switch (ms_config.quality)
	{
	case Q_low:
		outSliceCount = 2;
		outStepsPerSlice = 3;
		break;
	case Q_medium:
		outSliceCount = 3;
		outStepsPerSlice = 4;
		break;
	case Q_high:
		outSliceCount = 4;
		outStepsPerSlice = 6;
		break;
	case Q_off:
	default:
		outSliceCount = 0;
		outStepsPerSlice = 0;
		break;
	}
}

// ----------------------------------------------------------------------

Vector const * AmbientOcclusionManager::getSsaoHemisphereKernel()
{
	if (!ms_kernelReady)
		generateSsaoKernel();
	return ms_ssaoKernel;
}

// ----------------------------------------------------------------------

int AmbientOcclusionManager::fillAOPixelConstants(VectorRgba * outConstants, int maxCount)
{
	if (!outConstants || maxCount < (5 + kSsaoKernelSize))
		return 0;

	if (!ms_kernelReady)
		generateSsaoKernel();

	int sliceCount = 0;
	int stepsPerSlice = 0;
	getSampleCounts(sliceCount, stepsPerSlice);

	float const w = static_cast<float>(ms_targetWidth > 0 ? ms_targetWidth : 640);
	float const h = static_cast<float>(ms_targetHeight > 0 ? ms_targetHeight : 360);

	int idx = 0;
	// c8: (invWidth, invHeight, nearPlane, farPlane)
	outConstants[idx++].set(1.0f / w, 1.0f / h, ms_nearPlane, ms_farPlane);
	// c9: (tanHalfFovX, tanHalfFovY, radiusWorld, intensity)
	outConstants[idx++].set(ms_tanHalfFovX, ms_tanHalfFovY, ms_config.radiusWorld, ms_config.intensity);
	// c10: (power, bias, sliceCount, stepsPerSlice)
	outConstants[idx++].set(ms_config.power, ms_config.bias, static_cast<float>(sliceCount), static_cast<float>(stepsPerSlice));
	// c11: (frameIndex, bentNormalsEnabled, fadeStart, fadeEnd)
	outConstants[idx++].set(static_cast<float>(ms_frameIndex), ms_config.bentNormalsEnabled ? 1.0f : 0.0f, ms_config.fadeStart, ms_config.fadeEnd);
	// c12: (blurDepthSharpness, blurNormalPower, width, height)
	outConstants[idx++].set(ms_config.blurDepthSharpness, ms_config.blurNormalPower, w, h);

	// c13..c28: SSAO cosine-weighted hemisphere kernel
	for (int i = 0; i < kSsaoKernelSize; ++i)
		outConstants[idx++].set(ms_ssaoKernel[i].x, ms_ssaoKernel[i].y, ms_ssaoKernel[i].z, 0.0f);

	return idx;
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::uploadAOPixelConstants()
{
	VectorRgba constants[5 + kSsaoKernelSize];
	int const count = fillAOPixelConstants(constants, 5 + kSsaoKernelSize);
	if (count > 0)
		Graphics::setPixelShaderUserConstants(constants, count);
}

// ----------------------------------------------------------------------

int AmbientOcclusionManager::fillBlurPixelConstants(bool horizontalPass, VectorRgba * outConstants, int maxCount)
{
	if (!outConstants || maxCount < 2)
		return 0;

	float const w = static_cast<float>(ms_targetWidth > 0 ? ms_targetWidth : 640);
	float const h = static_cast<float>(ms_targetHeight > 0 ? ms_targetHeight : 360);

	outConstants[0].set(horizontalPass ? (1.0f / w) : 0.0f, horizontalPass ? 0.0f : (1.0f / h), ms_nearPlane, ms_farPlane);
	outConstants[1].set(ms_config.blurDepthSharpness, ms_config.blurNormalPower, ms_config.bentNormalsEnabled ? 1.0f : 0.0f, static_cast<float>(ms_config.quality));
	return 2;
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::generateSsaoKernel()
{
	unsigned int rngState = 0x5747414fu; // "WGAO"
	for (int i = 0; i < kSsaoKernelSize; ++i)
	{
		float const u = ngNextFloat01(rngState);
		float const v = ngNextFloat01(rngState);
		float const theta = 2.0f * kPi * u;
		float const r = std::sqrt(v);

		Vector sample(std::cos(theta) * r, std::sin(theta) * r, std::sqrt(1.0f - v));
		sample.normalize();

		// Accelerating interpolation biases samples closer to the shading point
		float scale = static_cast<float>(i + 1) / static_cast<float>(kSsaoKernelSize);
		scale = 0.1f + 0.9f * scale * scale;
		ms_ssaoKernel[i] = sample * (scale * (0.4f + 0.6f * ngNextFloat01(rngState)));
	}
	ms_kernelReady = true;
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::deviceLost()
{
	releaseResources();
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::deviceRestored()
{
	if (isEnabled())
	{
		int w = Graphics::getFrameBufferMaxWidth();
		int h = Graphics::getFrameBufferMaxHeight();
		if (w < 64) w = 1280;
		if (h < 64) h = 720;
		allocateResources(w, h);
	}
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::allocateResources(int viewportWidth, int viewportHeight)
{
	if (viewportWidth < 64) viewportWidth = 64;
	if (viewportHeight < 64) viewportHeight = 64;

	ms_targetWidth  = ms_config.halfResolution ? ((viewportWidth + 1) / 2) : viewportWidth;
	ms_targetHeight = ms_config.halfResolution ? ((viewportHeight + 1) / 2) : viewportHeight;

	TextureFormat formats[] = { TF_ARGB_8888 };
	ms_rawAOTexture    = TextureList::fetch(TCF_renderTarget, ms_targetWidth, ms_targetHeight, 1, formats, 1);
	ms_blurTempTexture = TextureList::fetch(TCF_renderTarget, ms_targetWidth, ms_targetHeight, 1, formats, 1);
	ms_finalAOTexture  = TextureList::fetch(TCF_renderTarget, ms_targetWidth, ms_targetHeight, 1, formats, 1);
}

// ----------------------------------------------------------------------

void AmbientOcclusionManager::releaseResources()
{
	if (ms_rawAOTexture)
	{
		ms_rawAOTexture->release();
		ms_rawAOTexture = NULL;
	}
	if (ms_blurTempTexture)
	{
		ms_blurTempTexture->release();
		ms_blurTempTexture = NULL;
	}
	if (ms_finalAOTexture)
	{
		ms_finalAOTexture->release();
		ms_finalAOTexture = NULL;
	}
	ms_targetWidth = 0;
	ms_targetHeight = 0;
}

// ======================================================================
