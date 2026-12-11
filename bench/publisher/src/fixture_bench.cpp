// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

#include "fixture_common.hpp"

namespace fixture
{

void add_bench()
{
  {
    sensor_msgs::msg::PointCloud2 pc;
    pc.header = header("lidar");
    pc.height = 1;
    pc.width = 65536;
    const char * names[4] = {"x", "y", "z", "intensity"};
    for (int i = 0; i < 4; ++i) {
      sensor_msgs::msg::PointField f;
      f.name = names[i];
      f.offset = 4 * i;
      f.datatype = sensor_msgs::msg::PointField::FLOAT32;
      f.count = 1;
      pc.fields.push_back(f);
    }
    pc.point_step = 16;
    pc.row_step = 16 * pc.width;
    pc.is_dense = true;
    pc.data.resize(pc.row_step);
    Rng rng(21);
    for (uint32_t i = 0; i < pc.width; ++i) {
      float v[4] = {static_cast<float>(rng.unit() * 20 - 10), static_cast<float>(rng.unit() * 20 - 10),
        static_cast<float>(rng.unit() * 3), static_cast<float>(rng.unit() * 255)};
      std::memcpy(&pc.data[i * 16], v, 16);
    }
    add("bench/point_cloud2_1mb", pc);
  }
  {
    sensor_msgs::msg::Image img;
    img.header = header("camera");
    img.height = 480;
    img.width = 640;
    img.encoding = "rgb8";
    img.step = 640 * 3;
    img.data.resize(img.step * img.height);
    Rng rng(23);
    for (auto & b : img.data) {b = static_cast<uint8_t>(rng.next() >> 24);}
    add("bench/image_640x480", img);
  }
  {
    nav_msgs::msg::OccupancyGrid og;
    og.header = header("map");
    og.info.resolution = 0.05f;
    og.info.width = 4000;
    og.info.height = 4000;
    og.info.origin = pose(-100, -100, 0, 0, 0, 0, 1);
    og.data.resize(4000u * 4000u);
    Rng rng(29);
    for (auto & v : og.data) {
      const uint32_t r = rng.next() >> 24;
      v = r < 200 ? 0 : (r < 230 ? 100 : -1);
    }
    add("bench/occupancy_grid_4000", og);
  }
  {
    sensor_msgs::msg::LaserScan ls;
    ls.header = header("laser");
    ls.angle_min = -3.1415927f;
    ls.angle_max = 3.1415927f;
    ls.angle_increment = 0.0058177644f;
    ls.range_min = 0.05f;
    ls.range_max = 40.0f;
    Rng rng(31);
    for (int i = 0; i < 1080; ++i) {
      ls.ranges.push_back(static_cast<float>(0.1 + rng.unit() * 30));
      ls.intensities.push_back(static_cast<float>(rng.unit() * 100));
    }
    add("bench/laser_scan_1080", ls);
  }
  {
    visualization_msgs::msg::MarkerArray ma;
    for (int i = 0; i < 1000; ++i) {
      visualization_msgs::msg::Marker mm;
      mm.header = header("map");
      mm.ns = "bench";
      mm.id = i;
      mm.type = visualization_msgs::msg::Marker::SPHERE;
      mm.pose = pose(i * 0.01, (i % 10) * 0.1, 0, 0, 0, 0, 1);
      mm.scale.x = mm.scale.y = mm.scale.z = 0.05;
      mm.color.r = 1.0f;
      mm.color.a = 1.0f;
      mm.lifetime.sec = 1;
      ma.markers.push_back(mm);
    }
    add("bench/marker_array_1000", ma);
  }
  {
    tf2_msgs::msg::TFMessage tf;
    for (int i = 0; i < 40; ++i) {
      geometry_msgs::msg::TransformStamped t;
      t.header = header("link" + std::to_string(i), 1700000000, 1000u * i);
      t.child_frame_id = "link" + std::to_string(i + 1);
      t.transform.translation.x = 0.1 * i;
      t.transform.rotation.w = 1.0;
      tf.transforms.push_back(t);
    }
    add("bench/tf_message_40", tf);
  }
  {
    sensor_msgs::msg::JointState js;
    js.header = header("");
    for (int i = 0; i < 6; ++i) {
      js.name.push_back("joint_" + std::to_string(i));
      js.position.push_back(0.1 * i);
      js.velocity.push_back(0.01 * i);
      js.effort.push_back(1.0 * i);
    }
    add("bench/joint_state", js);
  }
  {
    geometry_msgs::msg::PoseStamped ps;
    ps.header = header("odom");
    ps.pose = pose(0.1, 0.2, 0.3, 0, 0, 0, 1);
    add("bench/pose_stamped", ps);
    geometry_msgs::msg::TwistStamped tw;
    tw.header = header("base_link");
    tw.twist.linear.x = 0.5;
    tw.twist.angular.z = 0.25;
    add("bench/twist_stamped", tw);
  }
}

}  // namespace fixture
