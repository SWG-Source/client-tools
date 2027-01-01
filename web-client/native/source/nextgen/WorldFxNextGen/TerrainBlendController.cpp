// ======================================================================
//
// TerrainBlendController.cpp
//
// Strict VS2013 Update 5 (v120) / C++11 compatible implementation.
// Zero heap allocations. Zero external SDKs. Zero .trn mutations.
//
// ======================================================================

#include "TerrainBlendController.h"

#include <cmath>
#include <cstring>
#if defined(_MSC_VER) && (_MSC_VER < 1900)
#  include <float.h>
#endif

namespace swg
{
namespace nextgen
{
namespace worldfx
{

namespace
{
	const float kMinContrast   = 0.1f;
	const float kMaxContrast   = 16.0f;
	const float kMaxBlendM     = 64.0f;
	const float kMinNormalLen  = 1.0e-5f;

	// Compile-time layout sanity check
	typedef char check_d3d9_const_size[(sizeof(D3d9TerrainBlendConstants) == 32) ? 1 : -1];

	bool isFiniteF(float v)
	{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
		return _finite(static_cast<double>(v)) != 0;
#else
		return std::isfinite(v) != 0;
#endif
	}

	float clampFloat(float v, float lo, float hi)
	{
		if (!isFiniteF(v))
			return lo;
		if (v < lo)
			return lo;
		if (v > hi)
			return hi;
		return v;
	}

	float saturate(float v)
	{
		return clampFloat(v, 0.0f, 1.0f);
	}

	float sanitizeBlendHeight(float h)
	{
		if (!isFiniteF(h) || h <= 0.0f)
			return 0.0f;
		if (h > kMaxBlendM)
			return kMaxBlendM;
		return h;
	}

	float sanitizeContrast(float c)
	{
		if (!isFiniteF(c) || c <= 0.0f)
			return 1.0f;
		return clampFloat(c, kMinContrast, kMaxContrast);
	}

	TerrainBiome sanitizeBiome(TerrainBiome biome)
	{
		const int idx = static_cast<int>(biome);
		if (idx < 0 || idx >= static_cast<int>(TB_Count))
			return TB_Generic;
		return biome;
	}

	float hermiteSmoothstep01(float t)
	{
		const float u = saturate(t);
		return u * u * (3.0f - 2.0f * u);
	}

	// Symmetric S-curve sharpening on [0, 1]:
	//   h = 0 -> 0, h = 0.5 -> 0.5, h = 1 -> 1, contrast = 1 -> identity.
	float sharpenContrast01(float h, float contrast)
	{
		const float clampedH = saturate(h);
		if (clampedH <= 0.0f)
			return 0.0f;
		if (clampedH >= 1.0f)
			return 1.0f;
		if (contrast == 1.0f)
			return clampedH;

		const float a = std::pow(clampedH, contrast);
		const float b = std::pow(1.0f - clampedH, contrast);
		const float denom = a + b;
		if (!isFiniteF(denom) || denom <= 0.0f)
			return clampedH;
		return saturate(a / denom);
	}

	void normalizeSafe3(float &x, float &y, float &z)
	{
		if (!isFiniteF(x) || !isFiniteF(y) || !isFiniteF(z))
		{
			x = 0.0f;
			y = 1.0f;
			z = 0.0f;
			return;
		}
		const float lenSq = x * x + y * y + z * z;
		if (!isFiniteF(lenSq) || lenSq < (kMinNormalLen * kMinNormalLen))
		{
			x = 0.0f;
			y = 1.0f;
			z = 0.0f;
			return;
		}
		const float invLen = 1.0f / std::sqrt(lenSq);
		if (!isFiniteF(invLen))
		{
			x = 0.0f;
			y = 1.0f;
			z = 0.0f;
			return;
		}
		x *= invLen;
		y *= invLen;
		z *= invLen;
	}

	SurfaceSample sanitizeSample(const SurfaceSample &src)
	{
		SurfaceSample out;
		out.albedo[0] = saturate(src.albedo[0]);
		out.albedo[1] = saturate(src.albedo[1]);
		out.albedo[2] = saturate(src.albedo[2]);
		out.normal[0] = src.normal[0];
		out.normal[1] = src.normal[1];
		out.normal[2] = src.normal[2];
		normalizeSafe3(out.normal[0], out.normal[1], out.normal[2]);
		out.roughness = isFiniteF(src.roughness) ? saturate(src.roughness) : 0.5f;
		return out;
	}

	TerrainBlendConfig sanitizeConfig(const TerrainBlendConfig &cfg)
	{
		TerrainBlendConfig out = cfg;
		out.blendHeightM = sanitizeBlendHeight(cfg.blendHeightM);
		out.contrast = sanitizeContrast(cfg.contrast);
		out.strength = saturate(cfg.strength);
		out.biome = sanitizeBiome(cfg.biome);
		out.shaderRegisterBase = TerrainBlendController::clampD3d9RegisterC8Plus(cfg.shaderRegisterBase);
		return out;
	}

	void zeroRegs(float regs[2][4])
	{
		std::memset(regs, 0, sizeof(float) * 8);
	}

	// Immutable biome profiles indexed by TerrainBiome enum.
	// Order: Generic, TatooineSand, HothSnow, NabooGrass, RoriMud
	const TerrainBiomeProfile kBiomeProfiles[TB_Count] =
	{
		// TB_Generic
		{ { 1.00f, 1.00f, 1.00f }, 0.85f, 0.80f,  0.00f, 1.00f, 0.00f },
		// TB_TatooineSand: warm dry wind-drifted sand, matte, strong seam softening
		{ { 1.00f, 0.94f, 0.84f }, 0.92f, 0.88f,  0.12f, 0.90f, 0.00f },
		// TB_HothSnow: crisp cool snow bank, soft rounded normals, slight icy glint
		{ { 0.95f, 0.98f, 1.00f }, 0.96f, 0.94f, -0.10f, 0.80f, 0.25f },
		// TB_NabooGrass: lush green transition, balanced normal retention for masonry
		{ { 0.92f, 1.00f, 0.88f }, 0.86f, 0.72f,  0.06f, 1.25f, 0.08f },
		// TB_RoriMud: dark wet bog mud, lowered roughness & damp sheen
		{ { 0.84f, 0.78f, 0.70f }, 0.94f, 0.90f, -0.35f, 1.35f, 0.65f }
	};
} // anonymous namespace

// ----------------------------------------------------------------------
// Construction & Lifecycle
// ----------------------------------------------------------------------

TerrainBlendController::TerrainBlendController()
	: m_config()
	, m_isInterior(false)
{
}

TerrainBlendController::TerrainBlendController(const TerrainBlendConfig &config)
	: m_config(sanitizeConfig(config))
	, m_isInterior(false)
{
}

TerrainBlendController::~TerrainBlendController()
{
}

// ----------------------------------------------------------------------
// Configuration & Kill Switch
// ----------------------------------------------------------------------

void TerrainBlendController::setConfig(const TerrainBlendConfig &config)
{
	m_config = sanitizeConfig(config);
}

void TerrainBlendController::setEnabled(bool enabled)
{
	m_config.enabled = enabled;
}

void TerrainBlendController::setBiome(TerrainBiome biome)
{
	m_config.biome = sanitizeBiome(biome);
}

void TerrainBlendController::setInteriorCell(bool isInterior)
{
	m_isInterior = isInterior;
}

bool TerrainBlendController::isEffectivelyActive() const
{
	if (!m_config.enabled)
		return false;
	if (m_config.interiorDisable && m_isInterior)
		return false;
	if (m_config.strength <= 0.0f)
		return false;
	return true;
}

void TerrainBlendController::reset()
{
	m_config = TerrainBlendConfig();
	m_isInterior = false;
}

// ----------------------------------------------------------------------
// Static Helpers
// ----------------------------------------------------------------------

const TerrainBiomeProfile &TerrainBlendController::getBiomeProfile(TerrainBiome biome)
{
	return kBiomeProfiles[static_cast<int>(sanitizeBiome(biome))];
}

uint32_t TerrainBlendController::clampD3d9RegisterC8Plus(uint32_t requestedRegister)
{
	if (requestedRegister < static_cast<uint32_t>(kTerrainBlendMinPsRegister))
		return static_cast<uint32_t>(kTerrainBlendMinPsRegister);
	if (requestedRegister > static_cast<uint32_t>(kTerrainBlendMaxStartReg))
		return static_cast<uint32_t>(kTerrainBlendMaxStartReg);
	return requestedRegister;
}

float TerrainBlendController::computeSkirtBlendWeightRaw(
	float worldY,
	float terrainY,
	float blendHeightM,
	float noiseSample,
	float contrast)
{
	if (!isFiniteF(worldY) || !isFiniteF(terrainY))
		return 0.0f;

	const float safeHeight = sanitizeBlendHeight(blendHeightM);
	if (safeHeight <= 0.0f)
		return 0.0f;

	const float safeNoise = isFiniteF(noiseSample) ? saturate(noiseSample) : 0.5f;
	const float safeContrast = sanitizeContrast(contrast);

	const float deltaY = worldY - terrainY;
	if (!isFiniteF(deltaY))
		return 0.0f;
	if (deltaY <= 0.0f)
		return 1.0f;
	if (deltaY >= safeHeight)
		return 0.0f;

	const float t = saturate(deltaY / safeHeight);
	const float baseWeight = 1.0f - hermiteSmoothstep01(t);

	// Modulate with noise height-mask while keeping exact 0 and 1 endpoints
	// and guaranteed monotonicity in both baseWeight and safeNoise.
	const float envelope = 2.0f * baseWeight * (1.0f - baseWeight);
	const float masked = saturate(baseWeight + (safeNoise - 0.5f) * envelope);

	return sharpenContrast01(masked, safeContrast);
}

// ----------------------------------------------------------------------
// Controller Evaluation
// ----------------------------------------------------------------------

float TerrainBlendController::computeSkirtBlendWeight(
	float worldY,
	float terrainY,
	float blendHeightM,
	float noiseSample,
	float contrast) const
{
	if (!isEffectivelyActive())
		return 0.0f;

	const float raw = computeSkirtBlendWeightRaw(
		worldY,
		terrainY,
		blendHeightM,
		noiseSample,
		contrast);
	return saturate(raw * m_config.strength);
}

float TerrainBlendController::computeSkirtBlendWeight(
	float worldY,
	float terrainY,
	float noiseSample) const
{
	if (!isEffectivelyActive())
		return 0.0f;

	const TerrainBiomeProfile &profile = getBiomeProfile(m_config.biome);
	const float effectiveContrast = sanitizeContrast(m_config.contrast * profile.contrastScale);
	return computeSkirtBlendWeight(
		worldY,
		terrainY,
		m_config.blendHeightM,
		noiseSample,
		effectiveContrast);
}

SurfaceSample TerrainBlendController::blendSurfaceSample(
	const SurfaceSample &propSample,
	const SurfaceSample &terrainSample,
	float blendWeight,
	TerrainBiome biome) const
{
	const SurfaceSample safeProp = sanitizeSample(propSample);

	if (!isEffectivelyActive())
		return safeProp;

	if (!isFiniteF(blendWeight) || blendWeight <= 0.0f)
		return safeProp;

	const SurfaceSample safeTerrain = sanitizeSample(terrainSample);
	const TerrainBiomeProfile &profile = getBiomeProfile(biome);

	const float w = saturate(blendWeight);
	const float wAlbedo = saturate(w * profile.albedoBlendFactor);
	const float wNormal = saturate(w * profile.normalBlendFactor);

	SurfaceSample out;

	// Blend linear albedo toward biome-tinted terrain color.
	for (int i = 0; i < 3; ++i)
	{
		const float targetC = saturate(safeTerrain.albedo[i] * profile.albedoTint[i]);
		out.albedo[i] = saturate(safeProp.albedo[i] + (targetC - safeProp.albedo[i]) * wAlbedo);
	}

	// Blend roughness toward biome-biased terrain roughness.
	const float targetRough = saturate(safeTerrain.roughness + profile.roughnessBias);
	out.roughness = saturate(safeProp.roughness + (targetRough - safeProp.roughness) * wAlbedo);

	// Blend world-space normals and renormalize safely (LH Y-up fallback).
	out.normal[0] = safeProp.normal[0] + (safeTerrain.normal[0] - safeProp.normal[0]) * wNormal;
	out.normal[1] = safeProp.normal[1] + (safeTerrain.normal[1] - safeProp.normal[1]) * wNormal;
	out.normal[2] = safeProp.normal[2] + (safeTerrain.normal[2] - safeProp.normal[2]) * wNormal;
	normalizeSafe3(out.normal[0], out.normal[1], out.normal[2]);

	return out;
}

SurfaceSample TerrainBlendController::blendSurfaceSample(
	const SurfaceSample &propSample,
	const SurfaceSample &terrainSample,
	float blendWeight) const
{
	return blendSurfaceSample(propSample, terrainSample, blendWeight, m_config.biome);
}

// ----------------------------------------------------------------------
// D3D9 ps_3_0 Shader Constant Packing (c8+ ABI Compliance)
// ----------------------------------------------------------------------

uint32_t TerrainBlendController::resolveShaderRegister() const
{
	return clampD3d9RegisterC8Plus(m_config.shaderRegisterBase);
}

void TerrainBlendController::packD3d9ConstantC8Plus(D3d9TerrainBlendConstants &out) const
{
	const TerrainBiomeProfile &profile = getBiomeProfile(m_config.biome);
	const bool active = isEffectivelyActive();

	out.reg[0][0] = active ? 1.0f : 0.0f;
	out.reg[0][1] = active ? m_config.blendHeightM : 0.0f;
	out.reg[0][2] = sanitizeContrast(m_config.contrast * profile.contrastScale);
	out.reg[0][3] = active ? saturate(m_config.strength) : 0.0f;

	out.reg[1][0] = static_cast<float>(static_cast<int>(sanitizeBiome(m_config.biome)));
	out.reg[1][1] = active ? saturate(profile.albedoBlendFactor) : 0.0f;
	out.reg[1][2] = active ? saturate(profile.normalBlendFactor) : 0.0f;
	out.reg[1][3] = active ? clampFloat(profile.roughnessBias, -1.0f, 1.0f) : 0.0f;
}

bool TerrainBlendController::packD3d9ConstantC8Plus(float outRegs[2][4], uint32_t startRegister) const
{
	if (startRegister < static_cast<uint32_t>(kTerrainBlendMinPsRegister) ||
		startRegister > static_cast<uint32_t>(kTerrainBlendMaxStartReg))
	{
		zeroRegs(outRegs);
		return false;
	}

	D3d9TerrainBlendConstants packed;
	packD3d9ConstantC8Plus(packed);
	std::memcpy(outRegs, packed.reg, sizeof(packed.reg));
	return true;
}

} // namespace worldfx
} // namespace nextgen
} // namespace swg
