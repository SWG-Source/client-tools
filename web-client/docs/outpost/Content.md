# Review shared content for a galaxy

Use this tool to propose a title-bearing decoration, a four-part assembly or a Chronicler objective from an existing relic. It reads two local source tables and creator declarations, then prints the affected records and operator decisions. **Every plan has deployment disabled.** A clean review still needs a galaxy implementation, save guarantees and in-game verification.

Run the commands from `web-client` with Node.js 24 or later. Use your own reviewed dsrc checkout. Set `DSRC` to the directory containing `sku.0`. Use real directories and regular, singly linked files. No checkout is discovered automatically. The tool reads no credentials, executes no creator code and writes only to standard output and standard error.

## Find and propose an item

1. List supported candidates and their real source line numbers. The first line identifies the source mapping. Check for unresolved parts before selecting a set.

   ```sh
   node outpost/studio/content.mjs inventory --dsrc "$DSRC"
   ```

2. Supply your enrolled publisher identifier in `ISSUER`, your project ID in `PROJECT`, its release version in `VERSION` and a stable local effect ID in `EFFECT_ID`. Select **one** of the commands below. Use the exact item, set or relic key from the inventory. For a painting, choose an independent local ID for the entitlement. Each command prints one complete JSON declaration.

   ```sh
   node outpost/studio/content.mjs draft --dsrc "$DSRC" \
     --issuer "$ISSUER" --project "$PROJECT" --version "$VERSION" --id "$EFFECT_ID" \
     --title "$ITEM" --entitlement "$ENTITLEMENT"

   node outpost/studio/content.mjs draft --dsrc "$DSRC" \
     --issuer "$ISSUER" --project "$PROJECT" --version "$VERSION" --id "$EFFECT_ID" \
     --assembly "$SET"

   node outpost/studio/content.mjs draft --dsrc "$DSRC" \
     --issuer "$ISSUER" --project "$PROJECT" --version "$VERSION" --id "$EFFECT_ID" \
     --objective "$RELIC"
   ```

3. Save the chosen output as UTF-8 JSON in your own workspace. Keep one declaration per publisher and project. For several effects in one release, combine their `effects` entries under the same release fields. Keep each effect ID distinct. Review the mapping hash when changing checkouts.

4. Point `DECLARATION` to the saved file. Repeat `--declaration` for other projects. Use `--previous` only when supplying an earlier complete declaration for a project in the current plan.

   ```sh
   node outpost/studio/content.mjs plan --dsrc "$DSRC" --declaration "$DECLARATION"

   node outpost/studio/content.mjs plan --dsrc "$DSRC" \
     --declaration "$DECLARATION" --declaration "$SECOND_PROJECT" \
     --previous "$PRIOR_RELEASE" --json
   ```

When two projects reserve the same durable key, the report names both writers. Resolve that ownership before requesting a new review. A missing dependency must be supplied at the pinned release and digest. After source drift, inspect the changed records, regenerate the declaration against the intended tables and advance its version. Editing the hash alone cannot establish compatibility.

## Declaration format

Associate [content.schema.json](../../public/outpost/schemas/content.schema.json) with your declarations in the editor. Keep [common.schema.json](../../public/outpost/schemas/common.schema.json) in the same directory as that schema. The three effect variants describe exact accepted fields. The planner separately checks the selected inventory, source aliases, graph, duplicate identities and release history.

The top-level object requires all seven fields. Objects are closed. Repeated JSON keys, unrecognized fields, free-form scripts, file paths in resource references and unknown operations are rejected.

| Field | Meaning |
|---|---|
| `schema` | `outpost-content/1` |
| `issuer` | Stable publisher identity, 64 lowercase hexadecimal characters. The operator verifies enrollment and authenticity separately. |
| `project` | Outpost project ID. Together `issuer/project` names one publication namespace. |
| `version` | Exact three-integer revision. Each part is 0–999999 with no padding. A prior revision cannot be rewritten. |
| `mappingSha256` | Inventory’s digest of the source file records and schema. `draft` fills this from the supplied files. |
| `requires` | Zero to 16 other releases. Each object contains only `issuer`, `project`, `version` and `sha256` from the stated dependency’s plan package. Include transitive dependencies as declarations. Cycles and conflicting pins block the plan. |
| `effects` | One to 64 entries. Each has a unique `id`, a `kind` and exactly the additional fields below. The persistent target is `issuer/project/id`. |

Project, effect and entitlement IDs follow Outpost’s ID grammar. Start with a lowercase letter and use up to 46 lowercase letters, digits and single hyphens. Do not end on a hyphen or use a reserved name. Table keys start with a lowercase letter and contain at most 128 lowercase letters, digits or underscores.

| Kind | Additional fields | Operator decision |
|---|---|---|
| `title-decoration` | `item` is a supported master key. `entitlement` names a separate right in the project. `claim` is `owner-once-keep`. | Confirm the inventory owner, object instance, collection slot and alternate titles. Record the right and the spent claim together. Keep the decoration and preserve earned rights on transfer or retirement. |
| `assembly` | `set` is an existing set key, or JSON `null` to request a new mapping. `parts` contains four distinct master keys in source slot order. `reward` is a master key. `settlement` is `retain-and-mark`. | Check the exact templates and the eligibility of four distinct owned instances. Reserve reward space and settle the grant and all four marks atomically. Existing mappings must agree with the source. New mappings stay held and cannot reuse a reserved template without a reviewed resolution. |
| `chronicler-objective` | `relic` names an existing supported relic. `objective` is `destroy`, `destroy-loot`, `craft`, `goto`, `perform`, `comm` or `retrieve` as determined by its template. `use` is `one`. | Verify the actual collection and slot, stack ownership and Quest Builder capacity. One relic buys one usable credit. The declaration does not publish a quest or grant completion. |

Check the selected server revision’s `pgc_quests.addRelicToQuestBuilder` and `canCoverAllChroniclesRelicCosts` together. The reviewed implementation reserves the first point of a new slot. A first deposit can advance the raw slot twice for one spent relic. Preserve that reserve when measuring available credits or migrating a character.

## Evidence and limits

Both required tables are relative to `sku.0/sys.server/compiled/game/datatables/`.

- `item/master_item/master_item.tab` supplies the exact master key, object template and recognized handler tags. The tool reads at most 8 MiB and 32,768 rows. Development relic keys prefixed `saga_relic_test_` are excluded.
- `tcg/combine_item.tab` supplies the set name, four template references and reward key. The tool reads at most 1 MiB and 2,048 rows. A template with multiple possible master keys is ambiguous. A missing or unresolved slot in JSON appears as `null`.

Use the current tab-delimited dsrc layout in UTF-8. The master table’s `scripts` cell must be empty or list unquoted, comma-separated handler names without spaces. Historical tables can use older encodings or quote whole handler lists. Changing the encoding alone leaves those lists incompatible. Keep historical data separate and point the planner at the intended deployment checkout.

Each data row is limited to 16,384 characters. Source strings and filenames cannot select additional files. Reading the master table establishes a candidate binding only. Collection-slot metadata, alternate titles, ownership, physical item flags, hidden handler interactions, client resources and durable transactions require separate verification.

A plan accepts up to 32 current and 32 previous declarations, 64 KiB per file and 256 effects per side. A missing effect in a supplied replacement is a retirement proposal. Omitting `--previous` provides no history. Removing an entire project requires a separate retirement review. Keep the prior declaration, source revision and save migration plan available.

## Machine interface

`--json` emits one compact UTF-8 JSON document on stdout, capped at 16 MiB including its final newline. Drafts are also JSON without this option. Plans contain no local paths, timestamps or creator scripts. Source paths are relative to the selected checkout.

| Command | Result |
|---|---|
| `inventory` | `outpost-content-inventory/1` with `source.files`, `source.mappingSha256`, candidate `items` and `assemblies`. Lines are one-based. |
| `draft` | One `outpost-content/1` declaration with an empty dependency list and a single effect. |
| `plan` | `outpost-content-plan/1` with `source`, sorted `packages`, `changes`, keyed `conflicts`, required `holds`, `planSha256` and `deployable: false`. Each change records its target, action, before and after values, proposed contracts, write keys, source records and outstanding checks. |

An effect can be new (`add`), edited (`change`), removed (`retire`) or retained. Both `change` and `retire` carry a `RETIREMENT` check on the affected record. A retained declaration uses `keep` when the declared mapping digest also matches. When the prior and new digests differ, it uses `compare`. In the text report, `=` means that the declaration stayed the same.

Each package gives its declared `mappingSha256` and, when supplied, `previous.mappingSha256`. A difference sets `sourceComparisonRequired` on that package and adds `SOURCE_COMPARISON` to the plan and the `needs` list of every change in that package. Compare both source snapshots by master key and set slot. A table digest alone cannot identify which objects changed. The planner reads only the selected checkout. A mismatch between that checkout and the new declaration produces the separate `SOURCE_CHANGED` conflict.

The planner checks all 16 column names and types in the reviewed master table. It requires a key and an object template. The native compiler supplies blank fields for omitted trailing cells, including an absent script column. The reader applies the same rule while preserving the original source bytes. Before it prints a result, the command reads the inventory and selected declarations again. Keep the source and declarations stable throughout review and check them again before applying an approved change.

File hashes cover the exact bytes. Package hashes cover the complete declaration. The mapping hash covers `schema` set to `outpost-content-source/1` and `files` in master-then-set order. The plan hash covers the result without `planSha256`. Structured hashes use SHA-256 of the UTF-8 output of `stable` in `public/outpost/model.mjs`. Object keys sort lexically, array order is significant and no trailing newline is included. Command-line order of project files does not choose a winner.

- Exit **0** returns an inventory, a draft or a structurally resolved plan with `status` of `held`.
- Exit **2** returns a review with `status` of `conflict`. Read `conflicts` and `holds` before revising.
- Exit **1** means the inputs could not be read or validated. With `--json` the error on stderr contains `schema` set to `outpost-content-error/1` and `message`. No plan is emitted.
