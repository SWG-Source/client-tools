#define NOMINMAX
#include <windows.h>
#include "DepthChecks.h"
#include "StaticTrial.h"
#include "FrustumChecks.h"
#include "WorldDepth.h"
#include "MaskedOcclusionCulling.h"
#include <cstdio>
#include <share.h>
#include <cfloat>
#include <cstring>
#include <memory>
#include <map>
#include <string>
#include <unordered_map>

namespace VisibilityProbe
{
	using namespace Visibility;
	using MOC = MaskedOcclusionCulling;
	using Clock = LARGE_INTEGER;

	static Clock tick()
	{
		Clock value;
		QueryPerformanceCounter(&value);
		return value;
	}

	static Point transform(Matrix const &m, Point p)
	{
		Point r;
		r.x = m.m[0][0]*p.x + m.m[0][1]*p.y + m.m[0][2]*p.z + m.m[0][3];
		r.y = m.m[1][0]*p.x + m.m[1][1]*p.y + m.m[1][2]*p.z + m.m[1][3];
		r.z = m.m[2][0]*p.x + m.m[2][1]*p.y + m.m[2][2]*p.z + m.m[2][3];
		return r;
	}

	constexpr int width = 512, height = 256;

	static bool expandForDepth(Rect &r, float &nearest, float nearZ)
	{
		// Two extra depth-buffer pixels on each side. Keep uncertain
		// silhouettes at the viewport edge or crossing the near plane.
		constexpr float dx = 4.f / width, dy = 4.f / height;
		r.left -= dx;
		r.right += dx;
		r.bottom -= dy;
		r.top += dy;
		nearest -= std::max(.5f, nearest * .02f);
		return r.left >= -1 && r.right <= 1 && r.bottom >= -1 && r.top <= 1 && nearest > nearZ;
	}

	static bool occludedWithMargin(MOC &buffer, Rect r, float nearest, float nearZ)
	{
		return expandForDepth(r, nearest, nearZ) && buffer.TestRect(r.left, r.bottom, r.right, r.top, nearest) == MOC::OCCLUDED;
	}

	struct Counts
	{
		unsigned tested = 0, missed = 0, contributor = 0, cleared = 0, unchecked = 0;
		unsigned marginKept = 0, skeletalKept = 0, remaining = 0;
		unsigned transforms = 0, different = 0, differentMiss = 0, rays = 0, blocked = 0;
		unsigned diagnosticTests = 0, diagnosticEarly = 0, diagnosticLate = 0, diagnosticGaps = 0;
		unsigned expandedTests = 0, earlyBlocked = 0, lateBlocked = 0;
		unsigned screenMiss = 0, screenKept = 0;
		unsigned adjustedDifferent = 0, scaleResolved = 0, cornersBlocked = 0, allBlocked = 0;
	};

	struct SkeletalStats
	{
		unsigned mismatch = 0, position = 0, rotation = 0, scale = 0, invalid = 0;
		unsigned otherCell = 0, localMatch = 0, localMismatch = 0;
		unsigned tested = 0, hidden = 0, retested = 0, cleared = 0, newlyHidden = 0;
	};

	struct Target
	{
		Counts *counts;
		bool skeletal;
		bool different;
		void const *instance;
		bool worn;
		bool retest;
		Bounds alternate;
		bool behindNear, visibilityParent, engineInside;
		unsigned submittedAtReport;
		bool staticVisible;
	};

	struct Mesh
	{
		void const *instance;
		std::vector<float> vertices;
		std::vector<unsigned> indices;
		bool terrain;
	};

	struct Replay
	{
		Target target;
		Rect rect;
		float nearest;
	};

	struct WriteStats
	{
		unsigned missing = 0, registration = 0, cell = 0, transform = 0, otherOwner = 0;
		unsigned attached = 0, secondary = 0, during = 0, stored = 0, expected = 0;
	};

	struct NeighborCounts
	{
		unsigned reasons[static_cast<unsigned>(NeighborMiss::Count)] = {};
		unsigned parent = 0;
	};

	struct Neighbor
	{
		NeighborCounts *counts;
		bool behindNear, parent;
	};

	enum class WorldStatus { Candidate, Outside, Uncertain, Matched };

	struct WorldEntry
	{
		WorldStatus status;
		Point center;
		float radius;
	};

	struct RoomEntry
	{
		size_t cell, slot;
		unsigned group;
		bool candidate = false, seen = false, inView = true;
		PropDecision decision = PropDecision::Fallback;
		bool checked = false, sideTest = false, selected = false, selectedSeen = false;
	};

	struct RoomScan
	{
		std::vector<Cell> graph;
		Windows paths;
		bool reused = false, verified = false;
		unsigned clipped = 0, bypassed = 0, conflicts = 0;
		std::unordered_map<void const *, RoomEntry> entries;
		struct Evidence { unsigned total = 0, reported = 0; };
		Evidence decisions[static_cast<unsigned>(PropDecision::Count)];
		RoomCounts groups[3]; // room shell, camera-room props, other-room props
		bool ready = false, valid = false, truncated = false;
		unsigned uncertain = 0, mismatchedCell = 0;
		unsigned checked = 0, eligible = 0, outside = 0, confirmed = 0, skipped = 0;
		unsigned detailCounts[static_cast<unsigned>(RoomDetail::Count)] = {};
		unsigned detailEligible = 0, detailOutside = 0;
		void const *candidates[16] = {};
		unsigned candidateCount = 0;
		unsigned visit = 0, step = 0, mask = 0, unmatched = 0;
		bool burst = false, continuous = false;
		long long frameTicks = 0;
		unsigned length = 3;
		unsigned frameNumber = 0;
		unsigned selected = 0, restored = 0, selectedSeen = 0;
		bool excluded = false;
		unsigned localOutside = 0, localReported = 0, localChecked = 0;
		unsigned blocked[static_cast<unsigned>(RoomBlock::Ready)] = {};
		RoomBlock sourceBlock = RoomBlock::Context;
		void const *sourceOwner = nullptr;
	};

	struct Frame
	{
		std::map<std::string, NeighborCounts> neighborClasses;
		std::unordered_map<size_t, std::vector<Neighbor>> neighbors;
		unsigned otherCellMiss = 0, nearMiss = 0, beyondEdge = 0, edgeKept = 0;
		unsigned parentMiss = 0, engineInside = 0;
		unsigned gridTests = 0, gridKept = 0, cooldownKept = 0;
		unsigned staticCandidates = 0, staticTested = 0, staticRechecks = 0, staticSkipped = 0;
		bool staticEligible = false;
		unsigned cachedStable = 0, uncachedSeen = 0, uncachedStable = 0;
		unsigned missingZero = 0, missingStable = 0, missingOwned = 0, missingCell = 0;
		unsigned missingRoot = 0, missingContext = 0, missingTerrain = 0, missingTested = 0, missingHidden = 0;
		unsigned rejectedParents[static_cast<unsigned>(ParentReason::Count)] = {};
		unsigned currentRejected[static_cast<unsigned>(ParentReason::Count)] = {};
		unsigned meshKinds[static_cast<unsigned>(MeshKind::Count)] = {};
		unsigned edgeCases[static_cast<unsigned>(EdgeCase::Count)] = {};
		unsigned edgeHidden = 0, edgeGrids = 0, edgeCovered = 0;
		RoomScan rooms;
		std::unordered_map<void const *, WorldEntry> world;
		unsigned worldGuarded = 0, worldNoDepth = 0;
		unsigned coverage[5] = {};
		bool worldValid = false;
		int worldTotal = 0, worldScanned = 0;
		unsigned worldInside = 0, worldUnknown = 0, worldMatched = 0, worldRejected = 0, worldUnknownSeen = 0;
		unsigned boundsUncertain = 0, boundsMargin = 0;
		unsigned below32 = 0, below64 = 0, hiddenBelow32 = 0, hiddenBelow64 = 0;
		unsigned staticRawHidden = 0, staticLateHidden = 0, staticLateMixed = 0;
		unsigned meshContext = 0, meshGuard = 0, meshBudget = 0, meshTerrain = 0, meshBounds = 0;
		SkeletalStats poses;
		unsigned worn = 0, wornWithoutUpdates = 0, wornMismatch = 0;
		unsigned wornMismatchWithoutUpdates = 0, otherMismatchWithoutUpdates = 0;
		unsigned wornTested = 0, wornHidden = 0;
		WriteStats writesAtMismatch;
		unsigned long long startSequence = 0;
		std::map<std::string, Counts> classes;
		std::vector<Target> targets;
		std::vector<Mesh> meshes;
		void const *source = nullptr;
		Projection projection;
		bool interior;
		bool valid = true;
		size_t cursor = 0;
		PortalWalk walk;
		unsigned keptNear = 0, keptEdge = 0, missingBack = 0, missingSide = 0;
		std::unordered_map<void const *, unsigned> rejectedDoors;
		unsigned walkMode = 0; // 1 replays the full scan, 2 drives exit collection.
		unsigned open = 0, closed = 0, reported = 0, unknown = 0, uncertainObjects = 0;
		unsigned alwaysVisible = 0, outside = 0, writes = 0, terrainAttempts = 0, terrainMeshes = 0;
		unsigned submitted = 0, skipped = 0, triangles = 0;
		Clock started = tick();
		Clock snapshotEnd = {};
		std::vector<Cell> cells;
		std::vector<void const *> keys;
		std::vector<unsigned> depth;
		std::unordered_map<void const *, size_t> ids;
		std::vector<void const *> reportedCells;
		std::unique_ptr<MOC, void(*)(MOC *)> depthBuffer{nullptr, MOC::Destroy};

		size_t intern(void const *key, unsigned level)
		{
			auto added = ids.emplace(key, keys.size());
			if (added.second)
			{
				keys.push_back(key);
				depth.push_back(level);
				cells.emplace_back();
			}
			return added.first->second;
		}

		// Project to the same off-center frustum passed to the dPVS camera.
		Point clip(Point p) const
		{
			Projection const &v = projection;
			return {(2*v.nearZ*p.x - (v.right+v.left)*p.z)/(v.right-v.left),
				(2*v.nearZ*p.y - (v.top+v.bottom)*p.z)/(v.top-v.bottom), p.z};
		}

		Bounds project(Point const *points, unsigned count, bool *behindNear = nullptr) const
		{
			Bounds b = {{FLT_MAX, FLT_MAX, -FLT_MAX, -FLT_MAX}, FLT_MAX};
			float farthest = -FLT_MAX;
			if (!count)
				return {};
			for (unsigned i = 0; i < count; ++i)
			{
				Point const p = clip(points[i]);
				if (!std::isfinite(p.x) || !std::isfinite(p.y) || !std::isfinite(p.z))
					return {};
				farthest = std::max(farthest, p.z);
				b.nearestW = std::min(b.nearestW, p.z);
				if (p.z <= projection.nearZ)
					continue;
				b.rect.left = std::min(b.rect.left, p.x/p.z);
				b.rect.right = std::max(b.rect.right, p.x/p.z);
				b.rect.bottom = std::min(b.rect.bottom, p.y/p.z);
				b.rect.top = std::max(b.rect.top, p.y/p.z);
			}
			if (farthest < projection.nearZ)
			{
				if (behindNear)
					*behindNear = true;
				return {{2,2,3,3}, projection.nearZ+1};
			}
			// Keep near-plane crossings conservative instead of projecting through the eye.
			return b;
		}
	};

	static wchar_t logPath[MAX_PATH];
	static bool enabled()
	{
		wchar_t path[MAX_PATH];
		DWORD const n = GetModuleFileNameW(nullptr, path, MAX_PATH);
		if (!n || n >= MAX_PATH)
			return false;
		wchar_t *base = wcsrchr(path, L'\\');
		if (!base)
			return false;
		base[1] = 0;
		if (wcscpy_s(logPath, path) || wcscat_s(logPath, L"visibility-compare-v69.csv") ||
			wcscat_s(path, L"visibility-compare.enabled"))
			return false;
		DWORD const attr = GetFileAttributesW(path);
		return attr != INVALID_FILE_ATTRIBUTES && !(attr & FILE_ATTRIBUTE_DIRECTORY);
	}

	static bool samplingEnabled()
	{
		static bool const active = enabled();
		return active;
	}

	static LONG auxiliaryCount = 0, auxiliaryUnworn = 0, auxiliaryWorld = 0;

	static bool hasMarker(wchar_t const *name)
	{
		if (!samplingEnabled())
			return false;
		wchar_t path[MAX_PATH];
		if (wcscpy_s(path, logPath))
			return false;
		wchar_t *file = wcsrchr(path, L'\\');
		if (!file || wcscpy_s(file+1, MAX_PATH - size_t(file+1-path), name))
			return false;
		DWORD const attr = GetFileAttributesW(path);
		return attr != INVALID_FILE_ATTRIBUTES && !(attr & FILE_ATTRIBUTE_DIRECTORY);
	}

	bool useAuxiliaryWearables()
	{
		static bool const active = hasMarker(L"visibility-wearables.enabled");
		return active;
	}

	static LONG zeroLinked = 0, zeroMissing = 0;

	bool parentFirstEnabled()
	{
		static bool const active = hasMarker(L"visibility-parent-first.enabled");
		return active;
	}

	void recordInitialLink(bool linked)
	{
		InterlockedIncrement(linked ? &zeroLinked : &zeroMissing);
	}

	static bool roomTrialEnabled()
	{
		static bool const active = hasMarker(L"visibility-room.enabled");
		return active;
	}

	static bool prequeryEnabled()
	{
		static bool const active = roomTrialEnabled() && hasMarker(L"visibility-room-prequery.enabled");
		return active;
	}

	static unsigned roomLimit()
	{
		static unsigned const limit = prequeryEnabled() && hasMarker(L"visibility-room-batch.enabled") ? roomBatchLimit : 1;
		return limit;
	}

	bool staticTrialEnabled()
	{
		static bool const active = liveStaticTrial(hasMarker(L"visibility-static.enabled"),
			parentFirstEnabled(), hasMarker(L"visibility-combined.enabled"));
		return active;
	}

	void recordAuxiliaryWearable(bool worn, bool inWorld)
	{
		InterlockedIncrement(&auxiliaryCount);
		if (!worn)
			InterlockedIncrement(&auxiliaryUnworn);
		if (inWorld)
			InterlockedIncrement(&auxiliaryWorld);
	}

	// Fixed-size diagnostic cache. Numeric identity tokens are never dereferenced
	// or logged. A slot collision discards history rather than attributing it.
	struct LastWrite
	{
		UINT_PTR instance, owner;
		unsigned long long sequence;
		Matrix matrix;
		WritePath path;
		DWORD writtenAt, observedAt;
		bool observed;
	};
	static LastWrite history[8192];
	static SRWLOCK historyLock = SRWLOCK_INIT;
	static unsigned long long sequence = 0;

	static LastWrite &slot(UINT_PTR id)
	{
		return history[((id >> 3) * 2654435761u >> 19) & 8191];
	}

	void recordWrite(void const *instance, void const *owner, void const *matrix, WritePath path)
	{
		if (!samplingEnabled() || !instance)
			return;
		UINT_PTR const id = reinterpret_cast<UINT_PTR>(instance);
		AcquireSRWLockExclusive(&historyLock);
		LastWrite &w = slot(id);
		w.instance = id;
		w.owner = reinterpret_cast<UINT_PTR>(owner);
		w.sequence = ++sequence;
		w.path = path;
		w.writtenAt = GetTickCount();
		w.observed = false;
		memcpy(w.matrix.m, matrix, sizeof(w.matrix.m));
		ReleaseSRWLockExclusive(&historyLock);
	}

	void forgetWrite(void const *instance)
	{
		if (!samplingEnabled() || !instance)
			return;
		UINT_PTR const id = reinterpret_cast<UINT_PTR>(instance);
		AcquireSRWLockExclusive(&historyLock);
		if (slot(id).instance == id)
			slot(id) = {};
		ReleaseSRWLockExclusive(&historyLock);
	}

	MeshKind checkStaticHistory(Frame *frame, void const *instance, void const *owner, Matrix const &pose, bool cached)
	{
		if (!frame || !instance || !owner)
			return MeshKind::MissingHistory;
		if (!cached)
			++frame->uncachedSeen;
		UINT_PTR const id = reinterpret_cast<UINT_PTR>(instance);
		AcquireSRWLockExclusive(&historyLock);
		LastWrite &w = slot(id);
		DWORD const now = GetTickCount();
		bool const matched = w.instance == id && w.owner == reinterpret_cast<UINT_PTR>(owner);
		bool const changed = matched && differentTransform(w.matrix, pose);
		MeshKind kind = historyGate(matched, now - w.writtenAt, changed);
		if (matched && changed)
			w.observed = false;
		if (matched && !changed && !cached)
		{
			DWORD const elapsed = now - w.observedAt;
			if (kind == MeshKind::Direct && !confirmedStatic(false, w.observed, elapsed))
				kind = MeshKind::AwaitingRepeat;
			if (!w.observed || elapsed >= 1000)
			{
				w.observed = true;
				w.observedAt = now;
			}
		}
		ReleaseSRWLockExclusive(&historyLock);
		if (kind == MeshKind::Direct)
		{
			if (cached)
				++frame->cachedStable;
			else
				++frame->uncachedStable;
		}
		return kind;
	}

	static void traceMismatch(Frame &frame, void const *instance, void const *owner, CellPose const &pose)
	{
		WriteStats &s = frame.writesAtMismatch;
		s.attached += pose.attached;
		s.secondary += !pose.primary;
		UINT_PTR const id = reinterpret_cast<UINT_PTR>(instance);
		AcquireSRWLockShared(&historyLock);
		LastWrite const w = slot(id);
		ReleaseSRWLockShared(&historyLock);
		if (!id || id != w.instance)
		{
			++s.missing;
			return;
		}
		s.registration += w.path == WritePath::Registration;
		s.cell += w.path == WritePath::Cell;
		s.transform += w.path == WritePath::Transform;
		s.otherOwner += w.owner != reinterpret_cast<UINT_PTR>(owner);
		s.during += w.sequence > frame.startSequence;
		s.stored += !differentTransform(w.matrix, pose.stored);
		s.expected += !differentTransform(w.matrix, pose.expected);
	}

	static bool pathHalted = false;
	static RoomVisit roomVisit;
	static RoomSchedule roomSchedule;

	Frame *begin(void const *origin, bool interior, Projection projection, unsigned frameNumber)
	{
		static DWORD last = GetTickCount()-1000;
		DWORD const now = GetTickCount();
		static bool const visits = roomLimit() == roomBatchLimit && hasMarker(L"visibility-room-visit.enabled");
		static bool const bursts = visits && hasMarker(L"visibility-room-frames.enabled");
		static bool const extended = bursts && hasMarker(L"visibility-room-extended.enabled");
		static bool const continuous = extended && hasMarker(L"visibility-room-continuous.enabled");
		static void const *lastOrigin = nullptr;
		if (visits && origin != lastOrigin)
		{
			lastOrigin = origin;
			roomVisit.enter();
		}
		if (!samplingEnabled() || !origin || !(projection.nearZ > 0) ||
			!(projection.right > projection.left && projection.top > projection.bottom))
			return nullptr;
		unsigned const interval = sampleIntervalMs(staticTrialEnabled());
		bool const burst = bursts && interior;
		roomVisit.length = burst && extended ? RoomVisit::longBurst : 3u;
		roomVisit.continuous = burst && continuous && !roomSchedule.failed;
		if (burst && roomSchedule.failed)
			roomVisit.next = 1;
		if (burst ? !roomVisit.due(frameNumber, now-last, interval) : now-last < interval)
			return nullptr;
		last = now;
		unsigned const step = visits ? roomVisit.beginSample() : 0;
		try
		{
			std::unique_ptr<Frame> f(new Frame);
			AcquireSRWLockShared(&historyLock);
			f->startSequence = sequence;
			ReleaseSRWLockShared(&historyLock);
			f->projection = projection;
			f->interior = interior;
			f->rooms.visit = roomVisit.id;
			f->rooms.burst = burst;
			f->rooms.continuous = roomVisit.continuous;
			// Compare starts only for adjacent graphics updates in one camera cell.
			static unsigned previousVisit = 0, previousFrame = 0;
			static Clock previousStart = {};
			if (roomVisit.continuous && previousVisit == roomVisit.id && frameNumber - previousFrame == 1u)
				f->rooms.frameTicks = f->started.QuadPart - previousStart.QuadPart;
			previousVisit = roomVisit.continuous ? roomVisit.id : 0;
			previousFrame = frameNumber;
			previousStart = f->started;
			f->rooms.length = roomVisit.length;
			f->rooms.frameNumber = frameNumber;
			f->rooms.step = step;
			static bool const walkEnabled = visits && hasMarker(L"visibility-room-paths.enabled") && hasMarker(L"visibility-room-walk.enabled");
			if (walkEnabled && interior && !pathHalted && projection.viewportWidth > 0 && projection.viewportHeight > 0)
			{
				static unsigned phase = 0;
				static unsigned visit = 0;
				if (visit != roomVisit.id)
					phase = 0;
				visit = roomVisit.id;
				f->walkMode = phase ? 2u : 1u;
				phase = (phase + 1) % 9;
			}
			f->intern(origin, 0);
			return f.release();
		}
		catch (...) { return nullptr; }
	}

	void beginWorldScan(Frame *f, int total, int scanned)
	{
		f->worldValid = total >= scanned && scanned >= 0 && f->projection.viewportWidth > 0 && f->projection.viewportHeight > 0;
		f->worldTotal = total;
		f->worldScanned = scanned;
	}

	void worldOwner(Frame *f, void const *owner, Point c, float radius, float farZ)
	{
		if (!f->worldValid || !owner)
			return;
		bool const reliable = radius > 0 && std::isfinite(radius) && std::isfinite(c.x) &&
			std::isfinite(c.y) && std::isfinite(c.z) && std::isfinite(farZ) && farZ > f->projection.nearZ;
		auto const status = !reliable ? WorldStatus::Uncertain :
			worldCandidate(c, radius, f->projection, farZ) ? WorldStatus::Candidate : WorldStatus::Outside;
		try
		{
			if (!f->world.emplace(owner, WorldEntry{status, c, radius}).second)
				return;
			f->worldInside += status == WorldStatus::Candidate;
			f->worldUnknown += status == WorldStatus::Uncertain;
		}
		catch (...) { f->worldValid = false; }
	}

	static void padOpenings(std::vector<Cell> &cells, Projection const &v, int pixels)
	{
		for (Cell &cell : cells)
			for (Portal &exit : cell.exits)
				if (!uncertain(exit.opening, v.nearZ))
					exit.opening.rect = widenPortal(exit.opening.rect, pixels, v.viewportWidth, v.viewportHeight);
	}


	static PortalWalk::Result advanceWalk(Frame &f, size_t &source)
	{
		auto const &v = f.projection;
		return f.walk.next(f.cells, v.nearZ, [&](Rect r) {
			return widenPortal(r, 2, v.viewportWidth, v.viewportHeight);
		}, source);
	}

	bool beginRooms(Frame *f)
	{
		if (!f->valid || f->projection.viewportWidth <= 0 || f->projection.viewportHeight <= 0)
			return false;
		try
		{
			// Separate from the callback object arrays and their sentinel indices.
			f->rooms.graph.resize(f->cells.size());
			auto &scan = f->rooms;
			static bool const enabled = hasMarker(L"visibility-room-paths.enabled");
			static bool const reuse = hasMarker(L"visibility-room-reuse.enabled");
			if (reuse && f->walkMode == 2 && !pathHalted)
			{
				// nextCell completed the padded walk. Only object storage is needed now.
				if (f->walk.paths.size() != f->cells.size() || f->walk.paths.empty() || f->walk.paths.front().empty())
				{
					++scan.conflicts;
					pathHalted = true;
					return false;
				}
				scan.paths.swap(f->walk.paths);
				scan.reused = true;
			}
			else
			{
				for (size_t i = 0; i < f->cells.size(); ++i)
					scan.graph[i].exits = f->cells[i].exits;
				padOpenings(scan.graph, f->projection, 2);
			}
			if (!scan.reused && enabled && f->interior && !pathHalted)
			{
				Candidates empty;
				if (!query(scan.graph, 0, f->projection.nearZ, [](size_t, Rect, float) { return false; },
					empty, 4096, &scan.paths))
					pathHalted = true;
				if (f->walkMode && !pathHalted)
				{
					// On controls replay the walk against a graph collected without pruning.
					size_t source = 0;
					PortalWalk::Result result;
					do { result = advanceWalk(*f, source); } while (result == PortalWalk::Result::NeedExits);
					if (result != PortalWalk::Result::Done || f->walk.paths != scan.paths)
						++scan.conflicts;
					if (scan.conflicts)
					{
						pathHalted = true;
						scan.paths.clear();
					}
				}
			}
			for (auto const &windows : scan.paths)
				scan.clipped += windows.empty();
			scan.ready = true;
		}
		catch (...) { return false; }
		return true;
	}

	void const *roomKey(Frame const *f, unsigned index)
	{
		return index < f->keys.size() ? f->keys[index] : nullptr;
	}

	bool hasRoom(Frame *f, void const *cell)
	{
		auto &scan = f->rooms;
		auto const it = f->ids.find(cell);
		if (!scan.ready || it == f->ids.end())
			return false;
		if (!scan.paths.empty() && scan.paths[it->second].empty())
		{
			++scan.bypassed;
			return false;
		}
		return true;
	}

	void roomOwner(Frame *f, void const *cell, void const *owner, Point c, float radius, float farZ, bool shell)
	{
		RoomScan &scan = f->rooms;
		auto const pos = f->ids.find(cell);
		if (!scan.ready || !owner || pos == f->ids.end())
			return;
		size_t const id = pos->second;
		auto &objects = scan.graph[id].objects;
		try
		{
			unsigned const group = shell ? 0u : (id == 0 ? 1u : 2u);
			auto const entry = scan.entries.emplace(owner, RoomEntry{id, objects.size(), group});
			if (!entry.second)
				return;
			// Shells and unreliable bounds follow cell reachability alone.
			Bounds bounds = {};
			if (!shell && radius > 0 && std::isfinite(radius) && std::isfinite(c.x) &&
				std::isfinite(c.y) && std::isfinite(c.z) && std::isfinite(farZ) && farZ > f->projection.nearZ)
			{
				entry.first->second.inView = worldCandidate(c, radius, f->projection, farZ);
				Point corners[8];
				for (unsigned i = 0; i < 8; ++i)
					corners[i] = {c.x + (i&1 ? radius : -radius), c.y + (i&2 ? radius : -radius),
						c.z + (i&4 ? radius : -radius)};
				entry.first->second.sideTest = c.z - radius > f->projection.nearZ && c.z - radius <= farZ;
				bounds = f->project(corners, 8);
				if (c.z - radius > farZ)
					bounds = {{2,2,3,3}, farZ};
				else if (!uncertain(bounds, f->projection.nearZ))
					bounds.rect = widenPortal(bounds.rect, 2, f->projection.viewportWidth, f->projection.viewportHeight);
			}
			scan.uncertain += !shell && uncertain(bounds, f->projection.nearZ);
			objects.push_back(bounds);
		}
		catch (...) { scan.ready = false; }
	}

	void finishRooms(Frame *f, bool truncated)
	{
		RoomScan &scan = f->rooms;
		scan.truncated = truncated;
		try
		{
			Candidates reached;
			if (scan.ready && (!scan.paths.empty() || query(scan.graph, 0, f->projection.nearZ,
				[](size_t, Rect, float) { return false; }, reached)))
			{
				for (auto &pair : scan.entries)
				{
					auto &e = pair.second;
					e.candidate = scan.paths.empty() ? reached[e.cell][e.slot] :
						inWindows(scan.paths[e.cell], scan.graph[e.cell].objects[e.slot], f->projection.nearZ);
					if (e.group != 0)
					{
						Bounds const &bounds = scan.graph[e.cell].objects[e.slot];
						e.decision = decideProp(truncated, uncertain(bounds, f->projection.nearZ), e.candidate, e.inView);
						++scan.decisions[static_cast<unsigned>(e.decision)].total;
						if (e.group == 1 && e.decision == PropDecision::Outside)
						{
							++scan.localOutside;
							auto const &v = f->projection;
							if (f->interior && prequeryEnabled() && e.sideTest && scan.candidateCount < 16 &&
								sameOutsideEdge(bounds.rect, bounds.rect, v.viewportWidth, v.viewportHeight))
								scan.candidates[scan.candidateCount++] = pair.first;
						}
					}
					++scan.groups[e.group].owners;
					scan.groups[e.group].candidates += e.candidate;
				}
				scan.valid = true;
			}
		}
		catch (...) { scan.valid = false; }
		f->snapshotEnd = tick();
	}

	void const *roomCandidate(Frame const *f, unsigned index)
	{
		return roomScanActive(f) && !f->rooms.truncated && f->rooms.selected < roomLimit() && index < f->rooms.candidateCount
			? f->rooms.candidates[index] : nullptr;
	}

	RoomAction roomQueryAction(Frame *f, void const *owner, void const *child, Point c, float radius)
	{
		if (!roomScanActive(f) || !prequeryEnabled() || f->rooms.truncated || f->rooms.selected >= roomLimit() ||
			!(radius > 0) || !std::isfinite(radius) || !std::isfinite(c.x) ||
			!std::isfinite(c.y) || !std::isfinite(c.z) || c.z - radius <= f->projection.nearZ)
			return RoomAction::Ignore;
		auto &scan = f->rooms;
		auto it = scan.entries.find(owner);
		if (it == scan.entries.end())
			return RoomAction::Ignore;
		auto &e = it->second;
		if (e.selected || e.group != 1 || e.decision != PropDecision::Outside || !e.sideTest)
			return RoomAction::Ignore;
		auto const &snapshot = scan.graph[e.cell].objects[e.slot];
		Point corners[8];
		for (unsigned i = 0; i < 8; ++i)
			corners[i] = {c.x + (i&1 ? radius : -radius), c.y + (i&2 ? radius : -radius),
				c.z + (i&4 ? radius : -radius)};
		Bounds const mesh = f->project(corners, 8);
		auto const &v = f->projection;
		if (uncertain(mesh, v.nearZ) || !sameOutsideEdge(snapshot.rect, mesh.rect, v.viewportWidth, v.viewportHeight))
			return RoomAction::Ignore;
		if (scan.visit)
		{
			if (roomSchedule.failed)
				scan.step = 1;
			if (!roomVisit.accept(scan.step, reinterpret_cast<UINT_PTR>(owner), reinterpret_cast<UINT_PTR>(child)))
			{
				++scan.unmatched;
				return RoomAction::Ignore;
			}
			scan.mask = roomVisit.mask;
			if (!scan.selected)
				scan.excluded = roomVisit.select(scan.step, roomSchedule.failed);
		}
		else
			scan.excluded = roomSchedule.selectMember(scan.selected, scan.excluded, GetTickCount());
		e.selected = true;
		++scan.selected;
		return scan.excluded ? RoomAction::Exclude : RoomAction::Control;
	}

	void roomQueryRestored(Frame *f, bool restored)
	{
		f->rooms.restored += unsigned(restored);
		if (!restored)
			roomSchedule.failed = true;
	}

	static void matchRoom(Frame &f, void const *cell, void const *owner)
	{
		auto &scan = f.rooms;
		auto it = scan.entries.find(owner);
		if (it == scan.entries.end())
			return;
		auto &e = it->second;
		if (e.selected && !e.selectedSeen)
		{
			e.selectedSeen = true;
			++scan.selectedSeen;
			roomSchedule.failed = true;
		}
		if (e.seen)
			return;
		scan.groups[e.group].report(f.keys[e.cell] == cell, e.candidate, e.seen, scan.mismatchedCell);
		scan.localReported += e.group == 1 && e.seen && e.decision == PropDecision::Outside;
		if (e.group != 0 && e.seen)
			++scan.decisions[static_cast<unsigned>(e.decision)].reported;
	}

	void const *nextCell(Frame *f)
	{
		if (f->walkMode == 2)
		{
			try
			{
				size_t source = 0;
				auto const result = f->valid ? advanceWalk(*f, source) : PortalWalk::Result::Invalid;
				if (result == PortalWalk::Result::NeedExits)
				{
					f->cursor = source + 1;
					return f->keys[source];
				}
				if (result == PortalWalk::Result::Invalid)
					f->valid = false;
			}
			catch (...) { f->valid = false; }
			if (!f->valid)
				pathHalted = true;
			f->snapshotEnd = tick();
			return nullptr;
		}
		while (f->valid && f->cursor < f->keys.size())
		{
			size_t const i = f->cursor++;
			if (f->depth[i] < 8)
				return f->keys[i];
		}
		f->snapshotEnd = tick();
		return nullptr;
	}

	void portal(Frame *f, void const *target, Point const *points, unsigned count, bool closed)
	{
		if (!f->valid)
			return;
		if (closed)
		{
			++f->closed;
			return;
		}
		if (!target || !f->cursor || ++f->open > 16384)
		{
			f->valid = false;
			return;
		}
		try
		{
			bool behind = false;
			Bounds b = f->project(points, count, &behind);
			static bool const enabled = hasMarker(L"visibility-room-guard.enabled");
			bool const guard = enabled && f->interior;
			auto const &v = f->projection;
			if (guard && behind)
			{
				float farthest = -FLT_MAX;
				for (unsigned i = 0; i < count; ++i)
					farthest = std::max(farthest, points[i].z);
				if (keepNearOpening(farthest, v.nearZ))
				{
					++f->keptNear;
					b = {}; // Uncertain opening retains the incoming window.
				}
			}
			Rect overlap;
			if (!uncertain(b, v.nearZ) && !intersect({-1,-1,1,1}, b.rect, overlap))
			{
				// Keep raw bounds for the strict replay. Apply the margin only once per query.
				if (guard && !behind && overlapsPaddedViewport(b.rect, v.viewportWidth, v.viewportHeight))
					++f->keptEdge;
				else
				{
					if (guard)
						f->rejectedDoors[target] |= behind ? 1u : 2u;
					return;
				}
			}
			size_t const src = f->cursor-1;
			size_t const dst = f->intern(target, f->depth[src]+1);
			f->cells[src].exits.push_back({dst, b, true});
		}
		catch (...) { f->valid = false; }
	}

	void reportCell(Frame *f, void const *cell)
	{
		try { f->reportedCells.push_back(cell); }
		catch (...) { f->valid = false; }
	}

	void reportObject(Frame *f, void const *cell, Matrix const &m, Point center, float radius, bool unbounded, bool hasWrite,
		char const *appearanceClass, void const *instance, bool skeletal, Matrix const *engine, Matrix const *notified, CellPose const *pose, void const *owner, bool visibilityParent)
	{
		if (!f->valid)
			return;
		if (f->rooms.valid && owner)
			matchRoom(*f, cell, owner);
		// Count each owner once, even when multiple detail children report it.
		if (f->worldValid && owner && cell == f->keys.front())
		{
			auto const entry = f->world.find(owner);
			if (entry != f->world.end())
			{
				f->worldMatched += entry->second.status == WorldStatus::Candidate;
				f->worldRejected += entry->second.status == WorldStatus::Outside;
				f->worldUnknownSeen += entry->second.status == WorldStatus::Uncertain;
				entry->second.status = WorldStatus::Matched;
			}
		}
		f->rooms.sourceOwner = owner;
		f->rooms.sourceBlock = unbounded ? RoomBlock::Unbounded : RoomBlock::Context;
		f->source = instance;
		f->staticEligible = false;
		if (++f->reported > 65536)
		{
			f->valid = false;
			return;
		}
		auto const it = f->ids.find(cell);
		if (it == f->ids.end())
		{
			++f->unknown;
			return;
		}
		if (!f->rooms.paths.empty() && f->rooms.paths[it->second].empty())
			++f->rooms.conflicts;
		if (hasWrite)
			++f->writes;
		auto projectBox = [&](Matrix const &matrix, bool *behind) {
			Point corners[8];
			for (int i = 0; i < 8; ++i)
				corners[i] = transform(matrix, {center.x + (i&1 ? radius : -radius),
					center.y + (i&2 ? radius : -radius), center.z + (i&4 ? radius : -radius)});
			return radius > 0 ? f->project(corners, 8, behind) : Bounds{};
		};
		bool behindNear = false;
		Bounds const b = projectBox(m, &behindNear);
		// dPVS explicitly ignores the test model on unbounded instances.
		if (unbounded)
		{
			++f->alwaysVisible;
			Rect overlap;
			if (!uncertain(b, f->projection.nearZ) && !intersect({-1,-1,1,1}, b.rect, overlap))
				++f->outside;
			return;
		}
		if (uncertain(b, f->projection.nearZ))
			++f->uncertainObjects;
		try
		{
			f->cells[it->second].objects.push_back(b);
			// Copy only the C++ class, never an asset name or instance address.
			std::string name(appearanceClass);
			if (name.compare(0, 6, "class ") == 0)
				name.erase(0, 6);
			for (char &ch : name)
				if (!((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9')))
					ch = '_';
			if (it->second != 0)
			{
				f->neighbors[it->second].push_back({&f->neighborClasses[name], behindNear, visibilityParent});
				return;
			}
			{
				Counts &counts = f->classes[name];
				bool const different = engine && differentTransform(m, *engine);
				if (engine)
					++counts.transforms;
				if (different)
					++counts.different;
				if (notified ? differentTransform(m, *notified) : different)
					++counts.adjustedDifferent;
				else if (different)
					++counts.scaleResolved;
				bool const worn = skeletal && pose && pose->worn;
				if (worn)
				{
					++f->worn;
					f->wornWithoutUpdates += !pose->receivesUpdates;
				}
				bool const retest = skeletal && notified && differentTransform(m, *notified);
				if (retest)
				{
					auto &s = f->poses;
					++s.mismatch;
					PoseDelta const delta = poseDelta(m, *notified);
					s.position += delta.position;
					s.rotation += delta.rotation;
					s.scale += delta.scale;
					s.invalid += delta.invalid;
					if (pose && !pose->sameCell)
						++s.otherCell;
					else if (pose && differentTransform(pose->stored, pose->expected))
					{
						++s.localMismatch;
						traceMismatch(*f, instance, owner, *pose);
						f->wornMismatch += worn;
						f->wornMismatchWithoutUpdates += worn && !pose->receivesUpdates;
						f->otherMismatchWithoutUpdates += !worn && !pose->receivesUpdates;
					}
					else if (pose)
						++s.localMatch;
				}
				bool engineInside = false;
				Rect clipped;
				if (notified && !uncertain(b, f->projection.nearZ) && !intersect({-1,-1,1,1}, b.rect, clipped))
				{
					Bounds const alt = projectBox(*notified, nullptr);
					engineInside = !uncertain(alt, f->projection.nearZ) && intersect({-1,-1,1,1}, alt.rect, clipped);
				}
				f->staticEligible = engine && notified && !different && !differentTransform(m, *notified)
					&& !skeletal && !hasWrite && !behindNear && !worn && !unbounded;
				if (f->rooms.valid)
					f->rooms.sourceBlock = f->staticEligible ? RoomBlock::Ready : hasWrite ? RoomBlock::Write :
						skeletal || worn ? RoomBlock::Skeletal : behindNear ? RoomBlock::Behind : RoomBlock::Pose;
				f->targets.push_back({&counts, skeletal, different, instance, worn, retest,
					retest ? projectBox(*notified, nullptr) : Bounds{}, behindNear, visibilityParent, engineInside, static_cast<unsigned>(f->meshes.size()), false});
			}
		}
		catch (...) { f->valid = false; }
	}

	bool requestTerrain(Frame *f, void const *cell)
	{
		if (!f->valid || cell != f->keys.front() || f->terrainAttempts >= 128 || f->triangles >= 32768)
			return false;
		++f->terrainAttempts;
		return true;
	}

	void occluder(Frame *f, void const *cell, Matrix const &m, void const *vertices,
		unsigned vertexCount, int const *indices, unsigned indexCount, bool terrain)
	{
		// Only explicit write meshes and sampled terrain from the camera cell may contribute depth.
		if (!f->valid || cell != f->keys.front())
			return;
		if (!vertexCount || !indexCount || indexCount%3 || vertexCount > 65536 ||
			indexCount > 3*(32768-f->triangles))
		{
			++f->skipped;
			return;
		}
		try
		{
			std::vector<float> xyzw(vertexCount*4);
			for (unsigned i = 0; i < vertexCount; ++i)
			{
				Point v;
				memcpy(&v, static_cast<char const *>(vertices)+i*sizeof(Point), sizeof(Point));
				Point const p = f->clip(transform(m, v));
				if (!std::isfinite(p.x) || !std::isfinite(p.y) || !std::isfinite(p.z) ||
					p.z <= f->projection.nearZ)
				{
					++f->skipped;
					return;
				}
				xyzw[4*i] = p.x;
				xyzw[4*i+1] = p.y;
				xyzw[4*i+3] = p.z;
			}
			for (unsigned i = 0; i < indexCount; ++i)
				if (unsigned(indices[i]) >= vertexCount)
				{
					++f->skipped;
					return;
				}
			if (!f->depthBuffer)
			{
				f->depthBuffer.reset(MOC::Create());
				if (!f->depthBuffer)
				{
					f->valid = false;
					return;
				}
				f->depthBuffer->SetResolution(width, height);
				f->depthBuffer->SetNearClipPlane(f->projection.nearZ);
				f->depthBuffer->ClearBuffer();
			}
			f->depthBuffer->RenderTriangles(xyzw.data(), reinterpret_cast<unsigned const *>(indices),
				indexCount/3, nullptr, MOC::BACKFACE_NONE);
			f->meshes.push_back({f->source, std::move(xyzw), std::vector<unsigned>(indices, indices+indexCount), terrain});
			f->triangles += indexCount/3;
			++f->submitted;
			if (terrain)
				++f->terrainMeshes;
		}
		catch (...) { f->valid = false; }
	}

	// Count hits using only terrain already submitted by other instances.
	template<size_t N>
	static unsigned countTerrainHits(Frame const &f, Target const &target, double const (&x)[N],
		double const (&y)[N], float nearest, bool *center, bool *early)
	{
		bool hit[N] = {};
		unsigned hits = 0;
		for (unsigned index = 0; index < f.meshes.size(); ++index)
		{
			Mesh const &mesh = f.meshes[index];
			if (!mesh.terrain || (target.instance && mesh.instance == target.instance))
				continue;
			auto vertex = [&](size_t i) { return mesh.vertices.data() + 4*mesh.indices[i]; };
			for (size_t i = 0; i < mesh.indices.size() && hits < N; i += 3)
				for (unsigned j = 0; j < N; ++j)
					if (!hit[j] && blocksRay(vertex(i), vertex(i+1), vertex(i+2), x[j], y[j], nearest))
					{
						hit[j] = true;
						++hits;
					}
			if (hits == N)
			{
				if (early)
					*early = availableAtReport(index, target.submittedAtReport);
				break;
			}
		}
		if (center)
			*center = hit[0];
		return hits;
	}

	static unsigned terrainHits(Frame const &f, Target const &target, Rect r, float nearest, bool &center, bool *early = nullptr)
	{
		double const x[] = {(r.left+r.right)*.5, r.left, r.right, r.left, r.right};
		double const y[] = {(r.bottom+r.top)*.5, r.bottom, r.bottom, r.top, r.top};
		return countTerrainHits(f, target, x, y, nearest, &center, early);
	}

	static unsigned extraTerrainHits(Frame const &f, Target const &target, Rect r, float nearest, bool *early = nullptr)
	{
		double x[extraPointCount()], y[extraPointCount()];
		unsigned n = 0;
		for (unsigned i = 0; i < 25; ++i)
			if (extraGridPoint(i % 5, i / 5))
			{
				x[n] = gridPosition(r.left, r.right, i % 5);
				y[n] = gridPosition(r.bottom, r.top, i / 5);
				++n;
			}
		return countTerrainHits(f, target, x, y, nearest, nullptr, early);
	}

	// Check only terrain from other instances. Limit extra work per sample.
	static void checkRay(Frame const &f, Target target, Rect r, float nearest, unsigned &budget, unsigned &expandedBudget,
		unsigned &gridBudget)
	{
		Counts &counts = *target.counts;
		unsigned const cost = 5 * f.triangles;
		// Independently sample the same expanded bounds and biased depth
		// used by the static guard. Keep the original ray budget separate.
		Rect expanded = r;
		float biased = nearest;
		if (target.instance && counts.expandedTests < 8 && expandedBudget >= cost &&
			expandForDepth(expanded, biased, f.projection.nearZ))
		{
			expandedBudget -= cost;
			++counts.expandedTests;
			bool early = false, middle = false;
			if (terrainHits(f, target, expanded, biased, middle, &early) == 5)
			{
				if (early)
					++counts.earlyBlocked;
				else
					++counts.lateBlocked;

				// Post-query comparison only. Never consume the live recheck budget.
				unsigned const gridCost = extraPointCount() * f.triangles;
				if (counts.diagnosticTests < 4 && gridBudget >= gridCost)
				{
					gridBudget -= gridCost;
					++counts.diagnosticTests;
					bool extraEarly = false;
					unsigned const hits = extraTerrainHits(f, target, expanded, biased, &extraEarly);
					switch (gridResult(early, extraEarly, hits == extraPointCount()))
					{
					case GridResult::Earlier: ++counts.diagnosticEarly; break;
					case GridResult::Later: ++counts.diagnosticLate; break;
					case GridResult::Gap: ++counts.diagnosticGaps; break;
					}
				}
			}
		}
		if (counts.rays >= 4 || budget < cost)
			return;
		budget -= cost;
		++counts.rays;
		bool center = false;
		unsigned const hits = terrainHits(f, target, r, nearest, center);
		counts.blocked += center;
		counts.cornersBlocked += hits - unsigned(center);
		counts.allBlocked += (hits == 5);
	}

	// Observe edge cases with the original submission-time terrain buffer.
	// No return value or live draw budget is shared with the static gate.
	static void inspectEdge(Frame &f, Bounds const &b, Rect expanded, float biased)
	{
		Target const &target = f.targets.back();
		auto const reason = classifyEdge(b.rect, target.behindNear, b.nearestW, biased, f.projection.nearZ);
		++f.edgeCases[static_cast<unsigned>(reason)];
		if (reason != EdgeCase::Partial && reason != EdgeCase::Padding)
			return;
		Rect clipped;
		if (!intersect({-1,-1,1,1}, expanded, clipped) ||
			f.depthBuffer->TestRect(clipped.left, clipped.bottom, clipped.right, clipped.top, biased) != MOC::OCCLUDED)
			return;
		++f.edgeHidden;
		if (f.edgeGrids)
			return;
		++f.edgeGrids;
		bool center = false;
		if (terrainHits(f, target, clipped, biased, center) == 5 &&
			extraTerrainHits(f, target, clipped, biased) == extraPointCount())
			++f.edgeCovered;
	}

	// Diagnostic only. No live counters, recheck budget or eligibility changes.
	void inspectMissingParent(Frame *f, void const *instance, bool levelZero, bool stableLevel,
		bool owned, bool sameCell, bool safeRoot)
	{
		if (!f || !f->valid)
			return;
		f->missingZero += levelZero;
		if (!stableLevel)
			return;
		++f->missingStable;
		if (!owned)
			return;
		++f->missingOwned;
		if (!sameCell)
			return;
		++f->missingCell;
		if (!safeRoot)
			return;
		++f->missingRoot;
		if (f->interior || !instance || f->source != instance || f->targets.empty() ||
			f->targets.back().instance != instance || f->targets.back().visibilityParent ||
			f->cells.front().objects.empty() || !f->staticEligible)
			return;
		++f->missingContext;
		if (!f->depthBuffer || !f->terrainMeshes || f->terrainMeshes != f->submitted)
			return;
		++f->missingTerrain;
		Bounds const &b = f->cells.front().objects.back();
		float nearest = b.nearestW;
		Rect r = b.rect;
		if (uncertain(b, f->projection.nearZ) || nearest < 64.f ||
			!expandForDepth(r, nearest, f->projection.nearZ))
			return;
		++f->missingTested;
		if (f->depthBuffer->TestRect(r.left,r.bottom,r.right,r.top,nearest) == MOC::OCCLUDED)
			++f->missingHidden;
	}

	MeshKind rejectParent(Frame *f, ParentReason reason, bool currentChild)
	{
		if (f && f->valid && reason < ParentReason::Count)
		{
			++f->rejectedParents[static_cast<unsigned>(reason)];
			f->currentRejected[static_cast<unsigned>(reason)] += currentChild;
		}
		return parentKind(reason);
	}

	bool roomScanActive(Frame const *f)
	{
		return f && f->valid && f->interior && f->rooms.valid;
	}

	bool skipRoomDraw(Frame *f, void const *instance, void const *owner, void const *cell, bool primary, bool children,
		RoomDetail detail)
	{
		if (!roomScanActive(f) || !owner || !instance ||
			instance != f->source || owner != f->rooms.sourceOwner || cell != f->keys.front())
			return false;
		auto &scan = f->rooms;
		auto it = scan.entries.find(owner);
		if (it == scan.entries.end())
			return false;
		RoomEntry &e = it->second;
		if (e.group != 1 || !e.seen || e.checked)
			return false;
		e.checked = true;
		++scan.checked;
		// Reject stale context, detail children, occluders, uncertain poses and
		// partial scans. The live mesh must be the current callback's own mesh.
		scan.localChecked += e.decision == PropDecision::Outside;
		bool const context = f->staticEligible && !f->targets.empty() &&
			f->targets.back().instance == instance && !f->cells.front().objects.empty();
		bool const complete = !scan.truncated && !scan.mismatchedCell;
		bool const bounds = e.sideTest && e.decision != PropDecision::Fallback;
		bool const parent = context && f->targets.back().visibilityParent;
		if (!primary)
		{
			// Diagnostic only. Count the verified parent as expected in this
			// hypothetical check, but never suppress a secondary submission.
			++scan.blocked[static_cast<unsigned>(RoomBlock::Secondary)];
			if (detail < RoomDetail::Count)
				++scan.detailCounts[static_cast<unsigned>(detail)];
			if (detail == RoomDetail::Current && parent &&
				roomCheck(true, children, complete, bounds, context, false, scan.sourceBlock) == RoomBlock::Ready)
			{
				++scan.detailEligible;
				scan.detailOutside += e.decision == PropDecision::Outside;
			}
			return false;
		}
		RoomBlock const reason = roomCheck(primary, children, complete, bounds, context, parent, scan.sourceBlock);
		bool const eligible = reason == RoomBlock::Ready;
		if (!eligible)
			++scan.blocked[static_cast<unsigned>(reason)];
		scan.eligible += eligible;
		if (!eligible || e.decision != PropDecision::Outside)
			return false;
		++scan.outside;
		auto const &snapshot = scan.graph[e.cell].objects[e.slot];
		auto const &live = f->cells.front().objects.back();
		auto const &v = f->projection;
		bool const commonEdge = !uncertain(snapshot, v.nearZ) && !uncertain(live, v.nearZ) &&
			sameOutsideEdge(snapshot.rect, live.rect, v.viewportWidth, v.viewportHeight);
		scan.confirmed += commonEdge;
		static bool previous = false;
		static DWORD last = 0;
		DWORD const now = GetTickCount();
		if (!roomTrialAllows(roomTrialEnabled(), e.decision, eligible, commonEdge, scan.skipped != 0 || scan.selected != 0, skipReady(previous, now-last)))
			return false;
		last = now;
		previous = true;
		++scan.skipped;
		return true;
	}

	bool skipStaticDraw(Frame *f, void const *instance, MeshKind kind)
	{
		if (!f || !f->valid || kind >= MeshKind::Count)
			return false;
		++f->meshKinds[static_cast<unsigned>(kind)];
		if (kind != MeshKind::Direct && kind != MeshKind::CurrentDetail)
			return false;
		if (f->interior || !instance || f->source != instance || f->targets.empty() ||
			f->targets.back().instance != instance || f->cells.front().objects.empty())
		{
			++f->meshContext;
			return false;
		}
		if (!f->staticEligible || !acceptsMesh(kind, f->targets.back().visibilityParent))
		{
			++f->meshGuard;
			return false;
		}
		f->staticEligible = false;
		++f->staticCandidates;
		if (!f->depthBuffer || !canTestStatic(f->staticSkipped, f->staticRechecks, f->terrainMeshes, f->submitted))
		{
			if (f->staticSkipped || f->staticRechecks >= 2)
				++f->meshBudget;
			else
				++f->meshTerrain;
			return false;
		}

		// Only a distant, fully onscreen target, checked against this query's
		// depth. Never cache a decision for the next frame or another camera.
		Bounds const &b = f->cells.front().objects.back();
		float nearest = b.nearestW;
		Rect r = b.rect;
		if (uncertain(b, f->projection.nearZ))
		{
			++f->meshBounds;
			++f->boundsUncertain;
			return false;
		}
		if (!expandForDepth(r, nearest, f->projection.nearZ))
		{
			++f->meshBounds;
			++f->boundsMargin;
			inspectEdge(*f, b, r, nearest);
			return false;
		}
		if (b.nearestW < 64.f)
		{
			// Diagnostic only. Near meshes always draw, even when fully covered.
			++f->meshBounds;
			bool const close = distanceBand(b.nearestW) == DistanceBand::Under32;
			++(close ? f->below32 : f->below64);
			if (f->depthBuffer->TestRect(r.left,r.bottom,r.right,r.top,nearest) == MOC::OCCLUDED)
				++(close ? f->hiddenBelow32 : f->hiddenBelow64);
			return false;
		}
		++f->staticTested;
		if (f->depthBuffer->TestRect(r.left,r.bottom,r.right,r.top,nearest) != MOC::OCCLUDED)
		{
			f->targets.back().staticVisible = true;
			if (f->depthBuffer->TestRect(b.rect.left,b.rect.bottom,b.rect.right,b.rect.top,b.nearestW) == MOC::OCCLUDED)
				++f->staticRawHidden;
			return false;
		}
		++f->staticRechecks;
		bool center = false;
		unsigned const hits = terrainHits(*f, f->targets.back(), r, nearest, center);
		if (hits != 5)
			return false;
		++f->gridTests;
		unsigned const extra = extraTerrainHits(*f, f->targets.back(), r, nearest);
		if (extra != extraPointCount())
			++f->gridKept;
		if (!allowStaticSkip(staticTrialEnabled(), hits, extra, b.nearestW))
			return false;
		// The existing per-sample gate still limits rechecks. Also rate-limit
		// successful omissions across samples, regardless of mesh identity.
		static bool previous = false;
		static DWORD lastSkip = 0;
		DWORD const now = GetTickCount();
		if (!skipReady(previous, now - lastSkip))
		{
			++f->cooldownKept;
			return false;
		}
		previous = true;
		lastSkip = now;
		++f->staticSkipped;
		return true;
	}

	struct PortalRetry
	{
		bool valid = false;
		unsigned cells = 0, objects = 0;
	};

	// Retry only the captured graph. Never widen object bounds or the viewport.
	static PortalRetry retryPortals(Frame const &f, Candidates const &baseline, int pixels, Candidates &retry, Windows *paths = nullptr)
	{
		PortalRetry result;
		auto const &v = f.projection;
		if (v.viewportWidth <= 0 || v.viewportHeight <= 0)
			return result;
		auto cells = f.cells;
		padOpenings(cells, v, pixels);
		if (!query(cells, 0, v.nearZ, [](size_t, Rect, float) { return false; }, retry, 4096, paths))
			return result;
		result.valid = true;
		for (auto key : f.reportedCells)
		{
			auto const it = f.ids.find(key);
			if (it != f.ids.end() && !baseline[it->second].back() && retry[it->second].back())
				++result.cells;
		}
		for (size_t i = 1; i < baseline.size(); ++i)
			for (size_t j = 0; j+1 < baseline[i].size(); ++j)
				if (!baseline[i][j] && retry[i][j])
					++result.objects;
		return result;
	}

	struct WorldBuffer
	{
		Frame &frame;
		bool hidden(Bounds const &b) const
		{
			Rect const &r = b.rect;
			return frame.depthBuffer->TestRect(r.left, r.bottom, r.right, r.top, b.nearestW) == MOC::OCCLUDED;
		}

		void rebuild(bool terrain) const
		{
			frame.depthBuffer->ClearBuffer();
			for (Mesh const &mesh : frame.meshes)
				if (mesh.terrain == terrain)
					frame.depthBuffer->RenderTriangles(mesh.vertices.data(), mesh.indices.data(),
						static_cast<int>(mesh.indices.size()/3), nullptr, MOC::BACKFACE_NONE);
		}
	};

	static void compareWorldDepth(Frame &f)
	{
		if (!f.worldValid || f.worldInside == f.worldMatched)
			return;
		// A same-cell owner reported by the renderer has already transitioned
		// to Matched, including owners that supplied depth geometry.
		std::vector<DepthCandidate> items;
		items.reserve(f.worldInside - f.worldMatched);
		for (auto const &pair : f.world)
		{
			auto const &item = pair.second;
			if (item.status != WorldStatus::Candidate)
				continue;
			Point corners[8];
			float const r = item.radius;
			for (unsigned i = 0; i < 8; ++i)
				corners[i] = {item.center.x + (i&1 ? r : -r), item.center.y + (i&2 ? r : -r),
					item.center.z + (i&4 ? r : -r)};
			Bounds b = f.project(corners, 8);
			if (uncertain(b, f.projection.nearZ) || !expandForDepth(b.rect, b.nearestW, f.projection.nearZ))
				++f.worldGuarded;
			else if (!f.depthBuffer || !f.submitted)
				++f.worldNoDepth;
			else
				items.push_back({b, Coverage::Clear});
		}
		WorldBuffer buffer{f};
		classifyDepth(items.data(), items.size(), f.terrainMeshes != 0, f.submitted > f.terrainMeshes, buffer);
		for (auto const &item : items)
			++f.coverage[static_cast<unsigned>(item.coverage)];
	}

	void finish(Frame *raw)
	{
		std::unique_ptr<Frame> f(raw);
		if (!f)
			return;
		Clock const comparisonStart = tick();
		PortalRetry narrow, wide;
		unsigned missingCellKeys = 0;
		unsigned marginKept = 0, skeletalKept = 0;
		unsigned portalMiss = 0, depthMiss = 0, cellMiss = 0, tested = 0;
		try
		{
			std::vector<Replay> replays;
			unsigned rayBudget = 327680, expandedBudget = 327680, gridBudget = 655360;
			// An unbounded sentinel records portal reachability independently of objects.
			for (auto &cell : f->cells)
				cell.objects.push_back({});
			Candidates baseline, reached;
			auto clear = [](size_t, Rect, float) { return false; };
			f->valid = f->valid && query(f->cells, 0, f->projection.nearZ, clear, baseline);
			if (f->valid)
			{
				// Use the padded traversal for comparisons only. Retain strict
				// reachability to count recoveries on this same snapshot.
				Windows replay;
				narrow = retryPortals(*f, baseline, 2, reached, f->rooms.reused ? &replay : nullptr);
				f->valid = narrow.valid;
				if (f->rooms.reused)
				{
					f->rooms.verified = narrow.valid && replay == f->rooms.paths;
					if (!f->rooms.verified)
						++f->rooms.conflicts;
				}
			}
			if (f->valid)
			{
				for (void const *cell : f->reportedCells)
				{
					auto const it = f->ids.find(cell);
					if (it == f->ids.end())
					{
						++missingCellKeys;
						auto const door = f->rejectedDoors.find(cell);
						if (door != f->rejectedDoors.end())
						{
							f->missingBack += door->second == 1;
							f->missingSide += door->second == 2;
						}
					}
					if (!f->rooms.paths.empty() && (it == f->ids.end() || f->rooms.paths[it->second].empty()))
						++f->rooms.conflicts;
					if (it == f->ids.end() || !reached[it->second].back())
						++cellMiss;
				}
				// Compare the pre-query windows with the independent callback replay.
				for (size_t i = 0; i < f->rooms.paths.size(); ++i)
					if (f->rooms.paths[i].empty() == reached[i].back())
						++f->rooms.conflicts;
				for (size_t i = 0; i < reached.size(); ++i)
					for (size_t j = 0; j+1 < reached[i].size(); ++j)
					{
						if (!reached[i][j])
						{
							++portalMiss;
							if (i != 0)
							{
								++f->otherCellMiss;
								Neighbor const &item = f->neighbors.at(i).at(j);
								auto const reason = classifyNeighbor(reached[i].back(), f->cells[i].objects[j].rect,
									item.behindNear, f->projection.viewportWidth, f->projection.viewportHeight);
								++item.counts->reasons[static_cast<unsigned>(reason)];
								item.counts->parent += item.parent;
								continue;
							}
							Target const &miss = f->targets.at(j);
							++miss.counts->screenMiss;
							f->parentMiss += miss.visibilityParent;
							f->engineInside += miss.engineInside;
							switch (retryScreen(f->cells[i].objects[j].rect, miss.behindNear,
								f->projection.viewportWidth, f->projection.viewportHeight))
							{
							case ScreenResult::BehindNear: ++f->nearMiss; break;
							case ScreenResult::Margin: ++f->edgeKept; ++miss.counts->screenKept; break;
							case ScreenResult::Outside: ++f->beyondEdge; break;
							}
							continue;
						}
						Bounds const &b = f->cells[i].objects[j];
						Rect r;
						if (i != 0 || !f->depthBuffer || uncertain(b, f->projection.nearZ) ||
							!intersect({-1,-1,1,1}, b.rect, r))
							continue;
						++tested;
						Target const target = f->targets.at(j);
						Counts &counts = *target.counts;
						++counts.tested;
						bool const hidden = f->depthBuffer->TestRect(r.left,r.bottom,r.right,r.top,b.nearestW) == MOC::OCCLUDED;
						// Compare the same expanded rectangle against the completed
						// depth buffer before any contributor-removal replays.
						if (target.staticVisible && occludedWithMargin(*f->depthBuffer, b.rect, b.nearestW, f->projection.nearZ))
						{
							if (f->submitted == f->terrainMeshes)
								++f->staticLateHidden;
							else
								++f->staticLateMixed;
						}
						if (target.worn)
						{
							++f->wornTested;
							f->wornHidden += hidden;
						}
						if (target.retest)
						{
							auto &s = f->poses;
							++s.tested;
							s.hidden += hidden;
							Bounds const &alt = target.alternate;
							Rect clipped;
							if (!uncertain(alt, f->projection.nearZ) && intersect({-1,-1,1,1}, alt.rect, clipped))
							{
								++s.retested;
								bool const second = f->depthBuffer->TestRect(clipped.left, clipped.bottom,
									clipped.right, clipped.top, alt.nearestW) == MOC::OCCLUDED;
								s.cleared += hidden && !second;
								s.newlyHidden += !hidden && second;
							}
						}
						if (!hidden)
							continue;
						++depthMiss;
						++counts.missed;
						// Preserve the original decision and replay statistics for comparison.
						if (!occludedWithMargin(*f->depthBuffer, r, b.nearestW, f->projection.nearZ))
						{
							++counts.marginKept;
							++marginKept;
						}
						else if (target.skeletal)
						{
							++counts.skeletalKept;
							++skeletalKept;
						}
						else
						{
							++counts.remaining;
							if (target.different)
								++counts.differentMiss;
							checkRay(*f, target, r, b.nearestW, rayBudget, expandedBudget, gridBudget);
						}
						for (Mesh const &mesh : f->meshes)
							if (target.instance && mesh.instance == target.instance)
							{
								++counts.contributor;
								if (replays.size() < 4)
									replays.push_back({target, r, b.nearestW});
								else
									++counts.unchecked;
								break;
							}
					}

				if (cellMiss > missingCellKeys || f->otherCellMiss)
				{
					Candidates diagnostic;
					wide = retryPortals(*f, reached, 8, diagnostic);
				}

				// Last consumer of the complete buffer. Contributor replays
				// below always start by clearing it.
				compareWorldDepth(*f);

				// The primary pass is complete. Reuse the buffer, omitting all
				// triangles supplied by the instance under investigation.
				for (Replay const &test : replays)
				{
					f->depthBuffer->ClearBuffer();
					for (Mesh const &mesh : f->meshes)
						if (mesh.instance != test.target.instance)
							f->depthBuffer->RenderTriangles(mesh.vertices.data(), mesh.indices.data(),
								static_cast<int>(mesh.indices.size()/3), nullptr, MOC::BACKFACE_NONE);
					Rect const &r = test.rect;
					if (f->depthBuffer->TestRect(r.left,r.bottom,r.right,r.top,test.nearest) != MOC::OCCLUDED)
						++test.target.counts->cleared;
				}
			}
		}
		catch (...) { f->valid = false; }
		if (f->walkMode && f->unknown)
			f->rooms.conflicts += f->unknown;
		if ((f->walkMode || !f->rooms.paths.empty()) && (f->rooms.conflicts || !f->valid || !f->rooms.valid))
			pathHalted = true;
		Clock frequency;
		QueryPerformanceFrequency(&frequency);
		double const ms = 1000.0 / frequency.QuadPart;
		double const snapshot = (f->snapshotEnd.QuadPart - f->started.QuadPart)*ms;
		double const compare = (tick().QuadPart - comparisonStart.QuadPart)*ms;
		static unsigned dropped = 0;
		// Allow the capture reader to coexist with the single render-thread writer.
		FILE *file = _wfsopen(logPath, L"ab", _SH_DENYWR);
		if (!file)
		{
			++dropped;
			roomVisit.next = 1;
			return;
		}
		if (fseek(file, 0, SEEK_END) == 0 && ftell(file) == 0)
			fprintf(file, "utc,valid,interior,cells,open,closed,cell_reports,cell_misses,visible_reports,unmapped,uncertain,portal_or_frustum_misses,meshes,skipped,triangles,depth_tests,depth_misses,snapshot_ms,compare_ms,unbounded,unbounded_outside,write_models,terrain_attempts,terrain_meshes,margin_kept,skeletal_kept,conservative_misses,pose_mismatch,pose_position,pose_rotation,pose_scale,pose_invalid,pose_other_cell,pose_local_match,pose_local_mismatch,pose_tested,pose_hidden,pose_retested,pose_cleared,pose_newly_hidden,write_missing,write_registration,write_cell,write_transform,write_other_owner,write_attached,write_secondary,write_during_sample,write_matches_stored,write_matches_expected,worn,worn_no_updates,worn_mismatch,worn_mismatch_no_updates,other_mismatch_no_updates,worn_tested,worn_hidden,aux_enabled,aux_created,aux_unworn,aux_in_world,viewport_w,viewport_h,other_cell_misses,behind_near,edge_kept,beyond_edge,screen_parent,screen_engine_inside,guarded_misses,world_valid,world_total,world_scanned,world_owners,world_inside,world_uncertain,world_matched,world_rejected_seen,world_uncertain_seen,extra_guarded,extra_no_depth,extra_clear,extra_terrain,extra_geometry,extra_either,extra_combined,room_valid,room_truncated,room_uncertain,room_cell_mismatch,room_shell_owners,room_shell_candidates,room_shell_matched,room_shell_rejected_seen,room_local_owners,room_local_candidates,room_local_matched,room_local_rejected_seen,room_neighbor_owners,room_neighbor_candidates,room_neighbor_matched,room_neighbor_rejected_seen,room_prop_keep,room_prop_keep_seen,room_prop_fallback,room_prop_fallback_seen,room_prop_portal_only,room_prop_portal_only_seen,room_prop_outside,room_prop_outside_seen,room_trial_enabled,room_trial_checked,room_trial_eligible,room_trial_outside,room_trial_confirmed,room_trial_skipped,room_local_outside,room_local_outside_reported,room_local_outside_checked,room_block_secondary,room_block_children,room_block_scan,room_block_bounds,room_block_context,room_block_parent,room_block_unbounded,room_block_write,room_block_skeletal,room_block_behind,room_block_pose,room_detail_other,room_detail_changing,room_detail_unlinked,room_detail_writer,room_detail_unsafe,room_detail_current,room_detail_eligible,room_detail_outside,room_pre_enabled,room_pre_candidates,room_pre_control,room_pre_excluded,room_pre_restored,room_pre_seen,room_pre_limit,room_pre_halted,room_pre_visit,room_pre_step,room_pre_mask,room_pre_unmatched,room_pre_burst,room_pre_frame,room_pre_length,room_pre_continuous,room_pre_interval_us,room_path_cells,room_path_clipped,room_path_bypassed,room_path_conflicts,room_path_halted,room_walk_mode,room_walk_expanded,room_walk_reused,room_walk_verified,room_guard_near,room_guard_edge,room_guard_back,room_guard_side,room_guard_other,capture_dropped,lod_parent_first,lod_zero_linked,lod_zero_missing,static_enabled,static_candidates,static_tested,static_rechecks,static_skipped,grid_tests,grid_kept,cooldown_kept,sample_interval_ms,mesh_direct,mesh_detail,mesh_fade,mesh_nonstatic,mesh_attached,mesh_portal,mesh_moving,mesh_children,mesh_template,mesh_other_detail,mesh_controller,mesh_uninitialized,mesh_missing_history,mesh_recent_write,mesh_pose_changed,mesh_nonclient,mesh_awaiting_repeat,mesh_detail_parent,mesh_detail_write,mesh_detail_level,parent_missing,parent_no_root,parent_other_root,parent_cell,parent_nested,parent_writer,parent_unbounded,current_parent_missing,current_parent_no_root,current_parent_other_root,current_parent_cell,current_parent_nested,current_parent_writer,current_parent_unbounded,missing_level_zero,missing_stable,missing_owned,missing_same_cell,missing_safe_root,missing_context,missing_terrain,missing_tested,missing_hidden,uncached_seen,uncached_stable,cached_stable,mesh_context,mesh_guard,mesh_budget,mesh_terrain,mesh_bounds,bounds_uncertain,bounds_margin,bounds_under32,bounds_32_to_64,hidden_under32,hidden_32_to_64,static_raw_hidden,static_late_terrain,static_late_mixed,edge_near_plane,edge_offscreen,edge_close,edge_partial,edge_padding,edge_hidden,edge_grids,edge_covered,cell_not_captured,pad2_valid,pad2_cells_kept,pad2_objects_kept,pad8_valid,pad8_cells,pad8_objects,neighbor_classes,screen_classes,terrain_timing,diagnostic_grid,by_class\n");
		SYSTEMTIME t;
		GetSystemTime(&t);
		fprintf(file, "%04u-%02u-%02uT%02u:%02u:%02u.%03uZ,%d,%d,%zu,%u,%u,%zu,%u,%u,%u,%u,%u,%u,%u,%u,%u,%u,%.3f,%.3f,%u,%u,%u,%u,%u,",
			t.wYear,t.wMonth,t.wDay,t.wHour,t.wMinute,t.wSecond,t.wMilliseconds,int(f->valid),int(f->interior),
			f->cells.size(),f->open,f->closed,f->reportedCells.size(),cellMiss,
			f->reported,f->unknown,f->uncertainObjects,portalMiss,f->submitted,f->skipped,
			f->triangles,tested,depthMiss,snapshot,compare,
			f->alwaysVisible,f->outside,f->writes,f->terrainAttempts,f->terrainMeshes);
		fprintf(file, "%u,%u,%u,", marginKept, skeletalKept, depthMiss - marginKept - skeletalKept);
		auto const &s = f->poses;
		fprintf(file, "%u,%u,%u,%u,%u,%u,%u,%u,%u,%u,%u,%u,%u,", s.mismatch,
			s.position,s.rotation,s.scale,s.invalid,s.otherCell,s.localMatch,s.localMismatch,
			s.tested,s.hidden,s.retested,s.cleared,s.newlyHidden);
		auto const &w = f->writesAtMismatch;
		fprintf(file, "%u,%u,%u,%u,%u,%u,%u,%u,%u,%u,", w.missing,w.registration,w.cell,w.transform,
			w.otherOwner,w.attached,w.secondary,w.during,w.stored,w.expected);
		fprintf(file, "%u,%u,%u,%u,%u,%u,%u,", f->worn,f->wornWithoutUpdates,f->wornMismatch,
			f->wornMismatchWithoutUpdates,f->otherMismatchWithoutUpdates,f->wornTested,f->wornHidden);
		fprintf(file, "%d,%ld,%ld,%ld,", int(useAuxiliaryWearables()),
			InterlockedCompareExchange(&auxiliaryCount,0,0), InterlockedCompareExchange(&auxiliaryUnworn,0,0),
			InterlockedCompareExchange(&auxiliaryWorld,0,0));
		fprintf(file, "%d,%d,%u,%u,%u,%u,%u,%u,%u,", f->projection.viewportWidth, f->projection.viewportHeight,
			f->otherCellMiss, f->nearMiss, f->edgeKept, f->beyondEdge, f->parentMiss, f->engineInside,
			portalMiss - f->edgeKept);
		fprintf(file, "%d,%d,%d,%zu,%u,%u,%u,%u,%u,", int(f->worldValid), f->worldTotal, f->worldScanned,
			f->world.size(), f->worldInside, f->worldUnknown, f->worldMatched, f->worldRejected, f->worldUnknownSeen);
		fprintf(file, "%u,%u,", f->worldGuarded, f->worldNoDepth);
		for (unsigned value : f->coverage)
			fprintf(file, "%u,", value);
		fprintf(file, "%d,%d,%u,%u,", int(f->rooms.valid), int(f->rooms.truncated),
			f->rooms.uncertain, f->rooms.mismatchedCell);
		for (auto const &group : f->rooms.groups)
			fprintf(file, "%u,%u,%u,%u,", group.owners, group.candidates, group.matched, group.rejectedSeen);
		for (auto const &decision : f->rooms.decisions)
			fprintf(file, "%u,%u,", decision.total, decision.reported);
		fprintf(file, "%d,%u,%u,%u,%u,%u,", int(roomTrialEnabled()), f->rooms.checked, f->rooms.eligible,
			f->rooms.outside, f->rooms.confirmed, f->rooms.skipped);
		fprintf(file, "%u,%u,%u,", f->rooms.localOutside, f->rooms.localReported, f->rooms.localChecked);
		for (unsigned count : f->rooms.blocked)
			fprintf(file, "%u,", count);
		for (unsigned count : f->rooms.detailCounts)
			fprintf(file, "%u,", count);
		fprintf(file, "%u,%u,", f->rooms.detailEligible, f->rooms.detailOutside);
		auto const &pre = f->rooms;
		fprintf(file, "%d,%u,%u,%u,%u,%u,%u,%d,%u,%u,%u,%u,%d,%u,%u,%d,%.0f,", int(prequeryEnabled()), pre.candidateCount,
			pre.excluded ? 0u : pre.selected, pre.excluded ? pre.selected : 0u, pre.restored, pre.selectedSeen,
			roomLimit(), int(roomSchedule.failed), pre.visit, pre.selected ? pre.step : 0u, pre.mask, pre.unmatched,
			int(pre.burst), pre.frameNumber, pre.length, int(pre.continuous), pre.frameTicks * ms * 1000.0);
		fprintf(file, "%u,%u,%u,%u,%d,", static_cast<unsigned>(pre.paths.size()), pre.clipped,
			pre.bypassed, pre.conflicts, int(pathHalted));
		fprintf(file, "%u,%u,%d,%d,", f->walkMode, f->walk.expanded, int(pre.reused), int(pre.verified));
		fprintf(file, "%u,%u,%u,%u,%u,%u,", f->keptNear, f->keptEdge, f->missingBack, f->missingSide,
			missingCellKeys - f->missingBack - f->missingSide, dropped);
		fprintf(file, "%d,%ld,%ld,", int(parentFirstEnabled()),
			InterlockedCompareExchange(&zeroLinked,0,0), InterlockedCompareExchange(&zeroMissing,0,0));
		fprintf(file, "%d,%u,%u,%u,%u,", int(staticTrialEnabled()), f->staticCandidates,
			f->staticTested,f->staticRechecks,f->staticSkipped);
		fprintf(file, "%u,%u,%u,%u,", f->gridTests, f->gridKept, f->cooldownKept, sampleIntervalMs(staticTrialEnabled()));
		static_assert(static_cast<unsigned>(MeshKind::Count) == 20, "Update CSV header for new kinds");
		for (unsigned value : f->meshKinds)
			fprintf(file, "%u,", value);
		static_assert(static_cast<unsigned>(ParentReason::Count) == 7, "Update parent CSV");
		for (unsigned value : f->rejectedParents)
			fprintf(file, "%u,", value);
		for (unsigned value : f->currentRejected)
			fprintf(file, "%u,", value);
		fprintf(file, "%u,%u,%u,%u,%u,%u,%u,%u,%u,", f->missingZero, f->missingStable, f->missingOwned,
			f->missingCell, f->missingRoot, f->missingContext, f->missingTerrain, f->missingTested, f->missingHidden);
		fprintf(file, "%u,%u,", f->uncachedSeen, f->uncachedStable);
		fprintf(file, "%u,%u,%u,%u,%u,%u,", f->cachedStable, f->meshContext, f->meshGuard, f->meshBudget, f->meshTerrain, f->meshBounds);
		fprintf(file, "%u,%u,%u,%u,%u,%u,%u,%u,%u,", f->boundsUncertain, f->boundsMargin,
			f->below32, f->below64, f->hiddenBelow32, f->hiddenBelow64,
			f->staticRawHidden, f->staticLateHidden, f->staticLateMixed);
		static_assert(static_cast<unsigned>(EdgeCase::Count) == 5, "Update edge CSV");
		for (unsigned value : f->edgeCases)
			fprintf(file, "%u,", value);
		fprintf(file, "%u,%u,%u,", f->edgeHidden, f->edgeGrids, f->edgeCovered);
		fprintf(file, "%u,%d,%u,%u,%d,%u,%u,", missingCellKeys,
			int(narrow.valid), narrow.cells, narrow.objects, int(wide.valid), wide.cells, wide.objects);
		bool first = true;
		static_assert(static_cast<unsigned>(NeighborMiss::Count) == 5, "Update neighbor CSV");
		for (auto const &entry : f->neighborClasses)
		{
			auto const &n = entry.second;
			if (std::any_of(n.reasons, n.reasons + 5, [](unsigned v) { return v != 0; }))
			{
				fprintf(file, "%s%s=", first ? "" : "|", entry.first.c_str());
				for (unsigned value : n.reasons)
					fprintf(file, "%u:", value);
				fprintf(file, "%u", n.parent);
				first = false;
			}
		}
		fputc(',', file);
		first = true;
		for (auto const &entry : f->classes)
			if (entry.second.screenMiss)
			{
				fprintf(file, "%s%s=%u:%u", first ? "" : "|", entry.first.c_str(),
					entry.second.screenMiss, entry.second.screenKept);
				first = false;
			}
		fputc(',', file);
		first = true;
		for (auto const &entry : f->classes)
		{
			Counts const &n = entry.second;
			if (n.remaining)
			{
				fprintf(file, "%s%s=%u:%u:%u:%u", first ? "" : "|", entry.first.c_str(),
					n.expandedTests, n.earlyBlocked, n.lateBlocked, n.remaining - n.expandedTests);
				first = false;
			}
		}
		fputc(',', file);
		first = true;
		for (auto const &entry : f->classes)
		{
			Counts const &n = entry.second;
			unsigned const eligible = n.earlyBlocked + n.lateBlocked;
			if (eligible)
			{
				fprintf(file, "%s%s=%u:%u:%u:%u", first ? "" : "|", entry.first.c_str(),
					n.diagnosticEarly, n.diagnosticLate, n.diagnosticGaps, eligible - n.diagnosticTests);
				first = false;
			}
		}
		fputc(',', file);
		first = true;
		for (auto const &entry : f->classes)
		{
			Counts const &n = entry.second;
			if (n.tested || n.transforms)
			{
				fprintf(file, "%s%s=%u:%u:%u:%u:%u:%u:%u:%u:%u:%u:%u:%u:%u:%u:%u:%u:%u", first ? "" : "|", entry.first.c_str(),
					n.tested, n.missed, n.contributor, n.cleared, n.unchecked,
					n.marginKept, n.skeletalKept, n.remaining,
					n.transforms, n.different, n.differentMiss, n.rays, n.blocked,
					n.adjustedDifferent, n.scaleResolved, n.cornersBlocked, n.allBlocked);
				first = false;
			}
		}
		fputc('\n', file);
		bool const failed = ferror(file) != 0;
		if (fclose(file) || failed)
		{
			++dropped;
			roomVisit.next = 1;
		}
		else
			dropped = 0;
	}
}
