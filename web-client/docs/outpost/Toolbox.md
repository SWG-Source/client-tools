# JAFFM Outpost creator toolbox

Use the [command-line editor](../../outpost/studio/mod.mjs) to make ground HUD projects, review paintings, give players choices in a collection and prepare an unsigned catalog. These commands read and write local JSON. They never contact a service, install content, change a player’s profile or publish a file.

Run the commands from `web-client` with Node.js 24 or newer. No extra packages are needed for the JSON editor. Replace **Your credit** with your public creator name. Keep drafts outside the game folder and any directory you serve or publish. Each JSON editor `--out` needs an existing parent directory and a **new filename**.

## Choose a client or server interface

- Use [Client settings](Client-adapters.md) to choose or customize one of 15 additional targets. The command line supports `init adapter` with a preset or a set of typed fields. The [resource guide](Resource-settings.md) explains the exact installed inputs.
- Use [Galaxy projects](Definitions.md) to group related entries. The [operator workflow](Operations.md) covers the 44 file and server operations, including a direct import of a verified two-part ship release.
- Run `node outpost/studio/operations.mjs list` to find an action. Use `describe --id` with its exact ID for the author fields, maintainer bindings, operator choices and live checks.

## Compare models before a release

Use the [model comparison guide](Previews.md) to pack matching meshes, shaders and textures into a private gallery. You can inspect the differences in your browser while the project remains in development.

## Build a galaxy release

To [explore the Razor Crest in 3D](Galaxy-files.md#explore-the-ship-in-3d), open the original art on a private gallery host. You can inspect the hulls, walk through the cabin and view the texture maps before preparing any player files.

For Razor Crest POB, follow [Galaxy files](Galaxy-files.md) to prepare the upstream kit, your own game inputs and the merged overlay. The separate [galaxy packer](../../outpost/studio/galaxy.mjs) writes a **new directory** containing both `client/` and `host/`. Players need the TRE and matching file list. Operators also need the private server resources, scripts, native changes and database registrations. Review both halves and verify them together in game before [offering player downloads](Hosting.md#offer-player-files-for-your-galaxy).

## Read a starter project

```sh
node outpost/studio/mod.mjs --help
node outpost/studio/mod.mjs inspect
node outpost/studio/mod.mjs inspect --project numeric-vitals
node outpost/studio/mod.mjs inspect --collection pilots-field-kit
```

The [bundled catalog](../../public/outpost/catalog.json) lists three HUD projects at version 1.0.0. **Field Kit** requires Numeric Vitals and lets players choose Precision Target and Radar Compass independently. **Pathfinder** starts with Radar Compass and offers Precision Target.

| Project ID for a collection pin | Feature name for a HUD manifest | Ground HUD readout |
| --- | --- | --- |
| `numeric-vitals` | `vitals` | Your current and maximum health and action, plus the percentages remaining |
| `precision-target` | `precision-target` | Close target distances in tenths of a meter and a percentage when target health is already visible |
| `radar-compass` | `radar-compass` | Camera bearing in degrees and compass direction beside the radar range |

## Create a HUD project

Put readouts in one project when players should enable them together. This one combines vitals with the compass.

```sh
node outpost/studio/mod.mjs init hud field-watch --by "Your credit" --feature vitals --feature radar-compass --out watch.json
node outpost/studio/mod.mjs validate watch.json
node outpost/studio/mod.mjs resolve watch.json
```

1. Open `watch.json`. The first release contains a [web.hud/1 manifest](../../public/outpost/schemas/hud.schema.json) with an empty `requires` object and one to three distinct feature names. Repeat `--feature` to combine readouts. Omitting it starts with `vitals`. The Web Client implements these readouts. A manifest cannot load scripts or define a new widget.
2. Read the validation output for `field-watch@1.0.0`. It lists the capability and explains each selected feature. An unknown name, duplicate feature, dependency or extra field blocks validation. Use `vitals` for the feature and `numeric-vitals` to reference the bundled project.
3. Look for `["radar-compass", "vitals"]` in the resolved `hud` list. A HUD project works with `palette` set to `null`. When multiple projects request a readout, `active` retains their pins and `hud` lists the readout once. This describes the requested settings. In-game behavior needs separate verification.

Review the generated title, description, `by`, `license`, release notes and UTC `publishedAt` time before sharing. Override the title during creation with `--title`. The default terms ask others to seek permission to redistribute. Choose terms you can grant and retain attribution when adapting work.

## Offer an optional readout

Make a collection when players should decide which extras to use. The following commands add Field Watch to an unsigned catalog, then make Precision Target an optional extra. Use the previous **unsigned** catalog as the base for each addition. Omitting `--catalog` starts again from the bundle.

```sh
node outpost/studio/mod.mjs catalog import watch.json --out projects.json
node outpost/studio/mod.mjs init collection trail-kit --by "Your credit" --require field-watch@1.0.0 --optional precision-target@1.0.0 --choose precision-target --catalog projects.json --out trail.json
node outpost/studio/mod.mjs resolve trail.json --catalog projects.json
node outpost/studio/mod.mjs catalog import trail.json --catalog projects.json --out candidate.json
node outpost/studio/mod.mjs validate candidate.json --catalog projects.json
```

The resolved list now includes all three HUD readouts. Repeat `--require` or `--optional` for more exact pins. The default required project is `numeric-vitals@1.0.0` when you omit `--require`. Each `--choose` selects one optional project in the shared file. Omit it to leave that option off. Catalog import keeps the revisions. Each player controls their selection.

Share `watch.json` and `trail.json` if the recipient lacks your project. In the local Web Client, use **Open a shared setup** to review the project first, then open the collection. A collection carries references to releases, so recipients need the exact projects.

## Make the compass optional in a new revision

Keep published data intact. Start with the unmodified project and collection exports. First create a new release with only the vitals readout.

```sh
node outpost/studio/mod.mjs next watch.json 1.1.0 --feature vitals --notes "Keep vitals and let collections offer the compass separately." --catalog candidate.json --out watch-1.1.json
node outpost/studio/mod.mjs validate watch-1.1.json --catalog candidate.json
node outpost/studio/mod.mjs resolve watch-1.1.json --version 1.1.0 --catalog candidate.json
```

Check both versions in the validation output. Version 1.0.0 keeps its compass. Version 1.1.0 contains only `vitals`. On `next`, the supplied feature names replace the entire list for the new release. Omitting `--feature` copies the selected release’s list. When the input has several releases, pick the starting point with `--version X.Y.Z`.

```sh
node outpost/studio/mod.mjs catalog import watch-1.1.json --catalog candidate.json --out expanded.json
node outpost/studio/mod.mjs next trail.json 2 --notes "Choose the compass and target readout independently." --catalog expanded.json --out trail-r2.json
```

In `trail-r2.json`, edit only **revision 2** at the end of `collection.revisions`. Set the required Field Watch version to `1.1.0`. Add `{"project":"radar-compass","version":"1.0.0"}` to `optional`, keeping Precision Target. Leave the top-level `choices` unchanged to offer the compass without selecting it.

```sh
node outpost/studio/mod.mjs resolve trail-r2.json --catalog expanded.json
node outpost/studio/mod.mjs catalog import trail-r2.json --catalog expanded.json --out revised.json
node outpost/studio/mod.mjs inspect revised.json --collection trail-kit
```

The selected readouts should be `precision-target` and `vitals`. Both revisions remain available. Catalog import accepts a new record or full history. It retains omitted records, rejects edits to published records and preserves the creator, source and license. New versions and revision numbers must exceed those in the base catalog.

## Review a Painting Studio project

In [Painting Studio](Paintings.md), frame artwork you own or have permission to adapt. Choose **Build painting**, review the framed result, then enter the title, artist credit and terms. Choose **Export project**. Use the downloaded `.project.json` filename in the commands below. A recipe saves editing settings and a DDS contains texture data. Only the project includes the release metadata and compressed artwork together.

```sh
node outpost/studio/mod.mjs validate painting-dawn-1.0.0.project.json
node outpost/studio/mod.mjs inspect painting-dawn-1.0.0.project.json
node outpost/studio/mod.mjs resolve painting-dawn-1.0.0.project.json
```

The [painting manifest](../../public/outpost/schemas/painting.schema.json) targets `tatooine-gallery-02`. It replaces the image in **every matching frame on your client**. Validation checks the expected base digest, encoding, opacity and 174,776 bytes of BC1 image data. The Web Client still needs to verify your installed texture.

Console summaries replace the image with `bc1Bytes` and `bc1Sha256`. Compare the latter with `output.bc1Sha256` in a saved recipe. The DDS includes a header and has its own hash. Keep the original project file for imports.

### Update the artwork

Build a fresh single-release project in Painting Studio with the same artist credit and terms. The second export can have a different draft ID. Pass it with `--painting` to use only its compressed artwork for a new version of the original project.

```sh
node outpost/studio/mod.mjs next painting-dawn-1.0.0.project.json 1.1.0 --painting painting-reframe-1.0.0.project.json --notes "Adjust the crop." --out dawn-1.1.project.json
node outpost/studio/mod.mjs validate dawn-1.1.project.json
```

The new file keeps the original project ID and contains only the new release. **A painting project and any catalog containing it embed artwork.** Importing a new version into an existing catalog retains earlier artwork too. Keep those files private unless you have permission to distribute every included image. The 2 MiB catalog limit includes the entire history.

A collection or shared setup carries pins only. If two projects target this frame, try `--winner painting=painting-dawn` when resolving a profile or collection.

## Read the results

| Command | Result |
| --- | --- |
| `validate FILE` | Checks a manifest, project, collection export, shared setup, profile or unsigned catalog. Add `--catalog BASE` to verify a catalog upgrade. A standalone manifest or profile receives structural checks. |
| `inspect FILE` | Shows document metadata or a catalog summary. Add `--project ID` or `--collection ID` to review a listing. Image bytes stay out of the terminal. |
| `resolve FILE` | Shows pins, dependency paths, selected HUD features, painting and colors. Exit code 2 indicates an unresolved selection. Invalid input or file errors use exit code 1. |

A [shared setup](../../public/outpost/schemas/setup.schema.json) uses its saved winners and must include every active dependency. Resolve schema 2 against the same release manifests as the sender. The tool checks each manifest digest. Legacy setups can match only IDs and versions. For private releases, point `--catalog` at an unsigned catalog containing those exact pins. For example, use `node outpost/studio/mod.mjs resolve outpost-setup.json --catalog revised.json` for a setup using the releases in the HUD walkthrough.

Use a stable ID of up to 46 lowercase letters, digits and single hyphens beginning with a letter. Exact project releases use `X.Y.Z`. Missing releases or incompatible versions require correcting the pins. See [Interfaces](Interfaces.md) for the full field rules.

## Hand off a catalog

Catalog import accepts a complete [Project](../../public/outpost/schemas/project.schema.json) or an [outpost-collection file](../../public/outpost/schemas/collection-file.schema.json) with `schema` 1, `collection`, `revision` and `choices`. A raw manifest lacks credits and terms. Keep files within 2 MiB of UTF-8 JSON.

For a confirmed Web Client source release, substitute its actual newer version, release notes and public HTTPS source page in this command. Omit `--source` when there is no reviewed link.

```sh
node outpost/studio/mod.mjs catalog client VERSION --notes "RELEASE NOTES" --source SOURCE_PAGE --catalog revised.json --out notice.json
```

This changes the notice, advances the catalog sequence and records the UTC time. The CLI rejects common download paths without visiting the link. Review its destination yourself. Players build from source. Keep binaries, installers, credentials, personal links and game data out of the catalog.

Review the complete change, verify creator authorization independently and retain the unsigned catalog as the next editing base. The CLI cannot prove authorship or permission. See [Hosting](Hosting.md) for separate signing and hosting steps.

## Developer resources for colors

Color projects are separate from the starter catalog. To work with [Copper Sky](../../public/outpost/resources/colors.json) and [Ice Alert](../../public/outpost/resources/ice.json), explicitly import the palette into a new catalog before resolving its accent.

```sh
node outpost/studio/mod.mjs catalog import public/outpost/resources/colors.json --out colors-dev.json
node outpost/studio/mod.mjs resolve public/outpost/resources/ice.json --catalog colors-dev.json
```

To make original colors, create a palette and then specify its exact pin when creating an accent.

```sh
node outpost/studio/mod.mjs init palette tide-pool --by "Your credit" --out tide.json
node outpost/studio/mod.mjs catalog import tide.json --out tide-dev.json
node outpost/studio/mod.mjs init accent sun-glint --by "Your credit" --palette tide-pool@1.0.0 --scene space --color F8E477 --catalog tide-dev.json --out glint.json
node outpost/studio/mod.mjs resolve glint.json --catalog tide-dev.json
```

Keep all seven color fields in both scenes. Use six uppercase RGB hex digits without a leading hash. The accent changes only `space.Highlight` here. Use the resolver’s offered IDs to review a conflict with `--winner palette=tide-pool` or `--winner space.Highlight=sun-glint`. Choosing the palette’s own ID for a highlight keeps its original color. HUD readouts combine without winners.

For other resource formats, see [Archives](Archives.md), [IFF](IFF.md), [Datatables](Datatables.md), [Strings](Strings.md) and [Textures](Textures.md). These editors work separately from project installation.
