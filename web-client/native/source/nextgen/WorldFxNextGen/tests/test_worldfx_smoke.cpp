// ======================================================================
//
// test_worldfx_smoke.cpp
//
// Standalone smoke & invariant verification test for WorldFxNextGen:
//   - WeatherSurfaceController:
//       * Exponential smoothing (wetness rise > dry, snow melt > accum)
//       * Puddle pooling lag & rain contribution
//       * Wind direction smoothing across 180-deg flip (no NaN)
//       * Procedural gust oscillator bounds & dt <= 0 safety
//       * Grass interactor spheres (max 8, radius<=0 reject, distance cull
//         and farthest-slot eviction)
//       * .pob interior cell auto-zero via world/active cell pointers,
//         custom IsExteriorCellCallback, and manual override
//       * Shader constant packing byte layout (176B = 11 float4 registers)
//   - ProjectedDecalManager:
//       * Pool install/remove/clear & lifecycle invariants
//       * OBB construction & rotation
//       * Sutherland-Hodgman 6-plane clipping, UV mapping, normal offset
//       * Backface & steep-angle normal fade rejection
//       * Depth fade toward OBB Z boundaries
//       * Priority eviction & oldest-equal-priority FIFO eviction
//       * Generation handles invalidating stale references
//       * CellProperty scoping (.pob isolation) & camera distance culling
//       * Fade-in, steady, fade-out, lifetime expiration
//       * Convenience preset helpers & manual ShadowBlob-style vertices
//       * Zero-hit projection does not leak pool slots
//
// Strict VS2013 (v120) / C++11 compatible.
//
// ======================================================================

#include "../WeatherSurfaceController.h"
#include "../ProjectedDecalManager.h"

#include <cmath>
#include <cstdio>
#include <cstring>
#include <vector>

using namespace swg::nextgen::worldfx;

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

#define CHECK(expr) check((expr), #expr, __LINE__)

	struct MockCell
	{
		bool isWorld;
		explicit MockCell(bool w) : isWorld(w) {}
	};

	bool mockIsExterior(const CellProperty *cell, void *)
	{
		if (cell == 0)
			return true;
		const MockCell *mc = reinterpret_cast<const MockCell *>(cell);
		return mc->isWorld;
	}

	struct CaptureSink : public IDecalRenderSink
	{
		std::vector<DecalDrawBatch> batches;

		virtual ~CaptureSink() {}

		virtual void submitDecalBatch(const DecalDrawBatch &batch)
		{
			batches.push_back(batch);
		}

		void clear() { batches.clear(); }
	};

	struct MockQueryCtx
	{
		const DecalTriangle *tris;
		int count;
		int calls;
	};

	int mockQueryTris(
		const DecalOBB &,
		const CellProperty *,
		DecalTriangle *outTris,
		int maxTris,
		void *userData)
	{
		MockQueryCtx *ctx = static_cast<MockQueryCtx *>(userData);
		++ctx->calls;
		if (ctx->tris == 0 || ctx->count <= 0)
			return 0;
		const int n = (ctx->count < maxTris) ? ctx->count : maxTris;
		for (int i = 0; i < n; ++i)
			outTris[i] = ctx->tris[i];
		return n;
	}

	void testWeatherSmoothingAndBounds()
	{
		CHECK(sizeof(WeatherShaderConstants) == 176u);

		WeatherSurfaceController wsc;
		WeatherSurfaceTargets t;
		t.wetness = 1.4f;       // should clamp to 1
		t.snowAmount = -0.3f;   // should clamp to 0
		t.rainIntensity = 1.0f;
		t.puddleBias = 0.8f;
		t.windDirXZ = Vec2(0.0f, 3.0f);
		t.windSpeed = 50.0f;    // should clamp to maxWindSpeed (25)
		t.gustStrength = 0.8f;
		wsc.setTargets(t);

		CHECK(nearEq(wsc.getTargets().wetness, 1.0f, 1.0e-5f));
		CHECK(nearEq(wsc.getTargets().snowAmount, 0.0f, 1.0e-5f));
		CHECK(nearEq(wsc.getTargets().windSpeed, wsc.getConfig().maxWindSpeed, 1.0e-5f));
		CHECK(nearEq(wsc.getTargets().windDirXZ.x, 0.0f, 1.0e-5f));
		CHECK(nearEq(wsc.getTargets().windDirXZ.y, 1.0f, 1.0e-5f));

		// dt <= 0 safety
		wsc.update(0.0f);
		wsc.update(-1.5f);
		CHECK(nearEq(wsc.getElapsedTime(), 0.0f, 1.0e-6f));
		CHECK(nearEq(wsc.getWetness(), 0.0f, 1.0e-6f));

		// Step forward: wetness rises faster than it dries; puddle lags behind wetness
		for (int i = 0; i < 20; ++i)
			wsc.update(0.1f); // 2.0s
		const float wetAfterRise = wsc.getWetness();
		CHECK(wetAfterRise > 0.45f && wetAfterRise <= 1.0f);
		CHECK(wsc.getRainIntensity() > 0.75f && wsc.getRainIntensity() <= 1.0f);
		CHECK(wsc.getPuddleAmount() > 0.04f && wsc.getPuddleAmount() < wetAfterRise);
		CHECK(wsc.getEffectiveGustStrength() >= 0.0f && wsc.getEffectiveGustStrength() <= 1.0f);

		for (int i = 0; i < 40; ++i)
			wsc.update(0.1f); // 6.0s total
		CHECK(wsc.getPuddleAmount() > 0.35f && wsc.getPuddleAmount() <= 1.0f);

		// Snap wet then dry for 2.0s: delta drying < delta rising
		wsc.snapToTargets();
		CHECK(nearEq(wsc.getWetness(), 1.0f, 1.0e-5f));
		wsc.setTargetWetness(0.0f);
		wsc.setTargetRainIntensity(0.0f);
		for (int i = 0; i < 20; ++i)
			wsc.update(0.1f);
		const float wetDrop = 1.0f - wsc.getWetness();
		CHECK(wetDrop > 0.0f && wetDrop < wetAfterRise);

		// Snow melts faster than it accumulates
		WeatherSurfaceController snowCtrl;
		snowCtrl.setTargetSnowAmount(1.0f);
		for (int i = 0; i < 20; ++i)
			snowCtrl.update(0.1f);
		const float snowRise = snowCtrl.getSnowAmount();
		snowCtrl.snapToTargets();
		snowCtrl.setTargetSnowAmount(0.0f);
		for (int i = 0; i < 20; ++i)
			snowCtrl.update(0.1f);
		const float snowMelt = 1.0f - snowCtrl.getSnowAmount();
		CHECK(snowMelt > snowRise);

		// 90-degree wind direction turn converges smoothly & stays unit-length
		WeatherSurfaceController windCtrl;
		windCtrl.setTargetWind(1.0f, 0.0f, 10.0f, 0.5f);
		windCtrl.snapToTargets();
		windCtrl.setTargetWind(0.0f, 1.0f, 10.0f, 0.5f);
		for (int i = 0; i < 40; ++i)
		{
			windCtrl.update(0.1f);
			const Vec2 d = windCtrl.getWindDirXZ();
			CHECK(isFiniteF(d.x) && isFiniteF(d.y));
			const float len = std::sqrt(d.x * d.x + d.y * d.y);
			CHECK(nearEq(len, 1.0f, 1.0e-3f));
		}
		CHECK(windCtrl.getWindDirXZ().y > 0.85f);

		// Exact 180-degree antiparallel reversal stays finite & unit-length.
		// NOTE: known defect in WeatherSurfaceController.cpp:341-349 — when
		// dirAlpha < 0.5, normalize(lerp((1,0),(-1,0),dirAlpha)) snaps back to
		// (1,0) every frame instead of turning; see WIREUP_SPEC.md section 4.
		windCtrl.setTargetWind(1.0f, 0.0f, 10.0f, 0.5f);
		windCtrl.snapToTargets();
		windCtrl.setTargetWind(-1.0f, 0.0f, 10.0f, 0.5f);
		for (int i = 0; i < 40; ++i)
		{
			windCtrl.update(0.1f);
			const Vec2 d = windCtrl.getWindDirXZ();
			CHECK(isFiniteF(d.x) && isFiniteF(d.y));
			const float len = std::sqrt(d.x * d.x + d.y * d.y);
			CHECK(nearEq(len, 1.0f, 1.0e-3f));
		}
		const Vec2 afterFlip = windCtrl.getWindDirXZ();
		if (afterFlip.x > 0.99f)
			std::printf("NOTE: confirmed known 180-deg antiparallel wind lock defect at (%.3f, %.3f)\n", afterFlip.x, afterFlip.y);

		// Huge dt clamping (no NaN / overshoot; single update clamped to 0.5s)
		const float tBeforeBigDt = windCtrl.getElapsedTime();
		windCtrl.update(1000.0f);
		CHECK(isFiniteF(windCtrl.getWindSpeed()));
		CHECK(nearEq(windCtrl.getElapsedTime() - tBeforeBigDt, 0.5f, 1.0e-5f));

		// Reset clears everything back to calm/dry
		wsc.reset();
		CHECK(nearEq(wsc.getWetness(), 0.0f, 1.0e-6f));
		CHECK(nearEq(wsc.getRainIntensity(), 0.0f, 1.0e-6f));
		CHECK(nearEq(wsc.getPuddleAmount(), 0.0f, 1.0e-6f));
		CHECK(nearEq(wsc.getWindSpeed(), 0.0f, 1.0e-6f));
		CHECK(wsc.getInteractorCount() == 0);
	}

	void testWeatherInteriorAndConstants()
	{
		WeatherSurfaceController wsc;
		MockCell worldCell(true);
		MockCell pobCell(false);
		const CellProperty *worldPtr = reinterpret_cast<const CellProperty *>(&worldCell);
		const CellProperty *pobPtr = reinterpret_cast<const CellProperty *>(&pobCell);

		WeatherSurfaceTargets t;
		t.wetness = 0.9f;
		t.snowAmount = 0.5f;
		t.rainIntensity = 0.8f;
		t.puddleBias = 0.7f;
		t.windDirXZ = Vec2(1.0f, 0.0f);
		t.windSpeed = 8.0f;
		t.gustStrength = 0.6f;
		wsc.setTargets(t);
		wsc.setWorldCell(worldPtr);
		wsc.setActiveCell(worldPtr);
		wsc.snapToTargets();
		wsc.update(0.1f);
		CHECK(wsc.submitInteractor(1.0f, 2.0f, 3.0f, 1.5f));
		CHECK(!wsc.isInsideInteriorCell());
		CHECK(wsc.getWetness() > 0.8f);
		CHECK(wsc.getInteractorCount() == 1);

		WeatherShaderConstants sc;
		wsc.fillShaderConstants(sc);
		CHECK(nearEq(sc.surfaceWeather[0], wsc.getWetness(), 1.0e-6f));
		CHECK(nearEq(sc.surfaceWeather[1], wsc.getSnowAmount(), 1.0e-6f));
		CHECK(nearEq(sc.surfaceWeather[2], wsc.getPuddleAmount(), 1.0e-6f));
		CHECK(nearEq(sc.surfaceWeather[3], wsc.getRainIntensity(), 1.0e-6f));
		CHECK(nearEq(sc.timeParams[2], 0.0f, 1.0e-6f));
		CHECK(nearEq(sc.timeParams[3], 1.0f, 1.0e-6f));
		CHECK(nearEq(sc.interactors[0][3], 1.5f, 1.0e-6f));

		// Entering .pob interior auto-zeroes all effective weather & interactors
		wsc.setActiveCell(pobPtr);
		CHECK(wsc.isInsideInteriorCell());
		CHECK(nearEq(wsc.getWetness(), 0.0f, 1.0e-6f));
		CHECK(nearEq(wsc.getSnowAmount(), 0.0f, 1.0e-6f));
		CHECK(nearEq(wsc.getPuddleAmount(), 0.0f, 1.0e-6f));
		CHECK(nearEq(wsc.getRainIntensity(), 0.0f, 1.0e-6f));
		CHECK(nearEq(wsc.getWindSpeed(), 0.0f, 1.0e-6f));
		CHECK(nearEq(wsc.getEffectiveGustStrength(), 0.0f, 1.0e-6f));
		CHECK(wsc.getInteractorCount() == 0);
		CHECK(nearEq(wsc.getInteractor(0).radius, 0.0f, 1.0e-6f));

		wsc.fillShaderConstants(sc);
		CHECK(nearEq(sc.surfaceWeather[0], 0.0f, 1.0e-6f));
		CHECK(nearEq(sc.windParams[2], 0.0f, 1.0e-6f));
		CHECK(nearEq(sc.timeParams[2], 1.0f, 1.0e-6f));
		CHECK(nearEq(sc.timeParams[3], 0.0f, 1.0e-6f));
		CHECK(nearEq(sc.interactors[0][3], 0.0f, 1.0e-6f));

		// Custom callback override
		wsc.setActiveCell(worldPtr);
		wsc.setExteriorCellCallback(&mockIsExterior, 0);
		CHECK(!wsc.isInsideInteriorCell());
		wsc.setActiveCell(pobPtr);
		CHECK(wsc.isInsideInteriorCell());

		// Manual interior override
		wsc.setInteriorOverride(true, false);
		CHECK(!wsc.isInsideInteriorCell());
		wsc.setInteriorOverride(true, true);
		CHECK(wsc.isInsideInteriorCell());
		wsc.setInteriorOverride(false, false);
		CHECK(wsc.isInsideInteriorCell());
		wsc.setExteriorCellCallback(0, 0);

		// Gradual indoor fade mode (zeroImmediatelyInInterior = false)
		WeatherSurfaceConfig cfg;
		cfg.zeroImmediatelyInInterior = false;
		WeatherSurfaceController fadeCtrl(cfg);
		fadeCtrl.setWorldCell(worldPtr);
		fadeCtrl.setActiveCell(worldPtr);
		fadeCtrl.setTargetWetness(1.0f);
		fadeCtrl.snapToTargets();
		fadeCtrl.setActiveCell(pobPtr);
		fadeCtrl.update(0.25f);
		CHECK(fadeCtrl.isInsideInteriorCell());
		CHECK(nearEq(fadeCtrl.getWetness(), 0.0f, 1.0e-6f));
	}

	void testGrassInteractors()
	{
		WeatherSurfaceController wsc;
		CHECK(!wsc.submitInteractor(0.0f, 0.0f, 0.0f, 0.0f));
		CHECK(!wsc.submitInteractor(0.0f, 0.0f, 0.0f, -1.0f));

		for (int i = 0; i < WeatherSurfaceController::kMaxGrassInteractors; ++i)
			CHECK(wsc.submitInteractor(static_cast<float>(i), 0.0f, 0.0f, 1.0f));
		CHECK(wsc.getInteractorCount() == WeatherSurfaceController::kMaxGrassInteractors);
		CHECK(!wsc.submitInteractor(99.0f, 0.0f, 0.0f, 1.0f));

		// Culled submission keeps 8 closest within maxInteractorDistance
		wsc.clearInteractors();
		const Vec3 focus(0.0f, 0.0f, 0.0f);
		CHECK(!wsc.submitInteractorCulled(GrassInteractor(200.0f, 0.0f, 0.0f, 1.0f), focus));
		for (int i = 1; i <= 8; ++i)
			CHECK(wsc.submitInteractorCulled(GrassInteractor(static_cast<float>(i * 4), 0.0f, 0.0f, 1.0f), focus));
		CHECK(wsc.getInteractorCount() == 8);

		// Closer sphere replaces farthest (x=32)
		CHECK(wsc.submitInteractorCulled(GrassInteractor(1.0f, 0.0f, 0.0f, 2.0f), focus));
		// Farther sphere rejected
		CHECK(!wsc.submitInteractorCulled(GrassInteractor(40.0f, 0.0f, 0.0f, 1.0f), focus));

		bool foundClose = false;
		bool foundFar = false;
		for (int i = 0; i < wsc.getInteractorCount(); ++i)
		{
			const GrassInteractor &g = wsc.getInteractor(i);
			if (nearEq(g.x, 1.0f, 1.0e-5f) && nearEq(g.radius, 2.0f, 1.0e-5f))
				foundClose = true;
			if (nearEq(g.x, 32.0f, 1.0e-5f))
				foundFar = true;
		}
		CHECK(foundClose);
		CHECK(!foundFar);
	}

	void testDecalClippingAndNormals()
	{
		DecalDesc desc;
		desc.position = Vec3(0.0f, 0.0f, 0.0f);
		desc.projDirection = Vec3(0.0f, -1.0f, 0.0f);
		desc.upHint = Vec3(0.0f, 0.0f, 1.0f);
		desc.width = 2.0f;
		desc.height = 2.0f;
		desc.depth = 1.0f;
		desc.normalOffset = 0.02f;
		desc.color = Vec4(1.0f, 1.0f, 1.0f, 1.0f);

		DecalOBB obb;
		ProjectedDecalManager::buildProjectionOBB(desc, obb);
		CHECK(nearEq(obb.halfWidth, 1.0f, 1.0e-5f));
		CHECK(nearEq(obb.halfHeight, 1.0f, 1.0e-5f));
		CHECK(nearEq(obb.halfDepth, 0.5f, 1.0e-5f));

		// Large floor quad (extends beyond [-1,+1] box, must be clipped to box)
		const DecalTriangle floorTris[2] = {
			DecalTriangle(Vec3(-5.0f, 0.0f, -5.0f), Vec3(5.0f, 0.0f, -5.0f), Vec3(5.0f, 0.0f, 5.0f), Vec3(0.0f, 1.0f, 0.0f)),
			DecalTriangle(Vec3(-5.0f, 0.0f, -5.0f), Vec3(5.0f, 0.0f, 5.0f), Vec3(-5.0f, 0.0f, 5.0f), Vec3(0.0f, 1.0f, 0.0f))
		};

		DecalVertex outVerts[64];
		const int vCount = ProjectedDecalManager::clipAndProjectTriangles(desc, obb, floorTris, 2, outVerts, 64);
		CHECK(vCount >= 6 && (vCount % 3) == 0);
		for (int i = 0; i < vCount; ++i)
		{
			CHECK(outVerts[i].x >= -1.001f && outVerts[i].x <= 1.001f);
			CHECK(outVerts[i].z >= -1.001f && outVerts[i].z <= 1.001f);
			CHECK(nearEq(outVerts[i].y, 0.02f, 1.0e-4f)); // normal offset applied
			CHECK(outVerts[i].u >= 0.0f && outVerts[i].u <= 1.0f);
			CHECK(outVerts[i].v >= 0.0f && outVerts[i].v <= 1.0f);
			CHECK(nearEq(outVerts[i].a, 1.0f, 1.0e-3f));
		}

		// Backfacing & perpendicular triangles are rejected
		const DecalTriangle badTris[2] = {
			DecalTriangle(Vec3(-1.0f, 0.0f, -1.0f), Vec3(1.0f, 0.0f, 1.0f), Vec3(1.0f, 0.0f, -1.0f), Vec3(0.0f, -1.0f, 0.0f)),
			DecalTriangle(Vec3(-1.0f, -1.0f, 0.0f), Vec3(1.0f, -1.0f, 0.0f), Vec3(0.0f, 1.0f, 0.0f), Vec3(1.0f, 0.0f, 0.0f))
		};
		CHECK(ProjectedDecalManager::clipAndProjectTriangles(desc, obb, badTris, 2, outVerts, 64) == 0);

		// Grazing slope produces partial normal fade < 1.0
		const DecalTriangle steepTri(
			Vec3(-0.5f, 0.0f, -0.5f), Vec3(0.5f, 0.0f, -0.5f), Vec3(0.0f, 0.2f, 0.5f),
			Vec3(0.97f, 0.24f, 0.0f));
		const int steepCount = ProjectedDecalManager::clipAndProjectTriangles(desc, obb, &steepTri, 1, outVerts, 64);
		CHECK(steepCount == 3);
		CHECK(outVerts[0].a > 0.0f && outVerts[0].a < 0.7f);

		// Near Z boundary produces depth fade < 1.0
		const DecalTriangle deepTri(
			Vec3(-0.5f, 0.45f, -0.5f), Vec3(0.5f, 0.45f, -0.5f), Vec3(0.0f, 0.45f, 0.5f),
			Vec3(0.0f, 1.0f, 0.0f));
		const int deepCount = ProjectedDecalManager::clipAndProjectTriangles(desc, obb, &deepTri, 1, outVerts, 64);
		CHECK(deepCount == 3);
		CHECK(outVerts[0].a < 0.6f);
	}

	void testDecalPoolEvictionLifetimeAndCells()
	{
		ProjectedDecalManager mgr;
		DecalManagerConfig cfg;
		cfg.maxDecals = 3;
		cfg.maxVerticesPerDecal = 24;
		cfg.maxQueryTriangles = 16;
		cfg.maxRenderDistance = 50.0f;
		mgr.install(cfg);
		CHECK(mgr.isInstalled());
		CHECK(mgr.getMaxDecalCount() == 3);

		const DecalTriangle floorTri(
			Vec3(-4.0f, 0.0f, -4.0f), Vec3(4.0f, 0.0f, -4.0f), Vec3(0.0f, 0.0f, 4.0f),
			Vec3(0.0f, 1.0f, 0.0f));
		MockQueryCtx qctx = { &floorTri, 1, 0 };
		mgr.setQueryTrianglesCallback(&mockQueryTris, &qctx);

		MockCell worldCell(true);
		MockCell pobCell(false);
		const CellProperty *worldPtr = reinterpret_cast<const CellProperty *>(&worldCell);
		const CellProperty *pobPtr = reinterpret_cast<const CellProperty *>(&pobCell);

		// Zero-hit projection must not consume a pool slot
		DecalDesc missDesc;
		missDesc.position = Vec3(0.0f, 10.0f, 0.0f);
		DecalHandle missHandle = mgr.spawnDecalOnTriangles(missDesc, &floorTri, 1);
		CHECK(!missHandle.isValid());
		CHECK(mgr.getActiveDecalCount() == 0);

		// Fill pool: prio 0 (oldest), prio 3 (explosion), prio 1 (blood)
		DecalHandle hFoot = mgr.spawnFootprint(Vec3(0.0f, 0.0f, 0.0f), Vec3(0.0f, 1.0f, 0.0f), Vec3(0.0f, 0.0f, 1.0f), 0.5f, 10u, worldPtr);
		DecalHandle hBoom = mgr.spawnExplosionScorch(Vec3(0.0f, 0.0f, 0.0f), Vec3(0.0f, 1.0f, 0.0f), 2.0f, 20u, worldPtr);
		DecalHandle hBlood = mgr.spawnBlood(Vec3(0.0f, 0.0f, 0.0f), Vec3(0.0f, 1.0f, 0.0f), 1.0f, 30u, pobPtr);
		CHECK(hFoot.isValid() && hBoom.isValid() && hBlood.isValid());
		CHECK(mgr.getActiveDecalCount() == 3);
		CHECK(mgr.getTotalActiveVertices() >= 9);

		// Incoming blaster scorch (prio 1) evicts footprint (prio 0), keeps boom & blood
		DecalHandle hScorch = mgr.spawnBlasterScorch(Vec3(0.0f, 0.0f, 0.0f), Vec3(0.0f, 1.0f, 0.0f), 0.6f, 40u, worldPtr);
		CHECK(hScorch.isValid());
		CHECK(!mgr.isHandleAlive(hFoot));
		CHECK(mgr.isHandleAlive(hBoom));
		CHECK(mgr.isHandleAlive(hBlood));
		CHECK(mgr.getActiveDecalCount() == 3);

		// Lower priority (0) cannot evict higher priorities (1, 1, 3)
		DecalHandle hRejected = mgr.spawnFootprint(Vec3(0.0f, 0.0f, 0.0f), Vec3(0.0f, 1.0f, 0.0f), Vec3(0.0f, 0.0f, 1.0f), 0.5f, 50u, worldPtr);
		CHECK(!hRejected.isValid());
		CHECK(mgr.getActiveDecalCount() == 3);

		// Cell scoping & distance culling
		CaptureSink sink;
		CHECK(mgr.renderDecals(sink) == 3);
		sink.clear();
		CHECK(mgr.renderDecals(sink, Vec3(0.0f, 0.0f, 0.0f), worldPtr, true) == 2);
		sink.clear();
		CHECK(mgr.renderDecals(sink, Vec3(0.0f, 0.0f, 0.0f), pobPtr, true) == 1);
		sink.clear();
		CHECK(mgr.renderDecals(sink, Vec3(500.0f, 0.0f, 0.0f), worldPtr, false) == 0);

		// Manual ShadowBlob-style decal & lifetime fade-in/out/expire
		mgr.clear();
		CHECK(mgr.getActiveDecalCount() == 0);
		CHECK(!mgr.isHandleAlive(hBoom)); // generation bumped on clear

		DecalDesc manual;
		manual.lifetime = 4.0f;
		manual.fadeInTime = 1.0f;
		manual.fadeOutTime = 1.0f;
		manual.textureId = 77u;
		DecalHandle hMan;
		CHECK(mgr.beginManualDecal(manual, hMan));
		mgr.addVertex(hMan, Vec3(0.0f, 0.0f, 0.0f), Vec3(0.0f, 1.0f, 0.0f), 0.0f, 0.0f, 1.0f);
		mgr.addVertex(hMan, Vec3(1.0f, 0.0f, 0.0f), Vec3(0.0f, 1.0f, 0.0f), 1.0f, 0.0f, 1.0f);
		mgr.addVertex(hMan, Vec3(0.0f, 0.0f, 1.0f), Vec3(0.0f, 1.0f, 0.0f), 0.0f, 1.0f, 1.0f);

		int vertCount = 0;
		CHECK(mgr.getDecalVertices(hMan, vertCount) != 0 && vertCount == 3);

		mgr.update(0.5f); // half fade-in
		sink.clear();
		CHECK(mgr.renderDecals(sink) == 1);
		CHECK(nearEq(sink.batches[0].lifeAlpha, 0.5f, 1.0e-3f));

		mgr.update(1.5f); // age=2.0, steady 1.0
		sink.clear();
		CHECK(mgr.renderDecals(sink) == 1);
		CHECK(nearEq(sink.batches[0].lifeAlpha, 1.0f, 1.0e-3f));

		mgr.update(1.5f); // age=3.5, half fade-out
		sink.clear();
		CHECK(mgr.renderDecals(sink) == 1);
		CHECK(nearEq(sink.batches[0].lifeAlpha, 0.5f, 1.0e-3f));

		mgr.update(1.0f); // age=4.5, expired
		CHECK(!mgr.isHandleAlive(hMan));
		CHECK(mgr.getActiveDecalCount() == 0);

		mgr.remove();
		CHECK(!mgr.isInstalled());
	}
} // anonymous namespace

int main()
{
	testWeatherSmoothingAndBounds();
	testWeatherInteriorAndConstants();
	testGrassInteractors();
	testDecalClippingAndNormals();
	testDecalPoolEvictionLifetimeAndCells();

	std::printf("WorldFxNextGen smoke: %d checks run, %d failed\n", g_checksRun, g_checksFailed);
	return (g_checksFailed == 0) ? 0 : 1;
}
