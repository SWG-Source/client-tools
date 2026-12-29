# Engine performance

At 60 FPS, the client has about 16.67 ms to process input, update the world and draw each frame. Reading a file or compiling a shader can take longer than that. The Web Client moves some of this work to other threads and spreads the rest across frames.

[Compare the Windows and browser clients](desktop-and-web.md) or [look up changes by subsystem](changes.md).

## Performance results

| Recording | Measurements |
| --- | --- |
| [4K on Tatooine](4k-performance.md) | 49,355 frame intervals, with separate results for standing, turning and running. |
| [Multiple clients at 1080p](multi-performance.md) | Frame rate by character count, frames within budget and the difference between one view and all views drawing. |
| [CPU and memory](cpu-and-memory.md) | Worker activity, system RAM, graphics memory and shared assets in one city and across planets. |
| [4K with a 60 FPS limit](measurements.md#4k-recording-on-tatooine) | An eight-second input sample with a 51 ms hitch. |

The 4K and 1080p recordings used different builds and scenes. The two 4K recordings also used different frame limits.

## Subsystems

![Pointer events reach the C++ worker. WebGL draws into the canvas. Only a cache miss makes a round trip to the local gateway.](../assets/frame-path.svg)

| Chapter | What to look for |
| --- | --- |
| [Runtime](runtime.md) | The page handles browser events while a worker runs the C++ game loop. |
| [Multithreading](multithreading.md) | Which threads read and unpack files, build terrain and submit graphics commands. |
| [Input and camera](input-and-camera.md) | The client maps pointer positions to game pixels and keeps clicks and keystrokes in order. |
| [World streaming](world-streaming.md) | A building can appear at a lower level of detail while the client loads the model it needs. |
| [Archive reads](asset-streaming.md) | A cache miss sends a request for a range of bytes to the local gateway. |
| [Rendering](rendering.md) | WebGL 2 draws the scene with translated shaders and reuses graphics state between draws. |
| [Shared VRAM](shared-vram.md) | How several clients reuse a texture or mesh and what happens when one edits it. |
| [Frame pacing](frame-pacing.md) | The time spent presenting the image counts toward the frame limit. |
| [Network and audio](network-and-audio.md) | Packet delivery, game updates and audio playback run on separate schedules. |
| [Frame timing analysis](measurements.md) | Engine counters, percentiles and how to record frame intervals. |

## Performance comparisons

### Zoom rate

At a zoom speed of 20%, the camera closes one fifth of the remaining distance to its target in a single 60 Hz update. At 120 Hz it gets two updates in the same time. Moving 20% per update would close 36% of the gap. The camera [adjusts each step for elapsed time](input-and-camera.md#camera-zoom), so the two updates still cover 20%.

### Model queue

![In the Memory64 replay with STLport, median time for 512 requests fell from 372.03 to 35.03 µs. Four requests took slightly longer with the new queue.](../assets/detail-queue.svg)

The client searches a short list directly. When a new request arrives with 64 already waiting, it builds an index to detect duplicates and a heap to select the nearest model.

In the [STLport Memory64 replay](world-streaming.md#model-queue-benchmarks), the new queue took slightly longer to process four requests. The median rose from **0.046 to 0.065 µs**. At 4,096 requests, the median fell from **23.48 to 0.39 ms**. The replay measured the time to fill and drain the queue. It excluded file reads, model creation and drawing.

### 4K readback bandwidth

A 3840 × 2160 image at four bytes per pixel occupies **31.64 MiB**. Reading back 60 frames per second transfers **1.85 GiB/s** before any additional copies on the page.

[Direct presentation](frame-pacing.md#direct-presentation) lets the browser display the worker’s canvas in place. If that path is unavailable, the [copy path](frame-pacing.md#copy-presentation) reads the pixels back.

## Latency diagnostics

| What you notice | Inspect first |
| --- | --- |
| Selecting a folder takes a long time | [Folder checks and archive setup](asset-streaming.md#folder-selection-time) |
| The game pauses on entering a town | [World creation](world-streaming.md#object-creation) and [loader callbacks](world-streaming.md#loader-callbacks) |
| A click lands beside its button | [Canvas size and pointer coordinates](input-and-camera.md#pointer-scale) |
| The picture stalls when a surface first appears | [Shader compilation and reuse](rendering.md#shader-translation) |
| Motion stutters despite a high average frame rate | [Frame intervals and slow frames](measurements.md) |
| Sound starts late or a reply lags | [Packet timing](network-and-audio.md#socket-queues) and [audio buffering](network-and-audio.md#audio-buffer-duration) |

---

[← Support](../PARITY.md) · [Contents](../README.md) · [4K performance →](4k-performance.md)
