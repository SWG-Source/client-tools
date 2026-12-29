// SwgVisibility.h: SWG wasm64 port, open visibility backend.
//
// Our own declarations for the visibility interface that the engine calls. They were written from the engine's call
// sites (RenderWorld*, Light, appearances, terrain), not from the vendor's headers. The namespace and member names are
// the ones the engine source already uses, so no engine file changes.
//
// Handle lifetime, cell membership, Link and the parent chain are adapted from NativeSceneHandles.h by Russ Andrews,
// SWG-Source client-tools, feature/win32-release-candidate ba8a0ed3 (introduced in 98cdca11).
#ifndef SWG_VISIBILITY_H
#define SWG_VISIBILITY_H
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <vector>

namespace DPVS
{
	struct Vector2 { float v[2]; };
	struct Vector3 { float v[3]; };
	struct Vector4 { float v[4]; };
	struct Vector3i { int v[3]; };

	struct Matrix4x4   // row major, translation in column 3
	{
		float m[4][4];
		Vector3 point(Vector3 const &p) const
		{
			Vector3 r;
			for (int i = 0; i < 3; ++i) r.v[i] = m[i][0]*p.v[0] + m[i][1]*p.v[1] + m[i][2]*p.v[2] + m[i][3];
			return r;
		}
	};
	inline Matrix4x4 identityMatrix() { Matrix4x4 r = {{{1,0,0,0},{0,1,0,0},{0,0,1,0},{0,0,0,1}}}; return r; }

	struct Frustum
	{
		enum Type { PERSPECTIVE, ORTHOGRAPHIC };
		Type type;
		float left, right, top, bottom, zNear, zFar;   // corners on the near plane
		Frustum() : type(PERSPECTIVE), left(-1), right(1), top(1), bottom(-1), zNear(1), zFar(1000) {}
	};

	class ReferenceCount
	{
		mutable int m_references;
		void *m_user;
	protected:
		ReferenceCount() : m_references(1), m_user(0) {}
		virtual ~ReferenceCount() {}
	public:
		ReferenceCount(ReferenceCount const &) = delete;
		ReferenceCount &operator=(ReferenceCount const &) = delete;
		void addReference() { ++m_references; }
		bool release() const { if (--m_references) return false; delete this; return true; }
		bool autoRelease() { return release(); }      // give up the creator's reference
		void setUserPointer(void *p) { m_user = p; }
		void *getUserPointer() const { return m_user; }
	};

	// A borrowed reference that turns null when its target dies. One thread only (the renderer's).
	template <class T> class Link
	{
		struct State { T *item; unsigned count; };
		State *m_state;
		void drop() { if (m_state && !--m_state->count) delete m_state; }
	public:
		Link() : m_state(0) {}
		explicit Link(T *item) : m_state(new State) { m_state->item = item; m_state->count = 1; }
		Link(Link const &r) : m_state(r.m_state) { if (m_state) ++m_state->count; }
		Link &operator=(Link const &r) { if (r.m_state) ++r.m_state->count; drop(); m_state = r.m_state; return *this; }
		~Link() { drop(); }
		T *operator*() const { return m_state ? m_state->item : 0; }
		void invalidate() { m_state->item = 0; }
	};

	// Bounds of every shape are a local box; a sphere also keeps its radius. Only meshes keep triangles.
	class Model : public ReferenceCount
	{
	public:
		enum Property { BACKFACE_CULLABLE };
		void set(Property, bool on) { oneSided = on; }

		Vector3 low, high, center;
		float radius;
		bool isSphere, oneSided, clockwise;
		std::vector<Vector3> points;
		std::vector<Vector3i> faces;
		// Occluder faces, coplanar pairs of triangles joined to convex quads. next[i]: the polygon across edge i, or -1.
		struct Polygon { int n, v[4], next[4]; };
		std::vector<Polygon> polygons;
	protected:
		Model() : low(), high(), center(), radius(0), isSphere(false), oneSided(false), clockwise(true) {}
		void box(Vector3 const &lo, Vector3 const &hi)
		{
			low = lo; high = hi;
			float s = 0;
			for (int i = 0; i < 3; ++i) { center.v[i] = (lo.v[i]+hi.v[i])*.5f; float const h = hi.v[i]-center.v[i]; s += h*h; }
			radius = std::sqrt(s);
		}
	};
	class SphereModel : public Model { public: static SphereModel *create(Vector3 const &center, float radius); };
	class OBBModel : public Model { public: static OBBModel *create(Vector3 const &low, Vector3 const &high); };
	class MeshModel : public Model
	{
	public:
		static MeshModel *create(Vector3 const *vertices, Vector3i const *triangles, int vertexCount, int triangleCount, bool clockwise);
	};

	class Object;

	// The box of an occluder's mesh: from the space it was made for to the mesh's own box, scaled axes.
	struct Hull { Vector3 axis[3], from; Vector3 low, high; Object const *of; };

	// One line per member of a cell, kept up to date by the setters: the cell-space box that encloses the object's own box,
	// and its flags. Members are created area by area, so runs of 64 lie close together and share a box as well. Queries
	// accept or reject whole runs, and touch only the objects that are left.
	struct PackedBounds
	{
		enum { Run = 64 };
		std::vector<float> center[3], extent[3];
		std::vector<unsigned> flags;
		struct Box { float low[3], high[3]; bool stale; unsigned changed; };   // changed: value of clock at the last change
		std::vector<Box> runs;
		unsigned clock;                                                        // counts changes of boxes or membership
		unsigned occluders;                                                    // counts changes of members that carry an occluder
		unsigned hulls;                                                        // counts changes of occluder shapes and places, not of flags
		mutable std::vector<int> housed;                                       // inside which occluders' hulls does a member stand? 0 unknown, 1 none, -1 close to a side of one, else 2+number in homes
		mutable std::vector<std::vector<Object const *> > homes;               // the different answers
		mutable unsigned housedFor;                                            // value of hulls for which that holds
		mutable std::vector<Hull> standing;                                    // the occluders' hulls in the cell's space, for housedFor
		mutable std::vector<float> around[6];                                  // a box around each of them, with room: low x, y, z, high x, y, z
		mutable std::vector<int> carriers;                                     // the members that carry an occluder, in order
		mutable unsigned carriersFor;                                          // value of occluders for which that holds
		unsigned const serial;                                                 // names the cell; an address could be reused
		static unsigned next() { static unsigned n = 0; return ++n; }
		PackedBounds() : clock(1), occluders(1), hulls(1), housedFor(0), carriersFor(0), serial(next()) {}

		void touch(size_t i) { Box &b = runs[i/Run]; b.stale = true; b.changed = ++clock; if (i < housed.size()) housed[i] = 0; }
		void grow()
		{
			for (int a = 0; a < 3; ++a) { center[a].push_back(0); extent[a].push_back(0); }
			flags.push_back(0);
			if (runs.size()*Run < flags.size()) runs.push_back(Box());
			touch(flags.size()-1);
		}
		void moveLastTo(size_t i)
		{
			touch(i); touch(flags.size()-1);
			++occluders;   // rare enough to count every removal
			for (int a = 0; a < 3; ++a) { center[a][i] = center[a].back(); center[a].pop_back(); extent[a][i] = extent[a].back(); extent[a].pop_back(); }
			flags[i] = flags.back(); flags.pop_back();
			if (runs.size() > (flags.size()+Run-1)/Run) runs.pop_back();
		}
		std::vector<int> const &withOccluder(unsigned flag) const
		{
			if (carriersFor != occluders)
			{
				carriersFor = occluders; carriers.clear();
				for (size_t i = 0; i < flags.size(); ++i) if (flags[i] & flag) carriers.push_back(int(i));
			}
			return carriers;
		}
		void refresh(size_t r)
		{
			Box &b = runs[r];
			if (!b.stale) return;
			b.stale = false;
			size_t const end = (std::min)(flags.size(),(r+1)*size_t(Run));
			for (int a = 0; a < 3; ++a)
			{
				float lo = 1e38f, hi = -1e38f; bool sound = true;
				for (size_t i = r*Run; i < end; ++i)
				{
					float const l = center[a][i]-extent[a][i], h = center[a][i]+extent[a][i];
					sound = sound && l > -1e29f && h < 1e29f;              // false for NaN as well
					lo = (std::min)(lo,l); hi = (std::max)(hi,h);
				}
				b.low[a] = sound ? lo : -1e30f; b.high[a] = sound ? hi : 1e30f;
			}
		}
	};

	class Cell : public ReferenceCount
	{
		Matrix4x4 m_pose;
		friend class Object;
		friend class Camera;
		~Cell();
		Cell();
	public:
		enum Property { REPORT_IMMEDIATELY };
		static Cell *create();
		void set(Property, bool) {}                    // every entered cell is reported
		void setCellToWorldMatrix(Matrix4x4 const &m) { m_pose = m; }
		Matrix4x4 const &pose() const { return m_pose; }
		std::vector<Object *> members, doors;
		PackedBounds packed;                           // same order as members
		Link<Cell> life;
	};

	class Object : public ReferenceCount
	{
	public:
		enum Property
		{
			ENABLED, INFORM_VISIBLE, REPORT_IMMEDIATELY, UNBOUNDED,
			INFORM_PORTAL_ENTER, INFORM_PORTAL_EXIT, INFORM_PORTAL_PRE_EXIT
		};
		enum Kind { Draw, Region, Door };
		static Object *create(Model *test);

		enum { HasWriteModel = 1u << 16, HasUser = 1u << 17, HasParent = 1u << 18, IsRegion = 1u << 19 };   // packed flags beyond the properties
		void set(Property p, bool on)
		{
			if (on) m_flags |= 1u << p; else m_flags &= ~(1u << p);
			if (p == UNBOUNDED) repack(); else repackFlags();
		}
		bool test(Property p) const { return (m_flags >> p & 1u) != 0; }
		void setTestModel(Model *m);
		void setWriteModel(Model *m);
		void setVisibilityParent(Object *p) { m_parent = p ? p->life : Link<Object>(); hasParent = p != 0; repackFlags(); }
		void setUserPointer(void *p) { ReferenceCount::setUserPointer(p); repackFlags(); }
		void setCell(Cell *next);
		Cell *getCell() const { return m_cell; }
		void setObjectToCellMatrix(Matrix4x4 const &m) { m_pose = m; repack(); }
		void getSphere(Vector3 &center, float &radius) const;   // in cell space

		Matrix4x4 const &pose() const { return m_pose; }
		Model const *testModel() const { return m_test; }
		Model const *writeModel() const { return m_write; }
		Object const *parent() const { return *m_parent; }
		size_t slot() const { return m_index; }                 // place in the lists of its cell
		bool enabled() const;                                   // this object and every parent
		Kind const kind;
		Link<Object> life;
	protected:
		Object(Model *test, Kind k);
		~Object();
	private:
		unsigned packedFlags() const { return m_flags | (m_write ? unsigned(HasWriteModel) : 0u) | (getUserPointer() ? unsigned(HasUser) : 0u) | (hasParent ? unsigned(HasParent) : 0u) | (kind == Region ? unsigned(IsRegion) : 0u); }
		void repackFlags() { if (m_cell && kind != Door) reflag(m_cell->packed); }
		void reflag(PackedBounds &k) { unsigned const now = packedFlags(); if ((now | k.flags[m_index]) & HasWriteModel) ++k.occluders; k.flags[m_index] = now; }
		void repack();
		Cell *m_cell;
		size_t m_index;
		unsigned m_flags;
		bool hasParent;
		Matrix4x4 m_pose;
		Model *m_test, *m_write;
		Link<Object> m_parent;
	};

	class RegionOfInfluence : public Object
	{
		explicit RegionOfInfluence(Model *m) : Object(m, Region) {}
	public:
		static RegionOfInfluence *create(Model *test);
	};

	class PhysicalPortal : public Object
	{
		Link<Cell> m_target;
		PhysicalPortal(Model *m, Cell *target) : Object(m, Door), m_target(target ? target->life : Link<Cell>()) {}
	public:
		static PhysicalPortal *create(Model *opening, Cell *target);   // null target: never entered
		Cell *getTargetCell() const { return *m_target; }
	};

	// Receives the events of one query, synchronously, on the caller's thread.
	class Commander
	{
	public:
		enum Command
		{
			QUERY_BEGIN, QUERY_END, CELL_IMMEDIATE_REPORT, PORTAL_ENTER, PORTAL_PRE_EXIT, PORTAL_EXIT, VIEW_PARAMETERS_CHANGED,
			REGION_OF_INFLUENCE_ACTIVE, REGION_OF_INFLUENCE_INACTIVE, INSTANCE_IMMEDIATE_REPORT, INSTANCE_VISIBLE,
			REMOVAL_SUGGESTED, DRAW_LINE_2D, DRAW_LINE_3D, TEXT_MESSAGE
		};
		class Instance { public: Object *getObject() const { return object; } Object *object; };
		class Viewer
		{
		public:
			void getScissor(int &l, int &t, int &r, int &b) const { l = rect[0]; t = rect[1]; r = rect[2]; b = rect[3]; }
			int rect[4];
		};
		Commander() : m_instance(), m_viewer(), m_cell(0) {}
		virtual ~Commander() {}
		virtual void command(Command) = 0;
		Instance const *getInstance() const { return &m_instance; }
		Viewer const *getViewer() const { return &m_viewer; }
		Cell *getCell() const { return m_cell; }

		void report(Command c, Object *o) { m_instance.object = o; command(c); }
		void report(Command c, Cell *cell) { m_cell = cell; command(c); }
		void scissor(int l, int t, int r, int b) { m_viewer.rect[0] = l; m_viewer.rect[1] = t; m_viewer.rect[2] = r; m_viewer.rect[3] = b; command(VIEW_PARAMETERS_CHANGED); }
	private:
		Instance m_instance;
		Viewer m_viewer;
		Cell *m_cell;
	};

	class Camera : public ReferenceCount
	{
	public:
		enum { VIEWFRUSTUM_CULLING = 1, OCCLUSION_CULLING = 2 };
		static Camera *create();
		void setPixelCenter(float, float) {}
		void setParameters(int width, int height, unsigned int flags, float, float) { m_width = width; m_height = height; m_flags = flags; }
		void setObjectMinimumCoverage(float, float, float) {}   // the client switches this test off every frame; we never hide small objects
		void setFrustum(Frustum const &f) { m_frustum = f; }
		void setCell(Cell *cell) { m_cell = cell ? cell->life : Link<Cell>(); }
		void setCameraToCellMatrix(Matrix4x4 const &m) { m_pose = m; }
		void resolveVisibility(Commander *commander, int portalDepth, float) const;
	private:
		Camera();
		~Camera();
		class Query;
		Query *m_query;
		Link<Cell> m_cell;
		Matrix4x4 m_pose;
		Frustum m_frustum;
		int m_width, m_height;
		unsigned m_flags;
	};

	class LibraryDefs
	{
	public:
		enum MatrixFormat { ROW_MAJOR };
		enum InfoString { VERSION, COPYRIGHT, BUILD_TIME, FUNCTIONALITY, CUSTOMER, CPU_OPTIMIZATIONS };
		class Services
		{
		public:
			virtual ~Services() {}
			virtual void error(char const *) = 0;
			virtual void *allocateMemory(size_t) = 0;
			virtual void releaseMemory(void *) = 0;
			virtual float getTime() { return 0.f; }
			virtual void enterMutex() {}
			virtual void leaveMutex() {}
		};
	};
	class Library : public LibraryDefs
	{
	public:
		static void init(MatrixFormat, Services *) {}
		static void exit() {}
		static char const *getInfoString(InfoString);
	};
}

namespace SwgVisibility
{
	// Old shadow volumes are drawn together with their object, so an object behind a wall would lose a shadow that is still in view.
	// While they are on, the engine gives the way from an object to the end of its shadow (world space; 0 0 0 = off), and an
	// object is left out only if its shadow is hidden too.
	// farthest, smallest: objects farther from the eye than this, or whose radius covers less than this share of the picture's width,
	// cast none.
	void setShadowReach(float x, float y, float z, float farthest = 1e30f, float smallest = 0);
}
#endif
