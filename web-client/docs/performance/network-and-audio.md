# Networking and audio

A long file read can delay a movement update even if the server has already replied. The browser’s network worker can queue the reply, and its audio thread can keep playing music, while the game thread waits for the file.

[UDP relay](#udp-relay) · [Acknowledgements during file reads](#acknowledgements-during-file-reads) · [Audio mixing](#audio-mixing) · [No sound](#no-sound) · [Network and audio tests](#network-and-audio-tests)

## UDP relay

On Windows, the C++ client sends a datagram directly to a UDP socket. In the browser, the same call writes to shared memory and wakes a worker. The worker sends the datagram over a WebSocket to the local gateway, which owns the UDP socket.

![The C++ UDP manager and a network worker exchange packets through one shared send ring and a receive ring per socket. WebSockets run over loopback to the local gateway. UDP connects the gateway to the game server. Replies follow the reverse route.](../assets/packet-route.svg)

Replies follow the reverse route. The worker queues each reply for its socket, where it may wait until the game finishes the current frame.

<details>
<summary><strong>Socket API mapping</strong></summary>

The [UDP library](../../native/source/external/3rd/library/udplibrary/UdpLibrary.cpp) uses `sendto` and `recvfrom` on nonblocking sockets. [WasmWinsock](../../native/platform/wasm/winsock/WasmWinsock.cpp) implements these calls with circular queues, also called rings, in shared memory.

By default, the [network worker](../../native/platform/wasm/winsock/library_swg_winsock.js) manages one WebSocket per game socket and handles open and close requests in order. All sockets share one send ring. Each has its own receive ring. When a broken connection reopens, the worker skips held game packets older than one second. It always sends disconnects and relay control messages.

</details>

### Packet overhead

A **496-byte** game packet fits in a **510-byte WebSocket frame**. The extra 14 bytes carry the address, port and WebSocket framing. The local gateway removes them and forwards the original **496 bytes** as the UDP payload.

![A 496-byte UDP payload becomes a 502-byte message. One WebSocket frame takes 510 bytes outbound or 506 inbound. The send ring uses 528 bytes in memory.](../assets/relay.svg)

<details>
<summary><strong>WebSocket header sizes</strong></summary>

The [client defaults](../../native/source/engine/shared/library/sharedNetwork/src/shared/ConfigSharedNetwork.cpp) set `maxRawPacketSize` and `fragmentSize` to 496 bytes, though a connection can negotiate a smaller size. The example assumes equal payloads in both directions and one unfragmented [WebSocket frame](../../lib/udp-relay.js) each way.

| Location | Calculation | Bytes |
| --- | --- | ---: |
| WebSocket message | 496 + 4 for IPv4 + 2 for port | 502 |
| Browser to gateway | 502 + 4 for header + 4 for mask | 510 |
| Gateway to browser | 502 + 4 for header | 506 |
| UDP payload beyond the gateway | Original game data | 496 |

The [browser frame](../../test/native-udp-relay-bounds.test.js) includes a four-byte masking key, which explains why the gateway’s unmasked reply is four bytes smaller. The totals exclude TCP, IP and UDP headers.

The **528-byte record** in the send ring includes 16 bytes of bookkeeping and 10 bytes of padding to align the next record on a 16-byte boundary. Only the 502-byte message goes into the WebSocket frame.

</details>

### Socket queues

One busy socket can delay all the others. If the oldest message won’t fit in its WebSocket buffer, the worker leaves it at the front of the shared send ring, blocking later messages until space opens up.

The worker normally requests a retry after **5 ms**, though the browser can schedule it later. If the ring fills in the meantime, a nonblocking send can fail.

<details>
<summary><strong>Queue limits, retries and dropped packets</strong></summary>

The worker normally sleeps on `Atomics.waitAsync` until the next send. A blocked message sets the 5 ms retry timer. Without `waitAsync`, the worker polls every 4 ms.

| Queue | Default limit | At capacity |
| --- | --- | --- |
| Shared send ring | 4 MiB across sockets | Nonblocking send returns `WSAEWOULDBLOCK` |
| Receive queue | 4 MiB requested per socket | The worker can drop incoming packets |
| WebSocket send or pre-open buffer | 4 MiB per socket | Message stays in the ring |
| Gateway to UDP | 4,096 pending datagrams or 4 MiB | The gateway drops further packets |
| Gateway to browser | 4 MiB write buffer | The gateway drops further replies |

The gateway pauses WebSocket reads at 64 pending and in-flight sends combined and can resume at 32 or fewer. It requests a 4 MiB UDP receive buffer from the operating system, which may grant a different size. Queue limits alone cannot predict round-trip time.

</details>

## Acknowledgements during file reads

The server needs acknowledgements from the C++ client to keep sending data. A long file read can delay the game update that sends them.

After **250 ms** without a regular network update, the file reader can call the UDP manager to send acknowledgements. It can repeat the call at intervals of at least **50 ms** while waiting. The game handles queued events when normal updates resume.

<details>
<summary><strong>UDP service interval</strong></summary>

[Game startup](../../native/source/engine/client/library/clientGame/src/shared/core/Game.cpp) enables `pumpTransportWhileLoading` by default. [FileStreamer](../../native/source/engine/shared/library/sharedFile/src/shared/FileStreamer.cpp) schedules the extra calls, and [NetworkHandler](../../native/source/engine/shared/library/sharedNetwork/src/shared/NetworkHandler.cpp) services the UDP managers while deferring game callbacks.

By default, the engine skips these calls when the incoming queue exceeds 64 MiB or when the engine’s own network thread is active. That thread is separate from the browser worker and is off by default.

After a dropped WebSocket connection, the worker normally retries after 100 ms and doubles the interval up to 8 seconds. Close codes `1002`, `1007` and `1009` stop retries. [The startup code](../../public/native/boot.mjs) enables socket resumption, so the relay can reserve the UDP port for two seconds after an abnormal disconnect. A later attempt may need a new port.

</details>

To check where a delay begins, compare the counters at `GET /native/udp-stats.json` before and after the same action.

- `packetsOut` counts replies the gateway queues for the browser. It cannot tell you when a reply reached the browser or affected the picture.
- `droppedPackets` can increase when a queue fills, a policy rejects a packet or the peer is unknown. Check [server selection](../SECURITY-ISOLATION.md#allowed-server-addresses) before attributing a drop to load.

## Audio mixing

The game thread selects the sounds to play. Once playback starts, the browser’s audio thread can keep mixing while the game works on the next frame.

The Web Client mixes voices and reverb at the original **22,050 Hz**, then resamples the combined channels at **48,000 Hz** for Web Audio.

![The game thread reads files and picks voices. An AudioWorklet mixes voices, reverb and queued movie audio at 22,050 Hz. The mixer resamples the combined channels to 48,000 Hz for Web Audio. The same millisecond contains more output samples.](../assets/audio-mix.svg)

<details>
<summary><strong>Audio thread scheduling</strong></summary>

The [original client](../../native/source/engine/client/library/clientAudio/src/win32/Audio.cpp) opens a 16-bit Miles driver at 22,050 Hz. The Web Client retains the game’s rules for selecting and prioritizing sounds and uses miniaudio to decode samples.

The [browser build](../../native/app/build-app.sh) runs the game on a pthread that handles game callbacks. Two reader threads fetch sounds that are not in memory. The browser’s main thread creates the audio context and an AudioWorklet.

The worklet runs the [GameAudio mixer](../../native/source/engine/client/library/clientAudio/src/win32/GameAudio.cpp) in WebAssembly on the audio rendering thread and copies interleaved samples into separate Web Audio channel buffers. Decoding runs outside the mixer lock, though an audio callback may still wait briefly for it.

</details>

### Audio buffer duration

A browser request for 128 frames at 48,000 Hz covers **2.67 ms** of playback. The decoder can read 512 source frames at once and keep unused samples for a later request.

<details>
<summary><strong>Decoder blocks, filter lookahead and latency estimates</strong></summary>

An audio frame holds one sample per channel. The mixer generates enough frames at 22,050 Hz to feed the output filter, then resamples the mix.

| Stage | Default or limit |
| --- | --- |
| Playing sounds | `maxSampleCount` starts at 32 and accepts 16–64 |
| Voice decoder | 512 source frames plus one for interpolation across blocks |
| Movie audio | Up to 128 × 4,096 interleaved 16-bit samples per stream |
| Output filter | 48 taps with 24 input frames of lookahead |
| Worklet | Requested frame count, scratch space for up to 4,096 frames per channel |

The output request spans `128 / 48000 × 1000 ≈ 2.67 ms`. The filter looks ahead by 24 frames at the mix rate, or `24 / 22050 × 1000 ≈ 1.09 ms`.

The Web Client estimates device latency by adding one 128-frame interval to the audio context’s `baseLatency` and rounding to milliseconds. The delay from a click to an audible sound also includes the wait for the next mix and the hardware output delay.

</details>

### When a sound file arrives late

The picture keeps moving while a sound file loads. Music and loops start when their file arrives. A sound that belongs to a moment is dropped once it would be too late.

<details>
<summary><strong>Waiting times and settings</strong></summary>

| Sound | How long it waits |
| --- | --- |
| Loops and music | Until the file arrives |
| Speech | 10 seconds |
| Interface | 0.5 seconds |
| Other effects | 0.15 seconds |

These [settings](../../native/source/engine/client/library/clientAudio/src/win32/ConfigClientAudio.cpp) belong in the `[ClientAudio]` section. The game reads them once at startup.

| Setting | Default | Purpose |
| --- | --- | --- |
| `soundsWaitForFiles` | `true` | `false` lets the game thread read late files, which can stop the picture |
| `ownSoundsMB` | `6` | Keeps your steps, blows and weapon sounds in memory. `0` turns it off |
| `idleSoundsMegabytes` | `32` | Keeps short sounds for their next use. `0` turns it off |
| `readLongSoundsAhead` | `true` | Fetches delayed long sounds and nearby ambience early |
| `startSoundsTogether` | `true` | Starts the sounds of one frame in the same mixing step |

</details>

## No sound

1. **Click the game or press a key.** The browser can suspend playback until you interact with the page. If playback pauses again, the page listens for another gesture.
2. **Check the selected audio device** and the [page isolation headers](../SECURITY-ISOLATION.md#isolation-headers). The worklet needs a 48 kHz context. The mixer can downmix surround sound to a layout the device supports. If opening the requested device configuration fails, the game tries stereo before disabling sound.
3. **Trigger the sound again.** A short effect can finish while playback is suspended.

<details>
<summary><strong>Audio clock</strong></summary>

After 200 ms without audio rendering on an open device, the game thread can advance the mix silently by up to one second per service call. It discards the output while updating playback positions and firing completion events. This keeps old effects from playing together when sound returns.

</details>

## Network and audio tests

The offline checks cover packet handling and the sound clock. Live server latency and the delay to your speakers require separate measurements.

<details>
<summary><strong>Relay and audio tests</strong></summary>

From the repository root, use Node.js 24 or later to check queue handling, counter direction and worklet response headers with synthetic inputs.

```sh
node --test test/udp-relay-hotpath-fixes.test.js \
  test/native-udp-stats.test.js test/native-audioworklet-headers.test.js
```

</details>

<details>
<summary><strong>Offline clock test</strong></summary>

After [building the Web Client](../../native/README.md) on Linux, activate Emscripten and set `EMSDK` to its SDK directory. Run the [offline clock test](../../native/app/tests/audio_suspended_clock_test.sh) from the repository root to check suspended playback on the host and in Memory64 under Node.js.

```sh
export SWG_PORT_ROOT="$PWD/native"
export SWG_SRC_TREE="$SWG_PORT_ROOT/source"
bash native/app/tests/audio_suspended_clock_test.sh
```

</details>

---

[← Frame pacing](frame-pacing.md) · [Performance](README.md) · [Measurements →](measurements.md)
