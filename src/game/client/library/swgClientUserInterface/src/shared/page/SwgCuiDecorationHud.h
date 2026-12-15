//===================================================================
//
// SwgCuiDecorationHud.h
//
// Decoration mode: a modal mediator, modelled on SwgCuiStructurePlacement.
// Entered from the client-only "Move with Gizmo" / "Decoration Mode" radial
// items under the server's ITEM_MOVE root (CuiRadialMenuManager).
//
// M2: left-click picks an item (cell-aware ray cast); only items inside
// the house the player is standing in can be selected. Hover names the item.
//
// M3: the free camera (DecorCamera) draws a selection box and the gizmo
// (move arrows or rotation rings, picked with the panel's mode buttons).
//
// M1: switch to the free camera with the HUD off, show the decoration
// panel, drive the camera with right-drag / mouse wheel (WASD comes from the
// free camera's own input map), and leave with Esc or the Exit button.
//
//===================================================================

#ifndef INCLUDED_SwgCuiDecorationHud_H
#define INCLUDED_SwgCuiDecorationHud_H

#include "UIEventCallback.h"
#include "clientUserInterface/CuiMediator.h"
#include "sharedFoundation/NetworkId.h"

class ClientObject;
class UIButton;
class UIText;
class UIWidget;

//===================================================================

class SwgCuiDecorationHud : public UIEventCallback, public CuiMediator
{
public:

	explicit SwgCuiDecorationHud (UIPage & page);

	virtual bool OnMessage       (UIWidget * context, const UIMessage & msg);
	virtual void OnButtonPressed (UIWidget * context);

	virtual void performActivate   ();
	virtual void performDeactivate ();

	void         setTarget (NetworkId const & target);

	//-- true if the decoration page was loaded from the UI data
	//-- (it comes from a ui_root.ui override, not from the stock archives)
	static bool  isPageAvailable ();

private:

	virtual ~SwgCuiDecorationHud ();
	SwgCuiDecorationHud (SwgCuiDecorationHud const &);
	SwgCuiDecorationHud & operator= (SwgCuiDecorationHud const &);

	void         updateTargetText ();
	void         updateHover      ();
	bool         isMouseOverPanel () const;

	//-- what is under the cursor; 0 if nothing selectable.
	//-- outRejected is set when something was hit but may not be decorated
	static ClientObject * pickUnderCursor (bool & outRejected);

private:

	UIText *   m_textObjectName;
	UIText *   m_textObjectId;
	UIButton * m_buttonExit;
	UIButton * m_buttonModeMove;
	UIButton * m_buttonModeRotate;
	UIWidget * m_panel;

	NetworkId  m_target;
	NetworkId  m_hover;
	int        m_oldView;
	bool       m_looking;
	int        m_lastMouseX;
	int        m_lastMouseY;
};

//===================================================================

#endif
