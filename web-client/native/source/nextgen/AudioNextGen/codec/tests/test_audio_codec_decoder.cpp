// ======================================================================
//
// test_audio_codec_decoder.cpp
//
// Standalone unit test suite for AudioCodecDecoder.
// Strict C++98 / C++11 / VS2013 / MinGW compatible.
// Zero GPU usage, zero external dependencies.
//
// ======================================================================

#include "../AudioCodecDecoder.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

using namespace swg::nextgen::audio;
using namespace swg::nextgen::audio::codec;

namespace
{

static int g_testsRun = 0;
static int g_testsFailed = 0;

#define CHECK(expr)                                                                 \
	do {                                                                            \
		++g_testsRun;                                                               \
		if (!(expr))                                                                \
		{                                                                           \
			++g_testsFailed;                                                        \
			std::fprintf(stderr, "FAIL [%s:%d]: %s\n", __FILE__, __LINE__, #expr);  \
		}                                                                           \
	} while (0)

#define CHECK_EQ_INT(a, b)                                                          \
	do {                                                                            \
		++g_testsRun;                                                               \
		const long _va = static_cast<long>(a);                                      \
		const long _vb = static_cast<long>(b);                                      \
		if (_va != _vb)                                                             \
		{                                                                           \
			++g_testsFailed;                                                        \
			std::fprintf(stderr, "FAIL [%s:%d]: %s (%ld) != %s (%ld)\n",            \
				__FILE__, __LINE__, #a, _va, #b, _vb);                              \
		}                                                                           \
	} while (0)

// ----------------------------------------------------------------------
// Binary writer helpers for constructing synthetic WAV fixtures
// ----------------------------------------------------------------------

void appendU8(std::vector<uint8_t> & buf, uint8_t v)
{
	buf.push_back(v);
}

void appendU16LE(std::vector<uint8_t> & buf, uint16_t v)
{
	buf.push_back(static_cast<uint8_t>(v & 0xFFu));
	buf.push_back(static_cast<uint8_t>((v >> 8) & 0xFFu));
}

void appendI16LE(std::vector<uint8_t> & buf, int16_t v)
{
	const uint16_t u = static_cast<uint16_t>(v);
	appendU16LE(buf, u);
}

void appendU24LE(std::vector<uint8_t> & buf, uint32_t v)
{
	buf.push_back(static_cast<uint8_t>(v & 0xFFu));
	buf.push_back(static_cast<uint8_t>((v >> 8) & 0xFFu));
	buf.push_back(static_cast<uint8_t>((v >> 16) & 0xFFu));
}

void appendU32LE(std::vector<uint8_t> & buf, uint32_t v)
{
	buf.push_back(static_cast<uint8_t>(v & 0xFFu));
	buf.push_back(static_cast<uint8_t>((v >> 8) & 0xFFu));
	buf.push_back(static_cast<uint8_t>((v >> 16) & 0xFFu));
	buf.push_back(static_cast<uint8_t>((v >> 24) & 0xFFu));
}

void appendF32LE(std::vector<uint8_t> & buf, float v)
{
	uint32_t bits = 0u;
	std::memcpy(&bits, &v, sizeof(bits));
	appendU32LE(buf, bits);
}

void appendFourCC(std::vector<uint8_t> & buf, const char cc[4])
{
	buf.push_back(static_cast<uint8_t>(cc[0]));
	buf.push_back(static_cast<uint8_t>(cc[1]));
	buf.push_back(static_cast<uint8_t>(cc[2]));
	buf.push_back(static_cast<uint8_t>(cc[3]));
}

void appendChunk(std::vector<uint8_t> & buf, const char id[4], const std::vector<uint8_t> & payload)
{
	appendFourCC(buf, id);
	appendU32LE(buf, static_cast<uint32_t>(payload.size()));
	buf.insert(buf.end(), payload.begin(), payload.end());
	if ((payload.size() & 1u) != 0u)
		buf.push_back(0u);
}

std::vector<uint8_t> buildRiffWave(const std::vector<uint8_t> & chunks)
{
	std::vector<uint8_t> wav;
	appendFourCC(wav, "RIFF");
	appendU32LE(wav, static_cast<uint32_t>(4u + chunks.size()));
	appendFourCC(wav, "WAVE");
	wav.insert(wav.end(), chunks.begin(), chunks.end());
	return wav;
}

std::vector<uint8_t> buildBasicFmt(
	uint16_t tag,
	uint16_t channels,
	uint32_t sampleRate,
	uint16_t blockAlign,
	uint16_t bitsPerSample)
{
	std::vector<uint8_t> fmt;
	appendU16LE(fmt, tag);
	appendU16LE(fmt, channels);
	appendU32LE(fmt, sampleRate);
	appendU32LE(fmt, sampleRate * static_cast<uint32_t>(blockAlign));
	appendU16LE(fmt, blockAlign);
	appendU16LE(fmt, bitsPerSample);
	return fmt;
}

std::vector<uint8_t> buildExtensibleFmt(
	uint16_t channels,
	uint32_t sampleRate,
	uint16_t blockAlign,
	uint16_t bitsPerSample,
	uint16_t samplesField,
	uint32_t subFormatData1)
{
	std::vector<uint8_t> fmt = buildBasicFmt(WAV_FORMAT_EXTENSIBLE, channels, sampleRate, blockAlign, bitsPerSample);
	appendU16LE(fmt, 22u);           // cbSize
	appendU16LE(fmt, samplesField);  // wValidBitsPerSample / wSamplesPerBlock
	appendU32LE(fmt, (channels == 2u) ? 0x03u : 0x04u); // dwChannelMask
	appendU32LE(fmt, subFormatData1);
	static const uint8_t kTail[12] =
	{
		0x00u, 0x00u, 0x10u, 0x00u, 0x80u, 0x00u,
		0x00u, 0xAAu, 0x00u, 0x38u, 0x9Bu, 0x71u
	};
	fmt.insert(fmt.end(), kTail, kTail + 12);
	return fmt;
}

// ----------------------------------------------------------------------
// Reference IMA-ADPCM encoder/decoder tables for round-trip verification
// ----------------------------------------------------------------------

static const int8_t kRefIndexTable[16] =
{
	-1, -1, -1, -1, 2, 4, 6, 8,
	-1, -1, -1, -1, 2, 4, 6, 8
};

static const int16_t kRefStepTable[89] =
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

uint8_t encodeImaNibble(int16_t sample, int32_t & predictor, int32_t & stepIndex, int16_t & outReconstructed)
{
	int32_t diff = static_cast<int32_t>(sample) - predictor;
	uint8_t nibble = 0u;
	if (diff < 0)
	{
		nibble = 0x08u;
		diff = -diff;
	}

	const int32_t step = kRefStepTable[stepIndex];
	int32_t delta = step >> 3;
	if (diff >= step)
	{
		nibble |= 0x04u;
		diff -= step;
		delta += step;
	}
	if (diff >= (step >> 1))
	{
		nibble |= 0x02u;
		diff -= (step >> 1);
		delta += (step >> 1);
	}
	if (diff >= (step >> 2))
	{
		nibble |= 0x01u;
		delta += (step >> 2);
	}

	if ((nibble & 0x08u) != 0u)
		predictor -= delta;
	else
		predictor += delta;

	if (predictor > 32767)
		predictor = 32767;
	else if (predictor < -32768)
		predictor = -32768;

	stepIndex += kRefIndexTable[nibble & 0x0Fu];
	if (stepIndex < 0)
		stepIndex = 0;
	else if (stepIndex > 88)
		stepIndex = 88;

	outReconstructed = static_cast<int16_t>(predictor);
	return nibble;
}

std::vector<uint8_t> encodeImaAdpcmWav(
	const std::vector<int16_t> & interleavedPcm,
	uint16_t                     channels,
	uint32_t                     sampleRate,
	uint16_t                     blockAlign,
	bool                         includeFact,
	std::vector<int16_t> &       outExpectedDecoded)
{
	const uint32_t totalFrames = static_cast<uint32_t>(interleavedPcm.size() / channels);
	const uint32_t dataBytesPerBlock = blockAlign - 4u * channels;
	const uint32_t samplesPerBlock = (dataBytesPerBlock * 2u) / channels + 1u;
	const uint32_t numBlocks = (totalFrames + samplesPerBlock - 1u) / samplesPerBlock;

	std::vector<uint8_t> data;
	outExpectedDecoded.clear();

	for (uint32_t b = 0u; b < numBlocks; ++b)
	{
		const uint32_t baseFrame = b * samplesPerBlock;
		int32_t pred[2] = { 0, 0 };
		int32_t idx[2] = { 0, 0 };

		for (uint16_t ch = 0u; ch < channels; ++ch)
		{
			const int16_t s0 = (baseFrame < totalFrames) ? interleavedPcm[baseFrame * channels + ch] : 0;
			pred[ch] = static_cast<int32_t>(s0);
			idx[ch] = 0;
			appendI16LE(data, s0);
			appendU8(data, 0u);
			appendU8(data, 0u);
			if (includeFact || baseFrame < totalFrames)
			{
				// always store frame 0 if not trimming or within totalFrames
			}
		}

		if (!includeFact || baseFrame < totalFrames)
		{
			for (uint16_t ch = 0u; ch < channels; ++ch)
				outExpectedDecoded.push_back(static_cast<int16_t>(pred[ch]));
		}

		if (channels == 1u)
		{
			uint32_t f = 1u;
			for (uint32_t byteIdx = 0u; byteIdx < dataBytesPerBlock; ++byteIdx)
			{
				const int16_t sLo = (baseFrame + f < totalFrames) ? interleavedPcm[baseFrame + f] : 0;
				int16_t rLo = 0;
				const uint8_t nLo = encodeImaNibble(sLo, pred[0], idx[0], rLo);
				if (!includeFact || baseFrame + f < totalFrames)
					outExpectedDecoded.push_back(rLo);
				++f;

				const int16_t sHi = (baseFrame + f < totalFrames) ? interleavedPcm[baseFrame + f] : 0;
				int16_t rHi = 0;
				const uint8_t nHi = encodeImaNibble(sHi, pred[0], idx[0], rHi);
				if (!includeFact || baseFrame + f < totalFrames)
					outExpectedDecoded.push_back(rHi);
				++f;

				appendU8(data, static_cast<uint8_t>(nLo | (nHi << 4)));
			}
		}
		else
		{
			const uint32_t groups = dataBytesPerBlock / 8u;
			uint32_t f = 1u;
			for (uint32_t g = 0u; g < groups; ++g)
			{
				uint8_t grpL[4];
				uint8_t grpR[4];
				for (uint32_t i = 0u; i < 4u; ++i)
				{
					const uint32_t frameLo = baseFrame + f;
					int16_t rLoL = 0, rLoR = 0;
					const uint8_t nLoL = encodeImaNibble((frameLo < totalFrames) ? interleavedPcm[frameLo * 2u] : 0, pred[0], idx[0], rLoL);
					const uint8_t nLoR = encodeImaNibble((frameLo < totalFrames) ? interleavedPcm[frameLo * 2u + 1u] : 0, pred[1], idx[1], rLoR);
					if (!includeFact || frameLo < totalFrames)
					{
						outExpectedDecoded.push_back(rLoL);
						outExpectedDecoded.push_back(rLoR);
					}
					++f;

					const uint32_t frameHi = baseFrame + f;
					int16_t rHiL = 0, rHiR = 0;
					const uint8_t nHiL = encodeImaNibble((frameHi < totalFrames) ? interleavedPcm[frameHi * 2u] : 0, pred[0], idx[0], rHiL);
					const uint8_t nHiR = encodeImaNibble((frameHi < totalFrames) ? interleavedPcm[frameHi * 2u + 1u] : 0, pred[1], idx[1], rHiR);
					if (!includeFact || frameHi < totalFrames)
					{
						outExpectedDecoded.push_back(rHiL);
						outExpectedDecoded.push_back(rHiR);
					}
					++f;

					grpL[i] = static_cast<uint8_t>(nLoL | (nHiL << 4));
					grpR[i] = static_cast<uint8_t>(nLoR | (nHiR << 4));
				}
				data.insert(data.end(), grpL, grpL + 4);
				data.insert(data.end(), grpR, grpR + 4);
			}
		}
	}

	std::vector<uint8_t> fmt = buildBasicFmt(WAV_FORMAT_IMA_ADPCM, channels, sampleRate, blockAlign, 4u);
	appendU16LE(fmt, 2u);
	appendU16LE(fmt, static_cast<uint16_t>(samplesPerBlock));

	std::vector<uint8_t> chunks;
	appendChunk(chunks, "fmt ", fmt);
	if (includeFact)
	{
		std::vector<uint8_t> fact;
		appendU32LE(fact, totalFrames);
		appendChunk(chunks, "fact", fact);
	}
	appendChunk(chunks, "data", data);
	return buildRiffWave(chunks);
}

// ----------------------------------------------------------------------
// Tests
// ----------------------------------------------------------------------

void testFormatSniffing()
{
	CHECK_EQ_INT(detectAudioFormat(NULL, 0), AFF_unknown);
	CHECK_EQ_INT(detectAudioFormat("RIFF", 4), AFF_unknown);

	const uint8_t wavHdr[12] = { 'R','I','F','F', 4,0,0,0, 'W','A','V','E' };
	CHECK_EQ_INT(detectAudioFormat(wavHdr, sizeof(wavHdr)), AFF_wav);
	CHECK_EQ_INT(detectAudioFormat(wavHdr, 11), AFF_unknown);

	const uint8_t aviHdr[12] = { 'R','I','F','F', 4,0,0,0, 'A','V','I',' ' };
	CHECK_EQ_INT(detectAudioFormat(aviHdr, sizeof(aviHdr)), AFF_unknown);

	const uint8_t oggHdr[4] = { 'O','g','g','S' };
	CHECK_EQ_INT(detectAudioFormat(oggHdr, sizeof(oggHdr)), AFF_ogg);
	CHECK_EQ_INT(detectAudioFormat(oggHdr, 3), AFF_unknown);

	const uint8_t bik1[4] = { 'B','I','K','i' };
	const uint8_t bik2[4] = { 'K','B','2','n' };
	const uint8_t bikBad[4] = { 'B','I','K','1' };
	CHECK_EQ_INT(detectAudioFormat(bik1, 4), AFF_bink);
	CHECK_EQ_INT(detectAudioFormat(bik2, 4), AFF_bink);
	CHECK_EQ_INT(detectAudioFormat(bikBad, 4), AFF_unknown);

	const uint8_t id3Ok[10] = { 'I','D','3', 3,0,0, 0,0,0x01,0x23 };
	const uint8_t id3Bad[10] = { 'I','D','3', 3,0,0, 0x80,0,0,0 };
	CHECK_EQ_INT(detectAudioFormat(id3Ok, 10), AFF_mp3);
	CHECK_EQ_INT(detectAudioFormat(id3Ok, 9), AFF_unknown);
	CHECK_EQ_INT(detectAudioFormat(id3Bad, 10), AFF_unknown);

	const uint8_t mp3Mpeg1[4] = { 0xFFu, 0xFBu, 0x90u, 0x00u };
	const uint8_t mp3Mpeg2[4] = { 0xFFu, 0xF3u, 0x40u, 0xC4u };
	const uint8_t mp3BadSync[4] = { 0xFFu, 0xFFu, 0xFFu, 0xFFu };
	const uint8_t mp3BadLayer[4] = { 0xFFu, 0xFCu, 0x90u, 0x00u }; // Layer II
	const uint8_t mp3BadBitrate[4] = { 0xFFu, 0xFBu, 0xF0u, 0x00u };
	const uint8_t mp3BadRate[4] = { 0xFFu, 0xFBu, 0x9Cu, 0x00u };
	const uint8_t mp3BadEmphasis[4] = { 0xFFu, 0xFBu, 0x90u, 0x02u };
	CHECK_EQ_INT(detectAudioFormat(mp3Mpeg1, 4), AFF_mp3);
	CHECK_EQ_INT(detectAudioFormat(mp3Mpeg2, 4), AFF_mp3);
	CHECK_EQ_INT(detectAudioFormat(mp3BadSync, 4), AFF_unknown);
	CHECK_EQ_INT(detectAudioFormat(mp3BadLayer, 4), AFF_unknown);
	CHECK_EQ_INT(detectAudioFormat(mp3BadBitrate, 4), AFF_unknown);
	CHECK_EQ_INT(detectAudioFormat(mp3BadRate, 4), AFF_unknown);
	CHECK_EQ_INT(detectAudioFormat(mp3BadEmphasis, 4), AFF_unknown);

	CHECK(std::strcmp(audioFileFormatName(AFF_wav), "WAV") == 0);
	CHECK(std::strcmp(audioFileFormatName(AFF_ogg), "OGG") == 0);
	CHECK(std::strcmp(audioFileFormatName(AFF_mp3), "MP3") == 0);
	CHECK(std::strcmp(audioFileFormatName(AFF_bink), "BINK") == 0);
	CHECK(std::strcmp(audioFileFormatName(AFF_unknown), "Unknown") == 0);
	CHECK(std::strcmp(decodeStatusName(DS_ok), "ok") == 0);
}

void testPcmWavFormats()
{
	// 8-bit unsigned mono
	{
		std::vector<uint8_t> data;
		data.push_back(0u);
		data.push_back(128u);
		data.push_back(255u);
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_PCM, 1u, 22050u, 1u, 8u));
		appendChunk(chunks, "data", data);
		const std::vector<uint8_t> wav = buildRiffWave(chunks);

		DecodedAudioBuffer out;
		CHECK_EQ_INT(decodeAudio(&wav[0], wav.size(), out), DS_ok);
		CHECK(out.isValid());
		CHECK_EQ_INT(out.sourceFormat, AFF_wav);
		CHECK_EQ_INT(out.sourceAudioTag, WAV_FORMAT_PCM);
		CHECK_EQ_INT(out.sourceBitsPerSample, 8);
		CHECK_EQ_INT(out.channels, 1);
		CHECK_EQ_INT(out.sampleRateHz, 22050);
		CHECK_EQ_INT(out.frameCount, 3);
		CHECK_EQ_INT(out.samples[0], -32768);
		CHECK_EQ_INT(out.samples[1], 0);
		CHECK_EQ_INT(out.samples[2], 32512);

		SampleBufferDesc desc;
		CHECK(out.toSampleBufferDesc(desc));
		CHECK(desc.data == &out.samples[0]);
		CHECK_EQ_INT(desc.byteSize, 6);
		CHECK_EQ_INT(desc.sampleRateHz, 22050);
		CHECK_EQ_INT(desc.format, SF_mono16);
	}

	// 16-bit signed LE stereo + odd JUNK chunk + data before fmt + trailing garbage
	{
		std::vector<uint8_t> data;
		appendI16LE(data, -32768);
		appendI16LE(data, 32767);
		appendI16LE(data, -1);
		appendI16LE(data, 12345);

		std::vector<uint8_t> junk;
		junk.push_back('x');
		junk.push_back('y');
		junk.push_back('z'); // odd size => requires pad byte

		std::vector<uint8_t> chunks;
		appendChunk(chunks, "data", data);
		appendChunk(chunks, "JUNK", junk);
		appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_PCM, 2u, 48000u, 4u, 16u));

		std::vector<uint8_t> wav = buildRiffWave(chunks);
		wav.push_back(0xDEu); // trailing byte past declared RIFF size
		wav.push_back(0xADu);

		DecodedAudioBuffer out;
		CHECK_EQ_INT(decodeAudio(&wav[0], wav.size(), out), DS_ok);
		CHECK_EQ_INT(out.channels, 2);
		CHECK_EQ_INT(out.sampleRateHz, 48000);
		CHECK_EQ_INT(out.frameCount, 2);
		CHECK_EQ_INT(out.samples[0], -32768);
		CHECK_EQ_INT(out.samples[1], 32767);
		CHECK_EQ_INT(out.samples[2], -1);
		CHECK_EQ_INT(out.samples[3], 12345);

		SampleBufferDesc desc;
		CHECK(out.toSampleBufferDesc(desc));
		CHECK_EQ_INT(desc.format, SF_stereo16);
		CHECK_EQ_INT(desc.byteSize, 8);
	}

	// 24-bit signed LE mono
	{
		std::vector<uint8_t> data;
		appendU24LE(data, 0x800000u); // -8388608 => -32768
		appendU24LE(data, 0x000000u); // 0 => 0
		appendU24LE(data, 0x7FFFFFu); // +8388607 => +32767
		appendU24LE(data, 0xFFFFFFu); // -1 => -1
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_PCM, 1u, 44100u, 3u, 24u));
		appendChunk(chunks, "data", data);
		const std::vector<uint8_t> wav = buildRiffWave(chunks);

		DecodedAudioBuffer out;
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_ok);
		CHECK_EQ_INT(out.sourceBitsPerSample, 24);
		CHECK_EQ_INT(out.frameCount, 4);
		CHECK_EQ_INT(out.samples[0], -32768);
		CHECK_EQ_INT(out.samples[1], 0);
		CHECK_EQ_INT(out.samples[2], 32767);
		CHECK_EQ_INT(out.samples[3], -1);
	}

	// 32-bit signed LE stereo
	{
		std::vector<uint8_t> data;
		appendU32LE(data, 0x80000000u);
		appendU32LE(data, 0x7FFFFFFFu);
		appendU32LE(data, 0x00000000u);
		appendU32LE(data, 0xFFFFFFFFu);
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_PCM, 2u, 44100u, 8u, 32u));
		appendChunk(chunks, "data", data);
		const std::vector<uint8_t> wav = buildRiffWave(chunks);

		DecodedAudioBuffer out;
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_ok);
		CHECK_EQ_INT(out.sourceBitsPerSample, 32);
		CHECK_EQ_INT(out.frameCount, 2);
		CHECK_EQ_INT(out.samples[0], -32768);
		CHECK_EQ_INT(out.samples[1], 32767);
		CHECK_EQ_INT(out.samples[2], 0);
		CHECK_EQ_INT(out.samples[3], -1);
	}

	// Empty data chunk
	{
		std::vector<uint8_t> data;
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_PCM, 1u, 48000u, 2u, 16u));
		appendChunk(chunks, "data", data);
		const std::vector<uint8_t> wav = buildRiffWave(chunks);

		DecodedAudioBuffer out;
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_ok);
		CHECK(out.isValid());
		CHECK_EQ_INT(out.frameCount, 0);
		SampleBufferDesc desc;
		CHECK(!out.toSampleBufferDesc(desc));
	}
}

void testIeeeFloat32Wav()
{
	std::vector<uint8_t> data;
	appendF32LE(data, 0.0f);
	appendF32LE(data, -0.0f);
	appendF32LE(data, 0.5f);
	appendF32LE(data, -0.5f);
	appendF32LE(data, 1.0f);
	appendF32LE(data, -1.0f);
	appendF32LE(data, 2.5f);
	appendF32LE(data, -2.5f);
	appendU32LE(data, 0x7FC00000u); // +qNaN
	appendU32LE(data, 0xFFC00000u); // -qNaN
	appendU32LE(data, 0x7F800000u); // +Inf
	appendU32LE(data, 0xFF800000u); // -Inf

	std::vector<uint8_t> chunks;
	appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_IEEE_FLOAT, 2u, 48000u, 8u, 32u));
	appendChunk(chunks, "data", data);
	const std::vector<uint8_t> wav = buildRiffWave(chunks);

	DecodedAudioBuffer out;
	CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_ok);
	CHECK_EQ_INT(out.sourceAudioTag, WAV_FORMAT_IEEE_FLOAT);
	CHECK_EQ_INT(out.frameCount, 6);
	CHECK_EQ_INT(out.samples[0], 0);
	CHECK_EQ_INT(out.samples[1], 0);
	CHECK_EQ_INT(out.samples[2], 16384);
	CHECK_EQ_INT(out.samples[3], -16384);
	CHECK_EQ_INT(out.samples[4], 32767);
	CHECK_EQ_INT(out.samples[5], -32768);
	CHECK_EQ_INT(out.samples[6], 32767);
	CHECK_EQ_INT(out.samples[7], -32768);
	CHECK_EQ_INT(out.samples[8], 0);
	CHECK_EQ_INT(out.samples[9], 0);
	CHECK_EQ_INT(out.samples[10], 32767);
	CHECK_EQ_INT(out.samples[11], -32768);
}

void testExtensibleWav()
{
	// Extensible 24-in-32 PCM stereo
	{
		std::vector<uint8_t> data;
		appendU32LE(data, 0x40000000u);
		appendU32LE(data, 0xC0000000u);
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildExtensibleFmt(2u, 48000u, 8u, 32u, 24u, WAV_FORMAT_PCM));
		appendChunk(chunks, "data", data);
		const std::vector<uint8_t> wav = buildRiffWave(chunks);

		DecodedAudioBuffer out;
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_ok);
		CHECK_EQ_INT(out.sourceAudioTag, WAV_FORMAT_PCM);
		CHECK_EQ_INT(out.samples[0], 16384);
		CHECK_EQ_INT(out.samples[1], -16384);
	}

	// Extensible IEEE Float32 mono
	{
		std::vector<uint8_t> data;
		appendF32LE(data, 0.25f);
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildExtensibleFmt(1u, 44100u, 4u, 32u, 32u, WAV_FORMAT_IEEE_FLOAT));
		appendChunk(chunks, "data", data);
		const std::vector<uint8_t> wav = buildRiffWave(chunks);

		DecodedAudioBuffer out;
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_ok);
		CHECK_EQ_INT(out.sourceAudioTag, WAV_FORMAT_IEEE_FLOAT);
		CHECK_EQ_INT(out.samples[0], 8192);
	}

	// Unknown SubFormat GUID
	{
		std::vector<uint8_t> data;
		appendU16LE(data, 0u);
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildExtensibleFmt(1u, 44100u, 2u, 16u, 16u, 0xDEADBEEFu));
		appendChunk(chunks, "data", data);
		const std::vector<uint8_t> wav = buildRiffWave(chunks);

		DecodedAudioBuffer out;
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_unsupportedCodec);
	}

	// Invalid wValidBitsPerSample > bitsPerSample
	{
		std::vector<uint8_t> data;
		appendU16LE(data, 0u);
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildExtensibleFmt(1u, 44100u, 2u, 16u, 24u, WAV_FORMAT_PCM));
		appendChunk(chunks, "data", data);
		const std::vector<uint8_t> wav = buildRiffWave(chunks);

		DecodedAudioBuffer out;
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_malformedHeader);
	}
}

void testImaAdpcmWav()
{
	// Mono multi-block with fact trimming
	{
		std::vector<int16_t> pcm;
		for (int i = 0; i < 600; ++i)
		{
			const double s = std::sin(static_cast<double>(i) * 0.12) * 20000.0;
			pcm.push_back(static_cast<int16_t>(s));
		}

		std::vector<int16_t> expected;
		const std::vector<uint8_t> wav = encodeImaAdpcmWav(pcm, 1u, 22050u, 256u, true, expected);

		DecodedAudioBuffer out;
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_ok);
		CHECK(out.isValid());
		CHECK_EQ_INT(out.sourceAudioTag, WAV_FORMAT_IMA_ADPCM);
		CHECK_EQ_INT(out.sourceBitsPerSample, 4);
		CHECK_EQ_INT(out.channels, 1);
		CHECK_EQ_INT(out.frameCount, 600);
		CHECK_EQ_INT(out.samples.size(), expected.size());
		bool exactMatch = true;
		for (size_t i = 0; i < expected.size(); ++i)
		{
			if (out.samples[i] != expected[i])
			{
				exactMatch = false;
				break;
			}
		}
		CHECK(exactMatch);
	}

	// Stereo multi-block without fact (full padded blocks)
	{
		std::vector<int16_t> pcm;
		for (int i = 0; i < 300; ++i)
		{
			const double l = std::sin(static_cast<double>(i) * 0.10) * 18000.0;
			const double r = std::cos(static_cast<double>(i) * 0.07) * 15000.0;
			pcm.push_back(static_cast<int16_t>(l));
			pcm.push_back(static_cast<int16_t>(r));
		}

		std::vector<int16_t> expected;
		const std::vector<uint8_t> wav = encodeImaAdpcmWav(pcm, 2u, 44100u, 128u, false, expected);

		DecodedAudioBuffer out;
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_ok);
		CHECK(out.isValid());
		CHECK_EQ_INT(out.channels, 2);
		CHECK_EQ_INT(out.frameCount, expected.size() / 2u);
		bool exactMatch = true;
		for (size_t i = 0; i < expected.size(); ++i)
		{
			if (out.samples[i] != expected[i])
			{
				exactMatch = false;
				break;
			}
		}
		CHECK(exactMatch);
	}

	// Out-of-range stepIndex (255) clamped safely to 88
	{
		std::vector<uint8_t> data;
		appendI16LE(data, 100);
		appendU8(data, 255u); // out of range
		appendU8(data, 0u);
		for (int i = 0; i < 4; ++i)
			appendU8(data, 0x7Fu);

		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_IMA_ADPCM, 1u, 22050u, 8u, 4u));
		appendChunk(chunks, "data", data);
		const std::vector<uint8_t> wav = buildRiffWave(chunks);

		DecodedAudioBuffer out;
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_ok);
		CHECK_EQ_INT(out.frameCount, 9);
		CHECK_EQ_INT(out.samples[0], 100);
	}

	// Extensible IMA-ADPCM mono
	{
		std::vector<uint8_t> data;
		appendI16LE(data, -500);
		appendU8(data, 0u);
		appendU8(data, 0u);
		for (int i = 0; i < 4; ++i)
			appendU8(data, 0x00u);

		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildExtensibleFmt(1u, 22050u, 8u, 4u, 9u, WAV_FORMAT_IMA_ADPCM));
		appendChunk(chunks, "data", data);
		const std::vector<uint8_t> wav = buildRiffWave(chunks);

		DecodedAudioBuffer out;
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_ok);
		CHECK_EQ_INT(out.sourceAudioTag, WAV_FORMAT_IMA_ADPCM);
		CHECK_EQ_INT(out.frameCount, 9);
		CHECK_EQ_INT(out.samples[0], -500);
	}
}

void testMalformedAndBoundsChecking()
{
	DecodedAudioBuffer out;

	// Null / empty / tiny
	CHECK_EQ_INT(decodeAudio(NULL, 0, out), DS_invalidArgument);
	CHECK_EQ_INT(decodeWav(NULL, 100, out), DS_invalidArgument);
	CHECK_EQ_INT(decodeWav("RIFF", 4, out), DS_truncatedData);

	// riffSize < 4
	{
		const uint8_t bad[12] = { 'R','I','F','F', 3,0,0,0, 'W','A','V','E' };
		CHECK_EQ_INT(decodeWav(bad, sizeof(bad), out), DS_malformedHeader);
	}

	// riffSize = 0xFFFFFFFF (truncated or overflow)
	{
		const uint8_t bad[12] = { 'R','I','F','F', 0xFF,0xFF,0xFF,0xFF, 'W','A','V','E' };
		const DecodeStatus st = decodeWav(bad, sizeof(bad), out);
		CHECK(st == DS_truncatedData || st == DS_integerOverflow);
	}

	// Chunk size exceeds container
	{
		std::vector<uint8_t> wav;
		appendFourCC(wav, "RIFF");
		appendU32LE(wav, 12u);
		appendFourCC(wav, "WAVE");
		appendFourCC(wav, "fmt ");
		appendU32LE(wav, 0xFFFFFFFFu);
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_truncatedData);
	}

	// Unsupported channel count (0 and 3)
	{
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_PCM, 3u, 44100u, 6u, 16u));
		appendChunk(chunks, "data", std::vector<uint8_t>(6, 0));
		const std::vector<uint8_t> wav = buildRiffWave(chunks);
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_unsupportedChannelCount);
	}

	// Sample rate 0
	{
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_PCM, 1u, 0u, 2u, 16u));
		appendChunk(chunks, "data", std::vector<uint8_t>(2, 0));
		const std::vector<uint8_t> wav = buildRiffWave(chunks);
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_malformedHeader);
	}

	// Unsupported bit depth (12-bit PCM, 64-bit float)
	{
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_PCM, 1u, 44100u, 2u, 12u));
		appendChunk(chunks, "data", std::vector<uint8_t>(2, 0));
		const std::vector<uint8_t> wav = buildRiffWave(chunks);
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_unsupportedBitDepth);
	}
	{
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_IEEE_FLOAT, 1u, 44100u, 8u, 64u));
		appendChunk(chunks, "data", std::vector<uint8_t>(8, 0));
		const std::vector<uint8_t> wav = buildRiffWave(chunks);
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_unsupportedBitDepth);
	}

	// Mismatched blockAlign
	{
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_PCM, 2u, 44100u, 2u, 16u));
		appendChunk(chunks, "data", std::vector<uint8_t>(4, 0));
		const std::vector<uint8_t> wav = buildRiffWave(chunks);
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_malformedHeader);
	}

	// Partial trailing PCM frame
	{
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_PCM, 2u, 44100u, 4u, 16u));
		appendChunk(chunks, "data", std::vector<uint8_t>(6, 0));
		const std::vector<uint8_t> wav = buildRiffWave(chunks);
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_truncatedData);
	}

	// Duplicate fmt chunk
	{
		const std::vector<uint8_t> fmt = buildBasicFmt(WAV_FORMAT_PCM, 1u, 44100u, 2u, 16u);
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", fmt);
		appendChunk(chunks, "fmt ", fmt);
		appendChunk(chunks, "data", std::vector<uint8_t>(2, 0));
		const std::vector<uint8_t> wav = buildRiffWave(chunks);
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_malformedHeader);
	}

	// Missing data chunk
	{
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_PCM, 1u, 44100u, 2u, 16u));
		const std::vector<uint8_t> wav = buildRiffWave(chunks);
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_malformedHeader);
	}

	// Missing fmt chunk
	{
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "data", std::vector<uint8_t>(4, 0));
		const std::vector<uint8_t> wav = buildRiffWave(chunks);
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_malformedHeader);
	}

	// maxOutputFrames limit
	{
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_PCM, 1u, 44100u, 2u, 16u));
		appendChunk(chunks, "data", std::vector<uint8_t>(20, 0));
		const std::vector<uint8_t> wav = buildRiffWave(chunks);
		DecodeOptions opts;
		opts.maxOutputFrames = 5u;
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out, opts), DS_outputLimitExceeded);
	}

	// Invalid stereo IMA-ADPCM blockAlign (not multiple of 8 after header)
	{
		std::vector<uint8_t> chunks;
		appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_IMA_ADPCM, 2u, 22050u, 12u, 4u));
		appendChunk(chunks, "data", std::vector<uint8_t>(12, 0));
		const std::vector<uint8_t> wav = buildRiffWave(chunks);
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_malformedHeader);
	}

	// Byte-by-byte truncation sweep of a valid stereo IMA-ADPCM WAV
	{
		std::vector<int16_t> pcm(100 * 2, 1234);
		std::vector<int16_t> expected;
		const std::vector<uint8_t> wav = encodeImaAdpcmWav(pcm, 2u, 44100u, 128u, true, expected);
		for (size_t len = 0u; len < wav.size(); ++len)
		{
			CHECK(decodeWav(&wav[0], len, out) != DS_ok);
			CHECK(!out.isValid());
		}
		CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_ok);
	}
}

struct MockDecoderState
{
	int calls;
	AudioFileFormat lastFormat;
	bool returnInvalid;
	DecodeStatus returnStatus;
};

DecodeStatus mockExternalDecoder(
	AudioFileFormat       format,
	const void *          /*data*/,
	size_t                /*byteSize*/,
	const DecodeOptions & /*options*/,
	DecodedAudioBuffer &  outBuffer,
	void *                userData)
{
	MockDecoderState * st = static_cast<MockDecoderState *>(userData);
	++st->calls;
	st->lastFormat = format;
	if (st->returnStatus != DS_ok)
		return st->returnStatus;

	if (st->returnInvalid)
	{
		// Deliberately leave mismatched sample count
		outBuffer.channels = 1u;
		outBuffer.sampleRateHz = 44100u;
		outBuffer.frameCount = 4u;
		outBuffer.samples.resize(2u);
		return DS_ok;
	}

	outBuffer.channels = 2u;
	outBuffer.sampleRateHz = 48000u;
	outBuffer.frameCount = 2u;
	outBuffer.samples.resize(4u);
	outBuffer.samples[0] = 100;
	outBuffer.samples[1] = -100;
	outBuffer.samples[2] = 200;
	outBuffer.samples[3] = -200;
	return DS_ok;
}

void testExternalDecoderRegistry()
{
	clearExternalDecoders();

	const uint8_t oggData[4] = { 'O','g','g','S' };
	const uint8_t mp3Data[4] = { 0xFFu, 0xFBu, 0x90u, 0x00u };
	const uint8_t bikData[4] = { 'B','I','K','i' };

	DecodedAudioBuffer out;
	CHECK(!hasExternalDecoder(AFF_ogg));
	CHECK_EQ_INT(decodeAudio(oggData, 4, out), DS_noDecoderRegistered);
	CHECK_EQ_INT(decodeAudio(mp3Data, 4, out), DS_noDecoderRegistered);
	CHECK_EQ_INT(decodeAudio(bikData, 4, out), DS_noDecoderRegistered);

	// Invalid registrations rejected
	CHECK(!registerExternalDecoder(AFF_unknown, mockExternalDecoder, NULL));
	CHECK(!registerExternalDecoder(AFF_count, mockExternalDecoder, NULL));
	CHECK(!registerExternalDecoder(AFF_ogg, NULL, NULL));

	MockDecoderState st;
	st.calls = 0;
	st.lastFormat = AFF_unknown;
	st.returnInvalid = false;
	st.returnStatus = DS_ok;

	CHECK(registerExternalDecoder(AFF_ogg, mockExternalDecoder, &st));
	CHECK(hasExternalDecoder(AFF_ogg));
	CHECK_EQ_INT(decodeAudio(oggData, 4, out), DS_ok);
	CHECK_EQ_INT(st.calls, 1);
	CHECK_EQ_INT(st.lastFormat, AFF_ogg);
	CHECK_EQ_INT(out.sourceFormat, AFF_ogg);
	CHECK_EQ_INT(out.frameCount, 2);

	SampleBufferDesc desc;
	CHECK(out.toSampleBufferDesc(desc));
	CHECK_EQ_INT(desc.format, SF_stereo16);
	CHECK_EQ_INT(desc.byteSize, 8);

	// Invalid output from external decoder is rejected & cleared
	st.returnInvalid = true;
	CHECK_EQ_INT(decodeAudio(oggData, 4, out), DS_externalDecoderFailed);
	CHECK(!out.isValid());

	// WAV override affects decodeAudio, while decodeWav still uses built-in
	st.returnInvalid = false;
	CHECK(registerExternalDecoder(AFF_wav, mockExternalDecoder, &st));
	std::vector<uint8_t> chunks;
	appendChunk(chunks, "fmt ", buildBasicFmt(WAV_FORMAT_PCM, 1u, 22050u, 2u, 16u));
	std::vector<uint8_t> pcm;
	appendI16LE(pcm, 777);
	appendChunk(chunks, "data", pcm);
	const std::vector<uint8_t> wav = buildRiffWave(chunks);

	CHECK_EQ_INT(decodeAudio(&wav[0], wav.size(), out), DS_ok);
	CHECK_EQ_INT(out.frameCount, 2);
	CHECK_EQ_INT(out.samples[0], 100);

	CHECK_EQ_INT(decodeWav(&wav[0], wav.size(), out), DS_ok);
	CHECK_EQ_INT(out.frameCount, 1);
	CHECK_EQ_INT(out.samples[0], 777);

	unregisterExternalDecoder(AFF_ogg);
	CHECK(!hasExternalDecoder(AFF_ogg));
	clearExternalDecoders();
	CHECK(!hasExternalDecoder(AFF_wav));
}

void testDurationHelper()
{
	DecodedAudioBuffer buf;
	buf.channels = 1u;
	buf.sampleRateHz = 48000u;
	buf.frameCount = 48000u + 24000u;
	buf.samples.resize(buf.frameCount, 0);
	CHECK_EQ_INT(buf.durationMicroseconds(), 1500000);
}

} // anonymous namespace

int main()
{
	testFormatSniffing();
	testPcmWavFormats();
	testIeeeFloat32Wav();
	testExtensibleWav();
	testImaAdpcmWav();
	testMalformedAndBoundsChecking();
	testExternalDecoderRegistry();
	testDurationHelper();

	std::printf("AudioCodecDecoder tests: %d run, %d failed\n", g_testsRun, g_testsFailed);
	return (g_testsFailed == 0) ? 0 : 1;
}
