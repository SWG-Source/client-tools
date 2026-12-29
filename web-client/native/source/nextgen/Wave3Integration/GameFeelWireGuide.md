# Wave 3 GameFeel Integration Guide (`clientObject` + `clientGame` + `clientSkeletalAnimation`)

All line numbers verified against `${SWG_NEXTGEN}` on 2026-12-19.
Standalone wire header: [`GameFeelNextGenWire.h`](GameFeelNextGenWire.h).
Draft unified diff: [`gamefeel_wave3.diff`](gamefeel_wave3.diff).
Machine-readable notes: [`gamefeel_wire_notes.json`](gamefeel_wire_notes.json).

> **Note:** Live engine `.cpp`/`.h` files are NOT edited here while Wave 1 finishes. Apply `gamefeel_wave3.diff` during Wave 3 integration after Wave 1 merges.

---

## 1. `GameCamera.cpp:143-179` — Fixing the Double-Tick Jitter Bug + Trauma^2 Shake

**File:** `src/engine/client/library/clientObject/src/shared/camera/GameCamera.cpp`

| Hook | Verified Lines | Current Defect | Wave 3 Fix |
|------|---------------|----------------|------------|
| `GameCamera::jitter(...)` | `143-150` | Stores `m_jitterDirection_w` (`146`) and `m_jitterFrequency` (`148`), never used in `alter()` | Forward into `GameFeelNextGenWireBridge::instance().onLegacyJitter(...)` |
| `GameCamera::alter(float elapsedTime)` | `163-180` | **BUG:** Calls `m_jitterTimer.updateZero(elapsedTime)` **twice** per frame — at line `167` AND line `177`! Expiring shake at 2× speed. Also ignores direction and frequency and uses pure white-noise `Random::randomReal()` | Remove both legacy `updateZero` calls; call `tickFrame(elapsedTime, basis)` **once per frame** and apply 6-DOF Perlin trauma² `yaw_o`, `pitch_o`, `roll_o`, and `move_o(translation)` |

---

## 2. `FreeChaseCamera.cpp:553, 626, 640` — Critically-Damped Follow, Turn, Zoom & Offset

**File:** `src/engine/client/library/clientGame/src/shared/camera/FreeChaseCamera.cpp`

| Hook | Verified Lines | Current Defect | Wave 3 Fix |
|------|---------------|----------------|------------|
| Turn-rate smoothing | `551-558` (lines `553`, `557`) | `linearInterpolate(m_lastTurnRate, turnTotal, elapsedTime)` is framerate-dependent | Replace with framerate-independent critically-damped smoothing / exponential decay `1 - exp(-lambda * dt)` |
| Zoom smoothing | `602` | `linearInterpolate(m_currentZoom, m_zoom, ms_cameraZoomSpeed)` ignores `elapsedTime` entirely! | Drive via `CameraFollowSmoother` (`zoomSmoothTime`) |
| Camera target snap | `626` | `setTransform_o2p(targetObject->getTransform_o2c())` hard-snaps position with zero lag or look-ahead | Feed target pos into `CameraFollowSmoother` + `CameraLookAhead` (tethered to `maxPositionLagMeters = 6.0f` for speeders/ships) |
| Shoulder/posture offset | `640` | `Vector::linearInterpolate(m_offset, m_desiredOffset, elapsedTime)` is framerate-dependent | Drive via `CameraFollowSmoother` (`offsetSmoothTime`) |
| Dynamic FOV (bonus) | post-`pitch_o` (`650`) | Static FOV regardless of sprint/speeder/booster | Feed speed/sprint/booster state into `DynamicFovController::updateRad(...)` |

---

## 3. `ClientCombatPlaybackManager.cpp` — Cosmetic Hit-Stop & Combat Haptics

**File:** `src/engine/client/library/clientGame/src/shared/combat/ClientCombatPlaybackManager.cpp`

| Hook | Verified Lines | Current Behavior | Wave 3 Wiring |
|------|---------------|------------------|---------------|
| Player attacker/defender hit check | `1046-1055` | Bumps playback script priority on `DD_hit` | Trigger `onCombatHit(attackerId, defenderId, isAttacker, isDefender, info.getDamageAmount())` for 2–4 frame cosmetic hit-stop + `HE_MeleeHit` / `HE_MeleeHeavyHit` / `HE_PlayerDamaged` rumble |
| Deferred damage hook | `1977-1981` | Queues floating combat damage text when `damageAmount != 0` | Alternative single call-site if hit-stop should fire only on non-zero damage hits |

**Architectural Guarantee:** `CosmeticHitStop` **never** modifies `Clock`, `Game::getElapsedTime()`, movement, physics, combat cooldowns, or network packets. It exclusively gates `deltaTime` inside `SkeletalAppearance2::alter(deltaTime)` at `SkeletalAppearance2.cpp:1464`.

---

## 4. `ClientEffect.cpp` — Distance-Attenuated Trauma & XInput Rumble

**File:** `src/engine/client/library/clientGame/src/shared/clientEffect/ClientEffect.cpp`

| Hook | Verified Lines | Current Behavior | Wave 3 Wiring |
|------|---------------|------------------|---------------|
| `ClientEffect::shakeCamera(...)` | `83-102` (call at `98`) | Passes hardcoded `Vector::unitX` into `camera->jitter(...)` ignoring real explosion direction! | Compute normalized `(cameraPos - objectPosition_w)` and call `getShake().addExplosionTrauma(...)` |
| `ClientEffect::playForceFeedbackEffect(...)` | `106-114` | Only invokes legacy DirectInput `forceFeedbackTemplate->playEffect(iterations)` | Also invoke `onClientEffectImpact(distanceFromEffectToPlayer, range, 0.85f)` for modern XInput rumble (`xinput1_4.dll` with `xinput9_1_0.dll` fallback) |
| `PositionClientEffect::execute()` | `242`, `258` | Calls `shakeCamera` and `playForceFeedbackEffect` | Automatically benefits from both hooks above |
| `ObjectClientEffect::execute()` | `320`, `412` | Calls `shakeCamera` and `playForceFeedbackEffect` | Automatically benefits from both hooks above |
