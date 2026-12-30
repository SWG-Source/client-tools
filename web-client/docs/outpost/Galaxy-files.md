# Galaxy files

The [Razor Crest POB](#feature/razor-crest-pob) needs files on both sides. Players need the matching models, interior, text, tables and client code. The galaxy handles deeds, ship persistence, seats and who can board. A collection can point you to the release. It cannot add a ship to a running galaxy.

## Play on Old Flurry Live

1. Open **Get client files** under **Play on Old Flurry Live**. Follow the [Old Flurry launcher instructions](https://swgoldflurry.com/getting-started#download-launcher). Install or update the full client in its own folder.
2. Close the updater and stop the Web Client. Select that patched game folder on the start page and restart with the operator's connection settings. Use a build and connection method the operator supports.
3. Ask the operator whether your galaxy offers the ship and how to obtain it. The update shown on the listing identifies one content release. The launcher may have a newer one.

An archive marked for a different galaxy can replace your registry with the wrong version. Keep the Old Flurry installation separate, even if both servers offer this ship.

## Join a home galaxy

Ask the operator for the galaxy name, version and SHA-256 of `client.json` through a trusted channel. You need the player update even on the computer hosting the galaxy.

1. Download **Client file list**, **Download TRE**, **Setup notes**, **License** and **Credits** from the matching host. If the operator distributes them directly, keep those files together.
2. Under **Check your files**, select `client.json` and `razor-crest-pob.tre`. Both are required for **Verify downloaded TRE**. Compare the descriptor fingerprint with the operator's value. A match between two downloaded files only confirms that they belong together. If the page offers another release, confirm which one the galaxy runs before installing.
3. With the Web Client closed, follow the operator's load order in a dedicated copy of the installation. Keep your original files. The archive is an update to a complete client. The Web Client already includes the pilot-only launch controls in its bundled native sources.
4. Restart the Web Client. In **Mods**, open this listing, select the same `client.json` and choose **Check selected game folder**. Check all 34 resources against the file list. Resolve missing, different or unreadable files with the operator before joining. A count without the file list only checks presence.

You can check the selected game folder without either download. Add the operator's `client.json` to check installed file digests. If the archive matches but the selected folder does not, check the folder and load order first. **Missing** means the client search found no provider. **Different** means a file was found but its bytes differ from the operator’s version. **Ambiguous** indicates conflicting records for that path. **Unchecked** means the checker could not establish the result. A busy or interrupted scan is inconclusive. Retry after other file work finishes. A duplicate entry elsewhere in a TOC does not affect unrelated paths.

The file check runs locally. JAFFM Outpost never installs files or changes the server. A matching installation still needs an in-game check.

## Explore the ship in 3D

Open the [Razor Crest](#feature/razor-crest-pob) on a private gallery host. Choose **Exterior** to orbit the ship. Drag to rotate, scroll to zoom and Shift-drag to pan. Choose **Compare detail** to slide between Old Flurry’s distant and near meshes, or **Wireframe** to see individual triangles.

**Interior** starts at the ramp. Drag to look around. Use W, A, S and D or the on-screen arrows to walk. **Deck plan** shows your heading, with the cockpit at the top and the ramp in gold. Jump to a viewpoint below the scene. **Reset** restores that viewpoint. The arrow keys turn the camera, plus and minus zoom, and Escape closes the expanded view.

**Copy view link** reopens the selected viewpoint or texture on this computer while the gallery is running. Choose **Cockpit** or **Pilot seat** before copying to return directly there. Without the chair, the button reads **Pilot view**. The link leaves out any walking or camera adjustments you made afterward.

### Try a repaint

1. Choose **Tools → Pick a surface** on the private gallery host, or **Pick texture** below the 3D model. Select a panel or press Enter to pick the center. Escape cancels. A gold ring marks the selected point on its map. **Back to model** returns to the same camera.
2. You can also choose **Textures** and select **Hull**, **Collar**, **Recess**, **Interior panels** or **Console**. Use [UVs and mip levels](Previews.md#inspect-a-texture) to check edges. The chair and terminal belong to the player’s client and are read-only.
3. Choose **UV guide** for a transparent PNG of the mesh lines. Use it as a layer above your own artwork. The guide uses the full map size even when you inspect a smaller mip. A different hull detail setting can change the lines.
4. Hide the guide and flatten the artwork onto an opaque background. Choose **Try a repaint** and open your PNG or legacy 2D DDS. Outpost compresses a PNG to BC1 with a full mip chain. It previews those compressed pixels. Choose **Save DDS** while **Mine** is selected to keep the conversion. The [texture editor](Textures.md) also works with DDS files.
5. Return to **Exterior** or **Interior**. Compare **Original** and **Mine** from the same angle. **Clear** restores the original. A new repaint replaces the previous one, even on another map.

Match the original dimensions and panel layout for the simplest fit. Files must be at most 24 MiB and square. Use a power of two from 16 to 2,048 pixels per side, between one quarter and four times the original width. A DDS can include just the top level or all levels down to 1 × 1.

Repainting requires WebGL 2. Your file stays in this tab and clears on navigation or reload. Copied links, the kit and your game installation remain unchanged. The original [Old Flurry terms](https://github.com/edgewoodnm/razor-crest-pob/blob/d0996909896ddf5542f1d34ff33abd7d4c024f27/LICENSE) apply to modified kit assets.

### Start a private gallery

From `web-client/` with Node.js 24 or newer, use an existing checkout of the [Old Flurry Development Team’s kit](https://github.com/edgewoodnm/razor-crest-pob/tree/d0996909896ddf5542f1d34ff33abd7d4c024f27) or fetch it in a private directory. Keep the art and [license](https://github.com/edgewoodnm/razor-crest-pob/blob/d0996909896ddf5542f1d34ff33abd7d4c024f27/LICENSE) together. The gallery reads the art directly. It does not run the kit’s builder.

```sh
KIT="$(mktemp -d)/razor-crest-pob"
git clone --no-checkout https://github.com/edgewoodnm/razor-crest-pob.git "$KIT"
git -C "$KIT" checkout --detach d0996909896ddf5542f1d34ff33abd7d4c024f27
npm ci --ignore-scripts
node outpost/host/serve.mjs --local-ship "$(cd "$KIT" && pwd -P)"
```

Open `http://127.0.0.1:8790/outpost/#feature/razor-crest-pob` on that computer. Keep this port private. Do not forward or proxy it. The host checks all 24 kit resources against the reviewed revision. Three.js loads locally from the Web Client dependencies. The 3D view needs WebGL 2. The texture browser works without it.

The kit supplies both hulls, the bridge, five textures, eleven shader definitions, the walking floor and seven cabin lights. The pilot view uses the kit’s seat camera. The chair and wall terminal are separate objects supplied by a compatible client.

- For a furnished cabin, add `--ship-props DIRECTORY`. Copy the eight stock resources below from your own game data. Preserve the paths and keep them private.
- The browser renders a catalog cover from the mesh. To supply your own cover and fallback stills instead, add `--ship-posters DIRECTORY` with `hull.webp` and `cabin.webp`, up to 3 MiB each.
- Both optional directories need absolute paths outside the source tree on a POSIX filesystem. Use owned directories with mode `0700` and regular files with mode `0600`. Avoid links.

```text
appearance/mesh/frn_spc_chair_pilot_s01_l0.msh
appearance/mesh/frn_all_data_terminal_wall_s2_l0.msh
shader/yt1300_cockpitchair_s01_as9.sht
shader/frn_all_data_terminal_wall_s2_base.sht
shader/frn_all_data_terminal_wall_s2_scr.sht
texture/yt1300_cockpitchair_s01.dds
texture/frn_all_data_terminal_wall_s2_base.dds
texture/frn_all_data_terminal_wall_s2_scr.dds
```

The viewer uses studio lighting outside and approximates the original materials inside. Its floor and obstacles guide the camera. It does not install the ship, run engine effects or verify boarding and flight. Check those in game on a galaxy running the matching client and server files.

## Build for your own galaxy

Use Python 3.10 or later and Node.js 24 or later. Start in `web-client/`. Choose a new private working directory outside all source, game and web roots. Review the [Old Flurry source and installation notes](https://github.com/edgewoodnm/razor-crest-pob/tree/d0996909896ddf5542f1d34ff33abd7d4c024f27) before running the builder. These shell commands fetch the revision supported by this packer.

```sh
BASE="$(mktemp -d)"
KIT="$BASE/kit"
INPUTS="$BASE/inputs"
OVERLAY="$BASE/overlay"
RELEASE="$BASE/release"
REV=d0996909896ddf5542f1d34ff33abd7d4c024f27
git clone --no-checkout https://github.com/edgewoodnm/razor-crest-pob.git "$KIT"
git -C "$KIT" restore --source="$REV" --worktree -- \
  LICENSE README.md INSTALL.md build.py formats.py art database java native
mkdir -p "$INPUTS/server" "$INPUTS/shared" "$INPUTS/client"
python3 "$KIT/build.py" --list-inputs
```

Copy the 25 listed files from the **effective** versions of your installations. Retain every path below its role directory. Use the nine compiled game server files in `server/`, six shared files in `shared/` and ten files from the client in `client/`. Take the player files from the winning archive or loose override. Client and shared copies can differ. Review the kit's required base effects and other dependencies.

Choose your own galaxy identifier, version and credit. Use a new output directory on each build.

```sh
python3 "$KIT/build.py" --inputs "$INPUTS" --out "$OVERLAY"
npm run outpost:galaxy -- pack --kit "$KIT" --inputs "$INPUTS" \
  --overlay "$OVERLAY" --out "$RELEASE" \
  --galaxy home-galaxy --version 1.0.0 --credit "Home galaxy operators"
```

The packer checks the new ship records against their donor rows, the chassis on both sides and the required string keys. It writes both folders into a hidden sibling named `.outpost-incomplete-…`, then checks their contents and receipt before moving the whole release to `$RELEASE`. After an interruption, discard the incomplete folder and pack again. Keep the finished release in durable private storage and save the printed digest for `host/receipt.json` separately.

### Recheck a release after copying it

Set `RELEASE` to the directory containing both folders and `RECEIPT_SHA256` to the 64 hexadecimal digits saved when packing.

```sh
npm run outpost:galaxy -- verify --release "$RELEASE" --receipt-sha256 "$RECEIPT_SHA256"
```

The read-only command lists missing, changed or unexpected files, checks the overlay manifest and compares both copies of `client.json` against the same receipt. Any mismatch returns a nonzero status. Without a saved digest, omit `--receipt-sha256` to check internal consistency only. This check cannot establish who supplied the release, confirm the live deployment or demonstrate gameplay. Rebuild if the source installations change.

| Folder | What to do with it |
| --- | --- |
| `client/` | Give authorized players the 34-entry TRE, file list, instructions, license and credit. The legacy client patch is for maintainers of older native sources. Applying it again to this Web Client can break the build. |
| `host/` | Keep the nine server and eight shared files, Java changes, native seat patch, registrations, manifest and release receipt with the operator. Keep this folder outside public routes. |

## Stage both sides together

1. Make a consistent backup of world data, database, code, scripts, resources, mount configuration and the player release. Compare every changed path with the current winning file and look for name or ID collisions. Keep local edits when merging.
2. Merge the server and shared resources at their respective roots. Review the four Java changes and deed script under `host/java/`, build all five against your galaxy, merge `host/native/seat.patch` and rebuild the server. The optional bridge permission patch is excluded.
3. Verify all six entries in `host/database/registrations.json` with your database's supported process. The SQL text is Oracle reference material. Never apply it to PostgreSQL. Plan a saved maintenance stop before changes to a running world.
4. Configure a separate client installation. Give the new archive a unique `searchTree_00_N` entry above superseded archives and within `maxSearchPriority`. Check loose overrides, including `object_template_crc_string_table.iff` and `space_item.stf`. A loose file can mask the new archive. Merge changed tables into the winning files or rebuild the release from current inputs.
5. Build matching Solo and Multi clients from the bundled native sources. If you substitute a different source tree, port the launch controls and mod interfaces first. Check startup logs and the selected game folder. Share the player release and descriptor fingerprint only after reviewing distribution permission. See [Host player files](Hosting.md#offer-player-files-for-your-galaxy).

## Verify and recover

Use a real character on your authorized test galaxy. Check deed redemption, launch with a group without taking passengers, walking the interior, leaving and returning to the pilot chair, landing, relaunch and persistence after reconnect. Confirm normal group boarding on another ship. Record the server and player versions with the result.

If recovery is needed, stop new grants. Preserve definitions for saved ships, deeds and control devices until you migrate them or restore the complete matching backup. Rolling back only the player files can leave characters with unusable objects.

Credit the **Old Flurry Development Team**. Keep the original license and notices, identify modifications and follow the strictly noncommercial terms. Check permission separately for base game files and third-party content.
