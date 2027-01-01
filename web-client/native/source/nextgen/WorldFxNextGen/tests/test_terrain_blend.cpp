// ======================================================================
//
// test_terrain_blend.cpp
//
// Standalone verification test for TerrainBlendController (Wave 5.2 #3):
//   - Default kill switch (enabled = false -> exact 0.0f blend identity)
//   - Interior cell suppression (.pob isolation)
//   - Hermite smoothstep skirt blend weight curve & boundary invariants
//   - Noise height-mask modulation (neutral at 0.5, monotone, endpoint-safe)
//   - Contrast sharpening (identity at 1.0, sharper at > 1.0)
//   - Biome-aware albedo/normal/roughness blending for Tatooine sand,
//     Hoth snow, Naboo grass, and Rori mud
//   - D3D9 ps_3_0 c8+ constant packing (16-byte aligned 32B float4[2],
//     rejects c0..c7 and out-of-range registers, zero untouched memory)
//   - NaN / Inf / negative-height / zero-normal / bad-enum sanitization
//   - Zero heap allocations verified via global operator new/new[] counter
//   - Header coexistence with WeatherSurfaceController.h
//
// Strict VS2013 Update 5 (v120) / C++11 compatible.
//
// ======================================================================

#include "../TerrainBlendController.h"
#include "../WeatherSurfaceController.h"

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <new>

using namespace swg::nextgen::worldfx;

// ----------------------------------------------------------------------
// Zero-allocation verification hooks
// ----------------------------------------------------------------------

static bool g_trackAllocs = false;
static int  g_allocCount  = 0;

void *operator new(std::size_t size)
{
	if (g_trackAllocs)
		++g_allocCount;
	void *p = std::malloc(size == 0 ? 1 : size);
	if (!p)
		throw std::bad_alloc();
	return p;
}

void *operator new[](std::size_t size)
{
	if (g_trackAllocs)
		++g_allocCount;
	void *p = std::malloc(size == 0 ? 1 : size);
	if (!p)
		throw std::bad_alloc();
	return p;
}

void operator delete(void *p) throw()
{
	std::free(p);
}

void operator delete[](void *p) throw()
{
	std::free(p);
}

namespace
{
	int g_checksRun = 0;
	int g_checksFailed = 0;

	void check(bool cond, const char *expr, int line)
	{
		++g_checksRun;
		if (!cond)
		{
			++g_checksFailed;
			std::fprintf(stderr, "FAIL [line %d]: %s\n", line, expr);
		}
	}

	bool nearEq(float a, float b, float eps)
	{
		return std::fabs(a - b) <= eps;
	}

	bool isFiniteF(float v)
	{
		return (v == v) && (std::fabs(v) < 1.0e20f);
	}

	float normalLen(const SurfaceSample &s)
	{
		return std::sqrt(
			s.normal[0] * s.normal[0] +
			s.normal[1] * s.normal[1] +
			s.normal[2] * s.normal[2]);
	}

#define CHECK(expr) check((expr), #expr, __LINE__)

	void testKillSwitchDefault()
	{
		TerrainBlendController ctrl;
		CHECK(!ctrl.isEnabled());
		CHECK(!ctrl.isEffectivelyActive());

		// Exact 0.0f blend weight identity regardless of height/noise/contrast
		CHECK(ctrl.computeSkirtBlendWeight(10.0f, 10.0f, 1.0f, 0.5f, 1.0f) == 0.0f);
		CHECK(ctrl.computeSkirtBlendWeight(9.5f, 10.0f, 2.0f, 0.9f, 4.0f) == 0.0f);
		CHECK(ctrl.computeSkirtBlendWeight(10.25f, 10.0f, 1.0f, 0.1f, 2.0f) == 0.0f);
		CHECK(ctrl.computeSkirtBlendWeight(10.25f, 10.0f, 0.5f) == 0.0f);

		// Exact prop sample identity on disabled blendSurfaceSample
		const SurfaceSample prop(0.25f, 0.50f, 0.75f, 0.0f, 1.0f, 0.0f, 0.35f);
		const SurfaceSample ground(0.90f, 0.80f, 0.60f, 1.0f, 0.0f, 0.0f, 0.95f);
		const SurfaceSample blended = ctrl.blendSurfaceSample(prop, ground, 1.0f, TB_TatooineSand);
		CHECK(blended.albedo[0] == prop.albedo[0]);
		CHECK(blended.albedo[1] == prop.albedo[1]);
		CHECK(blended.albedo[2] == prop.albedo[2]);
		CHECK(blended.normal[0] == prop.normal[0]);
		CHECK(blended.normal[1] == prop.normal[1]);
		CHECK(blended.normal[2] == prop.normal[2]);
		CHECK(blended.roughness == prop.roughness);

		// Constants report disabled exact zeros for enabledFlag, blendHeightM, strength
		D3d9TerrainBlendConstants c;
		ctrl.packD3d9ConstantC8Plus(c);
		CHECK(c.reg[0][0] == 0.0f);
		CHECK(c.reg[0][1] == 0.0f);
		CHECK(c.reg[0][3] == 0.0f);
		CHECK(c.reg[1][1] == 0.0f);
		CHECK(c.reg[1][2] == 0.0f);
		CHECK(c.reg[1][3] == 0.0f);
	}

	void testInteriorSuppression()
	{
		TerrainBlendConfig cfg;
		cfg.enabled = true;
		cfg.interiorDisable = true;
		cfg.blendHeightM = 1.0f;
		TerrainBlendController ctrl(cfg);

		CHECK(ctrl.isEffectivelyActive());
		CHECK(ctrl.computeSkirtBlendWeight(10.0f, 10.0f, 1.0f, 0.5f, 1.0f) == 1.0f);

		ctrl.setInteriorCell(true);
		CHECK(ctrl.isInsideInteriorCell());
		CHECK(!ctrl.isEffectivelyActive());
		CHECK(ctrl.computeSkirtBlendWeight(10.0f, 10.0f, 1.0f, 0.5f, 1.0f) == 0.0f);

		D3d9TerrainBlendConstants c;
		ctrl.packD3d9ConstantC8Plus(c);
		CHECK(c.reg[0][0] == 0.0f);
		CHECK(c.reg[0][3] == 0.0f);

		ctrl.setInteriorCell(false);
		CHECK(ctrl.isEffectivelyActive());
		CHECK(ctrl.computeSkirtBlendWeight(10.0f, 10.0f, 1.0f, 0.5f, 1.0f) == 1.0f);

		// reset() restores kill switch default
		ctrl.reset();
		CHECK(!ctrl.isEnabled());
		CHECK(!ctrl.isInsideInteriorCell());
		CHECK(ctrl.computeSkirtBlendWeight(10.0f, 10.0f, 1.0f, 0.5f, 1.0f) == 0.0f);
	}

	void testSkirtBlendWeightCurve()
	{
		TerrainBlendConfig cfg;
		cfg.enabled = true;
		cfg.blendHeightM = 2.0f;
		cfg.contrast = 1.0f;
		cfg.strength = 1.0f;
		TerrainBlendController ctrl(cfg);

		// Endpoints
		CHECK(ctrl.computeSkirtBlendWeight(10.0f, 10.0f, 2.0f, 0.5f, 1.0f) == 1.0f);
		CHECK(ctrl.computeSkirtBlendWeight(8.0f, 10.0f, 2.0f, 0.5f, 1.0f) == 1.0f);
		CHECK(ctrl.computeSkirtBlendWeight(12.0f, 10.0f, 2.0f, 0.5f, 1.0f) == 0.0f);
		CHECK(ctrl.computeSkirtBlendWeight(15.0f, 10.0f, 2.0f, 0.5f, 1.0f) == 0.0f);

		// Negative world/terrain coordinates (e.g. sunken canyon)
		CHECK(nearEq(ctrl.computeSkirtBlendWeight(-14.0f, -15.0f, 2.0f, 0.5f, 1.0f), 0.5f, 1.0e-5f));

		// Midpoint & Hermite smoothstep accuracy at t = 0.25 -> 1 - (0.0625 * 2.5) = 0.84375
		const float wMid = ctrl.computeSkirtBlendWeight(11.0f, 10.0f, 2.0f, 0.5f, 1.0f);
		const float wQuarter = ctrl.computeSkirtBlendWeight(10.5f, 10.0f, 2.0f, 0.5f, 1.0f);
		const float wThreeQuarter = ctrl.computeSkirtBlendWeight(11.5f, 10.0f, 2.0f, 0.5f, 1.0f);
		CHECK(nearEq(wMid, 0.5f, 1.0e-5f));
		CHECK(nearEq(wQuarter, 0.84375f, 1.0e-5f));
		CHECK(nearEq(wThreeQuarter, 0.15625f, 1.0e-5f));

		// Strict monotonicity across skirt height
		float prev = 1.0f;
		for (int i = 0; i <= 40; ++i)
		{
			const float y = 10.0f + (2.0f * static_cast<float>(i)) / 40.0f;
			const float w = ctrl.computeSkirtBlendWeight(y, 10.0f, 2.0f, 0.3f, 2.5f);
			CHECK(isFiniteF(w));
			CHECK(w >= 0.0f && w <= 1.0f);
			CHECK(w <= prev + 1.0e-6f);
			prev = w;
		}

		// Noise height-mask preserves exact 0 and 1 endpoints, modulates middle
		CHECK(ctrl.computeSkirtBlendWeight(10.0f, 10.0f, 2.0f, 0.0f, 1.0f) == 1.0f);
		CHECK(ctrl.computeSkirtBlendWeight(10.0f, 10.0f, 2.0f, 1.0f, 1.0f) == 1.0f);
		CHECK(ctrl.computeSkirtBlendWeight(12.0f, 10.0f, 2.0f, 0.0f, 1.0f) == 0.0f);
		CHECK(ctrl.computeSkirtBlendWeight(12.0f, 10.0f, 2.0f, 1.0f, 1.0f) == 0.0f);
		const float wLowNoise = ctrl.computeSkirtBlendWeight(11.0f, 10.0f, 2.0f, 0.0f, 1.0f);
		const float wHighNoise = ctrl.computeSkirtBlendWeight(11.0f, 10.0f, 2.0f, 1.0f, 1.0f);
		CHECK(wLowNoise < wMid);
		CHECK(wHighNoise > wMid);

		// Contrast sharpening pushes values away from 0.5 toward 0 or 1
		const float wSharpHigh = ctrl.computeSkirtBlendWeight(10.5f, 10.0f, 2.0f, 0.5f, 4.0f);
		const float wSharpLow  = ctrl.computeSkirtBlendWeight(11.5f, 10.0f, 2.0f, 0.5f, 4.0f);
		CHECK(wSharpHigh > wQuarter);
		CHECK(wSharpLow < wThreeQuarter);
		CHECK(nearEq(ctrl.computeSkirtBlendWeight(11.0f, 10.0f, 2.0f, 0.5f, 4.0f), 0.5f, 1.0e-5f));
	}

	void testBiomeSurfaceBlending()
	{
		TerrainBlendConfig cfg;
		cfg.enabled = true;
		cfg.strength = 1.0f;
		TerrainBlendController ctrl(cfg);

		const SurfaceSample prop(0.20f, 0.25f, 0.30f, 0.0f, 0.0f, 1.0f, 0.50f);
		const SurfaceSample ground(0.75f, 0.75f, 0.75f, 0.0f, 1.0f, 0.0f, 0.60f);

		// Zero weight returns exact prop sample
		const SurfaceSample w0 = ctrl.blendSurfaceSample(prop, ground, 0.0f, TB_TatooineSand);
		CHECK(nearEq(w0.albedo[0], prop.albedo[0], 1.0e-6f));
		CHECK(nearEq(w0.normal[2], 1.0f, 1.0e-6f));
		CHECK(nearEq(w0.roughness, prop.roughness, 1.0e-6f));

		// Tatooine sand: warm shift (R > B tint), higher matte roughness than prop
		const SurfaceSample sand = ctrl.blendSurfaceSample(prop, ground, 1.0f, TB_TatooineSand);
		CHECK(sand.albedo[0] > sand.albedo[2]);
		CHECK(sand.roughness > ground.roughness);
		CHECK(nearEq(normalLen(sand), 1.0f, 1.0e-5f));
		CHECK(sand.normal[1] > 0.7f);

		// Hoth snow: cool bright tint (B >= R), softer normal rounding than Naboo grass
		const SurfaceSample snow = ctrl.blendSurfaceSample(prop, ground, 1.0f, TB_HothSnow);
		const SurfaceSample grass = ctrl.blendSurfaceSample(prop, ground, 1.0f, TB_NabooGrass);
		CHECK(snow.albedo[2] >= snow.albedo[0]);
		CHECK(snow.normal[1] > grass.normal[1]);
		CHECK(nearEq(normalLen(snow), 1.0f, 1.0e-5f));

		// Naboo grass: green-leaning tint
		CHECK(grass.albedo[1] > grass.albedo[0]);
		CHECK(grass.albedo[1] > grass.albedo[2]);
		CHECK(nearEq(normalLen(grass), 1.0f, 1.0e-5f));

		// Rori mud: noticeably lower roughness (wet damp mud) & darker than sand
		const SurfaceSample mud = ctrl.blendSurfaceSample(prop, ground, 1.0f, TB_RoriMud);
		CHECK(mud.roughness < sand.roughness);
		CHECK(mud.albedo[0] < sand.albedo[0]);
		CHECK(nearEq(normalLen(mud), 1.0f, 1.0e-5f));

		// Unknown enum falls back cleanly to TB_Generic
		const SurfaceSample badEnum = ctrl.blendSurfaceSample(prop, ground, 0.5f, static_cast<TerrainBiome>(99));
		const SurfaceSample generic = ctrl.blendSurfaceSample(prop, ground, 0.5f, TB_Generic);
		CHECK(nearEq(badEnum.albedo[0], generic.albedo[0], 1.0e-6f));
		CHECK(nearEq(badEnum.normal[1], generic.normal[1], 1.0e-6f));
		CHECK(nearEq(badEnum.roughness, generic.roughness, 1.0e-6f));
	}

	void testShaderConstantPackingC8Plus()
	{
		// Exact ABI size and 16-byte alignment checks
		CHECK(sizeof(D3d9TerrainBlendConstants) == 32);
		CHECK(kTerrainBlendMinPsRegister == 8);
		CHECK(kTerrainBlendRegisterCount == 2);

		D3d9TerrainBlendConstants alignedBlock;
		CHECK((reinterpret_cast<uintptr_t>(&alignedBlock) & 15u) == 0u);

		TerrainBlendConfig cfg;
		cfg.enabled = true;
		cfg.blendHeightM = 1.25f;
		cfg.contrast = 2.0f;
		cfg.strength = 0.75f;
		cfg.biome = TB_HothSnow;
		cfg.shaderRegisterBase = 3; // Attempted c3 violation -> must clamp to c8
		TerrainBlendController ctrl(cfg);

		CHECK(ctrl.resolveShaderRegister() == 8u);

		// Verify explicit ABI rejection on c0..c7 and out-of-range registers
		float bank[12][4];
		std::memset(bank, 0x5A, sizeof(bank));
		unsigned char sentinel[12][4][sizeof(float)];
		std::memcpy(sentinel, bank, sizeof(bank));

		float scratch[2][4];
		for (uint32_t bad = 0; bad < 8; ++bad)
		{
			CHECK(!ctrl.packD3d9ConstantC8Plus(scratch, bad));
			CHECK(scratch[0][0] == 0.0f && scratch[0][3] == 0.0f);
		}
		CHECK(!ctrl.packD3d9ConstantC8Plus(scratch, 223));
		CHECK(!ctrl.packD3d9ConstantC8Plus(scratch, 999));

		// Valid pack into c8..c9 inside simulated ps_3_0 bank leaves c0..c7 untouched
		CHECK(ctrl.packD3d9ConstantC8Plus(&bank[8], 8));
		CHECK(std::memcmp(bank, sentinel, sizeof(float) * 4 * 8) == 0);
		CHECK(std::memcmp(&bank[10], &sentinel[10], sizeof(float) * 4 * 2) == 0);

		CHECK(bank[8][0] == 1.0f);
		CHECK(nearEq(bank[8][1], 1.25f, 1.0e-6f));
		CHECK(nearEq(bank[8][3], 0.75f, 1.0e-6f));
		CHECK(nearEq(bank[9][0], static_cast<float>(TB_HothSnow), 1.0e-6f));
		CHECK(bank[9][1] > 0.0f && bank[9][1] <= 1.0f);
		CHECK(bank[9][2] > 0.0f && bank[9][2] <= 1.0f);

		// Upper boundary register (c222..c223) allowed
		CHECK(ctrl.packD3d9ConstantC8Plus(scratch, 222));
		CHECK(TerrainBlendController::clampD3d9RegisterC8Plus(500) == 222u);
	}

	void testSanitization()
	{
		const float nanF = std::numeric_limits<float>::quiet_NaN();
		const float infF = std::numeric_limits<float>::infinity();
		const float negInfF = -std::numeric_limits<float>::infinity();

		TerrainBlendConfig badCfg;
		badCfg.enabled = true;
		badCfg.blendHeightM = nanF;
		badCfg.contrast = -5.0f;
		badCfg.strength = infF;
		badCfg.biome = static_cast<TerrainBiome>(-4);
		badCfg.shaderRegisterBase = 0;

		TerrainBlendController ctrl(badCfg);
		CHECK(ctrl.getConfig().blendHeightM == 0.0f);
		CHECK(ctrl.getConfig().contrast == 1.0f);
		CHECK(ctrl.getConfig().strength == 0.0f);
		CHECK(ctrl.getConfig().biome == TB_Generic);
		CHECK(ctrl.resolveShaderRegister() == 8u);

		// Re-enable with valid strength to test per-call sanitization
		TerrainBlendConfig cfg;
		cfg.enabled = true;
		cfg.blendHeightM = 1.0f;
		cfg.contrast = 1.0f;
		cfg.strength = 1.0f;
		ctrl.setConfig(cfg);

		CHECK(ctrl.computeSkirtBlendWeight(nanF, 0.0f, 1.0f, 0.5f, 1.0f) == 0.0f);
		CHECK(ctrl.computeSkirtBlendWeight(0.0f, infF, 1.0f, 0.5f, 1.0f) == 0.0f);
		CHECK(ctrl.computeSkirtBlendWeight(0.0f, negInfF, 1.0f, 0.5f, 1.0f) == 0.0f);
		CHECK(ctrl.computeSkirtBlendWeight(0.5f, 0.0f, -1.0f, 0.5f, 1.0f) == 0.0f);
		CHECK(ctrl.computeSkirtBlendWeight(0.5f, 0.0f, 0.0f, 0.5f, 1.0f) == 0.0f);
		CHECK(ctrl.computeSkirtBlendWeight(0.5f, 0.0f, nanF, 0.5f, 1.0f) == 0.0f);
		CHECK(ctrl.computeSkirtBlendWeight(0.5f, 0.0f, infF, 0.5f, 1.0f) == 0.0f);

		// NaN noise falls back to neutral 0.5; NaN/negative contrast falls back to 1.0
		const float sanitizedMid = ctrl.computeSkirtBlendWeight(0.5f, 0.0f, 1.0f, nanF, nanF);
		CHECK(nearEq(sanitizedMid, 0.5f, 1.0e-5f));
		const float sanitizedNegC = ctrl.computeSkirtBlendWeight(0.5f, 0.0f, 1.0f, infF, -3.0f);
		CHECK(nearEq(sanitizedNegC, 0.5f, 1.0e-5f));

		// SurfaceSample with NaN/Inf albedo, zero/NaN normal, and out-of-range roughness
		const SurfaceSample badProp(nanF, 2.0f, -1.0f, 0.0f, 0.0f, 0.0f, nanF);
		const SurfaceSample badGround(infF, negInfF, 0.5f, nanF, infF, 0.0f, 5.0f);
		const SurfaceSample out = ctrl.blendSurfaceSample(badProp, badGround, 0.5f, TB_RoriMud);
		CHECK(isFiniteF(out.albedo[0]) && out.albedo[0] >= 0.0f && out.albedo[0] <= 1.0f);
		CHECK(isFiniteF(out.albedo[1]) && out.albedo[1] >= 0.0f && out.albedo[1] <= 1.0f);
		CHECK(isFiniteF(out.albedo[2]) && out.albedo[2] >= 0.0f && out.albedo[2] <= 1.0f);
		CHECK(nearEq(normalLen(out), 1.0f, 1.0e-5f));
		CHECK(isFiniteF(out.roughness) && out.roughness >= 0.0f && out.roughness <= 1.0f);
		CHECK(ctrl.blendSurfaceSample(badProp, badGround, nanF, TB_RoriMud).normal[1] == 1.0f);
	}

	void testZeroHeapAllocations()
	{
		g_allocCount = 0;
		g_trackAllocs = true;

		TerrainBlendConfig cfg;
		cfg.enabled = true;
		cfg.blendHeightM = 1.5f;
		cfg.contrast = 2.0f;
		cfg.strength = 0.8f;
		cfg.biome = TB_NabooGrass;
		TerrainBlendController ctrl(cfg);

		const SurfaceSample prop(0.4f, 0.4f, 0.4f, 0.0f, 0.5f, 0.866f, 0.6f);
		const SurfaceSample ground(0.3f, 0.5f, 0.2f, 0.0f, 1.0f, 0.0f, 0.8f);
		D3d9TerrainBlendConstants packed;
		float rawRegs[2][4];
		float acc = 0.0f;

		for (int i = 0; i < 64; ++i)
		{
			const float y = static_cast<float>(i) * 0.05f;
			const float w = ctrl.computeSkirtBlendWeight(y, 0.0f, 0.4f);
			const SurfaceSample s = ctrl.blendSurfaceSample(prop, ground, w);
			ctrl.packD3d9ConstantC8Plus(packed);
			(void)ctrl.packD3d9ConstantC8Plus(rawRegs, 8);
			acc += w + s.albedo[0] + packed.reg[0][3] + rawRegs[1][1];
		}

		g_trackAllocs = false;
		CHECK(g_allocCount == 0);
		CHECK(isFiniteF(acc));
	}
} // anonymous namespace

int main()
{
	testKillSwitchDefault();
	testInteriorSuppression();
	testSkirtBlendWeightCurve();
	testBiomeSurfaceBlending();
	testShaderConstantPackingC8Plus();
	testSanitization();
	testZeroHeapAllocations();

	if (g_checksFailed != 0)
	{
		std::fprintf(stderr, "FAILED: %d / %d checks failed.\n", g_checksFailed, g_checksRun);
		return 1;
	}

	std::printf("PASS: All %d TerrainBlendController checks passed (0 heap allocations).\n", g_checksRun);
	return 0;
}
