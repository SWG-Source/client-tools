# Decoration Mode — standalone drafts

These files are not wired into `swg.sln` or the server yet.

| File | What it is | Checked |
|---|---|---|
| `DecorGizmoMath.h/.cpp` | Ray/axis translation, ring rotation, snapping, orbit camera, before/after undo stack. No SWG headers; VS2013-safe C++. | Built as 32-bit with VS 2019 `cl /W4 /WX`. The 75 checks in `DecorGizmoMathTest.cpp` pass. Not built with v120 yet. |
| `DecorGizmoMathTest.cpp` | Console test. Exit code = number of failures. | — |
| `ui_decoration.inc` | Decoration HUD page `DecorationHud`. Copies the `Sliderbar`/`Button`/`Text` patterns from `reference/ui_pda_font_sizer.inc`. | Parses as XML. Not loaded in the client yet. |
| `decor_controller.java` | `script.player.decor_controller` with `/decorSetTransform`. | Compiles with `javac --release 8` against `/opt/swg/.../compiled/game` (WSL). Not run in game yet. |
| `reference/` | `ui_ground_hud.inc` (from `patch_03.tre`) and `ui_pda_font_sizer.inc` (from `patch_12_00.tre`), pulled from the live game archives. | — |

## Rebuild and run the math tests

```powershell
cmd /c '"C:\Program Files (x86)\Microsoft Visual Studio\2019\BuildTools\VC\Auxiliary\Build\vcvars32.bat" && cl /nologo /EHsc /W4 /WX DecorGizmoMath.cpp DecorGizmoMathTest.cpp /Fedecortest.exe && .\decortest.exe'
```

## Wiring notes for the C++ session

- **Slider mapping.** `sliderMoveStep` has `UpperLimit='99'`. Map it as `step = (value + 1) / 100`, which gives 0.01–1.00 m. `sliderRotateSnap` has `UpperLimit='4'`. Its value is the index for `DecorGizmo::getRotationSnapPresetDegrees()`: Off / 5 / 15 / 45 / 90.
- **Mode buttons.** These are plain buttons. The mediator has to show which one is selected, because the reference files had no toggle attribute I could confirm. `buttonExit` has `IsCancelButton='true'`, so Esc triggers it.
- **Button labels.** All labels are literal text. Swap in `[@string_table:key]` later if you want localization.
- **Code bindings.** The `CodeData` names are what the new `SwgCuiDecorationHud` mediator should bind with `getCodeDataObject`.
- **Angles.** The ring delta uses the right-hand rule about the ring axis. On the +Y ring, positive means +Z turns toward +X, the same direction as positive SWG yaw. Check the pitch and roll signs in game.
- **Undo.** The undo stack stores before/after pairs. `undo()` returns the transform to send back in `/decorSetTransform`.
- **Radial entries.** "Move with Gizmo" and "Enter Decoration Mode" must come from the client. `OnObjectMenuRequest` fires only on the clicked item's own scripts, so a player script can't add entries to furniture. The server checks all permissions again in `/decorSetTransform`.
- **Rotation on the server.** It resets the quaternion, then applies `modifyYaw` → `modifyPitch` → `modifyRoll`. These are the same engine calls `/rotateFurniture` uses, so the client should read pitch and roll back in that order.

## SUI precision decorator (`script.player.decor_sui`) — live now

A server-only stopgap until the gizmo ships. It needs no client change.

| | |
|---|---|
| Source | `D:\SWG-Server\dsrc\sku.0\sys.server\compiled\game\script\player\decor_sui.java` (draft copy: `D:\SWG-Client-Drafts\decor_sui.java`) |
| Classes | `decor_sui.class` and the rebuilt `base_player.class`, copied into both `D:\SWG-Server\data\...\script\player\` (live `scriptPath`) and `/opt/swg/data/...` |
| Hook | `player.base.base_player.OnLogin` attaches `player.decor_sui` to every player. Permissions are checked on each action. |
| Rollback | Restore `base_player.class.pre_decor` (next to the live class in both data dirs) and `D:\SWG-Client-Drafts\base_player.java.orig`, then delete `decor_sui.class`. |

Chat commands: `decor`, `decor tag`, `decor untag`, `decor undo`, `decor redo`, `decor close`. `decor tag` adds a "Precision Decorate" radial entry (`SERVER_MENU10`) to one item.

Rotation uses the same order and engine calls as `decor_controller`: `setQuaternion` identity, then `modifyYaw`/`modifyPitch`/`modifyRoll`. Facing-relative nudges are correct in rotated buildings because `getYaw()` returns the parent-frame (cell) yaw (`ScriptMethodsObjectMove.cpp`, `getObjectFrameK_p().theta()`).

### In-game test checklist (not yet run)

1. Restart the cluster so the new `base_player` loads, then log in. `decor` with nothing targeted should print "Target a piece of furniture first."
2. In your own house, target a chair and type `decor`. The listbox opens and shows the cell name, position, yaw and quaternion.
3. Nudge ±X/±Y/±Z at each step preset. The menu reopens after every click. Up and down stop at the room's `cell_height` limits (non-GM only).
4. Switch the axis mode to FACING, turn to face a wall, and use +Z. The item should move toward the wall. Repeat in a rotated building, such as a city-placed house.
5. Yaw ±15/+45/+90; pitch and roll (needs the pitch/roll skill, or be a GM); Reset rotation; Set exact yaw 90.
6. Paste `X Y Z`, including a value outside the room. It should be refused for non-GMs.
7. Copy: keep the menu open, click a second item, then use Copy position / rotation / both.
8. Do 25 edits, then Undo until it reports "Nothing to undo". There should be 20 steps. Redo should replay them. A new edit should clear Redo.
9. `decor tag` an item, relog, then right-click → Precision Decorate. `decor untag` removes it.
10. As a non-admin in someone else's house: every action should be refused. Also check that vendors, players, NPCs and the structure's base objects are refused.
