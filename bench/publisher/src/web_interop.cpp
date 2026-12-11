// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// rclcpp peers for the Live tier tests of the ros layer (test/live/ros.test.ts).
//
//   web_interop pub_image <topic> <hz>   publishes 64x48 rgb8 images whose byte i is (i * 3 + seq) % 256
//   web_interop pub_cloud <topic> <hz>   publishes 100-point clouds whose byte i is (i + seq) % 251
//   web_interop sub_image <topic>        prints "image seq=<n> size=<bytes> sum=<byte sum>" per message
//   web_interop sub_cloud <topic>        prints "cloud seq=<n> size=<bytes> sum=<byte sum>" per message
//   web_interop pub_map <topic>          publishes one OccupancyGrid (transient local, depth 1) and keeps running
//   web_interop sub_map <topic>          transient-local subscriber; prints "map width=<w> cells=<first six>"
//
// `seq` is header.frame_id, which the publishers set to the sequence number. Each subcommand prints
// "web_interop ready" once its endpoint exists.

#include <chrono>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <numeric>
#include <string>
#include <thread>

#include "nav_msgs/msg/occupancy_grid.hpp"
#include "rclcpp/rclcpp.hpp"
#include "sensor_msgs/msg/image.hpp"
#include "sensor_msgs/msg/point_cloud2.hpp"

using namespace std::chrono_literals;

namespace
{

std::chrono::nanoseconds period(double hz)
{
  return std::chrono::nanoseconds(static_cast<int64_t>(1e9 / hz));
}

void ready()
{
  std::printf("web_interop ready\n");
  std::fflush(stdout);
}

int pub_image(const std::string & topic, double hz)
{
  auto node = std::make_shared<rclcpp::Node>("web_interop_image_pub");
  auto pub = node->create_publisher<sensor_msgs::msg::Image>(topic, 10);
  uint64_t seq = 0;
  auto timer = node->create_wall_timer(period(hz), [&]() {
      sensor_msgs::msg::Image msg;
      msg.header.frame_id = std::to_string(seq);
      msg.header.stamp = node->now();
      msg.width = 64;
      msg.height = 48;
      msg.encoding = "rgb8";
      msg.step = 64 * 3;
      msg.data.resize(64 * 48 * 3);
      for (size_t i = 0; i < msg.data.size(); ++i) {msg.data[i] = static_cast<uint8_t>((i * 3 + seq) % 256);}
      pub->publish(msg);
      ++seq;
    });
  ready();
  rclcpp::spin(node);
  return 0;
}

int pub_cloud(const std::string & topic, double hz)
{
  auto node = std::make_shared<rclcpp::Node>("web_interop_cloud_pub");
  auto pub = node->create_publisher<sensor_msgs::msg::PointCloud2>(topic, 10);
  uint64_t seq = 0;
  auto timer = node->create_wall_timer(period(hz), [&]() {
      sensor_msgs::msg::PointCloud2 msg;
      msg.header.frame_id = std::to_string(seq);
      msg.header.stamp = node->now();
      msg.height = 1;
      msg.width = 100;
      msg.point_step = 4;
      msg.row_step = 400;
      msg.is_dense = true;
      sensor_msgs::msg::PointField f;
      f.name = "x";
      f.offset = 0;
      f.datatype = sensor_msgs::msg::PointField::FLOAT32;
      f.count = 1;
      msg.fields.push_back(f);
      msg.data.resize(400);
      for (size_t i = 0; i < msg.data.size(); ++i) {msg.data[i] = static_cast<uint8_t>((i + seq) % 251);}
      pub->publish(msg);
      ++seq;
    });
  ready();
  rclcpp::spin(node);
  return 0;
}

template<typename Msg>
int sub_array(const std::string & topic, const char * label)
{
  auto node = std::make_shared<rclcpp::Node>(std::string("web_interop_") + label + "_sub");
  auto sub = node->create_subscription<Msg>(topic, 10, [label](const typename Msg::SharedPtr msg) {
      uint64_t sum = 0;
      for (auto b : msg->data) {sum += b;}
      std::printf("%s seq=%s size=%zu sum=%llu\n", label, msg->header.frame_id.c_str(), msg->data.size(),
        static_cast<unsigned long long>(sum));
      std::fflush(stdout);
    });
  ready();
  rclcpp::spin(node);
  return 0;
}

int pub_map(const std::string & topic)
{
  auto node = std::make_shared<rclcpp::Node>("web_interop_map_pub");
  auto qos = rclcpp::QoS(rclcpp::KeepLast(1)).reliable().transient_local();
  auto pub = node->create_publisher<nav_msgs::msg::OccupancyGrid>(topic, qos);
  nav_msgs::msg::OccupancyGrid msg;
  msg.header.frame_id = "map";
  msg.header.stamp = node->now();
  msg.info.resolution = 0.5f;
  msg.info.width = 4;
  msg.info.height = 3;
  msg.info.origin.orientation.w = 1.0;
  for (int i = 0; i < 12; ++i) {msg.data.push_back(static_cast<int8_t>(i));}
  pub->publish(msg);
  ready();
  rclcpp::spin(node);
  return 0;
}

int sub_map(const std::string & topic)
{
  auto node = std::make_shared<rclcpp::Node>("web_interop_map_sub");
  auto qos = rclcpp::QoS(rclcpp::KeepLast(1)).reliable().transient_local();
  auto sub = node->create_subscription<nav_msgs::msg::OccupancyGrid>(
    topic, qos, [](const nav_msgs::msg::OccupancyGrid::SharedPtr msg) {
      std::printf("map width=%u cells=", msg->info.width);
      for (size_t i = 0; i < 6 && i < msg->data.size(); ++i) {std::printf("%d%s", msg->data[i], i < 5 ? "," : "");}
      std::printf("\n");
      std::fflush(stdout);
    });
  ready();
  rclcpp::spin(node);
  return 0;
}

}  // namespace

int main(int argc, char ** argv)
{
  rclcpp::init(argc, argv);
  const std::string mode = argc > 1 ? argv[1] : "";
  const std::string topic = argc > 2 ? argv[2] : "";
  const double hz = argc > 3 ? std::stod(argv[3]) : 10.0;
  if (topic.empty()) {
    std::fprintf(stderr, "usage: web_interop <pub_image|pub_cloud|sub_image|sub_cloud|pub_map|sub_map> <topic> [hz]\n");
    return 2;
  }
  if (mode == "pub_image") {return pub_image(topic, hz);}
  if (mode == "pub_cloud") {return pub_cloud(topic, hz);}
  if (mode == "sub_image") {return sub_array<sensor_msgs::msg::Image>(topic, "image");}
  if (mode == "sub_cloud") {return sub_array<sensor_msgs::msg::PointCloud2>(topic, "cloud");}
  if (mode == "pub_map") {return pub_map(topic);}
  if (mode == "sub_map") {return sub_map(topic);}
  std::fprintf(stderr, "unknown mode %s\n", mode.c_str());
  return 2;
}
