# Usage

How to use each layer. Router setup: [README](../README.md#try-it-in-30-seconds). Design: [architecture.md](architecture.md).

## Connect and create a node

```ts
import { Session } from "zenoh-ros-web/zenoh";
import { createNode, QoS } from "zenoh-ros-web/ros";

const session = await Session.open("ws://127.0.0.1:7492");
const node = createNode(session, { name: "web_ui", namespace: "/ui" });
```

Nodes can share a session. `node.close()` withdraws a node and its entities; `session.close()` ends the connection. The
session reconnects after a router restart and the entities come back with it. Only the first connection is not retried:
`Session.open` rejects when no router answers, so a page that may start before its router calls it again.
`session.onState(({ state, reason }) => ...)` reports `open`, `reconnecting` and `closed`.

## Publish and subscribe

Types of the bundled interfaces are inferred from the type name: `int64` is `bigint`, byte arrays `Uint8Array`, other
numeric arrays typed arrays.

```ts
const cmd = node.createPublisher("/cmd_vel", "geometry_msgs/msg/Twist");
cmd.publish({ linear: { x: 0.2 }, angular: { z: 0.5 } }); // fields left out are zero

node.createSubscription("/odom", "nav_msgs/msg/Odometry", (odom, info) => {
  console.log(odom.pose.pose.position.x, info.sequence, info.sourceTimestampNs);
});
node.createSubscription("/scan", "sensor_msgs/msg/LaserScan", (scan) => draw(scan.ranges), { qos: QoS.sensorData });

// The bytes only, no decode; the payload is a view of the received buffer.
node.createRawSubscription("/camera/image", "sensor_msgs/msg/Image", (payload, info) => upload(payload));
```

Heavy arrays (`image.data`, `cloud.data`) are views of the received buffer: copy them before keeping them past the handler.

## Latched topics

`QoS.transientLocal` (`QoS.staticTransforms` for `/tf_static`) delivers what was published before the subscription
existed, and makes a publisher keep its last samples for late subscribers:

```ts
node.createSubscription("/map", "nav_msgs/msg/OccupancyGrid", (map) => drawMap(map), { qos: QoS.transientLocal });
node.createSubscription("/tf_static", "tf2_msgs/msg/TFMessage", (tf) => addStatic(tf), { qos: QoS.staticTransforms });
const goalMarker = node.createPublisher("/web/marker", "visualization_msgs/msg/Marker", { qos: QoS.transientLocal });
```

The subscription's `depth` is the number of kept messages it asks each publisher for: `{ ...QoS.transientLocal, depth: 24 }`.
Messages lost on the way are asked for again; a loss that remains is reported to the context's `onError`.

## Call a service

```ts
const add = node.createClient("/add_two_ints", "example_interfaces/srv/AddTwoInts");
if (await add.waitForService(3000)) {
  const { sum } = await add.call({ a: 2, b: 3 }, { timeoutMs: 2000 }); // sum is a bigint
}
```

`call` rejects with `ServiceUnavailableError` at once when no server exists (none in the graph, or the router got no
reply), `ServiceTimeoutError` when a server does not answer in time, and `ServiceError` when it replies with an error.

## Call an action

```ts
import { GoalStatus } from "zenoh-ros-web/ros";

const fib = node.createActionClient("/fibonacci", "example_interfaces/action/Fibonacci");
if (await fib.waitForServer(3000)) {
  const goal = await fib.sendGoal({ order: 10 }, { onFeedback: (f) => console.log(f.sequence) });
  const { status, result } = await goal.result; // GoalStatus.SUCCEEDED, CANCELED or ABORTED
}

goal.goalId;                       // 16-byte id; goal.uuid is its text form
goal.status;                       // last status the server reported
goal.onStatus((status) => update(status));
await goal.cancel();               // { ok, returnCode, goalsCanceling }
await fib.cancelAll();
fib.goalStatuses();                // every goal in the server's last status array, other clients' included
fib.onGoalStatuses((list) => render(list));
```

`sendGoal` resolves once the server accepts, and rejects with `ActionServerUnavailableError`, `ActionGoalRejectedError` or
`ServiceTimeoutError`. Feedback and status are routed to each goal by id. `goal.result` resolves when the goal finishes and
rejects if the client closes first, or after `resultTimeoutMs`. A client started mid-goal sees running goals through
`goalStatuses()` (the status topic is transient local).

## Look at the graph

```ts
const graph = node.graph;
await graph.ready;
graph.nodes();                 // [{ fullName: "/talker", ... }]
graph.topics();                // [{ name, types, publishers, subscriptions }]
graph.services();
graph.actions();               // [{ name, types, servers, clients }]
graph.publishers("/chatter");  // node, type, QoS and GID of each publisher
graph.onChange((e) => console.log(e.type, e.entity.keyexpr));
```

The page's own entities are in the graph (`local: true`) and in `ros2 topic list`.

## Your own message types

```ts
node.context.registerMessage("my_pkg/msg/Status", "string label\nint64 count\nfloat32[3] gains");
const status = node.createPublisher<{ label: string; count: bigint; gains: Float32Array }>("/status", "my_pkg/msg/Status");
status.publish({ label: "ok", count: 3n, gains: [1, 2, 3] });
```

`registerService`, `registerAction` and `registerDefinitions` (a table keyed by full name) do the same for `.srv` and
`.action`. Bounded fields (`string<=8`, `int32[<=4]`) are enforced on publish and decode.

## Without a node

`zenoh-ros-web/cdr` encodes and decodes with no transport; `createContext(transport)` gives a context to share between nodes.

## The TF buffer alone

`zenoh-ros-web/viz/tf` imports no three.js.

```ts
import { TfBuffer, TfListener, createTransform, TfExtrapolationError } from "zenoh-ros-web/viz/tf";

const tf = new TfBuffer({ cacheDurationS: 10 });
new TfListener(node, tf);                      // /tf, and /tf_static as transient local
const out = createTransform();                 // reused: lookups into it allocate nothing
if (tf.tryLookup("map", "base_link", 0, out)) use(out.translation, out.rotation);   // time 0: latest common time
try { tf.lookup("map", "laser", stampSeconds); }   // interpolates, never extrapolates
catch (e) { if (e instanceof TfExtrapolationError) { /* that stamp has not arrived, or is too old */ } }
tf.canTransform("odom", "base_link");
tf.addMessage(decodedTfMessage, /* isStatic */ false);   // without a node
```

A lookup maps points of the source frame into the target frame. Failures: `TfFrameNotFoundError`, `TfNotConnectedError`,
`TfExtrapolationError` (all `TfError`).

## Draw with the viewer

```ts
import { createViewer } from "zenoh-ros-web/viz";

const viewer = await createViewer({
  canvas: document.querySelector("canvas")!,   // size it with CSS
  url: "ws://127.0.0.1:7492",                  // the viewer opens its own session and node
  domainId: 0,
  fixedFrame: "map",
  view: { mode: "orbit", distance: 12 },
});
const axes = viewer.addDisplay("axes", { frame: "base_link", length: 0.5 });   // a DisplayHandle
axes.setOptions({ length: 1 });
viewer.setFixedFrame("odom");
viewer.setView({ mode: "topdown", scale: 30 });
const t = await viewer.lookupTransform("map", "base_link");
axes.remove();
viewer.dispose();                              // frees the GL context, subscriptions and session
```

The viewer draws on demand: at most one frame per animation frame, only when a display, TF under a display, the camera or
a resize asks, and none while idle.

### Camera controls and following a frame

`view` (and `setView`, `getView`) takes `mode`, `target`, `distance`, `yaw`, `pitch`, `scale`, `controls: "rerun" | "rviz"`
(default `rerun`) and `follow: { frame } | null`.

| | `rerun` orbit | `rviz` orbit |
|---|---|---|
| Rotate | left drag | left drag |
| Pan | right or middle drag, ctrl/cmd + left drag | middle drag, shift + left drag |
| Zoom | scroll, pinch | wheel, right drag |
| Fly | `WASD` move, `QE` down/up; shift 10x faster, alt (control on macOS) 10x slower | none |
| Refocus | double click on the surface under the pointer | none |

| | `rerun` top-down | `rviz` top-down |
|---|---|---|
| Pan | any drag, scroll | middle drag, shift + left drag |
| Zoom | pinch, ctrl/cmd + scroll, about the pointer | wheel, right drag |
| Heading | `setView({ yaw })` | left drag |
| Reset | double click | none |

`follow` keeps the focal point on a TF frame (yaw, pitch, distance and scale stay yours) and redraws when TF moves it. A pan, a
fly key or a refocusing double click stops following and calls `onFollowChange(null)`; setting `follow` yourself does not.

```ts
const viewer = await createViewer({ canvas, url, view: { follow: { frame: "base_link" } }, onFollowChange: () => (sw.checked = false) });
viewer.setView({ follow: null });
viewer.setView({ controls: "rviz" });
```

### Main-thread and Worker mode

`mode` is `"auto"` (default), `"worker"` or `"main"`. In Worker mode the session, decoding, TF and rendering run in a
Worker on an OffscreenCanvas; the main thread forwards input. The API is the same. `viewer.mode` and
`viewer.fallbackReason` report the outcome: `auto` and `worker` fall back to the main thread without `Worker`,
`OffscreenCanvas` or WebGL2 in an OffscreenCanvas (`workerModeUnavailable()` says why). `auto` picks `DEFAULT_MODE`.

The Worker needs your display types, so an app with its own displays writes the Worker entry:

```ts
// my-viewer-worker.ts
import { serveViewer } from "zenoh-ros-web/viz";
import { myConverter } from "./my-display";
serveViewer((registry) => registry.registerConverter("my-display", myConverter));
```

```ts
const viewer = await createViewer({ canvas, url, mode: "worker",
  worker: () => new Worker(new URL("./my-viewer-worker.ts", import.meta.url), { type: "module" }) });
```

Options are copied to the Worker; pass large typed arrays as the third argument of `addDisplay`/`setOptions` to move
them (`viewer.addDisplay("static-cloud", { points }, [points.buffer])`). Main-thread-only options (`scene`, `camera`,
`renderer`, `node`, `tf`, `registry`) select main mode under `auto` and are an error with `mode: "worker"`.

`antialias: false` turns multisampling off. Some graphics drivers lose large objects from single frames with it on.

### Your own scene, camera or renderer

`DisplayHost` hosts displays on a scene you render:

```ts
import { DisplayHost, TfBuffer, TfListener } from "zenoh-ros-web/viz";

const tf = new TfBuffer();
new TfListener(node, tf);
const host = new DisplayHost({ parent: scene, tf, node, fixedFrame: "map", requestRender: () => (dirty = true) });
host.addDisplay("grid");
function frame(t: number) {
  if (dirty) { dirty = false; host.update(t); renderer.render(scene, camera); }
  requestAnimationFrame(frame);
}
```

Displays can also be fed without a node (offline use, tests): `display.feed(message)`, `MapDisplay.feed`/`feedUpdate`,
`MarkerDisplay.feed`, `RobotModelDisplay.load`/`feedJointState`, `ImageDisplay.feed`.

### Your own displays and converters

A converter maps a decoded message to an update of a three.js object; registering it registers a display that subscribes
and drives it. A display of your own implements `Display` (or extends `ObjectDisplay`).

```ts
import { Mesh, BoxGeometry, MeshBasicMaterial } from "three";
import { createDefaultRegistry, createViewer, type Converter } from "zenoh-ros-web/viz";
import type { StandardMessages } from "zenoh-ros-web/ros";

const box: Converter<StandardMessages["geometry_msgs/msg/PoseStamped"], Mesh> = {
  messageType: "geometry_msgs/msg/PoseStamped",
  create: () => new Mesh(new BoxGeometry(0.2, 0.2, 0.2), new MeshBasicMaterial({ color: 0xff8800 })),
  update(mesh, msg) { mesh.position.set(msg.pose.position.x, msg.pose.position.y, msg.pose.position.z); },
};
const registry = createDefaultRegistry().registerConverter("pose-box", box);
const viewer = await createViewer({ canvas, url, mode: "main", registry });
viewer.addDisplay("pose-box", { topic: "/goal_pose" });
```

- The object is placed through the header's frame and stamp (`frameOf` overrides).
- The display converts only the newest message, once before the next frame; replaced messages count as `conflated` in
  `display.stats()`. A converter that accumulates returns true from `everyMessage(object)` (or set `conflate: false`) to
  convert every message in order.
- Typed arrays are views of the received buffer: hand them to the GPU without a copy, never write to them (other
  subscribers share the memory). Reuse buffers with `setAttribute` when the size is unchanged.

### The built-in displays

`createDefaultRegistry()` registers these. Common options: `topic`, `frame`, `conflate`; `setOptions` changes any option
live. Displays place content through TF, so the viewer needs `/tf` and `/tf_static` (it subscribes both).

```ts
viewer.addDisplay("tf", { axesLength: 0.3, showNames: true, showLinks: true });
viewer.addDisplay("map", { topic: "/map", scheme: "map", alpha: 1 });                          // follows /map_updates
viewer.addDisplay("map", { topic: "/global_costmap/costmap", scheme: "costmap", alpha: 0.6 });
viewer.addDisplay("point-cloud", { topic: "/points", colorBy: "auto", size: 0.05, sizeMetres: true });
viewer.addDisplay("laser-scan", { topic: "/scan", size: 3, color: 0xff3030, colorBy: "flat" });
viewer.addDisplay("path", { topic: "/plan", color: 0x19ff00, width: 0.05 });
viewer.addDisplay("pose", { topic: "/goal_pose", shape: "arrow", length: 1 });
viewer.addDisplay("particle-cloud", { topic: "/particle_cloud", minLength: 0.02, maxLength: 0.3 });
viewer.addDisplay("odometry", { topic: "/odom", keep: 100, positionTolerance: 0.1, covariance: true });
viewer.addDisplay("marker-array", { topic: "/markers", meshBaseUrl: "http://localhost:8080/meshes" });
viewer.addDisplay("interactive-markers", { namespace: "/basic_controls" });
viewer.addDisplay("robot-model", { packageUrls: { my_robot_description: "/share/my_robot_description" } });
viewer.addDisplay("camera", { topic: "/camera/image_raw", distance: 1.5 });
viewer.addDisplay("text-log", { topic: "/rosout_text", lines: 10, corner: "bottom-left" });
```

- **tf**: `showAxes`, `showNames`, `showLinks`, `axesLength`, `nameSize`, `linkColor`, `nameColor`, `alpha`, `frames` (a filter).
- **map**: `scheme` (see "Colours, colormaps and palettes"), `alpha`, `updatesTopic` (default `<topic>_updates`, `null` for
  none). One texture; an update re-uploads only its rows. Stack coplanar grids with `layer` (draw order, always under lines and
  poses) and `z` (metres): `{ topic: "/local_costmap/costmap", scheme: "costmap", layer: 2, z: 0.02 }`.
- **point-cloud**: any field layout. `colorBy` `auto` (rgb, rgba, intensity, else flat), `flat`, `intensity` (`field`, default
  `intensity`), `rgb`, `rgba` or `axis` (`axis` `x`/`y`/`z`); `min`/`max` fix the colour range; `size` in pixels or metres
  (`sizeMetres`); `decay`, `maxPoints` (see "Decay time"). `pointBudget` (default 0, off) draws every k-th point,
  k = `ceil(points / pointBudget)`; picking still sees every point. Compressed topics: a name ending in `/draco`, `/zlib` or
  `/zstd` (or `transport: "compressed"`) is subscribed as `point_cloud_interfaces/msg/CompressedPointCloud2` and decoded in the
  receiving thread (zlib by `DecompressionStream`; zstd and draco by WebAssembly loaded on first use). A decoder that falls
  behind drops messages. Prefer a compressed topic when a raw cloud would exceed the WebSocket ceiling ([results](results.md)).
- **laser-scan**: `colorBy` `flat`, `intensity` or `range`; beams outside `range_min`..`range_max` are skipped; `decay`, `maxPoints`.
- **path**, **polygon**: `color`, `width` (metres), `alpha`; a path can draw `poses` as `axes` or `arrows` (`poseLength`).
- **pose**, **pose-array**, **pose-covariance**, **odometry**: `shape` `arrow`/`axes`, `length`, `color`, `alpha`; covariance as an
  ellipsoid (`covariance`, `covarianceScale` in standard deviations, `covarianceColor`, `covarianceAlpha`); odometry keeps `keep`
  poses, skipping those within `positionTolerance`/`angleTolerance` of the last.
- **particle-cloud**: `nav2_msgs/ParticleCloud` (best effort), as nav2_rviz_plugins draws it: `shape` `arrow-flat` (default),
  `arrow-3d` or `axes`; length `weight * (maxLength - minLength) + minLength`, clamped.
- **marker**, **marker-array**: latched or live (`qos` overrides the subscription's), every type and action, namespaces, lifetimes, `frame_locked`; `namespaces` filters; `color`
  overrides and `alpha` multiplies every marker's. Meshes load over HTTP: `http(s)` as is, `package://pkg/path` and `file://`
  from `<meshBaseUrl>/pkg/path`; STL and glTF; a failed mesh shows a placeholder box.
- **robot-model**: URDF from `topic` (default `/robot_description`, latched), `descriptionUrl` or `description` (no xacro).
  Meshes (STL, DAE, glTF/GLB, OBJ) load over HTTP: `package://pkg/path` becomes `packageUrls[pkg] + "/" + path`, else
  `meshBaseUrl + "/pkg/path"` (absolute URLs in Worker mode). Serve `<prefix>/share` of the ROS install from any web server.
  `mode` `tf` (default; `tfPrefix` for namespaces) or `joint-states` (forward kinematics from `jointStatesTopic`). `alpha`,
  `showModel`, `effort` with `effortScale` (rings at movable joints); the `effort` display is the model hidden, rings shown.
  `whenLoaded()` resolves when no mesh is loading.
- **image**, **compressed-image**: a quad `width` metres wide (default 1) in the `xy` plane of its frame, or `plane: "optical"`
  at `distance`. Encodings `rgb8`, `bgr8`, `rgba8`, `bgra8`, `mono8`, `8UC1`, `mono16`, Bayer, and depth (`16UC1` mm, `32FC1` m)
  through a colormap over `minValue`..`maxValue`. Compressed: JPEG through WebCodecs `ImageDecoder` as planes (else
  `createImageBitmap`), PNG and WebP, 16-bit PNG and `compressedDepth` (png, rvl) decoded by the library as depth. The same
  holds for `camera` (`compressed: true`) and `createImagePanel`.
- **camera**: an image and its `CameraInfo` (`infoTopic`, default beside the image); `view` `both` (default), `image` or `frustum`.
- **point-stamped** (`radius`), **range** (a cone), **wrench**, **twist**, **accel** (`linearScale`, `angularScale`, `width`,
  `linearColor`, `angularColor`), **imu** (`axesLength`, `accelerationScale`), **grid-cells** (`color`, `alpha`, `thickness`).
- **temperature**, **illuminance**, **fluid-pressure**, **relative-humidity**: a label at the message's frame (`size`, `offset`,
  `color`, `precision`).
- **text-log**: the latest `lines` (default 8) of a `std_msgs/String` topic in a `corner` box (`width`, `fontSize`, `margin` in
  CSS pixels, `color`, `background`, `backgroundAlpha`); `transientLocal: true` shows latched lines.

### Interactive markers

RViz's InteractiveMarkers display: a client of `interactive_markers::InteractiveMarkerServer`. It fetches
`<ns>/get_interactive_markers`, follows `<ns>/update` (resyncing on a gap or a new server) and publishes
`InteractiveMarkerFeedback` on `<ns>/feedback`.

```ts
viewer.addDisplay("interactive-markers", {
  namespace: "/basic_controls",
  showDescriptions: true,   // default true
  showAxes: false,
  showVisualAids: false,    // a line along the axis while dragging
  feedbackRate: 30,         // POSE_UPDATE per second while dragging
});
```

- **Controls**: every interaction mode (`MOVE_AXIS`, `MOVE_PLANE`, `ROTATE_AXIS`, `MOVE_ROTATE`, `MOVE_3D`, `ROTATE_3D`,
  `MOVE_ROTATE_3D`, `BUTTON`, `MENU`) and orientation mode; controls without markers get RViz's arrows, rings or button.
- **Pointer**: with no tool selected, a press on a control drags it instead of the camera, by mouse or touch. `MOVE_3D` drags in
  the camera plane (shift or wheel along the view ray); `ROTATE_3D` turns about the camera axes; `MOVE_ROTATE_3D` rotates with ctrl.
- **Feedback**: `MOUSE_DOWN`, `POSE_UPDATE` while dragging, `MOUSE_UP`, then `BUTTON_CLICK` for buttons, each with the point
  under the pointer.
- **Menus**: right click (left on a `MENU` control) opens a DOM menu over the canvas, in both modes; the choice is published as
  `MENU_SELECT`. `onContextMenu(request, select)` of `createViewer` replaces the menu.
- Your own display can take the pointer: implement `Display.input(event, context)` (true from a `pointerdown` holds the
  pointer) and `Display.menuSelect`.

### Decay time

`point-cloud` and `laser-scan` take `decay` (RViz's Decay Time, seconds; default 0, the latest message only) and keep every
message that long: `viewer.addDisplay("laser-scan", { topic: "/scan", decay: 5 })`.

- Each message keeps its points in its own frame with its transform at its own stamp, applied on the GPU, so a moving robot's
  scans stay where they were measured. Changing the fixed frame clears them.
- A message expires `decay` after the newest stamp (zero stamps: after their arrival time).
- `maxPoints` (default 1000000) caps the points kept, oldest first; at most 4096 messages. A point is 18 bytes on the CPU and
  18 on the GPU, allocated at the first kept message (36 MB by default).
- The ring draws as at most two draw ranges whatever the message count. Colour ranges span every kept message; changing
  `colorBy` or `field` clears the kept messages.

### Colours, colormaps and palettes

Colours are `0xRRGGBB`, opacity is `alpha` (0..1). Scalars go through a **colormap**, occupancy cells through a **palette**:
both are 256-entry RGBA tables uploaded as a 1 KB texture, so changing one uploads no data.

```ts
const cloud = viewer.addDisplay("point-cloud", { topic: "/points", colorBy: "axis", axis: "z", min: 0, max: 2, colormap: "turbo", outOfRange: "wrap" });
viewer.addDisplay("laser-scan", { topic: "/scan", colorBy: "range",
  colormap: { stops: [{ t: 0, color: 0xff0000 }, { t: 0.5, color: [255, 255, 0] }, { t: 1, color: [0, 128, 255, 200] }] } });
const costmap = viewer.addDisplay("map", { topic: "/global_costmap/costmap", scheme: "rerun-costmap" });
cloud.setOptions({ colormap: "viridis" });
costmap.setOptions({ scheme: (cell) => (cell === 0 ? [0, 0, 0, 0] : [cell * 2, 0, 255 - cell * 2, 255]) });
```

- **Colormap** (`colormap`, `outOfRange` `clamp`/`wrap`; range `min`/`max`, or `minValue`/`maxValue` for images): a name
  (`rainbow`, `depth-rainbow`, `gray`, `turbo`, `viridis`, `plasma`, `magma`, `inferno`, `cyan-to-yellow`; the last six are
  Rerun's, see NOTICE), `{ stops: [{ t, color }] }` or `{ lut }` (256 RGBA entries). Alpha 0 leaves a point undrawn.
  `resolveColormap(c)` returns the table.
- **Palette** (`scheme` of `map`, indexed by the cell as an unsigned byte, unknown -1 is 255): `map`, `costmap`, `raw`,
  `rerun-costmap`, `rerun-map`, `{ lut }`, or a function of the byte (evaluated on the main thread, so it works in Worker
  mode). `mapPalette(scheme)` returns the table.
- In an `apps/viz` JSON config, a colormap or scheme is a name, `{ "stops": [...] }` with `"#rrggbb"` colours, or `{ "lut": [...] }`.

| Display | Colour options | Alpha |
|---|---|---|
| `grid` | `color` | `alpha` |
| `axes` | fixed (x red, y green, z blue) | `alpha` |
| `tf` | `linkColor`, `nameColor` | `alpha` |
| `map` | `scheme` | `alpha` (default 0.7) |
| `point-cloud`, `laser-scan` | `color` (flat), `colormap`, `outOfRange` | `alpha` |
| `path`, `polygon`, `pose`, `pose-array` | `color` | `alpha` |
| `pose-covariance`, `odometry` | `color`, `covarianceColor` | `alpha`, `covarianceAlpha` |
| `marker`, `marker-array` | `color` overrides | `alpha` multiplies |
| `robot-model`, `effort` | the URDF's | `alpha` |
| `image`, `compressed-image` | `colormap`, `outOfRange` | `alpha` |
| `camera` | `color` (frustum), `colormap`, `outOfRange` | `alpha` |
| `point-stamped`, `range`, `grid-cells` | `color` | `alpha` |
| `wrench`, `twist`, `accel` | `linearColor`, `angularColor` | `alpha` |
| `imu` | `accelerationColor` | `alpha` |
| `text-log` | `color`, `background` | `backgroundAlpha` |

### Panels: an image or a value on a canvas of its own

```ts
import { createImagePanel, ScalarPanel } from "zenoh-ros-web/viz";

const panel = await createImagePanel({
  canvas: document.querySelector("canvas")!,
  url: "ws://127.0.0.1:7492",
  topic: "/camera/image_raw/compressed",   // Image or CompressedImage (/compressed, /compressedDepth, or compressed: true)
  fit: "contain",                          // or "stretch"
  mode: "auto",                            // main thread or Worker, as createViewer
});
panel.setOptions({ minValue: 0.3, maxValue: 4 });
const { stats } = await panel.getStats();
panel.dispose();

const readout = new ScalarPanel(canvas2d, node, { topic: "/temperature", kind: "temperature" });   // label, value and a trace
```

`ImagePanel` is the panel without a Worker, for a canvas and node you already have.

### The interaction tools

`viewer.setTool(options)` gives the left button to a tool on the ground plane of the fixed frame, as in RViz;
`setTool(null)` returns it to the camera. Press places, drag turns, release publishes:

```ts
viewer.setTool({ type: "pose-estimate" });                 // PoseWithCovarianceStamped on /initialpose
viewer.setTool({ type: "goal-pose", stamp: "clock" });     // PoseStamped on /goal_pose, stamped from /clock
viewer.setTool({ type: "publish-point", groundZ: 0.5 });   // PointStamped on /clicked_point
viewer.setTool({ type: "goal-pose", publish: false });     // report only, through onToolEvent
const v = await createViewer({ canvas, url, onToolEvent: (e) => { if (e.tool === "goal-pose") console.log(e.x, e.y, e.yaw); } });
```

- `topic`, `qos` and `covariance` (pose estimate; RViz's default) are options; `stamp` is `wall` (default), `zero` or `clock`
  (`clockTopic`, default `/clock`). Message builders: `poseEstimateMessage`, `goalPoseMessage`, `pointMessage`.
- `onToolEvent` receives a `ToolEvent` discriminated by `tool`: `PublishToolEvent` (`topic`, `frameId`, `x`, `y`, `z`, `yaw`,
  `published`), `SelectToolEvent`, `MeasureToolEvent`. Events are plain data, so they cross from a Worker.

#### Select

`{ type: "select", maxHits: 50 }`: a click picks under the cursor, a drag picks a box, Escape or a click on nothing clears.
The event is `{ tool: "select", mode: "click" | "box" | "clear", frameId, box, hits: PickHit[], total }`.

A `PickHit` has `x`, `y`, `z` in the fixed frame, `distance`, the owning `displayId`, `displayType`, `topic`, `frame`, and `details`:

| Display | `details` |
|---|---|
| `point-cloud` | `{ kind: "point-cloud", index, fields }` |
| `laser-scan` | `{ kind: "laser-scan", index, range, angle, intensity? }` |
| `marker`, `marker-array` | `{ kind: "marker", ns, id, markerType }` |
| `interactive-markers` | `{ kind: "interactive-marker", marker, control, interactionMode }` |
| `map` | `{ kind: "map", column, row, value }` |
| `pose`, `pose-array`, `pose-covariance`, `odometry`, `particle-cloud` | `{ kind: "pose", index, pose }` |
| `tf` | `{ kind: "tf-frame", frame }` |

Other solid geometry reports `details: null`; paths, polygons, TF links and labels are not hit. On the main thread,
`viewer.local.pick(x, y)` and `pickBox(x0, y0, x1, y1, limit)` pick directly. Your own display takes part through `pickRoot`
and `describePick`, or `pickRay` and `pickBox` when it draws from raw buffers.

#### Measure

`{ type: "measure", groundZ: 0 }`: two clicks draw the distance between them (on picked geometry, else the ground plane).
The event is `{ tool: "measure", frameId, start, end, distance }`, all null after Escape.

### Importing an RViz file

`importRviz(parsed)` maps a parsed RViz 2 `.rviz` file (bring your own YAML parser) to what a viewer takes:

```ts
const r = importRviz(parse(text));
viewer.setFixedFrame(r.fixedFrame ?? "map");
if (r.view) viewer.setView(r.view);
for (const d of r.displays) if (d.enabled) viewer.addDisplay(d.type, d.options);
for (const w of r.warnings) console.warn(w);   // what has no counterpart
```

It never throws. `r.tools`, `r.images`, `r.panels` (Nav2 panels) and `r.nav2Tools` list the rest; the class table is in
[apps/viz/README.md](../apps/viz/README.md#save-load-and-import).

## Theme from design tokens

A project keeps one generated `tokens.css`: custom properties on `:root` for the roles `canvas`, `surface`, `ink`, `quiet`,
`line`, `accent`, `accent-soft`, `good`, `good-soft`, `warn`, `warn-soft`, `bad`, `bad-soft`, `font-body`, `font-mono`,
`font-display` and `radius` (plus the project's own), with the dark values under `@media (prefers-color-scheme: dark)` for
`:root:not([data-theme="light"])` and under `:root[data-theme="dark"]`. HTML uses `var(--surface)`; the 3D scene takes the same
values through `tokenColor`, and `watchTheme` re-applies them when the theme changes.

```ts
import "./tokens.css";
import { createViewer, tokenColor, watchTheme } from "zenoh-ros-web/viz";

const canvas = document.querySelector("canvas")!;
const viewer = await createViewer({ canvas, url: "ws://127.0.0.1:7492", background: null });   // the page's CSS shows through
const plan = viewer.addDisplay("path", { topic: "/plan" });
watchTheme(() => plan.setOptions({ color: tokenColor("accent") }));   // runs now, then on every theme change
```

- `tokenColor(name, element?)` returns the colour of `--name` (with or without the dashes) as `0xRRGGBB`, the form of every colour
  option. Hex, `rgb()`, `hsl()`, names, `var()` chains, `light-dark()` and `color-mix()` all work; use opaque colours, since
  alpha is dropped. It throws an error naming the token when the property is not set or is not a colour.
- `watchTheme(listener)` calls the listener now and when `prefers-color-scheme` or the `data-theme`, `class` or `style` attribute
  of the root element changes; the returned function stops it. The listener must not change those attributes itself.
- A viewer's `background` is read once, when it is created. To follow the theme, pass `background: null` (a transparent canvas) and
  give the canvas's parent a CSS `background: var(--canvas)`.
- The Nav2 panels are plain HTML with `nav2-*` classes (`nav2-panel`, `nav2-tab`, `nav2-button`, `nav2-field`, `nav2-value`, ...),
  so the tokens style them:

```css
.nav2-panel { background: var(--surface); color: var(--ink); font: 13px/1.4 var(--font-body); border-radius: var(--radius); }
.nav2-button, .nav2-field { background: var(--surface); color: var(--ink); border: 1px solid var(--line); border-radius: var(--radius); }
.nav2-button:hover:not(:disabled) { background: var(--accent-soft); }
.nav2-tab[aria-selected="true"] { border-bottom: 2px solid var(--accent); }
.nav2-label, .nav2-hint { color: var(--quiet); }
.nav2-value[data-tone="ok"] { color: var(--good); }
.nav2-value[data-tone="error"] { color: var(--bad); }
```

- The context menu of interactive markers follows the tokens when the root defines `--surface` and `--ink`: `surface`, `ink`,
  `line`, `accent-soft` (hover), `quiet` (heading, disabled entries), `font-body` and `radius`. Without both it keeps its fixed look.

`examples/dashboards/fleet` is the worked example: `src/tokens.css`, `src/theme.ts`, and a theme switch that sets `data-theme`.

## Nav2 panels and tools

`zenoh-ros-web/nav2` has the nav2_rviz_plugins panels on the `ros` layer only. Each is a model (state, calls, `snapshot()`,
`onChange`) and an unstyled plain-DOM view (`nav2-*` classes, `data-action` buttons, `data-field` inputs); use the models with
your own views if you like.

```ts
import { createNav2Panel, createDockingPanel, Nav2Navigator, DockingController, SelectorModel, RouteToolModel } from "zenoh-ros-web/nav2";

const navigator = new Nav2Navigator(node, { robotPose: async (frame) => null });
navigator.start();
document.querySelector("#nav2")!.append(createNav2Panel(navigator).element);

const docking = new DockingController(node);
docking.start();
document.querySelector("#docking")!.append(createDockingPanel(docking).element);
```

Every nav2_msgs definition (except FollowGPSWaypoints) and `std_srvs/srv/Trigger` is bundled as `NAV2_DEFINITIONS`;
`registerNav2Definitions(node)` registers them, so `node.createActionClient("/navigate_to_pose", "nav2_msgs/action/NavigateToPose")`
needs no `.action` file.

| Block | RViz plugin | What it does |
|---|---|---|
| `Nav2Navigator`, `createNav2Panel` | Navigation 2 | startup, reset, pause and resume through the lifecycle managers; NavigateToPose; waypoint mode with FollowWaypoints (loops) or NavigateThroughPoses; behaviour tree; cancel; waypoint YAML save and load; goal status and feedback |
| `DockingController`, `createDockingPanel` | Docking | DockRobot by id or pose and type, UndockRobot, dock types from `dock_plugins`, cancel, feedback |
| `SelectorModel`, `createSelectorPanel` | Selector | controller, planner, goal checker, smoother, progress checker and path handler selection |
| `CostmapCostClient`, `formatCosts` | Costmap Cost tool | the local and global costmap cost of a clicked point |
| `RouteToolModel`, `RouteGraph`, `createRouteToolPanel` | Route Tool | a nav2_route GeoJSON graph: load, edit, save, drawn on `/route_graph` |
| `particle-cloud` display (`/viz`) | ParticleCloud | the particles, sized by weight |

RViz's Nav2 Goal tool is `setTool({ type: "goal-pose", publish: false })` with its events passed to
`navigator.addGoal({ frameId, x, y, yaw })`. `navigatorControls(state)`, `dockingControls(state)`, `navigationFeedbackRows`,
`dockFeedbackRows` and `goalStatusText` give the buttons and text per state.
