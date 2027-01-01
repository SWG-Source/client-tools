// ======================================================================
//
// AudioNextGenMilesBridge.cpp
//
// Standalone native x64 Miles-to-OpenAL bridge adapter implementation.
// Strict VS2013 Update 5 (v120) / C++11 compatible. Zero external SDKs.
//
// ======================================================================

#include "AudioNextGenMilesBridge.h"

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
namespace bridge
{

namespace
{

inline bool isFinitef(float v)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return _finite(static_cast<double>(v)) != 0;
#else
	return std::isfinite(v) != 0;
#endif
}

inline bool isFiniteVec3(const Vec3 & v)
{
	return isFinitef(v.x) && isFinitef(v.y) && isFinitef(v.z);
}

inline float clampf(float v, float lo, float hi)
{
	if (!isFinitef(v))
		return lo;
	return (v < lo) ? lo : ((v > hi) ? hi : v);
}

inline float sanitizeRange(float v, float lo, float hi, float fallback)
{
	if (!isFinitef(v))
		return fallback;
	return (v < lo) ? lo : ((v > hi) ? hi : v);
}

inline bool isValidCategory(SoundCategory category)
{
	const int idx = static_cast<int>(category);
	return idx >= 0 && idx < static_cast<int>(SC_count);
}

inline RoomType sanitizeOutdoorFallback(RoomType roomType)
{
	const int idx = static_cast<int>(roomType);
	if (idx >= 0 && idx < static_cast<int>(RT_notSupported))
		return roomType;
	return RT_plain;
}

static const uint32_t kDefaultMaxHandleTableSize = 4096u;
static const uint32_t kMinMaxHandleTableSize     = 1u;
static const uint32_t kHardMaxHandleTableSize    = 65536u;

} // anonymous namespace

// ----------------------------------------------------------------------
// Default descriptor constructors (explicit for VS2013 v120 safety)
// ----------------------------------------------------------------------

MilesBridgeConfig::MilesBridgeConfig()
	: enabled(false)
	, outdoorFallbackRoomType(RT_plain)
	, installDefaultSidechain(true)
	, maxHandleTableSize(kDefaultMaxHandleTableSize)
	, backendConfig()
{
}

MilesVoicePlayDesc::MilesVoicePlayDesc()
	: buffer(INVALID_MILES_BUFFER_HANDLE)
	, category(SC_item)
	, is3d(false)
	, looping(false)
	, gain(1.0f)
	, pitch(1.0f)
	, minDistance(1.0f)
	, maxDistance(64.0f)
	, rolloffFactor(1.0f)
	, priority(0)
	, position(0.0f, 0.0f, 0.0f)
	, hasExplicitVelocity(false)
	, velocity(0.0f, 0.0f, 0.0f)
	, occlusion(0.0f)
	, obstruction(0.0f)
{
}

MilesBridgeTelemetry::MilesBridgeTelemetry()
	: enabled(false)
	, initialized(false)
	, liveVoiceHandles(0u)
	, liveBufferHandles(0u)
	, peakVoiceHandles(0u)
	, peakBufferHandles(0u)
	, invalidHandleRejects(0u)
	, staleVoiceRejects(0u)
	, reclaimedVoicesTotal(0u)
	, roomTransitionsTotal(0u)
	, activeRoomType(RT_generic)
	, outdoorFallbackRoomType(RT_plain)
	, lastIsWorldCell(false)
	, backendTelemetry()
{
	std::memset(&backendTelemetry, 0, sizeof(backendTelemetry));
}

// ----------------------------------------------------------------------
// Handle packing / unpacking
// ----------------------------------------------------------------------

uint64_t AudioNextGenMilesBridge::packHandle(uint32_t slotIndex, uint32_t generation)
{
	const uint64_t low  = static_cast<uint64_t>(slotIndex + 1u);
	const uint64_t high = static_cast<uint64_t>(generation) << 32;
	return high | low;
}

bool AudioNextGenMilesBridge::unpackHandle(
	uint64_t   handle,
	uint32_t & outSlotIndex,
	uint32_t & outGeneration)
{
	if (handle == 0u)
		return false;
	const uint32_t low  = static_cast<uint32_t>(handle & 0xFFFFFFFFu);
	const uint32_t high = static_cast<uint32_t>((handle >> 32) & 0xFFFFFFFFu);
	if (low == 0u || high == 0u)
		return false;
	outSlotIndex  = low - 1u;
	outGeneration = high;
	return true;
}

uint32_t AudioNextGenMilesBridge::nextGeneration(uint32_t current)
{
	const uint32_t next = current + 1u;
	return (next == 0u) ? 1u : next;
}

// ----------------------------------------------------------------------
// Lifecycle
// ----------------------------------------------------------------------

AudioNextGenMilesBridge::AudioNextGenMilesBridge()
	: m_backend()
	, m_config()
	, m_enabled(false)
	, m_initialized(false)
	, m_listenerPos(0.0f, 0.0f, 0.0f)
	, m_listenerFwd(0.0f, 0.0f, 1.0f)
	, m_listenerUp(0.0f, 1.0f, 0.0f)
	, m_masterVolume(1.0f)
	, m_outdoorFallbackRoomType(RT_plain)
	, m_activeRoomType(RT_generic)
	, m_lastIsWorldCell(false)
	, m_hasRoomTransition(false)
	, m_bufferSlots()
	, m_freeBufferSlots()
	, m_voiceSlots()
	, m_freeVoiceSlots()
	, m_liveBufferHandles(0u)
	, m_liveVoiceHandles(0u)
	, m_peakBufferHandles(0u)
	, m_peakVoiceHandles(0u)
	, m_invalidHandleRejects(0u)
	, m_staleVoiceRejects(0u)
	, m_reclaimedVoicesTotal(0u)
	, m_roomTransitionsTotal(0u)
{
	for (int c = 0; c < static_cast<int>(SC_count); ++c)
	{
		m_categoryVolumes[c] = 1.0f;
		m_categoryMuted[c]   = false;
	}
}

AudioNextGenMilesBridge::~AudioNextGenMilesBridge()
{
	shutdown();
}

bool AudioNextGenMilesBridge::initialize(const MilesBridgeConfig & config)
{
	if (m_initialized)
		shutdown();

	m_config = config;
	if (m_config.maxHandleTableSize < kMinMaxHandleTableSize)
		m_config.maxHandleTableSize = kDefaultMaxHandleTableSize;
	if (m_config.maxHandleTableSize > kHardMaxHandleTableSize)
		m_config.maxHandleTableSize = kHardMaxHandleTableSize;

	m_outdoorFallbackRoomType = sanitizeOutdoorFallback(m_config.outdoorFallbackRoomType);
	m_config.outdoorFallbackRoomType = m_outdoorFallbackRoomType;

	// Kill-switch gate: when disabled, do not load OpenAL or initialize backend.
	if (!m_config.enabled)
	{
		m_enabled = false;
		return false;
	}

	if (!m_backend.initialize(m_config.backendConfig))
	{
		m_enabled = false;
		m_initialized = false;
		return false;
	}

	m_initialized = true;
	m_enabled     = true;
	m_activeRoomType = m_backend.getRoomType();
	m_lastIsWorldCell = false;
	m_hasRoomTransition = false;

	if (m_config.installDefaultSidechain)
		m_backend.installDefaultSidechainRules();

	pushCachedMixStateToBackend();
	m_backend.setListenerTransform(m_listenerPos, m_listenerFwd, m_listenerUp, 0.0f);
	return true;
}

void AudioNextGenMilesBridge::shutdown()
{
	// Release all live handles while advancing generations so previously
	// issued handles remain permanently stale across re-initialization.
	for (size_t i = 0; i < m_voiceSlots.size(); ++i)
	{
		if (m_voiceSlots[i].active)
			releaseVoiceSlot(static_cast<uint32_t>(i), m_initialized);
	}
	for (size_t i = 0; i < m_bufferSlots.size(); ++i)
	{
		if (m_bufferSlots[i].active)
			releaseBufferSlot(static_cast<uint32_t>(i), m_initialized);
	}

	if (m_initialized)
	{
		m_backend.shutdown();
		m_initialized = false;
	}

	m_enabled = false;
	m_hasRoomTransition = false;
	m_lastIsWorldCell = false;
}

bool AudioNextGenMilesBridge::isInitialized() const
{
	return m_initialized;
}

void AudioNextGenMilesBridge::setEnabled(bool enabled)
{
	if (m_enabled == enabled)
		return;

	if (!enabled)
	{
		stopAllVoices();
		m_enabled = false;
		m_config.enabled = false;
	}
	else
	{
		m_config.enabled = true;
		if (m_initialized)
		{
			m_enabled = true;
			pushCachedMixStateToBackend();
			m_backend.setListenerTransform(m_listenerPos, m_listenerFwd, m_listenerUp, 0.0f);
		}
	}
}

bool AudioNextGenMilesBridge::isEnabled() const
{
	return m_enabled;
}

bool AudioNextGenMilesBridge::isActive() const
{
	return m_enabled && m_initialized;
}

void AudioNextGenMilesBridge::update(float dtSeconds)
{
	if (!isActive())
		return;

	const float safeDt = (isFinitef(dtSeconds) && dtSeconds > 0.0f) ? dtSeconds : 0.0f;
	m_backend.update(safeDt);
	reclaimFinishedVoices();
}

// ----------------------------------------------------------------------
// Listener transform (SWG Audio::alter() LH Y-up: +Z fwd, +Y up)
// ----------------------------------------------------------------------

bool AudioNextGenMilesBridge::setListener(
	const Vec3 & position,
	const Vec3 & forward,
	const Vec3 & up,
	float        dtSeconds)
{
	if (!isActive())
		return false;
	if (!isFiniteVec3(position))
		return false;

	const float safeDt = (isFinitef(dtSeconds) && dtSeconds > 0.0f) ? dtSeconds : 0.0f;

	m_listenerPos = position;
	if (isFiniteVec3(forward) && isFiniteVec3(up))
	{
		const float fwdSq = forward.x * forward.x + forward.y * forward.y + forward.z * forward.z;
		const float upSq  = up.x * up.x + up.y * up.y + up.z * up.z;
		if (isFinitef(fwdSq) && fwdSq > 1e-10f && isFinitef(upSq) && upSq > 1e-10f)
		{
			m_listenerFwd = forward;
			m_listenerUp  = up;
		}
	}

	m_backend.setListenerTransform(m_listenerPos, m_listenerFwd, m_listenerUp, safeDt);
	return true;
}

const Vec3 & AudioNextGenMilesBridge::getListenerPosition() const
{
	return m_listenerPos;
}

const Vec3 & AudioNextGenMilesBridge::getListenerForward() const
{
	return m_listenerFwd;
}

const Vec3 & AudioNextGenMilesBridge::getListenerUp() const
{
	return m_listenerUp;
}

// ----------------------------------------------------------------------
// Buffer handle lifecycle
// ----------------------------------------------------------------------

MilesBufferHandle AudioNextGenMilesBridge::createBuffer(const SampleBufferDesc & desc)
{
	if (!isActive())
		return INVALID_MILES_BUFFER_HANDLE;
	if (desc.data == NULL || desc.byteSize == 0u || desc.sampleRateHz == 0u)
		return INVALID_MILES_BUFFER_HANDLE;
	if (m_freeBufferSlots.empty() && m_bufferSlots.size() >= m_config.maxHandleTableSize)
		return INVALID_MILES_BUFFER_HANDLE;

	const BufferHandle backendHandle = m_backend.createBuffer(desc);
	if (backendHandle == INVALID_BUFFER_HANDLE)
		return INVALID_MILES_BUFFER_HANDLE;

	uint32_t slotIndex = 0u;
	if (!m_freeBufferSlots.empty())
	{
		slotIndex = m_freeBufferSlots.back();
		m_freeBufferSlots.pop_back();
	}
	else
	{
		slotIndex = static_cast<uint32_t>(m_bufferSlots.size());
		m_bufferSlots.push_back(BufferSlot());
	}

	BufferSlot & slot = m_bufferSlots[slotIndex];
	slot.active        = true;
	slot.backendHandle = backendHandle;

	++m_liveBufferHandles;
	if (m_liveBufferHandles > m_peakBufferHandles)
		m_peakBufferHandles = m_liveBufferHandles;

	return packHandle(slotIndex, slot.generation);
}

bool AudioNextGenMilesBridge::destroyBuffer(MilesBufferHandle buffer)
{
	if (!isActive())
		return false;

	uint32_t slotIndex  = 0u;
	uint32_t generation = 0u;
	if (!unpackHandle(buffer, slotIndex, generation) ||
	    slotIndex >= m_bufferSlots.size() ||
	    !m_bufferSlots[slotIndex].active ||
	    m_bufferSlots[slotIndex].generation != generation)
	{
		++m_invalidHandleRejects;
		return false;
	}

	// Explicitly retire all voices referencing this buffer first so no
	// dangling voice handles remain (including paused voices).
	for (size_t i = 0; i < m_voiceSlots.size(); ++i)
	{
		if (m_voiceSlots[i].active && m_voiceSlots[i].bufferHandle == buffer)
			releaseVoiceSlot(static_cast<uint32_t>(i), true);
	}

	releaseBufferSlot(slotIndex, true);
	return true;
}

bool AudioNextGenMilesBridge::isValidBuffer(MilesBufferHandle buffer) const
{
	return isActive() && (resolveBufferSlotConst(buffer) != NULL);
}

// ----------------------------------------------------------------------
// Voice playback & lifecycle control
// ----------------------------------------------------------------------

MilesVoiceHandle AudioNextGenMilesBridge::playVoice(const MilesVoicePlayDesc & desc)
{
	if (!isActive())
		return INVALID_MILES_VOICE_HANDLE;

	const BufferSlot * bufSlot = resolveBufferSlotConst(desc.buffer);
	if (bufSlot == NULL)
	{
		++m_invalidHandleRejects;
		return INVALID_MILES_VOICE_HANDLE;
	}

	if (m_freeVoiceSlots.empty() && m_voiceSlots.size() >= m_config.maxHandleTableSize)
	{
		reclaimFinishedVoices();
		if (m_freeVoiceSlots.empty() && m_voiceSlots.size() >= m_config.maxHandleTableSize)
			return INVALID_MILES_VOICE_HANDLE;
	}

	const float safeGain    = sanitizeRange(desc.gain, 0.0f, 4.0f, 1.0f);
	const float safePitch   = sanitizeRange(desc.pitch, 0.1f, 4.0f, 1.0f);
	const float safeMinDist = sanitizeRange(desc.minDistance, 0.05f, 100000.0f, 1.0f);
	const float safeMaxDist = sanitizeRange(desc.maxDistance, safeMinDist, 100000.0f,
		(safeMinDist > 64.0f) ? safeMinDist : 64.0f);
	const float safeRolloff = sanitizeRange(desc.rolloffFactor, 0.0f, 10.0f, 1.0f);
	const float safeOcc     = sanitizeRange(desc.occlusion, 0.0f, 1.0f, 0.0f);
	const float safeObs     = sanitizeRange(desc.obstruction, 0.0f, 1.0f, 0.0f);

	VoicePlayDesc backendDesc;
	backendDesc.buffer        = bufSlot->backendHandle;
	backendDesc.category      = isValidCategory(desc.category) ? desc.category : SC_item;
	backendDesc.is3d          = desc.is3d;
	backendDesc.looping       = desc.looping;
	backendDesc.gain          = safeGain;
	backendDesc.pitch         = safePitch;
	backendDesc.minDistance   = safeMinDist;
	backendDesc.maxDistance   = safeMaxDist;
	backendDesc.rolloffFactor = safeRolloff;
	backendDesc.priority      = desc.priority;
	backendDesc.position      = (desc.is3d && isFiniteVec3(desc.position)) ? desc.position : Vec3(0.0f, 0.0f, 0.0f);
	backendDesc.hasExplicitVelocity = desc.is3d && desc.hasExplicitVelocity && isFiniteVec3(desc.velocity);
	backendDesc.velocity      = backendDesc.hasExplicitVelocity ? desc.velocity : Vec3(0.0f, 0.0f, 0.0f);

	const uint32_t stolenBefore = m_backend.getTelemetry().stolenVoicesTotal;
	const VoiceHandle backendVoice = m_backend.playVoice(backendDesc);
	if (backendVoice == INVALID_VOICE_HANDLE)
		return INVALID_MILES_VOICE_HANDLE;

	const uint32_t stolenAfter = m_backend.getTelemetry().stolenVoicesTotal;
	if (stolenAfter > stolenBefore)
		reclaimFinishedVoices();

	if (safeOcc > 0.0f || safeObs > 0.0f)
		m_backend.setVoiceManualOcclusion(backendVoice, safeOcc, safeObs);

	uint32_t slotIndex = 0u;
	if (!m_freeVoiceSlots.empty())
	{
		slotIndex = m_freeVoiceSlots.back();
		m_freeVoiceSlots.pop_back();
	}
	else
	{
		slotIndex = static_cast<uint32_t>(m_voiceSlots.size());
		m_voiceSlots.push_back(VoiceSlot());
	}

	VoiceSlot & slot = m_voiceSlots[slotIndex];
	slot.active        = true;
	slot.paused        = false;
	slot.is3d          = desc.is3d;
	slot.backendHandle = backendVoice;
	slot.bufferHandle  = desc.buffer;
	slot.gain          = safeGain;
	slot.pitch         = safePitch;
	slot.occlusion     = safeOcc;
	slot.obstruction   = safeObs;

	++m_liveVoiceHandles;
	if (m_liveVoiceHandles > m_peakVoiceHandles)
		m_peakVoiceHandles = m_liveVoiceHandles;

	return packHandle(slotIndex, slot.generation);
}

MilesVoiceHandle AudioNextGenMilesBridge::playSound2d(
	MilesBufferHandle buffer,
	SoundCategory     category,
	float             gain,
	float             pitch,
	bool              looping,
	int32_t           priority)
{
	MilesVoicePlayDesc desc;
	desc.buffer   = buffer;
	desc.category = category;
	desc.is3d     = false;
	desc.looping  = looping;
	desc.gain     = gain;
	desc.pitch    = pitch;
	desc.priority = priority;
	return playVoice(desc);
}

MilesVoiceHandle AudioNextGenMilesBridge::playSound3d(
	MilesBufferHandle buffer,
	SoundCategory     category,
	const Vec3 &      position,
	float             gain,
	float             pitch,
	float             minDistance,
	float             maxDistance,
	float             rolloffFactor,
	bool              looping,
	int32_t           priority)
{
	MilesVoicePlayDesc desc;
	desc.buffer        = buffer;
	desc.category      = category;
	desc.is3d          = true;
	desc.looping       = looping;
	desc.gain          = gain;
	desc.pitch         = pitch;
	desc.minDistance   = minDistance;
	desc.maxDistance   = maxDistance;
	desc.rolloffFactor = rolloffFactor;
	desc.priority      = priority;
	desc.position      = position;
	return playVoice(desc);
}

bool AudioNextGenMilesBridge::stopVoice(MilesVoiceHandle voice)
{
	if (!isActive())
		return false;

	uint32_t slotIndex  = 0u;
	uint32_t generation = 0u;
	if (!unpackHandle(voice, slotIndex, generation) || slotIndex >= m_voiceSlots.size())
	{
		++m_invalidHandleRejects;
		return false;
	}

	VoiceSlot & slot = m_voiceSlots[slotIndex];
	if (!slot.active || slot.generation != generation)
	{
		++m_invalidHandleRejects;
		if (slot.generation != generation)
			++m_staleVoiceRejects;
		return false;
	}

	releaseVoiceSlot(slotIndex, true);
	return true;
}

void AudioNextGenMilesBridge::stopAllVoices()
{
	for (size_t i = 0; i < m_voiceSlots.size(); ++i)
	{
		if (m_voiceSlots[i].active)
			releaseVoiceSlot(static_cast<uint32_t>(i), m_initialized);
	}
}

bool AudioNextGenMilesBridge::pauseVoice(MilesVoiceHandle voice, bool paused)
{
	if (!isActive())
		return false;

	VoiceSlot * slot = resolveVoiceSlot(voice, true);
	if (slot == NULL)
		return false;

	slot->paused = paused;
	m_backend.pauseVoice(slot->backendHandle, paused);
	return true;
}

bool AudioNextGenMilesBridge::isVoicePlaying(MilesVoiceHandle voice) const
{
	if (!isActive())
		return false;

	const VoiceSlot * slot = resolveVoiceSlotConst(voice);
	if (slot == NULL || slot->paused)
		return false;

	return m_backend.isVoicePlaying(slot->backendHandle);
}

bool AudioNextGenMilesBridge::isVoicePaused(MilesVoiceHandle voice) const
{
	if (!isActive())
		return false;

	const VoiceSlot * slot = resolveVoiceSlotConst(voice);
	return (slot != NULL) && slot->paused;
}

bool AudioNextGenMilesBridge::isValidVoice(MilesVoiceHandle voice) const
{
	return isActive() && (resolveVoiceSlotConst(voice) != NULL);
}

// ----------------------------------------------------------------------
// Voice parameter updates
// ----------------------------------------------------------------------

bool AudioNextGenMilesBridge::setVoicePosition(MilesVoiceHandle voice, const Vec3 & position)
{
	if (!isActive() || !isFiniteVec3(position))
		return false;

	VoiceSlot * slot = resolveVoiceSlot(voice, true);
	if (slot == NULL || !slot->is3d)
		return false;

	m_backend.setVoicePosition(slot->backendHandle, position);
	return true;
}

bool AudioNextGenMilesBridge::setVoiceVelocity(MilesVoiceHandle voice, const Vec3 & velocity)
{
	if (!isActive() || !isFiniteVec3(velocity))
		return false;

	VoiceSlot * slot = resolveVoiceSlot(voice, true);
	if (slot == NULL || !slot->is3d)
		return false;

	m_backend.setVoiceVelocity(slot->backendHandle, velocity);
	return true;
}

bool AudioNextGenMilesBridge::setVoiceVolume(MilesVoiceHandle voice, float linearGain)
{
	if (!isActive() || !isFinitef(linearGain))
		return false;

	VoiceSlot * slot = resolveVoiceSlot(voice, true);
	if (slot == NULL)
		return false;

	slot->gain = clampf(linearGain, 0.0f, 4.0f);
	m_backend.setVoiceGain(slot->backendHandle, slot->gain);
	return true;
}

bool AudioNextGenMilesBridge::setVoicePitch(MilesVoiceHandle voice, float pitchRatio)
{
	if (!isActive() || !isFinitef(pitchRatio))
		return false;

	VoiceSlot * slot = resolveVoiceSlot(voice, true);
	if (slot == NULL)
		return false;

	slot->pitch = clampf(pitchRatio, 0.1f, 4.0f);
	m_backend.setVoicePitch(slot->backendHandle, slot->pitch);
	return true;
}

bool AudioNextGenMilesBridge::setVoiceOcclusion(MilesVoiceHandle voice, float occlusion)
{
	if (!isActive() || !isFinitef(occlusion))
		return false;

	VoiceSlot * slot = resolveVoiceSlot(voice, true);
	if (slot == NULL)
		return false;

	slot->occlusion = clampf(occlusion, 0.0f, 1.0f);
	m_backend.setVoiceManualOcclusion(slot->backendHandle, slot->occlusion, slot->obstruction);
	return true;
}

bool AudioNextGenMilesBridge::setVoiceObstruction(MilesVoiceHandle voice, float obstruction)
{
	if (!isActive() || !isFinitef(obstruction))
		return false;

	VoiceSlot * slot = resolveVoiceSlot(voice, true);
	if (slot == NULL)
		return false;

	slot->obstruction = clampf(obstruction, 0.0f, 1.0f);
	m_backend.setVoiceManualOcclusion(slot->backendHandle, slot->occlusion, slot->obstruction);
	return true;
}

bool AudioNextGenMilesBridge::setVoiceManualOcclusion(
	MilesVoiceHandle voice,
	float            occlusion,
	float            obstruction)
{
	if (!isActive() || !isFinitef(occlusion) || !isFinitef(obstruction))
		return false;

	VoiceSlot * slot = resolveVoiceSlot(voice, true);
	if (slot == NULL)
		return false;

	slot->occlusion   = clampf(occlusion, 0.0f, 1.0f);
	slot->obstruction = clampf(obstruction, 0.0f, 1.0f);
	m_backend.setVoiceManualOcclusion(slot->backendHandle, slot->occlusion, slot->obstruction);
	return true;
}

// ----------------------------------------------------------------------
// Cell-change interior reverb transitions
// ----------------------------------------------------------------------

void AudioNextGenMilesBridge::setOutdoorFallbackRoomType(RoomType roomType)
{
	m_outdoorFallbackRoomType = sanitizeOutdoorFallback(roomType);
	m_config.outdoorFallbackRoomType = m_outdoorFallbackRoomType;
}

RoomType AudioNextGenMilesBridge::getOutdoorFallbackRoomType() const
{
	return m_outdoorFallbackRoomType;
}

RoomType AudioNextGenMilesBridge::resolveCellRoomType(
	int      roomType,
	bool     isWorldCell,
	RoomType outdoorFallback)
{
	if (isWorldCell)
		return sanitizeOutdoorFallback(outdoorFallback);
	if (roomType >= 0 && roomType < static_cast<int>(RT_notSupported))
		return static_cast<RoomType>(roomType);
	return RT_generic;
}

RoomType AudioNextGenMilesBridge::onCellRoomTypeChanged(int roomType, bool isWorldCell)
{
	if (!isActive())
		return m_activeRoomType;

	const RoomType resolved = resolveCellRoomType(roomType, isWorldCell, m_outdoorFallbackRoomType);
	if (!m_hasRoomTransition || resolved != m_activeRoomType || isWorldCell != m_lastIsWorldCell)
	{
		m_activeRoomType    = resolved;
		m_lastIsWorldCell   = isWorldCell;
		m_hasRoomTransition = true;
		++m_roomTransitionsTotal;
		m_backend.setRoomType(resolved);
	}
	return m_activeRoomType;
}

RoomType AudioNextGenMilesBridge::getActiveRoomType() const
{
	return isActive() ? m_backend.getRoomType() : m_activeRoomType;
}

bool AudioNextGenMilesBridge::isRoomTypeSupported() const
{
	return isActive() && m_backend.getTelemetry().efxActive;
}

// ----------------------------------------------------------------------
// Global & per-category volume sync (SoundCategory 0..15)
// ----------------------------------------------------------------------

bool AudioNextGenMilesBridge::setMasterVolume(float linearGain)
{
	if (!isFinitef(linearGain))
		return false;

	m_masterVolume = clampf(linearGain, 0.0f, 2.0f);
	if (isActive())
		m_backend.setMasterVolume(m_masterVolume);
	return true;
}

float AudioNextGenMilesBridge::getMasterVolume() const
{
	return isActive() ? m_backend.getMasterVolume() : m_masterVolume;
}

bool AudioNextGenMilesBridge::setCategoryVolume(SoundCategory category, float linearGain)
{
	if (!isValidCategory(category) || !isFinitef(linearGain))
		return false;

	const int idx = static_cast<int>(category);
	m_categoryVolumes[idx] = clampf(linearGain, 0.0f, 2.0f);
	if (isActive())
		m_backend.setCategoryVolume(category, m_categoryVolumes[idx]);
	return true;
}

float AudioNextGenMilesBridge::getCategoryVolume(SoundCategory category) const
{
	if (!isValidCategory(category))
		return 0.0f;
	return isActive()
		? m_backend.getCategoryVolume(category)
		: m_categoryVolumes[static_cast<int>(category)];
}

bool AudioNextGenMilesBridge::setCategoryMuted(SoundCategory category, bool muted)
{
	if (!isValidCategory(category))
		return false;

	m_categoryMuted[static_cast<int>(category)] = muted;
	if (isActive())
		m_backend.setCategoryMuted(category, muted);
	return true;
}

bool AudioNextGenMilesBridge::isCategoryMuted(SoundCategory category) const
{
	if (!isValidCategory(category))
		return true;
	return isActive()
		? m_backend.isCategoryMuted(category)
		: m_categoryMuted[static_cast<int>(category)];
}

float AudioNextGenMilesBridge::getEffectiveCategoryGain(SoundCategory category) const
{
	if (!isValidCategory(category))
		return 0.0f;
	if (isActive())
		return m_backend.getEffectiveCategoryGain(category);
	const int idx = static_cast<int>(category);
	return m_categoryMuted[idx] ? 0.0f : clampf(m_masterVolume * m_categoryVolumes[idx], 0.0f, 4.0f);
}

void AudioNextGenMilesBridge::syncAllCategoryVolumes(const float (&volumes)[SC_count])
{
	for (int c = 0; c < static_cast<int>(SC_count); ++c)
		setCategoryVolume(static_cast<SoundCategory>(c), volumes[c]);
}

// ----------------------------------------------------------------------
// Direct backend access & telemetry
// ----------------------------------------------------------------------

AudioNextGenBackend & AudioNextGenMilesBridge::getBackend()
{
	return m_backend;
}

const AudioNextGenBackend & AudioNextGenMilesBridge::getBackend() const
{
	return m_backend;
}

MilesBridgeTelemetry AudioNextGenMilesBridge::getTelemetry() const
{
	MilesBridgeTelemetry t;
	t.enabled                 = m_enabled;
	t.initialized             = m_initialized;
	t.liveVoiceHandles        = m_liveVoiceHandles;
	t.liveBufferHandles       = m_liveBufferHandles;
	t.peakVoiceHandles        = m_peakVoiceHandles;
	t.peakBufferHandles       = m_peakBufferHandles;
	t.invalidHandleRejects    = m_invalidHandleRejects;
	t.staleVoiceRejects       = m_staleVoiceRejects;
	t.reclaimedVoicesTotal    = m_reclaimedVoicesTotal;
	t.roomTransitionsTotal    = m_roomTransitionsTotal;
	t.activeRoomType          = getActiveRoomType();
	t.outdoorFallbackRoomType = m_outdoorFallbackRoomType;
	t.lastIsWorldCell         = m_lastIsWorldCell;
	t.backendTelemetry        = m_backend.getTelemetry();
	return t;
}

// ----------------------------------------------------------------------
// Internal helpers
// ----------------------------------------------------------------------

AudioNextGenMilesBridge::BufferSlot * AudioNextGenMilesBridge::resolveBufferSlot(
	MilesBufferHandle handle)
{
	uint32_t slotIndex  = 0u;
	uint32_t generation = 0u;
	if (!unpackHandle(handle, slotIndex, generation) || slotIndex >= m_bufferSlots.size())
		return NULL;
	BufferSlot & slot = m_bufferSlots[slotIndex];
	if (!slot.active || slot.generation != generation)
		return NULL;
	return &slot;
}

const AudioNextGenMilesBridge::BufferSlot * AudioNextGenMilesBridge::resolveBufferSlotConst(
	MilesBufferHandle handle) const
{
	uint32_t slotIndex  = 0u;
	uint32_t generation = 0u;
	if (!unpackHandle(handle, slotIndex, generation) || slotIndex >= m_bufferSlots.size())
		return NULL;
	const BufferSlot & slot = m_bufferSlots[slotIndex];
	if (!slot.active || slot.generation != generation)
		return NULL;
	return &slot;
}

AudioNextGenMilesBridge::VoiceSlot * AudioNextGenMilesBridge::resolveVoiceSlot(
	MilesVoiceHandle handle,
	bool             countReject)
{
	uint32_t slotIndex  = 0u;
	uint32_t generation = 0u;
	if (!unpackHandle(handle, slotIndex, generation) || slotIndex >= m_voiceSlots.size())
	{
		if (countReject)
			++m_invalidHandleRejects;
		return NULL;
	}
	VoiceSlot & slot = m_voiceSlots[slotIndex];
	if (!slot.active || slot.generation != generation)
	{
		if (countReject)
		{
			++m_invalidHandleRejects;
			if (slot.generation != generation)
				++m_staleVoiceRejects;
		}
		return NULL;
	}
	return &slot;
}

const AudioNextGenMilesBridge::VoiceSlot * AudioNextGenMilesBridge::resolveVoiceSlotConst(
	MilesVoiceHandle handle) const
{
	uint32_t slotIndex  = 0u;
	uint32_t generation = 0u;
	if (!unpackHandle(handle, slotIndex, generation) || slotIndex >= m_voiceSlots.size())
		return NULL;
	const VoiceSlot & slot = m_voiceSlots[slotIndex];
	if (!slot.active || slot.generation != generation)
		return NULL;
	return &slot;
}

void AudioNextGenMilesBridge::releaseVoiceSlot(uint32_t slotIndex, bool stopBackend)
{
	if (slotIndex >= m_voiceSlots.size())
		return;
	VoiceSlot & slot = m_voiceSlots[slotIndex];
	if (!slot.active)
		return;

	if (stopBackend && slot.backendHandle != INVALID_VOICE_HANDLE)
		m_backend.stopVoice(slot.backendHandle);

	slot.active        = false;
	slot.paused        = false;
	slot.is3d          = false;
	slot.backendHandle = INVALID_VOICE_HANDLE;
	slot.bufferHandle  = INVALID_MILES_BUFFER_HANDLE;
	slot.gain          = 1.0f;
	slot.pitch         = 1.0f;
	slot.occlusion     = 0.0f;
	slot.obstruction   = 0.0f;
	slot.generation    = nextGeneration(slot.generation);

	m_freeVoiceSlots.push_back(slotIndex);
	if (m_liveVoiceHandles > 0u)
		--m_liveVoiceHandles;
}

void AudioNextGenMilesBridge::releaseBufferSlot(uint32_t slotIndex, bool destroyBackend)
{
	if (slotIndex >= m_bufferSlots.size())
		return;
	BufferSlot & slot = m_bufferSlots[slotIndex];
	if (!slot.active)
		return;

	if (destroyBackend && slot.backendHandle != INVALID_BUFFER_HANDLE)
		m_backend.destroyBuffer(slot.backendHandle);

	slot.active        = false;
	slot.backendHandle = INVALID_BUFFER_HANDLE;
	slot.generation    = nextGeneration(slot.generation);

	m_freeBufferSlots.push_back(slotIndex);
	if (m_liveBufferHandles > 0u)
		--m_liveBufferHandles;
}

void AudioNextGenMilesBridge::reclaimFinishedVoices()
{
	for (size_t i = 0; i < m_voiceSlots.size(); ++i)
	{
		VoiceSlot & slot = m_voiceSlots[i];
		if (!slot.active || slot.paused)
			continue;
		if (!m_backend.isVoicePlaying(slot.backendHandle))
		{
			releaseVoiceSlot(static_cast<uint32_t>(i), false);
			++m_reclaimedVoicesTotal;
		}
	}
}

void AudioNextGenMilesBridge::pushCachedMixStateToBackend()
{
	m_backend.setMasterVolume(m_masterVolume);
	for (int c = 0; c < static_cast<int>(SC_count); ++c)
	{
		const SoundCategory cat = static_cast<SoundCategory>(c);
		m_backend.setCategoryVolume(cat, m_categoryVolumes[c]);
		m_backend.setCategoryMuted(cat, m_categoryMuted[c]);
	}
}

} // namespace bridge
} // namespace audio
} // namespace nextgen
} // namespace swg
