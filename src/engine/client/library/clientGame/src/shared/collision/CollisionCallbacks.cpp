// ======================================================================
//
// CollisionCallbacks.cpp
// tford
//
// copyright 2004, sony online entertainment
//
// ======================================================================

#include "clientGame/FirstClientGame.h"
#include "clientGame/CollisionCallbacks.h"

#include "sharedCollision/SetupSharedCollision.h"
#include "clientGame/ConfigClientGame.h"
#include "clientGame/ClientEffect.h"
#include "clientGame/ClientEffectTemplate.h"
#include "clientGame/ClientEffectTemplateList.h"
#include "clientGame/ClientObject.h"
#include "clientGame/ClientWorld.h"
#include "clientGame/Game.h"
#include "clientGame/ShipController.h"
#include "clientGame/ShipObject.h"
#include "sharedCollision/CollideParameters.h"
#include "sharedCollision/CollisionInfo.h"
#include "sharedCollision/CollisionProperty.h"
#include "sharedDebug/DebugFlags.h"
#include "sharedDebug/InstallTimer.h"
#include "sharedFoundation/CrcLowerString.h"
#include "sharedGame/CollisionCallbackManager.h"
#include "sharedGame/SharedObjectTemplate.h"
#include "sharedNetworkMessages/MessageQueueUpdateShipOnCollision.h"
#include "sharedObject/CellProperty.h"

// ======================================================================

namespace CollisionCallbacksNamespace
{
	ClientEffectTemplate const * ms_shipShipClientEffectTemplate = 0;
	ClientEffectTemplate const * ms_shipObjectClientEffectTemplate = 0;

	bool ms_isPlayingClientEffect = false;
	bool ms_ignoreCollision;

	void remove();

	bool canTestCollisionDetectionOnObjectThisFrame(Object * const object);
	int convertObjectToIndex(Object * const object);
	void onNoHit(Object * const object);
	bool onHitDoVisualsOnly(Object * const object, Object * const wasHitByThisObject);
	bool onHitDoCollisionWith(Object * const object, Object * const wasHitByThisObject);
	bool onHitDoCollisionWithStructure(Object * const object, Object * const wasHitByThisObject);
	bool onHitDoCollisionWithPOBShipElseDoVisualsOnly(Object * const object, Object * const wasHitByThisObject);
	bool onDoCollisionWithTerrain(Object * const object);
	bool intersectAndReflectWithAppearance(Object * const object, Object * const wasHitByThisObject, CollisionCallbackManager::Result & result);
	bool intersectAndReflectWithNearbyStructure(Object * const object, CollisionCallbackManager::Result & result);
	bool isStructureType(int gameObjectType);
	bool respondToCollision(Object * const object, CollisionCallbackManager::Result const & result, bool reportAtmosphericImpact);
}

using namespace CollisionCallbacksNamespace;

// ======================================================================

void CollisionCallbacks::install()
{
	InstallTimer const installTimer("CollisionCallbacks::install");

	CollisionCallbackManager::install();

	CollisionCallbackManager::registerCanTestCollisionDetectionOnObjectThisFrame(CollisionCallbacksNamespace::canTestCollisionDetectionOnObjectThisFrame);
	CollisionCallbackManager::registerConvertObjectToIndexFunction(CollisionCallbacksNamespace::convertObjectToIndex);

	int const shipFighter = static_cast<int>(SharedObjectTemplate::GOT_ship_fighter);
	int const shipCapital = static_cast<int>(SharedObjectTemplate::GOT_ship_capital);
	int const shipStation = static_cast<int>(SharedObjectTemplate::GOT_ship_station);
	int const shipTransport = static_cast<int>(SharedObjectTemplate::GOT_ship_transport);
	int const asteroid = static_cast<int>(SharedObjectTemplate::GOT_misc_asteroid);
	int const miningAsteroidStatic = static_cast<int>(SharedObjectTemplate::GOT_ship_mining_asteroid_static);
	int const miningAsteroidDynamic = static_cast<int>(SharedObjectTemplate::GOT_ship_mining_asteroid_dynamic);
	int const building = static_cast<int>(SharedObjectTemplate::GOT_building);
	int const buildingMunicipal = static_cast<int>(SharedObjectTemplate::GOT_building_municipal);
	int const buildingPlayer = static_cast<int>(SharedObjectTemplate::GOT_building_player);
	int const buildingFactional = static_cast<int>(SharedObjectTemplate::GOT_building_factional);
	int const installation = static_cast<int>(SharedObjectTemplate::GOT_installation);
	int const installationFactory = static_cast<int>(SharedObjectTemplate::GOT_installation_factory);
	int const installationGenerator = static_cast<int>(SharedObjectTemplate::GOT_installation_generator);
	int const installationHarvester = static_cast<int>(SharedObjectTemplate::GOT_installation_harvester);
	int const installationTurret = static_cast<int>(SharedObjectTemplate::GOT_installation_turret);
	int const installationMinefield = static_cast<int>(SharedObjectTemplate::GOT_installation_minefield);

	CollisionCallbackManager::registerNoHitFunction(CollisionCallbacksNamespace::onNoHit, shipFighter);

	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWithPOBShipElseDoVisualsOnly, shipFighter, shipFighter);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWith, shipFighter, shipCapital);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWith, shipFighter, shipStation);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWith, shipFighter, shipTransport);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWith, shipFighter, asteroid);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWith, shipFighter, miningAsteroidStatic);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWith, shipFighter, miningAsteroidDynamic);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWithStructure, shipFighter, building);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWithStructure, shipFighter, buildingMunicipal);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWithStructure, shipFighter, buildingPlayer);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWithStructure, shipFighter, buildingFactional);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWithStructure, shipFighter, installation);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWithStructure, shipFighter, installationFactory);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWithStructure, shipFighter, installationGenerator);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWithStructure, shipFighter, installationHarvester);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWithStructure, shipFighter, installationTurret);
	CollisionCallbackManager::registerOnHitFunction(CollisionCallbacksNamespace::onHitDoCollisionWithStructure, shipFighter, installationMinefield);

	CollisionCallbackManager::registerDoCollisionWithTerrainFunction(CollisionCallbacksNamespace::onDoCollisionWithTerrain);

	{
		CrcLowerString const name("clienteffect/space_collision.cef");
		ms_shipShipClientEffectTemplate = ClientEffectTemplateList::fetch(name);
	}

	{
		CrcLowerString const name("clienteffect/space_collision.cef");
		ms_shipObjectClientEffectTemplate = ClientEffectTemplateList::fetch(name);
	}

	DebugFlags::registerFlag(ms_ignoreCollision, "ClientGame/CollisionCallbacks", "ignoreCollision");

	ExitChain::add(CollisionCallbacksNamespace::remove, "CollisionCallbacks");
}

// ----------------------------------------------------------------------

void CollisionCallbacks::setIgnoreCollision(bool const value)
{
	ms_ignoreCollision = value;
}

// ======================================================================

void CollisionCallbacksNamespace::remove()
{
	if (ms_shipShipClientEffectTemplate)
	{
		ms_shipShipClientEffectTemplate->release();
		ms_shipShipClientEffectTemplate = 0;
	}
	if (ms_shipObjectClientEffectTemplate)
	{
		ms_shipObjectClientEffectTemplate->release();
		ms_shipObjectClientEffectTemplate = 0;
	}

	DebugFlags::unregisterFlag(ms_ignoreCollision);
}

// ----------------------------------------------------------------------

bool CollisionCallbacksNamespace::canTestCollisionDetectionOnObjectThisFrame(Object * const object)
{
	return (object == Game::getPlayerPilotedShip());
}

// ----------------------------------------------------------------------

int CollisionCallbacksNamespace::convertObjectToIndex(Object * const object)
{
	FATAL(!object, ("CollisionCallbacksNamespace::convertObjectToIndex: object == NULL."));

	ClientObject const * clientObject = object->asClientObject();
	if (clientObject)
		return clientObject->getGameObjectType();

	return SharedObjectTemplate::GOT_none;
}

// ----------------------------------------------------------------------

void CollisionCallbacksNamespace::onNoHit(Object * const object)
{
	if (ms_ignoreCollision)
	{
		return;
	}

	ShipObject * shipObject = safe_cast<ShipObject *>(object);
	DEBUG_FATAL (!shipObject, ("CollisionCallbacksNamespace::onNoHit: shipObject == NULL"));

	if (Game::getConstPlayerPilotedShip() == shipObject)
	{
		// A player structure can have useful polygon geometry without a root
		// collision extent large enough to enter CollisionWorld's broad phase.
		// When the normal sweep found nothing, use the same world appearance
		// query used by projectiles and accept only registered structure types.
		CollisionCallbackManager::Result result;
		if (!Game::isSpace() && intersectAndReflectWithNearbyStructure(object, result))
		{
			IGNORE_RETURN(respondToCollision(object, result, true));
			return;
		}

		ms_isPlayingClientEffect = false;
	}
}

// ----------------------------------------------------------------------

bool CollisionCallbacksNamespace::onHitDoVisualsOnly(Object * const object, Object * const wasHitByThisObject)
{
	if (ms_ignoreCollision)
	{
		return false;
	}

	ShipObject * shipObject = safe_cast<ShipObject *>(object);
	ShipObject * wasHitByThisShipObject = safe_cast<ShipObject *>(wasHitByThisObject);

	DEBUG_FATAL (!shipObject, ("CollisionCallbacksNamespace::onHitDoVisualsOnly: shipObject == NULL"));
	DEBUG_FATAL (!wasHitByThisShipObject, ("CollisionCallbacksNamespace::onHitDoVisualsOnly: wasHitByThisShipObject == NULL"));

	if ((Game::getConstPlayerPilotedShip() != shipObject) || (ms_isPlayingClientEffect))
	{
		return true;
	}

	Vector const shipPosition_w(shipObject->getPosition_w());
	Vector const wasHitByThisShipPosition_w(wasHitByThisShipObject->getPosition_w());
	Vector const effectPosition((shipPosition_w + wasHitByThisShipPosition_w) * 0.5f);

	if (ms_shipShipClientEffectTemplate)
	{
		ClientEffect * const clientEffect = ms_shipShipClientEffectTemplate->createClientEffect(CellProperty::getWorldCellProperty(), effectPosition, Vector::unitY);
		clientEffect->execute();
		delete clientEffect;
	}
	ms_isPlayingClientEffect = true;

	return true;
}

// ----------------------------------------------------------------------

bool CollisionCallbacksNamespace::onHitDoCollisionWith(Object * const object, Object * const wasHitByThisObject)
{
	if (ms_ignoreCollision)
	{
		return false;
	}

	DEBUG_FATAL (!object, ("CollisionCallbacksNamespace::onHitDoCollisionWith: Object == NULL"));
	DEBUG_FATAL (!wasHitByThisObject, ("CollisionCallbacksNamespace::onHitDoCollisionWith: wasHitByThisObject == NULL"));

	CollisionCallbackManager::Result result;
	if (CollisionCallbackManager::intersectAndReflect(object, wasHitByThisObject, result))
	{
		return respondToCollision(object, result, false);
	}
	return false;
}

// ----------------------------------------------------------------------

bool CollisionCallbacksNamespace::onHitDoCollisionWithStructure(Object * const object, Object * const wasHitByThisObject)
{
	if (ms_ignoreCollision)
	{
		return false;
	}

	DEBUG_FATAL (!object, ("CollisionCallbacksNamespace::onHitDoCollisionWithStructure: object == NULL"));
	DEBUG_FATAL (!wasHitByThisObject, ("CollisionCallbacksNamespace::onHitDoCollisionWithStructure: wasHitByThisObject == NULL"));

	CollisionCallbackManager::Result result;
	if (CollisionCallbackManager::intersectAndReflect(object, wasHitByThisObject, result))
	{
		return respondToCollision(object, result, true);
	}

	// Player structures and installations can expose their useful collision
	// geometry through their appearance or child objects instead of through the
	// root CollisionProperty extent. Ship projectiles already use this path.
	// Restrict the fallback to ground scenes so normal space collision remains
	// unchanged.
	if (!Game::isSpace() && intersectAndReflectWithAppearance(object, wasHitByThisObject, result))
	{
		return respondToCollision(object, result, true);
	}

	return false;
}

// ----------------------------------------------------------------------

bool CollisionCallbacksNamespace::intersectAndReflectWithAppearance(Object * const object, Object * const wasHitByThisObject, CollisionCallbackManager::Result & result)
{
	ShipObject * const shipObject = dynamic_cast<ShipObject *>(object);
	if (!shipObject || Game::getConstPlayerPilotedShip() != shipObject)
	{
		return false;
	}

	CollisionProperty const * const collisionProperty = object->getCollisionProperty();
	if (!collisionProperty)
	{
		return false;
	}

	Capsule const queryCapsule_w(collisionProperty->getQueryCapsule_w());
	float const radius = queryCapsule_w.getRadius();
	Vector const deltaTraveled_w(queryCapsule_w.getDelta());
	Vector direction_w(deltaTraveled_w);
	if (!direction_w.normalize())
	{
		return false;
	}

	Vector const begin_w(queryCapsule_w.getPointA());
	Vector const end_w(queryCapsule_w.getPointB() + direction_w * radius);
	uint16 const collisionFlags = ClientWorld::CF_tangible |
		ClientWorld::CF_tangibleNotTargetable |
		ClientWorld::CF_childObjects |
		ClientWorld::CF_disablePortalCrossing;

	CollideParameters collideParameters;
	collideParameters.setQuality(CollideParameters::Q_medium);

	CollisionInfo collisionInfo;
	if (!ClientWorld::collideObject(wasHitByThisObject, begin_w, end_w, collideParameters, collisionInfo, collisionFlags, object))
	{
		return false;
	}

	result.m_pointOfCollision_p = collisionInfo.getPoint();
	result.m_normalOfSurface_p = collisionInfo.getNormal();
	result.m_deltaToMoveBack_p = result.m_pointOfCollision_p - end_w;
	result.m_newReflection_p = result.m_normalOfSurface_p.reflectIncoming(direction_w);
	return true;
}

// ----------------------------------------------------------------------

bool CollisionCallbacksNamespace::isStructureType(int const gameObjectType)
{
	switch (gameObjectType)
	{
	case SharedObjectTemplate::GOT_building:
	case SharedObjectTemplate::GOT_building_municipal:
	case SharedObjectTemplate::GOT_building_player:
	case SharedObjectTemplate::GOT_building_factional:
	case SharedObjectTemplate::GOT_installation:
	case SharedObjectTemplate::GOT_installation_factory:
	case SharedObjectTemplate::GOT_installation_generator:
	case SharedObjectTemplate::GOT_installation_harvester:
	case SharedObjectTemplate::GOT_installation_turret:
	case SharedObjectTemplate::GOT_installation_minefield:
		return true;
	default:
		return false;
	}
}

// ----------------------------------------------------------------------

bool CollisionCallbacksNamespace::intersectAndReflectWithNearbyStructure(Object * const object, CollisionCallbackManager::Result & result)
{
	ShipObject * const shipObject = dynamic_cast<ShipObject *>(object);
	if (!shipObject || Game::getConstPlayerPilotedShip() != shipObject)
		return false;

	CollisionProperty const * const collisionProperty = object->getCollisionProperty();
	if (!collisionProperty)
		return false;

	Capsule const queryCapsule_w(collisionProperty->getQueryCapsule_w());
	float const radius = queryCapsule_w.getRadius();
	Vector const deltaTraveled_w(queryCapsule_w.getDelta());
	Vector direction_w(deltaTraveled_w);
	if (!direction_w.normalize())
		return false;

	Vector const begin_w(queryCapsule_w.getPointA());
	Vector const end_w(queryCapsule_w.getPointB() + direction_w * radius);
	uint16 const collisionFlags = ClientWorld::CF_tangible |
		ClientWorld::CF_tangibleNotTargetable |
		ClientWorld::CF_childObjects |
		ClientWorld::CF_disablePortalCrossing;

	CollideParameters collideParameters;
	collideParameters.setQuality(CollideParameters::Q_medium);

	ClientWorld::CollisionInfoVector collisionInfoVector;
	if (!ClientWorld::collide(CellProperty::getWorldCellProperty(), begin_w, end_w, collideParameters, collisionInfoVector, collisionFlags, object))
		return false;

	for (ClientWorld::CollisionInfoVector::const_iterator i = collisionInfoVector.begin(); i != collisionInfoVector.end(); ++i)
	{
		Object const * const collidedObject = i->getObject();
		Object const * const rootObject = collidedObject ? collidedObject->getRootParent() : 0;
		ClientObject const * const clientObject = rootObject ? rootObject->asClientObject() : 0;
		if (!clientObject || !isStructureType(clientObject->getGameObjectType()))
			continue;

		result.m_pointOfCollision_p = i->getPoint();
		result.m_normalOfSurface_p = i->getNormal();
		result.m_deltaToMoveBack_p = result.m_pointOfCollision_p - end_w;
		result.m_newReflection_p = result.m_normalOfSurface_p.reflectIncoming(direction_w);
		return true;
	}

	return false;
}

// ----------------------------------------------------------------------

bool CollisionCallbacksNamespace::respondToCollision(Object * const object, CollisionCallbackManager::Result const & result, bool const reportAtmosphericImpact)
{
	ShipObject * const shipObject = dynamic_cast<ShipObject *>(object);
	if (!shipObject || Game::getConstPlayerPilotedShip() != shipObject)
	{
		return false;
	}

	ShipController * const shipController = safe_cast<ShipController *>(shipObject->getController());
	NOT_NULL(shipController);

	shipController->respondToCollision(result.m_deltaToMoveBack_p, result.m_newReflection_p, result.m_normalOfSurface_p, reportAtmosphericImpact);

	if (!ms_isPlayingClientEffect && ms_shipObjectClientEffectTemplate)
	{
		ClientEffect * const clientEffect = ms_shipObjectClientEffectTemplate->createClientEffect(CellProperty::getWorldCellProperty(), result.m_pointOfCollision_p, Vector::unitY);
		clientEffect->execute();
		delete clientEffect;
	}
	ms_isPlayingClientEffect = true;
	return true;
}

// ----------------------------------------------------------------------

bool CollisionCallbacksNamespace::onHitDoCollisionWithPOBShipElseDoVisualsOnly(Object * const object, Object * const wasHitByThisObject)
{
	if (wasHitByThisObject->getPortalProperty() != 0)
	{
		return CollisionCallbacksNamespace::onHitDoCollisionWith(object, wasHitByThisObject);
	}

	return CollisionCallbacksNamespace::onHitDoVisualsOnly(object, wasHitByThisObject);
}

// ----------------------------------------------------------------------

bool CollisionCallbacksNamespace::onDoCollisionWithTerrain(Object * const object)
{
	// Atmospheric ships use the space flight controller in a ground scene.
	// Keep the dormant terrain response out of normal space flight.
	if (ms_ignoreCollision || Game::isSpace())
	{
		return false;
	}

	DEBUG_FATAL (!object, ("CollisionCallbacksNamespace::onDoCollisionWithTerrain: Object == NULL"));

	ShipObject * shipObject = safe_cast<ShipObject *>(object);
	DEBUG_FATAL (!shipObject, ("CollisionCallbacksNamespace::onDoCollisionWithTerrain: shipObject == NULL"));

	if (Game::getConstPlayerPilotedShip() != shipObject)
	{
		return false;
	}

	CollisionCallbackManager::Result result;
	if (CollisionCallbackManager::intersectAndReflectWithTerrain(object, result))
	{
		ShipController * const shipController = safe_cast<ShipController *>(shipObject->getController());
		NOT_NULL(shipController);

		shipController->respondToCollision(result.m_deltaToMoveBack_p, result.m_newReflection_p, result.m_normalOfSurface_p, true);

		if (!ms_isPlayingClientEffect && ms_shipObjectClientEffectTemplate)
		{
			ClientEffect * const clientEffect = ms_shipObjectClientEffectTemplate->createClientEffect(CellProperty::getWorldCellProperty(), result.m_pointOfCollision_p, Vector::unitY);
			clientEffect->execute();
			delete clientEffect;
		}
		ms_isPlayingClientEffect = true;
		return true;
	}
	return false;
}

// ======================================================================

