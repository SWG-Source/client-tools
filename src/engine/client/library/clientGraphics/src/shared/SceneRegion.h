#pragma once

class Object;
class Sphere;
namespace DPVS { class RegionOfInfluence; }

namespace SceneVisibility
{
	// The owner registers this region before entering the world and removes
	// it before leaving. Only detached regions may be replaced or destroyed.
	class Region
	{
	public:
		Region() : m_handle(0) {}
		~Region() { reset(); }
		Region(Region const &) = delete;
		Region &operator=(Region const &) = delete;

		void createUnbounded(Object &owner);
		void createSphere(Object &owner, Sphere const &sphere);
		void createOriginSphere(Object &owner, float radius);
		void setRadius(float radius);
		void addTo(Object &owner) const;
		void removeFrom(Object &owner) const;
		void reset();

	private:
		DPVS::RegionOfInfluence *m_handle;
	};
}
