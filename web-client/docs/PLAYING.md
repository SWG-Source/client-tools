# Playing and settings

[Game files](#game-files) · [Server and sign-in](#server-and-sign-in) · [Controls and settings](#controls-and-settings) · [Lighting](#lighting) · [4K](#4k-resolution) · [Saved profiles](#saved-profiles) · [Troubleshooting](#troubleshooting)

For several characters in the same tab, see [Multiple clients](MULTI.md). Those sessions use temporary settings.

## Web Client startup

[Build the Web Client from source](../native/README.md) once. To play, open a terminal in the folder containing `server.js` and start the local gateway.

```sh
npm run web
```

Leave the terminal open. In Chrome or Edge, open the address beside **SWG Web Client**, usually `http://127.0.0.1:8787/`.

On your first visit, [choose an installation](#game-files) to reveal the account fields. If the page says **Game files ready**, check the folder path and [sign in](#server-and-sign-in).

The sign-in page shuffles its artwork and crossfades every 30 seconds while visible. Set your device to reduce motion to keep one still image. Scenes that need models from your installation join the rotation once game files are ready.

After character selection, you may see the planet first, then the city or landmark where you’ll arrive. Travel uses the same artwork whenever the game opens a loading screen. Select **Show loading details** to see status messages, tips and, when available, the **Back** button. Opening the details keeps the trip in progress.

## Game files

Update SWG with your server’s launcher, then close it. Keep different patch sets in separate folders.

![The start page shows Choose client folder under Locate your game files, below the server address and login port.](assets/launcher.webp)

Select **Choose client folder** and find the folder containing `client.cfg` and the game archives. To browse by path, paste it into **Folder path** and press <kbd>Enter</kbd>.

| Where the gateway runs | How to find the folder |
| --- | --- |
| Windows | Browse from **This PC** or paste a path such as `C:\Games\SWG`. |
| WSL2 | Run `wslpath -u 'C:\Games\SWG'` in WSL2 with your Windows path. Paste the result. |
| Linux or macOS | Paste a path such as `/Games/SWG`. |

Select **Use folder**. Check the path under **Game files ready**. A failed switch can leave the previous folder active.

The gateway normally saves the path in `game-folders.json`. Use **Change folder** to switch without rebuilding.

<details>
<summary><strong>Configuration files and archives</strong></summary>

The game starts with `client.cfg`, follows its local `.cfg` and `.inc` includes and opens the `.tre` and `.toc` archives they name. Keep your server’s filenames. Changing the address won’t install patches.

</details>

## Server and sign-in

Ask the server operator for the address and UDP login port. The port in your browser’s address bar belongs to the gateway.

- **Public server** — Enter the hostname or IPv4 address in **Server address** and the port in **Login port**, even if `login.cfg` lists them.
- **Local server** — On a fresh gateway, leave both server fields blank to use `client.cfg` and its includes, usually `login.cfg`. The [default connection limits](SECURITY-ISOLATION.md#allowed-server-addresses) apply.

> [!IMPORTANT]
> **All tabs share your server selection.** Clearing the fields leaves it active. [Restart the gateway](#server-selection) to use the installation’s settings again.

1. Enter your **Account name** and **Password**. For a password-free server, enter only the name. To use the game’s login screen, leave both account fields blank.
2. Select **Sign in** to apply the server details and open the game at `/native/`. Complete any login prompt there.
3. Choose your character. With an empty roster, the game may open character creation. If you expected to see a character, check the account and server before creating another.

If you can see your characters but the world won’t load, [check the galaxy connection](#no-server-response).

### Server selection

Log out and return to the start page. For a different patch set, choose **Change folder** first.

- For a **new server**, enter its address and login port and sign in.
- To use the **installation’s settings**, press <kbd>Ctrl</kbd> + <kbd>C</kbd> in the terminal, then run `npm run web` again. Reopen the start page, clear both server fields and sign in. The gateway leaves `login.cfg` unchanged.

## Controls and settings

When the world appears, click the chat box, type `/ui action options` and press <kbd>Enter</kbd>. In **Options**, open **Keymap** and look up the keys for moving forward and opening inventory.

Ground and space have separate keymaps. Each starts with the bindings from your installation and includes any changes saved for your character.

| Options page | Settings |
| --- | --- |
| **Keymap** | Movement, inventory and chat shortcuts |
| **Controls** | Mouse sensitivity, inverted look, camera inertia and zoom speed |
| **Graphics** | View distance, field of view and character detail |
| **Terrain** | Grass and shrub distance |
| **Sound** | Master volume, music, ambient sounds and effects |

To change a shortcut, double-click its action, press the new key and select **OK**. Review any conflict before replacing another shortcut. In **Options**, choose **OK** to save or **Cancel** to undo your changes.

Click in the world and try your movement and inventory keys. If letters appear in chat, press <kbd>Esc</kbd> to leave the chat box. If typing still goes to chat, check the chat mode in **Keymap**.

- **Camera** — In chase view, scroll over the world to zoom. A list under the pointer can scroll instead. Hold <kbd>Ctrl</kbd> alone while scrolling to zoom the radar.
- **Pointer** — Press <kbd>Esc</kbd> to release the mouse. This can also close an in-game menu. Click in the game to resume.
- **Sound** — If the game starts silently, click in the game or press a key, then [check playback](performance/network-and-audio.md#no-sound).
- **Crowded areas** — If movement looks choppy, try reducing view distance in **Graphics**.

To return to character selection, enter `/ui action gameMenuActivate` in chat and choose **Disconnect**. When you finish playing, log out before closing the tab. Stop the gateway with <kbd>Ctrl</kbd> + <kbd>C</kbd> in the terminal.

### Lighting

On the gateway sign-in page, open **Lighting** after selecting your game folder. Each effect starts **off**. The browser remembers your choices for this gateway address and port. They apply at the next launch, including new [MULTI](MULTI.md) clients. An open game keeps its current settings.

| Setting | Where to look |
| --- | --- |
| Cascaded shadows | Sunlit ground near an opaque building or other static object. Shadows fade out by 120 meters. If the game’s volumetric mesh shadows are enabled, switch them off to see cascades. Character shadows can stay on. |
| Ambient occlusion | The corner where a wall meets the floor, or the base of a crate against the ground. |
| Indoor reflections | Reflective surfaces inside a room with a valid environment map. Move sideways to see how the reflection changes. |
| Atmospheric haze | Distant terrain in an outdoor view. Color and density depend on the planet and the light. |
| Water highlights | Sunlight on a lake or river that uses the supported water material. |

At 4K, shadows, occlusion and haze share one additional depth buffer per client. If frame time increases, try switching off **Ambient occlusion** first. Clear all five boxes to return to the original lighting. No changes to the game folder are required.

If the controls are present but none of the effects appear, [rebuild the Web Client](../native/README.md) and reopen the gateway. See [lighting diagnostics](performance/rendering.md#lighting) for material and scene requirements.

### Frame limit

The [default limit](../native/source/game/client/application/SwgClient/src/win32/ClientMain.cpp#L224) is **60 FPS**. To change it, log out and close the game tab. Back up a configuration file that `client.cfg` includes. In its `[SharedFoundation]` section, set `frameRateLimit` and relaunch.

```ini
[SharedFoundation]
frameRateLimit=60
```

A value of `0` removes the game’s cap. The browser can still wait for the graphics card or the next display refresh. See [Frame pacing](performance/frame-pacing.md#frame-limiter) for the timing rules.

### 4K resolution

Resizing the browser scales the picture. The game still draws each frame at the resolution set in your game files.

![A 3840 × 2160 game image scales to half its width and height in a 1920 × 1080 browser area. The game still renders at 4K.](assets/render-size.svg)

Log out and close the game tab. Back up a file that `client.cfg` already includes, such as `user.cfg` or `options.cfg`. Update these values in the matching sections.

```ini
[ClientGraphics]
screenWidth=3840
screenHeight=2160

[ClientUserInterface]
uiScalingFactor=2.0
```

For other display sizes, use the values below as a starting point. The UI scale keeps menus at roughly the same proportion of the game view.

| Resolution | `screenWidth` | `screenHeight` | `uiScalingFactor` |
| --- | ---: | ---: | ---: |
| 1080p | 1920 | 1080 | 1.0 |
| 1440p | 2560 | 1440 | 1.33 |
| 4K | 3840 | 2160 | 2.0 |

Save and relaunch. If nothing changes, check for overrides in later files.

If [a window moves off screen](#off-screen-windows), restore your backup and relaunch.

## Saved profiles

Each installation has its own browser saves. For a missing layout, check the browser profile, gateway address and port, game folder, account, galaxy and character.

### Profile backup and import

Log out and close the game tab. Leave the gateway running. Check the selected folder, then open `/native/#files` in a new tab on the same gateway, usually `http://127.0.0.1:8787/native/#files`. Look for **Profile & user files**.

**Before clearing site data**, look under **Other** for window layouts (`.uis`), chat windows (`.cht`) and key bindings (`.inp` for ground and `_space.inp` for space). Select each file you want to keep, note its path and choose **Download**.

Recreate the path in your backup. For example, `profiles/player/galaxy/123.uis` downloads as `123.uis`. Save it under `profiles/player/galaxy/`, using your own folder names.

**To restore a backup**, choose **Import profile folder**.

| To restore | Select |
| --- | --- |
| Character settings | The `profiles` folder |
| Character and machine settings | The folder containing both `profiles/` and `local_machine_options.iff` or its `.bak` backup |

If **Ready to import** shows zero, [check the folder and skipped files](NATIVE.md#profile-layout-and-launch-arguments). Otherwise, select **Import selected folder** and check the **Imported** count. The importer replaces a browser copy only when the backup has a later timestamp.

Select **Continue to game**. Startup settings still come from the installation you chose on the start page.

## Troubleshooting

### Missing game files or disabled sign-in

| Start page message | Next step |
| --- | --- |
| **Locate your game files** | Reconnect the drive or [choose the installation](#game-files). |
| **Game files missing** | Repair the listed files with the launcher, close it and select **Check again**. |
| **Game files ready** | If launch stops, [look up the message](NATIVE.md#troubleshooting). |

### No server response

Enter the server address and UDP login port. **Use server for play** selects the destination and shows its IP and port. To test the login service, select **Check server** or **No response** at the top, then **Check connection**. This sends no account details.

If there’s no reply, confirm the address and port with the operator. **Server online** means the login service answered. If you reached character selection, check whether the galaxy is loading, locked or full. If the game reports a blocked address, keep the game open.

### Blocked game server address

1. Open the **SWG Web Client** start page in a second tab on the same gateway.
2. Confirm the **Blocked game server address** with the server operator. If it matches, select **Allow game server**.
3. Retry in the original game tab. Selecting the login server again clears the approval.

If the approval button is missing, [check the connection limits](SECURITY-ISOLATION.md#allowed-server-addresses) with the operator.

### Repeated sign-in prompts

The Web Client can retrieve your sign-in details from the gateway once, within five minutes. After a reload or a failed attempt, sign in on the game screen. Use that screen directly if your name or password contains a double quote or a non-ASCII character.

### Off-screen windows

Restore your previous resolution and relaunch. If a window is still missing, [back up the character’s layout](#profile-backup-and-import) before trying a reset.

**`/ui hudReset` clears the saved layout immediately.** Enter the command in chat, then disconnect and reconnect to restore default window positions and sizes.

### Memory64 and isolation errors

Open the exact **SWG Web Client** address printed by the gateway in an up-to-date version of Chrome or Edge.

### WebGL context loss

If you see **The browser lost the graphics card**, wait a few seconds for the game to recover. After a disconnect, your character may stay in the world for a few minutes.

| What appears | What to do |
| --- | --- |
| **Restart the game** | Select it, sign in again and choose your character. |
| **Go to the start page** after a second loss | Close other graphics-heavy tabs and programs. Try a [lower rendering resolution](#4k-resolution). |
| The browser has switched off its graphics | Close every browser window and restart the browser. If it happens again, check graphics acceleration. |

---

[← Web Client build](../native/README.md) · [Contents](README.md) · [Multiple clients →](MULTI.md)
