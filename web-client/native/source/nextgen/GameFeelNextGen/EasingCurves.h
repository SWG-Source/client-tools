// ======================================================================
//
// EasingCurves.h
//
// Self-contained easing curves, smoothstep helpers, framerate-independent
// exponential damping, and critically-damped springs for SWG Next-Gen
// Game Feel & Camera Modernization.
//
// Coordinate convention matches SWG (left-handed, Y-up, +Z forward).
// Strict VS2013 (v120) / C++11 compatible. Zero external dependencies.
//
// ======================================================================

#ifndef INCLUDED_GameFeel_EasingCurves_H
#define INCLUDED_GameFeel_EasingCurves_H

#include <cmath>
#include <stdint.h>
#if defined(_MSC_VER) && (_MSC_VER < 1900)
#  include <float.h>
#endif

#ifdef SWG_NEXTGEN_WITH_SHARED_MATH
#  include "sharedMath/Vector.h"
#endif

namespace swg
{
namespace nextgen
{
namespace gamefeel
{

// ----------------------------------------------------------------------
// Scalar constants (explicit float literals; avoids MSVC M_PI quirks)
// ----------------------------------------------------------------------

inline float pi()       { return 3.14159265358979323846f; }
inline float twoPi()    { return 6.28318530717958647692f; }
inline float halfPi()   { return 1.57079632679489661923f; }
inline float degToRad() { return 0.01745329251994329577f; }
inline float radToDeg() { return 57.2957795130823208768f; }

inline bool isFiniteF(float x)
{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
	return _finite(static_cast<double>(x)) != 0;
#else
	return std::isfinite(x) != 0;
#endif
}

// ----------------------------------------------------------------------
// Minimal self-contained Vec3 (matches SWG LH Y-up, +Z forward)
// ----------------------------------------------------------------------

struct Vec3
{
	float x;
	float y;
	float z;

	Vec3() : x(0.0f), y(0.0f), z(0.0f) {}
	Vec3(float ix, float iy, float iz) : x(ix), y(iy), z(iz) {}

	Vec3 operator+(const Vec3 & rhs) const { return Vec3(x + rhs.x, y + rhs.y, z + rhs.z); }
	Vec3 operator-(const Vec3 & rhs) const { return Vec3(x - rhs.x, y - rhs.y, z - rhs.z); }
	Vec3 operator-() const { return Vec3(-x, -y, -z); }
	Vec3 operator*(float s) const { return Vec3(x * s, y * s, z * s); }
	Vec3 operator/(float s) const { const float inv = 1.0f / s; return Vec3(x * inv, y * inv, z * inv); }

	Vec3 & operator+=(const Vec3 & rhs) { x += rhs.x; y += rhs.y; z += rhs.z; return *this; }
	Vec3 & operator-=(const Vec3 & rhs) { x -= rhs.x; y -= rhs.y; z -= rhs.z; return *this; }
	Vec3 & operator*=(float s) { x *= s; y *= s; z *= s; return *this; }
};

inline Vec3 operator*(float s, const Vec3 & v) { return Vec3(v.x * s, v.y * s, v.z * s); }

inline float dot(const Vec3 & a, const Vec3 & b)
{
	return a.x * b.x + a.y * b.y + a.z * b.z;
}

inline Vec3 cross(const Vec3 & a, const Vec3 & b)
{
	return Vec3(
		a.y * b.z - a.z * b.y,
		a.z * b.x - a.x * b.z,
		a.x * b.y - a.y * b.x);
}

inline float lengthSq(const Vec3 & v)
{
	return dot(v, v);
}

inline float length(const Vec3 & v)
{
	return std::sqrt(lengthSq(v));
}

inline Vec3 normalizeSafe(const Vec3 & v, const Vec3 & fallback)
{
	if (!isFiniteF(v.x) || !isFiniteF(v.y) || !isFiniteF(v.z))
		return fallback;

	float lenSq = lengthSq(v);
	if (!isFiniteF(lenSq))
	{
		const float ax = std::fabs(v.x);
		const float ay = std::fabs(v.y);
		const float az = std::fabs(v.z);
		const float maxComp = (ax > ay) ? ((ax > az) ? ax : az) : ((ay > az) ? ay : az);
		if (!isFiniteF(maxComp) || maxComp <= 0.0f)
			return fallback;
		const Vec3 scaled(v.x / maxComp, v.y / maxComp, v.z / maxComp);
		lenSq = lengthSq(scaled);
		if (!isFiniteF(lenSq) || lenSq <= 1.0e-12f)
			return fallback;
		const float invLen = 1.0f / std::sqrt(lenSq);
		if (!isFiniteF(invLen))
			return fallback;
		const Vec3 out(scaled.x * invLen, scaled.y * invLen, scaled.z * invLen);
		return (isFiniteF(out.x) && isFiniteF(out.y) && isFiniteF(out.z)) ? out : fallback;
	}

	if (lenSq <= 1.0e-12f)
		return fallback;
	const float invLen = 1.0f / std::sqrt(lenSq);
	if (!isFiniteF(invLen))
		return fallback;
	const Vec3 out(v.x * invLen, v.y * invLen, v.z * invLen);
	return (isFiniteF(out.x) && isFiniteF(out.y) && isFiniteF(out.z)) ? out : fallback;
}

#ifdef SWG_NEXTGEN_WITH_SHARED_MATH
inline Vec3 toGameFeelVec(const ::Vector & v)
{
	return Vec3(v.x, v.y, v.z);
}

inline ::Vector toSwgVec(const Vec3 & v)
{
	return ::Vector(v.x, v.y, v.z);
}
#endif

// ----------------------------------------------------------------------
// Scalar utilities (macro-safe; no Windows min/max collisions)
// ----------------------------------------------------------------------

inline float minf(float a, float b) { return (a < b) ? a : b; }
inline float maxf(float a, float b) { return (a > b) ? a : b; }

inline float clampf(float x, float lo, float hi)
{
	if (!isFiniteF(x)) return lo;
	if (x < lo) return lo;
	if (x > hi) return hi;
	return x;
}

inline float clamp01(float x)
{
	return clampf(x, 0.0f, 1.0f);
}

inline float lerpf(float a, float b, float t)
{
	return a + (b - a) * t;
}

inline Vec3 lerpVec3(const Vec3 & a, const Vec3 & b, float t)
{
	return Vec3(
		lerpf(a.x, b.x, t),
		lerpf(a.y, b.y, t),
		lerpf(a.z, b.z, t));
}

inline float invLerpf(float a, float b, float value)
{
	const float denom = b - a;
	if (std::fabs(denom) <= 1.0e-8f)
		return 0.0f;
	return clamp01((value - a) / denom);
}

inline float remapf(float inMin, float inMax, float outMin, float outMax, float value)
{
	return lerpf(outMin, outMax, invLerpf(inMin, inMax, value));
}

inline float wrapAnglePi(float angleRad)
{
	const float tp = twoPi();
	float a = std::fmod(angleRad + pi(), tp);
	if (a < 0.0f)
		a += tp;
	return a - pi();
}

inline float shortestAngleDelta(float fromRad, float toRad)
{
	return wrapAnglePi(toRad - fromRad);
}

inline float sanitizeDt(float dt, float maxDt)
{
	if (!(dt > 0.0f)) // also rejects NaN
		return 0.0f;
	return (dt > maxDt) ? maxDt : dt;
}

// ----------------------------------------------------------------------
// Smoothstep / Smootherstep
// ----------------------------------------------------------------------

inline float smoothstep(float t)
{
	const float x = clamp01(t);
	return x * x * (3.0f - 2.0f * x);
}

inline float smoothstepRange(float edge0, float edge1, float value)
{
	return smoothstep(invLerpf(edge0, edge1, value));
}

inline float smootherstep(float t)
{
	const float x = clamp01(t);
	return x * x * x * (x * (x * 6.0f - 15.0f) + 10.0f);
}

inline float smootherstepRange(float edge0, float edge1, float value)
{
	return smootherstep(invLerpf(edge0, edge1, value));
}

// ----------------------------------------------------------------------
// Quadratic easing
// ----------------------------------------------------------------------

inline float easeInQuad(float t)
{
	const float x = clamp01(t);
	return x * x;
}

inline float easeOutQuad(float t)
{
	const float x = clamp01(t);
	const float inv = 1.0f - x;
	return 1.0f - inv * inv;
}

inline float easeInOutQuad(float t)
{
	const float x = clamp01(t);
	if (x < 0.5f)
		return 2.0f * x * x;
	const float u = -2.0f * x + 2.0f;
	return 1.0f - (u * u) * 0.5f;
}

// ----------------------------------------------------------------------
// Cubic easing
// ----------------------------------------------------------------------

inline float easeInCubic(float t)
{
	const float x = clamp01(t);
	return x * x * x;
}

inline float easeOutCubic(float t)
{
	const float x = clamp01(t);
	const float inv = 1.0f - x;
	return 1.0f - inv * inv * inv;
}

inline float easeInOutCubic(float t)
{
	const float x = clamp01(t);
	if (x < 0.5f)
		return 4.0f * x * x * x;
	const float u = -2.0f * x + 2.0f;
	return 1.0f - (u * u * u) * 0.5f;
}

// ----------------------------------------------------------------------
// Exponential easing
// ----------------------------------------------------------------------

inline float easeInExpo(float t)
{
	const float x = clamp01(t);
	if (x <= 0.0f)
		return 0.0f;
	return std::pow(2.0f, 10.0f * x - 10.0f);
}

inline float easeOutExpo(float t)
{
	const float x = clamp01(t);
	if (x >= 1.0f)
		return 1.0f;
	return 1.0f - std::pow(2.0f, -10.0f * x);
}

inline float easeInOutExpo(float t)
{
	const float x = clamp01(t);
	if (x <= 0.0f)
		return 0.0f;
	if (x >= 1.0f)
		return 1.0f;
	if (x < 0.5f)
		return std::pow(2.0f, 20.0f * x - 10.0f) * 0.5f;
	return (2.0f - std::pow(2.0f, -20.0f * x + 10.0f)) * 0.5f;
}

// ----------------------------------------------------------------------
// Back easing (overshoot)
// ----------------------------------------------------------------------

inline float easeInBack(float t, float overshoot = 1.70158f)
{
	const float x = clamp01(t);
	const float c3 = overshoot + 1.0f;
	return c3 * x * x * x - overshoot * x * x;
}

inline float easeOutBack(float t, float overshoot = 1.70158f)
{
	const float x = clamp01(t);
	const float c3 = overshoot + 1.0f;
	const float u = x - 1.0f;
	return 1.0f + c3 * u * u * u + overshoot * u * u;
}

inline float easeInOutBack(float t, float overshoot = 1.70158f)
{
	const float x = clamp01(t);
	const float c2 = overshoot * 1.525f;
	if (x < 0.5f)
	{
		const float u = 2.0f * x;
		return (u * u * ((c2 + 1.0f) * u - c2)) * 0.5f;
	}
	const float u = 2.0f * x - 2.0f;
	return (u * u * ((c2 + 1.0f) * u + c2) + 2.0f) * 0.5f;
}

// ----------------------------------------------------------------------
// Elastic easing
// ----------------------------------------------------------------------

inline float easeInElastic(float t)
{
	const float x = clamp01(t);
	if (x <= 0.0f)
		return 0.0f;
	if (x >= 1.0f)
		return 1.0f;
	const float c4 = twoPi() / 3.0f;
	return -std::pow(2.0f, 10.0f * x - 10.0f) * std::sin((x * 10.0f - 10.75f) * c4);
}

inline float easeOutElastic(float t)
{
	const float x = clamp01(t);
	if (x <= 0.0f)
		return 0.0f;
	if (x >= 1.0f)
		return 1.0f;
	const float c4 = twoPi() / 3.0f;
	return std::pow(2.0f, -10.0f * x) * std::sin((x * 10.0f - 0.75f) * c4) + 1.0f;
}

inline float easeInOutElastic(float t)
{
	const float x = clamp01(t);
	if (x <= 0.0f)
		return 0.0f;
	if (x >= 1.0f)
		return 1.0f;
	const float c5 = twoPi() / 4.5f;
	if (x < 0.5f)
		return -(std::pow(2.0f, 20.0f * x - 10.0f) * std::sin((20.0f * x - 11.125f) * c5)) * 0.5f;
	return (std::pow(2.0f, -20.0f * x + 10.0f) * std::sin((20.0f * x - 11.125f) * c5)) * 0.5f + 1.0f;
}

// ----------------------------------------------------------------------
// Framerate-independent exponential damping
//
// Higher lambda = snappier response (lambda ~ 5-20 for camera follow,
// lambda ~ 12-30 for FOV/recoil transitions).
// ----------------------------------------------------------------------

inline float expDamp(float a, float b, float lambda, float dt)
{
	if (!(dt > 0.0f))
		return a;
	if (!(lambda > 0.0f))
		return a;
	const float factor = 1.0f - std::exp(-lambda * dt);
	return lerpf(a, b, clamp01(factor));
}

inline float expDampAngle(float aRad, float bRad, float lambda, float dt)
{
	const float delta = shortestAngleDelta(aRad, bRad);
	return wrapAnglePi(expDamp(aRad, aRad + delta, lambda, dt));
}

inline Vec3 expDampVec3(const Vec3 & a, const Vec3 & b, float lambda, float dt)
{
	if (!(dt > 0.0f) || !(lambda > 0.0f))
		return a;
	const float factor = clamp01(1.0f - std::exp(-lambda * dt));
	return lerpVec3(a, b, factor);
}

// ----------------------------------------------------------------------
// Critically-damped springs (unconditionally stable analytic solution)
// ----------------------------------------------------------------------

struct SpringState1D
{
	float value;
	float velocity;

	SpringState1D() : value(0.0f), velocity(0.0f) {}
	SpringState1D(float initialValue, float initialVelocity = 0.0f)
		: value(initialValue), velocity(initialVelocity) {}

	void snap(float target)
	{
		value = target;
		velocity = 0.0f;
	}
};

struct SpringState3D
{
	Vec3 value;
	Vec3 velocity;

	SpringState3D() : value(), velocity() {}
	SpringState3D(const Vec3 & initialValue, const Vec3 & initialVelocity = Vec3())
		: value(initialValue), velocity(initialVelocity) {}

	void snap(const Vec3 & target)
	{
		value = target;
		velocity = Vec3();
	}
};

// Exact analytical critically-damped spring driven by angular frequency omega (rad/s).
// Typical values: camera follow omega = 8..18, zoom omega = 10..20, stiff UI omega = 25..40.
inline float criticallyDampedSpringOmega(SpringState1D & state, float target, float omega, float dt)
{
	if (!(dt > 0.0f))
		return state.value;
	if (omega <= 0.0f)
	{
		state.value += state.velocity * dt;
		return state.value;
	}

	const float x = state.value - target;
	const float temp = state.velocity + omega * x;
	const float decay = std::exp(-omega * dt);

	state.value = target + (x + temp * dt) * decay;
	state.velocity = (state.velocity - omega * temp * dt) * decay;
	return state.value;
}

// SmoothDamp-style critically-damped spring parameterized by approximate settle time (seconds)
// and optional maximum speed cap (<= 0 disables speed cap).
inline float criticallyDampedSpring(
	SpringState1D & state,
	float target,
	float smoothTime,
	float dt,
	float maxSpeed = -1.0f)
{
	if (!(dt > 0.0f))
		return state.value;

	const float safeSmoothTime = maxf(smoothTime, 1.0e-4f);
	const float omega = 2.0f / safeSmoothTime;
	const float x = omega * dt;
	const float decay = 1.0f / (1.0f + x + 0.48f * x * x + 0.235f * x * x * x);

	float change = state.value - target;
	if (maxSpeed > 0.0f)
	{
		const float maxChange = maxSpeed * safeSmoothTime;
		change = clampf(change, -maxChange, maxChange);
	}
	const float clampedTarget = state.value - change;

	const float temp = (state.velocity + omega * change) * dt;
	state.velocity = (state.velocity - omega * temp) * decay;
	float output = clampedTarget + (change + temp) * decay;

	// Prevent overshoot when clamping drove the target past the original target.
	const float origToTarget = target - state.value;
	const float outToTarget = output - target;
	if ((origToTarget > 0.0f && outToTarget > 0.0f) || (origToTarget < 0.0f && outToTarget < 0.0f))
	{
		output = target;
		state.velocity = (output - target) / dt;
	}

	state.value = output;
	return state.value;
}

// Angle-aware critically-damped spring wrapping cleanly across [-pi, +pi].
inline float criticallyDampedSpringAngle(
	SpringState1D & state,
	float targetRad,
	float smoothTime,
	float dt,
	float maxSpeedRadPerSec = -1.0f)
{
	const float delta = shortestAngleDelta(state.value, targetRad);
	const float unwrappedTarget = state.value + delta;
	const float result = criticallyDampedSpring(state, unwrappedTarget, smoothTime, dt, maxSpeedRadPerSec);
	state.value = wrapAnglePi(result);
	return state.value;
}

// 3D critically-damped spring parameterized by smoothTime and optional max speed cap.
inline Vec3 criticallyDampedSpringVec3(
	SpringState3D & state,
	const Vec3 & target,
	float smoothTime,
	float dt,
	float maxSpeed = -1.0f)
{
	if (!(dt > 0.0f))
		return state.value;

	const float safeSmoothTime = maxf(smoothTime, 1.0e-4f);
	const float omega = 2.0f / safeSmoothTime;
	const float x = omega * dt;
	const float decay = 1.0f / (1.0f + x + 0.48f * x * x + 0.235f * x * x * x);

	Vec3 change = state.value - target;
	if (maxSpeed > 0.0f)
	{
		const float maxChange = maxSpeed * safeSmoothTime;
		const float changeLenSq = lengthSq(change);
		if (changeLenSq > maxChange * maxChange)
		{
			const float invLen = maxChange / std::sqrt(changeLenSq);
			change *= invLen;
		}
	}
	const Vec3 clampedTarget = state.value - change;

	const Vec3 temp = (state.velocity + change * omega) * dt;
	state.velocity = (state.velocity - temp * omega) * decay;
	Vec3 output = clampedTarget + (change + temp) * decay;

	// Overshoot guard along original direction.
	const Vec3 origMinusCurrent = target - state.value;
	const Vec3 outMinusOrig = output - target;
	if (dot(origMinusCurrent, outMinusOrig) > 0.0f)
	{
		output = target;
		state.velocity = Vec3();
	}

	state.value = output;
	return state.value;
}

// 3D exact analytical critically-damped spring driven by angular frequency omega (rad/s).
inline Vec3 criticallyDampedSpringVec3Omega(
	SpringState3D & state,
	const Vec3 & target,
	float omega,
	float dt)
{
	if (!(dt > 0.0f))
		return state.value;
	if (omega <= 0.0f)
	{
		state.value += state.velocity * dt;
		return state.value;
	}

	const Vec3 x = state.value - target;
	const Vec3 temp = state.velocity + x * omega;
	const float decay = std::exp(-omega * dt);

	state.value = target + (x + temp * dt) * decay;
	state.velocity = (state.velocity - temp * (omega * dt)) * decay;
	return state.value;
}

} // namespace gamefeel
} // namespace nextgen
} // namespace swg

#endif
