# Held files and excluded SDKs

**You can [build the Web Client](README.md#first-build) without restoring any files on this list.** Use the inventory to check which copy of a file the repository excludes.

| Look up | Entries |
| --- | ---: |
| [Excluded SDK directories](#third-party-sdk-directories) | 41 |
| [Individual files outside the repository](#files-held-669) | 669 |
| [Source history](#source-history-5) | 5 |

The five history records cover one earlier file still in the checkout, one proposed audio file and three paths also listed among the 669 held files.

To look up a filename, search from the repository root. Check the **whole path** for each match.

```sh
grep -nF 'ShaderPrimitiveSorter.cpp' native/HELD.md
```

The two table entries for `ShaderPrimitiveSorter.cpp` refer to the copy under `platform/`. The build uses the file in `source/engine/client/library/clientGraphics/src/shared/`.

## Third-party SDK directories

The repository omits proprietary SDKs and vendor code that cannot be redistributed. The [platform replacements](README.md#platform-replacements) describe the libraries and services the game uses.

The [source check](../test/native-source-held-hygiene.test.js) looks for each directory under both `native/` and `native/source/`. The entry for `external/3rd/library/dpvs` includes four files modified for the port. They have no separate rows in the file inventory.

<details>
<summary>Libraries from Alienbrain through Mozilla (17)</summary>

- `external/3rd/library/alienbrain110`
- `external/3rd/library/alienbrain122`
- `external/3rd/library/alienbrain123`
- `external/3rd/library/ati_compress`
- `external/3rd/library/atiDxtc`
- `external/3rd/library/atlmfc`
- `external/3rd/library/bink`
- `external/3rd/library/debugHelp`
- `external/3rd/library/DejaInsight`
- `external/3rd/library/dimm`
- `external/3rd/library/directx9`
- `external/3rd/library/dpvs`
- `external/3rd/library/java`
- `external/3rd/library/lcdui`
- `external/3rd/library/lcdui_src`
- `external/3rd/library/libjpeg`
- `external/3rd/library/libMozilla`

</details>

<details>
<summary>Libraries from Maya through VTune (20)</summary>

- `external/3rd/library/maya4`
- `external/3rd/library/maya5`
- `external/3rd/library/maya7`
- `external/3rd/library/maya8`
- `external/3rd/library/meshifier`
- `external/3rd/library/miles`
- `external/3rd/library/miles-7.2e`
- `external/3rd/library/ms_unicode`
- `external/3rd/library/nvtristrip`
- `external/3rd/library/oracle`
- `external/3rd/library/oracle_win32`
- `external/3rd/library/perforce`
- `external/3rd/library/platform`
- `external/3rd/library/qt`
- `external/3rd/library/soePlatform`
- `external/3rd/library/stationapi`
- `external/3rd/library/trackIR`
- `external/3rd/library/videocapture`
- `external/3rd/library/vivox`
- `external/3rd/library/vtune`

</details>

<details>
<summary>Applications and build tools (4)</summary>

- `external/3rd/application/DXTex`
- `external/3rd/application/UiBuilder`
- `external/3rd/application/UiFontBuilder`
- `external/3rd/application/UnicodeTester`

</details>

## Files held (669)

Each path starts at `native/`. The [library build](build-all.sh) and [graphics build](build-graphics-set.sh) read the C++ rows before compilation. If a library needs a listed source file and the build tree lacks it, the script stops and names the file.

The Web Client builds the game, scene, options, graphics and terrain code from `source/`. Those files retain their original notices and omit internal test controls. The entries under `platform/` and `patches/` refer to separate copies.

<details>
<summary>Windows SDK header, test data and client source copies (8)</summary>

| Path | Why held |
| --- | --- |
| `source/engine/shared/application/AddressToLine/Dbghelp.h` | Microsoft SDK header for Debugging Tools for Windows |
| `app/tests/skin_abyssin_m_body_l0.bin` | Binary test data |
| `app/tests/skin_hum_f_body_l0.bin` | Binary test data |
| `app/tests/skin_hum_m_body_l0.bin` | Binary test data |
| `patches/engine/client/library/clientGame/src/shared/core/Game.cpp` | undecided QA control |
| `platform/engine/client/library/clientGraphics/src/shared/RenderWorld.cpp` | undecided QA control |
| `platform/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSorter.cpp` | undecided QA control |
| `platform/engine/client/library/clientGraphics/src/win32/Graphics.cpp` | undecided QA control |

</details>

### Engine applications

<details>
<summary>Animation editor (37)</summary>

| Path | Why held |
| --- | --- |
| `source/engine/client/application/AnimationEditor/ui/images/action_generator_animation.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/action_weight.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/animation_action.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/bullet_grey.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/bullet_orange.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/directional_animation.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/directional_choice_animation.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/folder_blue_open.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/folder_blue.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/folder_green_open.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/folder_green.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/folder_grey_open.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/folder_grey.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/folder_orange_open.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/folder_orange.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/folder_red_open.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/folder_red.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/folder_yellow_open.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/folder_yellow.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/idle_logical_animation_name.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/letter_s_dark_red.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/locomotion_logical_animation_name.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/logical_animation_name.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/max_time.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/min_time.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/priority_blend_animation_choice.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/priority_blend_animation.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/proxy_animation.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/selection_value.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/speed_animation.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/speed_choice_animation.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/state_link.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/string_selector_animation.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/track_choice.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/variable_name.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/yaw_animation_choice.png` | PNG image |
| `source/engine/client/application/AnimationEditor/ui/images/yaw_animation.png` | PNG image |

</details>

<details>
<summary>Bug reports and character information (38)</summary>

| Path | Why held |
| --- | --- |
| `source/engine/client/application/BugTool/ui/images/action_generator_animation.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/action_weight.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/animation_action.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/bullet_grey.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/bullet_orange.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/directional_animation.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/directional_choice_animation.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/folder_blue_open.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/folder_blue.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/folder_green_open.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/folder_green.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/folder_grey_open.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/folder_grey.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/folder_orange_open.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/folder_orange.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/folder_red_open.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/folder_red.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/folder_yellow_open.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/folder_yellow.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/idle_logical_animation_name.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/letter_s_dark_red.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/locomotion_logical_animation_name.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/logical_animation_name.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/max_time.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/min_time.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/proxy_animation.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/selection_value.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/speed_animation.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/speed_choice_animation.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/state_link.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/string_selector_animation.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/track_choice.png` | PNG image |
| `source/engine/client/application/BugTool/ui/images/variable_name.png` | PNG image |
| `source/engine/client/application/CharacterInfoTool/bin/CharacterInfoTool.jar` | Binary content |
| `source/engine/client/application/CharacterInfoTool/bin/CharacterInfoToolUI.jar` | Binary content |
| `source/engine/client/application/CharacterInfoTool/bin/ojdbc14_g.jar` | Binary content |
| `source/engine/client/application/CharacterInfoTool/bin/ojdbc14.jar` | Binary content |
| `source/engine/client/application/CharacterInfoTool/SWODB.jpg` | JPEG image |

</details>

<details>
<summary>Client effects editor (83)</summary>

| Path | Why held |
| --- | --- |
| `source/engine/client/application/ClientEffectEditor/src/win32/icon1.ico` | Windows icon |
| `source/engine/client/application/ClientEffectEditor/ui/images/action_generator_animation.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/action_weight.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/animation_action.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/bullet_grey.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/bullet_orange.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/ClientEffectEditor.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/directional_animation.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/directional_choice_animation.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/folder_blue_open.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/folder_blue.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/folder_green_open.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/folder_green.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/folder_grey_open.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/folder_grey.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/folder_orange_open.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/folder_orange.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/folder_red_open.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/folder_red.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/folder_yellow_open.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/folder_yellow.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_1downarrow.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_align_to_terrain.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_apply_transform.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_back.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_bookmark_add.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_bookmark_folder.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_bookmark.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_bookmark_red_add.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_bookmark_red_folder.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_bookmark_red.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_bookmark_red_toolbar.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_bookmark_toolbar.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_bottom.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_center_ghosts.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_center_selection.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_console.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_down.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_drop_to_terrain.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_editcopy.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_editcut.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_editdelete.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_editpaste.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_edit.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_fileopen.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_finish.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_fit_ghosts.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_fit_selection.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_forward.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_gear.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_hud.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_random_rotate.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_redo.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_reload.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_revert.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_rotate_decrement45.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_rotate_increment45.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_rotatemode_pitch.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_rotatemode_roll.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_rotatemode_yaw.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_rotate_reset.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_start.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_top.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_undo.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_up.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_action_window_new.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_filesys_network.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_mime_document2.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/hi16_mime_document.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/idle_logical_animation_name.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/letter_s_dark_red.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/locomotion_logical_animation_name.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/logical_animation_name.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/max_time.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/min_time.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/proxy_animation.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/selection_value.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/speed_animation.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/speed_choice_animation.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/state_link.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/string_selector_animation.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/track_choice.png` | PNG image |
| `source/engine/client/application/ClientEffectEditor/ui/images/variable_name.png` | PNG image |

</details>

<details>
<summary>Database viewer, Direct3D 9, Miff and NPC editor (21)</summary>

| Path | Why held |
| --- | --- |
| `source/engine/client/application/DatabaseObjectViewer/res/DatabaseObjectViewerDoc.ico` | Windows icon |
| `source/engine/client/application/DatabaseObjectViewer/res/DatabaseObjectViewer.ico` | Windows icon |
| `source/engine/client/application/DatabaseObjectViewer/res/Toolbar.bmp` | Bitmap image |
| `source/engine/client/application/Direct3d9/src/win32/Direct3d9.cpp` | undecided QA control |
| `source/engine/client/application/Miff/sample.mif` | MIF sample |
| `source/engine/client/application/NpcEditor/src/win32/NpcEditor.ico` | Windows icon |
| `source/engine/client/application/NpcEditor/ui/images/compile.bmp` | Bitmap image |
| `source/engine/client/application/NpcEditor/ui/images/console.bmp` | Bitmap image |
| `source/engine/client/application/NpcEditor/ui/images/exit.bmp` | Bitmap image |
| `source/engine/client/application/NpcEditor/ui/images/new.bmp` | Bitmap image |
| `source/engine/client/application/NpcEditor/ui/images/open.bmp` | Bitmap image |
| `source/engine/client/application/NpcEditor/ui/images/p4.bmp` | Bitmap image |
| `source/engine/client/application/NpcEditor/ui/images/random.bmp` | Bitmap image |
| `source/engine/client/application/NpcEditor/ui/images/saveas.bmp` | Bitmap image |
| `source/engine/client/application/NpcEditor/ui/images/save.bmp` | Bitmap image |
| `source/engine/client/application/NpcEditor/ui/images/templates.bmp` | Bitmap image |
| `source/engine/client/application/NpcEditor/ui/images/wearable_add.bmp` | Bitmap image |
| `source/engine/client/application/NpcEditor/ui/images/wearable_remove.bmp` | Bitmap image |
| `source/engine/client/application/NpcEditor/ui/images/wearable_search.bmp` | Bitmap image |
| `source/engine/client/application/NpcEditor/ui/images/zoomhead.bmp` | Bitmap image |
| `source/engine/client/application/NpcEditor/ui/images/zoomroot.bmp` | Bitmap image |

</details>

<details>
<summary>Particle editor (73)</summary>

| Path | Why held |
| --- | --- |
| `source/engine/client/application/ParticleEditor/src/win32/ParticleEditor.ico` | Windows icon |
| `source/engine/client/application/ParticleEditor/ui/images/button_faster.png` | PNG image |
| `source/engine/client/application/ParticleEditor/ui/images/button_pause.png` | PNG image |
| `source/engine/client/application/ParticleEditor/ui/images/button_play.png` | PNG image |
| `source/engine/client/application/ParticleEditor/ui/images/button_restart.png` | PNG image |
| `source/engine/client/application/ParticleEditor/ui/images/button_slower.png` | PNG image |
| `source/engine/client/application/ParticleEditor/ui/images/button_stop.png` | PNG image |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_1downarrow` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_align_to_terrain` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_apply_transform` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_back` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_bookmark` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_bookmark_add` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_bookmark_folder` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_bookmark_red` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_bookmark_red_add` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_bookmark_red_folder` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_bookmark_red_toolbar` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_bookmark_toolbar` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_bottom` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_center_ghosts` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_center_selection` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_console` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_down` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_drop_to_terrain` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_edit` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_editcopy` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_editcut` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_editdelete` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_editpaste` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_fileopen` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_finish` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_fit_ghosts` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_fit_selection` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_forward` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_gear` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_hud` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_random_rotate` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_redo` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_reload` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_revert` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_rotate_decrement45` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_rotate_increment45` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_rotatemode_pitch` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_rotatemode_roll` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_rotatemode_yaw` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_rotate_reset` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_start` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_top` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_undo` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_up` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_action_window_new` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_blue` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_blue_open` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_cyan` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_cyan_open` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_green` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_green_open` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_grey` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_grey_open` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_orange` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_orange_open` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_red` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_red_open` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_violet` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_violet_open` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_yellow` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_folder_yellow_open` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_filesys_network` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_mime_document` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/hi16_mime_document2` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/sb_splash` | Binary content |
| `source/engine/client/application/ParticleEditor/ui/images/splash` | Binary content |

</details>

<details>
<summary>Quest editor, display settings and shader builder (28)</summary>

| Path | Why held |
| --- | --- |
| `source/engine/client/application/QuestEditor/src/win32/QuestEditor.ico` | Windows icon |
| `source/engine/client/application/QuestEditor/ui/images/about.png` | PNG image |
| `source/engine/client/application/QuestEditor/ui/images/cascade.png` | PNG image |
| `source/engine/client/application/QuestEditor/ui/images/close.bmp` | Bitmap image |
| `source/engine/client/application/QuestEditor/ui/images/compile.bmp` | Bitmap image |
| `source/engine/client/application/QuestEditor/ui/images/console.bmp` | Bitmap image |
| `source/engine/client/application/QuestEditor/ui/images/exit.bmp` | Bitmap image |
| `source/engine/client/application/QuestEditor/ui/images/export.bmp` | Bitmap image |
| `source/engine/client/application/QuestEditor/ui/images/new.bmp` | Bitmap image |
| `source/engine/client/application/QuestEditor/ui/images/open.bmp` | Bitmap image |
| `source/engine/client/application/QuestEditor/ui/images/p4.bmp` | Bitmap image |
| `source/engine/client/application/QuestEditor/ui/images/random.bmp` | Bitmap image |
| `source/engine/client/application/QuestEditor/ui/images/saveas.bmp` | Bitmap image |
| `source/engine/client/application/QuestEditor/ui/images/save.bmp` | Bitmap image |
| `source/engine/client/application/QuestEditor/ui/images/table.bmp` | Bitmap image |
| `source/engine/client/application/QuestEditor/ui/images/tile_horizontal.png` | PNG image |
| `source/engine/client/application/QuestEditor/ui/images/tile.png` | PNG image |
| `source/engine/client/application/SetBrightnessContrastGamma/res/SetBrightnessContrastGamma.ico` | Windows icon |
| `source/engine/client/application/ShaderBuilder/src/win32/res/arrowcop.cur` | Windows cursor |
| `source/engine/client/application/ShaderBuilder/src/win32/res/arrow.cur` | Windows cursor |
| `source/engine/client/application/ShaderBuilder/src/win32/res/cur00001.cur` | Windows cursor |
| `source/engine/client/application/ShaderBuilder/src/win32/res/cursor1.cur` | Windows cursor |
| `source/engine/client/application/ShaderBuilder/src/win32/res/pointer_.cur` | Windows cursor |
| `source/engine/client/application/ShaderBuilder/src/win32/res/ShaderBuilderDoc.ico` | Windows icon |
| `source/engine/client/application/ShaderBuilder/src/win32/res/ShaderBuilder.ico` | Windows icon |
| `source/engine/client/application/ShaderBuilder/src/win32/res/toolbar1.bmp` | Bitmap image |
| `source/engine/client/application/ShaderBuilder/src/win32/res/Toolbar.bmp` | Bitmap image |
| `source/engine/client/application/ShaderBuilder/src/win32/res/treeimag.bmp` | Bitmap image |

</details>

<details>
<summary>Template editor (64)</summary>

| Path | Why held |
| --- | --- |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_1downarrow` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_align_to_terrain` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_apply_transform` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_back` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_bookmark` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_bookmark_add` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_bookmark_folder` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_bookmark_red` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_bookmark_red_add` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_bookmark_red_folder` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_bookmark_red_toolbar` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_bookmark_toolbar` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_bottom` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_center_ghosts` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_center_selection` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_console` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_down` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_drop_to_terrain` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_edit` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_editcopy` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_editcut` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_editdelete` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_editpaste` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_fileopen` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_finish` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_fit_ghosts` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_fit_selection` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_forward` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_gear` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_hud` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_random_rotate` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_redo` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_reload` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_revert` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_rotate_decrement45` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_rotate_increment45` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_rotatemode_pitch` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_rotatemode_roll` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_rotatemode_yaw` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_rotate_reset` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_start` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_top` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_undo` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_up` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_action_window_new` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_blue` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_blue_open` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_cyan` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_cyan_open` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_green` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_green_open` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_grey` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_grey_open` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_orange` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_orange_open` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_red` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_red_open` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_violet` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_violet_open` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_yellow` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_folder_yellow_open` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_filesys_network` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_mime_document` | Binary content |
| `source/engine/client/application/TemplateEditor/src/shared/ui/images/hi16_mime_document2` | Binary content |

</details>

<details>
<summary>Terrain editor and texture builder (42)</summary>

| Path | Why held |
| --- | --- |
| `source/engine/client/application/TerrainEditor/src/win32/res/arrow.cur` | Windows cursor |
| `source/engine/client/application/TerrainEditor/src/win32/res/bitmap1.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/bitmap2.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/bitmap_d.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/bitmapgroup.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/bitmap_l.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/bmp00001.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/bmp00002.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/bmp00003.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/bmp00004.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/bmp00005.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/bmp00006.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/bookmark.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/copypoin.cur` | Windows cursor |
| `source/engine/client/application/TerrainEditor/src/win32/res/cur00001.cur` | Windows cursor |
| `source/engine/client/application/TerrainEditor/src/win32/res/cursor1.cur` | Windows cursor |
| `source/engine/client/application/TerrainEditor/src/win32/res/cursor_c.cur` | Windows cursor |
| `source/engine/client/application/TerrainEditor/src/win32/res/cursor_e.cur` | Windows cursor |
| `source/engine/client/application/TerrainEditor/src/win32/res/cursor_r.cur` | Windows cursor |
| `source/engine/client/application/TerrainEditor/src/win32/res/cursor_z.cur` | Windows cursor |
| `source/engine/client/application/TerrainEditor/src/win32/res/environm.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/floragro.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/fractalgroup.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/litebulb.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/mapview2.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/mapview.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/newname.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/propToolbar.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/shadergr.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/Splsh16.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/temp.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/TerrainEditorDoc.ico` | Windows icon |
| `source/engine/client/application/TerrainEditor/src/win32/res/terrainEditor.ico` | Windows icon |
| `source/engine/client/application/TerrainEditor/src/win32/res/toolbar1.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/src/win32/res/Toolbar.bmp` | Bitmap image |
| `source/engine/client/application/TerrainEditor/terrainEditor.doc` | Binary content |
| `source/engine/client/application/TextureBuilder/src/win32/res/construc.bmp` | Bitmap image |
| `source/engine/client/application/TextureBuilder/src/win32/res/drop_no.cur` | Windows cursor |
| `source/engine/client/application/TextureBuilder/src/win32/res/standard.cur` | Windows cursor |
| `source/engine/client/application/TextureBuilder/src/win32/res/TextureBuilderDoc.ico` | Windows icon |
| `source/engine/client/application/TextureBuilder/src/win32/res/TextureBuilder.ico` | Windows icon |
| `source/engine/client/application/TextureBuilder/src/win32/res/Toolbar.bmp` | Bitmap image |

</details>

<details>
<summary>Interface builder (59)</summary>

| Path | Why held |
| --- | --- |
| `source/engine/client/application/UiBuilder/hlp/AppExit.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/Bullet.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/CurArw2.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/CurArw4.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/CurHelp.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/EditCopy.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/EditCut.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/EditPast.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/EditUndo.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/FileNew.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/FileOpen.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/FilePrnt.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/FileSave.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/HlpSBar.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/HlpTBar.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/RecFirst.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/RecLast.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/RecNext.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/RecPrev.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/Scmax.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/ScMenu.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/hlp/Scmin.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/res/addprop.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/addsel.cur` | Windows cursor |
| `source/engine/client/application/UiBuilder/res/alignbot.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/alignhc.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/alignlft.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/alignrt.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/aligntop.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/alignvc.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/app.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/arrow.cur` | Windows cursor |
| `source/engine/client/application/UiBuilder/res/bottom.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/buttons.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/res/cursor.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/down.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/drawgrid.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/drawsel.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/folder.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/grabhand.cur` | Windows cursor |
| `source/engine/client/application/UiBuilder/res/icon1.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/lock.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/p4.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/play.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/refresh.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/remprop.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/remsel.cur` | Windows cursor |
| `source/engine/client/application/UiBuilder/res/reset.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/sizehigh.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/sizewide.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/snapgrid.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/Toolbar.bmp` | Bitmap image |
| `source/engine/client/application/UiBuilder/res/tooltip.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/top.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/UiBuilder.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/up.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/viewimag.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/zoomin.ico` | Windows icon |
| `source/engine/client/application/UiBuilder/res/zoomout.ico` | Windows icon |

</details>

<details>
<summary>Model, IFF and world snapshot viewers (16)</summary>

| Path | Why held |
| --- | --- |
| `source/engine/client/application/Viewer/src/win32/res/bitmap1.bmp` | Bitmap image |
| `source/engine/client/application/Viewer/src/win32/res/bitmap_l.bmp` | Bitmap image |
| `source/engine/client/application/Viewer/src/win32/res/fixbar.bmp` | Bitmap image |
| `source/engine/client/application/Viewer/src/win32/res/hardpoint.bmp` | Bitmap image |
| `source/engine/client/application/Viewer/src/win32/res/mainfram.bmp` | Bitmap image |
| `source/engine/client/application/Viewer/src/win32/res/object.bmp` | Bitmap image |
| `source/engine/client/application/Viewer/src/win32/res/viewerDoc.ico` | Windows icon |
| `source/engine/client/application/Viewer/src/win32/res/viewer.ico` | Windows icon |
| `source/engine/client/application/ViewIff/src/win32/res/bitmap1.bmp` | Bitmap image |
| `source/engine/client/application/ViewIff/src/win32/res/IffDoc.ico` | Windows icon |
| `source/engine/client/application/ViewIff/src/win32/res/Toolbar.bmp` | Bitmap image |
| `source/engine/client/application/ViewIff/src/win32/res/viewiff.ico` | Windows icon |
| `source/engine/client/application/WorldSnapshotViewer/src/win32/res/bitmap1.bmp` | Bitmap image |
| `source/engine/client/application/WorldSnapshotViewer/src/win32/res/Toolbar.bmp` | Bitmap image |
| `source/engine/client/application/WorldSnapshotViewer/src/win32/res/WorldSnapshotDoc.ico` | Windows icon |
| `source/engine/client/application/WorldSnapshotViewer/src/win32/res/WorldSnapshotViewer.ico` | Windows icon |

</details>

<details>
<summary>Shared debugging, export, hashing and string tools (7)</summary>

| Path | Why held |
| --- | --- |
| `source/engine/shared/application/AddressToLine/DbgHelp.Lib` | Compiled library |
| `source/engine/shared/application/CoreWeaponExporterTool/build/win32/VTune/WeaponExporterTool.vpj` | Binary content |
| `source/engine/shared/application/hash_plugin/hash_plugin.aps` | Binary content |
| `source/engine/shared/application/hash_plugin/res/TBarLrge.bmp` | Bitmap image |
| `source/engine/shared/application/hash_plugin/res/TBarMedm.bmp` | Bitmap image |
| `source/engine/shared/application/StringFileTool/src/win32/res/bitmap1.bmp` | Bitmap image |
| `source/engine/shared/application/StringFileTool/src/win32/res/StringFileTool.ico` | Windows icon |

</details>

### Libraries and utilities

<details>
<summary>libxml and libxml2 (49)</summary>

| Path | Why held |
| --- | --- |
| `source/external/3rd/library/libxml2-2.6.7.win32/lib/libxml2-win32-debug.lib` | Compiled library |
| `source/external/3rd/library/libxml2-2.6.7.win32/lib/libxml2-win32-release.lib` | Compiled library |
| `source/external/3rd/library/libxml/c14n.lo` | Binary content |
| `source/external/3rd/library/libxml/catalog.lo` | Binary content |
| `source/external/3rd/library/libxml/debugXML.lo` | Binary content |
| `source/external/3rd/library/libxml/DOCBparser.lo` | Binary content |
| `source/external/3rd/library/libxml/encoding.lo` | Binary content |
| `source/external/3rd/library/libxml/entities.lo` | Binary content |
| `source/external/3rd/library/libxml/error.lo` | Binary content |
| `source/external/3rd/library/libxml/globals.lo` | Binary content |
| `source/external/3rd/library/libxml/hash.lo` | Binary content |
| `source/external/3rd/library/libxml/HTMLparser.lo` | Binary content |
| `source/external/3rd/library/libxml/HTMLtree.lo` | Binary content |
| `source/external/3rd/library/libxml/.libs/libxml2.a` | Static library |
| `source/external/3rd/library/libxml/.libs/libxml2.so` | Shared library |
| `source/external/3rd/library/libxml/.libs/libxml2.so.2` | Binary content |
| `source/external/3rd/library/libxml/.libs/libxml2.so.2.4.28` | Binary content |
| `source/external/3rd/library/libxml/list.lo` | Binary content |
| `source/external/3rd/library/libxml/nanoftp.lo` | Binary content |
| `source/external/3rd/library/libxml/nanohttp.lo` | Binary content |
| `source/external/3rd/library/libxml/parserInternals.lo` | Binary content |
| `source/external/3rd/library/libxml/parser.lo` | Binary content |
| `source/external/3rd/library/libxml/SAX.lo` | Binary content |
| `source/external/3rd/library/libxml/testAutomata` | Generated wrapper with a machine-specific build path |
| `source/external/3rd/library/libxml/testC14N` | Generated wrapper with a machine-specific build path |
| `source/external/3rd/library/libxml/testDocbook` | Generated wrapper with a machine-specific build path |
| `source/external/3rd/library/libxml/testHTML` | Generated wrapper with a machine-specific build path |
| `source/external/3rd/library/libxml/testRegexp` | Generated wrapper with a machine-specific build path |
| `source/external/3rd/library/libxml/testSAX` | Generated wrapper with a machine-specific build path |
| `source/external/3rd/library/libxml/testSchemas` | Generated wrapper with a machine-specific build path |
| `source/external/3rd/library/libxml/testThreads` | Generated wrapper with a machine-specific build path |
| `source/external/3rd/library/libxml/testURI` | Generated wrapper with a machine-specific build path |
| `source/external/3rd/library/libxml/testXPath` | Generated wrapper with a machine-specific build path |
| `source/external/3rd/library/libxml/threads.lo` | Binary content |
| `source/external/3rd/library/libxml/tree.lo` | Binary content |
| `source/external/3rd/library/libxml/uri.lo` | Binary content |
| `source/external/3rd/library/libxml/valid.lo` | Binary content |
| `source/external/3rd/library/libxml/xinclude.lo` | Binary content |
| `source/external/3rd/library/libxml/xlink.lo` | Binary content |
| `source/external/3rd/library/libxml/xmlcatalog` | Generated wrapper with a machine-specific build path |
| `source/external/3rd/library/libxml/xmlIO.lo` | Binary content |
| `source/external/3rd/library/libxml/xmllint` | Generated wrapper with a machine-specific build path |
| `source/external/3rd/library/libxml/xmlmemory.lo` | Binary content |
| `source/external/3rd/library/libxml/xmlregexp.lo` | Binary content |
| `source/external/3rd/library/libxml/xmlschemas.lo` | Binary content |
| `source/external/3rd/library/libxml/xmlschemastypes.lo` | Binary content |
| `source/external/3rd/library/libxml/xmlunicode.lo` | Binary content |
| `source/external/3rd/library/libxml/xpath.lo` | Binary content |
| `source/external/3rd/library/libxml/xpointer.lo` | Binary content |

</details>

<details>
<summary>PCRE, STLport and TinyXML (29)</summary>

| Path | Why held |
| --- | --- |
| `source/external/3rd/library/pcre/4.1/win32/lib/libpcre.a` | Static library |
| `source/external/3rd/library/stlport453/lib/win32/stlport_vc6_static.lib` | Compiled library |
| `source/external/3rd/library/stlport453/lib/win32/stlport_vc6_stldebug_static.lib` | Compiled library |
| `source/external/3rd/library/stlport453/lib/win32/stlport_vc71_static.lib` | Compiled library |
| `source/external/3rd/library/stlport453/lib/win32/stlport_vc71_stldebug_static.lib` | Compiled library |
| `source/external/3rd/library/stlport453/lib/win32/stlport_vc7_static.lib` | Compiled library |
| `source/external/3rd/library/stlport453/lib/win32/stlport_vc7_stldebug_static.lib` | Compiled library |
| `source/external/3rd/library/stlport453/src/mwerks_prj/libstlport_Data/CWSettingsWindows.stg` | Binary content |
| `source/external/3rd/library/tinyxml/build/win32/tinyxml_STL.lib` | Compiled library |
| `source/external/3rd/library/tinyxml/docs/classTiXmlAttribute.png` | PNG image |
| `source/external/3rd/library/tinyxml/docs/classTiXmlBase.png` | PNG image |
| `source/external/3rd/library/tinyxml/docs/classTiXmlComment.png` | PNG image |
| `source/external/3rd/library/tinyxml/docs/classTiXmlDeclaration.png` | PNG image |
| `source/external/3rd/library/tinyxml/docs/classTiXmlDocument.png` | PNG image |
| `source/external/3rd/library/tinyxml/docs/classTiXmlElement.png` | PNG image |
| `source/external/3rd/library/tinyxml/docs/classTiXmlNode.png` | PNG image |
| `source/external/3rd/library/tinyxml/docs/classTiXmlPrinter.png` | PNG image |
| `source/external/3rd/library/tinyxml/docs/classTiXmlText.png` | PNG image |
| `source/external/3rd/library/tinyxml/docs/classTiXmlUnknown.png` | PNG image |
| `source/external/3rd/library/tinyxml/docs/classTiXmlVisitor.png` | PNG image |
| `source/external/3rd/library/tinyxml/docs/doxygen.png` | PNG image |
| `source/external/3rd/library/tinyxml/docs/tab_b.gif` | GIF image |
| `source/external/3rd/library/tinyxml/docs/tab_l.gif` | GIF image |
| `source/external/3rd/library/tinyxml/docs/tab_r.gif` | GIF image |
| `source/external/3rd/library/tinyxml/lib/tinyxmld.lib` | Compiled library |
| `source/external/3rd/library/tinyxml/lib/tinyxmld_STL.lib` | Compiled library |
| `source/external/3rd/library/tinyxml/lib/tinyxml.lib` | Compiled library |
| `source/external/3rd/library/tinyxml/lib/tinyxml_STL.lib` | Compiled library |
| `source/external/3rd/library/tinyxml/src/utf8test.gif` | GIF image |

</details>

<details>
<summary>UDP, Vivox, zlib, network simulation and localization (6)</summary>

| Path | Why held |
| --- | --- |
| `source/external/3rd/library/udplibrary/UdpLibrary.doc` | Binary content |
| `source/external/3rd/library/vivoxSharedWrapper/lib/vivoxSharedWrapper_Debug.lib` | Compiled library |
| `source/external/3rd/library/vivoxSharedWrapper/lib/vivoxSharedWrapper_Release.lib` | Compiled library |
| `source/external/3rd/library/zlib/lib/win32/zlib.lib` | Compiled library |
| `source/external/ours/application/LagOMatic/LagUI/App.ico` | Windows icon |
| `source/external/ours/application/LocalizationTool/src/win32/LocalizationTool.ico` | Windows icon |

</details>

### Game applications and tests

<details>
<summary>Launcher, setup, client and support tools (4)</summary>

| Path | Why held |
| --- | --- |
| `source/game/client/application/LaunchMeFirst/res/LaunchMeFirst.ico` | Windows icon |
| `source/game/client/application/SwgClientSetup/src/win32/res/SwgClientSetup.ico` | Windows icon |
| `source/game/client/application/SwgClient/src/win32/swg.ico` | Windows icon |
| `source/game/client/application/SwgCsTool/src/win32/App.ico` | Windows icon |

</details>

<details>
<summary>SwgGodClient (67)</summary>

| Path | Why held |
| --- | --- |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_1downarrow` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_align_to_terrain` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_apply_transform` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_back` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_bookmark` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_bookmark_add` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_bookmark_folder` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_bookmark_red` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_bookmark_red_add` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_bookmark_red_folder` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_bookmark_red_toolbar` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_bookmark_toolbar` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_bottom` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_center_ghosts` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_center_selection` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_console` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_down` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_drop_to_terrain` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_edit` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_editcopy` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_editcut` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_editdelete` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_editpaste` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_fileopen` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_finish` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_fit_ghosts` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_fit_selection` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_forward` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_gear` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_hud` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_random_rotate` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_redo` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_reload` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_revert` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_rotate_decrement45` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_rotate_increment45` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_rotatemode_pitch` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_rotatemode_roll` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_rotatemode_yaw` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_rotate_reset` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_start` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_top` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_undo` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_up` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_action_window_new` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_blue` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_blue_open` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_cyan` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_cyan_open` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_green` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_green_open` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_grey` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_grey_open` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_orange` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_orange_open` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_red` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_red_open` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_violet` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_violet_open` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_yellow` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_folder_yellow_open` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_filesys_network` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_mime_document` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/hi16_mime_document2` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/sb_splash` | Binary content |
| `source/game/client/application/SwgGodClient/src/shared/ui/images/splash` | Binary content |
| `source/game/client/application/SwgGodClient/src/SwgGodClient.ico` | Windows icon |

</details>

<details>
<summary>Headless client (2)</summary>

| Path | Why held |
| --- | --- |
| `source/game/client/application/SwgHeadlessClient/src/win32/icon1.ico` | Windows icon |
| `source/game/client/application/SwgHeadlessClient/src/win32/icon2.ico` | Windows icon |

</details>

<details>
<summary>Server tools for content, conversations, crafting and space (29)</summary>

| Path | Why held |
| --- | --- |
| `source/game/server/application/SwgContentBuilder/src/win32/res/SwgContentBuilder.ico` | Windows icon |
| `source/game/server/application/SwgConversationEditor/src/win32/res/arrow.cur` | Windows cursor |
| `source/game/server/application/SwgConversationEditor/src/win32/res/bitmap1.bmp` | Bitmap image |
| `source/game/server/application/SwgConversationEditor/src/win32/res/bitmap_c.bmp` | Bitmap image |
| `source/game/server/application/SwgConversationEditor/src/win32/res/bmp00004.bmp` | Bitmap image |
| `source/game/server/application/SwgConversationEditor/src/win32/res/childfra.bmp` | Bitmap image |
| `source/game/server/application/SwgConversationEditor/src/win32/res/conversa.bmp` | Bitmap image |
| `source/game/server/application/SwgConversationEditor/src/win32/res/copypoin.cur` | Windows cursor |
| `source/game/server/application/SwgConversationEditor/src/win32/res/mg_cur.cur` | Windows cursor |
| `source/game/server/application/SwgConversationEditor/src/win32/res/mg_icons.bmp` | Bitmap image |
| `source/game/server/application/SwgConversationEditor/src/win32/res/SwgConversationEditorDoc.ico` | Windows icon |
| `source/game/server/application/SwgConversationEditor/src/win32/res/SwgConversationEditor.ico` | Windows icon |
| `source/game/server/application/SwgConversationEditor/src/win32/res/Toolbar.bmp` | Bitmap image |
| `source/game/server/application/SwgDraftSchematicEditor/src/win32/res/bitmap1.bmp` | Bitmap image |
| `source/game/server/application/SwgDraftSchematicEditor/src/win32/res/bitmap_d.bmp` | Bitmap image |
| `source/game/server/application/SwgDraftSchematicEditor/src/win32/res/SwgDraftSchematicEditorDoc.ico` | Windows icon |
| `source/game/server/application/SwgDraftSchematicEditor/src/win32/res/SwgDraftSchematicEditor.ico` | Windows icon |
| `source/game/server/application/SwgDraftSchematicEditor/src/win32/res/Toolbar.bmp` | Bitmap image |
| `source/game/server/application/SwgSchematicXmlParser/docs/Crafting Schematics.vsd` | Binary content |
| `source/game/server/application/SwgSpaceQuestEditor/src/win32/res/bitmap1.bmp` | Bitmap image |
| `source/game/server/application/SwgSpaceQuestEditor/src/win32/res/bitmap_d.bmp` | Bitmap image |
| `source/game/server/application/SwgSpaceQuestEditor/src/win32/res/SwgSpaceQuestEditorDoc.ico` | Windows icon |
| `source/game/server/application/SwgSpaceQuestEditor/src/win32/res/SwgSpaceQuestEditor.ico` | Windows icon |
| `source/game/server/application/SwgSpaceQuestEditor/src/win32/res/toolbar1.bmp` | Bitmap image |
| `source/game/server/application/SwgSpaceQuestEditor/src/win32/res/Toolbar.bmp` | Bitmap image |
| `source/game/server/application/SwgSpaceZoneEditor/src/win32/res/bitmap1.bmp` | Bitmap image |
| `source/game/server/application/SwgSpaceZoneEditor/src/win32/res/SwgSpaceZoneEditorDoc.ico` | Windows icon |
| `source/game/server/application/SwgSpaceZoneEditor/src/win32/res/SwgSpaceZoneEditor.ico` | Windows icon |
| `source/game/server/application/SwgSpaceZoneEditor/src/win32/res/Toolbar.bmp` | Bitmap image |

</details>

<details>
<summary>Animation and audio test binaries (7)</summary>

| Path | Why held |
| --- | --- |
| `source/nextgen/AnimationNextGen/tests/compile_shaders_d3dx.exe` | Executable |
| `source/nextgen/AnimationNextGen/tests/test_animation_nextgen` | Binary content |
| `source/nextgen/AudioNextGen/catalog/test_audio_catalog` | Binary content |
| `source/nextgen/AudioNextGen/catalog/test_audio_catalog.exe` | Executable |
| `source/nextgen/AudioNextGen/tests/libmock_openal.so` | Shared library |
| `source/nextgen/AudioNextGen/tests/test_audio_nextgen` | Binary content |
| `source/nextgen/AudioNextGen/tests/test_audio_nextgen.exe` | Executable |

</details>

## Source history (5)

The state column records conditions on **December 22, 2026**, except for the room echo. Any mention of “the current build” applies to that date.

The Web Client uses the [published audio implementation](replacement/clientAudio/) and its matching combat and music code. Only the optional room echo stayed out. The last three rows identify test copies of game and graphics code. Their published counterparts are in `source/`.

<details>
<summary>Room echo (2)</summary>

| Path | State |
| --- | --- |
| `source/engine/client/library/clientAudio/src/win32/RoomEcho.h` | Proposed audio file excluded |
| `source/engine/client/library/clientGame/src/shared/scene/GameMusicManager.cpp` | Published without the room echo |

</details>

<details>
<summary>Game and graphics test copies (3)</summary>

| Path | State |
| --- | --- |
| `patches/engine/client/library/clientGame/src/shared/core/Game.cpp` | held (undecided QA control), changed in the current build |
| `platform/engine/client/library/clientGraphics/src/shared/ShaderPrimitiveSorter.cpp` | held (undecided QA control), changed in the current build |
| `platform/engine/client/library/clientGraphics/src/win32/Graphics.cpp` | held (undecided QA control), changed in the current build |

</details>

## Licenses

[Third-party notices](../THIRD-PARTY-NOTICES.txt) cover the libraries, runtime and JavaScript dependencies. FFmpeg uses the [GNU LGPL 2.1](../COPYING.LGPLv2.1). After `npm ci`, the Three.js license is in `node_modules/three/LICENSE`. The portable Windows package also includes that license and Node.js’s `runtime/LICENSE`.

---

[← Shaders](graphics/webgl/README.md) · [Contents](../docs/README.md) · [Commands →](../docs/TOOLS-CLI-REFERENCE.md)
