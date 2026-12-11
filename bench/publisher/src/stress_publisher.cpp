// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Publishes one load of the `stress` scenario with rclcpp: a stream whose size and rate are set on
// the command line, so the scenario can find where each path of the viewer stops keeping up. Every
// message is built once and only its stamp (and for TF, scans and poses the values) changes between publishes.
//
//   stress_publisher cloud    --points N --rate HZ [--frame F]        PointCloud2 x, y, z, intensity (float32) on /stress/cloud
//   stress_publisher markers  --count N --rate HZ                     MarkerArray of mixed types on /stress/markers
//   stress_publisher tf       --count N --rate HZ                     TFMessage of N frames (a tree under map) on /tf
//   stress_publisher map      --width W --height H --rate HZ [--updates W] [--update-rate HZ]
//                                                                     OccupancyGrid on /stress/map (latched; republished at
//                                                                     --rate when > 0) and square updates on /stress/map_updates
//   stress_publisher image    --width W --height H --rate HZ --count C [--jpeg]
//                                                                     C rgb8 Image (or JPEG CompressedImage) streams on /stress/image_k
//   stress_publisher bytes    --size N --rate HZ                      std_msgs/UInt8MultiArray on /stress/bytes
//   stress_publisher scan     --beams N --rate HZ                     sensor_msgs/LaserScan of N beams over 270 degrees on /stress/scan
//   stress_publisher poses    --count N --rate HZ                     geometry_msgs/PoseArray of N poses on /stress/poses
//   stress_publisher small    --rate HZ                               geometry_msgs/PointStamped on /stress/small (timer batches of
//                                                                     up to 10 per millisecond tick for rates above 1 kHz)

#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include "image_codec.hpp"
#include "geometry_msgs/msg/point_stamped.hpp"
#include "geometry_msgs/msg/pose_array.hpp"
#include "map_msgs/msg/occupancy_grid_update.hpp"
#include "nav_msgs/msg/occupancy_grid.hpp"
#include "rclcpp/rclcpp.hpp"
#include "sensor_msgs/msg/compressed_image.hpp"
#include "sensor_msgs/msg/image.hpp"
#include "sensor_msgs/msg/laser_scan.hpp"
#include "sensor_msgs/msg/point_cloud2.hpp"
#include "sensor_msgs/msg/point_field.hpp"
#include "std_msgs/msg/u_int8_multi_array.hpp"
#include "tf2_msgs/msg/tf_message.hpp"
#include "visualization_msgs/msg/marker_array.hpp"

namespace
{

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

double arg(const std::map<std::string, std::string> & a, const std::string & k, double def)
{
  auto it = a.find(k);
  return it == a.end() ? def : std::strtod(it->second.c_str(), nullptr);
}

std::string sarg(const std::map<std::string, std::string> & a, const std::string & k, const std::string & def)
{
  auto it = a.find(k);
  return it == a.end() ? def : it->second;
}

std::chrono::nanoseconds period(double hz)
{
  return std::chrono::nanoseconds(static_cast<int64_t>(1e9 / std::max(0.001, hz)));
}

sensor_msgs::msg::PointCloud2 make_cloud(size_t n, const std::string & frame)
{
  sensor_msgs::msg::PointCloud2 c;
  c.header.frame_id = frame;
  c.height = 1;
  c.width = static_cast<uint32_t>(n);
  const char * names[] = {"x", "y", "z", "intensity"};
  for (uint32_t i = 0; i < 4; ++i) {
    sensor_msgs::msg::PointField f;
    f.name = names[i];
    f.offset = i * 4;
    f.datatype = sensor_msgs::msg::PointField::FLOAT32;
    f.count = 1;
    c.fields.push_back(f);
  }
  c.is_bigendian = false;
  c.point_step = 16;
  c.row_step = static_cast<uint32_t>(16 * n);
  c.is_dense = true;
  c.data.resize(16 * n);
  auto * p = reinterpret_cast<float *>(c.data.data());
  // A sphere shell of radius 5 with a ripple, on a Fibonacci lattice.
  const double golden = kPi * (3.0 - std::sqrt(5.0));
  for (size_t i = 0; i < n; ++i) {
    const double z = 1.0 - 2.0 * (static_cast<double>(i) + 0.5) / static_cast<double>(n);
    const double r = std::sqrt(1.0 - z * z);
    const double th = golden * static_cast<double>(i);
    const double rad = 5.0 + 0.2 * std::sin(12.0 * th);
    p[4 * i] = static_cast<float>(rad * r * std::cos(th));
    p[4 * i + 1] = static_cast<float>(rad * r * std::sin(th));
    p[4 * i + 2] = static_cast<float>(rad * z);
    p[4 * i + 3] = static_cast<float>((i * 37) % 256);
  }
  return c;
}

visualization_msgs::msg::MarkerArray make_markers(size_t n)
{
  using visualization_msgs::msg::Marker;
  visualization_msgs::msg::MarkerArray a;
  a.markers.reserve(n);
  const int side = static_cast<int>(std::ceil(std::sqrt(static_cast<double>(n))));
  // Mixed types in the proportions of a busy planning scene: mostly solids, some lines and arrows, a few labels.
  for (size_t i = 0; i < n; ++i) {
    Marker m;
    m.header.frame_id = "map";
    m.ns = "stress";
    m.id = static_cast<int32_t>(i);
    m.action = Marker::ADD;
    const int k = static_cast<int>(i % 20);
    m.type = k < 6 ? Marker::CUBE : k < 10 ? Marker::SPHERE : k < 13 ? Marker::CYLINDER : k < 16 ? Marker::ARROW : k < 19 ? Marker::LINE_STRIP : Marker::TEXT_VIEW_FACING;
    m.pose.position.x = (static_cast<int>(i % side) - side / 2) * 0.3;
    m.pose.position.y = (static_cast<int>(i / side) - side / 2) * 0.3;
    m.pose.orientation.w = 1.0;
    m.scale.x = m.type == Marker::ARROW ? 0.25 : m.type == Marker::LINE_STRIP ? 0.02 : 0.15;
    m.scale.y = m.type == Marker::ARROW ? 0.04 : 0.15;
    m.scale.z = m.type == Marker::ARROW ? 0.04 : 0.15;
    m.color.r = static_cast<float>((i * 13) % 255) / 255.0f;
    m.color.g = static_cast<float>((i * 7) % 255) / 255.0f;
    m.color.b = 0.6f;
    m.color.a = 1.0f;
    if (m.type == Marker::LINE_STRIP) {
      for (int j = 0; j < 8; ++j) {
        geometry_msgs::msg::Point p;
        p.x = 0.02 * j;
        p.y = 0.05 * std::sin(j);
        m.points.push_back(p);
      }
    }
    if (m.type == Marker::TEXT_VIEW_FACING) {
      m.text = "m" + std::to_string(i);
      m.scale.z = 0.1;
    }
    a.markers.push_back(m);
  }
  return a;
}

}  // namespace

int main(int argc, char ** argv)
{
  rclcpp::init(argc, argv);
  const auto args = rclcpp::remove_ros_arguments(argc, argv);
  if (args.size() < 2) {
    std::fprintf(stderr, "usage: stress_publisher cloud|markers|tf|map|image|bytes|scan|poses|small [--key value ...]\n");
    return 2;
  }
  const std::string kind = args[1];
  std::map<std::string, std::string> a;
  for (size_t i = 2; i + 1 < args.size(); i += 2) {
    a[args[i].substr(2)] = args[i + 1];
  }
  for (size_t i = 2; i < args.size(); ++i) {
    if (args[i] == "--jpeg") {a["jpeg"] = "1";}
  }
  auto node = std::make_shared<rclcpp::Node>("stress_publisher");
  const double rate = arg(a, "rate", 10);
  const rclcpp::QoS reliable = rclcpp::QoS(rclcpp::KeepLast(5)).reliable();
  const rclcpp::QoS latched = rclcpp::QoS(rclcpp::KeepLast(1)).reliable().transient_local();
  const rclcpp::QoS sensor = rclcpp::SensorDataQoS();
  std::vector<rclcpp::TimerBase::SharedPtr> timers;
  std::vector<std::shared_ptr<void>> keep;

  if (kind == "cloud") {
    auto msg = std::make_shared<sensor_msgs::msg::PointCloud2>(make_cloud(static_cast<size_t>(arg(a, "points", 65536)), sarg(a, "frame", "map")));
    auto pub = node->create_publisher<sensor_msgs::msg::PointCloud2>("/stress/cloud", sensor);
    keep.push_back(msg);
    timers.push_back(node->create_wall_timer(period(rate), [pub, msg]() {
      msg->header.stamp = now_stamp();
      pub->publish(*msg);
    }));
  } else if (kind == "markers") {
    auto msg = std::make_shared<visualization_msgs::msg::MarkerArray>(make_markers(static_cast<size_t>(arg(a, "count", 1000))));
    auto pub = node->create_publisher<visualization_msgs::msg::MarkerArray>("/stress/markers", reliable);
    keep.push_back(msg);
    timers.push_back(node->create_wall_timer(period(rate), [pub, msg]() {
      const auto s = now_stamp();
      for (auto & m : msg->markers) {m.header.stamp = s;}
      pub->publish(*msg);
    }));
  } else if (kind == "tf") {
    const size_t n = static_cast<size_t>(arg(a, "count", 100));
    auto msg = std::make_shared<tf2_msgs::msg::TFMessage>();
    // A tree: frame i's parent is frame (i - 1) / 4, frame 0's parent is map.
    for (size_t i = 0; i < n; ++i) {
      geometry_msgs::msg::TransformStamped t;
      t.header.frame_id = i == 0 ? "map" : "f" + std::to_string((i - 1) / 4);
      t.child_frame_id = "f" + std::to_string(i);
      t.transform.rotation.w = 1.0;
      msg->transforms.push_back(t);
    }
    auto pub = node->create_publisher<tf2_msgs::msg::TFMessage>("/tf", rclcpp::QoS(rclcpp::KeepLast(100)).reliable());
    keep.push_back(msg);
    auto t0 = std::chrono::steady_clock::now();
    timers.push_back(node->create_wall_timer(period(rate), [pub, msg, t0]() {
      const auto s = now_stamp();
      const double t = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
      for (size_t i = 0; i < msg->transforms.size(); ++i) {
        auto & tr = msg->transforms[i];
        tr.header.stamp = s;
        const double ph = t + 0.37 * static_cast<double>(i);
        tr.transform.translation.x = i == 0 ? std::cos(0.3 * t) : 0.6 * std::cos(ph);
        tr.transform.translation.y = i == 0 ? std::sin(0.3 * t) : 0.6 * std::sin(ph);
        tr.transform.translation.z = i == 0 ? 0.0 : 0.1;
        tr.transform.rotation.z = std::sin(0.5 * ph);
        tr.transform.rotation.w = std::cos(0.5 * ph);
      }
      pub->publish(*msg);
    }));
  } else if (kind == "map") {
    const uint32_t w = static_cast<uint32_t>(arg(a, "width", 4000));
    const uint32_t h = static_cast<uint32_t>(arg(a, "height", 4000));
    auto msg = std::make_shared<nav_msgs::msg::OccupancyGrid>();
    msg->header.frame_id = "map";
    msg->info.resolution = 0.05f;
    msg->info.width = w;
    msg->info.height = h;
    msg->info.origin.position.x = -0.025 * w;
    msg->info.origin.position.y = -0.025 * h;
    msg->info.origin.orientation.w = 1.0;
    msg->data.resize(static_cast<size_t>(w) * h);
    for (size_t i = 0; i < msg->data.size(); ++i) {
      const size_t x = i % w;
      const size_t y = i / w;
      msg->data[i] = static_cast<int8_t>(((x / 40 + y / 40) % 7 == 0) ? 100 : ((x * y) % 97 == 0 ? -1 : (x + y) % 50));
    }
    // Republished maps go out volatile: a latched sample of many megabytes is delivered to a late
    // subscriber as a query reply, which the router drops when the link takes longer than its
    // fragment deadline.
    const bool repeat = rate > 0 && a.count("rate") > 0;
    auto pub = node->create_publisher<nav_msgs::msg::OccupancyGrid>("/stress/map", repeat ? reliable : latched);
    keep.push_back(msg);
    // The first publish waits for discovery, so that a subscriber that is already up receives it live.
    rclcpp::sleep_for(std::chrono::seconds(2));
    msg->header.stamp = now_stamp();
    pub->publish(*msg);
    if (repeat) {
      timers.push_back(node->create_wall_timer(period(rate), [pub, msg]() {
        msg->header.stamp = now_stamp();
        pub->publish(*msg);
      }));
    }
    const uint32_t uw = static_cast<uint32_t>(arg(a, "updates", 0));
    if (uw > 0) {
      auto upd = std::make_shared<map_msgs::msg::OccupancyGridUpdate>();
      upd->header.frame_id = "map";
      upd->width = uw;
      upd->height = uw;
      upd->data.resize(static_cast<size_t>(uw) * uw);
      auto upub = node->create_publisher<map_msgs::msg::OccupancyGridUpdate>("/stress/map_updates", reliable);
      keep.push_back(upd);
      auto k = std::make_shared<uint32_t>(0);
      timers.push_back(node->create_wall_timer(period(arg(a, "update-rate", 10)), [upub, upd, k, w, h, uw]() {
        upd->header.stamp = now_stamp();
        const uint32_t n = (*k)++;
        upd->x = static_cast<int32_t>((n * 97) % std::max<uint32_t>(1, w - uw));
        upd->y = static_cast<int32_t>((n * 61) % std::max<uint32_t>(1, h - uw));
        for (size_t i = 0; i < upd->data.size(); ++i) {upd->data[i] = static_cast<int8_t>((i + n) % 100);}
        upub->publish(*upd);
      }));
    }
  } else if (kind == "image") {
    const uint32_t w = static_cast<uint32_t>(arg(a, "width", 1920));
    const uint32_t h = static_cast<uint32_t>(arg(a, "height", 1080));
    const int count = static_cast<int>(arg(a, "count", 1));
    const bool jpeg = a.count("jpeg") > 0;
    std::vector<uint8_t> rgb(static_cast<size_t>(w) * h * 3);
    for (size_t y = 0; y < h; ++y) {
      for (size_t x = 0; x < w; ++x) {
        uint8_t * p = &rgb[(y * w + x) * 3];
        p[0] = static_cast<uint8_t>(x * 255 / w);
        p[1] = static_cast<uint8_t>(y * 255 / h);
        p[2] = static_cast<uint8_t>(((x / 32 + y / 32) % 2) * 200);
      }
    }
    for (int c = 0; c < count; ++c) {
      const std::string topic = "/stress/image_" + std::to_string(c);
      if (jpeg) {
        auto msg = std::make_shared<sensor_msgs::msg::CompressedImage>();
        msg->header.frame_id = "map";
        msg->format = "rgb8; jpeg compressed bgr8";
        msg->data = image_codec::jpeg(rgb, w, h, 85);
        auto pub = node->create_publisher<sensor_msgs::msg::CompressedImage>(topic + "/compressed", sensor);
        keep.push_back(msg);
        timers.push_back(node->create_wall_timer(period(rate), [pub, msg]() {
          msg->header.stamp = now_stamp();
          pub->publish(*msg);
        }));
      } else {
        auto msg = std::make_shared<sensor_msgs::msg::Image>();
        msg->header.frame_id = "map";
        msg->width = w;
        msg->height = h;
        msg->encoding = "rgb8";
        msg->step = w * 3;
        msg->data = rgb;
        auto pub = node->create_publisher<sensor_msgs::msg::Image>(topic, sensor);
        keep.push_back(msg);
        timers.push_back(node->create_wall_timer(period(rate), [pub, msg]() {
          msg->header.stamp = now_stamp();
          pub->publish(*msg);
        }));
      }
    }
  } else if (kind == "bytes") {
    auto msg = std::make_shared<std_msgs::msg::UInt8MultiArray>();
    msg->data.resize(static_cast<size_t>(arg(a, "size", 1 << 20)));
    for (size_t i = 0; i < msg->data.size(); ++i) {msg->data[i] = static_cast<uint8_t>(i * 31);}
    auto pub = node->create_publisher<std_msgs::msg::UInt8MultiArray>("/stress/bytes", sensor);
    keep.push_back(msg);
    timers.push_back(node->create_wall_timer(period(rate), [pub, msg]() {pub->publish(*msg);}));
  } else if (kind == "scan") {
    const size_t n = static_cast<size_t>(arg(a, "beams", 1080));
    auto msg = std::make_shared<sensor_msgs::msg::LaserScan>();
    msg->header.frame_id = "map";
    msg->angle_min = static_cast<float>(-0.75 * kPi);
    msg->angle_max = static_cast<float>(0.75 * kPi);
    msg->angle_increment = static_cast<float>(1.5 * kPi / static_cast<double>(std::max<size_t>(1, n - 1)));
    msg->range_min = 0.05f;
    msg->range_max = 30.0f;
    msg->ranges.resize(n);
    msg->intensities.resize(n);
    auto pub = node->create_publisher<sensor_msgs::msg::LaserScan>("/stress/scan", sensor);
    keep.push_back(msg);
    auto tick = std::make_shared<uint64_t>(0);
    timers.push_back(node->create_wall_timer(period(rate), [pub, msg, tick]() {
      // A room-like outline that breathes, so every scan differs.
      const double phase = 0.01 * static_cast<double>((*tick)++);
      for (size_t i = 0; i < msg->ranges.size(); ++i) {
        const double th = msg->angle_min + msg->angle_increment * static_cast<double>(i);
        msg->ranges[i] = static_cast<float>(4.0 + 0.5 * std::sin(6.0 * th + phase));
        msg->intensities[i] = static_cast<float>((i * 37) % 256);
      }
      msg->header.stamp = now_stamp();
      pub->publish(*msg);
    }));
  } else if (kind == "poses") {
    const size_t n = static_cast<size_t>(arg(a, "count", 100));
    auto msg = std::make_shared<geometry_msgs::msg::PoseArray>();
    msg->header.frame_id = "map";
    msg->poses.resize(n);
    auto pub = node->create_publisher<geometry_msgs::msg::PoseArray>("/stress/poses", sensor);
    keep.push_back(msg);
    auto tick = std::make_shared<uint64_t>(0);
    timers.push_back(node->create_wall_timer(period(rate), [pub, msg, tick]() {
      // Poses on a circle, turning with every message.
      const double phase = 0.01 * static_cast<double>((*tick)++);
      const size_t count = msg->poses.size();
      for (size_t i = 0; i < count; ++i) {
        const double th = 2.0 * kPi * static_cast<double>(i) / static_cast<double>(count) + phase;
        auto & p = msg->poses[i];
        p.position.x = 4.0 * std::cos(th);
        p.position.y = 4.0 * std::sin(th);
        p.orientation.z = std::sin(0.5 * (th + 0.5 * kPi));
        p.orientation.w = std::cos(0.5 * (th + 0.5 * kPi));
      }
      msg->header.stamp = now_stamp();
      pub->publish(*msg);
    }));
  } else if (kind == "small") {
    auto pub = node->create_publisher<geometry_msgs::msg::PointStamped>("/stress/small", sensor);
    const int per_tick = rate > 1000 ? static_cast<int>(std::ceil(rate / 1000.0)) : 1;
    const double tick_hz = rate / per_tick;
    auto msg = std::make_shared<geometry_msgs::msg::PointStamped>();
    msg->header.frame_id = "map";
    keep.push_back(msg);
    timers.push_back(node->create_wall_timer(period(tick_hz), [pub, msg, per_tick]() {
      for (int i = 0; i < per_tick; ++i) {
        msg->header.stamp = now_stamp();
        msg->point.x += 0.001;
        pub->publish(*msg);
      }
    }));
  } else {
    std::fprintf(stderr, "unknown kind %s\n", kind.c_str());
    return 2;
  }
  std::printf("stress_publisher ready\n");
  std::fflush(stdout);
  rclcpp::spin(node);
  rclcpp::shutdown();
  return 0;
}
