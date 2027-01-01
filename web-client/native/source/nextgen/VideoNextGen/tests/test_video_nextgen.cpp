// ======================================================================
//
// test_video_nextgen.cpp
//
// Comprehensive standalone unit tests for VideoNextGenDecoder using an
// in-memory mock FFmpeg API + ABI bridge.
//
// Covers:
//   - Missing DLL graceful fallback (isAvailable() == false, zero crash)
//   - Incomplete API table / ABI bridge rejection
//   - Exact movie selection, path normalization and invalid paths
//   - Custom TreeFile VFS open/read/seek/close ownership & error handling
//   - BGRA frame callback + copyLastBgraTo() (VideoBlit seam)
//   - Interleaved PCM16 audio callback + volume / Bink scale / saturation
//   - Frame pacing, premature-overwrite guard, catch-up drop, pause, loop
//   - Video/audio enable toggles & seek sanitization
//   - Adversarial inputs: NaN/Inf/negative dt, huge dt clamp, truncated
//     0-frame looping stream, continuous decode errors, hostile dimensions,
//     AV_NOPTS_VALUE fallback pacing
//
// Strict VS2013 (v120) / C++11 compliant. Zero external dependencies.
//
// ======================================================================

#include "../VideoNextGenDecoder.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <map>
#include <string>
#include <vector>

using namespace swg::nextgen::video;

// ----------------------------------------------------------------------
// Minimal test harness
// ----------------------------------------------------------------------

static int g_testsPassed = 0;
static int g_testsFailed = 0;

#define CHECK(expr)                                                              \
	do                                                                           \
	{                                                                            \
		if (!(expr))                                                             \
		{                                                                        \
			std::fprintf(stderr, "FAIL [%s:%d]: %s\n", __FILE__, __LINE__, #expr);\
			++g_testsFailed;                                                     \
			return false;                                                        \
		}                                                                        \
	} while (0)

#define RUN_TEST(fn)                                                             \
	do                                                                           \
	{                                                                            \
		if (fn())                                                                \
		{                                                                        \
			++g_testsPassed;                                                     \
			std::printf("PASS: %s\n", #fn);                                      \
		}                                                                        \
		else                                                                     \
		{                                                                        \
			std::printf("FAIL: %s\n", #fn);                                      \
		}                                                                        \
	} while (0)

// ----------------------------------------------------------------------
// Mock VFS (in-memory files mimicking TreeFile .tre entries)
// ----------------------------------------------------------------------

struct MockVfsFile
{
	std::vector<uint8_t> data;
	int64_t              pos;
	int                  openCount;
	int                  readCalls;
	int                  seekCalls;
	int                  closeCalls;
	bool                 failReads;
	bool                 returnZeroOnce;

	MockVfsFile()
		: pos(0)
		, openCount(0)
		, readCalls(0)
		, seekCalls(0)
		, closeCalls(0)
		, failReads(false)
		, returnZeroOnce(false)
	{
	}
};

struct MockVfs
{
	std::map<std::string, MockVfsFile> files;
	std::vector<std::string>           attemptedPaths;
	int                                totalOpens;
	int                                totalCloses;

	MockVfs() : totalOpens(0), totalCloses(0) {}

	void addFile(const std::string & path, const std::string & magicTag)
	{
		MockVfsFile f;
		f.data.assign(magicTag.begin(), magicTag.end());
		files[path] = f;
	}

	static void * openCb(void * userData, const char * vfsPath)
	{
		MockVfs * self = static_cast<MockVfs *>(userData);
		self->attemptedPaths.push_back(vfsPath);
		std::map<std::string, MockVfsFile>::iterator it = self->files.find(vfsPath);
		if (it == self->files.end())
			return 0;
		it->second.pos = 0;
		++it->second.openCount;
		++self->totalOpens;
		return &it->second;
	}

	static int readCb(void * handle, uint8_t * buf, int size)
	{
		MockVfsFile * f = static_cast<MockVfsFile *>(handle);
		++f->readCalls;
		if (f->failReads)
			return -1;
		if (f->returnZeroOnce)
		{
			f->returnZeroOnce = false;
			return 0;
		}
		if (f->pos < 0 || static_cast<size_t>(f->pos) >= f->data.size())
			return 0;
		const size_t avail = f->data.size() - static_cast<size_t>(f->pos);
		const size_t toRead = (static_cast<size_t>(size) < avail) ? static_cast<size_t>(size) : avail;
		if (toRead > 0)
			std::memcpy(buf, &f->data[static_cast<size_t>(f->pos)], toRead);
		f->pos += static_cast<int64_t>(toRead);
		return static_cast<int>(toRead);
	}

	static int64_t seekCb(void * handle, int64_t offset, int whence)
	{
		MockVfsFile * f = static_cast<MockVfsFile *>(handle);
		++f->seekCalls;
		const int64_t total = static_cast<int64_t>(f->data.size());
		if (whence == VVFS_AVSEEK_SIZE)
			return total;
		int64_t nextPos = f->pos;
		if (whence == VVFS_SEEK_SET)
			nextPos = offset;
		else if (whence == VVFS_SEEK_CUR)
			nextPos = f->pos + offset;
		else if (whence == VVFS_SEEK_END)
			nextPos = total + offset;
		else
			return -1;
		if (nextPos < 0 || nextPos > total)
			return -1;
		f->pos = nextPos;
		return f->pos;
	}

	static void closeCb(void * handle)
	{
		MockVfsFile * f = static_cast<MockVfsFile *>(handle);
		++f->closeCalls;
	}
};

// ----------------------------------------------------------------------
// Mock FFmpeg runtime & opaque structs
// ----------------------------------------------------------------------

static const int kMockMediaVideo = 0;
static const int kMockMediaAudio = 1;
static const int kMockPixFmtYuv  = 0;
static const int kMockPixFmtBgra = 28;
static const int kMockSampleS16  = 1;
static const int kMockEof        = -(static_cast<int>('E') | (static_cast<int>('O') << 8) | (static_cast<int>('F') << 16) | (static_cast<int>(' ') << 24));
static const int kMockEagain     = -11;
static const int64_t kMockNoPts  = static_cast<int64_t>(~static_cast<uint64_t>(0x7FFFFFFFFFFFFFFFULL));

struct MockPacketSpec
{
	int                  streamIndex;
	int64_t              pts;
	bool                 corruptVideo;
	uint8_t              videoMarkerB;
	uint8_t              videoMarkerG;
	uint8_t              videoMarkerR;
	std::vector<int16_t> audioSamples;

	MockPacketSpec()
		: streamIndex(0)
		, pts(0)
		, corruptVideo(false)
		, videoMarkerB(0)
		, videoMarkerG(0)
		, videoMarkerR(0)
	{
	}
};

struct MockFfmpegConfig
{
	int                         videoWidth;
	int                         videoHeight;
	int                         fpsNum;
	int                         fpsDen;
	int                         videoTbNum;
	int                         videoTbDen;
	bool                        hasAudio;
	int                         audioSampleRate;
	int                         audioChannels;
	int                         audioTbNum;
	int                         audioTbDen;
	double                      durationSec;
	bool                        forceNoVideoStream;
	std::vector<MockPacketSpec> packets;

	// Counters for assertions
	int seekCalls;
	int flushCalls;
	int openInputCalls;
	int bytesReadViaAvio;
	int64_t avioQueriedSize;
	int64_t lastSeekTargetTs;
	std::string lastUrl;
	std::string lastAvioHeader;

	MockFfmpegConfig()
		: videoWidth(4)
		, videoHeight(2)
		, fpsNum(30)
		, fpsDen(1)
		, videoTbNum(1)
		, videoTbDen(1000)
		, hasAudio(true)
		, audioSampleRate(48000)
		, audioChannels(2)
		, audioTbNum(1)
		, audioTbDen(48000)
		, durationSec(1.0)
		, forceNoVideoStream(false)
		, seekCalls(0)
		, flushCalls(0)
		, openInputCalls(0)
		, bytesReadViaAvio(0)
		, avioQueriedSize(-1)
		, lastSeekTargetTs(-1)
	{
	}
};

static MockFfmpegConfig * g_mockCfg = 0;

struct MockAVIOContext
{
	unsigned char *   buffer;
	int               bufferSize;
	void *            opaque;
	AvioReadPacketFn  readFn;
	AvioSeekFn        seekFn;
};

struct MockCodecParameters
{
	int codecId;
	int width;
	int height;
	int pixFmt;
	int sampleRate;
	int channels;
	int sampleFmt;
};

struct MockFormatContext
{
	MockAVIOContext *   pb;
	MockCodecParameters videoPar;
	MockCodecParameters audioPar;
	size_t              packetCursor;
};

struct MockCodec
{
	int codecId;
};

struct MockCodecContext
{
	int                  codecId;
	bool                 hasQueuedFrame;
	bool                 queuedCorrupt;
	int64_t              queuedPts;
	uint8_t              markerB;
	uint8_t              markerG;
	uint8_t              markerR;
	std::vector<int16_t> queuedAudio;
};

struct MockPacket
{
	int                  streamIndex;
	int64_t              pts;
	bool                 corruptVideo;
	uint8_t              markerB;
	uint8_t              markerG;
	uint8_t              markerR;
	std::vector<int16_t> audioSamples;
};

struct MockFrame
{
	int                  width;
	int                  height;
	int                  format;
	int64_t              pts;
	int                  nbSamples;
	int                  sampleRate;
	int                  channels;
	std::vector<uint8_t> data;
};

struct MockSwsContext
{
	int srcW;
	int srcH;
	int srcFmt;
	int dstW;
	int dstH;
	int dstFmt;
};

struct MockSwrContext
{
	int inRate;
	int inChannels;
	int inFmt;
	int outRate;
	int outChannels;
	int outFmt;
};

static MockCodec g_mockVideoCodec = { 100 };
static MockCodec g_mockAudioCodec = { 200 };

static void * mockAvMalloc(size_t sz) { return std::malloc(sz); }
static void   mockAvFree(void * p)    { std::free(p); }

static AVFrame * mockFrameAlloc()
{
	return reinterpret_cast<AVFrame *>(new MockFrame());
}

static void mockFrameFree(AVFrame ** f)
{
	if (f && *f)
	{
		delete reinterpret_cast<MockFrame *>(*f);
		*f = 0;
	}
}

static void mockFrameUnref(AVFrame * f)
{
	if (f)
	{
		MockFrame * mf = reinterpret_cast<MockFrame *>(f);
		mf->data.clear();
		mf->width     = 0;
		mf->height    = 0;
		mf->nbSamples = 0;
	}
}

static AVIOContext * mockAvioAlloc(
	unsigned char * buf,
	int bufSize,
	int,
	void * opaque,
	AvioReadPacketFn readFn,
	AvioWritePacketFn,
	AvioSeekFn seekFn)
{
	MockAVIOContext * ctx = new MockAVIOContext();
	ctx->buffer     = buf;
	ctx->bufferSize = bufSize;
	ctx->opaque     = opaque;
	ctx->readFn     = readFn;
	ctx->seekFn     = seekFn;
	return reinterpret_cast<AVIOContext *>(ctx);
}

static void mockAvioFree(AVIOContext ** s)
{
	if (s && *s)
	{
		MockAVIOContext * ctx = reinterpret_cast<MockAVIOContext *>(*s);
		std::free(ctx->buffer);
		delete ctx;
		*s = 0;
	}
}

static AVFormatContext * mockFmtAlloc()
{
	MockFormatContext * ctx = new MockFormatContext();
	ctx->pb           = 0;
	ctx->packetCursor = 0;
	return reinterpret_cast<AVFormatContext *>(ctx);
}

static void mockFmtFree(AVFormatContext * s)
{
	delete reinterpret_cast<MockFormatContext *>(s);
}

static void mockBindFormatIo(AVFormatContext * fmt, AVIOContext * pb)
{
	reinterpret_cast<MockFormatContext *>(fmt)->pb = reinterpret_cast<MockAVIOContext *>(pb);
}

static void mockUnbindFormatIo(AVFormatContext * fmt)
{
	reinterpret_cast<MockFormatContext *>(fmt)->pb = 0;
}

static int mockOpenInput(AVFormatContext ** ps, const char * url, const void *, AVDictionary **)
{
	if (!ps || !*ps || !g_mockCfg)
		return -1;
	MockFormatContext * fmt = reinterpret_cast<MockFormatContext *>(*ps);
	++g_mockCfg->openInputCalls;
	g_mockCfg->lastUrl = url ? url : "";
	g_mockCfg->lastAvioHeader.clear();

	if (fmt->pb && fmt->pb->readFn)
	{
		if (fmt->pb->seekFn)
		{
			g_mockCfg->avioQueriedSize = fmt->pb->seekFn(fmt->pb->opaque, 0, VVFS_AVSEEK_SIZE);
		}
		uint8_t header[64];
		const int n = fmt->pb->readFn(fmt->pb->opaque, header, static_cast<int>(sizeof(header)));
		if (n > 0)
		{
			g_mockCfg->bytesReadViaAvio += n;
			g_mockCfg->lastAvioHeader.assign(reinterpret_cast<const char *>(header), static_cast<size_t>(n));
		}
		else
		{
			mockFmtFree(*ps);
			*ps = 0;
			return -1;
		}
	}

	fmt->videoPar.codecId    = 100;
	fmt->videoPar.width      = g_mockCfg->videoWidth;
	fmt->videoPar.height     = g_mockCfg->videoHeight;
	fmt->videoPar.pixFmt     = kMockPixFmtYuv;
	fmt->audioPar.codecId    = 200;
	fmt->audioPar.sampleRate = g_mockCfg->audioSampleRate;
	fmt->audioPar.channels   = g_mockCfg->audioChannels;
	fmt->audioPar.sampleFmt  = kMockSampleS16;
	fmt->packetCursor        = 0;
	return 0;
}

static void mockCloseInput(AVFormatContext ** s)
{
	if (s && *s)
	{
		mockFmtFree(*s);
		*s = 0;
	}
}

static int mockFindStreamInfo(AVFormatContext *, AVDictionary **)
{
	return 0;
}

static int mockFindBestStream(AVFormatContext *, int type, int, int, const AVCodec **, int)
{
	if (!g_mockCfg)
		return -1;
	if (type == kMockMediaVideo)
		return g_mockCfg->forceNoVideoStream ? -1 : 0;
	if (type == kMockMediaAudio)
		return g_mockCfg->hasAudio ? 1 : -1;
	return -1;
}

static int mockReadFrame(AVFormatContext * s, AVPacket * pkt)
{
	if (!s || !pkt || !g_mockCfg)
		return kMockEof;
	MockFormatContext * fmt = reinterpret_cast<MockFormatContext *>(s);
	if (fmt->packetCursor >= g_mockCfg->packets.size())
		return kMockEof;

	const MockPacketSpec & spec = g_mockCfg->packets[fmt->packetCursor++];
	MockPacket * mp = reinterpret_cast<MockPacket *>(pkt);
	mp->streamIndex  = spec.streamIndex;
	mp->pts          = spec.pts;
	mp->corruptVideo = spec.corruptVideo;
	mp->markerB      = spec.videoMarkerB;
	mp->markerG      = spec.videoMarkerG;
	mp->markerR      = spec.videoMarkerR;
	mp->audioSamples = spec.audioSamples;
	return 0;
}

static int mockSeekFrame(AVFormatContext * s, int, int64_t timestamp, int)
{
	if (!s || !g_mockCfg)
		return -1;
	MockFormatContext * fmt = reinterpret_cast<MockFormatContext *>(s);
	++g_mockCfg->seekCalls;
	g_mockCfg->lastSeekTargetTs = timestamp;
	if (timestamp <= 0)
	{
		fmt->packetCursor = 0;
		return 0;
	}
	// Jump to first packet at or after requested timestamp (or end).
	size_t idx = g_mockCfg->packets.size();
	for (size_t i = 0; i < g_mockCfg->packets.size(); ++i)
	{
		if (g_mockCfg->packets[i].streamIndex == 0 && g_mockCfg->packets[i].pts >= timestamp)
		{
			idx = i;
			break;
		}
	}
	fmt->packetCursor = idx;
	return 0;
}

static const AVCodec * mockFindDecoder(int id)
{
	if (id == 100)
		return reinterpret_cast<const AVCodec *>(&g_mockVideoCodec);
	if (id == 200)
		return reinterpret_cast<const AVCodec *>(&g_mockAudioCodec);
	return 0;
}

static AVCodecContext * mockCodecAlloc(const AVCodec * c)
{
	MockCodecContext * ctx = new MockCodecContext();
	ctx->codecId        = c ? reinterpret_cast<const MockCodec *>(c)->codecId : 0;
	ctx->hasQueuedFrame = false;
	ctx->queuedCorrupt  = false;
	ctx->queuedPts      = 0;
	ctx->markerB        = 0;
	ctx->markerG        = 0;
	ctx->markerR        = 0;
	return reinterpret_cast<AVCodecContext *>(ctx);
}

static void mockCodecFree(AVCodecContext ** ctx)
{
	if (ctx && *ctx)
	{
		delete reinterpret_cast<MockCodecContext *>(*ctx);
		*ctx = 0;
	}
}

static int mockParamsToCtx(AVCodecContext *, const AVCodecParameters *) { return 0; }
static int mockCodecOpen2(AVCodecContext *, const AVCodec *, AVDictionary **) { return 0; }

static int mockSendPacket(AVCodecContext * avctx, const AVPacket * avpkt)
{
	if (!avctx)
		return -1;
	MockCodecContext * ctx = reinterpret_cast<MockCodecContext *>(avctx);
	if (!avpkt)
		return 0; // Flush packet
	const MockPacket * mp = reinterpret_cast<const MockPacket *>(avpkt);
	if (mp->corruptVideo)
		return -22; // AVERROR(EINVAL) style error
	ctx->hasQueuedFrame = true;
	ctx->queuedCorrupt  = false;
	ctx->queuedPts      = mp->pts;
	ctx->markerB        = mp->markerB;
	ctx->markerG        = mp->markerG;
	ctx->markerR        = mp->markerR;
	ctx->queuedAudio    = mp->audioSamples;
	return 0;
}

static int mockReceiveFrame(AVCodecContext * avctx, AVFrame * frame)
{
	if (!avctx || !frame || !g_mockCfg)
		return kMockEagain;
	MockCodecContext * ctx = reinterpret_cast<MockCodecContext *>(avctx);
	if (!ctx->hasQueuedFrame)
		return kMockEagain;

	MockFrame * mf = reinterpret_cast<MockFrame *>(frame);
	ctx->hasQueuedFrame = false;
	mf->pts = ctx->queuedPts;

	if (ctx->codecId == 100)
	{
		mf->width     = g_mockCfg->videoWidth;
		mf->height    = g_mockCfg->videoHeight;
		mf->format    = kMockPixFmtYuv;
		mf->nbSamples = 0;
		const size_t pxCount = static_cast<size_t>(mf->width) * static_cast<size_t>(mf->height);
		mf->data.resize(pxCount * 4u);
		for (size_t i = 0; i < pxCount; ++i)
		{
			mf->data[i * 4u + 0u] = ctx->markerB;
			mf->data[i * 4u + 1u] = ctx->markerG;
			mf->data[i * 4u + 2u] = ctx->markerR;
			mf->data[i * 4u + 3u] = 255u;
		}
	}
	else
	{
		mf->width      = 0;
		mf->height     = 0;
		mf->format     = kMockSampleS16;
		mf->sampleRate = g_mockCfg->audioSampleRate;
		mf->channels   = g_mockCfg->audioChannels;
		mf->nbSamples  = (mf->channels > 0)
			? static_cast<int>(ctx->queuedAudio.size() / static_cast<size_t>(mf->channels))
			: 0;
		const size_t byteSize = ctx->queuedAudio.size() * sizeof(int16_t);
		mf->data.resize(byteSize);
		if (byteSize > 0)
			std::memcpy(&mf->data[0], &ctx->queuedAudio[0], byteSize);
	}
	return 0;
}

static void mockFlushBuffers(AVCodecContext * avctx)
{
	if (!avctx || !g_mockCfg)
		return;
	MockCodecContext * ctx = reinterpret_cast<MockCodecContext *>(avctx);
	ctx->hasQueuedFrame = false;
	ctx->queuedAudio.clear();
	++g_mockCfg->flushCalls;
}

static AVPacket * mockPacketAlloc()
{
	return reinterpret_cast<AVPacket *>(new MockPacket());
}

static void mockPacketFree(AVPacket ** pkt)
{
	if (pkt && *pkt)
	{
		delete reinterpret_cast<MockPacket *>(*pkt);
		*pkt = 0;
	}
}

static void mockPacketUnref(AVPacket * pkt)
{
	if (pkt)
	{
		MockPacket * mp = reinterpret_cast<MockPacket *>(pkt);
		mp->audioSamples.clear();
		mp->corruptVideo = false;
	}
}

static SwsContext * mockSwsGetContext(int sw, int sh, int sf, int dw, int dh, int df, int, void *, void *, const double *)
{
	MockSwsContext * ctx = new MockSwsContext();
	ctx->srcW   = sw;
	ctx->srcH   = sh;
	ctx->srcFmt = sf;
	ctx->dstW   = dw;
	ctx->dstH   = dh;
	ctx->dstFmt = df;
	return reinterpret_cast<SwsContext *>(ctx);
}

static void mockSwsFreeContext(SwsContext * ctx)
{
	delete reinterpret_cast<MockSwsContext *>(ctx);
}

static int mockSwsScale(
	SwsContext * ctx,
	const uint8_t * const srcSlice[],
	const int srcStride[],
	int srcSliceY,
	int srcSliceH,
	uint8_t * const dst[],
	const int dstStride[])
{
	if (!ctx || !srcSlice || !srcSlice[0] || !dst || !dst[0])
		return -1;
	const MockSwsContext * sc = reinterpret_cast<const MockSwsContext *>(ctx);
	const int rowBytes = sc->dstW * 4;
	const uint8_t * s = srcSlice[0] + static_cast<size_t>(srcSliceY) * static_cast<size_t>(srcStride[0]);
	uint8_t * d = dst[0];
	for (int y = 0; y < srcSliceH; ++y)
	{
		std::memcpy(d, s, static_cast<size_t>(rowBytes));
		s += srcStride[0];
		d += dstStride[0];
	}
	return srcSliceH;
}

static SwrContext * mockSwrAlloc()
{
	return reinterpret_cast<SwrContext *>(new MockSwrContext());
}

static void mockSwrFree(SwrContext ** s)
{
	if (s && *s)
	{
		delete reinterpret_cast<MockSwrContext *>(*s);
		*s = 0;
	}
}

static int mockSwrInit(SwrContext *) { return 0; }

static int mockSwrGetOutSamples(SwrContext *, int inSamples) { return inSamples; }

static int mockSwrConvert(SwrContext * s, uint8_t ** out, int outCount, const uint8_t ** in, int inCount)
{
	if (!s || !out || !out[0] || !in || !in[0])
		return -1;
	MockSwrContext * sc = reinterpret_cast<MockSwrContext *>(s);
	const int frames = (inCount < outCount) ? inCount : outCount;
	const size_t bytes = static_cast<size_t>(frames) * static_cast<size_t>(sc->outChannels) * sizeof(int16_t);
	std::memcpy(out[0], in[0], bytes);
	return frames;
}

static const AVCodecParameters * mockGetStreamCodecPar(const AVFormatContext * fmt, int streamIndex)
{
	const MockFormatContext * mf = reinterpret_cast<const MockFormatContext *>(fmt);
	if (streamIndex == 0)
		return reinterpret_cast<const AVCodecParameters *>(&mf->videoPar);
	if (streamIndex == 1)
		return reinterpret_cast<const AVCodecParameters *>(&mf->audioPar);
	return 0;
}

static int mockGetStreamTimeBase(const AVFormatContext *, int streamIndex, int * outNum, int * outDen)
{
	if (!g_mockCfg)
		return -1;
	if (streamIndex == 0)
	{
		*outNum = g_mockCfg->videoTbNum;
		*outDen = g_mockCfg->videoTbDen;
		return 0;
	}
	if (streamIndex == 1)
	{
		*outNum = g_mockCfg->audioTbNum;
		*outDen = g_mockCfg->audioTbDen;
		return 0;
	}
	return -1;
}

static int mockGetStreamFrameRate(const AVFormatContext *, int streamIndex, int * outNum, int * outDen)
{
	if (!g_mockCfg || streamIndex != 0)
		return -1;
	*outNum = g_mockCfg->fpsNum;
	*outDen = g_mockCfg->fpsDen;
	return 0;
}

static double mockGetStreamDurationSec(const AVFormatContext *, int)
{
	return g_mockCfg ? g_mockCfg->durationSec : 0.0;
}

static int mockGetCodecId(const AVCodecParameters * par)
{
	return reinterpret_cast<const MockCodecParameters *>(par)->codecId;
}

static int mockGetVideoParams(const AVCodecParameters * par, int * outW, int * outH, int * outFmt)
{
	const MockCodecParameters * mp = reinterpret_cast<const MockCodecParameters *>(par);
	*outW   = mp->width;
	*outH   = mp->height;
	*outFmt = mp->pixFmt;
	return 0;
}

static int mockGetAudioParams(const AVCodecParameters * par, int * outRate, int * outCh, int * outFmt)
{
	const MockCodecParameters * mp = reinterpret_cast<const MockCodecParameters *>(par);
	*outRate = mp->sampleRate;
	*outCh   = mp->channels;
	*outFmt  = mp->sampleFmt;
	return 0;
}

static int mockGetPacketStreamIndex(const AVPacket * pkt)
{
	return reinterpret_cast<const MockPacket *>(pkt)->streamIndex;
}

static int64_t mockGetPacketPts(const AVPacket * pkt)
{
	return reinterpret_cast<const MockPacket *>(pkt)->pts;
}

static int64_t mockGetFramePts(const AVFrame * frame)
{
	return reinterpret_cast<const MockFrame *>(frame)->pts;
}

static int mockGetFrameVideoInfo(
	const AVFrame * frame,
	int * outW,
	int * outH,
	int * outFmt,
	const uint8_t * outData[4],
	int outLinesize[4])
{
	const MockFrame * mf = reinterpret_cast<const MockFrame *>(frame);
	*outW   = mf->width;
	*outH   = mf->height;
	*outFmt = mf->format;
	outData[0]     = mf->data.empty() ? 0 : &mf->data[0];
	outLinesize[0] = mf->width * 4;
	return 0;
}

static int mockGetFrameAudioInfo(
	const AVFrame * frame,
	int * outNbSamples,
	int * outSampleRate,
	int * outChannels,
	const uint8_t * outData[8])
{
	const MockFrame * mf = reinterpret_cast<const MockFrame *>(frame);
	*outNbSamples  = mf->nbSamples;
	*outSampleRate = mf->sampleRate;
	*outChannels   = mf->channels;
	outData[0]     = mf->data.empty() ? 0 : &mf->data[0];
	return 0;
}

static int mockConfigureSwrS16(SwrContext * s, int ir, int ic, int ifmt, int orate, int oc, int ofmt)
{
	MockSwrContext * sc = reinterpret_cast<MockSwrContext *>(s);
	sc->inRate      = ir;
	sc->inChannels  = ic;
	sc->inFmt       = ifmt;
	sc->outRate     = orate;
	sc->outChannels = oc;
	sc->outFmt      = ofmt;
	return 0;
}

static void buildMockFfmpeg(FfmpegApiTable & api, FfmpegAbiBridge & bridge)
{
	api = FfmpegApiTable();
	api.av_malloc                     = &mockAvMalloc;
	api.av_free                       = &mockAvFree;
	api.av_frame_alloc                = &mockFrameAlloc;
	api.av_frame_free                 = &mockFrameFree;
	api.av_frame_unref                = &mockFrameUnref;
	api.avio_alloc_context            = &mockAvioAlloc;
	api.avio_context_free             = &mockAvioFree;
	api.avformat_alloc_context        = &mockFmtAlloc;
	api.avformat_free_context         = &mockFmtFree;
	api.avformat_open_input           = &mockOpenInput;
	api.avformat_close_input          = &mockCloseInput;
	api.avformat_find_stream_info     = &mockFindStreamInfo;
	api.av_read_frame                 = &mockReadFrame;
	api.av_seek_frame                 = &mockSeekFrame;
	api.av_find_best_stream           = &mockFindBestStream;
	api.avcodec_find_decoder          = &mockFindDecoder;
	api.avcodec_alloc_context3        = &mockCodecAlloc;
	api.avcodec_free_context          = &mockCodecFree;
	api.avcodec_parameters_to_context = &mockParamsToCtx;
	api.avcodec_open2                 = &mockCodecOpen2;
	api.avcodec_send_packet           = &mockSendPacket;
	api.avcodec_receive_frame         = &mockReceiveFrame;
	api.avcodec_flush_buffers         = &mockFlushBuffers;
	api.av_packet_alloc               = &mockPacketAlloc;
	api.av_packet_free                = &mockPacketFree;
	api.av_packet_unref               = &mockPacketUnref;
	api.sws_getContext                = &mockSwsGetContext;
	api.sws_freeContext               = &mockSwsFreeContext;
	api.sws_scale                     = &mockSwsScale;
	api.swr_alloc                     = &mockSwrAlloc;
	api.swr_free                      = &mockSwrFree;
	api.swr_init                      = &mockSwrInit;
	api.swr_convert                   = &mockSwrConvert;
	api.swr_get_out_samples           = &mockSwrGetOutSamples;

	bridge = FfmpegAbiBridge();
	bridge.mediaTypeVideo          = kMockMediaVideo;
	bridge.mediaTypeAudio          = kMockMediaAudio;
	bridge.targetBgraPixFmt        = kMockPixFmtBgra;
	bridge.targetS16SampleFmt      = kMockSampleS16;
	bridge.avErrorEof              = kMockEof;
	bridge.avErrorEagain           = kMockEagain;
	bridge.avNoPtsValue            = kMockNoPts;
	bridge.bind_format_io          = &mockBindFormatIo;
	bridge.unbind_format_io        = &mockUnbindFormatIo;
	bridge.get_stream_codecpar     = &mockGetStreamCodecPar;
	bridge.get_stream_time_base    = &mockGetStreamTimeBase;
	bridge.get_stream_frame_rate   = &mockGetStreamFrameRate;
	bridge.get_stream_duration_sec = &mockGetStreamDurationSec;
	bridge.get_codec_id            = &mockGetCodecId;
	bridge.get_video_params        = &mockGetVideoParams;
	bridge.get_audio_params        = &mockGetAudioParams;
	bridge.get_packet_stream_index = &mockGetPacketStreamIndex;
	bridge.get_packet_pts          = &mockGetPacketPts;
	bridge.get_frame_pts           = &mockGetFramePts;
	bridge.get_frame_video_info    = &mockGetFrameVideoInfo;
	bridge.get_frame_audio_info    = &mockGetFrameAudioInfo;
	bridge.configure_swr_s16       = &mockConfigureSwrS16;
}

static MockPacketSpec makeVideoPacket(int64_t ptsMs, uint8_t b, uint8_t g, uint8_t r)
{
	MockPacketSpec p;
	p.streamIndex  = 0;
	p.pts          = ptsMs;
	p.videoMarkerB = b;
	p.videoMarkerG = g;
	p.videoMarkerR = r;
	return p;
}

static MockPacketSpec makeAudioPacket(int64_t ptsTicks, int16_t left, int16_t right, int frames)
{
	MockPacketSpec p;
	p.streamIndex = 1;
	p.pts         = ptsTicks;
	p.audioSamples.reserve(static_cast<size_t>(frames) * 2u);
	for (int i = 0; i < frames; ++i)
	{
		p.audioSamples.push_back(left);
		p.audioSamples.push_back(right);
	}
	return p;
}

struct CapturedCallbacks
{
	struct VideoHit
	{
		int      width;
		int      height;
		int      stride;
		double   pts;
		uint64_t frameIndex;
		uint8_t  firstB;
		uint8_t  firstG;
		uint8_t  firstR;
		uint8_t  firstA;
	};

	struct AudioHit
	{
		int                  frameCount;
		int                  channels;
		int                  sampleRate;
		double               pts;
		std::vector<int16_t> samples;
	};

	std::vector<VideoHit> videoHits;
	std::vector<AudioHit> audioHits;

	static void onVideo(void * ud, const VideoFrameBgraDesc & f)
	{
		CapturedCallbacks * self = static_cast<CapturedCallbacks *>(ud);
		VideoHit hit;
		hit.width      = f.width;
		hit.height     = f.height;
		hit.stride     = f.strideBytes;
		hit.pts        = f.ptsSeconds;
		hit.frameIndex = f.frameIndex;
		hit.firstB     = f.pixels[0];
		hit.firstG     = f.pixels[1];
		hit.firstR     = f.pixels[2];
		hit.firstA     = f.pixels[3];
		self->videoHits.push_back(hit);
	}

	static void onAudio(void * ud, const VideoAudioPcm16Desc & a)
	{
		CapturedCallbacks * self = static_cast<CapturedCallbacks *>(ud);
		AudioHit hit;
		hit.frameCount = a.frameCount;
		hit.channels   = a.channels;
		hit.sampleRate = a.sampleRateHz;
		hit.pts        = a.ptsSeconds;
		const size_t n = static_cast<size_t>(a.frameCount) * static_cast<size_t>(a.channels);
		hit.samples.assign(a.samples, a.samples + n);
		self->audioHits.push_back(hit);
	}
};

// ----------------------------------------------------------------------
// Tests
// ----------------------------------------------------------------------

static bool testMissingDllsGracefulFallback()
{
	VideoNextGenDecoder dec;
	CHECK(!dec.isAvailable());
	CHECK(!dec.areDllsLoaded());
	CHECK(!dec.isAudioResamplerAvailable());
	CHECK(dec.getLastStatus() == VDS_notAvailable);

	CHECK(!dec.loadLibraries("/definitely/does/not/exist/ffmpeg_dir"));
	CHECK(!dec.isAvailable());
	CHECK(!dec.areDllsLoaded());
	CHECK(dec.getLastStatus() == VDS_dllLoadFailed);

	MockVfs vfs;
	vfs.addFile("video/intro.bik", "BIKi");
	VideoVfsStreamCallbacks cb;
	cb.userData = &vfs;
	cb.open     = &MockVfs::openCb;
	cb.read     = &MockVfs::readCb;
	cb.seek     = &MockVfs::seekCb;
	cb.close    = &MockVfs::closeCb;

	CHECK(!dec.openFromVfs("video/intro.bik", cb));
	CHECK(dec.getLastStatus() == VDS_notAvailable);
	CHECK(!dec.isOpen());
	CHECK(dec.update(0.016) == 0);
	CHECK(!dec.decodeAndPresentNextFrame());
	CHECK(!dec.seekToSeconds(0.5));
	CHECK(dec.getLastBgraPixels() == 0);
	uint8_t dummy[16];
	CHECK(!dec.copyLastBgraTo(dummy, 16, 1));
	dec.close();
	dec.unloadLibraries();

	// Reject incomplete API table & incomplete ABI bridge
	FfmpegApiTable api;
	FfmpegAbiBridge bridge;
	buildMockFfmpeg(api, bridge);
	api.sws_scale = 0;
	CHECK(!dec.setFunctionTable(api, bridge));
	CHECK(!dec.isAvailable());
	CHECK(dec.getLastStatus() == VDS_invalidArgument);

	buildMockFfmpeg(api, bridge);
	bridge.get_frame_video_info = 0;
	CHECK(!dec.setFunctionTable(api, bridge));
	CHECK(!dec.isAvailable());
	CHECK(dec.getLastStatus() == VDS_abiBridgeMissing);

	return true;
}

static bool testVideoVfsPaths()
{
	CHECK(normalizeVideoVfsPath("video/intro.bik") == "video/intro.bik");
	CHECK(normalizeVideoVfsPath("video\\INTRO.BIK") == "video/INTRO.BIK");
	CHECK(normalizeVideoVfsPath("video/dir.v1/intro") == "video/dir.v1/intro");
	CHECK(normalizeVideoVfsPath("video/a..b.bik") == "video/a..b.bik");
	CHECK(normalizeVideoVfsPath("video/.bik") == "video/.bik");

	// Reject invalid / traversal paths
	CHECK(normalizeVideoVfsPath(0).empty());
	CHECK(normalizeVideoVfsPath("").empty());
	CHECK(normalizeVideoVfsPath("   ").empty());
	CHECK(normalizeVideoVfsPath("video/../secret.bik").empty());
	CHECK(normalizeVideoVfsPath("../intro.bik").empty());
	CHECK(normalizeVideoVfsPath("video/..").empty());
	CHECK(normalizeVideoVfsPath("video/bad\nname.bik").empty());
	CHECK(normalizeVideoVfsPath("video/").empty());
	std::string overlong(1025u, 'a');
	CHECK(normalizeVideoVfsPath(overlong.c_str()).empty());

	return true;
}

static bool testVfsRequestedFileAndCallbacks()
{
	MockFfmpegConfig cfg;
	g_mockCfg = &cfg;
	FfmpegApiTable api;
	FfmpegAbiBridge bridge;
	buildMockFfmpeg(api, bridge);

	VideoNextGenDecoder dec;
	CHECK(dec.setFunctionTable(api, bridge));
	CHECK(dec.isAvailable());
	CHECK(dec.isAudioResamplerAvailable());

	// 1. The VFS receives exactly one request for the named movie.
	{
		MockVfs vfs;
		vfs.addFile("video/cut.bik", "BIK_HEADER");
		VideoVfsStreamCallbacks cb;
		cb.userData = &vfs;
		cb.open     = &MockVfs::openCb;
		cb.read     = &MockVfs::readCb;
		cb.seek     = &MockVfs::seekCb;
		cb.close    = &MockVfs::closeCb;

		CHECK(dec.openFromVfs("video\\cut.bik", cb));
		CHECK(dec.getInfo().resolvedPath == "video/cut.bik");
		CHECK(vfs.attemptedPaths.size() == 1);
		CHECK(vfs.attemptedPaths[0] == "video/cut.bik");
		CHECK(cfg.lastAvioHeader == "BIK_HEADER");
		CHECK(cfg.avioQueriedSize == static_cast<int64_t>(std::strlen("BIK_HEADER")));
		dec.close();
		CHECK(vfs.files["video/cut.bik"].closeCalls == 1);
	}

	// 2. A missing movie fails without probing other file names.
	{
		MockVfs vfs;
		VideoVfsStreamCallbacks cb;
		cb.userData = &vfs;
		cb.open     = &MockVfs::openCb;
		cb.read     = &MockVfs::readCb;
		cb.seek     = &MockVfs::seekCb;
		cb.close    = &MockVfs::closeCb;

		CHECK(!dec.openFromVfs("video/missing.bik", cb));
		CHECK(!dec.isOpen());
		CHECK(dec.getLastStatus() == VDS_openFailed);
		CHECK(vfs.attemptedPaths.size() == 1);
		CHECK(vfs.attemptedPaths[0] == "video/missing.bik");
	}

	// 3. Pre-opened caller-owned VFS handle (open == NULL, close must NOT be called)
	{
		MockVfsFile preopened;
		const std::string tag = "PREOPENED_BIK";
		preopened.data.assign(tag.begin(), tag.end());
		VideoVfsStreamCallbacks cb;
		cb.userData = &preopened;
		cb.open     = 0;
		cb.read     = &MockVfs::readCb;
		cb.seek     = 0; // unseekable
		cb.close    = &MockVfs::closeCb;

		CHECK(dec.openFromVfs("video/raw.bik", cb));
		CHECK(dec.getInfo().resolvedPath == "video/raw.bik");
		CHECK(cfg.lastAvioHeader == "PREOPENED_BIK");
		CHECK(!dec.seekToSeconds(0.0)); // unseekable stream returns false safely
		dec.close();
		CHECK(preopened.closeCalls == 0);
	}

	// 4. VFS read failure during open -> clean failure, handle closed
	{
		MockVfs vfs;
		vfs.addFile("video/bad.bik", "BAD");
		vfs.files["video/bad.bik"].failReads = true;
		VideoVfsStreamCallbacks cb;
		cb.userData = &vfs;
		cb.open     = &MockVfs::openCb;
		cb.read     = &MockVfs::readCb;
		cb.seek     = &MockVfs::seekCb;
		cb.close    = &MockVfs::closeCb;

		CHECK(!dec.openFromVfs("video/bad.bik", cb));
		CHECK(!dec.isOpen());
		CHECK(vfs.files["video/bad.bik"].closeCalls == 1);
	}

	return true;
}

static bool testBgraBlitAndPcmCallbacks()
{
	MockFfmpegConfig cfg;
	cfg.packets.push_back(makeVideoPacket(0, 10, 20, 30));
	cfg.packets.push_back(makeAudioPacket(0, 1000, -2000, 4));
	cfg.packets.push_back(makeVideoPacket(33, 40, 50, 60));
	g_mockCfg = &cfg;

	FfmpegApiTable api;
	FfmpegAbiBridge bridge;
	buildMockFfmpeg(api, bridge);

	MockVfs vfs;
	vfs.addFile("video/test.bik", "BIK!");
	VideoVfsStreamCallbacks cb;
	cb.userData = &vfs;
	cb.open     = &MockVfs::openCb;
	cb.read     = &MockVfs::readCb;
	cb.seek     = &MockVfs::seekCb;
	cb.close    = &MockVfs::closeCb;

	VideoNextGenDecoder dec;
	CHECK(dec.setFunctionTable(api, bridge));

	CapturedCallbacks cap;
	dec.setVideoFrameCallback(&CapturedCallbacks::onVideo, &cap);
	dec.setAudioPcmCallback(&CapturedCallbacks::onAudio, &cap);

	CHECK(dec.openFromVfs("video/test.bik", cb));

	// First tick at t=0.016 must present frame 0 (NOT frame 1 prematurely!)
	CHECK(dec.update(0.016) == 1);
	CHECK(cap.videoHits.size() == 1);
	CHECK(cap.videoHits[0].width == 4);
	CHECK(cap.videoHits[0].height == 2);
	CHECK(cap.videoHits[0].stride == 16);
	CHECK(cap.videoHits[0].firstB == 10);
	CHECK(cap.videoHits[0].firstG == 20);
	CHECK(cap.videoHits[0].firstR == 30);
	CHECK(cap.videoHits[0].firstA == 255);
	CHECK(cap.videoHits[0].frameIndex == 0);

	// Verify pull-based copyLastBgraTo() with wider stride
	std::vector<uint8_t> surface(32u * 2u, 0xAA);
	CHECK(dec.copyLastBgraTo(&surface[0], 32, 2));
	CHECK(surface[0] == 10 && surface[1] == 20 && surface[2] == 30 && surface[3] == 255);
	CHECK(surface[16] == 0xAA); // padding untouched
	CHECK(surface[32] == 10 && surface[33] == 20 && surface[34] == 30 && surface[35] == 255);
	// Invalid copyLastBgraTo guards
	CHECK(!dec.copyLastBgraTo(0, 32, 2));
	CHECK(!dec.copyLastBgraTo(&surface[0], 0, 2));
	CHECK(!dec.copyLastBgraTo(&surface[0], -16, 2));
	CHECK(!dec.copyLastBgraTo(&surface[0], 32, 0));

	// Audio packet should have been decoded & delivered while checking ahead
	CHECK(cap.audioHits.size() == 1);
	CHECK(cap.audioHits[0].frameCount == 4);
	CHECK(cap.audioHits[0].channels == 2);
	CHECK(cap.audioHits[0].sampleRate == 48000);
	CHECK(cap.audioHits[0].samples[0] == 1000);
	CHECK(cap.audioHits[0].samples[1] == -2000);

	// t=0.026 still before frame 1 (33ms)
	CHECK(dec.update(0.010) == 0);
	CHECK(cap.videoHits.size() == 1);

	// t=0.036 reaches frame 1 (33ms)
	CHECK(dec.update(0.010) == 1);
	CHECK(cap.videoHits.size() == 2);
	CHECK(cap.videoHits[1].firstB == 40);
	CHECK(cap.videoHits[1].firstG == 50);
	CHECK(cap.videoHits[1].firstR == 60);
	CHECK(cap.videoHits[1].frameIndex == 1);

	dec.close();
	return true;
}

static bool testPauseLoopCatchUpVolumeAndToggles()
{
	MockFfmpegConfig cfg;
	cfg.packets.push_back(makeVideoPacket(0, 1, 2, 3));
	cfg.packets.push_back(makeVideoPacket(33, 4, 5, 6));
	cfg.packets.push_back(makeVideoPacket(66, 7, 8, 9));
	cfg.packets.push_back(makeAudioPacket(0, 20000, -20000, 2));
	g_mockCfg = &cfg;

	FfmpegApiTable api;
	FfmpegAbiBridge bridge;
	buildMockFfmpeg(api, bridge);

	MockVfs vfs;
	vfs.addFile("video/loop.bik", "BIK!");
	VideoVfsStreamCallbacks cb;
	cb.userData = &vfs;
	cb.open     = &MockVfs::openCb;
	cb.read     = &MockVfs::readCb;
	cb.seek     = &MockVfs::seekCb;
	cb.close    = &MockVfs::closeCb;

	VideoNextGenDecoder dec;
	CHECK(dec.setFunctionTable(api, bridge));

	CapturedCallbacks cap;
	dec.setVideoFrameCallback(&CapturedCallbacks::onVideo, &cap);
	dec.setAudioPcmCallback(&CapturedCallbacks::onAudio, &cap);

	CHECK(dec.openFromVfs("video/loop.bik", cb));

	// Pause stops advancement
	dec.setPaused(true);
	CHECK(dec.isPaused());
	CHECK(dec.update(0.050) == 0);
	CHECK(dec.getPlaybackTimeSeconds() == 0.0);
	CHECK(!dec.decodeAndPresentNextFrame());
	dec.setPaused(false);

	// Volume: Bink scale + saturation clamping + NaN/Inf ignored
	dec.setBinkVolume(65536); // 2.0x -> 20000*2 saturates to 32767, -20000*2 to -32768
	CHECK(std::fabs(dec.getVolume() - 2.0f) < 1e-5f);
	dec.setVolume(std::numeric_limits<float>::quiet_NaN());
	CHECK(std::fabs(dec.getVolume() - 2.0f) < 1e-5f);
	dec.setVolume(std::numeric_limits<float>::infinity());
	CHECK(std::fabs(dec.getVolume() - 2.0f) < 1e-5f);
	dec.setBinkVolume(-500);
	CHECK(dec.getVolume() == 0.0f);
	dec.setBinkVolume(65536);

	// Catch-up tick with looping enabled: covers all 3 video frames + audio + rewind
	dec.setLooping(true);
	CHECK(dec.isLooping());
	CHECK(dec.update(0.100) == 1);
	CHECK(cap.videoHits.size() == 1);
	CHECK(dec.getStats().videoFramesDropped >= 2);
	CHECK(dec.getStats().loopRewinds == 1);
	CHECK(dec.getLoopCount() == 1);
	CHECK(!dec.isFinished());
	CHECK(cap.audioHits.size() == 1);
	CHECK(cap.audioHits[0].samples[0] == 32767);
	CHECK(cap.audioHits[0].samples[1] == -32768);

	// Volume 0.0 mutes PCM buffer cleanly
	dec.setVolume(0.0f);
	dec.setLooping(false);
	CHECK(dec.seekToSeconds(-5.0)); // clamped to 0.0
	CHECK(dec.getPlaybackTimeSeconds() == 0.0);
	CHECK(!dec.seekToSeconds(std::numeric_limits<double>::quiet_NaN()));
	CHECK(!dec.seekToSeconds(std::numeric_limits<double>::infinity()));
	cap.audioHits.clear();
	cap.videoHits.clear();

	// Disable video, keep audio -> audio fires, video does not
	dec.setVideoEnabled(false);
	dec.setAudioEnabled(true);
	dec.update(0.100);
	CHECK(cap.videoHits.empty());
	CHECK(!cap.audioHits.empty());
	CHECK(cap.audioHits[0].samples[0] == 0);
	CHECK(cap.audioHits[0].samples[1] == 0);

	// Disable audio, keep video -> EOF reached cleanly on non-looping
	CHECK(dec.seekToSeconds(0.0));
	dec.setVideoEnabled(true);
	dec.setAudioEnabled(false);
	cap.audioHits.clear();
	cap.videoHits.clear();
	dec.update(0.200);
	CHECK(cap.audioHits.empty());
	CHECK(dec.isFinished());

	dec.close();
	return true;
}

static bool testAdversarialInputsAndTruncatedStreams()
{
	MockFfmpegConfig cfg;
	g_mockCfg = &cfg;

	FfmpegApiTable api;
	FfmpegAbiBridge bridge;
	buildMockFfmpeg(api, bridge);

	MockVfs vfs;
	vfs.addFile("video/empty.bik", "BIK!");
	VideoVfsStreamCallbacks cb;
	cb.userData = &vfs;
	cb.open     = &MockVfs::openCb;
	cb.read     = &MockVfs::readCb;
	cb.seek     = &MockVfs::seekCb;
	cb.close    = &MockVfs::closeCb;

	VideoNextGenDecoder dec;
	CHECK(dec.setFunctionTable(api, bridge));

	// 1. Truncated 0-frame stream with looping enabled must NOT spin infinitely
	CHECK(dec.openFromVfs("video/empty.bik", cb));
	dec.setLooping(true);
	CHECK(dec.update(0.016) == 0);
	CHECK(dec.isFinished());
	CHECK(dec.getLastStatus() == VDS_eof);
	// Calling update() again stays a safe no-op without advancing clock
	const double stoppedAt = dec.getPlaybackTimeSeconds();
	CHECK(dec.update(0.016) == 0);
	CHECK(dec.getPlaybackTimeSeconds() == stoppedAt);
	dec.close();

	// 2. NaN / Inf / negative / zero deltaSeconds guards + huge dt clamp
	dec.setLooping(false);
	cfg.packets.push_back(makeVideoPacket(kMockNoPts, 77, 88, 99)); // AV_NOPTS_VALUE fallback
	cfg.packets.push_back(makeVideoPacket(kMockNoPts, 11, 22, 33));
	CHECK(dec.openFromVfs("video/empty.bik", cb));
	CHECK(dec.update(std::numeric_limits<double>::quiet_NaN()) == 0);
	CHECK(dec.update(std::numeric_limits<double>::infinity()) == 0);
	CHECK(dec.update(-std::numeric_limits<double>::infinity()) == 0);
	CHECK(dec.update(0.0) == 0);
	CHECK(dec.update(-1.0) == 0);
	CHECK(dec.getPlaybackTimeSeconds() == 0.0);

	// Huge dt clamps to kMaxDeltaSeconds (0.25s)
	CHECK(dec.update(9999.0) == 1);
	CHECK(std::fabs(dec.getPlaybackTimeSeconds() - VideoNextGenDecoder::kMaxDeltaSeconds) < 1e-9);
	dec.close();

	// 3. Continuous corrupt packets stop at kMaxConsecutiveErrors
	cfg.packets.clear();
	for (int i = 0; i < 64; ++i)
	{
		MockPacketSpec bad;
		bad.streamIndex  = 0;
		bad.pts          = i * 33;
		bad.corruptVideo = true;
		cfg.packets.push_back(bad);
	}
	CHECK(dec.openFromVfs("video/empty.bik", cb));
	CHECK(dec.update(0.050) == 0);
	CHECK(dec.getStats().decodeErrors >= static_cast<uint64_t>(VideoNextGenDecoder::kMaxConsecutiveErrors));
	CHECK(dec.getLastStatus() == VDS_decodeError);
	dec.close();

	// 4. Hostile video dimensions rejected
	cfg.packets.clear();
	cfg.videoWidth  = 100000;
	cfg.videoHeight = 100000;
	CHECK(!dec.openFromVfs("video/empty.bik", cb));
	CHECK(dec.getLastStatus() == VDS_codecOpenFailed);

	cfg.videoWidth  = 0;
	cfg.videoHeight = 480;
	CHECK(!dec.openFromVfs("video/empty.bik", cb));

	// 5. Missing video stream rejected cleanly
	cfg.videoWidth         = 4;
	cfg.videoHeight        = 2;
	cfg.forceNoVideoStream = true;
	CHECK(!dec.openFromVfs("video/empty.bik", cb));
	CHECK(dec.getLastStatus() == VDS_noVideoStream);

	return true;
}

int main()
{
	RUN_TEST(testMissingDllsGracefulFallback);
	RUN_TEST(testVideoVfsPaths);
	RUN_TEST(testVfsRequestedFileAndCallbacks);
	RUN_TEST(testBgraBlitAndPcmCallbacks);
	RUN_TEST(testPauseLoopCatchUpVolumeAndToggles);
	RUN_TEST(testAdversarialInputsAndTruncatedStreams);

	std::printf("\nSummary: %d passed, %d failed\n", g_testsPassed, g_testsFailed);
	return (g_testsFailed == 0) ? 0 : 1;
}
