# Web Client documentation

For a first build, check the [requirements](GETTING-STARTED.md) and [install the toolchain on Linux or WSL2](../native/README.md#toolchain). If you already have a matching `SwgClient.mjs` and `SwgClient.wasm` in `native-app/`, run `npm run web` from `web-client/` and [open the start page](PLAYING.md#web-client-startup).

[Read the illustrated guide](https://swg-source.github.io/client-tools/web-client/) or [download the offline edition](https://github.com/SWG-Source/client-tools/archive/refs/heads/gh-pages.zip). Extract the ZIP, open `web-client/index.html` and press <kbd>/</kbd> to search.

## Getting started

1. [Choose the SWG installation](PLAYING.md#game-files) patched for your server. The gateway reads `client.cfg` and the archives from that folder.
2. [Connect and sign in](PLAYING.md#server-and-sign-in). The login port comes from your server operator. The address in your browser points to the local gateway.
3. [Set the resolution](PLAYING.md#4k-resolution), [adjust the controls](PLAYING.md#controls-and-settings) or [change the frame limit](PLAYING.md#frame-limit).

For several characters in one tab, use the [MULTI build](MULTI.md#build-and-launch). Each character signs in separately. Closing the host discards local settings for every session in it.

### Troubleshooting

| Symptom | First check |
| --- | --- |
| The build stopped | [First failed step and build log](../native/README.md#build-failures) |
| The gateway rejected a folder | [Configuration files and archives](NATIVE.md#troubleshooting) |
| The login screen won’t connect | [Server address, port and account](PLAYING.md#no-server-response) |
| The previous server is still selected | [Server selection](PLAYING.md#server-selection) |
| My characters appear but the world won’t load | [Login and galaxy connections](design-decisions/README.md#login-and-galaxy-connections) |
| The display stopped updating | [Frame counters and display errors](NATIVE.md#frozen-display) |
| A window is off screen | [Window positions](PLAYING.md#off-screen-windows) |
| Settings disappeared after a folder change | [Profile backup and import](PLAYING.md#profile-backup-and-import) |

## Engine performance

| Measurement | Data |
| --- | --- |
| [4K on Tatooine](performance/4k-performance.md) | Standing, turning and running over 28 ten-second windows. |
| [Multiple clients at 1080p](performance/multi-performance.md) | Selected camera FPS, time between frames and the cost of drawing background views. |
| [CPU and memory](performance/cpu-and-memory.md) | Processor time, RAM and GPU memory at seven character counts. |
| [Frame timing](performance/measurements.md#4k-recording-on-tatooine) | An eight-second recording at the 60 FPS limit, including a 51 ms stall. |

The [engine overview](performance/README.md) covers the [changes from Windows](performance/desktop-and-web.md), [worker threads](performance/multithreading.md) and [shared graphics memory](performance/shared-vram.md). The [subsystem index](performance/changes.md) lists what changed in each part of the Windows client.

## Server connections

**Server online** means the login service responded. After character selection the game can connect to a different address. Check the [addresses the gateway allows](SECURITY-ISOLATION.md#allowed-server-addresses) and the [connection diagnostics](NATIVE-HTTP-API.md#connection-diagnostics).

In a regular session, clearing the server fields leaves the previous selection active. [Restart the gateway](PLAYING.md#server-selection) to return to the installation’s settings. In MULTI, selecting **Open multiple clients** with both fields blank [requests the installation’s login settings](SECURITY-ISOLATION.md#connection-settings).

## Reference

| Work area | Guides |
| --- | --- |
| Game behavior | [Design decisions](design-decisions/README.md) · [Support limits](PARITY.md) |
| Browser and engine | [Architecture](ARCHITECTURE-64BIT.md) · [Module map](NATIVE-MODULES.md) |
| Local gateway | [HTTP and WebSockets](NATIVE-HTTP-API.md) · [Data isolation](SECURITY-ISOLATION.md) |
| Native build | [Compiler and SDK](../native/README.md) · [Shader translator](../native/graphics/webgl/README.md) · [Excluded files](../native/HELD.md) |
| Development | [Contributor checklist](ARCHITECTURE-64BIT.md#contributor-checklist) · [Commands](TOOLS-CLI-REFERENCE.md) · [Tests and benchmarks](TESTING-AND-BENCH.md) · [Style guide](STYLE.md) |

---

[← Project](../README.md) · [Web Client build →](../native/README.md)
