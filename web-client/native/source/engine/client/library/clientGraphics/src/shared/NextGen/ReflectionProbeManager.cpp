// ======================================================================
//
// ReflectionProbeManager.cpp
// Next-Gen GL07 Rendering Manager — Per-.pob Cell Cubemap Capture, Box-Projected Parallax IBL, Hi-Z SSR & Planar Water
// Target: VS2013 (v120) C++11
//
// ======================================================================

#include "clientGraphics/FirstClientGraphics.h"
#include "ReflectionProbeManager.h"
#include "planar_water_reflect.h"

#include "clientGraphics/Camera.h"
#include "clientGraphics/Graphics.h"
#include "clientGraphics/ShaderCapability.h"
#include "clientGraphics/Texture.h"
#include "clientGraphics/TextureList.h"
#include "sharedCollision/BaseExtent.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedFoundation/Tag.h"
#include "sharedMath/Transform.h"
#include "sharedObject/CellProperty.h"
#include "sharedObject/Object.h"

#include <cmath>
#include <cstring>

// ======================================================================

namespace ReflectionProbeManagerNamespace
{
	Tag const kSsrOutputTag   = TAG(N,S,S,R);
	Tag const kPlanarWaterTag = TAG(N,P,W,R);
	Tag const kHiZDepthTag    = TAG(N,H,I,Z);
	Tag const kActiveProbeTag = TAG(N,I,B,L);

	bool ms_installed = false;
	bool ms_enabled = false;
	int  ms_frameCounter = 0;
	int  ms_capturingProbeIdx = -1;
	int  ms_activeCellProbeIdx = -1;
	bool ms_captureInProgress = false;

	ReflectionProbeManager::Config ms_config;
	std::vector<ReflectionProbeManager::ProbeEntry> ms_probes;

	Texture const * ms_depthTexture = NULL;
	Texture * ms_hiZTexture = NULL;
	Texture * ms_ssrTexture = NULL;
	Texture * ms_planarWaterTexture = NULL;

	inline float ngMinF(float a, float b) { return (a < b) ? a : b; }
	inline float ngMaxF(float a, float b) { return (a > b) ? a : b; }
	inline float ngClampF(float v, float lo, float hi) { return ngMaxF(lo, ngMinF(hi, v)); }

	float safeInv(float d)
	{
		if (std::fabs(d) < 1.0e-6f)
			return (d >= 0.0f) ? 1.0e6f : -1.0e6f;
		return 1.0f / d;
	}
}

using namespace ReflectionProbeManagerNamespace;

// ======================================================================

ReflectionProbeManager::ProbeEntry::ProbeEntry()
:	cell(NULL),
	cellNameCrc(0),
	cubemap(NULL),
	worldBounds(),
	probeCenterWorld(Vector::zero),
	state(PS_idle),
	nextFaceIndex(0),
	lastUsedFrame(0),
	hasValidBounds(false)
{
}

// ======================================================================

ReflectionProbeManager::Config::Config()
:	cubeResolution(kDefaultCubeSize),
	maxProbes(kMaxActiveProbes),
	ssrEnabled(true),
	ssrHiZEnabled(true),
	ssrMaxSteps(48),
	ssrMaxDistance(60.0f),
	ssrThickness(0.45f),
	ssrRoughnessCutoff(0.65f),
	ssrEdgeFade(0.12f),
	planarWaterEnabled(true),
	planarWaterHeightY(0.0f),
	planarWaterResolution(512),
	planarClipBias(0.05f)
{
}

// ======================================================================

void ReflectionProbeManager::install()
{
	if (ms_installed)
		return;

	ms_installed = true;
	ms_config = Config();
	ms_frameCounter = 0;
	ms_capturingProbeIdx = -1;
	ms_activeCellProbeIdx = -1;
	ms_captureInProgress = false;
	ms_probes.clear();
	ms_probes.reserve(kMaxActiveProbes);

	ExitChain::add(ReflectionProbeManager::remove, "ReflectionProbeManager::remove");

	if (isSupported())
	{
		Graphics::addDeviceLostCallback(ReflectionProbeManager::deviceLost);
		Graphics::addDeviceRestoredCallback(ReflectionProbeManager::deviceRestored);
		ms_enabled = true;
		allocateGlobalResources();
	}
	else
	{
		ms_enabled = false;
	}
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::remove()
{
	if (!ms_installed)
		return;

	releaseProbeCubemaps();
	releaseGlobalResources();
	ms_probes.clear();

	if (isSupported())
	{
		Graphics::removeDeviceLostCallback(ReflectionProbeManager::deviceLost);
		Graphics::removeDeviceRestoredCallback(ReflectionProbeManager::deviceRestored);
	}

	ms_depthTexture = NULL;
	ms_capturingProbeIdx = -1;
	ms_activeCellProbeIdx = -1;
	ms_captureInProgress = false;
	ms_enabled = false;
	ms_installed = false;
}

// ----------------------------------------------------------------------

bool ReflectionProbeManager::isInstalled()
{
	return ms_installed;
}

// ----------------------------------------------------------------------

bool ReflectionProbeManager::isSupported()
{
	return Graphics::getShaderCapability() >= ShaderCapability(3, 0, true);
}

// ----------------------------------------------------------------------

bool ReflectionProbeManager::isEnabled()
{
	return ms_installed && ms_enabled;
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::setEnabled(bool enabled)
{
	ms_enabled = enabled && isSupported();
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::setConfig(Config const & config)
{
	ms_config = config;
	if (ms_config.cubeResolution < 64) ms_config.cubeResolution = 64;
	if (ms_config.cubeResolution > 512) ms_config.cubeResolution = 512;
	if (ms_config.maxProbes < 1) ms_config.maxProbes = 1;
	if (ms_config.maxProbes > kMaxActiveProbes) ms_config.maxProbes = kMaxActiveProbes;
	ms_config.ssrRoughnessCutoff = ngClampF(ms_config.ssrRoughnessCutoff, 0.0f, 1.0f);
	ms_config.ssrEdgeFade = ngClampF(ms_config.ssrEdgeFade, 0.01f, 0.5f);
}

// ----------------------------------------------------------------------

ReflectionProbeManager::Config const & ReflectionProbeManager::getConfig()
{
	return ms_config;
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::preSceneRender()
{
	preSceneRender(NULL, NULL);
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::preSceneRender(Camera const * camera, CellProperty const * activeCell)
{
	(void)camera;
	if (!isEnabled())
		return;

	++ms_frameCounter;

	if (activeCell && !activeCell->isWorldCell())
	{
		ms_activeCellProbeIdx = requestProbeForCell(activeCell);
		if (ms_activeCellProbeIdx >= 0 && ms_activeCellProbeIdx < static_cast<int>(ms_probes.size()))
		{
			ProbeEntry & entry = ms_probes[ms_activeCellProbeIdx];
			entry.lastUsedFrame = ms_frameCounter;
			if (entry.cubemap)
				Graphics::setGlobalTexture(kActiveProbeTag, *entry.cubemap);
		}
	}
	else
	{
		ms_activeCellProbeIdx = -1;
	}

	if (ms_hiZTexture)
		Graphics::setGlobalTexture(kHiZDepthTag, *ms_hiZTexture);
	if (ms_ssrTexture)
		Graphics::setGlobalTexture(kSsrOutputTag, *ms_ssrTexture);
	if (ms_planarWaterTexture)
		Graphics::setGlobalTexture(kPlanarWaterTag, *ms_planarWaterTexture);
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::postSceneRender()
{
	ms_captureInProgress = false;
}

// ----------------------------------------------------------------------

int ReflectionProbeManager::requestProbeForCell(CellProperty const * cell)
{
	if (!cell || cell->isWorldCell())
		return -1;

	// Check existing slot
	for (size_t i = 0; i < ms_probes.size(); ++i)
	{
		if (ms_probes[i].cell == cell)
		{
			ms_probes[i].lastUsedFrame = ms_frameCounter;
			return static_cast<int>(i);
		}
	}

	int const slot = allocateOrEvictProbeSlot(cell);
	if (slot < 0)
		return -1;

	ProbeEntry & entry = ms_probes[slot];
	entry.cell = cell;
	entry.cellNameCrc = cell->getCellNameCrc();
	entry.hasValidBounds = computeCellWorldBounds(cell, entry.worldBounds, entry.probeCenterWorld);
	entry.state = PS_queued;
	entry.nextFaceIndex = 0;
	entry.lastUsedFrame = ms_frameCounter;

	if (!entry.cubemap)
	{
		TextureFormat formats[] = { TF_ABGR_16F, TF_ARGB_8888 };
		entry.cubemap = TextureList::fetch(
			TCF_cubeMap | TCF_renderTarget,
			ms_config.cubeResolution,
			ms_config.cubeResolution,
			1,
			formats,
			sizeof(formats) / sizeof(formats[0]));
	}

	return slot;
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::invalidateCellProbe(CellProperty const * cell)
{
	if (!cell)
		return;

	for (size_t i = 0; i < ms_probes.size(); ++i)
	{
		if (ms_probes[i].cell == cell)
		{
			ms_probes[i].hasValidBounds = computeCellWorldBounds(cell, ms_probes[i].worldBounds, ms_probes[i].probeCenterWorld);
			ms_probes[i].state = PS_queued;
			ms_probes[i].nextFaceIndex = 0;
			return;
		}
	}
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::invalidateAllProbes()
{
	for (size_t i = 0; i < ms_probes.size(); ++i)
	{
		if (ms_probes[i].cell)
		{
			ms_probes[i].state = PS_queued;
			ms_probes[i].nextFaceIndex = 0;
		}
	}
}

// ----------------------------------------------------------------------

bool ReflectionProbeManager::beginNextProbeFaceCapture(
	int & outProbeIndex,
	CubeFace & outFace,
	Vector & outEyeWorld,
	Transform & outCameraToWorld)
{
	if (!isEnabled() || ms_captureInProgress)
		return false;

	// Prefer continuing an in-progress probe before starting a queued one
	int chosen = -1;
	for (size_t i = 0; i < ms_probes.size(); ++i)
	{
		if (ms_probes[i].state == PS_capturing && ms_probes[i].cubemap)
		{
			chosen = static_cast<int>(i);
			break;
		}
	}
	if (chosen < 0)
	{
		int bestUsed = -1;
		for (size_t i = 0; i < ms_probes.size(); ++i)
		{
			if (ms_probes[i].state == PS_queued && ms_probes[i].cubemap)
			{
				if (chosen < 0 || ms_probes[i].lastUsedFrame > bestUsed)
				{
					chosen = static_cast<int>(i);
					bestUsed = ms_probes[i].lastUsedFrame;
				}
			}
		}
	}

	if (chosen < 0)
		return false;

	ProbeEntry & entry = ms_probes[chosen];
	if (entry.nextFaceIndex < 0 || entry.nextFaceIndex >= kFacesPerCube)
	{
		entry.state = PS_ready;
		entry.nextFaceIndex = 0;
		return false;
	}

	// Strictly 1 face per frame amortized
	entry.state = PS_capturing;
	outProbeIndex = chosen;
	outFace = static_cast<CubeFace>(entry.nextFaceIndex);
	outEyeWorld = entry.probeCenterWorld;
	buildCubeFaceCameraTransform(outEyeWorld, outFace, outCameraToWorld);

	Graphics::setRenderTarget(entry.cubemap, outFace, 0);
	Graphics::setViewport(0, 0, ms_config.cubeResolution, ms_config.cubeResolution, 0.0f, 1.0f);

	ms_capturingProbeIdx = chosen;
	ms_captureInProgress = true;
	return true;
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::endProbeFaceCapture()
{
	if (!ms_captureInProgress)
		return;

	if (ms_capturingProbeIdx >= 0 && ms_capturingProbeIdx < static_cast<int>(ms_probes.size()))
	{
		ProbeEntry & entry = ms_probes[ms_capturingProbeIdx];
		++entry.nextFaceIndex;
		if (entry.nextFaceIndex >= kFacesPerCube)
		{
			entry.nextFaceIndex = 0;
			entry.state = PS_ready;
		}
	}

	ms_capturingProbeIdx = -1;
	ms_captureInProgress = false;
}

// ----------------------------------------------------------------------

ReflectionProbeManager::ProbeEntry const * ReflectionProbeManager::getProbe(int index)
{
	if (index < 0 || index >= static_cast<int>(ms_probes.size()))
		return NULL;
	return &ms_probes[index];
}

// ----------------------------------------------------------------------

int ReflectionProbeManager::getActiveProbeCount()
{
	return static_cast<int>(ms_probes.size());
}

// ----------------------------------------------------------------------

int ReflectionProbeManager::getActiveProbeIndexForCell(CellProperty const * cell)
{
	if (!cell)
		return -1;
	for (size_t i = 0; i < ms_probes.size(); ++i)
	{
		if (ms_probes[i].cell == cell)
			return static_cast<int>(i);
	}
	return -1;
}

// ----------------------------------------------------------------------

int ReflectionProbeManager::getPendingFaceCaptureCount()
{
	int pending = 0;
	for (size_t i = 0; i < ms_probes.size(); ++i)
	{
		if (ms_probes[i].state == PS_queued || ms_probes[i].state == PS_capturing)
			pending += (kFacesPerCube - ms_probes[i].nextFaceIndex);
	}
	return pending;
}

// ----------------------------------------------------------------------

bool ReflectionProbeManager::computeCellWorldBounds(CellProperty const * cell, AxialBox & outWorldBox, Vector & outCenterWorld)
{
	if (!cell || cell->isWorldCell())
		return false;

	// Collision geometry is in the cell owner's space. A cell can be loaded
	// without the optional appearance child (the const accessor asserts then).
	Transform const & cellToWorld = cell->getOwner().getTransform_o2w();
	BaseExtent const * const extent = cell->getCollisionExtent();
	AxialBox const localBox = extent ? extent->getBoundingBox() : AxialBox();
	if (localBox.isEmpty() || !(localBox.getWidth() > 0.0f && localBox.getHeight() > 0.0f && localBox.getDepth() > 0.0f))
	{
		// Preserve the capture fallback, but never project reflections onto it.
		Vector const origin = cellToWorld.getPosition_p();
		outWorldBox = AxialBox(origin - Vector(6.0f, 3.0f, 6.0f), origin + Vector(6.0f, 3.0f, 6.0f));
		outCenterWorld = origin + Vector(0.0f, 1.8f, 0.0f);
		return false;
	}

	// A rotated room needs all eight corners for its world-space AABB.
	outWorldBox.clear();
	for (int i = 0; i < 8; ++i)
	{
		Vector const localCorner = localBox.getCorner(i);
		Vector const worldCorner = cellToWorld.rotateTranslate_l2p(localCorner);
		outWorldBox.add(worldCorner);
	}

	outCenterWorld = outWorldBox.getCenter();
	Vector const & lo = outWorldBox.getMin();
	Vector const & hi = outWorldBox.getMax();
	return lo.x < outCenterWorld.x && outCenterWorld.x < hi.x &&
		lo.y < outCenterWorld.y && outCenterWorld.y < hi.y &&
		lo.z < outCenterWorld.z && outCenterWorld.z < hi.z;
}

// ----------------------------------------------------------------------

Vector ReflectionProbeManager::computeBoxProjectedReflectDir(
	Vector const & worldPos,
	Vector const & worldReflectDir,
	Vector const & probeCenterWorld,
	AxialBox const & boxWorld)
{
	Vector r = worldReflectDir;
	if (!r.normalize())
		return Vector::unitY;

	Vector const bMin = boxWorld.getMin();
	Vector const bMax = boxWorld.getMax();

	float const invX = safeInv(r.x);
	float const invY = safeInv(r.y);
	float const invZ = safeInv(r.z);

	float const tx1 = (bMax.x - worldPos.x) * invX;
	float const tx2 = (bMin.x - worldPos.x) * invX;
	float const ty1 = (bMax.y - worldPos.y) * invY;
	float const ty2 = (bMin.y - worldPos.y) * invY;
	float const tz1 = (bMax.z - worldPos.z) * invZ;
	float const tz2 = (bMin.z - worldPos.z) * invZ;

	float const tMaxX = ngMaxF(tx1, tx2);
	float const tMaxY = ngMaxF(ty1, ty2);
	float const tMaxZ = ngMaxF(tz1, tz2);

	float const tHit = ngMinF(tMaxX, ngMinF(tMaxY, tMaxZ));
	if (tHit <= 0.0f)
		return r;

	Vector const hitWorld = worldPos + r * tHit;
	Vector corrected = hitWorld - probeCenterWorld;
	if (!corrected.normalize())
		return r;
	return corrected;
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::setDepthBufferTexture(Texture const * depthTexture)
{
	ms_depthTexture = depthTexture;
}

// ----------------------------------------------------------------------

Texture * ReflectionProbeManager::getHiZDepthTexture()
{
	return ms_hiZTexture;
}

// ----------------------------------------------------------------------

Texture * ReflectionProbeManager::getSsrOutputTexture()
{
	return ms_ssrTexture;
}

// ----------------------------------------------------------------------

Texture * ReflectionProbeManager::getPlanarWaterTexture()
{
	return ms_planarWaterTexture;
}

// ----------------------------------------------------------------------

bool ReflectionProbeManager::computePlanarWaterCamera(
	Camera const * mainCamera,
	float waterHeightY,
	Transform & outMirroredCameraToWorld,
	GlMatrix4x4 & outObliqueProjection)
{
	if (!mainCamera)
		return false;

	PlanarWaterReflect::Plane const waterPlane = PlanarWaterReflect::Plane::horizontalWater(waterHeightY);
	outMirroredCameraToWorld = PlanarWaterReflect::buildMirroredCameraTransform(mainCamera->getTransform_o2w(), waterPlane);

	Transform worldToMirroredCamera;
	worldToMirroredCamera.invert(outMirroredCameraToWorld);

	float clipPlaneCam[4];
	PlanarWaterReflect::transformPlaneToCameraSpace(waterPlane, worldToMirroredCamera, clipPlaneCam);
	PlanarWaterReflect::applyObliqueNearClipD3D9(
		mainCamera->getProjectionMatrix(),
		clipPlaneCam,
		ms_config.planarClipBias,
		outObliqueProjection);

	return true;
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::buildCubeFaceCameraTransform(Vector const & eyeWorld, CubeFace face, Transform & outCameraToWorld)
{
	Vector forward(0.0f, 0.0f, 1.0f);
	Vector up(0.0f, 1.0f, 0.0f);

	// Standard D3D9 left-handed cubemap basis vectors
	switch (face)
	{
	case CF_positiveX: forward = Vector( 1.0f,  0.0f,  0.0f); up = Vector(0.0f, 1.0f,  0.0f); break;
	case CF_negativeX: forward = Vector(-1.0f,  0.0f,  0.0f); up = Vector(0.0f, 1.0f,  0.0f); break;
	case CF_positiveY: forward = Vector( 0.0f,  1.0f,  0.0f); up = Vector(0.0f, 0.0f, -1.0f); break;
	case CF_negativeY: forward = Vector( 0.0f, -1.0f,  0.0f); up = Vector(0.0f, 0.0f,  1.0f); break;
	case CF_positiveZ: forward = Vector( 0.0f,  0.0f,  1.0f); up = Vector(0.0f, 1.0f,  0.0f); break;
	case CF_negativeZ: forward = Vector( 0.0f,  0.0f, -1.0f); up = Vector(0.0f, 1.0f,  0.0f); break;
	default:           break;
	}

	outCameraToWorld.setLocalFrameKJ_p(forward, up);
	outCameraToWorld.setPosition_p(eyeWorld);
}

// ----------------------------------------------------------------------

int ReflectionProbeManager::fillBoxProjIblConstants(ProbeEntry const * probe, VectorRgba * outConstants, int maxCount)
{
	if (!probe || !outConstants || maxCount < 3)
		return 0;

	Vector const bMin = probe->worldBounds.getMin();
	Vector const bMax = probe->worldBounds.getMax();
	Vector const c = probe->probeCenterWorld;

	outConstants[0].set(bMin.x, bMin.y, bMin.z, probe->hasValidBounds ? 1.0f : 0.0f);
	outConstants[1].set(bMax.x, bMax.y, bMax.z, (probe->state == PS_ready) ? 1.0f : 0.0f);
	outConstants[2].set(c.x, c.y, c.z, 1.0f);
	return 3;
}

// ----------------------------------------------------------------------

int ReflectionProbeManager::fillSsrPixelConstants(Camera const * camera, VectorRgba * outConstants, int maxCount)
{
	if (!outConstants || maxCount < 4)
		return 0;

	int w = Graphics::getFrameBufferMaxWidth();
	int h = Graphics::getFrameBufferMaxHeight();
	float nearP = 0.25f;
	float farP = 1000.0f;
	float tanX = 0.85f;
	float tanY = 0.55f;

	if (camera)
	{
		if (camera->getViewportWidth() > 0) w = camera->getViewportWidth();
		if (camera->getViewportHeight() > 0) h = camera->getViewportHeight();
		nearP = camera->getNearPlane();
		farP = camera->getFarPlane();
		tanX = std::tan(camera->getHorizontalFieldOfView() * 0.5f);
		tanY = std::tan(camera->getVerticalFieldOfView() * 0.5f);
	}

	if (w < 1) w = 1280;
	if (h < 1) h = 720;

	// c0: (invW, invH, nearPlane, farPlane)
	outConstants[0].set(1.0f / static_cast<float>(w), 1.0f / static_cast<float>(h), nearP, farP);
	// c1: (tanHalfFovX, tanHalfFovY, maxDistance, thickness)
	outConstants[1].set(tanX, tanY, ms_config.ssrMaxDistance, ms_config.ssrThickness);
	// c2: (maxSteps, maxMipLevel, roughnessCutoff, edgeFade)
	outConstants[2].set(static_cast<float>(ms_config.ssrMaxSteps), static_cast<float>(kDefaultHiZMips - 1), ms_config.ssrRoughnessCutoff, ms_config.ssrEdgeFade);
	// c3: (ssrEnabled, hiZEnabled, frameCounter, activeProbeReady)
	bool const activeReady = (ms_activeCellProbeIdx >= 0 && ms_activeCellProbeIdx < static_cast<int>(ms_probes.size()) && ms_probes[ms_activeCellProbeIdx].state == PS_ready);
	outConstants[3].set(ms_config.ssrEnabled ? 1.0f : 0.0f, ms_config.ssrHiZEnabled ? 1.0f : 0.0f, static_cast<float>(ms_frameCounter & 1023), activeReady ? 1.0f : 0.0f);
	return 4;
}

// ----------------------------------------------------------------------

int ReflectionProbeManager::allocateOrEvictProbeSlot(CellProperty const * cell)
{
	(void)cell;

	if (static_cast<int>(ms_probes.size()) < ms_config.maxProbes)
	{
		ms_probes.push_back(ProbeEntry());
		return static_cast<int>(ms_probes.size()) - 1;
	}

	// Evict LRU probe that isn't currently mid-capture
	int oldestIdx = -1;
	int oldestFrame = 0x7fffffff;
	for (size_t i = 0; i < ms_probes.size(); ++i)
	{
		if (static_cast<int>(i) == ms_capturingProbeIdx)
			continue;
		if (ms_probes[i].lastUsedFrame < oldestFrame)
		{
			oldestFrame = ms_probes[i].lastUsedFrame;
			oldestIdx = static_cast<int>(i);
		}
	}

	return oldestIdx;
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::deviceLost()
{
	ms_captureInProgress = false;
	ms_capturingProbeIdx = -1;
	releaseProbeCubemaps();
	releaseGlobalResources();
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::deviceRestored()
{
	if (!ms_enabled)
		return;

	allocateGlobalResources();
	invalidateAllProbes();
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::allocateGlobalResources()
{
	int w = Graphics::getFrameBufferMaxWidth();
	int h = Graphics::getFrameBufferMaxHeight();
	if (w < 64) w = 1280;
	if (h < 64) h = 720;

	if (!ms_hiZTexture)
	{
		TextureFormat hiZFormats[] = { TF_ABGR_32F, TF_ABGR_16F };
		ms_hiZTexture = TextureList::fetch(TCF_renderTarget, w / 2, h / 2, kDefaultHiZMips, hiZFormats, 2);
	}
	if (!ms_ssrTexture)
	{
		TextureFormat ssrFormats[] = { TF_ABGR_16F, TF_ARGB_8888 };
		ms_ssrTexture = TextureList::fetch(TCF_renderTarget, w, h, 1, ssrFormats, 2);
	}
	if (!ms_planarWaterTexture && ms_config.planarWaterEnabled)
	{
		TextureFormat waterFormats[] = { TF_ABGR_16F, TF_ARGB_8888 };
		int const res = (ms_config.planarWaterResolution >= 128) ? ms_config.planarWaterResolution : 512;
		ms_planarWaterTexture = TextureList::fetch(TCF_renderTarget, res, res, 1, waterFormats, 2);
	}
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::releaseGlobalResources()
{
	if (ms_hiZTexture)
	{
		ms_hiZTexture->release();
		ms_hiZTexture = NULL;
	}
	if (ms_ssrTexture)
	{
		ms_ssrTexture->release();
		ms_ssrTexture = NULL;
	}
	if (ms_planarWaterTexture)
	{
		ms_planarWaterTexture->release();
		ms_planarWaterTexture = NULL;
	}
}

// ----------------------------------------------------------------------

void ReflectionProbeManager::releaseProbeCubemaps()
{
	for (size_t i = 0; i < ms_probes.size(); ++i)
	{
		if (ms_probes[i].cubemap)
		{
			ms_probes[i].cubemap->release();
			ms_probes[i].cubemap = NULL;
		}
		ms_probes[i].state = PS_queued;
		ms_probes[i].nextFaceIndex = 0;
	}
}

// ======================================================================
