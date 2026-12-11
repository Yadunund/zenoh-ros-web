// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Publishes a robot scene for the display stages: a map and costmaps with updates, a laser scan, a
// point cloud, a plan, poses, odometry, a footprint, markers and TF. A simulated robot drives a
// circle in a room, and every message is stamped with the system clock when it is published, so a
// viewer can read its delay from the stamp.
//
//   scene_publisher --scene displays|sustained|nav2|large-map [--rate HZ] [--map-size N]
//
// `displays` publishes each display's topic under /scene at a modest rate (screenshots).
// `sustained` publishes the same topics, all at --rate, with a one megabyte point cloud and a
// 1000 x 1000 map (the sustained-rate scenario). `nav2` publishes what a Nav2 stack does under
// Nav2's names and rates: a 2000 x 2000 map latched, a global and a local costmap with updates, a
// scan at 10 Hz, a plan, the footprint, TF and a marker array. `large-map` publishes only a 4000 x 4000
// map (`--map-size` to change it) latched on /large/map, with 200 x 200 updates on /large/map_updates.

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <functional>
#include <memory>
#include <string>
#include <thread>
#include <vector>

#include "geometry_msgs/msg/polygon_stamped.hpp"
#include "geometry_msgs/msg/pose_array.hpp"
#include "geometry_msgs/msg/pose_stamped.hpp"
#include "geometry_msgs/msg/pose_with_covariance_stamped.hpp"
#include "map_msgs/msg/occupancy_grid_update.hpp"
#include "nav_msgs/msg/occupancy_grid.hpp"
#include "nav_msgs/msg/odometry.hpp"
#include "nav_msgs/msg/path.hpp"
#include "rclcpp/rclcpp.hpp"
#include "sensor_msgs/msg/laser_scan.hpp"
#include "sensor_msgs/msg/point_cloud2.hpp"
#include "tf2_msgs/msg/tf_message.hpp"
#include "visualization_msgs/msg/marker.hpp"
#include "visualization_msgs/msg/marker_array.hpp"

namespace
{

constexpr double kRoomHalfX = 5.0;
constexpr double kRoomHalfY = 3.0;
constexpr double kPi = 3.14159265358979323846;

builtin_interfaces::msg::Time now_stamp()
{
  const auto ns = std::chrono::duration_cast<std::chrono::nanoseconds>(
    std::chrono::system_clock::now().time_since_epoch()).count();
  builtin_interfaces::msg::Time t;
  t.sec = static_cast<int32_t>(ns / 1000000000LL);
  t.nanosec = static_cast<uint32_t>(ns % 1000000000LL);
  return t;
}

double seconds()
{
  return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

std_msgs::msg::Header header(const std::string & frame)
{
  std_msgs::msg::Header h;
  h.stamp = now_stamp();
  h.frame_id = frame;
  return h;
}

geometry_msgs::msg::Pose make_pose(double x, double y, double z, double yaw)
{
  geometry_msgs::msg::Pose p;
  p.position.x = x;
  p.position.y = y;
  p.position.z = z;
  p.orientation.z = std::sin(yaw / 2);
  p.orientation.w = std::cos(yaw / 2);
  return p;
}

struct Robot
{
  double x;
  double y;
  double yaw;
};

// The robot drives a circle of radius 2 m about (0.5, 0), one lap in 40 s, in the odom frame; the
// map frame is offset from odom by a fixed pose.
constexpr double kOdomX = 0.4;
constexpr double kOdomY = -0.2;
constexpr double kOdomYaw = 0.15;

Robot robot_in_odom(double t)
{
  const double a = 2.0 * kPi * t / 40.0;
  return {2.0 * std::cos(a), 2.0 * std::sin(a), a + kPi / 2};
}

Robot robot_in_map(double t)
{
  const Robot r = robot_in_odom(t);
  const double c = std::cos(kOdomYaw);
  const double s = std::sin(kOdomYaw);
  return {kOdomX + c * r.x - s * r.y, kOdomY + s * r.x + c * r.y, r.yaw + kOdomYaw};
}

geometry_msgs::msg::TransformStamped transform(const std::string & parent, const std::string & child, double x, double y, double z, double yaw)
{
  geometry_msgs::msg::TransformStamped t;
  t.header = header(parent);
  t.child_frame_id = child;
  t.transform.translation.x = x;
  t.transform.translation.y = y;
  t.transform.translation.z = z;
  t.transform.rotation.z = std::sin(yaw / 2);
  t.transform.rotation.w = std::cos(yaw / 2);
  return t;
}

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
  double normal() {return std::sqrt(-2 * std::log(std::max(unit(), 1e-9))) * std::cos(2 * kPi * unit());}
};

// The static world: a room with two pillars, in map coordinates. A cell is occupied inside a wall.
struct World
{
  static bool wall(double x, double y)
  {
    const bool border = (std::fabs(x) > kRoomHalfX - 0.1 && std::fabs(x) < kRoomHalfX + 0.1 && std::fabs(y) < kRoomHalfY + 0.1) ||
      (std::fabs(y) > kRoomHalfY - 0.1 && std::fabs(y) < kRoomHalfY + 0.1 && std::fabs(x) < kRoomHalfX + 0.1);
    const bool pillar = std::hypot(x - 2.5, y - 1.2) < 0.4 || std::hypot(x + 2.8, y + 1.0) < 0.5;
    const bool partition = std::fabs(x + 1.0) < 0.06 && y > 0.5 && y < kRoomHalfY;
    return border || pillar || partition;
  }
  static double distance(double x, double y)
  {
    double best = 1e9;
    const double dx = kRoomHalfX - std::fabs(x);
    const double dy = kRoomHalfY - std::fabs(y);
    best = std::min({best, dx, dy});
    best = std::min(best, std::hypot(x - 2.5, y - 1.2) - 0.4);
    best = std::min(best, std::hypot(x + 2.8, y + 1.0) - 0.5);
    if (y > 0.5 && y < kRoomHalfY) {best = std::min(best, std::fabs(x + 1.0) - 0.06);}
    return std::max(0.0, best);
  }
};

// A grid of `size` cells per side, centred on the origin of the map frame, with the room in it.
nav_msgs::msg::OccupancyGrid make_map(uint32_t size, double resolution, const std::string & frame, bool costmap)
{
  nav_msgs::msg::OccupancyGrid g;
  g.header = header(frame);
  g.info.resolution = static_cast<float>(resolution);
  g.info.width = size;
  g.info.height = size;
  const double half = size * resolution / 2;
  g.info.origin = make_pose(-half, -half, 0, 0);
  g.data.resize(static_cast<size_t>(size) * size);
  for (uint32_t j = 0; j < size; ++j) {
    const double y = -half + (j + 0.5) * resolution;
    for (uint32_t i = 0; i < size; ++i) {
      const double x = -half + (i + 0.5) * resolution;
      int8_t v;
      if (costmap) {
        const double d = World::distance(x, y);
        if (std::fabs(x) > kRoomHalfX + 0.1 || std::fabs(y) > kRoomHalfY + 0.1) {v = 0;}
        else if (d < 0.12) {v = 100;}
        else if (d < 0.35) {v = 99;}
        else if (d < 1.2) {v = static_cast<int8_t>(98 * std::exp(-(d - 0.35) * 3.5));}
        else {v = 0;}
      } else if (World::wall(x, y)) {
        v = 100;
      } else if (std::fabs(x) < kRoomHalfX && std::fabs(y) < kRoomHalfY) {
        v = 0;
      } else {
        v = -1;
      }
      g.data[static_cast<size_t>(j) * size + i] = v;
    }
  }
  return g;
}

// A patch of the map with a dynamic obstacle in it, as costmap updates carry.
map_msgs::msg::OccupancyGridUpdate make_update(const nav_msgs::msg::OccupancyGrid & base, uint32_t w, uint32_t h, double t)
{
  map_msgs::msg::OccupancyGridUpdate u;
  u.header = header(base.header.frame_id);
  const uint32_t size = base.info.width;
  const uint32_t x = static_cast<uint32_t>(std::max(0.0, (size - w) / 2.0 + (size - w) * 0.4 * std::sin(t * 0.7)));
  const uint32_t y = static_cast<uint32_t>(std::max(0.0, (size - h) / 2.0 + (size - h) * 0.4 * std::cos(t * 0.5)));
  u.x = static_cast<int32_t>(x);
  u.y = static_cast<int32_t>(y);
  u.width = w;
  u.height = h;
  u.data.resize(static_cast<size_t>(w) * h);
  for (uint32_t j = 0; j < h; ++j) {
    for (uint32_t i = 0; i < w; ++i) {
      int8_t v = base.data[static_cast<size_t>(y + j) * size + x + i];
      if (std::hypot(i - w / 2.0, j - h / 2.0) < w / 6.0) {v = 100;}
      u.data[static_cast<size_t>(j) * w + i] = v;
    }
  }
  return u;
}

// Distance from (px, py) along the angle to the room's walls and pillars.
double raycast(double px, double py, double angle)
{
  const double dx = std::cos(angle);
  const double dy = std::sin(angle);
  double best = 1e9;
  auto wall = [&](double origin, double dir, double plane) {
      if (std::fabs(dir) < 1e-9) {return;}
      const double s = (plane - origin) / dir;
      if (s > 0) {best = std::min(best, s);}
    };
  wall(px, dx, kRoomHalfX);
  wall(px, dx, -kRoomHalfX);
  wall(py, dy, kRoomHalfY);
  wall(py, dy, -kRoomHalfY);
  const double pillars[2][3] = {{2.5, 1.2, 0.4}, {-2.8, -1.0, 0.5}};
  for (const auto & c : pillars) {
    const double ox = px - c[0];
    const double oy = py - c[1];
    const double b = ox * dx + oy * dy;
    const double disc = b * b - (ox * ox + oy * oy - c[2] * c[2]);
    if (disc >= 0) {
      const double s = -b - std::sqrt(disc);
      if (s > 0) {best = std::min(best, s);}
    }
  }
  return best;
}

sensor_msgs::msg::LaserScan make_scan(uint32_t beams, double t, Rng & rng)
{
  sensor_msgs::msg::LaserScan s;
  s.header = header("laser");
  s.angle_min = -static_cast<float>(kPi);
  s.angle_max = static_cast<float>(kPi);
  s.angle_increment = static_cast<float>(2 * kPi / beams);
  s.range_min = 0.12f;
  s.range_max = 12.0f;
  s.scan_time = 0.1f;
  const Robot r = robot_in_map(t);
  const double lx = r.x + 0.2 * std::cos(r.yaw);
  const double ly = r.y + 0.2 * std::sin(r.yaw);
  s.ranges.resize(beams);
  s.intensities.resize(beams);
  for (uint32_t i = 0; i < beams; ++i) {
    const double a = s.angle_min + i * s.angle_increment;
    const double d = raycast(lx, ly, r.yaw + a) + rng.normal() * 0.01;
    s.ranges[i] = d > s.range_max ? std::numeric_limits<float>::infinity() : static_cast<float>(d);
    s.intensities[i] = static_cast<float>(40 + 200 * (0.5 + 0.5 * std::sin(a * 6)));
  }
  return s;
}

sensor_msgs::msg::PointField field(const std::string & name, uint32_t offset)
{
  sensor_msgs::msg::PointField f;
  f.name = name;
  f.offset = offset;
  f.datatype = sensor_msgs::msg::PointField::FLOAT32;
  f.count = 1;
  return f;
}

// A rolling surface of `points` points over 16 x 16 m with an intensity, or a packed rgb.
sensor_msgs::msg::PointCloud2 make_cloud(uint32_t points, bool rgb)
{
  sensor_msgs::msg::PointCloud2 c;
  c.header = header("map");
  c.height = 1;
  c.width = points;
  c.fields = {field("x", 0), field("y", 4), field("z", 8), field(rgb ? "rgb" : "intensity", 12)};
  c.is_bigendian = false;
  c.point_step = 16;
  c.row_step = 16 * points;
  c.is_dense = true;
  c.data.resize(static_cast<size_t>(c.row_step));
  const uint32_t side = static_cast<uint32_t>(std::ceil(std::sqrt(static_cast<double>(points))));
  for (uint32_t p = 0; p < points; ++p) {
    const double x = (static_cast<double>(p % side) / side - 0.5) * 16.0;
    const double y = (static_cast<double>(p / side) / side - 0.5) * 16.0;
    const double z = 0.4 * std::sin(x * 0.6) * std::cos(y * 0.6);
    float v[4];
    v[0] = static_cast<float>(x);
    v[1] = static_cast<float>(y);
    v[2] = static_cast<float>(z);
    if (rgb) {
      const uint32_t r = static_cast<uint32_t>(128 + 127 * std::sin(x * 0.4));
      const uint32_t g = static_cast<uint32_t>(128 + 127 * std::sin(y * 0.4 + 2));
      const uint32_t b = static_cast<uint32_t>(128 + 127 * std::cos((x + y) * 0.3));
      const uint32_t packed = (r << 16) | (g << 8) | b;
      std::memcpy(&v[3], &packed, 4);
    } else {
      v[3] = static_cast<float>(z * 100 + 50);
    }
    std::memcpy(&c.data[static_cast<size_t>(p) * 16], v, 16);
  }
  return c;
}

nav_msgs::msg::Path make_plan(uint32_t poses)
{
  nav_msgs::msg::Path p;
  p.header = header("map");
  for (uint32_t i = 0; i < poses; ++i) {
    const double a = 2 * kPi * i / poses;
    geometry_msgs::msg::PoseStamped ps;
    ps.header = p.header;
    ps.pose = make_pose(3.6 * std::cos(a) / (1 + std::sin(a) * std::sin(a)), 2.2 * std::sin(a) * std::cos(a) / (1 + std::sin(a) * std::sin(a)), 0.02, a + kPi / 2);
    p.poses.push_back(ps);
  }
  return p;
}

geometry_msgs::msg::PolygonStamped make_footprint()
{
  geometry_msgs::msg::PolygonStamped f;
  f.header = header("base_link");
  const double pts[5][2] = {{0.35, 0.25}, {0.35, -0.25}, {-0.3, -0.25}, {-0.3, 0.25}, {0.45, 0.0}};
  for (const auto & p : pts) {
    geometry_msgs::msg::Point32 q;
    q.x = static_cast<float>(p[0]);
    q.y = static_cast<float>(p[1]);
    f.polygon.points.push_back(q);
  }
  return f;
}

std_msgs::msg::ColorRGBA rgba(float r, float g, float b, float a)
{
  std_msgs::msg::ColorRGBA c;
  c.r = r;
  c.g = g;
  c.b = b;
  c.a = a;
  return c;
}

visualization_msgs::msg::Marker marker(int id, uint8_t type, double x, double y, double z, double sx, double sy, double sz, std_msgs::msg::ColorRGBA c)
{
  visualization_msgs::msg::Marker m;
  m.header = header("map");
  m.ns = "scene";
  m.id = id;
  m.type = type;
  m.action = visualization_msgs::msg::Marker::ADD;
  m.pose = make_pose(x, y, z, 0);
  m.scale.x = sx;
  m.scale.y = sy;
  m.scale.z = sz;
  m.color = c;
  return m;
}

geometry_msgs::msg::Point point(double x, double y, double z)
{
  geometry_msgs::msg::Point p;
  p.x = x;
  p.y = y;
  p.z = z;
  return p;
}

// Waypoints with labels, an obstacle list, a route and a few shapes; `extra` adds more cubes.
visualization_msgs::msg::MarkerArray make_markers(uint32_t extra)
{
  using visualization_msgs::msg::Marker;
  visualization_msgs::msg::MarkerArray a;
  int id = 0;
  const double wp[4][2] = {{-3.5, -2.0}, {3.5, -2.0}, {3.5, 2.0}, {-3.5, 2.0}};
  for (int i = 0; i < 4; ++i) {
    a.markers.push_back(marker(id++, Marker::CUBE, wp[i][0], wp[i][1], 0.15, 0.3, 0.3, 0.3, rgba(0.2f, 0.7f, 1.0f, 1.0f)));
    auto t = marker(id++, Marker::TEXT_VIEW_FACING, wp[i][0], wp[i][1], 0.6, 0, 0, 0.3, rgba(1, 1, 1, 1));
    t.text = "waypoint " + std::to_string(i + 1);
    a.markers.push_back(t);
  }
  auto arrow = marker(id++, Marker::ARROW, -2, 0, 0.1, 0.8, 0.12, 0.2, rgba(1.0f, 0.5f, 0.1f, 1.0f));
  a.markers.push_back(arrow);
  auto arrow2 = marker(id++, Marker::ARROW, 0, 0, 0, 0.06, 0.14, 0.2, rgba(0.9f, 0.2f, 0.9f, 1.0f));
  arrow2.pose = make_pose(0, 0, 0, 0);
  arrow2.points = {point(0.5, -1.5, 0.2), point(1.6, -0.6, 0.9)};
  a.markers.push_back(arrow2);
  a.markers.push_back(marker(id++, Marker::SPHERE, 1.0, 0.0, 0.3, 0.5, 0.5, 0.5, rgba(0.9f, 0.9f, 0.2f, 0.6f)));
  a.markers.push_back(marker(id++, Marker::CYLINDER, -4.0, 0.0, 0.4, 0.4, 0.4, 0.8, rgba(0.3f, 0.9f, 0.3f, 1.0f)));
  auto route = marker(id++, Marker::LINE_STRIP, 0, 0, 0.05, 0.06, 0, 0, rgba(1.0f, 1.0f, 0.0f, 1.0f));
  for (int i = 0; i <= 12; ++i) {route.points.push_back(point(-4 + i * 0.6, 1.5 * std::sin(i * 0.5), 0.0));}
  a.markers.push_back(route);
  auto list = marker(id++, Marker::LINE_LIST, 0, 0, 0.05, 0.03, 0, 0, rgba(1, 1, 1, 1));
  for (int i = 0; i < 6; ++i) {
    list.points.push_back(point(-1.5 + i * 0.5, -2.6, 0));
    list.points.push_back(point(-1.5 + i * 0.5, -2.1, 0));
    list.colors.push_back(rgba(1, 0.2f * i, 0, 1));
    list.colors.push_back(rgba(1, 0.2f * i, 0, 1));
  }
  a.markers.push_back(list);
  auto cubes = marker(id++, Marker::CUBE_LIST, 0, 0, 0.1, 0.15, 0.15, 0.15, rgba(0.8f, 0.3f, 0.3f, 1));
  auto spheres = marker(id++, Marker::SPHERE_LIST, 0, 0, 0.25, 0.2, 0.2, 0.2, rgba(0.3f, 0.3f, 0.9f, 1));
  auto points = marker(id++, Marker::POINTS, 0, 0, 0.5, 0.08, 0.08, 0, rgba(1, 1, 1, 1));
  for (int i = 0; i < 12; ++i) {
    cubes.points.push_back(point(-4.0 + 0.3 * i, 2.5, 0));
    spheres.points.push_back(point(-4.0 + 0.3 * i, 2.1, 0));
    points.points.push_back(point(-1.0 + 0.25 * i, -2.7, 0.0));
    points.colors.push_back(rgba(0.08f * i, 1.0f - 0.08f * i, 0.6f, 1));
  }
  a.markers.push_back(cubes);
  a.markers.push_back(spheres);
  a.markers.push_back(points);
  auto tri = marker(id++, Marker::TRIANGLE_LIST, 0, 0, 0, 1, 1, 1, rgba(0.6f, 0.6f, 0.6f, 1));
  tri.points = {point(3.0, -1.0, 0.02), point(4.0, -1.0, 0.02), point(3.5, -0.2, 0.02), point(3.0, -1.0, 0.02), point(3.5, -0.2, 0.02), point(3.0, -0.2, 0.5)};
  tri.colors = {rgba(1, 0, 0, 1), rgba(0, 1, 0, 1), rgba(0, 0, 1, 1), rgba(1, 0, 0, 1), rgba(0, 0, 1, 1), rgba(1, 1, 0, 1)};
  a.markers.push_back(tri);
  for (uint32_t i = 0; i < extra; ++i) {
    a.markers.push_back(marker(id++, Marker::CUBE, -4.5 + 9.0 * (i % 50) / 50.0, -2.8 + 5.6 * (i / 50) / std::max(1u, extra / 50), 0.05, 0.1, 0.1, 0.1, rgba(0.5f, 0.5f, 0.5f, 1)));
  }
  return a;
}

}  // namespace

#include "scene_displays.hpp"

namespace
{

struct Task
{
  double period;
  double next;
  std::function<void()> run;
};

}  // namespace

int main(int argc, char ** argv)
{
  std::string scene = "displays";
  double rate = 10.0;
  uint32_t map_size = 0;
  for (int i = 1; i < argc; ++i) {
    const std::string a = argv[i];
    if (a == "--scene" && i + 1 < argc) {scene = argv[++i];}
    else if (a == "--rate" && i + 1 < argc) {rate = std::stod(argv[++i]);}
    else if (a == "--map-size" && i + 1 < argc) {map_size = static_cast<uint32_t>(std::stoul(argv[++i]));}
  }
  if (scene != "displays" && scene != "sustained" && scene != "nav2" && scene != "large-map") {
    std::fprintf(stderr, "usage: scene_publisher --scene displays|sustained|nav2|large-map [--rate HZ] [--map-size N]\n");
    return 2;
  }
  rclcpp::init(argc, argv);
  auto node = std::make_shared<rclcpp::Node>("scene_publisher");
  if (scene == "large-map") {
    auto map_pub = node->create_publisher<nav_msgs::msg::OccupancyGrid>("/large/map", rclcpp::QoS(rclcpp::KeepLast(1)).reliable().transient_local());
    auto update_pub = node->create_publisher<map_msgs::msg::OccupancyGridUpdate>("/large/map_updates", rclcpp::QoS(rclcpp::KeepLast(10)).reliable());
    const auto big = make_map(map_size != 0 ? map_size : 4000, 0.05, "map", false);
    map_pub->publish(big);
    std::this_thread::sleep_for(std::chrono::seconds(1));
    std::printf("scene_publisher ready\n");
    std::fflush(stdout);
    const double start = seconds();
    while (rclcpp::ok()) {
      try {
        update_pub->publish(make_update(big, 200, 200, seconds() - start));
      } catch (const rclcpp::exceptions::RCLError &) {
        if (rclcpp::ok()) {throw;}
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(500));
    }
    rclcpp::shutdown();
    return 0;
  }
  const rclcpp::QoS reliable = rclcpp::QoS(rclcpp::KeepLast(10)).reliable();
  const rclcpp::QoS latched = rclcpp::QoS(rclcpp::KeepLast(1)).reliable().transient_local();
  const rclcpp::QoS sensor = rclcpp::SensorDataQoS();
  const rclcpp::QoS tf_qos = rclcpp::QoS(rclcpp::KeepLast(100)).reliable();
  const rclcpp::QoS static_qos = rclcpp::QoS(rclcpp::KeepLast(100)).reliable().transient_local();

  const bool nav2 = scene == "nav2";
  const bool sustained = scene == "sustained";
  const std::string prefix = nav2 ? "" : "/scene";
  auto name = [&](const std::string & nav2_name, const std::string & scene_name) {
      return nav2 ? nav2_name : prefix + "/" + scene_name;
    };
  // Rates: sustained runs everything at --rate; the other scenes use their own.
  auto hz = [&](double own) {return sustained ? rate : own;};

  std::vector<Task> tasks;
  auto every = [&](double frequency, std::function<void()> fn) {
      tasks.push_back({1.0 / frequency, 0.0, std::move(fn)});
    };

  // Transforms: the robot drives in odom; map to odom is a fixed offset published at 10 Hz as amcl does.
  auto tf_pub = node->create_publisher<tf2_msgs::msg::TFMessage>("/tf", tf_qos);
  auto tf_static_pub = node->create_publisher<tf2_msgs::msg::TFMessage>("/tf_static", static_qos);
  {
    tf2_msgs::msg::TFMessage s;
    s.transforms.push_back(transform("base_link", "laser", 0.2, 0.0, 0.25, 0.0));
    s.transforms.push_back(transform("base_link", "camera", 0.3, 0.0, 0.5, 0.0));
    tf_static_pub->publish(s);
  }
  const double t0 = seconds();
  every(hz(nav2 ? 30.0 : 20.0), [&, t0]() {
      const double t = seconds() - t0;
      const Robot r = robot_in_odom(t);
      tf2_msgs::msg::TFMessage m;
      m.transforms.push_back(transform("map", "odom", kOdomX, kOdomY, 0.0, kOdomYaw));
      m.transforms.push_back(transform("odom", "base_link", r.x, r.y, 0.0, r.yaw));
      if (!nav2) {
        m.transforms.push_back(transform("base_link", "arm_base", 0.0, 0.0, 0.3, t * 0.5));
        m.transforms.push_back(transform("arm_base", "arm_tool", 0.4, 0.0, 0.2, std::sin(t)));
      }
      tf_pub->publish(m);
    });

  if (!nav2) {
    // The robot and camera frames of the robot and image displays.
    tf2_msgs::msg::TFMessage s;
    s.transforms.push_back(transform("map", "panda_link0", 1.5, -1.0, 0.0, 0.6));
    auto optical = transform("camera", "camera_optical", 0.0, 0.0, 0.0, 0.0);
    optical.transform.rotation.x = -0.5;
    optical.transform.rotation.y = 0.5;
    optical.transform.rotation.z = -0.5;
    optical.transform.rotation.w = 0.5;
    s.transforms.push_back(optical);
    tf_static_pub->publish(s);
    displays_scene::Scene scene{node, [&](double f, std::function<void()> fn) {every(f, std::move(fn));}, [&](double own) {return hz(own);}, sustained, t0, reliable, sensor, prefix};
    displays_scene::add(scene);
  }

  Rng scan_rng(5);
  auto scan_pub = node->create_publisher<sensor_msgs::msg::LaserScan>(name("/scan", "scan"), sensor);
  every(hz(10.0), [&, t0]() {scan_pub->publish(make_scan(nav2 ? 720 : 360, seconds() - t0, scan_rng));});

  auto plan_pub = node->create_publisher<nav_msgs::msg::Path>(name("/plan", "path"), reliable);
  const auto plan = make_plan(nav2 ? 200 : 100);
  every(hz(1.0), [&]() {
      auto p = plan;
      p.header.stamp = now_stamp();
      plan_pub->publish(p);
    });

  auto footprint_pub = node->create_publisher<geometry_msgs::msg::PolygonStamped>(name("/local_costmap/published_footprint", "polygon"), reliable);
  every(hz(10.0), [&]() {footprint_pub->publish(make_footprint());});

  auto marker_pub = node->create_publisher<visualization_msgs::msg::MarkerArray>(name("/markers", "markers"), reliable);
  const auto markers = make_markers(sustained ? 200 : 0);
  every(hz(2.0), [&]() {
      auto m = markers;
      const auto stamp = now_stamp();
      for (auto & k : m.markers) {k.header.stamp = stamp;}
      marker_pub->publish(m);
    });

  // Maps: the whole grid latched, and updates of patches of it.
  const uint32_t main_size = map_size != 0 ? map_size : (nav2 ? 2000 : (sustained ? 1000 : 200));
  const double main_res = nav2 ? 0.05 : 0.05;
  auto map_pub = node->create_publisher<nav_msgs::msg::OccupancyGrid>(name("/map", "map"), latched);
  auto map_update_pub = node->create_publisher<map_msgs::msg::OccupancyGridUpdate>(name("/map_updates", "map_updates"), reliable);
  const auto the_map = make_map(main_size, main_res, "map", false);
  map_pub->publish(the_map);
  if (sustained) {
    every(rate, [&]() {
        auto m = the_map;
        m.header.stamp = now_stamp();
        map_pub->publish(m);
      });
  }
  every(hz(2.0), [&, t0]() {map_update_pub->publish(make_update(the_map, 40, 30, seconds() - t0));});

  const uint32_t cost_size = nav2 ? 2000 : (sustained ? 400 : 200);
  auto cost_pub = node->create_publisher<nav_msgs::msg::OccupancyGrid>(name("/global_costmap/costmap", "costmap"), latched);
  auto cost_update_pub = node->create_publisher<map_msgs::msg::OccupancyGridUpdate>(name("/global_costmap/costmap_updates", "costmap_updates"), reliable);
  const auto the_cost = make_map(cost_size, main_res, "map", true);
  cost_pub->publish(the_cost);
  every(hz(nav2 ? 5.0 : 2.0), [&, t0]() {cost_update_pub->publish(make_update(the_cost, 100, 100, seconds() - t0));});
  if (sustained) {
    every(rate, [&]() {
        auto m = the_cost;
        m.header.stamp = now_stamp();
        cost_pub->publish(m);
      });
  }
  if (nav2) {
    // The local costmap rolls with the robot: a small grid in odom, whole at 2 Hz, with updates.
    auto local_pub = node->create_publisher<nav_msgs::msg::OccupancyGrid>("/local_costmap/costmap", latched);
    auto local_update_pub = node->create_publisher<map_msgs::msg::OccupancyGridUpdate>("/local_costmap/costmap_updates", reliable);
    const auto local = std::make_shared<const nav_msgs::msg::OccupancyGrid>(make_map(200, 0.05, "odom", true));
    local_pub->publish(*local);
    every(2.0, [local, local_pub]() {
        auto m = *local;
        m.header.stamp = now_stamp();
        local_pub->publish(m);
      });
    every(5.0, [local, local_update_pub, t0]() {local_update_pub->publish(make_update(*local, 50, 50, seconds() - t0));});
  }

  if (!nav2) {
    auto cloud_pub = node->create_publisher<sensor_msgs::msg::PointCloud2>(prefix + "/cloud", sensor);
    const auto cloud = std::make_shared<const sensor_msgs::msg::PointCloud2>(make_cloud(sustained ? 65536 : 20000, false));
    every(hz(5.0), [cloud, cloud_pub]() {
        auto c = *cloud;
        c.header.stamp = now_stamp();
        cloud_pub->publish(c);
      });
    auto cloud_rgb_pub = node->create_publisher<sensor_msgs::msg::PointCloud2>(prefix + "/cloud_rgb", sensor);
    const auto cloud_rgb = std::make_shared<const sensor_msgs::msg::PointCloud2>(make_cloud(20000, true));
    every(hz(5.0), [cloud_rgb, cloud_rgb_pub]() {
        auto c = *cloud_rgb;
        c.header.stamp = now_stamp();
        cloud_rgb_pub->publish(c);
      });

    auto pose_pub = node->create_publisher<geometry_msgs::msg::PoseStamped>(prefix + "/pose", reliable);
    every(hz(10.0), [pose_pub]() {
        geometry_msgs::msg::PoseStamped p;
        p.header = header("map");
        p.pose = make_pose(3.0, -1.5, 0.0, 0.8);
        pose_pub->publish(p);
      });

    auto array_pub = node->create_publisher<geometry_msgs::msg::PoseArray>(prefix + "/pose_array", reliable);
    auto particle_rng = std::make_shared<Rng>(11);
    const int particles = sustained ? 500 : 150;
    every(hz(5.0), [=]() {
        geometry_msgs::msg::PoseArray a;
        a.header = header("map");
        const Robot r = robot_in_map(seconds() - t0);
        for (int i = 0; i < particles; ++i) {
          a.poses.push_back(make_pose(r.x + particle_rng->normal() * 0.25, r.y + particle_rng->normal() * 0.25, 0.0, r.yaw + particle_rng->normal() * 0.2));
        }
        array_pub->publish(a);
      });

    auto cov_pub = node->create_publisher<geometry_msgs::msg::PoseWithCovarianceStamped>(prefix + "/pose_cov", reliable);
    every(hz(5.0), [cov_pub, t0]() {
        geometry_msgs::msg::PoseWithCovarianceStamped p;
        p.header = header("map");
        const Robot r = robot_in_map(seconds() - t0);
        p.pose.pose = make_pose(r.x, r.y, 0.0, r.yaw);
        p.pose.covariance[0] = 0.06;
        p.pose.covariance[1] = p.pose.covariance[6] = 0.03;
        p.pose.covariance[7] = 0.12;
        p.pose.covariance[14] = 0.002;
        p.pose.covariance[35] = 0.05;
        cov_pub->publish(p);
      });

    auto odom_pub = node->create_publisher<nav_msgs::msg::Odometry>(prefix + "/odom", reliable);
    every(hz(10.0), [odom_pub, t0]() {
        nav_msgs::msg::Odometry o;
        o.header = header("odom");
        o.child_frame_id = "base_link";
        const Robot r = robot_in_odom(seconds() - t0);
        o.pose.pose = make_pose(r.x, r.y, 0.0, r.yaw);
        o.pose.covariance[0] = 0.02;
        o.pose.covariance[7] = 0.03;
        o.pose.covariance[14] = 0.001;
        o.twist.twist.linear.x = 0.31;
        odom_pub->publish(o);
      });

    auto marker_one_pub = node->create_publisher<visualization_msgs::msg::Marker>(prefix + "/marker", reliable);
    every(hz(5.0), [marker_one_pub, t0]() {
        auto m = marker(1, visualization_msgs::msg::Marker::SPHERE, 0, 0, 0.3, 0.4, 0.4, 0.4, rgba(1, 0.3f, 0.2f, 1));
        const Robot r = robot_in_map(seconds() - t0);
        m.pose = make_pose(r.x, r.y, 0.4, 0);
        m.lifetime.sec = 1;
        marker_one_pub->publish(m);
      });
  }

  std::this_thread::sleep_for(std::chrono::seconds(1));
  std::printf("scene_publisher ready\n");
  std::fflush(stdout);
  const auto start = std::chrono::steady_clock::now();
  for (auto & task : tasks) {task.next = 0.0;}
  while (rclcpp::ok()) {
    const double now = std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
    double soonest = 1e9;
    for (auto & task : tasks) {
      if (task.next <= now) {
        try {
          task.run();
        } catch (const rclcpp::exceptions::RCLError &) {
          if (rclcpp::ok()) {throw;}
        }
        task.next += task.period;
        if (task.next < now - 1.0) {task.next = now + task.period;}
      }
      soonest = std::min(soonest, task.next);
    }
    const double wait = soonest - std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count();
    if (wait > 0) {std::this_thread::sleep_for(std::chrono::duration<double>(std::min(wait, 0.05)));}
  }
  rclcpp::shutdown();
  return 0;
}
