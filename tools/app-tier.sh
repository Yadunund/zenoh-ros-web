#!/usr/bin/env bash
# Checks the packages built on the library, apps/viz (typecheck, lint, unit tests) and examples/dashboards
# (typecheck), when the changes since HEAD touch one of them or src, or when ZENOH_ROS_WEB_APP=1. A package
# whose npm packages are not installed is skipped with a message. They import the library's built package,
# so the library is built first.
set -eu
cd "$(git rev-parse --show-toplevel)"
if [ "${ZENOH_ROS_WEB_APP:-}" != 1 ] && ! git diff HEAD --name-only | grep -Eq '^(apps/viz/|examples/dashboards/|src/|tools/app-tier\.sh)'; then
  echo "app tier: no changes in apps/viz, examples/dashboards or src; skipped (ZENOH_ROS_WEB_APP=1 forces it)"
  exit 0
fi
npm run build
if [ -d apps/viz/node_modules ]; then
  (cd apps/viz && npm run typecheck && npm run lint && npm run test)
else
  echo "app tier: apps/viz is not installed (pixi run -e viz viz-install); skipped"
fi
if [ -d examples/dashboards/node_modules ]; then
  (cd examples/dashboards && npm run typecheck)
else
  echo "app tier: examples/dashboards is not installed (npm ci there); skipped"
fi
