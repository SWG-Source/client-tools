# Motion and vehicle extensions

These are opt-in server decisions. The existing vehicle mount, city kiosk, stock shot, flight and travel code keep their own permissions. Install an event script only on a reviewed object with the listed native service. Where no suitable event exists, connect the named method at the indicated server checkpoint before enabling the feature. A signed record alone cannot drive, warp, award, steer or fire anything.

## Binding and units

Import your policy text in Galaxy extensions or set `configuration` to the complete text in the private plan. The file is a complete set of terms in ASCII, a subset of UTF-8. It has at most 98,304 bytes. Use one `key=value` per line, LF after every line including the last, no whitespace around the equals sign, no BOM, comments, extra keys, CR or empty lines. The first line is `feature=` followed by the exact case-sensitive M number. The second is `scene=` followed by the exact installed scene name matching `[a-z][a-z0-9_]{0,62}`. Continue with **all** row keys in the listed order. The release checker is `checkMotion` in `configuration.mjs`.

All numbers use canonical decimal integers, without a plus sign, exponent, redundant zero or negative zero. Default range is 1 through 2,147,483,647. A network ID is a positive signed 64-bit decimal string. A weapon station is a zero-based index from 0 through 99, checked against installed equipment at use. Distances ending in `Cm` are centimetres, `Cms` is centimetres per second, `Mdeg` is millidegrees per second, and `Ms` is milliseconds. Native world vectors use metres or metres per second. Absolute dates in the file use whole UTC epoch seconds. Time windows include their start and exclude their end.

| Feature | Following keys in order | Binding and additional constraints |
| --- | --- | --- |
| M377 | `gunner opens closes exitCm` | Vehicle. Gunner is an approved physical `riderN` seat. Open before close. Both are absolute dates. |
| M403 | `invitationMs exitCm` | Vehicle with at least one approved bench. The invitation interval ends at its server deadline. |
| M405 | `halfLengthCm landTurnMdeg waterTurnMdeg wadeCm exitCm` | Vehicle approved for land and water. Wading depth may be zero. Half length measures from the hull center to each end. |
| M409 | `heatMs coolMs cutMs limitPermille` | Vehicle. Heat is time to full at full boost. Cool is time from full to empty at idle. Cut is shared duration. Ceiling is 0–999 per mille. |
| M420 | `combatCms cruiseCms combatTravelMs cruiseTravelMs combatSlots cruiseSlots movingWeapons` | Approve both travel times, required components and moving weapon stations. Cruise exceeds combat. |
| M424 | `departureHull arrivalHull departureCell maxGapCm headingPermille entryCm transferMs` | Transit. Both server ship paths begin `object/ship/` and end `.iff`. The source cell uses the scene-name grammar. Heading is the minimum facing cosine in thousandths, 1–1000. Entry radius is measured in the cabin. |
| M431 | `weapon muzzleXcm muzzleYcm muzzleZcm freshMs` | Direct server sweep. Weapon station followed by local signed 32-bit XYZ centimetres. Freshness must be 2 ms or more and at most the trajectory lifetime. |
| M432 | `lockMs sampleMs rangeCm weapon` | Targeted trajectory on a named launcher. Both intervals are shorter than its lifetime. Sampling deadline must be at least 2 ms. |
| M433 | `turn maxStepMs` | Ship. Use 2–64 comma-separated `speed:rate` pairs, strictly increasing in speed from 0 to 1000 per mille. Rate is positive millidegrees per second. |
| M442 | `weapon defenceRangeCm protectedHull` | Targeted server sweep. The station is on the defending ship. Range is its maximum distance to the protected hull. The contact must also be within the live weapon range. |
| M491 | `tractor accelMm limitMs maximumCms firstPilot secondPilot` | Trajectory. Tractor station, acceleration in millimetres per second squared per tug, integration horizon no longer than lifetime, speed ceiling and two distinct pilot network IDs. |
| M492 | `fragments maxFlightMs` | Trajectory. Comma-separated list of 1–128 distinct fragment network IDs. The final approach horizon is no longer than lifetime. |
| M494 | `probe marker deployCm departure` | Event. Two distinct installed server object templates, deployment reach and absolute departure after the event closes. |

Server template paths use at most 259 characters. Components after `object/` use only lowercase letters, digits and underscores. Include at least one subdirectory and the final `.iff` extension. The caller checks installation, permissions and physical compatibility. There are no fallback profiles or inferred dimensions.

## Data-only bindings

For these seven features, choose a reviewed base entry or a signed data-only host in the same project. The host supplies the fields below separately from the motion policy text. Use it when the feature needs ship identity or flight limits without registering a base action.

| Feature | Family | Required host fields |
| --- | --- | --- |
| M420, M433 | `galaxy.ship/1` | `shipTemplate` and `chassisKey` must both match the live ship. |
| M431 | `galaxy.trajectory/1` | `guidance` set to `direct`, `collision` set to `server-sweep` and `lifetime`. |
| M432 | `galaxy.trajectory/1` | `guidance` set to `targeted` and `lifetime`. |
| M442 | `galaxy.trajectory/1` | `guidance` set to `targeted`, `collision` set to `server-sweep` and `lifetime`. |
| M491, M492 | `galaxy.trajectory/1` | `lifetime` alone caps the tractor integration step or the approach horizon. |

Supply `lifetime` in whole milliseconds from 1 through 2,147,483,647. The host provides no live object, flight event or permission to fire. The same placement, server checks and recovery rules apply. Changing the binding changes the pin and requires reconciliation. All other motion features still require their listed base entries.

## Authority and state

Every public motion operation takes the signed feature entry ID first. Invoke it on the authoritative script owner. The operator pins its `outpost.extensions.<scope>.entry` and `.pin` to that exact entry ID and fingerprint. The owner binding must belong to the same project and revision reviewed with the feature. The runtime checks the installed configuration digest, scene, release fingerprints and object identity. Operators must reconcile old state before changing a pin. Never clear a record to recover from a mismatch.

Dispatch on the server only. Keep input such as contact sets, launch clocks, seat callbacks and lock feedback out of client messages. A refusal, stale input or exception withdraws the corresponding permission. Stop the affected control and retry with reconciled facts. Persistent records are written on the existing authoritative object and checked by readback. A write and a later engine side effect do not form a cross-service transaction. Keep receipt and recovery work on the same owner. Crew and shoreline records live on one vehicle instance. Preserve the instance until all riders clear. Transient steering and tractor samples start at zero elapsed time on a new authority.

## Opt-in event placement

Install the signed host pins **before** attaching a companion. Add a server string object variable `outpost.motion.Mxxx` on that same host, replacing `Mxxx` with the exact feature number and storing its full signed entry ID. This selector provides no permission by itself. Compile `outpost.motion.motion_gate` and `outpost.motion.hover_control` as base classes only. The companions leave unrelated native events alone. They cannot intercept an independent script that already moved, damaged or stored an object.

| Attachment | Host and events | Operator obligations |
| --- | --- | --- |
| `outpost.motion.walker` | M377 on the active walker. The actual driver chooses **Confirm walker crew**. The signed close timer examines measured, clear exits in a separate arc for each seat. Crew can choose **Retry crew exit** after closing. | Reserve server menu 38. Register both riders during the assault. Supply the steering and firing gates separately. Keep unavailable riders held for recovery. |
| `outpost.motion.skiff` | M403 on the owner’s active reusable skiff. **Invite a passenger** lists nearby eligible group members. Their confirmation rechecks the original seat and deadline. **Close boarding and store skiff** searches for exits and calls `vehicle.storeVehicle` only after everyone is off. | Reserve server menus 40 and 41. Pin the original vehicle entry and fingerprint at `outpost.travel.vehicle` and `outpost.travel.vehiclePin` on the mount or control device. All installed pins, datapad links and the active owner must agree. Constructed battlefield and limited-use devices are excluded. The stock service completes storage asynchronously. Guard every alternate boarding or storage command separately before enabling this policy. |
| `outpost.motion.sled` | M405 on the physical hover mount. The mounted owner chooses **Start shoreline steering** or **End shoreline steering**. | Reserve mount menus 35 and 36. Require both surfaces. The stock exit command remains intact. |
| `outpost.motion.racer` | M409 on both the physical hover mount and the persistent vehicle control device. The mounted owner selects left or right boost in the datapad. **End race drive** releases the adjustment. | Reserve device menus 35–37. Commission once as described below. Re-enroll the newly called mount after storage. |
| `outpost.motion.airlock` | M424 on the persistent departure marker. The ship owner chooses **Check airlock alignment**. An interrupted crossing enters recovery when the marker initializes or changes authority. | Reserve menu 35. Install the two transit pins and survey the markers as described below. This script neither opens a door nor moves a passenger. |
| `outpost.motion.course` | M492 on a persistent cabin console. The owner or a passenger grouped with the active pilot can **Scan ahead for debris**. | Reserve menu 36. Set the console’s `outpost.motion.courseShip` to the actual freighter object ID. The reading grants no clearance. |
| `outpost.motion.tractor` | M491 on a native `space_mining.mining_asteroid_dynamic` body. `OnShipWasHit` accepts manual tractor hits at the signed station. One queued dispatch collects both pilots, rechecks range and updates the native velocity. | Never attach to `mining_asteroid_chunk`. Its stock hit code already applies a pull. Use repeated native contacts within `limitMs`. A lone hit establishes the sample without applying a retroactive impulse. Never feed the direct tow API in parallel. |
| `outpost.motion.survey` | M494 on the persistent moving event object. The close timer seals recorded attachments even with pilots offline. **View my probe observation** reads only the requesting pilot’s measurement. | Reserve server menu 39. Bind contact and movement through the launcher service described below. Keep the owner for later retrieval. The radial depends on the object being selectable. |

Walker and survey timers arm on script attachment, initialization and world entry. A callback rechecks its fingerprint, date and host. A restarted owner reconciles an overdue event. The two hover modes start monitoring only when the driver opts in. A busy menu slot withholds the additional command. Before replacing a feature, finish pending callbacks and close existing sessions on their original release.

### Preparing a sled or racer

1. Use a reusable datapad device owned by the driver. Call the vehicle and let `vehicle_control_device.createVehicle` finish stock initialization and linking. Verify both callable directions, the driver's active rideable, the expected template and the unmounted physical vehicle. Use a transient hover mount running `systems.vehicle_system.vehicle_base`. Exclude jetpacks, battlefield construction, consumable devices, secure trades and competing movement modifiers. Any existing travel pins must agree with the binding.
2. For **M405**, install the extension pins and `outpost.motion.M405` on the mount, then attach `outpost.motion.sled`. Each signed steering rate must be at least one whole degree per second for this script. Choose rates that produce distinct native steering settings after rounding and clipping to the original values. The quarter-second check caps each native turn endpoint independently, rounding the requested limit down. Mixed contact keeps the previous mode. Missing support ends the adjustment and alerts the driver. Stopping at the previous safe point and enforcing `mayDismount` on every exit still require the movement service. Stock `dismountCreature` accepts no destination.
3. For **M409**, install identical extension pins and `outpost.motion.M409` on both hosts, then attach `outpost.motion.racer` to the mount. For the first commissioning only, set the device string `outpost.motion.commissionM409` to the full signed entry ID. Attach `outpost.motion.racer` to the device with the owner online and the mount still empty. This consumes the receipt before commissioning and records `outpost.motion.commissionedM409`. Keep the existing heat journal. A spent receipt with a missing journal needs operator reconciliation. A login, recall or ordinary reattach cannot commission a replacement.
4. After each later vehicle call, pin the actual new mount and attach its companion again. Keep the same commissioned device. Mount as the registered owner before opening the controls. The stock call path does not transfer these pins. A replacement cannot use an action opened for the previous vehicle.

Race drive reserves the signed `limitPermille` fraction of the two stock acceleration endpoints for ordinary driving and cutouts. Each boost adds half of the remaining thrust. Both together reach the stock values. Choose a fraction leaving both settings positive, with a measurable step from idle to one boost after native integer rounding. A trip shuts both boosts off. The device schedules the cutout and release using server deadlines. **Check engine cutout** reports remaining time. Boost requires fresh input after cooling. Leaving the mode returns control to the stock vehicle. A race must separately disqualify a drive that ends or loses its owner. This script neither enters nor scores a race.

The two modes share one exclusive adjustment per mount. The native hover system reads the steering and acceleration fields in `vehicle.s_varInfoNames`. The mount journals both endpoint values before each write, verifies them and restores its own changes on exit, loss of the driver, disable, unload, authority change or detach. It checks enrollment every quarter second while active. A changed field from another service takes precedence. If restoration fails, reconcile `outpost.motion.hoverTrim` on that instance before reusing it. Never copy that record to another vehicle. End the mode before storage or replacing a pin.

### Using the cabin readouts

**Airlock** · Use separate ships with interiors and a selectable marker directly installed in the departure room. The owner must be on foot in that room, in reach, in sight and out of combat. The check uses the current hulls, cell IDs, marker positions, facing, signed gap and clearance at both ends. It creates no crossing. For an existing crossing the same owner can recheck alignment and confirm a physical return to the recorded departure point. On authority change or restart the coordinator treats an unconfirmed crossing as interrupted, even if the traveler is offline.

The `galaxy.transit/1` binding supplies the owner restriction and surveyed endpoints. Its ordinary `same-cell` permission cannot move a traveler between two ships. The stock `space_transition.isShipBoardable` checks a piloted ship and target contents. It does not approve passenger manifests. The separate `enterCapitalShip` helper packs the departing ship. Leave transfers closed until a service can keep both hulls active, gate both portals and confirm the exact cabin placement.

**Course** · Install the console directly in an occupied room of the pinned freighter. The pilot must be actively flying. The requesting player stands beside the console. The reading projects the hull's forward axis at current positive speed over `maxFlightMs`, using the same hull radius and signed dynamic mining bodies as `corridor`. It reports the first predicted contact or the absence of a listed crossing. Missing bodies, clearance failures and frame changes withhold the result. Drift, turns and later velocity changes invalidate the straight-line assumption. A hyperspace destination alone supplies no timed approach. Reserve and rescan the actual route separately.

## Calling the vehicle and ship services

- **M377** binds a two-person crew on the walker. After `muster` gate every action with `control`, including unattended ticks. Apply the brake if the current driver loses control. Call `confirmDriver` only after the normal owner change and driver mount. `closeAssault` records closure before dismounting the gunner and driver. Hold the closed walker through any pending exit.
- **M403** keeps one skiff ledger. `invite` returns the absolute expiry in milliseconds or zero. Preserve its actor, seat and expiry in the server callback. `accept` calls the native mount. Report late success through `confirmBench` and terminal failure through `rejectBench`. Pass `store` an exit array in approved seat order starting with the driver. Only a true result permits the existing storage flow. Use a new skiff instance after storage.
- **M405** calls `shoreline` on the sled at movement updates. Apply the returned speed of turn and hold. Keep the last supported point for reconciliation. Check `mayDismount` with the exact destination at the native commit. The native placement check may be stricter than the signed depth.
- **M409** runs on the persistent control device linked in both directions to the vehicle. Call `commissionEngines` only during initial commissioning with no mounted driver. `boost` consumes two accepted requests from 0 to 1000, elapsed server time and the saved loads. Feed the resulting two boost settings and shared ceiling into the race controller. Keep sampling at throttle changes. Never initialize heat during reconnect.
- **M420** uses the signed actuator in the installed flight listener. An earlier two-speed rule still requires the external `interlock` provider and cannot start the actuator.
- **M424** runs on the persistent origin marker. Pin the original transit entry and fingerprint at `outpost.items.entry` and `outpost.items.entryPin`. Place the other marker at the binding’s surveyed `cell@x,y,z` in local metres with `outpost.items.arrival` and `outpost.items.arrivalPin`. Point each marker’s local forward axis at the opposite marker. An independently authorized boarding service verifies both manifests before `begin`. Reconcile each tick, before separation and after placement. Use serial zero after restart to force recovery of any unfinished crossing. Close both portals on any uncertainty. Only a non-null recovery point allows the service to attempt a return. Stock same-cell travel cannot move a character between ships.
- **M433** uses `turnRate` in native flight. The separately guarded `steer` API remains available to a service supplying absolute world headings.

## Fighter interlocks and turn authority

M420 and M433 run on the authoritative ship in a space scene. Either can run alone. A hull with neither selector follows normal flight. The integration changes no installed parts, player settings or saved flight statistics.

### Enrol a ship

1. Release the feature against the approved `galaxy.ship/1` family. The signed ship binding or approved data-only host must identify the exact server `shipTemplate` and `chassisKey`. Select the installed space scene. M420 also needs a hull with native wings.
2. With the ship out of service, attach `outpost.motion.flight` to the ship itself. For each approved feature set `outpost.extensions.<scope>.entry` to its entry ID and `outpost.extensions.<scope>.pin` to its fingerprint.
3. Set `outpost.motion.M420` or `outpost.motion.M433` to the matching **extension entry ID**. Each selector independently activates its guard. Put a ship back in service only after the listener and pins are current.
4. To withdraw a feature, take the ship out of service and remove its selector before removing its pin or listener. Retain the listener while another flight selector remains. The next authoritative update restores stock maxima for withdrawn features. A selector left behind without a valid listener holds the affected controls.

### Signed settings

Use ordered ASCII `key=value` lines with one LF after each, beginning with `feature` and `scene`. Use canonical decimal integers. All speed limits and durations are positive signed 32-bit integers. Derive values from the approved chassis and intended operator policy.

| Feature | Subsequent lines in order | Meaning |
| --- | --- | --- |
| M420 | `combatCms`, `cruiseCms` | Combat and higher cruise limits in centimetres per second. The installed equipment limit always wins if lower. |
| M420 continued | `combatTravelMs`, `cruiseTravelMs` | Continuous powered travel required to reach each requested lock, in milliseconds. |
| M420 continued | `combatSlots`, `cruiseSlots` | Required non-weapon chassis ordinals 0–14 for each direction. Assemblies may share components. |
| M420 continued | `movingWeapons` | Weapon indices 0–99 on the moving assembly. Weapon index 0 corresponds to chassis slot `SCST_weapon_0`. |
| M433 | `turn`, `maxStepMs` | Comma-separated `speed:rate` knots and maximum usable frame duration in milliseconds. Use 2–64 strictly increasing speeds from 0 through 1000 per mille, each with positive millidegrees per second. |

Each M420 slot or station list is nonempty, comma-separated and strictly increasing without spaces. Confirm the real loadout supports the selected hardware and moving stations. A legacy M420 declaration containing only the two speed fields supports the external contact API. The native actuator refuses it.

### Flight decisions

**M420** treats the wing condition as a request. The new server actuator owns its lock states. It measures uninterrupted travel using the server frame interval and checks installed parts, component CRCs, positive hit points, disablement, demolition and power flags. It has no sensor for visual animation progress. A request reversal, interruption to a required slot, missing frame or change of authority starts travel over. Repeated samples in one frame never advance the timer.

Only a powered cruise lock can lift the lower limit. A jam or incomplete fold keeps moving weapons disabled. A combat lock also requires actual speed within the combat limit before a moving weapon may fire. `ShipObject::canFireShot` checks the station before costs in `internalHandleFireShot`, including server shots and queued pilot shots. All existing firing restrictions still apply. Invalid enrolment holds speed at zero and rejects firing. A missing or unusable drive component on an otherwise valid hull instead leaves the lower speed cap in force.

**M433** samples the first confirmed speed of the frame against the current equipment maximum, including the M420 cap when enrolled. The server interpolates the approved curve and takes the lower native pitch and yaw ceilings. The same angular allowance bounds the forward vector and combined pitch and yaw rate throughout the frame. Roll keeps its normal limit. A later throttle change affects the next sample. A missing frame, invalid speed, failed callback or overlong interval gives no turn credit. A recovered controller first establishes a zero-turn frame.

Player reports go through normal movement checks before any correction. The server bounds the accepted pose, extrapolated model and final committed motion. AI uses the same final constraint. A rejected report returns to the current authoritative pose. A server teleport in the world frame replaces the origin without granting another turn. Removing a ship, changing authority or changing the attached pilot drops the native sample.

### Source and callback contract

Overlay the following files below `engine/server/library/serverGame/src/shared/` and rebuild all dependants of `ShipObject.h`.

| Files | Hook |
| --- | --- |
| `object/ShipObject.h`, `object/ShipObject.cpp`, `object/OutpostFlightState.h` | `alter`, `canFireShot`, `interruptOutpostFoils`, authority and world transitions, frame sampling and limits. |
| `object/TangibleObject.cpp` | Both authoritative condition setters report an actual wing transition, including a reversal within a frame. |
| `space/ProjectileManager.cpp` | Recheck the wing interlock on a latched beam before its next update. An interrupted beam needs a new permitted shot. |
| `object/ShipObject_Components.cpp` | `setComponentCrc` and `setComponentFlags` capture interruptions, including a removal and refit within one frame. |
| `controller/PlayerShipController.h`, `controller/PlayerShipController.cpp` | `receiveTransform`, `realAlter`, `onClientReady`, `onClientLost` and `resyncMovementUpdates`. |
| `controller/AiShipController.cpp`, `controller/ShipController.cpp` | `realAlter` for AI and `teleport` for both controllers. |

The shared service must also provide `space/OutpostFlightFeed.h` and its implementation. `OutpostFlightFeed::sourceChanged(NetworkId const &)` invalidates observations on a changed installation, a functional transition of targeting, bridge or reactor, and pilot, authority or world transitions. `OutpostFlightFeed::focusChanged(NetworkId const &)` handles changed pilot targets through both `setPilotLookAtTarget` and `setLookAtTargetFromPilot`.

Install `script/outpost/motion/flight.java` and `script/library/outpost_motion_flight.java` with the current motion gate, support and signed extension libraries. The ship uses existing synchronous `JavaLibrary::runScript` dispatch to `outpost.motion.flight`. The caller supplies the ship as `obj_id self` automatically.

| Java listener and native signature | Parameters after self in order |
| --- | --- |
| `outpostFoils` · `iifff*i*` | `int interruptions`, `int station`, `float maximum`, `float elapsed`, `modifiable_float cap`, `modifiable_int permission` |
| `outpostTurnRate` · `ifffff*` | `int reset`, `float maximum`, `float yaw`, `float pitch`, `float elapsed`, `modifiable_float rate` |

Bit 0 of `interruptions` resets the drive. Bit n+1 marks a change to non-weapon slot n. Station −1 requests a movement sample. A positive `reset` requires the turn controller to re-establish its anchor. Native units are metres per second, radians per second and elapsed seconds. Speed and turn caps round toward the next lower engine float where exact representation is impossible. The firing check uses that same speed cap. Only `SCRIPT_CONTINUE` with valid, bounded output is accepted. Permission is 0 or 1.

The listener calls `outpost_motion_flight.actuate(String, obj_id, int, float, float, int)` and `turnRate(String, obj_id, float, float, float, float, boolean)`. The separate `interlock` and `steer` APIs remain available to a different owner with genuine external contacts or a separate movement integrator. Use only one authority per feature. No JNI registration is required.

### Pilot prediction

Overlay these client files below `native/source/engine/` and rebuild their dependants.

- `client/library/clientGame/src/shared/controller/PlayerShipController.cpp` and `.h` own one listener per local pilot controller. It clears its mode at the start of the normal movement handshake.
- `shared/library/sharedGame/src/shared/dynamics/ShipDynamicsModel.cpp` and `.h` provide `modelFlight`. It limits speed and combined pitch and yaw after ordinary acceleration, before local movement and firing. Other callers retain the original `model` signature and controls.

After the pilot acknowledges movement, `PlayerShipController::sendOutpostPrediction` sends the reliable generic message `OutpostFlightV1` to the verified pilot on an enrolled controller or a change in enrolment. The payload is `std::pair<NetworkId, int32>` with the ship ID and a mask. Bit 0 means M420 speed prediction and bit 1 means M433 combined turning. A zero mask returns the controller to stock prediction. Unenrolled controllers start at zero and send nothing. Numeric limits use the standard replicated ship maxima. No operator settings or pins travel in this message.

When an accepted pilot report exceeds the envelope by more than the existing movement time allowance, the server can send `OutpostFlightPoseV1`. It uses the ship ID, authoritative transform and velocity after extrapolation and the final clamp. The server limits these corrections to one per movement check interval. The local pilot applies only the latest correction before steering again. Docking, a movement handshake, a mode change or a warp discards a pending correction. A correction preserves motion and grants no extra turning time.

On pilot loss the server clears an active mask for the departing client while it still has a connection. Dismount replaces the local pilot controller with a remote controller and deletes the listener. Each new pilot starts at zero. The client uses an update only for the ship being piloted. Observers receive no flight mask.

Prediction does not authorize movement or a shot. Older clients can predict an over-wide turn or see a correction when the cap changes. A locally rendered shot is never evidence that the server allowed or charged it.

### Live checks still required

Reverse the wings twice between flight samples and hold a beam while the drive jams. The beam must stop and the old lock must clear. With both controls active, change speed through a turn and compare the pilot’s direction and speed with the authoritative ship. Check that movement continues after a correction and that a new pilot inherits no correction.

- Interrupt a real wing fold by taking a required drive component offline. Confirm the installed moving weapon spends no ammunition or energy before a valid combat lock, including a queued shot. Restore the hardware and verify that full travel is required again.
- Change throttle through a tight player turn. Compare authoritative heading and the pilot view through a correction and simultaneous pitch and yaw. Check an enrolled AI interceptor against the same curve. Confirm pilot transfer and server relocation grant no accumulated turn.
- Dismount, observe an unenrolled ship, reboard and change pilots. Remove enrolment during maintenance and verify the same equipment regains stock behavior. Compare an untouched fighter. Record any client prediction divergence during combined-axis input or abrupt cap changes.

These checks require a live character and server-confirmed outcomes. Source inspection and compilation provide no gameplay evidence.

## Direct-fire lead and collision handling

M431 connects one pilot-operated cannon to the server's current contact and actual projectile simulation. The pilot can lose the lead point while a previously authorized bolt continues along its own path.

### Install one matching station

1. Bind a `galaxy.trajectory/1` entry with `direct` guidance, `server-sweep` collision and the approved lifetime. Place the entry and fingerprint on the firing ship. Set `outpost.motion.M431` to the full extension entry ID and attach `outpost.motion.cannon` to that same authoritative ship.
2. Use the zero-based native weapon index. Enter its signed hardpoint coordinates in centimetres relative to the hull, then the largest usable sample age in milliseconds. Use a direct pilot cannon. Beam, turret, tractor, seeker and countermeasure duties are separate. Assign defensive fire to another station.
3. Build the matching `OutpostFlightFeed`, `ServerWorld` and `ProjectileManager` sources and the `ScriptMethodsShip` binding with the galaxy scripts. Build the client with `OutpostCannonCue`, the scene receiver and the targeting page in the Web Client overlay. No weapon command or client-provided hit is added.

### How to read the sight

The server checks a live pilot, working equipment, enemy visibility, the pilot's replication subscription and clear sight. It estimates velocity from two successive observations of the same target. The older sample bounds the life of the solution. The pilot display checks the hull, chosen weapon group, component, target and remaining time after transport. It hides both lead icons during reacquisition. Switching targets, going behind cover, changing a component or leaving the cockpit retires the old solution.

### What can count as a hit

The firing controller supplies the already authorized projectile's origin, direction, latency adjustment, speed, length and remaining duration. The flight handle belongs to one projectile. The first sweep can occur on its launch frame. Each later sweep must be contiguous. A second handle cannot take over a missed frame.

The server saves active poses before collision resolution overwrites them. It expands the search by observed travel and compares a moving sphere with the actual local extent for bodies translating during that frame. The earliest confirmed intersection wins, with a stable object-ID tie break. Earlier world obstructions still win. For a change in orientation, a warp or missing motion history the ordinary native extent remains authoritative. No additional moving contact is inferred. The game retains its normal hit, hostility and damage checks.

Eligibility follows the player actually flying the ship. A turret or a different gunner cannot claim the pilot’s shot. A successful sweep replaces the stationary end-pose result for each body it measured. If a ship enters the path after the bolt has passed, the final pose alone cannot produce a hit. A failed sweep leaves the normal collision result intact.

### Live checks still required

- Select and clear a ship through the actual pilot controls. Verify delayed acquisition, a visible lead, immediate loss behind cover and fresh acquisition. Include a grouped weapon and an unrelated station.
- Fire through a moving contact, a preceding solid obstruction and a target switch. Confirm the authorized shot keeps its own direction. Inspect the server outcome, including which body took damage.
- Change weapon, dismount, reboard and switch to an unenrolled ship. Verify normal pilot behavior returns without an old cue. Remove the selector and script with the ship out of service and restore its earlier loadout.

## Live seeker guidance and flak interception

A pilot using M432 can break a lock behind a solid object. A gunner using M442 can protect one named friendly ship with real projectile fire. These are optional space services. A galaxy with neither enrollment keeps its stock missile schedule and shot handling.

### Install one matching set

Build the server's `space/Missile` and `space/MissileManager` changes with `space/OutpostRound.h`, the companion `ProjectileManager.cpp` contact hook and the ship script bindings. The guard method is `boolean outpostFlakGuard(long defender, long protectedHull, int weapon, int rangeCm)`. A protected ID of zero withdraws the registration. The observer list must expose actual detected enemy ships. Compile the same release's motion libraries and `outpost.motion` scripts, including `motion_gate`. Use the paired Web Client with `OutpostMissileFlight.h`, its forwarding header, `GroundScene.cpp`, the client missile and space HUD. The scene also includes the companion cannon cue header.

Sign the existing `galaxy.trajectory/1` owner and its motion extension for the installed scene. Each policy uses plain ASCII lines of `key=value` in the stated order, ending every line with LF. Use the real zero-based weapon index on the ship. Check the installed component and its normal combat permissions. At registration, admission and contact M442 checks the signatures, host pins and scene of other selected M431 and M432 entries on that ship. It rejects a station already assigned to either service or an unverifiable assignment. Different stations remain independent. A legacy M432 profile without a weapon claims no station.

| Service | Signed fields in order | Host and placement |
| --- | --- | --- |
| M432 | `feature=M432`, `scene`, `lockMs`, `sampleMs`, `rangeCm`, `weapon` | On the actual launching ship set `outpost.motion.M432` to the feature entry ID and attach `outpost.motion.seeker`. The guidance binding must be targeted. Both positive lock duration and sample freshness must fit inside its lifetime. Freshness must be at least two milliseconds. |
| M442 | `feature=M442`, `scene`, `weapon`, `defenceRangeCm`, `protectedHull` | On each persistent defending ship set `outpost.motion.M442` to the feature entry ID and attach `outpost.motion.flak`. Bind a targeted server sweep. Use a non-beam bolt station and the positive decimal NetworkId of a different friendly ship. |

For both, set `outpost.extensions.<scope>.entry` to that same entry ID and `.pin` under that scope to its fingerprint before attaching the script. Keep all participants active on one authoritative space server. Native hardware never receives an unsigned default station or protected hull. Older policies without the final field are still readable by the explicit API. Use new signed placements for these native paths.

Activation happens at launch. Flak registers on script attachment, initialization or return to authority. It withdraws on detach or destruction. Reattach a newly pinned flak service before subsequent launches. A new registration cannot take over a flight in progress. Do not move a ship to a different authority, change its scope or replace its station while a round is active. Quiesce launches, let the manager retire the rounds and reconcile any outstanding receipts first. To remove an enrollment, detach its script and remove only that selector and its own scope pins while quiescent. A stale launcher selector without a working script can prevent launch.

### What the pilot sees

The launcher checks detection, range and the starting nose before turning a locked missile. A lost contact keeps its previous heading. At a terminal crossing the server uses the crossing millisecond when checking the lock. An impact at expiry is too late. The flak service still receives the entire interval for ordering. Destroyed, disabled or unpowered stations cannot guide a missile or claim an interception.

The selected station still needs the native launch cone, an operating missile component, a player aboard the firing ship and a valid enemy contact. The server advances a real nose at the installed missile speed from the firing ship's position. It initially travels straight toward the original target. Until the uninterrupted clear interval has elapsed it continues along its heading. A fresh lock allows subsequent steering. The earlier of the installed missile lifetime and signed flight lifetime limits travel. Native whole-second arrival getters remain available to ship scripts. They do not place the nose.

Each active frame checks the physical path, range, observed enemy and native sight. A masked line or stale sample clears lock time. A direct solid strike ends the flight. A lock can return only on the original target after a fresh interval. A hull crossing before that interval finishes cannot hit. Hull movement uses the two observed positions and the current collision extent and orientation. Obstacle checks sample live scene geometry each frame. The launch check, countermeasures and ordinary attack restrictions remain in force.

The server sends `OutpostMissileV1` to the target's observers over the existing reliable game message channel. The packet identifies the round and target and carries the connection sync stamp, nose, heading, mode, remaining lock lease and flight duration. Modes 0 and 1 mean seeker searching and locked. Mode 2 tracks a flak-protected ordinary missile. The paired client subtracts measured network age, shows seeker warnings only while the lock is valid and preserves independent stock warnings. It waits for a native terminal update before reporting a hit. An older client cannot display this lock state correctly. No client reports a hit, lock or interception.

### What the gunner can change

Registration follows the defending ship’s authority. Removing that ship from the world or handing off its authority removes the local watch. The script registers again on entry. Each launch snapshots only its target’s defenders. Newly arriving defenders cannot join a missile already in flight.

For a protected flight the lowest eligible enrolled defender ID becomes its recorder at launch. The launcher must be hostile. A defender must be allowed to attack the launcher and unable to attack the protected ship. The selected station must be usable, the protected ship in range and the defender and protected ship crewed. A missing registration contributes no flak protection.

The projectile hook uses actual bolt speed, length, radius, observed frame duration, remaining bolt lifetime and the normal nearest solid contact. It discards the first sweep’s latency prefix and clips the final step at bolt expiry without shifting the start. The missile manager intersects the finite moving bolt and the moving round only while both are present. It considers the first eligible round per shot. A contacting bolt is consumed even when a different defender wins. Each participating defender supplies its earliest accepted contact in that server frame and independently attests its station, launch, signed pin, protected ship and contact point.

Before any impact notification the manager closes the interval. Earlier server milliseconds win. Flak beats impact in a tie. Among tied defenders the lower ship ID wins. Solid termination or expiry closes the interval before a same-millisecond impact. The server script repeats the reduction against the recorded flight and live witnesses. Only agreement releases an ordinary native impact dispatch. Interception or expiry destroys the missile. The actual hit script determines game damage.

### Receipts and recovery

The defending recorder keeps a serial high-water mark and unresolved launches in `outpost.extensions.<scope>.motion`, plus the most recent closed record. Manager erasure precedes the retirement callback. An early countermeasure or stock cancellation records retirement separately from a settled result. A disputed launch remains for operator reconciliation. A missing callback or vanished authority can leave a launch open.

After confirmed manager removal the server dispatches the decision to live crew on the winning defender and protected hull and any present attackers. `outpost.extensions.<scope>.flakNotice` records recipient identities for the latest dispatch. The server can confirm a message call, while actual player receipt needs player observation. Missing required crew or incomplete records prevent settlement. Compare launcher, target, serial, native missile, contact, erasure and dispatch when reconciling. Never replay the impact, invent delivery, grant credit from a message or delete unresolved records to enable another flight.

### Real-play acceptance still required

Lose sight just before a turn, destroy the launcher during guidance, and check a final-frame impact on each side of expiry. Hand a defender between authorities and fire again. Compare both crews’ messages, launch ownership, warning timing and the actual target’s condition.

Use an approved live galaxy session with the paired client and record the build, pilot and gunner aliases, ship IDs, times, observed server responses and cleanup. Check uninterrupted acquisition, a sight break without solid contact, a fresh interval, a missed crossing during that interval and a separate unmodified launcher. Compare a successful bolt interception with an unopposed hit and a countermeasure cancellation. Correlate any real coincident contacts with the recorded winner and verify one normal damage path at most. Observe both crews' actual messages and confirm the closed records before removing temporary placements. These instructions provide no gameplay evidence on their own.

## Other orbital movement

- **M491** runs on the dynamic mining asteroid. Submit both active tractor ships together to `tow`, using null for absence. Each must have its designated pilot, a live station, visibility and range. The native velocity is read before and after the update. Retain collision impulses. Never apply a second stock tractor impulse to the same hit.
- **M492** calls `corridor` from the signed controller for the exact straight, constant-speed, same-scene final approach. The operator roster must include every moving obstacle within that field. Only dynamic mining bodies expose the required velocity through this adapter. The travel service must reserve and rescan the path in the same frame before departure and recheck if motion changes. Check alternate arrivals separately.
- **M494** runs on the persistent moving event object named in the binding. Use the survey sponsor, venue, capacity and UTC occurrence. This service confers no city access. `mayLaunch` is a preflight only. Keep the probe directly in the pilot’s inventory and reserve it without spending. On verified native contact, give `attach` the passive marker and probe. The marker must be uncontained, have zero collision radius and carry the same feature `.entry` and `.pin` and object-ID variables `.pilot` and `.probe` beneath `outpost.extensions.<scope>`. Call `follow` on each transform update. `settle` closes the occurrence and seals one measurement per pilot and probe. `result` returns that same key on reconnect. Keep the owner available. Only the marker can retire when `mayRetire` permits it. The inventory service owns reservation release and any authorized consumption. A survey result cannot grant an award.


## Surface and exit checks

Install the native scene reader and the matching Java declarations with M377, M403 and M405. Missing terrain holds a move. A measured terrain height of zero remains valid. Each exit uses the bed under its actual coordinates. A rider standing above water cannot turn a submerged landing into dry ground.

The walker and skiff try up to 15 locations per seat within their signed range. They use three distances and five directions in that seat’s sector. Each candidate needs a loaded bed, a clear standing volume and sight from the vehicle. Recheck after the stock dismount. Keep the vehicle until the riders are present, off the vehicle and on dry ground. The sled compares bed and water heights at the bow, center and stern. The player’s camera and the hull origin do not set the water depth.
