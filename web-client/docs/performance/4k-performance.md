# 4K performance

On Tatooine, the Web Client averaged **176.2 FPS** over 280 seconds at 3840 × 2160. In the five ten-second windows spent entirely running, it averaged **121.0 FPS**. Only **58.2%** of those intervals were short enough for 120 Hz.

The recording used one uncapped client in headless Chromium on a GeForce RTX 4080. It measures the game engine’s pace. A monitor can display frames at a different rate.

## Running frame times

At 120 Hz a new frame is due every 8.33 ms. A 6 ms frame and a 10 ms frame average 8 ms, but the 10 ms interval still exceeds that budget. Each bar shows the share of recorded intervals in one time range.

![Of 6,052 intervals in five running-only windows, 3,522 met the 120 Hz budget and 2,530 took longer. Four exceeded the 60 Hz budget.](../assets/running-intervals.svg)

The median interval was **7.73 ms**. The 95th percentile (p95) was **12.37 ms**, so 95% of intervals took that long or less. The longest was **17.69 ms**. That left just four intervals over the 60 Hz budget of 16.67 ms.

## Route and activity

Each bar covers about ten seconds. Eight windows contained only standing, five only running and fifteen a mix of activities. The five running windows lasted **50.01 seconds** in total. Only windows 23–25 were consecutive.

![Mean engine FPS across 28 windows ranged from 106.4 to 299.4. Running-only windows 9, 16, 23, 24 and 25 averaged 106, 133, 123, 107 and 136 FPS.](../assets/route-windows.svg)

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

Standing at the market, the client averaged **123.2 FPS**. Only 1,355 of 2,464 intervals (**54.99%**) met the 120 Hz budget. At the first stop, 99.97% met it. The chart uses elapsed wall time for FPS. Each percentage counts the intervals at or below 8.33 ms, using the full precision of the threshold.

![Standing at the market averaged 123.2 FPS. Only 54.99% of engine intervals fit 120 Hz, compared with 99.97% at the first stop, 97.69% on open land and 95.35% on return.](../assets/location-rates.svg)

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
