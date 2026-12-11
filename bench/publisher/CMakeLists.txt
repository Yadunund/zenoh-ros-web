# Copyright 2026 Yadunund Vijay
# SPDX-License-Identifier: Apache-2.0

cmake_minimum_required(VERSION 3.20)
project(bench_publisher LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

find_package(rclcpp REQUIRED)
find_package(sensor_msgs REQUIRED)

add_executable(bench_publisher src/main.cpp)
target_link_libraries(bench_publisher PRIVATE rclcpp::rclcpp ${sensor_msgs_TARGETS})

add_executable(bench_sink src/sink.cpp)
target_link_libraries(bench_sink PRIVATE rclcpp::rclcpp)

find_package(std_msgs REQUIRED)
find_package(geometry_msgs REQUIRED)
find_package(nav_msgs REQUIRED)
find_package(visualization_msgs REQUIRED)
find_package(tf2_msgs REQUIRED)
find_package(map_msgs REQUIRED)
find_package(diagnostic_msgs REQUIRED)
find_package(rcl_interfaces REQUIRED)
find_package(rosgraph_msgs REQUIRED)
find_package(example_interfaces REQUIRED)
find_package(JPEG REQUIRED)
find_package(PNG REQUIRED)

add_executable(fixture_pub src/fixture_pub.cpp src/fixture_basic.cpp src/fixture_geometry.cpp src/fixture_sensors.cpp
  src/fixture_nav_viz.cpp src/fixture_displays.cpp src/fixture_misc.cpp src/fixture_bench.cpp src/fixture_robot.cpp)
target_include_directories(fixture_pub PRIVATE src ${JPEG_INCLUDE_DIR} ${PNG_INCLUDE_DIRS})
target_link_libraries(fixture_pub PRIVATE rclcpp::rclcpp ${sensor_msgs_TARGETS} ${std_msgs_TARGETS}
  ${geometry_msgs_TARGETS} ${nav_msgs_TARGETS} ${visualization_msgs_TARGETS} ${tf2_msgs_TARGETS} ${map_msgs_TARGETS}
  ${diagnostic_msgs_TARGETS} ${rcl_interfaces_TARGETS} ${rosgraph_msgs_TARGETS} ${example_interfaces_TARGETS}
  JPEG::JPEG PNG::PNG)

find_package(rclcpp_action REQUIRED)
add_executable(fixture_rpc src/fixture_rpc.cpp)
target_link_libraries(fixture_rpc PRIVATE rclcpp::rclcpp rclcpp_action::rclcpp_action ${example_interfaces_TARGETS})

add_executable(big_publisher src/big_publisher.cpp)
target_link_libraries(big_publisher PRIVATE rclcpp::rclcpp ${std_msgs_TARGETS})

add_executable(web_interop src/web_interop.cpp)
target_link_libraries(web_interop PRIVATE rclcpp::rclcpp ${sensor_msgs_TARGETS} ${nav_msgs_TARGETS})

add_executable(scene_publisher src/scene_publisher.cpp)
target_link_libraries(scene_publisher PRIVATE rclcpp::rclcpp ${std_msgs_TARGETS} ${sensor_msgs_TARGETS} ${geometry_msgs_TARGETS}
  ${nav_msgs_TARGETS} ${visualization_msgs_TARGETS} ${tf2_msgs_TARGETS} ${map_msgs_TARGETS} JPEG::JPEG PNG::PNG)
target_include_directories(scene_publisher PRIVATE src)

add_executable(stress_publisher src/stress_publisher.cpp)
target_link_libraries(stress_publisher PRIVATE rclcpp::rclcpp ${std_msgs_TARGETS} ${sensor_msgs_TARGETS} ${geometry_msgs_TARGETS}
  ${nav_msgs_TARGETS} ${visualization_msgs_TARGETS} ${tf2_msgs_TARGETS} ${map_msgs_TARGETS} JPEG::JPEG PNG::PNG)
target_include_directories(stress_publisher PRIVATE src)

# The interactive marker server of the interactive-markers display's tests (scripts/viz-interactive.ts, viz-screenshots).
find_package(interactive_markers QUIET)
if(interactive_markers_FOUND)
  add_executable(interactive_server src/interactive_server.cpp)
  target_link_libraries(interactive_server PRIVATE rclcpp::rclcpp interactive_markers::interactive_markers ${visualization_msgs_TARGETS} ${tf2_msgs_TARGETS})
endif()

# The wire rows of the stress scenario and the compressed-transport fixtures: built where
# point_cloud_transport and compressed_depth_image_transport are installed (the bench environment).
find_package(point_cloud_transport QUIET)
find_package(point_cloud_interfaces QUIET)
find_package(compressed_depth_image_transport QUIET)
if(point_cloud_transport_FOUND AND point_cloud_interfaces_FOUND AND compressed_depth_image_transport_FOUND)
  add_executable(wire_publisher src/wire_publisher.cpp)
  target_link_libraries(wire_publisher PRIVATE rclcpp::rclcpp ${sensor_msgs_TARGETS} ${point_cloud_interfaces_TARGETS}
    point_cloud_transport::point_cloud_transport compressed_depth_image_transport::codecs)
endif()
