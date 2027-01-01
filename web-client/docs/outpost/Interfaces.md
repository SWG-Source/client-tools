# JAFFM Outpost v1 author interfaces

[Browse the engine interface guide](#interfaces) to go from a player goal to the owning system. Each interface lists the implementation in this build and a separate design goal. The guide groups 20 personal Web Client choices, four release builders and 40 server script operations.

**Start with a ground HUD project.** Choose one or more built-in features in a `web.hud/1` manifest. Package it in a project with creator credit, permission terms and release notes. Use the [creator tools](Toolbox.md) to prepare a file, then open the project JSON in JAFFM Outpost to inspect it before adding it to a local catalog.

**Share a collection to offer choices.** Share a setup when the recipient wants the exact selection. Both files refer to project releases by ID and version. A painting project embeds your artwork. A new setup carries the release pin and a digest of its manifest. Send any missing local projects separately, with permission.

## Choose the project class

| Class | What the author supplies | How projects combine |
| --- | --- | --- |
| `web.hud/1` | Built-in ground HUD feature names | Combine the selected features once each. |
| `web.typography/1` | Size of your ground health and action values | Select a paired size and fallback on a build with this pilot. |
| `web.painting/1` | Opaque artwork for a single reviewed texture | Use one winning painting across matching frames. |
| `web.palette/1` | Complete ground and space color maps | Select one palette. |
| [`web.accent/1`](Accents.md) | One highlight for an exact palette release | Select one highlight per scene. |
| [Presentation settings](Client-adapters.md) | One preset or typed customization for a built-in readout, layout or visual setting | Resolve one value per target. |
| [Resource settings](Resource-settings.md) | One supported adjustment to an installed resource | Select one value per target and satisfy any galaxy file requirements. |

Each personal release has one capability. A collection can mix classes. Galaxy projects use a separate delivery format. Files from the other editing tools need an accepted manifest type before JAFFM Outpost can apply them.

## Choose a schema

Use [JSON Schema Draft 2020-12 files](../../public/outpost/schemas/) from the same checkout as the client. Keep the directory together. All references resolve relative to the containing schema. Associate the entry file in your editor or register the schemas under their filenames in a validator. JAFFM Outpost rejects extra fields, including a `$schema` field added to a mod.

| Document | Schema | Contents |
| --- | --- | --- |
| Project file | [project.schema.json](../../public/outpost/schemas/project.schema.json) | One project with 1–256 releases. The entire object travels without a wrapper. |
| Release data | [manifest.schema.json](../../public/outpost/schemas/manifest.schema.json) | One [HUD](../../public/outpost/schemas/hud.schema.json), [typography](../../public/outpost/schemas/typography.schema.json), [painting](../../public/outpost/schemas/painting.schema.json), [palette](../../public/outpost/schemas/palette.schema.json), [accent](../../public/outpost/schemas/accent.schema.json) or [client adapter](../../public/outpost/schemas/adapters.schema.json) manifest. |
| Galaxy definitions | [definitions.schema.json](../../public/outpost/schemas/definitions.schema.json) | One creator project with up to 128 operations. Maintainer and operator inputs stay separate. |
| Catalog collection | [collection.schema.json](../../public/outpost/schemas/collection.schema.json) | A curator's listing with 1–256 revisions. |
| Shared collection | [collection-file.schema.json](../../public/outpost/schemas/collection-file.schema.json) | `kind` set to `outpost-collection`, `schema` set to `1`, full `collection`, selected `revision` and `choices`. |
| Local profile | [profile.schema.json](../../public/outpost/schemas/profile.schema.json) | Local identity, independent pins, selected collections and winners. |
| Shared setup | [setup.schema.json](../../public/outpost/schemas/setup.schema.json) | `kind` set to `outpost-setup`, `schema` set to `2`, public `name`, active `items`, `winners` and ordered `manifestSha256` digests. The reader also accepts legacy schema 1. |
| Unsigned catalog | [catalog.schema.json](../../public/outpost/schemas/catalog.schema.json) | Client announcement and up to 2,048 listings per group. See [Hosting](Hosting.md) for the separate signed feed format. |
| Galaxy delivery | [delivery.schema.json](../../public/outpost/schemas/delivery.schema.json) | Optional `delivery` on a catalog feature. It identifies the upstream launcher instructions, client update and server kit revision. |
| Player file list | [client.schema.json](../../public/outpost/schemas/client.schema.json) | An operator's `outpost.client/1` receipt for a particular galaxy, TRE and 34 client resources. |
| Decoration item list | [pack-items.schema.json](../../public/outpost/schemas/pack-items.schema.json) | Input to the decoration drafting command. |
| Decoration pack | [pack.schema.json](../../public/outpost/schemas/pack.schema.json) | Operator proposal for 1–64 items pinned to a furniture inventory. |
| Gameplay declaration | [content.schema.json](../../public/outpost/schemas/content.schema.json) | Operator proposal for 1–64 title, assembly or Chronicler effects. |
| Reusable types | [common.schema.json](../../public/outpost/schemas/common.schema.json) | Reference a definition such as `common.schema.json#/$defs/pin` for a single project and version. |

## Edit a galaxy proposal

Associate the item list, decoration pack and gameplay schemas in your editor with the files you use for those roles. For example, associate `*.items.json`, `*.pack.json` and `*.content.json` respectively. Those endings are optional. Keep the shared schema beside them. A pack also needs the item-list schema.

The editor can identify unsupported effect names, missing pins, extra members and a recipe without four distinct pieces. A complete declaration still needs the [decoration planner](Packs.md) or the [gameplay planner](Content.md). Only the planner sees your selected inventory, the other projects and the previous definitions. The operator reviews the [complete set](Review-set.md) before approving any change. Keep these proposals out of player imports.

## Make a HUD release

A project needs `id`, `title`, `by`, `description`, `art`, `license` and `releases`. Pick a built-in illustration from the schema. The optional `source` is an HTTPS page without credentials. Each release holds `manifest`, `publishedAt` and `notes`. Use UTC with milliseconds, as in `2026-12-30T12:03:19.000Z`.

The [bundled catalog](../../public/outpost/catalog.json) includes Numeric Vitals by Outpost contributors. Its manifest uses the project ID `numeric-vitals` and the built-in feature name `vitals`.

```json
{
  "id": "numeric-vitals",
  "version": "1.0.0",
  "capability": "web.hud/1",
  "requires": {},
  "features": ["vitals"]
}
```

Use exactly these five fields. Leave `requires` empty. Choose one to three distinct names in `features`. The [model](../../public/outpost/model.mjs) exports the read-only `HUD_FEATURES` mapping. Authors supply names. The client uses the numeric flags internally.

| Feature name | Flag | Ground HUD display |
| --- | --- | --- |
| `vitals` | 1 | Your current and maximum health and action, with percentages |
| `precision-target` | 2 | Active target range in tenths of a meter at close range and health percentage when already visible |
| `radar-compass` | 4 | Camera bearing in degrees and compass direction beside the radar range |

HUD projects combine their feature lists. If two projects request the same feature, the resolver keeps both project pins and enables that feature once. Removing one project leaves the feature selected while another still supplies it. HUD-only profiles use `"winners": {}` and need no palette.

### Enlarge health and action numbers

In [HUD text](#typography), select the exact version of a HUD project that includes `vitals`. Check its other features too. Choose `larger` or `largest`. With `stock` fallback both values return to their usual size if either would not fit. With `step-down` the game can try the smaller enlargement first. The engine controls fonts. Chat, target values, other characters and the space HUD stay unchanged.

The [typography manifest](../../public/outpost/schemas/typography.schema.json) pins one HUD in `requires`. Both readouts form the target `ground.self.vitals.text`. Size, fallback and the exact HUD dependency must agree for two projects to combine. To settle a conflict, put the winning text project ID under that target in `winners`. A losing project’s HUD still applies if another active choice or an independent pin requires it.

The pilot needs a compatible build. A client without the new exports cannot launch this selection. Keep the release in a compatible catalog because older readers may reject unknown manifests. Live rendering still needs verification.

For individually selectable options, make a collection. **Field Kit** (`pilots-field-kit`, revision 1) requires Numeric Vitals and offers Precision Target and Radar Compass independently. Choosing only Radar Compass adds its project ID `"radar-compass"` to the selection's `choices`. The resolver reads the pinned manifests and returns `["radar-compass", "vitals"]` in `hud`.

## Describe a galaxy project

[Galaxy definitions](Definitions.md) prepare proposals for the operator. Use [the release compiler](Operations.md) for the effective values, conflict checks, migrations, signatures, installation plan and required player files. A catalog listing is a separate decision.

The catalog's top-level `features` array holds galaxy listings. A feature describes what the player and the operator need. Adding `delivery` requires a GitHub repository as `source`, the full commit ID of its server kit, HTTPS launcher instructions and a client release page. Include the galaxy name, client update version, exact byte count and lowercase SHA-256. Keep the galaxy fixed and advance the delivery version whenever these details change.

An operator building [Razor Crest for a home galaxy](Galaxy-files.md) generates a separate `client.json` with that galaxy's own version and digests. [validateClient](../../public/outpost/client.mjs) checks the supported kit revision and exact set of resource names. Compare the file hashes separately to confirm player content. Ask the operator to verify server deployment. Keep galaxy files and [community rankings](Community.md) out of profile manifests.

## Package a personal painting

`web.painting/1` changes the image in **every matching frame on the player's screen**. It creates no new in-game item and leaves other players' views unchanged. Use artwork you own or have permission to share. Keep source game files out of the project. A project export contains the encoded image, so review the entire history before sending it.

Use `id`, `version`, `"capability": "web.painting/1"` and `"requires": {}` plus these three fields.

| Field | Required value |
| --- | --- |
| `targetId` | `tatooine-gallery-02`, exported as `PAINTING_TARGET` |
| `baseSha256` | `708b39f2bbcf5e57dbbc00462cd57e02f6c48fb2fb9624ddc2ec4f678416d6a2`, exported as `PAINTING_BASE` |
| `bc1` | The complete opaque BC1 mip chain in canonical, padded standard Base64 |

The digest identifies the original texture the client must find in the player's installation. Keep it fixed when the artwork changes. The client must support painting replacement and verify that base before using the image. The manifest accepts no file path, URL, external image reference or drawing instructions.

### Image limits

1. Encode ten square mip levels in descending order, from 512 × 512 through 1 × 1. Store only the BC1 blocks. Omit the DDS header and any trailing data.
2. Use **21,847 eight-byte blocks** for a total of **174,776 bytes**. All 16 texel selectors in every block must be opaque, including padding in the 2 × 2 and 1 × 1 levels. Read the two 16-bit endpoints in little-endian order. When `c0 <= c1`, selector 3 (binary `11`) is transparent and invalid anywhere in the block. When `c0 > c1`, all four selectors are opaque.
3. Encode the bytes as **233,036 ASCII characters** using standard Base64 with one final `=`, no whitespace and no data URL prefix. The schema checks the length, alphabet and padding. `decodePaintingBC1(bc1)` checks canonical encoding and every block's opacity, then returns a `Uint8Array`. Use `validateManifest` to check the full release manifest, including its base digest.

The 2 MiB JSON limit includes the entire release history. Nine encoded paintings alone exceed that limit. At most eight painting releases can fit in any one project or catalog, and other content reduces the remaining space.

### Choose a painting

One painting resolves automatically. With multiple candidates, set `winners.painting` to the chosen **project ID**. A stale choice needs review. The resolver keeps only the winner in `active`. HUD and color choices remain independent. The resolved `painting` is either `null` or an object containing exactly `targetId` and `bc1`. The model's `validatePainting` checks this compact object.

## Developer resources for colors

Palette and accent projects remain available separately from the starter HUD catalog. [Copper Sky](../../public/outpost/resources/colors.json) and [Ice Alert](../../public/outpost/resources/ice.json) are editable project files by Outpost contributors. Import the palette first. Palette Studio can also reopen a palette manifest by itself.

A **`web.palette/1`** manifest supplies `id`, `version`, `capability`, empty `requires`, a unique `key`, a label of up to 48 Unicode code points, and complete `ground` and `space` maps. Each map needs `AccentDark`, `AccentLight`, `BaseDark`, `BaseLight`, `Highlight`, `TextDark` and `TextLight`. Encode each opaque RGB color as six uppercase hex digits. Review text against both backgrounds in both scenes.

A **`web.accent/1`** manifest changes only `Highlight` in one scene. Ice Alert uses `"requires": { "copper-sky": "1.3.0" }`, `"scene": "ground"`, `"field": "Highlight"` and `"color": "8BDAFF"`. The dependency key is a project ID. Copper Sky uses `copper-sky` as its ID and `copper_sky` as its palette key. To support a different Copper Sky release, publish a new accent version with the new exact dependency.

## Preserve identity and compatibility

- **Authors** choose IDs of 1–46 lowercase ASCII letters, digits and single internal hyphens, beginning with a letter. Palette keys use up to 32 lowercase ASCII letters, digits and underscores, beginning with a letter. Both exclude `base`, `prototype` and reserved object names. Every release shares the project ID, capability and, for a palette, key. Use a fresh ID and key for a separate derivative, respect the license and retain attribution.
- **Releases** use exact `x.y.z` versions. Each number is 0–999999 without leading zeros. Only the client announcement accepts prerelease or build metadata. Choose a version above the previous highest release. Keep published records intact, including dates and notes.
- **Curators** own collection membership. Project IDs and collection IDs have separate namespaces. Put 1–64 distinct project pins across `required` and `optional` together. Each pin has `project` and `version`. Every revision must resolve against the catalog. Append a higher revision for changes. The shared `choices` list contains only optional project IDs offered by the selected revision.
- **Catalog maintainers** preserve every listing, credit, source binding, license, release and revision. Changed catalogs require a higher `sequence`, a publication time at least as recent and no client downgrade. Sequences and revisions are integers from 1 to 999999. A feature describes a source project and its galaxy requirement. It cannot supply an installable pin.
- **Players** own profiles and conflict choices. The profile holds up to 64 independent pins and 64 collection selections. An update leaves those pins in place until reviewed. Publishing a new collection revision does not update existing selections.

## Check data in your own tool

The schemas catch missing and unknown fields, value formats and individual list bounds. The [parser](../../public/outpost/parse.mjs) and [model](../../public/outpost/model.mjs) also check file size, duplicate JSON keys, Unicode, calendar dates, URL parsing, identity across fields, combined limits and dependencies. The model's validators return their input on success and throw an error on failure.

For example, an ES module in `web-client/` can inspect a new project against an existing catalog without writing to it.

```js
import { parseData } from './public/outpost/parse.mjs';
import { validateCatalog, validateProject } from './public/outpost/model.mjs';

export function readNewProject(bytes, catalog) {
  if (bytes.byteLength > 2 * 1024 * 1024) throw new Error('Project exceeds 2 MiB.');
  const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const project = validateProject(parseData(json));
  validateCatalog({ ...catalog, projects: [...catalog.projects, project] });
  return project;
}
```

1. Decode UTF-8 strictly. `parseData(text)` accepts JSON up to 2 MiB and 32 nesting levels. Use visible plain text. Descriptions and notes may contain LF or CRLF line breaks.
2. Use `validateRef`, `validateManifest` or `validateProject` for individual records. `validateCatalog` checks all releases together, including palette key collisions and each accent's exact, separate palette. For an update, merge the candidate history and call `validateUpgrade(previous, next)`. `stable(value)` sorts object keys recursively and keeps array order. `compareVersions(a, b)` compares version precedence.
3. Call `validateCollection(collection, catalog)` or `validateCollectionExport(file, catalog)` for the shared wrapper. Their `Shape` variants help diagnose incomplete imports. Full validation checks every revision, each mandatory dependency and each optional release against mandatory versions. Two alternatives can still conflict when chosen together.
4. Call `validateProfile(profile)`, then [`resolveProfile(catalog, profile)`](../../public/outpost/resolve.mjs). Inspect `issues` for missing pins or incompatible versions and `conflicts` for choices. Show `providers` to explain where a pin came from. Resolve both lists before using the sorted, unique `hud` feature names and optional `palette`, `painting` and `typography`. Without add-ons a HUD-only selection has all three values set to `null`.

Color choices use `winners` to map `palette`, `ground.Highlight` or `space.Highlight` to a project ID. A scene can keep the palette's own color by naming the palette. Choosing `copper-sky` for `ground.Highlight` leaves Ice Alert in the profile but removes it from the active selection.

A setup's `items` are the resolver's `active` pins. Include 1–2,048 distinct projects, every contributing HUD project, the selected painting if any and every active dependency. Omit local profile IDs, collection history, inactive items, artwork bytes and the computed `hud` list. The [share reader](../../public/outpost/ui/share.mjs) resolves the pins again in the recipient's catalog. A new share code begins with `OUTPOST2.` followed by unpadded base64url of the UTF-8 JSON. Anyone with the code can read its contents.

In schema 2, map each pin in order to the corresponding release manifest. Serialize that manifest with [`stable`](../../public/outpost/model.mjs), encode it in UTF-8 and record the SHA-256 digest as 64 lowercase hexadecimal digits. The `manifestSha256` array must contain exactly one digest per pin. The reader rejects mismatched manifests even when a version number matches. These digests cover the manifests. Keep checking the publisher, license and provenance of external files.

A setup with more than 64 pins is presented as groups of up to 64. Review the full plan before importing the new local collections. A legacy `OUTPOST1.` code carries schema 1, up to 64 pins and no digests. Its comparison can establish only that IDs and versions match.

The [local gateway](../../lib/native-app.js) binds a separate `web.profile/1` launch payload after approval. It contains a numeric HUD mask from 0 to 7, a palette or `null` and an optional compact painting. At least one effect is required. The gateway limits this payload to 4,096 bytes without a painting and 245,760 bytes with one. Profiles with a text size use `web.profile.vitals/1`. They require the vitals mask bit and one closed `typography` record in the same byte budget. Other profiles retain the original descriptor and payload. Keep this client-generated data out of author files and shared setups.

A launch without a text-size request still sends only its generation when the selected effects register. A vitals launch adds a numeric placement status. The [native contract](Typography.md) describes pending, requested, fallback and failure states. A launch report cannot attest to every later frame or another view.

## Inspect a build or plan a galaxy release

- Use [build inventory](Surface.md) on locally compiled loader and module files to identify candidate interfaces before opening the client.
- Use the [appearance inspector](Appearance.md) to trace the reviewed redirect pair. Its report cannot mount resources.
- [Decoration packs](Packs.md) propose new item identities and paired source templates. [Content plans](Content.md) describe existing title, relic and assembly bindings. The [set reviewer](Review-set.md) checks multiple declarations and a previous set together. All three keep deployment under galaxy control.

## Propose another typed interface

The client owns the 20 personal implementations. The galaxy owns the 44 release and script interfaces. A project cannot register a handler, run code, select a filesystem path or install a galaxy feature.

For a new capability, submit a client source change for review. Give the interface an explicit major version, define a closed data schema, add it to the manifest union and implement matching validation in the model. Specify dependency rules, allowed targets, value and size limits, conflict choices and how to restore the previous state. Update the resolver, author tools and review UI together. Implement the effect in trusted client code and reject unsupported builds or modes. Keep prior interfaces available for pinned releases. An incompatible change needs a new interface major.

A schema match establishes file structure. Claim gameplay support only after verifying the effect and its removal in the actual client for each supported mode.
