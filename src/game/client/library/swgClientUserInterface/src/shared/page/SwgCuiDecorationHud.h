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
// panel, drive the camera with right-drag / mouse wheel and the player's own
// movement keys (WASD by default), and leave with Esc or the Exit button.
//
// M4: drag a gizmo handle to move or rotate the item locally (snapped to the
// panel's move step / rotation snap); on release the transform is sent as
// "DecorSetTransform". The server answers by moving the item
// (UpdateTransformWithParentMessage); no answer within a couple of seconds
// means it was refused and the item snaps back. Undo / redo resend the
// before / after transforms. Pitch and roll need force_shui_tier_02.
//
// M5: "Place with Gizmo" on an inventory item opens the mode with a see-through
// ghost of it under the cursor; a click drops it there (/transferItemMisc, 6 m
// from the character), then the wheel-chosen turn is sent as a transform.
// Snap to Surface drops the selected item onto whatever is below it. Orbit
// circles the camera around the selected item (right-drag turns, wheel zooms).
//
//===================================================================

#ifndef INCLUDED_SwgCuiDecorationHud_H
#define INCLUDED_SwgCuiDecorationHud_H

#include "UIEventCallback.h"
#include "clientUserInterface/CuiMediator.h"
#include "sharedFoundation/NetworkId.h"
#include "sharedMath/Transform.h"
#include "sharedMath/Vector.h"
#include "sharedMessageDispatch/Receiver.h"

#include <vector>

class ClientObject;
class Object;
class UIButton;
class UISliderbar;
class UIText;
class UIWidget;
class CellProperty;

//===================================================================

class SwgCuiDecorationHud : public UIEventCallback, public CuiMediator, public MessageDispatch::Receiver
{
public:

	explicit SwgCuiDecorationHud (UIPage & page);

	virtual bool OnMessage          (UIWidget * context, const UIMessage & msg);
	virtual void OnButtonPressed    (UIWidget * context);
	virtual void OnSliderbarChanged (UIWidget * context);

	virtual void performActivate   ();
	virtual void performDeactivate ();
	virtual void update            (float deltaTimeSecs);

	virtual void receiveMessage (MessageDispatch::Emitter const & source, MessageDispatch::MessageBase const & message);

	void         setTarget (NetworkId const & target);

	//-- M5: drop this inventory item with a ghost preview
	void         beginPlacement (NetworkId const & item);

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
	static bool  getMouseRay (Vector & start_w, Vector & direction_w);

	//-- M4: dragging
	bool         beginDrag  (int screenX, int screenY);
	void         updateDrag ();
	void         endDrag    (bool commit);

	//-- M4: committing
	enum CommitKind { CK_edit, CK_undo, CK_redo };
	bool         sendTransform  (ClientObject & item, Transform const & transform_p, Transform const & before_p, CommitKind kind);
	void         commitResolved (bool accepted, Transform const & final_p);
	void         undoOrRedo     (bool redo);
	void         resetRotation  ();

	float        getMoveStep        () const;
	float        getRotateSnapDegrees () const;
	void         updateSliderText   ();
	void         updateUndoButtons  ();

	ClientObject * getTargetObject () const;

	//-- M5: placing from the inventory
	void         updatePlacement   ();
	void         commitPlacement   ();
	void         cancelPlacement   (bool announce);
	void         destroyGhost      ();
	bool         findPlacementPoint (CellProperty *& outCell, Vector & outPoint_w) const;

	//-- M5: snap and orbit
	void         snapToSurface ();
	void         enterOrbit    ();
	void         leaveOrbit    ();

	struct Edit
	{
		NetworkId item;
		Transform before;
		Transform after;
	};

private:

	UIText *   m_textObjectName;
	UIText *   m_textObjectId;
	UIButton * m_buttonExit;
	UIButton * m_buttonModeMove;
	UIButton * m_buttonModeRotate;
	UIWidget * m_panel;

	UIButton *    m_buttonUndo;
	UIButton *    m_buttonRedo;
	UIButton *    m_buttonResetRotation;
	UISliderbar * m_sliderMoveStep;
	UISliderbar * m_sliderRotateSnap;
	UIText *      m_textMoveStepValue;
	UIText *      m_textRotateSnapValue;

	NetworkId  m_target;
	NetworkId  m_hover;
	int        m_oldView;
	bool       m_looking;
	int        m_lastMouseX;
	int        m_lastMouseY;

	//-- drag state
	bool       m_dragging;
	int        m_dragHandle;          // DecorCamera::Handle
	bool       m_dragMove;            // move arrows (true) or rotate rings
	Vector     m_dragOrigin_w;
	Vector     m_dragAxis_w;
	float      m_dragStartParam;      // move: position along the axis where the drag began
	Vector     m_dragLastVector_w;    // rotate: last ring-plane hit, relative to the origin
	float      m_dragAngleRadians;    // rotate: accumulated raw angle
	Transform  m_dragStart_p;

	//-- commit waiting for the server
	bool       m_pending;
	NetworkId  m_pendingItem;
	Transform  m_pendingBefore_p;
	Transform  m_pendingSent_p;
	CommitKind m_pendingKind;
	float      m_pendingSeconds;
	float      m_secondsSinceSend;

	//-- undo / redo: m_undoCursor edits are applied
	std::vector<Edit> m_edits;
	size_t     m_undoCursor;

	//-- M5
	UIButton * m_buttonCamFree;
	UIButton * m_buttonCamOrbit;
	UIButton * m_buttonSnapSurface;

	NetworkId  m_placeItem;           // inventory item being placed (ghost shown)
	Object *   m_ghost;
	float      m_placeYaw;
	bool       m_placePending;        // transfer sent, waiting for the item to show up in the cell
	NetworkId  m_placeCell;
	Transform  m_placeTransform_p;
	float      m_placeSeconds;

	bool       m_orbit;

	int        m_moveStepIndex;       // slider 0..99 -> 0.01..1.00 m
	int        m_rotateSnapIndex;     // slider 0..4 -> off, 5, 15, 45, 90 degrees
};

//===================================================================

#endif
