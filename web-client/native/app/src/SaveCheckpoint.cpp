// ======================================================================
//
// SaveCheckpoint.cpp  (Claude FILES lane, R2-FILES-01; browser only)
//
// Natively the window's X ends Game::run and ClientMain.cpp:500-515 then
// saves the player's settings, chat history and options. A browser tab is
// gone before that chain can write a file, so the page asks for the same
// chain earlier, without closing (library_swg_win32.js "close": once a
// minute, page hidden, leave prompt). Win32User.cpp calls this on the game
// thread from Os::update, at the start of a frame.
//
// The calls and their order are ClientMain's; then ~GroundScene's character
// preview, which native reaches later in the same shutdown. The buffered
// chat-log lines (ChatLogManager::remove) go first. The files are stored as
// every other file the client writes; nothing about the store changes.
//
// The minute save asks for one part per frame, so no frame waits for all.
//
// ======================================================================

#include "FirstSwgClient.h"

#include "clientGame/ChatLogManager.h"
#include "clientGame/Game.h"
#include "clientGame/GroundScene.h"
#include "clientUserInterface/CuiCachedAvatarManager.h"
#include "clientUserInterface/CuiChatHistory.h"
#include "clientUserInterface/CuiSettings.h"
#include "clientUserInterface/CuiWorkspace.h"
#include "sharedFile/SettingsWriter.h"
#include "sharedUtility/CurrentUserOptionManager.h"
#include "sharedUtility/LocalMachineOptionManager.h"
#include "swgClientUserInterface/SwgCuiChatWindow.h"
#include "swgClientUserInterface/SwgCuiHudFactory.h"

#include <emscripten/emscripten.h>
#include <typeinfo>

void swgBrowserCheckpointCuiSettings(bool begin);     // patches/ CuiSettings.cpp
void swgBrowserCheckpointCuiChatHistory(bool begin);  // patches/ CuiChatHistory.cpp

enum { P_chatLog = 1, P_windows = 2, P_chatHistory = 4, P_userOptions = 8, P_machineOptions = 16, P_character = 32, P_count = 6, P_leaving = 64 };   // P_leaving: not a file; the leave prompt is about to open

// Counters for tests and the page: [0] saves run, [1] requests refused (not in the world), [2] last save, microseconds,
// [3 + n] the longest that part n has taken, microseconds.
static int s_saveStats[3 + P_count];
extern "C" EMSCRIPTEN_KEEPALIVE int *swg_save_stats() { return s_saveStats; }

extern "C" void swg_browser_save_checkpoint(int const parts)
{
	// Only with a character fully in the world and its HUD built: before that the settings maps are empty or belong to
	// another character (SwgCuiHudFactory::createHudIfNeeded loads them), and while zoning they are being replaced.
	CuiWorkspace * const workspace = CuiWorkspace::getGameWorkspace();
	if (Game::isOver() || !dynamic_cast<GroundScene *>(Game::getScene()) || Game::isSceneLoading() ||
	    !Game::getPlayerCreature() || !workspace || SwgCuiHudFactory::shouldCreateInterface())
	{
		++s_saveStats[1];
		if (parts & P_leaving)
			SettingsWriter::flushLeaving();
		else if (parts & (parts - 1))
			SettingsWriter::flush();
		return;
	}

	double const start = emscripten_get_now();
	for (int n = 0; n < P_count; ++n)
	{
		if (!(parts & (1 << n)))
			continue;
		double const partStart = emscripten_get_now();
		switch (1 << n)
		{
		case P_chatLog:
			ChatLogManager::flush();
			break;
		case P_windows:
		case P_chatHistory:
			{
				// The open windows write both maps; each part stores one of them.
				swgBrowserCheckpointCuiSettings(true);
				swgBrowserCheckpointCuiChatHistory(true);
				workspace->saveAllSettings();
				SwgCuiChatWindow * const chatWindow = safe_cast<SwgCuiChatWindow *>(workspace->findMediatorByType(typeid(SwgCuiChatWindow)));
				if (chatWindow != NULL)
					chatWindow->saveSettings();
				if (1 << n == P_windows)
					CuiSettings::save();
				else
					CuiChatHistory::save();
				swgBrowserCheckpointCuiChatHistory(false);
				swgBrowserCheckpointCuiSettings(false);
			}
			break;
		case P_userOptions:
			CurrentUserOptionManager::save();
			break;
		case P_machineOptions:
			LocalMachineOptionManager::save();
			break;
		case P_character:
			IGNORE_RETURN(CuiCachedAvatarManager::saveScenePlayer());
			break;
		}
		int const us = static_cast<int>((emscripten_get_now() - partStart) * 1000.0);
		if (us > s_saveStats[3 + n])
			s_saveStats[3 + n] = us;
	}
	// The settings files wait a moment before they are written (SettingsWriter). When the page hides or goes away there
	// may be no later frame. The minute save asks for one part at a time and lets them wait.
	// Only the leave prompt writes unchanged files again (last tab to close wins): a tab that is merely hidden may be older
	// than the one the player goes to.
	if (parts & P_leaving)
		SettingsWriter::flushLeaving();
	else if (parts & (parts - 1))
		SettingsWriter::flush();
	s_saveStats[2] = static_cast<int>((emscripten_get_now() - start) * 1000.0);
	++s_saveStats[0];
}

// ======================================================================
