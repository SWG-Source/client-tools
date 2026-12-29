// ======================================================================
//
// SegmentReject.h
//
// Says "this line cannot touch that group of triangles" early, and only when that is certain.
// The exact triangle test then runs on fewer triangles, in the same order, with the same answer.
//
// The exact test accepts a point that lies on the line and, within rounding, inside a triangle. Rounding is a few
// float steps of the largest coordinate, and a pointed corner stretches it by about 1 / sin(corner). The margin below
// is far above both. A triangle too thin for that reasoning gets no limit, so its group is always tested.
//
// ======================================================================

#ifndef INCLUDED_SegmentReject_H
#define INCLUDED_SegmentReject_H

#include "sharedMath/Vector.h"

#include <algorithm>
#include <cmath>
#include <limits>

// ======================================================================

class SegmentReject
{
public:

	SegmentReject(Vector const & start, Vector const & end);

	// 1 / sine of the sharpest corner; infinite for a triangle too thin to be judged
	static float getThinness(Vector const & v0, Vector const & v1, Vector const & v2);

	bool missesBox(Vector const & minimum, Vector const & maximum, float thinness) const;
	bool missesSphere(Vector const & center, float radius, float thinness) const;

private:

	static float largest(Vector const & v);
	static float margin(float coordinate, float thinness);

private:

	Vector m_middle;
	Vector m_half;
	Vector m_absHalf;
	float  m_largest;
};

// ======================================================================

inline float SegmentReject::largest(Vector const & v)
{
	return std::max(std::fabs(v.x), std::max(std::fabs(v.y), std::fabs(v.z)));
}

// ----------------------------------------------------------------------

inline float SegmentReject::margin(float const coordinate, float const thinness)
{
	return 0.0001f + 64.f * std::numeric_limits<float>::epsilon() * coordinate * (1.f + thinness);
}

// ----------------------------------------------------------------------

inline SegmentReject::SegmentReject(Vector const & start, Vector const & end) :
	m_middle((start + end) * 0.5f),
	m_half((end - start) * 0.5f),
	m_absHalf(std::fabs(m_half.x), std::fabs(m_half.y), std::fabs(m_half.z)),
	m_largest(std::max(largest(start), largest(end)))
{
}

// ----------------------------------------------------------------------

inline float SegmentReject::getThinness(Vector const & v0, Vector const & v1, Vector const & v2)
{
	Vector const a(v1 - v0);
	Vector const b(v2 - v1);
	Vector const c(v0 - v2);
	float const area = a.cross(b).magnitude();
	float const aa = a.magnitude();
	float const bb = b.magnitude();
	float const cc = c.magnitude();
	float const sine = area / std::max(aa * bb, std::max(bb * cc, cc * aa));

	return sine > 0.0001f ? 1.f / sine : std::numeric_limits<float>::infinity();
}

// ----------------------------------------------------------------------
// Separating axes of a line and a box. A comparison with "not a number" is false, so bad input is never rejected.

inline bool SegmentReject::missesBox(Vector const & minimum, Vector const & maximum, float const thinness) const
{
	float const pad = margin(std::max(m_largest, std::max(largest(minimum), largest(maximum))), thinness);
	Vector const d(m_middle - (minimum + maximum) * 0.5f);
	float const ex = (maximum.x - minimum.x) * 0.5f + pad;
	float const ey = (maximum.y - minimum.y) * 0.5f + pad;
	float const ez = (maximum.z - minimum.z) * 0.5f + pad;

	return std::fabs(d.x) > ex + m_absHalf.x
		|| std::fabs(d.y) > ey + m_absHalf.y
		|| std::fabs(d.z) > ez + m_absHalf.z
		|| std::fabs(m_half.y * d.z - m_half.z * d.y) > ey * m_absHalf.z + ez * m_absHalf.y
		|| std::fabs(m_half.z * d.x - m_half.x * d.z) > ex * m_absHalf.z + ez * m_absHalf.x
		|| std::fabs(m_half.x * d.y - m_half.y * d.x) > ex * m_absHalf.y + ey * m_absHalf.x;
}

// ----------------------------------------------------------------------

inline bool SegmentReject::missesSphere(Vector const & center, float const radius, float const thinness) const
{
	Vector const d(center - m_middle);
	float const lengthSquared = m_half.magnitudeSquared();
	float const t = lengthSquared > 0.f ? std::min(1.f, std::max(-1.f, d.dot(m_half) / lengthSquared)) : 0.f;
	float const reach = radius + margin(std::max(m_largest, largest(center) + radius), thinness);

	return (d - m_half * t).magnitudeSquared() > reach * reach;
}

// ======================================================================

#endif
