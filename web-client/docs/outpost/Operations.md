# Release a galaxy project

A creator sends one JSON project. The maintainer checks its native dependencies. The galaxy operator chooses the release, targets and permissions. A player receives only the required client package and public verification material. Keep the server review, object IDs, installation plan and private keys with the operator.

The server ships with an empty catalogue. On first installation or when upgrading the interface code, recompile both `outpost_release` and `outpost_catalogue` together. Keep the matching classes in one build. The reader accesses the release identity through methods so that an old sequence number cannot be compiled into a new installation. A definition takes effect only after a reviewed source build, an installation and the appropriate in-world action. This tool never edits a checkout, opens a database, joins a galaxy, attaches a script or starts a deployment.

To fill in the settings by hand, open the local [Release editor](Release-editor.md). It reads the same projects as the command line. It only produces unsigned proposals. Retain every original project file for the source review.

## Releases with extensions

For world, terrain and transit entries using the new scene queries, include `--native-source "$SERVER_SRC"` in the common review and emission arguments. Also include it alongside `--dsrc` during installation verification. Confirm the required server files in [Galaxy extensions](Extensions.md).

If your project includes a feature declaration or your previous approval has active extensions, follow [Galaxy extensions](Extensions.md) before the review step. Include the complete extension set in review, authorization and emission. Bind the approved native source where required. Keep the script loader, bootstrap and generated catalogue from the same cold build. The ordinary placement of a base operation can change when a dedicated control owns the host. Use the combined placement report.

## Choose a starting point

| Goal | Start here |
| --- | --- |
| Make a personal change in the Web Client | [Client adapters](Client-adapters.md) and [resource settings](Resource-settings.md) |
| Author a server project | Open **Modding tools → Galaxy projects** and follow [the editor guide](Definitions.md). |
| Add a new decoration collection | [Build an item list](Decoration-editor.md) and [register the pack](Pack-release.md) |
| Change supported fields on an existing vendor or beast row | [Reviewed table layouts](Table-api.md) |
| Install a household or quest reward | [Items and venue services](Items-api.md) |
| Add a city service, collection, battle or story | [Galaxy systems](Systems-api.md) |
| Bind a ship or vehicle | [Travel](Travel-api.md) |
| Add a map, saved rule or flight envelope | [World interfaces](World-api.md) |
| Require specific files on the player's machine | [Client file admission](Required-assets.md) |

Run the following commands from `web-client` with Node.js 24 or later. Shell examples use Bash arrays to preserve paths with spaces. Supply real paths in the named variables. Use an existing private directory for `WORK`, outside the source trees and any web root. Every destination must be new. Keep copies of the exact approved inputs with the release.

## 1. Identify the actual server and targets

`DSRC` is the directory containing `sku.0`. It needs the matching Outpost server sources, including the stock integration points. `CLIENT` is a clean unpacked client source directory containing the virtual resource paths. It is necessary for string or furniture work. Use the same clean base for repeat builds. The previous signed review carries the lineage.

```sh
ops=(node outpost/studio/operations.mjs)
"${ops[@]}" list
"${ops[@]}" inventory --dsrc "$DSRC" --out "$WORK/readers.json"
"${ops[@]}" describe --id galaxy.ship/1
"${ops[@]}" schema --out "$WORK/project.schema.json"
```

Check `declared`, `binding`, `classes` and `missing` in the inventory. The tool traces expected source declarations, references and selected stock calls. It also computes source and dependency digests for the three saved-state bindings. A missing standard route sets exit status 2. For a dedicated launch reservation also require `launch.binding`. That separate inventory traces both inherited handoffs and the stock boarding gate. A normal volume reservation stays independent of the launch handler. Reading a source declaration cannot establish that a server runs it. Review the actual source changes and compiled installation.

## 2. Get the creator document

Use the editor's download, or derive a project from an existing prepared [Old Flurry package](Galaxy-files.md). For that importer, `PAIR` must contain both original directories. Use the SHA-256 of `host/receipt.json` retained independently at preparation, and check it against a trusted copy.

```sh
"${ops[@]}" import-pair --paired "$PAIR" --receipt-sha256 "$RECEIPT_SHA256" --out "$WORK/ship"
```

The importer checks the paired release, shared certification, server hull link, ship type, active chair and terminal rows, native slot names and every stored TRE member. It records the donor components in provenance and keeps the actual station roles, including a shared bridge. The ship definition uses the game's normal refitting rules because deed redemption removes the original fittings. `project.json` opens in the editor. `bindings.json` and `policy.draft.json` are separate private documents. The draft starts at sequence 1 and suggests the owner-only pilot policy. Confirm that choice and fill the release IDs, exact build digests and SKU list. For an upgrade generate a fresh policy with `--previous` and carry forward the relevant fields. Changes to the creator file require fresh forms.

If the merged Java files are already available, add `--dsrc "$DSRC"` to `import-pair` to write `host-source.json`. This unsigned inventory checks the four merged Java files and the deed against the original ship sources. It cannot inspect database registration, compiled seat support or running game data.\n\nKeep the approved pair available through source review, authorization, emission and installed verification. Merge the reviewed source changes and the deed into the development checkout before capturing its inventory. For this kit use `--paired` and `--receipt-sha256` as shown below. The compiler checks the ship and player requirements against that exact release and binds its host receipt and merged Java sources into the signed review. Repeat the check against the installed source before compilation. Verification of a signature or of a generated folder alone leaves the paired installation unchecked.

The imported metadata cannot install a ship. Retain the original Old Flurry Development Team credit and noncommercial license. Players need the matching client files even on an existing server. Home operators also need the server and shared files, the original integration instructions and any reviewed installation changes for their build. The importer never executes bundled code.

## 3. Divide the decisions

Set `PROJECT` to the creator file. Repeat `--project FILE` for every independent project in a collection. Choose one version per project and keep each `project.entry` identity stable.

```sh
projects=(--project "$PROJECT")
"${ops[@]}" validate "${projects[@]}"
"${ops[@]}" bindings "${projects[@]}" --out "$WORK/bindings.json"
```

Fill only maintainer fields in `bindings.json`. For each ID consult `describe` for exact types, allowed names, limits, units and the evidence required in the game. The schema describes the creator document. The compiler also checks relationships between fields, file contents, version history and conflicting writes.

Choose the established Ed25519 authority for this galaxy. Keep its private signing key outside the checkout, with a single link and owner-only permissions. Obtain the public key through an independent trusted channel. Preserve the same key across the chain. A change of authority requires a separate trust handover.

```sh
history=()
# For an upgrade use the complete last verified approval instead.
# history=(--previous "$LAST_APPROVAL")
common=("${projects[@]}" --bindings "$WORK/bindings.json" --public-key "$PUBLIC_KEY" "${history[@]}")
"${ops[@]}" policy "${common[@]}" --out "$WORK/policy.json"
```

The operator completes `policy.json`. Use the actual galaxy ID, a unique release name, the generated next sequence and the approved values for each binding. Retain the project and bindings digests. Live identities, balances, combat results, dialog choices and current time never come from a creator document.

### Pin a string table that this release also changes

Complete the policy header and string entries first. For a mandatory file, use its bytes **after** applying the proposed translations. Set `STRING_PATH` to the exact virtual name from your project. The following calculation uses the original client files and the same string writer as the release. Include the previous signed review for an upgrade so retired numeric positions stay reserved.

```sh
"${ops[@]}" members --client "$CLIENT" --path "$STRING_PATH" \
  "${common[@]}" --policy "$WORK/policy.json" --out "$WORK/member-list.json"
```

Include a separate `--path` for every other file in this requirement. The command calculates modified string tables in memory and reads unchanged files from the client. Copy `members` and `requiredRootSha256` into the corresponding policy entry. Recompute them if the language, text, baseline or membership changes. The full source review checks the generated bytes again.

### Pin and inspect new furniture

Use [Register a decoration pack](Pack-release.md) for the complete sequence. Carry the original declarations and the matching compiled host tree into every review, authorization and emission. Use `pin-packs` with all declarations to fill the player file lists after compiling. Several projects can request the same approved stock appearance, English static item dictionary or object registry if their expanded sizes and digests agree. Each new template keeps one exclusive writer.

## 4. Resolve the release as a whole

```sh
packs=()
# For registered furniture include every declaration and its compiled host tree.
# packs=(--pack "$DECLARATION" --host-files "$HOST_FILES")
pair=()
# When the release includes the registered Old Flurry kit, use its reviewed receipt.
# pair=(--paired "$PAIR" --receipt-sha256 "$RECEIPT_SHA256")
inputs=("${common[@]}" --dsrc "$DSRC" --client "$CLIENT" "${pair[@]}" "${packs[@]}")
"${ops[@]}" changes "${inputs[@]}" --policy "$WORK/policy.json" --out "$WORK/decisions.json"
```

Omit `--client` where there are no unpacked inputs. Inspect every proposed change. Provide a reviewed migration ID and rollback ID for each changed or removed entry in `decisions.json`. Those IDs identify procedures owned by the operator. No downloaded migration runs. A label-only version bump preserves a binding with identical values, method, reader sources and write identities.

Each server entry includes a `readerSha256` for its caller, implementation and referenced Outpost libraries. A change in one of these files changes that entry's fingerprint, including changes to a shared file. Reconcile persistent records and replace the corresponding host pins. Review `readerChanges` for every added, modified or removed source path. The generated catalogue has its own digest. Rebuilding that file alone leaves unrelated entry fingerprints in place. These are source checks. Review any external engine and data dependencies separately.

- Resolve collisions by changing the project or its intended target. Load order cannot decide who owns a collection slot, physical reservation, numeric string ID or terrain tile.
- Retired entry IDs remain reserved. The last released version of a project survives removal. Rebuilding strings skips only the retired numeric slots for the same table and locale. A removed write remains protected against another owner. Do not begin a new history to work around either check.
- Source changes must advance the project version when the creator document changes. Use a clean baseline and include every required project for each complete release.
- Intersect the sets of allowed client builds. The union of required resources, SKU bits and capabilities must work on that build.

For unpacked resources, `members` takes one `--path` per exact virtual name and emits the sorted member digest. The [build inventory](Surface.md) supplies `buildSha256` for a particular loader and module. Neither action authorizes a build. Review which builds actually belong in the policy.

```sh
approved=("${inputs[@]}" --policy "$WORK/decisions.json")
"${ops[@]}" review "${approved[@]}" --out "$WORK/review.json"
```

Read the exact file before approving. Compare its reported SHA-256, file inventory, input digests, issuer, project identities, effective values, bindings, migrations, retired writes and public client requirements. The compact review is UTF-8 with sorted object keys and no trailing newline. Its SHA-256 covers the review bytes. The separate release root identifies the deployment inside the generated Java source. Keep both.

## 5. Sign, emit and inspect

These steps belong to the galaxy operator. Set `REVIEW_SHA256` from the independently reviewed bytes. Each operation rebuilds its inputs. A source or policy change requires a fresh review.

```sh
"${ops[@]}" authorize "${approved[@]}" --expected "$REVIEW_SHA256" \
  --private-key "$PRIVATE_KEY" --out "$WORK/approved.json"
"${ops[@]}" emit "${approved[@]}" --signed "$WORK/approved.json" --out "$WORK/release"
check=(--signed "$WORK/approved.json" --public-key "$PUBLIC_KEY" --folder "$WORK/release")
"${ops[@]}" verify "${check[@]}"
"${ops[@]}" placement "${check[@]}" --out "$WORK/installation.json"
```

Verify the entire directory. A missing or additional file, unexpected directory, link or changed byte invalidates the result. Ignore any interrupted directory and choose a new output. Signature-only verification cannot establish that the directory is complete.

| Output | Intended use |
| --- | --- |
| `dsrc/…/library/outpost_catalogue.java` | Compile with the verified server sources. The runtime serves only the approved entries. |
| Optional `dsrc/…/*.tab` and `*.tpf` | Review the exact data differences. Compile the relevant server and shared sources with the game's normal toolchain. |
| Optional `client/string/…/*.stf` | Include the reviewed string tables in the matching player package. |
| `approval.json` | Preserve privately with the previous release, signing authority and recovery plan. |
| Optional `player/requirements.json` | Provide to clients together with the required files. Bind to a known endpoint through [verified enrollment](Required-assets.md). |
| `installation.json` outside the release | Identifies script classes and exact entry and fingerprint pairs. Follow each guide to select the correct object and companion values. |

After applying the approved overlays to a clean build tree, run the following check before compilation. Include `--client` when the release reads or writes string files. This compares the reader inventory, generated files and unchanged inputs with the signed review. It rechecks linked tables and lookup strings, even when nothing was written to those files. For furniture it also checks the source templates, approved item mapping and occupied template names against the base, excluding the signed additions. Remove obsolete overlays during preparation. Other external files and compiled artifacts require their own review.

```sh
"${ops[@]}" verify "${check[@]}" --dsrc "$INSTALLED_DSRC" --client "$INSTALLED_CLIENT" "${pair[@]}"
```

A faction check on the supplied terminal needs one of the listed quest bindings on that same host. Choose one approved service and set `outpost.systems.service`. A rule lists compatible service entries and separates attachable behavior from library dependencies. Use the host script with one of its service bindings. An entry with no applicable service remains uninstalled.

For a server-sweep trajectory a native caller is required. The stock targeted missile handler accepts only the stock-arrival profile. For a saved-state rule the placement plan leaves the saved revision blank. Read it from durable state after an approved migration. Entering the target version by default would defeat the check.

### Verify compiled resources

Add `--player-root "$EXPANDED_PLAYER"` to `verify` to inspect every mandatory expanded file for this release. Use the final merged tree. For registered decoration packs add `--host-files "$INSTALLED_HOST"` to compare the compiled item master, host registry and compiled server and shared leaves with their signed inputs. Review the separate player and host file counts. These checks complement the actual gateway and game checks.

## Remove the last project

Retiring a generated table or string file requires its earlier clean bytes. A newly created file must be absent. The next signed review lists the affected paths in `withdrawn` and retains their input hashes or expected absence. These paths stay protected until another approved output takes their place. The compiler and installed-source check both read those inputs. Include `--client "$CLIENT"` in the release inputs when retiring a client overlay. The verifier reads the corresponding installed client directory. For removed [decoration packs](Pack-release.md), supply both expanded roots to `verify` after rebuilding. Check the retired item counts even when the release no longer requires any player files.

For a partial removal, include all remaining projects in the normal upgrade. To retire every entry, start from the last signed release and use a fresh workspace. This is an explicit operation. An absent project file never implies a removal.

```sh
"${ops[@]}" retirement --public-key "$PUBLIC_KEY" --previous "$LAST_APPROVAL" \
  --out "$WORK/decisions.json"
```

Assign the new release ID and fill in every migration and rollback decision. The galaxy and next sequence must agree with the prior approval. Use this input set for the usual review, authorization and emission steps.

```sh
approved=(--retire-all --previous "$LAST_APPROVAL" --public-key "$PUBLIC_KEY"
  --dsrc "$DSRC" --policy "$WORK/decisions.json")
"${ops[@]}" review "${approved[@]}" --out "$WORK/review.json"
```

The result is a signed empty catalogue with retained history. No personal files, host bindings, saved data or enrollments are deleted. Drain services, reconcile outstanding state, remove retired overlays and host bindings, and coordinate any client enrollment change with the operator. Continue the same chain for the next release.

## 6. Deploy and recover

Compare the compiled server's `outpost_release.galaxy()`, `sequence()` and `release()` with the signed approval. Verify the approved client build and endpoint, retain the previous complete package, back up affected persistent state and coordinate changes to the two sides. A client requirement protects the configured client launch. Continue enforcing all ownership, grants, prices, ship loads and combat results on the server.

For acceptance, use the running game on the authorized galaxy. Record the release root, build, actor alias, time, action, observed server response and cleanup. Repeat the relevant denial or stale-state case. A compiler, a file hash or a loaded character alone cannot establish the result.

If a mismatch appears, stop new admissions or offers for the affected service. Preserve the current ledger and object mappings. Drain pending transactions and reconcile any partially applied operation before changing a saved schema. Restore a compatible complete installation and its data together, or build a new signed corrective release from the last accepted history. Never restore consumable rewards by copying an old grant ledger over a newer one. Verify the recovered behavior with a live character before reopening the service.
