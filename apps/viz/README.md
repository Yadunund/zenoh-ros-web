# Visualizer

An RViz-like visualizer for ROS 2 over rmw_zenoh, built only from the public exports of `zenoh-ros-web`, in plain
TypeScript. One JSON file per robot names the router, fixed frame, displays, tools and buttons.

- TF and the robot model, placed by TF or by `/joint_states`.
- Any display on any topic, added, removed and toggled from a list, with a topic picker filled from the ROS graph.
- 2D Pose Estimate, 2D Goal Pose, Publish Point, Select and Measure.
- Save and load the configuration; import an RViz `.rviz` file.
- Buttons that call services or send action goals and show the result.
- The nav2_rviz_plugins panels and tools ("Nav2 panels"), an image panel, the connection status.

The viewer runs in a Worker by default (`?mode=main` keeps it on the main thread). The layout works from phone width up
and follows the system theme (`?theme=dark|light` overrides it).

## Run it

The `viz` pixi environment holds the Nav2 stack with `nav2_loopback_sim` (a simulation without physics), the Panda
description and `robot_state_publisher`. The app's own npm packages are in `apps/viz/package.json`.

```
pixi run -e viz viz-install        # npm packages and builds of the library and the app
pixi run -e viz viz-setup          # Chromium for the browser test
pixi run -e viz viz-sim            # the router and the Nav2 simulation (`viz-sim arm`: the Panda arm)
pixi run -e viz viz-app            # builds the app and serves http://127.0.0.1:8080/?config=nav2
```

`viz-sim` runs `sim/run.sh`: one router that listens on `tcp/127.0.0.1:7581` for ROS processes and `ws/127.0.0.1:7582` for
browsers (`VIZ_ROUTER_PORT` and `VIZ_ROUTER_WS_PORT` change them), and the simulation behind it. Every ROS process uses rmw_zenoh
with its default config; only the locators are overridden through `ZENOH_CONFIG_OVERRIDE`, which the script sets itself. The
Nav2 simulation starts without a robot pose: place it with the 2D Pose Estimate tool, then send goals with 2D Goal Pose or the Navigation 2 panel.

Query parameters of the page: `config` (a name in `configs/` or a URL, default `nav2`), `router` (overrides the
configuration's WebSocket endpoint), `mode` (`worker`, `main`, `auto`), `theme`.

## Tests

```
pixi run -e viz viz-check                  # typecheck, lint and unit tests of the app (they include the import of the `.rviz` files in `test/fixtures/rviz`)
pixi run -e viz viz-e2e                    # the Nav2 configuration against a simulation
pixi run -e viz viz-e2e --config arm       # the robot-arm configuration
pixi run -e viz viz-e2e --media DIR        # also keep pictures and a clip of the drive in DIR
```

`viz-e2e` starts the simulation on free ports, serves the built app, and drives headless Chromium (software WebGL; `--gpu` uses
the GPU). The Nav2 run waits for the map, TF and the robot, places the robot with the 2D Pose Estimate tool, sends a goal
with the 2D Goal Pose tool by pointer events on the canvas, and waits until TF puts the robot at the goal; it then presses a
service button and two action-goal buttons, toggles and adds displays and changes the fixed frame. It then drives the Nav2 panels: a typed
NavigateToPose goal with its feedback, a waypoint route placed with the Nav2 Goal tool and run as FollowWaypoints, the Costmap Cost tool on
a pillar, a choice in the Selector, a DockRobot goal by pose (the loopback simulation has no dock detection, so the docking server reports
why it stopped) and the Route Tool loading nav2_route's TurtleBot3 graph; last it checks a phone-width layout.
The arm run checks that the robot model loads and that its hand follows `/joint_states`. The task builds the app first.

## Configuration

`public/configs/<name>.json`. `nav2.json` and `arm.json` are the shipped ones.

| Key | Meaning |
|---|---|
| `title` | the name in the header |
| `router` | WebSocket endpoint of the router |
| `fixedFrame`, `frames` | the fixed frame, and frames the field offers |
| `view` | `mode` (`topdown` or `orbit`), `scale` (pixels per metre), `distance`, `yaw`, `pitch`, `target`, `controls` (`rerun`, the default, or `rviz`), `follow` (`{ "frame": "base_link" }` follows that frame from the start; the view card then has a Follow switch that a pan switches off) |
| `displays` | `{ type, label, options, enabled }` of each display; colours are written `"#rrggbb"`; a `colormap` or `scheme` is a name (`turbo`, `rerun-costmap`, ...), `{ "stops": [{ "t": 0, "color": "#ff0000" }] }` or `{ "lut": [...] }` of 1024 numbers (see docs/usage.md, "Colours, colormaps and palettes") |
| `tools` | which of `pose-estimate`, `goal-pose`, `publish-point`, `select`, `measure`, `nav2-goal`, `costmap-cost` to offer (default the first five) |
| `panels` | `{ type, label, options }` of each panel of nav2_rviz_plugins: `nav2`, `docking`, `selector`, `route-tool` (see "Nav2 panels") |
| `buttons` | `{ kind: "service", label, service, type, request }` or `{ kind: "action", label, action, type, goal }` |
| `image` | `{ topic, compressed, placement: "dock" or "center", fit }` |
| `interfaces` | types the buttons need that the library does not bundle |
| `packageUrls` | package name to the URL its files are served from, for the meshes of a robot model |

The display types and their options are those of the library ([docs/usage.md](../../docs/usage.md), "The built-in displays").
A button's request, goal and the replies use the field names of the interface; fields left out are zero.

### Save, load and import

**Save** downloads the current state as JSON (fixed frame, view, displays with their options, tools, buttons, image
panel). **Load** (a file picker, or a file dropped on the page) applies one; the router stays the connected one.
`window.__vizApp.exportConfig()` and `loadConfig(name, text)` do the same from script.

A `.rviz`, `.yaml` or `.yml` file is read as an RViz 2 file through the library's `importRviz` (the app adds the `yaml`
parser, ISC). It replaces the fixed frame, view, displays, tools, Nav2 panels and image panel; what has no counterpart is
listed as warnings.

| RViz | Becomes |
|---|---|
| Global Options: Fixed Frame | `fixedFrame` (a leading slash is dropped) |
| view `Orbit`, `XYOrbit` | `orbit` view: Distance, Yaw, Pitch, Focal Point; `controls` is `rviz` |
| view `TopDownOrtho` | `topdown` view: Scale (pixels per metre), Angle (the heading), X and Y as the focal point; `controls` is `rviz` |
| view Target Frame (not `<Fixed Frame>`) | `follow` of that frame |
| view `FPS`, `ThirdPersonFollower` | an `orbit` view, with a warning |
| `Grid` | `grid`: Cell Size, Plane Cell Count, Plane, Color, Alpha, Reference Frame (`frame`) |
| `Axes` | `axes`: Length, Alpha, Reference Frame |
| `TF` | `tf`: Show Axes, Show Names, Show Arrows (`showLinks`), Marker Scale (axes length and name size), the enabled Frames (`frames`) |
| `LaserScan` | `laser-scan`: Topic, Decay Time (`decay`), Style and Size (pixels, or metres with `sizeMetres`), Alpha, Color Transformer `Intensity` or `FlatColor` (`colorBy`, `color`), intensity bounds (`min`, `max`), Use rainbow off (a `colormap` between Min Color and Max Color) |
| `PointCloud2` | `point-cloud`: the same, plus Channel Name (`field`), Color Transformer `AxisColor` (`colorBy` `axis`, `axis`, value bounds) and `RGB8` (`rgb`) |
| `Map` | `map`: Topic, Update Topic (`updatesTopic`), Color Scheme (`scheme`: `map`, `costmap`, `raw`), Alpha, Draw Behind (`layer` -1, else 0) |
| `RobotModel` | `robot-model`: Description Topic, Alpha, Visual Enabled (`showModel`), TF Prefix (`tfPrefix`) |
| `Marker`, `MarkerArray` | `marker`, `marker-array`: Topic; a disabled namespace leaves `namespaces` listing the enabled ones |
| `InteractiveMarkers` | `interactive-markers`: Interactive Markers Namespace, Show Descriptions, Show Axes, Show Visual Aids, Enable Transparency |
| `Path` | `path`: Color, Alpha, Line Width (`width`), Pose Style Axes or Arrows (`poses`, `poseLength` from Length) |
| `Polygon` | `polygon`: Color, Alpha |
| `Pose`, `PoseArray` | `pose`, `pose-array`: Shape, Color, Alpha, length (Head Length plus Shaft Length, Arrow Length, Axes Length) |
| `nav2_rviz_plugins/ParticleCloud` | `particle-cloud`: Shape (`arrow-flat`, `arrow-3d`, `axes`), Color, Alpha, Min Arrow Length, Max Arrow Length |
| `PoseWithCovariance`, `Odometry` | `pose-covariance`, `odometry`: as a pose, plus the position Covariance (`covariance`, `covarianceColor`, `covarianceAlpha`, `covarianceScale`); Odometry also Keep, Position Tolerance, Angle Tolerance |
| `Camera` | `camera`: Image Topic, Overlay Alpha |
| `Image` | the image panel (`image`): the topic; the first one in the file |
| `Range` | `range`: Color, Alpha |
| `Wrench`, `Twist`, `Accel` | `wrench`, `twist`, `accel`: the two colours, the two arrow scales, Arrow Width, Alpha |
| `Imu` | `imu`: Axes scale, Acceleration colour, scale and alpha |
| `PointStamped`, `GridCells` | `point-stamped` (Radius), `grid-cells`: Color, Alpha |
| `Effort` | `effort`: Topic as `jointStatesTopic`, Alpha |
| `Temperature`, `Illuminance`, `FluidPressure`, `RelativeHumidity` | the scalar displays: Topic |
| `rviz_common/Group` | its displays, in order; a disabled group disables them |
| tools SetInitialPose, SetGoal, PublishPoint, Select, Measure | `tools`: `pose-estimate`, `goal-pose`, `publish-point`, `select`, `measure` |
| tool `nav2_rviz_plugins/GoalTool` | `nav2-goal` when the file has the Navigation 2 panel, else `goal-pose` |
| tool `nav2_rviz_plugins/CostmapCostTool` | `costmap-cost` |
| panels `nav2_rviz_plugins/Navigation 2`, `Docking`, `Selector`, `Route Tool` | `panels`: `nav2`, `docking`, `selector`, `route-tool`, with the panel's name as `label` |

Every topic becomes a global name (`scan` is `/scan`) and every colour a number. The topic's QoS, history and filter settings are not read: a display chooses its own QoS.
Not supported, and reported where the file has them: the display classes `PointCloud` (version 1), `DepthCloud`, `Image` beyond the first, and any plugin class not in the table; Color
Transformer `AxisColor` of a laser scan, and `Invert Rainbow`; a grid or path offset; the binary representation of a map; collision geometry and robot descriptions from a file; an orientation covariance; the views of the
`FPS` and `ThirdPersonFollower` kinds beyond an orbit view; the tool classes not in the table. RViz's own panels, window geometry, background colour and frame rate are not read.

### Nav2 panels

The `panels` of a configuration are cards in the side column, built from `zenoh-ros-web/nav2` on the app's node:

| `type` | RViz panel | `options` |
|---|---|---|
| `nav2` | Navigation 2 | `lifecycleManagers` (default `["lifecycle_manager_nav2"]`), `baseFrame` (the robot frame "Store initial_pose" looks up in TF, default `base_footprint`) |
| `docking` | Docking | `server` (the node whose `dock_plugins` lists the dock types, default `docking_server`) |
| `selector` | Selector | none |
| `route-tool` | Route Tool | `topic` (default `route_graph`) |

The Navigation 2 card: Startup / Reset and Pause / Resume drive the lifecycle manager; the NavigateToPose tab sends a typed goal; the
waypoint mode button collects poses (from the **Nav2 Goal** tool or Add Pose, editable in the list, saved and loaded as the panel's YAML file)
and Start Waypoint Following runs FollowWaypoints with the loop count (Pause Waypoint Following and resume), or Start NavigateThroughPoses
runs them as one goal; the behaviour tree field applies to both navigators. The status lines show the lifecycle state and the latest goal
status; the feedback rows follow any goal of the two navigators. The **Nav2 Goal** tool is the goal tool that hands its pose to this card:
outside waypoint mode the card sends it as NavigateToPose, in waypoint mode it adds it. The waypoints are drawn by a `marker-array` display on
`/waypoints`, and the route graph by one on `/route_graph`. The **Costmap Cost** tool asks both costmaps for the cost of the clicked point and
shows it in the Tool card; one click, and the camera takes over again, as RViz's tool with "Single click". The `particle-cloud` display draws
`/particle_cloud` (AMCL's); the loopback simulation runs no AMCL, so it stays empty there.

### Types of an application

The library bundles the standard interfaces and nav2_msgs. A button on another interface of an application names it in `interfaces`
(`my_msgs/action/Dock`) and the app registers its definition at start from
`public/interfaces/<package>/<kind>/<Name>.<kind>` (`kind` is `msg`, `srv` or `action`). Add a robot's interfaces by adding the
files and the names. Displays draw the standard types.

### Robot meshes

A robot model's `package://` meshes are fetched over HTTP. `serve.ts` serves the `share/` directory of the active ROS
installation as `/share/`, and the configuration maps a package to it:
`"packageUrls": { "moveit_resources_panda_description": "share/moveit_resources_panda_description" }`.

## Source

```
src/main.ts        query parameters, configuration, start
src/app.ts         layout, the viewer, the image panel, the probe `window.__vizApp` of the tests and the benchmark
src/config.ts      the configuration: types and validation
src/catalog.ts     the display types and the message types a topic must have for each
src/displays.ts    the display list (shown, hidden, topic)
src/buttons.ts     service calls and action goals
src/nav2.ts        the nav2_rviz_plugins panels as cards, the Nav2 Goal and Costmap Cost tools
src/connection.ts  the app's own session and node, with retry and status
src/rviz.ts        reading a file to load: JSON or `.rviz` (YAML), and an import's place in a configuration
src/ui.ts          the cards
sim/run.sh, sim/joint_source   the router and the simulations
e2e/               the browser test
```

The bundler is Vite, as for the benchmark pages (`grep -n 'from "vite"' ../../bench/src/pages.ts`); `vite.config.ts` is what the
benchmark's `app` arm builds too, with the library taken from the repository's sources
([docs/benchmarks.md](../../docs/benchmarks.md), "The app arm").
