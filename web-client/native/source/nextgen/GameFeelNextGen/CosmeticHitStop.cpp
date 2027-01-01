// ======================================================================
//
// CosmeticHitStop.cpp
//
// Strict VS2013 (v120) / C++11 compatible. Zero external dependencies.
//
// ======================================================================

#include "CosmeticHitStop.h"

namespace swg
{
namespace nextgen
{
namespace gamefeel
{

const uint32_t CosmeticHitStop::kMaxSlots;

CosmeticHitStop::CosmeticHitStop(const CosmeticHitStopConfig & config)
	: m_config(config)
	, m_enabled(true)
	, m_durationScale(1.0f)
{
}

void CosmeticHitStop::setConfig(const CosmeticHitStopConfig & config)
{
	m_config = config;
}

void CosmeticHitStop::setEnabled(bool enabled)
{
	m_enabled = enabled;
	if (!m_enabled)
		clear();
}

void CosmeticHitStop::setDurationScale(float scale)
{
	m_durationScale = clampf(scale, 0.0f, 1.5f);
}

float CosmeticHitStop::clampDuration(float durationSec) const
{
	const float hardCeil = 0.100f; // hard safety cap: never visually stall past 100ms
	const float minD = clampf(m_config.minDurationSec, 0.0f, hardCeil);
	const float maxD = clampf(m_config.maxDurationSec, minD, hardCeil);
	return clampf(durationSec * m_durationScale, minD, maxD);
}

float CosmeticHitStop::getDurationForStrength(HitStopStrength strength) const
{
	switch (strength)
	{
	case HSS_Light:    return m_config.lightDurationSec;
	case HSS_Medium:   return m_config.mediumDurationSec;
	case HSS_Heavy:    return m_config.heavyDurationSec;
	case HSS_Critical: return m_config.criticalDurationSec;
	default:           return m_config.mediumDurationSec;
	}
}

int CosmeticHitStop::findSlot(uint64_t entityId) const
{
	if (entityId == 0)
		return -1;
	for (uint32_t i = 0; i < kMaxSlots; ++i)
	{
		if (m_slots[i].entityId == entityId)
			return static_cast<int>(i);
	}
	return -1;
}

int CosmeticHitStop::allocateSlot(uint64_t entityId)
{
	const int existing = findSlot(entityId);
	if (existing >= 0)
		return existing;

	// First pass: completely idle slot (neither frozen nor cooling down).
	for (uint32_t i = 0; i < kMaxSlots; ++i)
	{
		if (!m_slots[i].active && m_slots[i].cooldownSec <= 0.0f)
			return static_cast<int>(i);
	}

	// Second pass: inactive slot with shortest remaining cooldown.
	int bestIdx = -1;
	float bestVal = 1.0e9f;
	for (uint32_t i = 0; i < kMaxSlots; ++i)
	{
		if (!m_slots[i].active && m_slots[i].cooldownSec < bestVal)
		{
			bestVal = m_slots[i].cooldownSec;
			bestIdx = static_cast<int>(i);
		}
	}
	if (bestIdx >= 0)
		return bestIdx;

	// Third pass: steal the active slot closest to finishing.
	bestIdx = 0;
	bestVal = m_slots[0].remainingSec;
	for (uint32_t i = 1; i < kMaxSlots; ++i)
	{
		if (m_slots[i].remainingSec < bestVal)
		{
			bestVal = m_slots[i].remainingSec;
			bestIdx = static_cast<int>(i);
		}
	}
	return bestIdx;
}

bool CosmeticHitStop::triggerSingle(uint64_t entityId, float durationSec, bool applyMicroOffset)
{
	if (!m_enabled || entityId == 0 || m_durationScale <= 0.0f)
		return false;

	const float clamped = clampDuration(durationSec);
	if (clamped <= 0.0f)
		return false;

	const int existing = findSlot(entityId);
	if (existing >= 0)
	{
		// Respect retrigger cooldown to prevent continuous AoE/fast-hit visual locking.
		if (!m_slots[existing].active && m_slots[existing].cooldownSec > 0.0f)
			return false;
		if (m_slots[existing].active && clamped <= m_slots[existing].remainingSec)
			return false;
	}

	const int idx = (existing >= 0) ? existing : allocateSlot(entityId);
	Slot & slot = m_slots[idx];
	slot.entityId       = entityId;
	slot.remainingSec   = clamped;
	slot.totalSec       = clamped;
	slot.cooldownSec    = maxf(m_config.retriggerCooldownSec, 0.0f);
	slot.elapsedSec     = 0.0f;
	slot.microAmpMeters = applyMicroOffset ? maxf(m_config.targetMicroOffsetMeters, 0.0f) : 0.0f;
	slot.active         = true;
	return true;
}

void CosmeticHitStop::triggerPair(
	uint64_t attackerId,
	uint64_t targetId,
	HitStopStrength strength,
	float attackerDurationScale)
{
	if (!m_enabled)
		return;

	const float baseDur = getDurationForStrength(strength);
	const float attScale = clampf(attackerDurationScale, 0.0f, 1.5f);
	const bool critical = (strength == HSS_Critical);

	if (attackerId != 0 && attScale > 0.0f)
	{
		triggerSingle(attackerId, baseDur * attScale, false);
	}
	if (targetId != 0 && targetId != attackerId)
	{
		const bool accepted = triggerSingle(targetId, baseDur, true);
		if (accepted && critical)
		{
			const int idx = findSlot(targetId);
			if (idx >= 0)
				m_slots[idx].microAmpMeters *= 1.45f;
		}
	}
}

void CosmeticHitStop::triggerPairCustom(
	uint64_t attackerId,
	uint64_t targetId,
	float attackerDurationSec,
	float targetDurationSec)
{
	if (!m_enabled)
		return;
	if (attackerId != 0 && attackerDurationSec > 0.0f)
		triggerSingle(attackerId, attackerDurationSec, false);
	if (targetId != 0 && targetId != attackerId && targetDurationSec > 0.0f)
		triggerSingle(targetId, targetDurationSec, true);
}

void CosmeticHitStop::update(float realFrameDt)
{
	const float safeDt = sanitizeDt(realFrameDt, m_config.maxDt);
	if (safeDt <= 0.0f)
		return;

	for (uint32_t i = 0; i < kMaxSlots; ++i)
	{
		Slot & slot = m_slots[i];
		if (slot.entityId == 0)
			continue;

		if (slot.active)
		{
			slot.elapsedSec += safeDt;
			slot.remainingSec -= safeDt;
			if (slot.remainingSec <= 0.0f)
			{
				slot.remainingSec = 0.0f;
				slot.active = false;
			}
		}
		else if (slot.cooldownSec > 0.0f)
		{
			slot.cooldownSec -= safeDt;
			if (slot.cooldownSec <= 0.0f)
			{
				slot.cooldownSec = 0.0f;
				slot.entityId = 0;
				slot.totalSec = 0.0f;
				slot.elapsedSec = 0.0f;
				slot.microAmpMeters = 0.0f;
			}
		}
		else
		{
			slot.entityId = 0;
		}
	}
}

float CosmeticHitStop::resolveVisualAlterDt(uint64_t entityId, float frameDt) const
{
	if (!m_enabled || entityId == 0)
		return frameDt;
	return isFrozen(entityId) ? 0.0f : frameDt;
}

Vec3 CosmeticHitStop::getVisualMicroOffset(uint64_t entityId, const Vec3 & impactRightDir) const
{
	if (!m_enabled || entityId == 0)
		return Vec3();

	const int idx = findSlot(entityId);
	if (idx < 0)
		return Vec3();

	const Slot & slot = m_slots[idx];
	if (!slot.active || slot.microAmpMeters <= 1.0e-5f || slot.totalSec <= 0.0f)
		return Vec3();

	const float remainRatio = clamp01(slot.remainingSec / slot.totalSec);
	const float wave = std::sin(slot.elapsedSec * m_config.targetMicroFreqHz * twoPi());
	const float disp = wave * slot.microAmpMeters * remainRatio;
	return normalizeSafe(impactRightDir, Vec3(1.0f, 0.0f, 0.0f)) * disp;
}

bool CosmeticHitStop::isFrozen(uint64_t entityId) const
{
	const int idx = findSlot(entityId);
	return (idx >= 0) && m_slots[idx].active && (m_slots[idx].remainingSec > 0.0f);
}

float CosmeticHitStop::getRemainingTime(uint64_t entityId) const
{
	const int idx = findSlot(entityId);
	if (idx < 0 || !m_slots[idx].active)
		return 0.0f;
	return m_slots[idx].remainingSec;
}

uint32_t CosmeticHitStop::getActiveCount() const
{
	uint32_t count = 0;
	for (uint32_t i = 0; i < kMaxSlots; ++i)
	{
		if (m_slots[i].active)
			++count;
	}
	return count;
}

void CosmeticHitStop::cancel(uint64_t entityId)
{
	const int idx = findSlot(entityId);
	if (idx >= 0)
		m_slots[idx] = Slot();
}

void CosmeticHitStop::clear()
{
	for (uint32_t i = 0; i < kMaxSlots; ++i)
		m_slots[i] = Slot();
}

} // namespace gamefeel
} // namespace nextgen
} // namespace swg
