#ifndef INCLUDED_OutpostMissileFlight_H
#define INCLUDED_OutpostMissileFlight_H

#include "clientGame/ShipObject.h"
#include "clientGame/GameNetwork.h"
#include "sharedFoundation/Clock.h"
#include "sharedFoundation/NetworkIdArchive.h"
#include "sharedMathArchive/VectorArchive.h"
#include "sharedNetworkMessages/GenericValueTypeMessage.h"
#include <map>

// A paired presentation consumes authoritative snapshots only. No client
// trajectory, lock, damage or interception is ever sent back to the server.
namespace OutpostMissileFlight
{
    typedef std::pair<int, NetworkId> Address;
    typedef std::pair<Vector, Vector> Pose;
    typedef std::pair<int, std::pair<int, int> > Timing;
    typedef std::pair<Address, std::pair<uint32, std::pair<Pose, Timing> > > Picture;

    struct View
    {
        View() : target(), nose(), forward(), stamp(0), lease(0), remaining(0),
            mode(0), result(0), visual(false) {}
        NetworkId target;
        Vector nose, forward;
        unsigned long stamp, lease, remaining;
        int mode, result;
        bool visual;
        bool warning(unsigned long now) const
        {
            return !result && mode == 1 && now - stamp < lease && now - stamp < remaining;
        }
    };

    typedef std::map<int, View> Views;
    inline Views & views()
    {
        static Views live;
        return live;
    }

    inline View * find(int id)
    {
        Views::iterator it = views().find(id);
        return it == views().end() ? NULL : &it->second;
    }

    inline bool seeker(int id)
    {
        View const * view = find(id);
        return view && view->mode != 2;
    }

    inline void end(int id, int result)
    {
        View * view = find(id);
        if (!view) return;
        if (view->visual && result != 0) view->result = result;
        else views().erase(id);
    }

    inline bool warned(NetworkId const & ship)
    {
        unsigned long const now = Clock::timeMs();
        bool any = false;
        for (Views::iterator it = views().begin(); it != views().end(); )
        {
            View const & view = it->second;
            if (now - view.stamp >= view.remaining && !view.visual)
                views().erase(it++);
            else
            {
                if (view.target == ship && view.warning(now)) any = true;
                ++it;
            }
        }
        return any;
    }

    inline void receive(Archive::ReadIterator & ri, NetworkId const & localShip)
    {
        GenericValueTypeMessage<Picture> const message(ri);
        Picture const & packet = message.getValue();
        Timing const & time = packet.second.second.second;
        if (packet.first.first <= 0 || time.first < 0 || time.first > 2 ||
            time.second.first < 0 || time.second.second < 0) return;
        View & view = views()[packet.first.first];
        if (view.result) return;
        unsigned long const now = Clock::timeMs();
        bool const wasLocked = view.warning(now);
        view.stamp = now;
        view.mode = time.first;
        uint32 const stamp = GameNetwork::getServerSyncStampLong();
        int const age = GameNetwork::syncStampLongDeltaTime(stamp, packet.second.first);
        view.lease = stamp && packet.second.first && time.second.first > age
            ? static_cast<unsigned long>(time.second.first - age) : 0;
        view.remaining = time.second.second > age ? static_cast<unsigned long>(time.second.second - age) : 0;
        view.nose = packet.second.second.first.first;
        view.forward = packet.second.second.first.second;
        view.target = packet.first.second;
        if (view.target == localShip && !wasLocked && view.warning(now))
            ShipObject::playIncomingMissileWarning();
    }
}
#endif
