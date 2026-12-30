# AudioNextGen Wire-Up Specification

Read-only hook-point map for integrating `src/nextgen/AudioNextGen/AudioNextGenBackend.{h,cpp}`
into SWG's existing `clientAudio` / `clientGame` / `clientTerrain` / `clientObject` / `sharedTerrain`
libraries. No existing engine files were modified during this audit.

## 0. Enum Parity (Verified 1:1)

| Enum | Legacy Header | AudioNextGen Header | Count | Status |
|------|---------------|---------------------|-------|--------|
| `SoundCategory` | `clientAudio/src/win32/Audio.h:66-85` | `AudioNextGenBackend.h:48-67` | 16 + `SC_count` | Exact match |
| `RoomType` | `clientAudio/src/win32/Audio.h:87-116` | `AudioNextGenBackend.h:74-103` | 26 + `RT_notSupported` | Exact match |

## 1. 3D Listener Update

| Location | Signature / Code | Integration Hook |
|----------|-----------------|------------------|
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:2000-2032` | `void Audio::alter(float const deltaTime, Object const *listener)` | Main per-frame audio update. Copies `listener->getPosition_w()`, `listener->getObjectFrameK_w()` (forward `+Z`), `listener->getObjectFrameJ_w()` (up `+Y`) into `s_listener` and calls `s_listener.alter()`. Call `backend.setListenerTransform(pos, fwd, up, deltaTime)` and `backend.update(deltaTime)` here. |
| `src/engine/client/library/clientAudio/src/win32/SoundObject3d.cpp:32-39` | `void SoundObject3d::alter()` | Legacy Miles call site: `AIL_set_listener_3D_position`, `AIL_set_listener_3D_velocity_vector(0,0,0)` (note: legacy hardcodes zero listener velocity — `AudioNextGenBackend` computes clamped Doppler velocity from `(pos - prevPos) / dt`), `AIL_set_listener_3D_orientation`. |
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:3856` | `Audio::alter(0.0f, s_listenerObject);` | Zero-`dt` immediate sync; `AudioNextGenBackend::computeClampedDopplerVelocity` safely returns `(0,0,0)` when `dt <= 0.0001f`. |
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:4709` | `Audio::getListenerPosition()` | Returns `s_listener.m_positionCurrent`. |
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:5060` | `Audio::getListener()` | Returns `s_listenerObject.getPointer()`. |

**Coordinate convention:** SWG is left-handed Y-up (`+Z` forward, `getObjectFrameK_w()`). OpenAL Soft is right-handed Y-up (`-Z` forward). `AudioNextGenBackend::swgToOpenAl()` negates `z`, applied internally in `setListenerTransform()`, `playVoice()`, `setVoicePosition()`, `setVoiceVelocity()`, and per-frame Doppler updates.

## 2. Play Sound / Sample Upload / Lifecycle

| Location | Signature | Notes |
|----------|-----------|-------|
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:1237-1386` | `bool Audio::install()` | Initialize `AudioNextGenBackend` with `AudioBackendConfig`. Call `setRoomType(RT_generic)` (line 1383). Read `ConfigClientAudio::getObstruction()` / `getOcclusion()` (lines 1385-1386). |
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:1428-1447` | `void Audio::remove()` | Reset room type (line 1434), stop all sounds (line 1447), call `backend.shutdown()`. |
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:474-590` | `SoundId AudioNamespace::playSound(char const *soundPath, Vector const *position, Object const *object, char const *hardPointName, CellProperty const *parentCell)` | Central dispatch after `.snd` template lookup & distance rejection (`rejectSound`). Branches to `attachSound` (lines 546, 564), `playSound3d` (line 550), or `playSound2d` (lines 556, 568). |
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:1815-1861` | `SoundId playSound2d(SoundTemplate const *, Vector const *, CellProperty const *)` | Non-3D / 2D playback seam (`desc.is3d = false`). Also triggers `Audio::fadeAllNonVoiceover()` when `category == Audio::SC_voiceover` (lines 1851-1854), which maps directly to `AudioNextGenBackend::installDefaultSidechainRules()`. |
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:1864-1905` | `SoundId playSound3d(SoundTemplate const *, Vector const &, CellProperty const *)` | 3D playback seam (`desc.is3d = true`, `desc.position`, `desc.category`, `parentCell` for occlusion/portal graph). Triggers voiceover ducking (lines 1896-1899). |
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:2995-3012` | `Audio::startSample` / 3D sample setup | Existing `CLIENT_MILES_DEV_FACADE` seam (`ClientMilesPipe::ScopedSourceImage` wrapping `AIL_set_sample_file`). Decoded PCM bytes feed `createBuffer(SampleBufferDesc)`, then `playVoice(VoicePlayDesc)`. Also calls `setSampleVolume`, `setSampleOcclusion(sound.getOcclusion())`, `setSampleObstruction(sound.getObstruction())`. |
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:3197-3209` | `void Audio::setSampleOcclusion(SampleId const &, float)` | Maps to `backend.setVoiceManualOcclusion(voice, occ, obs)` (or automated via `setOcclusionCallback`). |
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:3212-3224` | `void Audio::setSampleObstruction(SampleId const &, float)` | Same seam as above; note legacy `Sound2::getOcclusion()` / `getObstruction()` (`Sound2.cpp:351-361`) multiply `m_occlusionPercent * Audio::getOcclusion()`. |
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:784-820` | `AudioNamespace::setSoundCategoryVolume` / `getSoundCategoryVolume` | Syncs 1:1 with `backend.setCategoryVolume()` / `getCategoryVolume()`. |

## 3. Cell Change / Interior Transition (Reverb `RoomType`)

| Location | Signature / Code | Notes |
|----------|-----------------|-------|
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:3868-3903` | `void Audio::setRoomType(RoomType const roomType)` | Forward directly to `backend.setRoomType(static_cast<swg::nextgen::audio::RoomType>(roomType))`. Note: legacy Miles maps `RT_carpetedHallway` to `ENVIRONMENT_HALLWAY` (line 3878), whereas `AudioNextGenBackend` has a distinct `RT_carpetedHallway` preset. |
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:3906-3945` | `Audio::RoomType Audio::getRoomType()` | Return `static_cast<Audio::RoomType>(backend.getRoomType())` when backend is active. |
| `src/engine/client/library/clientAudio/src/win32/Audio.cpp:4246-4249` | `bool Audio::isRoomTypeSupported()` | Return `backend.getTelemetry().efxActive` when backend is active. |
| `src/engine/client/library/clientObject/src/shared/environment/InteriorEnvironmentBlockManager.cpp:45,208` | `CD_roomType` -> `data.m_roomType` | Loads room type int from `interior.iff` datatable. |
| `src/engine/client/library/clientObject/src/shared/environment/InteriorEnvironmentBlock.cpp:162` | `int InteriorEnvironmentBlock::getRoomType() const` | Accessor for a cell's `RoomType` int value. |
| `src/engine/client/library/clientTerrain/src/shared/appearance/GroundEnvironment.cpp:1547-1565` | `if (!m_referenceObject->isInWorldCell())` cell block check | **Primary cell-change transition hook.** When `desiredInteriorEnvironmentBlock != m_currentInteriorEnvironmentBlock` (line 1558), call `Audio::setRoomType(static_cast<Audio::RoomType>(desiredInteriorEnvironmentBlock->getRoomType()))`. When returning to world cell (`isInWorldCell()`), select outdoor `RoomType` (e.g., `RT_plain`, `RT_forest`, `RT_mountains`, `RT_city`). **Note:** Currently nothing in `src/engine/client/library/` calls `Audio::setRoomType` except `Audio::install()` and `Audio::remove()` with `RT_generic`! |
| `src/engine/client/library/clientGame/src/shared/object/CellObject.cpp:273-287` | `CellObject` initialization | Fetches `InteriorEnvironmentBlockManager::getEnvironmentBlock(pobShortName, cellName)` for fog/env texture; does not touch `Audio::setRoomType`. |
| `src/engine/client/library/clientGame/src/shared/scene/GameMusicManager.cpp:379-415` | `GameMusicManager` update | Reads `clientProceduralTerrainAppearance->getCurrentInteriorEnvironmentBlock()` to switch day/night interior ambient loops. |

## 4. Footstep Surface Trigger

| Location | Signature / Code | Notes |
|----------|-----------------|-------|
| `src/engine/client/library/clientGame/src/shared/animation/GameAnimationMessageCallback.cpp:56,120-168` | `getSurfaceType(Object const *object)` | Resolves surface suffix for footsteps: checks `SharedObjectTemplate::getSurfaceType()` (`ST_other`, `ST_metal`, `ST_stone`, `ST_wood`) on floors, `terrainObject->isBelowWater(pos)` -> `cms_waterNameSuffix` (line 146), `terrainObject->getSurfaceProperties(pos)` on terrain (line 150), or `InteriorEnvironmentBlockManager::getEnvironmentBlock(pobShortName, cellName)->getSurfaceType()` inside cells (line 164). |
| `src/engine/client/library/clientGame/src/shared/animation/GameAnimationMessageCallback.cpp:295-311` | `event_footstep` handler | Builds `footstep_<surfaceType>` event name and calls `ClientEventManager::playEvent(CrcLowerString(buffer), object, CrcLowerString::empty)`. |
| `src/engine/client/library/clientGame/src/shared/animation/GameAnimationMessageCallback.cpp:342-358` | `hpevent_<hardpoint>_footstep` handler | Hardpoint-positioned variant (`ClientEventManager::playEvent(..., hardpointName)`). Feed hardpoint world position to `VoicePlayDesc::position` with `SC_movement` category and interior `RoomType` reverb / occlusion. |
| `src/engine/client/library/clientGame/src/shared/object/CreatureObject.cpp:5958-5985` | Creature surface type lookup | Secondary interior cell surface type lookup via `InteriorEnvironmentBlockManager::getEnvironmentBlock(pobShortName, cellName)->getSurfaceType()` (with null checks). |

## 5. Water Depth & Proximity Query

| Location | Signature / Code | Notes |
|----------|-----------------|-------|
| `src/engine/client/library/clientGame/src/shared/scene/GameMusicManager.cpp:417-436` | Commented-out water ambience block | Previously called `computeWaterVolume()` and played `ms_waterSoundTemplateName` when `ms_referenceObject->isInWorldCell() && waterVolume > 0.f`. |
| `src/engine/client/library/clientGame/src/shared/scene/GameMusicManager.cpp:617-647` | `float GameMusicManagerNamespace::computeWaterVolume()` | Scans 5x5 chunk grid around `ms_referenceObject->getPosition_w()` via `terrainObject->calculateChunkX/Z` and `terrainObject->getWater(x, z)`, clamping `count` to `total / 2`. Directly mirrored by `AudioNextGenBackend::computeWaterVolumeFromChunkGrid()`. |
| `src/engine/shared/library/sharedTerrain/src/shared/object/TerrainObject.cpp:319-350` | `bool TerrainObject::getWaterHeight(const Vector& position_w, float& height[, TerrainGeneratorWaterType&, bool]) const` | Returns `true` and fills `height` (world Y water plane) if water exists at `(x, z)`. Uses single-entry position cache `ms_useCache`. |
| `src/engine/shared/library/sharedTerrain/src/shared/object/TerrainObject.cpp:362-374` | `bool TerrainObject::isBelowWater(const Vector& position_w[, TerrainGeneratorWaterType&, bool]) const` | Convenience wrapper returning `getWaterHeight(position_w, waterHeight) && (position_w.y < waterHeight)`. |
| `src/engine/shared/library/sharedTerrain/src/shared/object/TerrainObject.cpp:378-395` | `bool TerrainObject::getWater(const Rectangle2d&) const` / `bool TerrainObject::getWater(int chunkX, int chunkZ) const` | Chunk-level water presence query used by `computeWaterVolume()`. |
| `src/engine/shared/library/sharedTerrain/src/shared/object/TerrainObject.cpp:441-451` | `int TerrainObject::calculateChunkX/Z(const Vector& position_w) const` | Converts world position to terrain chunk indices for the 5x5 proximity scan. |

**Recommended `WaterQueryFn` implementation:**
```cpp
static swg::nextgen::audio::WaterQueryResult querySwgWater(
    const swg::nextgen::audio::Vec3 & listenerPos, void * /*userData*/)
{
    swg::nextgen::audio::WaterQueryResult out = { false, 0.0f, 9999.0f, 0.0f, false };
    const TerrainObject * const terrain = TerrainObject::getInstance();
    if (!terrain)
        return out;

    const Vector pos(listenerPos.x, listenerPos.y, listenerPos.z);
    const int cx = terrain->calculateChunkX(pos);
    const int cz = terrain->calculateChunkZ(pos);
    int total = 0, waterCount = 0;
    for (int z = cz - 2; z <= cz + 2; ++z)
        for (int x = cx - 2; x <= cx + 2; ++x)
        {
            ++total;
            if (terrain->getWater(x, z))
                ++waterCount;
        }

    float waterY = 0.0f;
    const bool hasWaterHere = terrain->getWaterHeight(pos, waterY);
    out.valid              = true;
    out.localWaterFraction = swg::nextgen::audio::AudioNextGenBackend::computeWaterVolumeFromChunkGrid(
                                 waterCount, total, hasWaterHere ? 0.0f : 24.0f, 48.0f);
    out.distanceToShore    = hasWaterHere ? 0.0f : 24.0f; // refine with neighbor chunk distance
    out.waterSurfaceHeight = hasWaterHere ? waterY : 0.0f;
    out.listenerSubmerged  = hasWaterHere && (pos.y < waterY);
    return out;
}
```

## 6. Critical Pre-Wireup Findings in `AudioNextGenBackend.cpp`

> **Must fix before live OpenAL Soft integration** (not edited here per read-only constraint):

1. **Shifted EFX `AL_EAXREVERB_*` enum constants (`AudioNextGenBackend.cpp:193-203`)**:
   Missing `AL_EAXREVERB_REFLECTIONS_PAN` (`0x000B`) and `AL_EAXREVERB_LATE_REVERB_PAN` (`0x000E`), shifting 11 constants by +1 or +2 compared to `/usr/include/AL/efx.h`:
   - `kAL_EAXREVERB_LATE_REVERB_GAIN`: `0x000D` -> must be `0x000C`
   - `kAL_EAXREVERB_LATE_REVERB_DELAY`: `0x000E` -> must be `0x000D`
   - `kAL_EAXREVERB_ECHO_TIME`: `0x0011` -> must be `0x000F`
   - `kAL_EAXREVERB_ECHO_DEPTH`: `0x0012` -> must be `0x0010`
   - `kAL_EAXREVERB_MODULATION_TIME`: `0x0013` -> must be `0x0011`
   - `kAL_EAXREVERB_MODULATION_DEPTH`: `0x0014` -> must be `0x0012`
   - `kAL_EAXREVERB_AIR_ABSORPTION_GAINHF`: `0x0015` -> must be `0x0013`
   - `kAL_EAXREVERB_HFREFERENCE`: `0x0016` -> must be `0x0014`
   - `kAL_EAXREVERB_LFREFERENCE`: `0x0017` -> must be `0x0015`
   - `kAL_EAXREVERB_ROOM_ROLLOFF_FACTOR`: `0x0018` -> must be `0x0016`
   - `kAL_EAXREVERB_DECAY_HFLIMIT`: `0x0019` -> must be `0x0017`
2. **NaN/Inf guard missing in `computeClampedDopplerVelocity` (`AudioNextGenBackend.cpp:1614-1639`)** and `update()` water ambience (`AudioNextGenBackend.cpp:1081-1091`).
3. **`playVoice` returns `INVALID_BUFFER_HANDLE` instead of `INVALID_VOICE_HANDLE` (`AudioNextGenBackend.cpp:1446`)** (both are `0u`, semantic mismatch).
4. **Hardcoded `48.0f` fade distance** in `update()` water query (`AudioNextGenBackend.cpp:1082`).
5. **Minor `-Wsign-conversion` warnings** at lines `1478` and `1482` (`m_impl->voices[chosenIdx]` with `int chosenIdx`).
