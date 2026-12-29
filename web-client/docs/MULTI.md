# Multiple clients

Open separate game sessions in one browser tab with **MULTI**. Each character signs in separately. All sessions use the same game installation, server and WebGL 2 context.

**Local settings are temporary.** Closing, restarting or reloading a client discards its local settings and window positions. Reloading the host disconnects every client on the page. Log out in the game before closing a session.

## Build and launch

Use the [Web Client toolchain](../native/README.md#toolchain) on Linux or WSL2. From the repository root, run the following commands.

```sh
npm ci --ignore-scripts
npm run build:web -- --check --shared-gpu
npm run build:web -- --shared-gpu
npm run web:multi
```

1. Open the **SWG Web Client** address the gateway prints. Select the game folder and server.
2. Choose **Open multiple clients**, then **Open first client**. Sign in inside the game.
3. Select **New client** on that same page for each additional login. Separate browser tabs have separate graphics contexts and cannot share this storage.

The build writes `SwgClient.mjs` and `SwgClient.wasm` to `native-app-multi/`. The Windows packager bundles only the regular client. To return to [single-client play](PLAYING.md#web-client-startup), stop the gateway, unset `SWG_NATIVE_SHARED_GPU` if you exported it and run `npm run web` with the [regular build](../native/README.md#first-build).

## Client controls

| Shortcut | Action |
| --- | --- |
| **Alt + Shift + ←** or **→** | Previous or next client |
| **Alt + Shift + 1** through **9** | Corresponding client tab |
| **Alt + Shift + S** | **Switch clients** and individual activity |
| **Alt + Shift + F** | **Focus game** for the selected client |
| **Alt + Shift + Q** | Close confirmation for the selected client |

## Activity counters

| Host display | Meaning |
| --- | --- |
| **Foreground** or **Background** | Whether the host considers the game active. Browser focus also affects drawing. |
| **Running** | The renderer has presented a frame. Check login and connection status inside the game. |
| **FPS** | Presentations per second for the selected game. |
| **1/3 drawing** | One of three clients issued draw calls during the sample. |
| **Est. … shared** | Estimated duplicate texture and mesh storage avoided across the page. |

The [host samples activity](../public/native/multi-host.mjs#L236-L270) once a second. A sample can include two clients during a switch. A loading client can also draw. After loading, the default [background setting](performance/frame-pacing.md#hidden-tabs) normally leaves one client drawing. Opening the switcher or moving focus away can bring that count to zero.

Background games still process network traffic, world updates and pending uploads while the browser permits it. Each has [its own workers and memory](performance/multithreading.md#thread-ownership). A quiet drawing counter says nothing about CPU use.

The [1080p measurements](performance/multi-performance.md) separate the selected game’s frame rate from the total across the tab. [CPU and memory use](performance/cpu-and-memory.md) includes the background clients.

## Shared VRAM

A pair of characters near the same buildings can reuse many static textures and mesh buffers. Characters on different planets can also share an asset. The [shared VRAM counter](performance/shared-vram.md#shared-memory-counter) depends on which matching objects the clients hold **at the same time**.

For a comparison, keep the resolution fixed. Wait for the scene to finish loading after each change.

| Session state | Expected reading |
| --- | --- |
| One client | Zero duplicate storage avoided. The pool can already contain assets. |
| Second client nearby | Matching uploads raise the estimate. Each client still has a separate color and depth target. |
| One character travels | The estimate changes as assets enter and leave memory. Both clients may still need the same textures. |
| One client remains | After cleanup the estimate returns to zero. The remaining client can keep every object it needs. |

[Asset overlap](performance/shared-vram.md#asset-overlap) shows how to calculate the counter for several clients. [Worker counts](performance/multithreading.md#multiple-games) explain why CPU use can rise even when most clients have stopped drawing.

## Connection and display errors

| Symptom | First check |
| --- | --- |
| No **Open multiple clients** button | Check the gateway command and open the address printed by `npm run web:multi`. |
| Build mismatch or missing host page | Check the [build pair and gateway](ARCHITECTURE-64BIT.md#shared-graphics-mode). The ordinary gateway returns `404` for the [MULTI files](NATIVE-MODULES.md#shared-graphics-host). |
| Game no longer receives input | Close the switcher and choose **Focus game**. |
| Session ended or renderer failed | Use the **host's** restart control for the affected client. Reloading only the embedded game can leave it disconnected from the host. |
| Graphics device lost | All sessions depend on one context. After the device recovers, restart affected sessions individually. A host reload ends every session. |

---

[← Playing and settings](PLAYING.md) · [Contents](README.md) · [Game files →](NATIVE.md)
