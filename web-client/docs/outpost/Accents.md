# Change one palette highlight

Choose **Creator tools → Palette accent** in Outpost, or open `#accent`. An accent changes the **Highlight** color of one palette release on the ground or in space. The other scene and the six remaining color roles keep the palette’s values.

## Pick the palette

Select a project and exact version under **Required palette and version**. Check the creator and license. The version is part of the requirement, so a newer palette will not automatically replace it.

If the catalog has no palettes, choose **Create a palette**. In the palette editor, choose **Download project**. Return to **Palette accent**, choose **Open palette project JSON** and select the downloaded project. A standalone palette manifest lacks the project credit and terms.

A palette opened from a file is a reference in this tab. You can export your accent right away. To save locally, choose **Review palette for import**, inspect the file in **Open**, then import the palette separately. Return to the same accent editor address in this tab. All versions required by the accent’s release history must be in the local catalog.

If the file lacks the selected version, cancel the proposed switch to keep your existing requirement. If the catalog and file give different colors for the same release, ask the palette’s maintainer to issue a distinct version.

## Compare and share

1. Choose **Ground** or **Space**. Pick a swatch, use the color picker or enter a six-digit hex value such as `F5CB85`. **Use original** copies the palette’s existing highlight.
2. Compare the original and proposed colors with the palette’s dark text. A contrast ratio of 4.5 to 1 is a useful guide for ordinary text. These swatches show one color pair. Check the actual controls in the selected scene before relying on their readability.
3. Give the project a name, unique ID, version, credit, license, description and release notes. Check both projects’ terms before distributing either file.
4. Choose **Export project JSON** to keep the accent’s history and credit. Share that project and tell players which palette release to obtain separately. **Export manifest** carries only the settings and requirement.
5. In the local Web Client, **Save locally and review** opens a profile draft when the build and profile allow it. If only **Save to local catalog** is available, follow the explanation below the button. Saving the project alone leaves the active setup unchanged.

During review, select the exact base palette. A different active palette leaves the accent inactive. For competing accents, choose one highlight per scene or keep the palette’s original color. A conflicting version from a collection needs a compatible release selection before application.

## Revise a project

Use `#accent/<project-id>/<version>` for a specific catalog release, or **Open accent JSON** for a saved project or manifest. A project file opens at its highest version. **Credited copy** keeps the original creator and terms in the new release notes. Maintainers can use **Add a version** to preserve the existing identity, credit and history. A standalone manifest has no license or creator details.

Edits stay in this tab while you visit another Outpost page. Return to the same address to resume. **Undo load** restores the previous source. **Discard draft** asks before clearing both modes and the undo record. Download the project before closing or reloading the tab.

If the original project changes while a version is in progress, export the draft for safekeeping or choose **Move edits to a credited copy**. Export any pending edits in the copy first. Supply a fresh ID, your credit and terms before saving that copy.
