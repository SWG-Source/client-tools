// Run ui_behavior_test.py to compile these fixtures with the current game sources.
#include <algorithm>
#include <cassert>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <type_traits>
#include "CameraTransition.h"
#include "SwgCuiMahjongGame.h"

#ifndef _WIN32
#include <strings.h>
#define _stricmp strcasecmp
#endif
#define UI_MEMORY_BLOCK_MANAGER_INTERFACE
#define UI_MEMORY_BLOCK_MANAGER_IMPLEMENTATION(type, count)
#define UI_UNREF(x) ((void)(x))
#define IGNORE_RETURN(x) ((void)(x))
template<class K, class V, class C> struct ui_stdmap { using fwd = std::map<K, V, C>; };
#include "UIPacking.cpp"

// Only supply the widget boundary. Use the actual packing names and resize math.
struct UIWidget
{
    struct PropertyName { enum { PackSize }; };
    struct Size { int x, y; };
    UIWidget *parent = nullptr;
    int maxHeight = 24, height = 0;
    UIPacking::SizeInfo widthRule, heightRule;

    UIWidget *GetParentWidget() { return parent; }
    Size GetMaximumSize() { return {960, maxHeight}; }
    void SetHeight(int value) { height = value; }
    bool SetPropertyNarrow(int key, std::string const &value)
    {
        static UIPacking::Manager packing;
        auto comma = value.find(',');
        assert(key == PropertyName::PackSize && comma != std::string::npos);
        auto x = packing.getSizeInfo(value.substr(0, comma));
        auto y = packing.getSizeInfo(value.substr(comma + 1));
        assert(x && y);
        widthRule = *x;
        heightRule = *y;
        widthRule.resetInfo(450, 480);
        heightRule.resetInfo(height, 620);
        return true;
    }
};

static void activate(UIWidget *m_changeGalaxy, UIWidget *m_recommendedGalaxy)
{
#include "row.inc"
}

static void checkGalaxy()
{
    UIWidget button, label, row, other;
    button.parent = label.parent = &row;
    for (int h : {0, 12, 24})
    {
        row.height = h;
        activate(&button, &label);
        assert(row.height == 24);
        for (int parent : {320, 480, 720})
        {
            assert(row.widthRule.performPacking(10, 460, parent) == parent - 30);
            assert(row.heightRule.performPacking(18, 18 + row.height, parent) == 24);
        }
    }
    row.height = 7;
    row.maxHeight = 32;
    activate(&button, &label);
    assert(row.height == 7);
    row.maxHeight = 24;
    button.parent = &other;
    activate(&button, &label);
    assert(row.height == 7 && other.height == 0);
    button.parent = label.parent = nullptr;
    activate(&button, &label);
}

static bool modeless;
static int notices;
namespace CuiPreferences { bool getUseModelessInterface() { return modeless; } }
namespace CuiStringIds { struct Message { int localize() const { return 0; } } chase_camera_on, chase_camera_off; }
namespace CuiSystemMessageManager { void sendFakeSystemMessage(int) { ++notices; } }
struct FreeChaseCamera
{
#include "mode.inc"
    static void setCameraMode(CameraMode);
    static CameraMode getCameraMode();
    static void tick(int toggles, float &m_yaw_w, float &m_offsetYaw_w);
};
#include "settings.inc"
#include "accessors.inc"

void FreeChaseCamera::tick(int toggles, float &m_yaw_w, float &m_offsetYaw_w)
{
#include "start.inc"
    enum { CM_chaseCamera };
    bool m_spinning = toggles > 0;
    while (toggles-- > 0)
        switch (CM_chaseCamera)
        {
#include "toggle.inc"
        }
    assert(!m_spinning);
#include "yaw.inc"
}

namespace CuiIoWin
{
    enum MouseLookState { Neutral, MouseLookState_Camera, MouseLookState_Move, MouseLookState_Avatar };
    MouseLookState getMouseLookState() { return Neutral; }
}

struct Player
{
    float speed = 0.f;
    int samples = 0;
    float getCurrentSpeed() { ++samples; return speed; }
    float getMaximumTurnRate(float) const { return 1.f; }
};

static float modelessOrbit(Player *playerCreatureController)
{
    Player *creatureObject = playerCreatureController;
#include "speed.inc"
    bool const useModeless = true;
    bool shouldLock = false;
    float m_yaw_w = 1.f, m_offsetYaw_w = .5f;
    float const elapsedTime = 1.f / 60.f, cs_cameraSnapBackSpeedModifier = 6.5f;
#include "orbit.inc"
    assert(!shouldLock && m_yaw_w == 1.f);
    return m_offsetYaw_w;
}

static void checkCamera()
{
    // A ship may have no player controller. Only a moving avatar recenters the view.
    assert(modelessOrbit(nullptr) == .5f);
    Player avatar;
    assert(modelessOrbit(&avatar) == .5f && avatar.samples == 1);
    avatar.speed = 2.f;
    float const reduced = modelessOrbit(&avatar);
    assert(reduced > 0.f && reduced < .5f && avatar.samples == 2);

    using Camera = FreeChaseCamera;
    for (int saved : {0, 1, 42})
        for (int toggles : {0, 1, 2})
        {
            ms_cameraMode = saved;
            modeless = true;
            notices = 0;
            float yaw = 1.f, offset = .5f;
            Camera::tick(toggles, yaw, offset);
            assert(Camera::getCameraMode() == Camera::CM_chase);
            assert(ms_cameraMode == saved && notices == 0 && yaw == 1.f && offset == .5f);
            modeless = false;
            bool const free = saved == Camera::CM_free;
            assert(Camera::getCameraMode() == (free ? Camera::CM_free : Camera::CM_chase));
            Camera::tick(toggles, yaw, offset);
            bool const nowFree = free != (toggles % 2 != 0);
            assert(Camera::getCameraMode() == (nowFree ? Camera::CM_free : Camera::CM_chase));
            assert(notices == toggles && yaw + offset == 1.5f && offset == (nowFree ? 0.f : .5f));
        }
}

class UICanvas;
class AbstractFile;
class Vector;
#include "factories.inc"
#include "owner.inc"
static_assert(std::has_virtual_destructor<UICanvasFactory>::value, "canvas teardown");
static_assert(std::has_virtual_destructor<AbstractFileFactory>::value, "localization teardown");
static_assert(std::has_virtual_destructor<ParticleEmitterShape>::value, "emitter replacement");

static int destroyed;
struct Score : MahjongGame::ScoreKeeper
{
    ~Score() override { ++destroyed; }
    void setOwner(MahjongGame *) override {}
    void gameStarted() override {}
    void moveExecuted(MahjongGame::Move const &) override {}
    void undoPerformed(MahjongGame::Move const &) override {}
    void shufflePerformed() override {}
    int getScore() override { return 0; }
};

int main()
{
    checkGalaxy();
    checkCamera();
    { MahjongGame game(new Score); }
    assert(destroyed == 1);
    std::puts("Galaxy packing, camera preferences and virtual destruction passed");
}
