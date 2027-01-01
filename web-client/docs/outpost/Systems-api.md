# Galaxy systems

These eighteen bindings connect server rules to SWG actions through fourteen opt-in object scripts. The scripts range from direct player actions to inspections and eligibility checks. Stock game systems retain authority over transfers, manufacturing and instance admission. A downloaded definition has no authority to run a script, move a player or award credit.

The Java source has been compiled against the game scripts. **Live verification is still pending.** The supplied release catalogue is empty.

## Start with the player action

To let a CorSec witness choose a reply, install a speaker with localized lines and an eligibility guard. To offer a delivery mission, use a dedicated terminal and an existing journal quest with its own acceptance screen. A dialogue response never grants a quest reward.

To put a hospital proposal to a city vote, bind a booth inside the current city hall. The mayor reviews the terms and opens the roll. Eligible citizens vote once. A closed vote can publish totals. It cannot reserve the city treasury.

## Bind a release

1. Create an entry in [Definitions](Definitions.md). The [field definitions](../../public/outpost/operations/systems.mjs) give exact accepted values. Use the [interface guide](Interface-browser.md) for author, maintainer and operator responsibilities. Some entries have no author values.
2. Review installed templates, string tables, object ownership, native rule data and competing interactions. Include the matching assets in the [set review](Review-set.md). Keep IDs stable across revisions.
3. Compile the server catalogue, `script.library.outpost_release`, the `outpost_systems` library classes and the object scripts together. For instance returns include the guarded `systems/instance/instance_manager.java` change. Compile the dedicated guild launch handler against the matching `space/terminal/terminal_space.java`. Install only the handlers you need. The operator sets the object's entry ID to the full `project.name` and its pin to the exact `Entry.fingerprint`. Changing either disables a mismatched installation.
4. Give each dedicated object one interaction owner. Reserve the conversation, `ITEM_USE` action or numbered server menu entries before attaching. Keep binding values out of player-editable fields. The release checker reserves physical objects known by ID. Review any objects supplied at installation separately.

### Read the placement plan

Open the [signed release's placement plan](Operations.md). It starts at `uninstalled`. Inspect the live object for each `target` and confirm any listed network ID, template or location. Keep network IDs as decimal strings. A draft schematic identifies the batch, while `stationTemplate` identifies the separate crafting station the player targets.

- Apply `scripts` and `variables` to the indicated host. A `companion` means a separate script on the character or seller. Keep the station or item pin on its own object. Inventory lists all required classes, including supporting code that needs no separate attachment.
- For a race, bind the same gate entry and pin at every ID in `orderedNetworkIds`. The first gate owns the course. Gate callbacks handle the race without a participant attachment.
- For a return service, bind the same watcher and pin on **every** host in `requiredHosts`. Compile the `stockHooks` class on the existing team-one manager. Keep the manager script off characters and kiosks. An incomplete controller or character binding can deny entry.
- A `pair-with-quest` faction check needs one listed quest on the same issuer and one allowed service name in `outpost.systems.service`. Install the quest revision there too. A standalone faction check has no supplied terminal action.
- A survey needs an existing configured tool of the matching class and an active resource type in the approved scene and region. The handler excludes `dungeon1` and `adventure1`. Resolve `unsupported-survey-scene` before installing the action.
- `trusted-caller-required` on a PvP-only ability means the training station cannot offer it. A mixed ability has only its PvE path on the station. A separately reviewed combat caller must validate player targets. A missing eligible service leaves a saved rule at `matching-service-required` with no stamp to install.

All keys in the next table have the prefix `outpost.systems.`. IDs and pins are strings. Copy `node` from the signed dialogue entry. Store `dialogueRevision`, `questRevision` and `recipeRevision` as integer object variables. A missing or stale companion value blocks the action even when the ID and pin match.

| Attach | Set on the object | In the game |
| --- | --- | --- |
| `outpost.systems.speaker` | `dialogueId`, `dialoguePin`, `node`, `dialogueRevision` | A dedicated NPC offers one branch. The server retains the displayed replies and checks range, combat, session and guard again on selection. |
| `outpost.systems.quest_terminal` | `questId`, `questPin`, `questRevision` and optionally `factionId`, `factionPin`, `service` together | Use requests the native acceptance window. Any faction setting makes all three service checks mandatory before the offer. The journal owns acceptance, checkpoints, abandonment and payout. |
| `outpost.systems.lair` | `encounterId`, `encounterPin` | The existing creature announces combat. On disengaging beyond its leash with no hate target it signals and requests a path home. |
| `outpost.systems.ensemble` | `activityId`, `activityPin` | Join or leave the cue group at a dedicated sign. Performers remain in control of their dance or music. |
| `outpost.systems.civic_terminal` | `civicId`, `civicPin` | Bind one booth to a city poll or one guild service to its booking controller. The same object owns its dialogs and persistent record. |
| `outpost.systems.field_station` | `fieldId`, `fieldPin` | Bind one persistent fitting stand, collection station or landmark, or an eligible attackable NPC. The player confirms the exact action through the participant script. |
| `outpost.systems.participant` | Attach on the character. The station or listing supplies the pin. | Handle the field confirmation. On a seller, let a nearby invited buyer request that seller's quoted price. |
| `outpost.systems.tool_actions` | `toolId`, `toolPin`, plus `recipeRevision` for a schematic | Add an action to the configured survey tool or a held manufacturing schematic. The latter inspects the batch at the station the crafter is looking at. |
| `outpost.systems.exchange` | `exchangeId`, `exchangePin` | Bind the exact item in the seller's inventory. Offer or withdraw one quoted price. The seller also needs the participant script. |
| `outpost.systems.gallery` | `galleryId`, `galleryPin` on the registered hall and each dedicated exhibit | A mayor selects a nearby citizen and enters a term in whole minutes. A current curator sets an absolute exhibit angle in whole degrees. The mayor can end the appointment in that room. |
| `outpost.systems.event_kiosk` | `eventId`, `eventPin` | Visitors join or leave. The mayor can confirm an early close. The kiosk checks its closing time again after loading. |
| `outpost.systems.race_gate` | `raceId`, `racePin` on each ordered gate | Enter or withdraw at the first gate, register each visit on the course and check personal progress or final rank. One entry per character. |
| `outpost.systems.return_watch` | `returnId`, `returnPin` on the character, matching native manager and persistent entrance kiosk | Observe logout within that run. Check an unexpired return at the kiosk without spending the hold or requesting transport. |
| `outpost.systems.reserved_launch` | Use the same `civicId` and `civicPin` as `outpost.systems.civic_terminal` on this one ship terminal | A single pilot books the bay. The dedicated handler rechecks the occupied booking and calls stock launch with the pilot's own ship. |

Reserve `SERVER_MENU41` for field actions, 42 for a tool or return kiosk, 43 and 44 for a stage or guild launch booking, 43 through 45 for an event, race or gallery, 44 and 45 on an offered item and 46 on the seller. A competing menu entry suppresses that action. A confirmation belongs to one actor, page, host and release. Opening another Outpost confirmation supersedes the previous one. A changed pin or missing handler requires a fresh request.

### Follow the player through a complete action

- **Training.** Choose an existing single-target special the character has learned. Install the field binding on an attackable, unowned PvE NPC and the participant script on the trainee. Review the action, weapon, range and cost. Confirming queues a real attack. Check the native combat result separately from the queue message.
- **Price agreement.** Select a nearby buyer and use the item to offer a whole credit amount. The buyer chooses **Review offered price** on the seller, checks the template, item ID, amount and expiry, then confirms. A new invitation supersedes the buyer's previous invitation. Acknowledgement changes only the seller's quote. Inspect the actual item and amount during secure trade.
- **City gallery.** Use only enrolled `GOT_misc_furniture` with no container directly in the registered hall cell, already owned by the building. Personal items, immovable props and stock city decorations are excluded. The script never acquires an object. Verify that an expired or revoked appointment, a changed angle, a departed citizen and a new mayor each prevent a stale turn. The hall retires the outgoing mayor’s term on transfer. It reconciles leadership again after elections, on loading and at use. Wait for stock hall ownership to match the new mayor before appointing a successor.
- **Returning party.** Pin `outpost.systems.return_watch` on the original participants and on the stock team-one manager before the run starts. Bind the same entry to a separate status kiosk. The observer checks the native instance area, lockout, owner, start and disconnection. Reconnect with the same party. Check status and use the regular entrance while another party member is inside. An unobserved disconnect, a controller restart or a server that cannot see the required live objects can leave the player without a usable return.

## Call a library hook

Use the server-selected entry ID as the first argument of every public operation. The remaining arguments below come from the active server handler. Authenticate the actor and the action at that handler, check the expected capability and pin, and invoke the hook synchronously on its stated owner. Never dispatch method names, revision claims, character IDs or timestamps supplied by an arbitrary client message. A denial ends the action. Retain stock permission and transaction checks at the actual point of use.

Supply network IDs as decimal strings. A localized key is `table:key`. A window is `start/end` in UTC Unix seconds with an inclusive start and exclusive end. Durations use milliseconds in whole seconds. Game interaction checks require an active connected character, the same scene and cell, line of sight and the stock 16 metre SUI range unless a capability declares its own range.

### Characters and combat

The following methods belong to `script.library.outpost_systems`.

| Capability | Call after the ID | What succeeds |
| --- | --- | --- |
| `galaxy.avatar/1` | `avatar(player)` on the character | The live body, shared template, native integer morphs, optional slot fittings and current profession template match. Use `/path=low..high` and `slot=object/...iff`. The fitting gate preserves appearance. Check bone alignment, clipping and starting equipment separately. |
| `galaxy.progression/1` | `progression(player)` on the character | All required slots and enough distinct objective slots are already complete. One existing bit slot supplies permanent character credit. A repeat reads that bit. Review the slot's downstream stock rewards before approval. |
| `galaxy.ability/1` | `ability(player, target)` on the character | A trained, installed single-target special enters the normal queue. Reach, combat mode, weapon, cost and cooldown group are checked. Native execution owns actual costs, recovery, effects and hits. |

### Production, offers and civic roles

Use `script.library.outpost_systems_trade`.

- **Schematic** — The tool calls `inspectBatch(crafter, batch, revision)` at the targeted station without spending materials or uses. For the actual production gate, call `schematic(crafter, batch, requested, revision)` on the manufacturing schematic while the station and filled slots are visible. Each ordered `table:slot=resourceClass*quantity` must hold one matching resource type. Match every `table:attribute=low..high` to the experimental data. The native production path must still consume uses and ingredients. Mixed components and custom quality formulas are outside this binding.
- **Resource** — Call `survey(player, tool)` from the configured tool's existing use handler. The epoch is the real resource type ID. The world, region, tool class, native attributes, density and configured range must qualify. Use this call in place of the native list request at that point to avoid opening two lists. Native spawning, harvesting and depletion stay in force.
- **Economy** — The offered item owns `offer(listing, seller, buyer, currency, price)`. Show both parties the returned `Quote`. The buyer's confirmed terms go to `economy(listing, seller, buyer, currency, price, revision)`. The seller can call `cancelOffer(listing, seller, revision)`. Only a directly held, tradable, single item and credits are supported. The acknowledgement expires and checks custody, template, count, parties, price and revision. **No debit, delivery or reservation occurs.** Require both parties to review the item and credits in SWG secure trade. Keep unattended vending and refunds outside this flow.
- **Organization** — On the registered city hall call `appoint(facility, mayor, citizen, zone, role, permission, until, succession)` for a present citizen. The supported values are a hall cell name, `curator`, `arrange-exhibit`, an absolute UTC expiry in seconds and `revoke`. Obtain the current term with `curatorTerm` or `appointmentTerm`. Call `organization(facility, citizen, exhibit, zone, role, permission, term)` on every use. Only a hall-owned exhibit in the room can qualify. The exhibit script still controls movement. Call `revoke` on dismissal. The hall listens for the stock `setNewMayor` and `resetVoteTerminal` messages. A custom transfer path must also call `retireCurator(facility, outgoingMayor)` on the hall. This role never changes building, treasury or administrative permissions.

### Dialogue, missions and visits

Use `script.library.outpost_systems_story`.

- **Dialogue** — Set `speaker` to the exact NPC template and `entry` to the bound node. Supply one greeting and one guard and closing line per reply. Guards support `always`, `skill=`, `slot=`, `active=` and `complete=` followed by the installed key. The supplied speaker handles `dialogue`, `reply` and session cleanup.
- **Quest** — Use the journal key without its `quest/` prefix. Match named objectives and checkpoints to installed tasks. `quest(issuer, player)` refuses disabled, active, completed, forced or non-abandonable missions. A successful request still needs the player's acceptance.
- **Event** — Bind `objects` to one persistent city kiosk ID and `sponsor` to the city ID. Call `event(host, visitor, join)` for explicit admission or release, `admitted(host, visitor)` at use and `closeEvent(host, mayor)` for early cancellation. After expiry the owner can call `closeEvent(host, null)`. Capacity covers only the kiosk. Closure retires its admissions and leaves city objects intact.

### Encounters, instances and territory

Use `script.library.outpost_systems_combat`.

- **Encounter** — `spawn` identifies one installed creature and `actors` holds its native creature name. The two localized cues mark combat entry and the return request. Preserve stock AI and reward handling. Verify a traversable path to the real home anchor.
- **Instance** — The native manager calls `allowInstanceEntry(controller, player, team)` after its capacity and owner checks and before adding anyone. A controller with no watcher, ID or pin bypasses this check. Partial bindings fail closed. Bind only active team-one daily runs using `enter_one` and `exit_one`. The initial start remains native. A new member can take only an unallocated place, with the current owner in the party and no remaining lockout. Every joining or returning character needs a matching binding and local authority for the admission checks. A manager cannot admit a character by assuming unavailable remote state is clear. `reserveReturn` records a confirmed disconnect. `returnEligible` reads the result. `rejoin` spends the transient hold for the matching run at admission. The native manager owns movement. A failed transfer after handoff needs operator review. No automatic retry, lockout reset or new instance is requested.
- **Faction** — Set `outpost.systems.service` on the provider. Call `faction(provider, player, service)` before executing that service. Both objects must be inside the named GCW region. The current controlling side, duty status, standing, rank and window decide access. A tie grants no service. Scores, titles and stock costs are unchanged.

### Races, discoveries and performances

Use `script.library.outpost_systems_community`.

- **Contest** — Use two to 32 distinct persistent gate IDs in one scene. The first owns the race. Call `enterRace(start, player, acceptedPin)` on explicit entry and `contest(start, player, gate)` on each server-observed checkpoint. Keep all required objects visible to the controller and separate adjacent interaction areas. Foot entrants remain unmounted. Vehicle entrants must drive the same vehicle. `withdraw` ends an unfinished entry. After closing, `standing` returns the entrant's elapsed seconds, shared rank and finisher count. The ledger records visits, without certifying the route travelled between gates.
- **Discovery** — Call `discovery(player, destination)` on the character after an explicit request at the exact world marker. Use `x,y,z` in metres, a localized label and a supported waypoint color. The limited datapad API creates a personal marker. A receipt identifies that marker during a retry of the collection bit. A deleted marker stays deleted. Marker and collection updates are separate native writes.
- **Social** — Set `activity` to the stage ID. Pair each role with a dance or music action, then pair each localized line with its increasing offset. The first participant starts the clock. The sign chooses a compatible vacancy. `social(host, performer, role, join)` can also use an explicit role. A stopped or changed performance, lost eligibility or individual withdrawal removes that member. The routine sends private text cues only and ends with the last cue or an empty group.

### Votes and service access

Use `script.library.outpost_systems_civic`. Both terminal modes check the displayed entry pin, page ID and player before accepting a choice.

**Ballot.** Set `sponsor` to `cityId@boothId`, `decision` to a localized question and `tally` to the absolute quorum. The booth must be inside the registered city hall. `callVote` freezes all current citizens at the mayor's confirmation. `ballot` accepts one final selection from a voter on that roll who remains a citizen. A retry of that answer leaves the count unchanged. `receipt` exposes only that voter's choice. `results` seals the roll after closing. A tie or insufficient turnout leaves the winner unset.

**Reservation.** Set `owner` to the guild ID and `resources` to one persistent object owned by its leader. Use an existing named trigger volume for `release` or select the launch option below. Provide an accessible waiting position outside the volume and an entry inside, both within interaction range. The booking controls a service action. It grants no building permissions and never ejects a bystander.

1. `reservation(host, player, true)` joins the queue. A status check passes `false`. One serial survives repeated checks.
2. `confirm` accepts only the current offer outside the volume. Booking preserves the absolute deadline. A missed offer advances the queue. Timers prompt users, while the persistent deadline governs every request.
3. `occupy` requires the booked member's real entry. Require the corresponding `OCCUPIED` ticket before granting service. `cancel` can release only an unused place.
4. `departure` checks the holder's departure. `clear` requires the matching serial and a volume report free of occupants. An expired window, missing report or disconnect cannot free an occupied place. Reconcile uncertain clearance with the physical service owner. A guild leader standing outside can use **Review empty service area** to confirm a stranded serial after checking the area. The server inspects that same serial, leadership and volume again before clearing it.

### Install a single-pilot guild launch bay

1. Use a dedicated persistent `GOT_terminal_space` object within a city with a working stock launch row. Install `outpost.systems.civic_terminal` and `outpost.systems.reserved_launch`. The second script inherits the stock launch handler. **Never install a second launch handler on this object.** Leave ordinary terminals alone.
2. Supply the same civic binding on this terminal. For an existing volume, use its name. To create a private volume, use `launch@Nm` with `N` from 1 through 8 whole metres. Choose a radius that leaves room to use the queue outside it. The upper limit is the native terminal use distance. A repeated load reuses the marked volume only at the approved radius. Detaching either script removes the managed volume and preserves the queue. External named volumes remain untouched.
3. Use **Manage my launch booking** to join and confirm from outside. Enter alone before the deadline. Use the native ship panel and select a ship from your datapad. Other pilots, passengers, ground transfers and the legacy hyperspace selector cannot launch through this handler.
4. The service checks active membership, ownership, the positive occupancy report and the live ticket before native preflight. It checks the same pilot, ship, ticket, volume and route again on the direct launch call. `dispatchOnce` records that serial before handoff to the stock warp. If movement fails after that point, leave and rebook. Replaying the old request cannot issue another launch on that serial.
5. Confirm physical clearance before reuse. A missing volume report keeps the place occupied. After a crash reconcile the pilot’s actual position, the queue and the dispatch record before reopening service. A different service needs its own authorization call at the actual point of use.

## Recovery and live acceptance

The controller stores each persistent ledger in one object variable with its entry ID and fingerprint. An incompatible or damaged record stops the operation. Retain the old reader, reconcile outstanding holds and receipts, archive completed records and review migration before changing the pin. Never reset a populated controller to resolve an error. A single object write cannot guarantee atomic settlement across multiple objects or survive every database failure. Each race, poll and queue supports at most 256 records per controller.

Use a real connected character and the installed server revision. Record the interaction, server response, resulting state and cleanup. In particular, try a replayed reply, an expired quote, an occupied service after reconnect, a changed mayor, a missed gate, a full datapad and an unrelated nearby waypoint. Check separate characters competing for the final place, voting before and after the roll freezes, and attempting to return to another group's instance. Confirm that rejection leaves balances, personal markers, admitted parties and earned credit intact.
