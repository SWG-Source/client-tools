# In-game testing

Use the compiled game client, a patched installation and an authorized account on the intended galaxy. Check the gateway’s selected server before you sign in. A connection check, a character list or a moving frame counter alone cannot confirm gameplay.

[Build](#build-verification) · [Play](#in-game-tests) · [Multiple clients](#shared-graphics-tests) · [Gateway diagnostics](#gateway-tests) · [Compare builds](#compare-builds)

## Build verification

Use a case-sensitive Linux checkout and the [native toolchain](../native/README.md#toolchain). From `web-client/`, install dependencies, check the prerequisites and build the single-client version.

```sh
npm ci --ignore-scripts
npm run build:web -- --check
npm run build:web
```

Keep `SwgClient.mjs` and `SwgClient.wasm` together. Record the source revision and identify the pair you actually serve. If you already have a matching build, you can go straight to the game.

## In-game tests

1. Run `npm run web`. Open the **SWG Web Client** link in a browser that supports shared Memory64.
2. [Choose your patched installation and server](PLAYING.md#server-and-sign-in). Confirm the intended galaxy, sign in and enter the world with your test character.
3. Record the initial state and the result you expect. Use the game controls to perform the action. Check the server’s response to that action. For example, walk from a fixed landmark to a second one and verify the character’s new position through a server observation or a second connected character.
4. For a visual issue, record the screen state alongside the confirmed game action. Note when a pause or artifact first appears and whether it recurs on a return visit.
5. Undo temporary changes, log out normally and confirm the character has left the world. Stop your gateway with <kbd>Ctrl</kbd> + <kbd>C</kbd> when all of its clients have finished.

Record the time, character alias, build, browser, operating system, resolution, graphics settings, steps, expected result, actual server response and cleanup. [Remove private details](SECURITY-ISOLATION.md#credentials) before sharing.

If you cannot establish the connection or confirm the response, record the last observed step and what remains unverified. Repeat the affected case in the game when the connection is available.

## Shared graphics tests

For [multiple clients](MULTI.md#build-and-launch), add `--shared-gpu` to the build. The compiled pair belongs in `native-app-multi/`.

```sh
npm run build:web -- --check --shared-gpu
npm run build:web -- --shared-gpu
npm run web:multi
```

Use a separate authorized character for each client. Verify each character in the world and exercise each client independently. Check that only the intended character responds when you switch focus. Record the [activity counters](MULTI.md#activity-counters) alongside each character’s observed action. Log out each character and confirm that the remaining clients can still play.

## Gateway tests

While the client is connected, use the [gateway diagnostics](TOOLS-CLI-REFERENCE.md#gateway-diagnostics) to interpret the connection. A successful probe can report `ready=false`. That field describes the selected game folder.

| Observation | Next step |
| --- | --- |
| Gateway unreachable | Check the running process and the port it printed at startup. |
| `ready=false` | Select the [game folder](NATIVE.md) on the start page. |
| Sign-in stalls | Compare `sessions`, `in` and `out` during sign-in. If browser traffic rises without replies, [check the server selection](NATIVE-HTTP-API.md#server-selection). |
| Character list appears but the world does not load | Check the game server address returned by the login service against the [connection limits](SECURITY-ISOLATION.md#allowed-server-addresses). |

## Compare builds

Repeat the same in-world action with the same installation, character, location and graphics settings. Log out between builds. Compare the server outcomes before comparing [frame times and pauses](performance/measurements.md). For a regression, repeat the previously failing action and a related action that already worked.

---

[← Commands](TOOLS-CLI-REFERENCE.md) · [Contents](README.md) · [Web Client →](../README.md)
