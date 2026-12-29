// ======================================================================
//
// AudioNextGenMilesBridge.h
//
// Standalone native x64 Miles-to-OpenAL bridge adapter replacing the
// legacy 32-bit miles-host.exe (CLIENT_MILES_DEV_FACADE) IPC facade.
//
// Kill-switch gated (enabled = false by default). When disabled, all
// operations are safe no-ops with zero backend/DLL side effects.
//
// Strict VS2013 Update 5 (v120) / C++11 compatible. Zero external SDKs.
//
// ======================================================================

#ifndef INCLUDED_AudioNextGenMilesBridge_H
#define INCLUDED_AudioNextGenMilesBridge_H

#include "../AudioNextGenBackend.h"

#include <stdint.h>
#include <stddef.h>
#include <vector>

namespace swg
{
namespace nextgen
{
namespace audio
{
namespace bridge
{

// ----------------------------------------------------------------------
// Generation-tagged opaque handles
//   Low  32 bits: slotIndex + 1 (1-based; 0 reserved for INVALID)
//   High 32 bits: generation    (1..0xFFFFFFFF; wraps skipping 0)
// ----------------------------------------------------------------------

typedef uint64_t MilesBufferHandle;
typedef uint64_t MilesVoiceHandle;

static const MilesBufferHandle INVALID_MILES_BUFFER_HANDLE = 0u;
static const MilesVoiceHandle  INVALID_MILES_VOICE_HANDLE  = 0u;

// ----------------------------------------------------------------------
// Bridge configuration (kill-switch defaults OFF)
// ----------------------------------------------------------------------

struct MilesBridgeConfig
{
	bool               enabled;                  // Kill-switch (default: false)
	RoomType           outdoorFallbackRoomType;  // Used when returning to world cell (default: RT_plain)
	bool               installDefaultSidechain;  // Install SWG voiceover/explosion ducking rules on init
	uint32_t           maxHandleTableSize;       // Hard cap on tracked handle slots (default: 4096)
	AudioBackendConfig backendConfig;            // Forwarded to AudioNextGenBackend::initialize

	MilesBridgeConfig();
};

// ----------------------------------------------------------------------
// Voice playback descriptor using generation-tagged bridge buffer handle
// ----------------------------------------------------------------------

struct MilesVoicePlayDesc
{
	MilesBufferHandle buffer;
	SoundCategory     category;
	bool              is3d;
	bool              looping;
	float             gain;                // Linear [0..4]
	float             pitch;               // Ratio [0.1..4.0]
	float             minDistance;         // Full-volume radius (m)
	float             maxDistance;         // Cutoff/rolloff max radius (m)
	float             rolloffFactor;       // Distance attenuation rolloff [0..10]
	int32_t           priority;            // Higher resists voice stealing
	Vec3              position;            // SWG world space (LH Y-up, +Z forward)
	bool              hasExplicitVelocity;
	Vec3              velocity;            // Optional explicit velocity (SWG LH Y-up)
	float             occlusion;           // Initial manual occlusion [0..1]
	float             obstruction;         // Initial manual obstruction [0..1]

	MilesVoicePlayDesc();
};

// ----------------------------------------------------------------------
// Diagnostics / telemetry snapshot
// ----------------------------------------------------------------------

struct MilesBridgeTelemetry
{
	bool           enabled;
	bool           initialized;
	uint32_t       liveVoiceHandles;
	uint32_t       liveBufferHandles;
	uint32_t       peakVoiceHandles;
	uint32_t       peakBufferHandles;
	uint32_t       invalidHandleRejects;
	uint32_t       staleVoiceRejects;
	uint32_t       reclaimedVoicesTotal;
	uint32_t       roomTransitionsTotal;
	RoomType       activeRoomType;
	RoomType       outdoorFallbackRoomType;
	bool           lastIsWorldCell;
	AudioTelemetry backendTelemetry;

	MilesBridgeTelemetry();
};

// ----------------------------------------------------------------------
// AudioNextGenMilesBridge
// ----------------------------------------------------------------------

class AudioNextGenMilesBridge
{
public:
	AudioNextGenMilesBridge();
	~AudioNextGenMilesBridge();

	// Lifecycle & kill-switch
	bool initialize(const MilesBridgeConfig & config);
	void shutdown();
	bool isInitialized() const;

	void setEnabled(bool enabled);
	bool isEnabled() const;
	bool isActive() const; // isEnabled() && isInitialized()

	// Per-frame tick (advances backend and reclaims finished voices)
	void update(float dtSeconds);

	// Listener transform (SWG Audio::alter() LH Y-up contract: +Z fwd, +Y up)
	bool setListener(
		const Vec3 & position,
		const Vec3 & forward,
		const Vec3 & up,
		float        dtSeconds);
	const Vec3 & getListenerPosition() const;
	const Vec3 & getListenerForward() const;
	const Vec3 & getListenerUp() const;

	// Sample buffer management (generation-tagged)
	MilesBufferHandle createBuffer(const SampleBufferDesc & desc);
	bool              destroyBuffer(MilesBufferHandle buffer);
	bool              isValidBuffer(MilesBufferHandle buffer) const;

	// Voice playback & lifecycle control (generation-tagged)
	MilesVoiceHandle playVoice(const MilesVoicePlayDesc & desc);
	MilesVoiceHandle playSound2d(
		MilesBufferHandle buffer,
		SoundCategory     category,
		float             gain = 1.0f,
		float             pitch = 1.0f,
		bool              looping = false,
		int32_t           priority = 0);
	MilesVoiceHandle playSound3d(
		MilesBufferHandle buffer,
		SoundCategory     category,
		const Vec3 &      position,
		float             gain = 1.0f,
		float             pitch = 1.0f,
		float             minDistance = 1.0f,
		float             maxDistance = 64.0f,
		float             rolloffFactor = 1.0f,
		bool              looping = false,
		int32_t           priority = 0);

	bool stopVoice(MilesVoiceHandle voice);
	void stopAllVoices();
	bool pauseVoice(MilesVoiceHandle voice, bool paused);
	bool isVoicePlaying(MilesVoiceHandle voice) const;
	bool isVoicePaused(MilesVoiceHandle voice) const;
	bool isValidVoice(MilesVoiceHandle voice) const;

	// Voice parameter updates (safe no-ops returning false on invalid/stale/non-finite)
	bool setVoicePosition(MilesVoiceHandle voice, const Vec3 & position);
	bool setVoiceVelocity(MilesVoiceHandle voice, const Vec3 & velocity);
	bool setVoiceVolume(MilesVoiceHandle voice, float linearGain);
	bool setVoicePitch(MilesVoiceHandle voice, float pitchRatio);
	bool setVoiceOcclusion(MilesVoiceHandle voice, float occlusion);
	bool setVoiceObstruction(MilesVoiceHandle voice, float obstruction);
	bool setVoiceManualOcclusion(MilesVoiceHandle voice, float occlusion, float obstruction);

	// Cell-change interior reverb transitions (interior.iff RoomType 1:1 + outdoor fallback)
	void     setOutdoorFallbackRoomType(RoomType roomType);
	RoomType getOutdoorFallbackRoomType() const;
	RoomType onCellRoomTypeChanged(int roomType, bool isWorldCell);
	RoomType getActiveRoomType() const;
	bool     isRoomTypeSupported() const;

	// Pure helper for mapping interior.iff RoomType + world-cell flag
	static RoomType resolveCellRoomType(int roomType, bool isWorldCell, RoomType outdoorFallback);

	// Global & per-category volume sync (SoundCategory 0..15)
	bool  setMasterVolume(float linearGain);
	float getMasterVolume() const;
	bool  setCategoryVolume(SoundCategory category, float linearGain);
	float getCategoryVolume(SoundCategory category) const;
	bool  setCategoryMuted(SoundCategory category, bool muted);
	bool  isCategoryMuted(SoundCategory category) const;
	float getEffectiveCategoryGain(SoundCategory category) const;
	void  syncAllCategoryVolumes(const float (&volumes)[SC_count]);

	// Direct backend access for callbacks (occlusion/water) & diagnostics
	AudioNextGenBackend &       getBackend();
	const AudioNextGenBackend & getBackend() const;
	MilesBridgeTelemetry        getTelemetry() const;

private:
	// Non-copyable
	AudioNextGenMilesBridge(const AudioNextGenMilesBridge &);
	AudioNextGenMilesBridge & operator=(const AudioNextGenMilesBridge &);

	struct BufferSlot
	{
		uint32_t     generation;
		bool         active;
		BufferHandle backendHandle;

		BufferSlot()
			: generation(1u)
			, active(false)
			, backendHandle(INVALID_BUFFER_HANDLE)
		{}
	};

	struct VoiceSlot
	{
		uint32_t          generation;
		bool              active;
		bool              paused;
		bool              is3d;
		VoiceHandle       backendHandle;
		MilesBufferHandle bufferHandle;
		float             gain;
		float             pitch;
		float             occlusion;
		float             obstruction;

		VoiceSlot()
			: generation(1u)
			, active(false)
			, paused(false)
			, is3d(false)
			, backendHandle(INVALID_VOICE_HANDLE)
			, bufferHandle(INVALID_MILES_BUFFER_HANDLE)
			, gain(1.0f)
			, pitch(1.0f)
			, occlusion(0.0f)
			, obstruction(0.0f)
		{}
	};

	static uint64_t packHandle(uint32_t slotIndex, uint32_t generation);
	static bool     unpackHandle(uint64_t handle, uint32_t & outSlotIndex, uint32_t & outGeneration);
	static uint32_t nextGeneration(uint32_t current);

	BufferSlot *       resolveBufferSlot(MilesBufferHandle handle);
	const BufferSlot * resolveBufferSlotConst(MilesBufferHandle handle) const;
	VoiceSlot *        resolveVoiceSlot(MilesVoiceHandle handle, bool countReject);
	const VoiceSlot *  resolveVoiceSlotConst(MilesVoiceHandle handle) const;
	void               releaseVoiceSlot(uint32_t slotIndex, bool stopBackend);
	void               releaseBufferSlot(uint32_t slotIndex, bool destroyBackend);
	void               reclaimFinishedVoices();
	void               pushCachedMixStateToBackend();

	AudioNextGenBackend     m_backend;
	MilesBridgeConfig       m_config;
	bool                    m_enabled;
	bool                    m_initialized;

	Vec3                    m_listenerPos;
	Vec3                    m_listenerFwd;
	Vec3                    m_listenerUp;

	float                   m_masterVolume;
	float                   m_categoryVolumes[SC_count];
	bool                    m_categoryMuted[SC_count];

	RoomType                m_outdoorFallbackRoomType;
	RoomType                m_activeRoomType;
	bool                    m_lastIsWorldCell;
	bool                    m_hasRoomTransition;

	std::vector<BufferSlot> m_bufferSlots;
	std::vector<uint32_t>   m_freeBufferSlots;
	std::vector<VoiceSlot>  m_voiceSlots;
	std::vector<uint32_t>   m_freeVoiceSlots;

	uint32_t                m_liveBufferHandles;
	uint32_t                m_liveVoiceHandles;
	uint32_t                m_peakBufferHandles;
	uint32_t                m_peakVoiceHandles;
	uint32_t                m_invalidHandleRejects;
	uint32_t                m_staleVoiceRejects;
	uint32_t                m_reclaimedVoicesTotal;
	uint32_t                m_roomTransitionsTotal;
};

} // namespace bridge
} // namespace audio
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_AudioNextGenMilesBridge_H
