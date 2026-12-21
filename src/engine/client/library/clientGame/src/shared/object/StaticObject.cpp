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
#include "clientGame/ClientWorld.h"
#include "sharedMath/Transform.h"
#include "sharedMath/Sphere.h"
#include "sharedObject/Appearance.h"
#include <cmath>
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

	// Read the engine's static object list before resolveVisibility. This
	// pass never requests an LOD, queries dPVS or changes object membership.
	void collectStaticOwners(Frame *frame, CellProperty const *cell, Transform const &camera, float farZ)
	{
		if (!ClientWorld::isInstalled())
			return;
		int const count = ClientWorld::getNumberOfObjects(WOL_TangibleNotTargetable);
		int const limit = count < 8192 ? count : 8192;
		beginWorldScan(frame, count, limit);
		for (int i = 0; i < limit; ++i)
		{
			Object const *object = ClientWorld::getConstObject(WOL_TangibleNotTargetable, i);
			if (!object || !object->isInWorld() || object->getParentCell() != cell)
				continue;
			bool cached = false;
			if (classifyScenery(*object, cached) != MeshKind::Direct)
				continue;
			Appearance const *appearance = object->getAppearance();
			if (!appearance)
				continue;
			Sphere const &sphere = appearance->getSphere();
			Vector const &scale = object->getScale();
			Vector const &c = sphere.getCenter();
			Vector const local(c.x * scale.x, c.y * scale.y, c.z * scale.z);
			Vector const center = camera.rotateTranslate_p2l(object->rotateTranslate_o2w(local));
			float largest = std::fabs(scale.x);
			if (std::fabs(scale.y) > largest)
				largest = std::fabs(scale.y);
			if (std::fabs(scale.z) > largest)
				largest = std::fabs(scale.z);
			worldOwner(frame, object, Point{center.x, center.y, center.z}, sphere.getRadius() * largest, farZ);
		}
	}
}
#endif
