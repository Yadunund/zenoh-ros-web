// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Shared pieces of the fixture publisher: helpers and the registration of one fixture message.

#pragma once

#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <functional>
#include <limits>
#include <memory>
#include <string>
#include <thread>
#include <vector>

#include "rclcpp/rclcpp.hpp"
#include "rosidl_runtime_cpp/traits.hpp"

#include "builtin_interfaces/msg/duration.hpp"
#include "builtin_interfaces/msg/time.hpp"
#include "diagnostic_msgs/msg/diagnostic_array.hpp"
#include "example_interfaces/msg/w_string.hpp"
#include "geometry_msgs/msg/accel_stamped.hpp"
#include "geometry_msgs/msg/point_stamped.hpp"
#include "geometry_msgs/msg/polygon.hpp"
#include "geometry_msgs/msg/polygon_stamped.hpp"
#include "geometry_msgs/msg/pose.hpp"
#include "geometry_msgs/msg/pose_array.hpp"
#include "geometry_msgs/msg/pose_stamped.hpp"
#include "geometry_msgs/msg/pose_with_covariance_stamped.hpp"
#include "geometry_msgs/msg/transform_stamped.hpp"
#include "geometry_msgs/msg/twist_stamped.hpp"
#include "geometry_msgs/msg/wrench_stamped.hpp"
#include "nav_msgs/msg/grid_cells.hpp"
#include "nav_msgs/msg/occupancy_grid.hpp"
#include "nav_msgs/msg/odometry.hpp"
#include "nav_msgs/msg/path.hpp"
#include "rcl_interfaces/msg/parameter_descriptor.hpp"
#include "rcl_interfaces/msg/parameter_event.hpp"
#include "rosgraph_msgs/msg/clock.hpp"
#include "sensor_msgs/msg/camera_info.hpp"
#include "sensor_msgs/msg/compressed_image.hpp"
#include "sensor_msgs/msg/fluid_pressure.hpp"
#include "sensor_msgs/msg/illuminance.hpp"
#include "sensor_msgs/msg/image.hpp"
#include "sensor_msgs/msg/imu.hpp"
#include "sensor_msgs/msg/joint_state.hpp"
#include "sensor_msgs/msg/laser_scan.hpp"
#include "sensor_msgs/msg/nav_sat_fix.hpp"
#include "sensor_msgs/msg/point_cloud.hpp"
#include "sensor_msgs/msg/point_cloud2.hpp"
#include "sensor_msgs/msg/range.hpp"
#include "sensor_msgs/msg/relative_humidity.hpp"
#include "sensor_msgs/msg/temperature.hpp"
#include "std_msgs/msg/bool.hpp"
#include "std_msgs/msg/byte_multi_array.hpp"
#include "std_msgs/msg/color_rgba.hpp"
#include "std_msgs/msg/float64_multi_array.hpp"
#include "std_msgs/msg/header.hpp"
#include "std_msgs/msg/int32_multi_array.hpp"
#include "std_msgs/msg/int8.hpp"
#include "std_msgs/msg/string.hpp"
#include "std_msgs/msg/u_int8_multi_array.hpp"
#include "tf2_msgs/msg/tf_message.hpp"
#include "visualization_msgs/msg/marker.hpp"
#include "visualization_msgs/msg/marker_array.hpp"

namespace fixture
{


using builtin_interfaces::msg::Time;
using std_msgs::msg::Header;

constexpr float kNaN = std::numeric_limits<float>::quiet_NaN();
constexpr float kInf = std::numeric_limits<float>::infinity();

inline Time stamp(int32_t sec = 1700000000, uint32_t nsec = 123456789)
{
  Time t;
  t.sec = sec;
  t.nanosec = nsec;
  return t;
}

inline Header header(const std::string & frame = "map", int32_t sec = 1700000000, uint32_t nsec = 123456789)
{
  Header h;
  h.stamp = stamp(sec, nsec);
  h.frame_id = frame;
  return h;
}

inline geometry_msgs::msg::Pose pose(double x, double y, double z, double qx, double qy, double qz, double qw)
{
  geometry_msgs::msg::Pose p;
  p.position.x = x;
  p.position.y = y;
  p.position.z = z;
  p.orientation.x = qx;
  p.orientation.y = qy;
  p.orientation.z = qz;
  p.orientation.w = qw;
  return p;
}

// Deterministic pseudo-random bytes (xorshift32), so large payloads do not compress away.
struct Rng
{
  uint32_t s;
  explicit Rng(uint32_t seed)
  : s(seed) {}
  uint32_t next()
  {
    s ^= s << 13;
    s ^= s >> 17;
    s ^= s << 5;
    return s;
  }
  double unit() {return (next() >> 8) / 16777216.0;}
};

struct Fixture
{
  std::string topic;
  std::string type;
  std::function<void()> publish;
};

extern std::vector<Fixture> g_fixtures;
extern std::shared_ptr<rclcpp::Node> g_node;

template<typename MsgT>
void add(const std::string & name, MsgT msg)
{
  auto pub = g_node->create_publisher<MsgT>("fixture/" + name, rclcpp::QoS(rclcpp::KeepLast(10)).reliable());
  g_fixtures.push_back({"fixture/" + name, rosidl_generator_traits::name<MsgT>(), [pub, msg]() {pub->publish(msg);}});
}


void add_basic();
void add_geometry();
void add_sensors();
void add_nav_viz();
void add_displays();
void add_misc();
void add_bench();
void add_robot();

}  // namespace fixture
