// ======================================================================
//
// AudioCodecDecoder.h
//
// Standalone native x64 in-process audio decoder seam replacing legacy
// Miles Sound System codec loading (mssmp3.asi / mssogg.asi / WAV).
//
// Built-in pure-C++ WAV decoder supports:
//   - RIFF/WAVE PCM 8-bit unsigned
//   - RIFF/WAVE PCM 16-bit, 24-bit, 32-bit signed little-endian
//   - RIFF/WAVE IEEE float32 (NaN/Inf sanitized to finite PCM16)
//   - WAVE_FORMAT_EXTENSIBLE (PCM, IEEE float32, IMA-ADPCM SubFormat GUIDs)
//   - Mono and stereo IMA-ADPCM (DVI/Intel, 0x0011) with optional fact trimming
//
// Format sniffing and a pluggable external decoder callback registry allow
// dr_mp3 / stb_vorbis / FFmpeg decoders to attach cleanly with zero coupling.
//
// Strict VS2013 Update 5 (v120) / C++98 / C++11 compatible.
// Zero external SDK or OS dependencies.
//
// ======================================================================

#ifndef INCLUDED_AudioCodecDecoder_H
#define INCLUDED_AudioCodecDecoder_H

#include <stddef.h>
#include <stdint.h>
#include <vector>

#include "../AudioNextGenBackend.h"

namespace swg
{
namespace nextgen
{
namespace audio
{
namespace codec
{

// ----------------------------------------------------------------------
// Container / bitstream format identifiers
// ----------------------------------------------------------------------

enum AudioFileFormat
{
	AFF_unknown = 0,
	AFF_wav,
	AFF_ogg,
	AFF_mp3,
	AFF_bink,
	AFF_count
};

// WAV format tag constants mirrored from mmreg.h (zero OS header dependency)
static const uint16_t WAV_FORMAT_PCM        = 0x0001u;
static const uint16_t WAV_FORMAT_IEEE_FLOAT = 0x0003u;
static const uint16_t WAV_FORMAT_IMA_ADPCM  = 0x0011u;
static const uint16_t WAV_FORMAT_EXTENSIBLE = 0xFFFEu;

// Default safety limits guarding against malformed headers / OOM
static const uint32_t DEFAULT_MAX_OUTPUT_FRAMES   = 64u * 1024u * 1024u; // ~256 MiB stereo PCM16
static const uint32_t DEFAULT_MAX_SAMPLE_RATE_HZ  = 384000u;

// ----------------------------------------------------------------------
// Decoder status codes
// ----------------------------------------------------------------------

enum DecodeStatus
{
	DS_ok = 0,
	DS_invalidArgument,
	DS_unsupportedFormat,
	DS_noDecoderRegistered,
	DS_truncatedData,
	DS_malformedHeader,
	DS_integerOverflow,
	DS_unsupportedCodec,
	DS_unsupportedChannelCount,
	DS_unsupportedBitDepth,
	DS_outputLimitExceeded,
	DS_externalDecoderFailed
};

const char * audioFileFormatName(AudioFileFormat format);
const char * decodeStatusName(DecodeStatus status);

// ----------------------------------------------------------------------
// Decode safety options
// ----------------------------------------------------------------------

struct DecodeOptions
{
	uint32_t maxOutputFrames;  // 0 => DEFAULT_MAX_OUTPUT_FRAMES
	uint32_t maxSampleRateHz;  // 0 => DEFAULT_MAX_SAMPLE_RATE_HZ

	DecodeOptions();
};

// ----------------------------------------------------------------------
// Decoded interleaved PCM16 audio buffer ready for AudioNextGenBackend
// ----------------------------------------------------------------------

struct DecodedAudioBuffer
{
	std::vector<int16_t> samples;             // Interleaved PCM16 (frameCount * channels)
	uint32_t             sampleRateHz;        // Sample rate in Hz
	uint16_t             channels;            // 1 (mono) or 2 (stereo)
	uint32_t             frameCount;          // Number of sample frames
	AudioFileFormat      sourceFormat;        // Detected source format
	uint16_t             sourceAudioTag;      // Effective WAV format tag (0 if non-WAV)
	uint16_t             sourceBitsPerSample; // Source container bits per sample (0 if N/A)

	DecodedAudioBuffer();

	void     clear();
	bool     isValid() const;
	uint64_t durationMicroseconds() const;

	// Builds a zero-copy SampleBufferDesc (SF_mono16 or SF_stereo16) pointing
	// into this buffer's sample vector. Returns false if invalid, empty, or if
	// byteSize exceeds signed 32-bit ALsizei range (0x7FFFFFFF).
	// The returned desc.data remains valid until this object is mutated/destroyed.
	bool toSampleBufferDesc(SampleBufferDesc & outDesc) const;
};

// ----------------------------------------------------------------------
// Format sniffing
// ----------------------------------------------------------------------

// Inspects leading magic bytes / frame header to identify container format.
// Never reads past byteSize.
AudioFileFormat detectAudioFormat(const void * data, size_t byteSize);

// ----------------------------------------------------------------------
// Pluggable external decoder registry (dr_mp3 / stb_vorbis / FFmpeg seam)
//
// External decoders should fill outBuffer with clean interleaved PCM16
// (channels 1 or 2, sampleRateHz > 0, samples.size() == frameCount * channels)
// and return DS_ok on success.
//
// NOTE: Registration/unregistration should be performed during engine
// init/shutdown or externally synchronized with concurrent decodeAudio calls.
// ----------------------------------------------------------------------

typedef DecodeStatus (*ExternalDecoderFn)(
	AudioFileFormat       format,
	const void *          data,
	size_t                byteSize,
	const DecodeOptions & options,
	DecodedAudioBuffer &  outBuffer,
	void *                userData);

// Registers (or replaces) the decoder callback for a known format
// (AFF_wav, AFF_ogg, AFF_mp3, AFF_bink). Rejects AFF_unknown / AFF_count or NULL fn.
bool registerExternalDecoder(AudioFileFormat format, ExternalDecoderFn fn, void * userData);
void unregisterExternalDecoder(AudioFileFormat format);
void clearExternalDecoders();
bool hasExternalDecoder(AudioFileFormat format);

// ----------------------------------------------------------------------
// Decoding entry points
// ----------------------------------------------------------------------

// Built-in pure-C++ RIFF/WAVE decoder (bypasses external decoder registry).
DecodeStatus decodeWav(
	const void *          data,
	size_t                byteSize,
	DecodedAudioBuffer &  outBuffer,
	const DecodeOptions & options = DecodeOptions());

// Unified decode entry point:
//   1. Sniffs container format via detectAudioFormat().
//   2. If an external decoder is registered for that format, invokes it.
//   3. Otherwise, for AFF_wav uses the built-in decodeWav() implementation.
//   4. Otherwise, returns DS_noDecoderRegistered (or DS_unsupportedFormat).
DecodeStatus decodeAudio(
	const void *          data,
	size_t                byteSize,
	DecodedAudioBuffer &  outBuffer,
	const DecodeOptions & options = DecodeOptions());

} // namespace codec
} // namespace audio
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_AudioCodecDecoder_H
