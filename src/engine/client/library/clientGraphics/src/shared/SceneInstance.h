#pragma once

class Appearance;
class AxialBox;
class Object;
class Sphere;
namespace DPVS { class Object; }

namespace SceneVisibility
{
	class Model;

	// One reference owned by the appearance. Creation is deliberately deferred
	// until the appearance has prepared its children and initial bounds.
	class Instance
	{
	public:
		Instance() : m_handle(0) {}
		~Instance() { reset(); }
		Instance(Instance const &) = delete;
		Instance &operator=(Instance const &) = delete;

		bool empty() const { return !m_handle; }
		void create(Appearance &owner);
		void createUnbounded(Appearance &owner);
		void create(Appearance &owner, Model const &initial);
		void createSphere(Appearance &owner, Sphere const &sphere);
		void createOriginSphere(Appearance &owner, float radius);
		void reset();

		// Explicit world membership for instances managed outside Object's hooks.
		void attach(Object *owner);
		void detach();
		bool attached() const;

		void setEnabled(bool enabled) const;
		void setUnbounded(bool unbounded) const;
		void useDefaultTestModel() const;
		void setTestSphere(Sphere const &sphere) const;
		void setTestBox(AxialBox const &box) const;
		void createOrUpdateBox(Appearance &owner, AxialBox const &box);
		void setTestModel(Model const &model) const;
		void setWriteModel(Model const &model) const;
		void clearWriteModel() const;
		void requestPreRender() const;
		void suppressRender() const;
		void linkChild(DPVS::Object &child) const;

		// Borrowed only. SharedObject and the comparison probe still require this.
		DPVS::Object *borrow() const { return m_handle; }

	private:
		DPVS::Object *m_handle;
	};
}
