// ======================================================================
//
// ReflectionProbeManager.h
// Next-Gen GL07 Rendering Manager — Per-.pob Cell Cubemap Capture, Box-Projected Parallax IBL, Hi-Z SSR & Planar Water
// Target: VS2013 (v120) C++11, zero external deps beyond SWG clientGraphics/sharedMath/sharedObject/sharedCollision
//
// ======================================================================

#ifndef INCLUDED_ReflectionProbeManager_H
#define INCLUDED_ReflectionProbeManager_H

// ======================================================================

#include "clientGraphics/Graphics.def"
#include "clientGraphics/Texture.def"
#include "sharedMath/AxialBox.h"
#include "sharedMath/Vector.h"
#include "sharedMath/VectorRgba.h"

#include <vector>

class Camera;
class CellProperty;
class Texture;
class Transform;

// ======================================================================

class ReflectionProbeManager
{
public:

	static const int kMaxActiveProbes = 16;
	static const int kDefaultCubeSize = 256;
	static const int kDefaultHiZMips = 6;
	static const int kFacesPerCube = 6;

	enum ProbeState
	{
		PS_idle      = 0,
		PS_queued    = 1,
		PS_capturing = 2,
		PS_ready     = 3
	};

	struct ProbeEntry
	{
		CellProperty const * cell;
		uint32               cellNameCrc;
		Texture *            cubemap;
		AxialBox             worldBounds;
		Vector               probeCenterWorld;
		ProbeState           state;
		int                  nextFaceIndex;     // 0..5 -> 1 face captured per frame amortized!
		int                  lastUsedFrame;
		bool                 hasValidBounds;

		ProbeEntry();
	};

	struct Config
	{
		int   cubeResolution;
		int   maxProbes;
		bool  ssrEnabled;
		bool  ssrHiZEnabled;
		int   ssrMaxSteps;
		float ssrMaxDistance;
		float ssrThickness;
		float ssrRoughnessCutoff;
		float ssrEdgeFade;
		bool  planarWaterEnabled;
		float planarWaterHeightY;
		int   planarWaterResolution;
		float planarClipBias;

		Config();
	};

public:

	static void install();
	static void remove();

	static bool isInstalled();
	static bool isSupported();
	static bool isEnabled();
	static void setEnabled(bool enabled);

	static void setConfig(Config const & config);
	static Config const & getConfig();

	// Lifecycle
	static void preSceneRender(Camera const * camera, CellProperty const * activeCell);
	static void preSceneRender();
	static void postSceneRender();

	// Per-.pob cell probe registration & amortized 1-face/frame capture state machine
	static int requestProbeForCell(CellProperty const * cell);
	static void invalidateCellProbe(CellProperty const * cell);
	static void invalidateAllProbes();

	// Begins rendering the single scheduled cubemap face for this frame (returns false if idle)
	static bool beginNextProbeFaceCapture(
		int & outProbeIndex,
		CubeFace & outFace,
		Vector & outEyeWorld,
		Transform & outCameraToWorld);
	static void endProbeFaceCapture();

	static ProbeEntry const * getProbe(int index);
	static int getActiveProbeCount();
	static int getActiveProbeIndexForCell(CellProperty const * cell);
	static int getPendingFaceCaptureCount();

	// Box-projected parallax correction helper using:
	//   CellProperty::getCollisionExtent()->getBoundingBox()
	// transformed by the building's world transform.
	static bool computeCellWorldBounds(CellProperty const * cell, AxialBox & outWorldBox, Vector & outCenterWorld);
	static Vector computeBoxProjectedReflectDir(
		Vector const & worldPos,
		Vector const & worldReflectDir,
		Vector const & probeCenterWorld,
		AxialBox const & boxWorld);

	// Hi-Z SSR pyramid & planar water reflection targets
	static void setDepthBufferTexture(Texture const * depthTexture);
	static Texture * getHiZDepthTexture();
	static Texture * getSsrOutputTexture();
	static Texture * getPlanarWaterTexture();

	// Planar water camera mirror helper
	static bool computePlanarWaterCamera(
		Camera const * mainCamera,
		float waterHeightY,
		Transform & outMirroredCameraToWorld,
		GlMatrix4x4 & outObliqueProjection);

	// Cube face camera basis helper (LH D3D9 cubemap orientation)
	static void buildCubeFaceCameraTransform(Vector const & eyeWorld, CubeFace face, Transform & outCameraToWorld);

	// Shader constant export for box-projected IBL (c0..c2) and Hi-Z SSR (c0..c5)
	static int fillBoxProjIblConstants(ProbeEntry const * probe, VectorRgba * outConstants, int maxCount);
	static int fillSsrPixelConstants(Camera const * camera, VectorRgba * outConstants, int maxCount);

private:

	static int allocateOrEvictProbeSlot(CellProperty const * cell);
	static void deviceLost();
	static void deviceRestored();
	static void allocateGlobalResources();
	static void releaseGlobalResources();
	static void releaseProbeCubemaps();

	ReflectionProbeManager();
	ReflectionProbeManager(ReflectionProbeManager const &);
	ReflectionProbeManager & operator =(ReflectionProbeManager const &);
	~ReflectionProbeManager();
};

// ======================================================================

#endif
