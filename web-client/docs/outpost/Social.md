# Social services on a galaxy

An operator binds one reviewed decision to one persistent game object. The signed settings describe the location, limits and permitted people. The server reads every participant, action, consent and outcome from the live galaxy. A saved setting cannot enroll a player, award a benefit, start a duel or claim a successful transfer.

## Choose the binding

For M008, M049, M059, M082, M244, M275, M279, M359 and M488, use a dedicated declaration to name the feature without installing another action. For M229, M231 and M393 the declaration also retains the actual organization number. Match the city, sponsoring guild or named treaty side as appropriate. A declaration cannot make the character an officer or appoint a curator.

M126, M178, M214, M236, M237, M366 and M397 depend on actual service settings or live actions. Reserve a separate resource for each factory, launch bay, stage or arena. Apply the dedicated service placement to M178, M237 and M397. Only M214 shares the launch reservation's civic terminal. See [Galaxy extensions](Extensions.md) for the project and release steps.

## Placement

1. Install the release, required owner and extension libraries with the `outpost_social*.java` sources. Include the relevant scripts from `outpost/systems` on every responsible game server. Review the actual host, trigger volumes, route, scene and owner before enabling a feature.
2. Sign the exact settings below for the feature and the approved binding or compatible declaration. Give the feature its own `scope`. On the object whose decimal ID is `host`, set the string ObjVars `outpost.extensions.<scope>.entry` to the feature entry ID and `outpost.extensions.<scope>.pin` to its fingerprint. Preserve the original owner's own stamps. A browser never chooses either stamp.
3. For a **board**, reserve `SERVER_MENU41` on a persistent non-mobile host. Set `outpost.social.board.entry` to that same feature entry ID and attach `outpost.systems.social_board`. Use one board feature per host. Keep the menu slot clear of competing scripts, including `outpost.systems.field_station`. Install any companion listed below. The board uses native radial menus and SUI. It checks the actor, proximity, page and current release on a reply.
4. For a **badge**, enroll the individual character as the host. Attach the corresponding player script and install the dedicated item described below. A recipient’s approval applies only to the exact offer shown.
5. For a **bay**, use the launch installation below. For a **mission gate**, use the M366 installation below. For an **adapter**, call the methods listed on the decision page from the owner’s authoritative server callback on the pinned host. Pass the feature entry ID first. A callback on a different object needs a trusted handoff to the host. Recheck the real actors, event and object relationships there. Never expose these methods as unrestricted player commands.

Host records live in `outpost.social.<scope>.state`. Preserve the record and sequence across reloads. A page, active cue or script-local witness can expire on reload. Reopen the page or request a fresh grant. Catch a refused or changed operation and refresh the authoritative view. Never convert an exception into permission or repeat an ambiguous native side effect.

Board startup, trigger exits, signed action replies and expiry callbacks refresh the view. Send `outpostSocialRefresh` on relevant membership, authority, performance, event and disconnect changes. It reads current state and accepts no decisions from the message. Before changing a binding or fingerprint, stop intake, withdraw grants, clear outstanding effects and pages, resolve occupied resources and detach while the old rules are still available. A mismatched saved version needs reviewed reconciliation. Never erase a hold to unblock a queue.

## Signed settings

Use one `key=value` per line in UTF-8 with LF after **every** line. The first equals sign separates the key. Supply each required key exactly once in any order. No header, blank lines, surrounding whitespace, carriage return, BOM or NUL. Limit each entry to 96 KiB and the release to 384 KiB of configuration. Every row below requires `host` **plus** all keys shown. The owner column gives the middle name in `galaxy.<owner>/1`.

| Feature | Owner | Mode | Additional keys |
| --- | --- | --- | --- |
| M008 | consent | Board | `guild founder hall` |
| M049 | consent | Board | `volume seconds` |
| M059 | consent | Image Designer | `seconds` |
| M082 | strings | Board | `left right seconds` |
| M126 | social | Board | `leader track instrument measureSeconds role` |
| M178 | reservation | Board and native factory | `limit` |
| M214 | reservation | Bay | `destination` |
| M229 | organization | Board | `city clerk permit zone use ends` |
| M231 | organization | Board | `guild chapters` |
| M236 | event | Board | `guild organizer title` |
| M237 | reservation | Board | `limit` |
| M244 | consent | Badge | `seconds` |
| M275 | consent | Board and optional completion tracking | `chronicler publication ratings` |
| M279 | consent | Board | `volume director seconds` |
| M359 | consent | Board and combat listeners | `volume pit left right starts ends` |
| M366 | faction | Mission gate or adapter | `source links seconds` |
| M393 | organization | Board | `left right allies periods` |
| M397 | reservation | Board | `limit bands` |
| M488 | consent | Badge | `scene seconds` |

Use decimal integers without signs, padding or leading zeroes. `host`, `clerk`, `founder`, `hall`, `leader`, `chronicler`, `director`, `organizer` and facility or participant object IDs are positive signed 64-bit network IDs. `left` and `right` are distinct object IDs separate from the host except in M393, where they are distinct guild numbers. All guild and city numbers, `track`, `instrument`, `limit`, durations and timestamps are positive signed 32-bit integers. Durations use whole seconds. Absolute times use UTC epoch seconds, inclusive at the start and exclusive at the end. A deadline must fit the galaxy clock.

The patterns below match the entire field with ASCII character classes. Comma lists contain no padding, empty item or trailing comma.

- `volume` and `pit` use `[A-Za-z][A-Za-z0-9_.-]{0,95}` and must name installed trigger volumes. `role` and chapter names use `[a-z][a-z0-9_.-]{0,95}`.
- `permit` uses `[A-Za-z0-9][A-Za-z0-9_.-]{0,95}`. `title`, `zone` and `use` are plain NFC lines of at most 1,024 UTF-16 units. Exclude supplementary characters, angle brackets, backslash, control characters, formatting and line separators. Use characters accepted by the native galaxy text filter.
- `scene` uses `[a-z][a-z0-9_]{0,95}` outside the `space_` prefix. `destination` uses `space_[a-z0-9_]{1,90}`. Select real installed scenes.
- `ratings` and `bands` are strictly increasing comma lists of positive signed 32-bit integers. Only `bands` can start at zero. Keep each list within `sui.MAX_ARRAY_SIZE` of 50 choices and the installed `GameServer` setting `suiListLimit`. Stage names and proposed inscriptions use the native `sui.MAX_INPUT_LENGTH` of 127. Select reviewed rating choices or permitted native rating differences, respectively.

## Consent and disclosure

- **M008** places an exhibit inside a distinct guild hall for the named founder. The board records or withdraws the founder’s casting. Enable the temporary hall display below to show the approved snapshot. The player and their equipment stay untouched.
- **M049** displays an alias for the performer’s current act in the named venue. The performer supplies the text on stage. A viewer can mute the act. Use `reportSubject` only in a moderator’s server-authorized report path. Chat, overhead names and existing player identities remain under their original systems.
- **M059** uses the stock Image Designer preview, the customer’s own offer and one exact approved price. Pin the designer as host and install both sides of the server integration below.
- **M082** dedicates a registry to two distinct ring IDs. Reserve each ID once across all registries. Both players must attend together wearing their respective ring or holding it directly in their main inventory. The left holder writes the offer. The right holder reviews the exact text and approves or declines it on the same board. Losing either participant, a sale in progress, expiry or a reload invalidates a pending approval. Relay ownership changes to `outpostSocialRefresh`. Current holders can read the permanent inscription at the registry after repair or trade. Its record follows the original IDs. A replacement item needs a new pair. This does not rewrite native item names.
- **M229** places a kiosk in the approved city hall. Match `city` to the owner’s organization. Publish the public permit reference, zone, use and expiry only. The approved citizen clerk can post. The original clerk or current mayor can withdraw. Refresh the board on a change of office or citizenship.
- **M244** pins the author as host. The chosen recipient can review an offer and read the accepted fields from the author’s radial menu. Keep those fields out of public profile caches.
- **M275** binds a single publication and its actual chronicler. The board checks a recorded completion or the original finished holocron before a reader can leave a rating. Route a moderator’s withdrawal and clearance through `withdrawRating` and `clearRatingHold`. The discovery summary is local to this publication.
- **M279** places a willing dancer and the named director on the same stage. The dancer offers one timed spotlight and the director cues it. Refresh on a stop, exit, logout or cancellation. If the effect holder is unavailable, retry `sweepLight` when they return before offering another grant.
- **M359** requires a separate viewing `volume`, a `pit`, exactly two approved fighters and the actual match period. Use the gallery installation below. Keep the balcony physically isolated from the fighters.
- **M488** pins each participant’s character as an independent host. A recipient owns the invitation and marker. The active surveyor can recall their own share from the badge.

### M059 Image Designer consultation

Install the matching server build of `engine/server/library/serverGame/src/shared/controller/PlayerCreatureController.cpp` and the overlay scripts `systems.image_designer.player_image_designer` and `systems.image_designer.image_designer_response`. Use their normal game attachment points. Include the `outpost_social_salon` and `outpost_social_disclosure` libraries. The player uses the existing Image Designer window. No second popup, custom client or new network message is required.

On the designer, set the common host stamps and string `outpost.social.salon.entry` to the M059 entry ID. The signed `seconds` setting limits the time from the designer’s commit to customer acceptance. Keep both players grouped, nearby, visible to each other and on the same authoritative game server. They must stay with the original group and in the same salon when using a salon terminal. The customer enters exactly the quoted fee before the designer commits. A free consultation uses zero credits. The service rejects tips or a change in payment terms after commitment.

The native controller passes the actor and each choice directly to the enrolled designer’s response script. Its private `outpostSalonChoice` call requires acknowledgement `59` so an absent script or a generic continuation cannot approve a choice. The proposal uses the server’s session start and terminal, the designer’s approved changes and the customer’s latest offered amount. A second copy of the same proposal cannot extend its approval window. Only the customer’s own answer can approve it. The stock validation callback rechecks that revision and consumes approval before native payment and application. The existing completion event handles the holo emote and experience. The action cost applies after a successful native handoff.

Cancellation, a stale proposal, a later edit, a lost session, a changed pin or an unavailable proof requires a fresh consultation. Reconcile any uncertain credit transfer under the native service before retrying. A successful approval alone proves neither payment nor final appearance. Self-styling and designers without the selector continue through the normal service. Finish any consultation before changing its stamps or removing the selector.

### M244 and M488 personal controls

Attach `outpost.systems.social_badge` to a dedicated ordinary item directly inside the user’s main inventory. Keep it out of containers and secure trade. A single item can open both controls. It carries no signed selection, grant or invitation. A new holder sees only their own enrolled services. Keep `SERVER_MENU39` free for introductions and `SERVER_MENU40` for camps on the item. The player and badge must have local authority on the same game server.

For **My introduction card**, set the author’s string `outpost.social.card.entry` to the M244 entry ID and attach `outpost.systems.social_card`. Keep `SERVER_MENU39` free on that character. Select a nearby person, choose pronouns, biography or both, enter plain text and review it before sending. The recipient needs no badge. They open **Review introduction** on the author to see the field names and expiry. Acceptance opens the exact text. A subsequent **Read introduction** checks eligibility again. Both people must be visible to each other and neither may be ignoring the other.

The author can withdraw a field or the whole card through the badge. A replacement needs a new offer. The service closes the registered view on withdrawal, expiry or author logout and checks distance and visibility again at the performance heartbeat. Text already read may have been copied. Withdraw the card before changing the pin or removing the script.

For **Group campsite**, enroll both characters with separate M488 entries for the same ground `scene`. Set each character’s string `outpost.social.camp.entry` to their own entry ID and attach `outpost.systems.social_camp`. Keep both on the same authoritative game server. Use one operator-approved badge per player. The sender stands beside their maintained camp or active advanced camp. Its owner and the character’s current camp reference must match. Choose one current group member. The recipient reviews the offer through their own badge. The sender sees a recall option for that recipient until sharing ends.

Acceptance rechecks the sender’s current session, group, owner and camp. A reserved waypoint starts at the recipient’s position and has a recorded identity before the service sends camp coordinates. The recipient’s signed duration starts with the invitation. Departure, disbanding, withdrawal and logout trigger cleanup. Camp closure and expiry are also checked on the performance heartbeat. If the datapad is unavailable, retry in the badge or on return to the world. Reconcile any unconfirmed removal by exact saved waypoint ID. End every invitation and verify removal before detaching the service or changing either pin. Nothing can erase a location that someone has learned.

### M359 spectator balcony

Use a dedicated board in the viewing area. On each fighter set string `outpost.social.gallery.entry` to the M359 entry ID and object ID `outpost.social.gallery.host` to the actual board. Attach `outpost.systems.social_gallery` to both fighters. Keep the board, both combatants and viewers on the same authoritative game server. The two named trigger volumes must belong to this board. Ensure the viewing balcony is within normal board reach and the fighters can be seen across the barrier. Prevent attacks and native targeting between the areas at the arena boundary.

Select **Watch this match** on the board to receive text updates until leaving, stopping or reaching the end of the approved period. The server projects the defender’s actual `OnDefenderCombatAction` event immediately. Hit and miss report an attack, block and lightsaber block report a block, and evade reports an evade. Other results produce no message. A concealed or invisible participant, a missing duel, a misplaced fighter or an invalid spectator suppresses the update. The service keeps no replay buffer.

The board checks for a look-at lock when a viewer joins and at each heartbeat. Updates stop while the viewer is targeting either fighter. Call `allowGalleryTarget` before any custom target or attack dispatch. Client replication and native targeting still require a separate enforced arena policy. A board alone cannot intercept those paths. Close the gallery before retirement and detach both listeners.

### M008 guild casting

Place a dedicated low plinth inside a cell of the signed hall at the intended figure’s feet. Allow room for the body and access to the plinth’s radial menu. The guild must still include both the founder and the hall owner. Keep the normal board placement. To enable viewing, set `outpost.social.exhibit.entry` to the same feature ID as `outpost.social.board.entry`. Deploy `outpost.systems.exhibit_projection` as a script available to the game server. The board attaches it only to its own temporary figure.

The founder can stand, crouch or sit to approve a pose. A nearby visitor chooses **Show the founder’s casting**. The figure is visible to other visitors in the room while the requester stays within reach. The requester can put it away and the founder can withdraw approval. Withdrawal erases the snapshot and removes the current figure. A subsequent casting requires a fresh approval. The original object remains in place.

The display uses the species and gender templates under `object/mobile/hologram/` used by `performance.createHolographicBackup`. It applies captured body controls, scale, posture and yaw. Native color controls choose the closest palette match to `colors.PERU` for a bronze tint. Appearance depends on each installed palette. Clothing, separate hair assets, idle animation details and a metallic shader are outside the snapshot. Missing controls, incompatible pose or a missing installed template prevent display. Each temporary figure is static and invulnerable. It has no performer role, gear copy, group action or persistent spawn.

Refresh the board immediately on authority, hall or membership changes. The figure also checks the current approved revision, physical hall, viewer and ownership independently at the native performance heartbeat. Use **Put away the casting**, withdraw permission, then remove the selector before retiring the placement. No operator should create or edit the live figure’s script state.

### M275 completion and review

A reader can bring a completed holocron directly in the main inventory. The board checks the actual native finisher, owner, author, account distinction, completion time and publication. A recipe, traded item, changed publication or quest written on the same account cannot establish eligibility. Task progress can be reset after success, so the gate uses the durable completion fields used by the original holocron script.

To retain proof without keeping the completed object, a player with the matching active quest chooses **Record my completion when I finish**. They can stop tracking before finishing. The board marks only that activated copy. The native abandonment and completion routes both clear the temporary tracking marker. Install the guarded `pgc_quests.setQuestComplete` callback on every participating game server. After the normal reward and completion records, the callback checks that exact activation, edition and reader. It can then save proof on the finisher even if the board is unloaded. The callback has no effect on an untracked quest.

The reader presents the recorded completion at the same board. A successful handoff commits eligibility before clearing the receipt. Repeated completions, scores and moderation holds never grant another simultaneous rating. The game’s own reward and rating flows remain independent. If a receipt cannot be verified, retain the completed holocron and present it. The server owns `outpost.social.chronicle.watch` on an active copy and `outpost.social.<scope>.completion` on the reader. Neither is an operator setting.

### Chronicle publication identity

For `publication`, use 64 lowercase hexadecimal digits of SHA-256 over this exact sequence from the approved holocron. Encode every string as its decimal UTF-16 code-unit count, U+003A, then the original string. Encode null as U+002D followed by U+003B. Append the title, then the description, then the decimal task count followed by U+003B. For each native `getPlayerQuestTasks` entry in array order append the entry, the matching zero-based task title and the matching task description in that string encoding. Hash the UTF-8 bytes of the concatenation with no extra separators or final LF. Read the native values in `outpost_social_disclosure.chronicle`. A changed objective requires a fresh publication review.

## Queues, calendars and services

M178, M214, M237 and M397 use one FIFO guild-member reservation with capacity one and `resources` containing only `host`. The current guild leader owns the service object. The signed owner provides the service window and offer duration. Use a named service volume for the factory, stage and arena. Keep those dedicated hosts free of `outpost.systems.civic_terminal`. Their queue limit is at most 256. An arena needs space for at least two entrants.

- **M126** places the board on the approved `activity` with `outpost.systems.ensemble`, `outpost.systems.activityId` and `outpost.systems.activityPin`. Use two or more music roles. Choose the joining role, actual leader, lead performance row, accompanying instrument audio ID and the reviewed whole-second measure duration. Join from the same live group and song. A late cue requires a fresh request.
- **M178** uses a dedicated factory with a signed reservation and the paired native installation below. Only the first ticket can load a plan. A pause for supplies preserves its place.
- **M236** places the calendar on the actual event kiosk from `objects` in its sponsoring city and venue. Install `outpost.systems.event_kiosk` there. Match `outpost.systems.eventId` and `outpost.systems.eventPin` to the exact approved event. The named organizer must belong to the guild. Posting or withdrawing a notice changes the calendar only. The event owner still decides admission. Forward organizer and event changes for open-page cleanup.
- **M237** uses the service volume as the stage. Players sign up, confirm standby when invited and accept the stage when it is free. An earlier act can continue through an invitation. Withdrawal, a missed offer or lost eligibility advances the waiting line.
- **M397** pairs eligible waiting players using their current recorded PvP ratings and the individual bands they chose. Waiting never widens a band. Both players confirm and meet on the floor. The board introduces them and they use the game’s duel controls. No match awards a score or changes PvP flags.

### M178 factory orders

**Install once.** Rebuild the game server with both files in `engine/server/library/serverGame/src/shared/object/ManufactureInstallationObject.{h,cpp}`. The class layout changes. Keep the same build on every responsible server. Deploy the matching `structure.manufacture.manufacture` overlay, the board and the social libraries. Drain outstanding work before enrollment. Choose a dedicated, persistent, inactive factory without an installed schematic, pending production or other owners of the schematic slot. Leave the stock manufacturing script attached.

Use the board placement above and set `outpost.social.factory.entry` to the same feature entry ID as `outpost.social.board.entry`. Install the reservation’s existing named `release` volume at the station. The current guild leader must own the factory. Cold-load the enrolled object on the paired server. The native installation identifies itself to the board with the transient `outpost.social.factory.protocol` value. Never hand-set that value, the action witness, or the queue ledger.

**Operate the line.** Stand in the service area during its signed window and open **Factory orders**. Eligible guild members need native factory access. The board lists plans from the character’s datapad that the real station accepts and that produce individual items. A run may contain multiple units. Crates and mixed output are outside this path. Review the plan ID and quantity before queuing it. Plans remain in the submitting character’s datapad until installation. The input and output hoppers stay shared under stock permissions. An order reserves a place only.

The owner of the first ticket chooses **Start or resume this batch**. The station rechecks the signed release, position, guild and access before loading that exact plan. It retains the stock clock, power and manufacture logic. The owner can pause a run, refill the hopper and resume. Production may continue while the player is away if the service window, guild roster, station ownership, permissions and host remain valid. The next owner starts their own ticket explicitly after settlement. A waiting player can remove an unstarted ticket. The operator of an installed plan must regain that plan in their own datapad for cancellation to settle.

**Confirm each unit.** The server checks the ordinary schematic slot, activation and scheduled production paths. The direct `outpostFactoryGate` call requires acknowledgement `178`. The script records one in-flight unit, the controller reserves the exact raw resource types until all inputs are available and a missing part leaves the same ticket first. A fresh activation invalidates earlier queued work. Only the native decrement followed by transfer of a specific new item into the actual output hopper earns a receipt. The final unit additionally requires destruction of the depleted plan and a stopped station. Once the slot clears, a board refresh or reload can reconcile that recorded delivery through `finishBatch`. A player-supplied item ID, a manufacture callback or an empty station alone cannot release the head.

**Recover safely.** Reopen the board after a restart. If no unit was in flight and the station paused, check the same plan and remaining count before resuming. A missing confirmation after preparation or consumption holds the batch for operator reconciliation. Compare the signed ledger, native manufacturing records, remaining schematic count and actual hopper transactions before any intervention. Do not recreate output, refund materials automatically, skip the head or erase a stale pin. An object save and native inventory changes are separate operations. Drain the line and verify an idle, clear station before changing the release, owner, scripts or selectors.

### M214 launch installation

Install `outpost.systems.reserved_launch` and `outpost.systems.civic_terminal` on the existing dedicated guild terminal. Keep `outpost.systems.civicId` and `outpost.systems.civicPin` on the original reservation. Set `outpost.social.bay.entry` to the extension entry ID along with the common extension stamps. Choose the terminal’s actual launch destination and an existing clear volume or a supported `launch@Nm` radius from one through eight whole metres in the base reservation.

Deploy `outpost.systems.launch_witness` to both scenes. The terminal attaches it to the actual ship at dispatch. Leave `outpost.social.bay.guard` and `outpost.social.flight` to the server. Each dispatch has its own ship, pilot, bay, reservation serial, fingerprint, destination and private challenge. Only matching ship authority can confirm the destination. A cleared volume is still required. A disconnect, dispatch response or elapsed timer cannot settle a departure.

On a missing receipt the guild leader can request another probe. A genuinely stowed ship in the original pilot’s control device can be reconciled after the floor clears. Preserve the hold if a transfer, receipt or enrollment is uncertain. Keep the old release and witness available through settlement. The terminal retains a digest for each unconfirmed vessel. Later launches leave unrelated notices intact. A returning ship can retry its receipt or reconcile the recorded arrival during its next verified dispatch from this same terminal. The `outpostShipWitnessClosed` message can retire only its matching notice and cannot release a bay.

## Relationships and connectivity

- **M231** matches `guild` to the owner’s organization. Set `chapters` to a comma list of at least two distinct `chapter@facilityId` pairs with unique facilities separate from the registrar. Route each actual removal to `leaveGuild` before accepting a rejoin. On the **Guild chapters** board, the guild leader selects a nearby member, assigns or transfers them and then grants a specific office. A roster delegate can enroll an unassigned member in the delegate’s own chapter. Transfers clear office. The board reconciles removed members and changed leaders when it can read a current roster. An expulsion followed by rapid readmission still needs the removal event. The facility menu shows current eligibility. Its room controller must check `enterFacility` via the registrar at the corresponding facility on every entry. Keep ordinary building permissions separate and avoid persistent grants that survive a transfer.
- **M366** uses installed GCW category names matching `gcw_region[A-Za-z0-9_.-]{0,86}`. Choose a distinct source and a comma list of unique directed `from>to` links with no self-links. The source must reach the owner’s `territory` and every depot. Call `updateSupply` on regional changes and before expiry. Check `supplied` with the new revision and service on each Rebel service use. Set `outpost.systems.service` to a service ID on the approved faction entry. A changed regional snapshot, tie, lost route or expired witness needs a fresh decision.
- **M393** binds a sponsoring organization on one of two guild sides. Set `allies` to a comma list of distinct other guild numbers. Set `periods` to a comma list of ascending non-overlapping `start/end` UTC ranges. Use a shared board for the entire conflict. After mutual native war declarations, the side leader invites an allied guild and that guild’s leader accepts. Eligible members choose whether to enlist for this term. The sponsor can view and refresh the currently eligible roster. Check `allyAllowed` via the registrar at each actual reinforcement action. The existing side remains locked between periods. A changed leader, invalid membership or expired term cannot grant a new right. Native war and combat rules stay in force.

### M366 mission gate

Use a dedicated `outpost.systems.quest_terminal`. Keep `outpost.systems.questId` and `outpost.systems.questPin` tied to the mission. Set `outpost.systems.factionId` and `outpost.systems.factionPin` to the exact faction owner of M366 and `outpost.systems.service` to the chosen faction service. In addition to the common extension stamps, set `outpost.social.supply.entry` to the M366 feature entry ID. The quest and faction are distinct entries.

Using the terminal rechecks the player’s actual faction, rank, standing and service. The mission offer requires an open Rebel route at the instant of use. Matching reads within the approved period share one supply revision. A lost route prevents new offers. The quest system retains control of existing journal entries. A present but incomplete or stale selector denies the offer. Leave `outpost.social.supply.entry` absent to keep the original terminal behavior. Other providers must call the adapter at every service boundary.

## Verification boundary

These are server integrations and caller obligations. A compiled library, board opening or accepted configuration establishes no live result. Exercise the selected feature on the authorized galaxy with real participants, including crossed replies, rejected actions, expiry, reload and cleanup. Record the installed revision, actor aliases, timestamps, authoritative outcomes and any unresolved holds. Never count a missing completion callback or receipt as a successful action.
