# Items, equipment and venue services

These fourteen bindings run on the galaxy server. They use native quest records, collection slots, inventory, fixtures and player decisions. The supplied server catalogue is empty. Nothing activates when a player imports a project.

**Verification status.** Each binding needs a real character and a server-confirmed result on the intended build. The checks at the end of this page are acceptance criteria.

## Choose a binding

For a four-piece collection, decide what the player should receive. **Character recognition** can set an existing collection bit while all four eligible pieces remain intact. **Exchanging the pieces for an AT-AT deed** needs a durable transaction covering the deed and all spent markers. Keep that exchange under operator review in the [gameplay planner](Content.md).

For a lamp, use **Switch a household fixture** if only the homeowner can operate it. For a loan, give the **guest right** the primary slot and reserve the reverse slot for the owner's off action. A guest approval never transfers the lamp or changes the building’s access list.

For a reward tied to a quest, use **Title credit** for a permanent character title or **Quest benefit** for a temporary native effect. Both listen for a recorded completion. There is no client award command.

## Bind an installation

1. Select the exact capability and stable entry name in an `outpost-definitions/1` project. Supply only its author fields in `values`. Some policies have no author fields and take an empty object. The [field definitions](../../public/outpost/operations/items.mjs) specify the supported choices and limits. The installed [interface guide](Interface-browser.md) records who supplies each value.
2. A maintainer binds the supported handler and an operator approves the rules, publishers and deployment. Keep the resulting catalogue on the server. Verify the exact source and service data with the [set review](Review-set.md) when an entry depends on a pack or gameplay declaration.
3. Compile the matching catalogue, `script.library.outpost_release`, the `outpost_items` library classes and the needed opt-in scripts with the galaxy source. On the intended server object, set **both** the binding key to the resulting `project.name` and its companion pin to the exact `Entry.fingerprint`. These server-owned string object variables select a reviewed record. They contain no handler code, actual permissions or award quantities.
4. Reserve the indicated callback or menu slot. Inspect other attached scripts and stock actions for competing writers before enabling the binding. A stale pin disables that installation until an operator reviews the replacement. Keep the previous release and state reader available for recovery.

| Attach this script | Server-owned keys | Intended target |
| --- | --- | --- |
| `outpost.items.quest_credit` | `outpost.items.grant` and `outpost.items.grantPin`, or `outpost.items.benefit` and `outpost.items.benefitPin` | A character eligible for the selected quest rule. One of each may be bound. |
| `outpost.items.station` | `outpost.items.entry` and `outpost.items.entryPin` | A dedicated radial provider, including a recipe’s first piece, a control device, a wearable or an installed venue object. Reserve `SERVER_MENU46`. |
| `outpost.items.station` on the same switch | Optional `outpost.items.reverse` and `outpost.items.reversePin` | A second power direction. For a guest switch, bind an owner-only off action here. |
| Arrival marker | `outpost.items.arrival` and `outpost.items.arrivalPin` | The destination object. Use the departure route’s entry and pin. No menu script is needed here. |
| `outpost.items.storage` | `outpost.items.entry` and `outpost.items.entryPin` | A dedicated house container with native ownership, deposit and withdrawal rules. |

### Read the placement plan

Generate the [placement plan](Operations.md) for the signed release. Each `target` describes how to find a host. Verify the actual object, owner, location and attached scripts on the galaxy before making a change. A template can match many objects. A `networkId` identifies a required object but says nothing about its current state. For storage, `buildingId` identifies the enclosing structure. Attach the script to the matching container in its approved cell.

Use one primary `entry` and `entryPin` pair per provider. Keep the station unavailable while changing its bindings. Check each ID and pin together and clear obsolete reverse bindings as a pair before reopening. Never combine two primary maps on one object. The named greeter, guest switch and departure marker each require their own primary slot.

| Service | How to place the signed entries |
| --- | --- |
| One-way owner switch | Use the row's `variables`, or `primary.variables` when the plan offers a choice. Leave both reverse keys absent. |
| Two-way owner switch | For `choose-switch-slot`, choose one direction as primary and use its `primary.variables`. On the **same fixture**, use the other row's `reverse.variables`. Its `reverse.oppositeEntry` must name the primary entry. Match both templates to the fixture and verify that the `from` and `to` states swap. Attach the station once. |
| Guest switch | Put the custody row's `variables` on the exact `subject` object. If `optionalReset` says `match-subject-template`, use an off action's `reverse.variables` only when `reverse.allowCustodySubject` is true and the live fixture matches its template. If no entry matches or the plan says `no-owner-off-entry`, leave the reverse slot empty. A powered fixture needs a reset before another loan. |
| Same-room transit | For `bind-both-markers`, install `departure.scripts` and `departure.variables` at the departure ID. Install `arrival.variables` at the distinct arrival ID. Both use the same signed route ID and pin. Verify the deployment sequence, common cell and exact `arrival.point` in local metres. An empty arrival script list requires no additional script. Preserve any independently approved return route. |

Each marker accepts one incoming route. For a return trip, approve a second route with the endpoints exchanged and survey its own arrival point. The return route's departure uses the primary keys on the first route’s arrival marker. Keep each route’s arrival keys separate from the other route's departure keys.

**Check existing game data before attaching scripts.** For assembly, `verifyExistingPieces` describes the required native script and string variables on all four eligible pieces. Only the first piece receives the station binding. Never write `tcg.setName` or `combine` to make an item eligible. For a cabinet, choose a dedicated host free of both `excludedScripts`. For quest credit, reserve at most one grant and one benefit per character. The quest name selects the qualifying completion, never a specific character.

The first parameter of each Java method is a server-selected entry ID. The library checks the exact capability, fingerprint and live object. A trusted hook must retain the same event or offer checks as the supplied script. It must never forward an ID, actor, eligibility flag, destination, buff value or result from a browser.

## Character and inventory actions

These methods belong to `script.library.outpost_items`. All inventory actions recheck the actual holder and reject active secure trades. A client’s menu position carries no item identity.

| Capability and method | Supported values | Server decision |
| --- | --- | --- |
| `galaxy.grant/1` · `grant` | `eligibility` is the registered quest name without the leading `quest/`. Use the same permanent title slot for `entitlementId` and `reward`. Choose character scope, limit one, keep and read-existing-slot. | Match the native `OnQuestCompleted` CRC, resolve its exact quest name and verify the recorded completion. Require the slot’s title flag, bit type and prerequisites. The bit is both delivery and receipt. Prior completion returns without adding credit. |
| `galaxy.assembly/1` · `assembly` | Pin `recipe`, `revision` and four distinct server templates in native slot order. Select uncombined, keep-all and one existing non-title bit in `products`. | Require a unique set row in `datatables/tcg/combine_item.iff` and compare all four positions. Require one uncombined, bound, eligible instance per position in direct inventory with the registered set and native combine handler. The first piece carries the binding. Duplicate candidates block recognition. |
| `galaxy.companion/1` · `companion` | Select the control `device` template, exact creature name in `species`, and the installed appearance in `rig`. Use familiar, limit one, follow, native storage and no attachments. | Match the player’s datapad, active familiar record, both device links, master and appearance. Ask the native pet library to follow the owner. Normal calling, combat and storage remain with the game. |
| `galaxy.equipment/1` · `equipment` | `family` names a wearable template. Select compatible player templates in `bodies`, one equipment slot and the required `skills`. Use native channels, the equipment layer, zero available skill sockets and native removal. | Check direct inventory, clothing type, body, skills, certification and the empty slot. Reject pending or foreign bio-links. Static items also need a matching master template and its native skill and level check. Use ordinary equip and read back the occupant. |
| `galaxy.benefit/1` · `benefit` | `subject` uses `character:` followed by the quest name. `stat` pairs the registered lowercase buff name and exact effect key separated by a colon. Supply the positive integer `amount`, native `stackGroup`, exclusive stacking and the installed duration in milliseconds. Cost and cooldown are zero. Select a visible, dispellable personal effect that the player can remove and that ends on death. | Require the recorded quest completion. Compare the native row’s single effect, value, duration, family, removal rules and lack of callbacks. Reject celestial, group and negative effects, conflicting or displaced buffs and incompatible native checks. Reserve once per character and quest before invoking the native buff. |

**Before enabling credit**, review indirect callbacks and rewards on the selected slot and its parent collection. Keep title and recognition slots permanent, dedicated and free of conflicting writers. A release change must preserve old recipients. Each character can receive the selected credit once. Repeat quest runs cannot earn separate credits or benefits through these bindings. Collection bits do not track spending, charges, alternate-title allocation, an account-wide claim or a per-object redemption. Do not substitute these calls for the stock painting redemption or deed delivery handlers.

For a benefit, the accepted amount must be exactly representable in the native float field. Duration uses a positive integer multiple of 1,000 milliseconds. The persistent object variable under `outpost.items.questBenefit` records the native quest CRC in hex with a leading `q`. A pending result blocks another grant, including after expiry. Reconcile uncertain effects against the server’s actual records. The reservation and native buff call are separate writes. Keep benefits with economic value or an atomic-delivery requirement disabled.

## Furniture, displays and storage

These methods belong to `script.library.outpost_items_house`. Interactive venue objects must be installed directly in a player structure cell. The character must be in the same room and scene, within the native terminal distance and able to see the object. Owner checks use the building’s actual owner. Visitor checks require current entry rights and reject bans.

| Capability and method | What to bind | Limits and behavior |
| --- | --- | --- |
| `galaxy.placement/1` · `placement` | Match `item`, the player-house parent and the exact `cell` name. Approve a rotation-invariant fixture and an ordered list of distinct whole-degree yaw angles. | The existing item costs one unit and retains its native packing path. The homeowner confirms the next approved heading. Read the resulting yaw back in whole degrees. Check symmetric clearance for all orientations before publication. This operation never translates furniture or adds a room charge. |
| `galaxy.interaction/1` · `interaction` | Pin `provider`, a stable `action`, the set-power verb, a localized `label`, one source state, the other state as `transition`, owner-only parameters and a nonnegative millisecond cooldown. | Check the server’s current on condition and last switch revision again at confirmation. Reversing the switch changes the same revision. A pending switch record requires reconciliation. |
| `galaxy.exhibit/1` · `exhibit` | Bind a stationary resident hologram’s `display` template, exact `model` appearance and two or more native quality variants. Use the projection slot, fixed origin, native visibility and zero attachments. | Only the homeowner can cycle an existing, invulnerable, uncontrolled display. The actor must have no inventory contents or conflicting owner. Its installed model stays fixed. This operation never copies a player’s outfit or creates an actor. |
| `galaxy.hireling/1` · `hireling` | Use the installed NPC’s decimal network ID in `contract`, a greeter role, approved NPC templates in `appearances`, one existing staff position, a localized `greeting` and disabled trade. | Verify the NPC belongs to the venue owner. Send the line privately on request once per active character binding. The existing actor consumes its normal staffing allowance. This method cannot hire additional staff or handle sales. |
| `galaxy.transit/1` · `transit` | Reserve a `route`, distinct decimal object IDs for `origin` and `destination`, and the approved release sequence in `deployment`. Supply the exact arrival cell and local coordinates as `cell@x,y,z` in metres. | For one owner, free of charge with zero cooldown, require both installed markers, the same cell, a visible nonblocking arrival point and room for the actor. Only the departure must be in terminal range. Require an upright, mobile character and compare the destination to the surveyed point before requesting the move. Verify the resulting cell and coordinates. A rejected preflight leaves the player at the origin. |
| `galaxy.facility/1` · `facility` | Bind the storage template in `facility`, decimal building ID in `structure`, exact `cell`, owner access, positive integer capacity in native volume units and the permitted `contents` templates. Use no modifiers and allow withdrawal on retirement. | The deposit window is two whole-second UTC timestamps separated by a slash, opening inclusive and closing exclusive. Check both the approved limit and live free volume. Restrict deposits to loose eligible items from the owner’s direct inventory. The engine commits the transfer. |

Use fully qualified server template names beginning with `object/` and ending in `.iff`. Localized keys use `table:key`. Verify each key in the required locales before approving a release. Keep network IDs as decimal strings to preserve exact digits.

## Cabinet, guest rights and consent

These methods belong to `script.library.outpost_items_sessions`. One station holds one live interaction. Select the station to review a choice, then confirm or decline on the server-issued page. The server checks the actual page ID, actor, provider, current room, release, action and state revision. Unload, removal or transfer of the station ends any remaining session. Session clocks and offer deadlines belong to the server. A delayed timer identifies the particular session and its deadline. The next live check retires a seat or offer that has lost its participants, access or revision.

- **Galactic Tiles** uses `galaxy.activity/1` and `activity`. Bind a dedicated `station` template, native Mahjong, a positive millisecond duration, one participant, free admission, leave-or-expire, local-only scoring and no reward. The cabinet must have no stock high-score handler. Select it again to release the seat early. The client’s score has no effect on awards or standings.
- **Borrow a switch** uses `galaxy.custody/1` and `custody`. Set a policy key and revision, the exact fixture’s decimal ID in `subject`, one activate right, no transfer, an integer lifetime in milliseconds, owner recall and revocation on unload. A listed guest asks for use. The owner can decline, approve or revoke an unused right. The guest confirms the activation separately. The original deadline applies throughout. The guest never receives the object.
- **Preview Dazzle privately** uses `galaxy.consent/1` and `consent`. Pin the policy, revision, private-dazzle purpose, participant-only audience, same-room context, validity in milliseconds and withdrawal until playback. A guest asks the owner to offer the cue. After the owner agrees, the guest sees a separate final choice. Either party can cancel before playback. One approval sends the native effect to an explicit one-player recipient array. The cue creates no lasting consent or performance credit.

For both two-person actions the owner and guest must be present, visible to each other, on foot and outside combat. The guest must be explicitly admitted to the property. The named request discloses the guest’s name to the owner. Both see the revision and that there is no charge. Declining leaves the action unperformed. Old replies cannot approve a replacement invitation.

## Recover an interrupted action

- **Quest benefit.** The key is `outpost.items.questBenefit.q` plus the native quest CRC in hexadecimal. Its value starts with `pending.` or `issued.` and ends with the reviewed entry fingerprint. An issued record settles this character’s claim across releases. A pending or malformed record blocks automatic replay. Use the recorded fingerprint to recover the original rule from the retained release and reconcile against the character’s saved effect and authoritative award history. Expiry or removal alone cannot prove that delivery failed.
- **Household switch.** `outpost.items.powerTime` normally contains the last confirmed server time in milliseconds since the Unix epoch. During an edit it records `pending.<fingerprint>.<previousTime>.<attemptTime>.<on-or-off>`. Block new edits while this value remains pending. Inspect the actual native condition and retained rule before reconciling the timestamp. Never reuse a consumed guest approval.
- **Seat or invitation.** A local script record grants no persistent right. A callback for a different session, page or guest cannot settle this offer. A transfer, an unload or an uncertain response calls for a fresh request. Do not restore these records from a backup.

These records support investigation while normal game persistence remains in force. They do not supply a cross-object transaction or prove that an unsaved mutation survived a process crash.

## Verify and retire

Before opening a binding, record the approved build pair, role, entry fingerprint and prior state. Confirm the actual effect on the intended server and in both supported client modes. Record the actor alias, UTC time, action, observable response, resulting state and cleanup. A successful compilation, dialog or menu alone proves no game result.

- Compare the actual quest slot before and after a qualifying completion. On reconnect, establish that an already credited character gained nothing further. For a four-piece recognition, reconcile all four original instance IDs and the one slot. Review uncertain grants before retrying.
- Change the fixture’s state before answering an older page. Verify the old answer has no effect. Move the arrival marker before departure and confirm the actor stays put. Verify the owner can still recover existing contents after deposits close.
- With a second authorized character, contest a seat, revoke an invitation, decline the final cue and move out of range. Confirm that no remaining request can activate the previous right. Verify the private cue with the participant and a nearby observer.
- Close new requests before changing installations. Drain seats and rights, retain earned bits and pending benefit records, reconcile stored property and remove or replace the old pins. Keep the prior state reader until every dependent record is accounted for.
