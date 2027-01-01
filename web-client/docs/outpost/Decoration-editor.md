# Build a decoration collection

Open [Decoration packs](#decorations) to create `pack-items.json`. Each entry names a **new item** and selects the appearance of an existing TCG decoration. Several items may use the same reference. Outpost keeps edits in this tab and downloads only the four item fields. Keep a copy before reloading or closing the tab.

## Choose a reference

Search by name, master key or appearance path, or filter by series. **Master key and appearance** shows the tier, exact identifiers and a link to that reference. Copy the link or open it in a new tab. It contains only the public reference key. Choose **Show all references** to reset the name and series filters. For example, the Chon Actrion bust uses series 2 in this catalogue. Names help identify the reference and never fill in your item text.

If you have a checkout, narrow the list to references found there. Run the following from `web-client` with `DSRC` pointing to the source root containing `sku.0` and `INVENTORY` set to a new JSON file path.

```sh
node outpost/studio/pack.mjs inventory --dsrc "$DSRC" --json > "$INVENTORY"
```

Choose **Open inventory** and select that report. An unavailable reference stays on existing items with a warning. **Clear inventory** restores the complete list. The report only filters the picker. The CLI checks the actual source again and requires all base templates to pass. Use the report from `pack.mjs inventory` here. The later `import-pack` summary serves a different purpose.

## Write the item list

1. Choose a reference to start an item. **Change reference** preserves your ID and text.
2. Enter a permanent local ID of up to 35 lowercase letters, digits or single hyphens, beginning with a letter. Keep the ID across revisions. A different ID creates a different item.
3. Write the English display name and examine text. Their limits are 96 and 512 UTF-16 units. Use one plain NFC line for each. **Text rules** lists excluded characters.
4. Choose **Check item**, then **Add decoration**. Use the collection list to resume any item. **Undo removal** restores the last removed item while space remains.
5. Select **Download items**. If a local ID repeats or a field needs attention, the editor focuses that field. Confirm the download before leaving.

**Open items** replaces the current collection with a saved array. **Append items** adds another array. When two lists share an ID, you can cancel or keep both items and correct the conflict before exporting. The editor preserves the supplied IDs. A declaration or a galaxy project has a different file format.

The integrated limit is 31 items. Each item needs a master row, a template pair and two English strings. The pack also needs one required-file entry, bringing a full pack to 125 of 128 galaxy entries. Include any other projects in the same budget. The standalone pack CLI can read larger lists of up to 64 items within its 64 KiB input limit.

## Continue in the pack CLI

Set `ITEMS` to the downloaded array. Use your enrolled publisher ID for `ISSUER`, the stable project ID for `PROJECT` and its three-part `VERSION`. Choose a new output file for `DECLARATION`.

```sh
node outpost/studio/pack.mjs draft --dsrc "$DSRC" \
  --issuer "$ISSUER" --project "$PROJECT" --version "$VERSION" \
  --items "$ITEMS" > "$DECLARATION"
node outpost/studio/pack.mjs plan --dsrc "$DSRC" --declaration "$DECLARATION"
```

Follow [Pack source review](Packs.md) for revisions, appearance checks and source conflicts. For [pack registration](Pack-release.md), the operator uses the original declaration with `operations.mjs import-pack` to prepare [galaxy definitions](Definitions.md) and [unsigned release files](Release-editor.md). Retain that declaration through review. The item list contains no art, game files, scripts, access rights or grants.
