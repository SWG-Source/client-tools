// ======================================================================
//
// CascadedShadowMapManager.h
// Next-Gen GL07 Rendering Manager — 4-Cascade Shadow Atlas, Contact Shadows & Cloud Shadows
// Target: VS2013 (v120) C++11, zero external deps beyond SWG clientGraphics/sharedMath
//
// ======================================================================

#ifndef INCLUDED_CascadedShadowMapManager_H
#define INCLUDED_CascadedShadowMapManager_H

// ======================================================================

#include "clientGraphics/Graphics.def"
#include "sharedMath/Vector.h"
#include "sharedMath/VectorRgba.h"

class Camera;
class Texture;
class Transform;

// ======================================================================

class CascadedShadowMapManager
{
public:

	static const int kMaxCascades = 4;
	static const int kDefaultAtlasSize = 4096;
	static const int kDefaultTileSize = 2048;

	enum Quality
	{
		Q_off = 0,
		Q_low = 1,
		Q_medium = 2,
		Q_high = 3,
		Q_ultra = 4
	};

	struct CascadeData
	{
		GlMatrix4x4 lightView;
		GlMatrix4x4 lightProj;
		GlMatrix4x4 lightViewProj;
		GlMatrix4x4 worldToAtlasUv;
		float       splitNear;
		float       splitFar;
		float       texelWorldSize;
		float       biasScale;
		float       normalBias;
		float       atlasOffsetU;
		float       atlasOffsetV;
		float       atlasScaleU;
		float       atlasScaleV;
	};

	struct Config
	{
		Quality quality;
		int     atlasSize;          // 2x2 grid -> tileSize = atlasSize / 2
		int     cascadeCount;       // 1..4 (default 4)
		float   maxShadowDistance;  // meters (default 250.0f)
		float   splitLambda;        // practical split blend 0=linear, 1=log (default 0.72f)
		float   cascadeBlendFrac;   // overlap blend fraction (default 0.08f)
		float   depthBias;          // constant bias in light depth [0,1]
		float   slopeBias;          // slope-scaled bias multiplier
		float   normalBias;         // world-space normal offset in meters
		bool    pcssEnabled;        // variable penumbra blocker search
		float   lightSizeWorld;     // virtual sun disc size for PCSS
		bool    contactShadowsEnabled;
		float   contactShadowLength;
		int     contactShadowSteps;
		bool    cloudShadowsEnabled;
		float   cloudShadowStrength;
		float   cloudShadowScale;
		float   cloudShadowSpeedX;
		float   cloudShadowSpeedZ;
		float   shadowStrength;     // 0=none, 1=full darkness modulation

		Config();
	};

public:

	static void install();
	static void remove();

	static bool isInstalled();
	static bool isSupported();
	static bool isEnabled();
	static void setEnabled(bool enabled);

	static void setQuality(Quality quality);
	static Quality getQuality();

	static void setConfig(Config const & config);
	static Config const & getConfig();

	// Scene lifecycle (matches SWG PostProcessingEffectsManager pattern)
	static void preSceneRender(Camera const * camera, Vector const & lightDirectionWorld, float elapsedSeconds);
	static void postSceneRender();

	// Zero-arg convenience wrappers for hooks that pass state separately
	static void preSceneRender();

	// Optional INTZ depth texture hook for D3D9.
	static void setDepthBufferTexture(Texture const * depthTexture);
	static Texture const * getDepthBufferTexture();

	// Render-target access for cascade pass rendering (tile 0..3 inside 2x2 atlas)
	static Texture * getAtlasTexture();
	static bool beginCascadePass(int cascadeIndex);
	static void endCascadePass();
	static int getActiveCascadeIndex();

	// Computed cascade matrices & split bounds
	static CascadeData const & getCascade(int cascadeIndex);
	static void getSplitDistances(float outSplits[kMaxCascades]);
	static float getAccumulatedTime();

	// Export packed float4 shader constants for ps_3_0 binding via PSCR_userConstant (c8+)
	// Matches both lighting/csm_composite_ps30.hlsl and gl07_parity/csm_shadow_atlas_ps30.hlsl.
	// Matrices are packed so default HLSL column_major mul(v, M) matches the CPU transform.
	// c8..c23:  4x worldToAtlasUv (transposed from row-vector D3D9 layout -> 4 registers each)
	// c24:      splitFar[0..3]
	// c25:      (texelSizeX, texelSizeY, blendFrac, shadowStrength)
	// c26:      (depthBias, slopeBias, normalBias, lightSizeWorld)
	// c27:      (lightDirWorld.xyz, pcssEnabled ? 1 : 0)
	// c28:      (contactLen, contactSteps, contactEnabled ? 1 : 0, atlasTileScale)
	// c29:      (cloudScale, cloudSpeedX, cloudSpeedZ, cloudEnabled ? 1 : 0)
	// c30:      (cloudStrength, timeSeconds, cascadeCount, qualityLevel)
	// c31..c34: camera invViewProj (clip -> world, column-vector rows -> default HLSL mul(v, M))
	// c35..c38: camera viewProj    (world -> clip, column-vector rows -> default HLSL mul(v, M))
	// c39:      (cameraPosWorld.xyz, farFadeFrac)
	static int fillCompositePixelConstants(VectorRgba * outConstants, int maxCount);
	static void uploadCompositePixelConstants();

	// Pure math helpers (public so unit tests & bridges can call directly)
	// Computes camera-space splits and row-vector light transforms without touching
	// the device, the desktop atlas or the manager's installed state.
	static bool computeCascades(Camera const & camera, Vector const & lightDirToSun, Config const & config, CascadeData (&out)[kMaxCascades]);
	static void computePracticalSplits(float nearPlane, float farPlane, int cascadeCount, float lambda, float outSplits[kMaxCascades + 1]);
	static void computeOrthoMatrixD3D9(float left, float right, float bottom, float top, float zNear, float zFar, GlMatrix4x4 & outProj);
	static void computeLookAtMatrixLH(Vector const & eye, Vector const & target, Vector const & upHint, GlMatrix4x4 & outView);
	static void multiplyMatrix4x4(GlMatrix4x4 const & a, GlMatrix4x4 const & b, GlMatrix4x4 & out);
	static Vector transformPoint4x4(GlMatrix4x4 const & m, Vector const & p);

private:

	static void deviceLost();
	static void deviceRestored();
	static void allocateResources();
	static void releaseResources();

	CascadedShadowMapManager();
	CascadedShadowMapManager(CascadedShadowMapManager const &);
	CascadedShadowMapManager & operator =(CascadedShadowMapManager const &);
	~CascadedShadowMapManager();
};

// ======================================================================

#endif
