# Client adapters

Open **Modding tools → Client settings** or go to `#adapters`. Pick a change for your local Web Client. Each release describes one preset or one set of custom values. A profile can combine several projects. Editing or saving a project leaves the running game unchanged.

## Make a cooldown project

1. Choose **Cooldown seconds** and select **Amber seconds**, **Ice blue seconds** or **Custom**. For a custom color, use the picker or enter six RGB digits. Check the displayed color and build support.
2. Enter a project name and your creator credit. Check the suggested ID, version, description, release notes and terms. The illustration identifies the project in the catalog.
3. Choose **Export project JSON** to keep a portable copy. On a compatible local gateway, **Save locally and review** adds the project to the local catalog and opens a draft for the selected profile.
4. Check the other projects in review. A collection can pin a different version. Resolve any conflicts, then approve the setup for a new launch.
5. With toolbar cooldown text enabled in the game, look at an ability that has a visible cooldown on your own ground toolbar. A timer may retain its original label if the available space or font is unsuitable.

To move those same numbers, make a separate **Cooldown placement** project. Both projects can work together. Two different colors for the same timer need a single winner.

## Find the right target

The first seven options use the presentation hooks. They depend on the relevant native view being available. The audio caption also depends on actual WebAudio output.

| Project | Where to look | Limits |
| --- | --- | --- |
| Cooldown seconds | Visible ground toolbar timers | The game calculates and rounds the time. The setting adds color and an s suffix when it fits. |
| Cooldown placement | Center or bottom of a toolbar slot | Small slots or overlapping key labels keep the native placement. |
| Minimized radar icon | The minimized ground radar window | Tints the installed image. Contact symbols are separate. |
| Radar distance label | Hover a radar contact in English | Replaces Distance with a short label. The original number and metres stay intact. |
| Toolbar shortcuts | Ground toolbar key labels | A frame follows the current binding if it fits. Change bindings in game options. |
| City markers | Visible cities on the planet map | Highlights the native city symbol and name. Existing discovery and map filters still apply. |
| Backpack sound caption | Near the focused ground toolbar | An audible, verified opening cue can show a timed English caption. Hidden views, muted cues and crowded layouts can suppress it. |

The remaining eight options use resource hooks. They operate on particular installed resources and native variants. A replacement or different revision of the source may prevent a setting from applying. See [Resource settings](Resource-settings.md) for source checks and limits.

| Project | What changes |
| --- | --- |
| Snowball icons | Both supported snowball inventory and drag icons use the installed unmounted Ewok trophy. The items themselves stay unchanged. |
| Tatooine landscape | The first Tatooine painting gets a tint at all image levels, including other frames that share its texture. |
| Starlight tint | A color tints the existing stars during the scene’s normal sky cycle. |
| Life Day ornament detail | Life Day ornament 09 uses its lighter model at middle distance. |
| Imperial cap detail | The standard male Imperial cap keeps its closer mesh for the next level of detail. |
| Gentle greeting | The untargeted wave2 greeting uses a softer wrist movement on the standard Human male rig. |
| Musician flourishes | Decorative notes take a tint across the three flourish intensities. |
| Backpack opening | The supported backpack sound plays more quietly. Existing game volume and mute controls apply. |

## Adjust custom values

Choose **Custom** on a card that offers it. The editor opens with editable starting values and checks them as you type. A color uses six hexadecimal digits in red, green and blue order. Numeric fields take whole numbers. If you enter the exact effect of an existing preset, choose that preset instead.

| Interface | Fields | Supported values |
| --- | --- | --- |
| Cooldown seconds, minimized radar icon or city markers | `tint` | Keep at least one channel at 128 or above. Use the presets for `FFD574` and `89EAFF`. |
| Cooldown placement | `anchor`, `x`, `y` | Use `center` or `bottom`. Offsets run from −8 to 8 pixels. Positive values move right or down. The bottom anchor accepts only zero or negative vertical offsets. |
| Radar distance label | `text` | Use 1–24 Latin-1 letters with optional single spaces, hyphens or straight apostrophes between words. The limit includes separators. The English tooltip adds punctuation, distance and units. It keeps the original label if a glyph is missing or the line would wrap. |
| Toolbar shortcuts | `glyphs`, `padding` | Use `square`, `round`, `braces` or `bars` and 0 or 1 space inside each edge. |
| Backpack sound caption | `durationMs` | Use 1000–8000 milliseconds. An audible repeat restarts the timer. The cue and caption words stay fixed. |
| Tatooine landscape | `tint`, `amount` | Use RGB and a 10–100 percent tint mix. |
| Starlight tint or musician flourishes | `tint` | Use RGB. Remove the setting for the original white multiplier. |
| Gentle greeting | `softening` | Use 1–23 percent. The preset uses 24 percent. |
| Backpack opening | `amplitude` | Keep 1–99 percent of the original amplitude. Use the presets for 25 or 50 percent. |

For the painting, stars and flourishes, at least one RGB channel must reach 64. Snowball icons, Life Day ornament detail and Imperial cap detail each use a fixed preset.

The original centered placement uses zero offsets. The bottom preset uses zero horizontal offset and −1 vertically. Preset shortcut frames have no inner space. The brief and extended captions use 2000 and 4000 milliseconds. The original radar label is `Distance`. Remove the label setting to restore it.

## Work from a release or file

Choose a project and version in **From the catalog**, then **Edit release**. To work from a file, use **Open JSON** with a UTF-8 project or standalone manifest up to 2 MiB. A project file opens at its latest version.

- **Credited copy** starts a separate project. Supply your own credit and check your permission to share it. The original attribution, terms and source link, when present, go into the release notes.
- **Add a version** keeps the original project ID, title, credit, terms and history. Use this only for a project you maintain. Choose a version higher than the latest release, even when starting from an older one.
- **Review original for import** sends the unchanged project file through the local import review. Edits in the form stay separate.
- **Export manifest** includes the release ID, version, interface and exact settings. It omits the project’s attribution, terms and release history. Share the project file to include those details.

An adapter manifest has no dependencies. Its `requires` object must be empty. Its `settings` must match a complete supported setting, including all the fixed source fields. The editor offers no arbitrary file paths, scripts, commands or custom media uploads.

## Create a project at the command line

From the Web Client source directory, list the exact names accepted by this edition. The JSON form includes each preset’s complete settings, interface ID, family and target. The list comes from the installed menu and needs no catalog or game files.

```sh
node outpost/studio/mod.mjs presets
node outpost/studio/mod.mjs presets web.readout/1 --json
```

Set `PROJECT_ID` to your own unused project ID and `CREDIT` to your public creator credit. These commands create a project with an amber cooldown timer, then a new release with ice blue text. Use new file names each time. The CLI refuses to overwrite a file.

```sh
node outpost/studio/mod.mjs init adapter "$PROJECT_ID" --by "$CREDIT" \
  --capability web.readout/1 --preset amber-seconds --out cooldown.json
node outpost/studio/mod.mjs validate cooldown.json
node outpost/studio/mod.mjs next cooldown.json 1.1.0 \
  --preset ice-blue-seconds --notes "Use ice blue for cooldown seconds." \
  --out cooldown-1.1.json
node outpost/studio/mod.mjs resolve cooldown-1.1.json --version 1.1.0
node outpost/studio/mod.mjs export manifest cooldown-1.1.json \
  --version 1.1.0 --out cooldown-1.1.manifest.json
```

The project starts at `1.0.0`. Add `--title` to the creation command to set a display name. The `next` command keeps the interface, creator, license and release history. Omitting both `--preset` and `--set` keeps the source setting. Supply `--version` to select a source when the project contains multiple releases. Use a new project ID to change the interface.

For custom values, pass `--set FIELD=VALUE` once per field and omit `--preset`. The `presets --json` listing includes the controls and their starting values. The CLI requires every field. Use a separate `LAYOUT_ID` for a placement project.

```sh
node outpost/studio/mod.mjs next cooldown-1.1.json 1.2.0 --version 1.1.0 \
  --set tint=9CE6B8 --notes "Use mint for cooldown text." --out cooldown-1.2.json
node outpost/studio/mod.mjs init adapter "$LAYOUT_ID" --by "$CREDIT" \
  --capability web.layout/1 --set anchor=center --set x=0 --set y=2 \
  --out placement.json
```

Open the project JSON in Outpost to review it for your catalog. Open the smaller manifest in **Client adapters** to start a separate project from that setting. Neither file includes game assets.

### Supported preset names

| Interface | Values for `--preset` |
| --- | --- |
| `web.readout/1` | `amber-seconds`, `ice-blue-seconds` |
| `web.layout/1` | `center-in-slot`, `bottom-of-slot` |
| `web.icons/1` | `amber-radar`, `ice-blue-radar` |
| `web.strings/1` | `range`, `dist` |
| `web.input-hints/1` | `square-brackets`, `parentheses` |
| `web.map-style/1` | `amber-cities`, `ice-blue-cities` |
| `web.captions/1` | `brief-2-seconds`, `extended-4-seconds` |
| `web.appearance/1` | `unmounted-ewok-trophy` |
| `web.texture/1` | `amber-daylight`, `blue-twilight` |
| `web.material/1` | `ice-blue`, `warm-gold` |
| `web.static-mesh/1` | `lighter-middle-distance` |
| `web.skin/1` | `detailed-second-level` |
| `web.emote/1` | `relaxed-wrist` |
| `web.effects/1` | `lavender-notes`, `golden-notes` |
| `web.sound/1` | `softer-half-amplitude`, `quiet-quarter-amplitude` |

Use `--catalog` with the intended unsigned catalog when checking a project or resolving a collection or profile. The `effects` list identifies each selected setting and its contributing releases. For competing settings, rerun `resolve` with `--winner TARGET=ID` for each disputed target. Use the target printed by `presets` and the project ID of an included release. This checks the selection locally. It leaves the saved profile unchanged.

## Keep your edits

Drafts stay in the current tab, including separate edits for the copy and the new version. Return to **Client adapters** for links to other unfinished projects. **Undo load** restores the previous editor state for that address. **Discard draft** clears both modes and the undo step after confirmation.

If an original project changes or disappears, export your version or **Move edits to a credited copy**. Export any existing copy first to protect its edits. Supply the new credit and check the new ID before saving.

Download your project before reloading or closing the tab. A link such as `#adapters/new/web.readout/1` opens the setting on another installation. It carries no unsaved work.

## Check the result and recover

**Build support detected** checks the selected setting against the local build. Existing presets keep their original three-byte records. A custom value needs revision 2 of the relevant presentation or resource adapter. A build that supports only presets can still use those presets. The actual scene, source files, font, layout and sound output still matter. If review is unavailable, save or export the project and check the selected local build and profile.

Open **Library → Gateway setup → Client setting receipts** after launching. A pending profile needs one complete startup confirmation. Later reports can only update the observations for that accepted launch.

- **Ready · awaiting use** means the client registered the setting. A relevant event, such as hovering a contact or opening a backpack, may trigger it later.
- **Applied** means at least one view reported native use. It cannot certify every view or an in-game acceptance check.
- **Failed after startup** means the setting became unavailable. Other settings keep reporting independently. **Use and failure both reported** can mean it worked before failing or that different views reported different outcomes.

The gateway keeps these reports in memory across its views. Reopen the library for fresh observations. A later failure leaves the approved profile unchanged. Check the selected options and original game files. To stop using the profile, choose **Restore original settings on next restart** and restart the gateway after leaving the game.

Matching requests can share a native setting. A different setting for the same target needs a choice in profile review. If the selected provider disappears, review the remaining projects again. Remove all providers for a target, including any collection pins, to return to its original behavior on a fresh launch.
