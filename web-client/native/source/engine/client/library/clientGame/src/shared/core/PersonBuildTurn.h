// ======================================================================
//
// PersonBuildTurn.h
//
// Whose mesh may wait for its turn when many people come into view at once.
// The player and whoever matters to him right now never wait.
//
// ======================================================================

#ifndef INCLUDED_PersonBuildTurn_H
#define INCLUDED_PersonBuildTurn_H

#include "clientGame/ClientObject.h"
#include "clientGame/ContainerInterface.h"
#include "clientGame/CreatureObject.h"
#include "clientSkeletalAnimation/SkeletalAppearance2.h"
#include "sharedObject/Container.h"
#include "sharedObject/NetworkIdManager.h"

// ======================================================================

namespace PersonBuildTurn
{
	struct Facts
	{
		bool inWorld;          // a ground scene that is not loading
		bool withPlayer;       // a creature, and there is a player
		bool own;              // the player himself
		bool target;           // the player looks at him or means him
		bool fight;            // one of the two attacks the other
		bool group;            // same group as the player
		bool mount;            // rides, or is ridden
		bool ownPet;           // the player is his master
		bool masterHere;       // his master is another person in the world
		bool masterWaits;      // who waits for his turn
		bool masterDrawn;      // who has been drawn already
		bool askedBefore;      // he has waited himself

		Facts() : inWorld(false), withPlayer(false), own(false), target(false), fight(false), group(false), mount(false), ownPet(false), masterHere(false), masterWaits(false), masterDrawn(false), askedBefore(false) {}
	};

	SkeletalAppearance2::BuildTurn decide(Facts const &facts);
	Facts                          getFacts(Object const &object, CreatureObject const *player, bool inWorld);
	bool                           isRiddenOrRides(CreatureObject const &creature);
}

// ======================================================================

inline SkeletalAppearance2::BuildTurn PersonBuildTurn::decide(Facts const &facts)
{
	if (!facts.inWorld || !facts.withPlayer)
		return SkeletalAppearance2::BT_atOnce;

	if (facts.own || facts.target || facts.fight || facts.group || facts.mount || facts.ownPet)
		return SkeletalAppearance2::BT_atOnce;

	//-- A pet comes with its master, not before him.
	if (facts.masterHere)
	{
		if (facts.masterWaits)
			return SkeletalAppearance2::BT_mustWait;
		if (facts.masterDrawn)
			return SkeletalAppearance2::BT_atOnce;
		// The master may be out of view, or only be asked after his pet in this first picture.
		if (!facts.askedBefore)
			return SkeletalAppearance2::BT_mustWait;
	}

	return SkeletalAppearance2::BT_mayWait;
}

// ----------------------------------------------------------------------
/**
 * Does not trust the state of the mount: it may come later than the rider, and nobody may ride on nothing.
 */

inline bool PersonBuildTurn::isRiddenOrRides(CreatureObject const &creature)
{
	if (creature.isRidingMount() || creature.getMountedCreature() || creature.getRiderDriverCreature())
		return true;

	Container const *const container = ContainerInterface::getContainer(creature);
	if (container)
		for (ContainerConstIterator it = container->begin(); it != container->end(); ++it)
		{
			Object const *const content = (*it).getObject();
			ClientObject const *const clientContent = content ? content->asClientObject() : 0;
			if (clientContent && clientContent->asCreatureObject())
				return true;
		}

	return false;
}

// ----------------------------------------------------------------------

inline PersonBuildTurn::Facts PersonBuildTurn::getFacts(Object const &object, CreatureObject const *const player, bool const inWorld)
{
	Facts facts;
	facts.inWorld = inWorld;

	ClientObject const *const clientObject = object.asClientObject();
	CreatureObject const *const creature = clientObject ? clientObject->asCreatureObject() : 0;
	facts.withPlayer = creature && player;
	if (!inWorld || !facts.withPlayer)
		return facts;

	NetworkId const &id = creature->getNetworkId();
	NetworkId const &playerId = player->getNetworkId();

	facts.own    = (creature == player);
	facts.target = (player->getLookAtTarget() == id) || (player->getIntendedTarget() == id);
	facts.fight  = (player->getCombatTarget() == id) || (creature->getCombatTarget() == playerId)
		|| (creature->isInCombat() && ((creature->getLookAtTarget() == playerId) || (creature->getIntendedTarget() == playerId)));
	facts.group  = (player->getGroup() != NetworkId::cms_invalid) && (creature->getGroup() == player->getGroup());
	facts.mount  = isRiddenOrRides(*creature);

	NetworkId const &masterId = creature->getMasterId();
	if (masterId != NetworkId::cms_invalid)
	{
		facts.ownPet = (masterId == playerId);

		Object const *const master = NetworkIdManager::getObjectById(masterId);
		Appearance const *const masterAppearance = (master && master->isInWorld()) ? master->getAppearance() : 0;
		SkeletalAppearance2 const *const masterPerson = masterAppearance ? masterAppearance->asSkeletalAppearance2() : 0;
		if (masterPerson)
		{
			facts.masterHere  = true;
			facts.masterWaits = masterPerson->isWaitingForBuildTurn();
			facts.masterDrawn = masterPerson->hasBeenDrawn();
		}
	}

	Appearance const *const appearance = object.getAppearance();
	SkeletalAppearance2 const *const person = appearance ? appearance->asSkeletalAppearance2() : 0;
	facts.askedBefore = person && person->isWaitingForBuildTurn();

	return facts;
}

// ======================================================================

#endif
