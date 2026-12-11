// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Fixtures of the display stages: map updates, costmaps, point clouds of other layouts and a
// marker array of every marker type and action.

#include "fixture_common.hpp"

#include "map_msgs/msg/occupancy_grid_update.hpp"

namespace fixture
{

namespace
{

void put(std::vector<uint8_t> & data, size_t at, const void * src, size_t n)
{
  std::memcpy(&data[at], src, n);
}

sensor_msgs::msg::PointField field(const std::string & name, uint32_t offset, uint8_t type)
{
  sensor_msgs::msg::PointField f;
  f.name = name;
  f.offset = offset;
  f.datatype = type;
  f.count = 1;
  return f;
}

std_msgs::msg::ColorRGBA color(float r, float g, float b, float a)
{
  std_msgs::msg::ColorRGBA c;
  c.r = r;
  c.g = g;
  c.b = b;
  c.a = a;
  return c;
}

geometry_msgs::msg::Point point(double x, double y, double z)
{
  geometry_msgs::msg::Point p;
  p.x = x;
  p.y = y;
  p.z = z;
  return p;
}

visualization_msgs::msg::Marker marker(int id, uint8_t type, double x, double y, double sx, double sy, double sz)
{
  visualization_msgs::msg::Marker m;
  m.header = header("map");
  m.ns = "shapes";
  m.id = id;
  m.type = type;
  m.action = visualization_msgs::msg::Marker::ADD;
  m.pose = pose(x, y, 0.0, 0.0, 0.0, 0.0, 1.0);
  m.scale.x = sx;
  m.scale.y = sy;
  m.scale.z = sz;
  m.color = color(0.2f, 0.6f, 1.0f, 1.0f);
  return m;
}

}  // namespace

void add_displays()
{
  map_msgs::msg::OccupancyGridUpdate upd;
  upd.header = header("map");
  upd.x = 10;
  upd.y = 20;
  upd.width = 8;
  upd.height = 4;
  for (uint32_t i = 0; i < upd.width * upd.height; ++i) {
    upd.data.push_back(static_cast<int8_t>(i % 9 == 0 ? -1 : (i * 3) % 101));
  }
  add("occupancy_grid_update", upd);

  // Width 6 is not a multiple of four; the origin is rotated a quarter turn.
  nav_msgs::msg::OccupancyGrid small;
  small.header = header("map");
  small.info.resolution = 0.1f;
  small.info.width = 6;
  small.info.height = 5;
  small.info.origin = pose(1.0, 2.0, 0.0, 0.0, 0.0, 0.7071067811865476, 0.7071067811865476);
  for (uint32_t i = 0; i < 30; ++i) {small.data.push_back(static_cast<int8_t>(i == 7 ? -1 : (i * 7) % 101));}
  add("occupancy_grid_small", small);

  // Costmap values: free, a gradient, inscribed (99), lethal (100) and unknown (-1).
  nav_msgs::msg::OccupancyGrid cost;
  cost.header = header("odom");
  cost.info.resolution = 0.05f;
  cost.info.width = 64;
  cost.info.height = 48;
  cost.info.origin = pose(-1.6, -1.2, 0.0, 0.0, 0.0, 0.0, 1.0);
  cost.data.resize(64 * 48);
  for (uint32_t y = 0; y < 48; ++y) {
    for (uint32_t x = 0; x < 64; ++x) {
      const double d = std::hypot(x - 32.0, y - 24.0);
      int8_t v = 0;
      if (d < 5) {v = 100;} else if (d < 7) {v = 99;} else if (d < 20) {v = static_cast<int8_t>(98 - (d - 7) * 7);} else if (x == 0) {v = -1;}
      cost.data[y * 64 + x] = v;
    }
  }
  add("occupancy_grid_costmap", cost);

  // x, y, z and a packed float32 rgb after padding; the point step is 32.
  sensor_msgs::msg::PointCloud2 rgb;
  rgb.header = header("lidar");
  rgb.height = 1;
  rgb.width = 100;
  rgb.fields = {field("x", 0, 7), field("y", 4, 7), field("z", 8, 7), field("rgb", 16, 7)};
  rgb.is_bigendian = false;
  rgb.point_step = 32;
  rgb.row_step = 32 * rgb.width;
  rgb.is_dense = true;
  rgb.data.assign(rgb.row_step, 0);
  for (uint32_t i = 0; i < rgb.width; ++i) {
    const float v[3] = {static_cast<float>(i) * 0.1f, std::sin(i * 0.2f), 0.5f * std::cos(i * 0.2f)};
    put(rgb.data, i * 32, v, sizeof(v));
    const uint32_t packed = (static_cast<uint32_t>(i * 2) << 16) | (static_cast<uint32_t>(255 - i * 2) << 8) | 0x40u;
    put(rgb.data, i * 32 + 16, &packed, 4);
  }
  add("point_cloud2_rgb", rgb);

  // x, y, z and rgba as a uint32 with the alpha in the top byte.
  sensor_msgs::msg::PointCloud2 rgba;
  rgba.header = header("lidar");
  rgba.height = 1;
  rgba.width = 64;
  rgba.fields = {field("x", 0, 7), field("y", 4, 7), field("z", 8, 7), field("rgba", 12, 6)};
  rgba.is_bigendian = false;
  rgba.point_step = 16;
  rgba.row_step = 16 * rgba.width;
  rgba.is_dense = true;
  rgba.data.assign(rgba.row_step, 0);
  for (uint32_t i = 0; i < rgba.width; ++i) {
    const float v[3] = {static_cast<float>(i % 8), static_cast<float>(i / 8), 0.0f};
    put(rgba.data, i * 16, v, sizeof(v));
    const uint32_t packed = 0xff000000u | (static_cast<uint32_t>(i * 4) << 16) | 0x00ff00u;
    put(rgba.data, i * 16 + 12, &packed, 4);
  }
  add("point_cloud2_rgba", rgba);

  // Doubles for the position, an uint8 intensity and an uint16 ring, rows padded to a larger step,
  // and not dense (NaN points).
  sensor_msgs::msg::PointCloud2 f64;
  f64.header = header("lidar");
  f64.height = 4;
  f64.width = 8;
  f64.fields = {field("x", 0, 8), field("y", 8, 8), field("z", 16, 8), field("intensity", 24, 2), field("ring", 26, 4)};
  f64.is_bigendian = false;
  f64.point_step = 28;
  f64.row_step = 28 * f64.width + 4;
  f64.is_dense = false;
  f64.data.assign(static_cast<size_t>(f64.row_step) * f64.height, 0);
  for (uint32_t r = 0; r < f64.height; ++r) {
    for (uint32_t c = 0; c < f64.width; ++c) {
      const size_t at = static_cast<size_t>(r) * f64.row_step + static_cast<size_t>(c) * 28;
      const bool bad = (r == 1 && c == 3);
      const double v[3] = {bad ? std::nan("") : c * 0.5, r * 0.5, 0.25 * c};
      put(f64.data, at, v, sizeof(v));
      const uint8_t intensity = static_cast<uint8_t>(r * 60 + c * 5);
      put(f64.data, at + 24, &intensity, 1);
      const uint16_t ring = static_cast<uint16_t>(r);
      put(f64.data, at + 26, &ring, 2);
    }
  }
  add("point_cloud2_f64", f64);

  // An organised float32 cloud with a NaN point and rows that are exactly width times the step.
  sensor_msgs::msg::PointCloud2 org;
  org.header = header("camera_depth");
  org.height = 4;
  org.width = 8;
  org.fields = {field("x", 0, 7), field("y", 4, 7), field("z", 8, 7)};
  org.is_bigendian = false;
  org.point_step = 12;
  org.row_step = 12 * org.width;
  org.is_dense = false;
  org.data.assign(static_cast<size_t>(org.row_step) * org.height, 0);
  for (uint32_t i = 0; i < org.width * org.height; ++i) {
    const float v[3] = {i == 5 ? kNaN : static_cast<float>(i % 8), static_cast<float>(i / 8), 1.0f};
    put(org.data, i * 12, v, sizeof(v));
  }
  add("point_cloud2_organized", org);

  // One marker of each type, and the actions that remove markers.
  using visualization_msgs::msg::Marker;
  visualization_msgs::msg::MarkerArray shapes;
  auto arrow = marker(0, Marker::ARROW, 0, 0, 1.0, 0.1, 0.2);
  shapes.markers.push_back(arrow);
  auto arrow2 = marker(1, Marker::ARROW, 2, 0, 0.1, 0.2, 0.3);
  arrow2.pose = pose(0, 0, 0, 0, 0, 0, 1);
  arrow2.points = {point(2, 0, 0), point(3, 1, 0.5)};
  shapes.markers.push_back(arrow2);
  shapes.markers.push_back(marker(2, Marker::CUBE, 4, 0, 0.5, 0.5, 0.5));
  shapes.markers.push_back(marker(3, Marker::SPHERE, 5, 0, 0.5, 0.5, 0.5));
  shapes.markers.push_back(marker(4, Marker::CYLINDER, 6, 0, 0.4, 0.4, 0.8));
  auto strip = marker(5, Marker::LINE_STRIP, 0, 2, 0.05, 0, 0);
  strip.points = {point(0, 0, 0), point(1, 0.5, 0), point(2, 0, 0), point(3, 0.5, 0)};
  shapes.markers.push_back(strip);
  auto list = marker(6, Marker::LINE_LIST, 0, 3, 0.05, 0, 0);
  list.points = {point(0, 0, 0), point(1, 0, 0), point(1, 0.5, 0), point(2, 0.5, 0)};
  list.colors = {color(1, 0, 0, 1), color(1, 0, 0, 1), color(0, 1, 0, 1), color(0, 1, 0, 1)};
  shapes.markers.push_back(list);
  auto cubes = marker(7, Marker::CUBE_LIST, 0, 4, 0.2, 0.2, 0.2);
  auto spheres = marker(8, Marker::SPHERE_LIST, 0, 5, 0.2, 0.2, 0.2);
  auto points = marker(9, Marker::POINTS, 0, 6, 0.1, 0.1, 0);
  for (int i = 0; i < 6; ++i) {
    cubes.points.push_back(point(0.4 * i, 0, 0));
    spheres.points.push_back(point(0.4 * i, 0, 0));
    points.points.push_back(point(0.4 * i, 0, 0));
    points.colors.push_back(color(0.15f * i, 1.0f - 0.15f * i, 0.5f, 1.0f));
  }
  shapes.markers.push_back(cubes);
  shapes.markers.push_back(spheres);
  shapes.markers.push_back(points);
  auto text = marker(10, Marker::TEXT_VIEW_FACING, 0, 7, 0, 0, 0.3);
  text.text = "marker text";
  shapes.markers.push_back(text);
  auto mesh = marker(11, Marker::MESH_RESOURCE, 4, 7, 1, 1, 1);
  mesh.mesh_resource = "package://robot/meshes/base.stl";
  mesh.mesh_use_embedded_materials = false;
  shapes.markers.push_back(mesh);
  auto tri = marker(12, Marker::TRIANGLE_LIST, 6, 4, 1, 1, 1);
  tri.points = {point(0, 0, 0), point(1, 0, 0), point(0, 1, 0), point(1, 1, 0), point(2, 1, 0), point(1, 2, 0)};
  tri.colors = {color(1, 0, 0, 1), color(0, 1, 0, 1), color(0, 0, 1, 1), color(1, 1, 0, 1), color(0, 1, 1, 1), color(1, 0, 1, 1)};
  shapes.markers.push_back(tri);
  auto frame_locked = marker(13, Marker::CUBE, 0, 0, 0.3, 0.3, 0.3);
  frame_locked.header = header("base_link");
  frame_locked.frame_locked = true;
  frame_locked.lifetime.sec = 2;
  shapes.markers.push_back(frame_locked);
  add("marker_array_shapes", shapes);

  visualization_msgs::msg::MarkerArray removals;
  auto del = marker(3, Marker::SPHERE, 0, 0, 1, 1, 1);
  del.action = Marker::DELETE;
  removals.markers.push_back(del);
  auto all = marker(0, Marker::CUBE, 0, 0, 1, 1, 1);
  all.action = Marker::DELETEALL;
  removals.markers.push_back(all);
  add("marker_array_removals", removals);
}

}  // namespace fixture
