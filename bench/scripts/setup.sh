#!/usr/bin/env bash
# Copyright 2026 Yadunund Vijay
# SPDX-License-Identifier: Apache-2.0
#
# Builds everything the benchmark harness needs inside the pixi bench environment: the rclcpp
# publisher, rerun_ros_bridge at the pinned commit, the Rerun blueprints and the Chromium that
# Playwright drives. Heavy builds run under a memory cap.
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
cd "$root"
bench="$root/bench"
repo_url="https://github.com/Yadunund/rerun_ros_bridge"
pin="$(tr -d '[:space:]' < "$bench/rerun_ros_bridge.commit")"

capped() { systemd-run --user --scope --quiet -p MemoryMax=16G "$@"; }

# Clones a repository into bench/external/<dir> and checks out the commit pinned in bench/<pinfile>.
fetch_pinned() {
  local pinfile="$1" dirname="$2" url="$3" pin dir
  pin="$(tr -d '[:space:]' < "$bench/$pinfile")"
  dir="$bench/external/$dirname"
  if [ ! -d "$dir/.git" ]; then
    mkdir -p "$bench/external"
    git clone "$url" "$dir"
  fi
  git -C "$dir" fetch --quiet origin || true
  git -C "$dir" checkout --quiet "$pin"
}

# Playwright's Chromium.
npx playwright install chromium

# The default visualizer's npm packages: the app arm builds apps/viz.
(cd "$root/apps/viz" && npm ci)

# rerun_ros_bridge at the pinned commit.
ext="$bench/external/rerun_ros_bridge"
if [ ! -d "$ext/.git" ]; then
  mkdir -p "$bench/external"
  git clone "$repo_url" "$ext"
fi
git -C "$ext" fetch --quiet origin || true
git -C "$ext" checkout --quiet "$pin"
capped colcon --log-base "$bench/build/bridge/log" build \
  --base-paths "$ext" \
  --build-base "$bench/build/bridge/build" \
  --install-base "$bench/build/bridge/install" \
  --cmake-args -G Ninja -DCMAKE_BUILD_TYPE=Release

# The publisher. The conda GCC 15 cc1plus segfaults intermittently on the rclcpp headers with
# address-space randomization on; setarch -R (no randomization) builds reliably.
capped cmake -S "$bench/publisher" -B "$bench/build/publisher" -G Ninja -DCMAKE_BUILD_TYPE=Release
capped setarch -R cmake --build "$bench/build/publisher"

# Rerun blueprints that the bridge sends to the viewer.
python "$bench/scripts/make_blueprints.py" "$bench/build/blueprints"
echo "bench-setup complete"
