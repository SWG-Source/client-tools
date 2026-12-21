//========================================================================
//
// StaticObject.cpp
// copyright 2001 Sony Online Entertainment
//
//========================================================================

#include "clientGame/FirstClientGame.h"
#if defined(SWG_VISIBILITY_COMPARE)
#include <cstring>
#endif
#include "clientGame/StaticObject.h"

#include "clientGame/ClientCollisionProperty.h"
#include "clientGame/ClientDataFile.h"
#include "clientGame/ClientObject.h"
#include "clientGame/Game.h"
#include "sharedGame/SharedStaticObjectTemplate.h"
#include "sharedObject/AppearanceTemplate.h"
#include "sharedObject/AppearanceTemplateList.h"

// ======================================================================
// class StaticObject
// ======================================================================

StaticObject::StaticObject(const SharedStaticObjectTemplate* newTemplate) :
	ClientObject(newTemplate, ClientWorld::getTangibleNotTargetableNotification())
{
	//-- create appearance @todo this should be lower in ClientObject instead of here and tangibleobject
	if (!Game::isClient () || (Game::isClient () && !newTemplate->getOnlyVisibleInTools ()))
	{
		const std::string &appearanceString = newTemplate->getAppearanceFilename();
		if (appearanceString.size() != 0)
		{
			Appearance *const appearance = AppearanceTemplateList::createAppearance(appearanceString.c_str());
			setAppearance(appearance);
		}
	}

	//-- add collision property
	addProperty(*new ClientCollisionProperty(*this));
}

//-----------------------------------------------------------------------

StaticObject::~StaticObject()
{
}

// ----------------------------------------------------------------------

StaticObject * StaticObject::asStaticObject()
{
	return this;
}

// ----------------------------------------------------------------------

StaticObject const * StaticObject::asStaticObject() const
{
	return this;
}

// ----------------------------------------------------------------------

void StaticObject::endBaselines ()
{
	ClientObject::endBaselines ();

	if (getClientData ())
		getClientData ()->applyOnOff (this, true);
}

// ======================================================================

#if defined(SWG_VISIBILITY_COMPARE)
namespace VisibilityProbe
{
	bool isStaticScenery(Object const &owner)
	{
		ClientObject const *client = owner.asClientObject();
		if (!client || !client->asStaticObject() || owner.getAttachedTo() || owner.getPortalProperty()
			|| owner.getDynamics() || owner.getController() || owner.getNumberOfChildObjects())
			return false;
		char const *name = owner.getObjectTemplateName();
		return name && strncmp(name, "object/static/", 14) == 0
			&& !strstr(name, "door") && !strstr(name, "gate") && !strstr(name, "portal");
	}
}
#endif
