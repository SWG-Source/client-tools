//===================================================================
//
// SwgCuiDecorationHud.cpp
//
//===================================================================

#include "swgClientUserInterface/FirstSwgClientUserInterface.h"
#include "swgClientUserInterface/SwgCuiDecorationHud.h"

#include "UIButton.h"
#include "UIManager.h"
#include "UIMessage.h"
#include "UIPage.h"
#include "UIText.h"
#include "clientGame/ClientObject.h"
#include "clientGame/ClientWorld.h"
#include "clientGame/DecorCamera.h"
#include "clientGame/CreatureObject.h"
#include "clientGame/Game.h"
#include "clientObject/GameCamera.h"
#include "clientGame/GroundScene.h"
#include "clientUserInterface/CuiMediatorFactory.h"
#include "clientUserInterface/CuiSystemMessageManager.h"
#include "sharedCollision/CollideParameters.h"
#include "sharedCollision/CollisionInfo.h"
#include "sharedObject/CellProperty.h"
#include "sharedObject/NetworkIdManager.h"
#include "sharedObject/Object.h"
#include "swgClientUserInterface/SwgCuiMediatorTypes.h"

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
	m_target         (),
	m_hover          (),
	m_oldView        (0),
	m_looking        (false),
	m_lastMouseX     (0),
	m_lastMouseY     (0)
{
	getPage ().SetSelectable (true);

	//-- everything optional: a missing widget must never take the client down
	IGNORE_RETURN (getCodeDataObject (TUIText,   m_textObjectName, "textObjectName", true));
	IGNORE_RETURN (getCodeDataObject (TUIText,   m_textObjectId,   "textObjectId",   true));
	IGNORE_RETURN (getCodeDataObject (TUIButton, m_buttonExit,     "buttonExit",     true));
	IGNORE_RETURN (getCodeDataObject (TUIButton, m_buttonModeMove,   "buttonModeMove",   true));
	IGNORE_RETURN (getCodeDataObject (TUIButton, m_buttonModeRotate, "buttonModeRotate", true));

	m_panel = dynamic_cast<UIWidget *> (getPage ().GetObjectFromPath ("panel", TUIWidget));
}

//-------------------------------------------------------------------

SwgCuiDecorationHud::~SwgCuiDecorationHud ()
{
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

	UIPoint const & mouse = UIManager::gUIManager ().GetLastMouseCoord ();

	Vector const start_w = camera->getPosition_w ();
	Vector direction_w = camera->rotate_o2w (camera->reverseProjectInScreenSpace (mouse.x, mouse.y));
	if (!direction_w.normalize ())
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
		deactivate ();
		return false;
	}

	//-- camera control and picking only on the empty (world) part of the page.
	//-- The page sees mouse messages before its children, so test the panel's
	//-- rectangle too, or its buttons never get their clicks. A drag that started
	//-- in the world keeps going even when it crosses the panel.
	if (context != &getPage ())
		return true;

	if (!m_looking && isMouseOverPanel ())
		return true;

	GroundScene * const groundScene = getGroundScene ();
	if (!groundScene)
		return true;

	switch (msg.Type)
	{
	case UIMessage::RightMouseDown:
		m_looking    = true;
		m_lastMouseX = msg.MouseCoords.x;
		m_lastMouseY = msg.MouseCoords.y;
		return false;

	case UIMessage::RightMouseUp:
		m_looking = false;
		return false;

	case UIMessage::LeftMouseDown:
		{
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

	case UIMessage::MouseMove:
		if (!m_looking)
			updateHover ();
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
				groundScene->flyRotate (static_cast<float> (dx) * cs_lookRadiansPerPixel, static_cast<float> (dy) * cs_lookRadiansPerPixel);

			return false;
		}
		break;

	case UIMessage::MouseWheel:
		{
			//-- move along the view direction (the free camera's translate is in its parent/cell space)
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
	}

	m_looking = false;
	m_hover   = NetworkId::cms_invalid;
	DecorCamera::setGizmoTarget (m_target);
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

	DecorCamera::clearGizmo ();

	setPointerInputActive (false);
	setInputToggleActive (true);

	CuiMediatorFactory::activate (CuiMediatorTypes::HudGround);

	GroundScene * const groundScene = getGroundScene ();
	if (groundScene)
		groundScene->setView (m_oldView);

	m_looking = false;
}

//===================================================================
