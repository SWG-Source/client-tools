// ======================================================================
//
// CascadedShadowMapManager.cpp
// Next-Gen GL07 Rendering Manager — 4-Cascade Shadow Atlas, Contact Shadows & Cloud Shadows
// Target: VS2013 (v120) C++11
//
// ======================================================================

#include "clientGraphics/FirstClientGraphics.h"
#include "CascadedShadowMapManager.h"

#include "clientGraphics/Camera.h"
#include "clientGraphics/Graphics.h"
#include "clientGraphics/ShaderCapability.h"
#include "clientGraphics/Texture.h"
#include "clientGraphics/TextureList.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFoundation/Tag.h"
#include "sharedMath/Transform.h"

#include <cfloat>
#include <cmath>
#include <cstring>

// ======================================================================

namespace CascadedShadowMapManagerNamespace
{
	float const kEpsilon = 1.0e-5f;
	Tag const kCsmAtlasTag = TAG(N,C,S,M);

	bool ms_installed = false;
	bool ms_enabled = false;
	bool ms_deviceReady = false;
	int  ms_activeCascade = -1;
	float ms_accumulatedTime = 0.0f;

	CascadedShadowMapManager::Config ms_config;
	CascadedShadowMapManager::CascadeData ms_cascades[CascadedShadowMapManager::kMaxCascades];
	Vector ms_lastLightDirToSun(0.35f, 0.80f, 0.48f);
	Vector ms_lastCameraPos(0.0f, 0.0f, 0.0f);
	GlMatrix4x4 ms_lastCameraViewProj;
	GlMatrix4x4 ms_lastCameraInvViewProj;

	Texture * ms_atlasTexture = NULL;
	Texture const * ms_depthTexture = NULL;

	inline float ngClampFloat(float v, float lo, float hi)
	{
		if (v < lo) return lo;
		if (v > hi) return hi;
		return v;
	}

	inline float ngMinFloat(float a, float b)
	{
		return (a < b) ? a : b;
	}

	inline float ngMaxFloat(float a, float b)
	{
		return (a > b) ? a : b;
	}

	void setIdentity4x4(GlMatrix4x4 & m)
	{
		std::memset(&m, 0, sizeof(m));
		m.matrix[0][0] = 1.0f;
		m.matrix[1][1] = 1.0f;
		m.matrix[2][2] = 1.0f;
		m.matrix[3][3] = 1.0f;
	}

	void resetCascadeData()
	{
		for (int i = 0; i < CascadedShadowMapManager::kMaxCascades; ++i)
		{
			CascadedShadowMapManager::CascadeData & c = ms_cascades[i];
			setIdentity4x4(c.lightView);
			setIdentity4x4(c.lightProj);
			setIdentity4x4(c.lightViewProj);
			setIdentity4x4(c.worldToAtlasUv);
			c.splitNear = 0.1f;
			c.splitFar = 50.0f * static_cast<float>(i + 1);
			c.texelWorldSize = 0.05f;
			c.biasScale = 1.0f;
			c.normalBias = ms_config.normalBias;
			c.atlasOffsetU = static_cast<float>(i & 1) * 0.5f;
			c.atlasOffsetV = static_cast<float>((i >> 1) & 1) * 0.5f;
			c.atlasScaleU = 0.5f;
			c.atlasScaleV = 0.5f;
		}
	}

	bool invertProjectionMatrix(GlMatrix4x4 const & proj, GlMatrix4x4 & outInv)
	{
		std::memset(&outInv, 0, sizeof(outInv));
		float const m00 = proj.matrix[0][0];
		float const m11 = proj.matrix[1][1];
		float const m22 = proj.matrix[2][2];
		float const m23 = proj.matrix[2][3];
		float const m32 = proj.matrix[3][2];
		float const m33 = proj.matrix[3][3];

		if (std::fabs(m00) <= kEpsilon || std::fabs(m11) <= kEpsilon)
		{
			setIdentity4x4(outInv);
			return false;
		}

		if (std::fabs(m33) < kEpsilon && std::fabs(m32) > kEpsilon && std::fabs(m23) > kEpsilon)
		{
			// SWG PM_Perspective (column-vector: row2=[0,0,Q,-n*Q], row3=[0,0,1,0])
			outInv.matrix[0][0] = 1.0f / m00;
			outInv.matrix[1][1] = 1.0f / m11;
			outInv.matrix[2][3] = 1.0f / m32;
			outInv.matrix[3][2] = 1.0f / m23;
			outInv.matrix[3][3] = -m22 / (m23 * m32);
			return true;
		}

		if (std::fabs(m33) > kEpsilon && std::fabs(m22) > kEpsilon)
		{
			// SWG PM_Parallel (diagonal scale + offset, m33=1)
			outInv.matrix[0][0] = 1.0f / m00;
			outInv.matrix[0][3] = -proj.matrix[0][3] / m00;
			outInv.matrix[1][1] = 1.0f / m11;
			outInv.matrix[1][3] = -proj.matrix[1][3] / m11;
			outInv.matrix[2][2] = 1.0f / m22;
			outInv.matrix[2][3] = -m23 / m22;
			outInv.matrix[3][3] = 1.0f;
			return true;
		}

		setIdentity4x4(outInv);
		return false;
	}

	void updateCameraMatrices(Camera const * camera)
	{
		if (!camera)
		{
			ms_lastCameraPos = Vector::zero;
			setIdentity4x4(ms_lastCameraViewProj);
			setIdentity4x4(ms_lastCameraInvViewProj);
			return;
		}

		ms_lastCameraPos = camera->getPosition_w();

		Transform const & o2w = camera->getTransform_o2w();
		Transform w2c(Transform::IF_none);
		w2c.invert(o2w);

		GlMatrix4x4 viewMat;
		GlMatrix4x4 invViewMat;
		Transform::matrix_t const & vm = w2c.getMatrix();
		Transform::matrix_t const & ivm = o2w.getMatrix();
		for (int r = 0; r < 3; ++r)
		{
			for (int c = 0; c < 4; ++c)
			{
				viewMat.matrix[r][c] = vm[r][c];
				invViewMat.matrix[r][c] = ivm[r][c];
			}
		}
		viewMat.matrix[3][0] = 0.0f; viewMat.matrix[3][1] = 0.0f; viewMat.matrix[3][2] = 0.0f; viewMat.matrix[3][3] = 1.0f;
		invViewMat.matrix[3][0] = 0.0f; invViewMat.matrix[3][1] = 0.0f; invViewMat.matrix[3][2] = 0.0f; invViewMat.matrix[3][3] = 1.0f;

		GlMatrix4x4 const & projMat = camera->getProjectionMatrix();
		GlMatrix4x4 invProjMat;
		invertProjectionMatrix(projMat, invProjMat);

		// Column-vector composition: viewProj = P * V, invViewProj = V^-1 * P^-1.
		// Uploading row r into c[base+r] makes default column_major HLSL mul(v, M) exact.
		CascadedShadowMapManager::multiplyMatrix4x4(projMat, viewMat, ms_lastCameraViewProj);
		CascadedShadowMapManager::multiplyMatrix4x4(invViewMat, invProjMat, ms_lastCameraInvViewProj);
	}

	void computeTileViewport(int cascadeIndex, int atlasSize, int & outX, int & outY, int & outW, int & outH)
	{
		int const tile = atlasSize / 2;
		outX = (cascadeIndex & 1) * tile;
		outY = ((cascadeIndex >> 1) & 1) * tile;
		outW = tile;
		outH = tile;
	}
}

using namespace CascadedShadowMapManagerNamespace;

// ======================================================================

CascadedShadowMapManager::Config::Config()
:	quality(Q_high),
	atlasSize(kDefaultAtlasSize),
	cascadeCount(kMaxCascades),
	maxShadowDistance(250.0f),
	splitLambda(0.72f),
	cascadeBlendFrac(0.08f),
	depthBias(0.0005f),
	slopeBias(0.0018f),
	normalBias(0.045f),
	pcssEnabled(true),
	lightSizeWorld(0.35f),
	contactShadowsEnabled(true),
	contactShadowLength(1.25f),
	contactShadowSteps(12),
	cloudShadowsEnabled(true),
	cloudShadowStrength(0.28f),
	cloudShadowScale(0.0022f),
	cloudShadowSpeedX(0.014f),
	cloudShadowSpeedZ(0.008f),
	shadowStrength(1.0f)
{
}

// ======================================================================

void CascadedShadowMapManager::install()
{
	if (ms_installed)
		return;

	ms_installed = true;
	ms_config = Config();
	ms_accumulatedTime = 0.0f;
	ms_activeCascade = -1;
	ms_lastLightDirToSun = Vector(0.35f, 0.80f, 0.48f);
	ms_lastLightDirToSun.normalize();
	ms_lastCameraPos = Vector::zero;
	setIdentity4x4(ms_lastCameraViewProj);
	setIdentity4x4(ms_lastCameraInvViewProj);
	resetCascadeData();

	ExitChain::add(CascadedShadowMapManager::remove, "CascadedShadowMapManager::remove");

	if (isSupported())
	{
		Graphics::addDeviceLostCallback(CascadedShadowMapManager::deviceLost);
		Graphics::addDeviceRestoredCallback(CascadedShadowMapManager::deviceRestored);
		ms_enabled = (ms_config.quality != Q_off);
		allocateResources();
	}
	else
	{
		ms_enabled = false;
	}
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::remove()
{
	if (!ms_installed)
		return;

	releaseResources();
	if (isSupported())
	{
		Graphics::removeDeviceLostCallback(CascadedShadowMapManager::deviceLost);
		Graphics::removeDeviceRestoredCallback(CascadedShadowMapManager::deviceRestored);
	}

	ms_depthTexture = NULL;
	ms_activeCascade = -1;
	ms_enabled = false;
	ms_installed = false;
}

// ----------------------------------------------------------------------

bool CascadedShadowMapManager::isInstalled()
{
	return ms_installed;
}

// ----------------------------------------------------------------------

bool CascadedShadowMapManager::isSupported()
{
	return Graphics::getShaderCapability() >= ShaderCapability(3, 0, true);
}

// ----------------------------------------------------------------------

bool CascadedShadowMapManager::isEnabled()
{
	return ms_installed && ms_enabled && (ms_config.quality != Q_off);
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::setEnabled(bool enabled)
{
	ms_enabled = enabled && isSupported();
	if (ms_enabled && !ms_atlasTexture && ms_deviceReady)
		allocateResources();
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::setQuality(Quality quality)
{
	ms_config.quality = quality;

	switch (quality)
	{
	case Q_off:
		ms_config.pcssEnabled = false;
		ms_config.contactShadowsEnabled = false;
		ms_config.cloudShadowsEnabled = false;
		ms_enabled = false;
		return;
	case Q_low:
		ms_config.atlasSize = 2048;
		ms_config.cascadeCount = 3;
		ms_config.maxShadowDistance = 140.0f;
		ms_config.pcssEnabled = false;
		ms_config.contactShadowsEnabled = false;
		ms_config.cloudShadowsEnabled = false;
		break;
	case Q_medium:
		ms_config.atlasSize = 2048;
		ms_config.cascadeCount = 4;
		ms_config.maxShadowDistance = 180.0f;
		ms_config.pcssEnabled = false;
		ms_config.contactShadowsEnabled = true;
		ms_config.contactShadowSteps = 8;
		ms_config.cloudShadowsEnabled = true;
		break;
	case Q_high:
		ms_config.atlasSize = 4096;
		ms_config.cascadeCount = 4;
		ms_config.maxShadowDistance = 250.0f;
		ms_config.pcssEnabled = true;
		ms_config.contactShadowsEnabled = true;
		ms_config.contactShadowSteps = 12;
		ms_config.cloudShadowsEnabled = true;
		break;
	case Q_ultra:
		ms_config.atlasSize = 4096;
		ms_config.cascadeCount = 4;
		ms_config.maxShadowDistance = 360.0f;
		ms_config.pcssEnabled = true;
		ms_config.contactShadowsEnabled = true;
		ms_config.contactShadowSteps = 16;
		ms_config.cloudShadowsEnabled = true;
		break;
	default:
		break;
	}

	ms_enabled = isSupported();
	if (ms_installed)
	{
		releaseResources();
		allocateResources();
	}
}

// ----------------------------------------------------------------------

CascadedShadowMapManager::Quality CascadedShadowMapManager::getQuality()
{
	return ms_config.quality;
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::setConfig(Config const & config)
{
	bool const resizeAtlas = (config.atlasSize != ms_config.atlasSize);
	ms_config = config;

	if (ms_config.atlasSize < 1024)
		ms_config.atlasSize = 1024;
	if (ms_config.atlasSize > 4096)
		ms_config.atlasSize = 4096;
	if (ms_config.cascadeCount < 1)
		ms_config.cascadeCount = 1;
	if (ms_config.cascadeCount > kMaxCascades)
		ms_config.cascadeCount = kMaxCascades;

	ms_config.splitLambda = ngClampFloat(ms_config.splitLambda, 0.0f, 1.0f);
	ms_config.cascadeBlendFrac = ngClampFloat(ms_config.cascadeBlendFrac, 0.0f, 0.35f);
	ms_config.shadowStrength = ngClampFloat(ms_config.shadowStrength, 0.0f, 1.0f);

	if (resizeAtlas && ms_installed)
	{
		releaseResources();
		allocateResources();
	}
}

// ----------------------------------------------------------------------

CascadedShadowMapManager::Config const & CascadedShadowMapManager::getConfig()
{
	return ms_config;
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::preSceneRender()
{
	preSceneRender(NULL, ms_lastLightDirToSun, 0.016f);
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::preSceneRender(Camera const * camera, Vector const & lightDirectionWorld, float elapsedSeconds)
{
	if (!isEnabled())
		return;

	if (elapsedSeconds > 0.0f && elapsedSeconds < 1.0f)
		ms_accumulatedTime += elapsedSeconds;

	Vector dirToSun = lightDirectionWorld;
	if (dirToSun.magnitudeSquared() > kEpsilon)
		dirToSun.normalize();
	else
		dirToSun = ms_lastLightDirToSun;
	ms_lastLightDirToSun = dirToSun;

	if (!ms_atlasTexture)
		allocateResources();

	if (camera)
	{
		updateCameraMatrices(camera);
		computeCascades(*camera, dirToSun, ms_config, ms_cascades);
	}

	if (ms_atlasTexture)
		Graphics::setGlobalTexture(kCsmAtlasTag, *ms_atlasTexture);

	uploadCompositePixelConstants();
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::postSceneRender()
{
	ms_activeCascade = -1;
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::setDepthBufferTexture(Texture const * depthTexture)
{
	ms_depthTexture = depthTexture;
}

// ----------------------------------------------------------------------

Texture const * CascadedShadowMapManager::getDepthBufferTexture()
{
	return ms_depthTexture;
}

// ----------------------------------------------------------------------

Texture * CascadedShadowMapManager::getAtlasTexture()
{
	return ms_atlasTexture;
}

// ----------------------------------------------------------------------

bool CascadedShadowMapManager::beginCascadePass(int cascadeIndex)
{
	if (!isEnabled() || !ms_atlasTexture)
		return false;
	if (cascadeIndex < 0 || cascadeIndex >= ms_config.cascadeCount)
		return false;

	ms_activeCascade = cascadeIndex;

	int vx = 0, vy = 0, vw = 0, vh = 0;
	computeTileViewport(cascadeIndex, ms_config.atlasSize, vx, vy, vw, vh);

	Graphics::setRenderTarget(ms_atlasTexture, CF_none, 0);
	Graphics::setViewport(vx, vy, vw, vh, 0.0f, 1.0f);
	Graphics::setScissorRect(true, vx, vy, vw, vh);
	Graphics::clearViewport(true, 0xffffffffu, true, 1.0f, false, 0u);
	Graphics::setProjectionMatrix(ms_cascades[cascadeIndex].lightProj);
	return true;
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::endCascadePass()
{
	if (ms_activeCascade >= 0)
	{
		Graphics::setScissorRect(false, 0, 0, 0, 0);
		ms_activeCascade = -1;
	}
}

// ----------------------------------------------------------------------

int CascadedShadowMapManager::getActiveCascadeIndex()
{
	return ms_activeCascade;
}

// ----------------------------------------------------------------------

CascadedShadowMapManager::CascadeData const & CascadedShadowMapManager::getCascade(int cascadeIndex)
{
	int clamped = cascadeIndex;
	if (clamped < 0) clamped = 0;
	if (clamped >= kMaxCascades) clamped = kMaxCascades - 1;
	return ms_cascades[clamped];
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::getSplitDistances(float outSplits[kMaxCascades])
{
	for (int i = 0; i < kMaxCascades; ++i)
		outSplits[i] = ms_cascades[i].splitFar;
}

// ----------------------------------------------------------------------

float CascadedShadowMapManager::getAccumulatedTime()
{
	return ms_accumulatedTime;
}

// ----------------------------------------------------------------------

int CascadedShadowMapManager::fillCompositePixelConstants(VectorRgba * outConstants, int maxCount)
{
	if (!outConstants || maxCount < 32)
		return 0;

	// c8..c23: 4 cascades x 4 columns of row-vector worldToAtlasUv (transposed so
	// default column_major HLSL mul(float4(worldPos, 1.0), gWorldToAtlas[i]) is exact)
	int idx = 0;
	for (int c = 0; c < kMaxCascades; ++c)
	{
		GlMatrix4x4 const & m = ms_cascades[c].worldToAtlasUv;
		for (int col = 0; col < 4; ++col)
		{
			outConstants[idx++].set(m.matrix[0][col], m.matrix[1][col], m.matrix[2][col], m.matrix[3][col]);
		}
	}

	// c24: splitFar distances
	outConstants[idx++].set(
		ms_cascades[0].splitFar,
		ms_cascades[1].splitFar,
		ms_cascades[2].splitFar,
		ms_cascades[3].splitFar);

	float const invAtlas = 1.0f / static_cast<float>(ms_config.atlasSize);

	// c25: texelSizeXY, blendFrac, shadowStrength
	outConstants[idx++].set(invAtlas, invAtlas, ms_config.cascadeBlendFrac, ms_config.shadowStrength);

	// c26: depthBias, slopeBias, normalBias, lightSizeWorld
	outConstants[idx++].set(ms_config.depthBias, ms_config.slopeBias, ms_config.normalBias, ms_config.lightSizeWorld);

	// c27: lightDirToSun.xyz, pcssEnabled
	outConstants[idx++].set(
		ms_lastLightDirToSun.x,
		ms_lastLightDirToSun.y,
		ms_lastLightDirToSun.z,
		ms_config.pcssEnabled ? 1.0f : 0.0f);

	// c28: contactLen, contactSteps, contactEnabled, tileScale (0.5 for 2x2)
	outConstants[idx++].set(
		ms_config.contactShadowLength,
		static_cast<float>(ms_config.contactShadowSteps),
		ms_config.contactShadowsEnabled ? 1.0f : 0.0f,
		0.5f);

	// c29: cloudScale, cloudSpeedX, cloudSpeedZ, cloudEnabled
	outConstants[idx++].set(
		ms_config.cloudShadowScale,
		ms_config.cloudShadowSpeedX,
		ms_config.cloudShadowSpeedZ,
		ms_config.cloudShadowsEnabled ? 1.0f : 0.0f);

	// c30: cloudStrength, timeSeconds, cascadeCount, quality
	outConstants[idx++].set(
		ms_config.cloudShadowStrength,
		ms_accumulatedTime,
		static_cast<float>(ms_config.cascadeCount),
		static_cast<float>(ms_config.quality));

	// c31..c34: gInvViewProj (column-vector rows -> default HLSL mul(clipPos, gInvViewProj))
	for (int r = 0; r < 4; ++r)
	{
		outConstants[idx++].set(
			ms_lastCameraInvViewProj.matrix[r][0],
			ms_lastCameraInvViewProj.matrix[r][1],
			ms_lastCameraInvViewProj.matrix[r][2],
			ms_lastCameraInvViewProj.matrix[r][3]);
	}

	// c35..c38: gViewProj (column-vector rows -> default HLSL mul(float4(rayPos, 1.0), gViewProj))
	for (int r = 0; r < 4; ++r)
	{
		outConstants[idx++].set(
			ms_lastCameraViewProj.matrix[r][0],
			ms_lastCameraViewProj.matrix[r][1],
			ms_lastCameraViewProj.matrix[r][2],
			ms_lastCameraViewProj.matrix[r][3]);
	}

	// c39: gCameraPos (xyz = world camera position, w = farFadeFrac)
	outConstants[idx++].set(ms_lastCameraPos.x, ms_lastCameraPos.y, ms_lastCameraPos.z, 0.12f);

	return idx;
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::uploadCompositePixelConstants()
{
	VectorRgba constants[32];
	int const count = fillCompositePixelConstants(constants, 32);
	if (count > 0)
		Graphics::setPixelShaderUserConstants(constants, count);
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::computePracticalSplits(float nearPlane, float farPlane, int cascadeCount, float lambda, float outSplits[kMaxCascades + 1])
{
	float const n = ngMaxFloat(nearPlane, 0.05f);
	float const f = ngMaxFloat(farPlane, n + 1.0f);
	float const ratio = f / n;
	int const count = (cascadeCount < 1) ? 1 : ((cascadeCount > kMaxCascades) ? kMaxCascades : cascadeCount);

	outSplits[0] = n;
	for (int i = 1; i <= count; ++i)
	{
		float const p = static_cast<float>(i) / static_cast<float>(count);
		float const logSplit = n * std::pow(ratio, p);
		float const linSplit = n + (f - n) * p;
		outSplits[i] = lambda * logSplit + (1.0f - lambda) * linSplit;
	}
	for (int i = count + 1; i <= kMaxCascades; ++i)
		outSplits[i] = f;
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::computeOrthoMatrixD3D9(float left, float right, float bottom, float top, float zNear, float zFar, GlMatrix4x4 & outProj)
{
	std::memset(&outProj, 0, sizeof(outProj));
	float const invW = 1.0f / ngMaxFloat(right - left, kEpsilon);
	float const invH = 1.0f / ngMaxFloat(top - bottom, kEpsilon);
	float const invD = 1.0f / ngMaxFloat(zFar - zNear, kEpsilon);

	// Left-handed D3D9 orthographic projection [0, 1] Z range
	outProj.matrix[0][0] = 2.0f * invW;
	outProj.matrix[1][1] = 2.0f * invH;
	outProj.matrix[2][2] = invD;
	outProj.matrix[3][0] = -(right + left) * invW;
	outProj.matrix[3][1] = -(top + bottom) * invH;
	outProj.matrix[3][2] = -zNear * invD;
	outProj.matrix[3][3] = 1.0f;
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::computeLookAtMatrixLH(Vector const & eye, Vector const & target, Vector const & upHint, GlMatrix4x4 & outView)
{
	Vector zAxis = target - eye;
	if (!zAxis.normalize())
		zAxis = Vector(0.0f, -1.0f, 0.0f);

	Vector up = upHint;
	if (std::fabs(zAxis.dot(up)) > 0.99f)
		up = Vector(0.0f, 0.0f, 1.0f);

	Vector xAxis = up.cross(zAxis);
	xAxis.normalize();
	Vector yAxis = zAxis.cross(xAxis);
	yAxis.normalize();

	std::memset(&outView, 0, sizeof(outView));
	outView.matrix[0][0] = xAxis.x; outView.matrix[0][1] = yAxis.x; outView.matrix[0][2] = zAxis.x;
	outView.matrix[1][0] = xAxis.y; outView.matrix[1][1] = yAxis.y; outView.matrix[1][2] = zAxis.y;
	outView.matrix[2][0] = xAxis.z; outView.matrix[2][1] = yAxis.z; outView.matrix[2][2] = zAxis.z;
	outView.matrix[3][0] = -xAxis.dot(eye);
	outView.matrix[3][1] = -yAxis.dot(eye);
	outView.matrix[3][2] = -zAxis.dot(eye);
	outView.matrix[3][3] = 1.0f;
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::multiplyMatrix4x4(GlMatrix4x4 const & a, GlMatrix4x4 const & b, GlMatrix4x4 & out)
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

// ----------------------------------------------------------------------

Vector CascadedShadowMapManager::transformPoint4x4(GlMatrix4x4 const & m, Vector const & p)
{
	// Row-vector * row-major matrix convention (matching D3D9)
	float const x = p.x * m.matrix[0][0] + p.y * m.matrix[1][0] + p.z * m.matrix[2][0] + m.matrix[3][0];
	float const y = p.x * m.matrix[0][1] + p.y * m.matrix[1][1] + p.z * m.matrix[2][1] + m.matrix[3][1];
	float const z = p.x * m.matrix[0][2] + p.y * m.matrix[1][2] + p.z * m.matrix[2][2] + m.matrix[3][2];
	float const w = p.x * m.matrix[0][3] + p.y * m.matrix[1][3] + p.z * m.matrix[2][3] + m.matrix[3][3];
	if (std::fabs(w) > kEpsilon)
		return Vector(x / w, y / w, z / w);
	return Vector(x, y, z);
}

// ----------------------------------------------------------------------

bool CascadedShadowMapManager::computeCascades(Camera const & camera, Vector const & lightDirToSun, Config const & config, CascadeData (&out)[kMaxCascades])
{
	float const camNear = ngMaxFloat(camera.getNearPlane(), 0.1f);
	float const camFar = ngMinFloat(camera.getFarPlane(), config.maxShadowDistance);
	float const fullDist = camera.getFarPlane() - camera.getNearPlane();
	float const directionLength2 = lightDirToSun.magnitudeSquared();
	int const tileRes = config.atlasSize / 2;
	if (tileRes <= 2 || config.cascadeCount < 1 || config.cascadeCount > kMaxCascades ||
		!(fullDist > kEpsilon && fullDist <= FLT_MAX && camFar > camNear) ||
		!(config.splitLambda >= 0.f && config.splitLambda <= 1.f) ||
		!(directionLength2 > kEpsilon && directionLength2 <= FLT_MAX))
		return false;

	float splits[kMaxCascades + 1];
	computePracticalSplits(camNear, camFar, config.cascadeCount, config.splitLambda, splits);
	float const tileResF = static_cast<float>(tileRes);

	// Fit in camera space so the radius stays constant when the camera moves
	// around a planet. Form the light axes independently of the world position.
	GlMatrix4x4 lightAxes;
	computeLookAtMatrixLH(Vector::zero, -lightDirToSun, Vector::unitY, lightAxes);
	Vector const nearCorners[4] =
	{
		camera.getFrustumVertex(Camera::FV_NearUpperLeft),
		camera.getFrustumVertex(Camera::FV_NearUpperRight),
		camera.getFrustumVertex(Camera::FV_NearLowerRight),
		camera.getFrustumVertex(Camera::FV_NearLowerLeft)
	};
	Vector const farCorners[4] =
	{
		camera.getFrustumVertex(Camera::FV_FarUpperLeft),
		camera.getFrustumVertex(Camera::FV_FarUpperRight),
		camera.getFrustumVertex(Camera::FV_FarLowerRight),
		camera.getFrustumVertex(Camera::FV_FarLowerLeft)
	};

	for (int c = 0; c < config.cascadeCount; ++c)
	{
		float const tNear = ngClampFloat((splits[c] - camera.getNearPlane()) / fullDist, 0.0f, 1.0f);
		float const tFar  = ngClampFloat((splits[c + 1] - camera.getNearPlane()) / fullDist, 0.0f, 1.0f);

		Vector corners[8];
		Vector center = Vector::zero;
		for (int i = 0; i < 4; ++i)
		{
			corners[i]     = nearCorners[i] + (farCorners[i] - nearCorners[i]) * tNear;
			corners[i + 4] = nearCorners[i] + (farCorners[i] - nearCorners[i]) * tFar;
			center += corners[i] + corners[i + 4];
		}
		center *= (1.0f / 8.0f);

		// A sphere keeps the slice width independent of camera rotation.
		float radius = 0.0f;
		for (int i = 0; i < 8; ++i)
		{
			float const d = (corners[i] - center).magnitude();
			if (d > radius)
				radius = d;
		}
		if (!(radius > kEpsilon && radius <= FLT_MAX))
			return false;
		// Leave one texel around the fitted sphere for the snapped translation.
		radius = std::ceil(radius * 16.0f) / 16.0f * tileResF / (tileResF - 2.0f);
		float const texelWorldSize = (radius * 2.0f) / tileResF;

		Vector const centerWorld = camera.getTransform_o2w().rotateTranslate_l2p(center);
		Vector const centerLS = transformPoint4x4(lightAxes, centerWorld);
		if (!(centerLS.magnitudeSquared() <= FLT_MAX))
			return false;
		float const pullback = radius + 120.0f;
		GlMatrix4x4 lightView = lightAxes;
		lightView.matrix[3][0] = -std::floor(centerLS.x / texelWorldSize + 0.5f) * texelWorldSize;
		lightView.matrix[3][1] = -std::floor(centerLS.y / texelWorldSize + 0.5f) * texelWorldSize;
		lightView.matrix[3][2] = pullback - centerLS.z;
		float const zNear  = 0.5f;
		float const zFar   = pullback + radius + 60.0f;

		GlMatrix4x4 lightProj;
		// Recentring the projection on the unsnapped center would cancel the snap.
		computeOrthoMatrixD3D9(-radius, radius, -radius, radius, zNear, zFar, lightProj);

		GlMatrix4x4 viewProj;
		multiplyMatrix4x4(lightView, lightProj, viewProj);

		// Map clip [-1,1]x[-1,1]x[0,1] -> atlas tile UV with D3D9 half-texel offset
		float const offsetU = static_cast<float>(c & 1) * 0.5f;
		float const offsetV = static_cast<float>((c >> 1) & 1) * 0.5f;
		float const halfTexel = 0.5f / static_cast<float>(config.atlasSize);

		GlMatrix4x4 clipToAtlas;
		std::memset(&clipToAtlas, 0, sizeof(clipToAtlas));
		clipToAtlas.matrix[0][0] = 0.25f;
		clipToAtlas.matrix[1][1] = -0.25f;
		clipToAtlas.matrix[2][2] = 1.0f;
		clipToAtlas.matrix[3][0] = offsetU + 0.25f + halfTexel;
		clipToAtlas.matrix[3][1] = offsetV + 0.25f + halfTexel;
		clipToAtlas.matrix[3][3] = 1.0f;

		CascadeData & dst = out[c];
		dst.lightView = lightView;
		dst.lightProj = lightProj;
		dst.lightViewProj = viewProj;
		multiplyMatrix4x4(viewProj, clipToAtlas, dst.worldToAtlasUv);
		dst.splitNear = splits[c];
		dst.splitFar = splits[c + 1];
		dst.texelWorldSize = texelWorldSize;
		dst.biasScale = 1.0f + static_cast<float>(c) * 0.45f;
		dst.normalBias = config.normalBias * (1.0f + static_cast<float>(c) * 0.6f);
		dst.atlasOffsetU = offsetU;
		dst.atlasOffsetV = offsetV;
		dst.atlasScaleU = 0.5f;
		dst.atlasScaleV = 0.5f;
	}

	return true;
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::deviceLost()
{
	ms_deviceReady = false;
	releaseResources();
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::deviceRestored()
{
	ms_deviceReady = true;
	if (ms_enabled)
		allocateResources();
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::allocateResources()
{
	if (ms_atlasTexture)
		return;

	TextureFormat formats[] = { TF_ABGR_32F, TF_ARGB_8888 };
	ms_atlasTexture = TextureList::fetch(
		TCF_renderTarget,
		ms_config.atlasSize,
		ms_config.atlasSize,
		1,
		formats,
		sizeof(formats) / sizeof(formats[0]));
	ms_deviceReady = (ms_atlasTexture != NULL);
}

// ----------------------------------------------------------------------

void CascadedShadowMapManager::releaseResources()
{
	if (ms_atlasTexture)
	{
		ms_atlasTexture->release();
		ms_atlasTexture = NULL;
	}
}

// ======================================================================
