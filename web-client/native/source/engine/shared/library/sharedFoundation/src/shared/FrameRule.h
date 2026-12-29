// ======================================================================
//
// FrameRule.h
//
// Old code does many things "once per frame" and was tuned at the original
// limit of 60 frames per second.  This file answers "how many 60ths of a
// second was this frame?" so such code does the same at 90, 120 or 144.
//
//   * A frame of about 1/60 s or longer counts as exactly one step, so the
//     original arithmetic runs unchanged (bit for bit) at 60 and below.
//   * A shorter frame counts as a part of a step.
//
// [SharedFoundation] frameRules=0 makes every frame one full step again.
// Clock::update() feeds it once per frame, on the main thread.
//
// ======================================================================

#ifndef INCLUDED_FrameRule_H
#define INCLUDED_FrameRule_H

#include <cmath>

// ======================================================================

namespace FrameRule
{
	struct State
	{
		bool   disabled;
		bool   partial;      // this frame is shorter than a step
		float  frameSteps;   // valid if partial
		double totalSteps;
	};

	inline State & state() { static State s_state; return s_state; }

	inline void setEnabled(bool const enabled) { state().disabled = !enabled; }
	inline bool isEnabled() { return !state().disabled; }

	// Frames down to 1/66 s are "60 frames per second" with ordinary timer noise.
	inline void advance(float const frameTime)
	{
		State & s = state();
		s.partial = !s.disabled && frameTime < (1.0f / 66.0f);
		s.frameSteps = s.partial ? ((frameTime > 0.0f) ? frameTime * 60.0f : 0.0f) : 1.0f;
		s.totalSteps += static_cast<double>(s.frameSteps);
	}

	// True if this frame is shorter than one original frame.
	inline bool isPartial() { return state().partial; }

	// Length of this frame in original frames, never above 1.
	inline float steps() { return state().partial ? state().frameSteps : 1.0f; }

	// Frame counter that runs at most at 60 per second. Equals a frame counter at 60 and below.
	inline int tick() { return static_cast<int>(static_cast<long long>(state().totalSteps + 0.001) & 0x7fffffff); }

	// Factor for "value *= k" once per frame.
	inline float keep(float const k) { return state().partial ? static_cast<float>(pow(static_cast<double>(k), static_cast<double>(state().frameSteps))) : k; }

	// Fraction for "move this fraction of the way" once per frame.
	inline float blend(float const fraction) { return state().partial ? 1.0f - keep(1.0f - fraction) : fraction; }

	// Seconds of travel of "velocity *= k; location += velocity * t" in this part step; t is the original 0.016 s step.
	// Multiply by the velocity before it is damped with keep(k).
	inline float dampedTravel(float const k)
	{
		float const originalStep = 0.016f;
		return (k == 1.0f) ? originalStep * steps() : originalStep * k * (1.0f - keep(k)) / (1.0f - k);
	}

	// Should mouse smoothing remember its last value over this frame?  Only over a frame without any
	// mouse report that is shorter than an original frame, and for at most 50 ms in a row.
	inline bool keepMouseMemory(bool const noReport, float & emptySteps)
	{
		if (!noReport || !isPartial())
		{
			emptySteps = 0.0f;
			return false;
		}
		emptySteps += steps();
		return emptySteps <= 3.0f;
	}
}

// ======================================================================

#endif
