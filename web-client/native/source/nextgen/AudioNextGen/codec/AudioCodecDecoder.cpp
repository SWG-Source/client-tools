// ======================================================================
//
// AudioCodecDecoder.cpp
//
// Standalone native x64 in-process audio decoder seam implementation.
// Strict VS2013 Update 5 (v120) / C++98 / C++11 compatible.
// Zero external SDK or OS dependencies.
//
// ======================================================================

#include "AudioCodecDecoder.h"

#include <cmath>
#include <cstring>
#if defined(_MSC_VER) && (_MSC_VER < 1900)
#  include <float.h>
#endif

namespace swg
{
namespace nextgen
{
namespace audio
{
namespace codec
{

namespace
{

// ----------------------------------------------------------------------
// Portability constants & IEEE-754 float checks (VS2013 / C++98 / C++11)
// ----------------------------------------------------------------------

static const size_t   kMaxSizeT          = static_cast<size_t>(-1);
static const uint32_t kMaxAlByteSize     = 0x7FFFFFFFu; // Signed 32-bit ALsizei cap

// Standard KSDATAFORMAT_SUBTYPE_* GUIDs (little-endian layout)
static const uint8_t kSubFormatPcm[16] =
{
	0x01u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x10u, 0x00u,
	0x80u, 0x00u, 0x00u, 0xAAu, 0x00u, 0x38u, 0x9Bu, 0x71u
};

static const uint8_t kSubFormatIeeeFloat[16] =
{
	0x03u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x10u, 0x00u,
	0x80u, 0x00u, 0x00u, 0xAAu, 0x00u, 0x38u, 0x9Bu, 0x71u
};

static const uint8_t kSubFormatImaAdpcm[16] =
{
	0x11u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u, 0x10u, 0x00u,
	0x80u, 0x00u, 0x00u, 0xAAu, 0x00u, 0x38u, 0x9Bu, 0x71u
};

// Standard IMA-ADPCM (DVI/Intel) step & index tables
static const int8_t kImaIndexTable[16] =
{
	-1, -1, -1, -1, 2, 4, 6, 8,
	-1, -1, -1, -1, 2, 4, 6, 8
};

static const int16_t kImaStepTable[89] =
{
	7, 8, 9, 10, 11, 12, 13, 14, 16, 17,
	19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
	50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
	130, 143, 157, 173, 190, 209, 230, 253, 279, 307,
	337, 371, 408, 449, 494, 544, 598, 658, 724, 796,
	876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066,
	2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358,
	5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
	15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767
};

inline bool isFinitef(float v)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return _finite(static_cast<double>(v)) != 0;
#elif defined(__cplusplus) && (__cplusplus >= 201103L)
	return std::isfinite(v) != 0;
#else
	uint32_t bits = 0u;
	std::memcpy(&bits, &v, sizeof(bits));
	return (bits & 0x7F800000u) != 0x7F800000u;
#endif
}

inline bool isNanf(float v)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return _isnan(static_cast<double>(v)) != 0;
#elif defined(__cplusplus) && (__cplusplus >= 201103L)
	return std::isnan(v) != 0;
#else
	uint32_t bits = 0u;
	std::memcpy(&bits, &v, sizeof(bits));
	return ((bits & 0x7F800000u) == 0x7F800000u) && ((bits & 0x007FFFFFu) != 0u);
#endif
}

// ----------------------------------------------------------------------
// UB-free little-endian readers & sample converters
// ----------------------------------------------------------------------

inline uint16_t readU16LE(const uint8_t * p)
{
	return static_cast<uint16_t>(
		static_cast<uint32_t>(p[0]) |
		(static_cast<uint32_t>(p[1]) << 8));
}

inline uint32_t readU32LE(const uint8_t * p)
{
	return
		static_cast<uint32_t>(p[0]) |
		(static_cast<uint32_t>(p[1]) << 8) |
		(static_cast<uint32_t>(p[2]) << 16) |
		(static_cast<uint32_t>(p[3]) << 24);
}

inline int16_t u16ToI16(uint16_t u)
{
	if (u < 0x8000u)
		return static_cast<int16_t>(u);
	return static_cast<int16_t>(-static_cast<int32_t>(0x10000u - static_cast<uint32_t>(u)));
}

inline int16_t readI16LE(const uint8_t * p)
{
	return u16ToI16(readU16LE(p));
}

inline int16_t pcm8ToI16(uint8_t s)
{
	// Unsigned [0..255] centered at 128 => [-32768..32512]
	return static_cast<int16_t>((static_cast<int32_t>(s) - 128) * 256);
}

inline int16_t pcm24LEToI16(const uint8_t * p)
{
	// Top 16 bits of 24-bit signed LE sample (p[1] low, p[2] high)
	return u16ToI16(readU16LE(p + 1));
}

inline int16_t pcm32LEToI16(const uint8_t * p)
{
	// Top 16 bits of 32-bit signed LE sample (p[2] low, p[3] high)
	return u16ToI16(readU16LE(p + 2));
}

inline int16_t float32LEToI16(const uint8_t * p)
{
	const uint32_t bits = readU32LE(p);
	float f = 0.0f;
	std::memcpy(&f, &bits, sizeof(f));

	if (isNanf(f))
		return 0;

	if (!isFinitef(f))
		return ((bits & 0x80000000u) != 0u) ? static_cast<int16_t>(-32768) : static_cast<int16_t>(32767);

	if (f >= 1.0f)
		return 32767;
	if (f <= -1.0f)
		return -32768;

	const double scaled = static_cast<double>(f) * 32767.0;
	const int32_t rounded = (scaled >= 0.0)
		? static_cast<int32_t>(scaled + 0.5)
		: static_cast<int32_t>(scaled - 0.5);

	if (rounded > 32767)
		return 32767;
	if (rounded < -32768)
		return -32768;
	return static_cast<int16_t>(rounded);
}

inline bool fourccEquals(const uint8_t * p, const char a, const char b, const char c, const char d)
{
	return
		p[0] == static_cast<uint8_t>(a) &&
		p[1] == static_cast<uint8_t>(b) &&
		p[2] == static_cast<uint8_t>(c) &&
		p[3] == static_cast<uint8_t>(d);
}

inline bool isLowerAscii(uint8_t c)
{
	return (c >= static_cast<uint8_t>('a')) && (c <= static_cast<uint8_t>('z'));
}

inline bool isValidMp3FrameHeader(const uint8_t * b)
{
	// Frame sync: 11 set bits
	if (b[0] != 0xFFu || (b[1] & 0xE0u) != 0xE0u)
		return false;

	// MPEG version ID: 01 is reserved
	const uint8_t version = static_cast<uint8_t>((b[1] >> 3) & 0x03u);
	if (version == 0x01u)
		return false;

	// Layer description: 01 is Layer III (MP3)
	const uint8_t layer = static_cast<uint8_t>((b[1] >> 1) & 0x03u);
	if (layer != 0x01u)
		return false;

	// Bitrate index: 0x00 (free) and 0x0F (bad) rejected to avoid false positives
	const uint8_t bitrateIdx = static_cast<uint8_t>((b[2] >> 4) & 0x0Fu);
	if (bitrateIdx == 0x00u || bitrateIdx == 0x0Fu)
		return false;

	// Sample rate index: 0x03 is reserved
	const uint8_t sampleRateIdx = static_cast<uint8_t>((b[2] >> 2) & 0x03u);
	if (sampleRateIdx == 0x03u)
		return false;

	// Emphasis: 0x02 is reserved
	const uint8_t emphasis = static_cast<uint8_t>(b[3] & 0x03u);
	if (emphasis == 0x02u)
		return false;

	return true;
}

inline int16_t decodeImaNibble(uint8_t nibble, int32_t & predictor, int32_t & stepIndex)
{
	const int32_t step = static_cast<int32_t>(kImaStepTable[stepIndex]);
	int32_t diff = step >> 3;
	if ((nibble & 0x01u) != 0u)
		diff += step >> 2;
	if ((nibble & 0x02u) != 0u)
		diff += step >> 1;
	if ((nibble & 0x04u) != 0u)
		diff += step;

	if ((nibble & 0x08u) != 0u)
		predictor -= diff;
	else
		predictor += diff;

	if (predictor > 32767)
		predictor = 32767;
	else if (predictor < -32768)
		predictor = -32768;

	stepIndex += static_cast<int32_t>(kImaIndexTable[nibble & 0x0Fu]);
	if (stepIndex < 0)
		stepIndex = 0;
	else if (stepIndex > 88)
		stepIndex = 88;

	return static_cast<int16_t>(predictor);
}

inline uint32_t effectiveMaxOutputFrames(const DecodeOptions & options, uint16_t channels)
{
	const uint32_t requested = (options.maxOutputFrames != 0u)
		? options.maxOutputFrames
		: DEFAULT_MAX_OUTPUT_FRAMES;

	// Ensure PCM16 interleaved byteSize always fits in OpenAL ALsizei (0x7FFFFFFF)
	const uint32_t bytesPerFrame = static_cast<uint32_t>(channels) * static_cast<uint32_t>(sizeof(int16_t));
	const uint32_t alFrameCap = (bytesPerFrame > 0u) ? (kMaxAlByteSize / bytesPerFrame) : 0u;
	return (requested < alFrameCap) ? requested : alFrameCap;
}

inline bool computeCheckedSampleCount(uint32_t frameCount, uint16_t channels, size_t & outSampleCount)
{
	if (channels == 0u)
		return false;
	const size_t frames = static_cast<size_t>(frameCount);
	const size_t ch = static_cast<size_t>(channels);
	if (frames > kMaxSizeT / ch)
		return false;
	const size_t count = frames * ch;
	if (count > kMaxSizeT / sizeof(int16_t))
		return false;
	if (count > static_cast<size_t>(kMaxAlByteSize / sizeof(int16_t)))
		return false;
	outSampleCount = count;
	return true;
}

// ----------------------------------------------------------------------
// External decoder callback registry storage
// ----------------------------------------------------------------------

struct ExternalDecoderEntry
{
	ExternalDecoderFn fn;
	void *            userData;
};

static ExternalDecoderEntry g_externalDecoders[AFF_count];

inline bool isRegisterableFormat(AudioFileFormat format)
{
	return (format > AFF_unknown) && (format < AFF_count);
}

// ----------------------------------------------------------------------
// Parsed WAV fmt metadata
// ----------------------------------------------------------------------

struct WavFormatInfo
{
	uint16_t effectiveTag;
	uint16_t channels;
	uint32_t sampleRateHz;
	uint16_t blockAlign;
	uint16_t bitsPerSample;
	bool     hasExtSamplesPerBlock;
	uint16_t extSamplesPerBlock;
};

DecodeStatus parseWavFmtChunk(
	const uint8_t * fmtData,
	size_t          fmtSize,
	uint32_t        maxSampleRateHz,
	WavFormatInfo & outFmt)
{
	if (fmtSize < 16u)
		return DS_malformedHeader;

	const uint16_t rawTag = readU16LE(fmtData + 0);
	const uint16_t channels = readU16LE(fmtData + 2);
	const uint32_t sampleRate = readU32LE(fmtData + 4);
	// byteRate at offset 8..11 is informational; blockAlign & bitsPerSample are validated strictly
	const uint16_t blockAlign = readU16LE(fmtData + 12);
	const uint16_t bitsPerSample = readU16LE(fmtData + 14);

	if (channels != 1u && channels != 2u)
		return DS_unsupportedChannelCount;

	if (sampleRate == 0u || sampleRate > maxSampleRateHz)
		return DS_malformedHeader;

	uint16_t cbSize = 0u;
	if (fmtSize >= 18u)
	{
		cbSize = readU16LE(fmtData + 16);
		if (static_cast<size_t>(cbSize) > fmtSize - 18u)
			return DS_malformedHeader;
	}

	outFmt.effectiveTag = rawTag;
	outFmt.channels = channels;
	outFmt.sampleRateHz = sampleRate;
	outFmt.blockAlign = blockAlign;
	outFmt.bitsPerSample = bitsPerSample;
	outFmt.hasExtSamplesPerBlock = false;
	outFmt.extSamplesPerBlock = 0u;

	if (rawTag == WAV_FORMAT_EXTENSIBLE)
	{
		if (fmtSize < 40u || cbSize < 22u)
			return DS_malformedHeader;

		const uint16_t samplesField = readU16LE(fmtData + 18);
		const uint8_t * subFormat = fmtData + 24;

		if (std::memcmp(subFormat, kSubFormatPcm, 16u) == 0)
			outFmt.effectiveTag = WAV_FORMAT_PCM;
		else if (std::memcmp(subFormat, kSubFormatIeeeFloat, 16u) == 0)
			outFmt.effectiveTag = WAV_FORMAT_IEEE_FLOAT;
		else if (std::memcmp(subFormat, kSubFormatImaAdpcm, 16u) == 0)
			outFmt.effectiveTag = WAV_FORMAT_IMA_ADPCM;
		else
			return DS_unsupportedCodec;

		if (outFmt.effectiveTag == WAV_FORMAT_IMA_ADPCM)
		{
			if (samplesField != 0u)
			{
				outFmt.hasExtSamplesPerBlock = true;
				outFmt.extSamplesPerBlock = samplesField;
			}
		}
		else if (samplesField != 0u && samplesField > bitsPerSample)
		{
			return DS_malformedHeader;
		}
	}
	else if (rawTag == WAV_FORMAT_IMA_ADPCM)
	{
		if (cbSize >= 2u && fmtSize >= 20u)
		{
			const uint16_t spb = readU16LE(fmtData + 18);
			outFmt.hasExtSamplesPerBlock = true;
			outFmt.extSamplesPerBlock = spb;
		}
	}
	else if (rawTag != WAV_FORMAT_PCM && rawTag != WAV_FORMAT_IEEE_FLOAT)
	{
		return DS_unsupportedCodec;
	}

	return DS_ok;
}

DecodeStatus decodeWavPcm(
	const WavFormatInfo & fmt,
	const uint8_t *       dataPtr,
	size_t                dataSize,
	uint32_t              maxFrames,
	DecodedAudioBuffer &  outBuffer)
{
	if (fmt.bitsPerSample != 8u &&
		fmt.bitsPerSample != 16u &&
		fmt.bitsPerSample != 24u &&
		fmt.bitsPerSample != 32u)
	{
		return DS_unsupportedBitDepth;
	}

	const uint32_t bytesPerSample = static_cast<uint32_t>(fmt.bitsPerSample / 8u);
	const uint32_t expectedBlockAlign = static_cast<uint32_t>(fmt.channels) * bytesPerSample;
	if (fmt.blockAlign != expectedBlockAlign)
		return DS_malformedHeader;

	if ((dataSize % expectedBlockAlign) != 0u)
		return DS_truncatedData;

	const size_t frameCountSize = dataSize / expectedBlockAlign;
	if (frameCountSize > static_cast<size_t>(maxFrames))
		return DS_outputLimitExceeded;

	const uint32_t frameCount = static_cast<uint32_t>(frameCountSize);
	size_t sampleCount = 0u;
	if (!computeCheckedSampleCount(frameCount, fmt.channels, sampleCount))
		return DS_integerOverflow;

	outBuffer.sampleRateHz = fmt.sampleRateHz;
	outBuffer.channels = fmt.channels;
	outBuffer.frameCount = frameCount;
	outBuffer.sourceFormat = AFF_wav;
	outBuffer.sourceAudioTag = fmt.effectiveTag;
	outBuffer.sourceBitsPerSample = fmt.bitsPerSample;

	if (sampleCount == 0u)
		return DS_ok;

	outBuffer.samples.resize(sampleCount);
	int16_t * dst = &outBuffer.samples[0];
	const uint8_t * src = dataPtr;

	switch (fmt.bitsPerSample)
	{
	case 8u:
		for (size_t i = 0u; i < sampleCount; ++i)
			dst[i] = pcm8ToI16(src[i]);
		break;
	case 16u:
		for (size_t i = 0u; i < sampleCount; ++i, src += 2)
			dst[i] = readI16LE(src);
		break;
	case 24u:
		for (size_t i = 0u; i < sampleCount; ++i, src += 3)
			dst[i] = pcm24LEToI16(src);
		break;
	case 32u:
		for (size_t i = 0u; i < sampleCount; ++i, src += 4)
			dst[i] = pcm32LEToI16(src);
		break;
	default:
		outBuffer.clear();
		return DS_unsupportedBitDepth;
	}

	return DS_ok;
}

DecodeStatus decodeWavIeeeFloat(
	const WavFormatInfo & fmt,
	const uint8_t *       dataPtr,
	size_t                dataSize,
	uint32_t              maxFrames,
	DecodedAudioBuffer &  outBuffer)
{
	if (fmt.bitsPerSample != 32u)
		return DS_unsupportedBitDepth;

	const uint32_t expectedBlockAlign = static_cast<uint32_t>(fmt.channels) * 4u;
	if (fmt.blockAlign != expectedBlockAlign)
		return DS_malformedHeader;

	if ((dataSize % expectedBlockAlign) != 0u)
		return DS_truncatedData;

	const size_t frameCountSize = dataSize / expectedBlockAlign;
	if (frameCountSize > static_cast<size_t>(maxFrames))
		return DS_outputLimitExceeded;

	const uint32_t frameCount = static_cast<uint32_t>(frameCountSize);
	size_t sampleCount = 0u;
	if (!computeCheckedSampleCount(frameCount, fmt.channels, sampleCount))
		return DS_integerOverflow;

	outBuffer.sampleRateHz = fmt.sampleRateHz;
	outBuffer.channels = fmt.channels;
	outBuffer.frameCount = frameCount;
	outBuffer.sourceFormat = AFF_wav;
	outBuffer.sourceAudioTag = fmt.effectiveTag;
	outBuffer.sourceBitsPerSample = fmt.bitsPerSample;

	if (sampleCount == 0u)
		return DS_ok;

	outBuffer.samples.resize(sampleCount);
	int16_t * dst = &outBuffer.samples[0];
	const uint8_t * src = dataPtr;

	for (size_t i = 0u; i < sampleCount; ++i, src += 4)
		dst[i] = float32LEToI16(src);

	return DS_ok;
}

DecodeStatus decodeWavImaAdpcm(
	const WavFormatInfo & fmt,
	const uint8_t *       dataPtr,
	size_t                dataSize,
	bool                  hasFact,
	uint32_t              factSampleLength,
	uint32_t              maxFrames,
	DecodedAudioBuffer &  outBuffer)
{
	if (fmt.bitsPerSample != 4u)
		return DS_unsupportedBitDepth;

	const uint32_t channels = static_cast<uint32_t>(fmt.channels);
	const uint32_t headerBytes = channels * 4u;
	if (fmt.blockAlign < headerBytes)
		return DS_malformedHeader;

	const uint32_t blockDataBytes = static_cast<uint32_t>(fmt.blockAlign) - headerBytes;
	if (channels == 2u && (blockDataBytes % 8u) != 0u)
		return DS_malformedHeader;

	const uint32_t maxSamplesPerBlock = (blockDataBytes * 2u) / channels + 1u;
	uint32_t samplesPerBlock = maxSamplesPerBlock;
	if (fmt.hasExtSamplesPerBlock)
	{
		if (fmt.extSamplesPerBlock == 0u || fmt.extSamplesPerBlock > maxSamplesPerBlock)
			return DS_malformedHeader;
		samplesPerBlock = static_cast<uint32_t>(fmt.extSamplesPerBlock);
	}

	if ((dataSize % fmt.blockAlign) != 0u)
		return DS_truncatedData;

	const size_t numBlocks = dataSize / fmt.blockAlign;
	if (numBlocks > static_cast<size_t>(maxFrames) / samplesPerBlock)
	{
		// Allow fact-trimmed streams whose final decoded count fits, only if multiplication itself won't overflow
		if (numBlocks > kMaxSizeT / samplesPerBlock)
			return DS_integerOverflow;
		const size_t rawFrames = numBlocks * samplesPerBlock;
		if (!hasFact || factSampleLength >= rawFrames || factSampleLength > maxFrames)
			return DS_outputLimitExceeded;
	}

	const size_t rawDecodedFrames = numBlocks * samplesPerBlock;
	const size_t outputFramesSize = (hasFact && static_cast<size_t>(factSampleLength) < rawDecodedFrames)
		? static_cast<size_t>(factSampleLength)
		: rawDecodedFrames;

	if (outputFramesSize > static_cast<size_t>(maxFrames))
		return DS_outputLimitExceeded;

	const uint32_t outputFrames = static_cast<uint32_t>(outputFramesSize);
	size_t sampleCount = 0u;
	if (!computeCheckedSampleCount(outputFrames, fmt.channels, sampleCount))
		return DS_integerOverflow;

	outBuffer.sampleRateHz = fmt.sampleRateHz;
	outBuffer.channels = fmt.channels;
	outBuffer.frameCount = outputFrames;
	outBuffer.sourceFormat = AFF_wav;
	outBuffer.sourceAudioTag = fmt.effectiveTag;
	outBuffer.sourceBitsPerSample = fmt.bitsPerSample;

	if (sampleCount == 0u)
		return DS_ok;

	outBuffer.samples.resize(sampleCount);
	int16_t * dst = &outBuffer.samples[0];
	size_t framesWritten = 0u;

	for (size_t b = 0u; b < numBlocks && framesWritten < outputFramesSize; ++b)
	{
		const uint8_t * block = dataPtr + b * fmt.blockAlign;
		size_t blockFramesWritten = 0u;

		if (channels == 1u)
		{
			int32_t predictor = static_cast<int32_t>(readI16LE(block));
			int32_t stepIndex = static_cast<int32_t>(block[2]);
			if (stepIndex > 88)
				stepIndex = 88;

			dst[framesWritten++] = static_cast<int16_t>(predictor);
			++blockFramesWritten;

			const uint8_t * p = block + 4u;
			const uint8_t * blockEnd = block + fmt.blockAlign;
			while (p < blockEnd && blockFramesWritten < samplesPerBlock && framesWritten < outputFramesSize)
			{
				const uint8_t byteVal = *p++;
				dst[framesWritten++] = decodeImaNibble(static_cast<uint8_t>(byteVal & 0x0Fu), predictor, stepIndex);
				++blockFramesWritten;

				if (blockFramesWritten < samplesPerBlock && framesWritten < outputFramesSize)
				{
					dst[framesWritten++] = decodeImaNibble(static_cast<uint8_t>((byteVal >> 4) & 0x0Fu), predictor, stepIndex);
					++blockFramesWritten;
				}
			}
		}
		else
		{
			// Stereo: [4B header L][4B header R], then interleaved [4B data L][4B data R] groups
			int32_t predL = static_cast<int32_t>(readI16LE(block));
			int32_t idxL = static_cast<int32_t>(block[2]);
			if (idxL > 88)
				idxL = 88;

			int32_t predR = static_cast<int32_t>(readI16LE(block + 4u));
			int32_t idxR = static_cast<int32_t>(block[6]);
			if (idxR > 88)
				idxR = 88;

			dst[framesWritten * 2u] = static_cast<int16_t>(predL);
			dst[framesWritten * 2u + 1u] = static_cast<int16_t>(predR);
			++framesWritten;
			++blockFramesWritten;

			const uint8_t * p = block + 8u;
			const uint8_t * blockEnd = block + fmt.blockAlign;
			while (p < blockEnd && blockFramesWritten < samplesPerBlock && framesWritten < outputFramesSize)
			{
				const uint8_t * grpL = p;
				const uint8_t * grpR = p + 4u;
				p += 8u;

				for (size_t i = 0u; i < 4u && blockFramesWritten < samplesPerBlock && framesWritten < outputFramesSize; ++i)
				{
					const uint8_t bL = grpL[i];
					const uint8_t bR = grpR[i];

					dst[framesWritten * 2u] = decodeImaNibble(static_cast<uint8_t>(bL & 0x0Fu), predL, idxL);
					dst[framesWritten * 2u + 1u] = decodeImaNibble(static_cast<uint8_t>(bR & 0x0Fu), predR, idxR);
					++framesWritten;
					++blockFramesWritten;

					if (blockFramesWritten < samplesPerBlock && framesWritten < outputFramesSize)
					{
						dst[framesWritten * 2u] = decodeImaNibble(static_cast<uint8_t>((bL >> 4) & 0x0Fu), predL, idxL);
						dst[framesWritten * 2u + 1u] = decodeImaNibble(static_cast<uint8_t>((bR >> 4) & 0x0Fu), predR, idxR);
						++framesWritten;
						++blockFramesWritten;
					}
				}
			}
		}
	}

	return DS_ok;
}

} // anonymous namespace

// ----------------------------------------------------------------------
// Public helpers & struct methods
// ----------------------------------------------------------------------

const char * audioFileFormatName(AudioFileFormat format)
{
	switch (format)
	{
	case AFF_wav:     return "WAV";
	case AFF_ogg:     return "OGG";
	case AFF_mp3:     return "MP3";
	case AFF_bink:    return "BINK";
	case AFF_unknown:
	default:          return "Unknown";
	}
}

const char * decodeStatusName(DecodeStatus status)
{
	switch (status)
	{
	case DS_ok:                      return "ok";
	case DS_invalidArgument:         return "invalidArgument";
	case DS_unsupportedFormat:       return "unsupportedFormat";
	case DS_noDecoderRegistered:     return "noDecoderRegistered";
	case DS_truncatedData:           return "truncatedData";
	case DS_malformedHeader:         return "malformedHeader";
	case DS_integerOverflow:         return "integerOverflow";
	case DS_unsupportedCodec:        return "unsupportedCodec";
	case DS_unsupportedChannelCount: return "unsupportedChannelCount";
	case DS_unsupportedBitDepth:     return "unsupportedBitDepth";
	case DS_outputLimitExceeded:     return "outputLimitExceeded";
	case DS_externalDecoderFailed:   return "externalDecoderFailed";
	default:                         return "unknown";
	}
}

DecodeOptions::DecodeOptions()
	: maxOutputFrames(DEFAULT_MAX_OUTPUT_FRAMES)
	, maxSampleRateHz(DEFAULT_MAX_SAMPLE_RATE_HZ)
{
}

DecodedAudioBuffer::DecodedAudioBuffer()
	: samples()
	, sampleRateHz(0u)
	, channels(0u)
	, frameCount(0u)
	, sourceFormat(AFF_unknown)
	, sourceAudioTag(0u)
	, sourceBitsPerSample(0u)
{
}

void DecodedAudioBuffer::clear()
{
	samples.clear();
	sampleRateHz = 0u;
	channels = 0u;
	frameCount = 0u;
	sourceFormat = AFF_unknown;
	sourceAudioTag = 0u;
	sourceBitsPerSample = 0u;
}

bool DecodedAudioBuffer::isValid() const
{
	if ((channels != 1u && channels != 2u) || sampleRateHz == 0u)
		return false;

	size_t expectedSamples = 0u;
	if (!computeCheckedSampleCount(frameCount, channels, expectedSamples))
		return false;

	return samples.size() == expectedSamples;
}

uint64_t DecodedAudioBuffer::durationMicroseconds() const
{
	if (sampleRateHz == 0u || frameCount == 0u)
		return 0u;

	const uint64_t frames = static_cast<uint64_t>(frameCount);
	const uint64_t rate = static_cast<uint64_t>(sampleRateHz);
	const uint64_t wholeSeconds = frames / rate;
	const uint64_t remainderFrames = frames % rate;
	return wholeSeconds * static_cast<uint64_t>(1000000u) +
		(remainderFrames * static_cast<uint64_t>(1000000u)) / rate;
}

bool DecodedAudioBuffer::toSampleBufferDesc(SampleBufferDesc & outDesc) const
{
	outDesc.data = NULL;
	outDesc.byteSize = 0u;
	outDesc.sampleRateHz = 0u;
	outDesc.format = SF_mono16;

	if (!isValid() || samples.empty())
		return false;

	const size_t byteSize = samples.size() * sizeof(int16_t);
	if (byteSize > static_cast<size_t>(kMaxAlByteSize))
		return false;

	outDesc.data = &samples[0];
	outDesc.byteSize = static_cast<uint32_t>(byteSize);
	outDesc.sampleRateHz = sampleRateHz;
	outDesc.format = (channels == 2u) ? SF_stereo16 : SF_mono16;
	return true;
}

// ----------------------------------------------------------------------
// Format sniffing
// ----------------------------------------------------------------------

AudioFileFormat detectAudioFormat(const void * data, size_t byteSize)
{
	if (!data || byteSize == 0u)
		return AFF_unknown;

	const uint8_t * bytes = static_cast<const uint8_t *>(data);

	// RIFF/WAVE
	if (byteSize >= 12u &&
		fourccEquals(bytes, 'R', 'I', 'F', 'F') &&
		fourccEquals(bytes + 8u, 'W', 'A', 'V', 'E'))
	{
		return AFF_wav;
	}

	// Ogg container (Vorbis / Opus / etc.)
	if (byteSize >= 4u && fourccEquals(bytes, 'O', 'g', 'g', 'S'))
		return AFF_ogg;

	// Bink 1 ("BIKa".."BIKz") and Bink 2 ("KB2a".."KB2z")
	if (byteSize >= 4u)
	{
		if (bytes[0] == 'B' && bytes[1] == 'I' && bytes[2] == 'K' && isLowerAscii(bytes[3]))
			return AFF_bink;
		if (bytes[0] == 'K' && bytes[1] == 'B' && bytes[2] == '2' && isLowerAscii(bytes[3]))
			return AFF_bink;
	}

	// MP3 with ID3v2 tag header (synchsafe size bytes must have MSB clear)
	if (byteSize >= 10u &&
		bytes[0] == 'I' && bytes[1] == 'D' && bytes[2] == '3' &&
		bytes[3] < 0xFFu && bytes[4] < 0xFFu &&
		((bytes[6] | bytes[7] | bytes[8] | bytes[9]) & 0x80u) == 0u)
	{
		return AFF_mp3;
	}

	// Raw MPEG Layer III frame header
	if (byteSize >= 4u && isValidMp3FrameHeader(bytes))
		return AFF_mp3;

	return AFF_unknown;
}

// ----------------------------------------------------------------------
// Pluggable external decoder registry
// ----------------------------------------------------------------------

bool registerExternalDecoder(AudioFileFormat format, ExternalDecoderFn fn, void * userData)
{
	if (!isRegisterableFormat(format) || !fn)
		return false;

	g_externalDecoders[format].fn = fn;
	g_externalDecoders[format].userData = userData;
	return true;
}

void unregisterExternalDecoder(AudioFileFormat format)
{
	if (!isRegisterableFormat(format))
		return;

	g_externalDecoders[format].fn = NULL;
	g_externalDecoders[format].userData = NULL;
}

void clearExternalDecoders()
{
	for (int i = 0; i < static_cast<int>(AFF_count); ++i)
	{
		g_externalDecoders[i].fn = NULL;
		g_externalDecoders[i].userData = NULL;
	}
}

bool hasExternalDecoder(AudioFileFormat format)
{
	if (!isRegisterableFormat(format))
		return false;
	return g_externalDecoders[format].fn != NULL;
}

// ----------------------------------------------------------------------
// Built-in pure-C++ RIFF/WAVE decoder
// ----------------------------------------------------------------------

DecodeStatus decodeWav(
	const void *          data,
	size_t                byteSize,
	DecodedAudioBuffer &  outBuffer,
	const DecodeOptions & options)
{
	outBuffer.clear();

	if (!data)
		return DS_invalidArgument;

	if (byteSize < 12u)
		return DS_truncatedData;

	const uint8_t * bytes = static_cast<const uint8_t *>(data);
	if (!fourccEquals(bytes, 'R', 'I', 'F', 'F') ||
		!fourccEquals(bytes + 8u, 'W', 'A', 'V', 'E'))
	{
		return DS_unsupportedFormat;
	}

	const uint32_t riffSize = readU32LE(bytes + 4u);
	if (riffSize < 4u)
		return DS_malformedHeader;

	if (static_cast<size_t>(riffSize) > kMaxSizeT - 8u)
		return DS_integerOverflow;

	const size_t containerEnd = 8u + static_cast<size_t>(riffSize);
	if (containerEnd > byteSize)
		return DS_truncatedData;

	const uint32_t maxSampleRate = (options.maxSampleRateHz != 0u)
		? options.maxSampleRateHz
		: DEFAULT_MAX_SAMPLE_RATE_HZ;

	bool hasFmt = false;
	bool hasData = false;
	bool hasFact = false;
	WavFormatInfo fmtInfo;
	std::memset(&fmtInfo, 0, sizeof(fmtInfo));
	size_t dataOffset = 0u;
	size_t dataSize = 0u;
	uint32_t factSampleLength = 0u;

	size_t offset = 12u;
	while (offset < containerEnd)
	{
		if (containerEnd - offset < 8u)
			return DS_truncatedData;

		const uint8_t * chunkHdr = bytes + offset;
		const uint32_t chunkSizeU32 = readU32LE(chunkHdr + 4u);
		const size_t payloadOffset = offset + 8u;

		if (static_cast<size_t>(chunkSizeU32) > containerEnd - payloadOffset)
			return DS_truncatedData;

		const size_t chunkSize = static_cast<size_t>(chunkSizeU32);
		const uint8_t * chunkData = bytes + payloadOffset;

		if (fourccEquals(chunkHdr, 'f', 'm', 't', ' '))
		{
			if (hasFmt)
				return DS_malformedHeader;

			const DecodeStatus fmtStatus = parseWavFmtChunk(chunkData, chunkSize, maxSampleRate, fmtInfo);
			if (fmtStatus != DS_ok)
				return fmtStatus;
			hasFmt = true;
		}
		else if (fourccEquals(chunkHdr, 'd', 'a', 't', 'a'))
		{
			if (hasData)
				return DS_malformedHeader;

			dataOffset = payloadOffset;
			dataSize = chunkSize;
			hasData = true;
		}
		else if (fourccEquals(chunkHdr, 'f', 'a', 'c', 't'))
		{
			if (!hasFact && chunkSize >= 4u)
			{
				factSampleLength = readU32LE(chunkData);
				hasFact = true;
			}
		}

		offset = payloadOffset + chunkSize;
		if ((chunkSize & 1u) != 0u && offset < containerEnd)
			++offset;
	}

	if (!hasFmt || !hasData)
		return DS_malformedHeader;

	const uint32_t maxFrames = effectiveMaxOutputFrames(options, fmtInfo.channels);
	const uint8_t * pcmData = bytes + dataOffset;

	DecodeStatus status = DS_unsupportedCodec;
	switch (fmtInfo.effectiveTag)
	{
	case WAV_FORMAT_PCM:
		status = decodeWavPcm(fmtInfo, pcmData, dataSize, maxFrames, outBuffer);
		break;
	case WAV_FORMAT_IEEE_FLOAT:
		status = decodeWavIeeeFloat(fmtInfo, pcmData, dataSize, maxFrames, outBuffer);
		break;
	case WAV_FORMAT_IMA_ADPCM:
		status = decodeWavImaAdpcm(fmtInfo, pcmData, dataSize, hasFact, factSampleLength, maxFrames, outBuffer);
		break;
	default:
		status = DS_unsupportedCodec;
		break;
	}

	if (status != DS_ok)
		outBuffer.clear();

	return status;
}

// ----------------------------------------------------------------------
// Unified decode entry point
// ----------------------------------------------------------------------

DecodeStatus decodeAudio(
	const void *          data,
	size_t                byteSize,
	DecodedAudioBuffer &  outBuffer,
	const DecodeOptions & options)
{
	outBuffer.clear();

	if (!data || byteSize == 0u)
		return DS_invalidArgument;

	const AudioFileFormat format = detectAudioFormat(data, byteSize);
	if (format == AFF_unknown)
		return DS_unsupportedFormat;

	if (isRegisterableFormat(format) && g_externalDecoders[format].fn != NULL)
	{
		const ExternalDecoderEntry & entry = g_externalDecoders[format];
		const DecodeStatus status = entry.fn(format, data, byteSize, options, outBuffer, entry.userData);
		if (status != DS_ok)
		{
			outBuffer.clear();
			return status;
		}
		if (!outBuffer.isValid())
		{
			outBuffer.clear();
			return DS_externalDecoderFailed;
		}
		if (outBuffer.sourceFormat == AFF_unknown)
			outBuffer.sourceFormat = format;
		return DS_ok;
	}

	if (format == AFF_wav)
		return decodeWav(data, byteSize, outBuffer, options);

	return DS_noDecoderRegistered;
}

} // namespace codec
} // namespace audio
} // namespace nextgen
} // namespace swg
