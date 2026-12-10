# Copyright 2026 Yadunund Vijay
# SPDX-License-Identifier: Apache-2.0

cmake_minimum_required(VERSION 3.20)
project(viz_joint_source LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

find_package(rclcpp REQUIRED)
find_package(sensor_msgs REQUIRED)

add_executable(joint_source joint_source.cpp)
target_link_libraries(joint_source PRIVATE rclcpp::rclcpp ${sensor_msgs_TARGETS})
