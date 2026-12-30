// ======================================================================
//
// WinMain.cpp
//
// ======================================================================

#include "FirstSwgClient.h"

#include "ClientMain.h"

#include "LocalizedString.h"
#include "StringId.h"

#include "clientGame/Game.h"
#include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation/Production.h"
#include "../../../../../../engine/shared/library/sharedGame/include/public/sharedGame/PlatformFeatureBits.h"

#include <shellapi.h>

extern void externalCommandHandler(const char*);

// ======================================================================

static bool SetUserSelectedMemoryManagerTarget()
{
	char buffer[32];
	DWORD result = GetEnvironmentVariable("SWGCLIENT_MEMORY_SIZE_MB", buffer, sizeof(buffer));

	// make sure the environment variable was set
	if (result <= 0 || result >= sizeof(buffer))
		return false;

	// inline atoi() because the crt hasn't been initialized yet
	int megabytes = 0;
	for (char const * b = buffer; *b; ++b)
	{
		// handle bad characters in the environment variable by ignoring the whole thing
		if (*b < '0' || *b > '9')
			return false;

		megabytes = (megabytes * 10) + (*b - '0');
	}

	MemoryManager::setLimit(megabytes, false, false);
	return true;
}

// ----------------------------------------------------------------------

static void SetDefaultMemoryManagerTargetSize()
{
	// we use 75% of the available ram, up to 1536mb in the case of 2gb (32 bit without PAE limit)
	MEMORYSTATUSEX memoryStatus = { sizeof memoryStatus };
	unsigned long long totalPhysMB = 0;
	if (GlobalMemoryStatusEx(&memoryStatus))
	{
		totalPhysMB = memoryStatus.ullTotalPhys / 1048576ULL;
	}

	int ramMB = 0;

#if defined(_WIN64) || defined(_M_X64) || defined(__wasm64__) // wasm64: the native x64 budget (wasm32 keeps the 32-bit branch)
	// 64-bit build: lift the legacy 32-bit PAE 1536 MB clamp.
	// Use 75% of physical RAM capped at 16384 MB (clamped >= 4096 MB when total RAM >= 8192 MB).
	if (totalPhysMB > 0)
	{
		unsigned long long targetMB = (totalPhysMB * 3ULL) / 4ULL;
		if (totalPhysMB >= 8192ULL && targetMB < 4096ULL)
			targetMB = 4096ULL;
		if (targetMB > 16384ULL)
			targetMB = 16384ULL;
		ramMB = static_cast<int>(targetMB);
	}
	else
	{
		ramMB = 8192;
	}
#else
	// without PAE enabled 2048 is the max we can do, but SWG crashes if we give it all the RAM sometimes
	if (totalPhysMB >= 2048ULL)
	{
		ramMB = 1536;
	}
	else
	{
		ramMB = static_cast<int>((totalPhysMB * 3ULL) / 4ULL);
	}
#endif

	MemoryManager::setLimit(ramMB, false, false);
}

void externalCommandHandler(const char* command)
{
	const StringId trialNagId("client", "npe_nag_url_trial");
	const StringId rentalNagId("client", "npe_nag_url_rental");

	Unicode::String url;

	if ((Game::getSubscriptionFeatureBits() & ClientSubscriptionFeature::NPENagForTrial) != 0)
	{
		url = trialNagId.localize();
	}

	if (!url.empty())
	{
		Unicode::NarrowString url8 = Unicode::wideToNarrow( url );

		HINSTANCE result = ShellExecute(NULL, "open", url8.c_str(), NULL, NULL, SW_SHOWNORMAL);

		if (reinterpret_cast<INT_PTR>(result) < 32) //Pulled straight from MSDN -ARH
		{
			WARNING(true, ("could not launch external application (%Id)", reinterpret_cast<INT_PTR>(result)));
		}
		else
		{
			Game::quit();
		}
	}
}

// ======================================================================
// Entry point for the application
//
// Return Value:
//
//   Result code to return to the operating system
//
// Remarks:
//
//   This routine should set up the engine, invoke the main game loop,
//   and then tear down the engine.

int WINAPI WinMain(
	HINSTANCE hInstance,      // handle to current instance
	HINSTANCE hPrevInstance,  // handle to previous instance
	LPSTR     lpCmdLine,      // pointer to command line
	int       nCmdShow        // show state of window
	)
{
	if (!SetUserSelectedMemoryManagerTarget())
		SetDefaultMemoryManagerTargetSize();

	return ClientMain(hInstance, hPrevInstance, lpCmdLine, nCmdShow);
}

// ======================================================================
