// ======================================================================
//
// CameraJitter.h
//
// Camera shake of the original client: random yaw and pitch of at most half the angle, fading in a straight line.
// A new pair is drawn every frame as in the original, above 60 frames a second 60 times a second (FrameRule). The timer is advanced twice a frame, as in the
// original, so a shake lasts half the time its effect states.
//
// ======================================================================

#ifndef INCLUDED_CameraJitter_H
#define INCLUDED_CameraJitter_H

#include "sharedFoundation/FrameRule.h"
#include "sharedFoundation/Timer.h"

// ======================================================================

class CameraJitter
{
public:

	CameraJitter() : m_seed(0x5eed1234u), m_tick(0), m_yaw(0.f), m_pitch(0.f), m_drawn(false) {}

	// Returns false once the shake is over. yaw and pitch are in radians.
	bool alter(Timer &timer, float const angle, float const elapsedTime, float &yaw, float &pitch)
	{
		yaw = 0.f;
		pitch = 0.f;
		if (timer.updateZero(elapsedTime))
		{
			m_drawn = false;
			return false;
		}

		int const tick = FrameRule::tick();
		if (!m_drawn || tick != m_tick)
		{
			m_yaw = draw();
			m_pitch = draw();
			m_tick = tick;
			m_drawn = true;
		}

		float const half = angle * timer.getRemainingRatio() * 0.5f;
		yaw = m_yaw * half;
		pitch = m_pitch * half;

		// The last pair is still shown, as in the original.
		if (timer.updateZero(elapsedTime))
		{
			m_drawn = false;
			return false;
		}
		return true;
	}

private:

	// -1..1, from a stream of its own: the order of the shared random numbers stays as it is
	float draw()
	{
		m_seed = m_seed * 1664525u + 1013904223u;
		return static_cast<float>(m_seed >> 8) / 8388607.5f - 1.f;
	}

	unsigned int m_seed;
	int          m_tick;    // FrameRule::tick of the last draw
	float        m_yaw;
	float        m_pitch;
	bool         m_drawn;
};

// ======================================================================

#endif
