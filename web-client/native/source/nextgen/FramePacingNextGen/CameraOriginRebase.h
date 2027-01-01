// ======================================================================
//
// CameraOriginRebase.h
//
// Zero-allocation camera-relative origin rebasing (double -> float32)
// and quantized Cascaded Shadow Map (CSM) texel-grid snapping helpers
// for SWG Next-Gen.
//
// ARCHITECTURAL GUARANTEES:
//   - Zero heap allocations across all operations.
//   - Strictly VS2013 Update 5 (v120), C++98, and C++11 compatible.
//   - Zero external SDK, GPU, or platform dependencies.
//   - Disabled-by-default kill switch (`enabled = false`): exact identity
//     pass-through for all finite inputs.
//   - Full sanitization of NaN, Inf, overflow, and non-positive texel sizes.
//
// ======================================================================

#ifndef INCLUDED_FramePacingNextGen_CameraOriginRebase_H
#define INCLUDED_FramePacingNextGen_CameraOriginRebase_H

namespace swg
{
namespace nextgen
{
namespace pacing
{

// ----------------------------------------------------------------------
// Minimal self-contained vector structs (zero external math SDK deps).
// ----------------------------------------------------------------------

struct Vec2d
{
	double x;
	double y;

	Vec2d() : x(0.0), y(0.0) {}
	Vec2d(double x_, double y_) : x(x_), y(y_) {}
};

struct Vec3d
{
	double x;
	double y;
	double z;

	Vec3d() : x(0.0), y(0.0), z(0.0) {}
	Vec3d(double x_, double y_, double z_) : x(x_), y(y_), z(z_) {}
};

struct Vec3f
{
	float x;
	float y;
	float z;

	Vec3f() : x(0.0f), y(0.0f), z(0.0f) {}
	Vec3f(float x_, float y_, float z_) : x(x_), y(y_), z(z_) {}
};

// ----------------------------------------------------------------------
// Camera-relative origin rebasing & CSM shadow-map texel snapping.
//
// Eliminates two major large-world rendering artifacts on 16 km+ maps:
//   1. Vertex / transform jitter caused by casting large double-precision
//      world coordinates directly to float32 before camera subtraction.
//   2. Shadow-edge shimmering when the camera pans or orbits, caused by
//      unquantized sub-texel shifts in CSM orthographic light-space centers.
//
// Defaults to disabled (`m_enabled = false`) for safe opt-in rollout.
// When disabled, finite inputs pass through unchanged.
// ----------------------------------------------------------------------

class CameraOriginRebase
{
public:

	CameraOriginRebase();
	explicit CameraOriginRebase(bool enabled);

	void setEnabled(bool enabled);
	bool isEnabled() const { return m_enabled; }

	// Resets the stored world origin to (0, 0, 0) while preserving `enabled`.
	void reset();

	// Updates the double-precision rebase origin.
	// Returns false (leaving the previous origin unchanged) if any component
	// is NaN or Inf.
	bool setOrigin(const Vec3d & worldOrigin);
	const Vec3d & getOrigin() const { return m_origin; }

	// Converts double-precision world coordinates to float32 camera-relative
	// coordinates by subtracting the origin in double precision before the
	// narrowing cast to float32.
	// When disabled, returns exact float32 cast of `worldPos` (ignoring origin).
	// Non-finite inputs or origin components sanitize affected axes to 0.0f.
	// Finite values outside [-FLT_MAX, FLT_MAX] clamp safely to avoid Inf/UB.
	Vec3f worldToCameraRelative(const Vec3d & worldPos) const;
	Vec3f worldToCameraRelative(const Vec3d & worldPos, const Vec3d & cameraOrigin) const;

	// Inverse helper: converts float32 camera-relative position back into
	// double-precision world coordinates relative to the stored origin
	// (or directly widens when disabled).
	Vec3d cameraRelativeToWorld(const Vec3f & cameraRelativePos) const;
	Vec3d cameraRelativeToWorld(const Vec3f & cameraRelativePos, const Vec3d & cameraOrigin) const;

	// Computes world-space units per shadow-map texel for a square orthographic
	// cascade (`cascadeWorldWidth / shadowMapResolution`).
	// Returns 0.0 if either input is NaN, Inf, or <= 0.0.
	static double computeTexelSize(double cascadeWorldWidth, double shadowMapResolution);

	// Snaps a light-space CSM cascade center onto the quantized texel grid so
	// sub-texel camera/light movement cannot shimmer shadow edges.
	//   - Vec3d overload snaps X and Y to the texel grid and preserves Z
	//     (light-space depth axis).
	//   - When disabled, finite centers pass through unmodified.
	//   - Non-positive or non-finite `texelSize` leaves finite centers unmodified.
	//   - Non-finite center components are sanitized to 0.0.
	Vec2d snapCascadeCenterToTexelGrid(const Vec2d & lightSpaceCenter, double texelSize) const;
	Vec3d snapCascadeCenterToTexelGrid(const Vec3d & lightSpaceCenter, double texelSize) const;

private:

	Vec3d m_origin;
	bool  m_enabled;
};

} // namespace pacing
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_FramePacingNextGen_CameraOriginRebase_H
