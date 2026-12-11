// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Publishes a std_msgs/UInt8MultiArray of N bytes (pattern (i * 31 + (i >> 8)) & 0xff) on
// /live_big at 5 Hz, and subscribes to the same topic so that rmw_zenoh publishes array messages.
// Used by the Live tier to check reassembly of a large sample from an rclcpp publisher.

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <memory>

#include "rclcpp/rclcpp.hpp"
#include "std_msgs/msg/u_int8_multi_array.hpp"

int main(int argc, char ** argv)
{
  rclcpp::init(argc, argv);
  const auto args = rclcpp::remove_ros_arguments(argc, argv);
  if (args.size() < 2) {
    std::fprintf(stderr, "usage: big_publisher <bytes>\n");
    return 2;
  }
  const size_t size = std::strtoull(args[1].c_str(), nullptr, 10);
  auto node = std::make_shared<rclcpp::Node>("big_publisher");
  auto pub = node->create_publisher<std_msgs::msg::UInt8MultiArray>("live_big", 1);
  auto sub = node->create_subscription<std_msgs::msg::UInt8MultiArray>(
    "live_big", 1, [](std_msgs::msg::UInt8MultiArray::ConstSharedPtr) {});
  std_msgs::msg::UInt8MultiArray msg;
  msg.data.resize(size);
  for (size_t i = 0; i < size; ++i) {
    msg.data[i] = static_cast<uint8_t>((i * 31 + (i >> 8)) & 0xff);
  }
  auto timer = node->create_wall_timer(std::chrono::milliseconds(200), [&]() {pub->publish(msg);});
  std::printf("big_publisher ready\n");
  std::fflush(stdout);
  rclcpp::spin(node);
  rclcpp::shutdown();
  return 0;
}
