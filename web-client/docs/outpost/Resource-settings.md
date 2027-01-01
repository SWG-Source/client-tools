# Adjustable client resources

Open [Client adapters](Client-adapters.md) in Creator tools. Choose the effect and its custom controls, then save the setting as a project. Review conflicts in your profile before starting a new Web Client. Changes apply to that launch. To return to the original presentation, remove the project from the profile and start again.

The five controls below use the same verified game files as their named presets. A project carries settings only. The snowball inventory icons, Life Day ornament detail and Imperial cap detail still offer their original fixed choices.

## Choose a setting

Colors use six uppercase hexadecimal digits in red, green, blue order. Omit the leading hash mark in a parameter file. Each channel runs from 0 to 255. Keep at least one channel at 64 or above. Percentages are whole numbers.

| Resource | Adjustable fields | What to expect |
| --- | --- | --- |
| Tatooine landscape · `web.texture/1` | `tint` and `amount` from 10 to 100 | A cool `93D8EE` tint at 65% mixes the light and shadow of the first Tatooine painting into the selected color. White mixes in grayscale. The frame and second painting keep their own textures. |
| Starlight tint · `web.material/1` | `tint` | Try `CCBAFF` for lavender stars. Look when the ground sky fades the stars in. Use Ice blue for `B8D7FF` or Warm gold for `FFDAA8`. White is the original color. |
| Gentle greeting · `web.emote/1` | `softening` from 1 to 23 | At 12%, the right wrist moves partway toward neutral near the middle of your untargeted `wave2` on the standard Human male rig. The effect eases to zero at both ends. Relaxed wrist gives the original 24% preset. |
| Musician flourishes · `web.effects/1` | `tint` | Try `72EDCA` for a cool tint. The color multiplies the existing decorative notes at all three strengths. White would leave them unchanged. Timing, particle counts and music stay the same. |
| Backpack opening · `web.sound/1` | `amplitude` from 1 to 99 | At 70%, each sample retains up to 70% of its original amplitude. This percentage is independent of the interface volume control. Use Quiet at 25% or Softer at 50%. The game still controls muting and playback. |

For a white star field or unchanged musician notes, remove that setting. The editor rejects these no-op colors and directs exact preset values to the corresponding named choice.

## Authoring and interoperability

The [resource adapters](../../public/outpost/adapters/resources.mjs) expose `custom.controls` and editable starting values in `custom.initial`. Pass all controls to `custom.create` for the complete settings object. `custom.values` recovers editable parameters and `custom.schema` describes the full custom form. Preserve the generated fixed fields, including the source, dimensions, timing or cue metadata where present.

Each named preset keeps its original three bytes. A custom resource requires `swg_resources_revision_v1()` to return `2`. The [native reader](../../native/app/src/WasmResources.cpp) accepts exactly the following unsigned byte sequences. Each letter represents one byte.

| Setting | Record | Manifest details |
| --- | --- | --- |
| Painting | `1 14 255 R G B amount` | The original DDS identity and ten image levels accompany `tint` and `amount`. Custom output is computed locally. |
| Stars | `1 15 255 R G B` | The `value` array holds the three integer channels. |
| Greeting | `1 18 255 softening` | The fixed wrist clip and `softening` share the original timing and rig. |
| Flourish | `1 19 255 R G B` | The `color` field holds the six-digit tint on the original soft tier. |
| Opening | `1 20 255 amplitude` | The `backpack.scaled` recipe carries the amplitude with the original cue and format. |

The client copies each validated record once before startup and seals the selection. A missing or changed source, unsupported control or incompatible required galaxy file stops the affected selection. Recheck the installation and profile before retrying. No record can name another file, supply audio or substitute a shader.

## What the native check establishes

- The source check resolves the pinned files through the game's mounted search order. It opens an independent stream and leaves the game's preloads intact. If a one-use preload prevents a reliable reading, the check refuses the setting. The painting transformation preserves the DDS header, all BC1 selectors and the transparency mode of each block. A block keeps its original endpoints if recoloring would change that mode. This can make the tint less uniform at strong settings.
- The backpack transformation keeps all 11,755 mono samples at 22,050 Hz. It rounds scaled samples toward zero, checks the peak against the selected percentage, and rejects increases in individual magnitudes or total energy. The original waveform remains available to other cues.
- Native status `1` means staged. Status `3` means the installed sources passed and the game still needs to use the setting. Status `2` means a matching native consumer accepted it. Status `0` means absent and a negative result means rejection. A status alone cannot establish what a player saw or heard.
