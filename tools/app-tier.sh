#!/usr/bin/env bash
# Runs the checks of apps/viz (typecheck, lint, unit tests) when the changes since HEAD touch apps/viz or
# the library's viz layer, or when ZENOH_ROS_WEB_APP=1, and only when the app's npm packages are installed
# (`pixi run -e viz viz-install`); otherwise it says so and succeeds. The app imports the library's built
# package, so the library is built first.
set -eu
cd "$(git rev-parse --show-toplevel)"
if [ ! -d apps/viz/node_modules ]; then
  echo "app tier: apps/viz is not installed (pixi run -e viz viz-install); skipped"
  exit 0
fi
if [ "${ZENOH_ROS_WEB_APP:-}" != 1 ] && ! git diff HEAD --name-only | grep -Eq '^(apps/viz/|src/|tools/app-tier\.sh)'; then
  echo "app tier: no changes in apps/viz or src; skipped (ZENOH_ROS_WEB_APP=1 forces it)"
  exit 0
fi
npm run build
cd apps/viz
npm run typecheck
npm run lint
npm run test
