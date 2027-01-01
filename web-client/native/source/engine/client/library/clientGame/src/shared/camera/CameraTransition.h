#ifndef INCLUDED_CameraTransition_H
#define INCLUDED_CameraTransition_H

namespace CameraTransition
{
	// Free mode renders only the base yaw. Preserve the visible angle on the switch frame.
	inline void resolveYaw(bool const chase, float &yaw, float &offset)
	{
		if (!chase)
		{
			yaw += offset;
			offset = 0.f;
		}
	}

	class ZoomLimit
	{
	public:
		ZoomLimit(float const current, bool const simple)
		: m_current(current), m_limit(current), m_simple(simple) {}

		float rayLength() const { return m_current + clearance(); }

		void hit(float const distance)
		{
			float const available = distance - clearance();
			if (available < m_limit)
				m_limit = available > 0.f ? available : 0.f;
		}

		bool colliding() const { return m_limit < m_current; }

		// The four-ray camera detects obstacles without pulling the ship camera in.
		float distance(bool const ship) const { return ship && !m_simple ? m_current : m_limit; }

	private:
		float const m_current;
		float m_limit;
		bool const m_simple;

		float clearance() const { return m_simple ? 0.25f : 0.f; }
	};
}

#endif
