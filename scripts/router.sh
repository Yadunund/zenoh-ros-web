#!/usr/bin/env bash
# Dev router: the stock rmw_zenohd with a TCP locator for ROS nodes and a ws locator for browsers.
set -eu
export ZENOH_CONFIG_OVERRIDE="listen/endpoints=[\"tcp/127.0.0.1:${ZENOH_ROUTER_PORT}\",\"ws/127.0.0.1:${ZENOH_ROUTER_WS_PORT}\"]"
exec ros2 run rmw_zenoh_cpp rmw_zenohd
