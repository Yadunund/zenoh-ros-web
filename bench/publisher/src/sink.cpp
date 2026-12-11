// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A ROS subscriber that discards what it receives. rmw_zenoh publishes messages with array fields
// (sensor_msgs/Image, PointCloud2) only while a ROS subscription for the topic exists, so a
// reader that is not a ROS node (the Zenoh REST plugin) needs one to be present. Each argument is
// `topic,message_type`, for example bench/image,sensor_msgs/msg/Image.

#include <cstdio>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

#include "rclcpp/rclcpp.hpp"
#include "rclcpp/generic_subscription.hpp"

int main(int argc, char ** argv)
{
  rclcpp::init(argc, argv);
  auto node = std::make_shared<rclcpp::Node>("bench_sink");
  std::vector<std::shared_ptr<rclcpp::GenericSubscription>> subs;
  for (int i = 1; i < argc; ++i) {
    std::stringstream ss(argv[i]);
    std::string topic, type;
    std::getline(ss, topic, ',');
    std::getline(ss, type, ',');
    if (topic.empty() || type.empty() || type[0] == '-') {
      continue;
    }
    subs.push_back(node->create_generic_subscription(
        topic, type, rclcpp::QoS(rclcpp::KeepLast(5)).reliable(),
        [](std::shared_ptr<rclcpp::SerializedMessage>) {}));
  }
  std::printf("bench_sink ready\n");
  std::fflush(stdout);
  rclcpp::spin(node);
  rclcpp::shutdown();
  return 0;
}
