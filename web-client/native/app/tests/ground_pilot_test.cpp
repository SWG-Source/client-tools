// Run with bash ground_pilot_test.sh, optionally with SWG_WASM64=1 in an Emscripten environment.
#include <cassert>
#include <cstdio>
#include <string>
#include <utility>
#include <vector>

template<typename T> struct stdvector { using fwd = std::vector<T>; };
namespace Unicode { using String = std::u16string; }
#include "ShipWeaponGroupManager.h"
#include "ShipChassisSlotType.h"
using Manager = ShipWeaponGroupManager;

class NetworkId {};
class CreatureObject { public: int getShipStation() const { return 6; } };
namespace ShipStation { int getWeaponIndexForGunnerStation(int station) { return station; } }

class ShipWeaponGroup
{
public:
	int weapon = -1;
	bool hasWeapon(int i) const { return i == weapon; }
	int getWeaponCount() const { return weapon < 0 ? 0 : 1; }
};

class ShipWeaponGroupsForShip
{
public:
	ShipWeaponGroup groups[4];
	int getGroupCount() const { return 4; }
	ShipWeaponGroup & getGroup(int i) { return groups[i]; }
	ShipWeaponGroup const & getGroup(int i) const { return groups[i]; }
};

ShipWeaponGroupsForShip loadout;
ShipWeaponGroupsForShip & Manager::getShipWeaponGroupsForShip(NetworkId const &) { return loadout; }

struct ShipObject
{
	NetworkId getNetworkId() const { return {}; }
	bool isMissile(int i) const { return i == 0; }
	bool isCountermeasure(int i) const { return i == 1; }
	bool isTurret(int i) const { return i == 6; }
	bool ready = true;
	std::vector<int> attempts;
	bool fireWeapon(int i) { attempts.push_back(i); return ready; }
	void stopFiringWeapon(int, bool) {}
};

namespace Game
{
	CreatureObject player;
	ShipObject ship;
	bool pilot = false, space = false;
	bool isSpace() { return space; }
	CreatureObject * getPlayerCreature() { return &player; }
	ShipObject * getPlayerPilotedShip() { return pilot ? &ship : nullptr; }
	ShipObject * getPlayerContainingShip() { return &ship; }
}

namespace Transceivers
{
	struct Changes
	{
		std::vector<std::pair<Manager::GroupType, int>> events;
		void emitMessage(std::pair<Manager::GroupType, int> event) { events.push_back(event); }
	} weaponGroupChanged;
}

#define VALIDATE_RANGE_INCLUSIVE_EXCLUSIVE(lo, value, hi) assert((lo) <= (value) && (value) < (hi))
#include "manager.inc"

int main()
{
	auto const projectile = Manager::GT_Projectile;
	auto const missile = Manager::GT_Missile;
	auto const fire = Manager::fireCurrentWeaponGroupForShip;
	auto & ship = Game::ship;
	auto const & events = Transceivers::weaponGroupChanged.events;

	Manager::updateWeaponGroups(); // No pilot yet. Gunner input should still go directly to the turret.
	assert(fire(projectile) && ship.attempts == std::vector<int>({6}));
	ship.attempts.clear();
	Game::pilot = true;
	assert(!fire(projectile)); // Empty groups cannot be repaired by selecting one.

	loadout.groups[0].weapon = 0; // Missile
	loadout.groups[1].weapon = 1; // Countermeasure
	loadout.groups[2].weapon = 2;
	loadout.groups[3].weapon = 3;
	Game::space = true;
	assert(!fire(projectile));
	Game::space = false;
	assert(!fire(missile));
	assert(ship.attempts.empty() && events.empty());

	// First ground trigger must select the first eligible group and fire on the same input.
	assert(fire(projectile));
	assert(events.size() == 1 && events.front() == std::make_pair(projectile, 2));
	assert(Manager::getCurrentGroup(missile) == -1);
	ship.ready = false;
	assert(!fire(projectile)); // A valid group on cooldown must not advance.
	ship.ready = true;
	assert(fire(projectile));
	assert(ship.attempts == std::vector<int>({2, 2, 2}) && events.size() == 1);
	assert(Manager::findCurrentGroup(projectile, false) && fire(projectile));
	assert(ship.attempts.back() == 3 && Manager::getCurrentGroup(projectile) == 3);
	std::puts("ground_pilot_test: passed");
}
