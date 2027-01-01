# Author a decoration pack

Create a batch of **new master item keys** with their own names, descriptions and paired object templates. Pick each appearance from a reviewed furniture archetype in your own dsrc checkout. Different items may reuse the same artwork.

The tool prints source proposals to stdout. It writes nothing to the checkout, installation or registry. It provides no game assets, compiled files, item grants, interactions or deployment. A structurally complete bundle is always **held for operator review**.

Start in the [decoration editor](Decoration-editor.md) to build the item list. To take a reviewed declaration into a galaxy release, follow [Register a decoration pack](Pack-release.md). That separate workflow writes private template source files and a proposed operator policy.

## Set up your editor

Use [pack-items.schema.json](../../public/outpost/schemas/pack-items.schema.json) for the array supplied to `--items` and [pack.schema.json](../../public/outpost/schemas/pack.schema.json) for the complete declaration. Keep [common.schema.json](../../public/outpost/schemas/common.schema.json) alongside those files. Associate the schemas in your editor without adding a property to a declaration.

The editor catches many shape and character errors. The command also checks local ID uniqueness, exact inventory membership, NFC, prohibited characters, UTF-16 lengths and the total encoded size.

## Prepare the items

Run from `web-client` with Node.js 24 or later. Set `DSRC` to the real source directory containing `sku.0`. Use regular, singly linked files and directories without symlinks. Keep your author files in a separate workspace.

```sh
node outpost/studio/pack.mjs inventory --dsrc "$DSRC"
```

Inventory shows eligible master keys, line numbers, appearance references and excluded candidates. Inspect any source holds before drafting. The source bindings cover 30 candidates across eight current dsrc series families. These classifications can change over time. For example, the 2013 master table lists the Chon bust under series 1, while the reviewed revision lists it under series 2. Use the modern UTF-8 layout with unquoted script lists. Converting a historical table’s encoding alone can leave incompatible fields.

| Existing archetype key | Appearance |
| --- | --- |
| `item_tcg_loot_reward_series1_painting_jedi_crest` | `appearance/frn_all_tcg_painting_s02.apt` |
| `item_tcg_loot_reward_series2_chon_bust` | `appearance/frn_tcg_chon_bust.apt` |
| `item_tcg_loot_reward_series3_wampa_skin_rug` | `appearance/frn_all_tcg_wampa_rug.apt` |
| `item_tcg_loot_reward_series8_glass_sculpture` | `appearance/frn_all_bespin_glass_sculpture.apt` |

Set `ITEMS` to a UTF-8 JSON file containing an array of your items. Each entry needs exactly four fields.

| Field | What to supply |
| --- | --- |
| `id` | A permanent, unique local ID of up to 35 lowercase letters, digits and single hyphens. Begin with a letter. Outpost’s reserved names are excluded. |
| `archetype` | An exact master key listed by inventory. Paths and creator-supplied scripts are rejected. |
| `name` | Your English display name, up to 96 UTF-16 units. |
| `description` | Your English examine text, up to 512 UTF-16 units. |

Use single-line NFC text without surrounding whitespace. Leave out control and formatting characters, double quotes, backslashes, angle brackets, percent and at signs. Text cannot start with an equals sign, plus or minus. These values also occupy the master table’s two text comment columns.

## Review and emit

Use your enrolled publisher ID in `ISSUER`, your Outpost project ID in `PROJECT` and the release version in `VERSION`. Draft prints one complete declaration using the current source mapping.

```sh
node outpost/studio/pack.mjs draft --dsrc "$DSRC" \
  --issuer "$ISSUER" --project "$PROJECT" --version "$VERSION" --items "$ITEMS"
```

Save the JSON in your workspace and point `DECLARATION` to it. Review the proposed identities, appearances and source paths. Then request the source bundle.

```sh
node outpost/studio/pack.mjs plan --dsrc "$DSRC" --declaration "$DECLARATION"
node outpost/studio/pack.mjs emit --dsrc "$DSRC" --declaration "$DECLARATION"
```

For multiple projects, repeat `--declaration`. For a revision, add `--previous` with the prior complete declaration for that publisher and project. Pass the same selection to both commands. To call the npm shortcut, use `npm run --silent outpost:pack --` before the command name.

When comparing revisions, retain both source inventories alongside the declarations. The report includes `previous.mappingSha256`. A different declared mapping sets `sourceComparisonRequired` and adds `SOURCE_COMPARISON` to every affected item’s `needs`. Unchanged item text then receives `compare` instead of `keep`. Compare the original and current master rows, template pairs and appearances to determine whether that particular binding changed. Edits and removals also carry `RETIREMENT` for migration review. A current declaration that fails to match the selected checkout still blocks emission.

## What the operator receives

An `outpost-pack-sources/1` document contains `review`, `files`, `fileCount` and `bundleSha256`. Each file gives a logical path, proposed operation, exact UTF-8 source text, byte length and SHA-256. A clean batch of **N** items produces **2N + 3** records.

| Operation | Source proposal | Operator step |
| --- | --- | --- |
| `append-rows` | One addition to `sku.0/sys.server/compiled/game/datatables/item/master_item/master_item.tab`. It includes the base digest and expected two-line header separately. | Recheck the exact original digest, then review the 16-column rows against the current master table. Keep the original header and all existing rows. |
| `create` | One server and one shared TPF per item under the respective `compiled/game/object/tangible/outpost/` directories. | Review the server-to-shared link and verify the referenced appearance in the actual client. Compile both roles and rebuild the matching object registries. |
| `propose-keys` | Two grouped `outpost.stf/1` JSON additions for `string/en/static_item_n.stf` and `string/en/static_item_d.stf`. | Open the additions as independent [STF exchanges](Strings.md). Their IDs are provisional. Allocate IDs in both destination tables before preparing translations. |

**Do not replace an existing STF or use Import translations to insert keys.** That action requires matching source rows. Review each proposed key against the real table and stop on any collision. To add a key with the source API, call `editStf(table, { key, text })` without an ID and use its returned table for the next addition. Its allocator preserves existing IDs and advances the source counter. After the operator has reviewed both complete tables, export fresh translation sheets and compile each supported locale.

**Transfer restrictions need a separate decision.** The master row uses type `item`, the reviewed archetype tier and table defaults. Its scripts and creation object variables are empty. The donor’s `item.special.nomove` restriction is absent. In `sku.0/sys.server/compiled/game/script/library/utils.java`, lines 5904–5916, `isItemNoDrop` checks for either the script or the `noTrade` object variable. The pack supplies neither. The server’s standard static item initialization can still add behavior through its own code or supplementary tables. Require a verified transfer policy before issuing any item. Review storage, grants, travel and use permissions separately.

The generated server template inherits directly from `furniture_base`, and the shared one from `shared_furniture_base`. Donor templates never become parents. The initializer in `script/library/static_item.java` resolves names and descriptions through `static_item_n` and `static_item_d` using the new master key. The Series 4 Leia and R2 diorama uses an older description field in the name table. Only that exact legacy line is accepted for that archetype. The generated description uses the description table.

## Identity and conflict rules

- A declaration uses `schema` equal to `outpost-pack/1` and exactly `issuer`, `project`, `version`, `mappingSha256`, `requires` and `items` alongside it. The issuer is 64 lowercase hex characters. Use an Outpost project ID and a three-integer release version. Each optional dependency pins another selected pack by issuer, project, version and declaration SHA-256. The draft starts with an empty `requires` array.
- The issuer and project hash supplies a 20-hex-character namespace. The master key is `item_op_`, the namespace, an underscore and the local ID with hyphens converted to underscores. Versions and display text do not change the identity. A previous release must remain byte-equivalent after canonical serialization or advance in version. Omitting a prior item requests retirement and blocks emission.
- Each declaration and item-list file may occupy up to 64 KiB. Select 1–64 items per project, up to 16 dependencies per project, 32 projects and 256 items on each side of the review. Input objects reject unknown and repeated keys. A report is limited to 16 MiB. For [galaxy registration](Pack-release.md), allow four entries for each item and one per pack within the 128-entry release. A single registered project can contain at most 31 decorations.
- Source checks use the furniture ancestry reviewed at dsrc revision `f3f61875ba44492c96968c6f361b8c8e589a627a`. Seven parent templates are pinned after CRLF normalization. The source and compiled master tables each have an 8 MiB limit including expanded text. Their fixed layouts support up to 32,768 rows. The general spreadsheet editor keeps its own 250,000-cell limit. Leaf templates are limited to 16 KiB each and checked against approved paths, direct classes, fields and appearance names. The mapping hashes the exact source file metadata and accepted archetypes. Review any changed mapping and prepare a new declaration.
- Conflicting project pins, revisions, master keys, generated paths, existing files and case aliases can block a batch. This is an additions-only workflow. Compare revisions against an unmodified source baseline and review changes to deployed objects through the operator’s migration process.
- A source review cannot establish publisher authority, permission to distribute art, runtime appearance resolution, CRC uniqueness across a galaxy, persistence or grant safety. The operator must check all registries, build the matched server and client inputs and verify behavior in the authorized live environment.

Planning counts the exact appended UTF-8 bytes, including a missing final newline and every row terminator. It rejects an over-capacity table before offering a bundle. The proposed append retains the original two header lines, including any UTF-8 byte order mark and mixed line endings, and follows the last complete line’s convention for new rows.

The tool reads the source inventory and selected declarations again and checks the destinations used during planning before printing its result. Use a stable checkout and verify the original file digest and output paths again at merge time. The review takes no filesystem lock.

## Machine output

`inventory --json` and `plan --json` produce `outpost-pack-inventory/1` and `outpost-pack-plan/1`. Draft and emit always print JSON. Structured digests use the shared Outpost `stable` serializer and SHA-256 over UTF-8, excluding the resulting digest field. File digests cover the exact source bytes.

Exit 0 returns an inventory, draft or held review. Exit 2 reports conflicts and emits no proposed files. Exit 1 signals invalid or unreadable input. JSON errors go to stderr. No exit code authorizes deployment.
