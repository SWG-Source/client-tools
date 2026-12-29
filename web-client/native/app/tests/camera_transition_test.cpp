// Run with c++ -std=c++14 camera_transition_test.cpp -o camera_transition_test && ./camera_transition_test
#include "../../source/engine/client/library/clientGame/src/shared/camera/CameraTransition.h"
#include "../../source/engine/shared/library/sharedFoundation/src/shared/FrameRule.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <initializer_list>

namespace
{
	int checks = 0;

	void check(bool const passed, char const * const name)
	{
		if (!passed)
		{
			std::fprintf(stderr, "FAIL %s\n", name);
			std::exit(1);
		}
		++checks;
	}

	// Fixed target, no collision. Six 60 Hz updates span the same 100 ms as twelve at 120 Hz.
	void checkZoomTiming()
	{
		float const speed = 0.2f;
		for (int const frames : {6, 9, 12, 24})
		{
			float position = 0.f;
			float desktop = 0.f;
			for (int i = 0; i < frames; ++i)
			{
				FrameRule::advance(0.1f / frames);
				position += (1.f - position) * FrameRule::blend(speed);
				desktop += (1.f - desktop) * speed;
			}
			check(std::fabs(position - 0.737856f) < 1e-6f, "same 100 ms of zoom at each update rate");
			check(frames == 6 ? position == desktop : position < desktop, "reference at 60 Hz, split above it");
			std::printf("%d Hz zoom after 100 ms: fixed %.2f%%, adjusted %.2f%%\n",
				frames * 10, 100.f * desktop, 100.f * position);
		}

		FrameRule::advance(1.f / 30.f);
		check(FrameRule::blend(speed) == speed, "slow frames still take one step");
		FrameRule::setEnabled(false);
		FrameRule::advance(1.f / 120.f);
		check(FrameRule::blend(speed) == speed, "disabled adjustment keeps the original step");
		FrameRule::setEnabled(true);
	}
}

int main()
{
	checkZoomTiming();
	using CameraTransition::resolveYaw;
	using CameraTransition::ZoomLimit;

	float yaw = 1.f;
	float offset = 0.5f;
	resolveYaw(true, yaw, offset);
	check(yaw == 1.f && offset == 0.5f, "orbit leaves avatar yaw alone in chase");
	offset += 0.25f; // a final locked look command before the mode switch
	resolveYaw(false, yaw, offset);
	check(yaw == 1.75f && offset == 0.f, "free mode keeps this frame's full look angle");
	resolveYaw(false, yaw, offset);
	check(yaw == 1.75f && offset == 0.f, "no jump on the next frame");
	offset -= 0.5f;
	resolveYaw(false, yaw, offset);
	resolveYaw(true, yaw, offset);
	check(yaw == 1.25f && offset == 0.f, "negative orbit and switch back to chase");

	ZoomLimit outward(2.f, true); // zooming out toward 10 with a wall at 7
	check(outward.rayLength() == 2.25f, "simple ray ends at this frame's camera plus clearance");
	outward.hit(7.f);
	check(!outward.colliding() && outward.distance(false) == 2.f, "a distant hit cannot accelerate zoom out");
	outward.hit(2.125f);
	check(outward.distance(false) == 1.875f, "wall inside near-plane margin");
	ZoomLimit inward(8.f, true); // zooming in toward 2 with a wall at 7
	check(inward.rayLength() > 7.f, "inward zoom still checks the wall");
	inward.hit(7.f);
	check(inward.colliding() && inward.distance(false) == 6.75f, "inward zoom clears the wall");
	check(inward.distance(true) == 6.75f, "simple ray keeps existing ship behavior");
	inward.hit(0.125f);
	check(inward.distance(false) == 0.f, "close hit enters first person without moving forward");

	ZoomLimit diamond(8.f, false);
	check(diamond.rayLength() == 8.f && !diamond.colliding(), "diamond checks the current distance");
	diamond.hit(6.f);
	diamond.hit(2.f);
	diamond.hit(3.f);
	diamond.hit(4.f);
	check(diamond.colliding() && diamond.distance(false) == 2.f, "nearest of four rays wins");
	check(diamond.distance(true) == 8.f, "diamond retains the ship exemption");
	ZoomLimit zero(0.f, false);
	zero.hit(0.f);
	check(zero.distance(false) == 0.f && !zero.colliding(), "zero distance remains finite");

	std::printf("Camera transition checks passed %d\n", checks);
	return 0;
}
