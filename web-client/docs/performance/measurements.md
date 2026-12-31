# Frame timing analysis

With a 60 FPS limit and <kbd>W</kbd> held for eight seconds on Tatooine at 4K, the Web Client averaged **58.8 FPS**. The median frame interval was 16.7 ms, close to the 60 Hz target. The longest gap lasted **51 ms**, more than three refresh periods.

[Uncapped 4K route](4k-performance.md) · [60 FPS recording](#4k-recording-on-tatooine) · [Timing counters](#frame-timing-counters) · [Session recording](#session-recording)

## 4K recording on Tatooine

![In eight seconds on Tatooine, 470 engine frames had a median interval of 16.7 ms. Two intervals exceeded 33.4 ms.](../assets/frame-intervals.svg)

Of the 470 intervals recorded while holding <kbd>W</kbd>, two exceeded 33.4 ms. The 51 ms gap came about one second into the sample. A 34 ms gap followed just after the three-second mark.

Each dot measures the time between [successive starts of presentation](../../native/graphics/webgl/draw/PerfBlock.inc#L63-L71) in the engine. The lines mark one and two refresh periods at 60 Hz, or 16.67 and 33.33 ms. Measuring when a pixel reached the monitor or a keypress became visible takes a separate test.

### Frame time percentiles

All three samples had a 16.7 ms median, but the slowest intervals differed. With <kbd>W</kbd> held down, the 95th percentile (p95) was 23.1 ms. In the sorted list, 23 entries follow that value. Even at p99 (27.8 ms), four entries remain, including both hitches.

The route check failed, so the three samples may cover different scenery. The recording cannot isolate the effect of either movement key.

![All three windows had a 16.7 ms median. The p95, p99 and maximum intervals in ms were 18.7, 21.7 and 27 idle, 18.8, 25 and 30.4 holding D, and 23.1, 27.8 and 51 holding W. The routes differed.](../assets/frame-percentiles.svg)

<details>
<summary><strong>Frame times by activity</strong></summary>

| Input | Frames | Mean FPS | Median | p95 | p99 | Over 33.4 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Idle · 25 s | 1,493 | 59.7 | 16.7 ms | 18.7 ms | 21.7 ms | 0 |
| Hold <kbd>D</kbd> · 8.01 s | 477 | 59.6 | 16.7 ms | 18.8 ms | 25.0 ms | 0 |
| Hold <kbd>W</kbd> · 8 s | 470 | 58.8 | 16.7 ms | 23.1 ms | 27.8 ms | 2 |

</details>

<details>
<summary><strong>Test conditions and limits</strong></summary>

- SWG Web Client [`d448a82c`](https://github.com/Cekis/swg-web-client/commit/d448a82cc0a887f9769c5d3d1b74a48e179bbb53), Linux, Chromium 159.0.8154.112 running headless, GeForce RTX 4080, shared Memory64, a 3840 × 2160 canvas at device scale 1 and a 60 FPS game limit.
- Each row covers a separate window in one live session on Tatooine. Dividing completed frames by elapsed wall time gives the mean FPS. For <kbd>W</kbd>, 470 ÷ 8 gives 58.75 FPS before rounding. The chart rounds run lengths to whole seconds.
- This capture retained individual intervals. For percentile fraction `p`, it used the sorted value at zero-based index `floor(p × count)`. The [ordinary recorder](#recording-format) uses a different ranking rule and summarizes shorter windows.
- The capture recorded speed and frame counters but no camera position or orientation. It cannot establish a matched-view speedup or a sustained minimum FPS.

</details>

## Frame timing counters

The [multiple-client recording](multi-performance.md#presentation-timing) separates time inside the presentation call from the gap before the next one. At eight characters, the gap alone exceeded 16.67 ms in 692 of the 700 late frames in the plaza view.

Find the pause in the [engine intervals](frame-pacing.md#timing-counters), then use the other counters from that time window to narrow down its cause.

| What you see | What to check next |
| --- | --- |
| A delay before sign-in | [Time folder selection and catalog setup](asset-streaming.md#folder-selection-time) separately from world loading. |
| A pause on the first turn into town | Repeat the turn and check [loader callbacks](world-streaming.md#loader-callbacks) and [first use of shaders](rendering.md#shader-compilation). The [queue replay](world-streaming.md#model-queue-benchmarks) excludes both. |
| A high `presentMs` near the frame limit | Check the actual [presentation path](frame-pacing.md#presentation-paths). A wait for refresh can raise this timer even when intervals are steady. |
| A frozen picture with steady page callbacks | Check the [display counters](../NATIVE.md#frozen-display). Page callbacks can continue while the engine stalls. |

<details>
<summary><strong>Slow frame diagnostics</strong></summary>

When available, [`parts`](../../public/native/perf.mjs#L134-L157) reports average milliseconds per frame for each task on the game thread. The `counts` field totals events or bytes across the sample.

In the synthetic [recorder test](../../test/perf-parts.test.js#L34-L46), the game thread spends 2 ms handling network traffic on each of nine frames and 42 ms on the tenth. The average is **6 ms per frame**, but the `slow` row shows that network handling took **42 of the 55 ms** on that last frame. Measuring a server round trip requires [packet timings](network-and-audio.md#socket-queues).

[Slow records](../../native/source/engine/shared/library/sharedDebug/src/shared/SwgPerfParts.cpp#L40-L80) capture frames longer than `1000 / 30` ms, while `over33` counts only those longer than 33.4 ms. A 33.36 ms frame therefore qualifies for `slow` without increasing `over33`. A positive `missed` count means some slow frames lack a detailed row.

</details>

## Session recording

1. [Start the Web Client](../../native/README.md#launch-verification) and [choose the patched folder](../PLAYING.md#game-files). If you need a server override, select **Use server for play** first.
2. Open [`/native/?perf=1`](../../public/native/boot.mjs#L1676-L1702) at the same gateway address and sign in through the game. Once the world loads, open **Frame stats** on the right and look for **game frames**. The **page frames** label means the recorder is measuring browser callbacks. Close the panel before timing.
3. Keep the tab visible as you hold the view still, turn toward a landmark and walk a fixed route. Note the time of each action along with the build, browser, GPU, render size, display refresh rate, frame limit and graphics settings.
4. Before leaving the page, choose **Frame stats** → **Download records** to save `swg-frames.jsonl`. Log out before stopping the gateway.
5. Change one variable and repeat with the same character, lighting, view and route. Then reverse the run order. Separate first visits from returns and report any runs where the views differed.

### Recording format

The [recorder](../../public/native/perf.mjs#L261-L328) writes a `type=s` summary about once a second. On loopback, the [local gateway](../../lib/native-perf-log.js#L76-L113) saves batches in `runtime/perf/` by default. For detailed `slow` rows, use its `perf-*.jsonl` file. The [page download](../../public/native/perf.mjs#L452-L458) keeps up to 3,600 recent summaries and can omit detailed rows already sent to the gateway.

Compare `src=engine`, `vis=visible` samples of the same activity. Exclude loading screens, resizes and transitions. Match the recorded `present` value (`direct` or `readback`) unless you’re [testing that choice](frame-pacing.md#frame-timing-tests).

<details>
<summary><strong>Ten longest intervals</strong></summary>

Run this from the folder containing `swg-frames.jsonl` with Node.js 24 or newer. Each row covers one sample. Use `t`, the elapsed time in seconds at the end of the sample, to match a peak to an action in your notes.

```bash
node --input-type=module - swg-frames.jsonl <<'NODE'
import { readFileSync } from 'node:fs'
const rows = readFileSync(process.argv[2], 'utf8').split(/\r?\n/)
  .filter(Boolean).map(line => JSON.parse(line))
const play = rows.filter(r => r.type === 's' && r.src === 'engine' &&
  r.vis === 'visible' && ['standing', 'walking', 'running'].includes(r.act))
console.table(play.filter(r => r.frames > 0).sort((a, b) => b.max - a.max)
  .slice(0, 10), ['t', 'act', 'present', 'frames', 'med', 'p99', 'max', 'over33'])
console.log('Samples with zero frames', play.filter(r => r.frames === 0).map(r => r.t))
NODE
```

If the table is empty, check the source, visibility and activity labels. The command lists zero-frame samples separately because they have no interval to rank.

</details>

The [recorder](../../public/native/perf.mjs#L60-L70) calculates p99 using the one-based rank `ceil(0.99 × count)`. With 60 intervals, it selects the 60th value, so **p99 equals the maximum**. The [Frame stats panel](../../public/native/perf.mjs#L363-L377) reports the middle of the sample medians and estimates FPS by dividing the frame count by the number of timer ticks. Delayed ticks can distort that estimate.

Compare peak durations and counts above 33.4 ms over equal time windows. Averaging row percentiles cannot recover the percentile for the whole session.

Report the test conditions, sample counts and what changed. Leave out account names, private addresses and raw game files.

---

[← Network and audio](network-and-audio.md) · [Performance](README.md) · [Design choices →](../design-decisions/README.md)
