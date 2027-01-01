//======================================================================
//
// SwgCuiLocationDisplay.cpp
// copyright (c) 2001 Sony Online Entertainment
//
//======================================================================

#include "swgClientUserInterface/FirstSwgClientUserInterface.h"
#ifndef SWG_W64_FMT
// wasm64 (LP64): printf-family arguments are passed at the size the format reads on native x64 (LLP64), with the
// value native prints (32-bit long; low 32 bits of an 8-byte argument). wasm32: unchanged. See NOTES.md "wasm64".
#if defined(__wasm64__)
#define SWG_W64_FMT(T, x)     static_cast<T>(x)
#define SWG_W64_FMTL(T, N, x) static_cast<T>(static_cast<N>(x))
#define SWG_W64_FMTP(T, x)    static_cast<T>(reinterpret_cast<unsigned long long>(x))
#else
#define SWG_W64_FMT(T, x)     (x)
#define SWG_W64_FMTL(T, N, x) (x)
#define SWG_W64_FMTP(T, x)    (x)
#endif
#endif
#line 9
#include "swgClientUserInterface/SwgCuiLocationDisplay.h"

#include "clientGame/ClientRegionManager.h"
#include "clientGame/ClientTextManager.h"
#include "clientGame/ClientWaypointObject.h"
#include "clientGame/CreatureObject.h"
#include "clientGame/Game.h"
#include "clientGame/GroundScene.h"
#include "clientGame/ObjectAttributeManager.h"
#include "clientGraphics/Camera.h"
#include "clientGraphics/Graphics.h"
#include "clientObject/GameCamera.h"
#include "clientTerrain/ClientProceduralTerrainAppearance.h"
#include "clientUserInterface/CuiAction.h"
#include "clientUserInterface/CuiActionManager.h"
#include "clientUserInterface/CuiManager.h"
#include "clientUserInterface/CuiPreferences.h"
#include "clientUserInterface/CuiSettings.h"
#include "clientUserInterface/CuiSoundManager.h"
#include "clientUserInterface/CuiSounds.h"
#include "clientUserInterface/CuiWorkspaceIcon.h"
#include "sharedFoundation/FormattedString.h"
#include "sharedGame/GroundZoneManager.h"
#include "sharedGame/PlanetMapManager.h"
#include "sharedMath/PackedRgb.h"
#include "sharedTerrain/TerrainObject.h"
#include "sharedUtility/DataTable.h"
#include "sharedUtility/DataTableManager.h"
#include "swgClientUserInterface/SwgCuiActions.h"

#include "UIButton.h"
#include "UICheckbox.h"
#include "UIColorEffector.h"
#include "UIData.h"
#include "UIImage.h"
#include "UIMessage.h"
#include "UIText.h"

#include "UnicodeUtils.h"
#include "sharedFoundation/ConfigFile.h"

#include <map>

//======================================================================

namespace
{
	Unicode::String s_toolTip;

	//-- setting a text measures and lays it out again even if it is the same text
	void setIfChanged (UIText & text, const Unicode::String & str)
	{
		static bool const &writeOnChange = SwgLive::keep("textWriteOnChange", ConfigFile::getKeyBool ("ClientUserInterface", "textWriteOnChange", true));

		//-- a text that unrolls starts again with every write
		if (!writeOnChange || text.GetTextUnroll () || text.GetLocalText () != str)
			text.SetLocalText (str);
	}
}

//----------------------------------------------------------------------

SwgCuiLocationDisplay::SwgCuiLocationDisplay (UIPage & page) :
SwgCuiLockableMediator            ("SwgCuiLocationDisplay", page),
m_textLat              (0),
m_textHeight(0),
m_textLong             (0),
m_lastCoord            (-99999,-99999),
m_lastRegion           ()
{
	getCodeDataObject (TUIText,     m_textLat,            "textLat");
	getCodeDataObject (TUIText,     m_textHeight,         "textHeight");
	getCodeDataObject (TUIText,     m_textLong,           "textLong");
	
	m_textLong->SetPreLocalized (true);
	m_textHeight->SetPreLocalized  (true);
	m_textLat->SetPreLocalized  (true);

	setStickyVisible (true);
	setShowFocusedGlowRect(false);
	getPage ().SetVisible (true);

	registerMediatorObject(page, true);
}

//----------------------------------------------------------------------

SwgCuiLocationDisplay::~SwgCuiLocationDisplay ()
{	
	m_textLat  = 0;
	m_textHeight = 0;
	m_textLong = 0;
}

//-----------------------------------------------------------------

void SwgCuiLocationDisplay::performActivate()
{
	if(!CuiPreferences::getLocationDisplayEnabled() || Game::isTutorial())
		deactivate();
	else
		setIsUpdating (true);
}

//-----------------------------------------------------------------

void SwgCuiLocationDisplay::performDeactivate()
{
	setIsUpdating (false);
}

//-----------------------------------------------------------------

void  SwgCuiLocationDisplay::update (float deltaTimeSecs)
{
	CuiMediator::update (deltaTimeSecs);
	if (!getPage ().IsVisible ())
		return;

	static char buf[64];
	static const size_t buf_size = sizeof (buf);

	{
		const Object * const player = Game::getPlayer ();
		if(player)
		{
			Vector fictionalPos = GroundZoneManager::transformWorldLocationToZoneLocation(Game::getSceneId().c_str(), player->getPosition_w ());
			std::string zoneName;
			GroundZoneManager::getZoneName(Game::getSceneId().c_str(), player->getPosition_w(), zoneName);
			fictionalPos = GroundZoneManager::adjustForNonSquareZones(zoneName.c_str(), fictionalPos);

			const UIPoint pt (static_cast<long>(fictionalPos.x), static_cast<long>(fictionalPos.z));
			if (m_lastCoord.x != pt.x)
			{
				snprintf (buf, buf_size, "%d", SWG_W64_FMT(int, pt.x));
				m_textLong->SetLocalText (Unicode::narrowToWide (buf));
			}

			{
				long const y = static_cast<long>(fictionalPos.y);
				snprintf (buf, buf_size, "%d", SWG_W64_FMT(int, y));
				setIfChanged (*m_textHeight, Unicode::narrowToWide (buf));
			}

			if (m_lastCoord.y != pt.y)
			{
				snprintf (buf, buf_size, "%d", SWG_W64_FMT(int, pt.y));
				m_textLat->SetLocalText (Unicode::narrowToWide (buf));
			}

			if((m_lastCoord.x != pt.x) || (m_lastCoord.y != pt.y))
			{
				snprintf (buf, buf_size, "%d, %d", SWG_W64_FMT(int, pt.x), SWG_W64_FMT(int, pt.y));
				m_textLat->GetParentWidget()->SetLocalTooltip(Unicode::narrowToWide(buf));
			}

			m_lastCoord = pt;
		}
	}
}


//======================================================================
