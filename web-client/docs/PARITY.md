# Web Client support

[Play](#supported-features) · [Known limits](#known-limitations) · [Test coverage](#automated-test-coverage) · [Desktop comparison](#desktop-comparison)

The Web Client brings the game’s C++ interface and controls to the browser. On a compatible server you can choose a character, enter the world, move around and use the in-game menus. The browser saves your key bindings and window layouts separately for each installation.

![A patched SWG installation supplies the game data. The C++ build produces SwgClient.mjs and SwgClient.wasm. An authorized account connects you to a compatible server.](assets/classic-requirements.svg)

## Supported features

You’ll need an SWG installation patched for your server and an account you have permission to use. Your browser needs WebGL 2 and shared 64-bit WebAssembly memory (Memory64).

[Build the Web Client](../native/README.md) and run `npm run web` from the repository root. In Chrome or Edge, open the link beside **SWG Web Client** in the terminal.

The game follows `client.cfg` to find [patches with server-specific filenames](NATIVE.md). Enter the public server’s address and UDP login port even if your files list them. Blank fields on a fresh gateway use the installation’s settings under the [default connection limits](SECURITY-ISOLATION.md#allowed-server-addresses).

The [player guide](PLAYING.md) covers sign-in, controls and [3840 × 2160 displays](PLAYING.md#4k-resolution). Once you enter the world, try these checks.

1. Find your bindings in the [in-game keymap](PLAYING.md#controls-and-settings). Walk a few steps, turn the camera and open your inventory.
2. Move a window, log out and return at the same resolution. Check that the window stayed where you left it.
3. Test combat, crafting and space flight separately on your server. Each depends on the server’s protocol and patch set.

## Known limitations

**Voice** and **Card Game** are unavailable in the browser even if you see their menu entries.

| Last step that worked | What it confirms | What to check next |
| --- | --- | --- |
| **Game files ready** | The initial folder check passed. | [Look up the launch message](NATIVE.md#troubleshooting). |
| **Server online** | The login service answered **Check connection**. | [Sign in](PLAYING.md#server-and-sign-in) to request your characters. |
| Character selection | The login service returned your roster. | Check galaxy status and look for a [blocked game address](PLAYING.md#blocked-game-server-address). |

The galaxy can have a different address from the login service. If the gateway can’t reach that address, you may see your characters but be unable to enter the world.

For missing surfaces or effects, look for `VERTEX PROGRAM NOT UNDERSTOOD` in the browser console. When [shader translation](../native/graphics/webgl/README.md) fails, the renderer skips the affected draw.

## Automated test coverage

These checks use synthetic files and local substitutes for the game or browser. They run without an SWG installation or a game server. For a live scene, [compare the two clients](#desktop-comparison).

| Area | What the tests exercise |
| --- | --- |
| Game files | [Include order and priorities](../test/classic-priority.test.js) and [mixed-case archive names](../test/classic-mixed-case.test.js) |
| Startup | [Configuration and archive mounting](../test/native-full-boot-smoke.test.js) with a simulated game module |
| Settings | [Profile loading and saving](../test/native-profile-lifecycle.test.js) with simulated browser storage |
| Network | [Relay address and size limits](../test/native-udp-relay-bounds.test.js) using local traffic |
| Display | [Canvas alignment, frame completion and gamma correction](../test/native-webgl-handoff.test.js) without a GPU |

### Desktop comparison

1. Use the same server, game files and character. Match the location, camera and settings. Log out between sessions.
2. Repeat a single action, such as walking through a doorway or opening inventory. Note where the results first differ. For a connection problem, say whether you reached character selection or entered the world.
3. Include the revision, browser, operating system, window size, browser zoom and display resolution. Omit account details and game files. [Review screenshots and logs before sharing](SECURITY-ISOLATION.md#credentials).

If you’re fixing the problem, add a [regression test](TESTING-AND-BENCH.md#individual-tests) for that action and a second case that already works.

---

[← Game files](NATIVE.md) · [Contents](README.md) · [Inside the port →](performance/README.md)
