// ======================================================================
//
// FfmpegBinkVideoAdapter.h
//
// Exact 1:1 `Video` virtual-interface adapter wrapping
// swg::nextgen::video::VideoNextGenDecoder for native x64 replacement
// of binkw32.dll / PipeBinkVideo.
//
// DESIGN & SAFETY:
//   - 100% read-only drop-in header: zero modifications to src/engine/.
//   - Strict VS2013 Update 5 (v120) / C++11 compliance (no noexcept,
//     no constexpr, no thread_local, no C++17 inline variables).
//   - Zero hard import-library / SDK dependencies: all LGPL FFmpeg DLLs
//     are loaded dynamically by VideoNextGenDecoder.
//   - Kill-switch gated (enableFfmpegDecoder = false by default). When
//     disabled, unavailable, or open fails, create() returns NULL so
//     VideoList::fetch() falls back cleanly to PipeBinkVideo::create().
//   - All engine bindings (TreeFile VFS, VideoBlit upload/draw,
//     backbuffer lock/unlock, frame delta clock, AudioNextGenBackend
//     PCM16 handoff) are injected via FfmpegBinkHostCallbacks so this
//     header stays free of <windows.h>, Direct3D, TreeFile, and
//     VideoBlit header pollution.
//
// ======================================================================

#ifndef INCLUDED_VideoNextGen_FfmpegBinkVideoAdapter_H
#define INCLUDED_VideoNextGen_FfmpegBinkVideoAdapter_H

#include "clientGraphics/Video.h"
#include "VideoNextGenDecoder.h"

#include <limits>
#include <new>
#include <stddef.h>
#include <stdint.h>

namespace swg
{
namespace nextgen
{
namespace video
{

// ----------------------------------------------------------------------
// Backbuffer lock descriptor mirroring SWG Gl_pixelRect for the
// non-dynamic-texture performBlitting() fallback path.
// ----------------------------------------------------------------------

struct FfmpegBinkBackBufferDesc
{
	void *   pixels;
	int      width;
	int      height;
	int      pitch;      // Bytes per scanline
	unsigned colorBits;  // Expect 24 for BGRA/ARGB 8888
	unsigned alphaBits;  // Expect 8 for BGRA/ARGB 8888

	FfmpegBinkBackBufferDesc()
		: pixels(0)
		, width(0)
		, height(0)
		, pitch(0)
		, colorBits(0)
		, alphaBits(0)
	{
	}
};

// Matches VideoBlit::doFrame copy callback signature verbatim.
typedef void (*FfmpegBinkCopyTextureFn)(
	void *   context,
	void *   pixels,
	int      pitch,
	unsigned height);

// ----------------------------------------------------------------------
// Host callbacks injected by clientGraphics (VideoList.cpp wire-up).
// Keeps this adapter decoupled from internal engine headers while
// preserving 1:1 PipeBinkVideo / VideoBlit / TreeFile semantics.
// ----------------------------------------------------------------------

struct FfmpegBinkHostCallbacks
{
	// Kill-switch (defaults to false -> fallback to PipeBinkVideo).
	bool enableFfmpegDecoder;

	// Optional DLL directory and ABI-pinned FFmpeg accessor bridge
	// forwarded to VideoNextGenDecoder::loadLibraries().
	const char *            ffmpegDllDir;
	FfmpegLibraryNames      ffmpegLibraryNames;
	const FfmpegAbiBridge * ffmpegAbiBridge;
	bool                    hasCustomLibraryNames;

	// Caller-owned context passed to all host callbacks below.
	void * userData;

	// TreeFile VFS stream callbacks (BinkTreeFileIO -> AVIOContext).
	VideoVfsStreamCallbacks vfs;

	// Returns true when VideoBlit dynamic texture path is active
	// (mirrors PipeBinkVideoNamespace::dynamicTextures).
	bool (*dynamicTexturesAvailable)(void * userData);

	// Optional VideoBlit upload + quad draw callback.
	// When hasNewFrame is true, invoke VideoBlit::doFrame(copyContext, copyFn).
	// Always invoke VideoBlit::draw(video, screenX, screenY, screenCX, screenCY).
	bool (*blitFrame)(
		void *                  userData,
		Video *                 video,
		void *                  copyContext,
		FfmpegBinkCopyTextureFn copyFn,
		int                     screenX,
		int                     screenY,
		int                     screenCX,
		int                     screenCY,
		bool                    hasNewFrame);

	// Optional backbuffer lock/unlock callbacks for performBlitting().
	bool (*lockBackBuffer)(void * userData, FfmpegBinkBackBufferDesc & outDesc);
	void (*unlockBackBuffer)(void * userData);

	// Optional monotonic frame delta clock (e.g., Clock::frameTime()).
	// If NULL, service() is a no-op until serviceWithDelta() is called.
	double (*getDeltaSeconds)(void * userData);

	// Optional PCM16 audio handoff (AudioNextGenBackend / MilesBridge).
	VideoAudioPcm16Callback onAudioPcm16;
	void *                  audioUserData;

	FfmpegBinkHostCallbacks()
		: enableFfmpegDecoder(false)
		, ffmpegDllDir(0)
		, ffmpegAbiBridge(0)
		, hasCustomLibraryNames(false)
		, userData(0)
		, dynamicTexturesAvailable(0)
		, blitFrame(0)
		, lockBackBuffer(0)
		, unlockBackBuffer(0)
		, getDeltaSeconds(0)
		, onAudioPcm16(0)
		, audioUserData(0)
	{
	}
};

// ----------------------------------------------------------------------
// Process-wide adapter runtime state (main-thread lifecycle only,
// matching VideoList::install / VideoListNamespace::remove).
//
// Function-local static avoids LNK2005 in header-only multi-TU builds;
// main-thread ownership avoids VS2013 non-thread-safe magic statics.
// ----------------------------------------------------------------------

struct FfmpegBinkRuntimeState
{
	bool                    installed;
	FfmpegBinkHostCallbacks host;

	FfmpegBinkRuntimeState()
		: installed(false)
	{
	}
};

inline FfmpegBinkRuntimeState & getFfmpegBinkRuntimeState()
{
	static FfmpegBinkRuntimeState s_state;
	return s_state;
}

// ----------------------------------------------------------------------
// FfmpegBinkVideoAdapter
//
// Verified 1:1 virtual method signature parity with:
//   src/engine/client/library/clientGraphics/src/shared/Video.h
//   src/engine/client/library/clientGraphics/src/Bink/PipeBinkVideo.h
//
// Vtable order matches Video.h verbatim:
//   1. getWidth() const
//   2. getHeight() const
//   3. getLoopCount() const
//   4. setLooping(bool)
//   5. canStretchBlt() const
//   6. pause(bool)
//   7. setVideoOnOff(bool)
//   8. setSoundOnOff(bool)
//   9. service()
//  10. performDrawing(int, int, int, int)
//  11. performBlitting(int, int)
//  12. setVolume(unsigned, int)
//  13. ~Video() (protected virtual in Video, private virtual here)
// ----------------------------------------------------------------------

class FfmpegBinkVideoAdapter : public Video
{
public:

	// Mirrors PipeBinkVideo::create(const char *name).
	// Returns NULL when disabled, unavailable, or stream open fails so
	// VideoList::fetch() can fall back cleanly to PipeBinkVideo::create().
	static Video * create(const char * name)
	{
		FfmpegBinkRuntimeState & state = getFfmpegBinkRuntimeState();
		if (!state.installed || !state.host.enableFfmpegDecoder)
			return 0;
		return create(name, state.host);
	}

	static Video * create(const char * name, const FfmpegBinkHostCallbacks & host)
	{
		if (!name || !*name || !host.enableFfmpegDecoder)
			return 0;

		if (!host.vfs.read)
			return 0;

		FfmpegBinkVideoAdapter * adapter = new (std::nothrow) FfmpegBinkVideoAdapter(name, host);
		if (!adapter)
			return 0;

		if (!adapter->openStream(name))
		{
			delete adapter;
			return 0;
		}

		return adapter;
	}

	// ------------------------------------------------------------------
	// 1:1 Video virtual interface (exact signature & const-ness parity)
	// ------------------------------------------------------------------

	virtual int getWidth() const override
	{
		return m_decoder.getInfo().width;
	}

	virtual int getHeight() const override
	{
		return m_decoder.getInfo().height;
	}

	virtual int getLoopCount() const override
	{
		return m_decoder.getLoopCount();
	}

	virtual bool setLooping(bool shouldVideoLoop) override
	{
		const bool looping = Video::setLooping(shouldVideoLoop);
		m_decoder.setLooping(looping);
		return looping;
	}

	virtual bool canStretchBlt() const override
	{
		if (!m_host.dynamicTexturesAvailable || !m_host.blitFrame)
			return false;
		return m_host.dynamicTexturesAvailable(m_host.userData);
	}

	// Returns true if video is paused, false if playing (Video.h:40).
	virtual bool pause(bool enable) override
	{
		m_decoder.setPaused(enable);
		return m_decoder.isPaused();
	}

	// Returns true if video is on, false if off (Video.h:48).
	virtual bool setVideoOnOff(bool on) override
	{
		m_decoder.setVideoEnabled(on);
		return m_decoder.isVideoEnabled();
	}

	// Returns true if sound is on, false if off (Video.h:56).
	virtual bool setSoundOnOff(bool on) override
	{
		m_decoder.setAudioEnabled(on);
		return m_decoder.isAudioEnabled();
	}

	virtual void service() override
	{
		if (!m_host.getDeltaSeconds)
			return;
		serviceWithDelta(m_host.getDeltaSeconds(m_host.userData));
	}

	virtual bool performDrawing(int screenX, int screenY, int screenCX, int screenCY) override
	{
		if (!canStretchBlt())
			return false;

		prepareFrame();

		const int drawW = (screenCX < 0) ? getWidth() : screenCX;
		const int drawH = (screenCY < 0) ? getHeight() : screenCY;

		const bool drew = m_host.blitFrame(
			m_host.userData,
			this,
			this,
			&FfmpegBinkVideoAdapter::copyTexture,
			screenX,
			screenY,
			drawW,
			drawH,
			m_hasNewFrame);

		if (drew)
			m_hasNewFrame = false;

		return drew;
	}

	virtual bool performBlitting(int screenX, int screenY) override
	{
		// Mirrors PipeBinkVideo::performBlitting(): only used when
		// dynamic textures (VideoBlit) are unavailable.
		if (canStretchBlt())
			return false;

		if (!m_host.lockBackBuffer || !m_host.unlockBackBuffer)
			return false;

		prepareFrame();

		const int vidW = getWidth();
		const int vidH = getHeight();
		if (vidW <= 0 || vidH <= 0)
			return false;

		FfmpegBinkBackBufferDesc bb;
		if (!m_host.lockBackBuffer(m_host.userData, bb))
			return false;

		bool copied = false;
		const bool inBounds =
			screenX >= 0 &&
			screenY >= 0 &&
			screenX <= bb.width &&
			screenY <= bb.height &&
			vidW <= bb.width - screenX &&
			vidH <= bb.height - screenY;

		// Only 32-bit BGRA/ARGB (24 color + 8 alpha) matches decoder output.
		const bool formatOk =
			bb.pixels != 0 &&
			bb.colorBits == 24u &&
			bb.alphaBits == 8u &&
			bb.pitch > 0 &&
			bb.pitch <= (std::numeric_limits<int>::max)();

		if (inBounds && formatOk)
		{
			uint8_t * dst = static_cast<uint8_t *>(bb.pixels)
				+ static_cast<size_t>(screenY) * static_cast<size_t>(bb.pitch)
				+ static_cast<size_t>(screenX) * 4u;
			copied = m_decoder.copyLastBgraTo(dst, bb.pitch, static_cast<unsigned>(vidH));
		}

		m_host.unlockBackBuffer(m_host.userData);
		m_hasNewFrame = false;
		return copied;
	}

	// SWG Bink volume scale: 0 (silent), 32768 (1.0x), 65536 (2.0x).
	// CutScene.cpp:230 drives trackID 0.
	virtual void setVolume(unsigned trackID, int volume) override
	{
		if (trackID != 0u)
			return;
		m_decoder.setBinkVolume(volume);
	}

	// ------------------------------------------------------------------
	// Non-virtual helpers for deterministic tests & diagnostics
	// ------------------------------------------------------------------

	void serviceWithDelta(double deltaSeconds)
	{
		if (!m_decoder.isOpen())
			return;

		if (!m_firstFrameDecoded)
		{
			prepareFrame();
			return;
		}

		if (m_decoder.isFinished() || m_decoder.isPaused())
			return;

		if (m_decoder.update(deltaSeconds) > 0)
			m_hasNewFrame = true;
	}

	bool isDecoderAvailable() const            { return m_decoder.isAvailable(); }
	bool isStreamOpen() const                  { return m_decoder.isOpen(); }
	const VideoNextGenDecoder & getDecoder() const { return m_decoder; }
	VideoNextGenDecoder &       getDecoder()       { return m_decoder; }

	// Matches VideoBlit::doFrame(context, copy) callback signature.
	static void copyTexture(void * context, void * pixels, int pitch, unsigned height)
	{
		FfmpegBinkVideoAdapter * self = static_cast<FfmpegBinkVideoAdapter *>(context);
		if (!self || !pixels || pitch <= 0 || height == 0u)
			return;
		self->m_decoder.copyLastBgraTo(pixels, pitch, height);
	}

private:

	FfmpegBinkVideoAdapter(const char * name, const FfmpegBinkHostCallbacks & host)
		: Video(name)
		, m_host(host)
		, m_decoder()
		, m_firstFrameDecoded(false)
		, m_hasNewFrame(false)
	{
	}

	// Virtual destructor: invoked exclusively via Video::release() -> delete this.
	// Matches PipeBinkVideo.h:34 and BinkVideo.h:283 ownership convention.
	virtual ~FfmpegBinkVideoAdapter() override
	{
		m_decoder.setVideoFrameCallback(0, 0);
		m_decoder.setAudioPcmCallback(0, 0);
		m_decoder.close();
	}

	// Non-copyable (mirrors Video.h / PipeBinkVideo.h).
	FfmpegBinkVideoAdapter();
	FfmpegBinkVideoAdapter(const FfmpegBinkVideoAdapter &);
	FfmpegBinkVideoAdapter & operator=(const FfmpegBinkVideoAdapter &);

	bool openStream(const char * name)
	{
		const bool loaded = m_host.hasCustomLibraryNames
			? m_decoder.loadLibraries(m_host.ffmpegLibraryNames, m_host.ffmpegDllDir, m_host.ffmpegAbiBridge)
			: m_decoder.loadLibraries(m_host.ffmpegDllDir, m_host.ffmpegAbiBridge);

		if (!loaded || !m_decoder.isAvailable())
			return false;

		m_decoder.setVideoFrameCallback(&FfmpegBinkVideoAdapter::onVideoFrameBgra, this);
		m_decoder.setAudioPcmCallback(&FfmpegBinkVideoAdapter::onAudioPcm16, this);
		m_decoder.setLooping(getLooping());

		return m_decoder.openFromVfs(name, m_host.vfs);
	}

	void prepareFrame()
	{
		if (!m_decoder.isOpen())
			return;

		if (!m_firstFrameDecoded)
		{
			m_firstFrameDecoded = true;
			if (m_decoder.decodeAndPresentNextFrame())
				m_hasNewFrame = true;
			return;
		}

		service();
	}

	static void onVideoFrameBgra(void * userData, const VideoFrameBgraDesc & /*frame*/)
	{
		FfmpegBinkVideoAdapter * self = static_cast<FfmpegBinkVideoAdapter *>(userData);
		if (self)
			self->m_hasNewFrame = true;
	}

	static void onAudioPcm16(void * userData, const VideoAudioPcm16Desc & pcm)
	{
		FfmpegBinkVideoAdapter * self = static_cast<FfmpegBinkVideoAdapter *>(userData);
		if (!self || !self->m_host.onAudioPcm16)
			return;
		if (!self->m_decoder.isAudioEnabled())
			return;
		self->m_host.onAudioPcm16(self->m_host.audioUserData, pcm);
	}

	FfmpegBinkHostCallbacks m_host;
	VideoNextGenDecoder     m_decoder;
	bool                    m_firstFrameDecoded;
	bool                    m_hasNewFrame;
};

// ----------------------------------------------------------------------
// Namespace facade mirroring PipeBinkVideoNamespace (PipeBinkVideo.h:10)
// ----------------------------------------------------------------------

namespace FfmpegBinkVideoNamespace
{

inline bool install(const FfmpegBinkHostCallbacks & host, void * /*milesDriver*/)
{
	FfmpegBinkRuntimeState & state = getFfmpegBinkRuntimeState();
	if (state.installed)
		return false;

	state.host = host;
	state.installed = true;
	return true;
}

inline void remove()
{
	FfmpegBinkRuntimeState & state = getFfmpegBinkRuntimeState();
	if (!state.installed)
		return;

	state.host = FfmpegBinkHostCallbacks();
	state.installed = false;
}

inline bool isInstalled()
{
	return getFfmpegBinkRuntimeState().installed;
}

inline bool isEnabled()
{
	const FfmpegBinkRuntimeState & state = getFfmpegBinkRuntimeState();
	return state.installed && state.host.enableFfmpegDecoder;
}

inline Video * create(const char * name)
{
	return FfmpegBinkVideoAdapter::create(name);
}

} // namespace FfmpegBinkVideoNamespace

} // namespace video
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_VideoNextGen_FfmpegBinkVideoAdapter_H
