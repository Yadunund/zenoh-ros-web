// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Publishes what a depth camera produces, raw and through the compressed transports, for the wire
// rows of the `stress` scenario and the decoder fixtures. The scene is a room with a table, boxes,
// a ball and a pillar, seen by a pinhole depth camera 1.2 m above the floor that pans between
// frames; depth is quantised to millimetres with noise that grows with the square of the distance,
// as a stereo or structured-light sensor reports it. A set of frames is rendered and encoded once at
// start and published in turn; only the stamp changes between publishes, so the publish rate does
// not depend on the encoder's speed.
//
//   wire_publisher cloud --width W --height H --rate HZ --transport raw|draco|zlib|zstd [--draco-bits B] [--frames K]
//       PointCloud2 (x, y, z, rgb; organised W x H) on /wire/cloud, or the point_cloud_transport plugin's
//       CompressedPointCloud2 on /wire/cloud/<transport>. The plugin encodes the frames and publishes them
//       on the publisher it advertises. --draco-bits > 0 sets draco's force_quantization with that many
//       bits for every attribute; 0 (the default) keeps the plugin's lossless default.
//   wire_publisher depth --width W --height H --rate HZ --format raw|png|rvl [--encoding 16UC1|32FC1] [--count C] [--frames K]
//       C streams: sensor_msgs/Image on /wire/depth_<k>, or image_transport's compressedDepth CompressedImage
//       (encoded by compressed_depth_image_transport with its default parameters) on /wire/depth_<k>/compressedDepth.
//   wire_publisher dump --out DIR [--width W --height H]
//       Writes frame 0 of every output above as CDR files (the bytes a subscriber receives) and exits.
//
// Every publishing mode prints "wire_publisher ready <topic> <bytes per message>" once it publishes.

#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <functional>
#include <limits>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include "compressed_depth_image_transport/codec.hpp"
#include "point_cloud_interfaces/msg/compressed_point_cloud2.hpp"
#include "point_cloud_transport/point_cloud_codec.hpp"
#include "point_cloud_transport/publisher_plugin.hpp"
#include "rclcpp/rclcpp.hpp"
#include "rclcpp/serialization.hpp"
#include "sensor_msgs/msg/compressed_image.hpp"
#include "sensor_msgs/msg/image.hpp"
#include "sensor_msgs/msg/point_cloud2.hpp"
#include "sensor_msgs/msg/point_field.hpp"

namespace
{

constexpr double kPi = 3.14159265358979323846;
constexpr double kMaxRange = 10.0;

struct V3
{
  double x, y, z;
};
V3 operator+(V3 a, V3 b) {return {a.x + b.x, a.y + b.y, a.z + b.z};}
V3 operator-(V3 a, V3 b) {return {a.x - b.x, a.y - b.y, a.z - b.z};}
V3 operator*(V3 a, double s) {return {a.x * s, a.y * s, a.z * s};}
double dot(V3 a, V3 b) {return a.x * b.x + a.y * b.y + a.z * b.z;}

struct Hit
{
  double t = std::numeric_limits<double>::infinity();
  V3 normal{0, 0, 1};
  std::array<double, 3> color{0.5, 0.5, 0.5};
};

struct Box
{
  V3 lo, hi;
  std::array<double, 3> color;
};

// The ray's entry into an axis-aligned box from outside.
void hit_box(V3 o, V3 d, const Box & b, Hit & best)
{
  double t0 = 0.0, t1 = std::numeric_limits<double>::infinity();
  int axis = -1;
  const double os[3] = {o.x, o.y, o.z}, ds[3] = {d.x, d.y, d.z};
  const double lo[3] = {b.lo.x, b.lo.y, b.lo.z}, hi[3] = {b.hi.x, b.hi.y, b.hi.z};
  for (int i = 0; i < 3; ++i) {
    if (std::abs(ds[i]) < 1e-12) {
      if (os[i] < lo[i] || os[i] > hi[i]) {return;}
      continue;
    }
    double a = (lo[i] - os[i]) / ds[i], c = (hi[i] - os[i]) / ds[i];
    if (a > c) {std::swap(a, c);}
    if (a > t0) {t0 = a; axis = i;}
    t1 = std::min(t1, c);
    if (t0 > t1) {return;}
  }
  if (axis < 0 || t0 >= best.t) {return;}
  best.t = t0;
  best.normal = {axis == 0 ? -std::copysign(1.0, d.x) : 0.0, axis == 1 ? -std::copysign(1.0, d.y) : 0.0, axis == 2 ? -std::copysign(1.0, d.z) : 0.0};
  best.color = b.color;
}

void hit_sphere(V3 o, V3 d, V3 c, double r, std::array<double, 3> color, Hit & best)
{
  const V3 oc = o - c;
  const double b = dot(oc, d), q = dot(oc, oc) - r * r, disc = b * b - q;
  if (disc < 0) {return;}
  const double t = -b - std::sqrt(disc);
  if (t <= 0 || t >= best.t) {return;}
  best.t = t;
  best.normal = (o + d * t - c) * (1.0 / r);
  best.color = color;
}

// A vertical cylinder standing on the floor.
void hit_pillar(V3 o, V3 d, double cx, double cy, double r, double h, std::array<double, 3> color, Hit & best)
{
  const double ox = o.x - cx, oy = o.y - cy;
  const double a = d.x * d.x + d.y * d.y, b = ox * d.x + oy * d.y, q = ox * ox + oy * oy - r * r;
  const double disc = b * b - a * q;
  if (a < 1e-12 || disc < 0) {return;}
  const double t = (-b - std::sqrt(disc)) / a;
  const double z = o.z + d.z * t;
  if (t <= 0 || t >= best.t || z < 0 || z > h) {return;}
  best.t = t;
  best.normal = {(ox + d.x * t) / r, (oy + d.y * t) / r, 0};
  best.color = color;
}

// The inside of the room: the ray's exit through the floor, a wall or the ceiling.
void hit_room(V3 o, V3 d, Hit & best)
{
  const V3 lo{-1.0, -3.0, 0.0}, hi{7.0, 3.0, 2.8};
  const double os[3] = {o.x, o.y, o.z}, ds[3] = {d.x, d.y, d.z};
  const double los[3] = {lo.x, lo.y, lo.z}, his[3] = {hi.x, hi.y, hi.z};
  double t = std::numeric_limits<double>::infinity();
  int axis = 0;
  for (int i = 0; i < 3; ++i) {
    if (std::abs(ds[i]) < 1e-12) {continue;}
    const double ti = ((ds[i] > 0 ? his[i] : los[i]) - os[i]) / ds[i];
    if (ti < t) {t = ti; axis = i;}
  }
  if (t >= best.t) {return;}
  best.t = t;
  const V3 p = o + d * t;
  if (axis == 2 && d.z < 0) {
    // A tiled floor.
    const bool tile = (static_cast<int>(std::floor(p.x * 2)) + static_cast<int>(std::floor(p.y * 2))) & 1;
    best.color = tile ? std::array<double, 3>{0.62, 0.58, 0.52} : std::array<double, 3>{0.52, 0.48, 0.43};
    best.normal = {0, 0, 1};
  } else if (axis == 2) {
    best.color = {0.85, 0.85, 0.85};
    best.normal = {0, 0, -1};
  } else {
    best.color = axis == 0 ? std::array<double, 3>{0.75, 0.72, 0.62} : std::array<double, 3>{0.55, 0.65, 0.72};
    best.normal = {axis == 0 ? -std::copysign(1.0, d.x) : 0.0, axis == 1 ? -std::copysign(1.0, d.y) : 0.0, 0};
  }
}

const std::vector<Box> & boxes()
{
  static const std::vector<Box> b = {
    {{2.5, 0.4, 0.70}, {4.0, 1.6, 0.76}, {0.55, 0.36, 0.2}},   // table top
    {{2.55, 0.45, 0.0}, {2.65, 0.55, 0.70}, {0.3, 0.3, 0.3}},  // table legs
    {{3.85, 0.45, 0.0}, {3.95, 0.55, 0.70}, {0.3, 0.3, 0.3}},
    {{2.55, 1.45, 0.0}, {2.65, 1.55, 0.70}, {0.3, 0.3, 0.3}},
    {{3.85, 1.45, 0.0}, {3.95, 1.55, 0.70}, {0.3, 0.3, 0.3}},
    {{2.8, -1.6, 0.0}, {3.6, -0.9, 0.8}, {0.8, 0.6, 0.3}},     // boxes
    {{2.95, -1.45, 0.8}, {3.45, -1.05, 1.2}, {0.85, 0.7, 0.4}},
    {{5.5, 1.8, 0.0}, {6.8, 2.9, 1.9}, {0.35, 0.4, 0.5}},      // a shelf
  };
  return b;
}

// A hash of the pixel and frame, uniform in [0, 1).
double noise01(uint32_t a, uint32_t b, uint32_t c)
{
  uint32_t h = a * 0x9E3779B1u ^ (b + 0x7F4A7C15u) * 0x85EBCA77u ^ (c + 0x165667B1u) * 0xC2B2AE3Du;
  h ^= h >> 15;
  h *= 0x2C1B3C6Du;
  h ^= h >> 12;
  h *= 0x297A2D39u;
  h ^= h >> 15;
  return static_cast<double>(h) / 4294967296.0;
}

// One rendered frame: the depth along the optical axis in millimetres (0 where nothing is in range),
// the point in the map frame and its colour.
struct Frame
{
  uint32_t width = 0, height = 0;
  std::vector<uint16_t> depth_mm;
  std::vector<float> xyz;
  std::vector<uint32_t> rgb;
};

Frame render(uint32_t w, uint32_t h, int k, int frames)
{
  Frame f;
  f.width = w;
  f.height = h;
  f.depth_mm.resize(static_cast<size_t>(w) * h);
  f.xyz.resize(static_cast<size_t>(w) * h * 3);
  f.rgb.resize(static_cast<size_t>(w) * h);
  const double yaw = 0.25 * std::sin(2.0 * kPi * k / std::max(1, frames));
  const double pitch = 0.22;
  // Camera axes in the map frame: forward, right, down (image rows run top to bottom).
  const V3 fwd{std::cos(pitch) * std::cos(yaw), std::cos(pitch) * std::sin(yaw), -std::sin(pitch)};
  const V3 right{std::sin(yaw), -std::cos(yaw), 0};
  const V3 down{-std::sin(pitch) * std::cos(yaw), -std::sin(pitch) * std::sin(yaw), -std::cos(pitch)};
  const V3 eye{0.0, 0.0, 1.2};
  // A 87 x 58 degree field of view, as a common stereo depth camera has.
  const double fx = 0.5 * w / std::tan(0.5 * 87.0 * kPi / 180.0);
  const double fy = 0.5 * h / std::tan(0.5 * 58.0 * kPi / 180.0);
  const V3 light{-0.4, 0.3, 0.86};
  for (uint32_t v = 0; v < h; ++v) {
    for (uint32_t u = 0; u < w; ++u) {
      const double xn = (u + 0.5 - 0.5 * w) / fx, yn = (v + 0.5 - 0.5 * h) / fy;
      V3 d = fwd + right * xn + down * yn;
      d = d * (1.0 / std::sqrt(dot(d, d)));
      Hit hit;
      hit_room(eye, d, hit);
      for (const auto & b : boxes()) {hit_box(eye, d, b, hit);}
      hit_sphere(eye, d, {4.6, -0.2, 0.35}, 0.35, {0.8, 0.2, 0.15}, hit);
      hit_pillar(eye, d, 5.6, -2.0, 0.25, 2.8, {0.7, 0.7, 0.68}, hit);
      const size_t i = static_cast<size_t>(v) * w + u;
      const double along = dot(d, fwd);
      double z = hit.t * along;
      // Depth noise of a stereo sensor: sigma grows with the square of the distance.
      const double n = (noise01(u, v, static_cast<uint32_t>(k)) + noise01(v, u, static_cast<uint32_t>(k) + 7) - 1.0) * 0.0025 * z * z;
      z += n;
      if (!(z > 0.2 && z < kMaxRange)) {
        f.depth_mm[i] = 0;
        f.xyz[3 * i] = f.xyz[3 * i + 1] = f.xyz[3 * i + 2] = std::numeric_limits<float>::quiet_NaN();
        f.rgb[i] = 0;
        continue;
      }
      const uint16_t mm = static_cast<uint16_t>(std::lround(z * 1000.0));
      f.depth_mm[i] = mm;
      const double zq = mm * 0.001;
      const V3 p = eye + d * (zq / along);
      f.xyz[3 * i] = static_cast<float>(p.x);
      f.xyz[3 * i + 1] = static_cast<float>(p.y);
      f.xyz[3 * i + 2] = static_cast<float>(p.z);
      const double shade = 0.45 + 0.55 * std::max(0.0, dot(hit.normal, light));
      const auto c = [&](int j) {return static_cast<uint32_t>(std::min(255.0, 255.0 * hit.color[j] * shade));};
      f.rgb[i] = (c(0) << 16) | (c(1) << 8) | c(2);
    }
  }
  return f;
}

sensor_msgs::msg::PointCloud2 to_cloud(const Frame & f, const std::string & frame_id)
{
  sensor_msgs::msg::PointCloud2 c;
  c.header.frame_id = frame_id;
  c.height = f.height;
  c.width = f.width;
  const char * names[] = {"x", "y", "z", "rgb"};
  for (uint32_t i = 0; i < 4; ++i) {
    sensor_msgs::msg::PointField pf;
    pf.name = names[i];
    pf.offset = i * 4;
    pf.datatype = sensor_msgs::msg::PointField::FLOAT32;
    pf.count = 1;
    c.fields.push_back(pf);
  }
  c.is_bigendian = false;
  c.point_step = 16;
  c.row_step = 16 * f.width;
  const size_t n = static_cast<size_t>(f.width) * f.height;
  c.data.resize(16 * n);
  bool dense = true;
  for (size_t i = 0; i < n; ++i) {
    std::memcpy(&c.data[16 * i], &f.xyz[3 * i], 12);
    std::memcpy(&c.data[16 * i + 12], &f.rgb[i], 4);
    if (std::isnan(f.xyz[3 * i])) {dense = false;}
  }
  c.is_dense = dense;
  return c;
}

sensor_msgs::msg::Image to_depth(const Frame & f, const std::string & encoding, const std::string & frame_id)
{
  sensor_msgs::msg::Image m;
  m.header.frame_id = frame_id;
  m.height = f.height;
  m.width = f.width;
  m.encoding = encoding;
  m.is_bigendian = 0;
  const size_t n = static_cast<size_t>(f.width) * f.height;
  if (encoding == "32FC1") {
    m.step = 4 * f.width;
    m.data.resize(4 * n);
    auto * out = reinterpret_cast<float *>(m.data.data());
    for (size_t i = 0; i < n; ++i) {
      out[i] = f.depth_mm[i] ? static_cast<float>(f.depth_mm[i] * 0.001) : std::numeric_limits<float>::quiet_NaN();
    }
  } else {
    m.step = 2 * f.width;
    m.data.resize(2 * n);
    std::memcpy(m.data.data(), f.depth_mm.data(), 2 * n);
  }
  return m;
}

// compressedDepth with the plugin's default parameters (depth_max 10, depth_quantization 100, png_level 9).
sensor_msgs::msg::CompressedImage compressed_depth(const sensor_msgs::msg::Image & img, const std::string & format)
{
  auto c = compressed_depth_image_transport::encodeCompressedDepthImage(img, format, 10.0, 100.0, 9);
  if (!c) {throw std::runtime_error("compressedDepth encoding failed");}
  return *c;
}

template<class M>
std::shared_ptr<rclcpp::SerializedMessage> serialize(const M & m)
{
  auto out = std::make_shared<rclcpp::SerializedMessage>();
  rclcpp::Serialization<M>().serialize_message(&m, out.get());
  return out;
}

builtin_interfaces::msg::Time now_stamp()
{
  const auto ns = std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
  builtin_interfaces::msg::Time t;
  t.sec = static_cast<int32_t>(ns / 1000000000LL);
  t.nanosec = static_cast<uint32_t>(ns % 1000000000LL);
  return t;
}

// The stamp is the first field of every message published here: bytes 4 to 12 of the little-endian CDR.
void set_stamp(rclcpp::SerializedMessage & m)
{
  const auto t = now_stamp();
  auto & rcl = m.get_rcl_serialized_message();
  std::memcpy(rcl.buffer + 4, &t.sec, 4);
  std::memcpy(rcl.buffer + 8, &t.nanosec, 4);
}

void write_file(const std::string & path, const rclcpp::SerializedMessage & m)
{
  std::ofstream out(path, std::ios::binary);
  const auto & rcl = m.get_rcl_serialized_message();
  out.write(reinterpret_cast<const char *>(rcl.buffer), static_cast<std::streamsize>(rcl.buffer_length));
  std::printf("wrote %s (%zu bytes)\n", path.c_str(), rcl.buffer_length);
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

// The draco plugin's parameters for a cloud on `topic` (plugin parameters are named after the plugin's topic).
std::vector<rclcpp::Parameter> draco_parameters(const std::string & topic, int bits)
{
  if (bits <= 0) {return {};}
  std::string base = topic.substr(1) + "/draco";
  for (auto & ch : base) {if (ch == '/') {ch = '.';}}
  return {
    rclcpp::Parameter(base + ".force_quantization", true),
    rclcpp::Parameter(base + ".quantization_POSITION", bits),
    rclcpp::Parameter(base + ".quantization_COLOR", bits),
    rclcpp::Parameter(base + ".quantization_GENERIC", bits),
  };
}

}  // namespace

int main(int argc, char ** argv)
{
  rclcpp::init(argc, argv);
  const auto args = rclcpp::remove_ros_arguments(argc, argv);
  if (args.size() < 2) {
    std::fprintf(stderr, "usage: wire_publisher cloud|depth|dump [--key value ...]\n");
    return 2;
  }
  const std::string mode = args[1];
  std::map<std::string, std::string> a;
  for (size_t i = 2; i + 1 < args.size(); i += 2) {a[args[i].substr(2)] = args[i + 1];}
  const uint32_t w = static_cast<uint32_t>(arg(a, "width", mode == "dump" ? 64 : 640));
  const uint32_t h = static_cast<uint32_t>(arg(a, "height", mode == "dump" ? 48 : 480));
  const int frames = mode == "dump" ? 1 : static_cast<int>(arg(a, "frames", 8));
  const double rate = arg(a, "rate", 10);
  const std::string frame_id = sarg(a, "frame", "map");
  const int draco_bits = static_cast<int>(arg(a, "draco-bits", 0));
  const std::string cloud_topic = "/wire/cloud";

  std::vector<Frame> rendered;
  for (int k = 0; k < frames; ++k) {rendered.push_back(render(w, h, k, frames));}

  if (mode == "dump") {
    const std::string out = sarg(a, "out", ".");
    const int bits = draco_bits > 0 ? draco_bits : 11;
    auto node = std::make_shared<rclcpp::Node>("wire_dump", rclcpp::NodeOptions().parameter_overrides(draco_parameters(cloud_topic, bits)));
    const auto cloud = to_cloud(rendered[0], frame_id);
    write_file(out + "/cloud_raw.cdr", *serialize(cloud));
    point_cloud_transport::PointCloudCodec codec;
    for (const std::string t : {"zlib", "zstd", "draco"}) {
      auto plugin = codec.getEncoderByName(t);
      if (!plugin) {throw std::runtime_error("no point_cloud_transport plugin " + t);}
      plugin->advertise(node, cloud_topic, rmw_qos_profile_sensor_data);
      const auto res = plugin->encode(cloud);
      if (!res || !res.value()) {throw std::runtime_error("encoding with " + t + " failed");}
      write_file(out + "/cloud_" + t + (t == "draco" ? "_q" + std::to_string(bits) : "") + ".cdr", *res.value().value());
    }
    // The plugin's lossless default.
    auto lossless = codec.getEncoderByName("draco");
    const auto res = lossless->encode(cloud);
    if (!res || !res.value()) {throw std::runtime_error("encoding with draco failed");}
    write_file(out + "/cloud_draco.cdr", *res.value().value());
    for (const std::string enc : {"16UC1", "32FC1"}) {
      const auto img = to_depth(rendered[0], enc, frame_id);
      write_file(out + "/depth_" + enc + "_raw.cdr", *serialize(img));
      for (const std::string fmt : {"png", "rvl"}) {write_file(out + "/depth_" + enc + "_" + fmt + ".cdr", *serialize(compressed_depth(img, fmt)));}
    }
    rclcpp::shutdown();
    return 0;
  }

  std::vector<rclcpp::TimerBase::SharedPtr> timers;
  rclcpp::Node::SharedPtr node;
  std::vector<std::shared_ptr<rclcpp::SerializedMessage>> payloads;
  rclcpp::PublisherBase::SharedPtr publisher;
  std::function<void(const rclcpp::SerializedMessage &)> publish;
  std::shared_ptr<point_cloud_transport::PublisherPlugin> plugin;
  point_cloud_transport::PointCloudCodec codec;
  const rclcpp::QoS sensor = rclcpp::SensorDataQoS();
  std::string topic;

  if (mode == "cloud") {
    const std::string transport = sarg(a, "transport", "raw");
    node = std::make_shared<rclcpp::Node>("wire_publisher", rclcpp::NodeOptions().parameter_overrides(draco_parameters(cloud_topic, draco_bits)));
    if (transport == "raw") {
      topic = cloud_topic;
      auto pub = node->create_publisher<sensor_msgs::msg::PointCloud2>(topic, sensor);
      publisher = pub;
      publish = [pub](const rclcpp::SerializedMessage & m) {pub->publish(m);};
      for (const auto & f : rendered) {payloads.push_back(serialize(to_cloud(f, frame_id)));}
    } else {
      plugin = codec.getEncoderByName(transport);
      if (!plugin) {throw std::runtime_error("no point_cloud_transport plugin " + transport);}
      plugin->advertise(node, cloud_topic, rmw_qos_profile_sensor_data);
      topic = plugin->getTopic();
      publisher = plugin->getPublisher();
      auto pub = std::dynamic_pointer_cast<rclcpp::Publisher<point_cloud_interfaces::msg::CompressedPointCloud2>>(publisher);
      if (!pub) {throw std::runtime_error("the " + transport + " plugin does not publish CompressedPointCloud2");}
      publish = [pub](const rclcpp::SerializedMessage & m) {pub->publish(m);};
      for (const auto & f : rendered) {
        const auto res = plugin->encode(to_cloud(f, frame_id));
        if (!res || !res.value()) {throw std::runtime_error("encoding with " + transport + " failed");}
        payloads.push_back(res.value().value());
      }
    }
  } else if (mode == "depth") {
    const std::string format = sarg(a, "format", "raw");
    const std::string encoding = sarg(a, "encoding", "16UC1");
    const int count = std::max(1, static_cast<int>(arg(a, "count", 1)));
    node = std::make_shared<rclcpp::Node>("wire_publisher");
    for (const auto & f : rendered) {
      const auto img = to_depth(f, encoding, frame_id);
      payloads.push_back(format == "raw" ? serialize(img) : serialize(compressed_depth(img, format)));
    }
    std::vector<std::function<void(const rclcpp::SerializedMessage &)>> pubs;
    for (int k = 0; k < count; ++k) {
      const std::string t = "/wire/depth_" + std::to_string(k) + (format == "raw" ? "" : "/compressedDepth");
      if (k == 0) {topic = t;}
      if (format == "raw") {
        auto pub = node->create_publisher<sensor_msgs::msg::Image>(t, sensor);
        pubs.push_back([pub](const rclcpp::SerializedMessage & m) {pub->publish(m);});
      } else {
        auto pub = node->create_publisher<sensor_msgs::msg::CompressedImage>(t, sensor);
        pubs.push_back([pub](const rclcpp::SerializedMessage & m) {pub->publish(m);});
      }
    }
    publish = [pubs](const rclcpp::SerializedMessage & m) {for (const auto & p : pubs) {p(m);}};
  } else {
    std::fprintf(stderr, "unknown mode %s\n", mode.c_str());
    return 2;
  }

  size_t total = 0;
  for (const auto & p : payloads) {total += p->get_rcl_serialized_message().buffer_length;}
  std::printf("wire_publisher ready %s %zu\n", topic.c_str(), total / payloads.size());
  std::fflush(stdout);
  auto next = std::make_shared<size_t>(0);
  const auto period = std::chrono::nanoseconds(static_cast<int64_t>(1e9 / std::max(0.001, rate)));
  timers.push_back(node->create_wall_timer(period, [publish, payloads, next]() {
    auto & m = *payloads[(*next)++ % payloads.size()];
    set_stamp(m);
    publish(m);
  }));
  rclcpp::spin(node);
  rclcpp::shutdown();
  return 0;
}
