#pragma once
#include "clientGame/Game.h"
#include "sharedFoundation/Clock.h"
#include "sharedFoundation/ConfigFile.h"
#include <cstdio>

// Opt-in, bounded trace for the pilot input -> projectile path on the game thread.
namespace ShipFireTrace
{
	inline void record(char const *stage, int index, int detail = -1)
	{
		static bool const enabled = ConfigFile::getKeyBool("ClientGame", "shipFireDiagnostics", false);
		static unsigned samples = 0;
		if (!enabled || samples >= 4000)
			return;
		FILE *file = 0;
		if (fopen_s(&file, "ship-fire.log", samples++ ? "a" : "w"))
			return;
		fprintf(file, "%lu %s %s index=%d detail=%d\n", static_cast<unsigned long>(Clock::timeMs()),
			Game::isSpace() ? "space" : "ground", stage, index, detail);
		fclose(file);
	}
}
