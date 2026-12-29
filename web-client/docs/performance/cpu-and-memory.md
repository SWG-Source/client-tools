# CPU and memory use

With 20 characters in a single tab and only the first view drawing, the browser and gateway used **6.06 logical cores**. The whole job occupied **24.84 GiB of RAM**. The driver attributed **3,867 MiB of graphics memory** to Chromium’s GPU process.

Those figures came from a stationary [1080p city test](multi-performance.md#test-conditions) on a Ryzen 9 7950X and GeForce RTX 4080. The selected view returned 17.6 frames per second. The other 19 clients stayed loaded.

## Character count

![With one, four, eight and twenty characters the tracked CPU demand was 1.52, 2.10, 3.00 and 6.06 logical cores. Job RAM rose from 1.95 to 24.84 GiB and browser graphics memory from 377 to 3,867 MiB.](../assets/client-resources.svg)

Each bar shows the median during one sample with the first camera selected. Each column has its own scale. One launch supplied the 1, 10, 19 and 20 character samples. A second supplied 2, 4 and 8. Both used the same client revision. The differences between adjacent rows include changes in camera workload and assets already in memory.

<details>
<summary><strong>Resource readings by character count</strong></summary>

| Characters | CPU cores | Job RAM | GPU process memory |
| ---: | ---: | ---: | ---: |
| 1 | 1.52 | 1.95 GiB | 377 MiB |
| 2 | 1.69 | 3.27 GiB | 628 MiB |
| 4 | 2.10 | 5.71 GiB | 963 MiB |
| 8 | 3.00 | 10.30 GiB | 1,669 MiB |
| 10 | 3.64 | 11.74 GiB | 1,952 MiB |
| 19 | 5.98 | 22.92 GiB | 3,645 MiB |
| 20 | 6.06 | 24.84 GiB | 3,867 MiB |

</details>

## Worker threads

Each game starts its own [pool of 23 workers](multithreading.md#worker-counts). Twenty games accounted for **460 dedicated workers**. Chromium also runs threads for graphics, audio, networking and its own event loops.

![Of 680 tracked threads at 20 characters, a median of 121 gained CPU time during a sample. Total CPU demand was equivalent to 6.06 busy logical cores.](../assets/thread-activity.svg)

A thread counts as active if it gained any CPU time between readings about a second apart. Many threads ran for only part of that second. One logical core means one second of CPU work per elapsed second. The processor exposed 32 logical cores.

In the 20-character sample, the renderers used about **5.65 cores** and Chromium’s GPU process used **0.28 cores**. Both numbers measure CPU time. The graphics card’s own activity came from a separate driver counter.

## Shared graphics data

The host can keep a single copy of a static texture or mesh buffer that several clients reference. The [shared pool](shared-vram.md#shared-memory-counter) counts the size of each reference, then subtracts the bytes in distinct objects.

With four views drawing in one city, duplicate data accounted for **74.85%** of eligible bytes. Across four planets the share was **35.51%**. Both samples used the first camera for input.

![Four city views referenced 301.7 MiB, including 75.9 MiB of distinct data. Four planets referenced 371.4 MiB, including 239.5 MiB of distinct data.](../assets/asset-overlap.svg)

In the separate 20-character test, the pool counted **1,594.0 MiB** of references to **82.6 MiB** of distinct objects. The difference, **1,511.4 MiB**, estimates duplicate data in those references. Each view still needs its own render targets, and many resources fall outside the pool.

The graphics driver reported **3,490 MiB more** for the browser’s GPU process than in the solo sample from that launch. Measuring physical VRAM savings would require repeating the same workload with sharing disabled.

## GPU activity

| Characters | GPU busy | Board power | GPU temperature |
| ---: | ---: | ---: | ---: |
| 1 | 38% | 70.0 W | 37 °C |
| 2 | 39% | 54.8 W | 36 °C |
| 4 | 38% | 53.5 W | 36 °C |
| 8 | 36% | 52.9 W | 36 °C |
| 10 | 33% | 52.2 W | 36 °C |
| 19 | 32% | 52.5 W | 35 °C |
| 20 | 30% | 49.4 W | 34 °C |

These driver medians cover the whole graphics card, including other applications. The selected camera returned 87.3 FPS in the solo sample and 17.6 FPS at 20 characters. The lower GPU reading at 20 came with far fewer frames. It gives no estimate of how many more clients could meet a particular frame budget.

## Recording details

The [test conditions](multi-performance.md#test-conditions) cover all 27 windows. The tables above use seven of them. CPU samples include Chromium’s renderers, GPU process, browser, utilities and the local gateway. RAM covers the entire job. Across 437 complete CPU sample pairs the job recorded no CPU quota throttling. Short waits inside a frame can still fall between readings.

In the hardware table, `renderer_cpuPct` and `GPU_cpuPct` use 100% per logical core. `gpuPercent_median` is the driver’s utilization reading for the entire board. The [session key](multi-performance.md#test-conditions) identifies the matching frame and camera records.

**Data (CSV)** · [Hardware and pool counters](data/hardware-1080p.csv) · [Frame times](data/sessions-1080p.csv) · [Each view](data/views-1080p.csv)

---

[← Multiple-client performance](multi-performance.md) · [Contents](../README.md) · [Native and web →](desktop-and-web.md)
