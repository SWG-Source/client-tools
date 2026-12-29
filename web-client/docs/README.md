# SWG Web Client documentation

[Check what you need](GETTING-STARTED.md) or [build on Linux or WSL2](../native/README.md#toolchain). If you already have a build, run `npm run web` from the repository root and [open the start page](PLAYING.md#web-client-startup).

[Download the illustrated field guide](https://github.com/Cekis/swg-web-client/archive/refs/heads/gh-pages.zip) to read offline. Extract the ZIP and open `index.html`.

## Getting started

1. [Choose the SWG installation](PLAYING.md#game-files) patched for your server.
2. [Connect and sign in](PLAYING.md#server-and-sign-in).
3. [Set the resolution](PLAYING.md#4k-resolution) and [adjust the controls](PLAYING.md#controls-and-settings).

For two or more characters in one tab, use the [multiple-client build](MULTI.md).

Check the required patch set before [switching servers](PLAYING.md#server-selection). [Back up your settings](PLAYING.md#profile-backup-and-import) before moving your installation or clearing browser data.

### Troubleshooting

| Symptom | What to check |
| --- | --- |
| The build stopped | [First failed step and build log](../native/README.md#build-failures) |
| The gateway rejected a folder | [Configuration files and archives](NATIVE.md#troubleshooting) |
| The login screen won’t connect | [Server address, port and account](PLAYING.md#troubleshooting) |
| Sign-in succeeded but the world won’t load | [Galaxy address and connection limits](design-decisions/README.md#login-and-galaxy-connections) |
| The display stopped updating | [Frame counters and display errors](NATIVE.md#frozen-display) |
| A window is off screen | [Window positions](PLAYING.md#off-screen-windows) |

## Engine performance

[4K performance on Tatooine](performance/4k-performance.md) includes the full route, running frame times and stationary views. For several characters in one tab, see [frame rates by character count](performance/multi-performance.md) and [CPU, RAM and graphics memory](performance/cpu-and-memory.md).

[Compare the Windows client with the Web Client](performance/desktop-and-web.md) or [look up a specific change](performance/changes.md). The [performance guide](performance/README.md) explains how the browser handles each part of a frame.

[Multithreading](performance/multithreading.md) covers worker counts and queues. [Shared VRAM](performance/shared-vram.md) explains which assets several clients can reuse and how the host estimates memory savings.

## Reference

| Work area | Guides |
| --- | --- |
| Game behavior | [Design decisions](design-decisions/README.md) · [Support limits](PARITY.md) |
| Browser and engine | [Architecture](ARCHITECTURE-64BIT.md) · [Module map](NATIVE-MODULES.md) |
| Local gateway | [HTTP and WebSockets](NATIVE-HTTP-API.md) · [Data isolation](SECURITY-ISOLATION.md) |
| Native build | [Compiler and SDK](../native/README.md) · [Shader translator](../native/graphics/webgl/README.md) · [Excluded files](../native/HELD.md) |
| Development | [Commands](TOOLS-CLI-REFERENCE.md) · [Tests and benchmarks](TESTING-AND-BENCH.md) · [Style guide](STYLE.md) |

---

[← Project](../README.md) · [Web Client build →](../native/README.md)
