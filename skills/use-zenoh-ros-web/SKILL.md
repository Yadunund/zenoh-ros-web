---
name: use-zenoh-ros-web
description: Use when building or changing a browser app that talks to ROS 2 over rmw_zenoh with the zenoh-ros-web library (a custom visualizer, a dashboard, teleop or a robot UI): connecting to a router, publishing, subscribing, calling services and actions, drawing displays with the three.js viewer (Worker or main thread), adding tools or panels, Nav2 panels, using it from React, or configuring apps/viz.
---

# Use zenoh-ros-web in an app

The browser joins the ROS graph through a stock `rmw_zenohd` router that has a `ws/` listener. There is no bridge
process. Layers are subpath exports: `zenoh-ros-web/cdr`, `/zenoh`, `/ros`, `/viz`, `/viz/tf`, and `zenoh-ros-web`
(all of them). Full reference: `docs/usage.md`; generated API reference: `npm run docs` writes `docs/api/index.html`.

## 1. Add the dependency

- From GitHub: `npm install github:Yadunund/zenoh-ros-web`; it builds itself on install (the only runtime dependency is `three`).
- From a local clone: build it, then depend on the folder. The package exports point at `dist/`.
  ```
  cd <clone> && pixi run install && pixi run build        # or: npm ci && npm run build
  cd <app> && npm install <path to the clone>             # package.json: "zenoh-ros-web": "file:<path>"
  ```
  `examples/react/package.json` and `apps/viz/package.json` use `"zenoh-ros-web": "file:../.."`.
- Bundler: Vite works (see `examples/react/vite.config.ts`: `worker: { format: "es" }`). Worker mode needs the bundler to
  build module Workers.

## 2. Start a router the browser can reach

Use rmw_zenoh's default config and override only locators, on non-default ports (not 7447):

```
export ZENOH_CONFIG_OVERRIDE='listen/endpoints=["tcp/127.0.0.1:7491","ws/127.0.0.1:7492"]'
ros2 run rmw_zenoh_cpp rmw_zenohd
```

ROS processes use `RMW_IMPLEMENTATION=rmw_zenoh_cpp` and `ZENOH_CONFIG_OVERRIDE='connect/endpoints=["tcp/127.0.0.1:7491"]'`.
In this repository `pixi run router` does the first part, and `pixi run <cmd>` already sets the connect override.
The page connects to `ws://127.0.0.1:7492`. Set `ZENOH_CONFIG_OVERRIDE` on the command that starts each process (or inside `pixi run`), and change nothing else in the rmw_zenoh config.

## 3. Session, node, topics

```ts
import { Session } from "zenoh-ros-web/zenoh";
import { createNode, QoS } from "zenoh-ros-web/ros";

const session = await Session.open("ws://127.0.0.1:7492");   // reconnects after a router restart
const node = createNode(session, { name: "web_ui", namespace: "/ui" });

node.createSubscription("/odom", "nav_msgs/msg/Odometry", (odom, info) => { /* decoded; info.sequence */ });
node.createSubscription("/map", "nav_msgs/msg/OccupancyGrid", (m) => draw(m), { qos: QoS.transientLocal });
node.createRawSubscription("/camera/image", "sensor_msgs/msg/Image", (payload, info) => upload(payload)); // no decode
const cmd = node.createPublisher("/cmd_vel", "geometry_msgs/msg/Twist");
cmd.publish({ linear: { x: 0.2 } });                          // fields left out are zero
```

- Types of the bundled interfaces are inferred from the type name; `int64` is `bigint`, byte arrays are `Uint8Array`.
- Heavy messages decode to views of the received buffer: copy arrays out before keeping them past the handler.
- QoS presets: `QoS.default`, `sensorData`, `transientLocal` (latched: `/map`, `/robot_description`), `staticTransforms` (`/tf_static`), `services`.
- Close with `sub.close()`, `node.close()`, `session.close()`.

## 4. Services and actions

```ts
const add = node.createClient("/add_two_ints", "example_interfaces/srv/AddTwoInts");
if (await add.waitForService(3000)) { const { sum } = await add.call({ a: 2, b: 3 }, { timeoutMs: 2000 }); }

const fib = node.createActionClient("/fibonacci", "example_interfaces/action/Fibonacci");
if (await fib.waitForServer(3000)) {
  const goal = await fib.sendGoal({ order: 10 }, { onFeedback: (f) => console.log(f.sequence) });
  const { status, result } = await goal.result;               // status: GoalStatus.SUCCEEDED | CANCELED | ABORTED
  await goal.cancel();                                         // while running
}
```

Errors: `ServiceUnavailableError`, `ServiceTimeoutError`, `ServiceError`, `ActionServerUnavailableError`, `ActionGoalRejectedError`.
Interfaces the library does not bundle (for example `nav2_msgs`): see the `add-message-definitions` skill.
Graph: `await node.graph.ready; node.graph.nodes() / topics() / services() / actions()`.

## 5. The viewer

```ts
import { createViewer } from "zenoh-ros-web/viz";
const viewer = await createViewer({
  canvas: document.querySelector("canvas")!,   // size it with CSS
  url: "ws://127.0.0.1:7492",                  // the viewer opens its own session and node
  domainId: 0,                                 // ROS domain of that session, in either mode (default 0)
  fixedFrame: "map",
  view: { mode: "topdown", scale: 40 },        // or { mode: "orbit", distance: 12 }
});
const scan = viewer.addDisplay("laser-scan", { topic: "/scan" });   // DisplayHandle: setTopic, setFrame, setOptions, remove
viewer.addDisplay("tf");
viewer.setTool({ type: "goal-pose", stamp: "clock" });   // "pose-estimate" | "goal-pose" | "publish-point" | "select" | "measure" | null; stamp "wall" (default) | "zero" | "clock" (/clock)
viewer.dispose();
```

- Camera: `view: { controls: "rerun" | "rviz" (default "rerun"), follow: { frame: "base_link" } | null, mode, target, distance, yaw, pitch, scale }`, also through `viewer.setView`. `rerun` rotates on left drag, pans on right drag or ctrl/cmd plus left drag, zooms on scroll and pinch, flies on WASD/QE and refocuses on double click; `follow` keeps the focal point on a TF frame until a pan, a fly key or a refocusing double click drops it and calls the `onFollowChange(null)` option of `createViewer` (both modes). Mapping tables: `docs/usage.md`, "Camera controls and following a frame".
- Tools report through the `onToolEvent` option of `createViewer` (a `ToolEvent`, discriminated by `tool`): the three that publish give the pose or point, `select` (`maxHits`) gives the `PickHit`s of a click or a dragged box (display id, type, topic, frame, position in the fixed frame and `details` per display type: point index and fields, beam range, marker ns and id, map cell, pose, TF frame), `measure` gives the distance and both points of two clicks; Escape clears either. `viewer.local?.pick(x, y)` is the same picker on the main thread. Tables: `docs/usage.md`, "The interaction tools".
- `viewer.addDisplay("interactive-markers", { namespace: "/basic_controls" })` is RViz's InteractiveMarkers display (every control type, descriptions, menus); with no tool selected a press on a control drags it instead of the camera, in both modes and with touch, and feedback goes to `<ns>/feedback`. Menus show as a DOM overlay by default; `onContextMenu(request, select)` of `createViewer` replaces it. Options and behaviour: `docs/usage.md`, "Interactive markers".
- `point-cloud` and `laser-scan` take `decay` (seconds, default 0 for the latest message only; changeable with `setOptions`) and `maxPoints` (default 1000000, 36 MB, allocated at the first kept message): past messages are kept where they were measured (each with its transform at its own stamp, applied on the GPU). Details: `docs/usage.md`, "Decay time".
- `point-cloud` takes `pointBudget` (default 0, off): above it only every k-th point is drawn (k = `ceil(points / pointBudget)`; with `decay`, `points` is the ring's room), for clouds too large to draw every frame; picking still sees every point.
- `importRviz(parsedRvizYaml)` maps an RViz 2 `.rviz` file (parsed by the caller's YAML parser) to a fixed frame, a view, displays (`type` and `options` for `addDisplay`), tools and warnings for what has no counterpart.
- Coplanar `map` displays (map, costmaps) stack with `layer` (draw order) and `z` (metres); `text-log` shows the latest lines of a `std_msgs/String` topic in a corner of the viewport; a 16-bit PNG depth `CompressedImage` (`16UC1; png compressed`, `compressedDepth` png or rvl) is colour-mapped by the image displays and panel (`minValue`, `maxValue` in metres).
- `point-cloud` takes point_cloud_transport topics directly: a topic ending in `/draco`, `/zlib` or `/zstd` (or `transport: "compressed"`) is subscribed as `point_cloud_interfaces/msg/CompressedPointCloud2` and decoded in the receiving thread (zlib by `DecompressionStream`, zstd and draco by WebAssembly loaded on first use); prefer a compressed topic when a raw cloud would exceed the WebSocket ceiling (docs/results.md). A decoder that falls behind drops messages.
- Colours are `0xRRGGBB` numbers and opacity is `alpha`; scalars go through a `colormap` (a name such as `turbo` or `viridis`, `{ stops }` or `{ lut }`, with `outOfRange` `clamp` or `wrap`) and map cells through a `scheme` (`map`, `costmap`, `raw`, `rerun-map`, `rerun-costmap`, `{ lut }` or a function of the unsigned cell byte). Changing one with `setOptions` writes a 1 KB texture. The display-by-display table is in `docs/usage.md`, "Colours, colormaps and palettes".
- Display types and their options: `docs/usage.md`, "The built-in displays". List of registered names: `createDefaultRegistry().types()`
  (`src/viz/builtin/index.ts`). Displays place their content through TF, so the viewer needs `/tf` and `/tf_static`.
- Mode: `"auto"` (default), `"worker"` (everything but input forwarding runs in a Worker on an OffscreenCanvas) or `"main"`.
  `viewer.mode` and `viewer.fallbackReason` report what was chosen. In Worker mode display options are copied to the Worker (a function `scheme` of the map display is evaluated on the main thread and sent as its 1 KB table):
  pass large typed arrays as the third argument of `addDisplay`/`setOptions` to move them. Options only meaningful on the main thread
  (`scene`, `camera`, `renderer`, `node`, `tf`, `registry`) force main mode under `auto` and are an error with `mode: "worker"`.
- Worker with your own displays: write a module Worker that calls `serveViewer((registry) => registry.registerConverter(...))` and pass
  `worker: () => new Worker(new URL("./my-worker.ts", import.meta.url), { type: "module" })` to `createViewer`.
  Without own displays, `examples/react/src/viewer-worker.ts` (`serveViewer();`) is the whole file.
- Your own scene: `new DisplayHost({ parent: scene, tf, node, fixedFrame, requestRender })`, `host.addDisplay(...)`, call `host.update(now)` before each render.
- New display types: `add-converter` skill.

### 2D panels

`createImagePanel({ canvas, url, topic, mode })` shows an `Image` or `CompressedImage` topic (`panel.setOptions`, `panel.getStats()`,
`panel.dispose()`); `new ScalarPanel(canvas2d, node, { topic, kind: "temperature" })` shows a scalar sensor value. Both: `docs/usage.md`.

### Nav2 panels and tools

`zenoh-ros-web/nav2` (no three.js) has the nav2_rviz_plugins panels as models plus plain-DOM views: `new Nav2Navigator(node).start()`
and `createNav2Panel(navigator).element`; likewise `DockingController` / `createDockingPanel`, `SelectorModel` / `createSelectorPanel`,
`RouteToolModel` / `createRouteToolPanel`, and `CostmapCostClient` for the Costmap Cost tool. The Nav2 Goal tool is
`viewer.setTool({ type: "goal-pose", publish: false })` with `onToolEvent` passing the event to `navigator.addGoal`. nav2_msgs definitions
are bundled (`NAV2_DEFINITIONS`, `registerNav2Definitions(node)`); the ParticleCloud display is the `particle-cloud` display type.
Style the views through their `nav2-*` classes. Details: `docs/usage.md`, "Nav2 panels and tools".

### Theme from the project's tokens

If the project has a `tokens.css` (CSS custom properties `--canvas`, `--surface`, `--ink`, `--quiet`, `--line`, `--accent`, `--good`,
`--warn`, `--bad`, fonts, `--radius`), style from it and invent no colours: `var(--name)` in CSS and the `nav2-*` panel classes, and
`tokenColor("accent")` for display options, re-applied inside `watchTheme(() => display.setOptions({...}))`. A viewer's `background`
is fixed at creation, so use `background: null` over a CSS background. The viewer's context menu follows the tokens by itself.
Worked example: `examples/dashboards/fleet` (`src/tokens.css`, `src/theme.ts`). Details: `docs/usage.md`, "Theme from design tokens".

### Dashboards

A dashboard needs no viewer: subscribe with the `ros` layer and render with any UI framework.

```ts
const node = createNode(await Session.open("ws://127.0.0.1:7492"), { name: "dashboard" });
let battery = NaN;
node.createSubscription("/battery_state", "sensor_msgs/msg/BatteryState", (m) => { battery = m.percentage; });
requestAnimationFrame(function paint() { el.textContent = `${Math.round(battery * 100)} %`; requestAnimationFrame(paint); });
```

- Keep the latest value in the handler and paint once per frame, so the page renders at the display rate, not the message rate.
- A camera: `createImagePanel({ canvas, url, topic: "/camera/image_raw/compressed" })`. A scalar sensor: `new ScalarPanel(canvas2d, node, { topic, kind })`.
- Topic pickers: `await node.graph.ready`, then `node.graph.topics()` (`name`, `types`, `publishers`, ...); `node.graph.onChange(listener)` reports changes.
- Buttons: the service and action clients of section 4. Teleop: a `geometry_msgs/msg/Twist` publisher.
- A map or the robot beside the widgets: a small `createViewer` canvas (section 5).

## 6. React

`examples/react/src/useViewer.ts` is a hook that creates the viewer when the canvas mounts and disposes it on unmount;
`examples/react/src/App.tsx` adds and removes displays through the handles. Run: `pixi run build`, then
`cd examples/react && npm install && npm run dev` (open `http://localhost:5173/?router=ws://127.0.0.1:7492`).
Only `useViewer.ts` and `viewer-worker.ts` are needed to reuse the pattern in another framework.

## 7. The default app, `apps/viz`

A generic RViz-like page configured by a JSON file; no code needed for a new robot.

1. Copy `apps/viz/public/configs/nav2.json` to `apps/viz/public/configs/<name>.json`. Keys (`apps/viz/README.md`, "Configuration"):
   `router`, `fixedFrame`, `frames`, `view` (also `controls`, `follow`), `displays` (`{ type, label, options, enabled }`, colours as `"#rrggbb"`), `tools`
   (also `nav2-goal` and `costmap-cost`), `panels` (`nav2`, `docking`, `selector`, `route-tool`), `buttons` (`kind: "service"` or `"action"`), `image`, `interfaces`, `packageUrls`.
2. Interface definitions that buttons need and the library does not bundle (it bundles the standard ones and nav2_msgs): list the name in `interfaces` and add
   `apps/viz/public/interfaces/<pkg>/<msg|srv|action>/<Name>.<kind>`.
3. Robot meshes: `packageUrls` maps a package to a URL under `/share/` (served by `apps/viz/serve.ts`).
4. Run: `pixi run -e viz viz-install`, `pixi run -e viz viz-sim` (router plus simulation), `pixi run -e viz viz-app`
   then open `http://127.0.0.1:8080/?config=<name>`. Query parameters: `config`, `router`, `mode`, `theme`.
5. Checks: `pixi run -e viz viz-check` (typecheck, lint, unit tests of the app).
