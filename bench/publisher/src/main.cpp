// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Benchmark publisher. Each stream is `topic,type,rate_hz` with type joint_state, pointcloud or
// image. Every message carries its publish time (system clock) in header.stamp and its sequence
// number in header.frame_id. Images are a solid colour derived from the sequence number so a
// frame counter can be read back from screen pixels. Every publish is logged to --log as
// `topic,seq,counter,time_ns`, written when the program stops.

#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "rclcpp/rclcpp.hpp"
#include "sensor_msgs/msg/image.hpp"
#include "sensor_msgs/msg/joint_state.hpp"
#include "sensor_msgs/msg/point_cloud2.hpp"

namespace
{

constexpr int kCounterModulus = 512;
constexpr int kLevelStep = 32;
constexpr int kLevelBase = 16;
constexpr uint32_t kImageWidth = 640;
constexpr uint32_t kImageHeight = 480;
constexpr uint32_t kCloudPoints = 65536;
constexpr uint32_t kCloudPointStep = 16;

struct Stream
{
  std::string topic;
  std::string type;
  double rate_hz;
};

struct LogEntry
{
  uint64_t seq;
  int counter;
  int64_t time_ns;
};

int64_t now_ns()
{
  return std::chrono::duration_cast<std::chrono::nanoseconds>(
    std::chrono::system_clock::now().time_since_epoch()).count();
}

builtin_interfaces::msg::Time to_stamp(int64_t ns)
{
  builtin_interfaces::msg::Time t;
  t.sec = static_cast<int32_t>(ns / 1000000000LL);
  t.nanosec = static_cast<uint32_t>(ns % 1000000000LL);
  return t;
}

// Three channels with eight levels each encode a counter in [0, 512).
void counter_to_rgb(int counter, uint8_t rgb[3])
{
  rgb[0] = static_cast<uint8_t>(kLevelBase + kLevelStep * ((counter >> 6) & 7));
  rgb[1] = static_cast<uint8_t>(kLevelBase + kLevelStep * ((counter >> 3) & 7));
  rgb[2] = static_cast<uint8_t>(kLevelBase + kLevelStep * (counter & 7));
}

std::vector<Stream> parse_streams(const std::vector<std::string> & specs)
{
  std::vector<Stream> out;
  for (const auto & spec : specs) {
    std::stringstream ss(spec);
    std::string topic, type, rate;
    std::getline(ss, topic, ',');
    std::getline(ss, type, ',');
    std::getline(ss, rate, ',');
    if (topic.empty() || type.empty() || rate.empty()) {
      throw std::runtime_error("bad --pub " + spec);
    }
    if (type != "joint_state" && type != "pointcloud" && type != "image") {
      throw std::runtime_error("unknown type " + type);
    }
    out.push_back({topic, type, std::stod(rate)});
  }
  return out;
}

class Runner
{
public:
  Runner(rclcpp::Node::SharedPtr node, const Stream & stream)
  : node_(node), stream_(stream)
  {
    // Reliable QoS makes rmw_zenoh block rather than drop a message that fragments across batches.
    rclcpp::QoS qos = rclcpp::QoS(rclcpp::KeepLast(5)).reliable();
    if (stream.type == "joint_state") {
      js_pub_ = node->create_publisher<sensor_msgs::msg::JointState>(stream.topic, qos);
    } else if (stream.type == "pointcloud") {
      pc_pub_ = node->create_publisher<sensor_msgs::msg::PointCloud2>(stream.topic, qos);
      prepare_cloud();
    } else {
      img_pub_ = node->create_publisher<sensor_msgs::msg::Image>(stream.topic, qos);
    }
  }

  void run()
  {
    const auto period = std::chrono::duration_cast<std::chrono::steady_clock::duration>(
      std::chrono::duration<double>(1.0 / stream_.rate_hz));
    auto next = std::chrono::steady_clock::now() + period;
    while (rclcpp::ok()) {
      std::this_thread::sleep_until(next);
      next += period;
      try {
        publish_one();
      } catch (const rclcpp::exceptions::RCLError &) {
        // Publishing fails while the context shuts down; anything else is a real error. The
        // context is invalidated shortly after the signal handler runs, so allow it a moment.
        std::this_thread::sleep_for(std::chrono::milliseconds(200));
        if (rclcpp::ok()) {
          throw;
        }
      }
    }
  }

  const std::string & topic() const {return stream_.topic;}
  const std::vector<LogEntry> & log() const {return log_;}

private:
  void prepare_cloud()
  {
    cloud_.height = 1;
    cloud_.width = kCloudPoints;
    cloud_.is_bigendian = false;
    cloud_.is_dense = true;
    cloud_.point_step = kCloudPointStep;
    cloud_.row_step = kCloudPointStep * kCloudPoints;
    const char * names[4] = {"x", "y", "z", "intensity"};
    for (uint32_t i = 0; i < 4; ++i) {
      sensor_msgs::msg::PointField f;
      f.name = names[i];
      f.offset = i * 4;
      f.datatype = sensor_msgs::msg::PointField::FLOAT32;
      f.count = 1;
      cloud_.fields.push_back(f);
    }
    cloud_.data.resize(static_cast<size_t>(kCloudPoints) * kCloudPointStep);
    uint32_t state = 12345;
    for (uint32_t p = 0; p < kCloudPoints; ++p) {
      float v[4];
      for (int k = 0; k < 4; ++k) {
        state = state * 1664525u + 1013904223u;
        v[k] = static_cast<float>(state >> 8) / static_cast<float>(1 << 24) * 10.0f;
      }
      std::memcpy(&cloud_.data[p * kCloudPointStep], v, sizeof(v));
    }
  }

  void publish_one()
  {
    const uint64_t seq = seq_++;
    const int counter = static_cast<int>(seq % kCounterModulus);
    const int64_t t = now_ns();
    const std::string frame = std::to_string(seq);
    if (js_pub_) {
      sensor_msgs::msg::JointState m;
      m.header.stamp = to_stamp(t);
      m.header.frame_id = frame;
      const double phase = static_cast<double>(seq) * 0.05;
      for (int j = 0; j < 6; ++j) {
        m.name.push_back("joint" + std::to_string(j));
        m.position.push_back(std::sin(phase + j));
        m.velocity.push_back(std::cos(phase + j));
        m.effort.push_back(0.1 * j);
      }
      js_pub_->publish(m);
    } else if (pc_pub_) {
      cloud_.header.stamp = to_stamp(t);
      cloud_.header.frame_id = frame;
      pc_pub_->publish(cloud_);
    } else {
      auto m = std::make_unique<sensor_msgs::msg::Image>();
      m->header.frame_id = frame;
      m->height = kImageHeight;
      m->width = kImageWidth;
      m->encoding = "rgb8";
      m->is_bigendian = false;
      m->step = kImageWidth * 3;
      m->data.resize(static_cast<size_t>(m->step) * kImageHeight);
      uint8_t rgb[3];
      counter_to_rgb(counter, rgb);
      for (size_t i = 0; i < m->data.size(); i += 3) {
        m->data[i] = rgb[0];
        m->data[i + 1] = rgb[1];
        m->data[i + 2] = rgb[2];
      }
      // The stamp is taken after the fill so it is the moment the message is handed to rclcpp.
      const int64_t t_pub = now_ns();
      m->header.stamp = to_stamp(t_pub);
      img_pub_->publish(std::move(m));
      log_.push_back({seq, counter, t_pub});
      return;
    }
    log_.push_back({seq, counter, t});
  }

  rclcpp::Node::SharedPtr node_;
  Stream stream_;
  uint64_t seq_ = 0;
  std::vector<LogEntry> log_;
  rclcpp::Publisher<sensor_msgs::msg::JointState>::SharedPtr js_pub_;
  rclcpp::Publisher<sensor_msgs::msg::PointCloud2>::SharedPtr pc_pub_;
  rclcpp::Publisher<sensor_msgs::msg::Image>::SharedPtr img_pub_;
  sensor_msgs::msg::PointCloud2 cloud_;
};

}  // namespace

int main(int argc, char ** argv)
{
  std::vector<std::string> specs;
  std::string log_path;
  for (int i = 1; i < argc; ++i) {
    const std::string a = argv[i];
    if (a == "--pub" && i + 1 < argc) {
      specs.push_back(argv[++i]);
    } else if (a == "--log" && i + 1 < argc) {
      log_path = argv[++i];
    }
  }
  if (specs.empty() || log_path.empty()) {
    std::fprintf(stderr, "usage: bench_publisher --pub topic,type,rate_hz ... --log file\n");
    return 2;
  }
  rclcpp::init(argc, argv);
  auto node = std::make_shared<rclcpp::Node>("bench_publisher");
  std::vector<std::unique_ptr<Runner>> runners;
  for (const auto & s : parse_streams(specs)) {
    runners.push_back(std::make_unique<Runner>(node, s));
  }
  // Give discovery a moment so the first messages are not published into the void.
  std::this_thread::sleep_for(std::chrono::seconds(1));
  std::printf("bench_publisher ready\n");
  std::fflush(stdout);
  std::atomic<bool> failed{false};
  std::vector<std::thread> threads;
  for (auto & r : runners) {
    threads.emplace_back([&r, &failed]() {
        try {
          r->run();
        } catch (const std::exception & e) {
          std::fprintf(stderr, "bench_publisher: %s\n", e.what());
          failed = true;
        }
      });
  }
  for (auto & t : threads) {
    t.join();
  }
  std::ofstream out(log_path);
  for (const auto & r : runners) {
    for (const auto & e : r->log()) {
      out << r->topic() << ',' << e.seq << ',' << e.counter << ',' << e.time_ns << '\n';
    }
  }
  out.close();
  rclcpp::shutdown();
  return failed ? 1 : 0;
}
