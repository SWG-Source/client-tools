// ======================================================================
//
// ProjectedDecalManager.cpp
//
// Strict VS2013 (v120) / C++11 compatible implementation.
//
// ======================================================================

#include "ProjectedDecalManager.h"

#include <cmath>
#include <cstring>
#if defined(_MSC_VER) && (_MSC_VER < 1900)
#  include <float.h>
#endif

namespace swg
{
namespace nextgen
{
namespace worldfx
{

namespace
{
	const float kMinLen   = 1.0e-5f;
	const int   kMaxPoly  = 16; // max vertices after clipping a triangle against 6 planes

	bool isFiniteF(float v)
	{
#if defined(_MSC_VER) && (_MSC_VER < 1900)
		return _finite(static_cast<double>(v)) != 0;
#else
		return std::isfinite(v) != 0;
#endif
	}

	float clampF(float v, float lo, float hi)
	{
		if (!isFiniteF(v)) return lo;
		if (v < lo) return lo;
		if (v > hi) return hi;
		return v;
	}

	float saturate(float v)
	{
		return clampF(v, 0.0f, 1.0f);
	}

	float smoothstep(float edge0, float edge1, float x)
	{
		const float denom = edge1 - edge0;
		if (denom <= kMinLen)
			return (x >= edge1) ? 1.0f : 0.0f;
		const float t = saturate((x - edge0) / denom);
		return t * t * (3.0f - 2.0f * t);
	}

	Vec3 vAdd(const Vec3 &a, const Vec3 &b) { return Vec3(a.x + b.x, a.y + b.y, a.z + b.z); }
	Vec3 vSub(const Vec3 &a, const Vec3 &b) { return Vec3(a.x - b.x, a.y - b.y, a.z - b.z); }
	Vec3 vScale(const Vec3 &a, float s)     { return Vec3(a.x * s, a.y * s, a.z * s); }

	float vDot(const Vec3 &a, const Vec3 &b)
	{
		return a.x * b.x + a.y * b.y + a.z * b.z;
	}

	Vec3 vCross(const Vec3 &a, const Vec3 &b)
	{
		return Vec3(
			a.y * b.z - a.z * b.y,
			a.z * b.x - a.x * b.z,
			a.x * b.y - a.y * b.x);
	}

	float vLenSq(const Vec3 &a)
	{
		return a.x * a.x + a.y * a.y + a.z * a.z;
	}

	Vec3 vNormalize(const Vec3 &a, const Vec3 &fallback)
	{
		const float lenSq = vLenSq(a);
		if (!isFiniteF(lenSq) || lenSq < kMinLen * kMinLen)
			return fallback;
		const float invLen = 1.0f / std::sqrt(lenSq);
		if (!isFiniteF(invLen))
			return fallback;
		return Vec3(a.x * invLen, a.y * invLen, a.z * invLen);
	}

	struct ClipPlane
	{
		Vec3  normal; // points INWARD toward kept half-space
		float d;      // keep points where dot(normal, p) + d >= 0
	};

	// Sutherland-Hodgman polygon clip against a single half-space plane.
	int clipPolygonAgainstPlane(
		const Vec3 *inVerts,
		int inCount,
		const ClipPlane &plane,
		Vec3 *outVerts,
		int maxOut)
	{
		if (inCount <= 0)
			return 0;

		int outCount = 0;
		Vec3 prev = inVerts[inCount - 1];
		float prevDist = vDot(plane.normal, prev) + plane.d;
		bool prevInside = (prevDist >= -1.0e-5f);

		for (int i = 0; i < inCount; ++i)
		{
			const Vec3 curr = inVerts[i];
			const float currDist = vDot(plane.normal, curr) + plane.d;
			const bool currInside = (currDist >= -1.0e-5f);

			if (currInside != prevInside)
			{
				const float denom = prevDist - currDist;
				if (std::fabs(denom) > 1.0e-6f && outCount < maxOut)
				{
					const float t = clampF(prevDist / denom, 0.0f, 1.0f);
					outVerts[outCount] = Vec3(
						prev.x + (curr.x - prev.x) * t,
						prev.y + (curr.y - prev.y) * t,
						prev.z + (curr.z - prev.z) * t);
					++outCount;
				}
			}

			if (currInside && outCount < maxOut)
			{
				outVerts[outCount] = curr;
				++outCount;
			}

			prev = curr;
			prevDist = currDist;
			prevInside = currInside;
		}

		return outCount;
	}

	void buildBoxPlanes(const DecalOBB &obb, ClipPlane planes[6])
	{
		// +X face (normal points -right)
		planes[0].normal = vScale(obb.right, -1.0f);
		planes[0].d = obb.halfWidth - vDot(planes[0].normal, obb.center);
		// -X face (normal points +right)
		planes[1].normal = obb.right;
		planes[1].d = obb.halfWidth - vDot(planes[1].normal, obb.center);
		// +Y face (normal points -up)
		planes[2].normal = vScale(obb.up, -1.0f);
		planes[2].d = obb.halfHeight - vDot(planes[2].normal, obb.center);
		// -Y face (normal points +up)
		planes[3].normal = obb.up;
		planes[3].d = obb.halfHeight - vDot(planes[3].normal, obb.center);
		// +Z face (normal points -forward)
		planes[4].normal = vScale(obb.forward, -1.0f);
		planes[4].d = obb.halfDepth - vDot(planes[4].normal, obb.center);
		// -Z face (normal points +forward)
		planes[5].normal = obb.forward;
		planes[5].d = obb.halfDepth - vDot(planes[5].normal, obb.center);
	}
} // anonymous namespace

// ======================================================================

ProjectedDecalManager::ProjectedDecalManager()
	: m_installed(false)
	, m_enabled(true)
	, m_config()
	, m_queryCallback(0)
	, m_queryUserData(0)
	, m_nextSpawnSeq(1u)
	, m_activeCount(0)
	, m_slots()
	, m_vertexPool()
	, m_queryScratch()
	, m_freeList()
{
}

ProjectedDecalManager::~ProjectedDecalManager()
{
	remove();
}

void ProjectedDecalManager::install(const DecalManagerConfig &config)
{
	remove();

	m_config = config;
	if (m_config.maxDecals < 1)
		m_config.maxDecals = 1;
	if (m_config.maxVerticesPerDecal < 3)
		m_config.maxVerticesPerDecal = 3;
	// Round vertices per decal down to a multiple of 3 for clean triangle lists.
	m_config.maxVerticesPerDecal = (m_config.maxVerticesPerDecal / 3) * 3;
	if (m_config.maxQueryTriangles < 1)
		m_config.maxQueryTriangles = 1;

	m_slots.resize(static_cast<size_t>(m_config.maxDecals));
	m_vertexPool.resize(static_cast<size_t>(m_config.maxDecals) * static_cast<size_t>(m_config.maxVerticesPerDecal));
	m_queryScratch.resize(static_cast<size_t>(m_config.maxQueryTriangles));
	m_freeList.reserve(static_cast<size_t>(m_config.maxDecals));

	for (int i = m_config.maxDecals - 1; i >= 0; --i)
	{
		DecalSlot &slot = m_slots[static_cast<size_t>(i)];
		slot = DecalSlot();
		slot.active = false;
		slot.generation = 1u;
		slot.type = DT_BlasterScorch;
		slot.blendMode = DBM_Alpha;
		slot.textureId = 0u;
		slot.cell = 0;
		slot.priority = 0;
		slot.boundingRadius = 0.0f;
		slot.age = 0.0f;
		slot.lifetime = 0.0f;
		slot.fadeInTime = 0.0f;
		slot.fadeOutTime = 0.0f;
		slot.lifeAlpha = 0.0f;
		slot.normalFadeStart = 0.0f;
		slot.normalFadeEnd = 0.0f;
		slot.depthBias = 0.0f;
		slot.slopeDepthBias = 0.0f;
		slot.spawnSeq = 0u;
		slot.vertexOffset = i * m_config.maxVerticesPerDecal;
		slot.vertexCount = 0;
		m_freeList.push_back(i);
	}

	m_activeCount = 0;
	m_nextSpawnSeq = 1u;
	m_installed = true;
}

void ProjectedDecalManager::remove()
{
	m_slots.clear();
	m_vertexPool.clear();
	m_queryScratch.clear();
	m_freeList.clear();
	m_activeCount = 0;
	m_installed = false;
}

void ProjectedDecalManager::clear()
{
	if (!m_installed)
		return;

	m_freeList.clear();
	for (int i = m_config.maxDecals - 1; i >= 0; --i)
	{
		DecalSlot &slot = m_slots[static_cast<size_t>(i)];
		slot.active = false;
		slot.generation += 1u;
		if (slot.generation == 0u)
			slot.generation = 1u;
		slot.vertexCount = 0;
		m_freeList.push_back(i);
	}
	m_activeCount = 0;
}

void ProjectedDecalManager::setQueryTrianglesCallback(DecalQueryTrianglesCallback callback, void *userData)
{
	m_queryCallback = callback;
	m_queryUserData = userData;
}

// ======================================================================
// Projection & Sutherland-Hodgman OBB clipping
// ======================================================================

void ProjectedDecalManager::buildProjectionOBB(const DecalDesc &desc, DecalOBB &outObb)
{
	outObb.center = desc.position;
	outObb.forward = vNormalize(desc.projDirection, Vec3(0.0f, -1.0f, 0.0f));

	Vec3 upHint = vNormalize(desc.upHint, Vec3(0.0f, 0.0f, 1.0f));
	if (std::fabs(vDot(outObb.forward, upHint)) > 0.99f)
	{
		upHint = (std::fabs(outObb.forward.x) < 0.9f)
			? Vec3(1.0f, 0.0f, 0.0f)
			: Vec3(0.0f, 1.0f, 0.0f);
	}

	Vec3 right = vNormalize(vCross(upHint, outObb.forward), Vec3(1.0f, 0.0f, 0.0f));
	Vec3 up = vNormalize(vCross(outObb.forward, right), Vec3(0.0f, 0.0f, 1.0f));

	// Apply optional in-plane roll around projection forward axis.
	if (std::fabs(desc.rotationRad) > 1.0e-5f)
	{
		const float c = std::cos(desc.rotationRad);
		const float s = std::sin(desc.rotationRad);
		const Vec3 rotRight = vAdd(vScale(right, c), vScale(up, s));
		const Vec3 rotUp    = vAdd(vScale(right, -s), vScale(up, c));
		right = rotRight;
		up = rotUp;
	}

	outObb.right = right;
	outObb.up = up;
	outObb.halfWidth  = (desc.width  > kMinLen) ? (desc.width  * 0.5f) : 0.005f;
	outObb.halfHeight = (desc.height > kMinLen) ? (desc.height * 0.5f) : 0.005f;
	outObb.halfDepth  = (desc.depth  > kMinLen) ? (desc.depth  * 0.5f) : 0.005f;
}

int ProjectedDecalManager::clipAndProjectTriangles(
	const DecalDesc &desc,
	const DecalOBB &obb,
	const DecalTriangle *tris,
	int triCount,
	DecalVertex *outVerts,
	int maxOutVerts)
{
	if (tris == 0 || triCount <= 0 || outVerts == 0 || maxOutVerts < 3)
		return 0;

	if (!isFiniteF(obb.halfWidth) || !isFiniteF(obb.halfHeight) || !isFiniteF(obb.halfDepth) ||
		!(obb.halfWidth > 0.0f) || !(obb.halfHeight > 0.0f) || !(obb.halfDepth > 0.0f))
		return 0;

	const int maxTrisOut = maxOutVerts / 3;
	const int maxVertsAligned = maxTrisOut * 3;

	ClipPlane planes[6];
	buildBoxPlanes(obb, planes);

	const Vec3 negForward = vScale(obb.forward, -1.0f);
	const float invWidth  = 1.0f / (2.0f * obb.halfWidth);
	const float invHeight = 1.0f / (2.0f * obb.halfHeight);
	const float invDepth  = 1.0f / obb.halfDepth;
	if (!isFiniteF(invWidth) || !isFiniteF(invHeight) || !isFiniteF(invDepth))
		return 0;
	const float uSpan = desc.uvRect.z - desc.uvRect.x;
	const float vSpan = desc.uvRect.w - desc.uvRect.y;

	Vec3 bufA[kMaxPoly];
	Vec3 bufB[kMaxPoly];

	int written = 0;

	for (int t = 0; t < triCount && written + 3 <= maxVertsAligned; ++t)
	{
		const DecalTriangle &tri = tris[t];

		// Determine unit receiver normal (compute if omitted).
		Vec3 triN = tri.normal;
		if (vLenSq(triN) < kMinLen * kMinLen)
		{
			const Vec3 e1 = vSub(tri.v1, tri.v0);
			const Vec3 e2 = vSub(tri.v2, tri.v0);
			triN = vNormalize(vCross(e1, e2), Vec3(0.0f, 0.0f, 0.0f));
		}
		else
		{
			triN = vNormalize(triN, Vec3(0.0f, 0.0f, 0.0f));
		}

		// Angle-based backface rejection & normal fade.
		const float facing = vDot(triN, negForward);
		if (facing <= 0.0f || facing <= desc.normalFadeStart)
			continue;

		const float normalFade = smoothstep(desc.normalFadeStart, desc.normalFadeEnd, facing);
		if (normalFade <= 0.001f)
			continue;

		// Seed polygon with triangle vertices and clip against all 6 OBB planes.
		bufA[0] = tri.v0;
		bufA[1] = tri.v1;
		bufA[2] = tri.v2;
		int polyCount = 3;

		const Vec3 *src = bufA;
		Vec3 *dst = bufB;

		for (int p = 0; p < 6; ++p)
		{
			polyCount = clipPolygonAgainstPlane(src, polyCount, planes[p], dst, kMaxPoly);
			if (polyCount < 3)
				break;
			const Vec3 *tmp = src;
			src = dst;
			dst = const_cast<Vec3 *>(tmp);
		}

		if (polyCount < 3)
			continue;

		// Fan-triangulate the convex clipped polygon.
		const Vec3 nOffset = vScale(triN, desc.normalOffset);
		for (int v = 1; v + 1 < polyCount && written + 3 <= maxVertsAligned; ++v)
		{
			const Vec3 corners[3] = { src[0], src[v], src[v + 1] };
			for (int c = 0; c < 3; ++c)
			{
				const Vec3 rel = vSub(corners[c], obb.center);
				const float localX = vDot(rel, obb.right);
				const float localY = vDot(rel, obb.up);
				const float localZ = vDot(rel, obb.forward);

				// Map box local XY [-half, +half] to UV rect.
				const float normU = saturate(localX * invWidth + 0.5f);
				const float normV = saturate(0.5f - localY * invHeight);
				const float depthFade = 1.0f - smoothstep(0.65f, 1.0f, std::fabs(localZ) * invDepth);

				const Vec3 posBiased = vAdd(corners[c], nOffset);

				DecalVertex &dv = outVerts[written++];
				dv.x  = posBiased.x;
				dv.y  = posBiased.y;
				dv.z  = posBiased.z;
				dv.nx = triN.x;
				dv.ny = triN.y;
				dv.nz = triN.z;
				dv.u  = desc.uvRect.x + normU * uSpan;
				dv.v  = desc.uvRect.y + normV * vSpan;
				dv.r  = desc.color.x;
				dv.g  = desc.color.y;
				dv.b  = desc.color.z;
				dv.a  = saturate(desc.color.w * normalFade * depthFade);
			}
		}
	}

	return written;
}

// ======================================================================
// Pool management
// ======================================================================

int ProjectedDecalManager::allocateSlot(int incomingPriority)
{
	if (!m_freeList.empty())
	{
		const int idx = m_freeList.back();
		m_freeList.pop_back();
		return idx;
	}

	// Pool full: evict lowest-priority, oldest decal (only if priority <= incoming).
	int bestIdx = -1;
	int lowestPrio = incomingPriority;
	uint64_t oldestSeq = 0xFFFFFFFFFFFFFFFFULL;

	for (int i = 0; i < m_config.maxDecals; ++i)
	{
		const DecalSlot &s = m_slots[static_cast<size_t>(i)];
		if (!s.active)
			continue;

		if (s.priority < lowestPrio || (s.priority == lowestPrio && s.spawnSeq < oldestSeq))
		{
			lowestPrio = s.priority;
			oldestSeq = s.spawnSeq;
			bestIdx = i;
		}
	}

	if (bestIdx >= 0)
	{
		releaseSlot(bestIdx);
		if (!m_freeList.empty())
		{
			const int idx = m_freeList.back();
			m_freeList.pop_back();
			return idx;
		}
	}

	return -1;
}

void ProjectedDecalManager::releaseSlot(int slotIndex)
{
	if (slotIndex < 0 || slotIndex >= m_config.maxDecals)
		return;

	DecalSlot &slot = m_slots[static_cast<size_t>(slotIndex)];
	if (!slot.active)
		return;

	slot.active = false;
	slot.vertexCount = 0;
	slot.generation += 1u;
	if (slot.generation == 0u)
		slot.generation = 1u;
	--m_activeCount;
	m_freeList.push_back(slotIndex);
}

float ProjectedDecalManager::computeLifeAlpha(const DecalSlot &slot) const
{
	float alpha = 1.0f;

	if (slot.fadeInTime > 0.0f && slot.age < slot.fadeInTime)
		alpha *= saturate(slot.age / slot.fadeInTime);

	if (slot.lifetime > 0.0f && slot.fadeOutTime > 0.0f)
	{
		const float remaining = slot.lifetime - slot.age;
		if (remaining < slot.fadeOutTime)
			alpha *= saturate(remaining / slot.fadeOutTime);
	}

	return saturate(alpha);
}

// ======================================================================
// Spawn API
// ======================================================================

DecalHandle ProjectedDecalManager::spawnDecal(const DecalDesc &desc)
{
	if (!m_installed || !m_enabled || m_queryCallback == 0)
		return DecalHandle();

	DecalOBB obb;
	buildProjectionOBB(desc, obb);

	int triCount = m_queryCallback(
		obb,
		desc.cell,
		&m_queryScratch[0],
		m_config.maxQueryTriangles,
		m_queryUserData);

	if (triCount <= 0)
		return DecalHandle();
	if (triCount > m_config.maxQueryTriangles)
		triCount = m_config.maxQueryTriangles;

	return spawnDecalOnTriangles(desc, &m_queryScratch[0], triCount);
}

DecalHandle ProjectedDecalManager::spawnDecalOnTriangles(
	const DecalDesc &desc,
	const DecalTriangle *tris,
	int triCount)
{
	if (!m_installed || !m_enabled || tris == 0 || triCount <= 0)
		return DecalHandle();

	DecalOBB obb;
	buildProjectionOBB(desc, obb);

	int slotIdx = -1;
	int vertCount = 0;

	if (!m_freeList.empty())
	{
		// Peek the free slot so a zero-hit projection neither pops it nor bumps its generation.
		const int candidateIdx = m_freeList.back();
		DecalSlot &candidateSlot = m_slots[static_cast<size_t>(candidateIdx)];
		DecalVertex *dstVerts = &m_vertexPool[static_cast<size_t>(candidateSlot.vertexOffset)];

		vertCount = clipAndProjectTriangles(
			desc,
			obb,
			tris,
			triCount,
			dstVerts,
			m_config.maxVerticesPerDecal);

		if (vertCount < 3)
		{
			candidateSlot.vertexCount = 0;
			return DecalHandle();
		}

		m_freeList.pop_back();
		slotIdx = candidateIdx;
	}
	else
	{
		// Pool is full: confirm the projection actually hits geometry before evicting a live decal.
		bool canEvict = false;
		for (int i = 0; i < m_config.maxDecals; ++i)
		{
			const DecalSlot &s = m_slots[static_cast<size_t>(i)];
			if (s.active && s.priority <= desc.priority)
			{
				canEvict = true;
				break;
			}
		}
		if (!canEvict)
			return DecalHandle();

		DecalVertex probeVerts[3];
		if (clipAndProjectTriangles(desc, obb, tris, triCount, probeVerts, 3) < 3)
			return DecalHandle();

		slotIdx = allocateSlot(desc.priority);
		if (slotIdx < 0)
			return DecalHandle();

		DecalSlot &evictedSlot = m_slots[static_cast<size_t>(slotIdx)];
		DecalVertex *dstVerts = &m_vertexPool[static_cast<size_t>(evictedSlot.vertexOffset)];

		vertCount = clipAndProjectTriangles(
			desc,
			obb,
			tris,
			triCount,
			dstVerts,
			m_config.maxVerticesPerDecal);

		if (vertCount < 3)
		{
			evictedSlot.active = false;
			evictedSlot.vertexCount = 0;
			evictedSlot.generation += 1u;
			if (evictedSlot.generation == 0u)
				evictedSlot.generation = 1u;
			m_freeList.push_back(slotIdx);
			return DecalHandle();
		}
	}

	DecalSlot &slot = m_slots[static_cast<size_t>(slotIdx)];

	slot.active          = true;
	slot.type            = desc.type;
	slot.blendMode       = desc.blendMode;
	slot.textureId       = desc.textureId;
	slot.cell            = desc.cell;
	slot.priority        = desc.priority;
	slot.center          = obb.center;
	slot.forward         = obb.forward;
	slot.boundingRadius  = std::sqrt(
		obb.halfWidth * obb.halfWidth +
		obb.halfHeight * obb.halfHeight +
		obb.halfDepth * obb.halfDepth);
	slot.age             = 0.0f;
	slot.lifetime        = desc.lifetime;
	slot.fadeInTime      = (desc.fadeInTime > 0.0f) ? desc.fadeInTime : 0.0f;
	slot.fadeOutTime     = (desc.fadeOutTime > 0.0f) ? desc.fadeOutTime : 0.0f;
	slot.lifeAlpha       = computeLifeAlpha(slot);
	slot.normalFadeStart = desc.normalFadeStart;
	slot.normalFadeEnd   = desc.normalFadeEnd;
	slot.depthBias       = desc.depthBias;
	slot.slopeDepthBias  = desc.slopeDepthBias;
	slot.spawnSeq        = m_nextSpawnSeq++;
	slot.vertexCount     = vertCount;

	++m_activeCount;
	return DecalHandle(static_cast<uint32_t>(slotIdx), slot.generation);
}

DecalHandle ProjectedDecalManager::spawnBlasterScorch(
	const Vec3 &pos,
	const Vec3 &surfaceNormal,
	float diameter,
	uint32_t textureId,
	const CellProperty *cell)
{
	DecalDesc d;
	d.type          = DT_BlasterScorch;
	d.blendMode     = DBM_Alpha;
	d.position      = pos;
	d.projDirection = vScale(vNormalize(surfaceNormal, Vec3(0.0f, 1.0f, 0.0f)), -1.0f);
	d.width         = diameter;
	d.height        = diameter;
	d.depth         = diameter * 0.85f;
	d.lifetime      = 12.0f;
	d.fadeOutTime   = 3.0f;
	d.color         = Vec4(0.18f, 0.16f, 0.15f, 0.92f);
	d.normalOffset  = 0.010f;
	d.textureId     = textureId;
	d.cell          = cell;
	d.priority      = 1;
	return spawnDecal(d);
}

DecalHandle ProjectedDecalManager::spawnFootprint(
	const Vec3 &pos,
	const Vec3 &surfaceNormal,
	const Vec3 &facingDir,
	float length,
	uint32_t textureId,
	const CellProperty *cell)
{
	DecalDesc d;
	d.type          = DT_Footprint;
	d.blendMode     = DBM_Alpha;
	d.position      = pos;
	d.projDirection = vScale(vNormalize(surfaceNormal, Vec3(0.0f, 1.0f, 0.0f)), -1.0f);
	d.upHint        = facingDir;
	d.width         = length * 0.45f;
	d.height        = length;
	d.depth         = length * 0.75f;
	d.lifetime      = 20.0f;
	d.fadeOutTime   = 6.0f;
	d.color         = Vec4(0.22f, 0.19f, 0.16f, 0.65f);
	d.normalOffset  = 0.008f;
	d.textureId     = textureId;
	d.cell          = cell;
	d.priority      = 0;
	return spawnDecal(d);
}

DecalHandle ProjectedDecalManager::spawnBlood(
	const Vec3 &pos,
	const Vec3 &surfaceNormal,
	float diameter,
	uint32_t textureId,
	const CellProperty *cell)
{
	DecalDesc d;
	d.type          = DT_Blood;
	d.blendMode     = DBM_Alpha;
	d.position      = pos;
	d.projDirection = vScale(vNormalize(surfaceNormal, Vec3(0.0f, 1.0f, 0.0f)), -1.0f);
	d.width         = diameter;
	d.height        = diameter;
	d.depth         = diameter * 0.90f;
	d.lifetime      = 25.0f;
	d.fadeOutTime   = 8.0f;
	d.color         = Vec4(0.32f, 0.04f, 0.04f, 0.88f);
	d.normalOffset  = 0.009f;
	d.textureId     = textureId;
	d.cell          = cell;
	d.priority      = 1;
	return spawnDecal(d);
}

DecalHandle ProjectedDecalManager::spawnExplosionScorch(
	const Vec3 &pos,
	const Vec3 &surfaceNormal,
	float diameter,
	uint32_t textureId,
	const CellProperty *cell)
{
	DecalDesc d;
	d.type          = DT_Explosion;
	d.blendMode     = DBM_Alpha;
	d.position      = pos;
	d.projDirection = vScale(vNormalize(surfaceNormal, Vec3(0.0f, 1.0f, 0.0f)), -1.0f);
	d.width         = diameter;
	d.height        = diameter;
	d.depth         = diameter * 0.70f;
	d.lifetime      = 35.0f;
	d.fadeOutTime   = 10.0f;
	d.color         = Vec4(0.10f, 0.09f, 0.08f, 0.95f);
	d.normalOffset  = 0.015f;
	d.depthBias     = -0.00012f;
	d.textureId     = textureId;
	d.cell          = cell;
	d.priority      = 3;
	return spawnDecal(d);
}

// ======================================================================
// Manual SWG-style vertex submission
// ======================================================================

bool ProjectedDecalManager::beginManualDecal(const DecalDesc &desc, DecalHandle &outHandle)
{
	outHandle = DecalHandle();
	if (!m_installed || !m_enabled)
		return false;

	const int slotIdx = allocateSlot(desc.priority);
	if (slotIdx < 0)
		return false;

	DecalOBB obb;
	buildProjectionOBB(desc, obb);

	DecalSlot &slot = m_slots[static_cast<size_t>(slotIdx)];
	slot.active          = true;
	slot.type            = desc.type;
	slot.blendMode       = desc.blendMode;
	slot.textureId       = desc.textureId;
	slot.cell            = desc.cell;
	slot.priority        = desc.priority;
	slot.center          = obb.center;
	slot.forward         = obb.forward;
	slot.boundingRadius  = std::sqrt(
		obb.halfWidth * obb.halfWidth +
		obb.halfHeight * obb.halfHeight +
		obb.halfDepth * obb.halfDepth);
	slot.age             = 0.0f;
	slot.lifetime        = desc.lifetime;
	slot.fadeInTime      = (desc.fadeInTime > 0.0f) ? desc.fadeInTime : 0.0f;
	slot.fadeOutTime     = (desc.fadeOutTime > 0.0f) ? desc.fadeOutTime : 0.0f;
	slot.lifeAlpha       = computeLifeAlpha(slot);
	slot.normalFadeStart = desc.normalFadeStart;
	slot.normalFadeEnd   = desc.normalFadeEnd;
	slot.depthBias       = desc.depthBias;
	slot.slopeDepthBias  = desc.slopeDepthBias;
	slot.spawnSeq        = m_nextSpawnSeq++;
	slot.vertexCount     = 0;

	++m_activeCount;
	outHandle = DecalHandle(static_cast<uint32_t>(slotIdx), slot.generation);
	return true;
}

void ProjectedDecalManager::addVertex(
	DecalHandle handle,
	const Vec3 &position,
	const Vec3 &normal,
	float u,
	float v,
	float alpha)
{
	if (!isHandleAlive(handle))
		return;

	DecalSlot &slot = m_slots[static_cast<size_t>(handle.index)];
	if (slot.vertexCount >= m_config.maxVerticesPerDecal)
		return;

	DecalVertex &dv = m_vertexPool[static_cast<size_t>(slot.vertexOffset + slot.vertexCount)];
	dv.x  = position.x;
	dv.y  = position.y;
	dv.z  = position.z;
	dv.nx = normal.x;
	dv.ny = normal.y;
	dv.nz = normal.z;
	dv.u  = u;
	dv.v  = v;
	dv.r  = 1.0f;
	dv.g  = 1.0f;
	dv.b  = 1.0f;
	dv.a  = saturate(alpha);
	++slot.vertexCount;
}

// ======================================================================
// Removal, update, rendering & queries
// ======================================================================

void ProjectedDecalManager::removeDecal(DecalHandle handle)
{
	if (!isHandleAlive(handle))
		return;
	releaseSlot(static_cast<int>(handle.index));
}

void ProjectedDecalManager::update(float elapsedTimeSec)
{
	if (!m_installed)
		return;

	const float dt = (elapsedTimeSec > 0.0f) ? elapsedTimeSec : 0.0f;

	for (int i = 0; i < m_config.maxDecals; ++i)
	{
		DecalSlot &slot = m_slots[static_cast<size_t>(i)];
		if (!slot.active)
			continue;

		slot.age += dt;
		if (slot.lifetime > 0.0f && slot.age >= slot.lifetime)
		{
			releaseSlot(i);
			continue;
		}
		slot.lifeAlpha = computeLifeAlpha(slot);
	}
}

int ProjectedDecalManager::renderDecals(IDecalRenderSink &sink) const
{
	return renderDecals(sink, Vec3(0.0f, 0.0f, 0.0f), 0, false);
}

int ProjectedDecalManager::renderDecals(
	IDecalRenderSink &sink,
	const Vec3 &cameraPos,
	const CellProperty *filterCell,
	bool filterByCell) const
{
	if (!m_installed || !m_enabled)
		return 0;

	const bool useDistCull = (m_config.maxRenderDistance > 0.0f);
	const float maxDist = m_config.maxRenderDistance;
	int submitted = 0;

	for (int i = 0; i < m_config.maxDecals; ++i)
	{
		const DecalSlot &slot = m_slots[static_cast<size_t>(i)];
		if (!slot.active || slot.vertexCount < 3 || slot.lifeAlpha <= 0.001f)
			continue;

		if (filterByCell && slot.cell != filterCell)
			continue;

		if (useDistCull)
		{
			const float maxR = maxDist + slot.boundingRadius;
			const Vec3 diff = vSub(slot.center, cameraPos);
			if (vLenSq(diff) > maxR * maxR)
				continue;
		}

		DecalDrawBatch batch;
		batch.type            = slot.type;
		batch.blendMode       = slot.blendMode;
		batch.textureId       = slot.textureId;
		batch.cell            = slot.cell;
		batch.depthBias       = slot.depthBias;
		batch.slopeDepthBias  = slot.slopeDepthBias;
		batch.lifeAlpha       = slot.lifeAlpha;
		batch.forward         = slot.forward;
		batch.normalFadeStart = slot.normalFadeStart;
		batch.normalFadeEnd   = slot.normalFadeEnd;
		batch.vertices        = &m_vertexPool[static_cast<size_t>(slot.vertexOffset)];
		batch.vertexCount     = (slot.vertexCount / 3) * 3;

		sink.submitDecalBatch(batch);
		++submitted;
	}

	return submitted;
}

int ProjectedDecalManager::getTotalActiveVertices() const
{
	if (!m_installed)
		return 0;

	int total = 0;
	for (int i = 0; i < m_config.maxDecals; ++i)
	{
		const DecalSlot &slot = m_slots[static_cast<size_t>(i)];
		if (slot.active)
			total += slot.vertexCount;
	}
	return total;
}

bool ProjectedDecalManager::isHandleAlive(DecalHandle handle) const
{
	if (!m_installed || !handle.isValid())
		return false;
	if (handle.index >= static_cast<uint32_t>(m_config.maxDecals))
		return false;

	const DecalSlot &slot = m_slots[static_cast<size_t>(handle.index)];
	return slot.active && (slot.generation == handle.generation);
}

const DecalVertex *ProjectedDecalManager::getDecalVertices(DecalHandle handle, int &outCount) const
{
	if (!isHandleAlive(handle))
	{
		outCount = 0;
		return 0;
	}

	const DecalSlot &slot = m_slots[static_cast<size_t>(handle.index)];
	outCount = slot.vertexCount;
	return &m_vertexPool[static_cast<size_t>(slot.vertexOffset)];
}

} // namespace worldfx
} // namespace nextgen
} // namespace swg
