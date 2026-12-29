// ======================================================================
//
// CosmeticHitStop.h
//
// Strictly cosmetic 2-4 frame (30-60ms) attacker/target hit-stop manager
// for SWG Next-Gen.
//
// ARCHITECTURAL GUARANTEE:
//   This module NEVER modifies Clock, Game::getElapsedTime(), movement,
//   physics, combat cooldowns, network packets, or server timers.
//   It exclusively gates the delta-time passed to SkeletalAppearance2::alter()
//   for affected attacker/target visuals:
//       float visualDt = hitStop.resolveVisualAlterDt(networkId, frameDt);
//       skeletalAppearance->alter(visualDt);
//
// Zero per-frame heap allocations (fixed-capacity slot table).
// Strict VS2013 (v120) / C++11 compatible. Zero external dependencies.
//
// ======================================================================

#ifndef INCLUDED_GameFeel_CosmeticHitStop_H
#define INCLUDED_GameFeel_CosmeticHitStop_H

#include "EasingCurves.h"

namespace swg
{
namespace nextgen
{
namespace gamefeel
{

enum HitStopStrength
{
	HSS_Light = 0,   // ~30ms (~2 frames at 60 FPS)
	HSS_Medium,      // ~45ms (~2.7 frames at 60 FPS)
	HSS_Heavy,       // ~60ms (~3.6 frames at 60 FPS)
	HSS_Critical     // ~60ms with slightly stronger micro-vibrate on target
};

struct CosmeticHitStopConfig
{
	float minDurationSec;          // lower clamp for explicit durations (default 30ms)
	float maxDurationSec;          // upper clamp for explicit durations (default 60ms)
	float lightDurationSec;        // 30ms
	float mediumDurationSec;       // 45ms
	float heavyDurationSec;        // 60ms
	float criticalDurationSec;     // 60ms
	float retriggerCooldownSec;    // prevents AoE/multi-hit spam from locking avatars visually
	float targetMicroOffsetMeters; // subtle visual-only shake on frozen target (0 disables)
	float targetMicroFreqHz;       // oscillation frequency of target micro-shake
	float maxDt;

	CosmeticHitStopConfig()
		: minDurationSec(0.030f)
		, maxDurationSec(0.060f)
		, lightDurationSec(0.030f)
		, mediumDurationSec(0.045f)
		, heavyDurationSec(0.060f)
		, criticalDurationSec(0.060f)
		, retriggerCooldownSec(0.150f)
		, targetMicroOffsetMeters(0.025f)
		, targetMicroFreqHz(48.0f)
		, maxDt(0.10f)
	{
	}
};

class CosmeticHitStop
{
public:

	static const uint32_t kMaxSlots = 64;

	explicit CosmeticHitStop(const CosmeticHitStopConfig & config = CosmeticHitStopConfig());

	void setConfig(const CosmeticHitStopConfig & config);
	const CosmeticHitStopConfig & getConfig() const { return m_config; }

	void setEnabled(bool enabled);
	bool isEnabled() const { return m_enabled; }

	void setDurationScale(float scale);
	float getDurationScale() const { return m_durationScale; }

	// Triggers a cosmetic pause on a single visual entity (e.g. NetworkId value).
	// Returns true if accepted, false if disabled, invalid id (0), or on cooldown.
	bool triggerSingle(uint64_t entityId, float durationSec, bool applyMicroOffset = false);

	// Triggers a synchronized cosmetic pause on attacker and target visuals.
	// attackerDurationScale allows slightly snappier attacker recovery (default 1.0).
	void triggerPair(
		uint64_t attackerId,
		uint64_t targetId,
		HitStopStrength strength,
		float attackerDurationScale = 1.0f);

	void triggerPairCustom(
		uint64_t attackerId,
		uint64_t targetId,
		float attackerDurationSec,
		float targetDurationSec);

	// Advances active cosmetic timers and per-entity retrigger cooldowns using real frame dt.
	void update(float realFrameDt);

	// Core Wave 3 integration seam for SkeletalAppearance2::alter(dt).
	// Returns 0.0f while entityId is in cosmetic hit-stop; frameDt otherwise.
	float resolveVisualAlterDt(uint64_t entityId, float frameDt) const;

	// Optional purely cosmetic micro-offset (in local/world meters) for a frozen target.
	// Returns Vec3(0,0,0) when entity is not frozen or has no micro-offset enabled.
	Vec3 getVisualMicroOffset(uint64_t entityId, const Vec3 & impactRightDir = Vec3(1.0f, 0.0f, 0.0f)) const;

	bool     isFrozen(uint64_t entityId) const;
	float    getRemainingTime(uint64_t entityId) const;
	uint32_t getActiveCount() const;

	void cancel(uint64_t entityId);
	void clear();

	float getDurationForStrength(HitStopStrength strength) const;

private:

	struct Slot
	{
		uint64_t entityId;
		float    remainingSec;
		float    totalSec;
		float    cooldownSec;
		float    elapsedSec;
		float    microAmpMeters;
		bool     active;

		Slot()
			: entityId(0)
			, remainingSec(0.0f)
			, totalSec(0.0f)
			, cooldownSec(0.0f)
			, elapsedSec(0.0f)
			, microAmpMeters(0.0f)
			, active(false)
		{
		}
	};

	int findSlot(uint64_t entityId) const;
	int allocateSlot(uint64_t entityId);
	float clampDuration(float durationSec) const;

	CosmeticHitStopConfig m_config;
	bool                  m_enabled;
	float                 m_durationScale;
	Slot                  m_slots[kMaxSlots];
};

} // namespace gamefeel
} // namespace nextgen
} // namespace swg

#endif
