// ======================================================================
//
// ClientMain.cpp
// copyright 1998 Bootprint Entertainment
// copyright 2001 Sony Online Entertainment
//
// ======================================================================

#include "FirstSwgClient.h"
#include "ClientMain.h"

#include "clientAnimation/SetupClientAnimation.h"
#include "clientAudio/Audio.h"
#include "clientAudio/SetupClientAudio.h"
#include "clientBugReporting/SetupClientBugReporting.h"
#include "clientDirectInput/DirectInput.h"
#include "clientDirectInput/SetupClientDirectInput.h"
#include "clientGame/Game.h"
#include "clientGame/SetupClientGame.h"
#include "clientGraphics/Graphics.h"
#include "clientGraphics/ScreenShotHelper.h"
#include "clientGraphics/ShaderTemplate.h"
#include "clientGraphics/SetupClientGraphics.h"
#include "clientGraphics/RenderWorld.h"
#include "clientGraphics/VideoList.h"
#include "clientObject/SetupClientObject.h"
#include "clientParticle/SetupClientParticle.h"
#include "clientSkeletalAnimation/SetupClientSkeletalAnimation.h"
#include "clientTerrain/SetupClientTerrain.h"
#include "clientTextureRenderer/SetupClientTextureRenderer.h"
#include "clientUserInterface/CuiChatHistory.h"
#include "clientUserInterface/CuiManager.h"
#include "clientUserInterface/CuiSettings.h"
#include "clientUserInterface/CuiWorkspace.h"
#include "clientGraphics/IndexedTriangleListAppearance.h"
#include "sharedCompression/SetupSharedCompression.h"
#include "sharedDebug/DataLint.h"
#include "sharedDebug/InstallTimer.h"
#include "sharedDebug/SetupSharedDebug.h"
#include "sharedFile/SetupSharedFile.h"
#include "sharedFile/TreeFile.h"
#include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation/ApplicationVersion.h"
#include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation/Branch.h"
#include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation/Binary.h"
#include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation/ConfigFile.h"
#include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation/CrashReportInformation.h"
#include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation/ExitChain.h"
#include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation//Os.h"
#include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation/Production.h"
#include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation/SetupSharedFoundation.h"
#include "../../../../../../engine/shared/library/sharedFoundation/include/public/sharedFoundation/ConfigSharedFoundation.h"
#include "sharedGame/CommoditiesAdvancedSearchAttribute.h"
#include "sharedGame/SetupSharedGame.h"
#include "sharedImage/SetupSharedImage.h"
#include "sharedIoWin/SetupSharedIoWin.h"
#include "sharedLog/SetupSharedLog.h"
#include "sharedLog/LogManager.h"
#include "sharedMath/SetupSharedMath.h"
#include "sharedMath/VectorArgb.h"
#include "sharedMemoryManager/MemoryManager.h"
#include "sharedNetwork/SetupSharedNetwork.h"
#include "sharedNetworkMessages/SetupSharedNetworkMessages.h"
#include "sharedObject/CellProperty.h"
#include "sharedObject/Object.h"
#include "sharedObject/ObjectTemplate.h"
#include "sharedObject/SetupSharedObject.h"
#include "sharedPathfinding/SetupSharedPathfinding.h"
#include "sharedRandom/SetupSharedRandom.h"
#include "sharedRegex/SetupSharedRegex.h"
#include "sharedTerrain/SetupSharedTerrain.h"
#include "sharedTerrain/TerrainAppearance.h"
#include "sharedThread/SetupSharedThread.h"
#include "sharedUtility/CurrentUserOptionManager.h"
#include "sharedUtility/LocalMachineOptionManager.h"
#include "sharedUtility/SetupSharedUtility.h"
#include "sharedXml/SetupSharedXml.h"
#include "swgClientUserInterface/SetupSwgClientUserInterface.h"
#include "swgClientUserInterface/SwgCuiAuctionFilter.h"
#include "swgClientUserInterface/SwgCuiChatWindow.h"
#include "swgClientUserInterface/SwgCuiG15Lcd.h"
#include "swgClientUserInterface/SwgCuiManager.h"
#include "swgSharedNetworkMessages/SetupSwgSharedNetworkMessages.h"


#include "Resource.h"

#include "sharedGame/PlatformFeatureBits.h"

#include <dinput.h>
#include <string>
#include <ctime>
#include <cstdio>

extern void externalCommandHandler(const char*);
#if defined(__EMSCRIPTEN__)
extern void swgInstallControllerVibration();
#endif

#if defined(__EMSCRIPTEN__)
#include "WasmAdmission.h"
#include "WasmResources.h"
#include "sharedThread/HelperPool.h"
#include "sharedFoundation/PerThreadData.h"
#include "sharedFoundation/ThreadBudget.h"
#include <emscripten/threading.h>

extern "C"
{
	extern int swg_glue_plain_numbers;    // SwgGlueNumbers.cpp
	extern int swg_win32_page_no_wait;    // Win32User.cpp

	static int volatile s_logLinesDirect = 1;
	int swg_log_lines_direct() { return s_logLinesDirect; }    // library_swg_log_lines.js
}
#endif

namespace ClientMainNamespace
{
#if defined(__EMSCRIPTEN__)
	void helperPoolFault(char const *what)
	{
		FATAL(true, ("HelperPool: %s", what));
	}

	// The settings are already saved when the exit chain runs (end of ClientMain). This entry comes first in the chain. If a
	// helper does not come back within a second, the chain goes on as after a fatal error: only what must be given back to
	// the system, nothing else is taken apart under the helper's feet.
	void helperPoolRemove()
	{
		// Read this line in every test run: a release needs 0 foreign calls.
		fprintf(stderr, "SWG helpers: %u pieces done by helpers, %u foreign calls\n", HelperPool::getPiecesByHelpers(), HelperPool::getForeignCalls());
		if (!HelperPool::remove())
			PerThreadData::setExitChainFataling(true);
	}

	void helperBegin() { PerThreadData::threadInstall(); }
	void helperEnd()   { PerThreadData::threadRemove(); }

	// How the game talks to the page. Every switch only saves time; 0 gives the former way.
	void installGlueSwitches()
	{
		swg_glue_plain_numbers = ConfigFile::getKeyBool("ClientGraphics", "plainGlueNumbers", true) ? 1 : 0;
		SwgLive::at("plainGlueNumbers", swg_glue_plain_numbers);
		s_logLinesDirect = ConfigFile::getKeyBool("SharedFoundation", "logLinesDirect", true) ? 1 : 0;
		swg_win32_page_no_wait = ConfigFile::getKeyBool("SharedFoundation", "pageMessagesNoWait", true) ? 1 : 0;
		int const helpers = HelperPool::helpersFor(ThreadBudget::getThreads(ThreadBudget::K_helpers), ConfigFile::getKeyInt("SharedThread", "helpers", 0));
		if (helpers > 0)
		{
			HelperPool::setFaultHandler(helperPoolFault);
			HelperPool::setForeignCallStops(ConfigFile::getKeyBool("SharedThread", "stopOnForeignCall", PRODUCTION == 0));    // on in test runs; for players such a call is a plain loop
			HelperPool::install(helpers, helperBegin, helperEnd);
			ExitChain::add(helperPoolRemove, "HelperPool::remove", 1000000, true);
		}
	}
#endif

	void installConfigFileOverride ()
	{
		AbstractFile * const abstractFile = TreeFile::open ("misc/override.cfg", AbstractFile::PriorityData, true);
		if (abstractFile)
		{
			int const length = abstractFile->length ();
			byte * const data = abstractFile->readEntireFileAndClose ();
			IGNORE_RETURN (ConfigFile::loadFromBuffer (reinterpret_cast<char const *> (data), length));
			delete [] data;
			delete abstractFile;
		}
	}
}

using namespace ClientMainNamespace;

// ======================================================================
static int finishClient(HANDLE semaphore, int result)
{
	SetupSharedFoundation::remove();
	SetupSharedThread::remove();

	if (semaphore)
		CloseHandle(semaphore);
	return result;
}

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

int ClientMain(
	HINSTANCE hInstance,      // handle to current instance
	HINSTANCE hPrevInstance,  // handle to previous instance
	LPSTR     lpCmdLine,      // pointer to command line
	int       nCmdShow        // show state of window
)
{
	UNREF(hPrevInstance);
	UNREF(nCmdShow);


	//-- thread
	SetupSharedThread::install();

	//-- debug
	SetupSharedDebug::install(4096);

	InstallTimer rootInstallTimer("root");

	char clientWindowName[128] = "Star Wars Galaxies";

#if PRODUCTION != 1
	snprintf(clientWindowName, sizeof(clientWindowName), "SwgClient (%s.%s)", Branch().getBranchName().c_str(), ApplicationVersion::getPublicVersion());
	clientWindowName[sizeof(clientWindowName) - 1] = '\0';
#endif


	//-- foundation
	SetupSharedFoundation::Data data(SetupSharedFoundation::Data::D_game);
	data.windowName = clientWindowName;
	data.windowNormalIcon = LoadIcon(hInstance, MAKEINTRESOURCE(IDI_ICON1));
	data.windowSmallIcon = LoadIcon(hInstance, MAKEINTRESOURCE(IDI_ICON2));
	data.hInstance = hInstance;
	data.commandLine = lpCmdLine;
#if PRODUCTION == 0
	data.configFile = "client_d.cfg";
#else
	data.configFile = "client.cfg";
#endif
	data.clockUsesSleep = true;
	data.minFrameRate = 1.f;
	data.frameRateLimit = 60.f; // the original limit; only without a saved [SharedFoundation] frameRateLimit
#if PRODUCTION
	data.demoMode = true;
#endif
	data.writeMiniDumps = true; // SWG Source Change - Just always write crash log .txt files, there's no reason not to

	SetupSharedFoundation::install(data);

	REPORT_LOG(true, ("ClientMain: Command Line = \"%s\"\n", lpCmdLine));
	REPORT_LOG(true, ("ClientMain: Memory size = %i MB\n", MemoryManager::getLimit()));

	// check for any config file entries
	if (ConfigFile::isEmpty())
		FATAL(true, ("Config file not specified"));

	InstallTimer::checkConfigFile();
#if defined(__EMSCRIPTEN__)
	installGlueSwitches();
#endif

	SetLastError(0);
	HANDLE semaphore = CreateSemaphore(NULL, 0, 1, "SwgClientInstanceRunning");
	if (GetLastError() == ERROR_ALREADY_EXISTS && !ConfigFile::getKeyBool("SwgClient", "allowMultipleInstances", PRODUCTION ? false : true))
	{
		MessageBox(NULL, "Another instance of this application is already running.  Application will now close.", NULL, MB_OK | MB_ICONSTOP);
	}
	else
	{
		{
			uint32 gameFeatures = ConfigFile::getKeyInt("Station", "gameFeatures", 0) & ~ConfigFile::getKeyInt("ClientGame", "gameBitsToClear", 0);
			// hack to set retail if beta or preorder
			if (ConfigFile::getKeyBool("ClientGame", "setJtlRetailIfBetaIsSet", 0))
			{
				if (gameFeatures & (ClientGameFeature::SpaceExpansionBeta | ClientGameFeature::SpaceExpansionPreOrder))
					gameFeatures |= ClientGameFeature::SpaceExpansionRetail;
			}

			//-- set ep3 retail if beta or preorder
			if (gameFeatures & (ClientGameFeature::Episode3PreorderDownload))
				gameFeatures |= ClientGameFeature::Episode3ExpansionRetail;

			//-- set Obiwan retail if beta or preorder
			if (gameFeatures & ClientGameFeature::TrialsOfObiwanPreorder)
				gameFeatures |= ClientGameFeature::TrialsOfObiwanRetail;
			Game::setGameFeatureBits(gameFeatures);
			Game::setSubscriptionFeatureBits(ConfigFile::getKeyInt("Station", "subscriptionFeatures", 0));
			Game::setExternalCommandHandler(externalCommandHandler);
		}

		{
			SetupSharedCompression::Data data;
			data.numberOfThreadsAccessingZlib = 3;
			SetupSharedCompression::install(data);
		}

		//-- Regular expression support.
		SetupSharedRegex::install();

		//-- file
		{
			// figure out what skus we need to support in the tree file system
			uint32 skuBits = 0;
			if ((Game::getGameFeatureBits() & ClientGameFeature::Base) != 0)
				skuBits |= BINARY1(0001);
			if ((Game::getGameFeatureBits() & ClientGameFeature::SpaceExpansionRetail) != 0)
				skuBits |= BINARY1(0010);
			if ((Game::getGameFeatureBits() & ClientGameFeature::Episode3ExpansionRetail) != 0)
				skuBits |= BINARY1(0100);
			if ((Game::getGameFeatureBits() & ClientGameFeature::TrialsOfObiwanRetail) != 0)
				skuBits |= BINARY1(1000);

			SetupSharedFile::install(true, skuBits);
#if defined(__EMSCRIPTEN__)
			// All search nodes and the MemoryFile and ZlibFile allocators
			// must be installed before opening effective archive members.
			if (!WasmAdmission::verify(skuBits))
			{
				rootInstallTimer.manualExit();
				return finishClient(semaphore, 1);
			}
			WasmResources::install();
#endif
		}

		installConfigFileOverride();

		//-- math
		SetupSharedMath::install();

		//-- utility
		SetupSharedUtility::Data setupUtilityData;
		SetupSharedUtility::setupGameData(setupUtilityData);
		setupUtilityData.m_allowFileCaching = true;
		SetupSharedUtility::install(setupUtilityData);

		//-- random
		SetupSharedRandom::install(static_cast<uint32>(time(NULL)));

		SetupSharedLog::install("SwgClient");

#if defined(__EMSCRIPTEN__)
		swgInstallControllerVibration();
#endif

		//-- image
		SetupSharedImage::Data setupImageData;
		SetupSharedImage::setupDefaultData(setupImageData);
		SetupSharedImage::install(setupImageData);

		//-- network
		SetupSharedNetwork::SetupData  networkSetupData;
		SetupSharedNetwork::getDefaultClientSetupData(networkSetupData);
		SetupSharedNetwork::install(networkSetupData);

		SetupSharedNetworkMessages::install();
		SetupSwgSharedNetworkMessages::install();

		//-- object
		SetupSharedObject::Data setupObjectData;
		SetupSharedObject::setupDefaultGameData(setupObjectData);
		setupObjectData.useTimedAppearanceTemplates = true;
		// we want the SlotIdManager initialized, and we need the associated hardpoint names loaded.
		SetupSharedObject::addSlotIdManagerData(setupObjectData, true);
		// we want CustomizationData support on the client.
		SetupSharedObject::addCustomizationSupportData(setupObjectData);
		SetupSharedObject::addMovementTableData(setupObjectData);
		SetupSharedObject::install(setupObjectData);

		//-- game
		SetupSharedGame::Data setupSharedGameData;

		setupSharedGameData.setUseGameScheduler(true);
		setupSharedGameData.setUseMountValidScaleRangeTable(true);
		setupSharedGameData.m_debugBadStringsFunc = CuiManager::debugBadStringIdsFunc;
		SetupSharedGame::install(setupSharedGameData);

		CommoditiesAdvancedSearchAttribute::install();
		SwgCuiAuctionFilter::buildAttributeFilterDisplayString(); // must be called after CommoditiesAdvancedSearchAttribute::install()

		//-- terrain
		SetupSharedTerrain::Data setupSharedTerrainData;
		SetupSharedTerrain::setupGameData(setupSharedTerrainData);
		SetupSharedTerrain::install(setupSharedTerrainData);

		//-- SharedXml
		SetupSharedXml::install();

		//-- pathfinding
		SetupSharedPathfinding::install();

		//-- setup client

		//-- audio
		SetupClientAudio::install();

		//-- graphics
		SetupClientGraphics::Data setupGraphicsData;
		setupGraphicsData.screenWidth = 1024;
		setupGraphicsData.screenHeight = 768;
		setupGraphicsData.alphaBufferBitDepth = 0;
		SetupClientGraphics::setupDefaultGameData(setupGraphicsData);

		if (SetupClientGraphics::install(setupGraphicsData))
		{
			VideoList::install(Audio::getMilesDigitalDriver());

			//-- directinput
			SetupClientDirectInput::install(hInstance, Os::getWindow(), DIK_LCONTROL, Graphics::isWindowed);
			DirectInput::setScreenShotFunction(ScreenShotHelper::screenShot);
			DirectInput::setToggleWindowedModeFunction(Graphics::toggleWindowedMode);
			DirectInput::setRequestDebugMenuFunction(Os::requestPopupDebugMenu);
			Os::setLostFocusHookFunction(DirectInput::unacquireAllDevices);

			//-- object
			SetupClientObject::Data setupClientObjectData;
			SetupClientObject::setupGameData(setupClientObjectData);
			SetupClientObject::install(setupClientObjectData);

			//-- animation and skeletal animation
			SetupClientAnimation::install();

			SetupClientSkeletalAnimation::Data  saData;
			SetupClientSkeletalAnimation::setupGameData(saData);
			SetupClientSkeletalAnimation::install(saData);

			//-- texture renderer
			SetupClientTextureRenderer::install();

			//-- terrain
			SetupClientTerrain::install();

			//-- particle system
			SetupClientParticle::install();

			//-- game
			SetupClientGame::Data data;
			SetupClientGame::setupGameData(data);
			SetupClientGame::install(data);

			CuiManager::setImplementationInstallFunctions(SwgCuiManager::install, SwgCuiManager::remove, SwgCuiManager::update);
			CuiManager::setImplementationTestFunction(SwgCuiManager::test);

			SetupClientBugReporting::install();

			//-- iowin
			SetupSharedIoWin::install();

			//-- setup the client user interface.
			SetupSwgClientUserInterface::install();

			//-- G15 LCD
			SwgCuiG15Lcd::initializeLcd();

			//-- run game
			rootInstallTimer.manualExit();
			SetupSharedFoundation::callbackWithExceptionHandling(Game::run);

			//-- save options
			// @todo: write a flexible options load/save system, both of ours suck
			CuiWorkspace * workspace = CuiWorkspace::getGameWorkspace();
			if (workspace != NULL)
			{
				workspace->saveAllSettings();
				SwgCuiChatWindow * chatWindow = safe_cast<SwgCuiChatWindow *>(workspace->findMediatorByType(typeid(SwgCuiChatWindow)));
				if (chatWindow != NULL)
					chatWindow->saveSettings();
			}
			CuiSettings::save();
			CuiChatHistory::save();
			CurrentUserOptionManager::save();
			LocalMachineOptionManager::save();
		}
	}

	return finishClient(semaphore, 0);

}
// ======================================================================
