// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Fixtures of the robot and image displays: images of every encoding, compressed images, the joint
// states and description of a small robot, and the messages the interaction tools publish.

#include "fixture_common.hpp"

#include "image_codec.hpp"

namespace fixture
{

namespace
{

sensor_msgs::msg::Image image(const std::string & encoding, uint32_t width, uint32_t height, uint32_t step, bool big_endian = false)
{
  sensor_msgs::msg::Image img;
  img.header = header("camera_optical");
  img.height = height;
  img.width = width;
  img.encoding = encoding;
  img.is_bigendian = big_endian;
  img.step = step;
  img.data.assign(static_cast<size_t>(step) * height, 0);
  return img;
}

std::vector<uint8_t> gradient_rgb(uint32_t width, uint32_t height)
{
  std::vector<uint8_t> rgb(static_cast<size_t>(width) * height * 3);
  for (uint32_t y = 0; y < height; ++y) {
    for (uint32_t x = 0; x < width; ++x) {
      const size_t i = (static_cast<size_t>(y) * width + x) * 3;
      rgb[i] = static_cast<uint8_t>(255 * x / (width - 1));
      rgb[i + 1] = static_cast<uint8_t>(255 * y / (height - 1));
      rgb[i + 2] = static_cast<uint8_t>(((x / 4 + y / 4) % 2) * 255);
    }
  }
  return rgb;
}

constexpr const char * kUrdf = R"(<?xml version="1.0"?>
<robot name="fixture_bot">
  <material name="blue"><color rgba="0.1 0.2 0.9 1.0"/></material>
  <link name="base">
    <visual>
      <origin xyz="0 0 0.05" rpy="0 0 0"/>
      <geometry><box size="0.4 0.3 0.1"/></geometry>
      <material name="blue"/>
    </visual>
  </link>
  <link name="arm">
    <visual>
      <origin xyz="0 0 0.25" rpy="0 0 0"/>
      <geometry><cylinder radius="0.04" length="0.5"/></geometry>
      <material name="red"><color rgba="0.9 0.1 0.1 0.5"/></material>
    </visual>
  </link>
  <link name="slider">
    <visual>
      <geometry><mesh filename="package://fixture_bot/meshes/slider.dae" scale="1 2 3"/></geometry>
    </visual>
  </link>
  <link name="finger">
    <visual><geometry><sphere radius="0.03"/></geometry></visual>
  </link>
  <joint name="shoulder" type="revolute">
    <parent link="base"/>
    <child link="arm"/>
    <origin xyz="0.1 0 0.1" rpy="0 0 1.5707963267948966"/>
    <axis xyz="0 0 2"/>
    <limit lower="-3.1" upper="3.1" effort="40" velocity="1"/>
  </joint>
  <joint name="slide" type="prismatic">
    <parent link="arm"/>
    <child link="slider"/>
    <origin xyz="0 0 0.5" rpy="0 0 0"/>
    <axis xyz="1 0 0"/>
    <limit lower="0" upper="0.2" effort="10" velocity="1"/>
  </joint>
  <joint name="finger_joint" type="prismatic">
    <parent link="slider"/>
    <child link="finger"/>
    <origin xyz="0 0 0.1" rpy="0 0 0"/>
    <axis xyz="0 1 0"/>
    <limit lower="0" upper="0.1" effort="5" velocity="1"/>
    <mimic joint="slide" multiplier="0.5" offset="0.01"/>
  </joint>
</robot>
)";

}  // namespace

void add_robot()
{
  // Seven pixels of three bytes in a row of 24 (padding at the end of each row).
  {
    auto img = image("bgr8", 7, 5, 24);
    for (uint32_t y = 0; y < 5; ++y) {
      for (uint32_t x = 0; x < 7; ++x) {
        img.data[y * 24 + x * 3] = static_cast<uint8_t>(x * 36);
        img.data[y * 24 + x * 3 + 1] = static_cast<uint8_t>(y * 50);
        img.data[y * 24 + x * 3 + 2] = static_cast<uint8_t>(200 - x * 20);
      }
    }
    add("image_bgr8", img);
  }
  {
    auto img = image("rgba8", 6, 4, 24);
    for (uint32_t i = 0; i < img.data.size(); ++i) {img.data[i] = static_cast<uint8_t>(i * 7);}
    add("image_rgba8", img);
  }
  {
    auto img = image("mono8", 9, 4, 12);
    for (uint32_t i = 0; i < img.data.size(); ++i) {img.data[i] = static_cast<uint8_t>(i * 5);}
    add("image_mono8", img);
  }
  {
    auto img = image("mono16", 5, 4, 10);
    for (uint32_t i = 0; i < 20; ++i) {const uint16_t v = static_cast<uint16_t>(i * 3000); std::memcpy(&img.data[i * 2], &v, 2);}
    add("image_mono16", img);
  }
  {
    auto img = image("mono16", 5, 4, 10, true);
    for (uint32_t i = 0; i < 20; ++i) {
      const uint16_t v = static_cast<uint16_t>(i * 3000);
      img.data[i * 2] = static_cast<uint8_t>(v >> 8);
      img.data[i * 2 + 1] = static_cast<uint8_t>(v & 255);
    }
    add("image_mono16_bigendian", img);
  }
  {
    auto img = image("16UC1", 6, 4, 12);
    for (uint32_t i = 0; i < 24; ++i) {const uint16_t v = i == 5 ? 0 : static_cast<uint16_t>(500 + i * 200); std::memcpy(&img.data[i * 2], &v, 2);}
    add("image_depth16", img);
  }
  {
    auto img = image("32FC1", 6, 4, 24);
    for (uint32_t i = 0; i < 24; ++i) {const float v = i == 7 ? kNaN : 0.4f + 0.2f * i; std::memcpy(&img.data[i * 4], &v, 4);}
    add("image_depth32", img);
  }
  {
    auto img = image("bayer_rggb8", 8, 6, 8);
    for (uint32_t i = 0; i < img.data.size(); ++i) {img.data[i] = static_cast<uint8_t>(i * 5);}
    add("image_bayer_rggb8", img);
  }

  {
    const auto rgb = gradient_rgb(32, 24);
    sensor_msgs::msg::CompressedImage jpg;
    jpg.header = header("camera_optical");
    jpg.format = "rgb8; jpeg compressed bgr8";
    jpg.data = image_codec::jpeg(rgb, 32, 24);
    add("compressed_image_jpeg", jpg);
    sensor_msgs::msg::CompressedImage png;
    png.header = header("camera_optical");
    png.format = "png";
    png.data = image_codec::png(rgb, 32, 24);
    add("compressed_image_png", png);
  }

  {
    sensor_msgs::msg::JointState js;
    js.header = header("");
    js.name = {"shoulder", "slide", "finger_joint", "not_in_the_robot"};
    js.position = {0.5, 0.1, 0.05, 9.0};
    js.velocity = {0.1, 0.0, 0.0, 0.0};
    js.effort = {12.5, -3.0, 0.0, 1.0};
    add("joint_state_robot", js);
    sensor_msgs::msg::JointState partial;
    partial.header = header("");
    partial.name = {"slide", "shoulder"};
    partial.position = {0.2, -0.75};
    add("joint_state_partial", partial);
  }

  {
    std_msgs::msg::String urdf;
    urdf.data = kUrdf;
    add("robot_description", urdf);
  }

  // What RViz's tools publish, with fixed values: a pose at (1.5, -2.25) facing 0.75 rad, and a point.
  {
    geometry_msgs::msg::PoseWithCovarianceStamped p;
    p.header = header("map");
    p.pose.pose = pose(1.5, -2.25, 0.0, 0.0, 0.0, std::sin(0.75 / 2), std::cos(0.75 / 2));
    p.pose.covariance[0] = 0.25;
    p.pose.covariance[7] = 0.25;
    p.pose.covariance[35] = (3.14159265358979323846 / 12.0) * (3.14159265358979323846 / 12.0);
    add("tool_initialpose", p);
    geometry_msgs::msg::PoseStamped g;
    g.header = header("map");
    g.pose = pose(1.5, -2.25, 0.0, 0.0, 0.0, std::sin(0.75 / 2), std::cos(0.75 / 2));
    add("tool_goal_pose", g);
    geometry_msgs::msg::PointStamped pt;
    pt.header = header("map");
    pt.point.x = 1.5;
    pt.point.y = -2.25;
    pt.point.z = 0.0;
    add("tool_clicked_point", pt);
  }
}

}  // namespace fixture
