#pragma once

class AxialBox;
class IndexedTriangleList;
class RenderWorld;
class Sphere;
namespace DPVS { class Model; }

namespace SceneVisibility
{
	// One owned reference per template. Instances borrow it during binding.
	// A template can unload and reload without being destroyed.
	class Model
	{
	public:
		Model() : m_model(0) {}
		~Model() { reset(); }
		Model(Model const &) = delete;
		Model &operator=(Model const &) = delete;

		bool empty() const { return !m_model; }
		void reset();
		void setMesh(IndexedTriangleList const &mesh);
		void setBox(AxialBox const &box);
		void setSphere(Sphere const &sphere);

	private:
		friend class ::RenderWorld;
		void adopt(DPVS::Model *model);
		DPVS::Model *m_model;
	};
}
