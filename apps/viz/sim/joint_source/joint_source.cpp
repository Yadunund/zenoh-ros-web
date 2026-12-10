// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Publishes sensor_msgs/JointState for the Panda arm on /joint_states at 30 Hz, every joint
// swinging slowly about a resting pose. robot_state_publisher turns it into /tf.

#include <chrono>
#include <cmath>
#include <memory>
#include <string>
#include <vector>

#include "rclcpp/rclcpp.hpp"
#include "sensor_msgs/msg/joint_state.hpp"

int main(int argc, char ** argv)
{
  rclcpp::init(argc, argv);
  auto node = std::make_shared<rclcpp::Node>("joint_source");
  auto pub = node->create_publisher<sensor_msgs::msg::JointState>("/joint_states", 10);
  const std::vector<std::string> names = {
    "panda_joint1", "panda_joint2", "panda_joint3", "panda_joint4", "panda_joint5", "panda_joint6", "panda_joint7",
    "panda_finger_joint1", "panda_finger_joint2"};
  const double centre[7] = {0.0, -0.5, 0.0, -2.0, 0.0, 1.6, 0.8};
  const double swing[7] = {0.6, 0.3, 0.6, 0.3, 0.6, 0.3, 0.6};
  const auto t0 = node->now();
  auto timer = node->create_wall_timer(std::chrono::microseconds(33333), [&]() {
      const auto now = node->now();
      const double t = (now - t0).seconds();
      sensor_msgs::msg::JointState msg;
      msg.header.stamp = now;
      msg.name = names;
      for (int i = 0; i < 7; ++i) {
        msg.position.push_back(centre[i] + swing[i] * std::sin(0.5 * t + i));
      }
      const double finger = 0.02 + 0.015 * std::sin(t);
      msg.position.push_back(finger);
      msg.position.push_back(finger);
      pub->publish(msg);
    });
  rclcpp::spin(node);
  rclcpp::shutdown();
  return 0;
}
