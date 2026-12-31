# Files, server messages and saved settings

The Web Client reads game files from the installation you select. The server supplies the galaxy list and decides whether commands succeed. The browser keeps each character’s window layout in a separate profile file.

[Game files and text](#game-files-and-text) · [Server messages](#server-messages) · [Saved settings](#saved-settings)

## Game files and text

### Texture priority

When a patch appears to leave an old texture in place, check for a loose copy first. For example, `texture/sample.dds` in the installation folder overrides the same path in every mounted archive. Otherwise the [archive reader](../../native/source/engine/shared/library/sharedFile/src/shared/TreeFile.cpp#L469-L499) uses the first match in priority order.

![A loose copy of texture/sample.dds in the installation wins. Without it, the priority 8 archive beats priority 4. The gateway skips a priority 5 search folder because it ranks below the top archive.](../assets/texture-priority.svg)

Suppose two archives have priorities 8 and 4, and a `searchPath` folder has priority 5. The priority 8 archive should win. Mounting the folder as loose files would give it priority over both archives, so the [gateway skips that folder](../../lib/player-archives.js#L194-L214). The [loose resource rules](../SECURITY-ISOLATION.md#loose-game-resources) explain which files the client can load directly.

### Command names and error messages

If a message names the wrong ability, check [`cmd_n`](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiSkillManager.cpp#L171-L175). If it gives the wrong reason for a failure, compare the server’s error code with the corresponding template in [`cmd_err`](../../native/source/engine/shared/library/sharedGame/src/shared/command/Command.cpp#L158-L180).

The [command queue](../../native/source/engine/client/library/clientGame/src/shared/command/ClientCommandQueue.cpp#L880-L895) supplies details such as the character’s current movement or state. The [message formatter](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiStringVariablesManager.cpp#L349-L381) inserts the translated details and ability name in the order the language requires.

## Server messages

### Login and galaxy connections

Sign-in and world entry use different connections. The login server sends a [list of galaxies with their hosts and ports](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiLoginManager.cpp#L428-L474). When you select a galaxy, the client [opens a second connection](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiLoginManager.cpp#L1042-L1047) to its advertised address.

If sign-in works but you can’t enter the world, confirm the galaxy’s address and port with the server operator. The gateway [rejects private and loopback addresses](../../lib/server-named.js#L38-L49) advertised by a public login server. See [connection limits](../SECURITY-ISOLATION.md#allowed-server-addresses).

### Movement between rooms

Two rooms can both contain a position `(2, 1)`. The coordinates are local to each room, so [movement updates](../../native/source/engine/client/library/clientGame/src/shared/controller/ClientController.cpp#L362-L395) also carry the parent ID.

![In metres along X and Z, the same local point (2, 1) becomes (12, 21) in room 41 and (32, 21) in room 42. Both rooms face the same way. The receiver skips the update if it cannot find the room.](../assets/room-position.svg)

At a doorway, compare the parent ID and local position on either side. The [receiving controller](../../native/source/engine/client/library/clientGame/src/shared/controller/ClientController.cpp#L501-L529) skips the update if it can’t find the new room. Applying the coordinates to the previous room would put the character in the wrong place.

### Combat cooldowns

The game can [start a cooldown timer](../../native/source/engine/client/library/clientGame/src/shared/command/ClientCommandQueue.cpp#L1034-L1058) before the server accepts a command. A [rejection](../../native/source/engine/client/library/clientGame/src/shared/command/ClientCommandQueue.cpp#L838-L862) clears the timer in the interface. The command queue checks the sequence ID before clearing the stored cooldown.

This check matters when two abilities share a cooldown. If the first command fails after the second begins, the late reply for the first command leaves the second command’s cooldown in effect.

## Saved settings

### Character layouts

For a given browser profile and gateway address, the Web Client [groups saved files by installation path](../../lib/native-app.js#L968-L975). Changing the login server keeps those files available. Moving the installation selects a different set of files.

The [layout path](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiSettings.cpp#L197-L215) is `profiles/<login>/<galaxy>/<character ID>.uis`. Check all three identifiers before you [import a backup](../PLAYING.md#profile-backup-and-import).

### Missing chat tabs and moved windows

- **Chat tabs.** The game reads [layout versions 0003 through 0006](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiSettings.cpp#L643-L675). [Versions 0003 through 0005](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiSettings.cpp#L371-L425) use older channel IDs, so the game discards their chat tab settings.
- **Window positions.** If the saved dimensions differ from the current render resolution, the [layout reader](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiSettings.cpp#L328-L366) ignores saved sizes and positions. Set the resolution before rearranging windows.
- **Toolbar and pet bar.** The [browser saves these positions separately](../../public/native/boot.mjs#L1141-L1159). When the game starts at a previously used resolution, it can restore the bars while keeping the latest shortcuts and chat settings.

### Save intervals

Log out before closing the tab. A browser can discard the page before the game finishes writing its settings. Before you clear site data, [export your layout](../PLAYING.md#profile-backup-and-import).

The [game’s autosave loop](../../native/source/engine/client/library/clientUserInterface/src/shared/core/CuiSettings.cpp#L935-L955) checks for changed settings during play. It saves when autosave is enabled and the configured interval has elapsed.

The browser also [requests a checkpoint](../../native/platform/wasm/win32/js/library_swg_win32.js#L773-L809) once a minute, when the tab becomes hidden and before asking you to confirm that you want to leave. In the [standard build](../../native/build-web.sh#L56-L86), the [link list](../../native/app/build-app.sh#L59-L65) omits the [checkpoint handler](../../native/app/src/SaveCheckpoint.cpp#L49-L93). The [request returns zero](../../native/platform/engine/shared/library/sharedFoundation/src/linux/Win32User.cpp#L4746-L4754). The timer cannot force the game to save unsaved changes. Files the game has already written can still reach browser storage.

---

[← Measurements](../performance/measurements.md) · [Contents](../README.md) · [Architecture →](../ARCHITECTURE-64BIT.md)
