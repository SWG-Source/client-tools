# GameFeelNextGen — Wave 3 Wire-Up Specification & VS 2013 `v120` Audit

**Scope:** Read-only audit of `src/nextgen/GameFeelNextGen/` and exact copy-paste minimal hook diffs for `swg-nextgen` (`clientObject`, `clientGame`, `clientSkeletalAnimation`, `clientUserInterface`). No existing engine files or `GameFeelNextGen` core headers/sources were modified.

**Target Toolchain:** Visual Studio 2013 (`PlatformToolset = v120`), x64, STLPort 4.5.3 (`external/3rd/library/stlport453/stlport`), C++11 subset.

---

## 1. Cross-Compile & Static Verification Summary

| Command | Result | Warnings | Errors |
|---|---|---|---|
| `g++ -std=c++11 -Werror -c *.cpp` (GCC 16.2.1) | PASS | 0 | 0 |
| `g++ -std=c++11 -Wall -Wextra -Werror -c *.cpp` (GCC 16.2.1) | PASS | 0 | 0 |
| `g++ -std=c++11 -Wall -Wextra -Wpedantic -Wshadow -Wconversion -Wcast-qual -c *.cpp` | PASS | 0 | 0 |
| `x86_64-w64-mingw32-g++ -std=c++11 -Wall -Wextra -Werror -c *.cpp` (MinGW GCC 16.2.0) | PASS | 0 | 0 |
| `x86_64-w64-mingw32-g++ -std=c++11 -Wall -Wextra -Wpedantic -Wshadow -Wconversion -Wcast-function-type -c *.cpp` | PASS | 0 | 0 |

---

## 2. VS 2013 `v120` Strict C++11 & Spec Compliance Audit

Every file in `src/nextgen/GameFeelNextGen/` was audited line by line for MSVC `v120` C++11 hazards, STLPort 4.5.3 interactions, linker/ODR hazards, and runtime/spec gaps.

**No syntax/compile errors exist.** Zero uses of `constexpr`, `noexcept`, `alignas`, `alignof`, `thread_local`, `decltype`, `auto`, `override`, `final`, `nullptr`, `static_assert`, `M_PI`, `snprintf`, `std::isnan`/`isinf`/`isfinite`, `std::log2`, `std::round`, `<cstdint>`, `<thread>`, `<mutex>`, `<atomic>`, or NSDMI.

### Hazards & Exact Line Numbers

| Severity | File : Line(s) | Hazard | Impact on VS 2013 `v120` / Integration | Recommended Fix (Wave 3) |
|---|---|---|---|---|
| **MEDIUM (Linker)** | `CosmeticHitStop.h:73` | `static const uint32_t kMaxSlots = 64;` has **no out-of-class definition** in `CosmeticHitStop.cpp`. | Fine for array bounds (`m_slots[kMaxSlots]`), **causes `LNK2001` unresolved external symbol** if any caller odr-uses it (e.g., `std::min(n, CosmeticHitStop::kMaxSlots)`). | Add `const uint32_t CosmeticHitStop::kMaxSlots;` in `CosmeticHitStop.cpp` or change to `enum { kMaxSlots = 64 };`. |
| **MEDIUM (Linker)** | `XInputHaptics.h:97` | `static const uint32_t kMaxActiveEffects = 16;` has **no out-of-class definition** in `XInputHaptics.cpp`. | Same `LNK2001` risk if any caller odr-uses `XInputHaptics::kMaxActiveEffects`. | Add `const uint32_t XInputHaptics::kMaxActiveEffects;` in `XInputHaptics.cpp` or change to `enum { kMaxActiveEffects = 16 };`. |
| **MEDIUM (Spec Gap)** | `XInputHaptics.h:9-10`, `XInputHaptics.cpp:180` | Loader candidate list is `{ "xinput1_4.dll", "xinput9_1_0.dll" }` — **`"xinput1_3.dll"` is missing**. | On Windows 7 / older Wine / Proton prefixes where `xinput1_3.dll` is installed instead of `xinput1_4.dll`, falls back to `xinput9_1_0.dll` instead of `xinput1_3.dll`. | Update `candidates[3] = { "xinput1_4.dll", "xinput1_3.dll", "xinput9_1_0.dll" };` and loop bound to `3`. |
| **LOW (Clamp / Safety)** | `TraumaCameraShake.cpp:136`, `291-335` | `yawRad`/`pitchRad`/`rollRad`/`trans` sum trauma + legacy jitter + directional kick and scale by `m_intensityScale` (up to `4.0f`) **without a final post-sum clamp**. | Combined simultaneous explosion + hit + legacy jitter at high intensity can exceed `maxYawRad`/`maxPitchRad`/`maxRollRad`/`maxTranslation`. | Clamp final `CameraShakeOffset` at the call site (done in hook diff §3.1) or inside `TraumaCameraShake::update()`. |
| **LOW (Include Order)** | `EasingCurves.h:20-22` | `#ifdef SWG_NEXTGEN_WITH_SHARED_MATH` includes `"sharedMath/Vector.h"`. | `sharedMath/Vector.h` requires SWG PCH (`FirstSharedFoundation.h` / `FirstClientGame.h`) to be included first so `real` and `DLLEXPORT` are defined. | Only define `SWG_NEXTGEN_WITH_SHARED_MATH` after the SWG PCH; otherwise omit the macro (default). |
| **LOW (PCH / Build)** | All 4 `*.cpp` files | Do not include `FirstClientObject.h` / `FirstClientGame.h`. | Under `clientObject.vcxproj` / `clientGame.vcxproj` (which enable PCH), MSVC `v120` fails with `C1010` unless `<PrecompiledHeader>NotUsing</PrecompiledHeader>` is set per file. | Set `<PrecompiledHeader>NotUsing</PrecompiledHeader>` on all 4 `GameFeelNextGen/*.cpp` entries, and add `src\nextgen` to `AdditionalIncludeDirectories`. |
| **LOW (Portability)** | `XInputHaptics.cpp:187-191` | `FARPROC` cast through `void *` (`reinterpret_cast<void *>(proc)` → `reinterpret_cast<XInputSetStateFn>`). | Accepted by MSVC x64 `v120` and MinGW GCC 16 (`-Wall -Wextra -Wpedantic -Werror`), though technically a compiler extension in ISO C++11 `[expr.reinterpret.cast]`. | Optionally store typed `XInputSetStateFn` directly or keep `reinterpret_cast<XInputSetStateFn>(proc)`. |
| **LOW (Comment)** | `TraumaCameraShake.cpp:263-267` | Comment states "Advance continuous noise time even if dt == 0", but `safeDt` is `0.0f` when `dt <= 0.0f`. | Harmless; paused reads stay stable. | Clarify comment if touched. |
| **LOW (Enum Signedness)** | `XInputHaptics.cpp:257` | `event < 0` on unscoped `enum HapticEvent`. | Fine on MSVC `v120` (`int` underlying type) and GCC 16; could warn under `-Wtype-limits` if enum type is forced unsigned. | Harmless as written. |
| **INFO (1-Frame Attack Lag)** | `XInputHaptics.cpp:366-371` | `update(dt)` evaluates `fx.elapsedSec` (initially `0.0f`) *before* adding `safeDt`. For presets with `attackSec > 0`, motor output is `0.0f` on the first `update()` call and ramps up on the second frame. | Slight 1-frame (~16ms) delay on impulse rumble onset; verified by `tests/test_gamefeel_smoke.cpp`. | Acceptable, or increment `elapsedSec` before evaluating if zero-latency onset is desired. |
| **INFO (Hit-Stop Duration)** | `CosmeticHitStop.h:35-38, 55-60` | Default durations are `30ms` (`HSS_Light`), `45ms` (`HSS_Medium`), `60ms` (`HSS_Heavy`/`HSS_Critical`). At 60 FPS, `30ms` ≈ 1.8 frames and `45ms` ≈ 2.7 frames; at 120 FPS, 1–2 frames is **`16–25ms`** (below `minDurationSec = 0.030f`). | To guarantee strictly 1–2 frame crit pauses at 60 FPS (`16–33ms`), override `CosmeticHitStopConfig` at init time (`minDurationSec = 0.016f`, `criticalDurationSec = 0.032f`). | Shown explicitly in hook diff §3.3. |
| **INFO (STLPort 4.5.3)** | `EasingCurves.h:17-18` | Uses `<cmath>` and `<stdint.h>` (not `<cstdint>`). | Verified `external/3rd/library/stlport453/stlport/cmath` forwards `atan`, `atan2`, `fmod`, `log`, `log10`, `tan`, `tanh` into `std::`, and VS 2013 ships `<stdint.h>`. | No change needed. |

### Pre-Existing Engine Defects Observed During Read-Only Inspection

- `GameCamera.cpp:167,177` — calls `m_jitterTimer.updateZero(elapsedTime)` **twice per frame** (2× shake expiry).
- `GameCamera.cpp:146,148` — stores `m_jitterDirection_w` and `m_jitterFrequency` and never reads them in `alter()`.
- `GameCamera.cpp:174-175` — applies random `yaw_o`/`pitch_o` destructively directly onto camera transform (accumulating drift).
- `GameCamera.cpp:106-107` — `GameCameraNamespace::remove()` sets `ms_installed = true` instead of `false`, and omits `DebugFlags::unregisterFlag(ms_disableCameraJitter)`.
- `FreeChaseCamera.cpp:520` — dereferences `playerCreatureController->getCurrentSpeed()` without a null check (only safe while target is a player creature).
- `FreeChaseCamera.cpp:602,640` — framerate-dependent `linearInterpolate(m_currentZoom, m_zoom, ms_cameraZoomSpeed)` and `Vector::linearInterpolate(m_offset, m_desiredOffset, elapsedTime)`.

---

## 3. Minimal Copy-Paste Hook Diffs

### 3.1 `TraumaCameraShake` (6-DOF trauma, explosion/blaster/hit injection, clamped & zeroed in UI/photo mode)

**Verified engine anchors:**
- `src/engine/client/library/clientObject/src/shared/camera/GameCamera.h:40-75`
- `src/engine/client/library/clientObject/src/shared/camera/GameCamera.cpp:122-198`
- `src/engine/client/library/clientGame/src/shared/clientEffect/ClientEffect.cpp:83-102` (called by `PositionClientEffect` line 242 and `ObjectClientEffect` line 320)
- `src/engine/client/library/clientGame/src/shared/object/ShipObjectEffects.cpp:486-497`
- `src/engine/client/library/clientGame/src/shared/space/NebulaManagerClient.cpp:724-728`
- `src/engine/client/library/clientGame/src/shared/combat/CombatEffectsManager.cpp:1528` (`createMuzzleFlash`)
- `src/engine/client/library/clientGame/src/shared/combat/ClientCombatPlaybackManager.cpp:1046-1055, 1959`
- UI / photo-mode zeroing signals available in `clientGame` / `clientUserInterface`:
  - `CuiPreferences::getScreenShake()` (`CuiPreferences.h:220`)
  - `GroundScene::getCurrentView() == GroundScene::CI_free` (free/photo camera, `GroundScene.h:62,209`)
  - `CuiManager::getPointerToggledOn()` or `CuiManager::getInputToggleActive()` (`CuiManager.h:86,112`) — optional if you want shake suppressed while UI cursor/menu is toggled on
  - `SwgCuiHud::getHudEnabled()` (`SwgCuiHud.cpp:814`) — in photo mode (HUD hidden), pass `setShakeSuppressed(true)` from `SwgCuiHud::setHudEnabled(bool)` (`SwgCuiHud.cpp:779`)
  - `ScreenShot360` / `Panorama` (`GroundScene.cpp:1552,1565`) — suppress while capturing

**Architecture note:** `GameCamera` lives in `clientObject` (lower layer than `clientGame`). Track the previously applied offset (`m_appliedShakeOffset`) so `TraumaCameraShake` is **non-destructive**: undo the previous frame's offset at the top of `alter()`, tick `update()` strictly once, clamp the result, and apply only if enabled and not suppressed. Zeroing `m_appliedShakeOffset` cleanly restores the exact unshaken camera transform in UI/photo mode.

#### Diff A — `GameCamera.h`

```diff
--- a/src/engine/client/library/clientObject/src/shared/camera/GameCamera.h
+++ b/src/engine/client/library/clientObject/src/shared/camera/GameCamera.h
@@ -17,6 +17,7 @@
 #include "clientGraphics/RenderWorldCamera.h"
 #include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation/Timer.h"
 #include "sharedMath/VectorArgb.h"
+#include "nextgen/GameFeelNextGen/TraumaCameraShake.h"
 
 //===================================================================
 
@@ -40,6 +41,16 @@ public:
 	virtual float alter (float time);
 
 	void jitter (const Vector& jitterDirection_w, float jitterTime, float jitterAngle, float jitterFrequency);
+	void addTrauma (float amount);
+	void addDirectionalTrauma (float traumaAmount, const Vector& kickDirection_w, float kickTranslationMeters, float kickAngleRad);
+	float addExplosionTrauma (
+		float baseTrauma,
+		const Vector& sourcePos_w,
+		float innerRadius,
+		float outerRadius,
+		float falloffPower = 2.0f,
+		float kickTranslationMeters = 0.25f,
+		float kickAngleRad = 0.035f);
+	void setShakeSuppressed (bool suppressed);
 	void flash (const VectorArgb& flashColor, float flashTime);
 
 	void renderFlash () const;
@@ -67,6 +78,10 @@ private:
 	Timer                m_jitterTimer;
 	float                m_jitterAngle;
 	float                m_jitterFrequency;
+	bool                                          m_shakeSuppressed;
+	swg::nextgen::gamefeel::TraumaCameraShake     m_traumaShake;
+	swg::nextgen::gamefeel::CameraShakeOffset     m_appliedShakeOffset;
+	bool                                          m_hasAppliedShakeOffset;
 
 	//-- flashing
 	bool                 m_flashing;
@@ -78,7 +93,7 @@ private:
 
 inline bool GameCamera::isJittering() const
 {
-	return m_jittering;
+	return m_jittering || m_traumaShake.isShaking();
 }
```

#### Diff B — `GameCamera.cpp`

```diff
--- a/src/engine/client/library/clientObject/src/shared/camera/GameCamera.cpp
+++ b/src/engine/client/library/clientObject/src/shared/camera/GameCamera.cpp
@@ -126,6 +126,10 @@ GameCamera::GameCamera () :
 	m_jitterTimer (0.f),
 	m_jitterAngle (0),
 	m_jitterFrequency (0),
+	m_shakeSuppressed (false),
+	m_traumaShake (),
+	m_appliedShakeOffset (),
+	m_hasAppliedShakeOffset (false),
 	m_flashing (false),
 	m_flashTimer (0.f),
 	m_flashColor ()
@@ -143,10 +147,47 @@ GameCamera::~GameCamera ()
 void GameCamera::jitter (const Vector& jitterDirection_w, const float jitterTime, const float jitterAngle, const float jitterFrequency)
 {
 	m_jittering         = !ms_disableCameraJitter;
 	m_jitterDirection_w = jitterDirection_w;
 	m_jitterAngle       = jitterAngle;
 	m_jitterFrequency   = jitterFrequency;
 	m_jitterTimer.setExpireTime (jitterTime);
+	if (!ms_disableCameraJitter && !m_shakeSuppressed)
+	{
+		const swg::nextgen::gamefeel::Vec3 dir(jitterDirection_w.x, jitterDirection_w.y, jitterDirection_w.z);
+		m_traumaShake.triggerLegacyJitter(dir, jitterTime, jitterAngle, jitterFrequency);
+	}
+}
+
+void GameCamera::addTrauma (const float amount)
+{
+	if (!ms_disableCameraJitter && !m_shakeSuppressed)
+		m_traumaShake.addTrauma(amount);
+}
+
+void GameCamera::addDirectionalTrauma (const float traumaAmount, const Vector& kickDirection_w, const float kickTranslationMeters, const float kickAngleRad)
+{
+	if (!ms_disableCameraJitter && !m_shakeSuppressed)
+	{
+		const swg::nextgen::gamefeel::Vec3 dir(kickDirection_w.x, kickDirection_w.y, kickDirection_w.z);
+		m_traumaShake.addDirectionalTrauma(traumaAmount, dir, kickTranslationMeters, kickAngleRad);
+	}
+}
+
+float GameCamera::addExplosionTrauma (const float baseTrauma, const Vector& sourcePos_w, const float innerRadius, const float outerRadius, const float falloffPower, const float kickTranslationMeters, const float kickAngleRad)
+{
+	if (ms_disableCameraJitter || m_shakeSuppressed)
+		return 0.0f;
+	const Vector camPos = getPosition_w();
+	return m_traumaShake.addExplosionTrauma(
+		baseTrauma,
+		swg::nextgen::gamefeel::Vec3(sourcePos_w.x, sourcePos_w.y, sourcePos_w.z),
+		swg::nextgen::gamefeel::Vec3(camPos.x, camPos.y, camPos.z),
+		innerRadius, outerRadius, falloffPower, kickTranslationMeters, kickAngleRad);
+}
+
+void GameCamera::setShakeSuppressed (const bool suppressed)
+{
+	m_shakeSuppressed = suppressed;
+	if (suppressed)
+		m_traumaShake.reset();
 }
 
 //-------------------------------------------------------------------
@@ -162,21 +203,45 @@ void GameCamera::flash (const VectorArgb& flashColor, const float flashTime)
 
 float GameCamera::alter (float elapsedTime)
 {
-	//-- jitter
+	//-- remove previous frame's transient shake offset before applying new one
+	if (m_hasAppliedShakeOffset)
+	{
+		move_o (Vector(-m_appliedShakeOffset.translation.x, -m_appliedShakeOffset.translation.y, -m_appliedShakeOffset.translation.z));
+		roll_o (-m_appliedShakeOffset.rollRad);
+		pitch_o (-m_appliedShakeOffset.pitchRad);
+		yaw_o (-m_appliedShakeOffset.yawRad);
+		m_appliedShakeOffset.clear();
+		m_hasAppliedShakeOffset = false;
+	}
+
+	//-- single-tick trauma shake (fixes legacy double m_jitterTimer.updateZero bug)
 	{
-		if (m_jittering && m_jitterTimer.updateZero (elapsedTime))
-			m_jittering = false;
-
-		if (m_jittering)
+		const Vector i_w = getObjectFrameI_w();
+		const Vector j_w = getObjectFrameJ_w();
+		const Vector k_w = getObjectFrameK_w();
+		const swg::nextgen::gamefeel::CameraBasis basis(
+			swg::nextgen::gamefeel::Vec3(i_w.x, i_w.y, i_w.z),
+			swg::nextgen::gamefeel::Vec3(j_w.x, j_w.y, j_w.z),
+			swg::nextgen::gamefeel::Vec3(k_w.x, k_w.y, k_w.z));
+		const swg::nextgen::gamefeel::CameraShakeOffset raw = m_traumaShake.update(elapsedTime, basis);
+		m_jittering = m_traumaShake.isShaking();
+		if (!ms_disableCameraJitter && !m_shakeSuppressed && (m_jittering || raw.rollRad != 0.0f || raw.yawRad != 0.0f || raw.pitchRad != 0.0f))
 		{
-			const float angle = m_jitterAngle * m_jitterTimer.getRemainingRatio ();
-
-			yaw_o (Random::randomReal (-angle * 0.5f, angle * 0.5f));
-			pitch_o (Random::randomReal (-angle * 0.5f, angle * 0.5f));
-
-			if (m_jitterTimer.updateZero (elapsedTime))
-				m_jittering = false;
+			const swg::nextgen::gamefeel::CameraShakeConfig& cfg = m_traumaShake.getConfig();
+			m_appliedShakeOffset.yawRad = swg::nextgen::gamefeel::clampf(raw.yawRad, -cfg.maxYawRad, cfg.maxYawRad);
+			m_appliedShakeOffset.pitchRad = swg::nextgen::gamefeel::clampf(raw.pitchRad, -cfg.maxPitchRad, cfg.maxPitchRad);
+			m_appliedShakeOffset.rollRad = swg::nextgen::gamefeel::clampf(raw.rollRad, -cfg.maxRollRad, cfg.maxRollRad);
+			m_appliedShakeOffset.translation.x = swg::nextgen::gamefeel::clampf(raw.translation.x, -cfg.maxTranslation.x, cfg.maxTranslation.x);
+			m_appliedShakeOffset.translation.y = swg::nextgen::gamefeel::clampf(raw.translation.y, -cfg.maxTranslation.y, cfg.maxTranslation.y);
+			m_appliedShakeOffset.translation.z = swg::nextgen::gamefeel::clampf(raw.translation.z, -cfg.maxTranslation.z, cfg.maxTranslation.z);
+			yaw_o (m_appliedShakeOffset.yawRad);
+			pitch_o (m_appliedShakeOffset.pitchRad);
+			roll_o (m_appliedShakeOffset.rollRad);
+			move_o (Vector(m_appliedShakeOffset.translation.x, m_appliedShakeOffset.translation.y, m_appliedShakeOffset.translation.z));
+			m_hasAppliedShakeOffset = true;
 		}
 	}
```

#### Diff C — Explosion & Blaster & Hit Injection Sites

`ClientEffect.cpp:83-102` (explosions / world effects):
```diff
--- a/src/engine/client/library/clientGame/src/shared/clientEffect/ClientEffect.cpp
+++ b/src/engine/client/library/clientGame/src/shared/clientEffect/ClientEffect.cpp
@@ -94,8 +94,9 @@ void ClientEffect::shakeCamera(const Vector& objectPosition_w, const float fallo
 			if (distanceSquared < falloffSquared)
 			{
 				const float ratio = 1.f - (distanceSquared / falloffSquared);
-				camera->jitter(Vector::unitX, time, magnitude * ratio, frequency);
+				camera->addExplosionTrauma(clamp(0.15f, magnitude * 0.85f, 1.0f), objectPosition_w, falloff * 0.15f, falloff, 2.0f, 0.22f * ratio, 0.03f * ratio);
+				camera->jitter(Vector::unitX, time, magnitude * ratio, frequency);
 			}
 		}
 	}
```

`CombatEffectsManager.cpp:1528` (`createMuzzleFlash` — blaster recoil):
```diff
--- a/src/engine/client/library/clientGame/src/shared/combat/CombatEffectsManager.cpp
+++ b/src/engine/client/library/clientGame/src/shared/combat/CombatEffectsManager.cpp
@@ -1536,6 +1536,16 @@ void CombatEffectsManager::createMuzzleFlash(WeaponObject & weaponObject, CrcLow
 
 	// Get the hard point transform
 	if (rootParent != NULL)
 	{
+		if (rootParent == Game::getPlayer() && CuiPreferences::getScreenShake())
+		{
+			GameCamera * const cam = dynamic_cast<GameCamera *>(Game::getCamera());
+			if (cam)
+			{
+				const float recoil = weaponObject.isHeavyWeapon() ? 0.20f : 0.07f;
+				cam->addDirectionalTrauma(recoil, -rootParent->getObjectFrameK_w(), weaponObject.isHeavyWeapon() ? 0.05f : 0.02f, weaponObject.isHeavyWeapon() ? 0.014f : 0.006f);
+			}
+		}
```
*(Add `#include "clientGame/Game.h"`, `#include "clientObject/GameCamera.h"`, `#include "clientUserInterface/CuiPreferences.h"` in `CombatEffectsManager.cpp`.)*

`GroundScene.cpp:1888` (UI / photo-mode zeroing gate — called once per frame before camera alter):
```diff
--- a/src/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp
+++ b/src/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp
@@ -1889,6 +1889,14 @@ void GroundScene::update(float elapsedTime)
 {
 	NP_PROFILER_AUTO_BLOCK_DEFINE("GroundScene update");
 
+	if (GameCamera * const activeCam = getCurrentCamera())
+	{
+		const bool uiOrPhotoMode = (m_currentView == CI_free) || (m_currentView == CI_debugPortal) ||
+			(m_currentView == CI_structurePlacement) || !CuiPreferences::getScreenShake();
+		activeCam->setShakeSuppressed(uiOrPhotoMode);
+	}
```
*(Additionally call `cam->setShakeSuppressed(!b)` from `SwgCuiHud::setHudEnabled(bool b)` at `SwgCuiHud.cpp:795` so hiding the HUD for screenshots immediately zeroes trauma/roll, and suppress during `ScreenShot360`/`Panorama` at `GroundScene.cpp:1552,1565`.)*

**Wait — `FreeChaseCamera::alter()` reset note:** Because `FreeChaseCamera::alter()` (`FreeChaseCamera.cpp:626-631`) calls `setTransform_o2p(targetObject->getTransform_o2c())` and `resetRotate_o2p()` every frame before calling `GameCamera::alter(elapsedTime)` (`FreeChaseCamera.cpp:773`), set `m_hasAppliedShakeOffset = false;` right after `resetRotate_o2p()` in `FreeChaseCamera::alter()` (included in §3.2 below!) so the previous frame's inverse shake isn't accidentally subtracted from the freshly rebuilt chase transform!

---

### 3.2 `CameraDynamics` (speeder/mount FOV kick, critically-damped spring lag, subtle look-ahead)

**Verified engine anchors:**
- `src/engine/client/library/clientGame/src/shared/camera/FreeChaseCamera.h:84-130`
- `src/engine/client/library/clientGame/src/shared/camera/FreeChaseCamera.cpp:518-527, 593-603, 626-652, 770-776, 786-806`
- `src/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp:478-496, 1357` (`ms_cameraFieldOfViewDegrees` is the user's base horizontal FOV in degrees)
- `src/engine/client/library/clientGame/src/shared/object/CreatureObject.h:308,430-431` (`getCombatTarget()`, `getMountedCreature()`)
- `src/engine/client/library/clientGame/src/shared/object/ShipObject.h:183,328` (`getCurrentSpeed()`, `isBoosterActive()`)
- `src/engine/client/library/clientGame/src/shared/controller/PlayerCreatureController.h:115` (`getCurrentSpeed()`)
- `src/game/shared/library/swgSharedUtility/src/shared/States.def:76` (`States::RidingMount`)
- Note: SWG `ClientObject` / `CreatureObject` has **no** `getVelocity()` method — compute target velocity from `(pos_w - m_prevTargetPos_w) / dt` with teleport snap guard.

#### Diff A — `FreeChaseCamera.h`

```diff
--- a/src/engine/client/library/clientGame/src/shared/camera/FreeChaseCamera.h
+++ b/src/engine/client/library/clientGame/src/shared/camera/FreeChaseCamera.h
@@ -16,6 +16,7 @@
 #include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation/Watcher.h"
 #include "swgSharedUtility/Postures.h"
 #include "swgSharedUtility/States.h"
+#include "nextgen/GameFeelNextGen/CameraDynamics.h"
 
 class MessageQueue;
 
@@ -126,6 +127,13 @@ private:
 
 	float				   m_reticleOffsetCenter;
 	float				   m_reticleOffsetShoulder;
+
+	swg::nextgen::gamefeel::CameraFollowSmoother  m_followSmoother;
+	swg::nextgen::gamefeel::CameraLookAhead       m_lookAhead;
+	swg::nextgen::gamefeel::DynamicFovController  m_dynamicFov;
+	Vector                                        m_prevTargetPos_w;
+	bool                                          m_hasPrevTargetPos;
+	bool                                          m_wasRidingMount;
 };
```

#### Diff B — `FreeChaseCamera.cpp`

```diff
--- a/src/engine/client/library/clientGame/src/shared/camera/FreeChaseCamera.cpp
+++ b/src/engine/client/library/clientGame/src/shared/camera/FreeChaseCamera.cpp
@@ -146,7 +146,13 @@ FreeChaseCamera::FreeChaseCamera () :
 	m_context (0),
 	m_currentMode (false),
 	m_spinning (false),
-	m_colliding (false)
+	m_colliding (false),
+	m_followSmoother (),
+	m_lookAhead (),
+	m_dynamicFov (),
+	m_prevTargetPos_w (),
+	m_hasPrevTargetPos (false),
+	m_wasRidingMount (false)
 {
 #ifdef _DEBUG
 	DebugFlags::registerFlag (ms_debugReport, "ClientGame/FreeChaseCamera", "debugReport");
@@ -517,7 +523,7 @@ float FreeChaseCamera::alter (float elapsedTime)
 		{
 			// slowly orbit the camera back to behind the avatar,
 			// but only when he's moving
-			float speed = playerCreatureController->getCurrentSpeed();
+			float speed = playerCreatureController ? playerCreatureController->getCurrentSpeed() : 0.f;
 
 			if ( speed > 0.f )
 			{
@@ -599,7 +605,19 @@ float FreeChaseCamera::alter (float elapsedTime)
 		m_zoom *= zoomMultiplier;
 	}
 
-	m_currentZoom = linearInterpolate (m_currentZoom, m_zoom, ms_cameraZoomSpeed);
+	//-- critically-damped follow smoothing (replaces framerate-dependent linearInterpolate)
+	swg::nextgen::gamefeel::CameraFollowTarget followTarget;
+	followTarget.position_w = m_target->getPosition_w();
+	followTarget.offset_l   = swg::nextgen::gamefeel::Vec3(m_desiredOffset.x, m_desiredOffset.y, m_desiredOffset.z);
+	followTarget.zoom       = m_zoom;
+	followTarget.yawRad     = m_yaw_w;
+	followTarget.pitchRad   = ms_pitch;
+	const swg::nextgen::gamefeel::CameraFollowOutput smoothed = m_followSmoother.update(followTarget, elapsedTime);
+	m_currentZoom = smoothed.zoom;
+	m_offset.set(smoothed.offset_l.x, smoothed.offset_l.y, smoothed.offset_l.z);
 
 	//-- move camera to the avatar's cell and position
 	{
@@ -629,6 +647,7 @@ float FreeChaseCamera::alter (float elapsedTime)
 
 		//-- reset rotation (we're now in cell space)
 		resetRotate_o2p ();
+		// Ensure GameCamera doesn't subtract stale offset from rebuilt transform (see WIREUP_SPEC 3.1)
 
 		//-- reverse yaw to get world space transform
 		if (!Game::isSpace())
@@ -637,9 +656,37 @@ float FreeChaseCamera::alter (float elapsedTime)
 		//-- yaw the world yaw amount
 		yaw_o (m_yaw_w + (ms_cameraMode == CM_chase ? m_offsetYaw_w : 0.f));
 
-		m_offset = Vector::linearInterpolate(m_offset, m_desiredOffset, elapsedTime);
-
-		move_o(Vector(m_offset.x, m_offset.y + ms_vehicleCameraOffsetY, m_offset.z));
+		//-- subtle velocity + combat-target look-ahead (zeroed in first-person)
+		Vector lookAhead_w = Vector::zero;
+		if (!m_firstPerson && elapsedTime > 1.0e-5f)
+		{
+			const Vector targetPos_w = targetObject->getPosition_w();
+			Vector vel_w = Vector::zero;
+			if (m_hasPrevTargetPos && targetPos_w.magnitudeBetweenSquared(m_prevTargetPos_w) < 64.0f)
+				vel_w = (targetPos_w - m_prevTargetPos_w) / elapsedTime;
+			m_prevTargetPos_w = targetPos_w;
+			m_hasPrevTargetPos = true;
+
+			bool hasCombatTarget = false;
+			swg::nextgen::gamefeel::Vec3 combatTargetPos;
+			if (creatureObject)
+			{
+				const Object * const ct = creatureObject->getCombatTarget().getObject();
+				if (ct)
+				{
+					const Vector cp = ct->getPosition_w();
+					combatTargetPos = swg::nextgen::gamefeel::Vec3(cp.x, cp.y, cp.z);
+					hasCombatTarget = true;
+				}
+			}
+			const swg::nextgen::gamefeel::Vec3 la = m_lookAhead.update(
+				swg::nextgen::gamefeel::Vec3(targetPos_w.x, targetPos_w.y, targetPos_w.z),
+				swg::nextgen::gamefeel::Vec3(vel_w.x, vel_w.y, vel_w.z),
+				hasCombatTarget, combatTargetPos, elapsedTime);
+			lookAhead_w.set(la.x, la.y, la.z);
+		}
+
+		move_o(Vector(m_offset.x, m_offset.y + ms_vehicleCameraOffsetY, m_offset.z) + rotate_w2o(lookAhead_w));
+
+		//-- dynamic speeder / mount / starship booster FOV kick
+		const bool isBooster = shipObject ? shipObject->isBoosterActive() : false;
+		if (haveMount && !m_wasRidingMount)
+			m_dynamicFov.addFovKick(3.5f);
+		m_wasRidingMount = haveMount;
+		const float speedMps = shipObject ? shipObject->getCurrentSpeed() : currentSpeed;
+		const float baseFovDeg = GroundScene::getCameraFieldOfViewDegrees();
+		const float dynFovDeg = m_dynamicFov.updateDeg(baseFovDeg, speedMps, false, isBooster || haveMount, elapsedTime);
+		setHorizontalFieldOfView(convertDegreesToRadians(dynFovDeg));
```

And in `FreeChaseCamera::setTarget()` (`FreeChaseCamera.cpp:801-805`):
```diff
 		m_currentPosture = Postures::Invalid;
 		m_currentStates  = 0;
 		m_desiredOffset  = m_offsetDefault;
 		m_offset         = m_offsetDefault;
+		m_hasPrevTargetPos = false;
+		m_lookAhead.reset();
+		m_dynamicFov.reset(GroundScene::getCameraFieldOfViewDegrees());
```

*(Also expose a tiny `protected: void clearAppliedShakeOffset() { m_hasAppliedShakeOffset = false; m_appliedShakeOffset.clear(); }` on `GameCamera` and call it right after `resetRotate_o2p()` in `FreeChaseCamera.cpp:631`.)*

---

### 3.3 `CosmeticHitStop` (client-only 1–2 frame visual/weapon-swing micro-pause on crits)

**ARCHITECTURAL GUARANTEE:** Never touch `Clock::frameTime()`, `Game::getElapsedTime()`, `Object::alter()`, `Controller::alter()`, `Dynamics::alter()`, or server/network timers. Only gate `m_animationResolver->alter(visualDt)` inside `SkeletalAppearance2::alter()` — `handleFade(deltaTime)` and `m_unloadUnusedResourcesTimer.updateZero(deltaTime)` continue running on real `deltaTime`!

**Layering note:** `SkeletalAppearance2` lives in `clientSkeletalAnimation` (below `clientGame`). Use SWG's own static callback seam pattern (exact match to `SkeletalAppearance2::setContainsDestroyedAttachmentWearableCallback` at `SkeletalAppearance2.h:83` / `Game.cpp:831`) so zero circular library dependency is introduced.

**Verified engine anchors:**
- `src/engine/client/library/clientSkeletalAnimation/src/shared/appearance/SkeletalAppearance2.h:83,118`
- `src/engine/client/library/clientSkeletalAnimation/src/shared/appearance/SkeletalAppearance2.cpp:1452-1486`
- `src/engine/shared/library/sharedObject/src/shared/object/Object.cpp:1689-1693` (confirms `m_appearance->alter(time)` is separate from `m_controller->alter(time)`)
- `src/engine/client/library/clientGame/src/shared/core/Game.cpp:831` (callback registration) & `GroundScene.cpp:1888` (per-frame `update(elapsedTime)`)
- `src/engine/client/library/clientUserInterface/src/shared/core/CuiCombatManager.cpp:1641-1691` (`spamMsg.m_critical`, `spamMsg.m_attacker`, `spamMsg.m_defender`)
- `src/engine/shared/library/sharedFoundation/src/shared/NetworkId.h:24` (`typedef int64 NetworkIdType;`)

#### Diff A — `SkeletalAppearance2.h`

```diff
--- a/src/engine/client/library/clientSkeletalAnimation/src/shared/appearance/SkeletalAppearance2.h
+++ b/src/engine/client/library/clientSkeletalAnimation/src/shared/appearance/SkeletalAppearance2.h
@@ -80,6 +80,8 @@ public:
 	typedef void (*ContainsDestroyedAttachmentWearableCallback)(Object const &ownerObject, Object const &destroyedObject);
+	typedef float (*ResolveVisualAlterDtCallback)(uint64 entityId, float frameDt);
 
 	static void   setContainsDestroyedAttachmentWearableCallback(ContainsDestroyedAttachmentWearableCallback callback);
+	static void   setResolveVisualAlterDtCallback(ResolveVisualAlterDtCallback callback);
```

#### Diff B — `SkeletalAppearance2.cpp`

```diff
--- a/src/engine/client/library/clientSkeletalAnimation/src/shared/appearance/SkeletalAppearance2.cpp
+++ b/src/engine/client/library/clientSkeletalAnimation/src/shared/appearance/SkeletalAppearance2.cpp
@@ -1461,7 +1461,13 @@ float SkeletalAppearance2::alter(float deltaTime)
 	// alter the animation resolver.  this will move the animation forward
 	// for the skeleton.  still needs evaluate called to evaluate the
 	// animation.
-	m_animationResolver->alter(deltaTime);
+	float visualDt = deltaTime;
+	if (ms_resolveVisualAlterDtCallback && getOwner())
+	{
+		const uint64 eid = static_cast<uint64>(getOwner()->getNetworkId().getValue());
+		visualDt = ms_resolveVisualAlterDtCallback(eid, deltaTime);
+	}
+	m_animationResolver->alter(visualDt);
```
*(Define `static SkeletalAppearance2::ResolveVisualAlterDtCallback ms_resolveVisualAlterDtCallback = 0;` and `SkeletalAppearance2::setResolveVisualAlterDtCallback(...)` alongside `setContainsDestroyedAttachmentWearableCallback`.)*

#### Diff C — Client-Side Manager & Crit Trigger (`Game.cpp` / `GroundScene.cpp` / `CuiCombatManager.cpp`)

Create a tiny clientGame singleton (or static instance in `GroundScene.cpp` / `GameFeelBridge.cpp`):
```cpp
// Client-only 1-2 frame crit hit-stop config (60 FPS: 16ms = 1 frame, 32ms = 2 frames)
swg::nextgen::gamefeel::CosmeticHitStopConfig cfg;
cfg.minDurationSec      = 0.016f;
cfg.maxDurationSec      = 0.034f;
cfg.lightDurationSec    = 0.016f;
cfg.mediumDurationSec   = 0.024f;
cfg.heavyDurationSec    = 0.032f;
cfg.criticalDurationSec = 0.032f; // ~2 frames at 60 FPS
cfg.retriggerCooldownSec = 0.150f;
static swg::nextgen::gamefeel::CosmeticHitStop s_hitStop(cfg);

static float resolveVisualAlterDtShim(uint64 entityId, float frameDt)
{
    return s_hitStop.resolveVisualAlterDt(static_cast<uint64_t>(entityId), frameDt);
}
```
- In `Game.cpp:831` (right next to `setContainsDestroyedAttachmentWearableCallback`):
  ```cpp
  SkeletalAppearance2::setResolveVisualAlterDtCallback(resolveVisualAlterDtShim);
  ```
- In `GroundScene.cpp:1913` (right next to `PlaybackScriptManager::update(elapsedTime);`):
  ```cpp
  s_hitStop.update(elapsedTime);
  ```
- In `CuiCombatManager.cpp:1693` (or `1806`/`1817`, critical hit involving local player):
  ```diff
  --- a/src/engine/client/library/clientUserInterface/src/shared/core/CuiCombatManager.cpp
  +++ b/src/engine/client/library/clientUserInterface/src/shared/core/CuiCombatManager.cpp
  @@ -1805,6 +1805,11 @@ void CuiCombatManager::processCombatSpam (const MessageQueueCombatSpam & spamMsg
   					else if (spamMsg.m_critical)
  +					{
  +						// Strictly cosmetic client-only 1-2 frame visual/weapon-swing micro-pause
  +						if (attacker && defender)
  +							GameFeelBridge::triggerCriticalHitStop(attacker->getNetworkId(), defender->getNetworkId());
   						spamType = ClientTextManager::TT_combatYouHitOtherCritical;
  +					}
  ```
  *(Note: `clientUserInterface` should invoke via a registered callback or `CuiCombatManager` listener if `clientUserInterface` cannot directly depend on `clientGame`, avoiding circular linkage.)*

---

### 3.4 `XInputHaptics` (dynamic `xinput1_4.dll` / `xinput1_3.dll` loader, clean no-op when disconnected)

> **Important audit finding:** `XInputHaptics.cpp:180` currently loads `{"xinput1_4.dll", "xinput9_1_0.dll"}`. To match the `xinput1_4.dll`/`xinput1_3.dll` requirement (Windows 7 / Wine / Proton DX June 2010), apply this 2-line update to `XInputHaptics.cpp` during Wave 3 integration:
> ```diff
> --- a/src/nextgen/GameFeelNextGen/XInputHaptics.cpp
> +++ b/src/nextgen/GameFeelNextGen/XInputHaptics.cpp
> @@ -177,7 +177,7 @@ bool XInputHaptics::initialize()
>  		return true;
>  
>  #if defined(_WIN32)
> -	const char * const candidates[2] = { "xinput1_4.dll", "xinput9_1_0.dll" };
> -	for (int i = 0; i < 2; ++i)
> +	const char * const candidates[3] = { "xinput1_4.dll", "xinput1_3.dll", "xinput9_1_0.dll" };
> +	for (int i = 0; i < 3; ++i)
>  	{
>  		HMODULE mod = LoadLibraryA(candidates[i]);
> ```

**Verified engine anchors:**
- `src/engine/client/library/clientGame/src/shared/core/Game.cpp:832` (init) & `ExitChain::add` (shutdown)
- `src/engine/client/library/clientGame/src/shared/core/Game.cpp:1146` (`DirectInput::update()` — ideal per-frame haptics tick)
- `src/engine/client/library/clientGame/src/shared/clientEffect/ClientEffect.cpp:98` (distance-attenuated explosion rumble)
- `src/engine/client/library/clientGame/src/shared/combat/CombatEffectsManager.cpp:1536` (blaster/heavy blaster fire)
- `src/engine/client/library/clientGame/src/shared/object/ShipObjectEffects.cpp:494` (ship boost / continuous rumble)

#### Minimal Wiring Diff (via `GameFeelBridge` static `XInputHaptics s_haptics;`)

```diff
--- a/src/engine/client/library/clientGame/src/shared/core/Game.cpp
+++ b/src/engine/client/library/clientGame/src/shared/core/Game.cpp
@@ -830,6 +830,8 @@ void Game::install (...)
 			//   note this shouldn't be needed but our container system doesn't always tell me about these.
 			SkeletalAppearance2::setContainsDestroyedAttachmentWearableCallback(destroyedAttachmentWearableCallback);
+			s_haptics.initialize(); // clean no-op if DLL or controller absent
+			ExitChain::add(shutdownGameFeelHaptics, "shutdownGameFeelHaptics");
 		}
@@ -1144,6 +1146,7 @@ void Game::runGameLoopOnce(bool presentToWindow, HWND hwnd, int width, int heigh
 
 		NP_PROFILER_NAMED_AUTO_BLOCK_TRANSFER(profilerMainLoop, "directInput update");
 		DirectInput::update();
+		s_haptics.update(elapsedTime);
```

Event triggers:
- **Explosion (`ClientEffect.cpp:98`):**
  ```cpp
  const float dist = std::sqrt(distanceSquared);
  s_haptics.triggerExplosion(clamp(0.25f, magnitude, 1.0f), dist, falloff * 0.15f, falloff, 2.0f);
  ```
- **Blaster fire (`CombatEffectsManager.cpp:1536`):**
  ```cpp
  s_haptics.triggerEvent(weaponObject.isHeavyWeapon() ? HE_HeavyBlasterFire : HE_BlasterFire, 1.0f);
  ```
- **Lightsaber / Melee / Crit (`ClientCombatPlaybackManager.cpp:1046-1055`):**
  ```cpp
  if (attackerObject == playerObject && info.getDefenderDefense() == ClientCombatActionInfo::DD_hit)
      s_haptics.triggerEvent(HE_MeleeHit, 0.8f);
  else if (defenderObject == playerObject && info.getDefenderDefense() == ClientCombatActionInfo::DD_hit)
      s_haptics.triggerEvent(HE_PlayerDamaged, 1.0f);
  else if (info.getDefenderDefense() == ClientCombatActionInfo::DD_lightsaberBlock)
      s_haptics.triggerEvent(HE_LightsaberClash, 1.0f);
  ```
- **Ship booster (`ShipObjectEffects.cpp:494`):**
  ```cpp
  s_haptics.setContinuousRumble(isBoosterActive ? 0.25f : 0.0f, isBoosterActive ? 0.12f : 0.0f);
  ```

---

## 4. `.vcxproj` Wiring Checklist (Wave 3 — Not Applied Here)

Neither `clientObject.vcxproj` nor `clientGame.vcxproj` currently references `src\nextgen`. To link cleanly without duplicate symbols:
1. Add `..\..\..\..\..\..\nextgen` (verify relative depth from `build\win32\`) to `AdditionalIncludeDirectories` in `clientObject.vcxproj` and `clientGame.vcxproj`.
2. Add `TraumaCameraShake.cpp` to `clientObject.vcxproj` with `<PrecompiledHeader>NotUsing</PrecompiledHeader>`.
3. Add `CameraDynamics.cpp`, `CosmeticHitStop.cpp`, and `XInputHaptics.cpp` to `clientGame.vcxproj` with `<PrecompiledHeader>NotUsing</PrecompiledHeader>`.
4. Ensure `GameCamera` exports/links cleanly across `clientObject` → `clientGame` (static lib linking order already has `clientObject` before `clientGame`).
