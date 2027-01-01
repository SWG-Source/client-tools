# Painting Studio

Use **Creator tools → Painting Studio** (`#tools/painting`) to turn your own image into a personal Web Client mod for **Tatooine style 02**. The editor needs a PNG or JPEG. It uses a measured mapping for this one painting, so you can create the replacement without extracting a game texture.

**Every matching frame on your client shares this image.** The same resource appears in several interiors, including the Tatooine starport foyer layout. You cannot choose a single copy in one room. Other players keep their own view. A new collectible, item or reward requires a separate galaxy project.

## Frame and build

1. Select **Choose image** or drop one file onto the editor. Use a still PNG or JPEG up to 32 MiB, 24 megapixels and 8,192 pixels per side. Use art you made or have permission to adapt.
2. Choose **Crop** to fill the opening. Drag the artwork, use the **Horizontal** and **Vertical** sliders, or focus a slider and press the arrow keys. **Zoom** ranges from 100% to 400%. An axis becomes available when there is space to move along it.
3. Choose **Fit** to keep the image within the opening. The **Matte** color fills unused space and shows through transparent areas in either mode. Keep important details clear of the edges. The opening is slightly skewed, and block compression can soften thin lines.
4. Confirm the artwork permission and the shared effect on all matching frames. Choose **Build painting**. The editor encodes the artwork and reads back the actual DDS.
5. Check **Framed DDS** for the front view and **DDS sheet** for the square texture. The mip menu shows each smaller detail level. The repeated edge colors on the square sheet fill unused margins. They help keep unrelated colors from bleeding into the artwork as the texture shrinks. **Compose** returns to the editable view. A framing change requires a fresh build.

The preview shows an unlit, face-on view with a decorative frame guide. The gold frame and backing in the game use separate materials. In-game lighting, orientation, filtering and visibility still need an in-world check.

## Choose the file you need

| Action | Contents and use |
| --- | --- |
| **Download DDS** | A separate legacy DXT1 texture with the full mip chain. Inspect it in the [Texture editor](Textures.md) or use it in your own authoring workflow. Keep the original installation untouched. |
| **Save recipe** | A small JSON record of the exact source and output hashes, framing choices and mapping version. Keep the original image with it. |
| **Export project** | A new JAFFM Outpost project JSON containing your title, credit, terms and compressed painting. Anyone who has this file can recover the artwork at texture resolution. Share only with permission. |
| **Add to my library** | Saves the project through your local Web Client gateway and opens its project page. Profile selection and launch review are separate. This action is available only in the local manager. |

For a project, enter a painting title and artist credit. The editor suggests an unused ID from the title. Expand **Project ID, version and terms** to review it, set an exact release version or change the default personal-use terms. Each new project needs its own ID. The file includes no original PNG or JPEG, source filename, local path, game texture or editable crop recipe.

The original artwork and current composition stay in memory while you visit other tools in this tab. **Remove artwork**, replacing the image or reloading the tab clears that draft. Save the files you need first. Saved library entries and previous downloads remain separate.

## Reopen the composition

Open the same source image, then choose **Load recipe** or drop the recipe JSON into the editor. The editor checks the original file hash, size, format, decoded dimensions and mapping. A renamed copy with the same extension and bytes works. Editing or re-encoding the image changes the hash.

Confirm your permission and the shared effect again. Rebuild to compare the full DDS and the headerless artwork hashes with the saved record. Color management, orientation and resampling can differ across browsers. If the hashes differ, inspect the new result before saving it. A new recipe records the new output. An intentional change to framing starts a new composition.

## Profile compatibility

A painting project targets `tatooine-gallery-02`. When two projects claim that slot, choose one painting for the profile. HUD settings and interface palettes are independent. A compatible Web Client build and the expected base resource are required before use. A library entry or a successful file export gives no evidence that a running client has displayed the painting.

The editor reads no game files. The base hash below identifies the complete expected DDS after archive decompression. It does not certify the contents of your installation.

| Binding | Value |
| --- | --- |
| Static object | `object/static/item/shared_item_painting_tatooine_style_02.iff` |
| Appearance | `appearance/frn_all_painting_tato_s02.apt` |
| Mesh | `appearance/mesh/frn_all_painting_tato_s02.msh` |
| Front shader | `shader/frn_all_painting_tato_s02_as8.sht`, MAIN, UV set 0 |
| Texture | `texture/frn_all_painting_tato_s02.dds` |
| Expected base SHA-256 | `708b39f2bbcf5e57dbbc00462cd57e02f6c48fb2fb9624ddc2ec4f678416d6a2` |

The similarly named 256 × 256 painting is a separate resource. This mapping excludes that variant. The placement references in the installed data establish shared use, but they cannot establish a live count of visible paintings.

The native check reads the mounted source independently of the game's preload handles. If a preload prevents reliable verification, recheck the installation and restart with the original painting. If a later texture read fails, the library can show that failure separately from initial launch approval. Check the actual frame in the game.

## Mapping and file contracts

The [mapping module](../../public/outpost/tools/painting-format.mjs) exports `PAINTING_MAP` revision 1. The opening's bounding width divided by height is 1.2038935237721258. Both coordinate systems start at the top left. The two triangles share the top-left to bottom-right diagonal.

| Corner | Front X | Front Y | U | V |
| --- | ---: | ---: | ---: | ---: |
| Top left | 0 | 0 | 0.055881984531879425 | 0.054626524448394775 |
| Top right | 1 | 0 | 0.9419279098510742 | 0.05320453643798828 |
| Bottom right | 1 | 0.9999233774488434 | 0.9391053915023804 | 0.9413633942604065 |
| Bottom left | 0.0032053620986663305 | 1 | 0.05869650840759277 | 0.940051794052124 |

The compositor works in physical front proportions. Fit uses a rectangle inside all four edges so the slightly inset lower-left corner cannot trim the artwork. Crop fills the complete opening. The compositor fills the matte, then projects the image onto the square texture. It samples four positions around each texel center, interpolating each triangle independently. Outside the opening it samples the closest point on an outer edge. The [DDS codec](../../public/outpost/tools/dds.mjs) encodes all ten levels from 512 × 512 down to 1 × 1. The DDS is 174,904 bytes including a new 128-byte header.

The [painting manifest](../../public/outpost/schemas/painting.schema.json) uses `web.painting/1`, an empty `requires` object, the release ID and version, `targetId`, `baseSha256` and `bc1`. The last field is canonical padded Base64 of just the 174,776 bytes of BC1 blocks in descending mip order. The [model](../../public/outpost/model.mjs) validates opacity across all 21,847 blocks, including the padding of the last two levels. The project embeds those same bytes. The editor never bundles the reference painting.

### Recipe v1

Use UTF-8 JSON up to 8 KiB with exactly these fields. All hashes are 64 lowercase hexadecimal SHA-256 digits.

| Field | Meaning |
| --- | --- |
| `schema`, `compositor` | `outpost.painting-recipe/1` and `outpost.painting-compositor/1` |
| `targetId`, `baseSha256`, `mapRevision` | The target and expected base above, plus integer revision 1 |
| `source` | Decoded `width` and `height`, `format` of `PNG` or `JPEG`, and the original file's `byteLength` and `sha256` |
| `framing` | `mode` of `crop` or `fit`, integer `x` and `y` from 0 to 100, integer `zoom` from 100 to 400 and lowercase `#rrggbb` `matte` |
| `output` | `width` and `height` of 512, `format` of `BC1`, `levels` of 10, `byteLength` of 174904, complete DDS `sha256` and headerless `bc1Sha256` |

Alignment 0 anchors left or top, 50 centers, and 100 anchors right or bottom. Fit ignores zoom. A recipe includes no pixel payload or permission grant. Its file hashes can identify matching files, so keep it with your private source.

### Preview API

Call `showPainting(canvas, manifest, mip = 0)` from the mapping module to draw the artwork from a valid painting manifest. Supply an HTML canvas with a 2D context and a mip index from 0 through 9. The function checks the target, base and full block chain, decodes the selected level and returns the same canvas. It throws on invalid input. The intrinsic output is 616 × 512 for level 0, 308 × 256 for level 1 and 154 × 128 for the remaining levels. Preserve that aspect ratio in the surrounding layout.
