// ======================================================================
//
// WeatherSurfaceController.cpp
//
// Strict VS2013 (v120) / C++11 compatible implementation.
//
// ======================================================================

#include "WeatherSurfaceController.h"

#include <cmath>
#include <cstring>
#if defined(_MSC_VER) && (_MSC_VER < 1900)
#  include <float.h>
#endif

#ifdef SWG_NEXTGEN_WITH_SWG_HEADERS
#  include "sharedObject/CellProperty.h"
#endif

namespace swg
{
namespace nextgen
{
namespace worldfx
{

namespace
{
	const float kPi     = 3.14159265358979323846f;
	const float kTwoPi  = 6.28318530717958647692f;
	const float kMinLen = 1.0e-5f;

	bool isFiniteF(float v)
	{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
		return _finite(static_cast<double>(v)) != 0;
#else
		return std::isfinite(v) != 0;
#endif
	}

	float clampFloat(float v, float lo, float hi)
	{
		if (!isFiniteF(v)) return lo;
		if (v < lo) return lo;
		if (v > hi) return hi;
		return v;
	}

	float saturate(float v)
	{
		return clampFloat(v, 0.0f, 1.0f);
	}

	// Frame-rate independent exponential smoothing factor: 1 - exp(-rate * dt)
	float smoothAlpha(float rate, float dt)
	{
		if (rate <= 0.0f || dt <= 0.0f)
			return 0.0f;
		return saturate(1.0f - std::exp(-rate * dt));
	}

	float expApproach(float current, float target, float rate, float dt)
	{
		const float a = smoothAlpha(rate, dt);
		return current + (target - current) * a;
	}

	Vec2 normalizeXZ(float x, float z, const Vec2 &fallback)
	{
		if (!isFiniteF(x) || !isFiniteF(z))
			return fallback;
		const float lenSq = x * x + z * z;
		if (!isFiniteF(lenSq) || lenSq < kMinLen * kMinLen)
			return fallback;
		const float invLen = 1.0f / std::sqrt(lenSq);
		if (!isFiniteF(invLen))
			return fallback;
		return Vec2(x * invLen, z * invLen);
	}

	float computeDistanceSq(const GrassInteractor &g, const Vec3 &p)
	{
		const float dx = g.x - p.x;
		const float dy = g.y - p.y;
		const float dz = g.z - p.z;
		return dx * dx + dy * dy + dz * dz;
	}
} // anonymous namespace

// ======================================================================

WeatherSurfaceController::WeatherSurfaceController()
	: m_config()
	, m_targets()
	, m_wetness(0.0f)
	, m_snowAmount(0.0f)
	, m_rainIntensity(0.0f)
	, m_puddleAmount(0.0f)
	, m_windDirXZ(1.0f, 0.0f)
	, m_windSpeed(0.0f)
	, m_gustBase(0.0f)
	, m_gustEffective(0.0f)
	, m_elapsedTime(0.0f)
	, m_gustPhase(0.0f)
	, m_worldCell(0)
	, m_activeCell(0)
	, m_exteriorCallback(0)
	, m_exteriorCallbackUserData(0)
	, m_interiorOverrideEnabled(false)
	, m_interiorOverrideValue(false)
	, m_isInterior(false)
	, m_interactorCount(0)
	, m_zeroInteractor(0.0f, 0.0f, 0.0f, 0.0f)
{
	for (int i = 0; i < kMaxGrassInteractors; ++i)
	{
		m_interactors[i] = GrassInteractor();
		m_interactorDistSq[i] = 0.0f;
	}
}

WeatherSurfaceController::WeatherSurfaceController(const WeatherSurfaceConfig &config)
	: m_config(config)
	, m_targets()
	, m_wetness(0.0f)
	, m_snowAmount(0.0f)
	, m_rainIntensity(0.0f)
	, m_puddleAmount(0.0f)
	, m_windDirXZ(1.0f, 0.0f)
	, m_windSpeed(0.0f)
	, m_gustBase(0.0f)
	, m_gustEffective(0.0f)
	, m_elapsedTime(0.0f)
	, m_gustPhase(0.0f)
	, m_worldCell(0)
	, m_activeCell(0)
	, m_exteriorCallback(0)
	, m_exteriorCallbackUserData(0)
	, m_interiorOverrideEnabled(false)
	, m_interiorOverrideValue(false)
	, m_isInterior(false)
	, m_interactorCount(0)
	, m_zeroInteractor(0.0f, 0.0f, 0.0f, 0.0f)
{
	for (int i = 0; i < kMaxGrassInteractors; ++i)
	{
		m_interactors[i] = GrassInteractor();
		m_interactorDistSq[i] = 0.0f;
	}
}

WeatherSurfaceController::~WeatherSurfaceController()
{
}

void WeatherSurfaceController::setConfig(const WeatherSurfaceConfig &config)
{
	m_config = config;
}

void WeatherSurfaceController::reset()
{
	m_targets = WeatherSurfaceTargets();
	m_elapsedTime = 0.0f;
	m_gustPhase = 0.0f;
	m_windDirXZ = Vec2(1.0f, 0.0f);
	m_worldCell = 0;
	m_activeCell = 0;
	m_exteriorCallback = 0;
	m_exteriorCallbackUserData = 0;
	m_interiorOverrideEnabled = false;
	m_interiorOverrideValue = false;
	m_isInterior = false;
	zeroEffectiveState();
	clearInteractors();
}

void WeatherSurfaceController::zeroEffectiveState()
{
	m_wetness = 0.0f;
	m_snowAmount = 0.0f;
	m_rainIntensity = 0.0f;
	m_puddleAmount = 0.0f;
	m_windSpeed = 0.0f;
	m_gustBase = 0.0f;
	m_gustEffective = 0.0f;
}

void WeatherSurfaceController::snapToTargets()
{
	m_isInterior = evaluateIsInterior();
	if (m_isInterior)
	{
		zeroEffectiveState();
		return;
	}

	m_wetness = saturate(m_targets.wetness);
	m_snowAmount = saturate(m_targets.snowAmount);
	m_rainIntensity = saturate(m_targets.rainIntensity);
	m_puddleAmount = saturate(m_wetness * saturate(m_targets.puddleBias));
	m_windDirXZ = normalizeXZ(m_targets.windDirXZ.x, m_targets.windDirXZ.y, m_windDirXZ);
	m_windSpeed = clampFloat(m_targets.windSpeed, 0.0f, m_config.maxWindSpeed);
	m_gustBase = saturate(m_targets.gustStrength);
	m_gustEffective = m_gustBase;
}

// ======================================================================
// Interior / .pob cell gating
// ======================================================================

bool WeatherSurfaceController::evaluateIsInterior() const
{
	if (m_interiorOverrideEnabled)
		return m_interiorOverrideValue;

	if (m_exteriorCallback != 0)
		return !m_exteriorCallback(m_activeCell, m_exteriorCallbackUserData);

	if (m_activeCell == 0)
		return false;

	if (m_worldCell != 0)
		return (m_activeCell != m_worldCell);

	// No worldCell set and no callback: remain exterior until configured.
	return false;
}

void WeatherSurfaceController::setWorldCell(const CellProperty *worldCell)
{
	m_worldCell = worldCell;
	m_isInterior = evaluateIsInterior();
	if (m_isInterior && m_config.zeroImmediatelyInInterior)
		zeroEffectiveState();
}

void WeatherSurfaceController::setActiveCell(const CellProperty *activeCell)
{
	m_activeCell = activeCell;
	m_isInterior = evaluateIsInterior();
	if (m_isInterior && m_config.zeroImmediatelyInInterior)
		zeroEffectiveState();
}

void WeatherSurfaceController::setExteriorCellCallback(IsExteriorCellCallback callback, void *userData)
{
	m_exteriorCallback = callback;
	m_exteriorCallbackUserData = userData;
	m_isInterior = evaluateIsInterior();
	if (m_isInterior && m_config.zeroImmediatelyInInterior)
		zeroEffectiveState();
}

void WeatherSurfaceController::setInteriorOverride(bool enabled, bool isInterior)
{
	m_interiorOverrideEnabled = enabled;
	m_interiorOverrideValue = isInterior;
	m_isInterior = evaluateIsInterior();
	if (m_isInterior && m_config.zeroImmediatelyInInterior)
		zeroEffectiveState();
}

void WeatherSurfaceController::updateActiveCellFromSwg(const CellProperty *activeCell)
{
#ifdef SWG_NEXTGEN_WITH_SWG_HEADERS
	setWorldCell(CellProperty::getWorldCellProperty());
#endif
	setActiveCell(activeCell);
}

// ======================================================================
// Targets & update
// ======================================================================

void WeatherSurfaceController::setTargets(const WeatherSurfaceTargets &targets)
{
	m_targets.wetness = saturate(targets.wetness);
	m_targets.snowAmount = saturate(targets.snowAmount);
	m_targets.rainIntensity = saturate(targets.rainIntensity);
	m_targets.puddleBias = saturate(targets.puddleBias);
	m_targets.windDirXZ = normalizeXZ(targets.windDirXZ.x, targets.windDirXZ.y, m_targets.windDirXZ);
	m_targets.windSpeed = clampFloat(targets.windSpeed, 0.0f, m_config.maxWindSpeed);
	m_targets.gustStrength = saturate(targets.gustStrength);
}

void WeatherSurfaceController::setTargetWetness(float wetness)
{
	m_targets.wetness = saturate(wetness);
}

void WeatherSurfaceController::setTargetSnowAmount(float snowAmount)
{
	m_targets.snowAmount = saturate(snowAmount);
}

void WeatherSurfaceController::setTargetRainIntensity(float rainIntensity)
{
	m_targets.rainIntensity = saturate(rainIntensity);
}

void WeatherSurfaceController::setTargetPuddleBias(float puddleBias)
{
	m_targets.puddleBias = saturate(puddleBias);
}

void WeatherSurfaceController::setTargetWind(float dirX, float dirZ, float speed, float gustStrength)
{
	m_targets.windDirXZ = normalizeXZ(dirX, dirZ, m_targets.windDirXZ);
	m_targets.windSpeed = clampFloat(speed, 0.0f, m_config.maxWindSpeed);
	m_targets.gustStrength = saturate(gustStrength);
}

void WeatherSurfaceController::update(float elapsedTimeSec)
{
	const float dt = (elapsedTimeSec > 0.0f) ? clampFloat(elapsedTimeSec, 0.0f, 0.5f) : 0.0f;
	m_elapsedTime += dt;

	// Re-evaluate .pob interior status every frame in case CellProperty changed.
	m_isInterior = evaluateIsInterior();

	if (m_isInterior)
	{
		if (m_config.zeroImmediatelyInInterior)
		{
			zeroEffectiveState();
			return;
		}
		else
		{
			m_wetness       = expApproach(m_wetness, 0.0f, m_config.wetnessDryRate * 4.0f, dt);
			m_snowAmount    = expApproach(m_snowAmount, 0.0f, m_config.snowMeltRate * 4.0f, dt);
			m_rainIntensity = expApproach(m_rainIntensity, 0.0f, m_config.rainSmoothRate * 4.0f, dt);
			m_puddleAmount  = expApproach(m_puddleAmount, 0.0f, m_config.wetnessDryRate * 4.0f, dt);
			m_windSpeed     = expApproach(m_windSpeed, 0.0f, m_config.windSpeedSmoothRate * 4.0f, dt);
			m_gustBase      = expApproach(m_gustBase, 0.0f, m_config.gustSmoothRate * 4.0f, dt);
			m_gustEffective = 0.0f;
			return;
		}
	}

	// Asymmetric smoothing: surfaces wet faster than they dry, snow melts faster than it builds.
	const float wetTarget = saturate(m_targets.wetness);
	const float wetRate = (wetTarget >= m_wetness) ? m_config.wetnessRiseRate : m_config.wetnessDryRate;
	m_wetness = saturate(expApproach(m_wetness, wetTarget, wetRate, dt));

	const float snowTarget = saturate(m_targets.snowAmount);
	const float snowRate = (snowTarget >= m_snowAmount) ? m_config.snowAccumulateRate : m_config.snowMeltRate;
	m_snowAmount = saturate(expApproach(m_snowAmount, snowTarget, snowRate, dt));

	m_rainIntensity = saturate(expApproach(m_rainIntensity, saturate(m_targets.rainIntensity), m_config.rainSmoothRate, dt));

	// Puddle pooling lags slightly behind wetness and favors active rain.
	const float targetPuddle = saturate(m_wetness * m_wetness * saturate(m_targets.puddleBias) + m_rainIntensity * 0.25f * m_wetness);
	const float puddleRate = (targetPuddle >= m_puddleAmount) ? (m_config.wetnessRiseRate * 0.7f) : (m_config.wetnessDryRate * 0.8f);
	m_puddleAmount = saturate(expApproach(m_puddleAmount, targetPuddle, puddleRate, dt));

	// Wind direction angular interpolation on the XZ unit circle (breaks 180-deg antiparallel lock).
	const Vec2 targetDir = normalizeXZ(m_targets.windDirXZ.x, m_targets.windDirXZ.y, m_windDirXZ);
	const Vec2 curDir = normalizeXZ(m_windDirXZ.x, m_windDirXZ.y, targetDir);
	const float dirAlpha = smoothAlpha(m_config.windDirSmoothRate, dt);
	const float dot = clampFloat(curDir.x * targetDir.x + curDir.y * targetDir.y, -1.0f, 1.0f);
	const float cross = curDir.x * targetDir.y - curDir.y * targetDir.x;
	float angle = std::atan2(cross, dot);
	// Deterministic turn direction when nearly antiparallel (avoid -0.0f tie / lerp snap-back).
	if (dot < -0.999f && std::fabs(cross) < kMinLen)
		angle = kPi;
	const float step = angle * dirAlpha;
	const float cosStep = std::cos(step);
	const float sinStep = std::sin(step);
	const float nx = curDir.x * cosStep - curDir.y * sinStep;
	const float nz = curDir.x * sinStep + curDir.y * cosStep;
	m_windDirXZ = normalizeXZ(nx, nz, targetDir);

	const float targetSpeed = clampFloat(m_targets.windSpeed, 0.0f, m_config.maxWindSpeed);
	m_windSpeed = clampFloat(expApproach(m_windSpeed, targetSpeed, m_config.windSpeedSmoothRate, dt), 0.0f, m_config.maxWindSpeed);

	m_gustBase = saturate(expApproach(m_gustBase, saturate(m_targets.gustStrength), m_config.gustSmoothRate, dt));

	// Procedural two-octave gust envelope so wind feels organic rather than sinusoidal.
	m_gustPhase += dt * m_config.gustFrequencyHz * kTwoPi;
	if (m_gustPhase > kTwoPi * 64.0f)
		m_gustPhase -= kTwoPi * 64.0f;

	const float waveA = 0.5f + 0.5f * std::sin(m_gustPhase);
	const float waveB = 0.5f + 0.5f * std::sin(m_gustPhase * 2.31f + 1.17f);
	const float waveC = 0.5f + 0.5f * std::sin(m_gustPhase * 0.47f + kPi * 0.35f);
	const float gustEnvelope = saturate(0.25f + 0.75f * (waveA * 0.55f + waveB * 0.30f + waveC * 0.15f));
	m_gustEffective = saturate(m_gustBase * gustEnvelope);
}

// ======================================================================
// Grass interactors (up to 8 spheres)
// ======================================================================

void WeatherSurfaceController::clearInteractors()
{
	m_interactorCount = 0;
	for (int i = 0; i < kMaxGrassInteractors; ++i)
	{
		m_interactors[i] = GrassInteractor(0.0f, 0.0f, 0.0f, 0.0f);
		m_interactorDistSq[i] = 0.0f;
	}
}

bool WeatherSurfaceController::submitInteractor(float x, float y, float z, float radius)
{
	return submitInteractor(GrassInteractor(x, y, z, radius));
}

bool WeatherSurfaceController::submitInteractor(const GrassInteractor &interactor)
{
	if (!isFiniteF(interactor.x) || !isFiniteF(interactor.y) ||
		!isFiniteF(interactor.z) || !isFiniteF(interactor.radius) ||
		!(interactor.radius > 0.0f))
		return false;
	if (m_interactorCount >= kMaxGrassInteractors)
		return false;

	m_interactors[m_interactorCount] = interactor;
	m_interactorDistSq[m_interactorCount] = 0.0f;
	++m_interactorCount;
	return true;
}

void WeatherSurfaceController::setInteractors(const GrassInteractor *items, int count)
{
	clearInteractors();
	if (items == 0 || count <= 0)
		return;

	for (int i = 0; i < count && m_interactorCount < kMaxGrassInteractors; ++i)
		submitInteractor(items[i]);
}

bool WeatherSurfaceController::submitInteractorCulled(const GrassInteractor &interactor, const Vec3 &focusPos)
{
	if (!isFiniteF(interactor.x) || !isFiniteF(interactor.y) ||
		!isFiniteF(interactor.z) || !isFiniteF(interactor.radius) ||
		!(interactor.radius > 0.0f))
		return false;
	if (!isFiniteF(focusPos.x) || !isFiniteF(focusPos.y) || !isFiniteF(focusPos.z))
		return false;

	const float maxDist = m_config.maxInteractorDistance + interactor.radius;
	const float distSq = computeDistanceSq(interactor, focusPos);
	if (!isFiniteF(distSq))
		return false;
	if (maxDist > 0.0f && distSq > maxDist * maxDist)
		return false;

	if (m_interactorCount < kMaxGrassInteractors)
	{
		m_interactors[m_interactorCount] = interactor;
		m_interactorDistSq[m_interactorCount] = distSq;
		++m_interactorCount;
		return true;
	}

	// Replace the farthest existing sphere if the new candidate is closer.
	int farthestIdx = 0;
	float farthestDistSq = m_interactorDistSq[0];
	for (int i = 1; i < kMaxGrassInteractors; ++i)
	{
		if (m_interactorDistSq[i] > farthestDistSq)
		{
			farthestDistSq = m_interactorDistSq[i];
			farthestIdx = i;
		}
	}

	if (distSq < farthestDistSq)
	{
		m_interactors[farthestIdx] = interactor;
		m_interactorDistSq[farthestIdx] = distSq;
		return true;
	}
	return false;
}

int WeatherSurfaceController::getInteractorCount() const
{
	if (m_isInterior)
		return 0;
	return m_interactorCount;
}

const GrassInteractor &WeatherSurfaceController::getInteractor(int index) const
{
	if (m_isInterior || index < 0 || index >= m_interactorCount)
		return m_zeroInteractor;
	return m_interactors[index];
}

// ======================================================================
// Effective readouts & shader constant packing
// ======================================================================

float WeatherSurfaceController::getWetness() const
{
	return m_isInterior ? 0.0f : m_wetness;
}

float WeatherSurfaceController::getSnowAmount() const
{
	return m_isInterior ? 0.0f : m_snowAmount;
}

float WeatherSurfaceController::getPuddleAmount() const
{
	return m_isInterior ? 0.0f : m_puddleAmount;
}

float WeatherSurfaceController::getRainIntensity() const
{
	return m_isInterior ? 0.0f : m_rainIntensity;
}

Vec2 WeatherSurfaceController::getWindDirXZ() const
{
	return m_isInterior ? Vec2(0.0f, 0.0f) : m_windDirXZ;
}

float WeatherSurfaceController::getWindSpeed() const
{
	return m_isInterior ? 0.0f : m_windSpeed;
}

float WeatherSurfaceController::getBaseGustStrength() const
{
	return m_isInterior ? 0.0f : m_gustBase;
}

float WeatherSurfaceController::getEffectiveGustStrength() const
{
	return m_isInterior ? 0.0f : m_gustEffective;
}

void WeatherSurfaceController::fillShaderConstants(WeatherShaderConstants &out) const
{
	std::memset(&out, 0, sizeof(out));

	if (m_isInterior)
	{
		out.timeParams[0] = m_elapsedTime;
		out.timeParams[1] = m_gustPhase;
		out.timeParams[2] = 1.0f; // isInterior = true
		out.timeParams[3] = 0.0f; // zero active interactors indoors
		return;
	}

	out.surfaceWeather[0] = m_wetness;
	out.surfaceWeather[1] = m_snowAmount;
	out.surfaceWeather[2] = m_puddleAmount;
	out.surfaceWeather[3] = m_rainIntensity;

	out.windParams[0] = m_windDirXZ.x;
	out.windParams[1] = m_windDirXZ.y;
	out.windParams[2] = m_windSpeed;
	out.windParams[3] = m_gustEffective;

	out.timeParams[0] = m_elapsedTime;
	out.timeParams[1] = m_gustPhase;
	out.timeParams[2] = 0.0f;
	out.timeParams[3] = static_cast<float>(m_interactorCount);

	for (int i = 0; i < m_interactorCount && i < kMaxGrassInteractors; ++i)
	{
		out.interactors[i][0] = m_interactors[i].x;
		out.interactors[i][1] = m_interactors[i].y;
		out.interactors[i][2] = m_interactors[i].z;
		out.interactors[i][3] = m_interactors[i].radius;
	}
}

} // namespace worldfx
} // namespace nextgen
} // namespace swg
