# Ship launches and vehicle seats

**Status.** The server has opt-in checks for existing player ships with interiors and ground vehicles. No installations are enabled by the supplied empty catalogue. Both paths need verification with real characters on the intended galaxy build.

## Integrate a paired ship

Use [the paired kit importer](Operations.md) on the complete prepared release. Check the pilot policy and the metadata in `provenance.json` against the host’s actual shared chassis and the player archive. A component descriptor names one specific item. A slot compatibility tag admits a family of compatible items. Empty descriptor tags follow native compatibility rules.

For the Old Flurry Razor Crest, keep the kit’s four Java edits and the deed class. Merge `space/terminal/terminal_space.java` once, with both the Outpost boarding check and the kit’s passenger check intact. Preserve stock checks and the additional owner-only arrival path in `space_transition`. Do this **before** checking server inventory and signing, since the merged terminal has a different source fingerprint. Compile the full set together. The shared client data, seat support, ship templates and database registrations remain separate installation steps described by the kit. A source check cannot confirm the installed pilot chair works.

## Bind an existing installation

1. Review [the ship or vehicle definition](../../public/outpost/operations/world.mjs) and the roles in the [interface guide](Interface-browser.md). Compile the approved catalogue with the matching server readers and all four stock integrations below.
2. The operator selects an actual control device or the controlled object. Store the stable entry ID and exact entry fingerprint as two server-owned string object variables. Prefer the control device for a vehicle that is put away and called again. The active mount may be a new object on each call.
3. Inspect the controlled object and device together. If both carry a binding, both must identify the same reviewed entry. A missing half, stale pin, wrong capability or conflicting second binding denies admission. Neither a radial menu argument nor a passenger request supplies this data.

| Capability | Target | Entry ID, in `project.name` form | Exact `Entry.fingerprint` |
| --- | --- | --- | --- |
| `galaxy.ship/1` | Packed hull or ship control device | `outpost.travel.ship` | `outpost.travel.shipPin` |
| `galaxy.vehicle/1` | Called vehicle or its control device | `outpost.travel.vehicle` | `outpost.travel.vehiclePin` |

A vehicle binding also applies to a delayed mount callback on that specific control device. If neither object is marked, the native path continues as before. A fingerprint identifies the reviewed definition. The live owner, device, linked object and passenger list remain separate server checks.

## Launch a ship

`outpost_travel.permitLaunch` receives the pilot, device, packed ship, accepted roster and launch mode from the server. The control device must belong directly to the pilot’s datapad, contain exactly that hull and have no conflicting owner. The hull must belong to the pilot. Neither object may be in secure trade.

- **Hull and crew.** Reserve `hullId`, the chassis key, the exact ship, device and deed templates, pilot certification and station assignments. Each station pairs a role with an actual named cell. Include a `pilot`. Optional roles are `terminal`, `operations` and consecutively numbered `turret1`, `turret2` and later controls. A pilot seat can share a room with the terminal. Each role consumes a distinct active ship interior row in that exact room. The gate recognizes the Falcon and Y-8 chair and operations templates, the POB terminal, the Falcon and VT-49 turret controls, the ladder and the upper and lower turret terminals. A location-only row cannot serve as a control. Inspect the installed anchors, exits and callbacks with the actual crew. Deed redemption and in-flight changes of pilot remain separate responsibilities.
- **Pilot refits.** Put `stock` alone in the fittings list to use the actual fitted components on this hull. The Razor Crest deed follows the stock redemption path that removes the donor components. The release keeps those defaults in provenance. Fit an engine and reactor before attempting to fly.
- **Fixed loadout.** For an exact match use one `slot:descriptor` per installed component, including the engine and reactor. Use `empty` for a slot that must remain unoccupied. Every named slot must exist on this chassis. A component change can require a new binding.
- **Both modes.** The game still owns installation and pilot eligibility. At boarding, the server reads the current chassis slots, checks the installed descriptors against the shared chassis compatibility tags, checks the engine and reactor through the flight check and rejects a ship over its mass or energy limit.
- **Passengers.** `owner-pilot` permits only the owner. For `owner-group`, the server checks the current roster, actor identities, group, location, expansion eligibility and boarding decision for each traveler. The pilot may appear once in the supplied list and does not occupy a passenger place. A duplicate, invalid, ineligible or excess guest rejects the bound request before the launch proceeds. Removing that guest requires a new offer through the stock flow.
- **Space terminal.** Guests must be in the pilot’s terminal cell. The server counts the starts returned for the packed hull, including usable turret starts. It never wraps the start list to count a second passenger at an already allocated index. The same gate precedes a starport-to-starport trip.
- **Atmospheric launch.** Guests must be active and in the same scene and room as the pilot. Atmospheric battlefield restrictions apply. Only actual interior starts count here. The native flight system still controls supported ships, the final roster and landing.

The normal launch request is checked before the terminal changes state, handles component maintenance, stores pets or vehicles, stops performances or starts travel. The control device checks its request before handing it to atmospheric flight. A refusal here does not move anyone. After admission, normal game actions can still fail. Inspect the actual pilot and passenger locations before attempting recovery.

## Enter a vehicle

`outpost_travel.permitMount` resolves the vehicle from the game’s active rideable, current master, control device and native vehicle table. The device must be in that master’s datapad. The links in both directions must agree. The normal mount checks still apply, including training, range, combat, surface, room and passenger access.

1. Reserve the exact native vehicle template and an operator-reviewed rig digest. Use owner driving, the stock mount and dismount paths and the permitted ground or water surfaces. A digest records the reviewed rig. The script cannot hash a client’s rendered model.
2. List `driver` first. For passengers, follow it with `rider1`, `rider2` and the remaining approved slots in order. The reader uses the stock rider slot range through `rider25`. An empty driver seat is for the controlling owner. A passenger needs an active owner in that seat, a free approved position and the normal permission check. Occupancy outside the approved set blocks another rider.
3. Choose `stock` to leave cargo to the game or `none` to require an absent or empty vehicle inventory at admission. This check does not empty a bag, install a cargo handler or alter the storage rules after boarding.

The seat list limits admission. The engine chooses the physical slot in `mountCreature`. The script never lets a player select a slot by submitting its name. The battlefield command can reassign a master and is unavailable for a bound vehicle. A delayed automatic mount checks the calling device and owner before cleanup or automatic dismount of a previous ride. The ordinary dismount commands remain available if a binding expires or a release changes.

## Integration and recovery

All paths below are relative to the server script directory.

| Stock file | Where the check runs |
| --- | --- |
| `space/terminal/terminal_space.java` | `OnAboutToLaunchIntoSpace` checks the assembled roster. The legacy `chooseHyperspaceSpot` callback lacks a retained boarding offer, so a registered ship must return to the current launch panel. |
| `space/ship_control_device/ship_control_device.java` | The solo radial branch and the accepted-passenger atmospheric callback check before invoking flight. Ships with interiors continue to use the group-launch panel. |
| `player/skill/taming.java` | The ordinary mount command and battlefield branch check before queue clearing and native mounting. |
| `ai/pet_control_device.java` | `delayMountPet` checks the pending device and actor before applying its normal cleanup and mount logic. |

Keep these files together with `library/outpost_travel.java`, `library/outpost_world.java`, `library/outpost_release.java` and the compiled catalogue. When porting, check each branch in the destination source. An installed Java method alone does not place a check in a newly added launch command.

This integration leaves scripted tutorial and dungeon transitions, already-deployed ships, native landing, emergency return, packing and dismount handling with the game. It supplies no global interceptor for direct engine calls. A new launch or entry route must invoke the same server gate before changing player state. Keep the old recovery path available to occupants during a migration.

**Before enabling a release**, use separate real characters and confirm each outcome in the world. Record UTC time, actor aliases, exact release, client build and server response. Repeat the applicable player steps in the native client and the web client.

- Check an unbound owner launch, an approved bound launch and an owner-group trip with a passenger. Verify each final seat or room. With a changed group, unsuitable fitting, stale pin or full cabin, confirm no departure or unintended asset storage.
- Check driver entry, passenger entry, denial of a further rider, an interrupted automatic mount and a stale control device. Verify the vehicle still belongs to its original owner. Dismount and land with the binding unavailable.
- Return the actors, store their vehicles and inspect the devices and inventories. Drain occupied rides before changing or removing bindings. Preserve the previous reviewed catalogue and exact placement of its pins until recovery is complete.
