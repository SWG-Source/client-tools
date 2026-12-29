// ======================================================================
//
// PostProcessingEffectsManager.cpp
// Copyright 2004, Sony Online Entertainment Inc.
// All Rights Reserved.
//
// Upgraded for SWG Next-Gen HDR (TF_ABGR_16F) & SM 3.0 post-processing stack.
// Keeps preSceneRender()/postSceneRender() strictly pre-UI.
//
// Pixel shader user constant register mapping (Direct3D9 PSCR_userConstant = c8):
//   tonemap_grade_ps30.hlsl:
//     c8  = (exposureEV, tonemapOp, enableAutoExposure, vignetteStrength)
//     c9  = (casStrength, enableCas, filmGrain, chromaticAberration)
//     c10 = (whiteBalanceKelvin, frameTimeSec, hasLutTexture, invGamma=1/2.2)
//     c11 = (invWidth, invHeight, width, height)
//
// ======================================================================

#include "clientGraphics/FirstClientGraphics.h"
#include "clientGraphics/PostProcessingEffectsManager.h"

#include "clientGraphics/DynamicVertexBuffer.h"
#include "clientGraphics/Graphics.h"
#include "clientGraphics/GraphicsOptionTags.h"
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

#include <cctype>
#include <cstddef>

// ======================================================================

namespace PostProcessingEffectsManagerNamespace
{
	char const * const cs_configSection = "ClientGraphics/PostProcessing";
	char const * const cs_smaaAreaTexturePath = "texture/ng_smaa_area.dds";
	char const * const cs_smaaSearchTexturePath = "texture/ng_smaa_search.dds";

	void deviceRestored();
	void deviceLost();
	void loadConfig();
	void drawFullscreenQuad(int width, int height);
	void releaseTexture(Texture * & tex);
	void releaseShader(StaticShader * & shader);
	void ensureSmaaLutTextures();
	StaticShader * fetchOptionalShader(char const * path);
	float clampFloat(float value, float minValue, float maxValue);
	bool stringsEqualIgnoreCase(char const * a, char const * b);
	void copyCString(char * dst, size_t dstSize, char const * src);
	PostProcessingEffectsManager::TonemapOperator parseTonemapOperator(char const * value);
	PostProcessingEffectsManager::AntiAliasMode parseAntiAliasMode(char const * value);

	bool ms_enable = true;
	bool ms_enabled = false;
	bool ms_pendingTargetRecreate = false;

	Texture * ms_primaryBuffer = NULL;
	Texture * ms_secondaryBuffer = NULL;
	Texture * ms_tertiaryBuffer = NULL;
	Texture * ms_halfResBuffer = NULL;
	Texture * ms_exposureBuffers[2] = { NULL, NULL };
	int       ms_exposureReadIndex = 0;

	Texture const * ms_lutTexture = NULL;
	Texture const * ms_smaaAreaTexture = NULL;
	Texture const * ms_smaaSearchTexture = NULL;
	bool            ms_smaaLutLookupAttempted = false;

	StaticShader * ms_copyShader = NULL;
	StaticShader * ms_heatCompositingShader = NULL;

	// Optional SM 3.0 post-processing shaders (loaded only when present in TreeFile)
	StaticShader * ms_autoExposureLumaShader = NULL;
	StaticShader * ms_autoExposureAdaptShader = NULL;
	StaticShader * ms_dofShader = NULL;
	StaticShader * ms_tonemapGradeShader = NULL;
	StaticShader * ms_fxaaShader = NULL;
	StaticShader * ms_smaaEdgeShader = NULL;
	StaticShader * ms_smaaWeightsShader = NULL;
	StaticShader * ms_smaaBlendShader = NULL;

	bool          ms_antialiasEnabled = false;
	bool          ms_hdrActive = false;
	TextureFormat ms_bufferFormat = TF_ARGB_8888;
	int           ms_frameCounter = 0;

	// [ClientGraphics/PostProcessing] knobs
	bool ms_enableHdr = true;
	PostProcessingEffectsManager::TonemapOperator ms_tonemapOperator = PostProcessingEffectsManager::TO_aces;
	float ms_exposureEV = 0.0f;
	bool ms_enableAutoExposure = true;
	char ms_lutTextureName[256] = { 0 };
	bool ms_enableBloom = true;
	float ms_bloomIntensity = 0.35f;
	bool ms_enableAnamorphic = false;
	PostProcessingEffectsManager::AntiAliasMode ms_aaMode = PostProcessingEffectsManager::AAM_smaa;
	bool ms_enableDof = false;
	float ms_dofFocusDist = 20.0f;
	float ms_dofFStop = 2.8f;
	bool ms_enableCas = true;
	float ms_casStrength = 0.35f;
	float ms_vignetteStrength = 0.15f;
	float ms_whiteBalanceKelvin = 6500.0f;
	float ms_filmGrain = 0.0f;
	float ms_chromaticAberration = 0.0f;
}

using namespace PostProcessingEffectsManagerNamespace;

// ======================================================================

float PostProcessingEffectsManagerNamespace::clampFloat(float const value, float const minValue, float const maxValue)
{
	if (value < minValue)
		return minValue;
	if (value > maxValue)
		return maxValue;
	return value;
}

// ----------------------------------------------------------------------

bool PostProcessingEffectsManagerNamespace::stringsEqualIgnoreCase(char const * a, char const * b)
{
	if (!a || !b)
		return false;

	while (*a && *b)
	{
		if (tolower(static_cast<unsigned char>(*a)) != tolower(static_cast<unsigned char>(*b)))
			return false;
		++a;
		++b;
	}
	return (*a == '\0' && *b == '\0');
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManagerNamespace::copyCString(char * const dst, size_t const dstSize, char const * const src)
{
	if (!dst || dstSize == 0)
		return;

	if (!src)
	{
		dst[0] = '\0';
		return;
	}

	size_t i = 0;
	while (i + 1 < dstSize && src[i] != '\0')
	{
		dst[i] = src[i];
		++i;
	}
	dst[i] = '\0';
}

// ----------------------------------------------------------------------

PostProcessingEffectsManager::TonemapOperator PostProcessingEffectsManagerNamespace::parseTonemapOperator(char const * const value)
{
	if (!value || value[0] == '\0')
		return PostProcessingEffectsManager::TO_aces;

	if (stringsEqualIgnoreCase(value, "aces"))
		return PostProcessingEffectsManager::TO_aces;
	if (stringsEqualIgnoreCase(value, "filmic") || stringsEqualIgnoreCase(value, "hable"))
		return PostProcessingEffectsManager::TO_filmic;
	if (stringsEqualIgnoreCase(value, "agx"))
		return PostProcessingEffectsManager::TO_agx;
	if (stringsEqualIgnoreCase(value, "none") || stringsEqualIgnoreCase(value, "linear"))
		return PostProcessingEffectsManager::TO_none;

	return PostProcessingEffectsManager::TO_aces;
}

// ----------------------------------------------------------------------

PostProcessingEffectsManager::AntiAliasMode PostProcessingEffectsManagerNamespace::parseAntiAliasMode(char const * const value)
{
	if (!value || value[0] == '\0')
		return PostProcessingEffectsManager::AAM_smaa;

	if (stringsEqualIgnoreCase(value, "off") || stringsEqualIgnoreCase(value, "none"))
		return PostProcessingEffectsManager::AAM_off;
	if (stringsEqualIgnoreCase(value, "fxaa"))
		return PostProcessingEffectsManager::AAM_fxaa;
	if (stringsEqualIgnoreCase(value, "smaa"))
		return PostProcessingEffectsManager::AAM_smaa;

	return PostProcessingEffectsManager::AAM_smaa;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManagerNamespace::releaseTexture(Texture * & tex)
{
	if (tex)
	{
		tex->release();
		tex = NULL;
	}
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManagerNamespace::releaseShader(StaticShader * & shader)
{
	if (shader)
	{
		shader->release();
		shader = NULL;
	}
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManagerNamespace::ensureSmaaLutTextures()
{
	if (ms_smaaLutLookupAttempted)
		return;

	ms_smaaLutLookupAttempted = true;

	if (!ms_smaaAreaTexture && TreeFile::exists(cs_smaaAreaTexturePath))
		ms_smaaAreaTexture = TextureList::fetch(cs_smaaAreaTexturePath);

	if (!ms_smaaSearchTexture && TreeFile::exists(cs_smaaSearchTexturePath))
		ms_smaaSearchTexture = TextureList::fetch(cs_smaaSearchTexturePath);
}

// ----------------------------------------------------------------------

StaticShader * PostProcessingEffectsManagerNamespace::fetchOptionalShader(char const * const path)
{
	if (!path || !TreeFile::exists(path))
		return NULL;

	return dynamic_cast<StaticShader *>(ShaderTemplateList::fetchModifiableShader(path));
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManagerNamespace::loadConfig()
{
	bool const prevHdr = ms_enableHdr;

	ms_enableHdr           = ConfigFile::getKeyBool(cs_configSection, "enableHdr", true);
	ms_tonemapOperator     = parseTonemapOperator(ConfigFile::getKeyString(cs_configSection, "tonemapOperator", "aces"));
	ms_exposureEV          = clampFloat(ConfigFile::getKeyFloat(cs_configSection, "exposureEV", 0.0f), -10.0f, 10.0f);
	ms_enableAutoExposure  = ConfigFile::getKeyBool(cs_configSection, "enableAutoExposure", true);
	copyCString(ms_lutTextureName, sizeof(ms_lutTextureName), ConfigFile::getKeyString(cs_configSection, "lutTexture", ""));
	ms_enableBloom         = ConfigFile::getKeyBool(cs_configSection, "enableBloom", true);
	ms_bloomIntensity      = clampFloat(ConfigFile::getKeyFloat(cs_configSection, "bloomIntensity", 0.35f), 0.0f, 4.0f);
	ms_enableAnamorphic    = ConfigFile::getKeyBool(cs_configSection, "enableAnamorphic", false);
	ms_aaMode              = parseAntiAliasMode(ConfigFile::getKeyString(cs_configSection, "aaMode", "smaa"));
	ms_enableDof           = ConfigFile::getKeyBool(cs_configSection, "enableDof", false);
	ms_dofFocusDist        = clampFloat(ConfigFile::getKeyFloat(cs_configSection, "dofFocusDist", 20.0f), 0.5f, 1000.0f);
	ms_dofFStop            = clampFloat(ConfigFile::getKeyFloat(cs_configSection, "dofFStop", 2.8f), 1.0f, 22.0f);
	ms_enableCas           = ConfigFile::getKeyBool(cs_configSection, "enableCas", true);
	ms_casStrength         = clampFloat(ConfigFile::getKeyFloat(cs_configSection, "casStrength", 0.35f), 0.0f, 1.0f);
	ms_vignetteStrength    = clampFloat(ConfigFile::getKeyFloat(cs_configSection, "vignetteStrength", 0.15f), 0.0f, 1.0f);
	ms_whiteBalanceKelvin  = clampFloat(ConfigFile::getKeyFloat(cs_configSection, "whiteBalanceKelvin", 6500.0f), 1500.0f, 15000.0f);
	ms_filmGrain           = clampFloat(ConfigFile::getKeyFloat(cs_configSection, "filmGrain", 0.0f), 0.0f, 1.0f);
	ms_chromaticAberration = clampFloat(ConfigFile::getKeyFloat(cs_configSection, "chromaticAberration", 0.0f), 0.0f, 1.0f);

	if (ms_enabled && prevHdr != ms_enableHdr)
		ms_pendingTargetRecreate = true;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManagerNamespace::drawFullscreenQuad(int const width, int const height)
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

void PostProcessingEffectsManager::install()
{
	InstallTimer const installTimer("PostProcessingEffectsManager::install");

	ExitChain::add(PostProcessingEffectsManager::remove, "PostProcessingEffectsManager::remove");

	LocalMachineOptionManager::registerOption(ms_enable, "ClientGraphics/PostProcessingEffectsManager", "enable");
	LocalMachineOptionManager::registerOption(ms_antialiasEnabled, "ClientGraphics/Antialias", "enable");

	loadConfig();
	if (ms_enable)
		enable();
	setAntialiasEnabled(ms_antialiasEnabled);

#ifdef _DEBUG
	DebugFlags::registerFlag(ms_enable, "ClientGraphics/PostProcessingEffectsManager", "enabled");
#endif

}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::reloadConfig()
{
	loadConfig();
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::remove()
{
	disable();
}

// ----------------------------------------------------------------------

bool PostProcessingEffectsManager::isSupported()
{
	return GraphicsOptionTags::get(TAG(P,O,S,T)) && Graphics::getShaderCapability() >= ShaderCapability(2, 0);
}

// ----------------------------------------------------------------------

bool PostProcessingEffectsManager::isSm30Supported()
{
	return GraphicsOptionTags::get(TAG(P,O,S,T)) && Graphics::getShaderCapability() >= ShaderCapability(3, 0, true);
}

// ----------------------------------------------------------------------

bool PostProcessingEffectsManager::isEnabled()
{
	return ms_enable;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setEnabled(bool const enable)
{
	ms_enable = enable;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::enable()
{
	if (!ms_enabled)
	{
		if (PostProcessingEffectsManager::isSupported())
		{
			Graphics::addDeviceLostCallback(PostProcessingEffectsManagerNamespace::deviceLost);
			Graphics::addDeviceRestoredCallback(PostProcessingEffectsManagerNamespace::deviceRestored);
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

void PostProcessingEffectsManager::disable()
{
	if (ms_enabled)
	{
		deviceLost();
		Graphics::removeDeviceLostCallback(deviceLost);
		Graphics::removeDeviceRestoredCallback(deviceRestored);

		ms_enable = false;
		ms_enabled = false;
	}
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManagerNamespace::deviceRestored()
{
	int const width  = Graphics::getFrameBufferMaxWidth();
	int const height = Graphics::getFrameBufferMaxHeight();
	int const halfWidth  = (width > 1) ? (width / 2) : 1;
	int const halfHeight = (height > 1) ? (height / 2) : 1;

	bool const canUseHdr =
		ms_enableHdr &&
		Graphics::getShaderCapability() >= ShaderCapability(3, 0, true) &&
		TextureFormatInfo::getInfo(TF_ABGR_16F).supported;

	TextureFormat const hdrFormats[] = { TF_ABGR_16F, TF_ARGB_8888 };
	TextureFormat const ldrFormats[] = { TF_ARGB_8888 };
	TextureFormat const * const formats = canUseHdr ? hdrFormats : ldrFormats;
	int const formatCount = canUseHdr ? static_cast<int>(sizeof(hdrFormats) / sizeof(hdrFormats[0]))
	                                  : static_cast<int>(sizeof(ldrFormats) / sizeof(ldrFormats[0]));

	ms_primaryBuffer     = TextureList::fetch(TCF_renderTarget, width, height, 1, formats, formatCount);
	ms_secondaryBuffer   = TextureList::fetch(TCF_renderTarget, width, height, 1, formats, formatCount);
	ms_tertiaryBuffer    = TextureList::fetch(TCF_renderTarget, width, height, 1, formats, formatCount);
	ms_halfResBuffer     = TextureList::fetch(TCF_renderTarget, halfWidth, halfHeight, 1, formats, formatCount);
	ms_exposureBuffers[0] = TextureList::fetch(TCF_renderTarget, 1, 1, 1, formats, formatCount);
	ms_exposureBuffers[1] = TextureList::fetch(TCF_renderTarget, 1, 1, 1, formats, formatCount);
	ms_exposureReadIndex = 0;

	ms_bufferFormat = ms_primaryBuffer ? ms_primaryBuffer->getNativeFormat() : TF_ARGB_8888;
	ms_hdrActive    = (ms_bufferFormat == TF_ABGR_16F);

	ms_copyShader            = dynamic_cast<StaticShader *>(ShaderTemplateList::fetchModifiableShader("shader/2d_texture.sht"));
	ms_heatCompositingShader = dynamic_cast<StaticShader *>(ShaderTemplateList::fetchModifiableShader("shader/2d_heat_composite.sht"));

	// Optional SM 3.0 post-processing shaders (safe fallback to ms_copyShader if absent)
	ms_autoExposureLumaShader  = fetchOptionalShader("shader/post_auto_exposure_luma.sht");
	ms_autoExposureAdaptShader = fetchOptionalShader("shader/post_auto_exposure_adapt.sht");
	ms_dofShader               = fetchOptionalShader("shader/post_dof_coc_bokeh.sht");
	ms_tonemapGradeShader      = fetchOptionalShader("shader/post_tonemap_grade.sht");
	ms_fxaaShader              = fetchOptionalShader("shader/post_fxaa311.sht");
	ms_smaaEdgeShader          = fetchOptionalShader("shader/post_smaa_edge.sht");
	ms_smaaWeightsShader       = fetchOptionalShader("shader/post_smaa_weights.sht");
	ms_smaaBlendShader         = fetchOptionalShader("shader/post_smaa_blend.sht");

	if (ms_lutTextureName[0] != '\0' && TreeFile::exists(ms_lutTextureName))
		ms_lutTexture = TextureList::fetch(ms_lutTextureName);

	ms_pendingTargetRecreate = false;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManagerNamespace::deviceLost()
{
	releaseTexture(ms_primaryBuffer);
	releaseTexture(ms_secondaryBuffer);
	releaseTexture(ms_tertiaryBuffer);
	releaseTexture(ms_halfResBuffer);
	releaseTexture(ms_exposureBuffers[0]);
	releaseTexture(ms_exposureBuffers[1]);

	if (ms_lutTexture)
	{
		ms_lutTexture->release();
		ms_lutTexture = NULL;
	}

	if (ms_smaaAreaTexture)
	{
		ms_smaaAreaTexture->release();
		ms_smaaAreaTexture = NULL;
	}

	if (ms_smaaSearchTexture)
	{
		ms_smaaSearchTexture->release();
		ms_smaaSearchTexture = NULL;
	}

	ms_smaaLutLookupAttempted = false;

	releaseShader(ms_copyShader);
	releaseShader(ms_heatCompositingShader);
	releaseShader(ms_autoExposureLumaShader);
	releaseShader(ms_autoExposureAdaptShader);
	releaseShader(ms_dofShader);
	releaseShader(ms_tonemapGradeShader);
	releaseShader(ms_fxaaShader);
	releaseShader(ms_smaaEdgeShader);
	releaseShader(ms_smaaWeightsShader);
	releaseShader(ms_smaaBlendShader);

	ms_hdrActive = false;
	ms_bufferFormat = TF_ARGB_8888;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::preSceneRender()
{
	// handle switching between PostProcessingEffectsManager enabled & disabled
	if (ms_enabled && !ms_enable)
		disable();
	else if (!ms_enabled && ms_enable)
		enable();
	else if (ms_enabled && ms_pendingTargetRecreate)
	{
		deviceLost();
		deviceRestored();
	}

	if (ms_enabled && ms_primaryBuffer)
	{
		Graphics::setRenderTarget(ms_primaryBuffer, CF_none, 0);
		DEBUG_FATAL(ms_primaryBuffer->getWidth() != Graphics::getCurrentRenderTargetWidth(), ("rendertarget and big widths do not match"));
		DEBUG_FATAL(ms_primaryBuffer->getHeight() != Graphics::getCurrentRenderTargetHeight(), ("rendertarget and big heights do not match"));
	}

	Graphics::setViewport(0, 0, Graphics::getCurrentRenderTargetWidth(), Graphics::getCurrentRenderTargetHeight(), 0.0f, 1.0f);
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::postSceneRender()
{
	if (!ms_enabled || !ms_primaryBuffer)
	{
		// Resolve current scene color before overlays when no engine copy runs.
		IGNORE_RETURN(Graphics::drawSceneGrade(NULL));
		return;
	}

	int const destinationWidth  = ms_primaryBuffer->getWidth();
	int const destinationHeight = ms_primaryBuffer->getHeight();
	float const invWidth  = (destinationWidth > 0) ? (1.0f / static_cast<float>(destinationWidth)) : 0.0f;
	float const invHeight = (destinationHeight > 0) ? (1.0f / static_cast<float>(destinationHeight)) : 0.0f;

	GlFillMode const fillMode = Graphics::getFillMode();
	Graphics::setFillMode(GFM_solid);

	++ms_frameCounter;

	// 1) Auto-exposure adaptation pass (HDR only, optional shader pair)
	if (ms_hdrActive && ms_enableAutoExposure && ms_autoExposureLumaShader && ms_autoExposureAdaptShader &&
		ms_halfResBuffer && ms_exposureBuffers[0] && ms_exposureBuffers[1])
	{
		int const writeIndex = 1 - ms_exposureReadIndex;
		Texture * const prevExposure = ms_exposureBuffers[ms_exposureReadIndex];
		Texture * const currExposure = ms_exposureBuffers[writeIndex];

		VectorRgba lumaParams[2];
		lumaParams[0] = VectorRgba(invWidth, invHeight, static_cast<float>(destinationWidth), static_cast<float>(destinationHeight));
		lumaParams[1] = VectorRgba(-10.0f, 12.0f, 0.0f, 0.0f); // minLogLuma, logLumaRange

		ms_autoExposureLumaShader->setTexture(TAG(M,A,I,N), *ms_primaryBuffer);
		Graphics::setRenderTarget(ms_halfResBuffer, CF_none, 0);
		Graphics::setViewport(0, 0, ms_halfResBuffer->getWidth(), ms_halfResBuffer->getHeight(), 0.0f, 1.0f);
		Graphics::setPixelShaderUserConstants(lumaParams, 2);
		Graphics::setStaticShader(*ms_autoExposureLumaShader);
		drawFullscreenQuad(ms_halfResBuffer->getWidth(), ms_halfResBuffer->getHeight());

		VectorRgba adaptParams[2];
		adaptParams[0] = VectorRgba(1.0f / 60.0f, 2.0f, 0.8f, 0.18f); // dt, speedUp, speedDown, keyValue
		adaptParams[1] = VectorRgba(-4.0f, 4.0f, ms_exposureEV, 0.0f); // minEV, maxEV, manualEV

		ms_autoExposureAdaptShader->setTexture(TAG(M,A,I,N), *ms_halfResBuffer);
		ms_autoExposureAdaptShader->setTexture(TAG(S,M,A,L), *prevExposure);
		Graphics::setRenderTarget(currExposure, CF_none, 0);
		Graphics::setViewport(0, 0, 1, 1, 0.0f, 1.0f);
		Graphics::setPixelShaderUserConstants(adaptParams, 2);
		Graphics::setStaticShader(*ms_autoExposureAdaptShader);
		drawFullscreenQuad(1, 1);

		ms_exposureReadIndex = writeIndex;
	}

	// 2) Optional Depth-of-Field pre-tonemap HDR pass
	if (ms_enableDof && ms_dofShader && ms_secondaryBuffer)
	{
		Texture * const depthTexture = Graphics::getPrimaryDepthTexture();
		bool const hasDpthTag = ms_dofShader->hasTexture(TAG(D,P,T,H));
		bool const hasDptGlobalTag = ms_dofShader->hasTexture(TAG(_,D,P,T));

		if (depthTexture || hasDptGlobalTag)
		{
			VectorRgba dofParams[2];
			dofParams[0] = VectorRgba(ms_dofFocusDist, ms_dofFStop, 0.05f, 12.0f); // focusDist, fStop, focalLen(m), maxCoC(px)
			dofParams[1] = VectorRgba(invWidth, invHeight, 0.1f, 2000.0f);        // invW, invH, nearPlane, farPlane

			ms_dofShader->setTexture(TAG(M,A,I,N), *ms_primaryBuffer);
			if (depthTexture)
			{
				if (hasDpthTag)
					ms_dofShader->setTexture(TAG(D,P,T,H), *depthTexture);
				else if (hasDptGlobalTag)
					ms_dofShader->setTexture(TAG(_,D,P,T), *depthTexture);
			}

			Graphics::setRenderTarget(ms_secondaryBuffer, CF_none, 0);
			Graphics::setViewport(0, 0, destinationWidth, destinationHeight, 0.0f, 1.0f);
			Graphics::setPixelShaderUserConstants(dofParams, 2);
			Graphics::setStaticShader(*ms_dofShader);
			drawFullscreenQuad(destinationWidth, destinationHeight);
			swapBuffers();
		}
	}

	// Determine whether a post-tonemap AA pass will run into the backbuffer
	bool const runFxaa = (ms_aaMode == AAM_fxaa && ms_fxaaShader && ms_secondaryBuffer);
	bool const runSmaa = (ms_aaMode == AAM_smaa && ms_smaaEdgeShader && ms_smaaWeightsShader && ms_smaaBlendShader && ms_secondaryBuffer && ms_tertiaryBuffer);
	bool const runAa = (runFxaa || runSmaa);

	// 3) Tonemap + white balance + 3D LUT + vignette + film grain + chromatic aberration + CAS
	if (ms_tonemapGradeShader)
	{
		VectorRgba tonemapParams[4];
		tonemapParams[0] = VectorRgba(ms_exposureEV, static_cast<float>(ms_tonemapOperator), ms_enableAutoExposure ? 1.0f : 0.0f, ms_vignetteStrength);
		tonemapParams[1] = VectorRgba(ms_casStrength, ms_enableCas ? 1.0f : 0.0f, ms_filmGrain, ms_chromaticAberration);
		tonemapParams[2] = VectorRgba(ms_whiteBalanceKelvin, static_cast<float>(ms_frameCounter & 0x3fff) * (1.0f / 60.0f), ms_lutTexture ? 1.0f : 0.0f, 1.0f / 2.2f);
		tonemapParams[3] = VectorRgba(invWidth, invHeight, static_cast<float>(destinationWidth), static_cast<float>(destinationHeight));

		ms_tonemapGradeShader->setTexture(TAG(M,A,I,N), *ms_primaryBuffer);
		if (ms_lutTexture)
			ms_tonemapGradeShader->setTexture(TAG(L,U,T,3), *ms_lutTexture);
		if (ms_exposureBuffers[ms_exposureReadIndex])
			ms_tonemapGradeShader->setTexture(TAG(E,X,P,T), *ms_exposureBuffers[ms_exposureReadIndex]);

		Graphics::setRenderTarget(runAa ? ms_secondaryBuffer : NULL, CF_none, 0);
		Graphics::setViewport(0, 0, destinationWidth, destinationHeight, 0.0f, 1.0f);
		Graphics::setPixelShaderUserConstants(tonemapParams, 4);
		Graphics::setStaticShader(*ms_tonemapGradeShader);
		drawFullscreenQuad(destinationWidth, destinationHeight);

		if (runAa)
			swapBuffers();
	}
	else if (ms_copyShader)
	{
		// Safe fallback when optional .sht wrappers are not yet packed
		ms_copyShader->setTexture(TAG(M,A,I,N), *ms_primaryBuffer);
		Graphics::setRenderTarget(runAa ? ms_secondaryBuffer : NULL, CF_none, 0);
		Graphics::setViewport(0, 0, destinationWidth, destinationHeight, 0.0f, 1.0f);
		// The engine still owns scene color. Grade the exact buffer that would
		// be copied, before overlays, and keep the original draw as fallback.
		if (!Graphics::drawSceneGrade(ms_primaryBuffer))
		{
			Graphics::setStaticShader(*ms_copyShader);
			drawFullscreenQuad(destinationWidth, destinationHeight);
		}

		if (runAa)
			swapBuffers();
	}

	// 4) Post-tonemap anti-aliasing (runs strictly pre-UI)
	if (runFxaa)
	{
		VectorRgba fxaaParams[1];
		fxaaParams[0] = VectorRgba(invWidth, invHeight, 0.75f, 0.166f); // invW, invH, subpix, edgeThreshold

		ms_fxaaShader->setTexture(TAG(M,A,I,N), *ms_primaryBuffer);
		Graphics::setRenderTarget(NULL, CF_none, 0);
		Graphics::setViewport(0, 0, destinationWidth, destinationHeight, 0.0f, 1.0f);
		Graphics::setPixelShaderUserConstants(fxaaParams, 1);
		Graphics::setStaticShader(*ms_fxaaShader);
		drawFullscreenQuad(destinationWidth, destinationHeight);
	}
	else if (runSmaa)
	{
		VectorRgba smaaParams[1];
		smaaParams[0] = VectorRgba(invWidth, invHeight, static_cast<float>(destinationWidth), static_cast<float>(destinationHeight));

		// Edge detection -> secondaryBuffer
		VectorRgba smaaEdgeParams[2];
		smaaEdgeParams[0] = smaaParams[0];
		smaaEdgeParams[1] = VectorRgba(0.05f, 2.0f, 0.0f, 0.0f); // threshold, localContrastAdaptation, 0, 0

		ms_smaaEdgeShader->setTexture(TAG(M,A,I,N), *ms_primaryBuffer);
		Graphics::setRenderTarget(ms_secondaryBuffer, CF_none, 0);
		Graphics::setViewport(0, 0, destinationWidth, destinationHeight, 0.0f, 1.0f);
		Graphics::setPixelShaderUserConstants(smaaEdgeParams, 2);
		Graphics::setStaticShader(*ms_smaaEdgeShader);
		drawFullscreenQuad(destinationWidth, destinationHeight);

		// Blending weights -> tertiaryBuffer
		ensureSmaaLutTextures();
		bool const hasSmaaArea = (ms_smaaAreaTexture != NULL && ms_smaaWeightsShader->hasTexture(TAG(A,R,E,A)));
		bool const hasSmaaSearch = (ms_smaaSearchTexture != NULL && ms_smaaWeightsShader->hasTexture(TAG(S,R,C,H)));

		VectorRgba smaaWeightsParams[2];
		smaaWeightsParams[0] = smaaParams[0];
		smaaWeightsParams[1] = VectorRgba((hasSmaaArea && hasSmaaSearch) ? 1.0f : 0.0f, 16.0f, 25.0f, 0.0f); // hasLuts, maxSearchSteps, cornerRounding, 0

		ms_smaaWeightsShader->setTexture(TAG(M,A,I,N), *ms_secondaryBuffer);
		if (hasSmaaArea)
			ms_smaaWeightsShader->setTexture(TAG(A,R,E,A), *ms_smaaAreaTexture);
		if (hasSmaaSearch)
			ms_smaaWeightsShader->setTexture(TAG(S,R,C,H), *ms_smaaSearchTexture);
		Graphics::setRenderTarget(ms_tertiaryBuffer, CF_none, 0);
		Graphics::setViewport(0, 0, destinationWidth, destinationHeight, 0.0f, 1.0f);
		Graphics::setPixelShaderUserConstants(smaaWeightsParams, 2);
		Graphics::setStaticShader(*ms_smaaWeightsShader);
		drawFullscreenQuad(destinationWidth, destinationHeight);

		// Neighborhood blend -> backbuffer
		ms_smaaBlendShader->setTexture(TAG(M,A,I,N), *ms_primaryBuffer);
		ms_smaaBlendShader->setTexture(TAG(S,M,A,L), *ms_tertiaryBuffer);
		Graphics::setRenderTarget(NULL, CF_none, 0);
		Graphics::setViewport(0, 0, destinationWidth, destinationHeight, 0.0f, 1.0f);
		Graphics::setPixelShaderUserConstants(smaaParams, 1);
		Graphics::setStaticShader(*ms_smaaBlendShader);
		drawFullscreenQuad(destinationWidth, destinationHeight);
	}

	Graphics::setFillMode(fillMode);
}

// ----------------------------------------------------------------------

Texture * PostProcessingEffectsManager::getPrimaryBuffer()
{
	return ms_primaryBuffer;
}

// ----------------------------------------------------------------------

Texture * PostProcessingEffectsManager::getSecondaryBuffer()
{
	return ms_secondaryBuffer;
}

// ----------------------------------------------------------------------

Texture * PostProcessingEffectsManager::getTertiaryBuffer()
{
	return ms_tertiaryBuffer;
}

// ----------------------------------------------------------------------

Texture * PostProcessingEffectsManager::getHalfResBuffer()
{
	return ms_halfResBuffer;
}

// ----------------------------------------------------------------------

Texture * PostProcessingEffectsManager::getAutoExposureBuffer()
{
	return ms_exposureBuffers[ms_exposureReadIndex];
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::swapBuffers()
{
	Texture * tmp = ms_secondaryBuffer;
	ms_secondaryBuffer = ms_primaryBuffer;
	ms_primaryBuffer = tmp;
}

// ----------------------------------------------------------------------

StaticShader * PostProcessingEffectsManager::getHeatCompositingShader()
{
	return ms_heatCompositingShader;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setAntialiasEnabled(bool enabled)
{
	if (enabled && !Graphics::supportsAntialias())
		enabled = false;
	ms_antialiasEnabled = enabled;
	Graphics::setAntialiasEnabled(enabled);
}

// ----------------------------------------------------------------------

bool PostProcessingEffectsManager::getAntialiasEnabled()
{
	return ms_antialiasEnabled;
}

// ----------------------------------------------------------------------

bool PostProcessingEffectsManager::isHdrEnabled()
{
	return ms_enableHdr;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setHdrEnabled(bool const enabled)
{
	if (ms_enableHdr != enabled)
	{
		ms_enableHdr = enabled;
		if (ms_enabled)
			ms_pendingTargetRecreate = true;
	}
}

// ----------------------------------------------------------------------

bool PostProcessingEffectsManager::isHdrActive()
{
	return ms_hdrActive;
}

// ----------------------------------------------------------------------

TextureFormat PostProcessingEffectsManager::getBufferFormat()
{
	return ms_bufferFormat;
}

// ----------------------------------------------------------------------

PostProcessingEffectsManager::TonemapOperator PostProcessingEffectsManager::getTonemapOperator()
{
	return ms_tonemapOperator;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setTonemapOperator(TonemapOperator const op)
{
	ms_tonemapOperator = op;
}

// ----------------------------------------------------------------------

float PostProcessingEffectsManager::getExposureEV()
{
	return ms_exposureEV;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setExposureEV(float const ev)
{
	ms_exposureEV = clampFloat(ev, -10.0f, 10.0f);
}

// ----------------------------------------------------------------------

bool PostProcessingEffectsManager::isAutoExposureEnabled()
{
	return ms_enableAutoExposure;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setAutoExposureEnabled(bool const enabled)
{
	ms_enableAutoExposure = enabled;
}

// ----------------------------------------------------------------------

char const * PostProcessingEffectsManager::getLutTextureName()
{
	return ms_lutTextureName;
}

// ----------------------------------------------------------------------

bool PostProcessingEffectsManager::isBloomEnabled()
{
	return ms_enableBloom;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setBloomEnabled(bool const enabled)
{
	ms_enableBloom = enabled;
}

// ----------------------------------------------------------------------

float PostProcessingEffectsManager::getBloomIntensity()
{
	return ms_bloomIntensity;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setBloomIntensity(float const intensity)
{
	ms_bloomIntensity = clampFloat(intensity, 0.0f, 4.0f);
}

// ----------------------------------------------------------------------

bool PostProcessingEffectsManager::isAnamorphicEnabled()
{
	return ms_enableAnamorphic;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setAnamorphicEnabled(bool const enabled)
{
	ms_enableAnamorphic = enabled;
}

// ----------------------------------------------------------------------

PostProcessingEffectsManager::AntiAliasMode PostProcessingEffectsManager::getAntiAliasMode()
{
	return ms_aaMode;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setAntiAliasMode(AntiAliasMode const mode)
{
	ms_aaMode = mode;
}

// ----------------------------------------------------------------------

bool PostProcessingEffectsManager::isDofEnabled()
{
	return ms_enableDof;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setDofEnabled(bool const enabled)
{
	ms_enableDof = enabled;
}

// ----------------------------------------------------------------------

float PostProcessingEffectsManager::getDofFocusDist()
{
	return ms_dofFocusDist;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setDofFocusDist(float const dist)
{
	ms_dofFocusDist = clampFloat(dist, 0.5f, 1000.0f);
}

// ----------------------------------------------------------------------

float PostProcessingEffectsManager::getDofFStop()
{
	return ms_dofFStop;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setDofFStop(float const fStop)
{
	ms_dofFStop = clampFloat(fStop, 1.0f, 22.0f);
}

// ----------------------------------------------------------------------

bool PostProcessingEffectsManager::isCasEnabled()
{
	return ms_enableCas;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setCasEnabled(bool const enabled)
{
	ms_enableCas = enabled;
}

// ----------------------------------------------------------------------

float PostProcessingEffectsManager::getCasStrength()
{
	return ms_casStrength;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setCasStrength(float const strength)
{
	ms_casStrength = clampFloat(strength, 0.0f, 1.0f);
}

// ----------------------------------------------------------------------

float PostProcessingEffectsManager::getVignetteStrength()
{
	return ms_vignetteStrength;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setVignetteStrength(float const strength)
{
	ms_vignetteStrength = clampFloat(strength, 0.0f, 1.0f);
}

// ----------------------------------------------------------------------

float PostProcessingEffectsManager::getWhiteBalanceKelvin()
{
	return ms_whiteBalanceKelvin;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setWhiteBalanceKelvin(float const kelvin)
{
	ms_whiteBalanceKelvin = clampFloat(kelvin, 1500.0f, 15000.0f);
}

// ----------------------------------------------------------------------

float PostProcessingEffectsManager::getFilmGrain()
{
	return ms_filmGrain;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setFilmGrain(float const grain)
{
	ms_filmGrain = clampFloat(grain, 0.0f, 1.0f);
}

// ----------------------------------------------------------------------

float PostProcessingEffectsManager::getChromaticAberration()
{
	return ms_chromaticAberration;
}

// ----------------------------------------------------------------------

void PostProcessingEffectsManager::setChromaticAberration(float const strength)
{
	ms_chromaticAberration = clampFloat(strength, 0.0f, 1.0f);
}

// ======================================================================
