<div align="center">

# zenoh-ros-web

### Build ROS 2 apps in the browser. No bridge.

Custom visualizers, dashboards, teleop and robot UIs that join the ROS 2 graph directly over rmw_zenoh.<br>
Written for people and for coding agents.

[![ci](https://github.com/Yadunund/zenoh-ros-web/actions/workflows/ci.yml/badge.svg)](https://github.com/Yadunund/zenoh-ros-web/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![ROS 2](https://img.shields.io/badge/ROS%202-rmw__zenoh-22314E?logo=ros&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![three.js](https://img.shields.io/badge/three.js-WebGL-000000?logo=threedotjs&logoColor=white)
![displays](https://img.shields.io/badge/RViz%20displays-33-orange)
![agent ready](https://img.shields.io/badge/agent-ready-8A2BE2)

<img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/app-nav2-drive.gif" width="820" alt="The included visualizer on a Nav2 simulation: set the pose, send a goal, the plan appears and the robot drives there, then waypoint following">

<table>
  <tr>
    <td align="center"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/point-cloud.webp" width="200" alt="Point cloud"><br><sub>Point clouds</sub></td>
    <td align="center"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/robot-model.webp" width="200" alt="Robot model"><br><sub>URDF robots</sub></td>
    <td align="center"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/map-layers.webp" width="200" alt="Map and costmap layers"><br><sub>Maps and costmaps</sub></td>
    <td align="center"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/interactive-markers.webp" width="200" alt="Interactive markers"><br><sub>Interactive markers</sub></td>
  </tr>
</table>

**[Try it](#try-it-in-30-seconds) · [What you can build](#what-you-can-build) · [With an agent](#build-it-with-a-coding-agent) · [Displays](#every-rviz-display-in-the-browser) · [Usage](docs/usage.md) · [Benchmarks](docs/results.md)**

</div>

- 🔌 **No bridge.** The page speaks Zenoh to the stock `rmw_zenohd` over WebSocket: topics, services, actions and the
  graph, in the same CDR bytes ROS nodes exchange.
- 🧱 **Blocks, not an app.** Typed ROS API, 33 RViz display types, panels, tools and Nav2 panels. Each works alone, in
  vanilla TS, React, Vue or Svelte. The only runtime dependency is three.js.
- 🤖 **Agent-ready.** [AGENTS.md](AGENTS.md), [skills](skills/README.md), [llms.txt](llms.txt) and TSDoc on every
  export: an agent builds your robot UI from this repository alone.
- ⚡ **Fast.** Lower publish-to-pixels latency than foxglove_bridge + Lichtblick and rerun_ros_bridge + Rerun
  ([results](docs/results.md)).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/Yadunund/zenoh-ros-web/raw/media/paint-latency-dark.svg">
    <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/paint-latency-light.svg" width="820" alt="Publish-to-pixels latency per arm: zenoh-ros-web on the main thread and in a Worker, the Zenoh REST plugin, Lichtblick with foxglove_bridge, and Rerun with rerun_ros_bridge">
  </picture>
</p>

## Try it in 30 seconds

Give the stock router a WebSocket endpoint, then draw:

```sh
ZENOH_CONFIG_OVERRIDE='listen/endpoints=["tcp/127.0.0.1:7491","ws/127.0.0.1:7492"]' ros2 run rmw_zenoh_cpp rmw_zenohd
npm install zenoh-ros-web
```

```ts
import { createViewer } from "zenoh-ros-web/viz";

const viewer = await createViewer({ canvas: document.querySelector("canvas")!, url: "ws://127.0.0.1:7492", fixedFrame: "map" });
viewer.addDisplay("map", { topic: "/map" });
viewer.addDisplay("laser-scan", { topic: "/scan" });
viewer.addDisplay("robot-model", {});
```

ROS nodes join with `RMW_IMPLEMENTATION=rmw_zenoh_cpp ZENOH_CONFIG_OVERRIDE='connect/endpoints=["tcp/127.0.0.1:7491"]'`.

<details>
<summary><b>Publish, subscribe, call services and actions</b></summary>

```ts
import { Session } from "zenoh-ros-web/zenoh";
import { createNode, QoS } from "zenoh-ros-web/ros";

const node = createNode(await Session.open("ws://127.0.0.1:7492"), { name: "web_ui" });

// Message types are inferred for the bundled interfaces.
node.createSubscription("/scan", "sensor_msgs/msg/LaserScan", (scan) => console.log(scan.ranges.length));
node.createSubscription("/map", "nav_msgs/msg/OccupancyGrid", (map) => console.log(map.info.width), { qos: QoS.transientLocal });
node.createPublisher("/cmd_vel", "geometry_msgs/msg/Twist").publish({ linear: { x: 0.2 } });

const { sum } = await node.createClient("/add_two_ints", "example_interfaces/srv/AddTwoInts").call({ a: 2, b: 3 });
const goal = await node.createActionClient("/fibonacci", "example_interfaces/action/Fibonacci")
  .sendGoal({ order: 10 }, { onFeedback: (f) => console.log(f.sequence) });
console.log((await goal.result).result);
```

</details>

## What you can build

| App | Use | Start from |
|---|---|---|
| A custom visualizer | `zenoh-ros-web/viz`: the viewer, any of the displays below, tools, picking, `.rviz` import | [`apps/viz`](apps/viz/README.md), configured by one JSON file |
| A dashboard | `zenoh-ros-web/ros` subscriptions in your UI framework, the image and scalar panels, the graph for topic pickers | [`examples/react`](examples/react/README.md) |
| Teleop and mission control | publishers, service and action clients, the goal and pose tools | `apps/viz` buttons call services and send action goals |
| A Nav2 operator page | `zenoh-ros-web/nav2`: Navigation 2, waypoints, Docking, Selector, Route Tool | the `nav2` configuration of `apps/viz` |
| Your own message types and displays | runtime `.msg` definitions, converters, displays, panels and tools, without forking | [skills](skills/README.md) |

## Build it with a coding agent

Point your agent at this repository and ask for the app:

> *"Build a React dashboard for my robot: battery from `/battery_state`, the camera on `/camera/image_raw/compressed`,
> a top-down map with the robot and its plan, and buttons that call `/dock` and `/undock`."*

The agent finds what it needs here: [AGENTS.md](AGENTS.md) routes it to the right [skill](skills/README.md)
(`use-zenoh-ros-web` to build an app, `add-converter` for a new display, `add-message-definitions` for your interfaces),
[llms.txt](llms.txt) indexes the docs, and the generated API reference (`npm run docs`) documents every export.

## Every RViz display, in the browser

Add one with `viewer.addDisplay(type, options)`; options in [docs/usage.md](docs/usage.md#the-built-in-displays). Each clip is the
library drawing live ROS 2 topics.

### Frames and the ground

| | Display | Draws | Messages |
|:---:|---|---|---|
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/grid-axes.webp" width="280" alt="Grid and axes"> | **Grid and axes**<br>`grid`, `axes` | A ground grid of any cell size and count, and RGB axes at any frame. | none; axes sit at a TF frame |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/tf.webp" width="280" alt="TF"> | **TF**<br>`tf` | Every frame as axes with its name and a line to its parent; filter by frame. | `tf2_msgs/TFMessage` on `/tf`, `/tf_static` |

### Maps and costmaps

| | Display | Draws | Messages |
|:---:|---|---|---|
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/map.webp" width="280" alt="Map"> | **Map**<br>`map` | An occupancy grid as one texture uploaded from the received bytes; updates re-upload only the rows they touch. | `nav_msgs/OccupancyGrid`, `map_msgs/OccupancyGridUpdate` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/costmap.webp" width="280" alt="Costmap"> | **Costmap**<br>`map` | RViz's costmap palette over the map, or any colormap or 256-entry table. | `nav_msgs/OccupancyGrid`, `map_msgs/OccupancyGridUpdate` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/map-layers.webp" width="280" alt="Stacked layers"> | **Stacked layers**<br>`map` | Coplanar grids ordered by `layer`, lifted by `z`, each with its own alpha. | `nav_msgs/OccupancyGrid` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/grid-cells.webp" width="280" alt="Grid cells"> | **Grid cells**<br>`grid-cells` | Cells as one instanced batch. | `nav_msgs/GridCells` |

### Point clouds and scans

| | Display | Draws | Messages |
|:---:|---|---|---|
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/point-cloud.webp" width="280" alt="Point cloud"> | **Point cloud**<br>`point-cloud` | Coloured by any field, axis or intensity through a colormap; straight from the received buffer to the GPU, with decay and a point budget. | `sensor_msgs/PointCloud2` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/point-cloud-rgb.webp" width="280" alt="RGB cloud"> | **RGB cloud**<br>`point-cloud` | Packed `rgb`/`rgba` fields, points sized in pixels or metres. | `sensor_msgs/PointCloud2` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/point-cloud-compressed.webp" width="280" alt="Compressed cloud"> | **Compressed cloud**<br>`point-cloud` | point_cloud_transport's draco, zstd and zlib, decoded in the page by bundled WebAssembly. | `point_cloud_interfaces/CompressedPointCloud2` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/laser-scan.webp" width="280" alt="Laser scan"> | **Laser scan**<br>`laser-scan` | Flat, by intensity or by range through a colormap; decay keeps past scans where they were seen. | `sensor_msgs/LaserScan` |

### Paths, poses and estimates

| | Display | Draws | Messages |
|:---:|---|---|---|
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/path.webp" width="280" alt="Path"> | **Path**<br>`path` | A plan as a line of any width. | `nav_msgs/Path` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/pose.webp" width="280" alt="Pose"> | **Pose**<br>`pose` | An arrow or axes. | `geometry_msgs/PoseStamped` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/pose-array.webp" width="280" alt="Pose array"> | **Pose array**<br>`pose-array` | Thousands of arrows in one draw. | `geometry_msgs/PoseArray` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/particle-cloud.webp" width="280" alt="Particle cloud"> | **Particle cloud**<br>`particle-cloud` | Nav2's AMCL particles, arrow length by weight. | `nav2_msgs/ParticleCloud` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/pose-covariance.webp" width="280" alt="Pose with covariance"> | **Pose with covariance**<br>`pose-covariance` | The pose with its covariance ellipsoid. | `geometry_msgs/PoseWithCovarianceStamped` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/odometry.webp" width="280" alt="Odometry"> | **Odometry**<br>`odometry` | A trail of poses kept by distance and angle, with the covariance ellipsoid. | `nav_msgs/Odometry` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/polygon.webp" width="280" alt="Polygon"> | **Polygon**<br>`polygon` | A footprint or any polygon. | `geometry_msgs/PolygonStamped` |

### Markers

| | Display | Draws | Messages |
|:---:|---|---|---|
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/marker.webp" width="280" alt="Marker"> | **Marker**<br>`marker` | Every marker type, lifetimes and frame locking. | `visualization_msgs/Marker` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/marker-array.webp" width="280" alt="Marker array"> | **Marker array**<br>`marker-array` | Lines, shapes, meshes and text in a few batched draws; labels from a signed-distance atlas stay sharp up close. | `visualization_msgs/MarkerArray` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/interactive-markers.webp" width="280" alt="Interactive markers"> | **Interactive markers**<br>`interactive-markers` | Every control: move and rotate on axes and planes, 6-DOF, buttons and right-click menus, by mouse or touch. | `visualization_msgs/InteractiveMarkerUpdate`, `InteractiveMarkerFeedback` |

### Robots

| | Display | Draws | Messages |
|:---:|---|---|---|
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/robot-model.webp" width="280" alt="Robot model"> | **Robot model**<br>`robot-model` | URDF with STL, DAE, OBJ and glTF meshes, posed from TF or from joint states. | `std_msgs/String` (`/robot_description`), `sensor_msgs/JointState` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/effort.webp" width="280" alt="Joint effort"> | **Joint effort**<br>`effort` | Effort as rings around each joint axis. | `sensor_msgs/JointState` |

### Cameras and images

| | Display | Draws | Messages |
|:---:|---|---|---|
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/camera.webp" width="280" alt="Camera"> | **Camera**<br>`camera` | The image on its frustum, from the camera info's projection. | `sensor_msgs/Image` or `CompressedImage`, `sensor_msgs/CameraInfo` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/image.webp" width="280" alt="Image"> | **Image**<br>`image` | Any encoding, uploaded as received; depth and mono through a colormap. | `sensor_msgs/Image` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/compressed-image.webp" width="280" alt="Compressed image"> | **Compressed image**<br>`compressed-image` | JPEG decoded off the main thread by WebCodecs, PNG including 16-bit. | `sensor_msgs/CompressedImage` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/depth-image.webp" width="280" alt="Compressed depth"> | **Compressed depth**<br>`compressed-image` | image_transport's compressedDepth, PNG and RVL, colour-mapped. | `sensor_msgs/CompressedImage` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/image-panel.webp" width="280" alt="Image panel"> | **Image panel**<br>`addPanel` | A 2D panel on its own canvas, outside the 3D view. | `sensor_msgs/Image`, `CompressedImage` |

### Sensors and vectors

| | Display | Draws | Messages |
|:---:|---|---|---|
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/imu.webp" width="280" alt="IMU"> | **IMU**<br>`imu` | Orientation axes and the acceleration vector. | `sensor_msgs/Imu` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/wrench.webp" width="280" alt="Wrench"> | **Wrench**<br>`wrench` | Force and torque arrows. | `geometry_msgs/WrenchStamped` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/twist.webp" width="280" alt="Twist"> | **Twist**<br>`twist` | Linear and angular velocity arrows. | `geometry_msgs/TwistStamped` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/accel.webp" width="280" alt="Accel"> | **Accel**<br>`accel` | Linear and angular acceleration arrows. | `geometry_msgs/AccelStamped` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/range.webp" width="280" alt="Range"> | **Range**<br>`range` | The sensor's cone out to the measured range. | `sensor_msgs/Range` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/point-stamped.webp" width="280" alt="Point"> | **Point**<br>`point-stamped` | A sphere at the point. | `geometry_msgs/PointStamped` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/scalars.webp" width="280" alt="Scalar readings"> | **Scalar readings**<br>`temperature`, `illuminance`, `fluid-pressure`, `relative-humidity` | The value as a label at the sensor's frame. | `sensor_msgs/Temperature`, `Illuminance`, `FluidPressure`, `RelativeHumidity` |
| <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/text-log.webp" width="280" alt="Text log"> | **Text log**<br>`text-log` | Messages as a scrolling overlay in a corner of the view. | `std_msgs/String` |

### Tools and panels

| Tools | Nav2 panels (`zenoh-ros-web/nav2`) | Also |
|---|---|---|
| 2D Pose Estimate, 2D Goal Pose, Publish Point, Select, Measure; mouse and touch | Navigation 2 with waypoints, Docking, Selector, Route Tool, Costmap Cost | `.rviz` import; your own messages, displays, panels and tools without forking |

<p align="center">
  <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/nav2-panels.png" width="820" alt="The visualizer with the Nav2 route graph, waypoints and panels">
</p>

## The visualizer

[`apps/viz`](apps/viz/README.md) is an RViz-like page built only from the public exports and configured per robot by one
JSON file. Nav2 and Panda arm configurations ship with simulations to run them against.

<table align="center"><tr>
<td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/app-arm-drive.gif" height="360" alt="The visualizer on the Panda arm configuration"></td>
<td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/app-phone.png" height="360" alt="The visualizer at phone width"></td>
</tr><tr>
<td align="center">Panda arm configuration</td>
<td align="center">Nav2, at phone width</td>
</tr></table>

## How it works

```mermaid
flowchart LR
  subgraph page[Browser page]
    viz["viz: viewer + displays<br/>(Worker or main thread)"] --> ros["ros: nodes, pub/sub,<br/>services, actions, graph"]
    ros --> cdr["cdr: codecs,<br/>type hashes"]
    ros --> zenoh["zenoh: Zenoh 1.x client"]
  end
  zenoh <-- "WebSocket" --> router[rmw_zenohd]
  router <-- "TCP" --> nodes["ROS 2 nodes<br/>(rmw_zenoh_cpp)"]
```

Each layer is a subpath export (`zenoh-ros-web/cdr`, `/zenoh`, `/ros`, `/viz`, `/viz/tf`, `/nav2`) and depends only on
the layers below it. Design: [docs/architecture.md](docs/architecture.md), [docs/principles.md](docs/principles.md).

## Documentation

| | |
|---|---|
| [docs/usage.md](docs/usage.md) | every layer, with examples |
| [AGENTS.md](AGENTS.md), [skills/](skills/README.md), [llms.txt](llms.txt) | for coding agents |
| `npm run docs` | the API reference, from the TSDoc of every export |
| [docs/architecture.md](docs/architecture.md) | the design and the repository map |
| [docs/benchmarks.md](docs/benchmarks.md), [docs/results.md](docs/results.md) | the harness and the measured numbers |
| [ROADMAP.md](ROADMAP.md), [CONTRIBUTING.md](CONTRIBUTING.md) | what is not built yet, how to contribute |

## Development

```sh
pixi run install && pixi run install-hooks
pixi run precommit        # typecheck, lint, tests, API docs
pixi run router           # a dev rmw_zenohd with a ws/ endpoint
```

The pixi environment (Node, ROS 2 Lyrical) is for development only; library users do not need it.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
