// inputcfg_test: the 27 input/mouse/keyboard/joystick config keys owned by P11-input-window reach
// their native readers in the wasm64 build. The reader translation units are byte-identical to the native spec
// (logs/p11/inputcfg.sh checks that with cmp before running this), and this test runs them from the published
// wasm64 archives against one cfg text:
//   ConfigClientDirectInput::install (7 keys, KEY_BOOL/KEY_INT/KEY_STRING with native defaults),
//   ConfigClientUserInterface::install (8 keys),
//   CuiPreferences' REGISTER_OPTION / REGISTER_OPTION_USER (Local/CurrentUserOptionManager::registerOption, 16
//   keys incl. the stringized "mouseModeDefault[Game::ST_ground]" names; OptionManager falls back to ConfigFile),
//   CuiAuctionManager's DebugFlags::registerFlag("ClientUserInterface", "vendorTimeout").
// Each key is checked twice: absent (the native default survives) and set to a non-default value (read back).
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedDebug/DebugFlags.h"
#include "sharedFile/FileStreamer.h"
#include "sharedFile/FileStreamerFile.h"
#include "sharedFile/MemoryFile.h"
#include "sharedFile/OsFile.h"
#include "sharedFile/TreeFile.h"
#include "sharedFile/ZlibFile.h"
#include "sharedUtility/LocalMachineOptionManager.h"
#include "sharedUtility/CurrentUserOptionManager.h"
#include "clientDirectInput/ConfigClientDirectInput.h"
#include "clientUserInterface/ConfigClientUserInterface.h"
#include <stdio.h>
#include <string.h>

static int fails, checks;
#define CHECK(c) do { ++checks; if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

namespace
{
	// CuiPreferences.cpp:421-424
	char const * const KeyName = "ClientUserInterface";

	struct BoolOption { char const *name; bool user; bool nativeDefault; bool set; };
	struct IntOption  { char const *name; bool user; int nativeDefault; int set; };

	// CuiPreferences.cpp ms_* initialisers (lines 53-316) and REGISTER_OPTION / REGISTER_OPTION_USER sites (643-798)
	BoolOption const s_boolOptions[] = {
		{ "debugClipboardExamine",                 false, false, true },
		{ "showToolbarCooldownTimer",              false, false, true },
		{ "pointerModeMouseCameraEnabled",         false, true,  false },
		{ "useSwgMouseMap",                        true,  false, true },
		{ "mouseModeDefault[Game::ST_ground]",     true,  false, true },
		{ "mouseModeDefault[Game::ST_space]",      true,  false, true },
		{ "turnStrafesDuringMouseModeToggle",      true,  false, true },
		{ "middleMouseDrivesMovementToggle",       true,  false, true },
		{ "mouseLeftAndRightDrivesMovementToggle", true,  false, true },
	};
	IntOption const s_intOptions[] = {
		{ "cscsAllTime",                   false, 0, 3 },
		{ "cscsMySalesTime",               false, 0, 4 },
		{ "cscsMyBidsTime",                false, 0, 5 },
		{ "cscsAvailableTime",             false, 0, 6 },
		{ "cscsVendorSellerSellingTime",   false, 0, 7 },
		{ "cscsVendorBuyerOffersTime",     false, 0, 8 },
		{ "cscsVendorSellerStockroomTime", false, 0, 9 },
		{ "pilotMouseMode",                false, 0, 2 },   // default PMM_automatic (0)
	};

	bool readBool(BoolOption const &o)
	{
		bool v = o.nativeDefault;
		if (o.user)
			CurrentUserOptionManager::registerOption(v, KeyName, o.name);
		else
			LocalMachineOptionManager::registerOption(v, KeyName, o.name);
		return v;
	}
	int readInt(IntOption const &o)
	{
		int v = o.nativeDefault;
		if (o.user)
			CurrentUserOptionManager::registerOption(v, KeyName, o.name);
		else
			LocalMachineOptionManager::registerOption(v, KeyName, o.name);
		return v;
	}
}

int main()
{
	ExitChain::install();
	ConfigFile::install();
	FileStreamerFile::install();
	FileStreamer::install(false);
	OsFile::install();
	MemoryFile::install();
	ZlibFile::install();
	TreeFile::addSearchAbsolute(0);
	LocalMachineOptionManager::install();
	CurrentUserOptionManager::install();

	// ---- 1. nothing set: every reader keeps its native default ----
	CHECK(ConfigFile::getSection("ClientDirectInput") == NULL);
	CHECK(ConfigFile::getSection("ClientUserInterface") == NULL);
	ConfigClientDirectInput::install();
	CHECK(ConfigClientDirectInput::getUseJoysticks() == true);
	CHECK(ConfigClientDirectInput::getUseJoystick() == 0);
	CHECK(ConfigClientDirectInput::getUseMouse() == true);
	CHECK(ConfigClientDirectInput::getWindowsKeyEnabledWhenFullscreen() == false);
	CHECK(ConfigClientDirectInput::getWindowsKeyEnabledWhenWindowed() == true);
	CHECK(ConfigClientDirectInput::getKeyboardTranslationTable() == NULL);
	CHECK(ConfigClientDirectInput::getEnableForceFeedback() == true);
	ConfigClientUserInterface::install();
	CHECK(ConfigClientUserInterface::getAlwaysSetMouseCursor() == false);
	CHECK(ConfigClientUserInterface::getChatTimestampEnabled() == false);
	CHECK(ConfigClientUserInterface::getPointerModeMouseCameraEnabled() == true);
	CHECK(ConfigClientUserInterface::getMouseModeDefault() == false);
	CHECK(ConfigClientUserInterface::getTurnStrafesDuringMouseModeToggle() == false);
	CHECK(ConfigClientUserInterface::getMiddleMouseDrivesMovementToggle() == false);
	CHECK(ConfigClientUserInterface::getMouseLeftAndRightDrivesMovementToggle() == false);
	CHECK(ConfigClientUserInterface::getSplashTimeoutSeconds() == 5);
	for (size_t i = 0; i < sizeof(s_boolOptions) / sizeof(s_boolOptions[0]); ++i)
		CHECK(readBool(s_boolOptions[i]) == s_boolOptions[i].nativeDefault);
	for (size_t i = 0; i < sizeof(s_intOptions) / sizeof(s_intOptions[0]); ++i)
		CHECK(readInt(s_intOptions[i]) == s_intOptions[i].nativeDefault);
	bool vendorFlag = false;
	DebugFlags::registerFlag(vendorFlag, "ClientUserInterface", "vendorTimeout");   // CuiAuctionManager.cpp:199
	CHECK(vendorFlag == false);
	DebugFlags::unregisterFlag(vendorFlag);

	// ---- 2. every key set to a non-default value (native cfg syntax, as the install's client.cfg chain) ----
	static char const cfg[] =
		"[ClientDirectInput]\n"
		"\tuseJoysticks=false\n"
		"\tuseJoystick=2\n"
		"\tuseMouse=0\n"
		"\twindowsKeyEnabledWhenFullscreen=true\n"
		"\twindowsKeyEnabledWhenWindowed=false\n"
		"\tkeyboardTranslationTable=keyboard_de.iff\n"
		"\tenableForceFeedback=false\n"
		"[ClientUserInterface]\n"
		"\talwaysSetMouseCursor=true\n"
		"\tchatTimestampEnabled=1\n"
		"\tpointerModeMouseCameraEnabled=false\n"
		"\tmouseModeDefault=true\n"
		"\tturnStrafesDuringMouseModeToggle=true\n"
		"\tmiddleMouseDrivesMovementToggle=true\n"
		"\tmouseLeftAndRightDrivesMovementToggle=true\n"
		"\tsplashTimeoutSeconds=12\n"
		"\tdebugClipboardExamine=1\n"
		"\tshowToolbarCooldownTimer=true\n"
		"\tuseSwgMouseMap=true\n"
		"\tcscsAllTime=3\n"
		"\tcscsMySalesTime=4\n"
		"\tcscsMyBidsTime=5\n"
		"\tcscsAvailableTime=6\n"
		"\tcscsVendorSellerSellingTime=7\n"
		"\tcscsVendorBuyerOffersTime=8\n"
		"\tcscsVendorSellerStockroomTime=9\n"
		"\tpilotMouseMode=2\n"
		"\tvendorTimeout=true\n";
	CHECK(ConfigFile::loadFromBuffer(cfg, static_cast<int>(sizeof(cfg) - 1)));
	// the two stringized array keys cannot be written in cfg syntax ('[' starts a section), so they are set the
	// way a cfg line would set any other key: through the section object
	ConfigFile::Section *const ui = ConfigFile::getSection("ClientUserInterface");
	CHECK(ui != NULL);
	if (ui)
	{
		ui->addKey("mouseModeDefault[Game::ST_ground]", "true", false);
		ui->addKey("mouseModeDefault[Game::ST_space]", "1", false);
	}

	ConfigClientDirectInput::install();
	CHECK(ConfigClientDirectInput::getUseJoysticks() == false);
	CHECK(ConfigClientDirectInput::getUseJoystick() == 2);
	CHECK(ConfigClientDirectInput::getUseMouse() == false);
	CHECK(ConfigClientDirectInput::getWindowsKeyEnabledWhenFullscreen() == true);
	CHECK(ConfigClientDirectInput::getWindowsKeyEnabledWhenWindowed() == false);
	CHECK(ConfigClientDirectInput::getKeyboardTranslationTable() && !strcmp(ConfigClientDirectInput::getKeyboardTranslationTable(), "keyboard_de.iff"));
	CHECK(ConfigClientDirectInput::getEnableForceFeedback() == false);
	CHECK(ConfigFile::getKeyInt("ClientDirectInput", "useJoystick", 0) == 2);   // InputMap.cpp:150/207 read the same key
	ConfigClientUserInterface::install();
	CHECK(ConfigClientUserInterface::getAlwaysSetMouseCursor() == true);
	CHECK(ConfigClientUserInterface::getChatTimestampEnabled() == true);
	CHECK(ConfigClientUserInterface::getPointerModeMouseCameraEnabled() == false);
	CHECK(ConfigClientUserInterface::getMouseModeDefault() == true);
	CHECK(ConfigClientUserInterface::getTurnStrafesDuringMouseModeToggle() == true);
	CHECK(ConfigClientUserInterface::getMiddleMouseDrivesMovementToggle() == true);
	CHECK(ConfigClientUserInterface::getMouseLeftAndRightDrivesMovementToggle() == true);
	CHECK(ConfigClientUserInterface::getSplashTimeoutSeconds() == 12);
	for (size_t i = 0; i < sizeof(s_boolOptions) / sizeof(s_boolOptions[0]); ++i)
	{
		bool const v = readBool(s_boolOptions[i]);
		CHECK(v == s_boolOptions[i].set);
		if (v != s_boolOptions[i].set)
			fprintf(stderr, "  option %s\n", s_boolOptions[i].name);
	}
	for (size_t i = 0; i < sizeof(s_intOptions) / sizeof(s_intOptions[0]); ++i)
	{
		int const v = readInt(s_intOptions[i]);
		CHECK(v == s_intOptions[i].set);
		if (v != s_intOptions[i].set)
			fprintf(stderr, "  option %s = %d\n", s_intOptions[i].name, v);
	}
	vendorFlag = false;
	DebugFlags::registerFlag(vendorFlag, "ClientUserInterface", "vendorTimeout");
	CHECK(vendorFlag == true);
	DebugFlags::unregisterFlag(vendorFlag);

	printf("inputcfg_test: %d checks, %d failures\n", checks, fails);
	return fails ? 1 : 0;
}
