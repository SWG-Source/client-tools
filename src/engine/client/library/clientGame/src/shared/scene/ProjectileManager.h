// ======================================================================
//
// ProjectileManager.h
// asommers
//
// copyright 2004, sony online entertainment
//
// ======================================================================

#ifndef INCLUDED_ProjectileManager_H
#define INCLUDED_ProjectileManager_H

// ======================================================================

#include "sharedMath/Transform.h"

class Object;
class NetworkId;
class ShipObject;

// ======================================================================

class ProjectileManager
{
public:

	static void install();
	// Last actual transmitted rat shot, for the temporary opt-in diagnostic overlay.
	static bool getRatDiagnosticShot(NetworkId const & target, Transform & transform_p);

	// Representative per-weapon shot: average muzzle position, first muzzle orientation.
	static bool getProjectileTransform_p(ShipObject const & ship, int weaponIndex, Transform & transform_p);

	//-- Create a projectile at the object's current position and send message to server
	static void createClientProjectile(Object * object, int weaponIndex, int projectileIndex, float speed, float expireTime);

	//-- Receive a request from the server to create a projectile on the client
	static void createServerProjectile(Object * object, int weaponIndex, int projectileIndex, Transform const & transform_p, float speed, float expireTime);

	static bool stopBeam(Object & object, int weaponIndex, bool notifyServer);

private:

	ProjectileManager();
	~ProjectileManager();
	ProjectileManager(ProjectileManager const &);
	ProjectileManager & operator= (ProjectileManager const &);
};

// ======================================================================

#endif
