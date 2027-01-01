// ======================================================================
//
// AudioNextGenBackend.h
//
// Native x64 OpenAL Soft + optional Steam Audio backend foundation.
// Drop-in replacement seam for the legacy 32-bit miles-bridge audio path.
//
// Strict VS2013 (v120) / C++11 compatible.
// All third-party runtime libraries (OpenAL Soft, Steam Audio phonon.dll)
// are loaded dynamically via LoadLibrary/GetProcAddress (dlopen on POSIX)
// so this module never introduces hard import-library link failures.
//
// ======================================================================

#ifndef INCLUDED_AudioNextGenBackend_H
#define INCLUDED_AudioNextGenBackend_H

#include <stdint.h>
#include <stddef.h>
#include <vector>

namespace swg
{
namespace nextgen
{
namespace audio
{

// ----------------------------------------------------------------------
// Basic math types (SWG coordinate convention: left-handed, Y-up, +Z fwd)
// ----------------------------------------------------------------------

struct Vec3
{
	float x;
	float y;
	float z;

	Vec3() : x(0.0f), y(0.0f), z(0.0f) {}
	Vec3(float ix, float iy, float iz) : x(ix), y(iy), z(iz) {}
};

// ----------------------------------------------------------------------
// Matches SWG Audio::SoundCategory (clientAudio/src/win32/Audio.h)
// ----------------------------------------------------------------------

enum SoundCategory
{
	SC_ambient = 0,
	SC_explosion,
	SC_item,
	SC_movement,
	SC_userInterface,
	SC_vehicle,
	SC_vocalization,
	SC_weapon,
	SC_backGroundMusic,
	SC_playerMusic,
	SC_machine,
	SC_installation,
	SC_combatMusic,
	SC_voiceover,
	SC_bufferedSound,
	SC_bufferedMusic,
	SC_count
};

// ----------------------------------------------------------------------
// Matches SWG Audio::RoomType (clientAudio/src/win32/Audio.h)
// Driven by interior.iff / InteriorEnvironmentBlockManager CD_roomType
// ----------------------------------------------------------------------

enum RoomType
{
	RT_alley = 0,
	RT_arena,
	RT_auditorium,
	RT_bathRoom,
	RT_carpetedHallway,
	RT_cave,
	RT_city,
	RT_concertHall,
	RT_dizzy,
	RT_drugged,
	RT_forest,
	RT_generic,
	RT_hallway,
	RT_hangar,
	RT_livingRoom,
	RT_mountains,
	RT_paddedCell,
	RT_parkingLot,
	RT_plain,
	RT_psychotic,
	RT_quarry,
	RT_room,
	RT_sewerPipe,
	RT_stoneCorridor,
	RT_stoneRoom,
	RT_underWater,
	RT_notSupported
};

// ----------------------------------------------------------------------
// PCM sample descriptor for decoded buffer uploads (miles-bridge seam)
// ----------------------------------------------------------------------

enum SampleFormat
{
	SF_mono8 = 0,
	SF_mono16,
	SF_monoFloat32,
	SF_stereo8,
	SF_stereo16,
	SF_stereoFloat32
};

struct SampleBufferDesc
{
	const void *  data;
	uint32_t      byteSize;
	uint32_t      sampleRateHz;
	SampleFormat  format;
};

// ----------------------------------------------------------------------
// EAX Reverb parameters mapped to OpenAL EFX AL_EFFECT_EAXREVERB
// ----------------------------------------------------------------------

struct EaxReverbPreset
{
	float density;
	float diffusion;
	float gain;
	float gainHF;
	float gainLF;
	float decayTime;
	float decayHFRatio;
	float decayLFRatio;
	float reflectionsGain;
	float reflectionsDelay;
	float lateReverbGain;
	float lateReverbDelay;
	float echoTime;
	float echoDepth;
	float modulationTime;
	float modulationDepth;
	float airAbsorptionGainHF;
	float hfReference;
	float lfReference;
	float roomRolloffFactor;
	int   decayHFLimit;
};

// ----------------------------------------------------------------------
// Geometric occlusion / obstruction ray-cast seam (.pob / CollisionWorld)
// ----------------------------------------------------------------------

struct OcclusionRayHit
{
	int   hitCount;             // Number of solid portals/walls crossed between source and listener
	float cumulativeThickness;  // Estimated total wall thickness in meters
	float averageAbsorption;    // [0..1] 0=glass/thin wood, 1=thick duracrete/metal
	bool  directLineBlocked;    // True if direct line of sight is occluded
	bool  portalPathBlocked;    // True if no open .pob portal connects source cell to listener cell
};

// Callback provided by Wave 2+ clientAudio / CollisionWorld / .pob portal graph.
// Should fill outHit and return true if the query was valid.
typedef bool (*OcclusionRayCastFn)(
	const Vec3 &      listenerPos,
	const Vec3 &      sourcePos,
	void *            userData,
	OcclusionRayHit & outHit);

// ----------------------------------------------------------------------
// Water proximity ambience seam (replaces commented-out computeWaterVolume)
// ----------------------------------------------------------------------

struct WaterQueryResult
{
	bool  valid;
	float localWaterFraction;   // [0..1] fraction of nearby terrain chunks containing water (e.g. 5x5 grid)
	float distanceToShore;      // Meters to nearest water edge (0 if inside/over water)
	float waterSurfaceHeight;   // World Y of water plane at listener XZ
	bool  listenerSubmerged;    // True when listener Y < waterSurfaceHeight
};

typedef WaterQueryResult (*WaterQueryFn)(const Vec3 & listenerPos, void * userData);

struct WaterAmbienceState
{
	float waterAmbienceVolume;  // Smoothed [0..1] gain for shore/water ambience loop
	float submersionFactor;     // Smoothed [0..1] underwater factor
	float recommendedLowpassHz; // Lowpass cutoff Hz (20000 above water, ~550-900 underwater)
	bool  underwaterActive;
};

// ----------------------------------------------------------------------
// Sidechain ducking rule (e.g. SC_voiceover ducks music/ambient)
// ----------------------------------------------------------------------

struct SidechainRule
{
	SoundCategory triggerCategory;
	SoundCategory targetCategory;
	float         duckGain;        // Multiplier applied while trigger active [0..1]
	float         attackSeconds;   // Fade-down time
	float         releaseSeconds;  // Fade-up time
};

// ----------------------------------------------------------------------
// Audio LOD evaluator (distance + priority-based voice budget tiering)
// ----------------------------------------------------------------------

enum AudioLodTier
{
	ALT_full = 0,     // Full fidelity (normal updates including occlusion ray-casts)
	ALT_reduced,      // Reduced fidelity (distance/budget tier; skips occlusion ray-casts)
	ALT_culled        // Culled (exceeds cull distance or voice budget for priority)
};

struct AudioLodConfig
{
	bool     enabled;              // Default: false (disabled => always ALT_full)
	float    fullDistanceMeters;   // Distance <= this => ALT_full candidate (default: 25.0f)
	float    cullDistanceMeters;   // Distance >  this => ALT_culled candidate (default: 100.0f)
	uint32_t maxFullVoices;        // Voice budget for ALT_full tier (default: 32u)
	uint32_t maxReducedVoices;     // Additional voice budget for ALT_reduced tier (default: 64u)
	int32_t  highPriorityOverride; // Priority >= this resists distance/budget culling (default: 10)
	bool     exemptNon3d;          // Non-3D voices always remain ALT_full (default: true)

	AudioLodConfig();
};

struct AudioLodResult
{
	AudioLodTier tier;
	float        distanceMeters;   // Sanitized finite non-negative distance
	bool         budgetCulled;     // True if culled by voice budget rather than distance
	bool         priorityOverride; // True if highPriorityOverride prevented demotion/culling

	AudioLodResult();
};

// ----------------------------------------------------------------------
// Deterministic per-cue pitch / volume variation (seeded xorshift32)
// ----------------------------------------------------------------------

struct AudioVariationConfig
{
	bool     enabled;              // Default: false (exact 1.0f pitch, 0.0f dB / 1.0f gain)
	uint32_t seed;                 // Base seed for deterministic xorshift32 (default: 0x9E3779B9u)
	float    maxPitchVariation;    // Symmetric pitch factor range clamped to [0, 0.04] (+/-4%)
	float    maxVolumeDbVariation; // Symmetric volume dB range clamped to [0, 1.5] (+/-1.5 dB)

	AudioVariationConfig();
};

struct AudioCueVariation
{
	float pitchFactor; // Multiplier on voice pitch (exact 1.0f when disabled)
	float volumeDb;    // Volume offset in dB (exact 0.0f when disabled)
	float volumeGain;  // Linear gain multiplier = pow(10, volumeDb / 20) (exact 1.0f when disabled)

	AudioCueVariation();
};

// ----------------------------------------------------------------------
// Backend configuration
// ----------------------------------------------------------------------

struct AudioBackendConfig
{
	uint32_t             outputSampleRateHz;       // Default: 48000
	uint32_t             maxVoices;                // Default: 256
	bool                 enableHrtf;               // Request ALC_SOFT_HRTF binaural headphones
	bool                 enableEfxReverb;          // Enable AL_EFFECT_EAXREVERB aux sends
	bool                 enableSteamAudio;         // Attempt dynamic load of phonon.dll (ambisonics / convolution reverb)
	bool                 enableDoppler;            // Velocity-based Doppler from (pos - prevPos) / dt
	float                speedOfSound;             // m/s (default: 343.3f)
	float                dopplerFactor;            // Scale (default: 1.0f)
	float                dopplerMaxSpeed;          // Clamp speed m/s (default: 120.0f)
	float                teleportDistanceThreshold;// Ignore position delta above this (m) (default: 25.0f)
	float                reverbCrossfadeSeconds;   // Smooth interior roomType transition (default: 0.65f)
	const char *         openAlDllPath;            // Optional explicit DLL path (NULL => search default names)
	const char *         steamAudioDllPath;        // Optional explicit phonon.dll path (NULL => "phonon.dll")
	AudioLodConfig       lodConfig;                // Wave 5.1 audio LOD tiering (disabled by default)
	AudioVariationConfig variationConfig;          // Wave 5.1 deterministic pitch/vol variation (disabled by default)

	AudioBackendConfig();
};

// ----------------------------------------------------------------------
// Voice creation / playback descriptors
// ----------------------------------------------------------------------

typedef uint32_t BufferHandle;
typedef uint32_t VoiceHandle;

static const BufferHandle INVALID_BUFFER_HANDLE = 0u;
static const VoiceHandle  INVALID_VOICE_HANDLE  = 0u;

struct VoicePlayDesc
{
	BufferHandle  buffer;
	SoundCategory category;
	bool          is3d;
	bool          looping;
	float         gain;              // Linear [0..1]
	float         pitch;             // Ratio (1.0 = normal)
	float         minDistance;       // Full-volume radius (m)
	float         maxDistance;       // Cutoff/rolloff max radius (m)
	float         rolloffFactor;     // Distance attenuation rolloff
	int32_t       priority;          // Higher resists voice stealing
	Vec3          position;          // SWG world space (LH Y-up)
	bool          hasExplicitVelocity;
	Vec3          velocity;          // Optional explicit velocity (else derived from delta)

	VoicePlayDesc();
};

// ----------------------------------------------------------------------
// Telemetry snapshot for diagnostics / debug overlay
// ----------------------------------------------------------------------

struct AudioTelemetry
{
	bool     openAlLoaded;
	bool     hrtfActive;
	bool     efxActive;
	bool     float32FormatSupported;
	bool     steamAudioLoaded;
	bool     steamAudioAmbisonicsReady;
	bool     steamAudioConvolutionReady;
	uint32_t sampleRateHz;
	uint32_t maxVoices;
	uint32_t activeVoices;
	uint32_t stolenVoicesTotal;
	uint32_t lodCulledVoicesTotal;
	uint32_t lodReducedVoices;
	uint32_t loadedBuffers;
	RoomType activeRoomType;
	float    masterGain;
	float    waterAmbienceVolume;
	float    submersionFactor;
};

// ----------------------------------------------------------------------
// AudioNextGenBackend
// ----------------------------------------------------------------------

class AudioNextGenBackend
{
public:
	AudioNextGenBackend();
	~AudioNextGenBackend();

	// Lifecycle
	bool initialize(const AudioBackendConfig & config);
	void shutdown();
	bool isInitialized() const;

	// Per-frame update (dt in seconds). Updates Doppler, occlusion smoothing,
	// EAX reverb crossfade, category buses, sidechain ducking, water ambience,
	// and reclaims finished voices.
	void update(float dtSeconds);

	// Listener state (SWG left-handed Y-up; internally converted to OpenAL RH Y-up)
	void setListenerTransform(
		const Vec3 & position,
		const Vec3 & forward,
		const Vec3 & up,
		float        dtSeconds);

	// Global & per-category submix buses
	void  setMasterVolume(float linearGain);
	float getMasterVolume() const;
	void  setCategoryVolume(SoundCategory category, float linearGain);
	float getCategoryVolume(SoundCategory category) const;
	void  setCategoryMuted(SoundCategory category, bool muted);
	bool  isCategoryMuted(SoundCategory category) const;
	float getEffectiveCategoryGain(SoundCategory category) const;

	// Sidechain ducking rules
	void clearSidechainRules();
	void addSidechainRule(const SidechainRule & rule);
	void installDefaultSidechainRules();

	// Interior room reverb
	void     setRoomType(RoomType roomType);
	void     setRoomPreset(RoomType roomType, const EaxReverbPreset & customPreset);
	RoomType getRoomType() const;
	const EaxReverbPreset & getActiveEaxReverbPreset() const;
	static const EaxReverbPreset & getEaxReverbPreset(RoomType roomType);

	// Geometric occlusion / obstruction ray-cast hook (.pob / CollisionWorld)
	void setOcclusionCallback(OcclusionRayCastFn fn, void * userData);

	// Water proximity ambience hook (replaces commented-out computeWaterVolume)
	void setWaterQueryCallback(WaterQueryFn fn, void * userData);
	const WaterAmbienceState & getWaterAmbienceState() const;

	// Sample buffer management (miles-bridge seam)
	BufferHandle createBuffer(const SampleBufferDesc & desc);
	void         destroyBuffer(BufferHandle buffer);

	// Voice playback control
	VoiceHandle playVoice(const VoicePlayDesc & desc);
	void        stopVoice(VoiceHandle voice);
	void        pauseVoice(VoiceHandle voice, bool paused);
	bool        isVoicePlaying(VoiceHandle voice) const;
	void        setVoicePosition(VoiceHandle voice, const Vec3 & position);
	void        setVoiceVelocity(VoiceHandle voice, const Vec3 & velocity);
	void        setVoiceGain(VoiceHandle voice, float linearGain);
	void        setVoicePitch(VoiceHandle voice, float pitchRatio);
	void        setVoiceManualOcclusion(VoiceHandle voice, float occlusion, float obstruction);

	// Pure math helpers (public for unit testing)
	static Vec3  swgToOpenAl(const Vec3 & v);
	static Vec3  computeClampedDopplerVelocity(
		const Vec3 & currentPos,
		const Vec3 & prevPos,
		float        dtSeconds,
		float        teleportDistanceThreshold,
		float        maxSpeed);
	static float computeWaterVolumeFromChunkGrid(
		int   waterChunkCount,
		int   totalChunkCount,
		float distanceToShore,
		float fadeDistanceMeters);
	static AudioLodResult evaluateAudioLod(
		const AudioLodConfig & config,
		float                  distanceMeters,
		int32_t                priority,
		uint32_t               activeVoiceCount,
		bool                   is3d = true);
	static AudioCueVariation computeCueVariation(
		const AudioVariationConfig & config,
		uint32_t                     cueIndex);

	// Steam Audio integration hooks (active only when phonon.dll loads cleanly)
	bool isSteamAudioAvailable() const;
	void setSteamAudioHeadRotation(const Vec3 & forward, const Vec3 & up);
	void setSteamAudioSceneDirty(bool dirty);

	// Diagnostics
	AudioTelemetry getTelemetry() const;

private:
	// Non-copyable
	AudioNextGenBackend(const AudioNextGenBackend &);
	AudioNextGenBackend & operator=(const AudioNextGenBackend &);

	struct Impl;
	Impl * m_impl;
};

} // namespace audio
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_AudioNextGenBackend_H
