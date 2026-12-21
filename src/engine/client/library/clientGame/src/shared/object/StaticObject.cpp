//========================================================================
//
// StaticObject.cpp
// copyright 2001 Sony Online Entertainment
//
//========================================================================

#include "clientGame/FirstClientGame.h"
#if defined(SWG_VISIBILITY_COMPARE)
#include <cstring>
#include <typeinfo>
#include "clientGame/ClientController.h"
#include "VisibilityProbe.h"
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
	MeshKind classifyScenery(Object const &owner, bool &cached)
	{
		ClientObject const *client = owner.asClientObject();
		if (!client)
			return MeshKind::NonClient;
		if (!client->asStaticObject())
			return MeshKind::NonStatic;
		if (owner.getAttachedTo())
			return MeshKind::Attached;
		if (owner.getPortalProperty())
			return MeshKind::Portal;
		if (owner.getDynamics())
			return MeshKind::Moving;
		// WorldSnapshot installs a default ClientController even on static scenery.
		// The mesh callback also checks its transform history before accepting it.
		if (Controller const *controller = owner.getController())
		{
			if (typeid(*controller) != typeid(ClientController))
				return MeshKind::Controller;
		}
		if (!client->isInitialized())
			return MeshKind::Uninitialized;
		cached = client->isClientCached();
		if (owner.getNumberOfChildObjects())
			return MeshKind::Children;
		char const *name = owner.getObjectTemplateName();
		return name && strncmp(name, "object/static/", 14) == 0
			&& !strstr(name, "door") && !strstr(name, "gate") && !strstr(name, "portal")
			? MeshKind::Direct : MeshKind::Template;
	}
}
#endif
