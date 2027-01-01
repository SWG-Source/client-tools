#ifndef INCLUDED_OutpostCannonCue_H
#define INCLUDED_OutpostCannonCue_H

#include "clientGame/GameNetwork.h"
#include "clientGame/ShipObject.h"
#include "clientGame/ShipWeaponGroup.h"
#include "clientGame/ShipWeaponGroupManager.h"
#include "clientGame/ShipWeaponGroupsForShip.h"
#include "sharedFoundation/Clock.h"
#include "sharedFoundation/NetworkIdArchive.h"
#include "sharedGame/ShipChassisSlotType.h"
#include "sharedGame/ShipComponentWeaponManager.h"
#include "sharedMathArchive/VectorArchive.h"
#include "sharedNetworkMessages/GenericValueTypeMessage.h"
#include <cmath>
#include <utility>

// An optional server-to-pilot display, never a targeting command. Use the
// ordinary cue for an unenrolled weapon. Losing a track on an enrolled weapon
// hides both lead icons until a fresh observation arrives.
namespace OutpostCannonCue
{
    typedef std::pair<NetworkId,NetworkId> Address;
    typedef std::pair<int,uint32> Station;
    typedef std::pair<uint32,int> Timing;
    typedef std::pair<Address,std::pair<Station,std::pair<Timing,Vector> > > Picture;

    struct State
    {
        State() : station(-1), crc(0), stamp(0), received(0), remaining(0), point(Vector::zero) {}
        NetworkId ship, target;
        int station;
        uint32 crc, stamp, received, remaining;
        Vector point;
    };

    inline State & state()
    {
        static State cue;
        return cue;
    }

    inline void clear()
    {
        state()=State();
    }

    inline void lostFocus()
    {
        // Only a fresh server packet may restore this sample. Retain the
        // enrollment so losing focus never enables the ordinary lead cue.
        state().remaining=0;
    }

    inline void receive(Archive::ReadIterator & stream)
    {
        GenericValueTypeMessage<Picture> const message(stream);
        Picture const & p=message.getValue();
        NetworkId const & ship=p.first.first;
        int const station=p.second.first.first;
        uint32 const stamp=p.second.second.first.first;
        int const ttl=p.second.second.first.second;
        Vector const & point=p.second.second.second;
        State & cue=state();
        if (!ship.isValid() || station<0 || station>=ShipChassisSlotType::cms_numWeaponIndices)
            return;
        if (ship==cue.ship && static_cast<uint32>(stamp-cue.stamp)>0x7fffffffu)
            return;
        if (ttl<0)
        {
            if (ship==cue.ship && station==cue.station)
                clear();
            return;
        }
        cue.ship=ship;
        cue.station=station;
        cue.crc=p.second.first.second;
        cue.stamp=stamp;
        cue.target=p.first.second;
        cue.received=static_cast<uint32>(Clock::timeMs());
        cue.remaining=0;
        uint32 const age=static_cast<uint32>(GameNetwork::getServerSyncStampLong()-stamp);
        if (ttl==0 || age>=static_cast<uint32>(ttl) || !cue.target.isValid()
            || !std::isfinite(point.x) || !std::isfinite(point.y) || !std::isfinite(point.z))
            return;
        cue.point=point;
        cue.remaining=static_cast<uint32>(ttl)-age;
    }

    enum Mode { Stock, Hidden, Visible };

    // The pilot fires all non-turret weapons in a group. Its first slot
    // need not be the one enrolled by the server.
    inline bool inPilotGroup(ShipObject const & ship, int station)
    {
        int const group=ShipWeaponGroupManager::getCurrentGroup(ShipWeaponGroupManager::GT_Projectile);
        if (group<0)
            return false;
        ShipWeaponGroupsForShip const & groups=ShipWeaponGroupManager::getShipWeaponGroupsForShip(ship.getNetworkId());
        return group<groups.getGroupCount() && groups.getGroup(group).hasWeapon(station);
    }

    inline Mode read(ShipObject const & ship, NetworkId const & target, Vector & point)
    {
        State & cue=state();
        if (cue.station<0)
            return Stock;
        if (ship.getNetworkId()!=cue.ship)
        {
            cue.remaining=0;
            return Stock;
        }

        // Retire stale samples even while a different group is selected.
        // A later group change or reacquisition must not revive the old cue.
        int const slot=ShipChassisSlotType::SCST_weapon_first+cue.station;
        uint32 const elapsed=static_cast<uint32>(Clock::timeMs())-cue.received;
        uint32 const crc=ship.getComponentCrc(slot);
        if (!target.isValid() || target!=cue.target || elapsed>=cue.remaining ||
            !ship.isComponentFunctional(slot) || ship.isComponentLowPower(slot) || !crc || crc!=cue.crc)
            cue.remaining=0;
        if (!crc || !inPilotGroup(ship,cue.station) || ship.isTurret(cue.station) ||
            ShipComponentWeaponManager::isMissile(crc) || ShipComponentWeaponManager::isCountermeasure(crc) ||
            ShipComponentWeaponManager::isTractor(crc) ||
            ShipComponentWeaponManager::hasFlags(crc,ShipComponentWeaponManager::F_beam))
        {
            return Stock;
        }
        if (!cue.remaining)
            return Hidden;
        point=cue.point;
        return Visible;
    }
}

#endif
