#!/usr/bin/env bash
# Runs the Live tier (test/live: a private rmw_zenohd and ROS demo nodes) when the changes since HEAD
# touch the zenoh layer, the ROS layer or the Live tests themselves, or when ZENOH_ROS_WEB_LIVE=1.
# The tests skip themselves when no ROS installation is on the path. Inside the pre-commit hook the
# working tree equals the staged content, so "changes since HEAD" is what the commit contains.
set -eu
cd "$(git rev-parse --show-toplevel)"
if [ "${ZENOH_ROS_WEB_LIVE:-}" != 1 ] && ! git diff HEAD --name-only | grep -Eq '^(src/zenoh/|src/ros/|test/live/|vitest\.live\.config\.ts|tools/live-tier\.sh)'; then
  echo "live tier: no changes in src/zenoh, src/ros or test/live; skipped (ZENOH_ROS_WEB_LIVE=1 forces it)"
  exit 0
fi
exec npx vitest run --config vitest.live.config.ts
