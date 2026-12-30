# Preview a remaster in JAFFM Outpost

Compare a scene, a surface or a model with its replacement before releasing a TRE. The catalog describes the project. A private folder on your computer supplies the gallery. A preview leaves the game installation unchanged and offers no archive download.

## Match the catalog

Choose an existing `previews[].id` or add a preview to a [signed catalog](Hosting.md#sign-a-first-release). Each entry requires `id`, `title`, `by`, `description`, a built-in `art` key such as `glacier`, `format` set to `tre` and `approximateGB`, a whole-number estimate of the archive size in GB. Reserve the ID for this preview until you replace it with a published listing. Keep file paths and media out of the catalog.

## Choose the files

Save a UTF-8 `recipe.json` beside your asset folders. Use paths relative to the recipe. Replace `terrain-upgrade` with the catalog ID and give each object a unique lowercase ID. The first object supplies the cover.

```json
{
  "schema": 1,
  "previews": [{
    "id": "terrain-upgrade",
    "subjects": [{
      "id": "rock-arch",
      "title": "Rock arch",
      "camera": [30, 12],
      "hd": {
        "mesh": "hd/arch_l0.msh",
        "materials": [{"shader": "hd/shader/arch.sht", "diffuse": "hd/texture/arch.dds"}]
      },
      "original": {
        "mesh": "base/arch_l0.msh",
        "materials": [{"shader": "base/shader/rock.sht", "diffuse": "base/texture/rock.dds"}]
      }
    }]
  }]
}
```

- Choose one complete static `.msh` at a comparable level of detail on each side. Use indexed triangle lists with UVs. Supply one to eight shaders for each model. List each distinct shader once with its MAIN texture. Preserve the referenced `shader/` and `texture/` paths beneath each folder. Use regular files without links.
- Each subject can include a `poster` WebP, a `normal` DDS referenced by the first HD shader, a plain-text `note` of up to 260 characters and a `camera` pair in degrees. Yaw ranges from −360 to 360 and pitch from −89 to 89. Set `zoom` between 1 and 4 for an initial close-up.
- To show measured build totals alongside the catalog estimate, add `inventory` beside `subjects`. Supply integer counts for `packs`, `installedBytes`, `transferBytes`, `resources` (unique paths), `meshes`, `skinned`, `textures` and `shaders`. The packer reads only selected files. Omit the inventory if you lack totals for the full build.

### Add a scene or a surface

To compare two in-game captures, add a subject like this one to `subjects`. Use matching JPEGs with the same pixel dimensions. Move both characters to the same location in the same live galaxy, match the cameras and time of day, hide the HUD and capture both views together. Check the foreground and skyline for alignment. State any differences in graphics settings in the note.

```json
{
  "kind": "scene",
  "id": "courtyard",
  "title": "Courtyard at dusk",
  "original": "base/courtyard.jpg",
  "hd": "hd/courtyard.jpg",
  "frame": [0, 0, 1280, 720]
}
```

Omit `frame` to use the whole image. Otherwise give the left offset, top offset, width and height in HD pixels. Both sides use the same rectangle by default. The packer copies the original files, including any areas outside the frame and any embedded metadata. Check them for private information first.

Different player heights can move a landmark vertically. If the landmark is 12 pixels lower in the HD capture, set `"hdOffsetY": 12` alongside `frame`. The viewer moves the HD crop down by 12 source pixels, bringing the landmark up. Both crop rectangles must fit within the screenshots. The offset must be a whole number within 64 pixels and 8% of the frame height. It is available only for scenes. Viewers can turn off **Align landmark** to compare the same rectangle. If the angle or perspective differs substantially, retake the pair.

Use `"kind": "surface"` and two still WebP paths to compare extracted textures. Their resolutions can differ if their aspect ratios match. For either type, the HD image supplies the thumbnail unless you provide a WebP `poster`. The viewer keeps the controls outside the image.

## Pack and open locally

Run from `web-client/` with Node.js 24+ on a POSIX system. Set `RECIPE` to your recipe path and `OUTPUT` to a new absolute directory outside the recipe folder, source checkouts and web roots. Its parent must exist. Set `SIGNED` and `PUBLIC_KEY` to your signed catalog and matching public key. The bundled catalog has no preview entries.

```sh
node outpost/studio/preview.mjs pack --recipe "$RECIPE" --out "$OUTPUT" &&
node outpost/host/serve.mjs --catalog "$SIGNED" --public-key "$PUBLIC_KEY" --local-previews "$OUTPUT"
```

Open `http://127.0.0.1:8790/outpost/#preview/terrain-upgrade` using your preview ID.

**Keep this host on loopback.** Never proxy, tunnel or forward the port. The output contains a local index and the media you selected. Keep the directory private (`0700`) and files owner-only (`0600`). Repack to a new folder and restart the host to refresh the gallery.

## Open from the Web Client

On the same computer, [connect the Web Client](Hosting.md#connect-a-local-web-client) to the signed catalog using `http://127.0.0.1:8790/outpost/v1/catalog.json` and your public key. Substitute the actual port. Open **Mods**, then **Updates** and check for updates. In **Discover**, choose the preview and select **Open local gallery**. The comparison opens in a separate tab on the gallery host. The gateway receives the listing metadata and never imports its meshes or textures.

If the catalog shows a description without models, check that you started the host with the gallery directory, that its preview ID matches the signed catalog, and that you opened the right port. Public catalogs do not serve these private files.

## Inspect the result

Choose a scene, model or texture. If the gallery has more than one kind of comparison, use the buttons above the thumbnails to switch groups. Each group remembers the last subject you viewed while the gallery is open. On smaller screens the menu above the viewer lists all available subjects.

**Compare** opens with the original on the left and HD on the right. Drag the divider to either edge for a full view. You can also focus the slider and use the arrow keys, Home or End. Drag a model to rotate or Shift-drag to pan. Drag an image to pan. Click the view to enable wheel zoom, or expand it. Escape returns scrolling to the page. **Reset** restores the camera and 50/50 split. **Wireframe** shows the HD triangles. Without WebGL 2, you can still inspect textures and compare still images.

Choose **Expand viewer** for a closer look and press Escape to return. **Copy view link** remembers the object and view, including the comparison split or selected texture. Free camera changes stay in the tab. Open the link on the same computer while the gallery is running.

### Inspect a texture

Choose **Texture** and select an HD or original map. **Normal map** opens the optional HD surface detail map. The [ship gallery](Galaxy-files.md#explore-the-ship-in-3d) has the same controls under **Textures**.

- Choose **RGB**, one color channel or **Alpha**. Choose a smaller mip level to check which details survive at a distance. Point at a pixel to read its coordinates, original color and alpha value. With the map focused, press **S** to start sampling. Move by one pixel with the arrow keys or ten with Shift and an arrow. Press Escape to resume panning.
- Select **UVs** to see where the mesh triangles land on the map. This helps locate seams and repeated detail.
- Scroll or pinch to zoom and drag to pan. **1:1** shows the selected mip at actual size. **Fit** restores the full map. With the map focused, use the arrow keys to pan, plus and minus to zoom, **U** for UVs, **1** for actual size and **Home** to fit.

### Media limits

Use up to 12 subjects and 192 MiB of media in total. Each DDS can be up to 24 MiB and 4,096 pixels per side. For each subject, all diffuse maps on both sides together can cover up to 33,554,432 pixels at full resolution. Each slot counts separately. Each WebP can be up to 3 MiB and each JPG up to 4 MiB. Both are limited to 4,096 pixels per side and 9,437,184 pixels overall. The viewer supports static comparisons only. Verify lighting, animation and gameplay in the live game.
