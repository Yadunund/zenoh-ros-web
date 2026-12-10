#!/usr/bin/env bash
# Starts the project router and a ROS simulation behind it; one robot configuration per run:
#   run.sh nav2   the Nav2 stack on nav2_loopback_sim (no physics) with the TurtleBot3 map
#   run.sh arm    robot_state_publisher with the Panda description and sim/joint_source moving its joints
# Every ROS process runs on rmw_zenoh with its default config; only the locators are overridden.
# The router listens on a TCP locator for ROS processes and a WebSocket locator for browsers.
# Ports: VIZ_ROUTER_PORT (default 7581) and VIZ_ROUTER_WS_PORT (default 7582).
set -eu

config="${1:-nav2}"
tcp="${VIZ_ROUTER_PORT:-7581}"
ws="${VIZ_ROUTER_WS_PORT:-7582}"
here="$(cd "$(dirname "$0")" && pwd)"
pids=()

# Stops the processes in reverse start order, so the simulation leaves the router before the router goes.
stop() {
  trap - INT TERM EXIT
  for ((i = ${#pids[@]} - 1; i >= 0; i--)); do
    pid="${pids[$i]}"
    kill -INT "$pid" 2>/dev/null || continue
    for _ in $(seq 300); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
    kill -KILL "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
}
trap 'stop; exit 0' INT TERM
trap stop EXIT

export RMW_IMPLEMENTATION=rmw_zenoh_cpp
ZENOH_CONFIG_OVERRIDE="listen/endpoints=[\"tcp/127.0.0.1:${tcp}\",\"ws/127.0.0.1:${ws}\"]" \
  "${CONDA_PREFIX}/lib/rmw_zenoh_cpp/rmw_zenohd" &
pids+=($!)
for _ in $(seq 100); do
  (exec 3<>"/dev/tcp/127.0.0.1/${tcp}") 2>/dev/null && break
  sleep 0.1
done

export ZENOH_CONFIG_OVERRIDE="connect/endpoints=[\"tcp/127.0.0.1:${tcp}\"]"
case "$config" in
  nav2)
    ros2 launch nav2_bringup tb3_loopback_simulation_launch.py use_rviz:=False &
    pids+=($!)
    ;;
  arm)
    # robot_state_publisher publishes /robot_description (latched) and turns /joint_states into /tf.
    params="$(mktemp --suffix=.yaml)"
    {
      printf 'robot_state_publisher:\n  ros__parameters:\n    robot_description: |\n'
      sed 's/^/      /' "${CONDA_PREFIX}/share/moveit_resources_panda_description/urdf/panda.urdf"
    } > "$params"
    "${CONDA_PREFIX}/lib/robot_state_publisher/robot_state_publisher" --ros-args --params-file "$params" &
    pids+=($!)
    "$here/build/joint_source" &
    pids+=($!)
    ;;
  *)
    echo "unknown configuration: $config" >&2
    exit 2
    ;;
esac
wait "${pids[@]:1}"
