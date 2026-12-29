// ======================================================================
//
// VideoNextGenDecoder.cpp
//
// Standalone native x64 FFmpeg-backed video decoder implementation.
// Strictly VS2013 Update 5 (v120) / C++11 compatible.
// 100% client-side, zero GPU usage, zero hard SDK dependencies.
//
// ======================================================================

#include "VideoNextGenDecoder.h"

#include <cmath>
#include <cstring>
#include <limits>
#if defined(_MSC_VER) && (_MSC_VER < 1900)
#  include <float.h>
#endif

#if defined(_WIN32)
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
#  ifndef NOMINMAX
#    define NOMINMAX
#  endif
#  include <windows.h>
#else
#  include <dlfcn.h>
#endif

namespace swg
{
namespace nextgen
{
namespace video
{

const double VideoNextGenDecoder::kDefaultFps      = 30.0;
const double VideoNextGenDecoder::kMaxDeltaSeconds = 0.25;
const float  VideoNextGenDecoder::kMaxLinearVolume = 2.0f;

namespace
{

// ----------------------------------------------------------------------
// VS2013-safe numeric & string helpers
// ----------------------------------------------------------------------

static const int64_t kDefaultAvNoPtsValue =
	static_cast<int64_t>(~static_cast<uint64_t>(0x7FFFFFFFFFFFFFFFULL));

static const int kDefaultAvErrorEof =
	-(static_cast<int>('E') |
	 (static_cast<int>('O') << 8) |
	 (static_cast<int>('F') << 16) |
	 (static_cast<int>(' ') << 24));

static const int kDefaultAvErrorEagain = -11;
static const size_t kMaxVfsPathLength  = 1024u;
static const int kMaxVideoDimension    = 16384;
static const int kMaxAudioChannels     = 8;
static const int kMaxAudioSampleRate   = 384000;
static const int kMaxAudioFrameSamples = 131072;
static const double kMaxSeekSeconds    = 1.0e9;

inline bool isFiniteDouble(double v)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return _finite(v) != 0;
#else
	return std::isfinite(v) != 0;
#endif
}

inline bool isFiniteFloat(float v)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return _finite(static_cast<double>(v)) != 0;
#else
	return std::isfinite(v) != 0;
#endif
}

inline bool hasTraversalSegment(const std::string & normalizedPath)
{
	size_t start = 0;
	while (start <= normalizedPath.size())
	{
		size_t slash = normalizedPath.find('/', start);
		if (slash == std::string::npos)
			slash = normalizedPath.size();
		if (slash - start == 2 && normalizedPath[start] == '.' && normalizedPath[start + 1] == '.')
			return true;
		if (slash == normalizedPath.size())
			break;
		start = slash + 1;
	}
	return false;
}

inline int16_t clampInt16FromFloat(float sample)
{
	if (!isFiniteFloat(sample))
		return 0;
	if (sample >= 32767.0f)
		return 32767;
	if (sample <= -32768.0f)
		return -32768;
	return static_cast<int16_t>(sample);
}

inline std::string joinLibraryPath(const char * dllDir, const std::string & libName)
{
	if (!dllDir || dllDir[0] == '\0')
		return libName;

	std::string dir(dllDir);
#if defined(_WIN32)
	const char sep = '\\';
#else
	const char sep = '/';
#endif
	const char last = dir[dir.size() - 1];
	if (last != '/' && last != '\\')
		dir.push_back(sep);
	dir += libName;
	return dir;
}

inline void * openDynamicLib(const std::string & path)
{
#if defined(_WIN32)
	return reinterpret_cast<void *>(::LoadLibraryA(path.c_str()));
#else
	return ::dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL);
#endif
}

inline void closeDynamicLib(void * handle)
{
	if (!handle)
		return;
#if defined(_WIN32)
	::FreeLibrary(reinterpret_cast<HMODULE>(handle));
#else
	::dlclose(handle);
#endif
}

template <typename FnType>
inline bool bindSymbol(void * libHandle, const char * symbolName, FnType & outFn)
{
	if (!libHandle || !symbolName)
		return false;
#if defined(_WIN32)
	FARPROC raw = ::GetProcAddress(reinterpret_cast<HMODULE>(libHandle), symbolName);
	if (!raw)
		return false;
	std::memcpy(&outFn, &raw, sizeof(outFn));
	return true;
#else
	void * raw = ::dlsym(libHandle, symbolName);
	if (!raw)
		return false;
	std::memcpy(&outFn, &raw, sizeof(outFn));
	return true;
#endif
}

inline int computeMinStride(int width)
{
	if (width <= 0 || width > kMaxVideoDimension)
		return 0;
	return width * 4;
}

inline bool isSafeVideoDimensions(int width, int height)
{
	if (width <= 0 || height <= 0)
		return false;
	if (width > kMaxVideoDimension || height > kMaxVideoDimension)
		return false;
	const uint64_t totalBytes =
		static_cast<uint64_t>(width) * static_cast<uint64_t>(height) * 4ULL;
	// Cap single-frame BGRA staging buffer at 256 MiB to guard against hostile headers.
	return totalBytes <= (256ULL * 1024ULL * 1024ULL);
}

} // anonymous namespace

// ----------------------------------------------------------------------
// Movie paths use the spelling requested by the game.
// ----------------------------------------------------------------------

std::string normalizeVideoVfsPath(const char * origVfsPath)
{
	if (!origVfsPath)
		return std::string();

	const size_t rawLen = std::strlen(origVfsPath);
	if (rawLen == 0 || rawLen > kMaxVfsPathLength)
		return std::string();

	bool hasNonWhitespace = false;
	std::string normalized;
	normalized.reserve(rawLen);
	for (size_t i = 0; i < rawLen; ++i)
	{
		const unsigned char uc = static_cast<unsigned char>(origVfsPath[i]);
		if (uc < 0x20u || uc == 0x7Fu)
			return std::string();
		if (uc != static_cast<unsigned char>(' '))
			hasNonWhitespace = true;
		normalized.push_back((origVfsPath[i] == '\\') ? '/' : origVfsPath[i]);
	}

	if (!hasNonWhitespace || normalized.back() == '/' || hasTraversalSegment(normalized))
		return std::string();
	return normalized;
}

// ----------------------------------------------------------------------
// FfmpegLibraryNames
// ----------------------------------------------------------------------

FfmpegLibraryNames::FfmpegLibraryNames()
{
}

FfmpegLibraryNames FfmpegLibraryNames::defaults()
{
	FfmpegLibraryNames names;
#if defined(_WIN32)
	names.avutil     = "avutil-58.dll";
	names.avformat   = "avformat-60.dll";
	names.avcodec    = "avcodec-60.dll";
	names.swscale    = "swscale-7.dll";
	names.swresample = "swresample-4.dll";
#else
	names.avutil     = "libavutil.so.58";
	names.avformat   = "libavformat.so.60";
	names.avcodec    = "libavcodec.so.60";
	names.swscale    = "libswscale.so.7";
	names.swresample = "libswresample.so.4";
#endif
	return names;
}

// ----------------------------------------------------------------------
// FfmpegApiTable
// ----------------------------------------------------------------------

FfmpegApiTable::FfmpegApiTable()
	: av_malloc(0)
	, av_free(0)
	, av_frame_alloc(0)
	, av_frame_free(0)
	, av_frame_unref(0)
	, avio_alloc_context(0)
	, avio_context_free(0)
	, avformat_alloc_context(0)
	, avformat_free_context(0)
	, avformat_open_input(0)
	, avformat_close_input(0)
	, avformat_find_stream_info(0)
	, av_read_frame(0)
	, av_seek_frame(0)
	, av_find_best_stream(0)
	, avcodec_find_decoder(0)
	, avcodec_alloc_context3(0)
	, avcodec_free_context(0)
	, avcodec_parameters_to_context(0)
	, avcodec_open2(0)
	, avcodec_send_packet(0)
	, avcodec_receive_frame(0)
	, avcodec_flush_buffers(0)
	, av_packet_alloc(0)
	, av_packet_free(0)
	, av_packet_unref(0)
	, sws_getContext(0)
	, sws_freeContext(0)
	, sws_scale(0)
	, swr_alloc(0)
	, swr_free(0)
	, swr_init(0)
	, swr_convert(0)
	, swr_get_out_samples(0)
{
}

bool FfmpegApiTable::isComplete() const
{
	return av_malloc != 0
		&& av_free != 0
		&& av_frame_alloc != 0
		&& av_frame_free != 0
		&& av_frame_unref != 0
		&& avio_alloc_context != 0
		&& avio_context_free != 0
		&& avformat_alloc_context != 0
		&& avformat_free_context != 0
		&& avformat_open_input != 0
		&& avformat_close_input != 0
		&& avformat_find_stream_info != 0
		&& av_read_frame != 0
		&& av_seek_frame != 0
		&& av_find_best_stream != 0
		&& avcodec_find_decoder != 0
		&& avcodec_alloc_context3 != 0
		&& avcodec_free_context != 0
		&& avcodec_parameters_to_context != 0
		&& avcodec_open2 != 0
		&& avcodec_send_packet != 0
		&& avcodec_receive_frame != 0
		&& avcodec_flush_buffers != 0
		&& av_packet_alloc != 0
		&& av_packet_free != 0
		&& av_packet_unref != 0
		&& sws_getContext != 0
		&& sws_freeContext != 0
		&& sws_scale != 0;
}

bool FfmpegApiTable::hasAudioResampler() const
{
	return swr_alloc != 0
		&& swr_free != 0
		&& swr_init != 0
		&& swr_convert != 0
		&& swr_get_out_samples != 0;
}

// ----------------------------------------------------------------------
// FfmpegAbiBridge
// ----------------------------------------------------------------------

FfmpegAbiBridge::FfmpegAbiBridge()
	: mediaTypeVideo(0)
	, mediaTypeAudio(1)
	, targetBgraPixFmt(28)
	, targetS16SampleFmt(1)
	, swsFlags(2)
	, avSeekFlagBackward(1)
	, avErrorEof(kDefaultAvErrorEof)
	, avErrorEagain(kDefaultAvErrorEagain)
	, avNoPtsValue(kDefaultAvNoPtsValue)
	, bind_format_io(0)
	, unbind_format_io(0)
	, get_stream_codecpar(0)
	, get_stream_time_base(0)
	, get_stream_frame_rate(0)
	, get_stream_duration_sec(0)
	, get_codec_id(0)
	, get_video_params(0)
	, get_packet_stream_index(0)
	, get_packet_pts(0)
	, get_frame_pts(0)
	, get_frame_video_info(0)
	, get_audio_params(0)
	, get_frame_audio_info(0)
	, configure_swr_s16(0)
{
}

bool FfmpegAbiBridge::isComplete() const
{
	return bind_format_io != 0
		&& get_stream_codecpar != 0
		&& get_stream_time_base != 0
		&& get_codec_id != 0
		&& get_video_params != 0
		&& get_packet_stream_index != 0
		&& get_packet_pts != 0
		&& get_frame_pts != 0
		&& get_frame_video_info != 0;
}

bool FfmpegAbiBridge::hasAudioSupport() const
{
	return get_audio_params != 0
		&& get_frame_audio_info != 0
		&& configure_swr_s16 != 0;
}

// ----------------------------------------------------------------------
// VideoNextGenDecoder construction / destruction
// ----------------------------------------------------------------------

VideoNextGenDecoder::VideoNextGenDecoder()
	: m_libAvutil(0)
	, m_libAvformat(0)
	, m_libAvcodec(0)
	, m_libSwscale(0)
	, m_libSwresample(0)
	, m_dllsLoaded(false)
	, m_available(false)
	, m_lastStatus(VDS_notAvailable)
	, m_lastError("FFmpeg libraries not loaded")
	, m_videoCallback(0)
	, m_videoCallbackUserData(0)
	, m_audioCallback(0)
	, m_audioCallbackUserData(0)
	, m_open(false)
	, m_avioCtx(0)
	, m_fmtCtx(0)
	, m_videoCodecCtx(0)
	, m_audioCodecCtx(0)
	, m_videoFrame(0)
	, m_audioFrame(0)
	, m_packet(0)
	, m_swsCtx(0)
	, m_swsSrcW(0)
	, m_swsSrcH(0)
	, m_swsSrcFmt(-1)
	, m_swrCtx(0)
	, m_swrInRate(0)
	, m_swrInChannels(0)
	, m_swrInFmt(-1)
	, m_videoStreamIndex(-1)
	, m_audioStreamIndex(-1)
	, m_videoTimeBaseNum(0)
	, m_videoTimeBaseDen(0)
	, m_audioTimeBaseNum(0)
	, m_audioTimeBaseDen(0)
	, m_paused(false)
	, m_looping(false)
	, m_videoEnabled(true)
	, m_audioEnabled(true)
	, m_eofReached(false)
	, m_hasPendingVideoFrame(false)
	, m_hasPresentedAnyFrame(false)
	, m_hadFrameThisLoop(false)
	, m_volume(1.0f)
	, m_pendingVideoPts(0.0)
	, m_nextFallbackVideoPts(0.0)
	, m_frameDurationSeconds(1.0 / kDefaultFps)
	, m_consecutiveErrors(0)
	, m_bgraWidth(0)
	, m_bgraHeight(0)
	, m_bgraStride(0)
	, m_pendingBgraWidth(0)
	, m_pendingBgraHeight(0)
	, m_pendingBgraStride(0)
{
}

VideoNextGenDecoder::~VideoNextGenDecoder()
{
	unloadLibraries();
}

// ----------------------------------------------------------------------
// Error helpers
// ----------------------------------------------------------------------

void VideoNextGenDecoder::setError(VideoDecoderStatus status, const char * message)
{
	m_lastStatus = status;
	m_lastError  = message ? message : "";
}

void VideoNextGenDecoder::clearError()
{
	m_lastStatus = VDS_ok;
	m_lastError.clear();
}

// ----------------------------------------------------------------------
// Dynamic FFmpeg library seam
// ----------------------------------------------------------------------

bool VideoNextGenDecoder::loadLibraries(const char * dllDir, const FfmpegAbiBridge * bridge)
{
	return loadLibraries(FfmpegLibraryNames::defaults(), dllDir, bridge);
}

bool VideoNextGenDecoder::loadLibraries(
	const FfmpegLibraryNames & names,
	const char * dllDir,
	const FfmpegAbiBridge * bridge)
{
	unloadLibraries();

	m_libAvutil   = openDynamicLib(joinLibraryPath(dllDir, names.avutil));
	m_libAvformat = openDynamicLib(joinLibraryPath(dllDir, names.avformat));
	m_libAvcodec  = openDynamicLib(joinLibraryPath(dllDir, names.avcodec));
	m_libSwscale  = openDynamicLib(joinLibraryPath(dllDir, names.swscale));
	if (!names.swresample.empty())
		m_libSwresample = openDynamicLib(joinLibraryPath(dllDir, names.swresample));

	if (!m_libAvutil || !m_libAvformat || !m_libAvcodec || !m_libSwscale)
	{
		unloadLibraries();
		setError(VDS_dllLoadFailed, "One or more required LGPL FFmpeg libraries failed to load");
		return false;
	}

	FfmpegApiTable api;
	bool ok = true;

	// libavutil
	ok = ok && bindSymbol(m_libAvutil, "av_malloc", api.av_malloc);
	ok = ok && bindSymbol(m_libAvutil, "av_free", api.av_free);
	ok = ok && bindSymbol(m_libAvutil, "av_frame_alloc", api.av_frame_alloc);
	ok = ok && bindSymbol(m_libAvutil, "av_frame_free", api.av_frame_free);
	ok = ok && bindSymbol(m_libAvutil, "av_frame_unref", api.av_frame_unref);

	// libavformat
	ok = ok && bindSymbol(m_libAvformat, "avio_alloc_context", api.avio_alloc_context);
	ok = ok && bindSymbol(m_libAvformat, "avio_context_free", api.avio_context_free);
	ok = ok && bindSymbol(m_libAvformat, "avformat_alloc_context", api.avformat_alloc_context);
	ok = ok && bindSymbol(m_libAvformat, "avformat_free_context", api.avformat_free_context);
	ok = ok && bindSymbol(m_libAvformat, "avformat_open_input", api.avformat_open_input);
	ok = ok && bindSymbol(m_libAvformat, "avformat_close_input", api.avformat_close_input);
	ok = ok && bindSymbol(m_libAvformat, "avformat_find_stream_info", api.avformat_find_stream_info);
	ok = ok && bindSymbol(m_libAvformat, "av_read_frame", api.av_read_frame);
	ok = ok && bindSymbol(m_libAvformat, "av_seek_frame", api.av_seek_frame);
	ok = ok && bindSymbol(m_libAvformat, "av_find_best_stream", api.av_find_best_stream);

	// libavcodec
	ok = ok && bindSymbol(m_libAvcodec, "avcodec_find_decoder", api.avcodec_find_decoder);
	ok = ok && bindSymbol(m_libAvcodec, "avcodec_alloc_context3", api.avcodec_alloc_context3);
	ok = ok && bindSymbol(m_libAvcodec, "avcodec_free_context", api.avcodec_free_context);
	ok = ok && bindSymbol(m_libAvcodec, "avcodec_parameters_to_context", api.avcodec_parameters_to_context);
	ok = ok && bindSymbol(m_libAvcodec, "avcodec_open2", api.avcodec_open2);
	ok = ok && bindSymbol(m_libAvcodec, "avcodec_send_packet", api.avcodec_send_packet);
	ok = ok && bindSymbol(m_libAvcodec, "avcodec_receive_frame", api.avcodec_receive_frame);
	ok = ok && bindSymbol(m_libAvcodec, "avcodec_flush_buffers", api.avcodec_flush_buffers);
	ok = ok && bindSymbol(m_libAvcodec, "av_packet_alloc", api.av_packet_alloc);
	ok = ok && bindSymbol(m_libAvcodec, "av_packet_free", api.av_packet_free);
	ok = ok && bindSymbol(m_libAvcodec, "av_packet_unref", api.av_packet_unref);

	// libswscale
	ok = ok && bindSymbol(m_libSwscale, "sws_getContext", api.sws_getContext);
	ok = ok && bindSymbol(m_libSwscale, "sws_freeContext", api.sws_freeContext);
	ok = ok && bindSymbol(m_libSwscale, "sws_scale", api.sws_scale);

	// libswresample (optional)
	if (m_libSwresample)
	{
		bindSymbol(m_libSwresample, "swr_alloc", api.swr_alloc);
		bindSymbol(m_libSwresample, "swr_free", api.swr_free);
		bindSymbol(m_libSwresample, "swr_init", api.swr_init);
		bindSymbol(m_libSwresample, "swr_convert", api.swr_convert);
		bindSymbol(m_libSwresample, "swr_get_out_samples", api.swr_get_out_samples);
	}

	if (!ok || !api.isComplete())
	{
		unloadLibraries();
		setError(VDS_dllLoadFailed, "Required FFmpeg symbols missing from loaded libraries");
		return false;
	}

	m_api        = api;
	m_dllsLoaded = true;

	if (!bridge || !bridge->isComplete())
	{
		m_bridge    = FfmpegAbiBridge();
		m_available = false;
		setError(VDS_abiBridgeMissing, "FFmpeg DLLs loaded but FfmpegAbiBridge is not bound");
		return false;
	}

	m_bridge    = *bridge;
	m_available = true;
	clearError();
	return true;
}

void VideoNextGenDecoder::unloadLibraries()
{
	closeInternal();

	m_api        = FfmpegApiTable();
	m_bridge     = FfmpegAbiBridge();
	m_dllsLoaded = false;
	m_available  = false;

	closeDynamicLib(m_libSwresample);
	closeDynamicLib(m_libSwscale);
	closeDynamicLib(m_libAvcodec);
	closeDynamicLib(m_libAvformat);
	closeDynamicLib(m_libAvutil);

	m_libSwresample = 0;
	m_libSwscale    = 0;
	m_libAvcodec    = 0;
	m_libAvformat   = 0;
	m_libAvutil     = 0;

	setError(VDS_notAvailable, "FFmpeg libraries not loaded");
}

bool VideoNextGenDecoder::setFunctionTable(const FfmpegApiTable & api, const FfmpegAbiBridge & bridge)
{
	unloadLibraries();

	if (!api.isComplete())
	{
		setError(VDS_invalidArgument, "FfmpegApiTable is incomplete");
		return false;
	}
	if (!bridge.isComplete())
	{
		setError(VDS_abiBridgeMissing, "FfmpegAbiBridge is incomplete");
		return false;
	}

	m_api        = api;
	m_bridge     = bridge;
	m_dllsLoaded = false;
	m_available  = true;
	clearError();
	return true;
}

// ----------------------------------------------------------------------
// Output callbacks
// ----------------------------------------------------------------------

void VideoNextGenDecoder::setVideoFrameCallback(VideoFrameBgraCallback callback, void * userData)
{
	m_videoCallback         = callback;
	m_videoCallbackUserData = userData;
}

void VideoNextGenDecoder::setAudioPcmCallback(VideoAudioPcm16Callback callback, void * userData)
{
	m_audioCallback         = callback;
	m_audioCallbackUserData = userData;
}

// ----------------------------------------------------------------------
// Custom TreeFile VFS AVIO trampolines
// ----------------------------------------------------------------------

int VideoNextGenDecoder::vfsReadTrampoline(void * opaque, uint8_t * buf, int bufSize)
{
	if (!opaque || !buf || bufSize <= 0)
		return kDefaultAvErrorEof;

	VideoNextGenDecoder * self = static_cast<VideoNextGenDecoder *>(opaque);
	if (!self->m_vfsState.callbacks.read || !self->m_vfsState.handle)
		return self->m_bridge.avErrorEof;

	const int bytesRead = self->m_vfsState.callbacks.read(self->m_vfsState.handle, buf, bufSize);
	if (bytesRead == 0)
		return self->m_bridge.avErrorEof;
	if (bytesRead < 0)
	{
		self->m_vfsState.hadError = true;
		return self->m_bridge.avErrorEof;
	}
	return (bytesRead > bufSize) ? bufSize : bytesRead;
}

int64_t VideoNextGenDecoder::vfsSeekTrampoline(void * opaque, int64_t offset, int whence)
{
	if (!opaque)
		return -1;

	VideoNextGenDecoder * self = static_cast<VideoNextGenDecoder *>(opaque);
	if (!self->m_vfsState.callbacks.seek || !self->m_vfsState.handle)
		return -1;

	if (whence != VVFS_SEEK_SET &&
		whence != VVFS_SEEK_CUR &&
		whence != VVFS_SEEK_END &&
		whence != VVFS_AVSEEK_SIZE)
	{
		return -1;
	}

	const int64_t res = self->m_vfsState.callbacks.seek(self->m_vfsState.handle, offset, whence);
	if (res < 0)
		return -1;
	return res;
}

// ----------------------------------------------------------------------
// Stream open / close
// ----------------------------------------------------------------------

bool VideoNextGenDecoder::openCodecForStream(
	int streamIndex,
	AVCodecContext ** outCodecCtx,
	const AVCodecParameters ** outPar)
{
	if (!outCodecCtx || !outPar || streamIndex < 0)
		return false;
	*outCodecCtx = 0;
	*outPar      = 0;

	const AVCodecParameters * par = m_bridge.get_stream_codecpar(m_fmtCtx, streamIndex);
	if (!par)
		return false;

	const int codecId = m_bridge.get_codec_id(par);
	const AVCodec * codec = m_api.avcodec_find_decoder(codecId);
	if (!codec)
		return false;

	AVCodecContext * ctx = m_api.avcodec_alloc_context3(codec);
	if (!ctx)
		return false;

	if (m_api.avcodec_parameters_to_context(ctx, par) < 0)
	{
		m_api.avcodec_free_context(&ctx);
		return false;
	}

	if (m_api.avcodec_open2(ctx, codec, 0) < 0)
	{
		m_api.avcodec_free_context(&ctx);
		return false;
	}

	*outCodecCtx = ctx;
	*outPar      = par;
	return true;
}

bool VideoNextGenDecoder::openStream(
	const std::string & path,
	const VideoVfsStreamCallbacks & vfs)
{
	closeInternal();

	m_vfsState.callbacks = vfs;
	m_vfsState.hadError  = false;

	if (vfs.open)
	{
		m_vfsState.handle = vfs.open(vfs.userData, path.c_str());
		if (!m_vfsState.handle)
		{
			setError(VDS_openFailed, "Failed to open the requested VFS movie");
			return false;
		}
		m_vfsState.ownsHandle = true;
	}
	else
	{
		if (!vfs.userData)
		{
			setError(VDS_invalidArgument, "VFS userData handle is null with no open callback");
			return false;
		}
		m_vfsState.handle     = vfs.userData;
		m_vfsState.ownsHandle = false;
	}

	unsigned char * ioBuf = static_cast<unsigned char *>(m_api.av_malloc(static_cast<size_t>(kIoBufferSize)));
	if (!ioBuf)
	{
		closeInternal();
		setError(VDS_openFailed, "Failed to allocate AVIO buffer");
		return false;
	}

	AvioSeekFn seekFn = vfs.seek ? &VideoNextGenDecoder::vfsSeekTrampoline : 0;
	m_avioCtx = m_api.avio_alloc_context(
		ioBuf,
		kIoBufferSize,
		0,
		this,
		&VideoNextGenDecoder::vfsReadTrampoline,
		0,
		seekFn);
	if (!m_avioCtx)
	{
		m_api.av_free(ioBuf);
		closeInternal();
		setError(VDS_openFailed, "avio_alloc_context failed");
		return false;
	}

	m_fmtCtx = m_api.avformat_alloc_context();
	if (!m_fmtCtx)
	{
		closeInternal();
		setError(VDS_openFailed, "avformat_alloc_context failed");
		return false;
	}

	m_bridge.bind_format_io(m_fmtCtx, m_avioCtx);

	if (m_api.avformat_open_input(&m_fmtCtx, path.c_str(), 0, 0) < 0 || !m_fmtCtx)
	{
		closeInternal();
		setError(VDS_openFailed, "avformat_open_input failed");
		return false;
	}

	if (m_api.avformat_find_stream_info(m_fmtCtx, 0) < 0)
	{
		closeInternal();
		setError(VDS_streamInfoFailed, "avformat_find_stream_info failed");
		return false;
	}

	m_videoStreamIndex = m_api.av_find_best_stream(
		m_fmtCtx,
		m_bridge.mediaTypeVideo,
		-1,
		-1,
		0,
		0);
	if (m_videoStreamIndex < 0)
	{
		closeInternal();
		setError(VDS_noVideoStream, "Container does not contain a playable video stream");
		return false;
	}

	const AVCodecParameters * videoPar = 0;
	if (!openCodecForStream(m_videoStreamIndex, &m_videoCodecCtx, &videoPar))
	{
		closeInternal();
		setError(VDS_codecOpenFailed, "Failed to open video decoder codec");
		return false;
	}

	int vWidth  = 0;
	int vHeight = 0;
	int vPixFmt = -1;
	if (m_bridge.get_video_params(videoPar, &vWidth, &vHeight, &vPixFmt) < 0 ||
		!isSafeVideoDimensions(vWidth, vHeight))
	{
		closeInternal();
		setError(VDS_codecOpenFailed, "Invalid video stream dimensions");
		return false;
	}

	m_bridge.get_stream_time_base(m_fmtCtx, m_videoStreamIndex, &m_videoTimeBaseNum, &m_videoTimeBaseDen);
	if (m_videoTimeBaseNum <= 0 || m_videoTimeBaseDen <= 0)
	{
		m_videoTimeBaseNum = 1;
		m_videoTimeBaseDen = 1000;
	}

	double fps = kDefaultFps;
	if (m_bridge.get_stream_frame_rate)
	{
		int frNum = 0;
		int frDen = 0;
		if (m_bridge.get_stream_frame_rate(m_fmtCtx, m_videoStreamIndex, &frNum, &frDen) >= 0 &&
			frNum > 0 && frDen > 0)
		{
			const double candidateFps = static_cast<double>(frNum) / static_cast<double>(frDen);
			if (isFiniteDouble(candidateFps) && candidateFps >= 1.0 && candidateFps <= 240.0)
				fps = candidateFps;
		}
	}

	double durationSec = 0.0;
	if (m_bridge.get_stream_duration_sec)
	{
		const double d = m_bridge.get_stream_duration_sec(m_fmtCtx, m_videoStreamIndex);
		if (isFiniteDouble(d) && d > 0.0)
			durationSec = d;
	}

	// Optional audio stream (never fails video playback if unsupported or missing)
	m_audioStreamIndex = -1;
	bool hasAudio      = false;
	int  audioRate     = 0;
	int  audioChannels = 0;

	if (m_api.hasAudioResampler() && m_bridge.hasAudioSupport())
	{
		const int audioIdx = m_api.av_find_best_stream(
			m_fmtCtx,
			m_bridge.mediaTypeAudio,
			-1,
			m_videoStreamIndex,
			0,
			0);
		if (audioIdx >= 0)
		{
			const AVCodecParameters * audioPar = 0;
			AVCodecContext * audioCtx = 0;
			if (openCodecForStream(audioIdx, &audioCtx, &audioPar))
			{
				int aRate = 0;
				int aChan = 0;
				int aFmt  = -1;
				if (m_bridge.get_audio_params(audioPar, &aRate, &aChan, &aFmt) >= 0 &&
					aRate > 0 && aRate <= kMaxAudioSampleRate &&
					aChan > 0 && aChan <= kMaxAudioChannels)
				{
					m_audioStreamIndex = audioIdx;
					m_audioCodecCtx    = audioCtx;
					m_bridge.get_stream_time_base(m_fmtCtx, audioIdx, &m_audioTimeBaseNum, &m_audioTimeBaseDen);
					if (m_audioTimeBaseNum <= 0 || m_audioTimeBaseDen <= 0)
					{
						m_audioTimeBaseNum = 1;
						m_audioTimeBaseDen = aRate;
					}
					hasAudio      = true;
					audioRate     = aRate;
					audioChannels = aChan;
				}
				else
				{
					m_api.avcodec_free_context(&audioCtx);
				}
			}
		}
	}

	m_videoFrame = m_api.av_frame_alloc();
	m_audioFrame = m_api.av_frame_alloc();
	m_packet     = m_api.av_packet_alloc();
	if (!m_videoFrame || !m_audioFrame || !m_packet)
	{
		closeInternal();
		setError(VDS_openFailed, "Failed to allocate FFmpeg frame/packet buffers");
		return false;
	}

	m_info.resolvedPath      = path;
	m_info.width             = vWidth;
	m_info.height            = vHeight;
	m_info.fps               = fps;
	m_info.durationSeconds   = durationSec;
	m_info.hasAudio          = hasAudio;
	m_info.audioSampleRateHz = audioRate;
	m_info.audioChannels     = audioChannels;

	m_stats                  = VideoDecoderStats();
	m_frameDurationSeconds   = 1.0 / fps;
	m_eofReached             = false;
	m_hasPendingVideoFrame   = false;
	m_hasPresentedAnyFrame   = false;
	m_hadFrameThisLoop       = false;
	m_pendingVideoPts        = 0.0;
	m_nextFallbackVideoPts   = 0.0;
	m_consecutiveErrors      = 0;
	m_open                   = true;

	clearError();
	return true;
}

bool VideoNextGenDecoder::openFromVfs(const char * origVfsPath, const VideoVfsStreamCallbacks & vfs)
{
	if (!m_available)
	{
		setError(
			m_dllsLoaded ? VDS_abiBridgeMissing : VDS_notAvailable,
			m_dllsLoaded
				? "FFmpeg DLLs loaded without ABI bridge"
				: "FFmpeg backend is not available");
		return false;
	}

	if (!vfs.read)
	{
		setError(VDS_invalidArgument, "VideoVfsStreamCallbacks.read must not be null");
		return false;
	}

	const std::string path = normalizeVideoVfsPath(origVfsPath);
	if (path.empty())
	{
		setError(VDS_invalidArgument, "Invalid VFS video path");
		return false;
	}

	return openStream(path, vfs);
}

void VideoNextGenDecoder::close()
{
	closeInternal();
}

void VideoNextGenDecoder::closeInternal()
{
	if (m_swrCtx && m_api.swr_free)
		m_api.swr_free(&m_swrCtx);
	m_swrCtx        = 0;
	m_swrInRate     = 0;
	m_swrInChannels = 0;
	m_swrInFmt      = -1;

	if (m_swsCtx && m_api.sws_freeContext)
		m_api.sws_freeContext(m_swsCtx);
	m_swsCtx    = 0;
	m_swsSrcW   = 0;
	m_swsSrcH   = 0;
	m_swsSrcFmt = -1;

	if (m_packet && m_api.av_packet_free)
		m_api.av_packet_free(&m_packet);
	m_packet = 0;

	if (m_audioFrame && m_api.av_frame_free)
		m_api.av_frame_free(&m_audioFrame);
	m_audioFrame = 0;

	if (m_videoFrame && m_api.av_frame_free)
		m_api.av_frame_free(&m_videoFrame);
	m_videoFrame = 0;

	if (m_audioCodecCtx && m_api.avcodec_free_context)
		m_api.avcodec_free_context(&m_audioCodecCtx);
	m_audioCodecCtx = 0;

	if (m_videoCodecCtx && m_api.avcodec_free_context)
		m_api.avcodec_free_context(&m_videoCodecCtx);
	m_videoCodecCtx = 0;

	if (m_fmtCtx)
	{
		if (m_bridge.unbind_format_io)
			m_bridge.unbind_format_io(m_fmtCtx);
		if (m_api.avformat_close_input)
			m_api.avformat_close_input(&m_fmtCtx);
		m_fmtCtx = 0;
	}

	if (m_avioCtx && m_api.avio_context_free)
		m_api.avio_context_free(&m_avioCtx);
	m_avioCtx = 0;

	if (m_vfsState.handle && m_vfsState.ownsHandle && m_vfsState.callbacks.close)
		m_vfsState.callbacks.close(m_vfsState.handle);
	m_vfsState = VfsIoState();

	m_open                 = false;
	m_videoStreamIndex     = -1;
	m_audioStreamIndex     = -1;
	m_videoTimeBaseNum     = 0;
	m_videoTimeBaseDen     = 0;
	m_audioTimeBaseNum     = 0;
	m_audioTimeBaseDen     = 0;
	m_eofReached           = false;
	m_hasPendingVideoFrame = false;
	m_hasPresentedAnyFrame = false;
	m_hadFrameThisLoop     = false;
	m_pendingVideoPts      = 0.0;
	m_nextFallbackVideoPts = 0.0;
	m_consecutiveErrors    = 0;
	m_info                 = VideoDecoderInfo();
	m_bgraBuffer.clear();
	m_bgraWidth  = 0;
	m_bgraHeight = 0;
	m_bgraStride = 0;
	m_pendingBgraBuffer.clear();
	m_pendingBgraWidth  = 0;
	m_pendingBgraHeight = 0;
	m_pendingBgraStride = 0;
	m_pcmBuffer.clear();
}

// ----------------------------------------------------------------------
// Playback controls
// ----------------------------------------------------------------------

void VideoNextGenDecoder::setPaused(bool paused)
{
	m_paused = paused;
}

void VideoNextGenDecoder::setLooping(bool looping)
{
	m_looping = looping;
}

void VideoNextGenDecoder::setVideoEnabled(bool enabled)
{
	m_videoEnabled = enabled;
}

void VideoNextGenDecoder::setAudioEnabled(bool enabled)
{
	m_audioEnabled = enabled;
}

void VideoNextGenDecoder::setVolume(float linearGain)
{
	if (!isFiniteFloat(linearGain))
		return;
	if (linearGain < 0.0f)
		m_volume = 0.0f;
	else if (linearGain > kMaxLinearVolume)
		m_volume = kMaxLinearVolume;
	else
		m_volume = linearGain;
}

void VideoNextGenDecoder::setBinkVolume(int binkVolume)
{
	if (binkVolume <= 0)
	{
		m_volume = 0.0f;
		return;
	}
	if (binkVolume >= kBinkMaxVolume)
	{
		m_volume = kMaxLinearVolume;
		return;
	}
	m_volume = static_cast<float>(binkVolume) / static_cast<float>(kBinkNormalVolume);
}

bool VideoNextGenDecoder::rewindToStartInternal()
{
	if (!m_open || !m_fmtCtx || !m_vfsState.callbacks.seek)
		return false;

	const int rc = m_api.av_seek_frame(
		m_fmtCtx,
		m_videoStreamIndex,
		0,
		m_bridge.avSeekFlagBackward);
	if (rc < 0)
		return false;

	if (m_videoCodecCtx)
		m_api.avcodec_flush_buffers(m_videoCodecCtx);
	if (m_audioCodecCtx)
		m_api.avcodec_flush_buffers(m_audioCodecCtx);

	m_eofReached                = false;
	m_hasPendingVideoFrame      = false;
	m_hadFrameThisLoop          = false;
	m_pendingVideoPts           = 0.0;
	m_nextFallbackVideoPts      = 0.0;
	m_consecutiveErrors         = 0;
	m_stats.playbackTimeSeconds = 0.0;
	return true;
}

bool VideoNextGenDecoder::seekToSeconds(double targetSeconds)
{
	if (!m_open || !m_fmtCtx || !m_vfsState.callbacks.seek)
		return false;
	if (!isFiniteDouble(targetSeconds))
		return false;

	double clamped = targetSeconds;
	if (clamped < 0.0)
		clamped = 0.0;
	if (clamped > kMaxSeekSeconds)
		clamped = kMaxSeekSeconds;

	int64_t ts = 0;
	if (m_videoTimeBaseNum > 0 && m_videoTimeBaseDen > 0)
	{
		const double scaled = clamped * static_cast<double>(m_videoTimeBaseDen) / static_cast<double>(m_videoTimeBaseNum);
		if (isFiniteDouble(scaled) && scaled > 0.0)
			ts = static_cast<int64_t>(scaled);
	}

	const int rc = m_api.av_seek_frame(
		m_fmtCtx,
		m_videoStreamIndex,
		ts,
		m_bridge.avSeekFlagBackward);
	if (rc < 0)
		return false;

	if (m_videoCodecCtx)
		m_api.avcodec_flush_buffers(m_videoCodecCtx);
	if (m_audioCodecCtx)
		m_api.avcodec_flush_buffers(m_audioCodecCtx);

	m_eofReached                = false;
	m_hasPendingVideoFrame      = false;
	m_hadFrameThisLoop          = false;
	m_pendingVideoPts           = clamped;
	m_nextFallbackVideoPts      = clamped;
	m_consecutiveErrors         = 0;
	m_stats.playbackTimeSeconds = clamped;
	++m_stats.seekCount;
	return true;
}

// ----------------------------------------------------------------------
// Scaling / resampling / conversion helpers
// ----------------------------------------------------------------------

double VideoNextGenDecoder::streamTicksToSeconds(int streamIndex, int64_t ticks) const
{
	if (ticks == m_bridge.avNoPtsValue)
		return -1.0;

	int num = 0;
	int den = 0;
	if (streamIndex == m_videoStreamIndex)
	{
		num = m_videoTimeBaseNum;
		den = m_videoTimeBaseDen;
	}
	else if (streamIndex == m_audioStreamIndex)
	{
		num = m_audioTimeBaseNum;
		den = m_audioTimeBaseDen;
	}

	if (num <= 0 || den <= 0)
		return -1.0;

	const double sec = static_cast<double>(ticks) * static_cast<double>(num) / static_cast<double>(den);
	if (!isFiniteDouble(sec) || sec < 0.0)
		return -1.0;
	return sec;
}

bool VideoNextGenDecoder::ensureSwsContext(int srcWidth, int srcHeight, int srcFormat)
{
	if (!isSafeVideoDimensions(srcWidth, srcHeight))
		return false;

	if (m_swsCtx && m_swsSrcW == srcWidth && m_swsSrcH == srcHeight && m_swsSrcFmt == srcFormat)
		return true;

	if (m_swsCtx)
	{
		m_api.sws_freeContext(m_swsCtx);
		m_swsCtx = 0;
	}

	m_swsCtx = m_api.sws_getContext(
		srcWidth,
		srcHeight,
		srcFormat,
		srcWidth,
		srcHeight,
		m_bridge.targetBgraPixFmt,
		m_bridge.swsFlags,
		0,
		0,
		0);
	if (!m_swsCtx)
		return false;

	m_swsSrcW   = srcWidth;
	m_swsSrcH   = srcHeight;
	m_swsSrcFmt = srcFormat;
	return true;
}

bool VideoNextGenDecoder::convertVideoFrameToBgra(AVFrame * frame)
{
	if (!frame)
		return false;

	int width  = 0;
	int height = 0;
	int format = -1;
	const uint8_t * srcData[4] = { 0, 0, 0, 0 };
	int srcStride[4]           = { 0, 0, 0, 0 };

	if (m_bridge.get_frame_video_info(frame, &width, &height, &format, srcData, srcStride) < 0)
		return false;
	if (!isSafeVideoDimensions(width, height) || !srcData[0])
		return false;
	if (!ensureSwsContext(width, height, format))
		return false;

	const int stride = computeMinStride(width);
	const size_t totalBytes = static_cast<size_t>(stride) * static_cast<size_t>(height);
	if (m_pendingBgraBuffer.size() != totalBytes)
		m_pendingBgraBuffer.resize(totalBytes);

	uint8_t * dstData[4] = { m_pendingBgraBuffer.empty() ? 0 : &m_pendingBgraBuffer[0], 0, 0, 0 };
	int dstStride[4]     = { stride, 0, 0, 0 };

	const int scaledRows = m_api.sws_scale(
		m_swsCtx,
		srcData,
		srcStride,
		0,
		height,
		dstData,
		dstStride);
	if (scaledRows <= 0)
		return false;

	m_pendingBgraWidth  = width;
	m_pendingBgraHeight = height;
	m_pendingBgraStride = stride;
	return true;
}

bool VideoNextGenDecoder::ensureSwrContext(int inSampleRate, int inChannels, int inSampleFmt)
{
	if (!m_api.hasAudioResampler() || !m_bridge.hasAudioSupport())
		return false;
	if (inSampleRate <= 0 || inSampleRate > kMaxAudioSampleRate ||
		inChannels <= 0 || inChannels > kMaxAudioChannels)
	{
		return false;
	}

	if (m_swrCtx &&
		m_swrInRate == inSampleRate &&
		m_swrInChannels == inChannels &&
		m_swrInFmt == inSampleFmt)
	{
		return true;
	}

	if (m_swrCtx)
		m_api.swr_free(&m_swrCtx);

	m_swrCtx = m_api.swr_alloc();
	if (!m_swrCtx)
		return false;

	if (m_bridge.configure_swr_s16(
			m_swrCtx,
			inSampleRate,
			inChannels,
			inSampleFmt,
			inSampleRate,
			inChannels,
			m_bridge.targetS16SampleFmt) < 0)
	{
		m_api.swr_free(&m_swrCtx);
		return false;
	}

	if (m_api.swr_init(m_swrCtx) < 0)
	{
		m_api.swr_free(&m_swrCtx);
		return false;
	}

	m_swrInRate     = inSampleRate;
	m_swrInChannels = inChannels;
	m_swrInFmt      = inSampleFmt;
	return true;
}

void VideoNextGenDecoder::emitAudioFramePcm16(AVFrame * frame)
{
	if (!frame || !m_audioEnabled || !m_audioCallback)
		return;
	if (!m_api.hasAudioResampler() || !m_bridge.hasAudioSupport())
		return;

	int nbSamples  = 0;
	int sampleRate = 0;
	int channels   = 0;
	const uint8_t * inData[8] = { 0, 0, 0, 0, 0, 0, 0, 0 };

	if (m_bridge.get_frame_audio_info(frame, &nbSamples, &sampleRate, &channels, inData) < 0)
		return;
	if (nbSamples <= 0 || nbSamples > kMaxAudioFrameSamples ||
		sampleRate <= 0 || sampleRate > kMaxAudioSampleRate ||
		channels <= 0 || channels > kMaxAudioChannels ||
		!inData[0])
	{
		return;
	}

	int parRate = sampleRate;
	int parChan = channels;
	int parFmt  = m_bridge.targetS16SampleFmt;
	const AVCodecParameters * audioPar = m_bridge.get_stream_codecpar(m_fmtCtx, m_audioStreamIndex);
	if (audioPar)
		m_bridge.get_audio_params(audioPar, &parRate, &parChan, &parFmt);

	if (!ensureSwrContext(sampleRate, channels, parFmt))
		return;

	int outCap = m_api.swr_get_out_samples(m_swrCtx, nbSamples);
	if (outCap < nbSamples)
		outCap = nbSamples;
	if (outCap > kMaxAudioFrameSamples * 2)
		outCap = kMaxAudioFrameSamples * 2;

	const size_t totalSamples = static_cast<size_t>(outCap) * static_cast<size_t>(channels);
	if (m_pcmBuffer.size() < totalSamples)
		m_pcmBuffer.resize(totalSamples);

	uint8_t * outPtr = reinterpret_cast<uint8_t *>(&m_pcmBuffer[0]);
	const int convertedFrames = m_api.swr_convert(
		m_swrCtx,
		&outPtr,
		outCap,
		inData,
		nbSamples);
	if (convertedFrames <= 0)
		return;

	const size_t emittedSamples = static_cast<size_t>(convertedFrames) * static_cast<size_t>(channels);
	const float gain = m_volume;

	if (gain == 0.0f)
	{
		std::memset(&m_pcmBuffer[0], 0, emittedSamples * sizeof(int16_t));
	}
	else if (gain != 1.0f)
	{
		for (size_t i = 0; i < emittedSamples; ++i)
			m_pcmBuffer[i] = clampInt16FromFloat(static_cast<float>(m_pcmBuffer[i]) * gain);
	}

	double ptsSec = streamTicksToSeconds(m_audioStreamIndex, m_bridge.get_frame_pts(frame));
	if (ptsSec < 0.0)
		ptsSec = m_stats.playbackTimeSeconds;

	VideoAudioPcm16Desc desc;
	desc.samples      = &m_pcmBuffer[0];
	desc.frameCount   = convertedFrames;
	desc.channels     = channels;
	desc.sampleRateHz = sampleRate;
	desc.ptsSeconds   = ptsSec;

	m_stats.audioSamplesOutput += static_cast<uint64_t>(convertedFrames);
	m_audioCallback(m_audioCallbackUserData, desc);
}

// ----------------------------------------------------------------------
// Packet pumping & decoder draining
// ----------------------------------------------------------------------

bool VideoNextGenDecoder::drainDecoderVideo(bool & outGotVideoFrame, double & outVideoPts)
{
	outGotVideoFrame = false;
	if (!m_videoCodecCtx || !m_videoFrame)
		return false;

	const int rc = m_api.avcodec_receive_frame(m_videoCodecCtx, m_videoFrame);
	if (rc == 0)
	{
		double ptsSec = streamTicksToSeconds(m_videoStreamIndex, m_bridge.get_frame_pts(m_videoFrame));
		if (ptsSec < 0.0)
			ptsSec = m_nextFallbackVideoPts;
		m_nextFallbackVideoPts = ptsSec + m_frameDurationSeconds;

		++m_stats.videoFramesDecoded;
		m_hadFrameThisLoop = true;

		if (m_videoEnabled)
		{
			if (!convertVideoFrameToBgra(m_videoFrame))
			{
				++m_stats.decodeErrors;
				++m_consecutiveErrors;
				m_api.av_frame_unref(m_videoFrame);
				return false;
			}
			m_hasPendingVideoFrame = true;
			m_pendingVideoPts      = ptsSec;
			outGotVideoFrame       = true;
			outVideoPts            = ptsSec;
		}
		else
		{
			m_hasPendingVideoFrame = false;
		}

		m_consecutiveErrors = 0;
		m_api.av_frame_unref(m_videoFrame);
		return true;
	}

	if (rc != m_bridge.avErrorEagain && rc != m_bridge.avErrorEof)
	{
		++m_stats.decodeErrors;
		++m_consecutiveErrors;
	}
	return false;
}

bool VideoNextGenDecoder::drainDecoderAudio()
{
	if (!m_audioCodecCtx || !m_audioFrame)
		return false;

	bool gotAny = false;
	for (int i = 0; i < 16; ++i)
	{
		const int rc = m_api.avcodec_receive_frame(m_audioCodecCtx, m_audioFrame);
		if (rc != 0)
		{
			if (rc != m_bridge.avErrorEagain && rc != m_bridge.avErrorEof)
			{
				++m_stats.decodeErrors;
				++m_consecutiveErrors;
			}
			break;
		}
		++m_stats.audioFramesDecoded;
		m_hadFrameThisLoop  = true;
		m_consecutiveErrors = 0;
		emitAudioFramePcm16(m_audioFrame);
		m_api.av_frame_unref(m_audioFrame);
		gotAny = true;
	}
	return gotAny;
}

bool VideoNextGenDecoder::pumpOnePacket(bool & outGotVideoFrame, double & outVideoPts, bool & outHitEof)
{
	outGotVideoFrame = false;
	outHitEof        = false;

	if (!m_open || !m_fmtCtx || !m_packet)
		return false;

	// First check if a previously sent packet still has buffered video frames.
	if (drainDecoderVideo(outGotVideoFrame, outVideoPts))
		return true;

	const int readRc = m_api.av_read_frame(m_fmtCtx, m_packet);
	if (readRc < 0)
	{
		// Flush decoders once on EOF.
		if (m_videoCodecCtx)
			m_api.avcodec_send_packet(m_videoCodecCtx, 0);
		if (drainDecoderVideo(outGotVideoFrame, outVideoPts))
			return true;

		if (m_audioCodecCtx)
		{
			m_api.avcodec_send_packet(m_audioCodecCtx, 0);
			drainDecoderAudio();
		}

		outHitEof = true;
		return false;
	}

	const int streamIdx = m_bridge.get_packet_stream_index(m_packet);
	if (streamIdx == m_videoStreamIndex && m_videoCodecCtx)
	{
		const int sendRc = m_api.avcodec_send_packet(m_videoCodecCtx, m_packet);
		m_api.av_packet_unref(m_packet);
		if (sendRc < 0 && sendRc != m_bridge.avErrorEagain)
		{
			++m_stats.decodeErrors;
			++m_consecutiveErrors;
			return false;
		}
		return drainDecoderVideo(outGotVideoFrame, outVideoPts);
	}
	else if (streamIdx == m_audioStreamIndex && m_audioCodecCtx)
	{
		const int sendRc = m_api.avcodec_send_packet(m_audioCodecCtx, m_packet);
		m_api.av_packet_unref(m_packet);
		if (sendRc < 0 && sendRc != m_bridge.avErrorEagain)
		{
			++m_stats.decodeErrors;
			++m_consecutiveErrors;
			return false;
		}
		drainDecoderAudio();
		return true;
	}

	m_api.av_packet_unref(m_packet);
	return true;
}

void VideoNextGenDecoder::presentPendingVideoFrame()
{
	if (!m_hasPendingVideoFrame)
		return;

	m_bgraBuffer.swap(m_pendingBgraBuffer);
	m_bgraWidth            = m_pendingBgraWidth;
	m_bgraHeight           = m_pendingBgraHeight;
	m_bgraStride           = m_pendingBgraStride;
	m_hasPendingVideoFrame = false;
	m_hasPresentedAnyFrame = true;

	++m_stats.videoFramesPresented;

	if (m_videoEnabled && m_videoCallback && !m_bgraBuffer.empty())
	{
		VideoFrameBgraDesc desc;
		desc.pixels      = &m_bgraBuffer[0];
		desc.width       = m_bgraWidth;
		desc.height      = m_bgraHeight;
		desc.strideBytes = m_bgraStride;
		desc.ptsSeconds  = m_pendingVideoPts;
		desc.frameIndex  = m_stats.videoFramesPresented - 1u;
		m_videoCallback(m_videoCallbackUserData, desc);
	}
}

// ----------------------------------------------------------------------
// Frame pacing & stepping
// ----------------------------------------------------------------------

int VideoNextGenDecoder::update(double deltaSeconds)
{
	if (!m_open || m_paused || isFinished())
		return 0;

	if (!isFiniteDouble(deltaSeconds) || deltaSeconds <= 0.0)
		return 0;

	const double dt = (deltaSeconds > kMaxDeltaSeconds) ? kMaxDeltaSeconds : deltaSeconds;
	m_stats.playbackTimeSeconds += dt;

	bool   presentedThisTick = false;
	double presentedPts      = 0.0;
	int    rewindsThisTick   = 0;

	// Commit any previously buffered future frame that is now due.
	if (m_hasPendingVideoFrame && m_pendingVideoPts <= m_stats.playbackTimeSeconds)
	{
		m_bgraBuffer.swap(m_pendingBgraBuffer);
		m_bgraWidth            = m_pendingBgraWidth;
		m_bgraHeight           = m_pendingBgraHeight;
		m_bgraStride           = m_pendingBgraStride;
		m_hasPendingVideoFrame = false;
		m_hasPresentedAnyFrame = true;
		presentedThisTick      = true;
		presentedPts           = m_pendingVideoPts;
		++m_stats.videoFramesPresented;
	}

	for (int step = 0; step < kMaxPacketsPerUpdate; ++step)
	{
		if (m_consecutiveErrors >= kMaxConsecutiveErrors)
		{
			setError(VDS_decodeError, "Too many consecutive video decode errors");
			m_eofReached = true;
			break;
		}

		// Stop decoding ahead once we hold a future frame beyond playbackTime.
		if (m_hasPendingVideoFrame && m_pendingVideoPts > m_stats.playbackTimeSeconds)
			break;

		bool   gotVideo = false;
		double videoPts = 0.0;
		bool   hitEof   = false;

		pumpOnePacket(gotVideo, videoPts, hitEof);

		if (gotVideo)
		{
			if (videoPts <= m_stats.playbackTimeSeconds)
			{
				// Commit immediately so a subsequent future frame cannot overwrite it.
				if (presentedThisTick)
					++m_stats.videoFramesDropped;
				else
					++m_stats.videoFramesPresented;

				m_bgraBuffer.swap(m_pendingBgraBuffer);
				m_bgraWidth            = m_pendingBgraWidth;
				m_bgraHeight           = m_pendingBgraHeight;
				m_bgraStride           = m_pendingBgraStride;
				m_hasPendingVideoFrame = false;
				m_hasPresentedAnyFrame = true;
				presentedThisTick      = true;
				presentedPts           = videoPts;
			}
			else
			{
				// Keep future frame staged in m_pendingBgraBuffer until its PTS arrives.
				break;
			}
		}

		if (hitEof)
		{
			if (m_looping && m_hadFrameThisLoop && rewindsThisTick < 1 && rewindToStartInternal())
			{
				++rewindsThisTick;
				++m_stats.loopRewinds;
				++m_stats.loopCount;
				continue;
			}

			m_eofReached = true;
			if (!m_looping)
				++m_stats.loopCount;
			setError(VDS_eof, "End of video stream");
			break;
		}
	}

	if (presentedThisTick)
	{
		if (m_videoEnabled && m_videoCallback && !m_bgraBuffer.empty())
		{
			VideoFrameBgraDesc desc;
			desc.pixels      = &m_bgraBuffer[0];
			desc.width       = m_bgraWidth;
			desc.height      = m_bgraHeight;
			desc.strideBytes = m_bgraStride;
			desc.ptsSeconds  = presentedPts;
			desc.frameIndex  = m_stats.videoFramesPresented - 1u;
			m_videoCallback(m_videoCallbackUserData, desc);
		}
		return 1;
	}

	return 0;
}

bool VideoNextGenDecoder::decodeAndPresentNextFrame()
{
	if (!m_open || m_paused || isFinished())
		return false;

	int rewindsThisStep = 0;

	for (int step = 0; step < kMaxPacketsPerUpdate; ++step)
	{
		if (m_consecutiveErrors >= kMaxConsecutiveErrors)
		{
			setError(VDS_decodeError, "Too many consecutive video decode errors");
			m_eofReached = true;
			return false;
		}

		if (m_hasPendingVideoFrame)
		{
			presentPendingVideoFrame();
			return true;
		}

		bool   gotVideo = false;
		double videoPts = 0.0;
		bool   hitEof   = false;

		pumpOnePacket(gotVideo, videoPts, hitEof);

		if (gotVideo)
		{
			m_stats.playbackTimeSeconds = videoPts;
			presentPendingVideoFrame();
			return true;
		}

		if (hitEof)
		{
			if (m_looping && m_hadFrameThisLoop && rewindsThisStep < 1 && rewindToStartInternal())
			{
				++rewindsThisStep;
				++m_stats.loopRewinds;
				++m_stats.loopCount;
				continue;
			}

			m_eofReached = true;
			if (!m_looping)
				++m_stats.loopCount;
			setError(VDS_eof, "End of video stream");
			return false;
		}
	}

	return false;
}

// ----------------------------------------------------------------------
// Pull-based BGRA buffer access (VideoBlit seam)
// ----------------------------------------------------------------------

const uint8_t * VideoNextGenDecoder::getLastBgraPixels() const
{
	if (!m_hasPresentedAnyFrame || m_bgraBuffer.empty())
		return 0;
	return &m_bgraBuffer[0];
}

bool VideoNextGenDecoder::copyLastBgraTo(void * dst, int dstStrideBytes, unsigned dstHeight) const
{
	if (!dst || dstStrideBytes <= 0 || dstHeight == 0)
		return false;
	if (!m_hasPresentedAnyFrame || m_bgraBuffer.empty())
		return false;
	if (m_bgraWidth <= 0 || m_bgraHeight <= 0 || m_bgraStride <= 0)
		return false;

	const unsigned srcH = static_cast<unsigned>(m_bgraHeight);
	const unsigned rows = (srcH < dstHeight) ? srcH : dstHeight;
	const int minRowBytes = m_bgraWidth * 4;
	int copyBytes = m_bgraStride;
	if (minRowBytes < copyBytes)
		copyBytes = minRowBytes;
	if (dstStrideBytes < copyBytes)
		copyBytes = dstStrideBytes;
	if (copyBytes <= 0)
		return false;

	const uint8_t * srcPtr = &m_bgraBuffer[0];
	uint8_t *       dstPtr = static_cast<uint8_t *>(dst);

	for (unsigned y = 0; y < rows; ++y)
	{
		std::memcpy(dstPtr, srcPtr, static_cast<size_t>(copyBytes));
		srcPtr += m_bgraStride;
		dstPtr += dstStrideBytes;
	}

	return true;
}

} // namespace video
} // namespace nextgen
} // namespace swg
