# Character, equipment and camera controls

Start in [Galaxy extensions](Extensions.md). A player can inspect a total, confirm a move or open a chart only after the operator has bound the rule to a release. A saved policy contains no player observations, equipment results, coordinates of hunted players or session credentials.

## Choose a project entry

M095, M114, M133, M148 and M186 accept a dedicated feature declaration with no extra action. M434 needs the ship template and chassis key. M490 needs the world. Choose **Declare** on the decision page to use those narrower entries. Existing bindings can stay with the original operation. A replacement with a different identity needs a new save scope.

For each explicit host below, set both scoped variables from the placement report and the indicated selector. Use the full extension ID for a selector. The underlying operation has its own ID and fingerprint. Keep them separate.

## Enter the policy

The header has three space-separated fields. Use `outpost-personal/1`, the feature number including M and the full project entry ID. Follow with one `name=value` line per field in the order below. Use UTF-8 and a final LF. Avoid whitespace around separators. Write whole numbers in ordinary decimal, with a leading minus only when the field permits a negative value. Network IDs are positive decimal strings through 9223372036854775807. Keep them as text all the way to the reader.

A key begins with a lowercase letter and can contain lowercase letters, digits and underscores. It has at most 64 characters. Lists use commas between distinct keys and accept at most 32 keys. Distances ending in Cm are centimetres. Times ending in Sec are server seconds. Every range below includes both endpoints.

| Decision | Settings in file order |
| --- | --- |
| M095 | `stat` key, `cap` 1–100000000, `slots` list, `windowSec` 1–300 |
| M108 | `windowSec` 1–60 |
| M109 | `rangeCm` 1–25600, `radiusCm` 1–2000, `riseCm` 0–5000 |
| M114 | `presets` 1–16, `counselorRangeCm` 1–1600 |
| M133 | `station` network ID |
| M148 | `maxAgeSec` 1–1800 |
| M155 | `entries` 1–128 |
| M186 | `pageSize` 1–100, `properties` list |
| M210 | `history` 1–32, `radiusCm` 1–3200 |
| M248 | `gatherCm` 1–1600, `maxGuests` 1–32, `building` network ID, `rooms` list, `waypoints` ordered points, `legTimeoutSec` 1–300 |
| M434 | `offerSec` 1–60, `rangeMeters` 1–100000 |
| M453 | `station` network ID, `useRangeCm` 1–1600, `cameraRadiusCm` 1–6400, `yawLimitDeg` 1–180, `pitchLimitDeg` 1–89, `fieldOfViewDeg` 10–100, `durationSec` 1–300 |
| M490 | `scene` key, `originXCm` and `originZCm` each −100000000 to 100000000, `cellCm` 1–10000000, `columns` 1–256, `rows` 1–256, `migrateFrom` |

## Equipment and expertise

**M095. Compare a wearable.** Install `outpost.personal.fit` on the character and the proposed wearable. The selector is also `outpost.personal.fit`. Use menu 26 on a plain clothing or jewelry item directly in the character's inventory. This route requires one positive matching skill bonus, a single legal arrangement in one empty slot and no additional item scripts, set bonus or power-up.

Install the matching server bridge and Java bootstrap together. `outpostFitSingleSlot` checks the actual empty slot, arrangement, inventory and configured enhancement cap. The projected total uses the base statistic plus the capped bonus. A change to equipment, modifiers or custody retires the comparison even if values later return to their earlier levels. Confirmation consumes the review and checks the result again. Use the ordinary equip action to wear the item. A custom service replacing an occupied slot must supply all contributions, native legality and independent modifier and fit revisions to `preview` and `recheckFit`.

**M114. Review a saved build.** Enroll the character and a real `conversation.respecseller` counselor with `outpost.personal.counselor` and `outpost.personalPresets`. Menu 37 saves the current allocation or inspects a preset. It shows the current fee and identifies retired nodes. Pick replacements explicitly. The counselor leaves credits and skills untouched. A purchase integration must obtain legality and budget from the native allocator, refresh the complete quote at confirmation and debit and apply in one operation.

## Combat and pursuit

**M108. Offer a riposte.** Install `outpost.personal.guard` and `outpost.personalCounter` on the defender. Match the trained hostile command. The combat resolver observes a real parry before its result is folded into block handling. Both native target setters revoke outstanding permission on change. Accept the single offer against that same opponent. The ordinary command checks still decide range, cost and cooldown.

**M109. Resolve the reticle.** In the M109 declaration choose one Officer rally command, its required skill and a reach of 1–100 metres. Both commands use the installed `of_rally_point` cooldown group. Their verified command rows use location targeting and a 100-metre maximum. To configure both, use two declarations with separate names and scopes. On the trained Officer, install the stock `systems.combat.combat_actions` class with its review pins and either `outpost.personal.ground.of_rally_point_off` or `outpost.personal.ground.of_rally_point_def` set to the corresponding entry ID.

The enrolled path reads the stock seven-part location. It uses local XYZ inside the current cell and world XYZ outdoors. The native collision bridge checks exactly one surface in the allowed vertical interval, rejects a different floor or an unloaded tile and checks the actual space above the point. Ambiguity cancels before the script creates a trigger object, charges an action cost or broadcasts the rally. Keep the stock command’s own permissions and cooldown. Other command owners can call `resolveReticle` as a second check after supplying their own hit count and clearance. They must authorize their own effects.

In the game, aim at clear ground, behind a wall, beyond range and across stacked walkways. Check each command separately. A blocked point must leave credits, action points, created triggers and scripted cooldown unchanged. Inspect the actual engine’s cooldown behavior too. Remove the pins and selectors and let any successful effect expire before repeating.

**M148. Use a bounty report.** Enroll the hunter with `outpost.personal.pursuit` and `outpost.personalProbe` before accepting a player bounty. The mission binds the actual holder, mark and original deadline. A successful probot publishes the planet and releases the search slot. A seeker requires this current report and the actual target on the same surface. Only a confirmed response updates the waypoint. Contact loss, another warrant or expiry removes its usefulness immediately on the next check. The watcher runs every half second and never refreshes a location.

The launch number follows the delayed search, failure and tracking messages. A remote locator reply without that number cannot restore an enrolled waypoint. A mark outside the locally verifiable authority requires a new observation. Unenrolled warrants retain stock handling.

**M434. Offer a wingman contact.** Install the native flight feed and attach `outpost.personal.wingman` to both pilots. Set `outpost.personalWingman` and both scoped variables on each pilot for the same signed M434 entry. Its ship template and chassis key apply to the receiver. Reserve self menu slot `SERVER_MENU24` for this action.

Fly in one group on the same game server. Target a ship both pilots can see and engage within the approved range. Use **Share wing contact** on yourself and choose an eligible pilot. Keep the target selected until they respond. Choose **Withdraw wing contact** to cancel. The recipient must select **Yes** to receive a message identifying the verified ship. Their cockpit target, weapons and locks stay unchanged.

Reopen the pilot menu to withdraw the current offer. Accepting, declining, withdrawing or reaching the deadline refreshes that menu. A new offer has its own ticket. Confirm that late replies cannot close its replacement.

The server follows both observations throughout the offer and rechecks them at acceptance. A lost contact, changed sensor, group, target or authority ends the offer. Reacquiring the same ship requires a fresh invitation. The signed deadline starts at pilot selection and never extends. The persistent serial identifies the attempt. Disconnect clears the session. Detach the script before removing a pilot's pins.

## Breeding and commerce

**M133. Resume an incubator.** Bind the station before the first session with `outpost.personal.incubator_notes` and `outpost.personalBatch`. The station ID, breeder, DNA and stage must agree. Menu 38 shows confirmed settings. A missed session leaves the next stage available. A pending submission blocks a second spend. Reconcile an interrupted operation against the actual station before releasing a hold. Stock incubation consumes ingredients and produces the egg. For inherited traits and egg custody, see M134 in [Ownership and payments](Ledger.md).

**M186. Compare bazaar lots.** Attach `outpost.personal.bazaar` to the buyer with `outpost.personalBazaar`. The native search records the buyer and terminal. Keep `currentQuery` with the original request at dispatch. Each later search or logout cancels its pages. The stock search event provides no inventory and adds no listings to the screen.

For `compareListings` the market service supplies one complete generation of up to 4096 buyer-visible immediate offers before paging. Include actual quantities, listing revisions, approved attributes and tax-inclusive totals. Storage volume is unsuitable as a quantity. Changed results restart on page one. `reprice` consumes one review. The market owner must recheck the exact terms before any debit.

## Exploration and interiors

**M155 and M490. Inspect a survey.** Apply `outpost.personal.records` to the surveyor and `outpost.personal.field_notes` to the carried survey tool. Use `outpost.personalSurvey` on each for M155 and `outpost.personalChart` on each for M490. A single enrolled pair can carry both sets of pins. Menus 37 and 38 display observations and chart coverage. A retired resource remains historical even if another occupies the same coordinates.

A chart uses the approved world. Start `migrateFrom` at `none`. When the projection changes, supply the exact preceding extension fingerprint in lowercase hexadecimal. Keep the recorded migration reference on an unchanged release. A new cell appears only after all the area it spans has been visited. A renderer must make the same check for every label and zoom tile. If the world changes, start a separate chart.

**M210. Undo a move.** Install `outpost.personal.room` on one persistent console in a player-house cell. Use `outpost.personal.M210` on the console. Store the owner's and cell's object IDs at `outpost.personal.roomOwner` and `outpost.personal.roomCell`. Mark that cell and each eligible furnishing with the console's object ID at `outpost.personal.roomController`. Each furnishing also carries its placement ID at `outpost.items.entry` and fingerprint at `outpost.items.entryPin`.

Use a rotation-invariant fixture whose entire envelope fits the approved radius. The owner uses the ordinary horizontal Move Furniture command, then menu 35 on the console to undo. The actor, item and destination must remain in reach. Different permissions, room layout, heading, height or occupancy require a fresh move. If restoration was interrupted, use the readback control. Reconcile an older history without a layout seal before enabling this version.

**M248. Lead a house tour.** Bind `outpost.personal.guide` and `outpost.personalTour` to the approved venue greeter with its original contract. Use 2–32 distinct rooms. Supply one cell-local `x:y:z` point per room in matching order, separated by commas. Each coordinate is in centimetres from −100000 to 100000. Check all doors on the route. The group joins, leaves or advances with menus 37–39. If access changes, wait at the last accessible point and let guests regroup. Do not transport the guests through a restricted cell.

**M453. Use an indoor telescope.** Install the approved power interaction and its item pins, plus `outpost.personal.lookout` and `outpost.personalLookout` on the same indoor fixture. Menus 35 and 36 begin and end viewing. The server checks power, access, range, occupant and time. The updated web camera keeps the eye in the loaded room, limits turning and restores the ordinary view on exit. An older client may show only the timer. Check a normal exit, moving out of reach, a power loss and a cell change separately.
