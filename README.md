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
  <img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/hero.webp" width="100%" alt="A robot arm plugging a cable into a server card, with its three wrist cameras, beside a mobile robot crossing a warehouse with its map, costmaps, plan, scan, RGB-D cloud, camera and depth">
</p>

<p align="center">
  <a href="examples/dashboards/README.md#fleet"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/gallery/fleet.webp" width="100%" alt="Fleet dashboard: a tilted warehouse map with eight robots, the one that is lost in red, its laser scan and plan in blue, and nine minutes of every robot's states below"></a>
  <br><b>Fleet.</b> Which robot needs a person, who waits behind it, and the button that fixes it
</p>

<p align="center">
  <a href="examples/dashboards/README.md#workcell"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/gallery/workcell.webp" width="100%" alt="Workcell dashboard: a Panda arm with its live ghost, insertion force, joint torques and a tape of past cycles"></a>
  <br><b>Workcell.</b> Scrub back through time to see why a cycle failed
</p>

<p align="center">
  <a href="examples/dashboards/README.md#stringline"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/gallery/stringline.webp" width="100%" alt="Stringline dashboard: sensor frames drawn as strings from the camera to the wheels, with the age of the data at each node"></a>
  <br><b>Stringline.</b> How old the wheels' data is, and which node made it old
</p>

<p align="center">Three <a href="examples/dashboards/README.md">example dashboards</a> with simulated robots: <code>pixi run -e viz examples/dashboards/run.sh fleet</code></p>

- 🔌 **No bridge.** The page speaks Zenoh to the stock `rmw_zenohd` over WebSocket: topics, services, actions and
  the graph, in the same CDR bytes ROS nodes exchange.
- 🧭 **RViz displays as blocks.** 30 of RViz 2's 32 default displays, including interactive markers,
  plus the Nav2 panels; each works alone in any UI framework ([React example](examples/react/README.md)).
  The only runtime dependency is three.js.
- 🤖 **Agent-ready.** [AGENTS.md](AGENTS.md), [skills](skills/README.md), [llms.txt](llms.txt) and TSDoc on every
  export: a coding agent builds your visualizer or dashboard from this repository alone.

## Try it in 30 seconds

```bash
git clone https://github.com/Yadunund/zenoh-ros-web && cd zenoh-ros-web
pixi run -e viz viz-install    # builds the library and the visualizer
pixi run -e viz viz-sim        # a router with a WebSocket endpoint and a Nav2 simulation
pixi run -e viz viz-app        # http://127.0.0.1:8080/?config=nav2
```

[pixi](https://pixi.sh) brings ROS 2 and Node; nothing is installed system-wide. In your own app:

```ts
import { createViewer } from "zenoh-ros-web/viz";   // npm install github:Yadunund/zenoh-ros-web

const viewer = await createViewer({ canvas, url: "ws://127.0.0.1:7582", fixedFrame: "map" });
viewer.addDisplay("map", { topic: "/map" });
viewer.addDisplay("robot-model", {});
```

Port 7582 is the `viz-sim` router: a stock `rmw_zenohd` with a `ws/` listen endpoint ([Usage](docs/usage.md)).

## Build your own UI

Pick the blocks you need; each works alone, in plain TypeScript or any UI framework.

| Block | Import | For |
|---|---|---|
| Nodes, topics, services, actions, the ROS graph | `zenoh-ros-web/ros` | dashboards, teleop, buttons, topic pickers |
| 3D viewer and the [displays below](#supported-message-types) | `zenoh-ros-web/viz` | custom visualizers, picking, `.rviz` import |
| Image and scalar panels | `zenoh-ros-web/viz` | camera feeds and readouts beside or without the 3D view |
| Tools: pose estimate, goal, publish point, select, measure | `zenoh-ros-web/viz` | operator input by mouse or touch |
| Nav2 panels: Navigation 2, waypoints, Docking, Selector, Route Tool | `zenoh-ros-web/nav2` | operator pages for Nav2 robots |
| TF buffer, no three.js | `zenoh-ros-web/viz/tf` | frame math in any UI |
| Your own messages, displays, panels and tools | runtime `.msg` definitions, registries | extending without forking |

Style the page and the 3D scene from one `tokens.css` (CSS custom properties, light and dark): `var(--surface)` in HTML,
`tokenColor("accent")` in display options, `watchTheme` to re-apply them when the theme changes ([usage](docs/usage.md#theme-from-design-tokens)).

```ts
const plan = viewer.addDisplay("path", { topic: "/plan" });
watchTheme(() => plan.setOptions({ color: tokenColor("accent") }));
```

Start from [`apps/viz`](apps/viz/README.md) (a full visualizer, one JSON file per robot) or
[`examples/dashboards`](examples/dashboards/README.md) (three operator pages with simulated robots) or
[`examples/react`](examples/react/README.md) (the viewer in React). Or ask a coding agent: *"Build a React dashboard for my robot:
battery from `/battery_state`, the camera on `/camera/image_raw/compressed`, a top-down map with the plan, and buttons that
call `/dock` and `/undock`."*

## Scenes

<table>
  <tr>
    <td align="center"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/gallery/frustums.png" width="420" alt="Wrist cameras as frustums"><br>Three wrist cameras as frustums with their live images</td>
    <td align="center"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/gallery/cloudscan.png" width="420" alt="RGB-D cloud and laser scan"><br>RGB-D cloud and laser scan over the map</td>
  </tr>
  <tr>
    <td align="center"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/gallery/plan.png" width="420" alt="Plan and sampled trajectories"><br>Plan, local costmap and the controller's sampled trajectories</td>
    <td align="center"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/gallery/app.png" width="420" alt="The visualizer with the Nav2 panels"><br>The included visualizer with the Nav2 panels</td>
  </tr>
</table>

## Supported message types

**30 of RViz 2's 32 default displays drawn, plus compressed clouds and depth, IMU, AMCL particles and a text log.**

<table>
  <tr><td colspan="2" align="center"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/types/image.webp" width="100%" alt="Images"><br><b>Images</b> · <code>Image</code>, <code>CompressedImage</code>: any number of cameras</td></tr>
  <tr>
    <td align="center" width="50%"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/types/robot-model.webp" width="420" alt="Robot model"><br><b>Robot model</b> · <code>robot_description</code> + <code>/tf</code></td>
    <td align="center" width="50%"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/types/tf.webp" width="420" alt="TF"><br><b>TF</b> · <code>TFMessage</code>: frames, names, parent links</td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/types/depth-image.webp" width="420" alt="Depth"><br><b>Depth</b> · <code>Image</code> 32FC1 or 16UC1, colour-mapped</td>
    <td align="center" width="50%"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/types/camera.webp" width="420" alt="Camera"><br><b>Camera</b> · <code>CameraInfo</code>: the image on its frustum</td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/types/point-cloud.webp" width="420" alt="Point cloud"><br><b>Point cloud</b> · <code>PointCloud2</code>, packed <code>rgb</code> or any field</td>
    <td align="center" width="50%"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/types/laser-scan.webp" width="420" alt="Laser scan"><br><b>Laser scan</b> · <code>LaserScan</code> in the scan frame</td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/types/map.webp" width="420" alt="Maps and costmaps"><br><b>Maps and costmaps</b> · <code>OccupancyGrid</code>, stacked palettes</td>
    <td align="center" width="50%"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/types/poses.webp" width="420" alt="Paths and poses"><br><b>Paths and poses</b> · <code>Path</code>, <code>Odometry</code>, poses, covariance</td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/types/marker-array.webp" width="420" alt="Markers"><br><b>Markers</b> · <code>MarkerArray</code>: the controller's sampled trajectories</td>
    <td align="center" width="50%"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/types/marker-mesh.webp" width="420" alt="Mesh markers"><br><b>Mesh markers</b> · <code>MESH_RESOURCE</code> glTF, DAE, STL, OBJ; <code>LINE_STRIP</code></td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/types/wrench.webp" width="420" alt="Wrench"><br><b>Wrench</b> · <code>WrenchStamped</code> force and torque</td>
    <td align="center" width="50%">Every other RViz default display, and IMU, AMCL particles, compressed clouds and a text log: <a href="docs/usage.md#the-built-in-displays">Usage</a></td>
  </tr>
</table>

<details>
<summary>Every RViz default display, by category</summary>

| Category | RViz display | Message | zenoh-ros-web | Display |
|---|---|---|---|---|
| Points and clouds | DepthCloud | `sensor_msgs/Image (depth) + CameraInfo` | ❌ not drawn | |
| Points and clouds | PointCloud | `sensor_msgs/PointCloud` | ❌ not drawn | |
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
    <td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/app-nav2-drive.gif" height="320" alt="The visualizer: set the pose, send a goal, the robot drives the plan"></td>
    <td><img src="https://github.com/Yadunund/zenoh-ros-web/raw/media/app-phone.png" height="320" alt="The visualizer at phone width"></td>
  </tr>
  <tr>
    <td>

[`apps/viz`](apps/viz/README.md): an RViz-like page built only from the public exports, one JSON file per robot.

```bash
pixi run -e viz viz-install
pixi run -e viz viz-sim      # Nav2 simulation; `viz-sim arm` for an arm
pixi run -e viz viz-app      # http://127.0.0.1:8080/?config=nav2
```

</td>
    <td>Nav2, at phone width</td>
  </tr>
</table>

## Roadmap

- [ ] Published on npm (until then, install from GitHub)
- [ ] Service and action servers in the browser (clients exist)
- [ ] Video codecs (H.264 image streams)
- [ ] Large latched messages over a slow browser link (needs an upstream rmw_zenoh or zenoh-c option)

Details: [ROADMAP.md](ROADMAP.md).

## Documentation

[Usage](docs/usage.md) · [Architecture](docs/architecture.md) · [Principles](docs/principles.md) ·
[Performance against other viewers](docs/results.md) · [Benchmarks](docs/benchmarks.md) · [Agents](AGENTS.md) · [Skills](skills/README.md) ·
[Contributing](CONTRIBUTING.md) · API reference: `npm run docs`

Development: `pixi run install && pixi run install-hooks`, then `pixi run precommit` (typecheck, lint, tests, API docs).

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
