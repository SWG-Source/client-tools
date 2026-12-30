#ifndef INCLUDED_CameraZoom_H
#define INCLUDED_CameraZoom_H

namespace CameraZoom
{
	// One browser report can contain several notches. Commands and scripted
	// wheel messages such as GroundScene::zoomCamera still move one stop.
	inline int nextSetting(int const current, int const last, float const value, bool const wheel)
	{
		float const steps = wheel && (value >= 120.f || value <= -120.f)
			? value / 120.f : (value > 0.f ? 1.f : -1.f);
		if (steps >= static_cast<float>(current))
			return 0;
		if (steps <= static_cast<float>(current - last))
			return last;
		return current - static_cast<int>(steps);
	}
}

#endif
