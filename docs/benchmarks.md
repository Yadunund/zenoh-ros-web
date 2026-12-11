# Benchmarks

Every performance statement about this library comes from this harness
([principles.md](principles.md), "Measure before claiming"). Anyone can rerun it with
`pixi run bench <scenario>`. The harness records the machine, browser, package versions, renderer and
load with every result. This document explains how to set it up, what each scenario measures and how,
and how to add an arm or a scenario. It contains no results; dated results, with machine, commit and
rerun commands, are in [results.md](results.md).

## Setup

The harness has its own pixi environment, `bench`, so the default development environment stays
light. Its tasks select it automatically.

```
pixi run install        # npm ci
pixi run bench-setup    # build the publishers and rerun_ros_bridge, install Chromium
```

`bench-setup` does the following. Builds run under `systemd-run --user --scope -p MemoryMax=16G`.

- Installs Playwright's Chromium into `bench/.browsers`.
- Clones `rerun_ros_bridge` into `bench/external/` and checks out the commit in
  `bench/rerun_ros_bridge.commit`, then builds it with colcon into `bench/build/bridge`.
- Builds the rclcpp publisher, the sink subscriber, the fixture publishers, the scene publisher and the wire publisher (`bench/publisher/`) into
  `bench/build/publisher`. The wire publisher is built where point_cloud_transport and compressed_depth_image_transport are installed (the bench environment).
- Writes the Rerun blueprints the rerun arm sends to the viewer into `bench/build/blueprints`.

The Lichtblick arm runs the published container image (`ghcr.io/lichtblick-suite/lichtblick`,
pinned by digest in `bench/src/arms/lichtblick.ts`), so it needs a working `docker`; Docker pulls
the image on first use.

Package versions are pinned in `pixi.toml` (`feature.bench`): the router and REST plugin match the
`libzenohc` that rmw_zenoh links, the Rerun C++ SDK and CLI are the 0.37 series that
rerun_ros_bridge requires, Emscripten builds the WebAssembly decoders of the point-cloud display
(`pixi run build-cloud-codecs`), and rust builds the Zenoh wire-vector generator.

## Running

```
pixi run bench <scenario> [--arms sse,foxglove,rerun,rerun:rate=31,lichtblick,zenoh:ros] [--duration seconds] [--allow-software]
pixi run bench-report [--all]
```

| Scenario | Arms (default) | What it does | Default duration per run |
|---|---|---|---|
| `transport-latency` | sse, foxglove, zenoh:ts, zenoh:ts-token, zenoh:ros | one run per stream (JointState, PointCloud2, Image): publish time to in-page callback, decode and draw | 30 s |
| `paint-latency` | sse, rerun, rerun:rate=31, lichtblick, viz:main, viz:worker, viz:main+image-panel, viz:worker+image-panel, app | the Image stream: publish time to the first screen frame that shows it; `--scene nav2` publishes the Nav2-like scene behind it and draws its displays (viz and app arms only; the app arm needs it) | 30 s |
| `ui-contention` | viz:main, viz:worker | the same measurement while the page's main thread runs a busy loop for 80 ms of every 100 ms (see "The viz arm") | 30 s |
| `memory-soak` | sse, foxglove, rerun, rerun:rate=31, lichtblick, viz:main, viz:worker, app | all three streams at once; resident set of every process and the page JS heap; `--scene nav2` runs the Nav2-like scene (viz and app arms only; the app arm needs it) | 120 s |
| `sustained-rate` | viz:worker, viz:main | each display against its topic at 10, 30 and 60 Hz (`--rates`), or all the displays of the Nav2-like scene at Nav2's rates (`--scene nav2`): messages dropped, whether the delay from publish to handler grows, handler time, frames per second (see "Sustained rate") | 8 s window per display |
| `canary` | sse | the sse arm with and without a known 50 ms delay; fails if the shift is not seen | 20 s |
| `layer-overhead` | none | CPU time and allocation per message of the transport, ros and codec layers each alone, the ros layer's fixed costs, and the bundle size per layer (see "Layer overhead") | 2 s per case |

An arm variant is written `arm:variant` (for example `sse:delay50`, `rerun:rate=31`) and appears as `arm[variant]` in records and reports.

Each run also spends a warm-up period (3 to 8 s depending on the arm) before measuring. Results are
appended to `bench/results/<scenario>.jsonl`; process logs of each run are under
`bench/results/logs/`. `bench-report` prints the newest record of each scenario, arm and stream
set as tables; `--all` prints every record.

Streams, all published by `bench/publisher` on `bench/...` topics (the `viz` arm draws the image stream for the paint scenarios and all three for `memory-soak`):

| Stream | Type | Rate | Size |
|---|---|---|---|
| `bench/joint_states` | `sensor_msgs/JointState`, 6 joints | 100 Hz | small |
| `bench/pointcloud` | `sensor_msgs/PointCloud2`, 65536 points of x, y, z, intensity | 10 Hz | 1 MiB of point data |
| `bench/image` | `sensor_msgs/Image`, 640x480 rgb8 | 31 Hz | 900 KiB |

The image rate is not a multiple of the 60 Hz display refresh, so publish times sweep across the
frame phase instead of locking to it.

## Arms

Each arm is a module in `bench/src/arms/` that implements `Arm` (`bench/src/arm.ts`). Every run
gets its own router on a free port; ports 7447, 7473, 7491 and 7492 are never used.

| Arm | What runs | How it is observed |
|---|---|---|
| `sse` | `zenohd` with rmw_zenoh's default router config plus the Zenoh REST plugin. The page opens one `EventSource` per topic; each event is JSON with the CDR payload in base64. Per message: `JSON.parse`, `atob`, a byte copy, CDR decode, and for images a canvas draw. | in the page |
| `foxglove` | `foxglove_bridge` on rmw_zenoh against a private `rmw_zenohd`, default parameters except address and port. A transport-level page uses the `@foxglove/ws-protocol` client, subscribes to advertised channels and decodes the CDR. | in the page |
| `rerun` | `rerun_ros_bridge` (pinned commit) on rmw_zenoh against a private `rmw_zenohd`, and `rerun --serve-web` serving the web viewer. | from the screen |
| `lichtblick` | `foxglove_bridge` as above and the Lichtblick web app from its container image, with its Image panel in fullscreen. | from the screen |
| `viz:<mode>` | the stock `rmw_zenohd` and the library's viewer (`src/viz`) drawing the image stream (and, for `memory-soak`, the point cloud and joint states, or the Nav2-like scene), in the main thread (`main`) or in a Worker (`worker`); see "The viz arm". | from the screen |
| `app:<mode>` | the stock `rmw_zenohd` and the default visualizer (`apps/viz`) on the Nav2-like scene, with its viewer in a Worker (`worker`, the default) or on the main thread (`main`) and its image panel on the main thread; see "The app arm". | from the screen |
| `zenoh:<variant>` | the stock `rmw_zenohd` with rmw_zenoh's default router config and a ws listener; the page opens a Zenoh session to it directly (see "The zenoh arm"). Variants `ts`, `ts-token`, `ros`, `ts-token-shm`, `ros-shm`. | in the page |

Facts about the arms that affect what is measured:

- rmw_zenoh publishes messages that contain array fields (`Image`, `PointCloud2`) on a key with a
  `/_buf_cpu` suffix, and only while a ROS subscription for the topic exists. A reader that is not
  a ROS node, such as the REST plugin, therefore sees those topics only if some ROS subscriber is
  present. The sse arm starts `bench_sink`, a ROS subscriber that discards what it receives, for
  array-field topics. `foxglove` and `rerun` have the bridge as their ROS subscriber.
- The publisher uses reliable QoS with keep-last depth 5.
- `foxglove_bridge` built on the Foxglove SDK accepts only the `foxglove.sdk.v1` WebSocket
  subprotocol; the page requests that one.
- The rerun arm leaves every bridge parameter at its documented default except `application_id`,
  `grpc_bind`, `grpc_port`, `blueprint_file` and the topic lists, so `server_memory_limit` is
  64MiB, `image_rate_hz` is 5.0 and `pointcloud_rate_hz` is 5.0. The bridge logs at most
  `image_rate_hz` images per second, and the frames never logged count as drops in the paint
  record. The variant `rerun:rate=31` sets `image_rate_hz` to 31 and `pointcloud_rate_hz` to 10, the
  publisher rates (joint states are unlimited by default), to separate the bridge's rate limit from
  the rest of the pipeline. The blueprint for `paint-latency`
  shows only the image; for `memory-soak` it shows the image, the joint series and the point cloud.
- The Lichtblick layout subscribes to the image topic only, so its `memory-soak` stream carries the
  image alone. The viz arm's `memory-soak` page shows the image, the point cloud and the joint states.
- The foxglove arm's page decodes and does not draw. Viewers that draw (`rerun`, `lichtblick`, the
  sse page) are compared on paint latency, not on transport latency.

## The zenoh arm

The `zenoh` arm runs the library's client in several variants. Each page opens a client-mode Zenoh session
over WebSocket straight to the router; no bridge process and no REST plugin run. The router is
`rmw_zenohd` with rmw_zenoh's default router config, where only the listen locators are overridden
(a private tcp locator for the ROS processes and a private ws locator for the page).

| Variant | Transport | Build |
|---|---|---|
| `ts` | our TypeScript client (`src/zenoh`) | bundled by Vite; sized from a minified single-module build |
| `ts-deferred` | the same client, assembling a fragmented sample after its last fragment has arrived instead of as the fragments arrive (`reassembly=deferred`); not in the default arms, named with `--arms zenoh:ts-deferred` | as `ts` |
| `ts-token` | the same client, and the page declares the liveliness tokens of a ROS subscription instead of a ROS sink running | as `ts` |
| `ros` | the ros layer (`src/ros`) on the same client: a node and one raw subscription per stream, which declare the node and subscription liveliness tokens themselves (no ROS sink runs); the page decodes the payload with the ros layer's codecs (`src/cdr`); sized from a minified module of the Zenoh client, the ros layer and the codecs (`bench/pages/ros-layer.ts`) | as `ts` |
| `ts-token-shm`, `ros-shm` | `ts-token` and `ros` with Zenoh shared memory enabled on the router and on the ROS processes (publisher, sink): `ZENOH_CONFIG_OVERRIDE` carries `transport/shared_memory/enabled=true` after the locator entry, separated by `;`. This is the only configuration outside rmw_zenoh's defaults and the locators; it applies to these two variants only, and the overrides are recorded in `armParameters.config`. The router-to-browser WebSocket link cannot carry shared memory. Setting `BENCH_ZENOH_RUST_LOG` (for example `zenoh_transport=debug`) passes it to the router and the publisher as `RUST_LOG`, to inspect whether shared memory engaged; the logs are under `bench/results/logs/<run>/` | as `ts-token` and `ros` |
What every variant has in common, so conditions are identical across them:

- Each page subscribes to `0/<topic>/**` for each stream, as the sse arm does (the `ros` page subscribes
  through the ros layer, which listens on the topic's key and its `_buf_cpu` key). rmw_zenoh publishes
  array-field messages on the `<key>/_buf_cpu` key, which the wildcard covers.
- Array-field topics are published only while a ROS subscription exists, so `bench_sink` runs as in the
  sse arm. The exceptions are `ts-token` and `ros`. The `ts-token` page runs a liveliness query for the
  publisher's token on the topic and declares a node token and a subscription token (copying the
  publisher's type, type hash and QoS) under its own session id, so no sink runs. The `ros` page declares
  the same tokens through the ros layer (`createNode` and `createRawSubscription`), computing the type, hash
  and QoS itself and adding `backends:cpu:` for array-field types.
- The callback stage is the time at which the page's callback code starts for a sample that has been
  received completely (reassembled, for fragmented samples). The page reads `header.stamp` and the
  sequence number from the CDR header. The `ts` variants also decode the whole message and report the
  decoded stage. The `ros` page reports the callback stage (the first line of its raw
  subscription handler, after the ros layer has parsed the attachment) and the decoded stage (the ros layer's
  codecs decode the payload), and the receive stages: the session attaches its readings to each sample and a
  forwarding transport (`bench/pages/timing-transport.ts`) hands them to the handler. The page is served
  cross-origin isolated, see "Timer resolution".
  Comparing `zenoh:ts-token` and `zenoh:ros` compares the same client and the same tokens with and without
  the ros layer's dispatch, and the hand-written decoders of the benchmark pages with the generated codecs of `src/cdr`.
- The page's `streams` query parameter lists the topics; `mode` is `latency`.
- The run record carries the transport's size (`armParameters.bundle`: every file the page loads for
  transport, raw and gzip level 9), its deployment requirements, and its toolchain (compiler and
  source commit). `pixi run bench-report` prints the sizes.

Deployment: the harness serves `zenoh-ros.html` and `layer-overhead.html` (for the finer timer, see
"Timer resolution") with `Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp`, and no other page.

The wire format of the TypeScript client is tested against vectors from the Zenoh 1.10.1 reference
codec. `scripts/zenoh-wire-vectors` is a small rust program that prints them; regenerate
`test/zenoh/fixtures/zenoh-wire-vectors.json` with
`pixi run -e bench bash -c 'cd scripts/zenoh-wire-vectors && CARGO_TARGET_DIR=$PWD/../../bench/build/vectors-target cargo run -q > ../../test/zenoh/fixtures/zenoh-wire-vectors.json'`.
`pixi run -e bench npx tsx scripts/zenoh-probe.ts ws://127.0.0.1:7492 '0/**' 5` connects
the TypeScript client from Node to a running router and prints what arrives.

## The viz arm

The library's viewer on a direct Zenoh session (stock `rmw_zenohd` with a ws listener), measured on the same ruler as the
other viewers. The page (`bench/pages/viz.ts`) calls `createViewer` with the variant's `mode` and fails if it got another.

| Scene | Used by | Displays |
|---|---|---|
| `image` | `paint-latency`, `ui-contention` | `counter-image` (a benchmark display, `bench/pages/viz-display.ts`) on `bench/image` |
| `soak` | `memory-soak` | `counter-image`, the library's `point-cloud` on `bench/pointcloud`, a joint-state sink |
| `nav2` | `memory-soak --scene nav2` | `map` (map and both costmaps), `laser-scan`, `path`, `polygon`, `marker-array`, `tf` on Nav2's topics |
| `manual` | `sustained-rate`, `viz-screenshots`, `viz-tools` | none: the harness drives the page through `window.__viz` |

`counter-image` draws the image as one full-viewport quad so the screencast ruler reads the publisher's counter exactly.
With `panel=1` the image goes to the 2D image panel instead.

| Variant | What runs where |
|---|---|
| `main` | everything on the page's main thread |
| `worker` | the same in a module Worker on an OffscreenCanvas (`bench/pages/viz-worker.ts`) |
| `main+image-panel`, `worker+image-panel` | the 2D image panel instead of the viewer, in either thread |

`ui-contention` adds a main-thread busy loop (80 ms of every 100 ms); `paint-latency` is the unloaded baseline. Only the
`screen` stage is recorded. `memory-soak` records the resident set of router, publisher and Chromium processes and the JS
heap, adding the Worker's heap in Worker mode.

```
pixi run bench paint-latency --arms viz:main,viz:worker
pixi run bench ui-contention
pixi run bench memory-soak --arms viz:worker,viz:main --scene nav2
```

### The scene publisher

`bench/publisher/src/scene_publisher.cpp` publishes a robot driving a circle in a room, stamped at publish time:

- `--scene displays`: every display's topic under `/scene` at modest rates (the screenshots and the README gallery).
- `--scene sustained --rate HZ`: the same topics at one rate, with a 1 MB cloud, a 1000 x 1000 map and a 400 x 400 costmap.
- `--scene large-map`: a latched 4000 x 4000 map with updates.
- `--scene nav2`: what a Nav2 stack publishes, under Nav2's names and rates:

| Topic | Type | Rate |
|---|---|---|
| `/map`, `/map_updates` | 2000 x 2000 at 5 cm, latched; 40 x 30 updates | once; 2 Hz |
| `/global_costmap/costmap(_updates)` | 2000 x 2000, latched; 100 x 100 updates | once; 5 Hz |
| `/local_costmap/costmap(_updates)` | 200 x 200 in `odom`; 50 x 50 updates | 2 Hz; 5 Hz |
| `/scan` | 720 beams | 10 Hz |
| `/plan` | 200 poses | 1 Hz |
| `/local_costmap/published_footprint` | `PolygonStamped` | 10 Hz |
| `/markers` | `MarkerArray` of waypoints, labels, arrows, lines | 2 Hz |
| `/tf`, `/tf_static` | `map`-`odom`-`base_link`; `laser`, `camera` | 30 Hz; once |

`displays` and `sustained` also publish the robot, image and sensor topics (`scene_displays.hpp`): Panda joint states with
efforts, a moving test picture as `Image`, JPEG and `CameraInfo`, depth as 32FC1, 16UC1, 16-bit PNG and `compressedDepth`,
the vector and sensor messages, the four scalars, a log stream and latched notes. The robot model uses
`moveit_resources_panda_description` with `robot_state_publisher` (`bench/src/robot.ts`); the page server serves the
environment's `share/` as `/share/` for its meshes.

### Smoke test

`pixi run viz-smoke` (headless Chromium, no router), per mode: no console errors, the right mode, grid pixels on screen, no
frame while idle, input draws and moves the view, resize redraws, unknown TF frames fail with `TfFrameNotFoundError`, and
Worker requests reject after `dispose`.

### Screenshots

`pixi run viz-screenshots [--modes worker,main] [--cases name,name] [--nav2] [--repeat N] [--domain N]` starts a router,
the scene publisher and Chromium, and for each case of `scripts/viz-cases.ts` in each mode adds the displays, waits for a
message, and saves `bench/out/media/<mode>/<case>.png` (plus a GIF for moving cases; needs `ffmpeg`). It fails on a console
error, a display that received nothing, or a picture no different from the grid alone; decay cases must also show more
pixels than without decay. `--nav2` runs the Nav2-like scene; `--domain N` checks that `domainId` reaches the Worker.

`pixi run -e bench viz-screenshots --gallery [--cases ...] [--software] [--posters DIR]` records the README gallery: per entry
of `scripts/viz-gallery-cases.ts`, a main-thread page turns the camera once around the displays and the 60 frames become a
looping WebP in `docs/media/types/`. Frames are drawn one at a time, so `--software` (SwiftShader) matches the GPU.

### Soak

`pixi run -e bench viz-soak [--modes ...] [--cycles 220] [--phases cycle,control] [--burst N] [--software]` keeps one viewer
per mode and, each cycle, adds and removes one case of `scripts/viz-cases.ts`. A magenta marker that changes size every
check proves each frame reaches the screen. Each cycle records JS heaps, the renderer's GPU resources, GPU memory, the
Worker's message backlog, context losses and console messages to `bench/out/soak/`. The `control` phase runs as long with
nothing added. It fails on a frame that does not present, a context loss, a console error, or GPU resources left after the
last display is removed. Chromium stops presenting when another process holds most of the GPU, so run it with GPU memory free.

### Tools

`pixi run viz-tools [--modes ...]` drives the three publishing tools with the mouse in each mode and checks the published
pose, yaw, covariance, frame, `groundZ`, custom topic, `toolEvents`, and that a drag with no tool publishes nothing.

### Bundle sizes

`layer-overhead` also sizes the viz layer (`viz.js`, other layers and three external), the TF buffer (`viz-tf.js`) and
everything in one module (`viz-all.js`); the COLLADA, glTF and OBJ loaders are lazy chunks sized as such. It warns when a
layer that must not depend on three imports it.

## The app arm

The default visualizer ([apps/viz](../apps/viz/README.md)), built from the repository's sources, on the same ruler, so the
app's own code is measured too. Configurations in `bench/pages/app-configs/`: `nav2-scene.json` (the Nav2 displays) for
`memory-soak --scene nav2`, and `paint.json` (the same plus the image stream in the app's image panel) for
`paint-latency --scene nav2`, where the viz arm gets the same Nav2 load behind its counter. Variants `worker` (default), `main`.

```
pixi run bench paint-latency --arms app,viz:worker --scene nav2
pixi run bench memory-soak --arms app,viz:worker --scene nav2
```

## Sustained rate

`sustained-rate` asks whether each display keeps up with its topic at 10, 30 and 60 Hz without a queue building up. Per
mode and rate, `scene_publisher --scene sustained --rate HZ` runs and the displays are shown one at a time: added, settled
3 s (`--settle`), measured for `--duration` (default 8 s) through `ViewerStats.displayStats`. Per display:

- `published` vs `handled` (from the publisher's sequence numbers) and the share dropped;
- publish-to-callback delay: mean, last, and slope in ms per second (a thread that falls behind shows a growing delay);
- handler time (mean, max) and frames per second;
- `ok`: at most 1 % dropped and a slope of at most 5 ms/s; a latched topic with no message in the window is `idle`.

Rows cover every display; robot rows run `robot_state_publisher`, image rows cover raw, JPEG, depth, camera and the 2D panel,
and `point-cloud-copy` forces the packing path. `--scene nav2` adds all Nav2 displays together at Nav2's rates. Records go to
`bench/results/sustained/sustained-rate.jsonl`.

```
pixi run bench sustained-rate --arms viz:worker,viz:main
pixi run bench sustained-rate --arms viz:worker --rates 30 --rows robot-model-fk,image-panel
pixi run bench sustained-rate --arms viz:worker,viz:main --scene nav2
```

## What is measured and how

All clocks are one machine's system clock. The publisher writes its publish time (ns, `CLOCK_REALTIME`) into
`header.stamp` and the sequence number into `header.frame_id`; pages convert `performance.timeOrigin + performance.now()`
to the same scale.

### Transport latency

The page records its callback, the end of decoding and (sse images) the end of the draw, each minus `header.stamp`. A drop
is a message published in the window that the page never saw; the last second is excluded so in-flight messages do not count.

#### Receive stages

Pages that observe the link record more stages per sample (times since publish; `rx-` stages are durations):

| Stage | Marks | Arms |
|---|---|---|
| `wire-first`, `wire-last` | the link messages carrying the sample's first and last byte arrive | zenoh `ts` variants (`wire-last` also foxglove) |
| `reassembled` | the sample is complete, aligned and about to reach the subscriber | zenoh `ts` variants |
| `callback` | the page's handler starts | all |
| `rx-span` | `wire-last - wire-first`: the wire | zenoh `ts` variants |
| `rx-assembly` | `reassembled - wire-last`: the zenoh layer | zenoh `ts` variants |
| `rx-dispatch` | `callback - reassembled`: the ros layer (for foxglove, its client) | zenoh `ts` variants, foxglove |
| `rx-codec` | `decoded - callback`: the codec | zenoh `ts` variants, foxglove |

The session records them with `timing: true`; `bench-report` prints them per layer in microseconds.

#### Timer resolution

Chromium clamps `performance.now()` to 100 us, or 5 us when cross-origin isolated, so the `zenoh:ros` and `layer-overhead`
pages are served isolated (`isIsolated` in `bench/src/pages.ts`). Each record stores the page's isolation, timer step and
cost per read (`armParameters.page`).

#### Cost of the instrumentation

`layer-overhead` times the receive path with and without `timing` and the forwarding transport, and the clock reads
themselves; `bench-report` prints the differences.

### Paint latency: the screen-frame method

Viewers that cannot be instrumented (the Rerun and Lichtblick web apps) are measured from outside, and so is every arm:

1. The publisher fills the image with one colour encoding a frame counter (three channels of eight levels, 512 values),
   robust to scaling, filtering, JPEG and colour conversion, and logs `topic,seq,counter,time_ns`.
2. The harness records the page with `Page.startScreencast` (640x360 JPEG frames from a 1280x720 viewport).
3. Each frame's centre colour is decoded to a counter; the first frame showing a counter is paired with its latest publish
   at or before the frame time. Latency is the frame's compositor timestamp minus the publish time.

**Calibration.** Before each paint run a page changes a full-page colour at known times, measured through the same path.
The record stores the method's offset (p50, p95, p99), spread and frame interval; nothing is subtracted from results.

### Rendering and the GPU

Chromium runs headless on the GPU through ANGLE's EGL backend; every record stores `UNMASKED_RENDERER_WEBGL`.
`paint-latency`, `memory-soak` and `canary` refuse a software renderer unless `--allow-software` (which adds a warning).

### Memory and CPU

Once a second the harness reads `VmRSS` and CPU ticks of every process, grouped by role (router, bridge, sink, publisher,
harness, Chromium browser, GPU and renderer), and the page's JS heap. Records store start, end, max, slope per minute and
mean CPU.

### Records

One JSONL line per run: scenario, arm, streams, latency summaries per topic and stage, counts, screencast statistics,
resources, calibration, machine, browser and renderer, package versions, load average, the repository commit and whether
the tree was dirty, arm parameters and warnings.

### Canary

`pixi run bench canary` runs the sse arm with and without a 50 ms page-side delay and fails unless the transport stage moves
50 ms (within 10) and the paint stage by 50 ms (within 20).

## Isolation and cleanup

Each run starts its own router on a free port; every process gets its own process group and is stopped by PID (SIGTERM,
then SIGKILL), never by name. A leak guard then checks that nothing the run started survives, kills survivors and exits
non-zero. Logs are under `bench/results/logs/<run>/`; each record holds the load average before and after.

## Compressed transports

`bench/publisher/src/wire_publisher.cpp` publishes what a depth camera produces: a room with a table, boxes, a ball and a pillar seen by
a pinhole camera (87 x 58 degree field of view) 1.2 m above the floor that pans between frames, with depth quantised to millimetres
and noise that grows with the square of the distance. It renders and encodes a set of frames at start and publishes them in turn, so
the rate does not depend on the encoder; only the stamp changes.

- `wire_publisher cloud --width W --height H --rate HZ --transport raw|draco|zlib|zstd [--draco-bits B]`: the organised cloud (x, y, z,
  rgb; 16 B a point) as `PointCloud2` on `/wire/cloud`, or encoded by the point_cloud_transport plugin, which advertises
  `/wire/cloud/<transport>` itself (`--draco-bits` sets draco's `force_quantization` for every attribute; without it draco is lossless).
- `wire_publisher depth --width W --height H --rate HZ --format raw|png|rvl [--count C]`: C 16UC1 depth images on `/wire/depth_<k>`, or
  `compressedDepth` from compressed_depth_image_transport's encoder with the plugin's defaults on `/wire/depth_<k>/compressedDepth`.
- `wire_publisher dump --out DIR [--width W --height H]`: frame 0 of every output as CDR files. `test/fixtures/wire` holds the 64 x 48 set
  that the unit tests decode (`wire_publisher dump --out test/fixtures/wire`).

The `stress` rows `wire-cloud-<W>x<H>-10hz-<transport>` (1280 x 720 and 1920 x 1080; raw, zlib, zstd, draco at 14 bits) draw the cloud
in a point-cloud display; `wire-depth-4x1280x720-30hz-<format>` (raw, png, rvl) draw four depth streams on image quads. Each record
carries `pointsPerMessage`, and the line of a row prints the points (or pixels) delivered per second next to handled and published
messages. For a compressed topic the handler time spans the decode.

```
pixi run -e bench bench stress --arms viz:worker,viz:main --duration 10 --rows wire-cloud-1920x1080-10hz-raw,wire-cloud-1920x1080-10hz-draco
pixi run -e bench build-cloud-codecs       # rebuilds src/viz/builtin/cloud/zstd-wasm.ts and draco-wasm.ts
```

## Layer overhead

`layer-overhead` times each layer alone per message, in a cross-origin isolated page (`bench/pages/layer-overhead.ts`,
cases in `layer-cases.ts`), on wire-captured payloads with their key expressions and attachments. No router runs.

| Layer | Cases | What is timed |
|---|---|---|
| transport | receive to `Sample` for JointState, a 1 MiB PointCloud2 and a 640x480 Image (fragmented), with and without `timing`, key as id; `put` with attachment | a `Session` on a scripted link, from link message to the subscriber's `Sample`; `put` to the link's `send` |
| ros | dispatch volatile, transient local and with the timing transport; a no-ros baseline; `publishRaw` and `publish` to `put` | from `Sample` to the raw subscription's handler; from `publish` to `put` |
| codec | decode JointState, PointCloud2, Image; encode TwistStamped, PoseStamped | the compiled codec at the aligned offset |
| instrument | `performance.now()`, epoch clock | the clock reads the stages use |

Timings are warm-cache; JS heap allocated per message comes from the sampling heap profiler. The record also holds the
bytes a sample gains from the attachment and key expression, the liveliness tokens per entity, and minified module sizes
(raw and gzip) per layer.

```
pixi run -e bench capture-fixtures --set bench
pixi run bench layer-overhead
pixi run bench transport-latency --arms foxglove,zenoh:ros
pixi run bench-report       # "Per-layer overhead": live stages, microbenchmarks, fixed costs, sizes
```

### Regenerating bundled definitions and fixtures

`pixi run bundle-defs` regenerates `src/cdr/standard-definitions.ts` and `test/fixtures/cdr/type-hashes.json` from the ROS
installation. Fixtures are captured off the wire with a private `rmw_zenohd` and the rclcpp helpers `fixture_pub` and
`fixture_rpc` (built by `bench-setup`):

```
pixi run -e bench capture-fixtures --set all      # topics, services and actions into test/fixtures/cdr
pixi run -e bench capture-fixtures --set bench    # large payloads into bench/build/codec-payloads
```

`--only name,name` re-records named fixtures. Services and actions are recorded through a Zenoh proxy between an rclcpp
client and server. Each fixture stores the key expression, the 33-byte attachment and the CDR bytes (`manifest.json`).

## Adding an arm

1. `bench/src/arms/<name>.ts` exports an `Arm` (name, description, supported scenarios, `start(ctx)`). `start` spawns its
   servers through `ctx.processes.spawn`, waits for their ports and returns an `ArmSession`: `rosEnv` (joins the publisher
   to the arm's router), `pageUrl`, `stages`, `targets`, `parameters`, `warmupS`, optional `waitReady(page)`. Pages that
   cannot be instrumented set `instrumented: false` and are measured from the screen.
2. Register it in `bench/src/arms/index.ts` and in the `defaultArms` of its scenarios.
3. A page goes in `bench/pages/` and in the inputs of `bench/src/pages.ts`.
4. Pure functions get unit tests in `test/bench/`.

Variants of one arm are listed in the arm, as the `zenoh` arm's `TRANSPORTS`.

## Adding a scenario

Add a `Scenario` to `bench/src/scenarios.ts` (in-page scenarios with no arm set `codec: true`, as `layer-overhead` does),
calling `executeRun` (`bench/src/runner.ts`) per run; register it in `SCENARIOS` and add a row to "Running".

## Checks that run in pre-commit

The harness is type-checked and linted with the repository, and its pure functions (colour and counter coding,
statistics, frame matching, records, reports, bundle sizes) have unit tests in `test/bench/`. Benchmarks themselves do not
run in pre-commit.
