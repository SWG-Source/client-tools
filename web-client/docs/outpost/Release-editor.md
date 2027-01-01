# Prepare a local release

Open the [Release editor](#release) from a trusted local Outpost installation. Use `localhost`, `127.0.0.1` or `[::1]` in a secure browser context. The editor reads the installed interface guide and works with files you choose. It keeps the workspace in memory in this tab. It has no account or role login.

Keep project copies and private downloads in a private folder outside the web root and source checkout. Use **Clear workspace** before handing the computer to anyone else. Clearing the tab leaves downloaded copies on disk. Keep signing keys out of the browser.

## Prepare the bindings

1. Select **Choose projects**. Open all [creator projects](Definitions.md) for one release together, including unchanged projects you intend to retain. Use one version per project. The limits are 64 files, 128 entries, 2 MiB per file and 8 MiB combined.
2. Expand the project count to inspect credits, versions and SHA-256 fingerprints. The maintainer document belongs to this exact project set. **Change projects** replaces the set and clears both role documents after confirmation.
3. In **Maintainer bindings**, start from the generated fields or choose **Open bindings** for a matching CLI template or saved draft. Find entries by name, interface or method. Expand **Creator values** to check the requested action.
4. Supply the reviewed bindings from the installed assets and source. For a saved rule, use the source and dependency digests from `operations.mjs inventory`. For a TCG vendor, pin the original master item table as explained in [Reviewed game tables](Table-api.md).
5. Select **Download bindings**. Keep `bindings.json` even if every entry has an empty object. A separate operator needs the same creator projects and that exact bindings document.

## Prepare the unsigned policy

Choose **Operator policy** after the bindings are complete. A home host can do both roles in this tab.

| Situation | Next action |
| --- | --- |
| First release | Select **Start first policy** for sequence 1, or **Open policy** for a prepared template. Enter the enrolled galaxy ID and a new release ID. |
| Upgrade | Generate a fresh unsigned policy using the [release commands](Operations.md) with the same bindings, trusted public key and `--previous` pointing to the last signed approval. Select **Open policy**. The previous review, sequence, galaxy and migration records stay fixed. |
| Resume | Open the original projects and matching bindings first, then choose **Open policy** for the saved policy or draft. |

Use **Next unfinished field** to reach missing values. Enter one list value per line. **Use empty list** records an explicit `[]` where allowed. An unfinished field stays `null`. Fixed values come from the installed operation. Required client file entries take their galaxy, release and sequence from **Release details**.

**Save draft** downloads `bindings.draft.json` or `policy.draft.json` for later editing. Correct malformed entries or clear the field before saving. A filled count measures field completion only. **Download policy** also checks relationships, competing changes and required file lists. It produces unsigned `policy.json` for the CLI.

### Continue the Old Flurry Razor Crest kit

Select only `project.json` from `import-pair`. Open its `bindings.json`, then its `policy.draft.json` under **Operator policy**. For a first release, check the galaxy and enter the release ID. Review the ship certification and boarding rule. Keep the original credit and license. Check the [required client files](Required-assets.md), actual build digests and SKU indices. For an upgrade, start from the CLI upgrade template and transfer the reviewed values to that sequence. The kit draft starts at sequence 1.

## Continue with the operator commands

For [decoration packs](Pack-release.md), open all the generated pack projects together, load their bindings and draft policy, and complete the deployment choices. Leave the member list and its digest blank. Use **Save draft**, then run `pin-packs` against the real build. Open its updated policy to review the final pins.

Keep the downloaded files and original projects together. If bindings need correction, save the open policy first. **Edit bindings** clears that policy. Prepare a matching template after the change.

Use [Review and build a release](Operations.md) for source and history checks, migration decisions, approval and installation. This editor cannot sign or deploy a release. A successful download provides no evidence of live game behavior.
