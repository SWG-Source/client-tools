# Input and camera movement

A mouse click and the first letter you type reach the game through separate queues. The Web Client merges those queues in order. If you click in chat and type `e` in the same frame, chat gets focus before the letter arrives.

## Input order

The desktop client reads physical controls through DirectInput and typed text through Win32 window messages. At `/native/`, the browser supplies both interfaces to the same C++ code.

The game processes window messages before polling devices. It holds text until DirectInput can merge it with the clicks and keystrokes that preceded it.

![The game thread merges DirectInput clicks and Win32 text in sequence. Chat gains focus before the letter e arrives. Unhandled input continues to the ground scene and chase camera.](../assets/input-order.svg)

- **Key position** determines the scan code. The browser’s `KeyW` becomes DirectInput `0x11`, and your keymap assigns an action to that position.
- **Typed text** follows the keyboard layout. On a French keyboard, pressing the circumflex dead key followed by `e` sends Win32 a single `ê`.
- **Mouse buttons** keep their functions. The Web Client maps browser buttons 0, 1 and 2 to DirectInput buttons 0, 2 and 1 to preserve middle-click and right-click.

<details>
<summary><strong>Click and text events</strong></summary>

The [DirectInput wrapper](../../native/platform/engine/client/library/clientDirectInput/src/linux/DirectInput.cpp#L1-L3) and [window wrapper](../../native/platform/engine/shared/library/sharedFoundation/src/linux/Os.cpp#L1-L5) compile the Windows implementations into WebAssembly. The [keyboard listener](../../native/platform/engine/client/library/clientDirectInput/src/linux/library_swg_dinput.js#L448-L467) translates `KeyboardEvent.code` through the [key and button map](../../native/platform/engine/client/library/clientDirectInput/src/linux/library_swg_dinput.js#L49-L97), while the [Win32 listener](../../native/platform/wasm/win32/js/library_swg_win32.js#L619-L641) handles text separately. The [French keyboard test](../../native/app/tests/input_lane_test.cpp#L419-L428) checks the combined character.

The [game loop](../../native/source/engine/client/library/clientGame/src/shared/core/Game.cpp#L1125-L1267) passes text through the [character queue](../../native/source/engine/client/library/clientDirectInput/src/win32/DirectInput.cpp#L317-L348) before the [merge in DirectInput](../../native/source/engine/client/library/clientDirectInput/src/win32/DirectInput.cpp#L2068-L2104).

Browser events enter [per-device buffers in shared memory](../../native/platform/engine/client/library/clientDirectInput/src/linux/dinput_web.cpp#L5-L20). If a buffer fills, it drops new arrivals, preserves the order of earlier reports and signals `DI_BUFFEROVERFLOW` on the next read.

</details>

## Pointer scale

At 100% page zoom, a 3,840-pixel game view displayed at 1,920 CSS pixels has a scale factor of 2. A horizontal movement of **12 units** produces **24 game counts**. With sensitivity at 1, that gives `180° × 24 / 3840 = 1.125°` of yaw before camera inertia or UI capture.

![At 100% page zoom, 12 movement units become 24 game counts across a 3840-pixel view shown at 1920 CSS pixels. At sensitivity 1 that gives 1.125° of yaw before inertia or UI capture.](../assets/pointer-scale.svg)

```text
counts per movement unit = client width / canvas CSS width / page zoom
```

When the pointer is free, Win32 maps its position on the canvas to game coordinates. Under pointer lock, Win32 and DirectInput use the same scale for relative motion. The UI reads the system cursor position so it counts each movement only once.

Display scaling and page zoom both affect the device pixel ratio, so the Web Client estimates zoom separately. It carries fractions between reports, allowing two half-counts to produce one full count.

Some short frames fall between mouse reports. The Web Client keeps up to 50 ms of smoothing history across those frames without replaying the turn. When a widget captures an axis, the game clears its history for that axis.

<details>
<summary><strong>Scale factor and 50 ms limit</strong></summary>

- Compare the [free cursor](../../native/platform/engine/shared/library/sharedFoundation/src/linux/Win32User.cpp#L3976-L3996) with [locked motion](../../native/platform/engine/shared/library/sharedFoundation/src/linux/Win32User.cpp#L4011-L4047), [DirectInput counts](../../native/platform/engine/client/library/clientDirectInput/src/linux/library_swg_dinput.js#L470-L492) and the [UI cursor](../../native/source/engine/client/library/clientObject/src/shared/graphics/MouseCursor.cpp#L112-L152).
- Inspect the [DPI and page zoom estimate](../../native/platform/wasm/win32/js/library_swg_win32.js#L527-L586) and the [half-count test](../../native/app/tests/input_lane_test.cpp#L350-L355).
- [GroundScene converts motion to angles](../../native/source/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp#L1843-L1867). Pitch uses viewport height and a factor of 0.4. The [smoothing code](../../native/source/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp#L1858-L1890) applies the [short-frame limit](../../native/source/engine/shared/library/sharedFoundation/src/shared/FrameRule.h#L72-L82).

</details>

## Pointer lock and focus

**At the screen edge**, the virtual cursor stops at its boundary, but pointer lock keeps reporting motion so you can continue to turn. The Web Client preserves the operating system’s pointer acceleration without applying it twice.

**When you press <kbd>Esc</kbd>**, the browser may release the pointer and keep the keystroke. If the page still has focus, the Web Client can supply the missing press once. A click or eligible key can restore lock if the game still requests it.

**When you switch tabs mid-drag**, the game loses access to foreground devices. On return, it resets input before the next batch, releases mouse look and UI capture, and cancels the drag and pending menus without generating a click.

<details>
<summary><strong>Escape key behavior</strong></summary>

The [pointer lock test](../../native/app/tests/input_lane_test.cpp#L162-L191) checks acceleration settings. The [Escape handler](../../native/platform/engine/client/library/clientDirectInput/src/linux/library_swg_dinput.js#L335-L368) skips the replacement press if focus changes, the game releases the pointer, the browser already delivered the key or a shortcut modifier is held.

Once [foreground devices lose acquisition](../../native/platform/engine/client/library/clientDirectInput/src/linux/dinput_web.cpp#L1544-L1559), [DirectInput queues a reset](../../native/source/engine/client/library/clientDirectInput/src/win32/DirectInput.cpp#L2056-L2066) when the game regains access. [CuiIoWin](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiIoWin.cpp#L985-L998) releases mouse look and capture, and [UIManager](../../native/source/external/3rd/library/ui/src/win32/UIManager.cpp#L2186-L2199) clears the drag and pending menus.

</details>

## Key repeat

When you hold <kbd>Left</kbd> and <kbd>Up</kbd> together, both commands can repeat in one frame. The game delivers them in order.

DirectInput ignores browser repeats because the game generates its own from held bindings. Before processing each command, the UI restores the original event state so a double-click flag cannot carry over to the next press.

<details>
<summary><strong>Simultaneous key repeats</strong></summary>

[InputMap](../../native/source/engine/shared/library/sharedInputMap/src/shared/InputMap.cpp#L1018-L1044) generates repeats and [CuiIoWin](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiIoWin.cpp#L1086-L1111) handles each command. The [UI regression test](../../native/app/tests/cui_input_test.cpp#L130-L180) checks both keys, isolates double-clicks and verifies that a held alternate menu releases at its own coordinates.

</details>

## Mouse wheel input

One wheel notch equals **120 units**. A browser report can cover part of a notch or several at once. The Web Client sends complete notches together and carries the signed remainder into the next report.

| Incoming units | DirectInput receives | Left over |
| --- | --- | --- |
| +30 three times | Nothing | +90 |
| Another +30 | +120 | 0 |
| −300 | −240 | −60 |
| +60 | Nothing | 0 |

In this sequence, the fourth +30 report completes the first notch. The final +60 cancels the previous −60 without producing another scroll. A change in focus or pointer lock clears any remainder.

A scrolling widget gets first use of the wheel. In the ground scene’s chase view, an unused report zooms the camera. Hold <kbd>Ctrl</kbd> alone to zoom the radar instead.

From stop 4, a **+240 wheel report** moves the camera two stops to 2. An explicit **zoom command** with the same value moves it one stop to 3.

<details>
<summary><strong>Wheel delta conversion</strong></summary>

The [wheel converter](../../native/platform/engine/client/library/clientDirectInput/src/linux/library_swg_dinput.js#L285-L296) uses a nonzero `wheelDeltaY` when available. Otherwise it reverses the sign of `deltaY` and counts 40 units per line, 120 per page or 120 per 100 pixels. A single report can carry up to 32,767 notches in either direction.

Trace the [signed remainder](../../native/platform/engine/client/library/clientDirectInput/src/linux/library_swg_dinput.js#L508-L536) through [widget scrolling](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiIoWin.cpp#L754-L768) and [ground controls](../../native/source/engine/client/library/clientGame/src/shared/scene/GroundScene.cpp#L1759-L1796). Compare the [wheel tests](../../native/app/tests/input_lane_test.cpp#L465-L509) with the [zoom command rule](../../native/source/engine/client/library/clientGame/src/shared/camera/CameraZoom.h#L6-L18).

</details>

## Camera zoom

Under **Options → Controls**, **Zoom speed** sets the fraction of the remaining distance the camera covers in one normal step.

At 20% zoom speed, one 60 Hz frame leaves 80% of the gap. In the same time at 120 Hz, two full steps would leave only 64%. The Web Client multiplies the gap by `√0.8` on each half-length frame, so **two short frames leave the same 80%**.

![At 16.67 ms the camera has 80% of the zoom gap left at both 60 and 120 Hz. Two unadjusted steps would leave only 64%.](../assets/zoom.svg)

With frame rules enabled, the camera splits the step only for frames shorter than 1/66 second. All other frames take one ordinary step. A collision can still shorten the final distance. [Compare 100 ms of zoom at four update rates](desktop-and-web.md#zoom-speed-by-frame-rate).

<details>
<summary><strong>Zoom formula and camera settings</strong></summary>

The [zoom slider](../../native/source/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiOptControls.cpp#L103-L107) supplies the fraction. [FrameRule](../../native/source/engine/shared/library/sharedFoundation/src/shared/FrameRule.h#L39-L62) calculates the step for [chase camera interpolation](../../native/source/engine/client/library/clientGame/src/shared/camera/FreeChaseCamera.cpp#L606-L627).

In `[ClientGame/FreeChaseCamera]`, [both optional settings default to off](../../native/source/engine/client/library/clientGame/src/shared/camera/FreeChaseCamera.cpp#L142-L154). The `quickTurn` setting smooths increases in turn speed while you keep turning in the same direction, and `quickGlide` smooths changes in camera offset.

[CameraEase](../../native/source/engine/client/library/clientGame/src/shared/camera/CameraEase.h#L17-L26) uses `1 − exp(−rate × seconds)` with a rate of 12 for turns and 8 for glides. Capping the elapsed time at 0.1 seconds limits the jump after a stall.

</details>

## Camera collision

As the camera zooms out from 2 units toward 10, a wall at 7 should limit the final view without speeding up the approach. Checking the entire path too early could pull the camera straight to the wall.

The Web Client checks the camera’s **position for the current frame**. By default, four rays arranged in a diamond detect off-center obstacles. **Simple camera collision** uses one center ray with 0.25 units of clearance. Both modes can also check the space beside your shoulder.

| Camera at distance 8 | Hits | Distance after collision |
| --- | --- | --- |
| Simple | 7 | 6.75 after 0.25 units of clearance |
| Four rays on foot | 6, 2, 3, 4 | 2, the nearest hit |
| Four rays with a ship target | 6, 2, 3, 4 | 8, the ship keeps its distance |

<details>
<summary><strong>Collision limits in chase mode</strong></summary>

The [Graphics option](../../native/source/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiOptGraphics.cpp#L268-L269) selects the [collision check](../../native/source/engine/client/library/clientGame/src/shared/camera/FreeChaseCamera.cpp#L679-L739). When you leave chase mode, the [transition code](../../native/source/engine/client/library/clientGame/src/shared/camera/CameraTransition.h#L6-L35) adds the orbit offset to the base angle once. With 1 radian of base yaw and 0.75 radians of offset, the first two free views both show 1.75 radians.

</details>

## Input tests

Run the camera and UI checks offline from the checkout root with Python 3 and a C++ compiler. Neither check requires game files.

```sh
out=$(mktemp -d)
c++ -std=c++14 native/app/tests/camera_transition_test.cpp -o "$out/camera"
"$out/camera"
bash native/app/tests/cui_input_test.sh
```

The expected output includes `Camera transition checks passed 25` and three `PASS` lines. The test simulates 60, 90, 120 and 240 Hz with a fixed target, 20% zoom speed and no collision. At all four rates, the camera closes **73.79%** of the gap in 100 ms.

After [building the Web Client from source](../../native/README.md), set `EMSDK` to the activated SDK directory and run the Memory64 input suite.

```sh
export SWG_PORT_ROOT="$PWD/native"
export SWG_SRC_TREE=$(awk '/ frozen: / {print $1}' native/build64/web-freeze.log)
bash native/app/tests/input_lane_test.sh
```

Look for `0 failures` in the final line.

<details>
<summary><strong>Test coverage</strong></summary>

The [zoom, yaw and collision test](../../native/app/tests/camera_transition_test.cpp) compares update rates, slow frames and disabled adjustment. The [UI fixture](../../native/app/tests/cui_input_test.sh) compiles the input handlers with a simulated page and command queue. The [Memory64 input suite](../../native/app/tests/input_lane_test.sh) runs under Node.js with simulated browser events.

</details>

**Try it in the ground scene**

1. Scroll a list that has room to move and check that the camera stays still. Move the pointer over the world and scroll again to zoom.
2. Press <kbd>Esc</kbd> under pointer lock and check that the pointer releases and the game responds once.
3. Switch tabs mid-drag. When you return, check that the drag ended and no menu opened from the old press.

---

[← Multithreading](multithreading.md) · [Performance](README.md) · [World →](world-streaming.md)
