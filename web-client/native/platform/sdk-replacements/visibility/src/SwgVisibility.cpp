// SwgVisibility.cpp: SWG wasm64 port, open visibility backend.
//
// The query follows NativeScene.cpp by Russ Andrews, SWG-Source client-tools, feature/win32-release-candidate ba8a0ed3
// (98cdca11 scene and portal walk, 9db96b2c window clipping and reachable doors, f70f69bb camera-cell occlusion).
// It delivers the results as the event sequence that the engine's RenderWorldCommander already handles.
// Differences from NativeScene:
//   - reads the registered portal meshes and cells, so it needs no engine header;
//   - tests bounding boxes, not only their spheres, against windows, regions and occluders;
//   - a doorway behind an occluder of the camera's cell is not entered;
//   - a building that is an occluder itself can be hidden by other buildings (its own proxy lies inside its own box).
#include "SwgVisibility.h"
#include "PortalWalk.h"
#include "DepthTiles.h"
#include <map>
#if defined(PLATFORM_WASM)
#ifndef DLLEXPORT
#define DLLEXPORT
#endif
#include "sharedDebug/Profiler.h"   // part times for tests (SwgPerfParts.h)
// One cell's test, compared with the frame before: the cell counts every change of its members (packed.clock).
#define VISIBILITY_ITEM(which,cell) SwgPerf::Item item(SwgPerf::ItemVisibility,reinterpret_cast<char const *>(&(cell))+(which),SwgPerf::Culling); item.inputs([&](SwgPerf::Hash &h) { h << (cell).packed.serial << (cell).packed.clock; })
#else
#define PROFILER_AUTO_BLOCK_DEFINE(a)
#define VISIBILITY_ITEM(which,cell)
#endif
static inline void oneThread(char const *) {}

namespace DPVS
{
	SphereModel *SphereModel::create(Vector3 const &c, float r)
	{
		SphereModel *m = new SphereModel;
		Vector3 const lo = {{c.v[0]-r,c.v[1]-r,c.v[2]-r}}, hi = {{c.v[0]+r,c.v[1]+r,c.v[2]+r}};
		m->box(lo,hi);
		m->radius = r;
		m->isSphere = true;
		return m;
	}
	OBBModel *OBBModel::create(Vector3 const &low, Vector3 const &high) { OBBModel *m = new OBBModel; m->box(low,high); return m; }
	MeshModel *MeshModel::create(Vector3 const *vertices, Vector3i const *triangles, int n, int t, bool clockwise)
	{
		MeshModel *m = new MeshModel;
		m->clockwise = clockwise;
		if (!vertices || n <= 0) return m;
		oneThread("mesh");
		Vector3 lo = vertices[0], hi = lo;
		for (int k = 1; k < n; ++k)
			for (int i = 0; i < 3; ++i) { lo.v[i] = (std::min)(lo.v[i],vertices[k].v[i]); hi.v[i] = (std::max)(hi.v[i],vertices[k].v[i]); }
		m->box(lo,hi);
		m->points.assign(vertices,vertices+n);
		if (!triangles || t <= 0) return m;
		for (int k = 0; k < t; ++k)
			for (int i = 0; i < 3; ++i) if (unsigned(triangles[k].v[i]) >= unsigned(n)) return m;
		m->faces.assign(triangles,triangles+t);
		// Points at the same place count as one, so faces with separate corners still join.
		struct Less { bool operator()(Vector3 const &a, Vector3 const &b) const { for (int i = 0; i < 3; ++i) if (a.v[i] != b.v[i]) return a.v[i] < b.v[i]; return false; } };
		std::map<Vector3,int,Less> places; std::vector<int> place(n);
		for (int k = 0; k < n; ++k) { for (int i = 0; i < 3; ++i) if (!Visibility::finiteValue(vertices[k].v[i])) { m->faces.clear(); return m; } place[k] = places.insert(std::make_pair(vertices[k],int(places.size()))).first->second; }
		std::vector<int> across(3*size_t(t),-1);        // the matching edge of the neighbour face
		std::multimap<std::pair<int,int>,int> waiting;
		for (int k = 0; k < 3*t; ++k)
		{
			int const a = place[triangles[k/3].v[k%3]], b = place[triangles[k/3].v[(k%3+1)%3]];
			std::multimap<std::pair<int,int>,int>::iterator w = waiting.find(std::make_pair(b,a));
			if (w == waiting.end()) waiting.insert(std::make_pair(std::make_pair(a,b),k));
			else { across[k] = w->second; across[w->second] = k; waiting.erase(w); }
		}
		std::vector<int> owner(3*size_t(t),-1);         // face edge -> polygon
		std::vector<int> edges;                         // polygon edge -> face edge, four per polygon
		std::vector<char> used(size_t(t),0);
		for (int k = 0; k < t; ++k)
		{
			if (used[k]) continue;
			used[k] = 1;
			Model::Polygon p = {3,{triangles[k].v[0],triangles[k].v[1],triangles[k].v[2],0},{-1,-1,-1,-1}};
			int e[4] = {3*k,3*k+1,3*k+2,-1};
			for (int i = 0; i < 3 && p.n == 3; ++i)
			{
				int const o = across[3*k+i];
				if (o < 0 || used[o/3]) continue;
				Vector3i const &f = triangles[o/3];
				int const q[4] = {triangles[k].v[i],f.v[(o%3+2)%3],triangles[k].v[(i+1)%3],triangles[k].v[(i+2)%3]};
				double n[4][3], size[4]; bool flat = true;
				for (int c = 0; c < 4; ++c)
				{
					Vector3 const &A = vertices[q[c]], &B = vertices[q[(c+1)%4]], &C = vertices[q[(c+2)%4]];
					double const u[3] = {double(B.v[0])-A.v[0],double(B.v[1])-A.v[1],double(B.v[2])-A.v[2]}, w[3] = {double(C.v[0])-B.v[0],double(C.v[1])-B.v[1],double(C.v[2])-B.v[2]};
					n[c][0] = u[1]*w[2]-u[2]*w[1]; n[c][1] = u[2]*w[0]-u[0]*w[2]; n[c][2] = u[0]*w[1]-u[1]*w[0];
					size[c] = std::sqrt(n[c][0]*n[c][0]+n[c][1]*n[c][1]+n[c][2]*n[c][2]);
					flat = flat && size[c] > 1e-6 && n[c][0]*n[0][0]+n[c][1]*n[0][1]+n[c][2]*n[0][2] > (1-1e-9)*size[c]*size[0];
				}
				if (!flat) continue;
				used[o/3] = 1; p.n = 4;
				for (int c = 0; c < 4; ++c) p.v[c] = q[c];
				e[0] = o/3*3+(o%3+1)%3; e[1] = o/3*3+(o%3+2)%3; e[2] = 3*k+(i+1)%3; e[3] = 3*k+(i+2)%3;
			}
			for (int i = 0; i < 4; ++i) { edges.push_back(e[i]); if (e[i] >= 0) owner[e[i]] = int(m->polygons.size()); }
			m->polygons.push_back(p);
		}
		for (size_t k = 0; k < edges.size(); ++k) if (edges[k] >= 0 && across[edges[k]] >= 0) m->polygons[k/4].next[k%4] = owner[across[edges[k]]];
		return m;
	}

	Cell::Cell() : m_pose(identityMatrix()), life(this) {}
	Cell::~Cell()
	{
		life.invalidate();
		while (!members.empty()) members.back()->setCell(0);
		while (!doors.empty()) doors.back()->setCell(0);
	}
	Cell *Cell::create() { return new Cell; }

	Object::Object(Model *test, Kind k)
	: kind(k), life(this), m_cell(0), m_index(0), m_flags(1u << ENABLED | 1u << INFORM_VISIBLE), hasParent(false), m_pose(identityMatrix()), m_test(0), m_write(0)
	{
		setTestModel(test);
	}
	// The shadow way given by SwgVisibility::setShadowReach.
	static bool s_shadows = false; static Vector3 s_reach; static float s_castFar = 1e30f, s_castSize = 0;

	// Rooms must not move during a query: answers of the first pass are used in the second.
	// Objects seldom die during a query. When one does, the lists of the running query forget it, so they can hold plain
	// pointers instead of counted links.
	static std::vector<std::vector<Object *> *> s_running;
	Object::~Object()
	{
		for (size_t i = 0; i < s_running.size(); ++i) std::replace(s_running[i]->begin(),s_running[i]->end(),this,static_cast<Object *>(0));
		life.invalidate(); setCell(0); setTestModel(0); setWriteModel(0);
	}
	void Object::repack()
	{
		if (!m_cell || kind == Door) return;
		PackedBounds &k = m_cell->packed;
		reflag(k);
		if (m_write) ++k.hulls;
		k.touch(m_index);
		if (test(UNBOUNDED) || !m_test) { for (int i = 0; i < 3; ++i) { k.center[i][m_index] = 0; k.extent[i][m_index] = 1e30f; } return; }
		Vector3 const c = m_pose.point(m_test->center);
		for (int i = 0; i < 3; ++i)
		{
			float e = 0;
			for (int j = 0; j < 3; ++j) e += std::fabs(m_pose.m[i][j])*.5f*(m_test->high.v[j]-m_test->low.v[j]);
			k.center[i][m_index] = c.v[i];
			k.extent[i][m_index] = e;
		}
	}
	Object *Object::create(Model *test) { return new Object(test,Draw); }
	RegionOfInfluence *RegionOfInfluence::create(Model *test) { return new RegionOfInfluence(test); }
	PhysicalPortal *PhysicalPortal::create(Model *opening, Cell *target) { return new PhysicalPortal(opening,target); }
	void Object::setTestModel(Model *m) { oneThread("model"); if (m) m->addReference(); if (m_test) m_test->release(); m_test = m; repack(); }
	// The engine sets "none" again on every object that enters the world: that is no change.
	void Object::setWriteModel(Model *m) { if (!m && !m_write) return; if (m) m->addReference(); if (m_write) m_write->release(); m_write = m; repackFlags(); if (m_cell && kind != Door) ++m_cell->packed.hulls; }
	void Object::setCell(Cell *next)
	{
		oneThread("cell");
		if (m_cell == next) return;
		if (m_cell)
		{
			std::vector<Object *> &list = kind == Door ? m_cell->doors : m_cell->members;
			if (kind != Door) { m_cell->packed.moveLastTo(m_index); if (m_write) ++m_cell->packed.hulls; }
			list[m_index] = list.back();
			list[m_index]->m_index = m_index;
			list.pop_back();
		}
		m_cell = next;
		if (m_cell)
		{
			std::vector<Object *> &list = kind == Door ? m_cell->doors : m_cell->members;
			m_index = list.size();
			list.push_back(this);
			if (kind != Door) { m_cell->packed.grow(); repack(); }
		}
	}
	bool Object::enabled() const
	{
		Object const *o = this;
		for (int n = 0; o && n < 64; ++n) { if (!o->test(ENABLED)) return false; o = o->parent(); }
		return o == 0;
	}
	void Object::getSphere(Vector3 &center, float &radius) const
	{
		center = m_pose.point(m_test->center);
		float s = 0;
		for (int j = 0; j < 3; ++j) s = (std::max)(s,m_pose.m[0][j]*m_pose.m[0][j]+m_pose.m[1][j]*m_pose.m[1][j]+m_pose.m[2][j]*m_pose.m[2][j]);
		radius = std::sqrt(s)*m_test->radius;
	}

	char const *Library::getInfoString(InfoString which)
	{
		return which == VERSION ? "SwgVisibility 1 (open source scene visibility)" : which == COPYRIGHT ? "SWG-Source client-tools contributors" : "";
	}

	// ------------------------------------------------------------------------------------------------------------------
	using Visibility::Rect;
	typedef std::vector<Rect> Windows;

	class Camera::Query
	{
	public:
		Camera const *c;
		Matrix4x4 worldToCamera;
		SwgVisibility::DepthTiles depth;
		SwgVisibility::DepthTiles beyond;              // the grid of the one other room (usually outdoors) seen through doorways
		SwgVisibility::DepthTiles const *tiles;        // the grid that holds for the room being tested

		void begin(Camera const &camera, Cell const &origin)
		{
			c = &camera;
			// Camera axes are orthonormal (a mirror camera may be left handed), so the transpose inverts them.
			Matrix4x4 const &a = origin.pose(), &b = camera.m_pose;
			float w[3][4];
			for (int i = 0; i < 3; ++i) for (int j = 0; j < 4; ++j)
				w[i][j] = a.m[i][0]*b.m[0][j] + a.m[i][1]*b.m[1][j] + a.m[i][2]*b.m[2][j] + (j == 3 ? a.m[i][3] : 0.f);
			worldToCamera = identityMatrix();
			for (int i = 0; i < 3; ++i)
			{
				for (int j = 0; j < 3; ++j) worldToCamera.m[i][j] = w[j][i];
				worldToCamera.m[i][3] = -(w[0][i]*w[0][3] + w[1][i]*w[1][3] + w[2][i]*w[2][3]);
			}
		}
		static Matrix4x4 multiply(Matrix4x4 const &a, Matrix4x4 const &b)
		{
			Matrix4x4 r = identityMatrix();
			for (int i = 0; i < 3; ++i) for (int j = 0; j < 4; ++j)
				r.m[i][j] = a.m[i][0]*b.m[0][j] + a.m[i][1]*b.m[1][j] + a.m[i][2]*b.m[2][j] + (j == 3 ? a.m[i][3] : 0.f);
			return r;
		}

		// A bound in camera space: the corners of its box and, for the quick tests, its sphere.
		struct Bound
		{
			Vector3 corner[8], center;
			float radius, nearest, farthest;
		};
		static void bound(Model const &m, Matrix4x4 const &toCamera, Bound &b)
		{
			b.nearest = FLT_MAX; b.farthest = -FLT_MAX;
			for (int a = 0; a < 3; ++a)       // Matrix4x4::point for the eight corners, sums shared
			{
				float const *t = toCamera.m[a];
				float const x[2] = {t[0]*m.low.v[0],t[0]*m.high.v[0]}, y[2] = {t[1]*m.low.v[1],t[1]*m.high.v[1]}, z[2] = {t[2]*m.low.v[2],t[2]*m.high.v[2]};
				float const xy[4] = {x[0]+y[0],x[1]+y[0],x[0]+y[1],x[1]+y[1]};
				for (int i = 0; i < 4; ++i) { b.corner[i].v[a] = xy[i]+z[0]+t[3]; b.corner[i+4].v[a] = xy[i]+z[1]+t[3]; }
			}
			for (int i = 0; i < 8; ++i)
			{
				b.nearest = (std::min)(b.nearest,b.corner[i].v[2]);
				b.farthest = (std::max)(b.farthest,b.corner[i].v[2]);
			}
		}
		static bool finite(Bound const &b)
		{
			for (int i = 0; i < 8; ++i) for (int j = 0; j < 3; ++j) if (!Visibility::finiteValue(b.corner[i].v[j])) return false;
			return true;
		}
		bool frustumOn() const { return (c->m_flags & VIEWFRUSTUM_CULLING) != 0; }

		// Every corner outside one side of the window (padded by two pixels) means no pixel can be reached.
		bool inWindow(Bound const &b, Rect const &w) const
		{
			Frustum const &f = c->m_frustum;
			double const sx = .5*(f.right-f.left), sy = .5*(f.top-f.bottom), px = 4.0/c->m_width, py = 4.0/c->m_height, n = f.zNear;
			double const l = f.left+(1+w.left-px)*sx, r = f.left+(1+w.right+px)*sx, bo = f.bottom+(1+w.bottom-py)*sy, t = f.bottom+(1+w.top+py)*sy;
			int out[4] = {0,0,0,0};
			for (int i = 0; i < 8; ++i)
			{
				double const x = b.corner[i].v[0], y = b.corner[i].v[1], z = b.corner[i].v[2];
				out[0] += n*x < l*z; out[1] += n*x > r*z; out[2] += n*y < bo*z; out[3] += n*y > t*z;
			}
			return out[0] < 8 && out[1] < 8 && out[2] < 8 && out[3] < 8;
		}

		// First sieve, over the packed boxes of a cell: which members can the exact test below still accept? A box here encloses
		// the exact one, and every comparison leaves room for rounding, so nothing is dropped that candidate() keeps.
		// State of a run or member: 0 = out, 1 = undecided, 2 = certainly inside a window and between near and far.
		// The answer is kept: with the same view, only runs that changed since are looked at again.
		struct Sieve
		{
			std::vector<unsigned char> runs, members;   // members only where the run is undecided
			std::vector<double> view;                   // what the answer was computed for
			unsigned clock;
			size_t count;
			// What each() found out about hidden members, good for one grid (stamp) and until a run changes (clock). 0 unknown, 1 no, 2 hidden, 3 in plain sight, 4 covered, but perhaps by its own house.
			mutable std::vector<unsigned char> veiledRuns, veiled;
			mutable unsigned stamp, veilClock;
			Sieve() : clock(0), count(0), stamp(0), veilClock(0) {}
			unsigned state(size_t i) const { unsigned const r = runs[i/PackedBounds::Run]; return r == 1 ? members[i] : r; }
		};
		std::map<unsigned,Sieve> sieves;
		std::vector<unsigned char> crossed;
		std::vector<Object *> regionList, drawList, nowList;
		std::vector<size_t> drawSlot;
		std::vector<bool> regionActive;
		std::vector<unsigned char> nearRegion, regionsHere;
		std::vector<float> drawMid[3], drawHalf[3];
		struct Plane { float n[3], d, a[3], slack; };
		// p(x) = v.x*w[0] + v.y*w[1] + v.z*w[2] + c in camera space, rewritten for cell space; positive = outside.
		static Plane plane(Matrix4x4 const &m, double x, double y, double z, double c)
		{
			Plane p; double const w[3] = {x,y,z}; double d = c, big = std::fabs(c);
			for (int j = 0; j < 3; ++j) { p.n[j] = float(w[0]*m.m[0][j]+w[1]*m.m[1][j]+w[2]*m.m[2][j]); p.a[j] = std::fabs(p.n[j]); d += w[j]*m.m[j][3]; big += std::fabs(w[j]*m.m[j][3]); }
			p.d = float(d); p.slack = float(big*4e-6);
			return p;
		}
		static unsigned side(Plane const &p, float x, float y, float z, float ex, float ey, float ez)
		{
			float const mid = x*p.n[0]+y*p.n[1]+z*p.n[2]+p.d, reach = ex*p.a[0]+ey*p.a[1]+ez*p.a[2];
			float const room = p.slack+4e-6f*(std::fabs(x)*p.a[0]+std::fabs(y)*p.a[1]+std::fabs(z)*p.a[2]+reach);
			return mid-reach > room ? 0 : -(mid+reach) > room ? 2 : 1;      // a NaN is undecided
		}
		static void sides(Plane const &p, PackedBounds const &k, size_t from, size_t to, unsigned char *out)
		{
			float const *x = &k.center[0][0], *y = &k.center[1][0], *z = &k.center[2][0], *ex = &k.extent[0][0], *ey = &k.extent[1][0], *ez = &k.extent[2][0];
			#pragma clang loop vectorize(enable)
			for (size_t i = from; i < to; ++i)
			{
				float const mid = x[i]*p.n[0]+y[i]*p.n[1]+z[i]*p.n[2]+p.d, reach = ex[i]*p.a[0]+ey[i]*p.a[1]+ez[i]*p.a[2];
				float const room = p.slack+4e-6f*(std::fabs(x[i])*p.a[0]+std::fabs(y[i])*p.a[1]+std::fabs(z[i])*p.a[2]+reach);
				int const s = mid-reach > room ? 0 : -(mid+reach) > room ? 2 : 1;
				out[i-from] = (unsigned char)(out[i-from] < s ? out[i-from] : s);
			}
		}
		// The same against several planes at once (bits of which), for a run whose boxes are all finite. An empty set of planes gives 2.
		static void sides(Plane const *planes, unsigned which, PackedBounds const &k, size_t from, size_t to, unsigned char *out)
		{
			float const *x = &k.center[0][from], *y = &k.center[1][from], *z = &k.center[2][from], *ex = &k.extent[0][from], *ey = &k.extent[1][from], *ez = &k.extent[2][from];
			int const n = int(to-from);
			float outer[PackedBounds::Run], inner[PackedBounds::Run];     // how far the near and the far side of the box lie outside, at most
			std::fill(outer,outer+n,-FLT_MAX); std::fill(inner,inner+n,-FLT_MAX);
			for (int i = 0; i < 6; ++i)
			{
				if (!(which >> i & 1u)) continue;
				Plane const p = planes[i];
				#pragma clang loop vectorize(enable)
				for (int m = 0; m < n; ++m)
				{
					float const mid = x[m]*p.n[0]+y[m]*p.n[1]+z[m]*p.n[2]+p.d, reach = ex[m]*p.a[0]+ey[m]*p.a[1]+ez[m]*p.a[2];
					float const room = p.slack+4e-6f*(std::fabs(x[m])*p.a[0]+std::fabs(y[m])*p.a[1]+std::fabs(z[m])*p.a[2]+reach);
					float const a = mid-reach-room, b = mid+reach+room;
					outer[m] = outer[m] > a ? outer[m] : a; inner[m] = inner[m] > b ? inner[m] : b;
				}
			}
			#pragma clang loop vectorize(enable)
			for (int m = 0; m < n; ++m) out[m] = (unsigned char)(outer[m] > 0 ? 0 : inner[m] < 0 ? 2 : 1);
		}
		Sieve const &sift(Cell &cell, Matrix4x4 const &toCamera, Windows const &windows)
		{
			enum { Run = PackedBounds::Run };
			PackedBounds &k = cell.packed;
			size_t const count = k.flags.size(), runs = k.runs.size();
			if (sieves.size() > 256) sieves.clear();
			Sieve &s = sieves[k.serial];
			Frustum const &f = c->m_frustum;
			std::vector<double> view;
			view.reserve(20+4*windows.size());
			for (int i = 0; i < 3; ++i) for (int j = 0; j < 4; ++j) view.push_back(toCamera.m[i][j]);
			double const rest[] = {f.left,f.right,f.top,f.bottom,f.zNear,f.zFar,double(c->m_width),double(c->m_height),double(c->m_flags)};
			view.insert(view.end(),rest,rest+9);
			for (size_t w = 0; w < windows.size(); ++w) { view.push_back(windows[w].left); view.push_back(windows[w].bottom); view.push_back(windows[w].right); view.push_back(windows[w].top); }
#ifdef SWG_VIS_KEEP_NOTHING   // reference for the change test
			bool const same = false;
#else
			bool const same = s.view == view;
#endif
			if (same && s.clock == k.clock && s.count == count) return s;
			unsigned const since = same ? s.clock : 0;
			s.view.swap(view); s.clock = k.clock; s.count = count;
			s.runs.resize(runs,1); s.members.resize(count,1);
			if (!frustumOn()) { s.runs.assign(runs,1); s.members.assign(count,1); return s; }
			std::vector<Plane> planes;
			double const sx = .5*(f.right-f.left), sy = .5*(f.top-f.bottom), px = 4.0/c->m_width, py = 4.0/c->m_height, n = f.zNear;
			for (size_t w = 0; w < windows.size(); ++w)
			{
				Rect const &r = windows[w];
				double const l = f.left+(1+r.left-px)*sx, ri = f.left+(1+r.right+px)*sx, bo = f.bottom+(1+r.bottom-py)*sy, t = f.bottom+(1+r.top+py)*sy;
				planes.push_back(plane(toCamera,-n,0,l,0)); planes.push_back(plane(toCamera,n,0,-ri,0));
				planes.push_back(plane(toCamera,0,-n,bo,0)); planes.push_back(plane(toCamera,0,n,-t,0));
				planes.push_back(plane(toCamera,0,0,-1,f.zNear)); planes.push_back(plane(toCamera,0,0,1,-double(f.zFar)));
			}
			for (size_t r = 0; r < runs; ++r)
			{
				if (same && k.runs[r].changed <= since) continue;
				k.refresh(r);
				PackedBounds::Box const &b = k.runs[r];
				float m[3], e[3];
				for (int a = 0; a < 3; ++a) { m[a] = .5f*b.low[a]+.5f*b.high[a]; e[a] = .5f*b.high[a]-.5f*b.low[a]; }
				unsigned best = 0;
				crossed.assign(windows.size(),0);           // the planes that cut the box of the run; 64 = the run lies outside this window
				for (size_t w = 0; w < windows.size() && best < 2; ++w)
				{
					unsigned all = 2;
					for (int i = 0; i < 6 && all; ++i)
					{
						unsigned const one = side(planes[w*6+i],m[0],m[1],m[2],e[0],e[1],e[2]);
						if (one == 1) crossed[w] |= 1u << i;
						all = (std::min)(all,one);
					}
					if (!all) crossed[w] = 64;
					best = (std::max)(best,all);
				}
				s.runs[r] = (unsigned char)best;
				if (best != 1) continue;
				size_t const from = r*Run, to = (std::min)(count,from+Run);
				std::fill(s.members.begin()+from,s.members.begin()+to,0);
				for (size_t w = 0; w < windows.size(); ++w)
				{
					if (crossed[w] == 64) continue;
					unsigned char one[Run];
					bool finiteRun = true;
					for (int a = 0; a < 3; ++a) finiteRun = finiteRun && b.low[a] > -1e29f && b.high[a] < 1e29f;
					if (finiteRun) sides(&planes[w*6],crossed[w],k,from,to,one);
					else std::fill(one,one+Run,2);
					if (!finiteRun) for (int i = 0; i < 6; ++i) if (crossed[w] >> i & 1u) sides(planes[w*6+i],k,from,to,one);
					for (size_t i = from; i < to; ++i) s.members[i] = (std::max)(s.members[i],one[i-from]);
				}
			}
			return s;
		}
		// A building's proxy is a closed hull that is drawn over its porches and doorways as well. What stands inside such a hull cannot be
		// hidden by it: the doorway at the back of a porch and the people in front of it. So whatever a grid hides is asked again
		// without the hulls it stands in. Doorways count as inside up to 25 cm beside the hull, because many lie flush with a wall.
		std::vector<Hull> hulls, hullsBeyond;                            // one per mesh of the grid, by number
		static Hull hull(Matrix4x4 const &m, Model const &w, Object const *of)
		{
			Hull h; h.of = of; h.low = w.low; h.high = w.high;
			for (int j = 0; j < 3; ++j)
			{
				double const d = double(m.m[0][j])*m.m[0][j]+double(m.m[1][j])*m.m[1][j]+double(m.m[2][j])*m.m[2][j];
				for (int i = 0; i < 3; ++i) h.axis[j].v[i] = d > 0 ? float(m.m[i][j]/d) : 0.f;
			}
			for (int i = 0; i < 3; ++i) h.from.v[i] = m.m[i][3];
			return h;
		}
		static bool inside(Hull const &h, Vector3 const &p, float room)
		{
#ifdef SWG_VIS_ASKED   // tests count the questions
			++SWG_VIS_ASKED;
#endif
			for (int j = 0; j < 3; ++j)
			{
				float const x = (p.v[0]-h.from.v[0])*h.axis[j].v[0]+(p.v[1]-h.from.v[1])*h.axis[j].v[1]+(p.v[2]-h.from.v[2])*h.axis[j].v[2];
				if (!(x >= h.low.v[j]-room && x <= h.high.v[j]+room)) return false;
			}
			return true;
		}
		// hidden(), and still hidden without the hulls around the middle of these corners
		static bool coveredBy(SwgVisibility::DepthTiles const &grid, std::vector<Hull> const &all, Vector3 const *corner, int n, float room)
		{
			if (!grid.hidden(corner,n)) return false;
#ifdef SWG_VIS_OWN_HULL_HIDES   // the fault, for the tests
			return true;
#endif
			return others(grid,all,corner,n,room);
		}
		static bool others(SwgVisibility::DepthTiles const &grid, std::vector<Hull> const &all, Vector3 const *corner, int n, float room)
		{
			Vector3 mid; double sum[3] = {0,0,0};
			for (int i = 0; i < n; ++i) for (int a = 0; a < 3; ++a) sum[a] += corner[i].v[a];
			for (int a = 0; a < 3; ++a) mid.v[a] = float(sum[a]/n);
			int around = 0, only = -1;
			for (size_t i = 0; i < all.size(); ++i) if (inside(all[i],mid,room)) { ++around; only = int(i); }
			if (!around) return true;
			return grid.hiddenBy(corner,n,false,[&](int i) { return around == 1 ? i != only : i < 0 || size_t(i) >= all.size() || !inside(all[size_t(i)],mid,room); },true);
		}
		// The occluders of its room in whose hulls the middle of a member stands; 0 = none. Kept until it or an occluder changes.
		typedef std::vector<Object const *> Home;
		mutable Home found; Home const close;
		// The box of a hull for the quick no. It must hold every point for which inside(h,p,.05f) can say yes, rounding included.
		static void surround(Hull const &h, Matrix4x4 const &m, float *low, float *high)
		{
			double worst = 0; bool sound = true;                     // skewed or flattened axes: inside() is no box then, so no quick no
			for (int i = 0; i < 3; ++i)
			{
				double const d = double(m.m[0][i])*m.m[0][i]+double(m.m[1][i])*m.m[1][i]+double(m.m[2][i])*m.m[2][i];
				sound = sound && d > 1e-6 && d < 1e6;
				for (int j = 0; j < i; ++j)
				{
					double const e = double(m.m[0][j])*m.m[0][j]+double(m.m[1][j])*m.m[1][j]+double(m.m[2][j])*m.m[2][j];
					worst = (std::max)(worst,std::fabs(double(m.m[0][i])*m.m[0][j]+double(m.m[1][i])*m.m[1][j]+double(m.m[2][i])*m.m[2][j])/std::sqrt(d*e+1e-30));
				}
			}
			sound = sound && worst < 1e-4;
			for (int a = 0; a < 3; ++a)
			{
				double mid = m.m[a][3], half = 0, size = 0;
				for (int j = 0; j < 3; ++j) { mid += double(m.m[a][j])*.5*(double(h.low.v[j])+h.high.v[j]); half += std::fabs(double(m.m[a][j]))*(.5*(double(h.high.v[j])-h.low.v[j])+.05); size += std::fabs(double(h.low.v[j]))+std::fabs(double(h.high.v[j])); }
				double const room = half+.02+1e-5*(std::fabs(double(m.m[0][3]))+std::fabs(double(m.m[1][3]))+std::fabs(double(m.m[2][3])))+1e-3*size;
				low[a] = sound && mid-room > -1e30 ? float(mid-room) : -FLT_MAX; high[a] = sound && mid+room < 1e30 ? float(mid+room) : FLT_MAX;
			}
		}
		static bool sameHull(Hull const &a, Hull const &b)
		{
			for (int i = 0; i < 3; ++i)
			{
				if (a.from.v[i] != b.from.v[i] || a.low.v[i] != b.low.v[i] || a.high.v[i] != b.high.v[i]) return false;
				for (int j = 0; j < 3; ++j) if (a.axis[i].v[j] != b.axis[i].v[j]) return false;
			}
			return a.of == b.of;
		}
		// The hulls changed: read them again, and forget only the members a new, moved or vanished hull could reach.
		static void stand(Cell const &cell)
		{
			PackedBounds const &k = cell.packed;
			std::vector<Hull> old; old.swap(k.standing);
			std::vector<float> oldBox[6];
			for (int a = 0; a < 6; ++a) oldBox[a].swap(k.around[a]);
			std::vector<int> const &list = k.withOccluder(Object::HasWriteModel);
			for (size_t n = 0; n < list.size(); ++n)
			{
				Object const *const o = cell.members[size_t(list[n])];
				Hull const h = hull(o->pose(),*o->writeModel(),o);
				float low[3], high[3];
				surround(h,o->pose(),low,high);
				k.standing.push_back(h);
				for (int a = 0; a < 3; ++a) { k.around[a].push_back(low[a]); k.around[a+3].push_back(high[a]); }
			}
			bool const first = !k.housedFor || k.homes.size() > 4096;
			k.housedFor = k.hulls;
			std::vector<float> news[6];
#ifndef SWG_VIS_FORGET_NOBODY   // planted fault: a hull that comes or goes is not noticed
			std::vector<std::pair<Object const *,int> > was, is;
			for (size_t n = 0; n < old.size(); ++n) was.push_back(std::make_pair(old[n].of,int(n)));
			for (size_t n = 0; n < k.standing.size(); ++n) is.push_back(std::make_pair(k.standing[n].of,int(n)));
			std::sort(was.begin(),was.end()); std::sort(is.begin(),is.end());
			for (size_t a = 0, b = 0; a < was.size() || b < is.size();)
			{
				bool const left = b == is.size() || (a < was.size() && was[a].first < is[b].first), right = !left && (a == was.size() || is[b].first < was[a].first);
				if (!left && !right && sameHull(old[size_t(was[a].second)],k.standing[size_t(is[b].second)])) { ++a; ++b; continue; }
				if (!right) { for (int i = 0; i < 6; ++i) news[i].push_back(oldBox[i][size_t(was[a].second)]); ++a; }
				if (!left) { for (int i = 0; i < 6; ++i) news[i].push_back(k.around[i][size_t(is[b].second)]); ++b; }
			}
#endif
			k.housed.resize(k.flags.size(),0);
			if (first || news[0].size() > 64) { k.housed.assign(k.flags.size(),0); k.homes.clear(); return; }
			if (news[0].empty()) return;
			for (size_t i = 0; i < k.housed.size(); ++i) if (k.housed[i] && reaches(news,k.center[0][i],k.center[1][i],k.center[2][i],0,news[0].size())) k.housed[i] = 0;
		}
		static bool reaches(std::vector<float> const *box, float x, float y, float z, size_t from, size_t to)
		{
			float const *lx = &box[0][0], *ly = &box[1][0], *lz = &box[2][0], *hx = &box[3][0], *hy = &box[4][0], *hz = &box[5][0];
			int out = 0;       // a place that is no number reaches everything
			#pragma clang loop vectorize(enable)
			for (size_t h = from; h < to; ++h) out += int(x < lx[h]) | int(x > hx[h]) | int(y < ly[h]) | int(y > hy[h]) | int(z < lz[h]) | int(z > hz[h]);
			return out != int(to-from);
		}
		Home const *housed(Cell const &cell, size_t i) const
		{
			PackedBounds const &k = cell.packed;
			if (k.housedFor != k.hulls) stand(cell);
			if (k.housed.size() < k.flags.size()) k.housed.resize(k.flags.size(),0);
			if (k.housed[i]) return k.housed[i] == 1 ? 0 : k.housed[i] < 0 ? &close : &k.homes[size_t(k.housed[i]-2)];
			std::vector<Hull> const &standing = k.standing;
			Vector3 p; for (int a = 0; a < 3; ++a) p.v[a] = k.center[a][i];
			found.clear();
			enum { Some = 16 };
			for (size_t block = 0; block < standing.size(); block += Some) if (size_t const end = (std::min)(standing.size(),block+Some)) if (reaches(k.around,p.v[0],p.v[1],p.v[2],block,end))
			for (size_t h = block; h < end; ++h) if (inside(standing[h],p,.05f))
			{
				if (!inside(standing[h],p,-.05f)) { k.housed[i] = -1; return &close; }       // rounding could decide: not kept
				found.push_back(standing[h].of);
			}
			if (found.empty()) { k.housed[i] = 1; return 0; }
			size_t n = 0;
			while (n < k.homes.size() && k.homes[n] != found) ++n;
			if (n == k.homes.size()) k.homes.push_back(found);
			k.housed[i] = int(n)+2;
			return &k.homes[n];
		}
		// Hidden, and hidden by something else than the hulls it stands in? For a middle close to a side of a hull, and for the grid of
		// another room, the hulls of the grid are asked one by one.
		bool hiddenByOthers(SwgVisibility::DepthTiles const &grid, Cell const &cell, Vector3 const *corner, Home const &home) const
		{
#ifdef SWG_VIS_OWN_HULL_HIDES
			return true;
#endif
			bool const outer = &grid == &beyond;
			std::vector<Hull> const &all = outer ? hullsBeyond : hulls;
			if (&home == &close || (outer ? heldBeyond : heldDepth).serial != cell.packed.serial) return others(grid,all,corner,8,0);
			return grid.hiddenBy(corner,8,false,[&](int i) { return std::find(home.begin(),home.end(),all[size_t(i)].of) == home.end(); },true);
		}

		// Calls visit(slot, state) for the members that have every flag in need and are not certainly outside, in member order.
		// Quick answer for whole runs of 64 and for single members from their packed boxes: hidden there means hidden in behind(), whose
		// bound lies inside the box. Members with a parent, an occluder or no bound and all light
		// regions always get the full test.
		struct Veil
		{
			SwgVisibility::DepthTiles const *depth; PackedBounds const *k; unsigned stamp; Matrix4x4 toCamera; Query const *query; Cell const *cell;
			// home: hidden without these hulls as well? Only asked when it is hidden with them.
			bool box(float const *mid, float const *half, Home const *home = 0) const
			{
				double m[3], e[3][3];
				for (int i = 0; i < 3; ++i)
				{
					float const *t = toCamera.m[i];
					m[i] = double(t[0])*mid[0]+double(t[1])*mid[1]+double(t[2])*mid[2]+t[3];
					for (int a = 0; a < 3; ++a) e[a][i] = t[a]*(half[a]+1e-6*(std::fabs(double(mid[a]))+half[a])+1e-5);
				}
				if (!home && depth->open(m[0],m[1],m[2],std::fabs(e[0][2])+std::fabs(e[1][2])+std::fabs(e[2][2]))) return false;
				Vector3 v[8];
				for (int i = 0; i < 3; ++i)
				{
					double const x[2] = {m[i]-e[0][i],m[i]+e[0][i]}, y[4] = {x[0]-e[1][i],x[1]-e[1][i],x[0]+e[1][i],x[1]+e[1][i]};
					for (int c = 0; c < 4; ++c) { v[c].v[i] = float(y[c]-e[2][i]); v[c+4].v[i] = float(y[c]+e[2][i]); }
				}
				return home ? query->hiddenByOthers(*depth,*cell,v,*home) : depth->hidden(v,8);
			}
			bool run(size_t r) const
			{
				if (!depth) return false;
				PackedBounds::Box const &b = k->runs[r];
				if (b.stale) return false;
				float mid[3], half[3];
				for (int a = 0; a < 3; ++a) { if (!(b.low[a] > -1e29f && b.high[a] < 1e29f)) return false; mid[a] = .5f*b.low[a]+.5f*b.high[a]; half[a] = .5f*b.high[a]-.5f*b.low[a]; }
				return box(mid,half);
			}
			bool member(size_t i, bool runHidden, std::vector<unsigned char> &known) const
			{
				if (!depth || (k->flags[i] & (1u << Object::UNBOUNDED | unsigned(Object::HasParent) | unsigned(Object::HasWriteModel) | unsigned(Object::IsRegion)))) return false;
				if (known[i] && known[i] != 4) return known[i] == 2;
				runHidden = runHidden || known[i] == 4;
				Home const *const home = query->housed(*cell,i);
				if (runHidden && !home) { known[i] = 2; return true; }
				known[i] = 1;
				float mid[3], half[3];
				for (int a = 0; a < 3; ++a) { mid[a] = k->center[a][i]; half[a] = k->extent[a][i]; if (!(std::fabs(mid[a]) < 1e29f && half[a] >= 0 && half[a] < 1e29f)) return false; }
				if (!runHidden && !box(mid,half)) return false;
				if (home && !box(mid,half,home)) return false;
				known[i] = 2;
				return true;
			}
		};
		Veil veil(Cell const &cell, Matrix4x4 const &toCamera, bool on) const
		{
#ifdef SWG_VIS_NO_VEIL   // reference for the tests: the full bound for everyone
			on = false;
#endif
			Veil v = {on ? tiles : 0,&cell.packed,tiles == &depth ? heldDepth.stamp : heldBeyond.stamp,toCamera,this,&cell};
			return v;
		}

		template <class Visit> static void each(Cell const &cell, Sieve const &s, unsigned need, Veil const &veil, Visit visit)
		{
			enum { Run = PackedBounds::Run };
			if (veil.depth)
			{
				PackedBounds const &k = cell.packed;
				bool same = s.stamp == veil.stamp && veil.stamp;
#ifdef SWG_VIS_KEEP_NOTHING
				same = false;
#endif
				if (!same) { s.veiledRuns.assign(k.runs.size(),0); s.veiled.assign(k.flags.size(),0); }
				else
				{
					s.veiledRuns.resize(k.runs.size(),0); s.veiled.resize(k.flags.size(),0);
					if (s.veilClock != k.clock)
						for (size_t r = 0; r < k.runs.size(); ++r)
							if (k.runs[r].changed > s.veilClock) { s.veiledRuns[r] = 0; std::fill(s.veiled.begin()+r*Run,s.veiled.begin()+(std::min)(k.flags.size(),(r+1)*size_t(Run)),0); }
				}
				s.stamp = veil.stamp; s.veilClock = k.clock;
			}
			for (size_t r = 0; r < s.runs.size(); ++r)
			{
				if (!s.runs[r]) continue;
				size_t const end = (std::min)(cell.packed.flags.size(),(r+1)*size_t(Run));
				size_t const first = r*Run; int const count = int(end-first);
				unsigned char asked[Run] = {0};                 // has the flags and is not certainly outside
				{
					unsigned const *const flags = &cell.packed.flags[first]; unsigned any = 0;
					#pragma clang loop vectorize(enable)
					for (int m = 0; m < count; ++m) asked[m] = (unsigned char)((flags[m] & need) == need);
					if (s.runs[r] == 1)
					{
						unsigned char const *const in = &s.members[first];
						#pragma clang loop vectorize(enable)
						for (int m = 0; m < count; ++m) asked[m] = (unsigned char)(asked[m] & (in[m] != 0));
					}
					for (int m = 0; m < count; ++m) any |= asked[m];
					if (!any) continue;
				}
				if (veil.depth && !s.veiledRuns[r])
				{
					s.veiledRuns[r] = veil.run(r) ? 2 : 1;
#ifndef SWG_VIS_NO_SIGHT       // reference for the tests
					if (s.veiledRuns[r] == 1)
					{
						unsigned char sight[Run];
						PackedBounds const &k = cell.packed; size_t const at = r*Run;
						veil.depth->sight(veil.toCamera,&k.center[0][at],&k.center[1][at],&k.center[2][at],&k.extent[0][at],&k.extent[1][at],&k.extent[2][at],int(end-at),s.runs[r] == 1 ? &s.members[at] : 0,sight);
						for (size_t i = at; i < end; ++i) if (sight[i-at]) s.veiled[i] = sight[i-at] == 1 ? 3 : 4;
					}
#endif
				}
				bool const all = veil.depth && s.veiledRuns[r] == 2;
				for (int m = 0; m < count; ++m)
				{
					if (!(m & 7)) { unsigned long long eight; std::memcpy(&eight,asked+m,8); if (!eight) { m += 7; continue; } }
					if (!asked[m]) continue;
					size_t const i = first+size_t(m);
					unsigned const state = s.runs[r] == 1 ? s.members[i] : 2;
					if (veil.depth && s.veiled[i] == 3) visit(i,state | 8);          // in plain sight: nothing more to ask of the grid
					else if (!veil.member(i,all,s.veiled)) visit(i,state);
					else if (s_shadows) visit(i,state | 4);          // hidden itself, its shadow perhaps not
				}
			}
		}

		// Fills b when the object has a bound that can be tested further (tested = true).
		bool candidate(Object const &o, Cell const &cell, Matrix4x4 const &cellToCamera, Windows const &windows, Bound &b, bool &tested) const
		{
			tested = false;
			if (!o.getUserPointer() || !o.enabled() || o.getCell() != &cell) return false;
			if (!frustumOn() || o.test(Object::UNBOUNDED) || !o.testModel()) return true;
			bound(*o.testModel(),multiply(cellToCamera,o.pose()),b);
			if (!finite(b)) return true;
			if (b.farthest < c->m_frustum.zNear || b.nearest > c->m_frustum.zFar) return false;
			tested = true;
			for (size_t i = 0; i < windows.size(); ++i) if (inWindow(b,windows[i])) return true;
			return false;
		}

		// A proxy that pokes out of its own test box could hide its own building.
		static bool insideOwnBox(Object const &o)
		{
			Model const *w = o.writeModel(), *t = o.testModel();
			if (!w || !t) return w == 0;
			for (int i = 0; i < 3; ++i) if (w->low.v[i] < t->low.v[i]-.001f || w->high.v[i] > t->high.v[i]+.001f) return false;
			return true;
		}
		bool behind(Object const &o, Matrix4x4 const &cellToCamera, Bound const &b) const
		{
			if (o.test(Object::UNBOUNDED) || !insideOwnBox(o)) return false;
			// most of what gets here is in plain sight, and the middle of the bound tells
			if (tiles->open(.5*(double(b.corner[0].v[0])+b.corner[7].v[0]),.5*(double(b.corner[0].v[1])+b.corner[7].v[1]),.5*(double(b.corner[0].v[2])+b.corner[7].v[2]),.5*(double(b.corner[0].v[2])+b.corner[7].v[2])-b.nearest)) return false;
			// Detail levels test the box of the parent that carries the proxy as well, so the proxy cannot hide them.
			Object const *p = o.parent();
			for (int n = 0; p && n < 8; ++n, p = p->parent())
			{
				if (p->test(Object::UNBOUNDED) || p->getCell() != o.getCell()) return false;
				if (!p->writeModel()) continue;
				if (!p->testModel() || !insideOwnBox(*p)) return false;
				Bound pb;
				bound(*p->testModel(),multiply(cellToCamera,p->pose()),pb);
				if (!finite(pb) || !tiles->hidden(pb.corner,8)) return false;
			}
			if (!tiles->hidden(b.corner,8)) return false;
			Home const *const home = housed(*o.getCell(),o.slot());
			return (!home || hiddenByOthers(*tiles,*o.getCell(),b.corner,*home)) && (!s_shadows || shadowHidden(o,b));
		}
		// The shadow in six pieces, each longer than the last. A piece beside the picture counts as hidden; rooms always answer no,
		// because the engine turns the light upright there.
		bool shadowHidden(Object const &o, Bound const &b) const
		{
			static double const at[7] = {0,4/256.,12/256.,28/256.,60/256.,124/256.,1};
			// The engine's own limits, with room to spare: its sphere is not our box, and it takes the object's position for the centre.
			double const size = 2*std::sqrt(double(b.corner[7].v[0]-b.corner[0].v[0])*(b.corner[7].v[0]-b.corner[0].v[0])+double(b.corner[7].v[1]-b.corner[0].v[1])*(b.corner[7].v[1]-b.corner[0].v[1])+double(b.corner[7].v[2]-b.corner[0].v[2])*(b.corner[7].v[2]-b.corner[0].v[2]));
			double const radius = (std::max)(size,o.testModel() ? 2.*o.testModel()->radius : 0.), away = double(b.nearest)-radius;
			Frustum const &f = c->m_frustum;
			if (away > s_castFar || (away > f.zNear && radius*f.zNear < .7*s_castSize*(f.right-f.left)*away)) return true;
			Matrix4x4 const room = o.getCell()->pose(), world = identityMatrix();
			for (int i = 0; i < 4; ++i) for (int j = 0; j < 4; ++j) if (std::fabs(room.m[i][j]-world.m[i][j]) > 1e-6f) return false;
			Vector3 zero; zero.v[0] = zero.v[1] = zero.v[2] = 0;
			Vector3 const from = worldToCamera.point(zero), to = worldToCamera.point(s_reach);
			for (int piece = 0; piece < 6; ++piece)
			{
				Vector3 p[16];
				for (int k = 0; k < 16; ++k) for (int a = 0; a < 3; ++a) p[k].v[a] = float(b.corner[k&7].v[a]+(double(to.v[a])-from.v[a])*at[piece+(k>>3)]);
				if (!tiles->hidden(p,16,true)) return false;
			}
			return true;
		}


		// What a grid was made from. The same view of the same occluders needs no new one.
		struct Held
		{
			std::vector<double> view; unsigned serial, occluders, stamp; double clear;
			std::vector<std::pair<Object const *,bool> > parented;   // occluders with a parent: switched on when last looked at?
			Held() : serial(0), occluders(0), stamp(0), clear(0) {}
			bool holds(Cell const &cell, std::vector<double> const &v, double c) const
			{
#ifdef SWG_VIS_KEEP_NOTHING
				return false;
#endif
				if (!stamp || serial != cell.packed.serial || occluders != cell.packed.occluders || clear != c || view != v) return false;
				for (size_t i = 0; i < parented.size(); ++i) if (parented[i].first->enabled() != parented[i].second) return false;
				return true;
			}
		};
		Held heldDepth, heldBeyond;
		unsigned stamps = 0;
		static bool hasOccluder(Cell const &cell)
		{
			unsigned const need = Object::HasWriteModel | 1u << Object::ENABLED;
			std::vector<unsigned> const &flags = cell.packed.flags;
			std::vector<int> const &list = cell.packed.withOccluder(Object::HasWriteModel);
			for (size_t i = 0; i < list.size(); ++i) if ((flags[size_t(list[i])] & need) == need) return true;
			return false;
		}
		// clear: only occluders wholly farther from the eye than this count (0 = all).
		void buildDepth(Cell &cell, SwgVisibility::DepthTiles &into, Windows const &windows, double clear)
		{
			PROFILER_AUTO_BLOCK_DEFINE("visibility of a cell");
			VISIBILITY_ITEM(0,cell);
			Held &held = &into == &depth ? heldDepth : heldBeyond;
			std::vector<Hull> &list = &into == &depth ? hulls : hullsBeyond;
			if (!hasOccluder(cell)) { list.clear(); into.reset(c->m_frustum,c->m_width,c->m_height); held.stamp = 0; return; }
			Matrix4x4 const toCamera = multiply(worldToCamera,cell.pose());
			Sieve const &sieve = sift(cell,toCamera,windows);
			if (held.holds(cell,sieve.view,clear)) return;
			into.reset(c->m_frustum,c->m_width,c->m_height); list.clear();
			held.view = sieve.view; held.serial = cell.packed.serial; held.occluders = cell.packed.occluders; held.clear = clear; held.stamp = ++stamps ? stamps : ++stamps;
			held.parented.clear();
			std::vector<int> const &carriers = cell.packed.withOccluder(Object::HasWriteModel);
			for (size_t n = 0; n < carriers.size(); ++n)
				if (cell.packed.flags[size_t(carriers[n])] & Object::HasParent) held.parented.push_back(std::make_pair(cell.members[size_t(carriers[n])],cell.members[size_t(carriers[n])]->enabled()));
			for (size_t n = 0; n < carriers.size(); ++n) if ((cell.packed.flags[size_t(carriers[n])] & 1u << Object::ENABLED) && sieve.state(size_t(carriers[n]))) [&](size_t i) {
				Object const &o = *cell.members[i];
				if (o.kind != Object::Draw || o.test(Object::UNBOUNDED)) return;
				Bound b; bool tested;
				if (!candidate(o,cell,toCamera,windows,b,tested)) return;
				Matrix4x4 const m = multiply(toCamera,o.pose());
				Model const &w = *o.writeModel();
				if (clear > 0)
				{
					Vector3 p[8]; double mid[3] = {0,0,0}, far = 0;
					for (int k = 0; k < 8; ++k)
					{
						Vector3 q; q.v[0] = k&1 ? w.high.v[0] : w.low.v[0]; q.v[1] = k&2 ? w.high.v[1] : w.low.v[1]; q.v[2] = k&4 ? w.high.v[2] : w.low.v[2];
						p[k] = m.point(q); for (int a = 0; a < 3; ++a) mid[a] += p[k].v[a]*.125;
					}
					for (int k = 0; k < 8; ++k) { double d = 0; for (int a = 0; a < 3; ++a) d += (p[k].v[a]-mid[a])*(p[k].v[a]-mid[a]); far = (std::max)(far,std::sqrt(d)); }
					if (!(std::sqrt(mid[0]*mid[0]+mid[1]*mid[1]+mid[2]*mid[2])-far > clear)) return;
				}
				list.push_back(hull(m,w,&o));
				into.add(w,[&](Vector3 const &p) { return m.point(p); },turned(m));
			}(size_t(carriers[n]));
			into.finish();
		}

		// A one-sided doorway leads on only when seen from its front. Within 5 cm of its plane the answer stays yes, so a camera
		// passing through never loses the room. The sign of the determinant keeps mirrored cameras right.
		static bool turned(Matrix4x4 const &m)
		{
			float const (*t)[4] = m.m;
			return double(t[0][0])*(double(t[1][1])*t[2][2]-double(t[1][2])*t[2][1])-double(t[0][1])*(double(t[1][0])*t[2][2]-double(t[1][2])*t[2][0])+double(t[0][2])*(double(t[1][0])*t[2][1]-double(t[1][1])*t[2][0]) < 0;
		}
		static bool facesAway(Model const &m, Matrix4x4 const &toCamera, Vector3 const *v, double slack = .05)
		{
			float const (*t)[4] = toCamera.m;
			double const det = double(t[0][0])*(double(t[1][1])*t[2][2]-double(t[1][2])*t[2][1])-double(t[0][1])*(double(t[1][0])*t[2][2]-double(t[1][2])*t[2][0])+double(t[0][2])*(double(t[1][0])*t[2][1]-double(t[1][1])*t[2][0]);
			double const sign = (m.clockwise ? 1 : -1)*(det < 0 ? -1 : 1);
			for (size_t i = 0; i < m.faces.size(); ++i)
			{
				Vector3 const &a = v[m.faces[i].v[0]], &b = v[m.faces[i].v[1]], &c = v[m.faces[i].v[2]];
				double const p[3] = {double(b.v[0])-a.v[0],double(b.v[1])-a.v[1],double(b.v[2])-a.v[2]}, q[3] = {double(c.v[0])-a.v[0],double(c.v[1])-a.v[1],double(c.v[2])-a.v[2]};
				double const n[3] = {p[1]*q[2]-p[2]*q[1],p[2]*q[0]-p[0]*q[2],p[0]*q[1]-p[1]*q[0]}, length = std::sqrt(n[0]*n[0]+n[1]*n[1]+n[2]*n[2]);
				if (!(length > 0)) continue;
				if (!(sign*(n[0]*a.v[0]+n[1]*a.v[1]+n[2]*a.v[2]) > slack*length)) return false;
			}
			return !m.faces.empty();
		}
		// Projected bounds of a doorway. nearestW <= near means "uncertain": keep the caller's window.
		Visibility::Bounds opening(Object const &door, Matrix4x4 const &toCamera, bool &usable, bool testDepth) const
		{
			usable = false;
			Visibility::Bounds r = {{FLT_MAX,FLT_MAX,-FLT_MAX,-FLT_MAX},FLT_MAX};
			Model const *m = door.testModel();
			if (!m || m->points.empty()) return r;
			Frustum const &f = c->m_frustum;
			float farthest = -FLT_MAX;
			std::vector<Vector3> v(m->points.size());
			for (size_t i = 0; i < v.size(); ++i)
			{
				v[i] = toCamera.point(m->points[i]);
				if (!Visibility::finiteValue(v[i].v[0]) || !Visibility::finiteValue(v[i].v[1]) || !Visibility::finiteValue(v[i].v[2])) { usable = true; r.nearestW = -1; return r; }
				r.nearestW = (std::min)(r.nearestW,v[i].v[2]);
				farthest = (std::max)(farthest,v[i].v[2]);
			}
			if (farthest < -f.zNear) return r;     // wholly behind the eye
			if (m->oneSided && facesAway(*m,toCamera,&v[0])) return r;
			if (r.nearestW <= f.zNear && !m->faces.empty())
			{
				// The doorway reaches past the near plane. Sight lines cross it anywhere in front of the eye, so cut it 1 mm ahead and take
				// what remains. It stays uncertain within 5 mm of its plane, and up to 5 cm behind a one-sided doorway: a camera that has just
				// stepped through must not lose the room.
				bool close = m->oneSided && facesAway(*m,toCamera,&v[0],-.005);
				for (size_t i = 0; i < m->faces.size() && !close; ++i)
				{
					Vector3 const &a = v[m->faces[i].v[0]], &b = v[m->faces[i].v[1]], &d = v[m->faces[i].v[2]];
					double const p[3] = {double(b.v[0])-a.v[0],double(b.v[1])-a.v[1],double(b.v[2])-a.v[2]}, q[3] = {double(d.v[0])-a.v[0],double(d.v[1])-a.v[1],double(d.v[2])-a.v[2]};
					double const n[3] = {p[1]*q[2]-p[2]*q[1],p[2]*q[0]-p[0]*q[2],p[0]*q[1]-p[1]*q[0]};
					close = !(std::fabs(n[0]*a.v[0]+n[1]*a.v[1]+n[2]*a.v[2]) > .005*std::sqrt(n[0]*n[0]+n[1]*n[1]+n[2]*n[2]));
				}
				if (!close)
				{
					double const cut = .001;
					bool any = false;
					for (size_t i = 0; i < m->faces.size(); ++i) for (int e = 0; e < 3; ++e)
					{
						Vector3 const &a = v[m->faces[i].v[e]], &b = v[m->faces[i].v[(e+1)%3]];
						double at[2][3]; int n = 0;
						if (a.v[2] >= cut) { for (int k = 0; k < 3; ++k) at[n][k] = a.v[k]; ++n; }
						if ((a.v[2] >= cut) != (b.v[2] >= cut)) { double const t = (cut-a.v[2])/(double(b.v[2])-a.v[2]); for (int k = 0; k < 3; ++k) at[n][k] = a.v[k]+t*(double(b.v[k])-a.v[k]); ++n; }
						for (int j = 0; j < n; ++j)
						{
							float const x = float((2*f.zNear*at[j][0]/at[j][2]-f.right-f.left)/(f.right-f.left)), y = float((2*f.zNear*at[j][1]/at[j][2]-f.top-f.bottom)/(f.top-f.bottom));
							r.rect.left = (std::min)(r.rect.left,x); r.rect.right = (std::max)(r.rect.right,x);
							r.rect.bottom = (std::min)(r.rect.bottom,y); r.rect.top = (std::max)(r.rect.top,y); any = true;
						}
					}
					if (!any) return r;                // wholly behind the eye
					r.nearestW = f.zNear*1.001f;       // certain from here on
					usable = true;
					return r;
				}
			}
			for (size_t i = 0; i < v.size(); ++i)
			{
				if (v[i].v[2] <= f.zNear) continue;
				float const x = (2*f.zNear*v[i].v[0]/v[i].v[2]-f.right-f.left)/(f.right-f.left), y = (2*f.zNear*v[i].v[1]/v[i].v[2]-f.top-f.bottom)/(f.top-f.bottom);
				r.rect.left = (std::min)(r.rect.left,x); r.rect.right = (std::max)(r.rect.right,x);
				r.rect.bottom = (std::min)(r.rect.bottom,y); r.rect.top = (std::max)(r.rect.top,y);
			}
			if (testDepth && r.nearestW > f.zNear && coveredBy(depth,hulls,&v[0],int(v.size()),.25f)) return r;
			usable = true;
			return r;
		}
		static Rect widen(Rect r, int w, int h) { float const x = 4.f/w, y = 4.f/h; return Rect{r.left-x,r.bottom-y,r.right+x,r.top+y}; }

		// Sphere region against the object's oriented box, both in cell space.
		static bool overlaps(Object const &region, Object const &o)
		{
			if (region.test(Object::UNBOUNDED) || o.test(Object::UNBOUNDED) || !region.testModel() || !o.testModel()) return true;
			Vector3 s; float r;
			region.getSphere(s,r);
			Matrix4x4 const &p = o.pose();
			Vector3 const k = p.point(o.testModel()->center);
			float d2 = 0;
			for (int j = 0; j < 3; ++j)
			{
				float const len = std::sqrt(p.m[0][j]*p.m[0][j]+p.m[1][j]*p.m[1][j]+p.m[2][j]*p.m[2][j]);
				if (!(len > 0)) continue;
				float const d = std::fabs((s.v[0]-k.v[0])*p.m[0][j]+(s.v[1]-k.v[1])*p.m[1][j]+(s.v[2]-k.v[2])*p.m[2][j])/len;
				float const e = d - .5f*(o.testModel()->high.v[j]-o.testModel()->low.v[j])*len;
				if (e > 0) d2 += e*e;
			}
			return d2 <= r*r;
		}

		void run(Commander &out, Cell &origin, int portalDepth);
		void prepare(Commander &out, Link<Cell> const &cell, Windows const &windows, bool testDepth);
		void submit(Commander &out, Link<Cell> const &cell, Windows const &windows, PhysicalPortal *entrance, bool testDepth);
	};

	void Camera::Query::prepare(Commander &out, Link<Cell> const &cell, Windows const &windows, bool testDepth)
	{
		PROFILER_AUTO_BLOCK_DEFINE("visibility of a cell");
		if (!*cell || !(*cell)->getUserPointer()) return;
		VISIBILITY_ITEM(1,**cell);
		out.report(Commander::CELL_IMMEDIATE_REPORT,*cell);
		if (!*cell) return;
		Matrix4x4 const toCamera = multiply(worldToCamera,(*cell)->pose());
		std::vector<Object *> &now = nowList; now.clear();
		unsigned const need = 1u << Object::REPORT_IMMEDIATELY | 1u << Object::ENABLED | Object::HasUser;
		bool const simple = !(testDepth && tiles->populated);
		Cell &from = **cell;
		each(from,sift(from,toCamera,windows),need,veil(from,toCamera,!simple),[&](size_t i, unsigned state) {
			Object &o = *from.members[i];
			if (o.kind != Object::Draw) return;
			if ((simple && state == 2) || state == (2 | 8)) { if (!(from.packed.flags[i] & Object::HasParent) || o.enabled()) now.push_back(&o); return; }
			Bound b; bool tested;
			if (!candidate(o,from,toCamera,windows,b,tested)) return;
			if (testDepth && tested && !(state & 8) && (state & 4 ? shadowHidden(o,b) : behind(o,toCamera,b))) return;
			now.push_back(&o);
		});
		// The callback can delete, move or create detail levels, so the list forgets the dead and the rest is checked again.
		s_running.push_back(&now);
		for (size_t i = 0; i < now.size(); ++i)
			if (now[i] && *cell && now[i]->getCell() == *cell && now[i]->enabled()) out.report(Commander::INSTANCE_IMMEDIATE_REPORT,now[i]);
		s_running.pop_back();
	}

	void Camera::Query::submit(Commander &out, Link<Cell> const &cell, Windows const &windows, PhysicalPortal *entrance, bool testDepth)
	{
		PROFILER_AUTO_BLOCK_DEFINE("visibility of a cell");
		if (!*cell || !(*cell)->getUserPointer()) return;
		VISIBILITY_ITEM(2,**cell);
		Matrix4x4 const toCamera = multiply(worldToCamera,(*cell)->pose());
		std::vector<Object *> &regions = regionList, &draws = drawList; regions.clear(); draws.clear();
		bool const simple = !(testDepth && tiles->populated);
		Cell &from = **cell;
		drawSlot.clear();
		each(from,sift(from,toCamera,windows),1u << Object::INFORM_VISIBLE | 1u << Object::ENABLED | Object::HasUser,veil(from,toCamera,!simple),[&](size_t i, unsigned state) {
			Object &o = *from.members[i];
			if ((simple && state == 2) || state == (2 | 8)) { if ((from.packed.flags[i] & Object::HasParent) && !o.enabled()) return; }
			else
			{
				Bound b; bool tested;
				if (!candidate(o,from,toCamera,windows,b,tested)) return;
				if (o.kind != Object::Region && testDepth && tested && !(state & 8) && (state & 4 ? shadowHidden(o,b) : behind(o,toCamera,b))) return;
			}
			if (from.packed.flags[i] & Object::IsRegion) regions.push_back(&o);
			else { draws.push_back(&o); drawSlot.push_back(i); }
		});
		// Which draws can a region reach at all? The exact answer below is only asked for those.
		size_t const drawn = draws.size();
		nearRegion.assign(regions.size()*drawn,1);
		regionsHere.assign(drawn,0);                                   // does any region come near this draw?
		if (!regions.empty()) for (int a = 0; a < 3; ++a)
		{
			drawMid[a].resize(drawn); drawHalf[a].resize(drawn);
			for (size_t d = 0; d < drawn; ++d) { drawMid[a][d] = from.packed.center[a][drawSlot[d]]; drawHalf[a][d] = from.packed.extent[a][drawSlot[d]]; }
		}
		for (size_t r = 0; r < regions.size(); ++r)
		{
			if (!drawn) break;
			unsigned char *const hit = &nearRegion[r*drawn], *const here = &regionsHere[0];
			if (regions[r]->test(Object::UNBOUNDED) || !regions[r]->testModel()) { regionsHere.assign(drawn,1); continue; }
			Vector3 m; float radius;
			regions[r]->getSphere(m,radius);
			float const room = radius*1.0001f+.01f, mx = m.v[0], my = m.v[1], mz = m.v[2];
			float const *x = &drawMid[0][0], *y = &drawMid[1][0], *z = &drawMid[2][0], *ex = &drawHalf[0][0], *ey = &drawHalf[1][0], *ez = &drawHalf[2][0];
			#pragma clang loop vectorize(enable)
			for (size_t d = 0; d < drawn; ++d)
			{
				unsigned char const far = (unsigned char)((std::fabs(x[d]-mx)-ex[d] > room) | (std::fabs(y[d]-my)-ey[d] > room) | (std::fabs(z[d]-mz)-ez[d] > room)), one = far ^ 1;
				hit[d] = one; here[d] |= one;
			}
		}
		unsigned const clock = from.packed.clock;
		s_running.push_back(&regions); s_running.push_back(&draws);             // before the first callback
		Link<Object> const door = entrance ? entrance->life : Link<Object>();   // a callback may delete the doorway
		if (entrance)
		{
			out.report(Commander::PORTAL_ENTER,entrance);
			Visibility::PixelBounds const r = Visibility::cellScissor(windows,c->m_width,c->m_height);
			out.scissor(r.left,r.top,r.right,r.bottom);
		}
		std::vector<bool> &active = regionActive; active.assign(regions.size(),false);
		size_t burning = 0;                                            // how many are active
		for (size_t d = 0; d < draws.size(); ++d)
		{
			Object *o = draws[d];
			if (!o || !*cell || o->getCell() != *cell || !o->enabled() || !o->getUserPointer()) continue;
			// No region near and none to switch off: the loop below would do nothing.
			if (burning || regionsHere[d] || (*cell)->packed.clock != clock) for (size_t i = 0; i < regions.size(); ++i)
			{
				if (!draws[d]) break;                              // a region callback deleted it
				Object *region = regions[i];
				if (!region || !region->getUserPointer()) continue;
				bool const need = region->getCell() == *cell && region->enabled() && ((*cell)->packed.clock == clock ? nearRegion[i*drawn+d] && overlaps(*region,*o) : overlaps(*region,*o));
				if (need == active[i]) continue;
				active[i] = need; if (need) ++burning; else --burning;
				out.report(need ? Commander::REGION_OF_INFLUENCE_ACTIVE : Commander::REGION_OF_INFLUENCE_INACTIVE,region);
			}
#ifdef SWG_VIS_PLANT   // harness only: wrongly hides every 400th object, to prove that the comparison notices
			static unsigned planted = 0; if (++planted % 400 == 0) continue;
#endif
			if (draws[d] && *cell && draws[d]->getCell() == *cell) out.report(Commander::INSTANCE_VISIBLE,draws[d]);
		}
		for (size_t i = 0; i < regions.size(); ++i)
			if (active[i] && regions[i] && regions[i]->getUserPointer()) out.report(Commander::REGION_OF_INFLUENCE_INACTIVE,regions[i]);
		s_running.pop_back(); s_running.pop_back();
		if (entrance)
		{
			out.report(Commander::PORTAL_PRE_EXIT,*door);      // the engine draws the queued primitives here
			out.report(Commander::PORTAL_EXIT,*door);
			out.scissor(0,0,c->m_width,c->m_height);
		}
	}

	void Camera::Query::run(Commander &out, Cell &origin, int portalDepth)
	{
		PROFILER_AUTO_BLOCK_DEFINE("visibility walk");
#if defined(PLATFORM_WASM)
		if (SwgPerf::items) { SwgPerf::Hash h; h << worldToCamera << c->m_frustum << c->m_width << c->m_height; SwgPerf::view(h.value); }
#endif
		bool const occlusion = (c->m_flags & OCCLUSION_CULLING) != 0 && frustumOn()
			;
		tiles = &depth;
		if (occlusion) buildDepth(origin,depth,Windows(1,Rect{-1,-1,1,1}),0); else { depth.off(); heldDepth.stamp = 0; }

		std::vector<Link<Cell> > cells(1,origin.life);
		std::vector<Visibility::Cell> graph(1);
		std::vector<std::vector<Link<Object> > > doors(1);
		std::map<Cell *,size_t> ids;
		ids[&origin] = 0;
		Visibility::PortalWalk walk;
		walk.maxDepth = unsigned((std::max)(0,portalDepth));
		int const w = c->m_width, h = c->m_height;
		typedef Visibility::PortalWalk::Result Result;
		Result status;
		size_t source = 0;
		Rect const screen = {-1,-1,1,1};
		while ((status = walk.next(graph,c->m_frustum.zNear,[&](Rect r) { return widen(r,w,h); },source)) == Result::NeedExits)
		{
			Cell const &from = **cells[source];
			Matrix4x4 const cellToCamera = multiply(worldToCamera,from.pose());
			for (size_t i = 0; i < from.doors.size(); ++i)
			{
				PhysicalPortal &door = *static_cast<PhysicalPortal *>(from.doors[i]);
				Cell *target = door.getTargetCell();
				if (!target || !door.enabled()) continue;
				bool usable;
				Visibility::Bounds const b = opening(door,multiply(cellToCamera,door.pose()),usable,occlusion && source == 0);
				Rect clipped;
				if (!usable || (!Visibility::uncertain(b,c->m_frustum.zNear) && !Visibility::intersect(screen,widen(b.rect,w,h),clipped))) continue;
				std::pair<std::map<Cell *,size_t>::iterator,bool> const added = ids.insert(std::make_pair(target,cells.size()));
				if (added.second) { cells.push_back(target->life); graph.push_back(Visibility::Cell()); doors.push_back(std::vector<Link<Object> >()); }
				graph[source].exits.push_back(Visibility::Portal{added.first->second,b,true});
				doors[source].push_back(door.life);
			}
		}
		walk.paths.resize(cells.size());
		std::vector<Link<Object> > entrance(cells.size());
		if (status == Result::Invalid)   // malformed graph or too much work: draw every cell found, unclipped
		{
			walk.paths.assign(cells.size(),Windows(1,screen));
			for (size_t s = 0; s < graph.size(); ++s)
				for (size_t e = 0; e < graph[s].exits.size(); ++e) if (!*entrance[graph[s].exits[e].target]) entrance[graph[s].exits[e].target] = doors[s][e];
		}
		else
			for (size_t i = 0; i < walk.entrances.size(); ++i)
			{
				Visibility::PortalWalk::Entrance const &e = walk.entrances[i];
				Link<Object> const &door = doors[e.source][e.exitIndex];
				entrance[graph[e.source].exits[e.exitIndex].target] = door;
				if (*door && (*door)->test(Object::REPORT_IMMEDIATELY) && (*door)->getUserPointer()) out.report(Commander::INSTANCE_IMMEDIATE_REPORT,*door);
			}
		// Outdoors seen from a room: the buildings out there hide things as well. A building may reach back past the doorway (the shell of
		// the very house the camera stands in does), and what lies before the doorway hides nothing. Every sight line passes the doorway
		// no farther away than its farthest corner, so occluders that begin beyond that distance are safe.
		size_t other = 0;
		if (occlusion && status != Result::Invalid)
			for (size_t i = 1; i < cells.size(); ++i)
				if (!walk.paths[i].empty() && *cells[i] && hasOccluder(**cells[i]) && (!other || (*cells[i])->members.size() > (*cells[other])->members.size())) other = i;
		if (other)
		{
			double clear = 0;
			for (size_t s = 0; s < graph.size(); ++s) for (size_t e = 0; e < graph[s].exits.size(); ++e)
			{
				if (graph[s].exits[e].target != other) continue;
				PhysicalPortal *const door = static_cast<PhysicalPortal *>(*doors[s][e]);
				if (!door || !*cells[s] || !door->testModel()) { clear = DBL_MAX; continue; }
				Matrix4x4 const m = multiply(multiply(worldToCamera,(*cells[s])->pose()),door->pose());
				Model const &t = *door->testModel();
				for (int k = 0; k < 8; ++k)
				{
					Vector3 q; q.v[0] = k&1 ? t.high.v[0] : t.low.v[0]; q.v[1] = k&2 ? t.high.v[1] : t.low.v[1]; q.v[2] = k&4 ? t.high.v[2] : t.low.v[2];
					Vector3 const p = m.point(q);
					clear = (std::max)(clear,std::sqrt(double(p.v[0])*p.v[0]+double(p.v[1])*p.v[1]+double(p.v[2])*p.v[2])+.05);
				}
			}
			buildDepth(**cells[other],beyond,walk.paths[other],clear);
		}
		for (size_t i = 0; i < cells.size(); ++i) if (!walk.paths[i].empty()) { tiles = other && i == other ? &beyond : &depth; prepare(out,cells[i],walk.paths[i],occlusion && (i == 0 || i == other)); }
		if (!*cells[0]) return;
		out.command(Commander::QUERY_BEGIN);
		out.scissor(0,0,w,h);
		for (size_t i = 0; i < cells.size(); ++i)
		{
			if (walk.paths[i].empty()) continue;
			PhysicalPortal *door = i ? static_cast<PhysicalPortal *>(*entrance[i]) : 0;
			if (i && (!door || !door->getTargetCell())) continue;
			tiles = other && i == other ? &beyond : &depth;
			submit(out,cells[i],walk.paths[i],door,occlusion && (i == 0 || i == other));
		}
		out.command(Commander::QUERY_END);
	}

	Camera::Camera() : m_query(new Query), m_pose(identityMatrix()), m_width(0), m_height(0), m_flags(VIEWFRUSTUM_CULLING) {}
	Camera::~Camera() { delete m_query; }
	Camera *Camera::create() { return new Camera; }
	void Camera::resolveVisibility(Commander *commander, int portalDepth, float) const
	{
		if (!commander || !*m_cell || !(*m_cell)->getUserPointer() || m_width <= 0 || m_height <= 0) return;
		m_query->begin(*this,**m_cell);
		m_query->run(*commander,**m_cell,portalDepth);
	}
}

void SwgVisibility::setShadowReach(float x, float y, float z, float farthest, float smallest)
{
	DPVS::s_castFar = farthest; DPVS::s_castSize = smallest;
	DPVS::s_reach.v[0] = x; DPVS::s_reach.v[1] = y; DPVS::s_reach.v[2] = z;
	DPVS::s_shadows = std::isfinite(x) && std::isfinite(y) && std::isfinite(z) && (x != 0 || y != 0 || z != 0);
}
