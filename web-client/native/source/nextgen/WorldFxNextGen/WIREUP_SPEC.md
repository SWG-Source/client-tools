# WorldFxNextGen Engine Wire-Up Specification

> Status: Read-only spec (zero engine edits applied in this pass).
> Guard convention: Matches existing Wave 3 hook style in `ClientEffect.cpp` (`#ifdef SWG_NEXTGEN_WORLDFX_LINKED`).
> Config flags: `swg::nextgen::EnvironmentWaterConfig` (`src/nextgen/NextGenConfig/NextGenConfig.h:240-243`):
> `wetness`, `snowAccumulation`, `enableFoliageWind`, `enableProjectedDecals` (all default `false`).

## 1. HLSL Constant Buffer & Register Alignment

> SWG ABI note: Pixel shaders reserve `c0..c7` (`PSCR_userConstant = 8`; W4-23 shifted all 5 `worldfx/*.hlsl` pixel shaders by `+8`).
> Vertex shaders reserve `c0..c67` (`VSCR_MAX = 68`; `foliage_wind_vs30.hlsl` places `WeatherShaderConstants` at `c72..c82`).

`swg::nextgen::worldfx::WeatherShaderConstants` (`WeatherSurfaceController.h:163-173`) is **176 bytes** (11 `float4` registers, zero padding):

| Struct field | Offset | Size | `foliage_wind_vs30.hlsl` | `pbr_pom_triplanar_ps30.hlsl` | `terrain_antitile_ps30.hlsl` | `foliage_translucency_ps30.hlsl` | `decal_overlay_ps30.hlsl` |
|---|---:|---:|---|---|---|---|---|
| `surfaceWeather[4]` | 0 | 16 | `c72` (L30) | `c13` (L35) | `c13` (L39) | `c13` (L27) | `c13` (L29) |
| `windParams[4]` | 16 | 16 | `c73` (L31) | `c14` (L36)* | — | — | — |
| `timeParams[4]` | 32 | 16 | `c74` (L32) | `c15` (L37) | `c14` (L40)* | — | — |
| `interactors[8][4]` | 48 | 128 | `c75..c82` (L33) | — | — | — | — |

\* `pbr_pom_triplanar_ps30.hlsl:36` (`gWindParams`, `c14`) and `terrain_antitile_ps30.hlsl:40` (`gTimeParams`, `c14`) are declared to preserve block alignment / spacing parity (currently unused/stripped by `fxc /O3`). Uploading the contiguous 3-register block `c13..c15` for `pbr_pom_triplanar_ps30.hlsl` and `c13` (+ optional `c14`) for `terrain_antitile_ps30.hlsl` stays aligned.

Upload helper (D3D9):
```cpp
swg::nextgen::worldfx::WeatherShaderConstants wc;
g_weatherController.fillShaderConstants(wc);
// foliage_wind_vs30.hlsl: c72..c82 (11 float4 registers, above VSCR_MAX=68)
device->SetVertexShaderConstantF(72, wc.surfaceWeather, 11);
// pbr_pom_triplanar_ps30.hlsl: c13..c15 (3 float4 registers; PSCR_userConstant + 5)
device->SetPixelShaderConstantF(13, wc.surfaceWeather, 3);
// terrain_antitile_ps30.hlsl: c13..c14 (2 float4 registers; c14 reserved for gTimeParams parity)
device->SetPixelShaderConstantF(13, wc.surfaceWeather, 1);
device->SetPixelShaderConstantF(14, wc.timeParams, 1);
// foliage_translucency_ps30.hlsl / decal_overlay_ps30.hlsl: c13 (1 float4 register)
device->SetPixelShaderConstantF(13, wc.surfaceWeather, 1);
```

Decal batch constants for `decal_overlay_ps30.hlsl:29-35` (base lighting globals occupy `c8..c12`):
- `c13`: `wc.surfaceWeather` (wetness/snow/puddle/rain)
- `c14`: `(batch.forward.x, batch.forward.y, batch.forward.z, invScreenHeight)`
- `c15`: `(batch.normalFadeStart, batch.normalFadeEnd, batch.lifeAlpha, softDepthScale)`
- `c16`: `(static_cast<float>(batch.blendMode), useNormalMap, emissiveBoost, srgbDecode)`
- `c17`: `(near*far, far-near, farPlane, softDepthEnabled)`

Soft particle constants for `soft_particle_ps30.hlsl:23-26` (no `WeatherShaderConstants` block):
- `c8`: `gProjParams` `(invW, invH, near*far, far-near)`
- `c9`: `gDepthFade` `(invSoftDist, nearFadeStart, farPlane, nearFadeRange)`
- `c10`: `gFlipbookParams` `(cols, rows, loopFlag, flowStrength)`
- `c11`: `gBlendParams` `(blendMode, brightness, linearizeSrgb, softEnabled)`

---

## 2. Exact Engine Hook Points (Verified Line Numbers)

Repository root: `${SWG_NEXTGEN}/`

| File | Symbol / Lines | Role |
|---|---|---|
| `src/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp` | `GroundScene::init` (L690-694) | Install `ProjectedDecalManager`, reset `WeatherSurfaceController` |
| `src/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp` | `GroundScene::~GroundScene` (L1126-1130) | Remove `ProjectedDecalManager`, reset `WeatherSurfaceController` |
| `src/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp` | `GroundScene::update` (L1918-1940, L2003-2015) | Poll wind, auto-zero interior `.pob`, submit grass interactors, update weather & decals |
| `src/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp` | `GroundScene::draw` (L2338-2348) | Emit `ProjectedDecalManager::renderDecals(...)` after `ClientWorld::draw()` |
| `src/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp` | `GroundScene::receiveMessage` (L2835-2848) | Forward `ServerWeatherMessage` wind & weather index into targets |
| `src/engine/client/library/clientTerrain/src/shared/appearance/GroundEnvironment.cpp` | `GroundEnvironment::setWeatherIndex` (L583-586) | Map `weatherIndex` to wetness / rain / snow / puddleBias targets |
| `src/engine/client/library/clientTerrain/src/shared/appearance/GroundEnvironment.cpp` | `GroundEnvironment::apply` (L1109, L1214-1216) | Forward interpolated `windScale` |
| `src/engine/client/library/clientTerrain/src/shared/appearance/GroundEnvironment.cpp` | `GroundEnvironment::alter` (L1547-1565) | Detect interior `.pob` cell via `m_referenceObject->isInWorldCell()` |
| `src/engine/client/library/clientTerrain/src/shared/appearance/GroundEnvironment.cpp` | `GroundEnvironment::draw` (L1718-1726) | Optional shader constant upload alongside world-cell fog update |
| `src/engine/shared/library/sharedTerrain/src/shared/object/TerrainObject.cpp` | `TerrainObject::getHeight` (L268-281), `TerrainObject::collide` (L476-488) | Receiver height/normal sampling for decal triangle queries |
| `src/engine/shared/library/sharedTerrain/src/shared/object/TerrainObject.cpp` | `TerrainObject::preRender` / `postRender` (L529-539) | Bind/unbind `WeatherShaderConstants` around terrain/flora pass |
| `src/engine/shared/library/sharedTerrain/src/shared/object/TerrainObject.cpp` | `TerrainObject::addClearCollidableFloraObject` (L655-679) | Existing flora-clearing hook (do not replace; orthogonal to grass bend spheres) |
| `src/engine/client/library/clientObject/src/shared/object/ShadowBlobManager.cpp` | `ShadowBlobManager::renderShadowBlobs` (L344-373) | Model for `IDecalRenderSink` using `DynamicVertexBuffer` + `ShaderPrimitiveSorter` |
| `src/engine/client/library/clientObject/src/shared/object/ShadowBlobManager.cpp` | `ShadowBlobManager::update` (L385-388) | Reference tick site (keep decals ticked from `GroundScene::update`) |
| `src/engine/client/library/clientGame/src/shared/clientEffect/ClientEffect.cpp` | `PositionClientEffect::execute` (L161-194) | Spawn blaster scorch / explosion / footprint decals at `position_w` + `m_cell` |
| `src/engine/shared/library/sharedObject/src/shared/portal/CellProperty.cpp` | `CellProperty::getWorldCellProperty` (L308-311), `CellProperty::isWorldCell` (L532-535) | Read-only exterior/interior classification (**zero edits required**) |

> **Warning (`WeatherManager.cpp:42`):** Read-only inspection caught an existing SOE bug in
> `src/engine/client/library/clientTerrain/src/shared/weather/WeatherManager.cpp:42`:
> `if (!std::find(ms_weatherChangedFunctionList.end(), ms_weatherChangedFunctionList.begin(), weatherChangedFunction))`
> passes `(end, begin)` reversed and evaluates an iterator as bool. **Do not** register `WeatherSurfaceController`
> via `WeatherManager::addWeatherChangedFunction()`; poll `WeatherManager::getScaledWindVelocity_w()` in
> `GroundScene::update()` or forward directly in `GroundScene::receiveMessage(ServerWeatherMessage)` instead.

---

## 3. Minimal Copy-Paste Diffs

All diffs below are gated behind `#ifdef SWG_NEXTGEN_WORLDFX_LINKED` and reference a thin singleton accessor
(`WorldFxRuntime::weather()` returning `WeatherSurfaceController &` and `WorldFxRuntime::decals()` returning
`ProjectedDecalManager &`) owned by the Wave 3 integration layer.

### 3.1 `GroundScene.cpp` — Lifecycle, Weather Update, Interior Auto-Zero, Grass Interactors, Decal Draw

File: `src/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp`

```diff
--- a/src/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp
+++ b/src/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp
@@ -170,6 +170,11 @@
 #include "sharedTerrain/TerrainObject.h"
+#ifdef SWG_NEXTGEN_WORLDFX_LINKED
+#include "WorldFxNextGen/WeatherSurfaceController.h"
+#include "WorldFxNextGen/ProjectedDecalManager.h"
+#include "Wave3Integration/WorldFxNextGenWire.h"
+#endif
 
@@ -690,6 +695,12 @@
 	ClientWorld::install ();
 	RenderWorld::setDisableOcclusionCulling(strstr(terrainFilename, "space_") != 0);
 	AlterScheduler::setPostAlterHookFunction (CollisionWorld::update);
 	WeatherManager::addWeatherChangedFunction (ParticleEffectAppearance::setGlobalWind);
+#ifdef SWG_NEXTGEN_WORLDFX_LINKED
+	swg::nextgen::wave3::WorldFxNextGenWire::instance().onSceneInit(
+		strstr(terrainFilename, "space_") != 0,
+		CellProperty::getWorldCellProperty());
+#endif
 
@@ -1126,6 +1137,9 @@
 	//-- remove all systems
 	AlterScheduler::setPostAlterHookFunction (0);
 	ClientWorld::remove ();
 	WeatherManager::removeWeatherChangedFunction (ParticleEffectAppearance::setGlobalWind);
+#ifdef SWG_NEXTGEN_WORLDFX_LINKED
+	swg::nextgen::wave3::WorldFxNextGenWire::instance().onSceneShutdown();
+#endif
 
@@ -1935,6 +1949,29 @@
 	else
 	{
 		Vector const playerPosition = getPlayer()->getPosition_w();
 		snprintf(ms_playerPosition, sizeof(ms_playerPosition), "Player: %5.2f %5.2f %5.2f\n", playerPosition.x, playerPosition.y, playerPosition.z);
 		WorldSnapshot::update(getPlayer()->getParentCell(), playerPosition);
+#ifdef SWG_NEXTGEN_WORLDFX_LINKED
+		{
+			using namespace swg::nextgen::worldfx;
+			Camera const * const cam = getCurrentCamera();
+			CellProperty const * const activeCell = cam ? cam->getParentCell() : getPlayer()->getParentCell();
+			WeatherSurfaceController & wsc = swg::nextgen::wave3::WorldFxNextGenWire::instance().weather();
+			wsc.updateActiveCellFromSwg(activeCell); // auto-zeroes inside .pob interior cells
+
+			// Poll WeatherManager directly (avoids WeatherManager.cpp:42 reversed std::find bug).
+			Vector const wind_w = WeatherManager::getScaledWindVelocity_w();
+			const float windSpeed = std::sqrt(wind_w.x * wind_w.x + wind_w.z * wind_w.z);
+			wsc.setTargetWind(wind_w.x, wind_w.z, windSpeed, (windSpeed > 6.0f) ? 0.65f : 0.25f);
+
+			// Grass interactor spheres (player + up to 7 nearest dynamic objects within 48m).
+			wsc.clearInteractors();
+			const Vec3 focusPos(cam ? cam->getPosition_w() : playerPosition);
+			wsc.submitInteractorCulled(GrassInteractor(playerPosition, 0.9f), focusPos);
+			swg::nextgen::wave3::WorldFxNextGenWire::instance().submitNearbyInteractors(focusPos);
+
+			wsc.update(elapsedTime);
+		}
+#endif
 	}
@@ -2025,6 +2062,9 @@
 	QuestJournalManager::update(elapsedTime);
+#ifdef SWG_NEXTGEN_WORLDFX_LINKED
+	swg::nextgen::wave3::WorldFxNextGenWire::instance().decals().update(elapsedTime);
+#endif
 
@@ -2346,6 +2386,15 @@
 	//-- render shadow alpha
 	ShadowVolume::renderShadowAlpha (getCurrentCamera ());
+#ifdef SWG_NEXTGEN_WORLDFX_LINKED
+	{
+		Camera const * const decalCam = getCurrentCamera();
+		if (decalCam)
+		{
+			swg::nextgen::wave3::WorldFxNextGenWire::instance().renderDecals(
+				swg::nextgen::worldfx::Vec3(decalCam->getPosition_w()),
+				decalCam->getParentCell());
+		}
+	}
+#endif
 
@@ -2844,6 +2893,11 @@
 			//-- push this information to the various systems
 			WeatherManager::setNormalizedWindVelocity_w(serverWeatherMessage.getWindVelocity_w());
 			GroundEnvironment::getInstance().setWeatherIndex(serverWeatherMessage.getIndex());
+#ifdef SWG_NEXTGEN_WORLDFX_LINKED
+			swg::nextgen::wave3::WorldFxNextGenWire::instance().onServerWeather(
+				serverWeatherMessage.getIndex(),
+				serverWeatherMessage.getWindVelocity_w());
+#endif
 		}
 	}
```

### 3.2 `GroundEnvironment.cpp` — Weather Index → Wetness/Snow/Rain/Puddle Targets + Interior `.pob` Gate

File: `src/engine/client/library/clientTerrain/src/shared/appearance/GroundEnvironment.cpp`

SWG's `EnvironmentBlock` (`EnvironmentBlock.h:28-62`) does not carry wetness/snow/rain scalars natively — only
`m_weatherIndex`, `m_fogEnabled`, `m_minimumFogDensity`, `m_maximumFogDensity`, and `m_windSpeedScale`.
Map `(weatherIndex, biome/terrainName)` inside `setWeatherIndex` and keep interior `.pob` gating synced in `alter`:

```diff
--- a/src/engine/client/library/clientTerrain/src/shared/appearance/GroundEnvironment.cpp
+++ b/src/engine/client/library/clientTerrain/src/shared/appearance/GroundEnvironment.cpp
@@ -583,6 +583,10 @@
 void GroundEnvironment::setWeatherIndex (const int weatherIndex)
 {
 	m_weatherIndex = weatherIndex;
+#ifdef SWG_NEXTGEN_WORLDFX_LINKED
+	swg::nextgen::wave3::WorldFxNextGenWire::instance().onWeatherIndexChanged(
+		weatherIndex, m_currentEnvironmentBlock);
+#endif
 }
@@ -1213,6 +1217,9 @@
 	DEBUG_REPORT_PRINT (ms_debugReport, ("         wind scale = %1.2f\n", windScale));
 	WeatherManager::setWindScale (windScale);
+#ifdef SWG_NEXTGEN_WORLDFX_LINKED
+	swg::nextgen::wave3::WorldFxNextGenWire::instance().onWindScaleUpdated(windScale);
+#endif
 }
@@ -1547,6 +1554,10 @@
 		if (!m_referenceObject->isInWorldCell ())
 		{
 			const CellProperty* const cellProperty = m_referenceObject->getParentCell ();
+#ifdef SWG_NEXTGEN_WORLDFX_LINKED
+			swg::nextgen::wave3::WorldFxNextGenWire::instance().weather().updateActiveCellFromSwg(cellProperty);
+#endif
 			if (cellProperty)
 			{
```

Suggested `weatherIndex` → target mapping inside `onWeatherIndexChanged()` (tunable per planet `.trn`):
- `0` (clear): `wetness=0.0f`, `rainIntensity=0.0f`, `snowAmount=0.0f`, `puddleBias=0.65f`
- `1` (light overcast / humid): `wetness=0.18f`, `rainIntensity=0.0f`, `puddleBias=0.50f`
- `2` (rain / storm): `wetness=0.90f`, `rainIntensity=0.80f`, `puddleBias=0.85f`
- `3` (heavy storm / monsoon): `wetness=1.00f`, `rainIntensity=1.00f`, `puddleBias=1.00f`
- Cold-biome override (`hoth`, `snow` family): redirect `rainIntensity` → `snowAmount` target (`0.75f`..`1.0f`)

### 3.3 `TerrainObject.cpp` — Constant Upload Around Terrain/Flora & Decal Receiver Query

File: `src/engine/shared/library/sharedTerrain/src/shared/object/TerrainObject.cpp`

`TerrainObject` lives in `sharedTerrain` (server + client), so guard client-only shader hooks with
`#ifdef SWG_NEXTGEN_WORLDFX_CLIENT`:

```diff
--- a/src/engine/shared/library/sharedTerrain/src/shared/object/TerrainObject.cpp
+++ b/src/engine/shared/library/sharedTerrain/src/shared/object/TerrainObject.cpp
@@ -529,12 +529,18 @@
 void TerrainObject::preRender (const Camera* const camera) const
 {
+#ifdef SWG_NEXTGEN_WORLDFX_CLIENT
+	swg::nextgen::wave3::WorldFxNextGenWire::instance().uploadTerrainWeatherConstants();
+#endif
 	getCastedAppearance (this)->preRender (camera);
 }
 
 //-------------------------------------------------------------------
 
 void TerrainObject::postRender () const
 {
 	getCastedAppearance (this)->postRender ();
+#ifdef SWG_NEXTGEN_WORLDFX_CLIENT
+	swg::nextgen::wave3::WorldFxNextGenWire::instance().clearTerrainWeatherConstants();
+#endif
 }
```

**Receiver triangle collector** (implemented in `WorldFxNextGenWire.cpp`, using existing public `TerrainObject::getHeight` at L268-281 and `Floor` / portal geometry for `.pob` interiors):
- For `cell == CellProperty::getWorldCellProperty()`: sample a small world-XZ grid across the `DecalOBB` footprint via `TerrainObject::getConstInstance()->getHeight(Vector(x, 0, z), h, n)` (3×3 or 4×4 grid = 16..18 triangles, zero allocations) and populate `outTris[0..maxTris-1]` with `(v0, v1, v2, n)`.
- For interior `.pob` cells (`cell != worldCell`): query `cell->getFloor()` triangles overlapping `obb` (transforming into world space via `cell->getOwner().rotateTranslate_o2w`).
- Never bypass `obb` culling or write past `maxTris`.

### 3.4 `ShadowBlobManager.cpp` — Render Sink Pattern (Reference Only, Minimal Optional Hook)

File: `src/engine/client/library/clientObject/src/shared/object/ShadowBlobManager.cpp`

`ShadowBlobManager` (L247-286, L344-373) already establishes the exact D3D9 dynamic-VB pattern to mirror in
`IDecalRenderSink::submitDecalBatch(const DecalDrawBatch &batch)`:
- Lock `DynamicVertexBuffer` with `Position | Normal | Color0 | TexCoord0(2)` matching `DecalVertex` (`ProjectedDecalManager.h:122-128`).
- Apply `D3DRS_DEPTHBIAS = batch.depthBias` and `D3DRS_SLOPESCALEDEPTHBIAS = batch.slopeDepthBias`.
- Select blend state from `batch.blendMode`: `DBM_Alpha`, `DBM_Multiply`, or `DBM_Additive`.
- Submit via `ShaderPrimitiveSorter` (same priority band `3` used at `ShadowBlobManager.cpp:366`).
- **No edit to `ShadowBlobManager.cpp` is required** unless legacy shadow blobs are routed through `ProjectedDecalManager::beginManualDecal()`.

### 3.5 `ClientEffect.cpp` — Spawn Projected Decals on Blaster / Explosion / Footprint Effects

File: `src/engine/client/library/clientGame/src/shared/clientEffect/ClientEffect.cpp`

Follows the exact `#ifdef SWG_NEXTGEN_GAMEFEEL_LINKED` convention already at L38 and L120-122:

```diff
--- a/src/engine/client/library/clientGame/src/shared/clientEffect/ClientEffect.cpp
+++ b/src/engine/client/library/clientGame/src/shared/clientEffect/ClientEffect.cpp
@@ -38,6 +38,9 @@
 #ifdef SWG_NEXTGEN_GAMEFEEL_LINKED
 #include "../../../../../../../nextgen/Wave3Integration/GameFeelNextGenWire.h"
 #endif
+#ifdef SWG_NEXTGEN_WORLDFX_LINKED
+#include "../../../../../../../nextgen/Wave3Integration/WorldFxNextGenWire.h"
+#endif
 
@@ -166,6 +169,11 @@
 	NOT_NULL(m_cell);
 
 	const Vector position_w = (m_cell == CellProperty::getWorldCellProperty()) ? m_position : m_cell->getOwner().rotateTranslate_o2w(m_position);
+#ifdef SWG_NEXTGEN_WORLDFX_LINKED
+	const Vector up_w = (m_cell == CellProperty::getWorldCellProperty()) ? m_up : m_cell->getOwner().rotate_o2w(m_up);
+	swg::nextgen::wave3::WorldFxNextGenWire::instance().onPositionClientEffect(
+		m_clientEffectTemplate->getName(), position_w, up_w, m_cell, m_scaleOverride);
+#endif
```

Routing inside `onPositionClientEffect(...)`:
- Match template name substrings (`scorch`, `blaster`, `impact`) → `spawnBlasterScorch(pos, normal, diameter, texId, cell)`
- Match (`explosion`, `detonator`, `grenade`, `rocket`) → `spawnExplosionScorch(pos, normal, diameter, texId, cell)`
- Match (`footprint`, `footstep`) → `spawnFootprint(pos, normal, facingDir, length, texId, cell)`
- Match (`blood`, `bleed`) → `spawnBlood(pos, normal, diameter, texId, cell)`

### 3.6 `CellProperty.cpp` — Zero Edits Required

File: `src/engine/shared/library/sharedObject/src/shared/portal/CellProperty.cpp`

Existing public APIs are sufficient:
- `CellProperty::getWorldCellProperty()` (L308-311) — exterior world-cell pointer sentinel.
- `CellProperty::isWorldCell() const` (L532-535) — `return this == ms_worldCellProperty;`.
- `CellProperty::addPortalCrossingNotification(Object &)` (L322-325) — already registered on player at `GroundScene.cpp:950,1050`.

Pass `activeCell` to `WeatherSurfaceController::updateActiveCellFromSwg(activeCell)` (compiled with
`SWG_NEXTGEN_WITH_SWG_HEADERS`), or install an `IsExteriorCellCallback` returning `activeCell->isWorldCell()`.

---

## 4. Known Non-Blocking Notes in Existing WorldFxNextGen Sources

(Observed during read-only inspection; no edits made to `WeatherSurfaceController.*` or `ProjectedDecalManager.*`.)

1. `WeatherSurfaceController.h:252`: Comment mentions `finalizeInteractors()`, which is not a declared method; callers should use `submitInteractorCulled()`.
2. `WeatherSurfaceController.cpp:222`: `setActiveCell()` guards `zeroEffectiveState()` with `!wasInterior`, while `setWorldCell()` (L212), `setExteriorCellCallback()` (L231), and `setInteriorOverride()` (L240) omit `!wasInterior` (idempotent, harmless).
3. `WeatherSurfaceController.cpp:456-468, 518-525`: Entering an interior `.pob` cell suppresses `getInteractorCount()`, `getInteractor()`, and `fillShaderConstants()` output to `0` without erasing `m_interactorCount`; previously submitted spheres reappear upon exiting unless callers call `clearInteractors()` each frame (as shown in Diff 3.1).
4. `ProjectedDecalManager.cpp:551-556`: On a zero-hit projection (`vertCount < 3`), `slotIdx` is returned to `m_freeList` without bumping `generation` (safe because no handle is returned).
5. **Defect caught by smoke test — `WeatherSurfaceController.cpp:341-349` (180° antiparallel wind lock):** When `m_windDirXZ` and `targetDir` are exact opposites (e.g. `(1,0)` → `(-1,0)`) and `dirAlpha < 0.5` (always true for `windDirSmoothRate=0.5` and `dt <= 0.5`), `nx = 1 - 2*dirAlpha > 0, nz = 0`, so `normalizeXZ(nx, nz)` snaps right back to `(1,0)` every frame and never turns. Recommended fix (future patch): before lerping, if `(m_windDirXZ.x * targetDir.x + m_windDirXZ.y * targetDir.y) < -0.999f`, nudge `nx, nz` by a small perpendicular vector (e.g., `(-m_windDirXZ.y, m_windDirXZ.x) * 0.05f`) or interpolate heading angle directly.
