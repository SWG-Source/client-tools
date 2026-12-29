# Multiple-client performance

With four characters in one browser tab, the selected character’s plaza view averaged **65.8 FPS**. Of 1,023 frame intervals, **206** took longer than 16.67 ms. The average cleared 60 FPS, but about one frame in five missed the 60 Hz deadline.

The [MULTI host](../MULTI.md) gave one character keyboard input at a time. In the first set of tests, only the selected view drew frames. A separate diagnostic kept every view drawing by setting [`hiddenPause`](../../native/graphics/webgl/draw/HiddenPause.inc#L49-L56) to `0`.

## Selected view

The characters stood in a player city on Tatooine. The first and last character slots took turns receiving input. The columns follow slot order, even when the last slot went first. The test target was **95% of intervals within budget in each camera**. The largest counts that met it were **two characters at 60 Hz** and **eight at 30 Hz**.

![At 60 Hz the lower on-time share was 98.56% for two characters, 79.86% for four and 0.28% for eight. At 30 Hz eight reached 99.86% and ten reached 52.71%.](../assets/client-budgets.svg)

| Characters | First view FPS | Last view FPS | Slower p95 |
| ---: | ---: | ---: | ---: |
| 1 | 87.3 | — | 13.72 ms |
| 2 | 81.9 | 79.9 | 15.44 ms |
| 4 | 65.8 | 68.9 | 18.21 ms |
| 8 | 45.1 | 47.7 | 26.05 ms |
| 10 | 29.7 | 34.5 | 41.94 ms |
| 19 | 16.5 | 21.7 | 76.71 ms |
| 20 | 17.6 | 19.1 | 70.61 ms |

The p95 column gives the higher of the cameras’ 95th percentile frame times. Each row comes from one run. No qualifying measurements fill the gaps between these counts. The server briefly confirmed 20 characters after one had to rejoin. That establishes a login count for this session. It leaves the sustained player limit open.

## Presentation timing

An engine interval starts when the client calls the presentation function and ends when it starts the next call. At four characters in the plaza, the call took **0.91 ms** on average. The client spent another **14.31 ms** between calls.

![In slot 1 the gap between calls alone exceeded the 60 Hz budget in 82 of 206 misses at four characters (39.8%) and 692 of 700 at eight (98.9%).](../assets/frame-gaps.svg)

At eight characters, 447 intervals in a row missed the deadline. Frames kept arriving throughout those 9.95 seconds. The gap includes game updates, drawing commands, scheduling and waits. The timer cannot separate those costs or measure when the GPU finished.

## All views drawing

When four clients drew the city at once, the browser returned **642 frames in 15 seconds**. That works out to **42.8 FPS across the tab**. Just 124 of those frames belonged to the selected character.

![Four city views returned 642 frames in 15 seconds, or 42.8 FPS combined. The selected slot returned 124 of those frames (19.31%) and averaged 8.27 FPS.](../assets/view-share.svg)

Each column below gives the selected camera’s rate during its own turn. With the last character selected, the fourth view averaged 13.13 FPS. In the chart above, that same view averaged 13.33 FPS while the first character held focus.

| Scene | Characters | First view FPS | Last view FPS |
| --- | ---: | ---: | ---: |
| One city | 2 | 25.27 | 32.93 |
| One city | 3 | 13.73 | 17.60 |
| One city | 4 | 8.27 | 13.13 |
| Separate planets | 2 | 40.07 | 43.47 |
| Separate planets | 4 | 14.00 | 20.93 |
| Separate planets | 8 | 5.26 | 9.84 |

The eight cameras were on Tatooine, Naboo, Corellia, Rori, Endor, Dathomir, Lok and Yavin IV. One faced a wall. A camera’s workload depends on what it sees. These samples cannot rank planets by performance.

Even within the city, conditions differed between launches. At four characters the plaza averaged **637 draw calls per host frame** with one view drawing and **798** with all four drawing. Before the runs, idle GPU memory across the whole board differed by 613 MiB. The rates alone cannot tell us how much time the setting saved.

## Keyboard focus

Across eight planets, the plaza camera contributed **163 of 2,077 frames** with focus and **165 of 2,124** without it. Its share changed from 7.85% to 7.77%. In twelve comparisons of the same camera with and without focus, the largest change was 0.54 percentage points.

With only the selected view drawing, all 114 background observations showed update activity and zero additional draws or presentations. A client can still use [CPU and memory](cpu-and-memory.md) in the background.

## Camera measurements

The [per-view table](data/views-1080p.csv) lists every camera in all 27 qualifying samples. For example, the eight-planet sample with slot 1 selected contains eight rows. Sum the `returns` column across those rows to get the tab’s 2,077 frames. Divide slot 1’s 163 returns by the [host sample duration](data/sessions-1080p.csv) of 31.0008 seconds to get 5.26 FPS.

## Test conditions

The 28 December 2026 tests used Web Client [`d6be7a8f`](https://github.com/Cekis/swg-web-client/commit/d6be7a8f583a7ca25adb73befaa824c54ebe223d), Memory64 and shared WebGL 2 on a Ryzen 9 7950X and GeForce RTX 4080. Each view used 1920 × 1080. Headless Chromium 159 requested uncapped rendering with vertical sync off. The game limit was zero. The 30 and 60 Hz figures apply those deadlines to the same uncapped intervals.

<details>
<summary><strong>Clocks, sampling and exclusions</strong></summary>

- Four of seven launches contributed 27 stationary windows. Of 64 candidates, 37 failed checks for scene visibility, counter coverage, session state, idle GPU memory or clean shutdown. No eight-view city window qualified with all views drawing.
- Each window lasted 16 or 32 seconds. FPS divides the change in the [host counter](../../public/native/shared-gl.mjs#L467-L483) by elapsed time between complete samples, roughly 15 or 31 seconds. The counter advances after the browser returns from the canvas copy.
- The [engine timer](../../native/graphics/webgl/draw/PerfBlock.inc#L63-L71) supplied 17,247 complete intervals for the selected cameras and 9,890 for other drawing views. Its clock covers a slightly different span. Divide the number of intervals within budget by the engine interval count, never by the host return count.
- The deadline is exactly `1000 ÷ Hz` ms. Sort intervals from shortest to longest and use rank `ceil(0.95 × count)` for p95, counting from 1. Two polling gaps of just over 250 ms left the interval sequences intact.
- These counters measure neither monitor refresh nor input latency. Independent repeats and longer movement tests would be needed for a player-count recommendation.

</details>

<details>
<summary><strong>CSV columns</strong></summary>

The three tables share a key. `series` identifies the scene and drawing mode, `clients` counts characters, and `owner` identifies the character with keyboard input. The views table adds `slot` for the individual camera. Empty p95 cells mark views without complete intervals.

- `city-selected` covers one city with only the selected character drawing. `city-all` and `planets-all` keep every view drawing. The one-character rows are the solo readings from their respective launches.
- `host_rate` uses the host’s elapsed seconds (`host_s`). `ring_s` sums the native intervals used for percentiles and thresholds.
- `met_60` and `misses_60` add up to `intervals`. `gap_alone_late_60` counts a subset of those misses. The other suffixes use the same rule at 30, 120, 144 and 240 Hz.

</details>

**Data (CSV)** · [Timing and deadlines](data/sessions-1080p.csv) · [Each view](data/views-1080p.csv) · [CPU and memory](data/hardware-1080p.csv)

---

[← 4K performance](4k-performance.md) · [Contents](../README.md) · [CPU and memory →](cpu-and-memory.md)
