//=======================================================================
//
// ShipTargeting.cpp
// copyright (c) 2004 Sony Online Entertainment
//
//=======================================================================

#include "clientGame/FirstClientGame.h"
#include "clientGame/ClientShipTargeting.h"

#include "clientGame/ClientSharedObjectTemplateInterface.h"
#include "clientGame/ClientObject.h"
#include "clientGame/ClientWorld.h"
#include "clientGame/CreatureObject.h"
#include "clientGame/Game.h"
#include "clientGame/GroupObject.h"
#include "clientGame/ShipObject.h"
#include "clientGame/ShipStation.h"
#include "clientGame/TangibleObject.h"
#include "clientGraphics/Camera.h"
#include "clientUserInterface/CuiPreferences.h"
#include "sharedDebug/InstallTimer.h"
#include "sharedFoundation/ConfigFile.h"
#include "sharedFoundation/ExitChain.h"
#include "sharedObject/NetworkIdManager.h"
#include "sharedObject/Appearance.h"
#include "sharedMath/AxialBox.h"
#include "sharedUtility/CallbackReceiver.h"
#include "sharedUtility/Callback.h"

#include <algorithm>
#include <cstdio>
#include <vector>

//=======================================================================

namespace ClientShipTargetingNamespace
{
	class OnScreenVariableReticlePercentageOfScreen : public CallbackReceiver
	{
	public:
		OnScreenVariableReticlePercentageOfScreen();
		virtual ~OnScreenVariableReticlePercentageOfScreen();
		float getValue() const;
		virtual void performCallback();

	private:
		float m_value;
	};

	static const ClientSharedObjectTemplateInterface cs_sharedObjectTemplateInterface;
	static OnScreenVariableReticlePercentageOfScreen * s_onScreenVariableReticlePercentageOfScreen = 0;
	static bool m_variableReticleActive = false;

	ConstWatcher<Object> s_lastAttacker;

	void install();
	void remove();
	void activateVariableReticle(bool const active);

	bool canCycleShip(Object const * actor, Object const * target);
	bool actorAndTargetAreFriends(Object const * actor, Object const * target);
	bool actorAndTargetAreEnemies(Object const * actor, Object const * target);
	bool actorAndTargetAreEnemiesAndTargetIsPlayer(Object const * actor, Object const * target);
	bool actorAndTargetAreFriendsAndTargetIsPlayer(Object const * actor, Object const * target);

	GroupObject const * getPlayerGroupObject();
	void gatherUniqueShipsFromGroup(GroupObject const * group, std::vector<NetworkId> & ships, NetworkId const & ToIgnore);

	float getOnScreenTargetFov();
	bool atmosphericGroundTargetingEnabled(Object const * targetingObject);
	bool isAtmosphericGroundTarget(Object const * targetingObject, Object const * objectToTest);
	void appendAtmosphericGroundTargets(Object const * targetingObject, ShipTargeting::ObjectVector & resultObjects, bool playersOnly = false);
	void appendAtmosphericGroundTargetsUnderReticle(Object const * targetingObject, float targetingFov, ShipTargeting::ObjectVector & resultObjects);
	float targetCenterDot(Object const * targetingObject, Object const * target);
	bool targetIsUnderDefinedReticle(Object const * targetingObject, Object const * target, float targetingFov);
	bool isPracticeTarget(Object const * object);
	void preferCombatTargets(ShipTargeting::ObjectVector & targets);
	Object * traceAtmosphericSelection(char const * command, Object const * actor, Object * selected, ShipTargeting::ObjectVector const & candidates);
	Object * closestAtmosphericGround(Object const * targetingObject, bool playersOnly = false);
	Object * closestAtmosphericGroundUnderReticle(Object const * targetingObject, ShipTargeting::ObjectVector & targets);
}

//=======================================================================

ClientShipTargetingNamespace::OnScreenVariableReticlePercentageOfScreen::OnScreenVariableReticlePercentageOfScreen()
: CallbackReceiver()
, m_value(CuiPreferences::getVariableTargetingReticlePercentage())
{
}

// ----------------------------------------------------------------------

ClientShipTargetingNamespace::OnScreenVariableReticlePercentageOfScreen::~OnScreenVariableReticlePercentageOfScreen()
{
}

// ----------------------------------------------------------------------

float ClientShipTargetingNamespace::OnScreenVariableReticlePercentageOfScreen::getValue() const
{
	return m_value;
}

// ----------------------------------------------------------------------

void ClientShipTargetingNamespace::OnScreenVariableReticlePercentageOfScreen::performCallback()
{
	m_value = CuiPreferences::getVariableTargetingReticlePercentage();
}

//=======================================================================

void ClientShipTargetingNamespace::install()
{
	InstallTimer const installTimer("ClientShipTargetingNamespace::install");

	s_onScreenVariableReticlePercentageOfScreen = new ClientShipTargetingNamespace::OnScreenVariableReticlePercentageOfScreen;
}

// ----------------------------------------------------------------------

void ClientShipTargetingNamespace::remove()
{
	delete s_onScreenVariableReticlePercentageOfScreen;
	s_onScreenVariableReticlePercentageOfScreen = 0;
}

// ----------------------------------------------------------------------

void ClientShipTargetingNamespace::activateVariableReticle(bool const active)
{
	if (m_variableReticleActive == active)
	{
		return;
	}

	if (active)
	{
		// add callback if not already active
		if (!m_variableReticleActive)
		{
			CuiPreferences::getVariableTargetingReticlePercentageCallback().attachReceiver(*s_onScreenVariableReticlePercentageOfScreen);
		}
	}
	else
	{
		// remove callback
		if (m_variableReticleActive)
		{
			CuiPreferences::getVariableTargetingReticlePercentageCallback().detachReceiver(*s_onScreenVariableReticlePercentageOfScreen);
		}
	}

	m_variableReticleActive = active;
}

// ----------------------------------------------------------------------

bool ClientShipTargetingNamespace::canCycleShip(Object const * actor, Object const * target)
{
	return !atmosphericGroundTargetingEnabled(actor) || actorAndTargetAreEnemies(actor, target);
}

// ----------------------------------------------------------------------

bool ClientShipTargetingNamespace::actorAndTargetAreFriends(Object const * const /*actor*/, Object const * const target)
{
	// An enemy that cannot be attacked is still not a friendly contact.
	ClientObject const * const client = target ? target->asClientObject() : 0;
	TangibleObject const * const tangible = client ? client->asTangibleObject() : 0;
	return !tangible || !tangible->isEnemy();
}

// ----------------------------------------------------------------------

bool ClientShipTargetingNamespace::actorAndTargetAreEnemies(Object const * const actor, Object const * const target)
{
	if (target != 0)
	{
		ClientObject const * const clientObject = target->asClientObject();
		if (clientObject != 0)
		{
			TangibleObject const * const tangibleObject = clientObject->asTangibleObject();
			if (tangibleObject != 0)
			{
				return tangibleObject->isEnemy() && (!atmosphericGroundTargetingEnabled(actor) ||
					(tangibleObject->isAttackable() && tangibleObject->isTargettable() && target != Game::getPlayerContainingShip()));
			}
		}
	}
	return false;
}

// ----------------------------------------------------------------------

bool ClientShipTargetingNamespace::actorAndTargetAreEnemiesAndTargetIsPlayer(Object const * const actor, Object const * const target)
{
	if (ClientShipTargetingNamespace::actorAndTargetAreEnemies(actor, target))
	{
		return ShipTargeting::isPlayerShip(cs_sharedObjectTemplateInterface, target);
	}

	return false;
}

// ----------------------------------------------------------------------

bool ClientShipTargetingNamespace::actorAndTargetAreFriendsAndTargetIsPlayer(Object const * const actor, Object const * const target)
{
	if (ClientShipTargetingNamespace::actorAndTargetAreFriends(actor, target))
	{
		return ShipTargeting::isPlayerShip(cs_sharedObjectTemplateInterface, target);
	}

	return false;
}

// ----------------------------------------------------------------------

GroupObject const * ClientShipTargetingNamespace::getPlayerGroupObject()
{
	CreatureObject const * const player = Game::getPlayerCreature();

	if (player != 0)
	{
		CachedNetworkId const & groupId = player->getGroup();
		return safe_cast<const GroupObject *>(groupId.getObject());
	}

	return 0;
}

// ----------------------------------------------------------------------

float ClientShipTargetingNamespace::getOnScreenTargetFov()
{
	Camera const * const camera = Game::getCamera();

	if (camera != 0)
	{
		float const reticlePercentageOfScreen = s_onScreenVariableReticlePercentageOfScreen->getValue();
		return camera->getVerticalFieldOfView() * reticlePercentageOfScreen;
	}

	// should never reach here
	return 0.5f;
}

// ----------------------------------------------------------------------

bool ClientShipTargetingNamespace::atmosphericGroundTargetingEnabled(Object const * const targetingObject)
{
	return targetingObject && !Game::isSpace() && Game::getPlayerContainingShip() != 0;
}

// ----------------------------------------------------------------------

bool ClientShipTargetingNamespace::isAtmosphericGroundTarget(Object const * const targetingObject, Object const * const objectToTest)
{
	if (!atmosphericGroundTargetingEnabled(targetingObject) || !objectToTest)
		return false;

	TangibleObject const * const tangible = dynamic_cast<TangibleObject const *>(objectToTest);
	CreatureObject const * const player = Game::getPlayerCreature();
	ShipObject const * const playerShip = Game::getPlayerContainingShip();
	if (!tangible || tangible == player || !playerShip || !tangible->isTargettable() ||
		playerShip->getPosition_w().magnitudeBetween(tangible->getPosition_w()) > 500.0f)
		return false;

	CreatureObject const * const creature = tangible->asCreatureObject();
	if (tangible->hasCondition(TangibleObject::C_atmosphericHqTurret))
	{
		if (!player || !tangible->isEnemy() || !tangible->isAttackable())
			return false;

		// Only server-marked open-world soldiers accept Combatants. The ship's
		// ground faction may be zero, so the server verifies space allegiance.
		int const combatant = 1;
		int const declared = 2;
		int const combatantNpc = static_cast<int>(0x80000000u); // atmospheric_base_turret
		int const pilotStatus = player->getPvpType();
		int const shipStatus = playerShip->getPvpType();
		if (pilotStatus != declared || shipStatus != declared)
		{
			if (!creature || !tangible->hasCondition(combatantNpc) ||
				(pilotStatus != combatant && pilotStatus != declared) ||
				(shipStatus != combatant && shipStatus != declared) ||
				(playerShip->getPvpFaction() && playerShip->getPvpFaction() != player->getPvpFaction()))
				return false;
		}

		// Invasion patrols share the defense marker but use creature health.
		if (creature)
			return !creature->isPlayer() && !creature->isDead() && !creature->isIncapacitated() &&
				!creature->isInvulnerable() && !creature->isBeast() && !creature->getMasterId().isValid();
		return tangible->getDamageTaken() < tangible->getMaxHitPoints();
	}

	if (!creature || creature->isDead() || creature->isIncapacitated())
		return false;
	if (creature->isPlayer())
	{
		GroupObject const * const group = getPlayerGroupObject();
		if (!creature->isEnemy() || !creature->isAttackable() || creature->getContainingShip() ||
			(group && group->isGroupMember(creature->getNetworkId())))
			return false;
	}
	else
	{
		// Only the server marks fixed GU21.5 rat targets. No client configuration override.
		if (!creature->hasCondition(TangibleObject::C_atmosphericTargetPractice) ||
			creature->isInvulnerable() || creature->isBeast() || creature->getMasterId().isValid())
			return false;
	}
	return true;
}

// ----------------------------------------------------------------------

void ClientShipTargetingNamespace::appendAtmosphericGroundTargets(Object const * const targetingObject, ShipTargeting::ObjectVector & resultObjects, bool playersOnly)
{
	if (!atmosphericGroundTargetingEnabled(targetingObject))
		return;

	int const numberOfObjects = ClientWorld::getNumberOfObjects(WOL_Tangible);
	for (int i = 0; i < numberOfObjects; ++i)
	{
		Object * const objectToTest = ClientWorld::getObject(WOL_Tangible, i);
		if (!isAtmosphericGroundTarget(targetingObject, objectToTest))
			continue;
		if (playersOnly && !static_cast<TangibleObject const *>(objectToTest)->isPlayer())
			continue;
		if (std::find(resultObjects.begin(), resultObjects.end(), objectToTest) == resultObjects.end())
			resultObjects.push_back(objectToTest);
	}
}

// ----------------------------------------------------------------------

float ClientShipTargetingNamespace::targetCenterDot(Object const * const targetingObject, Object const * const target)
{
	if (!targetingObject || !target)
		return -1.0f;
	Vector aimPoint = target->getPosition_w();
	TangibleObject const * const ground = dynamic_cast<TangibleObject const *>(target);
	if (ground && ground->hasCondition(TangibleObject::C_atmosphericHqTurret) && target->getAppearance())
	{
		AxialBox const box = target->getAppearance()->getTangibleExtent();
		if (!box.isEmpty())
			aimPoint = target->rotateTranslate_o2w(box.getCenter());
	}
	Vector directionToTarget = aimPoint - targetingObject->getPosition_w();
	if (!directionToTarget.normalize())
		return 1.0f;
	return targetingObject->getObjectFrameK_w().dot(directionToTarget);
}

// ----------------------------------------------------------------------

bool ClientShipTargetingNamespace::targetIsUnderDefinedReticle(Object const * const targetingObject, Object const * const target, float const targetingFov)
{
	float const targetDot = clamp(-1.0f, targetCenterDot(targetingObject, target), 1.0f);
	return acos(targetDot) < targetingFov * 0.5f;
}

// ----------------------------------------------------------------------

void ClientShipTargetingNamespace::appendAtmosphericGroundTargetsUnderReticle(Object const * const targetingObject, float const targetingFov, ShipTargeting::ObjectVector & resultObjects)
{
	if (!atmosphericGroundTargetingEnabled(targetingObject))
		return;
	resultObjects.erase(std::remove_if(resultObjects.begin(), resultObjects.end(),
		[targetingObject](Object const * target) { return !canCycleShip(targetingObject, target); }), resultObjects.end());
	ShipTargeting::ObjectVector targets;
	appendAtmosphericGroundTargets(targetingObject, targets);
	for (ShipTargeting::ObjectVector::const_iterator iter = targets.begin(); iter != targets.end(); ++iter)
	{
		if (targetIsUnderDefinedReticle(targetingObject, *iter, targetingFov))
			resultObjects.push_back(*iter);
	}
}

// ----------------------------------------------------------------------

Object * ClientShipTargetingNamespace::closestAtmosphericGround(Object const * const targetingObject, bool playersOnly)
{
	ShipTargeting::ObjectVector targets;
	appendAtmosphericGroundTargets(targetingObject, targets, playersOnly);
	if (!playersOnly)
		preferCombatTargets(targets);
	Object * bestTarget = 0;
	float bestDistance = 0.0f;
	for (ShipTargeting::ObjectVector::const_iterator iter = targets.begin(); iter != targets.end(); ++iter)
	{
		float const distance = targetingObject->getPosition_w().magnitudeBetween((*iter)->getPosition_w());
		if (!bestTarget || distance < bestDistance)
		{
			bestTarget = *iter;
			bestDistance = distance;
		}
	}
	if (atmosphericGroundTargetingEnabled(targetingObject))
		return traceAtmosphericSelection(playersOnly ? "ClosestEnemyPlayerGround" : "ClosestEnemyGround", targetingObject, bestTarget, targets);
	return bestTarget;
}

// ----------------------------------------------------------------------

Object * ClientShipTargetingNamespace::closestAtmosphericGroundUnderReticle(Object const * const targetingObject, ShipTargeting::ObjectVector & targets)
{
	appendAtmosphericGroundTargetsUnderReticle(targetingObject, getOnScreenTargetFov(), targets);
	Object * bestTarget = 0;
	float bestDot = -1.0f;
	for (ShipTargeting::ObjectVector::const_iterator iter = targets.begin(); iter != targets.end(); ++iter)
	{
		float const dot = targetCenterDot(targetingObject, *iter);
		if (dot > bestDot)
		{
			bestDot = dot;
			bestTarget = *iter;
		}
	}
	return bestTarget;
}

// ----------------------------------------------------------------------

void ClientShipTargetingNamespace::gatherUniqueShipsFromGroup(GroupObject const * const group, std::vector<NetworkId> & ships, NetworkId const & ToIgnore)
{
	typedef std::set<NetworkId> UniqueSet;
	UniqueSet uniqueSet;

	GroupObject::GroupMemberVector const & members = group->getGroupMembers();
	GroupObject::GroupMemberVector::const_iterator ii = members.begin();
	GroupObject::GroupMemberVector::const_iterator iiEnd = members.end();

	for (; ii != iiEnd; ++ii)
	{
		if (ii->first != ToIgnore)
		{
			NetworkId const & shipId = group->getShipFromMember(ii->first);
			UniqueSet::const_iterator ii = uniqueSet.find(shipId);
			if (ii != uniqueSet.end())
			{
				ships.push_back(shipId);
				uniqueSet.insert(shipId);
			}
		}
	}
}

//=======================================================================

using namespace ClientShipTargetingNamespace;

//=======================================================================

void ClientShipTargeting::install()
{
	InstallTimer const installTimer("ClientShipTargeting::install");

	ClientShipTargetingNamespace::install();
	ExitChain::add(remove, "ClientShipTargetingNamespace::remove");
}

// ----------------------------------------------------------------------

void ClientShipTargeting::activateVariableReticle(bool const active)
{
	ClientShipTargetingNamespace::activateVariableReticle(active);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::closestShip(Object const * const targetingObject)
{
	return ShipTargeting::closestShipInWorld(cs_sharedObjectTemplateInterface, targetingObject);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::closestCapShip(Object const * const targetingObject)
{
	return ShipTargeting::closestCapShipInWorld(cs_sharedObjectTemplateInterface, targetingObject);
}

// ----------------------------------------------------------------------

namespace ClientShipTargetingNamespace
{
	// Opt-in QA trace. Only scan on a targeting command, never during HUD updates.
	Object * traceAtmosphericSelection(char const * command, Object const * actor, Object * selected,
		ShipTargeting::ObjectVector const & candidates)
	{
		static int samples = 0;
		if (samples >= 100 || !ConfigFile::getKeyBool("ClientGame", "atmosphericTargetDiagnostics", false))
			return selected;

		FILE * log = 0;
		if (fopen_s(&log, "atmospheric-targets.log", samples ? "a" : "w") || !log)
			return selected;

		CreatureObject const * const player = Game::getPlayerCreature();
		ShipObject const * const ship = Game::getPlayerContainingShip();
		fprintf(log, "%d %s pilotPvp=%d shipPvp=%d current=%s selected=%s candidates=%u\n",
			++samples, command, player ? int(player->getPvpType()) : -1, ship ? int(ship->getPvpType()) : -1,
			player ? player->getLookAtTarget().getValueString().c_str() : "-",
			selected ? selected->getNetworkId().getValueString().c_str() : "-", unsigned(candidates.size()));
		for (ShipTargeting::ObjectVector::const_iterator it = candidates.begin(); it != candidates.end(); ++it)
			fprintf(log, "  candidate %s %s\n", (*it)->getNetworkId().getValueString().c_str(), (*it)->getObjectTemplateName());

		int const count = ClientWorld::getNumberOfObjects(WOL_Tangible);
		for (int i = 0; i < count; ++i)
		{
			TangibleObject const * const obj = dynamic_cast<TangibleObject const *>(ClientWorld::getObject(WOL_Tangible, i));
			if (!obj || (!obj->hasCondition(TangibleObject::C_atmosphericHqTurret) && obj != selected &&
				(!player || player->getLookAtTarget() != obj->getNetworkId())))
				continue;
			CreatureObject const * const mob = obj->asCreatureObject();
			fprintf(log, "  %s %s range=%.1f eligible=%d marked=%d targetable=%d enemy=%d attackable=%d protected=%d dead=%d incap=%d owned=%d\n",
				obj->getNetworkId().getValueString().c_str(), obj->getObjectTemplateName(),
				actor->getPosition_w().magnitudeBetween(obj->getPosition_w()), isAtmosphericGroundTarget(actor, obj),
				obj->hasCondition(TangibleObject::C_atmosphericHqTurret), obj->isTargettable(), obj->isEnemy(), obj->isAttackable(),
				obj->isInvulnerable(), mob && mob->isDead(), mob && mob->isIncapacitated(), mob && mob->getMasterId().isValid());
			if (mob && obj->getAppearance() && obj->hasCondition(TangibleObject::C_atmosphericHqTurret))
			{
				AxialBox const box = obj->getAppearance()->getTangibleExtent();
				if (!box.isEmpty())
				{
					Vector const center = box.getCenter();
					Vector const observer = obj->rotateTranslate_w2o(actor->getPosition_w()) - center;
					fprintf(log, "    localCenter=(%.2f,%.2f,%.2f) size=(%.2f,%.2f,%.2f) observerFromCenter=(%.2f,%.2f,%.2f)\n",
						center.x, center.y, center.z, box.getWidth(), box.getHeight(), box.getDepth(), observer.x, observer.y, observer.z);
				}
			}
		}
		fclose(log);
		return selected;
	}
}

Object * ClientShipTargeting::closestUnderReticle(Object const * const targetingObject)
{
	if (!atmosphericGroundTargetingEnabled(targetingObject))
		return ShipTargeting::closestUnderReticleInWorld(cs_sharedObjectTemplateInterface, targetingObject);

	ShipTargeting::ObjectVector ships;
	ShipTargeting::allShipsWithRelationshipInWorld(cs_sharedObjectTemplateInterface, targetingObject, canCycleShip, ships);
	ShipTargeting::ObjectVector ground;
	Object * best = closestAtmosphericGroundUnderReticle(targetingObject, ground);
	float bestDot = targetCenterDot(targetingObject, best);
	for (ShipTargeting::ObjectVector::const_iterator it = ships.begin(); it != ships.end(); ++it)
	{
		float const dot = targetCenterDot(targetingObject, *it);
		if (dot > bestDot)
		{
			bestDot = dot;
			best = *it;
		}
	}
	return traceAtmosphericSelection("underReticleGround", targetingObject, best, ground);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::closestPlayer(Object const * const targetingObject)
{
	return ShipTargeting::closestPlayerInWorld(cs_sharedObjectTemplateInterface, targetingObject);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::closestNPC(Object const * const targetingObject)
{
	return ShipTargeting::closestNPCInWorld(cs_sharedObjectTemplateInterface, targetingObject);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::closestEnemy(Object const * const targetingObject)
{
	Object * const shipTarget = closestShipInWorldWithRelationShip(cs_sharedObjectTemplateInterface, targetingObject, actorAndTargetAreEnemies);
	Object * const playerTarget = closestAtmosphericGround(targetingObject);
	if (shipTarget && isPracticeTarget(playerTarget))
		return shipTarget;
	if (!shipTarget)
		return playerTarget;
	if (!playerTarget)
		return shipTarget;
	float const shipDistance = targetingObject->getPosition_w().magnitudeBetween(shipTarget->getPosition_w());
	float const playerDistance = targetingObject->getPosition_w().magnitudeBetween(playerTarget->getPosition_w());
	return playerDistance < shipDistance ? playerTarget : shipTarget;
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::closestEnemyPlayer(Object const * const targetingObject)
{
	Object * const shipTarget = closestShipInWorldWithRelationShip(cs_sharedObjectTemplateInterface, targetingObject, actorAndTargetAreEnemiesAndTargetIsPlayer);
	Object * const playerTarget = closestAtmosphericGround(targetingObject, true);
	if (!shipTarget)
		return playerTarget;
	if (!playerTarget)
		return shipTarget;
	float const shipDistance = targetingObject->getPosition_w().magnitudeBetween(shipTarget->getPosition_w());
	float const playerDistance = targetingObject->getPosition_w().magnitudeBetween(playerTarget->getPosition_w());
	return playerDistance < shipDistance ? playerTarget : shipTarget;
}

// ----------------------------------------------------------------------

bool ClientShipTargeting::isAtmosphericGroundTarget(Object const * const objectToTest)
{
	ShipObject const * const playerShip = Game::getPlayerContainingShip();
	return ClientShipTargetingNamespace::isAtmosphericGroundTarget(playerShip, objectToTest);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::closestFriend(Object const * const targetingObject)
{
	return closestShipInWorldWithRelationShip(cs_sharedObjectTemplateInterface, targetingObject, actorAndTargetAreFriends);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::closestFriendPlayer(Object const * const targetingObject)
{
	return closestShipInWorldWithRelationShip(cs_sharedObjectTemplateInterface, targetingObject, actorAndTargetAreFriendsAndTargetIsPlayer);
}

// ----------------------------------------------------------------------

namespace ClientShipTargetingNamespace
{
	bool isPracticeTarget(Object const * object)
	{
		TangibleObject const * const target = dynamic_cast<TangibleObject const *>(object);
		return target && target->hasCondition(TangibleObject::C_atmosphericTargetPractice);
	}

	// Enemy commands fall back to practice targets only in the absence of combat targets.
	void preferCombatTargets(ShipTargeting::ObjectVector & targets)
	{
		if (std::find_if(targets.begin(), targets.end(), [](Object const * obj) { return !isPracticeTarget(obj); }) != targets.end())
			targets.erase(std::remove_if(targets.begin(), targets.end(), isPracticeTarget), targets.end());
	}

	// Patrols can stream in and out between key presses. Walk stable network IDs
	// and use the insertion point when the previous target is no longer eligible.
	Object * cycleAtmosphericTarget(ShipTargeting::ObjectVector & targets, Object const * current, bool forward, bool combatFirst = false)
	{
		if (targets.empty())
			return 0;

		if (combatFirst)
		{
			preferCombatTargets(targets);
			if (isPracticeTarget(current) && !isPracticeTarget(targets.front()))
				current = 0;
		}
		auto const byId = [](Object const * a, Object const * b) { return a->getNetworkId() < b->getNetworkId(); };
		std::sort(targets.begin(), targets.end(), byId);
		if (!current)
			return forward ? targets.front() : targets.back();

		if (forward)
		{
			auto const next = std::upper_bound(targets.begin(), targets.end(), current, byId);
			return next == targets.end() ? targets.front() : *next;
		}

		auto const pos = std::lower_bound(targets.begin(), targets.end(), current, byId);
		return pos == targets.begin() ? targets.back() : *(pos - 1);
	}
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::getNextAnything(Object const * const targetingObject, Object const * const currentTarget)
{
	ShipTargeting::ObjectVector resultObjects;
	ShipTargeting::allShipsWithRelationshipInWorld(cs_sharedObjectTemplateInterface, targetingObject, canCycleShip, resultObjects);
	appendAtmosphericGroundTargets(targetingObject, resultObjects);
	if (atmosphericGroundTargetingEnabled(targetingObject))
		return traceAtmosphericSelection("NextAnything", targetingObject,
			cycleAtmosphericTarget(resultObjects, currentTarget, true), resultObjects);
	std::sort(resultObjects.begin(), resultObjects.end());
	return getNextTarget(resultObjects, currentTarget);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::getPreviousAnything(Object const * const targetingObject, Object const * const currentTarget)
{
	ShipTargeting::ObjectVector resultObjects;
	ShipTargeting::allShipsWithRelationshipInWorld(cs_sharedObjectTemplateInterface, targetingObject, canCycleShip, resultObjects);
	appendAtmosphericGroundTargets(targetingObject, resultObjects);
	if (atmosphericGroundTargetingEnabled(targetingObject))
		return cycleAtmosphericTarget(resultObjects, currentTarget, false);
	std::sort(resultObjects.begin(), resultObjects.end());
	return getPreviousTarget(resultObjects, currentTarget);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::getNextFriendly(Object const * const targetingObject, Object const * const currentTarget)
{
	ShipTargeting::ObjectVector resultObjects;
	ShipTargeting::allShipsWithRelationshipInWorld(cs_sharedObjectTemplateInterface, targetingObject, actorAndTargetAreFriends, resultObjects);
	return getNextTarget(resultObjects, currentTarget);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::getPreviousFriendly(Object const * const targetingObject, Object const * const currentTarget)
{
	ShipTargeting::ObjectVector resultObjects;
	ShipTargeting::allShipsWithRelationshipInWorld(cs_sharedObjectTemplateInterface, targetingObject, actorAndTargetAreFriends, resultObjects);
	return getPreviousTarget(resultObjects, currentTarget);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::getNextEnemy(Object const * const targetingObject, Object const * const currentTarget)
{
	ShipTargeting::ObjectVector resultObjects;
	ShipTargeting::allShipsWithRelationshipInWorld(cs_sharedObjectTemplateInterface, targetingObject, actorAndTargetAreEnemies, resultObjects);
	appendAtmosphericGroundTargets(targetingObject, resultObjects);
	if (atmosphericGroundTargetingEnabled(targetingObject))
		return traceAtmosphericSelection("NextEnemy", targetingObject,
			cycleAtmosphericTarget(resultObjects, currentTarget, true, true), resultObjects);
	std::sort(resultObjects.begin(), resultObjects.end());
	return getNextTarget(resultObjects, currentTarget);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::getPreviousEnemy(Object const * const targetingObject, Object const * const currentTarget)
{
	ShipTargeting::ObjectVector resultObjects;
	ShipTargeting::allShipsWithRelationshipInWorld(cs_sharedObjectTemplateInterface, targetingObject, actorAndTargetAreEnemies, resultObjects);
	appendAtmosphericGroundTargets(targetingObject, resultObjects);
	if (atmosphericGroundTargetingEnabled(targetingObject))
		return cycleAtmosphericTarget(resultObjects, currentTarget, false, true);
	std::sort(resultObjects.begin(), resultObjects.end());
	return getPreviousTarget(resultObjects, currentTarget);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::getNextFriendlyPlayer(Object const * const targetingObject, Object const * const currentTarget)
{
	ShipTargeting::ObjectVector resultObjects;
	ShipTargeting::allShipsWithRelationshipInWorld(cs_sharedObjectTemplateInterface, targetingObject, actorAndTargetAreFriendsAndTargetIsPlayer, resultObjects);
	return getNextTarget(resultObjects, currentTarget);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::getPreviousFriendlyPlayer(Object const * const targetingObject, Object const * const currentTarget)
{
	ShipTargeting::ObjectVector resultObjects;
	ShipTargeting::allShipsWithRelationshipInWorld(cs_sharedObjectTemplateInterface, targetingObject, actorAndTargetAreFriendsAndTargetIsPlayer, resultObjects);
	return getPreviousTarget(resultObjects, currentTarget);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::getNextEnemyPlayer(Object const * const targetingObject, Object const * const currentTarget)
{
	ShipTargeting::ObjectVector resultObjects;
	ShipTargeting::allShipsWithRelationshipInWorld(cs_sharedObjectTemplateInterface, targetingObject, actorAndTargetAreEnemiesAndTargetIsPlayer, resultObjects);
	appendAtmosphericGroundTargets(targetingObject, resultObjects, true);
	if (atmosphericGroundTargetingEnabled(targetingObject))
		return traceAtmosphericSelection("NextEnemyPlayer", targetingObject,
			cycleAtmosphericTarget(resultObjects, currentTarget, true), resultObjects);
	std::sort(resultObjects.begin(), resultObjects.end());
	return getNextTarget(resultObjects, currentTarget);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::getPreviousEnemyPlayer(Object const * const targetingObject, Object const * const currentTarget)
{
	ShipTargeting::ObjectVector resultObjects;
	ShipTargeting::allShipsWithRelationshipInWorld(cs_sharedObjectTemplateInterface, targetingObject, actorAndTargetAreEnemiesAndTargetIsPlayer, resultObjects);
	appendAtmosphericGroundTargets(targetingObject, resultObjects, true);
	if (atmosphericGroundTargetingEnabled(targetingObject))
		return cycleAtmosphericTarget(resultObjects, currentTarget, false);
	std::sort(resultObjects.begin(), resultObjects.end());
	return getPreviousTarget(resultObjects, currentTarget);
}

// ----------------------------------------------------------------------

int ClientShipTargeting::getOnScreenVariableReticleRadius()
{
	Camera const * const camera = Game::getCamera();

	if (camera != 0)
	{
		float const viewportHeight = static_cast<float>(camera->getViewportHeight());
		float const reticlePercentageOfScreen = s_onScreenVariableReticlePercentageOfScreen->getValue();
		float const targetDiameter = viewportHeight * reticlePercentageOfScreen;
		return static_cast<int>(targetDiameter * 0.5f);
	}

	// should never reach here while in game
	return 1;
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::getNextTargetOnScreenUnderVariableReticle(Object const * const targetingObject, Object const * const currentTarget)
{
	ShipTargeting::ObjectVector objectsInFov;
	float const onScreenTargetFov = ClientShipTargetingNamespace::getOnScreenTargetFov();
	ShipTargeting::allShipsInWorldUnderDefinedReticle(cs_sharedObjectTemplateInterface, targetingObject, onScreenTargetFov, objectsInFov);
	appendAtmosphericGroundTargetsUnderReticle(targetingObject, onScreenTargetFov, objectsInFov);
	if (atmosphericGroundTargetingEnabled(targetingObject))
		return traceAtmosphericSelection("NextTargetOnScreenUnderVariableReticle", targetingObject,
			cycleAtmosphericTarget(objectsInFov, currentTarget, true), objectsInFov);
	std::sort(objectsInFov.begin(), objectsInFov.end());
	return getNextTarget(objectsInFov, currentTarget);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::getPreviousTargetOnScreenUnderVariableReticle(Object const * const targetingObject, Object const * const currentTarget)
{
	ShipTargeting::ObjectVector objectsInFov;
	float const onScreenTargetFov = ClientShipTargetingNamespace::getOnScreenTargetFov();
	ShipTargeting::allShipsInWorldUnderDefinedReticle(cs_sharedObjectTemplateInterface, targetingObject, onScreenTargetFov, objectsInFov);
	appendAtmosphericGroundTargetsUnderReticle(targetingObject, onScreenTargetFov, objectsInFov);
	if (atmosphericGroundTargetingEnabled(targetingObject))
		return cycleAtmosphericTarget(objectsInFov, currentTarget, false);
	std::sort(objectsInFov.begin(), objectsInFov.end());
	return getPreviousTarget(objectsInFov, currentTarget);
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::getGroupLeader(Object const * const /*targetingObject*/)
{
	GroupObject const * group = getPlayerGroupObject();

	if (group != 0)
	{
		NetworkId const & leaderId = group->getLeader();

		CreatureObject const * const player = Game::getPlayerCreature();
		if (player != 0)
		{
			if (player->getNetworkId() == leaderId)
			{
				return 0;
			}
		}

		Object * const leader = NetworkIdManager::getObjectById(group->getShipFromMember(leaderId));
		return leader;
	}
	return 0;
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::getNextGroupMember(Object const * const targetingObject, Object const * const currentTarget)
{
	GroupObject const * group = getPlayerGroupObject();

	if (group != 0)
	{
		GroupObject::GroupMemberVector const & members = group->getGroupMembers();

		if (currentTarget != 0)
		{
			// find the next person in your group not youself
			CreatureObject const * const player = Game::getPlayerCreature();
			NetworkId const & playerId = (player != 0) ? player->getNetworkId() : NetworkId::cms_invalid;

			std::vector<NetworkId> otherShips;
			gatherUniqueShipsFromGroup(group, otherShips, playerId);

			std::vector<NetworkId>::const_iterator ii = std::find(otherShips.begin(), otherShips.end(), currentTarget->getNetworkId());
			if (ii != otherShips.end())
			{
				std::vector<NetworkId>::const_iterator next = ii;
				++next;
				if (next == otherShips.end())
				{
					next = otherShips.begin();
				}

				return (NetworkIdManager::getObjectById(*next));
			}
		}

		// no one was previously targeted that was in the group so grab the leader
		Object * const leader = getGroupLeader(targetingObject);

		if (leader != 0)
		{
			return leader;
		}

		// we are the leader so NULL was returned.  find the second person in the
		// group.  groups always have at least 2 people in them
		GroupObject::GroupMemberVector::const_iterator ii = members.begin();

		++ii;
		if (ii != members.end())
		{
			NetworkId const & shipId = group->getShipFromMember(ii->first);
			return(NetworkIdManager::getObjectById(shipId));
		}
	}

	return 0;
}

// ----------------------------------------------------------------------

Object * ClientShipTargeting::getPreviousGroupMember(Object const * const targetingObject, Object const * const currentTarget)
{
	GroupObject const * group = getPlayerGroupObject();

	if (group != 0)
	{
		GroupObject::GroupMemberVector const & members = group->getGroupMembers();

		if (currentTarget != 0)
		{
			// find the next person in your group not youself
			CreatureObject const * const player = Game::getPlayerCreature();
			NetworkId const & playerId = (player != 0) ? player->getNetworkId() : NetworkId::cms_invalid;

			std::vector<NetworkId> otherShips;
			gatherUniqueShipsFromGroup(group, otherShips, playerId);

			std::vector<NetworkId>::const_iterator ii = std::find(otherShips.begin(), otherShips.end(), currentTarget->getNetworkId());
			if (ii != otherShips.end())
			{
				std::vector<NetworkId>::const_iterator next = ii;
				if (next == otherShips.begin())
				{
					next = otherShips.end();
				}

				--next;

				return (NetworkIdManager::getObjectById(*next));
			}
		}

		// no one was previously targeted that was in the group so grab the leader
		Object * const leader = getGroupLeader(targetingObject);

		if (leader != 0)
		{
			return leader;
		}

		// we are the leader so NULL was returned.  find the second person in the
		// group.  groups always have at least 2 people in them
		GroupObject::GroupMemberVector::const_reverse_iterator ii = members.rbegin();

		if (ii != members.rend())
		{
			NetworkId const & shipId = group->getShipFromMember(ii->first);
			return(NetworkIdManager::getObjectById(shipId));
		}
	}

	return 0;
}

// ----------------------------------------------------------------------

void ClientShipTargeting::onPlayerShipHit(Object const *attacker)
{
	s_lastAttacker = attacker;

	// Target the attacker if the player creature is in a ship station and doesn't already have a target
	CreatureObject * const playerCreature = Game::getPlayerCreature();
	if (attacker && playerCreature && playerCreature->getLookAtTarget() == NetworkId::cms_invalid && playerCreature->getShipStation() != ShipStation::ShipStation_None)
		playerCreature->setLookAtTarget(attacker->getNetworkId());
}

// ----------------------------------------------------------------------

Object const *ClientShipTargeting::getLastAttacker()
{
	return s_lastAttacker.getPointer();
}

//=======================================================================
