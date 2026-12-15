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
#include "clientGame/Game.h"
#include "clientObject/GameCamera.h"
#include "clientGame/GroundScene.h"
#include "clientUserInterface/CuiMediatorFactory.h"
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

	GroundScene * getGroundScene ()
	{
		return dynamic_cast<GroundScene *> (Game::getScene ());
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
	m_target         (),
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
}

//-------------------------------------------------------------------

SwgCuiDecorationHud::~SwgCuiDecorationHud ()
{
	m_textObjectName = 0;
	m_textObjectId   = 0;
	m_buttonExit     = 0;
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

//-- return value means keep processing
bool SwgCuiDecorationHud::OnMessage (UIWidget * const context, UIMessage const & msg)
{
	//-- Esc leaves the mode wherever the focus is inside our page
	if (msg.Type == UIMessage::KeyDown && msg.Keystroke == UIMessage::Escape)
	{
		deactivate ();
		return false;
	}

	//-- camera control only on the empty (world) part of the page, not on the panel
	if (context != &getPage ())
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

	case UIMessage::MouseMove:
		if (m_looking)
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
	if (context && context == m_buttonExit)
		deactivate ();
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::performActivate ()
{
	getPage ().AddCallback (this);
	if (m_buttonExit)
		m_buttonExit->AddCallback (this);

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
	updateTargetText ();
}

//-------------------------------------------------------------------

void SwgCuiDecorationHud::performDeactivate ()
{
	getPage ().RemoveCallback (this);
	if (m_buttonExit)
		m_buttonExit->RemoveCallback (this);

	setPointerInputActive (false);
	setInputToggleActive (true);

	CuiMediatorFactory::activate (CuiMediatorTypes::HudGround);

	GroundScene * const groundScene = getGroundScene ();
	if (groundScene)
		groundScene->setView (m_oldView);

	m_looking = false;
}

//===================================================================
