// ======================================================================
//
// AtmosphereWaterManager.cpp
// Next-Gen GL07 Rendering Manager — Physical Sky (Twin Suns), Volumetric Fog, God Rays & Next-Gen Water
// Target: VS2013 (v120) C++11
//
// ======================================================================

#include "clientGraphics/FirstClientGraphics.h"
#include "AtmosphereWaterManager.h"

#include "clientGraphics/Camera.h"
#include "clientGraphics/Graphics.h"
#include "clientGraphics/ShaderCapability.h"
#include "clientGraphics/Texture.h"
#include "clientGraphics/TextureList.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFoundation/Tag.h"
#include "sharedMath/Transform.h"

#include <cstring>

#include <cmath>

// ======================================================================

namespace AtmosphereWaterManagerNamespace
{
	float const kDegToRad = 0.01745329252f;
	Tag const kVolFogTag     = TAG(N,V,F,G);
	Tag const kGodRaysTag    = TAG(N,G,R,Y);
	Tag const kRefractionTag = TAG(N,W,R,F);
	Tag const kCausticsTag   = TAG(N,C,S,T);

	bool ms_installed = false;
	bool ms_enabled = false;
	bool ms_cameraUnderwater = false;
	float ms_accumulatedTime = 0.0f;

	AtmosphereWaterManager::AtmosphereConfig ms_atmo;
	AtmosphereWaterManager::WaterConfig ms_water;

	Texture const * ms_depthTexture = NULL;
	Texture * ms_volFogTexture = NULL;
	Texture * ms_godRaysTexture = NULL;
	Texture * ms_refractionTexture = NULL;
	Texture * ms_causticsTexture = NULL;

	inline float ngClamp(float v, float lo, float hi)
	{
		if (v < lo) return lo;
		if (v > hi) return hi;
		return v;
	}

	void normalizeSafe(Vector & v, Vector const & fallback)
	{
		if (!v.normalize())
			v = fallback;
	}

	void setIdentity4x4(GlMatrix4x4 & m)
	{
		std::memset(&m, 0, sizeof(m));
		m.matrix[0][0] = 1.0f;
		m.matrix[1][1] = 1.0f;
		m.matrix[2][2] = 1.0f;
		m.matrix[3][3] = 1.0f;
	}

	void multiplyMatrix4x4(GlMatrix4x4 const & a, GlMatrix4x4 const & b, GlMatrix4x4 & out)
	{
		GlMatrix4x4 tmp;
		for (int r = 0; r < 4; ++r)
		{
			for (int c = 0; c < 4; ++c)
			{
				tmp.matrix[r][c] =
					a.matrix[r][0] * b.matrix[0][c] +
					a.matrix[r][1] * b.matrix[1][c] +
					a.matrix[r][2] * b.matrix[2][c] +
					a.matrix[r][3] * b.matrix[3][c];
			}
		}
		out = tmp;
	}

	void computeCameraInvViewProj(Camera const * camera, GlMatrix4x4 & outInvViewProj)
	{
		if (!camera)
		{
			setIdentity4x4(outInvViewProj);
			return;
		}

		float const eps = 1.0e-5f;
		GlMatrix4x4 const & proj = camera->getProjectionMatrix();
		GlMatrix4x4 invProj;
		std::memset(&invProj, 0, sizeof(invProj));
		float const m00 = proj.matrix[0][0];
		float const m11 = proj.matrix[1][1];
		float const m22 = proj.matrix[2][2];
		float const m23 = proj.matrix[2][3];
		float const m32 = proj.matrix[3][2];
		float const m33 = proj.matrix[3][3];

		if (std::fabs(m00) <= eps || std::fabs(m11) <= eps)
		{
			setIdentity4x4(outInvViewProj);
			return;
		}
		if (std::fabs(m33) < eps && std::fabs(m32) > eps && std::fabs(m23) > eps)
		{
			invProj.matrix[0][0] = 1.0f / m00;
			invProj.matrix[1][1] = 1.0f / m11;
			invProj.matrix[2][3] = 1.0f / m32;
			invProj.matrix[3][2] = 1.0f / m23;
			invProj.matrix[3][3] = -m22 / (m23 * m32);
		}
		else if (std::fabs(m33) > eps && std::fabs(m22) > eps)
		{
			invProj.matrix[0][0] = 1.0f / m00;
			invProj.matrix[0][3] = -proj.matrix[0][3] / m00;
			invProj.matrix[1][1] = 1.0f / m11;
			invProj.matrix[1][3] = -proj.matrix[1][3] / m11;
			invProj.matrix[2][2] = 1.0f / m22;
			invProj.matrix[2][3] = -m23 / m22;
			invProj.matrix[3][3] = 1.0f;
		}
		else
		{
			setIdentity4x4(outInvViewProj);
			return;
		}

		Transform const & o2w = camera->getTransform_o2w();
		Transform::matrix_t const & ivm = o2w.getMatrix();
		GlMatrix4x4 invView;
		for (int r = 0; r < 3; ++r)
			for (int c = 0; c < 4; ++c)
				invView.matrix[r][c] = ivm[r][c];
		invView.matrix[3][0] = 0.0f; invView.matrix[3][1] = 0.0f; invView.matrix[3][2] = 0.0f; invView.matrix[3][3] = 1.0f;

		// Column-vector composition: invViewProj = V^-1 * P^-1.
		// Uploading row r into c[base+r] makes default column_major HLSL mul(clipPos, gInvViewProj) exact.
		multiplyMatrix4x4(invView, invProj, outInvViewProj);
	}
}

using namespace AtmosphereWaterManagerNamespace;

// ======================================================================

AtmosphereWaterManager::SunParams::SunParams()
:	directionToSun(0.35f, 0.72f, 0.58f),
	color(1.0f, 0.94f, 0.84f),
	intensity(22.0f),
	angularRadiusDeg(0.55f),
	enabled(true)
{
	normalizeSafe(directionToSun, Vector(0.0f, 1.0f, 0.0f));
}

// ----------------------------------------------------------------------

AtmosphereWaterManager::AtmosphereConfig::AtmosphereConfig()
:	preset(PP_tatooine),
	skyEnabled(true),
	primarySun(),
	secondarySun(),
	rayleighCoeff(5.8e-3f, 13.5e-3f, 33.1e-3f),
	rayleighHeightScale(8.0f),
	mieCoeff(2.1e-3f),
	mieHeightScale(1.2f),
	mieAnisotropyG(0.76f),
	ozoneAbsorption(0.65e-3f, 1.88e-3f, 0.085e-3f),
	exposure(1.0f),
	starVisibility(0.0f),
	heightFogEnabled(true),
	fogColor(0.82f, 0.74f, 0.62f),
	fogDensity(0.0018f),
	fogHeightFalloff(0.045f),
	fogBaseHeight(0.0f),
	fogStartDistance(18.0f),
	volumetricFogEnabled(true),
	volumetricDensity(0.0045f),
	volumetricMaxDistance(220.0f),
	volumetricSteps(16),
	godRaysEnabled(true),
	godRayIntensity(0.45f),
	godRayDensity(0.92f),
	godRayWeight(0.35f),
	godRayDecay(0.96f),
	godRaySamples(32)
{
	// Configure Tatooine twin suns by default (Tatoo I warm gold + Tatoo II slightly redder/smaller)
	primarySun.directionToSun = Vector(0.42f, 0.56f, 0.71f);
	normalizeSafe(primarySun.directionToSun, Vector::unitY);
	primarySun.color = Vector(1.0f, 0.90f, 0.72f);
	primarySun.intensity = 22.0f;
	primarySun.angularRadiusDeg = 0.72f;
	primarySun.enabled = true;

	secondarySun.directionToSun = Vector(0.56f, 0.48f, 0.67f);
	normalizeSafe(secondarySun.directionToSun, Vector::unitY);
	secondarySun.color = Vector(1.0f, 0.68f, 0.42f);
	secondarySun.intensity = 15.0f;
	secondarySun.angularRadiusDeg = 0.52f;
	secondarySun.enabled = true;
}

// ----------------------------------------------------------------------

AtmosphereWaterManager::GerstnerWave::GerstnerWave()
:	dirX(1.0f),
	dirZ(0.0f),
	steepness(0.18f),
	wavelength(12.0f),
	speed(1.4f)
{
}

// ----------------------------------------------------------------------

AtmosphereWaterManager::GerstnerWave::GerstnerWave(float dx, float dz, float q, float wl, float spd)
:	dirX(dx),
	dirZ(dz),
	steepness(q),
	wavelength(wl),
	speed(spd)
{
	float const len = std::sqrt(dirX * dirX + dirZ * dirZ);
	if (len > 1.0e-5f)
	{
		dirX /= len;
		dirZ /= len;
	}
	else
	{
		dirX = 1.0f;
		dirZ = 0.0f;
	}
}

// ----------------------------------------------------------------------

AtmosphereWaterManager::WaterConfig::WaterConfig()
:	waterEnabled(true),
	waterHeightY(0.0f),
	shallowColor(0.12f, 0.56f, 0.60f),
	deepColor(0.02f, 0.14f, 0.24f),
	absorptionRGB(0.45f, 0.14f, 0.06f),
	refractionStrength(0.045f),
	reflectionStrength(0.85f),
	foamDepthThreshold(1.65f),
	foamIntensity(0.78f),
	flowMapSpeed(0.18f),
	flowMapStrength(0.24f),
	causticsIntensity(0.65f),
	causticsScale(0.32f),
	causticsSpeed(0.42f),
	underwaterFogDensity(0.042f),
	underwaterTint(0.06f, 0.34f, 0.42f),
	rainIntensity(0.0f),
	wetness(0.0f),
	rippleScale(2.6f),
	rippleSpeed(2.2f)
{
	waves[0] = GerstnerWave( 0.86f,  0.50f, 0.22f, 18.0f, 1.8f);
	waves[1] = GerstnerWave( 0.35f,  0.94f, 0.18f, 11.5f, 1.4f);
	waves[2] = GerstnerWave(-0.62f,  0.78f, 0.14f,  6.4f, 1.1f);
	waves[3] = GerstnerWave( 0.96f, -0.28f, 0.10f,  3.7f, 0.9f);
}

// ======================================================================

void AtmosphereWaterManager::install()
{
	if (ms_installed)
		return;

	ms_installed = true;
	ms_atmo = AtmosphereConfig();
	ms_water = WaterConfig();
	ms_accumulatedTime = 0.0f;
	ms_cameraUnderwater = false;

	ExitChain::add(AtmosphereWaterManager::remove, "AtmosphereWaterManager::remove");

	if (isSupported())
	{
		Graphics::addDeviceLostCallback(AtmosphereWaterManager::deviceLost);
		Graphics::addDeviceRestoredCallback(AtmosphereWaterManager::deviceRestored);
		ms_enabled = true;
		allocateResources();
	}
	else
	{
		ms_enabled = false;
	}
}

// ----------------------------------------------------------------------

void AtmosphereWaterManager::remove()
{
	if (!ms_installed)
		return;

	releaseResources();
	if (isSupported())
	{
		Graphics::removeDeviceLostCallback(AtmosphereWaterManager::deviceLost);
		Graphics::removeDeviceRestoredCallback(AtmosphereWaterManager::deviceRestored);
	}

	ms_depthTexture = NULL;
	ms_enabled = false;
	ms_installed = false;
}

// ----------------------------------------------------------------------

bool AtmosphereWaterManager::isInstalled()
{
	return ms_installed;
}

// ----------------------------------------------------------------------

bool AtmosphereWaterManager::isSupported()
{
	return Graphics::getShaderCapability() >= ShaderCapability(3, 0, true);
}

// ----------------------------------------------------------------------

bool AtmosphereWaterManager::isEnabled()
{
	return ms_installed && ms_enabled;
}

// ----------------------------------------------------------------------

void AtmosphereWaterManager::setEnabled(bool enabled)
{
	ms_enabled = enabled && isSupported();
}

// ----------------------------------------------------------------------

void AtmosphereWaterManager::applyPlanetPreset(PlanetPreset preset)
{
	ms_atmo.preset = preset;
	ms_atmo.secondarySun.enabled = false;

	switch (preset)
	{
	case PP_tatooine:
		ms_atmo.rayleighCoeff = Vector(6.2e-3f, 12.2e-3f, 26.5e-3f);
		ms_atmo.mieCoeff = 3.8e-3f;
		ms_atmo.mieAnisotropyG = 0.80f;
		ms_atmo.fogColor = Vector(0.86f, 0.74f, 0.56f);
		ms_atmo.fogDensity = 0.0020f;
		ms_atmo.fogHeightFalloff = 0.04f;
		ms_atmo.primarySun.color = Vector(1.0f, 0.90f, 0.72f);
		ms_atmo.primarySun.intensity = 22.0f;
		ms_atmo.primarySun.enabled = true;
		ms_atmo.secondarySun.color = Vector(1.0f, 0.66f, 0.40f);
		ms_atmo.secondarySun.intensity = 15.0f;
		ms_atmo.secondarySun.enabled = true;
		ms_atmo.godRayIntensity = 0.52f;
		ms_water.shallowColor = Vector(0.20f, 0.48f, 0.45f);
		ms_water.deepColor = Vector(0.05f, 0.16f, 0.22f);
		break;

	case PP_naboo:
		ms_atmo.rayleighCoeff = Vector(5.8e-3f, 13.5e-3f, 33.1e-3f);
		ms_atmo.mieCoeff = 2.0e-3f;
		ms_atmo.mieAnisotropyG = 0.76f;
		ms_atmo.fogColor = Vector(0.68f, 0.80f, 0.90f);
		ms_atmo.fogDensity = 0.0014f;
		ms_atmo.fogHeightFalloff = 0.06f;
		ms_atmo.primarySun.color = Vector(1.0f, 0.96f, 0.88f);
		ms_atmo.primarySun.intensity = 20.0f;
		ms_atmo.godRayIntensity = 0.48f;
		ms_water.shallowColor = Vector(0.10f, 0.62f, 0.66f);
		ms_water.deepColor = Vector(0.02f, 0.15f, 0.28f);
		break;

	case PP_corellia:
		ms_atmo.rayleighCoeff = Vector(5.6e-3f, 13.2e-3f, 32.0e-3f);
		ms_atmo.mieCoeff = 1.9e-3f;
		ms_atmo.fogColor = Vector(0.72f, 0.79f, 0.86f);
		ms_atmo.fogDensity = 0.0013f;
		ms_atmo.godRayIntensity = 0.42f;
		break;

	case PP_endor:
		ms_atmo.rayleighCoeff = Vector(5.2e-3f, 13.8e-3f, 29.0e-3f);
		ms_atmo.mieCoeff = 3.2e-3f;
		ms_atmo.fogColor = Vector(0.45f, 0.60f, 0.48f);
		ms_atmo.fogDensity = 0.0028f;
		ms_atmo.fogHeightFalloff = 0.07f;
		ms_atmo.godRayIntensity = 0.68f;
		break;

	case PP_dathomir:
		ms_atmo.rayleighCoeff = Vector(16.0e-3f, 6.2e-3f, 9.5e-3f);
		ms_atmo.mieCoeff = 4.6e-3f;
		ms_atmo.fogColor = Vector(0.55f, 0.24f, 0.24f);
		ms_atmo.fogDensity = 0.0036f;
		ms_atmo.primarySun.color = Vector(1.0f, 0.52f, 0.42f);
		ms_atmo.godRayIntensity = 0.40f;
		break;

	case PP_hoth:
		ms_atmo.rayleighCoeff = Vector(5.0e-3f, 12.8e-3f, 35.0e-3f);
		ms_atmo.mieCoeff = 2.6e-3f;
		ms_atmo.fogColor = Vector(0.84f, 0.91f, 0.98f);
		ms_atmo.fogDensity = 0.0024f;
		ms_atmo.primarySun.color = Vector(0.96f, 0.98f, 1.0f);
		ms_atmo.godRayIntensity = 0.38f;
		break;

	case PP_mustafar:
		ms_atmo.rayleighCoeff = Vector(18.0e-3f, 6.5e-3f, 3.8e-3f);
		ms_atmo.mieCoeff = 6.2e-3f;
		ms_atmo.fogColor = Vector(0.48f, 0.20f, 0.10f);
		ms_atmo.fogDensity = 0.0042f;
		ms_atmo.primarySun.color = Vector(1.0f, 0.48f, 0.22f);
		ms_atmo.godRayIntensity = 0.50f;
		break;

	case PP_custom:
	default:
		break;
	}
}

// ----------------------------------------------------------------------

AtmosphereWaterManager::PlanetPreset AtmosphereWaterManager::getPlanetPreset()
{
	return ms_atmo.preset;
}

// ----------------------------------------------------------------------

void AtmosphereWaterManager::setAtmosphereConfig(AtmosphereConfig const & config)
{
	ms_atmo = config;
	normalizeSafe(ms_atmo.primarySun.directionToSun, Vector::unitY);
	normalizeSafe(ms_atmo.secondarySun.directionToSun, Vector::unitY);
	ms_atmo.mieAnisotropyG = ngClamp(ms_atmo.mieAnisotropyG, -0.95f, 0.95f);
	ms_atmo.starVisibility = ngClamp(ms_atmo.starVisibility, 0.0f, 1.0f);
	ms_atmo.godRayDecay = ngClamp(ms_atmo.godRayDecay, 0.5f, 0.995f);
}

// ----------------------------------------------------------------------

AtmosphereWaterManager::AtmosphereConfig const & AtmosphereWaterManager::getAtmosphereConfig()
{
	return ms_atmo;
}

// ----------------------------------------------------------------------

void AtmosphereWaterManager::setWaterConfig(WaterConfig const & config)
{
	ms_water = config;
	ms_water.rainIntensity = ngClamp(ms_water.rainIntensity, 0.0f, 1.0f);
	ms_water.wetness = ngClamp(ms_water.wetness, 0.0f, 1.0f);
	ms_water.refractionStrength = ngClamp(ms_water.refractionStrength, 0.0f, 0.25f);
	ms_water.reflectionStrength = ngClamp(ms_water.reflectionStrength, 0.0f, 1.5f);
}

// ----------------------------------------------------------------------

AtmosphereWaterManager::WaterConfig const & AtmosphereWaterManager::getWaterConfig()
{
	return ms_water;
}

// ----------------------------------------------------------------------

void AtmosphereWaterManager::setRainAndWetness(float rainIntensity, float wetness)
{
	ms_water.rainIntensity = ngClamp(rainIntensity, 0.0f, 1.0f);
	ms_water.wetness = ngClamp(wetness, 0.0f, 1.0f);
}

// ----------------------------------------------------------------------

void AtmosphereWaterManager::updateFrame(Camera const * camera, float elapsedSeconds, bool isCameraUnderwater)
{
	if (elapsedSeconds > 0.0f && elapsedSeconds < 1.0f)
		ms_accumulatedTime += elapsedSeconds;

	ms_cameraUnderwater = isCameraUnderwater || (camera && camera->isUnderWater());
}

// ----------------------------------------------------------------------

void AtmosphereWaterManager::preSceneRender()
{
	preSceneRender(NULL, 0.016f, false);
}

// ----------------------------------------------------------------------

void AtmosphereWaterManager::preSceneRender(Camera const * camera, float elapsedSeconds, bool isCameraUnderwater)
{
	if (!isEnabled())
		return;

	updateFrame(camera, elapsedSeconds, isCameraUnderwater);

	if (ms_volFogTexture)
		Graphics::setGlobalTexture(kVolFogTag, *ms_volFogTexture);
	if (ms_godRaysTexture)
		Graphics::setGlobalTexture(kGodRaysTag, *ms_godRaysTexture);
	if (ms_refractionTexture)
		Graphics::setGlobalTexture(kRefractionTag, *ms_refractionTexture);
	if (ms_causticsTexture)
		Graphics::setGlobalTexture(kCausticsTag, *ms_causticsTexture);
}

// ----------------------------------------------------------------------

void AtmosphereWaterManager::postSceneRender()
{
}

// ----------------------------------------------------------------------

void AtmosphereWaterManager::setDepthBufferTexture(Texture const * depthTexture)
{
	ms_depthTexture = depthTexture;
}

// ----------------------------------------------------------------------

Texture const * AtmosphereWaterManager::getDepthBufferTexture()
{
	return ms_depthTexture;
}

// ----------------------------------------------------------------------

Texture * AtmosphereWaterManager::getVolumetricFogTexture()
{
	return ms_volFogTexture;
}

// ----------------------------------------------------------------------

Texture * AtmosphereWaterManager::getGodRaysTexture()
{
	return ms_godRaysTexture;
}

// ----------------------------------------------------------------------

Texture * AtmosphereWaterManager::getRefractionTexture()
{
	return ms_refractionTexture;
}

// ----------------------------------------------------------------------

Texture * AtmosphereWaterManager::getCausticsTexture()
{
	return ms_causticsTexture;
}

// ----------------------------------------------------------------------

float AtmosphereWaterManager::getAccumulatedTime()
{
	return ms_accumulatedTime;
}

// ----------------------------------------------------------------------

bool AtmosphereWaterManager::isCameraUnderwater()
{
	return ms_cameraUnderwater;
}

// ----------------------------------------------------------------------

bool AtmosphereWaterManager::projectSunToScreenUv(Camera const * camera, Vector const & dirToSun, float & outU, float & outV, float & outVis)
{
	outU = 0.5f;
	outV = 0.5f;
	outVis = 0.0f;

	if (!camera)
		return false;

	Vector const farPoint = camera->getPosition_w() + dirToSun * (camera->getFarPlane() * 0.9f);
	float sx = 0.0f, sy = 0.0f, sz = 0.0f;
	float px = 0.0f, py = 0.0f;
	bool projectedOk = false;

	bool const visible = camera->projectInWorldSpace(farPoint, sx, sy, &sz, px, py, projectedOk);
	if (!projectedOk || sz <= 0.0f)
		return false;

	float const vw = static_cast<float>(camera->getViewportWidth() > 0 ? camera->getViewportWidth() : 1280);
	float const vh = static_cast<float>(camera->getViewportHeight() > 0 ? camera->getViewportHeight() : 720);
	outU = (px - static_cast<float>(camera->getViewportX0())) / vw;
	outV = (py - static_cast<float>(camera->getViewportY0())) / vh;

	float const edgeX = (outU < 0.0f) ? -outU : ((outU > 1.0f) ? (outU - 1.0f) : 0.0f);
	float const edgeY = (outV < 0.0f) ? -outV : ((outV > 1.0f) ? (outV - 1.0f) : 0.0f);
	float const offscreenDist = std::sqrt(edgeX * edgeX + edgeY * edgeY);
	outVis = ngClamp(1.0f - offscreenDist * 1.8f, 0.0f, 1.0f) * ngClamp(dirToSun.y * 4.0f + 0.25f, 0.0f, 1.0f);
	return visible || (outVis > 0.0f);
}

// ----------------------------------------------------------------------

int AtmosphereWaterManager::fillSkyPixelConstants(VectorRgba * outConstants, int maxCount)
{
	if (!outConstants || maxCount < 7)
		return 0;

	outConstants[0].set(ms_atmo.primarySun.directionToSun.x, ms_atmo.primarySun.directionToSun.y, ms_atmo.primarySun.directionToSun.z, ms_atmo.primarySun.enabled ? ms_atmo.primarySun.intensity : 0.0f);
	outConstants[1].set(ms_atmo.primarySun.color.x, ms_atmo.primarySun.color.y, ms_atmo.primarySun.color.z, std::cos(ms_atmo.primarySun.angularRadiusDeg * kDegToRad));
	outConstants[2].set(ms_atmo.secondarySun.directionToSun.x, ms_atmo.secondarySun.directionToSun.y, ms_atmo.secondarySun.directionToSun.z, ms_atmo.secondarySun.enabled ? ms_atmo.secondarySun.intensity : 0.0f);
	outConstants[3].set(ms_atmo.secondarySun.color.x, ms_atmo.secondarySun.color.y, ms_atmo.secondarySun.color.z, std::cos(ms_atmo.secondarySun.angularRadiusDeg * kDegToRad));
	outConstants[4].set(ms_atmo.rayleighCoeff.x, ms_atmo.rayleighCoeff.y, ms_atmo.rayleighCoeff.z, ms_atmo.rayleighHeightScale);
	outConstants[5].set(ms_atmo.mieCoeff, ms_atmo.mieHeightScale, ms_atmo.mieAnisotropyG, ms_atmo.exposure);
	outConstants[6].set(ms_atmo.ozoneAbsorption.x, ms_atmo.ozoneAbsorption.y, ms_atmo.ozoneAbsorption.z, ms_atmo.starVisibility);
	return 7;
}

// ----------------------------------------------------------------------

int AtmosphereWaterManager::fillFogPixelConstants(Camera const * camera, VectorRgba * outConstants, int maxCount)
{
	if (!outConstants || maxCount < 9)
		return 0;

	Vector const camPos = camera ? camera->getPosition_w() : Vector::zero;
	outConstants[0].set(ms_atmo.fogColor.x, ms_atmo.fogColor.y, ms_atmo.fogColor.z, ms_atmo.fogDensity);                    // c8
	outConstants[1].set(ms_atmo.fogHeightFalloff, ms_atmo.fogBaseHeight, ms_atmo.fogStartDistance, ms_atmo.heightFogEnabled ? 1.0f : 0.0f); // c9
	outConstants[2].set(ms_atmo.volumetricDensity, ms_atmo.volumetricMaxDistance, static_cast<float>(ms_atmo.volumetricSteps), ms_atmo.volumetricFogEnabled ? 1.0f : 0.0f); // c10
	outConstants[3].set(ms_atmo.primarySun.directionToSun.x, ms_atmo.primarySun.directionToSun.y, ms_atmo.primarySun.directionToSun.z, ms_atmo.mieAnisotropyG); // c11
	outConstants[4].set(camPos.x, camPos.y, camPos.z, ms_accumulatedTime);                                                 // c12

	GlMatrix4x4 invViewProj;
	computeCameraInvViewProj(camera, invViewProj);
	for (int r = 0; r < 4; ++r)
		outConstants[5 + r].set(invViewProj.matrix[r][0], invViewProj.matrix[r][1], invViewProj.matrix[r][2], invViewProj.matrix[r][3]); // c13..c16
	return 9;
}

// ----------------------------------------------------------------------

int AtmosphereWaterManager::fillGodRayPixelConstants(Camera const * camera, VectorRgba * outConstants, int maxCount)
{
	if (!outConstants || maxCount < 4)
		return 0;

	float u1 = 0.5f, v1 = 0.25f, vis1 = 0.0f;
	float u2 = 0.5f, v2 = 0.25f, vis2 = 0.0f;
	if (ms_atmo.primarySun.enabled)
		projectSunToScreenUv(camera, ms_atmo.primarySun.directionToSun, u1, v1, vis1);
	if (ms_atmo.secondarySun.enabled)
		projectSunToScreenUv(camera, ms_atmo.secondarySun.directionToSun, u2, v2, vis2);

	outConstants[0].set(u1, v1, vis1, ms_atmo.primarySun.enabled ? 1.0f : 0.0f);
	outConstants[1].set(u2, v2, vis2, ms_atmo.secondarySun.enabled ? 1.0f : 0.0f);
	outConstants[2].set(ms_atmo.godRayIntensity, ms_atmo.godRayDensity, ms_atmo.godRayWeight, ms_atmo.godRayDecay);
	outConstants[3].set(static_cast<float>(ms_atmo.godRaySamples), ms_atmo.godRaysEnabled ? 1.0f : 0.0f, ms_atmo.primarySun.color.x, ms_atmo.primarySun.color.y);
	return 4;
}

// ----------------------------------------------------------------------

int AtmosphereWaterManager::fillWaterVertexConstants(VectorRgba * outConstants, int maxCount)
{
	if (!outConstants || maxCount < (1 + kMaxGerstnerWaves))
		return 0;

	outConstants[0].set(ms_accumulatedTime, ms_water.waterHeightY, ms_water.rainIntensity, static_cast<float>(kMaxGerstnerWaves));
	for (int i = 0; i < kMaxGerstnerWaves; ++i)
	{
		GerstnerWave const & w = ms_water.waves[i];
		outConstants[1 + i].set(w.dirX, w.dirZ, w.steepness, w.wavelength);
	}
	return 1 + kMaxGerstnerWaves;
}

// ----------------------------------------------------------------------

int AtmosphereWaterManager::fillWaterPixelConstants(Camera const * camera, VectorRgba * outConstants, int maxCount)
{
	if (!outConstants || maxCount < 7)
		return 0;

	Vector const camPos = camera ? camera->getPosition_w() : Vector::zero;
	float const nearP = camera ? camera->getNearPlane() : 0.25f;
	float const farP = camera ? camera->getFarPlane() : 1000.0f;

	outConstants[0].set(ms_water.shallowColor.x, ms_water.shallowColor.y, ms_water.shallowColor.z, ms_water.refractionStrength);
	outConstants[1].set(ms_water.deepColor.x, ms_water.deepColor.y, ms_water.deepColor.z, ms_water.reflectionStrength);
	outConstants[2].set(ms_water.absorptionRGB.x, ms_water.absorptionRGB.y, ms_water.absorptionRGB.z, ms_water.foamDepthThreshold);
	outConstants[3].set(ms_water.foamIntensity, ms_water.flowMapSpeed, ms_water.flowMapStrength, ms_accumulatedTime);
	outConstants[4].set(ms_atmo.primarySun.directionToSun.x, ms_atmo.primarySun.directionToSun.y, ms_atmo.primarySun.directionToSun.z, ms_water.causticsIntensity);
	outConstants[5].set(camPos.x, camPos.y, camPos.z, ms_water.waterHeightY);
	outConstants[6].set(ms_water.rainIntensity, ms_water.wetness, nearP, farP);
	return 7;
}

// ----------------------------------------------------------------------

int AtmosphereWaterManager::fillCausticsPixelConstants(VectorRgba * outConstants, int maxCount)
{
	if (!outConstants || maxCount < 2)
		return 0;

	outConstants[0].set(ms_water.causticsScale, ms_water.causticsSpeed, ms_water.causticsIntensity, ms_accumulatedTime);
	outConstants[1].set(ms_atmo.primarySun.color.x, ms_atmo.primarySun.color.y, ms_atmo.primarySun.color.z, ms_water.waterHeightY);
	return 2;
}

// ----------------------------------------------------------------------

int AtmosphereWaterManager::fillUnderwaterPixelConstants(Camera const * camera, VectorRgba * outConstants, int maxCount)
{
	if (!outConstants || maxCount < 3)
		return 0;

	float const nearP = camera ? camera->getNearPlane() : 0.25f;
	float const farP = camera ? camera->getFarPlane() : 1000.0f;

	outConstants[0].set(ms_water.underwaterTint.x, ms_water.underwaterTint.y, ms_water.underwaterTint.z, ms_water.underwaterFogDensity);
	outConstants[1].set(ms_water.absorptionRGB.x, ms_water.absorptionRGB.y, ms_water.absorptionRGB.z, ms_accumulatedTime);
	outConstants[2].set(nearP, farP, ms_cameraUnderwater ? 1.0f : 0.0f, ms_water.causticsIntensity);
	return 3;
}

// ----------------------------------------------------------------------

void AtmosphereWaterManager::deviceLost()
{
	releaseResources();
}

// ----------------------------------------------------------------------

void AtmosphereWaterManager::deviceRestored()
{
	if (ms_enabled)
		allocateResources();
}

// ----------------------------------------------------------------------

void AtmosphereWaterManager::allocateResources()
{
	int w = Graphics::getFrameBufferMaxWidth();
	int h = Graphics::getFrameBufferMaxHeight();
	if (w < 64) w = 1280;
	if (h < 64) h = 720;

	int const hw = (w + 1) / 2;
	int const hh = (h + 1) / 2;

	TextureFormat hdrFormats[] = { TF_ABGR_16F, TF_ARGB_8888 };
	TextureFormat ldrFormats[] = { TF_ARGB_8888 };

	if (!ms_volFogTexture)
		ms_volFogTexture = TextureList::fetch(TCF_renderTarget, hw, hh, 1, hdrFormats, 2);
	if (!ms_godRaysTexture)
		ms_godRaysTexture = TextureList::fetch(TCF_renderTarget, hw, hh, 1, hdrFormats, 2);
	if (!ms_refractionTexture)
		ms_refractionTexture = TextureList::fetch(TCF_renderTarget, w, h, 1, hdrFormats, 2);
	if (!ms_causticsTexture)
		ms_causticsTexture = TextureList::fetch(TCF_renderTarget, 512, 512, 1, ldrFormats, 1);
}

// ----------------------------------------------------------------------

void AtmosphereWaterManager::releaseResources()
{
	if (ms_volFogTexture)
	{
		ms_volFogTexture->release();
		ms_volFogTexture = NULL;
	}
	if (ms_godRaysTexture)
	{
		ms_godRaysTexture->release();
		ms_godRaysTexture = NULL;
	}
	if (ms_refractionTexture)
	{
		ms_refractionTexture->release();
		ms_refractionTexture = NULL;
	}
	if (ms_causticsTexture)
	{
		ms_causticsTexture->release();
		ms_causticsTexture = NULL;
	}
}

// ======================================================================
