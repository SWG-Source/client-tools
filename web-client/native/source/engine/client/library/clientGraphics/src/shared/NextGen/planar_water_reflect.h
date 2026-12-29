// ======================================================================
//
// planar_water_reflect.h
// Next-Gen GL07 Planar Water Reflection Camera Mirror Math & Oblique Near-Plane Clip Matrix
// Pure C++11 (VS2013 v120 compatible), depends only on SWG Graphics.def / sharedMath.
//
// ======================================================================

#ifndef INCLUDED_PlanarWaterReflect_H
#define INCLUDED_PlanarWaterReflect_H

// ======================================================================

#include "clientGraphics/Graphics.def"
#include "sharedMath/Transform.h"
#include "sharedMath/Vector.h"

#include <cmath>
#include <cstring>

// ======================================================================

namespace PlanarWaterReflect
{
	struct Plane
	{
		Vector normal; // unit normal pointing upward (+Y for flat water)
		float  d;      // plane equation: dot(normal, p) + d = 0

		Plane()
		:	normal(0.0f, 1.0f, 0.0f),
			d(0.0f)
		{
		}

		Plane(Vector const & n, float dist)
		:	normal(n),
			d(dist)
		{
			if (normal.magnitudeSquared() > 1.0e-8f)
				normal.normalize();
		}

		static Plane fromPointNormal(Vector const & point, Vector const & unitNormal)
		{
			Vector n = unitNormal;
			if (n.magnitudeSquared() > 1.0e-8f)
				n.normalize();
			return Plane(n, -n.dot(point));
		}

		static Plane horizontalWater(float waterHeightY)
		{
			return Plane(Vector(0.0f, 1.0f, 0.0f), -waterHeightY);
		}
	};

	inline float sgn(float a)
	{
		if (a > 0.0f) return 1.0f;
		if (a < 0.0f) return -1.0f;
		return 0.0f;
	}

	inline Vector reflectPointAcrossPlane(Vector const & p, Plane const & plane)
	{
		float const dist = plane.normal.dot(p) + plane.d;
		return p - plane.normal * (2.0f * dist);
	}

	inline Vector reflectDirectionAcrossPlane(Vector const & dir, Plane const & plane)
	{
		return dir - plane.normal * (2.0f * plane.normal.dot(dir));
	}

	// Build mirrored camera-to-world transform across a horizontal or tilted water plane.
	// Preserves handedness by negating the reflected up/right handedness carefully.
	inline Transform buildMirroredCameraTransform(Transform const & cameraToWorld, Plane const & waterPlane)
	{
		Vector const camPos = cameraToWorld.getPosition_p();
		Vector const camI = cameraToWorld.getLocalFrameI_p();
		Vector const camJ = cameraToWorld.getLocalFrameJ_p();
		Vector const camK = cameraToWorld.getLocalFrameK_p();

		Vector const mirPos = reflectPointAcrossPlane(camPos, waterPlane);
		Vector mirK = reflectDirectionAcrossPlane(camK, waterPlane);
		Vector mirJ = reflectDirectionAcrossPlane(camJ, waterPlane);
		Vector mirI = mirJ.cross(mirK);

		if (mirK.magnitudeSquared() > 1.0e-8f) mirK.normalize();
		if (mirI.magnitudeSquared() > 1.0e-8f) mirI.normalize();
		mirJ = mirK.cross(mirI);
		if (mirJ.magnitudeSquared() > 1.0e-8f) mirJ.normalize();

		// Keep camera-space right vector coherent with mirrored screen image
		Transform mirrored;
		mirrored.setLocalFrameIJK_p(mirI, mirJ, mirK);
		mirrored.setPosition_p(mirPos);
		(void)camI;
		return mirrored;
	}

	// Transform a world-space clip plane into camera space using the orthonormal worldToCamera transform.
	// Assumes plane normal points toward the KEPT half-space (above water for reflection pass).
	inline void transformPlaneToCameraSpace(
		Plane const & worldPlane,
		Transform const & worldToCamera,
		float outClipPlaneCamera[4])
	{
		Vector const pointOnPlane = worldPlane.normal * (-worldPlane.d);
		Vector const camPoint = worldToCamera.rotateTranslate_l2p(pointOnPlane);
		Vector camNormal = worldToCamera.rotate_l2p(worldPlane.normal);
		if (camNormal.magnitudeSquared() > 1.0e-8f)
			camNormal.normalize();

		outClipPlaneCamera[0] = camNormal.x;
		outClipPlaneCamera[1] = camNormal.y;
		outClipPlaneCamera[2] = camNormal.z;
		outClipPlaneCamera[3] = -camNormal.dot(camPoint);
	}

	// Lengyel's oblique near-plane clipping matrix adapted for D3D9 row-major / row-vector [0, 1] Z range.
	// Replaces column 2 (depth output) so z = 0 aligns precisely with the water plane, clipping all
	// submerged geometry without needing a separate fixed-function user clip plane.
	inline void applyObliqueNearClipD3D9(
		GlMatrix4x4 const & baseProjection,
		float const clipPlaneCamera[4],
		float clipBias,
		GlMatrix4x4 & outObliqueProjection)
	{
		outObliqueProjection = baseProjection;

		float const px = clipPlaneCamera[0];
		float const py = clipPlaneCamera[1];
		float const pz = clipPlaneCamera[2];
		float const pw = clipPlaneCamera[3] - clipBias;

		// Corner of the clip volume opposite the clip plane (row-major D3D9 projection)
		float const m00 = baseProjection.matrix[0][0];
		float const m11 = baseProjection.matrix[1][1];
		float const m22 = baseProjection.matrix[2][2];
		float const m23 = baseProjection.matrix[2][3];
		float const m32 = baseProjection.matrix[3][2];
		float const m33 = baseProjection.matrix[3][3];

		float const inv00 = (std::fabs(m00) > 1.0e-6f) ? (1.0f / m00) : 1.0f;
		float const inv11 = (std::fabs(m11) > 1.0e-6f) ? (1.0f / m11) : 1.0f;

		// Transform opposite corner from clip space to camera space
		float const qx = sgn(px) * inv00;
		float const qy = sgn(py) * inv11;
		float const qz = 1.0f;
		float const qw = (1.0f - m22) / ((std::fabs(m32) > 1.0e-6f) ? m32 : 1.0f);
		(void)m23;
		(void)m33;

		float const dotCQ = px * qx + py * qy + pz * qz + pw * qw;
		if (std::fabs(dotCQ) < 1.0e-5f)
			return;

		// Scale clip plane so that depth stays tightly within [0, 1] for D3D9
		float const scale = 1.0f / dotCQ;
		float const cx = px * scale;
		float const cy = py * scale;
		float const cz = pz * scale;
		float const cw = pw * scale;

		// Replace third column (row-vector * mat -> clip.z)
		outObliqueProjection.matrix[0][2] = cx;
		outObliqueProjection.matrix[1][2] = cy;
		outObliqueProjection.matrix[2][2] = cz;
		outObliqueProjection.matrix[3][2] = cw;
	}

	// Build planar reflection UV projection matrix mapping world pos -> [0, 1] screen UV
	// of the mirrored camera.
	inline void buildReflectionUvMatrix(
		float const reflectedViewProjRowMajor[16],
		float outMatrix[16])
	{
		// Scale/bias [-1, 1] -> [0, 1] with flipped Y for D3D9 top-left texture origin
		for (int r = 0; r < 4; ++r)
		{
			float const x = reflectedViewProjRowMajor[r * 4 + 0];
			float const y = reflectedViewProjRowMajor[r * 4 + 1];
			float const z = reflectedViewProjRowMajor[r * 4 + 2];
			float const w = reflectedViewProjRowMajor[r * 4 + 3];

			outMatrix[r * 4 + 0] = x * 0.5f + w * 0.5f;
			outMatrix[r * 4 + 1] = -y * 0.5f + w * 0.5f;
			outMatrix[r * 4 + 2] = z;
			outMatrix[r * 4 + 3] = w;
		}
	}
}

// ======================================================================

#endif
