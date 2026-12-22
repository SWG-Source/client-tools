//========================================================================
//
// StaticObject.cpp
// copyright 2001 Sony Online Entertainment
//
//========================================================================

#include "clientGame/FirstClientGame.h"
#if defined(SWG_NATIVE_SCENE)
#include "clientGame/ClientController.h"
#include "clientGraphics/SceneChild.h"
#include "clientObject/DetailAppearance.h"
#include "clientObject/MeshAppearance.h"
#include <cstring>
#include <typeinfo>
#endif
#if defined(SWG_VISIBILITY_COMPARE)
#include <cstring>
#include <typeinfo>
#include "clientGame/ClientController.h"
#include "VisibilityProbe.h"
#include "clientGame/ClientWorld.h"
#include "sharedObject/CellProperty.h"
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

#if defined(SWG_NATIVE_SCENE)
// Called only for already small, bounded draws. Never load a new detail level.
SceneVisibility::CoverageKind SceneVisibility::classifyCoverage(Appearance const &appearance,
	DPVS::Object const &child, DPVS::Object const *parent)
{
	Object const *owner = appearance.getOwner();
	auto const *client = owner ? owner->asClientObject() : nullptr;
	if (!client || !client->asStaticObject()) return CoverageKind::NonStatic;
	auto const *controller = owner->getController();
	auto const *name = owner->getObjectTemplateName();
	// Snapshot scenery can have the default controller. Exclude custom
	// controllers, moving objects, portals and objects with attachments.
	if (!client->isInitialized() || !owner->isInWorld() || !owner->isActive() ||
		owner->getAttachedTo() || owner->getDynamics() || owner->getPortalProperty() ||
		owner->getNumberOfChildObjects() || (controller && typeid(*controller) != typeid(ClientController)) ||
		!name || strncmp(name,"object/static/",14) || strstr(name,"door") || strstr(name,"gate") ||
		strstr(name,"portal")) return CoverageKind::Protected;
	auto const *mesh = dynamic_cast<MeshAppearance const *>(&appearance);
	if (!mesh || mesh->roomMeshHandle() != &child) return CoverageKind::Unstable;
	auto const *root = owner->getAppearance();
	auto const *detail = root && parent ? root->asDetailAppearance() : nullptr;
	bool const stable = detail && detail->getOwner() == owner && !detail->getUserControlled() &&
		detail->visibilityRootForComparison() == parent && detail->stableChildForComparison() == mesh;
	return coverageOwner(root == mesh,parent != nullptr,stable);
}
#endif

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

	static void collectBounds(Frame *frame, Object const *object, Appearance const *appearance,
		Transform const &camera, float farZ, CellProperty const *room)
	{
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
		Point const point = {center.x, center.y, center.z};
		float const radius = sphere.getRadius() * largest;
		if (room)
			roomOwner(frame, room, object, point, radius, farZ, false);
		else
			worldOwner(frame, object, point, radius, farZ);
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
			collectBounds(frame, object, appearance, camera, farZ, 0);
		}
	}

	// The camera is indoors. Enumerate the same two lists as getObjectsInCell
	// once per sample, rather than walking both lists for every room.
	void collectRoomOwners(Frame *frame, Transform const &camera, float farZ)
	{
		if (!ClientWorld::isInstalled() || !beginRooms(frame))
			return;
		for (unsigned i = 0; ; ++i)
		{
			auto const *room = static_cast<CellProperty const *>(roomKey(frame, i));
			if (!room)
				break;
			if (!room->isWorldCell())
			{
				Object const *shell = room->getAppearanceObject();
				if (shell && shell->getAppearance())
					roomOwner(frame, room, shell, Point{}, 0, farZ, true);
			}
		}
		bool truncated = false;
		int const lists[] = {WOL_TangibleNotTargetable, WOL_Tangible};
		for (int list : lists)
		{
			int const count = ClientWorld::getNumberOfObjects(list);
			truncated = truncated || count > 8192;
			for (int i = 0; i < count && i < 8192; ++i)
			{
				Object const *object = ClientWorld::getConstObject(list, i);
				if (!object || !object->isInWorld())
					continue;
				auto const *room = object->getParentCell();
				if (!room || room->isWorldCell() || !hasRoom(frame, room))
					continue;
				ClientObject const *client = object->asClientObject();
				if (!client || !client->isInitialized() || client->asCreatureObject() ||
					(!client->asStaticObject() && !client->asTangibleObject()) ||
					object->getDynamics() || object->getPortalProperty() ||
					!roomPropAttachment(object->getAttachedTo(), &room->getOwner(), object->isChildObject()))
					continue;
				Appearance const *appearance = object->getAppearance();
				if (appearance)
					collectBounds(frame, object, appearance, camera, farZ, room);
			}
		}
		finishRooms(frame, truncated);
	}
}
#endif
