<h1 align="center">zenoh-ros-web</h1>

<p align="center"><b>Build ROS 2 apps in the browser. No bridge.</b></p>

<p align="center">
  <a href="https://github.com/Yadunund/zenoh-ros-web/actions/workflows/ci.yml"><img src="https://github.com/Yadunund/zenoh-ros-web/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/ROS%202-rmw__zenoh-22314E" alt="ROS 2 rmw_zenoh">
  <img src="https://img.shields.io/badge/TypeScript-strict-3178C6" alt="TypeScript strict">
  <img src="https://img.shields.io/badge/three.js-0.187-000000" alt="three.js 0.187">
  <img src="https://img.shields.io/badge/agent-ready-8A2BE2" alt="Agent-ready">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="Apache-2.0"></a>
</p>

<p align="center">
  <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/app-nav2-drive.gif" width="800" alt="The included visualizer on a Nav2 simulation: set the pose, send a goal, the plan appears and the robot drives there">
</p>

- 🔌 **No bridge.** The page speaks Zenoh to the stock `rmw_zenohd` over WebSocket: topics, services, actions and
  the graph, in the same CDR bytes ROS nodes exchange.
- 🧭 **RViz displays as blocks.** 30 of RViz 2's 32 default displays, interactive markers and the Nav2 panels, each
  usable alone in vanilla TS, React, Vue or Svelte. The only runtime dependency is three.js.
- 🤖 **Agent-ready.** [AGENTS.md](AGENTS.md), [skills](skills/README.md), [llms.txt](llms.txt) and TSDoc on every
  export: a coding agent builds your visualizer or dashboard from this repository alone.

## Try it in 30 seconds

```sh
ZENOH_CONFIG_OVERRIDE='listen/endpoints=["tcp/127.0.0.1:7491","ws/127.0.0.1:7492"]' ros2 run rmw_zenoh_cpp rmw_zenohd
npm install zenoh-ros-web
```

```ts
import { createViewer } from "zenoh-ros-web/viz";

const viewer = await createViewer({ canvas: document.querySelector("canvas")!, url: "ws://127.0.0.1:7492", fixedFrame: "map" });
viewer.addDisplay("map", { topic: "/map" });
viewer.addDisplay("robot-model", {});
```

ROS nodes join with `ZENOH_CONFIG_OVERRIDE='connect/endpoints=["tcp/127.0.0.1:7491"]'`. Topics, services and
actions without the viewer: [Usage](docs/usage.md).

## Gallery

<table>
  <tr>
    <td align="center"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/nav2-panels.png" width="420" alt="Nav2 route graph, waypoints and panels"><br>Nav2 route graph, waypoints and the Nav2 panels</td>
    <td align="center"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/depth-image.webp" width="420" alt="Compressed depth"><br>compressedDepth, PNG and RVL depth, colour-mapped</td>
  </tr>
  <tr>
    <td align="center"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/interactive-markers.webp" width="420" alt="Interactive markers"><br>Interactive markers: move, rotate, buttons and menus</td>
    <td align="center"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/point-cloud-rgb.webp" width="420" alt="RGB point cloud"><br>An RGB point cloud, from the received buffer to the GPU</td>
  </tr>
</table>

## Build your own app

| App | Start from |
|---|---|
| A custom visualizer | `zenoh-ros-web/viz` and [`apps/viz`](apps/viz/README.md), configured by one JSON file |
| A dashboard | `zenoh-ros-web/ros` in your UI framework, the image and scalar panels: [`examples/react`](examples/react/README.md) |
| Teleop and mission control | publishers, service and action clients, the goal and pose tools |
| A Nav2 operator page | `zenoh-ros-web/nav2`: Navigation 2, waypoints, Docking, Selector, Route Tool |
| Your own types and displays | runtime `.msg` definitions, converters, displays, panels and tools, without forking |

Or ask a coding agent: *"Build a React dashboard for my robot: battery from `/battery_state`, the camera on
`/camera/image_raw/compressed`, a top-down map with the plan, and buttons that call `/dock` and `/undock`."*

## zenoh-ros-web vs bridges

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/Yadunund/zenoh-ros-web/raw/media/paint-latency-dark.svg">
    <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/paint-latency-light.svg" width="800" alt="Publish-to-pixels latency per arm">
  </picture>
</p>

| | foxglove_bridge + Lichtblick | rerun_ros_bridge + Rerun | zenoh-ros-web |
|---|---|---|---|
| Between ROS and the page | a bridge node | a bridge node | the stock `rmw_zenohd` |
| Publish to pixels, p50 / p99 | 47.8 / 90.4 ms | 52.4 / 79.2 ms | 23.2 / 39.1 ms |
| Page memory over 2 min | 551 → 1034 MB | 681 → 2024 MB | 360 → 366 MB |
| What you get | an app | a viewer | a library, and an app built from it |

640 x 480 image at 31 Hz, frame counter read off the screen; machine and commands in [results](docs/results.md).

## Supported message types

**30 of RViz 2's 32 default displays drawn, plus compressed clouds and depth, IMU, AMCL particles and a text log.**

<table>
  <tr><th>Category</th><th>ROS message</th><th>Drawn as</th><th></th></tr>
  <tr><td>Robot model</td><td><code>robot_description</code>, <code>JointState</code></td><td>URDF meshes posed by TF or joint states; effort rings</td><td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/robot-model.webp" width="360" alt="robot model"></td></tr>
  <tr><td>TF</td><td><code>TFMessage</code></td><td>frames as axes with names and parent lines</td><td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/tf.webp" width="360" alt="TF"></td></tr>
  <tr><td>Maps and costmaps</td><td><code>OccupancyGrid</code>, <code>OccupancyGridUpdate</code></td><td>one texture per grid, stacked layers, RViz's costmap palette</td><td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/map-layers.webp" width="360" alt="maps"></td></tr>
  <tr><td>Points and clouds</td><td><code>PointCloud2</code>, <code>CompressedPointCloud2</code></td><td>points by any field through a colormap, with decay</td><td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/point-cloud.webp" width="360" alt="point cloud"></td></tr>
  <tr><td>Laser and range</td><td><code>LaserScan</code>, <code>Range</code></td><td>points by intensity or range; the range cone</td><td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/laser-scan.webp" width="360" alt="laser scan"></td></tr>
  <tr><td>Images and camera</td><td><code>Image</code>, <code>CompressedImage</code>, <code>CameraInfo</code></td><td>any encoding, JPEG, PNG, compressedDepth; image on its frustum</td><td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/camera.webp" width="360" alt="camera"></td></tr>
  <tr><td>Paths and poses</td><td><code>Path</code>, <code>Odometry</code>, <code>PoseStamped</code>, <code>PoseArray</code>, <code>PoseWithCovarianceStamped</code>, <code>ParticleCloud</code></td><td>plan, trail, arrows, covariance ellipsoid, particles</td><td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/pose-covariance.webp" width="360" alt="poses"></td></tr>
  <tr><td>Markers</td><td><code>Marker</code>, <code>MarkerArray</code>, <code>InteractiveMarkerUpdate</code></td><td>every marker type in a few batched draws; interactive controls</td><td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/marker-array.webp" width="360" alt="markers"></td></tr>
  <tr><td>Sensors and vectors</td><td><code>Imu</code>, <code>WrenchStamped</code>, <code>TwistStamped</code>, <code>AccelStamped</code>, <code>PointStamped</code></td><td>axes, arrows and points at the sensor's frame</td><td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/wrench.webp" width="360" alt="vectors"></td></tr>
  <tr><td>Other</td><td><code>Temperature</code>, <code>Illuminance</code>, <code>FluidPressure</code>, <code>RelativeHumidity</code>, <code>String</code></td><td>values as labels; a scrolling text log</td><td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/types/scalars.webp" width="360" alt="scalars"></td></tr>
</table>

<details>
<summary>Every RViz default display, by category</summary>

| Category | RViz display | Message | zenoh-ros-web | Display |
|---|---|---|---|---|
| Points and clouds | DepthCloud | `sensor_msgs/Image (depth) + CameraInfo` | ❌ not yet | |
| Points and clouds | PointCloud | `sensor_msgs/PointCloud` | ❌ not yet | |
| Points and clouds | PointCloud2 | `sensor_msgs/PointCloud2` | ✅ drawn | `point-cloud` |
| Images and camera | Camera | `sensor_msgs/Image + CameraInfo` | ✅ drawn | `camera` |
| Images and camera | CameraInfo | `sensor_msgs/CameraInfo` | ✅ drawn | `camera` |
| Images and camera | Image | `sensor_msgs/Image, CompressedImage` | ✅ drawn | `image`, `compressed-image`, image panel |
| TF and poses | AccelStamped | `geometry_msgs/AccelStamped` | ✅ drawn | `accel` |
| TF and poses | Axes | a TF frame | ✅ drawn | `axes` |
| TF and poses | PointStamped | `geometry_msgs/PointStamped` | ✅ drawn | `point-stamped` |
| TF and poses | Polygon | `geometry_msgs/PolygonStamped` | ✅ drawn | `polygon` |
| TF and poses | Pose | `geometry_msgs/PoseStamped` | ✅ drawn | `pose` |
| TF and poses | PoseArray | `geometry_msgs/PoseArray` | ✅ drawn | `pose-array` |
| TF and poses | PoseWithCovariance | `geometry_msgs/PoseWithCovarianceStamped` | ✅ drawn | `pose-covariance` |
| TF and poses | TF | `tf2_msgs/TFMessage` | ✅ drawn | `tf` |
| TF and poses | TwistStamped | `geometry_msgs/TwistStamped` | ✅ drawn | `twist` |
| TF and poses | Wrench | `geometry_msgs/WrenchStamped` | ✅ drawn | `wrench` |
| Markers | InteractiveMarkers | `visualization_msgs/InteractiveMarkerUpdate` | ✅ drawn | `interactive-markers`, publishes feedback |
| Markers | Marker | `visualization_msgs/Marker` | ✅ drawn | `marker` |
| Markers | MarkerArray | `visualization_msgs/MarkerArray` | ✅ drawn | `marker-array` |
| Paths and odometry | Odometry | `nav_msgs/Odometry` | ✅ drawn | `odometry` |
| Paths and odometry | Path | `nav_msgs/Path` | ✅ drawn | `path` |
| Maps and costmaps | GridCells | `nav_msgs/GridCells` | ✅ drawn | `grid-cells` |
| Maps and costmaps | Map | `nav_msgs/OccupancyGrid` | ✅ drawn | `map` |
| Laser and range | LaserScan | `sensor_msgs/LaserScan` | ✅ drawn | `laser-scan` |
| Laser and range | Range | `sensor_msgs/Range` | ✅ drawn | `range` |
| Robot model | Effort | `sensor_msgs/JointState (effort)` | ✅ drawn | `effort` |
| Robot model | RobotModel | `robot_description` | ✅ drawn | `robot-model` |
| Sensor data | FluidPressure | `sensor_msgs/FluidPressure` | ✅ drawn | `fluid-pressure`, as a label |
| Sensor data | Illuminance | `sensor_msgs/Illuminance` | ✅ drawn | `illuminance`, as a label |
| Sensor data | RelativeHumidity | `sensor_msgs/RelativeHumidity` | ✅ drawn | `relative-humidity`, as a label |
| Sensor data | Temperature | `sensor_msgs/Temperature` | ✅ drawn | `temperature`, as a label |
| Other | Grid | none | ✅ drawn | `grid` |

</details>

Options and a clip of every display: [Usage](docs/usage.md#the-built-in-displays). Tools: 2D Pose Estimate, 2D Goal
Pose, Publish Point, Select, Measure; `.rviz` import.

## How it works

```mermaid
flowchart LR
  subgraph page[Browser page]
    viz["viz: viewer + displays<br/>(Worker or main thread)"] --> ros["ros: nodes, pub/sub,<br/>services, actions, graph"]
    ros --> cdr["cdr: codecs, type hashes"]
    ros --> zenoh["zenoh: Zenoh 1.x client"]
  end
  zenoh <-- "WebSocket" --> router[rmw_zenohd]
  router <-- "TCP" --> nodes["ROS 2 nodes<br/>(rmw_zenoh_cpp)"]
```

Each layer is a subpath export (`/cdr`, `/zenoh`, `/ros`, `/viz`, `/viz/tf`, `/nav2`) and depends only on the layers
below it. [Architecture](docs/architecture.md).

## The visualizer

<table>
  <tr>
    <td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/app-arm-drive.gif" height="320" alt="The visualizer on the Panda arm configuration"></td>
    <td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/app-phone.png" height="320" alt="The visualizer at phone width"></td>
  </tr>
  <tr>
    <td>

[`apps/viz`](apps/viz/README.md): an RViz-like page built only from the public exports, one JSON file per robot.

```bash
pixi run -e viz viz-install
pixi run -e viz viz-sim      # Nav2 simulation; `viz-sim arm` for the Panda
pixi run -e viz viz-app      # http://127.0.0.1:8080/?config=nav2
```

</td>
    <td>Nav2, at phone width</td>
  </tr>
</table>

## Roadmap

- [ ] DepthCloud and `sensor_msgs/PointCloud`
- [ ] Service and action servers in the browser (clients exist)
- [ ] Video codecs (H.264 image streams)
- [ ] Transports: a Foxglove WebSocket adapter, a zenoh-ts backend, WebTransport
- [ ] Large latched messages over a slow browser link (needs an upstream rmw_zenoh or zenoh-c option)

Details: [ROADMAP.md](ROADMAP.md).

## Documentation

[Usage](docs/usage.md) · [Architecture](docs/architecture.md) · [Principles](docs/principles.md) ·
[Benchmarks](docs/benchmarks.md) · [Results](docs/results.md) · [Agents](AGENTS.md) · [Skills](skills/README.md) ·
[Contributing](CONTRIBUTING.md) · API reference: `npm run docs`

Development: `pixi run install && pixi run install-hooks`, then `pixi run precommit` (typecheck, lint, tests, API docs).

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
