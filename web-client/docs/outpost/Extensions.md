# Add a galaxy extension

Use **Galaxy extensions** to choose a rule and configure the part of the game that owns it. A creator names the feature and its required data in a project. The galaxy operator controls the policy, placement and installation. A player can use an installed feature through the game's normal controls. Opening the editor makes no changes to a galaxy.

## Start from a decision

1. Search by name, M number or gameplay question. Choose a subject or an entry point to narrow the list.
2. Read the decision, its recovery behavior and the in-game check. Expand the methods to see the required hosts. A method may need an existing service to produce the evidence it consumes.
3. When **Declare** is available, give the feature a stable name in Galaxy projects. Use this path when the mod needs the rule alone. An existing compatible operation can also supply the binding, except for M109. Its two rally commands use locations and require their own declaration. When **Add the operation** appears, configure the real operation and its native dependencies first.
4. Download the project. In [Release editor](Release-editor.md), complete the maintainer and operator documents. Use the completed release in this tab or open all projects, bindings and the unsigned policy together.
5. On the decision page, select the matching project entry. Give each independent record a short permanent scope. Fill in the private settings. Check the fields, add to the plan and download the plan before leaving the computer. If you have several declarations, the plan lists the ones still missing their settings. Use **Save draft** to keep incomplete work.

For **M133**, a breeder wants to resume a missed incubator session. Declare M133, bind its real incubator ID in the private settings and put the resulting enrollment on that station. For **M210**, the operator needs a particular room and furnishing. Use a real placement entry so the server can check the original cell and object before undoing a move.

## Know what you are installing

| Entry point | What the implementation supplies | What still needs an owner |
| --- | --- | --- |
| Player control | A menu, prompt or in-game action on a specified host | Any external event, permission, debit or settlement described for that action |
| In-game inspection | A readout, comparison or local survey | The actual game record or observation and any resulting action |
| Game event | An installed listener for an existing engine event | Correct actor or object placement and the native producer |

Use **Payments** to find the eight decisions that use the bank. Each includes a player action at an enrolled counter. The six newer flows cover bidding, purchase orders, barter, remittance, quest deposits and through tickets. Install both `outpost.ledger.counter` and `outpost.ledger.account` on the same dedicated host. Keep one vault per contract. Each payment needs a fresh confirmation of the current terms. See [Ownership and payments](Ledger.md) for the exact ownership, failure and recovery steps.

## Choose the installed path

| Decision | Where the action begins | What to supply |
| --- | --- | --- |
| M420 and M433 | The pilot changes the wing state or steers | Attach `outpost.motion.flight` once to the ship. Give each rule its own selector. Supply actuator travel times and component lists for M420, or the turn curve and maximum step for M433. |
| M431 | A pilot tracks and fires at a contact | Attach `outpost.motion.cannon`. Select a fixed pilot cannon and enter the measured hardpoint and observation lifetime. |
| M432 | An enrolled station launches a missile | Attach `outpost.motion.seeker`. Supply the weapon index and signed acquisition, sample and range limits. |
| M434 | A pilot chooses **Share wing contact** | Attach `outpost.personal.wingman` to both pilots. Both must still see and be able to engage the selected ship. The recipient accepts a contact without changing their target or firing. |
| M442 | A defender fires at an incoming missile | Attach `outpost.motion.flak` to the defending ship. Identify its station and the separate protected hull. Reserve a different weapon from the cannon. |
| M480 | A player chooses **Survey the local habitat** | Attach `outpost.world.geography_habitat` to the approved outdoor marker. Prepare the five tables and their survey line using the [Geography guide](Geography.md). |

A through ticket also requires the real departure port and seat objects in the placement report. Payment reserves the itinerary. The transit service must still report actual boarding and arrival.

Open a release and use **Needs an external service** to find earlier settings that lack these inputs. M420, M432 and M442 offer **Add flight settings**. Keep the original settings when an existing service provides observations. For M480, add the survey row to opt into an in-world marker. Until the missing inputs are approved, placement withholds the affected host. Never copy an ID from a different world.

The release tool can read an earlier `outpost-feature-review/1` as the predecessor for migration. A new `outpost-feature-review/2` records placement inputs and native components. Review the worksheet before signing. Keep the older release and its original tools for rollback. An old signature cannot authorize a new controller.

The 55 dedicated declarations carry only the approved feature identity and the fields that feature actually reads. Forty need only a name. Fifteen retain the relevant world, organization, command, ship or flight data. The other 31 decisions require a base operation. A declaration authorizes no underlying purchase, quest, travel, effect or grant. It cannot stand in for another feature. Use a new ID and scope when replacing a previously bound operation with a declaration.

### Check a binding before preparing a release

The `features` command lists each decision’s operation family in `owner`. Use `bindings` for the exact project entry types it accepts. For example, the two Officer rally commands belong to the ability family but require the M109 location declaration. Neither can use an ordinary actor-targeted ability.

For payments, the placement report’s `connectionNote` identifies who submits the request. A bank success confirms a debit and queues the credit. Check the destination separately. Where the game supplies only a request or a readout, follow the note to the service that owns the underlying record.

## Pick the field guide

- [Character and camera controls](Personal.md) covers builds, hunting, surveying, furniture, flight contacts and telescopes.
- [Ownership and payments](Ledger.md) covers custody, settlement, crafting, hatching and recovery.
- [Events and permissions](Social.md) covers consent, groups, launches, queues and performances.
- [Vehicles and flight](Motion.md) covers crew, movement, sensors, interceptions and travel.
- [World and travel rules](Geography.md) covers maps, terrain, weather, routes and admissions.

## What stays private

The plan schema is `outpost-feature-plan/1`. Use `entries` for the **entire desired set**, including retained rules. Use `changes` for reviewed migrations and retirements. Leaving an active scope out requests its retirement. Download the predecessor and the migration worksheet before editing a release. Keep project IDs, release sequence, names, policy bytes and activation records together. Never publish player IDs, assignments, private keys, filled policies or generated catalogues with the client.

Each entry has exactly five fields.

| Field | Meaning |
| --- | --- |
| `feature` | The case-sensitive M number |
| `binding` | Full project entry ID of a compatible declaration or operation |
| `scope` | A unique save name of 1–31 lowercase letters, digits or underscores, beginning with a letter |
| `revision` | Start at 1. Use the next number from the worksheet after a change. A previously retired name stays reserved. |
| `configuration` | Exact policy text, including its required header and final LF |

Use plain UTF-8 without a byte-order mark, CR, NUL or unpaired surrogate. The maximum is 128 entries, 96 KiB per policy and 384 KiB of policy text in total. The release has its own size limits. Use the field editor or import a complete text file. If the row editor would change the original text, keep the exact text instead. The editor keeps unfinished fields in memory while you switch views. It never uploads your entries.

## Review a release from source

Use the commands in [Release a galaxy project](Operations.md) to establish the project list, bindings, predecessor, operator policy and signing authority. These examples run from the web client source directory. Use a current Node.js version with JSON import attributes and `import.meta.dirname`. All output paths must be new and private.

```sh
ops=(node outpost/studio/operations.mjs)
"${ops[@]}" features
"${ops[@]}" features --id M133
"${ops[@]}" inventory --dsrc "$DSRC"
"${ops[@]}" extension-schema --out "$WORK/feature-schema.json"
```

The inventory reads source files. Inspect the required methods, selectors, missing dependencies and reader hashes. It cannot establish that the galaxy is running the build.

For the following commands, `approved` contains the base review arguments from the operations guide, including the completed policy and previous signed release where applicable. Add required source and pack inputs there. Set `native` for the server components below or for a world, terrain or transit entry that uses the scene queries. Its path must contain `engine/server/library`.

```sh
native=()
# For a server component use the matching native source.
# native=(--native-source "$SERVER_SRC")
"${ops[@]}" extension-changes "${approved[@]}" "${native[@]}" \
  --extensions "$WORK/plan.json" --out "$WORK/worksheet.json"
```

Keep the proposed revisions and `before` digests. Supply the approved migration ID and rollback ID for each required change. Resolve occupied records, open transactions and pending delivery first. Moving a scope to a different feature, binding or owner is forbidden. A retired identity remains reserved. Save the completed worksheet as `features.json`. Retain that full file for the next release.

```sh
approved+=("${native[@]}" --extensions "$WORK/features.json")
"${ops[@]}" review "${approved[@]}" --out "$WORK/review.json"
```

Continue with the signing, emission and installation commands in the operations guide using those same arguments. Review the exact project, full plan, base and feature migration decisions, native pins and compiled effects before approval. Keep signing keys out of Outpost. Supply the same native source directory when verifying the installed source. A successful source check can identify drift but cannot verify a running process.

## Build and place the matching code

Compile the complete server overlay with the generated `outpost_catalogue.java`, matching bootstrap classes and stock event changes. The supplied empty catalogue enables no rules. Use a cold server start. The Outpost libraries and listeners share a class loader and a single catalogue. Swapping an individual class under a running release can leave old state or references in memory.

- M059 requires the server controller that forwards preview changes to the enrolled designer and both matching image design scripts. The stock preview and the customer’s response must describe the same offer.
- M178 requires both manufacturing sources, the matching factory script and the service board on the same dedicated installation. Cold-load it inactive and empty. Use the signed service volume and set both `outpost.social.board.entry` and `outpost.social.factory.entry` to the same entry ID. Start each job explicitly. Wait for the physical installation to confirm consumption and delivery. See [Factory orders](Social.md) before enabling.
- M109, M210, M377, M403, M405, M424 and M492 use the collision bridge. M218, M466, M476, M477, M478, M480, M483, M495, M496, M498 and M500 also need the terrain reader. The bridge reads the bed and water table together for outdoor travel, world and terrain directories, and vehicle boarding. It checks the occupant’s space for transit. Missing terrain samples stop the operation. A valid elevation of zero is an ordinary measurement. Install the matching `base_class`. The old generic location helper cannot establish clearance on this server revision.
- M095 requires the native container bridge, equipment invalidation hooks and matching `base_class` declaration. Install the native bridge and its Java declaration together even if the feature remains disabled.
- M108 needs both target setters. The combined server patch contains the M095 and M108 changes. The target-only patch handles M108 in isolation. Use the full patch to include equipment, scene geometry and the other native features.
- M420, M431, M432, M433, M434 and M442 require the complete matching native flight sources, including the shared feed and build file. The ship physics and weapon displays require the matching web client. M434 uses the normal pilot menu and message system. Use [Vehicles and flight](Motion.md) and [Personal](Personal.md) for enrollment.
- M480 requires the native survey reader and the exact reviewed table files for a survey marker. Review the emitted tables and compile them into the server’s matching data before placing the marker.
- M453 requires the web camera and page handler in the matching web client build. Earlier clients can display the ordinary countdown without the scoped camera.

Read the placement report after verifying the emitted directory. A declaration has no base script. Install each explicit host and its selectors from the extension placement. Leave automatically created objects to their stock producers. A listener may need a different object ID from the object being observed. A service API needs a specific caller and never requests a generic attachment.

For an explicit scope, `outpost.extensions.<scope>.entry` is the full generated extension ID and `outpost.extensions.<scope>.pin` is its fingerprint. A selector names that entry. Where the original operation is used, keep its own pins too. Review the exact locations in the report. Never attach a script by copying another object's pin.

Reserve menu numbers on each actual host. Reuse across different objects is normal. Check other installed scripts and existing terminal roles before sharing an object. Separate roles if a menu, controller or physical resource is already in use. M178, M214, M237 and M397 require mutually exclusive reservation hosts. Only the launch service needs the dedicated civic launch terminal.

## Check the result in the game

Connect the actual client to the approved test galaxy. Confirm the running build and character in the world. Exercise the named control or real producer and compare the authoritative result with the decision. Repeat the relevant invalidation case, such as moving an item, losing a target, withdrawing consent or changing a listing. Reopen any persistent state and confirm that interruption cannot charge twice, duplicate an object or restore an obsolete permission.

Record the build, character alias, time, action, server result and cleanup. Keep unavailable paths unverified. Stop new work on an affected host if a receipt remains unsettled. Reconcile against the actual object, station or account. Use the approved recovery procedure and advance the signed sequence. An older signature by itself cannot roll back current world state.
