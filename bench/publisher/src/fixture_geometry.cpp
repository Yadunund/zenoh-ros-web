// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

#include "fixture_common.hpp"

namespace fixture
{

void add_geometry()
{
  add("pose", pose(1.5, -2.25, 3.0, 0.0, 0.0, 0.7071067811865476, 0.7071067811865476));
  geometry_msgs::msg::PoseStamped ps;
  ps.header = header("odom");
  ps.pose = pose(0.1, 0.2, 0.3, 0.0, 0.0, 0.0, 1.0);
  add("pose_stamped", ps);
  geometry_msgs::msg::PoseArray pa;
  pa.header = header("map");
  for (int i = 0; i < 5; ++i) {pa.poses.push_back(pose(i, i * 0.5, -i, 0, 0, 0, 1));}
  add("pose_array", pa);
  geometry_msgs::msg::PoseWithCovarianceStamped pc;
  pc.header = header("map");
  pc.pose.pose = pose(4, 5, 6, 0, 0, 0, 1);
  for (int i = 0; i < 36; ++i) {pc.pose.covariance[i] = (i % 7 == 0) ? 0.01 * (i + 1) : 0.0;}
  add("pose_with_covariance_stamped", pc);
  geometry_msgs::msg::TwistStamped tw;
  tw.header = header("base_link");
  tw.twist.linear.x = 0.5;
  tw.twist.angular.z = -0.25;
  add("twist_stamped", tw);
  geometry_msgs::msg::WrenchStamped wr;
  wr.header = header("tool");
  wr.wrench.force.x = 1.0;
  wr.wrench.torque.z = 2.0;
  add("wrench_stamped", wr);
  geometry_msgs::msg::AccelStamped ac;
  ac.header = header("imu");
  ac.accel.linear.z = 9.81;
  add("accel_stamped", ac);
  geometry_msgs::msg::Polygon poly;
  for (int i = 0; i < 4; ++i) {
    geometry_msgs::msg::Point32 p;
    p.x = static_cast<float>(i);
    p.y = static_cast<float>(i * i);
    p.z = 0.5f;
    poly.points.push_back(p);
  }
  add("polygon", poly);
  geometry_msgs::msg::PolygonStamped pgs;
  pgs.header = header("map");
  pgs.polygon = poly;
  add("polygon_stamped", pgs);
  geometry_msgs::msg::PointStamped pt;
  pt.header = header("map");
  pt.point.x = 1;
  pt.point.y = 2;
  pt.point.z = 3;
  add("point_stamped", pt);
  geometry_msgs::msg::TransformStamped ts;
  ts.header = header("world");
  ts.child_frame_id = "base_footprint";
  ts.transform.translation.x = 1.25;
  ts.transform.rotation.w = 1.0;
  add("transform_stamped", ts);
  tf2_msgs::msg::TFMessage tf;
  for (int i = 0; i < 6; ++i) {
    geometry_msgs::msg::TransformStamped t;
    t.header = header(i == 0 ? "world" : "link" + std::to_string(i - 1), 1700000000 + i, 1000u * i);
    t.child_frame_id = "link" + std::to_string(i);
    t.transform.translation.x = 0.1 * i;
    t.transform.translation.y = -0.2 * i;
    t.transform.rotation.z = 0.0;
    t.transform.rotation.w = 1.0;
    tf.transforms.push_back(t);
  }
  add("tf_message", tf);
}

}  // namespace fixture
