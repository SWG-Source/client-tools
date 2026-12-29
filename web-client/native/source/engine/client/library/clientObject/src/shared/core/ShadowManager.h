// ======================================================================
//
// ShadowManager.h
// asommers
//
// copyright 2003, sony online entertainment
//
// ======================================================================

#ifndef INCLUDED_ShadowManager_H
#define INCLUDED_ShadowManager_H

// ======================================================================

#include "sharedMath/Transform.h"
#include "sharedMath/Vector.h"
#include <vector>

class Camera;
class HardwareIndexBuffer;
class HardwareVertexBuffer;
class Object;

// ======================================================================

class ShadowManager
{
public:

	static void  install ();

	static bool  getEnabled ();
	static void  setEnabled (bool enabled);
	static bool  getEnabledDefault ();

	static bool getAllowed();
	static void setAllowed(bool allowed);

	static bool  getMeshShadowsNone ();
	static void  setMeshShadowsNone (bool meshShadowsNone);
	static bool  getMeshShadowsNoneDefault ();

	static bool  getMeshShadowsVolumetric ();
	static void  setMeshShadowsVolumetric (bool meshShadowsVolumetric);
	static bool  getMeshShadowsVolumetricDefault ();

	static bool  getSkeletalShadowsNone ();
	static void  setSkeletalShadowsNone (bool skeletalShadowsNone);
	static bool  getSkeletalShadowsNoneDefault ();

	static bool  getSkeletalShadowsSimple ();
	static void  setSkeletalShadowsSimple (bool skeletalShadowsSimple);
	static bool  getSkeletalShadowsSimpleDefault ();

	static bool  getSkeletalShadowsVolumetric ();
	static void  setSkeletalShadowsVolumetric (bool skeletalShadowsVolumetric);
	static bool  getSkeletalShadowsVolumetricDefault ();

	static void  setVolumetricShadowDistanceLevel (float volumetricShadowDistanceLevel);

	static float getShadowDetailLevel ();
	static void  setShadowDetailLevel (float shadowDetailLevel);
	static float getShadowDetailLevelDefault ();

	static float getSimpleShadowDistance ();
	static bool  simpleShouldRender (Camera const & camera, Vector const & position_w, float const radius);

	static float getVolumetricShadowDistance ();
	static bool  volumetricShouldRender (Camera const & camera, Vector const & position_w, float const radius);

	// Skinned parts drawn this frame, for the sun map on the card. Valid from beginBodies until the next one.
	struct Body
	{
		HardwareVertexBuffer const * vertices;
		HardwareIndexBuffer const *  indices;
		Transform                    objectToWorld;
		int                          first;
		int                          count;
		bool                         strip;
		Vector                       scale;

		Body () : vertices (0), indices (0), first (0), count (0), strip (false), scale (1.f, 1.f, 1.f) {}
	};
	typedef std::vector<Body> Bodies;

	static void   beginBodies ();
	static void   endBodies ();
	static bool   collectsBodies ();
	static void   addBody (Body const & body);
	static Bodies const & getBodies ();
	// Simple blobs stay away inside this circle, where bodies cast real shadows. Radius 0: blobs everywhere.
	static void   setBodyMap (Vector const & center_w, float radius);

	static float getTimeOfDay();
	static void  setTimeOfDay(float time);

private:

	ShadowManager ();
	ShadowManager (const ShadowManager&);
	ShadowManager& operator= (const ShadowManager&);
};

// ======================================================================

#endif
