// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

#include "fixture_common.hpp"

namespace fixture
{

void add_nav_viz()
{
  nav_msgs::msg::OccupancyGrid og;
  og.header = header("map");
  og.info.map_load_time = stamp(1699999999, 1);
  og.info.resolution = 0.05f;
  og.info.width = 200;
  og.info.height = 200;
  og.info.origin = pose(-5.0, -5.0, 0.0, 0.0, 0.0, 0.0, 1.0);
  og.data.resize(200 * 200);
  {
    Rng rng(17);
    for (auto & v : og.data) {
      const uint32_t r = rng.next() >> 24;
      v = r < 200 ? 0 : (r < 230 ? 100 : -1);
    }
  }
  add("occupancy_grid", og);

  nav_msgs::msg::Path path;
  path.header = header("map");
  for (int i = 0; i < 10; ++i) {
    geometry_msgs::msg::PoseStamped p;
    p.header = header("map", 1700000000 + i, 0);
    p.pose = pose(0.5 * i, 0.25 * i * i, 0, 0, 0, 0, 1);
    path.poses.push_back(p);
  }
  add("path", path);

  nav_msgs::msg::Odometry odom;
  odom.header = header("odom");
  odom.child_frame_id = "base_link";
  odom.pose.pose = pose(1, 2, 0, 0, 0, 0.38268343236508984, 0.9238795325112867);
  odom.twist.twist.linear.x = 0.3;
  for (int i = 0; i < 36; ++i) {
    odom.pose.covariance[i] = (i % 7 == 0) ? 0.1 : 0.0;
    odom.twist.covariance[i] = (i % 7 == 0) ? 0.2 : 0.0;
  }
  add("odometry", odom);

  nav_msgs::msg::GridCells gc;
  gc.header = header("map");
  gc.cell_width = 0.1f;
  gc.cell_height = 0.2f;
  for (int i = 0; i < 4; ++i) {
    geometry_msgs::msg::Point p;
    p.x = i;
    p.y = -i;
    gc.cells.push_back(p);
  }
  add("grid_cells", gc);

  visualization_msgs::msg::Marker m;
  m.header = header("map");
  m.ns = "fixtures";
  m.id = 42;
  m.type = visualization_msgs::msg::Marker::LINE_STRIP;
  m.action = visualization_msgs::msg::Marker::ADD;
  m.pose = pose(0, 0, 0, 0, 0, 0, 1);
  m.scale.x = 0.05;
  m.scale.y = 0.05;
  m.scale.z = 0.05;
  m.color.r = 1.0f;
  m.color.a = 0.8f;
  m.lifetime.sec = 5;
  m.frame_locked = true;
  for (int i = 0; i < 5; ++i) {
    geometry_msgs::msg::Point p;
    p.x = i;
    p.y = i * 0.5;
    p.z = 0;
    m.points.push_back(p);
    std_msgs::msg::ColorRGBA c;
    c.r = 0.1f * i;
    c.g = 1.0f - 0.1f * i;
    c.b = 0.5f;
    c.a = 1.0f;
    m.colors.push_back(c);
  }
  m.text = "label \xc3\xa9\xe2\x9c\x93";
  m.mesh_resource = "package://robot/meshes/base.stl";
  m.mesh_file.filename = "base.stl";
  m.mesh_file.data = {1, 2, 3, 4, 5};
  m.mesh_use_embedded_materials = true;
  add("marker", m);

  visualization_msgs::msg::MarkerArray ma;
  for (int i = 0; i < 12; ++i) {
    visualization_msgs::msg::Marker mm;
    mm.header = header("map");
    mm.ns = i % 2 ? "odd" : "even";
    mm.id = i;
    mm.type = visualization_msgs::msg::Marker::CUBE;
    mm.pose = pose(i, 0, 0, 0, 0, 0, 1);
    mm.scale.x = mm.scale.y = mm.scale.z = 0.1;
    mm.color.g = 1.0f;
    mm.color.a = 1.0f;
    if (i % 3 == 0) {mm.text = std::string(i + 1, 'x');}
    ma.markers.push_back(mm);
  }
  add("marker_array", ma);
}

}  // namespace fixture
