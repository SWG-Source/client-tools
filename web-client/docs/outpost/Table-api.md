# Reviewed game tables

Use **Edit a reviewed data row** in [Definitions](Definitions.md) to register a new decoration, change a price, tune a fish or beast, extend a mutation chain or adjust hair availability. The `galaxy.table/1` builder prepares source for the normal SWG build. It has no live server writer.

## Register a new decoration

Start with the [decoration pack plan](Packs.md) for the exact source checkout. A supported inventory key such as `item_tcg_loot_reward_series1_painting_jedi_crest` selects an appearance. The new item gets its own generated key. Inspect the plan with `--json` and resolve conflicts before using its values.

| Who | What to supply |
| --- | --- |
| Author | Choose `insert`. Copy the item's `changes[].key` into `key`. In `fields` put exactly one assignment, `archetype=` followed by that same item's `after.archetype`. |
| Maintainer | In `references` put exactly one string, `pack=` followed by the owning declaration's `packages[].sha256` for the reviewed issuer, project and version. This is the canonical declaration digest. The plan, source mapping and formatted JSON file each have different digest inputs. |
| Operator | Set `schema` to `item/master_item/master_item#name`, `roles` to `["server"]` and `before` to the SHA-256 of the complete original server `item/master_item/master_item.tab` bytes. Use 64 lowercase hex digits for each digest. |

The key combines `item_op_`, the first 20 hex digits of the issuer and project digest, an underscore and a local ID of up to 35 characters with hyphens converted to underscores. Copy the exact key from the declaration's plan. The key format alone cannot establish ownership. The declaration must match the selected archetype and the checkout must still support it. A conflicting key or template stops the registration.

An insert reserves the entire new row. Existing items remain untouched. The pack builder derives the templates and tier. Creators cannot supply master columns, scripts or object variables. Verify the paired templates, both `static_item_n` and `static_item_d` strings, client appearance and transfer policy before activation. Registration provides no vendor listing, claim or reward.

## Update an existing record

1. Confirm the intended sheet and build role with the operator. The schema identifies the path below `datatables/` and the first column, separated by `#`. Open the exact base sheet in the [table editor](Datatables.md) and copy its first-column value into `key`. Keep the case, extension and full path for file keys.
2. Set `operation` to `update`. Supply a `fields` list with one `column=value` string per change. Use the lowercase names below. Omit unchanged values. These 13 layouts accept only updates. Renames, deletions, scripts and raw hash fields are unavailable.
3. The maintainer supplies `references`. The operator supplies `schema`, `before` and a single-element `roles` list. For `before`, hash the complete original `.tab` file with SHA-256, including its actual line endings. Use the 64 lowercase hexadecimal digits.

| Schema | Role | Permitted edits |
| --- | --- | --- |
| `beast/beasts#beasttype` | server | `minscale` and `maxscale` are positive scale factors. The final minimum cannot exceed the maximum. |
| `beast/incubator_templates#start_appearance` | server | `harvestchance` is a whole percent from 0 through 100. Zero disables normal harvesting. Extend an empty `mutated_template_1`, `mutated_template_2` or `mutated_template_3` with an existing beast template. |
| `fishing/fish/fish_template#name` | server | `lengthmin`, `lengthnorm` and `lengthmax` use the existing fish length units. The minimum must be positive and below normal. The maximum must reach at least normal. |
| `customization/hair_assets_skill_mods#shared_template` | shared | `skill_mod_value` is a nonnegative whole number. `available_at_creation` is `0` or `1`. Both existing shared templates must match their server counterparts. |
| `item/vendor/tcg1_vendor#item` through `item/vendor/tcg9_vendor#item` | server | `cash` is a positive whole credit price on an existing credit-only listing. The stock item, class, token and script fields stay fixed. |

Use plain decimal numbers. Omit signs, exponents, thousands separators and leading zeroes on multi-digit integers. Integer storage is signed 32-bit. Positive fractions need a leading zero below one. The compiler compares growth and length values at the game’s 32-bit float precision and rejects edits that compile to the existing value.

### Bind the other sheet

Use an empty `references` list for a beast scale, fish or hair change. For the other sheets, supply exactly one string. Replace `SHA256` below with the full lowercase digest of the linked original file, even when another project also edits that file in this release.

| Edited sheet | Maintainer entry | Required match in the merged release |
| --- | --- | --- |
| Incubator | `beasts=SHA256` for server `beast/beasts.tab` | Every initial and populated mutation template resolves to a registered beast. Each mutation target also has one initial incubator record. |
| TCG vendor | `master_item=SHA256` for server `item/master_item/master_item.tab` | Every listed item resolves to an exact, unique master name with a supported template and handler layout. |

For example, a price proposal for `item_tcg_loot_reward_series1_housecleaning_kit` uses the first TCG vendor sheet. Put only the proposed `cash` assignment in `fields`. The existing item name is the key. Hash the vendor sheet for `before` and the original master catalogue for `references`. A price update has read-only access to the catalogue. The compiler indexes every master key and checks native column types on the referenced records. Unrelated legacy rows receive no approval from this review.

For a mutation, supply the complete `object/mobile/beast_master/` template path ending in `.iff`. The compiler reserves the paired hash column and puts the **same template name** there for native CRC conversion. Stock `library/incubator.java` locates the last completed session by name or CRC. A new chain must be continuous and have a unique match at every occupied stage. Existing shared targets can remain untouched. Changing populated cells or extending a branch with an ambiguous reverse lookup requires separate migration work.

## Review the result

Run the normal [galaxy release review](Operations.md) with all participating projects. The compiler checks the registered role, both native header lines and source pins. Different projects may update different columns on one existing row. A second writer for a column or a reserved insert blocks the release. For updates the compiler resolves links after merging the edits, preserves untouched source bytes and checks the edited sheet through spreadsheet and in-memory DTII round trips. Comment columns stay in the source and drop out of DTII as expected.

If a pin changes, inspect the new source and review all linked edits before replacing it. A source review cannot confirm the deployed resources, current object state or game balance. Build the approved source for every reader, retain the previous build, and verify the actual behavior on a live galaxy. Check shared hair on both the player client and server. For price changes, compare the displayed price with the actual charge and delivered item. Stock `npc/vendor/vendor.java` can retain old prices on persisted sale objects. Verify both existing and freshly initialized vendors before declaring a change active. Any live inventory refresh requires a separate operator decision.
