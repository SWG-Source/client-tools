// ======================================================================
//
// TerrainBlendController.h
//
// Wave 5.2 Item #3 -- Client-side prop/building terrain blending controller
// for SWG Next-Gen:
//   - 100% client-side (zero authoritative .trn heightmap mutations)
//   - Kill switch (enabled = false by default -> exact 0.0f blend identity)
//   - Smooth height-based skirt blend weight using Hermite smoothstep
//     plus optional noise height-mask & contrast sharpening
//   - Biome-aware albedo / normal / roughness seam blending presets for
//     Tatooine sand, Hoth snow, Naboo grass, and Rori mud
//   - D3D9 ps_3_0 shader constant packer (16-byte aligned float4[2])
//     enforcing c8+ ABI compliance (zero c0..c7 touch)
//   - Full NaN / Inf / negative-height sanitization
//   - Optional .pob interior cell gating (mirrors WeatherSurfaceController)
//
// Strict VS2013 Update 5 (v120) / C++11 compatible.
// Zero heap allocations. Zero external SDKs.
//
// ======================================================================

#ifndef INCLUDED_TerrainBlendController_H
#define INCLUDED_TerrainBlendController_H

#include <stdint.h>
#include <stddef.h>

#if defined(_MSC_VER) && (_MSC_VER < 1900)
#  define SWG_TERRAIN_BLEND_ALIGN16 __declspec(align(16))
#else
#  define SWG_TERRAIN_BLEND_ALIGN16 alignas(16)
#endif

namespace swg
{
namespace nextgen
{
namespace worldfx
{

// ----------------------------------------------------------------------
// D3D9 ps_3_0 register ABI constants (SWG reserves c0..c7)
// ----------------------------------------------------------------------

enum TerrainBlendAbi
{
	kTerrainBlendMinPsRegister = 8,    // PSCR_userConstant = 8 (never touch c0..c7)
	kTerrainBlendMaxPsRegister = 224,  // D3D9 ps_3_0 constant register count
	kTerrainBlendRegisterCount = 2,    // 2 x float4 = 32 bytes
	kTerrainBlendMaxStartReg   = kTerrainBlendMaxPsRegister - kTerrainBlendRegisterCount
};

// ----------------------------------------------------------------------
// Supported biome presets for seam blending
// ----------------------------------------------------------------------

enum TerrainBiome : int
{
	TB_Generic      = 0,
	TB_TatooineSand = 1,
	TB_HothSnow     = 2,
	TB_NabooGrass   = 3,
	TB_RoriMud      = 4,
	TB_Count        = 5
};

// ----------------------------------------------------------------------
// Per-biome blending profile (POD, immutable table in .cpp)
// ----------------------------------------------------------------------

struct TerrainBiomeProfile
{
	float albedoTint[3];      // Linear RGB tint applied to ground sample during blend
	float albedoBlendFactor;  // Multiplier on blendWeight for albedo seam blend [0, 1]
	float normalBlendFactor;  // Multiplier on blendWeight for normal softening [0, 1]
	float roughnessBias;      // Additive bias to terrain roughness [-1, 1]
	float contrastScale;      // Biome multiplier on skirt contrast (> 0)
	float moistureSheen;      // Specular/wetness hint packed or used by callers [0, 1]
};

// ----------------------------------------------------------------------
// Surface sample (linear albedo, world-space normal LH Y-up, roughness)
// ----------------------------------------------------------------------

struct SurfaceSample
{
	float albedo[3];
	float normal[3];
	float roughness;

	SurfaceSample()
		: roughness(0.5f)
	{
		albedo[0] = 0.0f;
		albedo[1] = 0.0f;
		albedo[2] = 0.0f;
		normal[0] = 0.0f;
		normal[1] = 1.0f;
		normal[2] = 0.0f;
	}

	SurfaceSample(
		float ar, float ag, float ab,
		float nx, float ny, float nz,
		float iroughness)
		: roughness(iroughness)
	{
		albedo[0] = ar;
		albedo[1] = ag;
		albedo[2] = ab;
		normal[0] = nx;
		normal[1] = ny;
		normal[2] = nz;
	}
};

// ----------------------------------------------------------------------
// Controller configuration (kill switch defaults to disabled)
// ----------------------------------------------------------------------

struct TerrainBlendConfig
{
	bool         enabled;             // Master kill switch (default false -> 0.0f identity)
	bool         interiorDisable;     // Force exact 0.0f inside .pob interior cells
	float        blendHeightM;        // Default skirt blend height in meters (>= 0)
	float        contrast;            // Height-mask sharpening exponent (> 0, 1.0 = neutral)
	float        strength;            // Global blend weight multiplier [0, 1]
	TerrainBiome biome;               // Active biome preset
	uint32_t     shaderRegisterBase;  // Target D3D9 ps_3_0 register (>= 8)

	TerrainBlendConfig()
		: enabled(false)
		, interiorDisable(true)
		, blendHeightM(0.75f)
		, contrast(1.0f)
		, strength(1.0f)
		, biome(TB_Generic)
		, shaderRegisterBase(kTerrainBlendMinPsRegister)
	{}
};

// ----------------------------------------------------------------------
// 16-byte aligned D3D9 ps_3_0 constant block: 2 x float4 = 32 bytes
// Upload via SetPixelShaderConstantF(regBase, &out.reg[0][0], 2)
// where regBase >= kTerrainBlendMinPsRegister (c8+).
//
//   reg[0] (c<base+0>):
//     x = enabledFlag (1.0f when active & exterior, else 0.0f)
//     y = blendHeightM (>= 0.0f; 0.0f when inactive)
//     z = contrast (sanitized [0.1f, 16.0f])
//     w = effectiveStrength ([0.0f, 1.0f]; exact 0.0f when inactive)
//
//   reg[1] (c<base+1>):
//     x = biomeId (0..4)
//     y = albedoBlendFactor [0.0f, 1.0f]
//     z = normalBlendFactor [0.0f, 1.0f]
//     w = roughnessBias [-1.0f, 1.0f]
// ----------------------------------------------------------------------

struct SWG_TERRAIN_BLEND_ALIGN16 D3d9TerrainBlendConstants
{
	float reg[kTerrainBlendRegisterCount][4];

	D3d9TerrainBlendConstants()
	{
		reg[0][0] = 0.0f;
		reg[0][1] = 0.0f;
		reg[0][2] = 1.0f;
		reg[0][3] = 0.0f;
		reg[1][0] = 0.0f;
		reg[1][1] = 0.0f;
		reg[1][2] = 0.0f;
		reg[1][3] = 0.0f;
	}
};

// ----------------------------------------------------------------------
// TerrainBlendController
// ----------------------------------------------------------------------

class TerrainBlendController
{
public:
	TerrainBlendController();
	explicit TerrainBlendController(const TerrainBlendConfig &config);
	~TerrainBlendController();

	// Configuration & kill switch
	void setConfig(const TerrainBlendConfig &config);
	const TerrainBlendConfig &getConfig() const { return m_config; }

	void setEnabled(bool enabled);
	bool isEnabled() const { return m_config.enabled; }

	void setBiome(TerrainBiome biome);
	TerrainBiome getBiome() const { return m_config.biome; }

	void setInteriorCell(bool isInterior);
	bool isInsideInteriorCell() const { return m_isInterior; }

	// True only when kill switch is on and not suppressed by interior cell.
	bool isEffectivelyActive() const;

	// Reset to default disabled state (exact 0.0f identity).
	void reset();

	// Biome profile lookup (unknown enum values safely return TB_Generic).
	static const TerrainBiomeProfile &getBiomeProfile(TerrainBiome biome);

	// Register ABI sanitizer: guarantees [c8 .. c222] so [reg, reg+1] fits in ps_3_0.
	static uint32_t clampD3d9RegisterC8Plus(uint32_t requestedRegister);

	// Pure sanitized math helper (ignores kill switch / interior state).
	// Computes height-based skirt blend weight in [0.0f, 1.0f]:
	//   - 1.0f at or below terrain seam (worldY <= terrainY)
	//   - 0.0f at or above terrainY + blendHeightM
	//   - Hermite smoothstep transition with optional noise height-mask
	//     and contrast sharpening that preserves exact 0 and 1 endpoints.
	static float computeSkirtBlendWeightRaw(
		float worldY,
		float terrainY,
		float blendHeightM,
		float noiseSample,
		float contrast);

	// Controller skirt blend weight: returns exact 0.0f when disabled or interior.
	float computeSkirtBlendWeight(
		float worldY,
		float terrainY,
		float blendHeightM,
		float noiseSample,
		float contrast) const;

	// Convenience overload using configured blendHeightM and biome-scaled contrast.
	float computeSkirtBlendWeight(
		float worldY,
		float terrainY,
		float noiseSample) const;

	// Biome-aware prop-to-terrain surface sample blend.
	// Returns sanitized propSample unchanged when disabled, interior, or weight <= 0.
	SurfaceSample blendSurfaceSample(
		const SurfaceSample &propSample,
		const SurfaceSample &terrainSample,
		float blendWeight,
		TerrainBiome biome) const;

	// Convenience overload using the configured biome.
	SurfaceSample blendSurfaceSample(
		const SurfaceSample &propSample,
		const SurfaceSample &terrainSample,
		float blendWeight) const;

	// Resolve effective D3D9 ps_3_0 start register (always >= 8).
	uint32_t resolveShaderRegister() const;

	// Pack 16-byte aligned float4[2] block ready for c8+ upload.
	void packD3d9ConstantC8Plus(D3d9TerrainBlendConstants &out) const;

	// Pack into caller-supplied float4[2] buffer with explicit register ABI check.
	// Returns false (and zero-fills outRegs) if startRegister < 8 or > 222.
	bool packD3d9ConstantC8Plus(float outRegs[2][4], uint32_t startRegister) const;

private:
	TerrainBlendConfig m_config;
	bool               m_isInterior;
};

} // namespace worldfx
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_TerrainBlendController_H
