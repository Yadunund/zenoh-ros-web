# Dashboards

Three operator pages built from the public exports of `zenoh-ros-web`, in plain TypeScript. Each comes with a simulated robot: `rclpy`
nodes that publish standard ROS messages on `rmw_zenoh`. The pages join ROS directly; there is no bridge.

```bash
pixi run -e viz examples/dashboards/run.sh fleet        # or workcell, stringline; Ctrl-C stops everything
```

Then open http://127.0.0.1:5611/. The first run builds the library and installs the npm packages. One dashboard runs at a time: the
router listens on tcp 7611 and ws 7612. `?router=ws://host:port` picks another router and `?theme=dark` or `light` the theme.

The WebSocket link has no password and no encryption: anyone who reaches the port can read every topic and command the robot, so listen on
127.0.0.1 or on a network you trust. Stop, pause and hold are ordinary messages, not safety functions.

## Fleet

![Fleet dashboard](https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/gallery/fleet.webp)

**Which robot needs a person?** Eight mobile robots in a warehouse. The headline names the one to help and offers the button that does it;
the map shows who waits for whom; the board keeps each robot's last nine minutes.

- **Library blocks**: the viewer in main mode with `map`, `marker-array`, `path`, `laser-scan` and a `robot-model` per robot, TF, the goal
  and pose tools, picking, service clients.
- **Topics**: `/map`, `/tf`, `/diagnostics`, `/fleet/history`, `/warehouse/layout`, and per robot `odom`, `battery_state`, `plan`, `scan`,
  `amcl_pose`.
- **Cause trouble**: publish `std_msgs/String` on `/sim/cause`: `silent 5 25` (robot, seconds), `lost 3`, `low 2`, `blocked`, `wave B2 B3`.

## Workcell

![Workcell dashboard](https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/gallery/workcell.webp)

**Why was that cycle slow, or why did it fail?** A Panda arm that inserts parts. Drag the tape to go back in time: the robot, the force, the
torques and the phases all show that moment, beside what good cycles do.

- **Library blocks**: two `RobotModelDisplay`s fed from a buffer, the second one the ghost of the live robot; a camera that follows a TF
  frame; deep latched history; parameters and services.
- **Topics**: `/robot_description`, `/joint_states` (seven arm joints, then the gripper; publish it last in each sample), `/tool/wrench`,
  `/tool/pose`, `/workcell/part`, `/workcell/status`, and the latched `/workcell/cycles` and `/workcell/recordings`.
- **For another cell**, change `workcell/src/model.ts` (force limits, depths, fixtures) and the joint names in `workcell/src/scene.ts`.

## Stringline

![Stringline dashboard](https://github.com/Yadunund/zenoh-ros-web/raw/media/readme/gallery/stringline.webp)

**How old is the data the wheels act on, and which node made it old?** Topics are stations and every sensor frame is a string: its slope is
delay, and a string that stops is a frame some node skipped.

- **Library blocks**: the ROS graph, which gives the stations between a sensor and the wheels; raw subscriptions that read only the header
  stamp; parameter services. No 3D.
- **On your robot**: set the first and last topics in `stringline/src/config.ts`. Every message on the way starts with a `std_msgs/Header`,
  every node copies the `header.stamp` of the frame it worked on, and all publishers share one clock.
