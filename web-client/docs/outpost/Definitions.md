# Galaxy definitions

Open **Modding tools → Galaxy projects** or go to [Galaxy definitions](#definitions). If you already opened a creator project through [Open a shared setup](#open), choose **Check in Galaxy projects**. Both paths use the same project checks and ask before replacing unsaved changes. Work stays in this tab. Use **Download JSON** to keep a copy. The editor cannot deploy a release, change a player’s state or award items.

## Choose a type

Search by name, field, unit, table path or method. Each card shows an installed action and the operation that handles it. A **Source writer** prepares files or release data. A **Server operation** names a method for the galaxy to call once integrated. Follow the units and limits beside the fields. **Implementation guide** describes the current binding. **Design** describes the wider interface goals.

An entry with **Name only** requests review of an operation whose other values come from another role. For example, a request for matching client files leaves the file list and supported builds with the operator. **Outside this file** separates maintainer bindings, galaxy policy and live checks.

## Declare one feature

Open a decision in [Galaxy extensions](Extensions.md). Choose **Declare** to name one feature without granting an unrelated game action. A declaration is available for 54 decisions. It requests only the fields its reader uses. For the other decisions, choose the operation the game will actually invoke. Keep each declaration together with the corresponding private plan when preparing the release. Only the operator supplies the activation settings.

## Choose a reviewed table operation

For a new [decoration pack](Packs.md), open the project from `operations.mjs import-pack`. Keep the generated `item_op_` key, `insert` operation and single `archetype=` assignment. Revise the original pack and repeat the import for changes.

Only `item/master_item/master_item#name` accepts decoration inserts. The maintainer supplies `pack=` followed by the reviewed declaration’s canonical SHA-256. The operator binds `server` and the original master table’s SHA-256. The pack supplies the reviewed item data. Arbitrary columns and scripts are unavailable.

For an existing row, use `update`.

1. Choose **Edit a reviewed data row** or open `#definitions/new/galaxy.table/1`. Give the entry a stable name and select `update` under **Operation**. The writer is `prepareTable`.
2. Choose a **Reference layout** to see its native sheet, build role, first column and editable fields. This tab-only hint never changes the operation or other values. **Check all matching layouts** checks layouts for the selected operation.
3. Copy the exact first-column value from the existing row into **Key**. Include the entire path for a file key.
4. Select a column button to add its name and `=` to **Fields**. Enter the value after the equals sign. Use one assignment per line. Only include columns that change. Selecting the same button again takes you to its existing value.
5. Choose **Check entry**. A price edit may fit several TCG vendor sheets. Identify the intended series for the operator even when the entry passes.

For a TCG price choose the exact vendor sheet from `item/vendor/tcg1_vendor#item` through `item/vendor/tcg9_vendor#item`. Use an existing credit-only listing. **Key** is its exact master item name. **Fields** takes one `cash=` assignment with a whole credit price from 1 to 2147483647. The item, token and script stay fixed.

The operator binds the sheet and build role, then pins the SHA-256 of the **entire original .tab file** in `before`, including its line endings. For a TCG listing the maintainer supplies `master_item=` followed by the SHA-256 of the original server `item/master_item/master_item.tab`. Review still needs to locate the row, merge edits and confirm the actual charge on both existing and fresh vendors. See [Reviewed game tables](Table-api.md).

## Continue a Razor Crest import

Use **Open JSON** to select `project.json` from the `import-pair` output. Keep `bindings.json`, `policy.draft.json`, `provenance.json` and `LICENSE` alongside the original release for separate review. Opening a document does not authenticate the original files or check their receipt.

- **ship** opens the `outpost_world.canBoard` proposal. Copy the exact chassis name from `datatables/ship/shiptype.iff`. Keep `datatables/ship_interiors/` followed by that name and `.iff` as the interior ID. The operator supplies hull identity, certification and boarding policy.
- **Fittings** defaults to one bare line `stock` in the new import, stored as `["stock"]`. The deed clears all 11 donor components. The pilot fits the ship and needs a working engine and reactor before flight. For a fixed build, remove `stock` and enter one `slot:component` per line. Use `empty` for a vacant slot. The fixed list must bind installed components for both `engine` and `reactor`.
- **Stations** uses one `role:cell` line per role. Keep the imported `pilot` and `terminal` assignments. They can share a cabin. Each needs its own active row in that cell. Other interiors can include `operations` and consecutively numbered turrets beginning at `turret1`. See [Ships and vehicles](Travel-api.md).
- **files** requests `prepareAssets`. Its creator values are empty. The operator supplies release pins through a separate policy document.

Preserve the Old Flurry Development Team credit and noncommercial license. Keep entry names stable so the operator can match the companion records. The editor retains the imported version until you change it. Agree on a new version for a revised release. Review any edits against the paired resources and regenerate affected bindings and policy before use.

## Build a conversation with translated lines

1. Choose a stable **Project ID**, a three-part **Version** and a public **Credit**. Keep the project ID when revising the same proposal.
2. Search for **Add a translated string**. Name the entry, then enter the approved table, locale, symbolic key and actual translation for the opening line. Keep the source message’s substitutions intact.
3. Choose **Check entry**. Add separate entries for the replies and closing lines you need. Use a distinct entry name for each translation. The symbolic key can stay the same across languages.
4. Choose **Offer a guarded interview**. Use the intended speaker template, conversation key and revision. Reference the opening line and each reply by its table and key. Keep guards and closing lines in the same order as their replies.
5. Open **Outside this file** for the remaining checks. Ask the operator to confirm key ownership and numeric string IDs. The maintainer checks the source messages and substitutions. A galaxy still needs the matching resources, server support and a reviewed release.
6. Select **Download JSON**. Keep the downloaded file and give a copy to the operator through your normal review process.

The editor does not allocate string IDs or link a conversation to a character. A valid project can still contain a reference to a missing line, an unavailable speaker or a conflicting entry in another project.

## Enter exact values

- The entry name identifies one definition within this project. Keep it stable across revisions. Choose another name when adding a different entry.
- Follow the format beside each control. The editor fills fixed choices automatically. Keep a server network ID as positive decimal text, including in JSON.
- Use one value per line for a list. Keep the displayed order and avoid blank lines. An empty optional list stays empty. Press a choice button to append a permitted value.
- Use registered references from the target galaxy. Ask for the intended public selector if you lack one. The server checks each reference and decides who can act or receive an award.
- Keep signing keys, credentials, server policy and player records out of the file.

### Places and phases

| Field | Value and owner |
| --- | --- |
| Region `bounds` and structure `footprint` | Enter west, south, east, north on four lines in whole scene centimetres. East must exceed west, and north must exceed south at game precision. |
| Region or terrain `access` | The operator supplies `name:x:z` in whole scene centimetres. A region includes its west and south edges and excludes its east and north edges. |
| Landmark `position` | Enter `x,y,z` in world metres. Match the installed landmark. |
| Transit `arrival` | The operator copies `cell@x,y,z` from the destination marker in local metres. The route stays in one room. |

For a region, include an object or spawn. The operator binds the scene and phase. Regions in the same scene and phase can touch but cannot overlap. A directory needs a public region and a named access point. A planetary calendar separately uses one `phase:lighting` per declared phase and optional `phase:front` entries. The operator binds the phase durations, surfaces and service hours. The server checks the active phase again when a player confirms an action.

### Clocks and IDs

| Field | Accepted format |
| --- | --- |
| Event and race `window` | Enter `start/end` as positive Unix seconds in UTC. The start is inclusive and the later end is exclusive, up to 2147483647. Check the UTC readout below the field. Operators use the same format for faction, ballot and reservation windows. |
| Facility `schedule` | The operator supplies two whole-second UTC timestamps in `YYYY-MM-DDTHH:mm:ssZ` form separated by `/`. The closing time is exclusive. |
| Calendar `dayLength` and `calendar` | The operator enters milliseconds in multiples of 1000. The `phase:milliseconds` entries must total the day length. The server reads the first phase’s `epoch` in Unix milliseconds, aligned to a whole second. |
| Performance `timing` | Enter positive millisecond offsets in increasing order, each divisible by 1000. Match one offset per line of dialogue. |
| Quote expiry, benefit duration, instance reconnect and reservation offer | The operator supplies positive milliseconds in multiples of 1000. A reservation offer must fit its service window. |
| Projectile lifetime, activity duration, custody term and consent validity | The operator supplies positive integer milliseconds. A switch cooldown also accepts zero. An ability cooldown is the installed group key. |
| Resource `epoch` | The operator supplies the resource type’s network ID as decimal text. |

### Saved rules and signatures

Choose `galaxy.rules/1` and give the request a name. The maintainer copies the installed behavior, source SHA-256 and complete `name:sha256` dependencies from `operations.mjs inventory`. Use `first` at saved revision 1 and `previous->current` with adjacent revision numbers thereafter. The operator supplies the approval digest for the reviewed procedure. Stateful hosts freeze on mismatches. Only the read-only world directory allows a compatible reader for one previous revision.

The stored revision comes from durable server state. A reviewed placement plan leaves that slot blank for the trusted migration process. Release signing is separate. For required client files, `release-ed25519` identifies the signing method. Read [World and rule bindings](World-api.md) and [Required player files](Required-assets.md) before handoff.

## Review and resume

**Entries** shows which definitions pass the creator checks. Editing any field in a new entry adds it to the project. Choose an entry to resume it or **Remove** to take it out. **Undo removal** restores the most recent removal while there is space. Opening a different project or starting over clears that undo step.

**Download JSON** checks the whole creator document, including unique entry names. A project has 1 to 128 entries and fits within 2 MiB. The file uses `outpost-definitions/1`. It contains the project ID, version, public credit and an ordered list of entries. Each entry records its name, interface ID and creator values.

Use **Open JSON** to continue from a downloaded definition project. When an entry fails the file check, correct the indicated entry in the source file and reopen it. The draft stays in the tab. The editor asks before replacing unsaved changes. A link to a new definition opens a form and returns the address to `#definitions`. Browser Back can recover the selected entry within the same tab. Finish and confirm the download before reloading or closing the tab.

A successful download confirms only the creator document checks. Maintainer bindings, operator policy, cross-entry checks and live acceptance still need separate review.
