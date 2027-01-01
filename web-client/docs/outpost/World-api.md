# World interfaces

Choose the action a character should be able to take. A directory can show a route or local conditions. The atmospheric launcher can enforce a flight envelope. A saved rule can freeze a station while its state is being migrated. [Ship launches and mount seats](Travel-api.md) have separate checks on the existing travel paths.

The source package leaves all of these services inactive. First [review and build the release](Operations.md). Use the signed entry ID and fingerprint together. Keep the object settings in an operator-controlled deployment record.

## Install a directory

Attach `outpost.world.directory` to a persistent, non-creature object near the place it describes. Reserve `SERVER_MENU47`. Use one action per directory. Store the entry ID in `outpost.systems.worldId` and its fingerprint in `outpost.systems.worldPin`. Both values are strings. The player and authoritative host must be close enough to use the console. The server repeats the check on selection.

| Action | Location and additional object variables |
| --- | --- |
| `galaxy.structure/1` | Place the directory in the actual building cell. Its parent and the character's room must match the released structure. |
| `galaxy.world/1` | Use a released exterior object inside the public region. Set `outpost.world.phase` and the named `outpost.world.point`. |
| `galaxy.terrain/1` | On the correct planet set `outpost.world.region`, `outpost.world.deployment`, `outpost.world.migration` and `outpost.world.point`. |
| `galaxy.atmosphere/1` | On the correct planet set `outpost.world.region`, `outpost.world.deployment` and `outpost.world.epoch` as a decimal string in Unix milliseconds. |

Read the [placement plan](Operations.md) against the actual host. Check its scene, cell, template and access policy before setting `variables`. For `directory-settings-required`, also resolve **every** entry in `required`. Choose a point name from the advertised list or a weather region that matches the surveyed location. For weather, use the operator's approved phase-zero instant. Supply a whole-second boundary in Unix milliseconds, written as decimal digits without leading zeroes. The signed 32-bit galaxy clock limits the epoch to `0` through `2147483647000`. Never substitute the time of installation.

A hidden region or a region with only spawn templates gets `trusted-caller-required`. The supplied directory checks the ordinary object list in a public region. A separate server caller must enforce the intended visibility and pass the correct object or spawn mode to `outpost_world.contains`. A mixed region's directory covers only the ordinary objects. A hidden or spawn-only region cannot satisfy a saved rule's directory requirement.

A directory supplies directions and local information. It cannot move a character, install a room, generate a planet or alter the native weather renderer.

### Stock integration points

The placement plan's `stockHooks` lists classes to compile on their original game hosts. For a stock-arrival trajectory, put the ID and pin on the launcher. Keep the impact handler on the ship. A server sweep has `native-contact-caller-required` and supplies no launcher binding. For [ships and vehicles](Travel-api.md), mark the controlled object or its matching control device. If both carry a binding they must agree. Never attach a terminal, pet or taming script to a different object to hold these values.

### Find the nearest reachable exit

`outpost_world.interiorDirections` returns an ordered list of cells beginning with the actor's verified room. Portals are undirected. The shortest path wins, with declaration order settling ties. The search verifies the building, its permissions, the actual cells and permission to enter each subsequent cell. Use a public guide only for a permitted visitor. An `admin` definition requires building administration rights.

`interiorExit` returns the final cell ID. `migratedCell` is for a separately reviewed relocation of a retired room. It requires the exact layout fingerprint, building template and mapped destination. It cannot move a person or any possessions. Preserve ownership, attachments and recovery records during a building migration. If a room becomes private while a visitor reads the menu, the selection must recalculate the route.

### Place a landmark or recovery point

Use scene centimetres in `[west, south, east, north]` order. West and south are inclusive. Two adjacent regions can share a boundary. Overlap within one scene and phase fails the release. Each named access point uses `name:x:z`. `outpost_world.contains` accepts the ordinary object list or the spawn list according to the trusted caller. Public directories never disclose a hidden region.

A terrain entry records the base, deployment, geometry, collision, traversal, optional water and shared seam digests. The release checks tile coverage and agreement on shared seams. Operators still need to build and install matching world assets. `terrainLanding` checks the active deployment, migration identity and region before resolving a named point. The server supplies the height and rejects invalid and submerged points. Use the value as a candidate for the ordinary transfer checks. Never substitute an arbitrary coordinate when it returns no result.

### Schedule a service

An atmosphere entry uses milliseconds for day length, phase durations and the Unix epoch at the start of the first phase. The native server clock has one-second precision. Use whole multiples of 1,000 throughout. Calendar durations must add up to `dayLength`. Each phase needs a lighting and surface binding. Weather fronts are optional. A regional override must refer to an existing phase. `conditions` reads one instant for the phase, front, lighting and surface so a boundary cannot mix two readings. `currentPhase` and `phaseBinding` are also available individually.

To open a field station or tool for a particular phase, give that server object an `outpost.world.hours` string array in this order.

1. Atmosphere entry ID
2. Exact entry fingerprint
3. A region in the entry
4. Active deployment ID
5. Decimal Unix epoch in milliseconds at the beginning of the first phase
6. Service name from the entry's `consumers` list

The named service opens only when its assigned phase is current. The server checks the receipt again at selection and confirmation. Leave the variable absent for ordinary availability. An invalid value closes the opted-in service. Keep the directory available so players can learn the current conditions.

## Protect saved behavior

`galaxy.rules/1` supports three compiled hosts. `operations.mjs inventory` returns the actual behavior name, source SHA-256, dependency list and object variable for each installed implementation. Copy those values into the maintainer form. The operator supplies a separate approval digest for the reviewed saved-state procedure.

| Installed behavior | Saved string array | Previous schema |
| --- | --- | --- |
| `outpost.world.directory` | `outpost.rules.world` | Only an explicitly approved compatible reader may display one previous revision. |
| `outpost.systems.field_station` | `outpost.rules.field` | Freeze until the active revision matches. |
| `outpost.systems.tool_actions` | `outpost.rules.tool` | Freeze until the active revision matches. |

Use the `stamp` from the verified placement plan. It holds the entry ID, fingerprint, reviewed source digest, approval digest, actual stored revision and individual `name:sha256` dependencies. Array index 4 is intentionally blank. A trusted migration job must read the stored revision. The menu has no operation for setting it. A malformed stamp, different dependency, missing script or unknown entry closes the action.

1. Quiesce the affected service. Preserve its previous stamp, durable objects and ledger.
2. A server-owned migrator can call `outpost_world.ruleRevision` with independently recorded source and dependency digests, approval and stored version. It returns `current`, `first`, the approved adjacent step, or `freeze`.
3. Apply only the reviewed migration. Record the new stamp after the state change is durable. A player request never invokes migration code.
4. Reopen the service. Verify that an older menu or confirmation cannot act under the new release. On failure restore compatible state and stamp together, or keep the service frozen.

Deleting a stamp opts out. Do that only during an approved decommissioning. The digest check protects an enrolled service against inconsistent release records. The server does not read source files at runtime.

## Restrict a targeted missile

Set `outpost.trajectory` and `outpost.trajectoryPin` on the approved atmospheric launcher. Use `stock-projectile`, `targeted`, `stock-arrival` and a positive lifetime in milliseconds. An unbound launcher follows the normal stock flow.

When warmup begins, an opted-in launcher records the exact rule ID and fingerprint. Removing or changing that binding cancels the shot. At the end of the warmup, the bound launcher checks the current owner of that warmup, target lock, flight time and installed rule before consuming ammunition. Native refire, damage, visuals and permissions remain in the stock path. The server keeps one transient flight record per launcher. A late callback cannot consume a later launch. Once the expected arrival has passed a new launch can supersede a lost message.

At the ship, `outpost_flight.consume` retires the matching receipt and checks the same player, hull, launcher, rule and arrival time. The greater of elapsed and scheduled duration is used. Arrival at or beyond the lifetime is too late. The normal handler then checks sight, player factions, range, battlefield rules and hull state. A failed impact after launch consumes the shot. No Outpost handler grants damage, resets cooldown or restores ammunition.

For `server-sweep`, the engine integration must provide authoritative, timed contacts to `outpost_world.firstContact`. A missing sweep cannot be reconstructed from player input. Contacts are ordered by time, then object ID. A stale first contact cancels the resolution. The caller owns the native projectile, collision eligibility, single-use consumption and result. A stock targeted arrival supplies one confirmed target and cannot stand in for a multi-object sweep.

## Verify in the game

Use the exact installed release with an authorized character. Record the directory object, route before and after a permission change, recovery point and observed server position, phase change and active tool menu. For a launcher record a permitted shot, a rejected launch without ammunition loss, a lost target or expired impact, ammunition after impact and the absence of a second debit or hit. Preserve live responses and clean up temporary bindings. Keep any missing observation open.
