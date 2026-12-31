// ======================================================================
//
// AtmosphereWaterManager.h
// Next-Gen GL07 Rendering Manager — Physical Sky (Twin Suns), Volumetric Fog, God Rays & Next-Gen Water
// Target: VS2013 (v120) C++11, zero external deps beyond SWG clientGraphics/sharedMath
//
// ======================================================================

#ifndef INCLUDED_AtmosphereWaterManager_H
#define INCLUDED_AtmosphereWaterManager_H

// ======================================================================

#include "sharedMath/Vector.h"
#include "sharedMath/VectorRgba.h"

class Camera;
class Texture;

// ======================================================================

class AtmosphereWaterManager
{
public:

	static const int kMaxGerstnerWaves = 4;

	enum PlanetPreset
	{
		PP_custom    = 0,
		PP_tatooine  = 1, // Twin suns (Tatoo I & II), arid Rayleigh/Mie gold haze
		PP_naboo     = 2, // Lush blue Rayleigh sky, humid valley height fog, turquoise water
		PP_corellia  = 3, // Temperate sky, soft god rays, clear coastal water
		PP_endor     = 4, // Dense forest canopy shafts, emerald height fog
		PP_dathomir  = 5, // Crimson eerie haze, low Mie scatter
		PP_hoth      = 6, // Crisp arctic blue, ice glare, high snow mist
		PP_mustafar  = 7  // Volcanic ash fog, amber-red scattering
	};

	struct SunParams
	{
		Vector directionToSun;
		Vector color;
		float  intensity;
		float  angularRadiusDeg;
		bool   enabled;

		SunParams();
	};

	struct AtmosphereConfig
	{
		PlanetPreset preset;
		bool         skyEnabled;
		SunParams    primarySun;
		SunParams    secondarySun;          // Tatooine twin sun support!
		Vector       rayleighCoeff;
		float        rayleighHeightScale;
		float        mieCoeff;
		float        mieHeightScale;
		float        mieAnisotropyG;        // Henyey-Greenstein g (-1..1, typical 0.76)
		Vector       ozoneAbsorption;
		float        exposure;
		float        starVisibility;        // 0=day, 1=night

		// Exponential height fog + half-res raymarched volumetric fog
		bool         heightFogEnabled;
		Vector       fogColor;
		float        fogDensity;
		float        fogHeightFalloff;
		float        fogBaseHeight;
		float        fogStartDistance;
		bool         volumetricFogEnabled;
		float        volumetricDensity;
		float        volumetricMaxDistance;
		int          volumetricSteps;       // 8..24

		// God / Crepuscular rays
		bool         godRaysEnabled;
		float        godRayIntensity;
		float        godRayDensity;
		float        godRayWeight;
		float        godRayDecay;
		int          godRaySamples;         // 16..48

		AtmosphereConfig();
	};

	struct GerstnerWave
	{
		float dirX;
		float dirZ;
		float steepness;   // Q [0..1]
		float wavelength;  // meters
		float speed;       // meters/sec

		GerstnerWave();
		GerstnerWave(float dx, float dz, float q, float wl, float spd);
	};

	struct WaterConfig
	{
		bool         waterEnabled;
		float        waterHeightY;
		GerstnerWave waves[kMaxGerstnerWaves];
		Vector       shallowColor;
		Vector       deepColor;
		Vector       absorptionRGB;         // Beer-Lambert extinction per meter
		float        refractionStrength;
		float        reflectionStrength;
		float        foamDepthThreshold;    // meters from shoreline
		float        foamIntensity;
		float        flowMapSpeed;
		float        flowMapStrength;
		float        causticsIntensity;
		float        causticsScale;
		float        causticsSpeed;
		float        underwaterFogDensity;
		Vector       underwaterTint;
		// Weather wetness / rain ripples
		float        rainIntensity;         // 0=dry, 1=heavy storm
		float        wetness;               // 0=dry, 1=soaked surfaces
		float        rippleScale;
		float        rippleSpeed;

		WaterConfig();
	};

public:

	static void install();
	static void remove();

	static bool isInstalled();
	static bool isSupported();
	static bool isEnabled();
	static void setEnabled(bool enabled);

	static void applyPlanetPreset(PlanetPreset preset);
	static PlanetPreset getPlanetPreset();

	static void setAtmosphereConfig(AtmosphereConfig const & config);
	static AtmosphereConfig const & getAtmosphereConfig();

	static void setWaterConfig(WaterConfig const & config);
	static WaterConfig const & getWaterConfig();

	static void setRainAndWetness(float rainIntensity, float wetness);

	// Lifecycle
	// Also used by renderers with their own textures and shader uniforms.
	static void updateFrame(Camera const * camera, float elapsedSeconds, bool isCameraUnderwater);
	static void preSceneRender(Camera const * camera, float elapsedSeconds, bool isCameraUnderwater);
	static void preSceneRender();
	static void postSceneRender();

	// Optional external INTZ depth texture hook
	static void setDepthBufferTexture(Texture const * depthTexture);
	static Texture const * getDepthBufferTexture();

	// Owned half-res volumetric fog, god rays, refraction & caustics render targets
	static Texture * getVolumetricFogTexture();
	static Texture * getGodRaysTexture();
	static Texture * getRefractionTexture();
	static Texture * getCausticsTexture();

	static float getAccumulatedTime();
	static bool isCameraUnderwater();

	// Sun screen UV projection helper for god rays (returns false if behind camera)
	static bool projectSunToScreenUv(Camera const * camera, Vector const & dirToSun, float & outU, float & outV, float & outVis);

	// Constant buffer packers matching ps_3_0 (PSCR_userConstant = c8+) / vs_3_0 shader registers
	// fillSkyPixelConstants:   7 regs -> c8..c14
	// fillFogPixelConstants:   9 regs -> c8..c12 + gInvViewProj c13..c16
	// fillWaterPixelConstants: 7 regs -> c8..c14
	static int fillSkyPixelConstants(VectorRgba * outConstants, int maxCount);
	static int fillFogPixelConstants(Camera const * camera, VectorRgba * outConstants, int maxCount);
	static int fillGodRayPixelConstants(Camera const * camera, VectorRgba * outConstants, int maxCount);
	static int fillWaterVertexConstants(VectorRgba * outConstants, int maxCount);
	static int fillWaterPixelConstants(Camera const * camera, VectorRgba * outConstants, int maxCount);
	static int fillCausticsPixelConstants(VectorRgba * outConstants, int maxCount);
	static int fillUnderwaterPixelConstants(Camera const * camera, VectorRgba * outConstants, int maxCount);

private:

	static void deviceLost();
	static void deviceRestored();
	static void allocateResources();
	static void releaseResources();

	AtmosphereWaterManager();
	AtmosphereWaterManager(AtmosphereWaterManager const &);
	AtmosphereWaterManager & operator =(AtmosphereWaterManager const &);
	~AtmosphereWaterManager();
};

// ======================================================================

#endif
