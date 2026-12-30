// Headless collaborators for the production input and context handlers extracted by cui_input_test.sh.
#include <cassert>
#include <cstdio>
#include <vector>
#include "UIMessage.h"

#ifdef __EMSCRIPTEN__
static_assert(sizeof(void *) == 8, "Expected a Memory64 test");
#endif

using real = float;
unsigned short UIMessage::Enter = 13, UIMessage::Escape = 27, UIMessage::Tab = 9;

struct UIWidget
{
	int detached = 0;
	std::vector<UIMessage> messages;
	void Detach(int) { ++detached; }
	UIWidget * GetParentWidget() { return nullptr; }
	UIWidget * FindFirstContextCapableWidget(bool) { return this; }
	UIPoint GetWorldLocation() const { return UIPoint(); }
	bool ProcessMessage(UIMessage const & msg) { messages.push_back(msg); return true; }
};

struct Page
{
	UIWidget widget;
	std::vector<UIPoint> releases;
	UIWidget * GetWidgetFromPoint(UIPoint, bool) { return &widget; }
	void ReleaseMouseLock(UIPoint point) { releases.push_back(point); }
};

struct UIManager
{
	struct ContextInfo
	{
		bool pending = false;
		long countdown = 0;
		UIPoint requestPoint;
		short requestData = 0;
		bool update(long);
		void reset();
	} mContextInfo, mContextInfoAlternate;
	bool mDrawCursor = false, mUpdateUnderMouse = false, mAttemptToDrag = false;
	UIWidget *mMouseDownControl = nullptr, *mDraggedSource = nullptr, *mDraggedControl = nullptr;
	Page * mRootPage = nullptr;
	static UIManager & gUIManager() { static UIManager manager; return manager; }
	Page * GetRootPage() { return mRootPage; }
	void DrawCursor(bool);
	void ClearMouseDownControl();
	void CancelMouseInput();
	void AbortDragAndDrop(UIWidget *);
	void SetDragEcho(UIWidget * source, UIWidget * echo, UIPoint const &)
	{
		mDraggedSource = source;
		mDraggedControl = echo;
	}
	void ResetTooltipCountdown() {}
	void ResetHoverPressCountdown() {}
	void heartbeat(long Ticks)
	{
#include "context.inc"
	}
};

namespace CuiManager { namespace InputManager {
	bool x = true, y = true;
	void setPointerMotionCapturedByUiX(bool captured) { x = captured; }
	void setPointerMotionCapturedByUiY(bool captured) { y = captured; }
}}
namespace CuiConversationManager { bool stop() { return true; } }
enum { IOET_WindowOpen, IOET_WindowClose, IOET_WindowKill, IOET_Prepare, IOET_Count, IOET_InputReset, IOR_Pass };
enum Command { Left, Up, Discard, Double, Single, AltTab };
struct Queue
{
	std::vector<int> commands;
	int getNumberOfMessages() const { return static_cast<int>(commands.size()); }
	void getMessage(int i, int * message, real * value) const { *message = commands.at(i); *value = 0; }
};

struct CuiIoWin
{
	enum MouseLookState { MouseLookState_Disabled, MouseLookState_Move, MouseLookState_Avatar };
	MouseLookState ms_mouseLookState = MouseLookState_Disabled, ms_lastMouseLookState = MouseLookState_Disabled;
	bool pointer = true, m_discardCurrentMessage = false;
	int mapResets = 0;
	UIManager * uiManager = &UIManager::gUIManager();
	std::vector<UIMessage> received;

	bool getPointerInputActive() const { return pointer; }
	MouseLookState getMouseLookState() const { return ms_mouseLookState; }
	void setMouseLookState(MouseLookState);
	void resetInputMaps() { ++mapResets; }
	int event(int type)
	{
		switch (type)
		{
#include "reset.inc"
		}
		return -1;
	}

	bool parseMessage(int command, real, UIMessage & msg)
	{
		switch (command)
		{
			case Discard: m_discardCurrentMessage = true; break;
			case Double: msg.Type = UIMessage::LeftMouseDown; msg.Data = 1; break;
			case Single: msg.Type = UIMessage::RightMouseDown; break;
			case AltTab: msg.Type = UIMessage::KeyDown; msg.Keystroke = UIMessage::Tab; break;
			default: msg.Type = UIMessage::KeyRepeat; msg.Keystroke = command; break;
		}
		return true;
	}
	bool processUiMessage(UIManager *, UIMessage const & msg) { received.push_back(msg); return true; }
	bool dispatch(Queue queue, bool alt = false)
	{
		Queue const * m_messageQueue = &queue;
		UIMessage msg;
		msg.Modifiers.LeftAlt = alt;
		bool retval = false;
		received.clear();
#include "dispatch.inc"
		return retval;
	}
};

#include "methods.inc"

int main()
{
	CuiIoWin io;
	assert(!io.dispatch({{}}));
	assert(io.dispatch({{Left, Up}}));
	assert(io.received.size() == 2 && io.received[0].Keystroke == Left && io.received[1].Keystroke == Up);
	assert(io.dispatch({{Discard, Up}}) && io.received.size() == 1 && io.received[0].Keystroke == Up);
	assert(io.dispatch({{Double, Single}}) && io.received.size() == 3);
	assert(io.received[1].Type == UIMessage::LeftMouseDoubleClick && io.received[2].Type == UIMessage::RightMouseDown);
	assert(io.dispatch({{AltTab, Up}}, true) && io.mapResets == 1 && io.received.size() == 1);
	assert(io.received[0].Modifiers.LeftAlt && io.received[0].Keystroke == Up);
	puts("PASS simultaneous repeats, discarded commands, isolated double-click and Alt-Tab");

	Page page;
	UIManager & ui = *io.uiManager;
	ui.mRootPage = &page;
	ui.mContextInfo = {true, 0, UIPoint(10, 20), 0};
	ui.heartbeat(1);
	ui.mContextInfoAlternate = {true, 1, UIPoint(70, 80), 1};
	ui.heartbeat(1);
	assert(page.releases.size() == 1 && page.releases[0] == UIPoint(10, 20));
	ui.heartbeat(1);
	assert(page.releases.size() == 2 && page.releases[1] == UIPoint(70, 80));
	assert(page.widget.messages.size() == 2 && page.widget.messages.back().Data == 1);
	puts("PASS primary then held alternate context at a different point");

	UIWidget dragged;
	ui.mContextInfo.pending = ui.mContextInfoAlternate.pending = true;
	ui.mMouseDownControl = &page.widget;
	ui.mDraggedSource = ui.mDraggedControl = &dragged;
	ui.mAttemptToDrag = true;
	io.setMouseLookState(CuiIoWin::MouseLookState_Move);
	assert(io.event(IOET_Prepare) == IOR_Pass && io.ms_mouseLookState == CuiIoWin::MouseLookState_Move);
	assert(io.event(IOET_InputReset) == IOR_Pass);
	assert(io.mapResets == 1); // Only Alt-Tab requested another map reset.
	assert(io.ms_mouseLookState == CuiIoWin::MouseLookState_Disabled && io.ms_lastMouseLookState == CuiIoWin::MouseLookState_Disabled);
	assert(ui.mDrawCursor && !CuiManager::InputManager::x && !CuiManager::InputManager::y);
	assert(!ui.mMouseDownControl && page.widget.detached == 1 && !ui.mAttemptToDrag);
	assert(!ui.mDraggedSource && !ui.mDraggedControl && dragged.messages.size() == 1);
	assert(dragged.messages[0].Type == UIMessage::DragCancel);
	assert(!ui.mContextInfo.pending && !ui.mContextInfoAlternate.pending);
	assert(page.releases.back().x < 0 && page.releases.back().y < 0);
	ui.heartbeat(2);
	assert(page.widget.messages.size() == 2);
	ui.mRootPage = nullptr;
	io.pointer = false;
	io.setMouseLookState(CuiIoWin::MouseLookState_Avatar);
	assert(io.event(IOET_InputReset) == IOR_Pass && !ui.mDrawCursor);
	assert(io.event(IOET_InputReset) == IOR_Pass && !ui.mDrawCursor && dragged.messages.size() == 1);
	puts("PASS reset cancels mouse look, capture, drag and pending menus without a click");
}
