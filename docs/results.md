# Results

Measured results of the benchmark harness ([benchmarks.md](benchmarks.md) describes the scenarios, the arms and
how each quantity is measured). Every table names the machine and the command that reproduces it. Numbers
come from runs on one machine; rerun them on yours before relying on them.

## At a glance

| | foxglove_bridge + Lichtblick | rerun_ros_bridge + Rerun | zenoh-ros-web |
|---|---|---|---|
| Between ROS and the page | a bridge node | a bridge node | the stock `rmw_zenohd` |
| Publish to pixels, p50 / p99 | 47.8 / 90.4 ms | 52.4 / 79.2 ms | 23.2 / 39.1 ms |
| Page memory over 2 min | 551 → 1034 MB | 681 → 2024 MB | 360 → 366 MB |
| What you get | an app | a viewer | a library, and an app built from it |

Main-thread viewer, first run of each table below ([Publish to pixels](#publish-to-pixels),
[Memory over two minutes](#memory-over-two-minutes)).

## Machine and versions

| | |
|---|---|
| CPU, RAM | AMD Ryzen 9 3900X (12 cores, 24 threads), 62.7 GB |
| GPU | NVIDIA GeForce RTX 3080, driver 595.84, Linux 7.0.0 |
| Browser | headless Chromium 159.0.8154.6 on the GPU (ANGLE, OpenGL ES 3.2) |
| ROS | ROS 2 Lyrical: rmw_zenoh 0.10.6, Zenoh 1.10.1 (`zenohd`, `libzenohc`, REST plugin), default configuration |
| Comparison arms | foxglove_bridge 3.6.0 with Lichtblick (container image); rerun_ros_bridge `2aec56d` with Rerun 0.37.2 |

## Publish to pixels

`pixi run -e bench bench paint-latency` (all arms, 30 s each). A rclcpp publisher sends a 640 x 480 rgb8 image at
31 Hz whose pixels encode a frame counter; the harness decodes the counter from the screen. Milliseconds from
publish to the frame on screen, two runs:

| Arm | p50 | p99 | Frames shown of 899 | Renderer CPU |
|---|---|---|---|---|
| zenoh-ros-web, main thread (`viz:main`) | 23.2, 23.0 | 39.1, 39.1 | 899, 899 | 27%, 26% |
| zenoh-ros-web, Worker (`viz:worker`) | 29.9, 30.1 | 38.3, 38.3 | 899, 899 | 25%, 24% |
| Zenoh REST plugin, SSE (`sse`) | 38.7, 38.4 | 51.4, 51.1 | 899, 899 | 75%, 74% |
| Lichtblick + foxglove_bridge (`lichtblick`) | 47.8, 51.7 | 90.4, 86.9 | 898, 898 | 123%, 124% |
| Rerun + rerun_ros_bridge, image rate 31 Hz (`rerun:rate=31`) | 52.4, 52.9 | 79.2, 79.2 | 884, 885 | 36%, 36% |
| Rerun + rerun_ros_bridge, default image rate (`rerun`) | 52.5, 53.2 | 76.3, 76.8 | 144, 144 | 9%, 8% |

Renderer CPU is the mean of the browser's renderer process over the run (100% is one core). The bridge arms also run
a bridge process.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/Yadunund/zenoh-ros-web/raw/media/paint-latency-dark.svg">
    <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/paint-latency-light.svg" width="820" alt="Bar chart of the table above: median and 99th percentile publish-to-pixels latency per arm">
  </picture>
</p>

## Memory over two minutes

`pixi run -e bench bench memory-soak --arms viz:worker,viz:main,lichtblick,foxglove,rerun,sse` (120 s each). Joint
states at 100 Hz, a 1 MB point cloud at 10 Hz and a 640 x 480 image at 31 Hz. Resident memory of the browser's renderer
process and of the bridge, start to end of the run, with the fitted slope; one run:

| Arm | Renderer RSS, MB | Renderer CPU | Bridge RSS, MB | Bridge CPU |
|---|---|---|---|---|
| zenoh-ros-web, Worker | 398 → 373 (-2/min) | 35% | none | none |
| zenoh-ros-web, main thread | 360 → 366 (+0/min) | 38% | none | none |
| Zenoh REST plugin, SSE | 375 → 383 (+4/min) | 100% | none | none |
| foxglove_bridge, transport page (`foxglove`) | 346 → 341 (+0/min) | 43% | 78 → 80 (+1/min) | 14% |
| Lichtblick + foxglove_bridge | 551 → 1034 (+94/min) | 142% | 115 → 117 (+1/min) | 6% |
| Rerun + rerun_ros_bridge, default | 681 → 2024 (+701/min) | 65% | 171 → 210 (+6/min) | 11% |

The `foxglove` arm decodes in the page and draws nothing; the other arms draw the streams.

## Publish to callback

`pixi run -e bench bench transport-latency --arms sse,foxglove,zenoh:ros` (30 s per stream). Milliseconds from publish
to the page's message callback, p50 / p99; one run:

| Arm | JointState, 100 Hz | PointCloud2 1 MB, 10 Hz | Image 640 x 480, 31 Hz |
|---|---|---|---|
| zenoh-ros-web ROS layer (`zenoh:ros`) | 0.2 / 0.3 | 7.1 / 8.7 | 6.2 / 7.5 |
| foxglove_bridge (`foxglove`) | 0.3 / 0.6 | 7.0 / 8.8 | 6.0 / 7.9 |
| Zenoh REST plugin, SSE (`sse`) | 0.2 / 0.5 | 13.1 / 14.7 | 11.4 / 13.2 |

## Rendering many objects

`pixi run -e bench bench stress --arms viz:worker,viz:main --duration 10 --rows markers-10k-10hz,markers-50k-10hz,tf-1000-100hz`,
machine of [Machine and versions](#machine-and-versions) (headless Chromium 159 on the RTX 3080). Line markers are drawn in one
instanced segment mesh per display, labels as glyph instances of one SDF atlas; marker payloads are read into one reused marker and
shapes are written once per frame. A MarkerArray case mixes cubes, spheres, cylinders, arrows, 8-point line strips (15 %) and text
(5 %); `tf-1000-100hz` draws 1000 frames with names at 100 Hz. Delivered = messages handled of those published in the 10 s window;
render, GPU and update are ms per drawn frame (GPU from the timer query); renderer CPU is the renderer process (100% is one core).

| case | mode | delivered | frames/s | render ms | GPU ms | update ms | handler ms | lag ms | renderer CPU |
|---|---|---|---|---|---|---|---|---|---|
| markers-10k-10hz | worker | 100/100 | 10.0 | 0.47 | 1.65 | 5.05 | 11.7 | 16.2 | 40% |
| markers-10k-10hz | main | 100/100 | 10.0 | 0.48 | 1.67 | 5.13 | 11.5 | 16.1 | 43% |
| markers-50k-10hz | worker | 45/101 | 4.3 | 1.38 | 5.95 | 28.30 | 66.9 | 339 | 125% |
| markers-50k-10hz | main | 46/102 | 4.4 | 1.39 | 5.98 | 29.85 | 67.9 | 321 | 123% |
| tf-1000-100hz | worker | - | 60.0 | 0.21 | 0.85 | 2.72 | - | - | 44% |
| tf-1000-100hz | main | - | 60.0 | 0.21 | 0.84 | 2.89 | - | - | 52% |

The marker handler time includes decoding the payload (the display reads raw payloads). markers-50k (about 13 MB per message,
130 MB/s) is near the WebSocket ceiling of [Publish to callback](#publish-to-callback), so most of its drops are on the wire.
### TF

Machine of [Machine and versions](#machine-and-versions) (headless Chromium 159 on the RTX 3080). Each target frame keeps a latest-time
pose cache and each edge its history in a typed-array ring (see [architecture.md](architecture.md#tf-buffer)). Two rounds, 10 s window:

```
pixi run -e bench bench stress --arms viz:worker,viz:main --duration 10 --rows tf-100-100hz,tf-1000-100hz,tf-100-100hz-20axes,many-displays-30hz
STRESS_PROFILE_DIR=<dir> pixi run -e bench bench stress --arms viz:worker --duration 10 --profile --rows tf-1000-100hz
```

`tf-N-100hz` publishes one TFMessage of N frames (a tree of fan-out 4 under `map`, one stamp for all) at 100 Hz, drawn by the TF
display; `-20axes` adds 20 axes displays in TF frames; `many-displays-30hz` is the sustained scene's 29 displays with a TF display.
Update is ms per drawn frame of all displays' `update` (the TF display's lookups are there); renderer is the renderer process (% of one
core); heap is the page's JS heap (in Worker mode the Worker's heap is not in it). Every case draws 60 frames/s, with every TF message
handled.

| case | mode | update ms round 1 | update ms round 2 | renderer CPU round 1 | renderer CPU round 2 | heap MB |
|---|---|---|---|---|---|---|
| tf-100-100hz | worker | 0.12 | 0.11 | 7% | 7% | - |
| tf-100-100hz | main | 0.11 | 0.11 | 9% | 9% | 8 |
| tf-1000-100hz | worker | 1.07 | 1.04 | 25% | 24% | - |
| tf-1000-100hz | main | 0.97 | 1.00 | 24% | 25% | 20 |
| tf-100-100hz-20axes | worker | 0.13 | 0.14 | 9% | 10% | - |
| tf-100-100hz-20axes | main | 0.13 | 0.13 | 11% | 11% | 9 |
| many-displays-30hz | worker | 0.22 | 0.18 | 102% | 103% | - |
| many-displays-30hz | main | 0.21 | 0.20 | 113% | 111% | 10 |

Worker profile of `tf-1000-100hz` (`--profile`, about 5 s sampled): the Worker is busy 842 / 794 ms (rounds 1 / 2); `insert` leads at
33 / 32 % (274 / 253 ms, the map lookup of each message's fresh frame-name strings included), and the cache's `poseOf` and `resolve`
take 7 % and 6 %.
## Images

Stress rows (`bench/src/stress.ts`), one run each, 10 s window, machine of [Machine and versions](#machine-and-versions) (headless
Chromium 159 on the RTX 3080):

```
pixi run -e bench bench stress --arms viz:worker,viz:main --duration 10 --rows images-4x1080p30-jpeg,cameras-4x1080p30-jpeg
STRESS_PROFILE_DIR=<dir> pixi run -e bench bench stress --arms viz:worker --duration 10 --profile --rows images-4x1080p30-jpeg,cameras-4x1080p30-jpeg
```

Four 1920 x 1080 JPEG streams at 30 Hz (libjpeg 4:2:0, quality 85), decoded by `ImageDecoder` into planes. Delivered = images on screen
of those published; handler = mean ms from arrival to the decoded image on the surface (it spans the asynchronous decode); renderer =
mean % of one core:

| Row | Mode | Delivered | Handler ms | Frames/s | Renderer % |
|---|---|---|---|---|---|
| `images-4x1080p30-jpeg` (image quads) | Worker | 100% | 5.0 | 30.2 | 84 |
| `images-4x1080p30-jpeg` | main | 100% | 5.1 | 60.0 | 90 |
| `cameras-4x1080p30-jpeg` (camera displays) | Worker | 100% | 5.0 | 30.0 | 84 |
| `cameras-4x1080p30-jpeg` | main | 100% | 5.2 | 60.0 | 91 |

Worker thread busy share of wall time (`--profile`): 18.5% for each row, with every image handled (`VideoFrame.copyTo` 37% of it,
`texSubImage2D` of the planes 32%).
## Decay on the GPU and conflation

Machine of [Machine and versions](#machine-and-versions) (headless Chromium 159 on the RTX 3080, no other process on the GPU, load
average below 2.5). Decay copies the points as they arrived and the vertex shader places them by their message's transform; the ring is
allocated for `maxPoints` at the first message. Displays that show the latest message convert the newest one per frame. Two rounds,
10 s window:

```
pixi run -e bench bench stress --arms viz:worker,viz:main --duration 10 --rows cloud-decay-1M,cloud-decay-10M,cloud-decay-10M-budget2M,scan-1080-500hz,poses-1000-500hz
```
Decay (`cloud-decay-1M`: 100k points at 10 Hz into a 1M ring; `cloud-decay-10M`: 1M points at 10 Hz into a 10M ring). Handler = mean / max
ms per message in the display's handler; render = CPU ms per drawn frame of the render call (uploads included); delivered = messages
handled of those published in the window:

| Row | Mode | Handler ms, rounds 1 / 2 | Max handler ms | Render ms, rounds 1 / 2 | Delivered, rounds 1 / 2 |
|---|---|---|---|---|---|
| `cloud-decay-1M` | Worker | 0.49 / 0.49 | 3.7 | 0.44 / 0.44 | 100% / 100% |
| `cloud-decay-1M` | main | 0.50 / 0.51 | 4.6 | 0.46 / 0.46 | 100% / 100% |
| `cloud-decay-10M` | Worker | 5.34 / 4.82 | 21 | 5.97 / 6.14 | 80 / 69% |
| `cloud-decay-10M` | main | 5.06 / 5.01 | 27 | 5.32 / 5.36 | 74 / 81% |
| `cloud-decay-10M-budget2M` | Worker | 4.86 / 5.06 | 35 | 5.65 / 6.82 | 74 / 73% |
| `cloud-decay-10M-budget2M` | main | 4.90 / 5.00 | 35 | 5.64 / 6.84 | 86 / 80% |

The 10M rows carry 16 MB messages at 160 MB/s, at the WebSocket ceiling of [Publish to callback](#publish-to-callback). Their render
call uploads each message's points as they arrived, 18 bytes per point; GPU time per frame is 12 to 15 ms, 5 to 10 ms with the 2M
budget. The ring draws its messages with at most two draw ranges of one object whatever their number (`test/viz/decay.test.ts`).
Conflation (`scan-1080-500hz`: a 1080-beam LaserScan at 500 Hz; `poses-1000-500hz`: a PoseArray of 1000 poses at 500 Hz; both draw 49 to
60 frames/s). Conflated = messages replaced before a frame converted them; renderer = % of one core:

| Row | Mode | Conflated | Handler ms | Update ms per frame | Renderer %, rounds 1 / 2 |
|---|---|---|---|---|---|
| `scan-1080-500hz` | Worker | 88% | 0.00 | 0.02 | 11 / 11 |
| `scan-1080-500hz` | main | 89% | 0.00 | 0.03 | 12 / 13 |
| `poses-1000-500hz` | Worker | 88% | 0.02 / 0.02 | 0.23 | 27 / 27 |
| `poses-1000-500hz` | main | 88% | 0.03 / 0.02 | 0.25 | 31 / 30 |

The handler only stores the message and the conversion runs in the frame: every message is decoded, one in eight is converted.
