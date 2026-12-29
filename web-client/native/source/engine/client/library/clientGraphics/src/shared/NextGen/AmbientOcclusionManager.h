// ======================================================================
//
// AmbientOcclusionManager.h
// Next-Gen GL07 Rendering Manager — Screen-Space GTAO / Classic SSAO, Cross-Bilateral Blur & Bent Normals
// Target: VS2013 (v120) C++11, zero external deps beyond SWG clientGraphics/sharedMath
//
// ======================================================================

#ifndef INCLUDED_AmbientOcclusionManager_H
#define INCLUDED_AmbientOcclusionManager_H

// ======================================================================

#include "sharedMath/Vector.h"
#include "sharedMath/VectorRgba.h"

class Camera;
class Texture;

// ======================================================================

class AmbientOcclusionManager
{
public:

	static const int kSsaoKernelSize = 16;

	enum Algorithm
	{
		A_off  = 0,
		A_ssao = 1,
		A_gtao = 2
	};

	enum Quality
	{
		Q_off    = 0,
		Q_low    = 1,
		Q_medium = 2,
		Q_high   = 3
	};

	struct Config
	{
		Algorithm algorithm;
		Quality   quality;
		float     intensity;         // AO darkening strength [0..2]
		float     radiusWorld;       // world-space sampling radius in meters
		float     power;             // AO contrast exponent
		float     bias;              // depth/horizon bias to avoid self-occlusion
		float     blurDepthSharpness;// bilateral depth edge sensitivity
		float     blurNormalPower;   // bilateral normal edge sensitivity
		float     fadeStart;         // meters where AO begins fading out
		float     fadeEnd;           // meters where AO reaches 1.0 (unoccluded)
		bool      halfResolution;    // run AO at half viewport res for speed
		bool      bentNormalsEnabled;// output packed bent normals in RGB, AO in A

		Config();
	};

public:

	static void install();
	static void remove();

	static bool isInstalled();
	static bool isSupported();
	static bool isEnabled();
	static void setEnabled(bool enabled);

	static void setAlgorithm(Algorithm algorithm);
	static Algorithm getAlgorithm();

	static void setQuality(Quality quality);
	static Quality getQuality();

	static void setConfig(Config const & config);
	static Config const & getConfig();

	// Lifecycle
	static void preSceneRender(Camera const * camera, float elapsedSeconds);
	static void preSceneRender();
	static void postSceneRender();

	// Optional external INTZ depth texture hook
	static void setDepthBufferTexture(Texture const * depthTexture);
	static Texture const * getDepthBufferTexture();

	// Render targets (bent normal packed in RGB, AO factor in A)
	static Texture * getRawAOTexture();
	static Texture * getBlurTempTexture();
	static Texture * getFinalAOTexture();
	static int getTargetWidth();
	static int getTargetHeight();

	// Pass configuration helpers
	static void getSampleCounts(int & outSliceCount, int & outStepsPerSlice);
	static Vector const * getSsaoHemisphereKernel();

	// Export packed float4 shader constants for ps_3_0 AO pass (PSCR_userConstant = c8+)
	// c8:      (invWidth, invHeight, nearPlane, farPlane)
	// c9:      (tanHalfFovX, tanHalfFovY, radiusWorld, intensity)
	// c10:     (power, bias, sliceCount, stepsPerSlice)
	// c11:     (frameIndex, bentNormalsEnabled, fadeStart, fadeEnd)
	// c12:     (blurDepthSharpness, blurNormalPower, width, height)
	// c13..c28: 16x SSAO hemisphere kernel samples (xyz, 0)
	static int fillAOPixelConstants(VectorRgba * outConstants, int maxCount);
	static void uploadAOPixelConstants();

	// Blur pass constants (dirX, dirY, invW, invH) + depth/normal weights
	static int fillBlurPixelConstants(bool horizontalPass, VectorRgba * outConstants, int maxCount);

private:

	static void generateSsaoKernel();
	static void deviceLost();
	static void deviceRestored();
	static void allocateResources(int width, int height);
	static void releaseResources();

	AmbientOcclusionManager();
	AmbientOcclusionManager(AmbientOcclusionManager const &);
	AmbientOcclusionManager & operator =(AmbientOcclusionManager const &);
	~AmbientOcclusionManager();
};

// ======================================================================

#endif
