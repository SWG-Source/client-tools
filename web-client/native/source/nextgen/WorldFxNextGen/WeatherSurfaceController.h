// ======================================================================
//
// WeatherSurfaceController.h
//
// Client-side surface weather & foliage interaction controller for
// SWG Next-Gen:
//   - Smoothed wetness, puddle amount, rain intensity, snow amount
//   - Smoothed wind direction (XZ), wind speed, and procedural gusts
//   - Up to 8 nearby grass/foliage interactor spheres (x, y, z, r)
//   - Automatic zeroing inside .pob interior cells via CellProperty
//     (CellProperty::getWorldCellProperty() check or decoupled callback)
//   - Direct GPU constant-buffer struct
//
// Strict VS2013 (v120) / C++11 compatible. Zero heap allocations.
//
// ======================================================================

#ifndef INCLUDED_WeatherSurfaceController_H
#define INCLUDED_WeatherSurfaceController_H

#include <stdint.h>
#include <stddef.h>

#ifdef SWG_NEXTGEN_WITH_SHARED_MATH
#  include "sharedMath/Vector.h"
#endif

// Forward declaration matching SWG sharedObject/CellProperty.h
class CellProperty;

namespace swg
{
namespace nextgen
{
namespace worldfx
{

// ----------------------------------------------------------------------
// Lightweight POD math types (LH Y-up matching SWG conventions)
// ----------------------------------------------------------------------

struct Vec2
{
	float x;
	float y;

	Vec2() : x(0.0f), y(0.0f) {}
	Vec2(float ix, float iy) : x(ix), y(iy) {}
};

struct Vec3
{
	float x;
	float y;
	float z;

	Vec3() : x(0.0f), y(0.0f), z(0.0f) {}
	Vec3(float ix, float iy, float iz) : x(ix), y(iy), z(iz) {}

#ifdef SWG_NEXTGEN_WITH_SHARED_MATH
	explicit Vec3(const Vector &v) : x(v.x), y(v.y), z(v.z) {}
	Vector toSwgVector() const { return Vector(x, y, z); }
#endif
};

struct Vec4
{
	float x;
	float y;
	float z;
	float w;

	Vec4() : x(0.0f), y(0.0f), z(0.0f), w(0.0f) {}
	Vec4(float ix, float iy, float iz, float iw) : x(ix), y(iy), z(iz), w(iw) {}
};

// ----------------------------------------------------------------------
// Grass / foliage interactor sphere
// ----------------------------------------------------------------------

struct GrassInteractor
{
	float x;
	float y;
	float z;
	float radius;

	GrassInteractor() : x(0.0f), y(0.0f), z(0.0f), radius(0.0f) {}
	GrassInteractor(float ix, float iy, float iz, float ir)
		: x(ix), y(iy), z(iz), radius(ir) {}

#ifdef SWG_NEXTGEN_WITH_SHARED_MATH
	GrassInteractor(const Vector &pos, float ir)
		: x(pos.x), y(pos.y), z(pos.z), radius(ir) {}
#endif
};

// ----------------------------------------------------------------------
// Raw climate / weather targets driven by SWG weather manager or biome
// ----------------------------------------------------------------------

struct WeatherSurfaceTargets
{
	float wetness;          // [0, 1] surface dampness
	float snowAmount;       // [0, 1] snow accumulation coverage
	float rainIntensity;    // [0, 1] active rainfall (drives puddle ripples)
	float puddleBias;       // [0, 1] multiplier for puddle pooling from wetness
	Vec2  windDirXZ;        // Normalized world XZ direction wind blows toward
	float windSpeed;        // >= 0.0f (world units / second)
	float gustStrength;     // [0, 1] base gust intensity envelope

	WeatherSurfaceTargets()
		: wetness(0.0f)
		, snowAmount(0.0f)
		, rainIntensity(0.0f)
		, puddleBias(0.65f)
		, windDirXZ(1.0f, 0.0f)
		, windSpeed(1.5f)
		, gustStrength(0.25f)
	{}
};

// ----------------------------------------------------------------------
// Smoothing rates & behavior config
// ----------------------------------------------------------------------

struct WeatherSurfaceConfig
{
	float wetnessRiseRate;         // exponential rate while getting wetter
	float wetnessDryRate;          // exponential rate while drying
	float snowAccumulateRate;      // exponential rate while accumulating
	float snowMeltRate;            // exponential rate while melting
	float rainSmoothRate;          // exponential rate for rain intensity
	float windDirSmoothRate;       // exponential rate for wind direction
	float windSpeedSmoothRate;     // exponential rate for wind speed
	float gustSmoothRate;          // exponential rate for gust base strength
	float gustFrequencyHz;         // primary procedural gust wave frequency
	float maxWindSpeed;            // safety clamp for shader stability
	float maxInteractorDistance;   // cull radius around focus/camera position
	bool  zeroImmediatelyInInterior; // true: hard-zero inside .pob cell

	WeatherSurfaceConfig()
		: wetnessRiseRate(0.35f)
		, wetnessDryRate(0.08f)
		, snowAccumulateRate(0.06f)
		, snowMeltRate(0.12f)
		, rainSmoothRate(0.90f)
		, windDirSmoothRate(0.50f)
		, windSpeedSmoothRate(0.75f)
		, gustSmoothRate(0.65f)
		, gustFrequencyHz(0.18f)
		, maxWindSpeed(25.0f)
		, maxInteractorDistance(48.0f)
		, zeroImmediatelyInInterior(true)
	{}
};

// ----------------------------------------------------------------------
// Packed GPU shader constants
// Upload directly via SetVertexShaderConstantF / SetPixelShaderConstantF
// ----------------------------------------------------------------------

struct WeatherShaderConstants
{
	// x = wetness, y = snowAmount, z = puddleAmount, w = rainIntensity
	float surfaceWeather[4];
	// x = windDirX, y = windDirZ, z = windSpeed, w = effectiveGustStrength
	float windParams[4];
	// x = elapsedTimeSec, y = gustPhase, z = isInterior (1/0), w = activeInteractorCount
	float timeParams[4];
	// Up to 8 grass interactor spheres: (x, y, z, radius)
	float interactors[8][4];
};

// ----------------------------------------------------------------------
// WeatherSurfaceController
// ----------------------------------------------------------------------

class WeatherSurfaceController
{
public:
	enum { kMaxGrassInteractors = 8 };

	// Optional decoupled callback to classify whether a cell is exterior.
	// Return true for exterior/world cell, false for .pob interior cells.
	typedef bool (*IsExteriorCellCallback)(const CellProperty *activeCell, void *userData);

public:
	WeatherSurfaceController();
	explicit WeatherSurfaceController(const WeatherSurfaceConfig &config);
	~WeatherSurfaceController();

	// Configuration
	void setConfig(const WeatherSurfaceConfig &config);
	const WeatherSurfaceConfig &getConfig() const { return m_config; }

	// Reset smoothed values and interactors to dry/calm defaults
	void reset();

	// Immediate snap to current targets (useful on zone load / teleport)
	void snapToTargets();

	// ------------------------------------------------------------------
	// Cell / Interior gating (.pob protection)
	// ------------------------------------------------------------------

	// Set the world cell pointer (pass CellProperty::getWorldCellProperty())
	// Used when no custom IsExteriorCellCallback is installed.
	void setWorldCell(const CellProperty *worldCell);

	// Set the active camera/player cell pointer. When activeCell != NULL
	// and activeCell != worldCell, weather and interactors auto-zero.
	void setActiveCell(const CellProperty *activeCell);

	// Optional custom exterior check callback (overrides pointer compare).
	void setExteriorCellCallback(IsExteriorCellCallback callback, void *userData);

	// Manual interior override for testing or scripted cutscenes.
	void setInteriorOverride(bool enabled, bool isInterior);

	// Convenience helper that queries CellProperty::getWorldCellProperty()
	// directly when compiled with SWG_NEXTGEN_WITH_SWG_HEADERS.
	void updateActiveCellFromSwg(const CellProperty *activeCell);

	// True when currently considered inside a .pob interior cell.
	bool isInsideInteriorCell() const { return m_isInterior; }

	// ------------------------------------------------------------------
	// Weather targets & frame update
	// ------------------------------------------------------------------

	void setTargets(const WeatherSurfaceTargets &targets);
	const WeatherSurfaceTargets &getTargets() const { return m_targets; }

	void setTargetWetness(float wetness);
	void setTargetSnowAmount(float snowAmount);
	void setTargetRainIntensity(float rainIntensity);
	void setTargetPuddleBias(float puddleBias);
	void setTargetWind(float dirX, float dirZ, float speed, float gustStrength);

	// Advance smoothing & procedural gust oscillator (safe for dt <= 0).
	void update(float elapsedTimeSec);

	// ------------------------------------------------------------------
	// Grass / foliage interactor spheres (max 8)
	// ------------------------------------------------------------------

	void clearInteractors();

	// Submit a candidate interactor sphere. Returns true if accepted.
	// Rejects radius <= 0 or submissions beyond kMaxGrassInteractors; use
	// submitInteractorCulled() with focusPos to keep the 8 closest spheres.
	bool submitInteractor(float x, float y, float z, float radius);
	bool submitInteractor(const GrassInteractor &interactor);

	// Replace the active list directly (clamped to kMaxGrassInteractors).
	void setInteractors(const GrassInteractor *items, int count);

	// Submit with camera/focus distance culling: keeps the 8 closest active
	// spheres within config.maxInteractorDistance.
	bool submitInteractorCulled(const GrassInteractor &interactor, const Vec3 &focusPos);

	int getInteractorCount() const;
	const GrassInteractor &getInteractor(int index) const;

	// ------------------------------------------------------------------
	// Effective smoothed readouts (guaranteed 0 inside interior cells)
	// ------------------------------------------------------------------

	float getWetness() const;
	float getSnowAmount() const;
	float getPuddleAmount() const;
	float getRainIntensity() const;
	Vec2  getWindDirXZ() const;
	float getWindSpeed() const;
	float getBaseGustStrength() const;
	float getEffectiveGustStrength() const;
	float getElapsedTime() const { return m_elapsedTime; }

	// Fill packed GPU constant block ready for D3D9 upload.
	void fillShaderConstants(WeatherShaderConstants &out) const;

private:
	bool evaluateIsInterior() const;
	void zeroEffectiveState();

	WeatherSurfaceConfig  m_config;
	WeatherSurfaceTargets m_targets;

	// Smoothed continuous state
	float m_wetness;
	float m_snowAmount;
	float m_rainIntensity;
	float m_puddleAmount;
	Vec2  m_windDirXZ;
	float m_windSpeed;
	float m_gustBase;
	float m_gustEffective;
	float m_elapsedTime;
	float m_gustPhase;

	// Interior cell tracking
	const CellProperty    *m_worldCell;
	const CellProperty    *m_activeCell;
	IsExteriorCellCallback m_exteriorCallback;
	void                  *m_exteriorCallbackUserData;
	bool                   m_interiorOverrideEnabled;
	bool                   m_interiorOverrideValue;
	bool                   m_isInterior;

	// Grass interactor spheres (fixed capacity, zero heap allocations)
	GrassInteractor m_interactors[kMaxGrassInteractors];
	float           m_interactorDistSq[kMaxGrassInteractors];
	int             m_interactorCount;
	GrassInteractor m_zeroInteractor;
};

} // namespace worldfx
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_WeatherSurfaceController_H
