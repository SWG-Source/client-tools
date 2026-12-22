#pragma once

// Engine-owned handles for the native provider. Preserve the forward declarations
// used by sharedObject. No external object layout or library is used here.
#include <algorithm>
#include <cmath>
#include <memory>
#include <vector>

namespace SceneVisibility
{
	// The camera and write mesh storage must use the same setting.
	bool nativeOcclusionEnabled();
}

namespace DPVS
{
	class Vector3 { public: float v[3]; };
	class Vector3i { public: int v[3]; };
	class Matrix4x4
	{
	public:
		float m[4][4] = {{1,0,0,0},{0,1,0,0},{0,0,1,0},{0,0,0,1}};
		Vector3 point(Vector3 const &p) const
		{
			Vector3 r;
			for (int i = 0; i < 3; ++i)
				r.v[i] = m[i][0]*p.v[0] + m[i][1]*p.v[1] + m[i][2]*p.v[2] + m[i][3];
			return r;
		}
		float scale() const
		{
			float largest = 0;
			for (int j = 0; j < 3; ++j)
				largest = (std::max)(largest, m[0][j]*m[0][j]+m[1][j]*m[1][j]+m[2][j]*m[2][j]);
			return std::sqrt(largest);
		}
	};

	class Handle
	{
		unsigned refs = 1;
		void *user = nullptr;
	protected:
		virtual ~Handle() = default;
	public:
		Handle() = default;
		Handle(Handle const &) = delete;
		Handle &operator=(Handle const &) = delete;
		void setUserPointer(void *p) { user = p; }
		void *getUserPointer() const { return user; }
		void addReference() { ++refs; }
		bool release()
		{
			if (--refs) return false;
			delete this;
			return true;
		}
	};

	class MeshModel;
	class Model : public Handle
	{
	public:
		virtual MeshModel const *mesh() const { return nullptr; }
		Vector3 center = {};
		float radius = 0;
		void box(Vector3 const &lo, Vector3 const &hi)
		{
			float squared = 0;
			for (int i = 0; i < 3; ++i)
			{
				center.v[i] = (lo.v[i] + hi.v[i]) * .5f;
				float const half = hi.v[i] - center.v[i];
				squared += half*half;
			}
			radius = std::sqrt(squared);
		}
	};

	class SphereModel : public Model
	{
	public:
		static SphereModel *create(Vector3 const &c, float r)
		{
			auto *model = new SphereModel;
			model->center = c;
			model->radius = r;
			return model;
		}
	};

	class OBBModel : public Model
	{
	public:
		static OBBModel *create(Vector3 const &lo, Vector3 const &hi)
		{
			auto *model = new OBBModel;
			model->box(lo, hi);
			return model;
		}
	};

	class MeshModel : public Model
	{
	public:
		std::vector<Vector3> points;
		std::vector<Vector3i> faces;
		MeshModel const *mesh() const override { return faces.empty() ? nullptr : this; }
		static MeshModel *create(Vector3 const *vertices, Vector3i const *indices, int count, int triangles, bool,
			bool retain = true)
		{
			auto *model = new MeshModel;
			if (vertices && count > 0)
			{
				Vector3 lo = vertices[0], hi = lo;
				for (int n = 1; n < count; ++n)
					for (int i = 0; i < 3; ++i)
					{
						lo.v[i] = (std::min)(lo.v[i], vertices[n].v[i]);
						hi.v[i] = (std::max)(hi.v[i], vertices[n].v[i]);
					}
				model->box(lo, hi);
				// Only explicit write meshes are allowed to supply depth.
				if (retain && indices && count <= 65536 && triangles > 0 && triangles <= 32768)
				{
					for (int i = 0; i < triangles; ++i)
						for (int index : indices[i].v)
							if (unsigned(index) >= unsigned(count)) return model;
					model->points.assign(vertices, vertices + count);
					model->faces.assign(indices, indices + triangles);
				}
			}
			return model;
		}
	};

	// Non-owning scene reference with a shared invalidation flag. All reads
	// and writes take place on the render thread.
	template<class T> class Link
	{
		struct State { T *item; unsigned count; };
		State *state;
		void drop() { if (state && !--state->count) delete state; }
	public:
		Link() : state(nullptr) {}
		explicit Link(T *item) : state(new State{item,1}) {}
		Link(Link const &r) : state(r.state) { if (state) ++state->count; }
		Link &operator=(Link const &r)
		{
			if (r.state) ++r.state->count;
			drop();
			state = r.state;
			return *this;
		}
		~Link() { drop(); }
		T *operator*() const { return state ? state->item : nullptr; }
		void invalidate() { state->item = nullptr; }
	};

	class Object;
	class Cell : public Handle
	{
	public:
		std::vector<Object *> members;
		Matrix4x4 pose;
		Link<Cell> life{this};
		static Cell *create() { return new Cell; }
		void setCellToWorldMatrix(Matrix4x4 const &m) { pose = m; }
		~Cell() override;
	};

	// Snapshots retain only invalidatable tokens. A preRender hook can delete,
	// move or create detail children during the same scene query.
	class Object : public Handle
	{
		Cell *cell = nullptr;
		size_t index = 0;
		unsigned flags = ENABLED | INFORM_VISIBLE;
		Link<Object> parent;
	public:
		enum Property { ENABLED = 1, INFORM_VISIBLE = 2, REPORT_IMMEDIATELY = 4, UNBOUNDED = 8 };
		enum Kind { Draw, Region, Door };
		Kind const kind;
		Link<Object> life{this};
		Matrix4x4 pose;
		Model *model = nullptr;
		Model *writer = nullptr;
		explicit Object(Model *m, Kind k = Draw) : kind(k) { setTestModel(m); }
		static Object *create(Model *m) { return new Object(m); }
		~Object() override
		{
			life.invalidate();
			setCell(nullptr);
			setTestModel(nullptr);
			setWriteModel(nullptr);
		}
		void setTestModel(Model *m)
		{
			if (m) m->addReference();
			if (model) model->release();
			model = m;
		}
		void setWriteModel(Model *m)
		{
			if (m) m->addReference();
			if (writer) writer->release();
			writer = m;
		}
		void set(Property p, bool on) { if (on) flags |= p; else flags &= ~unsigned(p); }
		bool test(Property p) const { return (flags & p) != 0; }
		void setVisibilityParent(Object *p) { parent = p ? p->life : Link<Object>(); }
		Object const *visibilityParent() const { return *parent; }
		// Detail children must not disappear behind their own parent's proxy.
		bool hasWriterAncestor() const
		{
			Object const *current = *parent;
			for (int n = 0; current && n < 64; ++n)
			{
				if (current->writer) return true;
				current = *current->parent;
			}
			return current != nullptr;
		}
		bool enabled() const
		{
			Object const *current = this;
			for (int n = 0; current && n < 64; ++n)
			{
				if (!current->test(ENABLED)) return false;
				current = *current->parent;
			}
			return current == nullptr;
		}
		void setObjectToCellMatrix(Matrix4x4 const &m) { pose = m; }
		Cell *getCell() const { return cell; }
		void setCell(Cell *next)
		{
			if (cell == next) return;
			if (cell)
			{
				auto &list = cell->members;
				list[index] = list.back();
				list[index]->index = index;
				list.pop_back();
			}
			cell = next;
			if (cell)
			{
				index = cell->members.size();
				cell->members.push_back(this);
			}
		}
		void getSphere(Vector3 &center, float &radius) const
		{
			center = pose.point(model->center);
			radius = pose.scale() * model->radius;
		}
	};

	inline Cell::~Cell()
	{
		life.invalidate();
		while (!members.empty()) members.back()->setCell(nullptr);
	}

	class RegionOfInfluence : public Object
	{
		explicit RegionOfInfluence(Model *m) : Object(m, Region) {}
	public:
		static RegionOfInfluence *create(Model *m) { return new RegionOfInfluence(m); }
	};
}
