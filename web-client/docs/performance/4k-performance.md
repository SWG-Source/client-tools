# 4K performance

On Tatooine, the Web Client averaged **176.2 FPS** over 280 seconds at 3840 × 2160. In the five ten-second windows spent entirely running, it averaged **121.0 FPS**. Only **58.2%** of those intervals were short enough for 120 Hz.

The recording used one uncapped client in headless Chromium on a GeForce RTX 4080. It measures the game engine’s pace. A monitor can display frames at a different rate.

## Running frame times

At 120 Hz a new frame is due every 8.33 ms. A 6 ms frame and a 10 ms frame average 8 ms, but the 10 ms interval still exceeds that budget. Each bar shows the share of recorded intervals in one time range.

![Of 6,052 intervals in the running-only windows, 3,522 fit 120 Hz and 2,530 took longer. Four exceeded the 60 Hz budget.](../assets/running-intervals.svg)

The median interval was **7.73 ms**. The 95th percentile (p95) was **12.37 ms**, so 95% of intervals took that long or less. The longest was **17.69 ms**. That left just four intervals over the 60 Hz budget of 16.67 ms.

## Route and activity

Each bar covers about ten seconds. Eight windows contained only standing, five only running and fifteen a mix of activities. The five running windows lasted **50.01 seconds** in total. Only windows 23–25 were consecutive.

![Frame rate across 28 consecutive windows. The running-only windows were 9, 16, 23, 24 and 25. They ranged from 106.4 to 135.9 FPS.](../assets/route-windows.svg)

The engine also recorded shorter runs inside mixed windows. Counting **every** interval marked running gives 151.4 FPS over 127.96 seconds. Counting **only full running windows** gives 121.0 FPS. The second group is part of the first.

| Activity | Intervals | Seconds | Mean FPS | p95 |
| --- | ---: | ---: | ---: | ---: |
| Standing | 26,660 | 134.19 | 198.7 | 9.38 ms |
| Turning | 3,328 | 17.91 | 185.9 | 9.85 ms |
| Running | 19,367 | 127.96 | 151.4 | 11.38 ms |
| **Whole route** | **49,355** | **280.05** | **176.2** | **10.40 ms** |

## Refresh rates

Of the 49,355 intervals on the route, **18** exceeded one 60 Hz refresh period. At 120 Hz the same recording had **6,414** misses. At 240 Hz it had **36,105**.

| Activity | Within 60 Hz | Within 120 Hz | Within 240 Hz |
| --- | ---: | ---: | ---: |
| Standing | 99.97% | 91.78% | 38.24% |
| Turning | 100% | 90.41% | 35.10% |
| Running | 99.94% | 79.84% | 9.75% |
| **Whole route** | **99.96%** | **87.00%** | **26.85%** |
| Running-only windows | 99.93% | 58.20% | 0.55% |

## Stationary views

At the first stop the client averaged **280.7 FPS** while standing still. Even there, only 74.02% of intervals met the 4.17 ms budget for 240 Hz. The market averaged 123.2 FPS. Back at the first stop the average was 200.0 FPS.

![Standing and turning rates in FPS. First stop 280.7 and 265.2, market 123.2 and 116.8, open land 175.1 and 159.2, return 200.0 and 148.7.](../assets/location-rates.svg)

Standing samples lasted 20 to 25 seconds. Turns were shorter, from 1.15 to 4.68 seconds. These checks overlap the route. Camera direction, visible objects and time all varied, so the readings cannot isolate the cost of turning.

## Recording details

The 27 December 2026 test used an earlier C++ Memory64 test build of the Web Client, WebAssembly SHA-256 prefix `fef7bc1c8b95`, Chromium 159.0.8154.112 and WebGL 2 through ANGLE on OpenGL ES. Both canvas checks reported 3840 × 2160. The game limit was zero and Chromium requested uncapped rendering with vertical sync off.

<details>
<summary><strong>Sampling and calculations</strong></summary>

- Of 38 recorded windows, 28 fell fully between the in-world checks. These windows had no loading, missing positions or gaps in the engine counters.
- The sampler assigned roughly 100 ms of frames at a time. Horizontal speed above 2 m/s counted as running. Otherwise a character or camera yaw rate above 0.3 radians/s counted as turning. Remaining samples counted as standing.
- Route FPS divides the interval count by the sum of the intervals in seconds. The sampler stored them to 0.01 ms. The separate location checks used wall time for FPS and 0.1 ms precision for intervals. A blocked movement attempt was excluded.
- Each refresh column counts intervals at or below `1000 ÷ Hz` ms, using the unrounded budget. Each histogram bar covers 1/20 of a 120 Hz period, about 0.417 ms. The p95 value is the entry at rank `ceil(0.95 × count)` in ascending order, starting at rank 1.
- The recording preserves the order of windows. Inside a mixed window it groups intervals by activity, so it cannot reconstruct the exact sequence of stutters across activities.

</details>

The [60 FPS recording](measurements.md#4k-recording-on-tatooine) uses a different build and lacks a verified matching view. The [multi-client tests](multi-performance.md) use 1920 × 1080 and a shared graphics context. Neither comparison isolates the effect of resolution.

In the frequency table, `ms` is the recorded interval and each activity column counts frames of that duration. The `all` column already includes the three activities. The running-only subset overlaps `running`.

**Data (CSV)** · [Activity totals](data/activity-4k.csv) · [28 windows](data/windows-4k.csv) · [Interval frequencies](data/distribution-4k.csv) · [Location checks](data/stops-4k.csv)

---

[← Engine performance](README.md) · [Contents](../README.md) · [Multiple-client performance →](multi-performance.md)
