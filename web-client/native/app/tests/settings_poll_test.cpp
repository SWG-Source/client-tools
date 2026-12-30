// Classic dispatches directly to SwgCuiManager without polling a settings file.
// The registration and call are taken from ClientMain.cpp and CuiManager.cpp.
#include <cstdio>

namespace SwgCuiManager
{
	int updates = 0;
	float elapsed = 0.f;
	void install() {}
	void remove() {}
	void update(float t) { ++updates; elapsed += t; }
}

static void (*ms_implementationUpdateFunction)(float);
namespace CuiManager
{
	void setImplementationInstallFunctions(void (*)(), void (*)(), void (*update)(float))
	{
		ms_implementationUpdateFunction = update;
	}

	void update(float elapsedTime)
	{
#include "dispatch.inc"
	}
}

int main()
{
	CuiManager::update(1.f);
#include "registration.inc"
	float elapsed = 0.f;
	for (int i = 0; i < 1200; ++i)
	{
		float const dt = i % 2 ? 1.f / 30.f : 1.f / 60.f;
		CuiManager::update(dt);
		elapsed += dt;
	}
	int const failures = (SwgCuiManager::updates != 1200) + (SwgCuiManager::elapsed != elapsed);
	std::printf("settings_poll_test: 2 checks, %d failures\n", failures);
	return failures != 0;
}
