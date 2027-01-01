// Recording stand-ins for the client classes app/src/SaveCheckpoint.cpp calls (save_checkpoint_app_test.cpp).
#pragma once
#include <string>
#include <typeinfo>
#define IGNORE_RETURN(x) static_cast<void>(x)
template <class T, class U> T safe_cast(U *p) { return static_cast<T>(p); }
extern std::string g_log;
extern bool g_over, g_loading, g_player, g_needHud, g_ground, g_haveWorkspace;
struct Scene { virtual ~Scene() {} };
struct GroundScene : Scene {};
struct Game { static bool isOver() { return g_over; } static Scene *getScene(); static bool isSceneLoading() { return g_loading; } static void *getPlayerCreature() { return g_player ? &g_player : 0; } };
struct CuiMediator { virtual ~CuiMediator() {} };
struct SwgCuiChatWindow : CuiMediator { void saveSettings() const { g_log += "chat "; } };
struct CuiWorkspace { static CuiWorkspace *getGameWorkspace(); void saveAllSettings() const { g_log += "all "; } CuiMediator *findMediatorByType(std::type_info const &); };
struct SwgCuiHudFactory { static bool shouldCreateInterface() { return g_needHud; } };
struct CuiSettings { static void save() { g_log += "uis "; } };
struct CuiChatHistory { static void save() { g_log += "cht "; } };
struct CurrentUserOptionManager { static void save() { g_log += "opt "; } };
struct LocalMachineOptionManager { static void save() { g_log += "lmo "; } };
struct CuiCachedAvatarManager { static bool saveScenePlayer() { g_log += "ca "; return true; } };
struct ChatLogManager { static void flush() { g_log += "log "; } };
