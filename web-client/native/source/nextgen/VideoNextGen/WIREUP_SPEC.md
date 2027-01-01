# VideoNextGen Wire-Up Specification (`binkw32.dll` / `PipeBinkVideo` -> Native x64 FFmpeg)

> **Status:** Design & integration spec (100% read-only against `src/engine/`).  
> **Companion header:** [`FfmpegBinkVideoAdapter.h`](file://${SWG_NEXTGEN_SRC}/nextgen/VideoNextGen/FfmpegBinkVideoAdapter.h)  
> **Decoder header:** [`VideoNextGenDecoder.h`](file://${SWG_NEXTGEN_SRC}/nextgen/VideoNextGen/VideoNextGenDecoder.h)  
> **Toolchain target:** Visual Studio 2013 Update 5 (`v120`), x64, strict C++11 subset.  
> **License constraint:** **Zero LGPL static linking.** All FFmpeg shared libraries are loaded dynamically at runtime via `LoadLibrary`/`GetProcAddress`.

---

## 1. Architecture Overview

```
CutScene::start()
  └─ VideoList::fetch(name)                        [VideoList.cpp:99]
       ├─ (kill-switch ON && DLLs + ABI bridge OK)
       │    └─ FfmpegBinkVideoAdapter::create()    [FfmpegBinkVideoAdapter.h]
       │         ├─ VideoNextGenDecoder            [VideoNextGenDecoder.h]
       │         │    ├─ TreeFile -> AVIOContext   (requested movie, no temporary files)
       │         │    ├─ BGRA frame -> VideoBlit   (VideoBlit::doFrame + draw)
       │         │    └─ PCM16 -> AudioNextGen     (SampleBufferDesc handoff)
       │         └─ returns Video* (1:1 vtable)
       └─ (kill-switch OFF OR create() returns NULL)
            └─ PipeBinkVideo::create(name)         [VideoList.cpp:131] (x64 dev facade)
               OR BinkVideo::newBinkVideo(name)    [VideoList.cpp:133] (legacy Win32)

Game::mainLoop()
  ├─ VideoPlaybackManager::service()               [Game.cpp:1084,1130,1164,1195,1249]
  ├─ VideoPlaybackManager::performDrawing()        [Game.cpp:1224] (inside beginScene/endScene)
  └─ VideoPlaybackManager::performBlitting()       [Game.cpp:1228] (fallback when !canStretchBlt)
```

`VideoPlaybackManager` contains **no factory logic** — it only tracks and dispatches `Video &` instances already created by `VideoList::fetch()`.

---

## 2. Exact `src/engine/` Hook Points (`file:line`)

### 2.1 Base Interface & Refcounting
| Symbol | File:Line | Role |
|---|---|---|
| `class Video` | `src/engine/client/library/clientGraphics/src/shared/Video.h:17-85` | Pure/virtual playback interface inherited 1:1 by `FfmpegBinkVideoAdapter` |
| `Video::fetch()` / `Video::release()` | `src/engine/client/library/clientGraphics/src/shared/Video.cpp:53-73` | Refcount management; `release()` invokes `_onVideoDelete(this)` and `delete this` via `protected virtual ~Video()` |
| `Video::setLooping(bool)` | `src/engine/client/library/clientGraphics/src/shared/Video.cpp:124-128` | Base writes `m_looping`; adapter overrides to also forward to `m_decoder.setLooping()` |

### 2.2 Factory & Lifecycle Hook (Primary Integration Site)
| Symbol | File:Line | Current Behavior | Wire-Up Change |
|---|---|---|---|
| `VideoList::install(void *)` | `src/engine/client/library/clientGraphics/src/shared/VideoList.cpp:65-80` | Calls `PipeBinkVideoNamespace::install(hMilesDigitalDriver)` (line 68) under `CLIENT_MILES_DEV_FACADE` or `BinkVideoNamespace::install(...)` (line 70) | Keep legacy install active as fallback; also call `FfmpegBinkVideoNamespace::install(hostCallbacks, hMilesDigitalDriver)` with `host.enableFfmpegDecoder` driven by kill-switch |
| `VideoListNamespace::remove()` | `src/engine/client/library/clientGraphics/src/shared/VideoList.cpp:84-95` | Calls `PipeBinkVideoNamespace::remove()` (line 91) or `BinkVideoNamespace::remove()` (line 93) | Call `FfmpegBinkVideoNamespace::remove()` before removing fallback backend |
| `VideoList::fetch(const char *)` | `src/engine/client/library/clientGraphics/src/shared/VideoList.cpp:99-151` | Lines 130-134 construct `PipeBinkVideo::create(name)` (line 131) or `BinkVideo::newBinkVideo(name)` (line 133) | Try `FfmpegBinkVideoAdapter::create(name)` first; if it returns `0`, fall through to `PipeBinkVideo::create(name)` / `BinkVideo::newBinkVideo(name)` |
| `VideoListNamespace::_onVideoDelete` | `src/engine/client/library/clientGraphics/src/shared/VideoList.cpp:155-173` | Erases video from `s_videoMap` on refcount drop to 0 | No change required |
| Caller of `VideoList::install` | `src/game/client/application/SwgClient/src/win32/ClientMain.cpp:449` | `VideoList::install(Audio::getMilesDigitalDriver());` | No change required |

> **Pre-existing quirk noted (do not silently break):** In `VideoList.cpp:122-127`, a cache hit calls `i->second->fetch();` without assigning `result = i->second;`, so `VideoList::fetch()` returns `NULL` for an already-cached video name. Leave as-is unless explicitly fixed in a dedicated engine patch.

### 2.3 Playback Manager & Frame Loop
| Symbol | File:Line | Role |
|---|---|---|
| `VideoPlaybackManager::insert` | `VideoPlaybackManager.h:16`, `VideoPlaybackManager.cpp:60-76` | Calls `i_video.fetch()` and stores `VideoInfo` |
| `VideoPlaybackManager::remove` | `VideoPlaybackManager.h:17`, `VideoPlaybackManager.cpp:80-90` | Calls `m_video->release()` and erases entry |
| `VideoPlaybackManager::has` | `VideoPlaybackManager.h:18`, `VideoPlaybackManager.cpp:94-99` | Active check used by `CutScene::isPlaying()` |
| `VideoPlaybackManager::setPosition` | `VideoPlaybackManager.h:20-21`, `VideoPlaybackManager.cpp:103-131` | Stores `m_screenX`, `m_screenY`, `m_screenCX`, `m_screenCY` |
| `VideoPlaybackManager::service()` | `VideoPlaybackManager.h:23`, `VideoPlaybackManager.cpp:135-142` | Calls `info.m_video->service()` |
| `VideoPlaybackManager::performDrawing()` | `VideoPlaybackManager.h:24`, `VideoPlaybackManager.cpp:146-153` | Calls `info.m_video->performDrawing(x, y, cx, cy)` |
| `VideoPlaybackManager::performBlitting()` | `VideoPlaybackManager.h:25`, `VideoPlaybackManager.cpp:157-164` | Calls `info.m_video->performBlitting(x, y)` |
| Frame loop `service()` ticks | `src/engine/client/library/clientGame/src/shared/core/Game.cpp:1084,1130,1164,1195,1249` | Multiple calls per frame (matching legacy Bink expectation) |
| Frame loop `performDrawing()` | `src/engine/client/library/clientGame/src/shared/core/Game.cpp:1224` | Inside `Graphics::beginScene()` / `Graphics::endScene()` |
| Frame loop `performBlitting()` | `src/engine/client/library/clientGame/src/shared/core/Game.cpp:1228` | After `Graphics::endScene()`, before `Graphics::present()` |

### 2.4 Cutscene Caller & Volume Semantics
| Site | File:Line | Behavior |
|---|---|---|
| Open movie | `CutScene.cpp:179` | `s_video = VideoList::fetch(i_videoName);` |
| Insert & position | `CutScene.cpp:188,193,195,220` | If `s_video->canStretchBlt()` -> full render-target rect; else centers native dimensions (and may resize to 640×480) |
| Volume scaling | `CutScene.cpp:228-230` | `videoVolume = int(effectsVolume * masterVolume * 32768.0f); s_video->setVolume(0, videoVolume);` |
| Audio ducking/silence | `CutScene.cpp:232,235` | Calls `Audio::silenceAllNonBackgroundMusic()` and `Audio::setBackGroundMusicVolume(0)` **immediately after** `setVolume(0, videoVolume)` |
| Stop & release | `CutScene.cpp:255-256` | `VideoPlaybackManager::remove(*s_video); s_video->release();` |

### 2.5 Build Project Entry
| File:Line | Note |
|---|---|
| `src/engine/client/library/clientGraphics/build/win32/clientGraphics.vcxproj:288-290` | `PipeBinkVideo.cpp` is compiled only when `ClientMilesDevelopment=='true' && Platform=='x64' && (Debug|Release)` |
| `src/engine/client/library/clientGraphics/build/win32/clientGraphics.vcxproj:291-293` | `VideoBlit.cpp` (already shared between `BinkVideo` and `PipeBinkVideo`) |

When wiring into `clientGraphics.vcxproj`:
1. Add `src/nextgen/VideoNextGen` to `AdditionalIncludeDirectories` (or include via relative path from `VideoList.cpp`).
2. Add `..\..\..\..\..\nextgen\VideoNextGen\VideoNextGenDecoder.cpp` as a `<ClCompile>` entry for x64 builds.
3. No extra `.cpp` is required for `FfmpegBinkVideoAdapter.h` (header-only adapter).
4. **Do NOT add any FFmpeg `.lib` import libraries** to `<AdditionalDependencies>`.

---

## 3. Verified 1:1 `Video` Virtual Method Parity

| # | `Video.h` Declaration (line) | `PipeBinkVideo.h` (line) | `FfmpegBinkVideoAdapter.h` | Exact Match? |
|---|---|---|---|---|
| 1 | `virtual int getWidth() const=0;` (26) | `virtual int getWidth() const;` (20) | `virtual int getWidth() const override` | YES |
| 2 | `virtual int getHeight() const=0;` (27) | `virtual int getHeight() const;` (21) | `virtual int getHeight() const override` | YES |
| 3 | `virtual int getLoopCount() const=0;` (29) | `virtual int getLoopCount() const;` (22) | `virtual int getLoopCount() const override` | YES |
| 4 | `virtual bool setLooping(bool shouldVideoLoop);` (32) | *(inherited from `Video`)* | `virtual bool setLooping(bool shouldVideoLoop) override` | YES (forwards to base + decoder) |
| 5 | `virtual bool canStretchBlt() const;` (34) | `virtual bool canStretchBlt() const;` (23) | `virtual bool canStretchBlt() const override` | YES |
| 6 | `virtual bool pause(bool enable);` (41) | `virtual bool pause(bool enabled);` (24) | `virtual bool pause(bool enable) override` | YES |
| 7 | `virtual bool setVideoOnOff(bool on);` (49) | `virtual bool setVideoOnOff(bool enabled);` (25) | `virtual bool setVideoOnOff(bool on) override` | YES |
| 8 | `virtual bool setSoundOnOff(bool on);` (57) | `virtual bool setSoundOnOff(bool enabled);` (26) | `virtual bool setSoundOnOff(bool on) override` | YES |
| 9 | `virtual void service();` (61) | `virtual void service();` (28) | `virtual void service() override` | YES |
| 10 | `virtual bool performDrawing(int screenX, int screenY, int screenCX, int screenCY);` (62) | `virtual bool performDrawing(int x, int y, int width, int height);` (29) | `virtual bool performDrawing(int screenX, int screenY, int screenCX, int screenCY) override` | YES |
| 11 | `virtual bool performBlitting(int screenX, int screenY);` (63) | `virtual bool performBlitting(int x, int y);` (30) | `virtual bool performBlitting(int screenX, int screenY) override` | YES |
| 12 | `virtual void setVolume(unsigned trackID, int volume);` (67) | `virtual void setVolume(unsigned track, int volume);` (27) | `virtual void setVolume(unsigned trackID, int volume) override` | YES |
| 13 | `protected: virtual ~Video();` (79) | `private: virtual ~PipeBinkVideo();` (34) | `private: virtual ~FfmpegBinkVideoAdapter() override` | YES |

---

## 4. `TreeFile` VFS Stream Bridging (`BinkTreeFileIO` -> `AVIOContext`)

Legacy `BinkTreeFileIO.cpp` bridges Bink's `BINKIO` callbacks to SWG's `TreeFile` / `AbstractFile`. Note that `BinkTreeFileIO.cpp:32` casts `AbstractFile *` to `U32` — **unsafe on x64**! `VideoNextGenDecoder` avoids this completely by passing `void *` handles through `VideoVfsStreamCallbacks` (`VideoNextGenDecoder.h:111-143`) into `avio_alloc_context` (`kIoBufferSize = 64 * 1024`).

| `BinkTreeFileIO.cpp` Operation | `AbstractFile` / `TreeFile` Method | `VideoVfsStreamCallbacks` Mapping |
|---|---|---|
| `radopen` (lines 29-33) | `TreeFile::open(vfsPath, AbstractFile::PriorityAudioVideo, true)` (`TreeFile.h:85`) | `open(userData, vfsPath)` -> returns `static_cast<void *>(file)` or `0` |
| `radread` (lines 54-62) | `f->read(buffer, size)` (`AbstractFile.h:86`) | `read(handle, buffer, size)` -> returns bytes read (`>0`), `0` on EOF, `<0` on error |
| `radseekbegin` (lines 35-39) | `f->seek(AbstractFile::SeekBegin, offset)` (`AbstractFile.h:78`) | `whence == VVFS_SEEK_SET` (`0`) -> `f->seek(SeekBegin, static_cast<int>(offset))` then return `f->tell()` |
| `radseekcur` (lines 41-52) | `f->seek(AbstractFile::SeekCurrent, offset)` + `f->tell()` (`AbstractFile.h:68,78`) | `whence == VVFS_SEEK_CUR` (`1`) -> `f->seek(SeekCurrent, static_cast<int>(offset))` then return `f->tell()` |
| *(end seek)* | `f->seek(AbstractFile::SeekEnd, offset)` (`AbstractFile.h:32,78`) | `whence == VVFS_SEEK_END` (`2`) -> `f->seek(SeekEnd, static_cast<int>(offset))` then return `f->tell()` |
| *(file size)* | `f->length()` (`AbstractFile.h:61`) | `whence == VVFS_AVSEEK_SIZE` (`0x10000`) -> return `static_cast<int64_t>(f->length())` |
| `radclose` (lines 64-69) | `f->close(); delete f;` (`AbstractFile.h:109`) | `close(handle)` |

**Reference host glue (in `VideoList.cpp`):**
```cpp
static void * swgVfsOpen(void *, const char * vfsPath)
{
	return TreeFile::open(vfsPath, AbstractFile::PriorityAudioVideo, true);
}

static int swgVfsRead(void * handle, uint8_t * buffer, int size)
{
	if (!handle || !buffer || size <= 0)
		return -1;
	AbstractFile * f = static_cast<AbstractFile *>(handle);
	const int n = f->read(buffer, size);
	return (n < 0) ? -1 : n;
}

static int64_t swgVfsSeek(void * handle, int64_t offset, int whence)
{
	if (!handle)
		return -1;
	AbstractFile * f = static_cast<AbstractFile *>(handle);
	if (whence == swg::nextgen::video::VVFS_AVSEEK_SIZE)
		return static_cast<int64_t>(f->length());
	if (offset < (std::numeric_limits<int>::min)() || offset > (std::numeric_limits<int>::max)())
		return -1;

	AbstractFile::SeekType origin = AbstractFile::SeekBegin;
	if (whence == swg::nextgen::video::VVFS_SEEK_CUR)
		origin = AbstractFile::SeekCurrent;
	else if (whence == swg::nextgen::video::VVFS_SEEK_END)
		origin = AbstractFile::SeekEnd;
	else if (whence != swg::nextgen::video::VVFS_SEEK_SET)
		return -1;

	if (!f->seek(origin, static_cast<int>(offset)))
		return -1;
	return static_cast<int64_t>(f->tell());
}

static void swgVfsClose(void * handle)
{
	if (!handle)
		return;
	AbstractFile * f = static_cast<AbstractFile *>(handle);
	f->close();
	delete f;
}
```

**Notes:**
- `VideoNextGenDecoder::openFromVfs()` normalizes the requested path and streams that file through `swgVfsOpen()`. If the file is missing, playback fails immediately.
- `AbstractFile::seek` and `AbstractFile::length` use 32-bit signed `int`, so the bounds check rejects offsets outside `int` range cleanly.
- If `openFromVfs()` runs on a worker thread, install `PerThreadData` first (matching `BinkTreeFileIO.cpp:188-194`); main-thread decode requires no extra setup.

---

## 5. `VideoBlit` BGRA Upload Path

`VideoBlit` (`src/engine/client/library/clientGraphics/src/Bink/VideoBlit.{h,cpp}`) is already shared by `BinkVideo` and `PipeBinkVideo` and expects **32-bit `TF_ARGB_8888`** (little-endian memory layout: `B, G, R, A`, matching `AV_PIX_FMT_BGRA` and `BINKSURFACE32A`).

| Step | Location | Exact Action |
|---|---|---|
| 1. Device lifecycle | `PipeBinkVideo.cpp:13-21,39-41,49-51` | `VideoBlit::construct()` creates 1024×1024 `TCF_dynamic` `TF_ARGB_8888` texture (`VideoBlit.cpp:23,38-39`) and binds `shader/video_blit.sht` (`VideoBlit.cpp:45,53`) |
| 2. Availability query | `FfmpegBinkHostCallbacks::dynamicTexturesAvailable` | Returns `PipeBinkVideoNamespace::dynamicTextures` |
| 3. Frame upload | `VideoBlit.cpp:110-134` | When `hasNewFrame` is true, call `VideoBlit::doFrame(copyContext, copyFn)` -> locks texture, invokes `FfmpegBinkVideoAdapter::copyTexture(self, destPixels, pitch, height)` -> calls `m_decoder.copyLastBgraTo(pixels, pitch, height)`, unlocks texture |
| 4. Quad draw | `VideoBlit.cpp:138-213` | Call `VideoBlit::draw(video, screenX, screenY, screenCX, screenCY)` |
| 5. Software fallback | `FfmpegBinkVideoAdapter::performBlitting()` | Only when `!canStretchBlt()`: locks backbuffer via `Graphics::lockBackBuffer`, validates destination bounds and 32-bit `colorBits==24 && alphaBits==8`, copies via `copyLastBgraTo()`, unlocks |

> `VideoBlit.cpp` uses a 1024 × 1024 texture. Classic cutscenes such as 640 × 480 and 800 × 600 fit within this limit.

---

## 6. `AudioNextGenBackend` PCM16 Handoff

`VideoNextGenDecoder` emits interleaved signed 16-bit PCM via `VideoAudioPcm16Callback` (`VideoNextGenDecoder.h:171-189`):

```cpp
struct VideoAudioPcm16Desc
{
	const int16_t * samples;      // Interleaved signed 16-bit PCM
	int             frameCount;   // Samples per channel
	int             channels;     // Typically 1 (mono) or 2 (stereo)
	int             sampleRateHz;
	double          ptsSeconds;
};
```

### Mapping to `AudioNextGenBackend` (`src/nextgen/AudioNextGen/AudioNextGenBackend.h:114-130`)
| `VideoAudioPcm16Desc` Field | `SampleBufferDesc` Field | Notes |
|---|---|---|
| `pcm.samples` | `desc.data` | Interleaved `int16_t` |
| `pcm.frameCount * pcm.channels * sizeof(int16_t)` | `desc.byteSize` | Validate overflow & `> 0` |
| `static_cast<uint32_t>(pcm.sampleRateHz)` | `desc.sampleRateHz` | Validate `> 0` |
| `pcm.channels == 1` -> `SF_mono16`, `pcm.channels == 2` -> `SF_stereo16` | `desc.format` | Reject/downmix unsupported channel counts (`> 2`) |

### Integration Requirements & Gaps to Close Before Enabling Cutscene Audio
1. **Streaming queue gap:** `AudioNextGenBackend` currently exposes one-shot `createBuffer()` (`AudioNextGenBackend.h:425`) + `playVoice()` (`AudioNextGenBackend.h:429`). For continuous multi-second cutscene audio without voice-per-frame clicks, add a bounded OpenAL Soft streaming queue (`alSourceQueueBuffers` / `alSourceUnqueueBuffers`, e.g., 4× 2048–4096-sample ring buffers) on `AudioNextGenBackend` (or a dedicated cutscene stream voice in `AudioNextGenMilesBridge`).
2. **Category / silencing interaction:** `CutScene.cpp:232,235` calls `Audio::silenceAllNonBackgroundMusic()` and `Audio::setBackGroundMusicVolume(0)` right after `s_video->setVolume(0, videoVolume)`. Route the cutscene audio voice to an exempt bus (or apply `setVolume()` directly on the dedicated cutscene streaming source outside the non-BGM silence sweep) so cutscene audio is not immediately muted!
3. **Volume scale:** `VideoNextGenDecoder::setBinkVolume(int)` already converts SWG's Bink scale (`0` = silent, `32768` = `1.0x`, `65536` = `2.0x`) to linear gain clamped to `[0.0f, 2.0f]`. Avoid double-applying gain if `AudioNextGenBackend` also scales the streaming voice.
4. **Audio-only fallback:** If `libswresample` is absent or `hasAudioSupport()` is false, `isAudioResamplerAvailable()` returns `false` and video plays silently with zero crashes.

---

## 7. Kill-Switch & Fallback Contract (`PipeBinkVideo`)

Default state is **OFF (`false`)** so existing runtime behavior is 100% preserved until explicitly opted in.

| Condition | Behavior |
|---|---|
| `enableFfmpegDecoder == false` (default) | `FfmpegBinkVideoAdapter::create()` returns `0` immediately with zero DLL loads; `VideoList::fetch()` calls `PipeBinkVideo::create(name)` (x64 dev facade) or `BinkVideo::newBinkVideo(name)` (legacy Win32) |
| Any FFmpeg DLL missing or fails `LoadLibrary` | `m_decoder.loadLibraries()` returns `false`, `create()` returns `0`, falls back to `PipeBinkVideo::create(name)` |
| FFmpeg DLLs loaded but `ffmpegAbiBridge == NULL` | `m_decoder.areDllsLoaded() == true`, `m_decoder.isAvailable() == false`, `create()` returns `0`, falls back to `PipeBinkVideo::create(name)` |
| `openFromVfs()` fails (corrupt/unsupported container) | `adapter` deleted cleanly, `create()` returns `0`, falls back to `PipeBinkVideo::create(name)` |
| `CutScene::start()` with fallback | Transparent to `CutScene` and `VideoPlaybackManager` — both implement `Video` 1:1 |

**Recommended config key** (do **not** touch live `user.cfg`):
- In `NextGenConfig` (`src/nextgen/NextGenConfig/`): add a boolean flag (default `false`) such as `[VideoNextGen] enableFfmpegDecoder=0` and optional `ffmpegDllDir=` override path, matching the existing kill-switch pattern in `AudioNextGenMilesBridge.h:51`.
- Optional compile-time kill-switch: `#define SWG_NEXTGEN_FFMPEG_VIDEO 0` to strip the hook entirely from non-experimental builds.

---

## 8. Step-by-Step x64 DLL Deployment Checklist (Zero LGPL Static Linking)

1. **Obtain LGPL-only x64 shared builds** (no `--enable-gpl`, no `--enable-nonfree` — e.g., BtbN or gyan.dev `shared-lgpl` x64 release matching the exact major ABI version pinned by your `FfmpegAbiBridge` implementation).
2. **Verify license compliance:**
   - Confirm zero static `.a`/`.lib` FFmpeg artifacts are linked into `SwgClient.exe` or `clientGraphics.lib`.
   - Ship the FFmpeg `LICENSE.txt` / LGPL-2.1+ notice and exact source build URL alongside the DLLs.
   - Verify the DLLs remain replaceable by the end user in the deployment directory.
3. **Verify default DLL filenames** (or override via `FfmpegBinkHostCallbacks::ffmpegLibraryNames`):
   - `avutil-*.dll` (required)
   - `avformat-*.dll` (required)
   - `avcodec-*.dll` (required)
   - `swscale-*.dll` (required)
   - `swresample-*.dll` (optional — video-only fallback if omitted)
4. **Stage DLLs in an isolated x64 directory** (never overwrite live `client-x64/` binaries until validated):
   - Place the 5 DLLs + ABI-pinned `FfmpegAbiBridge` shim DLL (if separate) in the target staging folder pointed to by `ffmpegDllDir`.
   - Confirm architecture of every DLL is `PE32+` (`x86-64 / AMD64`) with no missing transitive dependencies (e.g., `dumpbin /headers` and `dumpbin /dependents` or `objdump -p`).
5. **Run headless CPU-only verification before touching the live client:**
   - Confirm `FfmpegBinkVideoAdapter` vtable parity compiles cleanly under VS2013 `v120` x64 with `/W4`.
   - Confirm kill-switch OFF produces zero `LoadLibrary` calls and returns `NULL` -> `PipeBinkVideo` fallback.
   - Confirm kill-switch ON with missing DLLs returns `NULL` cleanly with zero crash.
   - Confirm `TreeFile` VFS `AVIOContext` opens only the requested `.bik`, creates no temporary files and closes owned handles on destruction or error.
   - Confirm `VideoBlit::doFrame` copy callback honors arbitrary row `pitch` (including padding bytes > `width * 4`).
6. **Enable behind kill-switch in staging build:**
   - Wire `VideoList.cpp` hook points (Section 2.2) and `clientGraphics.vcxproj` entries (Section 2.5).
   - Flip `enableFfmpegDecoder = true` only in staging config, verify intro/area cutscene video + audio + pause/resume + loop + skip (`CutScene::stop()`), then verify clean rollback when flipped back to `false`.
