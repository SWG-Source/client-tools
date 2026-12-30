// ======================================================================
//
// VideoNextGenDecoder.h
//
// Standalone native x64 FFmpeg-backed video decoder foundation replacing
// legacy 32-bit binkw32.dll + miles-host.exe cutscene playback.
//
// ARCHITECTURAL GUARANTEES:
//   - 100% client-side, ZERO GPU usage.
//   - Strictly VS2013 Update 5 (v120) / C++11 compatible.
//   - Zero hard SDK or import-library dependencies: LGPL FFmpeg shared
//     libraries (avutil, avformat, avcodec, swscale, swresample) are
//     loaded dynamically via LoadLibrary/GetProcAddress (dlopen/dlsym on
//     POSIX). When DLLs are not deployed, isAvailable() returns false
//     and all calls degrade gracefully with zero crashes.
//   - TreeFile callbacks stream the requested movie directly from its archive.
//   - BGRA frame callback + copyLastBgraTo() (VideoBlit seam) and
//     interleaved PCM16 audio callback (AudioNextGenBackend seam).
//   - Full sanitization of NaN, Inf, negative delta times, truncated or
//     corrupt streams, and out-of-range volume / seek inputs.
//
// NOTE ON FFMPEG STRUCT ABI:
//   FFmpeg struct layouts (AVFormatContext, AVStream, AVFrame, AVPacket,
//   AVCodecParameters) vary across major library versions. Rather than
//   hardcoding brittle header-version-dependent offsets with no vendored
//   FFmpeg SDK, this decoder pairs the canonical LGPL FfmpegApiTable
//   with an explicit FfmpegAbiBridge accessor table supplied by the
//   ABI-pinned FFmpeg shim (or mock harness in unit tests). If raw
//   FFmpeg DLLs load without an ABI bridge, areDllsLoaded() is true
//   while isAvailable() remains false until the bridge is bound.
//
// ======================================================================

#ifndef INCLUDED_VideoNextGen_VideoNextGenDecoder_H
#define INCLUDED_VideoNextGen_VideoNextGenDecoder_H

#include <stddef.h>
#include <stdint.h>
#include <string>
#include <vector>

namespace swg
{
namespace nextgen
{
namespace video
{

// ----------------------------------------------------------------------
// Forward-declared opaque FFmpeg structs (no vendored SDK headers).
// ----------------------------------------------------------------------

struct AVFormatContext;
struct AVIOContext;
struct AVCodec;
struct AVCodecContext;
struct AVCodecParameters;
struct AVFrame;
struct AVPacket;
struct AVDictionary;
struct SwsContext;
struct SwrContext;

// ----------------------------------------------------------------------
// Decoder status codes
// ----------------------------------------------------------------------

enum VideoDecoderStatus
{
	VDS_ok = 0,
	VDS_notAvailable,
	VDS_dllLoadFailed,
	VDS_abiBridgeMissing,
	VDS_invalidArgument,
	VDS_openFailed,
	VDS_streamInfoFailed,
	VDS_noVideoStream,
	VDS_codecOpenFailed,
	VDS_decodeError,
	VDS_eof
};

// ----------------------------------------------------------------------
// Normalize the requested path without changing the file name or extension.
// Invalid paths return an empty string.
// ----------------------------------------------------------------------

std::string normalizeVideoVfsPath(const char * origVfsPath);

// ----------------------------------------------------------------------
// Custom TreeFile VFS read/seek callback seam (zero temp files)
// ----------------------------------------------------------------------

enum VideoVfsSeekWhence
{
	VVFS_SEEK_SET    = 0,
	VVFS_SEEK_CUR    = 1,
	VVFS_SEEK_END    = 2,
	VVFS_AVSEEK_SIZE = 0x10000
};

struct VideoVfsStreamCallbacks
{
	void * userData;

	// Optional: opens a VFS path and returns a non-NULL opaque stream
	// handle on success (NULL if missing/unreadable). When non-NULL,
	// openFromVfs() opens the requested file once and owns
	// the returned handle (calling close() when done).
	// When NULL, userData is treated as an already-open caller-owned
	// handle and close() is not invoked.
	void * (*open)(void * userData, const char * vfsPath);

	// Required: reads up to `size` bytes into `buffer`.
	// Returns bytes read (> 0), 0 on EOF, or < 0 on I/O error.
	int (*read)(void * handle, uint8_t * buffer, int size);

	// Optional: seeks according to VideoVfsSeekWhence.
	// Returns new byte offset (or total byte size for VVFS_AVSEEK_SIZE),
	// or < 0 on error / unsupported seek.
	int64_t (*seek)(void * handle, int64_t offset, int whence);

	// Optional: closes a handle returned by open().
	void (*close)(void * handle);

	VideoVfsStreamCallbacks()
		: userData(0)
		, open(0)
		, read(0)
		, seek(0)
		, close(0)
	{
	}
};

// ----------------------------------------------------------------------
// Output frame & audio callbacks (VideoBlit & AudioNextGenBackend seams)
// ----------------------------------------------------------------------

struct VideoFrameBgraDesc
{
	const uint8_t * pixels;
	int             width;
	int             height;
	int             strideBytes;
	double          ptsSeconds;
	uint64_t        frameIndex;

	VideoFrameBgraDesc()
		: pixels(0)
		, width(0)
		, height(0)
		, strideBytes(0)
		, ptsSeconds(0.0)
		, frameIndex(0)
	{
	}
};

typedef void (*VideoFrameBgraCallback)(void * userData, const VideoFrameBgraDesc & frame);

struct VideoAudioPcm16Desc
{
	const int16_t * samples;      // Interleaved signed 16-bit PCM
	int             frameCount;   // Samples per channel
	int             channels;     // Channel count (typically 1 or 2)
	int             sampleRateHz;
	double          ptsSeconds;

	VideoAudioPcm16Desc()
		: samples(0)
		, frameCount(0)
		, channels(0)
		, sampleRateHz(0)
		, ptsSeconds(0.0)
	{
	}
};

typedef void (*VideoAudioPcm16Callback)(void * userData, const VideoAudioPcm16Desc & pcm);

// ----------------------------------------------------------------------
// Configurable LGPL FFmpeg shared-library names
// ----------------------------------------------------------------------

struct FfmpegLibraryNames
{
	std::string avutil;
	std::string avformat;
	std::string avcodec;
	std::string swscale;
	std::string swresample;

	FfmpegLibraryNames();
	static FfmpegLibraryNames defaults();
};

// ----------------------------------------------------------------------
// Dynamic LGPL FFmpeg x64 C function-pointer table
// ----------------------------------------------------------------------

typedef int (*AvioReadPacketFn)(void * opaque, uint8_t * buf, int bufSize);
typedef int (*AvioWritePacketFn)(void * opaque, const uint8_t * buf, int bufSize);
typedef int64_t (*AvioSeekFn)(void * opaque, int64_t offset, int whence);

struct FfmpegApiTable
{
	// libavutil
	void *    (*av_malloc)(size_t size);
	void      (*av_free)(void * ptr);
	AVFrame * (*av_frame_alloc)(void);
	void      (*av_frame_free)(AVFrame ** frame);
	void      (*av_frame_unref)(AVFrame * frame);

	// libavformat
	AVIOContext *     (*avio_alloc_context)(
		unsigned char * buffer,
		int bufferSize,
		int writeFlag,
		void * opaque,
		AvioReadPacketFn readPacket,
		AvioWritePacketFn writePacket,
		AvioSeekFn seek);
	void              (*avio_context_free)(AVIOContext ** s);
	AVFormatContext * (*avformat_alloc_context)(void);
	void              (*avformat_free_context)(AVFormatContext * s);
	int               (*avformat_open_input)(AVFormatContext ** ps, const char * url, const void * fmt, AVDictionary ** options);
	void              (*avformat_close_input)(AVFormatContext ** s);
	int               (*avformat_find_stream_info)(AVFormatContext * ic, AVDictionary ** options);
	int               (*av_read_frame)(AVFormatContext * s, AVPacket * pkt);
	int               (*av_seek_frame)(AVFormatContext * s, int streamIndex, int64_t timestamp, int flags);
	int               (*av_find_best_stream)(
		AVFormatContext * ic,
		int type,
		int wantedStreamNb,
		int relatedStream,
		const AVCodec ** decoderRet,
		int flags);

	// libavcodec
	const AVCodec *  (*avcodec_find_decoder)(int id);
	AVCodecContext * (*avcodec_alloc_context3)(const AVCodec * codec);
	void             (*avcodec_free_context)(AVCodecContext ** avctx);
	int              (*avcodec_parameters_to_context)(AVCodecContext * codec, const AVCodecParameters * par);
	int              (*avcodec_open2)(AVCodecContext * avctx, const AVCodec * codec, AVDictionary ** options);
	int              (*avcodec_send_packet)(AVCodecContext * avctx, const AVPacket * avpkt);
	int              (*avcodec_receive_frame)(AVCodecContext * avctx, AVFrame * frame);
	void             (*avcodec_flush_buffers)(AVCodecContext * avctx);
	AVPacket *       (*av_packet_alloc)(void);
	void             (*av_packet_free)(AVPacket ** pkt);
	void             (*av_packet_unref)(AVPacket * pkt);

	// libswscale
	SwsContext * (*sws_getContext)(
		int srcW,
		int srcH,
		int srcFormat,
		int dstW,
		int dstH,
		int dstFormat,
		int flags,
		void * srcFilter,
		void * dstFilter,
		const double * param);
	void         (*sws_freeContext)(SwsContext * swsContext);
	int          (*sws_scale)(
		SwsContext * c,
		const uint8_t * const srcSlice[],
		const int srcStride[],
		int srcSliceY,
		int srcSliceH,
		uint8_t * const dst[],
		const int dstStride[]);

	// libswresample (optional; video-only playback works if absent)
	SwrContext * (*swr_alloc)(void);
	void         (*swr_free)(SwrContext ** s);
	int          (*swr_init)(SwrContext * s);
	int          (*swr_convert)(SwrContext * s, uint8_t ** out, int outCount, const uint8_t ** in, int inCount);
	int          (*swr_get_out_samples)(SwrContext * s, int inSamples);

	FfmpegApiTable();

	bool isComplete() const;
	bool hasAudioResampler() const;
};

// ----------------------------------------------------------------------
// Version-safe ABI accessor bridge for opaque FFmpeg structs
// ----------------------------------------------------------------------

struct FfmpegAbiBridge
{
	// Constants matching the target FFmpeg build (sane defaults provided).
	int     mediaTypeVideo;
	int     mediaTypeAudio;
	int     targetBgraPixFmt;
	int     targetS16SampleFmt;
	int     swsFlags;
	int     avSeekFlagBackward;
	int     avErrorEof;
	int     avErrorEagain;
	int64_t avNoPtsValue;

	// Required video-pipeline accessors
	void (*bind_format_io)(AVFormatContext * fmt, AVIOContext * pb);
	void (*unbind_format_io)(AVFormatContext * fmt); // optional
	const AVCodecParameters * (*get_stream_codecpar)(const AVFormatContext * fmt, int streamIndex);
	int  (*get_stream_time_base)(const AVFormatContext * fmt, int streamIndex, int * outNum, int * outDen);
	int  (*get_stream_frame_rate)(const AVFormatContext * fmt, int streamIndex, int * outNum, int * outDen); // optional
	double (*get_stream_duration_sec)(const AVFormatContext * fmt, int streamIndex); // optional
	int  (*get_codec_id)(const AVCodecParameters * par);
	int  (*get_video_params)(const AVCodecParameters * par, int * outWidth, int * outHeight, int * outPixFmt);
	int  (*get_packet_stream_index)(const AVPacket * pkt);
	int64_t (*get_packet_pts)(const AVPacket * pkt);
	int64_t (*get_frame_pts)(const AVFrame * frame);
	int  (*get_frame_video_info)(
		const AVFrame * frame,
		int * outWidth,
		int * outHeight,
		int * outFormat,
		const uint8_t * outData[4],
		int outLinesize[4]);

	// Optional audio-pipeline accessors
	int  (*get_audio_params)(const AVCodecParameters * par, int * outSampleRate, int * outChannels, int * outSampleFmt);
	int  (*get_frame_audio_info)(
		const AVFrame * frame,
		int * outNbSamples,
		int * outSampleRate,
		int * outChannels,
		const uint8_t * outData[8]);
	int  (*configure_swr_s16)(
		SwrContext * swr,
		int inSampleRate,
		int inChannels,
		int inSampleFmt,
		int outSampleRate,
		int outChannels,
		int outSampleFmt);

	FfmpegAbiBridge();

	bool isComplete() const;
	bool hasAudioSupport() const;
};

// ----------------------------------------------------------------------
// Stream metadata & runtime telemetry
// ----------------------------------------------------------------------

struct VideoDecoderInfo
{
	std::string resolvedPath;
	int         width;
	int         height;
	double      fps;
	double      durationSeconds;
	bool        hasAudio;
	int         audioSampleRateHz;
	int         audioChannels;

	VideoDecoderInfo()
		: width(0)
		, height(0)
		, fps(0.0)
		, durationSeconds(0.0)
		, hasAudio(false)
		, audioSampleRateHz(0)
		, audioChannels(0)
	{
	}
};

struct VideoDecoderStats
{
	uint64_t videoFramesDecoded;
	uint64_t videoFramesPresented;
	uint64_t videoFramesDropped;
	uint64_t audioFramesDecoded;
	uint64_t audioSamplesOutput;
	uint64_t decodeErrors;
	uint64_t seekCount;
	uint64_t loopRewinds;
	double   playbackTimeSeconds;
	int      loopCount;

	VideoDecoderStats()
		: videoFramesDecoded(0)
		, videoFramesPresented(0)
		, videoFramesDropped(0)
		, audioFramesDecoded(0)
		, audioSamplesOutput(0)
		, decodeErrors(0)
		, seekCount(0)
		, loopRewinds(0)
		, playbackTimeSeconds(0.0)
		, loopCount(0)
	{
	}
};

// ----------------------------------------------------------------------
// VideoNextGenDecoder
// ----------------------------------------------------------------------

class VideoNextGenDecoder
{
public:

	static const int    kIoBufferSize            = 64 * 1024;
	static const double kDefaultFps;
	static const double kMaxDeltaSeconds;
	static const int    kMaxPacketsPerUpdate     = 512;
	static const int    kMaxConsecutiveErrors    = 16;
	static const int    kBinkNormalVolume        = 32768;
	static const int    kBinkMaxVolume           = 65536;
	static const float  kMaxLinearVolume;

	VideoNextGenDecoder();
	~VideoNextGenDecoder();

	// ------------------------------------------------------------------
	// Dynamic FFmpeg library seam
	// ------------------------------------------------------------------

	bool loadLibraries(const char * dllDir = 0, const FfmpegAbiBridge * bridge = 0);
	bool loadLibraries(const FfmpegLibraryNames & names, const char * dllDir, const FfmpegAbiBridge * bridge);
	void unloadLibraries();

	// Injects an explicit FFmpeg function table + ABI bridge (used by
	// ABI-pinned shim DLLs and mock-FFmpeg unit tests). Releases any
	// previously loaded dynamic libraries.
	bool setFunctionTable(const FfmpegApiTable & api, const FfmpegAbiBridge & bridge);

	bool areDllsLoaded() const              { return m_dllsLoaded; }
	bool isAvailable() const                { return m_available; }
	bool isAudioResamplerAvailable() const  { return m_available && m_api.hasAudioResampler() && m_bridge.hasAudioSupport(); }

	VideoDecoderStatus  getLastStatus() const { return m_lastStatus; }
	const std::string & getLastError() const  { return m_lastError; }

	// ------------------------------------------------------------------
	// Output callbacks (VideoBlit & AudioNextGenBackend seams)
	// ------------------------------------------------------------------

	void setVideoFrameCallback(VideoFrameBgraCallback callback, void * userData);
	void setAudioPcmCallback(VideoAudioPcm16Callback callback, void * userData);

	// ------------------------------------------------------------------
	// Stream lifecycle
	// ------------------------------------------------------------------

	// Stream the requested movie directly from the archive.
	bool openFromVfs(const char * origVfsPath, const VideoVfsStreamCallbacks & vfs);
	void close();
	bool isOpen() const { return m_open; }

	const VideoDecoderInfo &  getInfo() const  { return m_info; }
	const VideoDecoderStats & getStats() const { return m_stats; }

	// ------------------------------------------------------------------
	// Playback controls & state machine
	// ------------------------------------------------------------------

	void setPaused(bool paused);
	bool isPaused() const { return m_paused; }

	void setLooping(bool looping);
	bool isLooping() const { return m_looping; }

	void setVideoEnabled(bool enabled);
	bool isVideoEnabled() const { return m_videoEnabled; }

	void setAudioEnabled(bool enabled);
	bool isAudioEnabled() const { return m_audioEnabled; }

	// Linear gain in [0.0f, 2.0f]; non-finite inputs are ignored.
	void  setVolume(float linearGain);
	// SWG Bink volume scale: 0 (silent), 32768 (1.0x), 65536 (2.0x).
	void  setBinkVolume(int binkVolume);
	float getVolume() const { return m_volume; }

	bool   isFinished() const            { return m_open && m_eofReached; }
	int    getLoopCount() const          { return m_stats.loopCount; }
	double getPlaybackTimeSeconds() const { return m_stats.playbackTimeSeconds; }

	bool seekToSeconds(double targetSeconds);

	// ------------------------------------------------------------------
	// Frame pacing & presentation
	// ------------------------------------------------------------------

	// Advances playback clock by `deltaSeconds`, decodes due packets,
	// emits resampled PCM16 audio, and presents at most one BGRA frame
	// via the registered callback (dropping stale intermediate due
	// frames when behind clock). Returns 1 if a video frame was
	// presented, 0 otherwise.
	//
	// Safe no-op (returns 0) when closed, paused, finished, or when
	// deltaSeconds is NaN, Inf, or <= 0.
	int update(double deltaSeconds);

	// Single-steps decoding until the next video frame is produced (or
	// EOF / error), presenting it if video is enabled. Returns true if a
	// video frame was decoded and presented.
	bool decodeAndPresentNextFrame();

	// Pull-based BGRA buffer access (VideoBlit::doFrame seam).
	const uint8_t * getLastBgraPixels() const;
	int             getLastBgraWidth() const  { return m_bgraWidth; }
	int             getLastBgraHeight() const { return m_bgraHeight; }
	int             getLastBgraStride() const { return m_bgraStride; }
	bool            copyLastBgraTo(void * dst, int dstStrideBytes, unsigned dstHeight) const;

private:

	VideoNextGenDecoder(const VideoNextGenDecoder &);
	VideoNextGenDecoder & operator=(const VideoNextGenDecoder &);

	struct VfsIoState
	{
		VideoVfsStreamCallbacks callbacks;
		void *                  handle;
		bool                    ownsHandle;
		bool                    hadError;

		VfsIoState()
			: handle(0)
			, ownsHandle(false)
			, hadError(false)
		{
		}
	};

	static int     vfsReadTrampoline(void * opaque, uint8_t * buf, int bufSize);
	static int64_t vfsSeekTrampoline(void * opaque, int64_t offset, int whence);

	void setError(VideoDecoderStatus status, const char * message);
	void clearError();
	void closeInternal();
	bool openStream(const std::string & path, const VideoVfsStreamCallbacks & vfs);
	bool openCodecForStream(int streamIndex, AVCodecContext ** outCodecCtx, const AVCodecParameters ** outPar);
	bool ensureSwsContext(int srcWidth, int srcHeight, int srcFormat);
	bool ensureSwrContext(int inSampleRate, int inChannels, int inSampleFmt);
	bool rewindToStartInternal();
	bool pumpOnePacket(bool & outGotVideoFrame, double & outVideoPts, bool & outHitEof);
	bool drainDecoderVideo(bool & outGotVideoFrame, double & outVideoPts);
	bool drainDecoderAudio();
	bool convertVideoFrameToBgra(AVFrame * frame);
	void emitAudioFramePcm16(AVFrame * frame);
	void presentPendingVideoFrame();
	double streamTicksToSeconds(int streamIndex, int64_t ticks) const;

	// Dynamic library handles (HMODULE on Win32, void* on POSIX)
	void * m_libAvutil;
	void * m_libAvformat;
	void * m_libAvcodec;
	void * m_libSwscale;
	void * m_libSwresample;

	FfmpegApiTable  m_api;
	FfmpegAbiBridge m_bridge;
	bool            m_dllsLoaded;
	bool            m_available;

	VideoDecoderStatus m_lastStatus;
	std::string        m_lastError;

	// Output callbacks
	VideoFrameBgraCallback  m_videoCallback;
	void *                  m_videoCallbackUserData;
	VideoAudioPcm16Callback m_audioCallback;
	void *                  m_audioCallbackUserData;

	// Open stream state
	bool              m_open;
	VfsIoState        m_vfsState;
	AVIOContext *     m_avioCtx;
	AVFormatContext * m_fmtCtx;
	AVCodecContext *  m_videoCodecCtx;
	AVCodecContext *  m_audioCodecCtx;
	AVFrame *         m_videoFrame;
	AVFrame *         m_audioFrame;
	AVPacket *        m_packet;
	SwsContext *      m_swsCtx;
	int               m_swsSrcW;
	int               m_swsSrcH;
	int               m_swsSrcFmt;
	SwrContext *      m_swrCtx;
	int               m_swrInRate;
	int               m_swrInChannels;
	int               m_swrInFmt;
	int               m_videoStreamIndex;
	int               m_audioStreamIndex;
	int               m_videoTimeBaseNum;
	int               m_videoTimeBaseDen;
	int               m_audioTimeBaseNum;
	int               m_audioTimeBaseDen;

	// Playback state machine
	bool   m_paused;
	bool   m_looping;
	bool   m_videoEnabled;
	bool   m_audioEnabled;
	bool   m_eofReached;
	bool   m_hasPendingVideoFrame;
	bool   m_hasPresentedAnyFrame;
	bool   m_hadFrameThisLoop;
	float  m_volume;
	double m_pendingVideoPts;
	double m_nextFallbackVideoPts;
	double m_frameDurationSeconds;
	int    m_consecutiveErrors;

	VideoDecoderInfo  m_info;
	VideoDecoderStats m_stats;

	// Staging buffers (reused across frames to minimize allocations)
	std::vector<uint8_t> m_bgraBuffer;
	int                  m_bgraWidth;
	int                  m_bgraHeight;
	int                  m_bgraStride;
	std::vector<uint8_t> m_pendingBgraBuffer;
	int                  m_pendingBgraWidth;
	int                  m_pendingBgraHeight;
	int                  m_pendingBgraStride;
	std::vector<int16_t> m_pcmBuffer;
};

} // namespace video
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_VideoNextGen_VideoNextGenDecoder_H
