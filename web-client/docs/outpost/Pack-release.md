# Register a decoration pack

Use this route to add **new, inert furniture** to a galaxy. It connects each master item to a native template pair, two English string keys and the player files that display it. An operator still chooses how players obtain it. Registration grants no items and adds no scripts, entitlement, vendor or loot rate.

## From the creator to the operator

1. Save the item list from [Decoration packs](Decoration-editor.md). Choose a durable local ID for each item. A name change can keep the same ID.
2. Use [the pack CLI](Packs.md) to draft the declaration against the operator's clean source inventory. Give the operator the declaration, creator credit and terms. A declared issuer identifies a namespace. Confirm authorship with the publisher separately.
3. Review every appearance, tier and dependency. Keep all packs in the proposed release together, including unchanged packs that should stay installed. Resolve removals against the previous signed galaxy release.

The project limit is 128 entries across the whole galaxy. Each item consumes four entries and each pack consumes one more. A single pack can contain 31 items when there is room. Give each project a distinct ID. Several items can share the same artwork.

## Create the working files

Run these Bash commands in `web-client` with Node.js 24 or later. Set `WORK` to an existing private folder outside any checkout, game or public directory. Set `DSRC` to a clean base containing `sku.0` and the reviewed interface readers. Set `CLIENT` to an expanded client staging tree with the original English `static_item_n.stf` and `static_item_d.stf`. Preserve the unmodified base for later releases.

Use the declaration and actual creator credit. For multiple packs repeat `--pack` and `--credit` in the same order. Set `PROJECT` to the project ID in the declaration. Set `PUBLIC_KEY` to the galaxy authority's trusted Ed25519 public key.

```sh
ops=(node outpost/studio/operations.mjs)
draft="$WORK/decoration-draft"
packs=(--pack "$DECLARATION")
credits=(--credit "$CREDIT")
prior=()
history=()
# For an upgrade, enable both lines and use the complete signed previous approval.
# history=(--previous "$LAST_APPROVAL")
# prior=("${history[@]}" --public-key "$PUBLIC_KEY")
"${ops[@]}" import-pack --dsrc "$DSRC" --client "$CLIENT" \
  "${packs[@]}" "${credits[@]}" "${prior[@]}" --out "$draft"
```

| Output | What to review |
| --- | --- |
| `pack-<project>.project.json` | Four entries per item and a file requirement for the project. Keep the generated names and credit. |
| `bindings.json` | The declaration digests and the absence of substitution tokens. |
| `policy.draft.json` | The master baseline, template roles, string numbers and remaining operator decisions. |
| `inventory.json` | Source identities, native object names, compilation inputs, player file lists and outstanding decisions. |
| `build-source/dsrc/` | Private build copy of the merged item master and both TPF roles. Keep the original game data inside the operator's build environment. |
| `pack-<project>.paths.json` | The virtual player names to inspect for this pack. |

The generator checks the reviewed furniture inheritance, the exact declaration, the master table, the installed text and the previous approval. A text ID stays attached to its original entry across changes. The two English tables have separate number sequences. Never copy one counter to the other or reassign a retired ID.

## Compile before pinning

1. Overlay `build-source/dsrc/` on a private compiler checkout of the same revision. Review the appended rows and generated TPF sources. Compile the merged `master_item.tab` with the game's data table compiler and both template roles with its object template compiler. Keep `DSRC` clean. Emission independently reconstructs the sources from the declaration and original inputs.
2. Rebuild both native `misc/object_template_crc_string_table.iff` files using the complete corresponding object lists. Retain existing registrations. The player registry must resolve each shared template. The host registry must resolve both halves.
3. Put the compiled shared IFFs, their stock APT appearances and the rebuilt player registry at their effective virtual paths under `CLIENT`. Leave both original English dictionaries in this tree. The release writer computes their final bytes for the entire collection.
4. Set `HOST_FILES` to a separate expanded host build root containing `datatables/`, `object/` and `misc/`. Include `datatables/item/master_item/master_item.iff`, the server and shared IFFs and the host registry. The shared leaves must match the player's copies byte for byte.

The review compares every compiled item row and all 13 runtime fields in order, including existing items. Three comment columns stay in the source. Missing trailing cells use native defaults. The legacy `rare_loot_chest_quality_1` record has a text label in its last integer field. The checker accepts that exact spelling only where the compiler stores zero and records the count. Source bytes are preserved.

The review reads the two actual CRC tables, checks engine lookup order and resolves every required template. It checks each compiled leaf's class layout, inherited furniture parent, shared path, English keys and appearance. A compiler that changes a fixed field requires a layout review. Neither the build trees nor the compiled game files are part of the generated source overlay.

## Finish the operator policy

Open the generated projects together in the [release editor](Release-editor.md). Load `bindings.json`, then `policy.draft.json`. Set the approved galaxy, release ID, client build hashes, SKU numbers and any required Web Client capabilities. Use an empty list for capabilities only when no extra capability is required. Leave `members` and `requiredRootSha256` blank for each pack. Use **Save draft** and set `DRAFT_POLICY` to the saved file. Keep the original generated input files.

```sh
projects=(--project "$draft/pack-$PROJECT.project.json")
common=("${projects[@]}" --bindings "$draft/bindings.json" \
  --public-key "$PUBLIC_KEY" "${history[@]}")
"${ops[@]}" pin-packs "${common[@]}" --policy "$DRAFT_POLICY" \
  --dsrc "$DSRC" --client "$CLIENT" "${packs[@]}" --out "$WORK/policy.json"
inputs=("${common[@]}" --dsrc "$DSRC" --client "$CLIENT" \
  "${packs[@]}" --host-files "$HOST_FILES")
"${ops[@]}" changes "${inputs[@]}" --policy "$WORK/policy.json" \
  --out "$WORK/decisions.json"
```

Add every generated project to `projects` for a multi-pack release. To combine additional project types, create a fresh binding and policy **for the combined project set** following [the release procedure](Operations.md). Transfer only the reviewed fields into the corresponding entries. Keep the combined document digests. Include the same declaration and host flags during review, authorization and emission.

`pin-packs` measures expanded player files and projects the edited dictionaries. It refuses to replace different populated pins. Review an old pin before clearing it to `null`. For an independent inventory use `members --client "$CLIENT" --paths "$draft/pack-$PROJECT.paths.json" "${common[@]}" --policy "$WORK/policy.json"`. Review the hashes and required build selection together.

Each pack includes its own complete required list. The release combines identical stock appearance and dictionary pins once. Conflicting bytes at a shared path block approval. For older releases, the planner recognizes a retired claim for a shared dictionary, registry or listed stock appearance by its exact file identity. It preserves ownership of individual keys, numeric slots and templates. If an existing ship kit pins a different object registry, reconciling its reviewed input is a separate prerequisite. Preserve the stronger check. Never drop a required pin to force a merge.

## Review and install

Complete the migration and rollback fields in `decisions.json`. Include affected existing items, building contents, inventories and saved references in that decision. Follow **Resolve the release as a whole** and **Sign, emit and inspect** in [Release a galaxy project](Operations.md), keeping the `inputs` array above. Save a verified recovery set. Build the approved item table and readers from the emitted and installed source. Use the final expanded player files, including the emitted English dictionaries, for the following check.

```sh
"${ops[@]}" verify "${check[@]}" --dsrc "$INSTALLED_DSRC" \
  --client "$INSTALLED_CLIENT" --player-root "$EXPANDED_PLAYER" \
  --host-files "$INSTALLED_HOST"
```

Check the reported counts. `--player-root` covers all mandatory player files in the release. `--host-files` covers the compiled item master, decoration pairs and host registry. The normal gateway and native admission checks still examine the winning files on the actual player's machine.

## Removing furniture

Before removing an item, settle what happens to placed copies, player inventories, saved references and pending rewards. Keep a recovery copy. Review the removal against the previous signed release. For the last project use [Remove the last project](Operations.md). Rebuild both trees and both CRC registries without the withdrawn entries. Restore the original dictionaries and master when no other changes remain.

Run the same `verify` command with both expanded roots, even when the last pack is gone. `retiredPlayerItemsChecked` and `retiredHostItemsChecked` count items separately. The verifier checks for leftover compiled objects, reserved CRCs, both English keys, and master rows. With `--dsrc` it also compares the host master to the installed source. It reports mismatches without deleting anything. These checks cover only the expanded roots supplied. Review other archive layers and saved world objects separately.

## In the galaxy

After operator installation, verify a real item obtained through the intended server action. Confirm its name, examine text, appearance, placement, persistence after reconnect and cleanup. Record the build, character, time and server response. A source build or matching file digest alone cannot establish those results.
