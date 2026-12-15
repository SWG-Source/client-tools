//===================================================================
//
// SwgCuiDecorationHud.cpp
//
//===================================================================

#include "swgClientUserInterface/FirstSwgClientUserInterface.h"
#include "swgClientUserInterface/SwgCuiDecorationHud.h"

#include "UIButton.h"
#include "UISliderbar.h"
#include "UIManager.h"
#include "UIMessage.h"
#include "UIPage.h"
#include "UIText.h"
#include "clientGame/ClientController.h"
#include "clientGame/ClientObject.h"
#include "clientGame/ClientWorld.h"
#include "clientGame/ContainerInterface.h"
#include "clientGame/FreeCamera.h"
#include "clientGraphics/RenderWorld.h"
#include "clientObject/DetailAppearance.h"
#include "clientGame/DecorCamera.h"
#include "clientGame/CreatureObject.h"
#include "clientGame/Game.h"
#include "clientGame/GameNetwork.h"
#include "clientGame/PlayerObject.h"
#include "clientObject/GameCamera.h"
#include "clientGame/GroundScene.h"
#include "clientUserInterface/CuiMediatorFactory.h"
#include "clientUserInterface/CuiSystemMessageManager.h"
#include "sharedCollision/CollideParameters.h"
#include "sharedCollision/CollisionInfo.h"
#include "sharedCollision/Extent.h"
#include "sharedFoundation/NetworkIdArchive.h"
#include "sharedGame/SharedObjectTemplate.h"
#include "sharedMath/AxialBox.h"
#include "sharedMath/Quaternion.h"
#include "sharedObject/Appearance.h"
#include "sharedObject/AppearanceTemplateList.h"
#include "sharedMathArchive/QuaternionArchive.h"
#include "sharedMathArchive/VectorArchive.h"
#include "sharedNetworkMessages/GenericValueTypeMessage.h"
#include "sharedNetworkMessages/UpdateTransformWithParentMessage.h"
#include "sharedObject/CellProperty.h"
#include "sharedObject/NetworkIdManager.h"
#include "sharedObject/Object.h"
#include "swgClientUserInterface/SwgCuiMediatorTypes.h"

#include <cmath>
#include <cstdio>

//===================================================================

namespace SwgCuiDecorationHudNamespace
{
	char const * const cs_pagePath = "/DecorationHud";

	//-- radians of camera turn per pixel of right-drag
	float const cs_lookRadiansPerPixel = 0.005f;

	//-- metres the camera moves per mouse wheel notch
	float const cs_wheelMetresPerNotch = 0.5f;

	//-- how far a click reaches from the camera
	float const cs_pickDistance = 128.0f;

	//-- furniture and the things attached to it; no terrain, no building shell
	uint16 const cs_pickFlags = static_cast<uint16> (ClientWorld::CF_tangible | ClientWorld::CF_tangibleNotTargetable | ClientWorld::CF_interiorObjects | ClientWorld::CF_childObjects);

	//-- the server keeps at most one DecorSetTransform per 100 ms
	float const cs_minSecondsBetweenSends = 0.15f;

	//-- no UpdateTransformWithParentMessage for the item by then: refused
	float const cs_commitTimeoutSeconds = 2.0f;

	//-- a ring seen almost edge-on cannot be dragged reliably
	float const cs_minRingFacing = 0.05f;

	size_t const cs_maxEdits = 64;

	char const * const cs_tiltCollection = "force_shui_tier_02";

	//-- /transferItemMisc only reaches this far from the character
	float const cs_placeRange = 6.0f;

	//-- the item must show up in the cell by then
	float const cs_placeTimeoutSeconds = 4.0f;

	//-- how see-through the placement ghost is
	float const cs_ghostAlpha = 0.45f;

	//-- surfaces a dropped item can land on: furniture and the room itself
	uint16 const cs_surfaceFlags = static_cast<uint16> (ClientWorld::CF_tangible | ClientWorld::CF_tangibleNotTargetable | ClientWorld::CF_interiorObjects | ClientWorld::CF_interiorGeometry | ClientWorld::CF_childObjects);

	float const cs_orbitMinDistance = 0.75f;
	float const cs_orbitZoomPerNotch = 0.15f;

	//-- translucency recipe for .apt furniture (DetailAppearance); other kinds stay opaque
	void makeTranslucent (Appearance * const appearance, float const alpha)
	{
		if (!appearance)
			return;

		appearance->setAlpha (true, alpha, true, alpha);

		DetailAppearance * const detail = appearance->asDetailAppearance ();
		if (detail)
		{
			detail->setCrossFadeEnabled (false);
			for (int i = 0; i < detail->getDetailLevelCount (); ++i)
				const_cast<Appearance *> (detail->getAppearance (i))->setAlpha (true, alpha, true, alpha);
		}
	}

	//-- the item's extent in its own space, or a small box when it has none
	AxialBox getLocalBox (Object const & object)
	{
		Appearance const * const appearance = object.getAppearance ();
		if (appearance && appearance->getExtent ())
			return appearance->getExtent ()->getBoundingBox ();
		return AxialBox (Vector (-0.1f, 0.0f, -0.1f), Vector (0.1f, 0.2f, 0.1f));
	}

	float const cs_rotateSnapPresets [] = { 0.0f, 5.0f, 15.0f, 45.0f, 90.0f };
	int const   cs_rotateSnapPresetCount = static_cast<int> (sizeof (cs_rotateSnapPresets) / sizeof (cs_rotateSnapPresets [0]));

	typedef std::pair<std::pair<NetworkId, NetworkId>, std::pair<Vector, Quaternion> > DecorSetTransformPayload;

	float quantize (float const value, float const step)
	{
		return step > 0.0f ? floorf (value / step + 0.5f) * step : value;
	}

	//-- rotate v about the unit axis k by angle (same cross convention as the angle measurement)
	Vector rotateAbout (Vector const & v, Vector const & k, float const angle)
	{
		float const c = cosf (angle);
		float const s = sinf (angle);
		return v * c + k.cross (v) * s + k * (k.dot (v) * (1.0f - c));
	}

	//-- parameter along the line origin + axis * t closest to the ray; false if parallel
	bool closestAxisParam (Vector const & origin, Vector const & axis, Vector const & rayStart, Vector const & rayDirection, float & outT)
	{
		Vector const w0 = origin - rayStart;
		float const a = axis.dot (axis);
		float const b = axis.dot (rayDirection);
		float const c = rayDirection.dot (rayDirection);
		float const d = axis.dot (w0);
		float const e = rayDirection.dot (w0);
		float const denominator = a * c - b * b;
		if (denominator < 1.0e-6f)
			return false;
		outT = (b * e - c * d) / denominator;
		return true;
	}

	//-- ray hit on the plane through origin with normal axis, relative to origin
	bool ringPlaneVector (Vector const & origin, Vector const & axis, Vector const & rayStart, Vector const & rayDirection, Vector & outVector)
	{
		float const facing = rayDirection.dot (axis);
		if (fabsf (facing) < cs_minRingFacing)
			return false;
		float const s = (origin - rayStart).dot (axis) / facing;
		if (s <= 0.0f)
			return false;
		outVector = rayStart + rayDirection * s - origin;
		return outVector.magnitudeSquared () > 1.0e-8f;
	}

	bool canTiltFurniture ()
	{
		if (PlayerObject::isAdmin ())
			return true;
		PlayerObject const * const player = Game::getPlayerObject ();
		return player && player->hasCompletedCollection (cs_tiltCollection);
	}

	void systemMessage (char const * const text)
	{
		CuiSystemMessageManager::sendFakeSystemMessage (Unicode::narrowToWide (text));
	}

	GroundScene * getGroundScene ()
	{
		return dynamic_cast<GroundScene *> (Game::getScene ());
	}

	//-- a hit can be a child (e.g. the light on a lamp): climb to the object
	//-- that sits directly in a cell (or in the world), never to the cell itself
	Object * getPlacedObject (Object * object)
	{
		while (object)
		{
			Object * const parent = object->getAttachedTo ();
			if (!parent || parent->getCellProperty ())
				break;
			object = parent;
		}
		return object;
	}

	//-- selectable: a non-creature client object in a cell of the building the player is in
	bool isDecoratable (Object const & object)
	{
		ClientObject const * const clientObject = object.asClientObject ();
		if (!clientObject || clientObject->asCreatureObject () || object.getCellProperty ())
			return false;

		CreatureObject const * const player = Game::getPlayerCreature ();
		if (!player || &object == player)
			return false;

		CellProperty const * const objectCell = object.getParentCell ();
		CellProperty const * const playerCell = player->getParentCell ();
		if (!objectCell || !playerCell || objectCell->isWorldCell () || playerCell->isWorldCell ())
			return false;

		return objectCell->getPortalProperty () != 0 && objectCell->getPortalProperty () == playerCell->getPortalProperty ();
	}

	Unicode::String getDisplayName (NetworkId const & id)
	{
		Object * const object = NetworkIdManager::getObjectById (id);
		ClientObject * const clientObject = object ? object->asClientObject () : 0;
		return clientObject ? clientObject->getLocalizedName () : Unicode::String ();
	}
}

using namespace SwgCuiDecorationHudNamespace;

//===================================================================

SwgCuiDecorationHud::SwgCuiDecorationHud (UIPage & page) :
	CuiMediator      ("SwgCuiDecorationHud", page),
	UIEventCallback  (),
	m_textObjectName (0),
	m_textObjectId   (0),
	m_buttonExit     (0),
	m_buttonModeMove   (0),
	m_buttonModeRotate (0),
	m_panel          (0),
	m_buttonUndo     (0),
	m_buttonRedo     (0),
	m_buttonResetRotation (0),
	m_sliderMoveStep   (0),
	m_sliderRotateSnap (0),
	m_textMoveStepValue   (0),
	m_textRotateSnapValue (0),
	m_target         (),
	m_hover          (),
	m_oldView        (0),
	m_looking        (false),
	m_lastMouseX     (0),
	m_lastMouseY     (0),
	m_dragging       (false),
	m_dragHandle     (DecorCamera::H_none),
	m_dragMove       (true),
	m_dragOrigin_w   (),
	m_dragAxis_w     (),
	m_dragStartParam (0.0f),
	m_dragLastVector_w (),
	m_dragAngleRadians (0.0f),
	m_dragStart_p    (),
	m_pending        (false),
	m_pendingItem    (),
	m_pendingBefore_p (),
	m_pendingSent_p  (),
	m_pendingKind    (CK_edit),
	m_pendingSeconds (0.0f),
	m_secondsSinceSend (100.0f),
	m_edits          (),
	m_undoCursor     (0),
	m_buttonCamFree  (0),
	m_buttonCamOrbit (0),
	m_buttonSnapSurface (0),
	m_placeItem      (),
	m_ghost          (0),
	m_placeYaw       (0.0f),
	m_placePending   (false),
	m_placeCell      (),
	m_placeTransform_p (),
	m_placeSeconds   (0.0f),
	m_orbit          (false),
	m_moveStepIndex  (9),
	m_rotateSnapIndex (2)
{
	getPage ().SetSelectable (true);

	//-- everything optional: a missing widget must never take the client down
	IGNORE_RETURN (getCodeDataObject (TUIText,   m_textObjectName, "textObjectName", true));
	IGNORE_RETURN (getCodeDataObject (TUIText,   m_textObjectId,   "textObjectId",   true));
	IGNORE_RETURN (getCodeDataObject (TUIButton, m_buttonExit,     "buttonExit",     true));
	IGNORE_RETURN (getCodeDataObject (TUIButton, m_buttonModeMove,   "buttonModeMove",   true));
	IGNORE_RETURN (getCodeDataObject (TUIButton, m_buttonModeRotate, "buttonModeRotate", true));
	IGNORE_RETURN (getCodeDataObject (TUIButton, m_buttonUndo,          "buttonUndo",          true));
	IGNORE_RETURN (getCodeDataObject (TUIButton, m_buttonRedo,          "buttonRedo",          true));
	IGNORE_RETURN (getCodeDataObject (TUIButton, m_buttonResetRotation, "buttonResetRotation", true));
	IGNORE_RETURN (getCodeDataObject (TUISliderbar, m_sliderMoveStep,   "sliderMoveStep",   true));
	IGNORE_RETURN (getCodeDataObject (TUISliderbar, m_sliderRotateSnap, "sliderRotateSnap", true));
	IGNORE_RETURN (getCodeDataObject (TUIText,   m_textMoveStepValue,   "textMoveStepValue",   true));
	IGNORE_RETURN (getCodeDataObject (TUIText,   m_textRotateSnapValue, "textRotateSnapValue", true));
	IGNORE_RETURN (getCodeDataObject (TUIButton, m_buttonCamFree,      "buttonCamFree",      true));
	IGNORE_RETURN (getCodeDataObject (TUIButton, m_buttonCamOrbit,     "buttonCamOrbit",     true));
	IGNORE_RETURN (getCodeDataObject (TUIButton, m_buttonSnapSurface,  "buttonSnapSurface",  true));

	//-- server answers to commits arrive as ordinary transform updates;
	//-- listen for the mediator's whole life so a late answer is never missed
	connectToMessage ("UpdateTransformWithParentMessage");

	m_panel = dynamic_cast<UIWidget *> (getPage ().GetObjectFromPath ("panel", TUIWidget));
}

//-------------------------------------------------------------------

SwgCuiDecorationHud::~SwgCuiDecorationHud ()
{
	disconnectAll ();
	destroyGhost ();
	m_buttonCamFree  = 0;
	m_buttonCamOrbit = 0;
	m_buttonSnapSurface = 0;
	m_buttonUndo     = 0;
	m_buttonRedo     = 0;
	m_buttonResetRotation = 0;
	m_sliderMoveStep   = 0;
	m_sliderRotateSnap = 0;
	m_textMoveStepValue   = 0;
	m_textRotateSnapValue = 0;
	m_textObjectName = 0;
	m_textObjectId   = 0;
	m_buttonExit     = 0;
	m_buttonModeMove   = 0;
	m_buttonModeRotate = 0;
	m_panel          = 0;
}

//-------------------------------------------------------------------

bool SwgCuiDecorationHud::isPageAvailable ()
{
	UIPage * const root = UIManager::gUIManager ().GetRootPage ();
	if (!root)
		return false;

	UIBaseObject * const object = root->GetObjectFromPath (cs_pagePath, TUIPage);
	return object != 0;
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::setTarget (NetworkId const & target)
{
	m_target = target;
	DecorCamera::setGizmoTarget (m_target);
	updateTargetText ();

	if (m_orbit && isActive ())
		enterOrbit ();
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::beginPlacement (NetworkId const & item)
{
	destroyGhost ();
	m_placeItem    = item;
	m_placeYaw     = 0.0f;
	m_placePending = false;

	if (m_textObjectName)
		m_textObjectName->SetLocalText (Unicode::narrowToWide ("Placing: ") + getDisplayName (item));
	if (m_textObjectId)
		m_textObjectId->SetLocalText (Unicode::narrowToWide ("Click to place, wheel turns, Esc cancels"));
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::updateTargetText ()
{
	Object * const object = NetworkIdManager::getObjectById (m_target);
	ClientObject * const clientObject = object ? object->asClientObject () : 0;

	if (m_textObjectName)
	{
		if (clientObject)
			m_textObjectName->SetLocalText (clientObject->getLocalizedName ());
		else
			m_textObjectName->SetLocalText (Unicode::narrowToWide ("No object selected"));
	}

	if (m_textObjectId)
		m_textObjectId->SetLocalText (Unicode::narrowToWide (std::string ("ID: ") + m_target.getValueString ()));
}

//-------------------------------------------------------------------

ClientObject * SwgCuiDecorationHud::pickUnderCursor (bool & outRejected)
{
	outRejected = false;

	GroundScene * const groundScene = getGroundScene ();
	GameCamera const * const camera = groundScene ? groundScene->getCurrentCamera () : 0;
	if (!camera)
		return 0;

	Vector start_w;
	Vector direction_w;
	if (!getMouseRay (start_w, direction_w))
		return 0;
	Vector const end_w = start_w + direction_w * cs_pickDistance;

	CollisionInfo result;
	if (!ClientWorld::collide (camera->getParentCell (), start_w, end_w, CollideParameters::cms_toolPickDefault, result, cs_pickFlags, Game::getPlayer ()))
		return 0;

	Object * const placed = getPlacedObject (const_cast<Object *> (result.getObject ()));
	if (!placed)
		return 0;

	if (!isDecoratable (*placed))
	{
		outRejected = true;
		return 0;
	}

	return placed->asClientObject ();
}

//-------------------------------------------------------------------

bool SwgCuiDecorationHud::getMouseRay (Vector & start_w, Vector & direction_w)
{
	GroundScene * const groundScene = getGroundScene ();
	GameCamera const * const camera = groundScene ? groundScene->getCurrentCamera () : 0;
	if (!camera)
		return false;

	UIPoint const & mouse = UIManager::gUIManager ().GetLastMouseCoord ();

	start_w     = camera->getPosition_w ();
	direction_w = camera->rotate_o2w (camera->reverseProjectInScreenSpace (mouse.x, mouse.y));
	return direction_w.normalize ();
}

//-------------------------------------------------------------------

bool SwgCuiDecorationHud::isMouseOverPanel () const
{
	if (!m_panel || !m_panel->IsVisible ())
		return false;

	return m_panel->GetWorldRect ().ContainsPoint (UIManager::gUIManager ().GetLastMouseCoord ());
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::updateHover ()
{
	bool rejected = false;
	ClientObject const * const hovered = pickUnderCursor (rejected);
	NetworkId const hoverId = hovered ? hovered->getNetworkId () : NetworkId::cms_invalid;

	if (hoverId == m_hover)
		return;

	m_hover = hoverId;
	DecorCamera::setHoverTarget (m_hover);

	if (m_textObjectId)
	{
		if (m_hover.isValid () && m_hover != m_target)
			m_textObjectId->SetLocalText (Unicode::narrowToWide ("Hover: ") + getDisplayName (m_hover));
		else
			m_textObjectId->SetLocalText (Unicode::narrowToWide (std::string ("ID: ") + m_target.getValueString ()));
	}
}

//-------------------------------------------------------------------

//-- return value means keep processing
bool SwgCuiDecorationHud::OnMessage (UIWidget * const context, UIMessage const & msg)
{
	//-- Esc leaves the mode wherever the focus is inside our page
	if (msg.Type == UIMessage::KeyDown && msg.Keystroke == UIMessage::Escape)
	{
		//-- first Esc cancels a drag, the next one leaves the mode
		if (m_dragging)
			endDrag (false);
		else if (m_placeItem.isValid ())
			cancelPlacement (true);
		else
			deactivate ();
		return false;
	}

	//-- camera control and picking only on the empty (world) part of the page.
	//-- The page sees mouse messages before its children, so test the panel's
	//-- rectangle too, or its buttons never get their clicks. A drag that started
	//-- in the world keeps going even when it crosses the panel.
	if (context != &getPage ())
		return true;

	if (!m_looking && !m_dragging && isMouseOverPanel ())
		return true;

	GroundScene * const groundScene = getGroundScene ();
	if (!groundScene)
		return true;

	switch (msg.Type)
	{
	case UIMessage::RightMouseDown:
		if (m_dragging)
			return false;
		m_looking    = true;
		m_lastMouseX = msg.MouseCoords.x;
		m_lastMouseY = msg.MouseCoords.y;
		return false;

	case UIMessage::RightMouseUp:
		m_looking = false;
		return false;

	case UIMessage::LeftMouseDown:
		{
			if (m_placeItem.isValid ())
			{
				commitPlacement ();
				return false;
			}

			//-- a gizmo handle under the cursor wins over picking another item
			if (beginDrag (msg.MouseCoords.x, msg.MouseCoords.y))
				return false;

			bool rejected = false;
			ClientObject const * const picked = pickUnderCursor (rejected);
			if (picked)
			{
				setTarget (picked->getNetworkId ());
				m_hover = NetworkId::cms_invalid;
			}
			else if (rejected)
				CuiSystemMessageManager::sendFakeSystemMessage (Unicode::narrowToWide ("Only items inside the house you are in can be selected."));
			return false;
		}

	case UIMessage::LeftMouseUp:
		if (m_dragging)
		{
			endDrag (true);
			return false;
		}
		break;

	case UIMessage::MouseMove:
		if (m_dragging)
		{
			if (!msg.Modifiers.LeftMouseDown)
				endDrag (true);   // released outside our page
			else
				updateDrag ();
			return false;
		}

		if (!m_looking && m_placeItem.isValid ())
		{
			updatePlacement ();
			return false;
		}

		if (!m_looking)
		{
			updateHover ();

			//-- light up the handle the cursor is over
			DecorCamera const * const decorCamera = dynamic_cast<DecorCamera const *> (groundScene->getCurrentCamera ());
			DecorCamera::setActiveHandle (decorCamera && m_target.isValid () && !m_pending ? decorCamera->pickHandle (msg.MouseCoords.x, msg.MouseCoords.y) : DecorCamera::H_none);
		}
		else
		{
			if (!msg.Modifiers.RightMouseDown)
			{
				//-- the button came up outside our page
				m_looking = false;
				return true;
			}

			int const dx = msg.MouseCoords.x - m_lastMouseX;
			int const dy = msg.MouseCoords.y - m_lastMouseY;
			m_lastMouseX = msg.MouseCoords.x;
			m_lastMouseY = msg.MouseCoords.y;

			if (dx != 0 || dy != 0)
			{
				FreeCamera * const freeCamera = groundScene->getGodClientCamera ();
				if (m_orbit && freeCamera)
				{
					//-- orbit: turn around the pivot without leaving pivot mode
					freeCamera->setYaw   (freeCamera->getYaw ()   + static_cast<float> (dx) * cs_lookRadiansPerPixel);
					freeCamera->setPitch (std::max (-1.5f, std::min (1.5f, freeCamera->getPitch () + static_cast<float> (dy) * cs_lookRadiansPerPixel)));
				}
				else
					groundScene->flyRotate (static_cast<float> (dx) * cs_lookRadiansPerPixel, static_cast<float> (dy) * cs_lookRadiansPerPixel);
			}

			return false;
		}
		break;

	case UIMessage::MouseWheel:
		{
			//-- move along the view direction (the free camera's translate is in its parent/cell space)
			if (m_placeItem.isValid () && msg.Data != 0)
			{
				//-- placing: the wheel turns the ghost
				float const step = getRotateSnapDegrees () > 0.0f ? getRotateSnapDegrees () : 15.0f;
				m_placeYaw += (msg.Data > 0 ? 1.0f : -1.0f) * step * (PI / 180.0f);
				updatePlacement ();
				return false;
			}

			FreeCamera * const freeCamera = groundScene->getGodClientCamera ();
			if (m_orbit && freeCamera && msg.Data != 0)
			{
				float const factor = msg.Data > 0 ? (1.0f - cs_orbitZoomPerNotch) : (1.0f + cs_orbitZoomPerNotch);
				freeCamera->setPivotDistance (std::max (cs_orbitMinDistance, freeCamera->getPivotDistance () * factor));
				return false;
			}

			GameCamera const * const camera = groundScene->getCurrentCamera ();
			if (camera && msg.Data != 0)
			{
				float const notches = msg.Data > 0 ? 1.0f : -1.0f;
				Vector const delta = camera->getObjectFrameK_p () * (notches * cs_wheelMetresPerNotch);
				groundScene->flyTranslate (delta.x, delta.y, delta.z);
			}
			return false;
		}

	default:
		break;
	}

	return true;
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::OnButtonPressed (UIWidget * const context)
{
	if (!context)
		return;

	if (context == m_buttonExit)
		deactivate ();
	else if (context == m_buttonModeMove)
		DecorCamera::setGizmoMode (DecorCamera::GM_move);
	else if (context == m_buttonModeRotate)
		DecorCamera::setGizmoMode (DecorCamera::GM_rotate);
	else if (context == m_buttonUndo)
		undoOrRedo (false);
	else if (context == m_buttonRedo)
		undoOrRedo (true);
	else if (context == m_buttonResetRotation)
		resetRotation ();
	else if (context == m_buttonSnapSurface)
		snapToSurface ();
	else if (context == m_buttonCamOrbit)
		enterOrbit ();
	else if (context == m_buttonCamFree)
		leaveOrbit ();
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::OnSliderbarChanged (UIWidget * const context)
{
	if (context && context == m_sliderMoveStep)
		m_moveStepIndex = static_cast<int> (m_sliderMoveStep->GetValue ());
	else if (context && context == m_sliderRotateSnap)
		m_rotateSnapIndex = static_cast<int> (m_sliderRotateSnap->GetValue ());
	else
		return;

	updateSliderText ();
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::performActivate ()
{
	getPage ().AddCallback (this);
	if (m_buttonExit)
		m_buttonExit->AddCallback (this);
	if (m_buttonModeMove)
		m_buttonModeMove->AddCallback (this);
	if (m_buttonModeRotate)
		m_buttonModeRotate->AddCallback (this);
	if (m_buttonUndo)
		m_buttonUndo->AddCallback (this);
	if (m_buttonRedo)
		m_buttonRedo->AddCallback (this);
	if (m_buttonResetRotation)
		m_buttonResetRotation->AddCallback (this);
	if (m_buttonCamFree)
		m_buttonCamFree->AddCallback (this);
	if (m_buttonCamOrbit)
		m_buttonCamOrbit->AddCallback (this);
	if (m_buttonSnapSurface)
		m_buttonSnapSurface->AddCallback (this);
	if (m_sliderMoveStep)
	{
		m_sliderMoveStep->SetValue (m_moveStepIndex, false);
		m_sliderMoveStep->AddCallback (this);
	}
	if (m_sliderRotateSnap)
	{
		m_sliderRotateSnap->SetValue (m_rotateSnapIndex, false);
		m_sliderRotateSnap->AddCallback (this);
	}
	updateSliderText ();
	updateUndoButtons ();

	//-- free cursor, no mouse-mode toggle while in the mode
	setInputToggleActive (false);
	setPointerInputActive (true);

	//-- HUD off: no click-targeting, radial menus or action bar
	CuiMediatorFactory::deactivate (CuiMediatorTypes::HudGround);

	//-- free camera: player input stops while another view is active
	GroundScene * const groundScene = getGroundScene ();
	if (groundScene)
	{
		m_oldView = groundScene->getCurrentView ();
		groundScene->setView (GroundScene::CI_free);
		groundScene->setFreeCameraUsesPlayerKeys (true);
	}

	DecorCamera::setPitchRollAllowed (canTiltFurniture ());
	setIsUpdating (true);

	m_looking = false;
	m_dragging = false;
	m_orbit   = false;
	m_hover   = NetworkId::cms_invalid;
	DecorCamera::setGizmoTarget (m_target);
	if (m_placeItem.isValid ())
		beginPlacement (m_placeItem);
	else
		updateTargetText ();
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::performDeactivate ()
{
	getPage ().RemoveCallback (this);
	if (m_buttonExit)
		m_buttonExit->RemoveCallback (this);
	if (m_buttonModeMove)
		m_buttonModeMove->RemoveCallback (this);
	if (m_buttonModeRotate)
		m_buttonModeRotate->RemoveCallback (this);
	if (m_buttonUndo)
		m_buttonUndo->RemoveCallback (this);
	if (m_buttonRedo)
		m_buttonRedo->RemoveCallback (this);
	if (m_buttonResetRotation)
		m_buttonResetRotation->RemoveCallback (this);
	if (m_buttonCamFree)
		m_buttonCamFree->RemoveCallback (this);
	if (m_buttonCamOrbit)
		m_buttonCamOrbit->RemoveCallback (this);
	if (m_buttonSnapSurface)
		m_buttonSnapSurface->RemoveCallback (this);

	cancelPlacement (false);
	leaveOrbit ();
	if (m_sliderMoveStep)
		m_sliderMoveStep->RemoveCallback (this);
	if (m_sliderRotateSnap)
		m_sliderRotateSnap->RemoveCallback (this);

	if (m_dragging)
		endDrag (false);

	//-- leaving with a commit in flight: show the old place; if the server
	//-- accepted it, its update moves the item anyway
	if (m_pending)
	{
		Object * const object = NetworkIdManager::getObjectById (m_pendingItem);
		if (object)
			object->setTransform_o2p (m_pendingBefore_p);
		m_pending = false;
	}

	setIsUpdating (false);
	DecorCamera::clearGizmo ();

	setPointerInputActive (false);
	setInputToggleActive (true);

	CuiMediatorFactory::activate (CuiMediatorTypes::HudGround);

	GroundScene * const groundScene = getGroundScene ();
	if (groundScene)
	{
		groundScene->setFreeCameraUsesPlayerKeys (false);
		groundScene->setView (m_oldView);
	}

	m_looking = false;
}

//-------------------------------------------------------------------

ClientObject * SwgCuiDecorationHud::getTargetObject () const
{
	Object * const object = NetworkIdManager::getObjectById (m_target);
	return object ? object->asClientObject () : 0;
}

//-------------------------------------------------------------------

float SwgCuiDecorationHud::getMoveStep () const
{
	return static_cast<float> (std::max (0, std::min (99, m_moveStepIndex)) + 1) * 0.01f;
}

//-------------------------------------------------------------------

float SwgCuiDecorationHud::getRotateSnapDegrees () const
{
	return cs_rotateSnapPresets [std::max (0, std::min (cs_rotateSnapPresetCount - 1, m_rotateSnapIndex))];
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::updateSliderText ()
{
	char buffer [32];

	if (m_textMoveStepValue)
	{
		IGNORE_RETURN (_snprintf (buffer, sizeof (buffer) - 1, "%.2f m", getMoveStep ()));
		buffer [sizeof (buffer) - 1] = 0;
		m_textMoveStepValue->SetLocalText (Unicode::narrowToWide (buffer));
	}

	if (m_textRotateSnapValue)
	{
		float const snap = getRotateSnapDegrees ();
		if (snap <= 0.0f)
			strcpy (buffer, "Off");
		else
		{
			IGNORE_RETURN (_snprintf (buffer, sizeof (buffer) - 1, "%.0f deg", snap));
			buffer [sizeof (buffer) - 1] = 0;
		}
		m_textRotateSnapValue->SetLocalText (Unicode::narrowToWide (buffer));
	}
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::updateUndoButtons ()
{
	if (m_buttonUndo)
		m_buttonUndo->SetEnabled (m_undoCursor > 0);
	if (m_buttonRedo)
		m_buttonRedo->SetEnabled (m_undoCursor < m_edits.size ());
}

//-------------------------------------------------------------------

bool SwgCuiDecorationHud::beginDrag (int const screenX, int const screenY)
{
	if (m_pending || m_dragging || !m_target.isValid ())
		return false;

	GroundScene * const groundScene = getGroundScene ();
	DecorCamera const * const decorCamera = groundScene ? dynamic_cast<DecorCamera const *> (groundScene->getCurrentCamera ()) : 0;
	ClientObject * const item = getTargetObject ();
	if (!decorCamera || !item || !isDecoratable (*item))
		return false;

	DecorCamera::Handle const handle = decorCamera->pickHandle (screenX, screenY);
	if (handle == DecorCamera::H_none)
		return false;

	Vector axes [3];
	float size = 0.0f;
	if (!decorCamera->getGizmoFrame (m_dragOrigin_w, axes, size))
		return false;

	m_dragAxis_w = axes [handle - DecorCamera::H_x];
	m_dragMove   = DecorCamera::getGizmoMode () == DecorCamera::GM_move;
	m_dragStart_p = item->getTransform_o2p ();
	m_dragAngleRadians = 0.0f;

	Vector start_w;
	Vector direction_w;
	if (!getMouseRay (start_w, direction_w))
		return false;

	if (m_dragMove)
	{
		if (!closestAxisParam (m_dragOrigin_w, m_dragAxis_w, start_w, direction_w, m_dragStartParam))
			return false;
	}
	else if (!ringPlaneVector (m_dragOrigin_w, m_dragAxis_w, start_w, direction_w, m_dragLastVector_w))
		return false;

	m_dragging   = true;
	m_dragHandle = handle;
	DecorCamera::setActiveHandle (handle);
	return true;
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::updateDrag ()
{
	ClientObject * const item = getTargetObject ();
	CellProperty const * const cell = item ? item->getParentCell () : 0;
	if (!item || !cell)
	{
		m_dragging = false;
		DecorCamera::setActiveHandle (DecorCamera::H_none);
		return;
	}

	Vector start_w;
	Vector direction_w;
	if (!getMouseRay (start_w, direction_w))
		return;

	//-- the drag is measured in world space and applied in the cell's space
	Object const & cellObject = cell->getOwner ();
	Vector axis_p = cellObject.rotate_w2o (m_dragAxis_w);
	if (!axis_p.normalize ())
		return;

	Transform t = m_dragStart_p;

	if (m_dragMove)
	{
		float param = 0.0f;
		if (!closestAxisParam (m_dragOrigin_w, m_dragAxis_w, start_w, direction_w, param))
			return;

		float const delta = quantize (param - m_dragStartParam, getMoveStep ());
		t.setPosition_p (m_dragStart_p.getPosition_p () + axis_p * delta);
	}
	else
	{
		Vector current;
		if (!ringPlaneVector (m_dragOrigin_w, m_dragAxis_w, start_w, direction_w, current))
			return;

		//-- accumulate frame to frame so drags past 180 degrees keep going
		m_dragAngleRadians += atan2f (m_dragLastVector_w.cross (current).dot (m_dragAxis_w), m_dragLastVector_w.dot (current));
		m_dragLastVector_w = current;

		float const snapDegrees = getRotateSnapDegrees ();
		float angle = m_dragAngleRadians;
		if (snapDegrees > 0.0f)
			angle = quantize (angle * (180.0f / PI), snapDegrees) * (PI / 180.0f);

		t.setLocalFrameIJK_p (
			rotateAbout (m_dragStart_p.getLocalFrameI_p (), axis_p, angle),
			rotateAbout (m_dragStart_p.getLocalFrameJ_p (), axis_p, angle),
			rotateAbout (m_dragStart_p.getLocalFrameK_p (), axis_p, angle));
		t.reorthonormalize ();
	}

	//-- local preview on the real item; the server's answer overwrites it
	item->setTransform_o2p (t);
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::endDrag (bool const commit)
{
	if (!m_dragging)
		return;

	m_dragging = false;
	DecorCamera::setActiveHandle (DecorCamera::H_none);

	ClientObject * const item = getTargetObject ();
	if (!item)
		return;

	Transform const final_p = item->getTransform_o2p ();
	bool const changed = final_p.getPosition_p () != m_dragStart_p.getPosition_p ()
		|| final_p.getLocalFrameK_p () != m_dragStart_p.getLocalFrameK_p ()
		|| final_p.getLocalFrameJ_p () != m_dragStart_p.getLocalFrameJ_p ();

	if (!commit || !changed || !sendTransform (*item, final_p, m_dragStart_p, CK_edit))
		item->setTransform_o2p (m_dragStart_p);
}

//-------------------------------------------------------------------

bool SwgCuiDecorationHud::sendTransform (ClientObject & item, Transform const & transform_p, Transform const & before_p, CommitKind const kind)
{
	if (m_pending)
		return false;

	if (m_secondsSinceSend < cs_minSecondsBetweenSends)
	{
		systemMessage ("Too fast - try again.");
		return false;
	}

	CellProperty const * const cell = item.getParentCell ();
	if (!cell || cell->isWorldCell ())
		return false;

	Quaternion orientation (transform_p);
	orientation.normalize ();

	DecorSetTransformPayload const payload (
		std::make_pair (item.getNetworkId (), cell->getOwner ().getNetworkId ()),
		std::make_pair (transform_p.getPosition_p (), orientation));

	GenericValueTypeMessage<DecorSetTransformPayload> const message ("DecorSetTransform", payload);
	GameNetwork::send (message, true);

	m_pending         = true;
	m_pendingItem     = item.getNetworkId ();
	m_pendingBefore_p = before_p;
	m_pendingSent_p   = transform_p;
	m_pendingKind     = kind;
	m_pendingSeconds  = 0.0f;
	m_secondsSinceSend = 0.0f;
	ClientController::watchServerTransform (m_pendingItem);

	//-- show the wanted place while we wait
	item.setTransform_o2p (transform_p);
	return true;
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::commitResolved (bool const accepted, Transform const & final_p)
{
	if (!m_pending)
		return;

	m_pending = false;
	ClientController::watchServerTransform (NetworkId::cms_invalid);

	if (!accepted)
	{
		Object * const object = NetworkIdManager::getObjectById (m_pendingItem);
		if (object)
			object->setTransform_o2p (m_pendingBefore_p);

		systemMessage ("The server did not accept that change (it must stay inside this house, and tilting needs the Force Shui collection).");

		//-- undo / redo moved the cursor when sent; put it back
		if (m_pendingKind == CK_undo)
			++m_undoCursor;
		else if (m_pendingKind == CK_redo && m_undoCursor > 0)
			--m_undoCursor;
	}
	else if (m_pendingKind == CK_edit)
	{
		//-- record where the server really put it (floor and wall snapping)
		m_edits.resize (m_undoCursor);
		Edit edit;
		edit.item   = m_pendingItem;
		edit.before = m_pendingBefore_p;
		edit.after  = final_p;
		m_edits.push_back (edit);
		if (m_edits.size () > cs_maxEdits)
			m_edits.erase (m_edits.begin ());
		m_undoCursor = m_edits.size ();
	}

	updateUndoButtons ();
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::undoOrRedo (bool const redo)
{
	if (m_pending || m_dragging)
		return;

	if (redo ? (m_undoCursor >= m_edits.size ()) : (m_undoCursor == 0))
		return;

	Edit const & edit = m_edits [redo ? m_undoCursor : m_undoCursor - 1];
	Object * const object = NetworkIdManager::getObjectById (edit.item);
	ClientObject * const item = object ? object->asClientObject () : 0;
	if (!item || !isDecoratable (*item))
	{
		systemMessage ("That item is no longer here.");
		return;
	}

	Transform const before_p = item->getTransform_o2p ();
	if (!sendTransform (*item, redo ? edit.after : edit.before, before_p, redo ? CK_redo : CK_undo))
		return;

	if (redo)
		++m_undoCursor;
	else
		--m_undoCursor;

	updateUndoButtons ();
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::resetRotation ()
{
	if (m_pending || m_dragging)
		return;

	ClientObject * const item = getTargetObject ();
	if (!item || !isDecoratable (*item))
		return;

	Transform const before_p = item->getTransform_o2p ();
	Transform upright;
	upright.setPosition_p (before_p.getPosition_p ());
	IGNORE_RETURN (sendTransform (*item, upright, before_p, CK_edit));
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::update (float const deltaTimeSecs)
{
	CuiMediator::update (deltaTimeSecs);

	m_secondsSinceSend += deltaTimeSecs;

	if (m_placePending)
	{
		Object * const object = NetworkIdManager::getObjectById (m_placeItem);
		ClientObject * const item = object ? object->asClientObject () : 0;
		CellProperty const * const cell = item ? item->getParentCell () : 0;

		if (item && cell && !cell->isWorldCell () && cell->getOwner ().getNetworkId () == m_placeCell)
		{
			//-- it is in the room: select it and send the turn chosen with the wheel
			m_placePending = false;
			m_placeItem    = NetworkId::cms_invalid;
			setTarget (item->getNetworkId ());

			Transform const arrived_p = item->getTransform_o2p ();
			if (m_placeYaw != 0.0f)
			{
				Transform wanted_p = m_placeTransform_p;
				wanted_p.setPosition_p (arrived_p.getPosition_p ());
				IGNORE_RETURN (sendTransform (*item, wanted_p, arrived_p, CK_edit));
			}
		}
		else
		{
			m_placeSeconds += deltaTimeSecs;
			if (m_placeSeconds > cs_placeTimeoutSeconds)
			{
				m_placePending = false;
				m_placeItem    = NetworkId::cms_invalid;
				updateTargetText ();
				systemMessage ("The item could not be placed there.");
			}
		}
	}

	if (m_pending)
	{
		Transform server_p;
		if (ClientController::consumeWatchedServerTransform (server_p))
		{
			commitResolved (true, server_p);
			return;
		}

		m_pendingSeconds += deltaTimeSecs;
		if (m_pendingSeconds > cs_commitTimeoutSeconds)
			commitResolved (false, m_pendingBefore_p);
	}
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::receiveMessage (MessageDispatch::Emitter const &, MessageDispatch::MessageBase const & message)
{
	if (!m_pending || !message.isType ("UpdateTransformWithParentMessage"))
		return;

	GameNetworkMessage const * const networkMessage = dynamic_cast<GameNetworkMessage const *> (&message);
	if (!networkMessage)
		return;

	Archive::ReadIterator ri = networkMessage->getByteStream ().begin ();
	UpdateTransformWithParentMessage const update (ri);

	if (update.getNetworkId () == m_pendingItem)
		commitResolved (true, update.getTransform ());
}

//-------------------------------------------------------------------

bool SwgCuiDecorationHud::findPlacementPoint (CellProperty *& outCell, Vector & outPoint_w) const
{
	GroundScene * const groundScene = getGroundScene ();
	GameCamera const * const camera = groundScene ? groundScene->getCurrentCamera () : 0;
	CreatureObject const * const player = Game::getPlayerCreature ();
	CellProperty const * const playerCell = player ? player->getParentCell () : 0;
	if (!camera || !playerCell || playerCell->isWorldCell ())
		return false;

	Vector start_w;
	Vector direction_w;
	if (!getMouseRay (start_w, direction_w))
		return false;

	CollisionInfo result;
	if (!ClientWorld::collide (camera->getParentCell (), start_w, start_w + direction_w * cs_pickDistance, CollideParameters::cms_toolPickDefault, result, cs_surfaceFlags, Game::getPlayer ()))
		return false;

	//-- the room that was hit: the cell itself for walls and floors, else the hit object's cell
	Object * const hit = const_cast<Object *> (result.getObject ());
	if (!hit)
		return false;

	CellProperty * cell = hit->getCellProperty ();
	if (!cell)
		cell = hit->getParentCell ();

	if (!cell || cell->isWorldCell () || cell->getPortalProperty () != playerCell->getPortalProperty ())
		return false;

	outCell    = cell;
	outPoint_w = result.getPoint ();
	return true;
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::updatePlacement ()
{
	if (!m_placeItem.isValid () || m_placePending)
		return;

	Object * const object = NetworkIdManager::getObjectById (m_placeItem);
	if (!object)
	{
		cancelPlacement (false);
		return;
	}

	CellProperty * cell = 0;
	Vector point_w;
	if (!findPlacementPoint (cell, point_w))
	{
		if (m_ghost && m_ghost->isInWorld ())
			m_ghost->removeFromWorld ();
		return;
	}

	if (!m_ghost)
	{
		//-- the template's appearance; inventory items may not have one loaded
		std::string appearanceName;
		SharedObjectTemplate const * const objectTemplate = dynamic_cast<SharedObjectTemplate const *> (object->getObjectTemplate ());
		if (objectTemplate)
			appearanceName = objectTemplate->getAppearanceFilename ();
		if (appearanceName.empty () && object->getAppearance () && object->getAppearance ()->getAppearanceTemplateName ())
			appearanceName = object->getAppearance ()->getAppearanceTemplateName ();
		if (appearanceName.empty ())
			return;

		m_ghost = new Object ();
		m_ghost->setAppearance (AppearanceTemplateList::createAppearance (appearanceName.c_str ()));
		m_ghost->addNotification (ClientWorld::getIntangibleNotification ());
		RenderWorld::addObjectNotifications (*m_ghost);
		makeTranslucent (m_ghost->getAppearance (), cs_ghostAlpha);
	}

	Transform t;
	t.yaw_l (m_placeYaw);
	t.setPosition_p (cell->getOwner ().rotateTranslate_w2o (point_w));

	if (m_ghost->getParentCell () != cell)
		m_ghost->setParentCell (cell);
	m_ghost->setTransform_o2p (t);
	if (!m_ghost->isInWorld ())
		m_ghost->addToWorld ();

	m_placeCell        = cell->getOwner ().getNetworkId ();
	m_placeTransform_p = t;
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::commitPlacement ()
{
	if (!m_placeItem.isValid () || m_placePending)
		return;

	Object * const object = NetworkIdManager::getObjectById (m_placeItem);
	ClientObject * const item = object ? object->asClientObject () : 0;
	CreatureObject const * const player = Game::getPlayerCreature ();

	CellProperty * cell = 0;
	Vector point_w;
	if (!item || !player || !findPlacementPoint (cell, point_w))
	{
		systemMessage ("Point at a floor or a surface inside this house.");
		return;
	}

	if (point_w.magnitudeBetween (player->getPosition_w ()) > cs_placeRange)
	{
		systemMessage ("That spot is too far from your character (6 m). Walk closer or pick a nearer spot.");
		return;
	}

	ClientObject * const cellObject = cell->getOwner ().asClientObject ();
	if (!cellObject)
		return;

	Transform t;
	t.yaw_l (m_placeYaw);
	t.setPosition_p (cell->getOwner ().rotateTranslate_w2o (point_w));
	m_placeCell        = cellObject->getNetworkId ();
	m_placeTransform_p = t;

	//-- the server resets the turn on a transfer; it is sent once the item has arrived
	if (!ContainerInterface::transferItemToCell (*cellObject, *item, t))
	{
		systemMessage ("The item could not be placed there.");
		return;
	}

	destroyGhost ();
	m_placePending = true;
	m_placeSeconds = 0.0f;
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::cancelPlacement (bool const announce)
{
	if (m_placePending)
		return;   // already sent; let update () finish it

	bool const wasPlacing = m_placeItem.isValid ();
	destroyGhost ();
	m_placeItem = NetworkId::cms_invalid;

	if (wasPlacing && announce)
	{
		updateTargetText ();
		systemMessage ("Placement cancelled.");
	}
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::destroyGhost ()
{
	if (!m_ghost)
		return;

	if (m_ghost->isInWorld ())
		m_ghost->removeFromWorld ();
	delete m_ghost;
	m_ghost = 0;
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::snapToSurface ()
{
	if (m_pending || m_dragging)
		return;

	ClientObject * const item = getTargetObject ();
	CellProperty const * const cell = item ? item->getParentCell () : 0;
	if (!item || !cell || !isDecoratable (*item))
		return;

	//-- cast down from the top of the item (it is skipped) to whatever is below
	AxialBox const box = getLocalBox (*item);
	Vector const center = box.getCenter ();
	Vector const top_w    = item->rotateTranslate_o2w (Vector (center.x, box.getMax ().y + 0.02f, center.z));
	Vector const bottom_w = item->rotateTranslate_o2w (Vector (center.x, box.getMin ().y, center.z));

	CollisionInfo result;
	if (!ClientWorld::collide (cell, top_w, top_w - Vector::unitY * 20.0f, CollideParameters::cms_toolPickDefault, result, cs_surfaceFlags, item))
	{
		systemMessage ("There is nothing below this item to snap to.");
		return;
	}

	float const dy = result.getPoint ().y - bottom_w.y;
	if (fabsf (dy) < 0.005f)
		return;

	Transform const before_p = item->getTransform_o2p ();
	Transform t = before_p;
	t.setPosition_p (before_p.getPosition_p () + cell->getOwner ().rotate_w2o (Vector::unitY * dy));
	IGNORE_RETURN (sendTransform (*item, t, before_p, CK_edit));
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::enterOrbit ()
{
	GroundScene * const groundScene = getGroundScene ();
	FreeCamera * const camera = groundScene ? groundScene->getGodClientCamera () : 0;
	ClientObject * const item = getTargetObject ();
	if (!camera || !item)
	{
		if (!item)
			systemMessage ("Select an item to orbit around.");
		return;
	}

	Vector const center_w = item->rotateTranslate_o2w (getLocalBox (*item).getCenter ());
	Vector const eye_w    = camera->getPosition_w ();

	//-- the free camera keeps its pivot, yaw and pitch in its cell's space
	CellProperty const * const cameraCell = camera->getParentCell ();
	bool const inCell = cameraCell && !cameraCell->isWorldCell ();
	Vector direction_p = inCell ? cameraCell->getOwner ().rotate_w2o (center_w - eye_w) : (center_w - eye_w);
	Vector const pivot_p = inCell ? cameraCell->getOwner ().rotateTranslate_w2o (center_w) : center_w;

	float distance = direction_p.magnitude ();
	if (distance < cs_orbitMinDistance)
	{
		distance    = 2.5f;
		direction_p = camera->getObjectFrameK_p ();
	}
	else
		direction_p /= distance;

	FreeCamera::Info info = camera->getInfo ();
	info.translate = pivot_p;
	info.yaw       = atan2f (direction_p.x, direction_p.z);
	info.pitch     = -asinf (std::max (-1.0f, std::min (1.0f, direction_p.y)));
	info.distance  = distance;
	camera->setInterpolating (false);
	camera->setInfo (info);
	camera->setPivotDistance (distance);   // switches to pivot mode without moving the pivot

	m_orbit = true;
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::leaveOrbit ()
{
	if (!m_orbit)
		return;

	m_orbit = false;

	GroundScene * const groundScene = getGroundScene ();
	FreeCamera * const camera = groundScene ? groundScene->getGodClientCamera () : 0;
	if (!camera)
		return;

	//-- keep the camera where it is: fly mode positions it at translate
	FreeCamera::Info info = camera->getInfo ();
	info.translate = camera->getPosition_p ();
	info.distance  = 0.0f;
	camera->setInfo (info);
	camera->setMode (FreeCamera::M_fly);
}

//===================================================================
