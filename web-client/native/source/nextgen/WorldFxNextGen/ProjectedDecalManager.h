// ======================================================================
//
// ProjectedDecalManager.h
//
// Pooled client-side transient projected decal manager for SWG Next-Gen
// (blaster scorches, footprints, blood/sparks, explosion craters).
// Extends SWG's ShadowBlobManager / ReticleManager projection model with:
//   - Fixed-capacity pool with generation handles & priority eviction
//   - 3D OBB Sutherland-Hodgman triangle clipping against 6 box planes
//   - Receiver-normal angle fade (prevents stretching on steep edges)
//   - Per-decal depth bias + normal offset (prevents z-fighting)
//   - CellProperty scoping for .pob interior containment
//   - Optional INTZ _DPT soft-fade shader constant packing
//
// Strict VS2013 (v120) / C++11 compatible. Zero per-frame heap churn.
//
// ======================================================================

#ifndef INCLUDED_ProjectedDecalManager_H
#define INCLUDED_ProjectedDecalManager_H

#include "WeatherSurfaceController.h"

#include <stdint.h>
#include <stddef.h>
#include <vector>

class CellProperty;

namespace swg
{
namespace nextgen
{
namespace worldfx
{

// ----------------------------------------------------------------------
// Decal classification & blend modes
// ----------------------------------------------------------------------

enum DecalType
{
	DT_BlasterScorch = 0,
	DT_Footprint     = 1,
	DT_Blood         = 2,
	DT_Sparks        = 3,
	DT_Explosion     = 4,
	DT_Custom        = 5,

	DT_Count
};

enum DecalBlendMode
{
	DBM_Alpha    = 0,
	DBM_Multiply = 1,
	DBM_Additive = 2
};

// ----------------------------------------------------------------------
// Handle with generation counter to prevent stale slot references
// ----------------------------------------------------------------------

struct DecalHandle
{
	uint32_t index;
	uint32_t generation;

	DecalHandle() : index(0xFFFFFFFFu), generation(0u) {}
	DecalHandle(uint32_t idx, uint32_t gen) : index(idx), generation(gen) {}

	bool isValid() const { return index != 0xFFFFFFFFu && generation != 0u; }
};

// ----------------------------------------------------------------------
// Oriented projection box (local basis + center + half extents)
// ----------------------------------------------------------------------

struct DecalOBB
{
	Vec3 center;
	Vec3 right;       // unit local +X
	Vec3 up;          // unit local +Y
	Vec3 forward;     // unit local +Z (projection direction into receiver)
	float halfWidth;
	float halfHeight;
	float halfDepth;

	DecalOBB()
		: center()
		, right(1.0f, 0.0f, 0.0f)
		, up(0.0f, 1.0f, 0.0f)
		, forward(0.0f, -1.0f, 0.0f)
		, halfWidth(0.5f)
		, halfHeight(0.5f)
		, halfDepth(0.5f)
	{}
};

// ----------------------------------------------------------------------
// Input geometry triangle for clipping
// ----------------------------------------------------------------------

struct DecalTriangle
{
	Vec3 v0;
	Vec3 v1;
	Vec3 v2;
	Vec3 normal; // unit outward normal; computed from edges if zero

	DecalTriangle() : v0(), v1(), v2(), normal(0.0f, 1.0f, 0.0f) {}
	DecalTriangle(const Vec3 &a, const Vec3 &b, const Vec3 &c)
		: v0(a), v1(b), v2(c), normal(0.0f, 0.0f, 0.0f) {}
	DecalTriangle(const Vec3 &a, const Vec3 &b, const Vec3 &c, const Vec3 &n)
		: v0(a), v1(b), v2(c), normal(n) {}
};

// ----------------------------------------------------------------------
// Clipped output decal vertex (ready for D3D9 dynamic VB upload)
// ----------------------------------------------------------------------

struct DecalVertex
{
	float x, y, z;       // world-space position (with normalOffset applied)
	float nx, ny, nz;    // receiver surface normal
	float u, v;          // projected texture coords (mapped into uvRect)
	float r, g, b, a;    // vertex tint * normalFade * depthFade * lifeFade
};

// ----------------------------------------------------------------------
// Spawn description
// ----------------------------------------------------------------------

struct DecalDesc
{
	DecalType      type;
	DecalBlendMode blendMode;
	Vec3           position;        // world-space projection center
	Vec3           projDirection;   // direction decal projects INTO surface
	Vec3           upHint;          // hint for orthonormal basis
	float          width;           // full projection box width
	float          height;          // full projection box height
	float          depth;           // full projection box depth
	float          rotationRad;     // in-plane roll around projDirection
	Vec4           color;           // RGBA linear tint
	Vec4           uvRect;          // (uMin, vMin, uMax, vMax)
	float          lifetime;        // seconds (<= 0 means persistent until evicted)
	float          fadeOutTime;     // trailing fade duration inside lifetime
	float          fadeInTime;      // leading fade-in duration
	float          normalFadeStart; // cos angle where fade begins (e.g. 0.08)
	float          normalFadeEnd;   // cos angle where fade reaches 1.0 (e.g. 0.45)
	float          depthBias;       // D3DRS_DEPTHBIAS suggestion
	float          slopeDepthBias;  // D3DRS_SLOPESCALEDEPTHBIAS suggestion
	float          normalOffset;    // push-out along receiver normal (world units)
	uint32_t       textureId;       // atlas / shader texture key
	const CellProperty *cell;       // optional cell scoping (.pob safe)
	int            priority;        // higher resists eviction when pool is full

	DecalDesc()
		: type(DT_BlasterScorch)
		, blendMode(DBM_Alpha)
		, position()
		, projDirection(0.0f, -1.0f, 0.0f)
		, upHint(0.0f, 0.0f, 1.0f)
		, width(1.0f)
		, height(1.0f)
		, depth(1.0f)
		, rotationRad(0.0f)
		, color(1.0f, 1.0f, 1.0f, 1.0f)
		, uvRect(0.0f, 0.0f, 1.0f, 1.0f)
		, lifetime(15.0f)
		, fadeOutTime(3.0f)
		, fadeInTime(0.0f)
		, normalFadeStart(0.08f)
		, normalFadeEnd(0.45f)
		, depthBias(-0.00008f)
		, slopeDepthBias(-1.5f)
		, normalOffset(0.012f)
		, textureId(0u)
		, cell(0)
		, priority(0)
	{}
};

// ----------------------------------------------------------------------
// Pooled manager configuration
// ----------------------------------------------------------------------

struct DecalManagerConfig
{
	int maxDecals;             // pool slot count
	int maxVerticesPerDecal;   // hard cap on clipped vertices per decal
	int maxQueryTriangles;     // scratch capacity for triangle collector
	float maxRenderDistance;   // optional camera distance cull (0 = disabled)

	DecalManagerConfig()
		: maxDecals(256)
		, maxVerticesPerDecal(96)
		, maxQueryTriangles(256)
		, maxRenderDistance(180.0f)
	{}
};

// ----------------------------------------------------------------------
// Receiver geometry collector callback (terrain / floor / static mesh)
// ----------------------------------------------------------------------

typedef int (*DecalQueryTrianglesCallback)(
	const DecalOBB &obb,
	const CellProperty *cell,
	DecalTriangle *outTris,
	int maxTris,
	void *userData);

// ----------------------------------------------------------------------
// Render sink interface (mirrors ShadowBlobManager / ReticleManager draw)
// ----------------------------------------------------------------------

struct DecalDrawBatch
{
	DecalType           type;
	DecalBlendMode      blendMode;
	uint32_t            textureId;
	const CellProperty *cell;
	float               depthBias;
	float               slopeDepthBias;
	float               lifeAlpha;
	Vec3                forward;
	float               normalFadeStart;
	float               normalFadeEnd;
	const DecalVertex  *vertices;
	int                 vertexCount; // triangle list (multiple of 3)
};

class IDecalRenderSink
{
public:
	virtual ~IDecalRenderSink() {}
	virtual void submitDecalBatch(const DecalDrawBatch &batch) = 0;
};

// ----------------------------------------------------------------------
// ProjectedDecalManager
// ----------------------------------------------------------------------

class ProjectedDecalManager
{
public:
	ProjectedDecalManager();
	~ProjectedDecalManager();

	// Lifecycle
	void install(const DecalManagerConfig &config);
	void remove();
	bool isInstalled() const { return m_installed; }

	bool getEnabled() const { return m_enabled; }
	void setEnabled(bool enabled) { m_enabled = enabled; }

	void clear();

	// Register receiver triangle query hook (terrain, floor, portal meshes)
	void setQueryTrianglesCallback(DecalQueryTrianglesCallback callback, void *userData);

	// ------------------------------------------------------------------
	// Spawning & projection
	// ------------------------------------------------------------------

	// Build oriented projection box from a DecalDesc.
	static void buildProjectionOBB(const DecalDesc &desc, DecalOBB &outObb);

	// Pure geometric helper: clip an array of receiver triangles against
	// the decal OBB, apply normal fade, edge depth fade, and normal offset,
	// and write triangle-list vertices into outVerts. Returns vertex count.
	static int clipAndProjectTriangles(
		const DecalDesc &desc,
		const DecalOBB &obb,
		const DecalTriangle *tris,
		int triCount,
		DecalVertex *outVerts,
		int maxOutVerts);

	// Spawn using the registered queryTrianglesCallback.
	DecalHandle spawnDecal(const DecalDesc &desc);

	// Spawn directly onto caller-supplied receiver triangles.
	DecalHandle spawnDecalOnTriangles(
		const DecalDesc &desc,
		const DecalTriangle *tris,
		int triCount);

	// Convenience preset helpers (sensible SWG defaults for size/life/bias)
	DecalHandle spawnBlasterScorch(const Vec3 &pos, const Vec3 &surfaceNormal, float diameter, uint32_t textureId, const CellProperty *cell);
	DecalHandle spawnFootprint(const Vec3 &pos, const Vec3 &surfaceNormal, const Vec3 &facingDir, float length, uint32_t textureId, const CellProperty *cell);
	DecalHandle spawnBlood(const Vec3 &pos, const Vec3 &surfaceNormal, float diameter, uint32_t textureId, const CellProperty *cell);
	DecalHandle spawnExplosionScorch(const Vec3 &pos, const Vec3 &surfaceNormal, float diameter, uint32_t textureId, const CellProperty *cell);

	// Immediate SWG ShadowBlobManager/ReticleManager-style vertex builder
	// for legacy or procedural quad decals.
	bool beginManualDecal(const DecalDesc &desc, DecalHandle &outHandle);
	void addVertex(DecalHandle handle, const Vec3 &position, const Vec3 &normal, float u, float v, float alpha);

	// Remove a live decal by handle.
	void removeDecal(DecalHandle handle);

	// Advance decal lifetimes & fade alphas.
	void update(float elapsedTimeSec);

	// Emit all visible live decals to the render sink (optionally filtered
	// by camera position and/or active cell).
	int renderDecals(IDecalRenderSink &sink) const;
	int renderDecals(IDecalRenderSink &sink, const Vec3 &cameraPos, const CellProperty *filterCell, bool filterByCell) const;

	// Stats & inspection
	int getActiveDecalCount() const { return m_activeCount; }
	int getMaxDecalCount() const { return m_config.maxDecals; }
	int getTotalActiveVertices() const;
	bool isHandleAlive(DecalHandle handle) const;
	const DecalVertex *getDecalVertices(DecalHandle handle, int &outCount) const;

private:
	ProjectedDecalManager(const ProjectedDecalManager &);
	ProjectedDecalManager &operator=(const ProjectedDecalManager &);

	struct DecalSlot
	{
		bool           active;
		uint32_t       generation;
		DecalType      type;
		DecalBlendMode blendMode;
		uint32_t       textureId;
		const CellProperty *cell;
		int            priority;
		Vec3           center;
		Vec3           forward;
		float          boundingRadius;
		float          age;
		float          lifetime;
		float          fadeInTime;
		float          fadeOutTime;
		float          lifeAlpha;
		float          normalFadeStart;
		float          normalFadeEnd;
		float          depthBias;
		float          slopeDepthBias;
		uint64_t       spawnSeq;
		int            vertexOffset; // index into m_vertexPool
		int            vertexCount;
	};

	int allocateSlot(int incomingPriority);
	float computeLifeAlpha(const DecalSlot &slot) const;
	void releaseSlot(int slotIndex);

	bool                        m_installed;
	bool                        m_enabled;
	DecalManagerConfig          m_config;
	DecalQueryTrianglesCallback m_queryCallback;
	void                       *m_queryUserData;
	uint64_t                    m_nextSpawnSeq;
	int                         m_activeCount;

	std::vector<DecalSlot>      m_slots;
	std::vector<DecalVertex>    m_vertexPool;
	std::vector<DecalTriangle>  m_queryScratch;
	std::vector<int>            m_freeList;
};

} // namespace worldfx
} // namespace nextgen
} // namespace swg

#endif // INCLUDED_ProjectedDecalManager_H
