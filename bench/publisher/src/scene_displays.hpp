// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The topics of the robot, image and sensor displays for scene_publisher: joint states of a Panda
// arm (sinusoidal, with efforts), images of several encodings (raw and compressed), a camera info,
// and one topic for each of the point, range, wrench, accel, twist, imu, grid-cells and scalar
// displays. Included by scene_publisher.cpp, after its helpers.

#pragma once

#include <functional>
#include <limits>
#include <memory>
#include <string>
#include <vector>

#include "geometry_msgs/msg/accel_stamped.hpp"
#include "geometry_msgs/msg/point_stamped.hpp"
#include "geometry_msgs/msg/transform_stamped.hpp"
#include "geometry_msgs/msg/twist_stamped.hpp"
#include "geometry_msgs/msg/wrench_stamped.hpp"
#include "nav_msgs/msg/grid_cells.hpp"
#include "sensor_msgs/msg/camera_info.hpp"
#include "sensor_msgs/msg/compressed_image.hpp"
#include "sensor_msgs/msg/fluid_pressure.hpp"
#include "sensor_msgs/msg/illuminance.hpp"
#include "sensor_msgs/msg/image.hpp"
#include "sensor_msgs/msg/imu.hpp"
#include "sensor_msgs/msg/joint_state.hpp"
#include "sensor_msgs/msg/range.hpp"
#include "sensor_msgs/msg/relative_humidity.hpp"
#include "sensor_msgs/msg/temperature.hpp"
#include "std_msgs/msg/string.hpp"

#include "image_codec.hpp"

namespace displays_scene
{

struct Scene
{
  std::shared_ptr<rclcpp::Node> node;
  std::function<void(double, std::function<void()>)> every;
  std::function<double(double)> hz;
  bool sustained;
  double t0;
  rclcpp::QoS reliable;
  rclcpp::QoS sensor;
  std::string prefix;
};

// A moving test picture: a colour field with a bright square that travels and a frame counter bar.
inline std::vector<uint8_t> picture(uint32_t w, uint32_t h, double phase)
{
  std::vector<uint8_t> rgb(static_cast<size_t>(w) * h * 3);
  const int cx = static_cast<int>(w * (0.15 + 0.7 * (0.5 + 0.5 * std::sin(phase))));
  const int cy = static_cast<int>(h * (0.2 + 0.6 * (0.5 + 0.5 * std::cos(phase * 0.7))));
  const int half = static_cast<int>(h / 8);
  for (uint32_t y = 0; y < h; ++y) {
    for (uint32_t x = 0; x < w; ++x) {
      uint8_t * p = &rgb[(static_cast<size_t>(y) * w + x) * 3];
      p[0] = static_cast<uint8_t>(40 + 180 * x / w);
      p[1] = static_cast<uint8_t>(40 + 180 * y / h);
      p[2] = static_cast<uint8_t>(90 + 60 * std::sin(0.05 * (x + y) + phase));
      if (std::abs(static_cast<int>(x) - cx) < half && std::abs(static_cast<int>(y) - cy) < half) {
        p[0] = 255;
        p[1] = 240;
        p[2] = 60;
      }
    }
  }
  return rgb;
}

inline sensor_msgs::msg::Image rgb_image(uint32_t w, uint32_t h, double phase)
{
  sensor_msgs::msg::Image img;
  img.header = header("camera_optical");
  img.width = w;
  img.height = h;
  img.encoding = "rgb8";
  img.step = w * 3;
  img.data = picture(w, h, phase);
  return img;
}

inline void add(Scene & s)
{
  auto node = s.node;
  const auto sensor = s.sensor;
  const auto reliable = s.reliable;
  const std::string p = s.prefix;
  const double t0 = s.t0;

  // Joint states of a Panda arm.
  static const std::vector<std::string> joints = {
    "panda_joint1", "panda_joint2", "panda_joint3", "panda_joint4", "panda_joint5", "panda_joint6", "panda_joint7",
    "panda_finger_joint1", "panda_finger_joint2"};
  auto js_pub = node->create_publisher<sensor_msgs::msg::JointState>("/joint_states", rclcpp::QoS(rclcpp::KeepLast(10)));
  s.every(s.hz(30.0), [js_pub, t0]() {
      const double t = seconds() - t0;
      sensor_msgs::msg::JointState js;
      js.header = header("");
      js.name = joints;
      js.position = {
        0.8 * std::sin(0.6 * t), -0.3 + 0.5 * std::sin(0.8 * t), 0.4 * std::sin(0.5 * t), -1.8 + 0.5 * std::sin(0.7 * t + 1.0),
        0.5 * std::sin(0.9 * t), 1.9 + 0.4 * std::sin(t), 0.8 + 0.8 * std::sin(1.2 * t), 0.02 + 0.02 * std::sin(2 * t), 0.02 + 0.02 * std::sin(2 * t)};
      js.effort = {30 * std::sin(0.6 * t), -20 * std::cos(0.8 * t), 12 * std::sin(0.5 * t), 25 * std::cos(0.7 * t), 8 * std::sin(0.9 * t), -6 * std::cos(t), 4 * std::sin(1.2 * t), 0, 0};
      js_pub->publish(js);
    });

  // Images.
  const uint32_t w = s.sustained ? 640 : 320;
  const uint32_t h = s.sustained ? 480 : 240;
  auto image_pub = node->create_publisher<sensor_msgs::msg::Image>(p + "/image", sensor);
  s.every(s.hz(10.0), [=]() {image_pub->publish(rgb_image(w, h, (seconds() - t0) * 1.5));});

  auto jpeg_pub = node->create_publisher<sensor_msgs::msg::CompressedImage>(p + "/image/compressed", sensor);
  auto frames = std::make_shared<std::vector<std::vector<uint8_t>>>();
  for (int i = 0; i < 12; ++i) {frames->push_back(image_codec::jpeg(picture(w, h, i * 0.5236), w, h, 85));}
  auto next = std::make_shared<size_t>(0);
  s.every(s.hz(10.0), [=]() {
      sensor_msgs::msg::CompressedImage m;
      m.header = header("camera_optical");
      m.format = "rgb8; jpeg compressed bgr8";
      m.data = (*frames)[(*next)++ % frames->size()];
      jpeg_pub->publish(m);
    });

  auto info_pub = node->create_publisher<sensor_msgs::msg::CameraInfo>(p + "/camera_info", sensor);
  s.every(s.hz(10.0), [=]() {
      sensor_msgs::msg::CameraInfo c;
      c.header = header("camera_optical");
      c.width = w;
      c.height = h;
      c.distortion_model = "plumb_bob";
      const double f = 0.9 * w;
      c.k = {f, 0, w / 2.0, 0, f, h / 2.0, 0, 0, 1};
      c.p = {f, 0, w / 2.0, 0, 0, f, h / 2.0, 0, 0, 0, 1, 0};
      info_pub->publish(c);
    });

  auto depth32_pub = node->create_publisher<sensor_msgs::msg::Image>(p + "/depth", sensor);
  auto depth16_pub = node->create_publisher<sensor_msgs::msg::Image>(p + "/depth16", sensor);
  // The same depth image as image_transport's png and compressedDepth plugins publish it.
  auto depth16_png_pub = node->create_publisher<sensor_msgs::msg::CompressedImage>(p + "/depth16/compressed", sensor);
  auto depth16_cd_pub = node->create_publisher<sensor_msgs::msg::CompressedImage>(p + "/depth16/compressedDepth", sensor);
  s.every(s.hz(10.0), [=]() {
      const uint32_t dw = 160;
      const uint32_t dh = 120;
      const double t = seconds() - t0;
      sensor_msgs::msg::Image d32;
      d32.header = header("camera_optical");
      d32.width = dw;
      d32.height = dh;
      d32.encoding = "32FC1";
      d32.step = dw * 4;
      d32.data.resize(static_cast<size_t>(d32.step) * dh);
      sensor_msgs::msg::Image d16 = d32;
      d16.encoding = "16UC1";
      d16.step = dw * 2;
      d16.data.resize(static_cast<size_t>(d16.step) * dh);
      const double bx = dw * (0.5 + 0.3 * std::sin(t));
      for (uint32_t y = 0; y < dh; ++y) {
        for (uint32_t x = 0; x < dw; ++x) {
          float d = 1.0f + 3.0f * static_cast<float>(x) / dw;
          const double r = std::hypot(x - bx, y - dh / 2.0);
          if (r < 22) {d = 0.7f + static_cast<float>(r) * 0.01f;}
          if (x < 6 && y < 6) {d = std::numeric_limits<float>::quiet_NaN();}
          std::memcpy(&d32.data[(static_cast<size_t>(y) * dw + x) * 4], &d, 4);
          const uint16_t mm = std::isnan(d) ? 0 : static_cast<uint16_t>(d * 1000);
          std::memcpy(&d16.data[(static_cast<size_t>(y) * dw + x) * 2], &mm, 2);
        }
      }
      depth32_pub->publish(d32);
      depth16_pub->publish(d16);
      const std::vector<uint8_t> png = image_codec::png16(d16.data, dw, dh);
      sensor_msgs::msg::CompressedImage cp;
      cp.header = d16.header;
      cp.format = "16UC1; png compressed";
      cp.data = png;
      depth16_png_pub->publish(cp);
      sensor_msgs::msg::CompressedImage cd;
      cd.header = d16.header;
      cd.format = "16UC1; compressedDepth png";
      cd.data.assign(12, 0);
      cd.data.insert(cd.data.end(), png.begin(), png.end());
      depth16_cd_pub->publish(cd);
    });

  // Point, range, wrench, accel, twist, imu and cells.
  auto point_pub = node->create_publisher<geometry_msgs::msg::PointStamped>(p + "/point_stamped", reliable);
  s.every(s.hz(10.0), [=]() {
      const double t = seconds() - t0;
      geometry_msgs::msg::PointStamped m;
      m.header = header("map");
      m.point.x = 1.0 + std::cos(t);
      m.point.y = 1.5 + std::sin(t);
      m.point.z = 0.3;
      point_pub->publish(m);
    });

  auto range_pub = node->create_publisher<sensor_msgs::msg::Range>(p + "/range", sensor);
  s.every(s.hz(10.0), [=]() {
      sensor_msgs::msg::Range m;
      m.header = header("laser");
      m.radiation_type = sensor_msgs::msg::Range::INFRARED;
      m.field_of_view = 0.5f;
      m.min_range = 0.05f;
      m.max_range = 3.0f;
      m.range = static_cast<float>(1.6 + 0.9 * std::sin((seconds() - t0) * 1.3));
      range_pub->publish(m);
    });

  auto wrench_pub = node->create_publisher<geometry_msgs::msg::WrenchStamped>(p + "/wrench", reliable);
  s.every(s.hz(10.0), [=]() {
      const double t = seconds() - t0;
      geometry_msgs::msg::WrenchStamped m;
      m.header = header("base_link");
      m.wrench.force.x = 20 * std::cos(t);
      m.wrench.force.y = 12 * std::sin(t);
      m.wrench.force.z = 30;
      m.wrench.torque.z = 25 * std::sin(0.7 * t);
      m.wrench.torque.x = 15;
      wrench_pub->publish(m);
    });

  auto accel_pub = node->create_publisher<geometry_msgs::msg::AccelStamped>(p + "/accel", reliable);
  s.every(s.hz(10.0), [=]() {
      const double t = seconds() - t0;
      geometry_msgs::msg::AccelStamped m;
      m.header = header("base_link");
      m.accel.linear.x = 4 * std::cos(t);
      m.accel.linear.y = 4 * std::sin(t);
      m.accel.linear.z = 3;
      m.accel.angular.z = 5 * std::sin(1.4 * t);
      accel_pub->publish(m);
    });

  auto twist_pub = node->create_publisher<geometry_msgs::msg::TwistStamped>(p + "/twist", reliable);
  s.every(s.hz(10.0), [=]() {
      const double t = seconds() - t0;
      geometry_msgs::msg::TwistStamped m;
      m.header = header("base_link");
      m.twist.linear.x = 1.2 * std::cos(t);
      m.twist.linear.y = 0.8 * std::sin(t);
      m.twist.angular.z = 1.5;
      twist_pub->publish(m);
    });

  auto imu_pub = node->create_publisher<sensor_msgs::msg::Imu>(p + "/imu", sensor);
  s.every(s.hz(20.0), [=]() {
      const double t = seconds() - t0;
      sensor_msgs::msg::Imu m;
      m.header = header("arm_base");
      const double roll = 0.4 * std::sin(t);
      const double pitch = 0.3 * std::sin(0.7 * t);
      const double yaw = 0.8 * t;
      const double cr = std::cos(roll / 2);
      const double sr = std::sin(roll / 2);
      const double cp = std::cos(pitch / 2);
      const double sp = std::sin(pitch / 2);
      const double cy = std::cos(yaw / 2);
      const double sy = std::sin(yaw / 2);
      m.orientation.w = cr * cp * cy + sr * sp * sy;
      m.orientation.x = sr * cp * cy - cr * sp * sy;
      m.orientation.y = cr * sp * cy + sr * cp * sy;
      m.orientation.z = cr * cp * sy - sr * sp * cy;
      m.linear_acceleration.x = 2 * std::cos(t);
      m.linear_acceleration.y = 2 * std::sin(t);
      m.linear_acceleration.z = 9.81;
      imu_pub->publish(m);
    });

  auto cells_pub = node->create_publisher<nav_msgs::msg::GridCells>(p + "/grid_cells", reliable);
  s.every(s.hz(2.0), [=]() {
      const double t = seconds() - t0;
      nav_msgs::msg::GridCells m;
      m.header = header("map");
      m.cell_width = 0.2f;
      m.cell_height = 0.2f;
      const double radius = 1.2 + 0.3 * std::sin(t);
      for (int i = 0; i < 60; ++i) {
        geometry_msgs::msg::Point c;
        c.x = -2.5 + radius * std::cos(i * 0.1047);
        c.y = 1.5 + radius * std::sin(i * 0.1047);
        c.z = 0.0;
        m.cells.push_back(c);
      }
      cells_pub->publish(m);
    });

  // Scalars, each at a different frame so that the labels do not overlap (the map and odom origins, the robot and the arm's base).
  auto temp_pub = node->create_publisher<sensor_msgs::msg::Temperature>(p + "/temperature", sensor);
  auto lux_pub = node->create_publisher<sensor_msgs::msg::Illuminance>(p + "/illuminance", sensor);
  auto pressure_pub = node->create_publisher<sensor_msgs::msg::FluidPressure>(p + "/fluid_pressure", sensor);
  auto humidity_pub = node->create_publisher<sensor_msgs::msg::RelativeHumidity>(p + "/relative_humidity", sensor);
  s.every(s.hz(5.0), [=]() {
      const double t = seconds() - t0;
      sensor_msgs::msg::Temperature a;
      a.header = header("map");
      a.temperature = 22.0 + 3.0 * std::sin(t * 0.5);
      temp_pub->publish(a);
      sensor_msgs::msg::Illuminance b;
      b.header = header("odom");
      b.illuminance = 540 + 120 * std::sin(t);
      lux_pub->publish(b);
      sensor_msgs::msg::FluidPressure c;
      c.header = header("base_link");
      c.fluid_pressure = 101325 + 150 * std::sin(t * 0.8);
      pressure_pub->publish(c);
      sensor_msgs::msg::RelativeHumidity d;
      d.header = header("panda_link0");
      d.relative_humidity = 0.45 + 0.1 * std::sin(t * 0.6);
      humidity_pub->publish(d);
    });

  // A log: one line per message, newest last on the wire; and three latched notes, published once.
  auto log_pub = node->create_publisher<std_msgs::msg::String>(p + "/log", reliable);
  auto count = std::make_shared<int>(0);
  s.every(s.hz(5.0), [=]() {
      const double t = seconds() - t0;
      static const char * const levels[] = {"INFO", "INFO", "INFO", "WARN", "INFO", "ERROR"};
      const int n = (*count)++;
      char line[96];
      std::snprintf(line, sizeof line, "[%s] t=%6.2f  step %d: planner replanned, cost %.2f", levels[n % 6], t, n, 12.0 + 3.0 * std::sin(t));
      std_msgs::msg::String m;
      m.data = line;
      log_pub->publish(m);
    });
  // The latched publisher must outlive this function, or its cache goes with it.
  static std::shared_ptr<rclcpp::Publisher<std_msgs::msg::String>> notice_pub;
  notice_pub = node->create_publisher<std_msgs::msg::String>(p + "/notice", rclcpp::QoS(rclcpp::KeepLast(3)).reliable().transient_local());
  for (const char * text : {"map server: loaded 2000 x 2000 map", "controller: plugin FollowPath ready", "bt_navigator: behavior tree loaded"}) {
    std_msgs::msg::String m;
    m.data = text;
    notice_pub->publish(m);
  }
}

}  // namespace displays_scene
