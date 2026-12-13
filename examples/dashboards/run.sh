#!/usr/bin/env bash
# Runs one dashboard: a router, its simulated robots and the page, until Ctrl-C.
#   pixi run -e viz examples/dashboards/run.sh fleet|workcell|stringline
# Every ROS process runs on rmw_zenoh with its default config; only the locators are overridden.
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
name="${1:-fleet}"
tcp=7611 ws=7612
pids=()
case "$name" in
  fleet) sim=fleet/sim/node.py ;;
  workcell) sim=workcell/sim/node.py ;;
  stringline) sim=stringline/sim/robot.py ;;
  *) echo "usage: run.sh fleet|workcell|stringline" >&2; exit 2 ;;
esac
[ -d "$here/../../node_modules" ] || (cd "$here/../.." && npm ci)
[ -d "$here/../../dist" ] || (cd "$here/../.." && npm run build)
[ -d "$here/node_modules" ] || (cd "$here" && npm ci)
if (exec 3<>"/dev/tcp/127.0.0.1/$tcp") 2>/dev/null; then echo "port $tcp is taken" >&2; exit 1; fi

# Stops the processes in reverse start order, so the simulation leaves the router before the router goes.
stop() {
  trap - INT TERM EXIT
  for ((i = ${#pids[@]} - 1; i >= 0; i--)); do
    kill -INT "${pids[$i]}" 2>/dev/null || continue
    for _ in $(seq 50); do kill -0 "${pids[$i]}" 2>/dev/null || break; sleep 0.1; done
    kill -KILL "${pids[$i]}" 2>/dev/null || true
  done
}
trap 'stop; exit 0' INT TERM
trap stop EXIT
# Job control gives each child its own process group, so Ctrl-C reaches this script alone.
set -m

export RMW_IMPLEMENTATION=rmw_zenoh_cpp ROS_DOMAIN_ID=0 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
ZENOH_CONFIG_OVERRIDE="listen/endpoints=[\"tcp/127.0.0.1:$tcp\",\"ws/127.0.0.1:$ws\"]" "$CONDA_PREFIX/lib/rmw_zenoh_cpp/rmw_zenohd" &
pids+=($!)
for _ in $(seq 100); do (exec 3<>"/dev/tcp/127.0.0.1/$ws") 2>/dev/null && break; sleep 0.1; done

export ZENOH_CONFIG_OVERRIDE="connect/endpoints=[\"tcp/127.0.0.1:$tcp\"]"
if [ "$name" = workcell ]; then
  params="$(mktemp --suffix=.yaml)"
  {
    printf 'robot_state_publisher:\n  ros__parameters:\n    robot_description: |\n'
    sed 's/^/      /' "$CONDA_PREFIX/share/moveit_resources_panda_description/urdf/panda.urdf"
  } >"$params"
  "$CONDA_PREFIX/lib/robot_state_publisher/robot_state_publisher" --ros-args --params-file "$params" &
  pids+=($!)
fi
python "$here/$sim" &
pids+=($!)
cd "$here"
node node_modules/vite/bin/vite.js "$name" --config vite.config.ts &
pids+=($!)
wait "${pids[@]}"
