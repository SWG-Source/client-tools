# Wave 3 Audio Integration Guide (`clientAudio` + `clientTerrain` + `clientGame`)

All line numbers verified against `${SWG_NEXTGEN}` on 2026-12-19.
Standalone wire header: [`AudioNextGenWire.h`](AudioNextGenWire.h).
Draft unified diff: [`audio_wave3.diff`](audio_wave3.diff).
Machine-readable notes: [`audio_wire_notes.json`](audio_wire_notes.json).

> **Note:** Live engine `.cpp`/`.h` files are NOT edited here while Wave 1 finishes. Apply `audio_wave3.diff` during Wave 3 integration after Wave 1 merges.

---

## 1. `Audio.cpp` — Reverb Room Type & Sample Effects Level

**File:** `src/engine/client/library/clientAudio/src/win32/Audio.cpp`

| Hook | Verified Lines | Current Behavior | Wave 3 Wiring |
|------|---------------|------------------|---------------|
| `Audio::install()` listener init | `1370-1384` | Calls `s_listener.alter()` (no `dt`), then `setRoomType(RT_generic)` | Pass `0.0f` (default arg) to `s_listener.alter(0.0f)` so first frame velocity is zero; initialize `AudioNextGenWireBridge` behind config toggle |
| `Audio::alter(float const deltaTime, Object const *listener)` | `2000-2033` | Calls `s_listener.alter()` at line `2031` discarding `deltaTime` | Pass `deltaTime` into `s_listener.alter(deltaTime)` and mirror listener transform/update to `AudioNextGenWireBridge::instance().getBackend()` |
| `Audio::setRoomType(RoomType const roomType)` | `3868-3903` | Guards on `s_installed && isRoomTypeSupported()`; forwards to `AIL_set_room_type()` | Always mirror `roomType` to `AudioNextGenWireBridge::instance().mirrorSetRoomType(static_cast<int>(roomType))` (even if legacy Miles returns `RT_notSupported`!) |
| `Audio::setSampleEffectsLevel(SampleId const &, float const)` | `3987-4000` | Calls `AIL_set_sample_reverb_levels(sample, clamp(0, effectLevel, 1), 0.0f)` (wet is hardcoded to `0.0f`!) | Mirror `effectLevel` to `AudioNextGenWireBridge::instance().mirrorSampleEffectsLevel(voiceHandle, effectLevel)` and optionally compute wet reverb send when EFX is active |

**Key Defect Found:**
- Line `3997` passes `0.0f` for the wet reverb level parameter in `AIL_set_sample_reverb_levels`, silencing per-sample reverb sends on Miles.
- Line `3870` skips `setRoomType()` entirely if legacy `getRoomType()` returns `RT_notSupported`, so mirroring to OpenAL Soft EFX must happen *outside* the `isRoomTypeSupported()` check.

---

## 2. `GroundEnvironment.cpp` — Interior `CD_roomType` Wiring

**File:** `src/engine/client/library/clientTerrain/src/shared/appearance/GroundEnvironment.cpp`
**Cross-Ref:** `src/engine/client/library/clientObject/src/shared/environment/InteriorEnvironmentBlock.cpp:162` (`getRoomType()`), `InteriorEnvironmentBlockManager.cpp:45,208` (`CD_roomType`).

| Hook | Verified Lines | Current Behavior | Wave 3 Wiring |
|------|---------------|------------------|---------------|
| `GroundEnvironment::getCurrentInteriorEnvironmentBlock()` | `965-968` | Returns `m_currentInteriorEnvironmentBlock` | No callers in the entire repo read `->getRoomType()`! |
| Interior cell block update | `1547-1565` | Updates `m_currentInteriorEnvironmentBlock` when `!m_referenceObject->isInWorldCell()` | Push `desiredInteriorEnvironmentBlock->getRoomType()` to `AudioNextGenWireBridge::instance().onInteriorRoomTypeChanged(...)` (or via `Audio::setRoomType`) |
| World cell return | `1547` (`else` branch) | **Bug:** Never resets `m_currentInteriorEnvironmentBlock` when exiting an interior back into the world cell | Add `else` branch calling `onInteriorRoomTypeChanged(Audio::RT_plain)` (or `RT_generic`) so indoor reverb does not stick outdoors! |

**Important Dependency Note:** `clientTerrain` should NOT take a new circular link dependency on `clientAudio`. Either:
1. Call a lightweight callback registered by `GroundScene` / `Audio::install()`, OR
2. Have `GameMusicManager::update(elapsedTime)` (already in `clientGame`, which already fetches `currentInteriorEnvironmentBlock` at line `379`!) push `currentInteriorEnvironmentBlock->getRoomType()` when `!ms_referenceObject->isInWorldCell()`, and `RT_generic` when `isInWorldCell()`. (Recommended zero-dependency option!)

---

## 3. `SoundObject3d.cpp` — Doppler Velocity From `m_positionPrevious`

**Files:**
- `src/engine/client/library/clientAudio/src/win32/SoundObject3d.h:20`
- `src/engine/client/library/clientAudio/src/win32/SoundObject3d.cpp:32-39`

**Verified Bug at Line 37:**
```cpp
void SoundObject3d::alter()
{
    m_positionPrevious = m_positionCurrent;

    AIL_set_listener_3D_position(m_object, m_positionCurrent.x, m_positionCurrent.y, m_positionCurrent.z);
    AIL_set_listener_3D_velocity_vector(m_object, 0.0f, 0.0f, 0.0f); // <-- ALWAYS ZERO
    AIL_set_listener_3D_orientation(m_object, m_vectorForward.x, m_vectorForward.y, m_vectorForward.z, m_vectorUp.x, m_vectorUp.y, m_vectorUp.z);
}
```
Note TWO bugs here:
1. Line `34` overwrites `m_positionPrevious = m_positionCurrent;` *before* computing velocity!
2. Line `37` hardcodes `(0.0f, 0.0f, 0.0f)`.

**Fix:** Change signature to `void SoundObject3d::alter(float const deltaTime = 0.0f)`, compute clamped velocity via `computeSafeListenerVelocity(...)` **before** overwriting `m_positionPrevious = m_positionCurrent`, pass the result to `AIL_set_listener_3D_velocity_vector()`, and forward `deltaTime` from `Audio.cpp:2031`.

---

## 4. `GameMusicManager.cpp` — Re-enable `computeWaterVolume()`

**File:** `src/engine/client/library/clientGame/src/shared/scene/GameMusicManager.cpp`

| Hook | Verified Lines | Current Behavior | Wave 3 Wiring |
|------|---------------|------------------|---------------|
| Water ambience block | `417-436` | Entire block wrapped in `/* ... */` comment | Uncomment block; apply `waterVolume` gain via `Audio::setSoundVolume(ms_currentWaterSoundId, waterVolume)` (or `AudioNextGenBackend` water ambience state) |
| `computeWaterVolume()` | `617-647` | Fully implemented 5x5 chunk grid water fraction query, normalized to `[0..1]` | Already intact! Also guard `ms_referenceObject` null check and optionally feed `AudioNextGenBackend::setWaterQueryCallback()` |

**Note:** `ms_currentWaterSoundId` fade-out at line `430` (`2.5f` seconds) and `ms_waterSoundTemplateName` load at line `219` / cleanup at line `308` are already fully intact in the file.
