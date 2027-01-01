# Review a set of galaxy projects

Use one read-only review when a release includes [decoration packs](Packs.md) and [gameplay declarations](Content.md), or when ownership may move between projects. The reviewer checks local source, writes its report to standard output and leaves the checkout and game installation unchanged. **Every review remains under operator hold.**

## Run from the Web Client directory

Use Node.js 24 or later. Point `DSRC` at the actual source tree containing `sku.0`. Set `PACK` and `CONTENT` to your complete declaration files. Supply all pinned dependencies as additional declarations.

```sh
node outpost/studio/review-set.mjs --dsrc "$DSRC" \
  --declaration "$PACK" --declaration "$CONTENT"
```

For an upgrade, include every relevant prior declaration and its dependencies. Use `OLD_DSRC` for the source snapshot used to author that release.

```sh
node outpost/studio/review-set.mjs --dsrc "$DSRC" \
  --declaration "$PACK" --declaration "$CONTENT" \
  --previous "$OLD_PACK" --previous "$OLD_CONTENT" \
  --previous-dsrc "$OLD_DSRC" --json
```

Both examples use the same command as `npm run --silent outpost:review-set --` followed by the options. Either format can be used alone. Only original `outpost-pack/1` and `outpost-content/1` declarations are accepted. Choose one version and format per issuer and project on each side. The release digest includes ordered arrays. Keep prior declarations intact.

## Read the result

| Exit | Meaning | Next step |
| --- | --- | --- |
| 0 | A held review is available. | Check unresolved history, resource assignments and operator holds. |
| 2 | Projects conflict. | Follow the dependency chain or resource key to the participants before revising the set. |
| 1 | The inputs could not be reviewed. | Check the error on standard error, source layout, paths and limits. |

The text summary shows project versions, change counts and up to eight conflicts. `--json` returns `outpost-review-set/1` with full identifiers and all conflicts. Invalid input returns `outpost-review-set-error/1` on standard error.

- **Source and history.** `plans` and `priorPlans` contain the original child reviews. The planners fingerprint different inventories. They must agree on the raw length and SHA-256 of each common source path within the same snapshot. Rechecking detects changed snapshots but cannot lock a checkout. Use a stable tree.
- **Unknowns.** `missingHistory` lists owners without a prior declaration. An addition is relative to the supplied set. Without `--previous-dsrc`, the current tree must support all selected formats, including previous ones. When a prior mapping differs from the examined inventory, `unresolvedHistory` retains that project's pins and its declaration-only `claims`. Generated pack names, title items, scoped entitlements, relic keys and assembly identities still reserve ownership. Inferred title and part templates stay unknown. A mismatched explicit prior tree raises a conflict. Other projects keep their own verified bindings in `priorPlans`. In a partial prior plan, a dependency may refer to a project outside that subset. Use the combined conflicts for the dependency verdict across all pins.
- **Ownership.** `reservations` groups previous and current writers by physical or semantic key. Examine changed owners, retired effects, removed projects and format changes with the operator. A shared donor is a read. An emitted string ID is provisional. Only the real destination tables can establish permanent allocations.
- **Dependencies.** Projects of different formats can coexist. Their current contracts cannot require each other. Content resolves against the source master table. To use a newly authored item in gameplay, first obtain an operator-reviewed merged source and a supported behavior mapping, then revise the affected declarations.
- **Capacity.** `proposedMasterBytes` is the projected byte length for a conflict-free current pack plan, including separators. It is null when unavailable. Packs propose additions only. An occupied output needs a separate migration review.

The set digest `reviewSha256` covers the report before that field is added. A digest conveys no deployment authority. `deployable` is always false. Preserve the operator checks for publisher identity, rights, transfer restrictions, compiled resources, saved ownership, recovery and real gameplay. No generated files, grants or executable changes are produced.

## Bounds

Each side accepts up to 32 declarations and 256 combined items and effects. Each project allows 1–64 entries and up to 16 exact pins. Use singly linked, regular UTF-8 files up to 64 KiB each in paths without links. Existing restrictions on source tables, template ancestry and generated paths still apply. JSON output is capped at 16 MiB.
