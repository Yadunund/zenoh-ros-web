// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Publishes one message of each fixture type with fixed, deterministic values, repeatedly, so the
// capture tool (scripts/capture-fixtures.ts) can record the raw samples off the wire.
//
//   fixture_pub --set fixtures|bench --manifest <path>
//
// `fixtures` is the committed set: a small value of every type. `bench` is the large payloads
// of the codec benchmarks. The manifest lists `topic,type` per line for the subscriber side. The
// messages are built in several translation units to keep each compilation small.

#include "fixture_common.hpp"

namespace fixture
{
std::vector<Fixture> g_fixtures;
std::shared_ptr<rclcpp::Node> g_node;
}  // namespace fixture

using namespace fixture;

int main(int argc, char ** argv)
{
  rclcpp::init(argc, argv);
  std::string set = "fixtures";
  std::string manifest;
  for (int i = 1; i + 1 < argc; ++i) {
    if (std::string(argv[i]) == "--set") {set = argv[i + 1];}
    if (std::string(argv[i]) == "--manifest") {manifest = argv[i + 1];}
  }
  g_node = std::make_shared<rclcpp::Node>("fixture_pub");
  if (set == "fixtures") {
    add_basic();
    add_geometry();
    add_sensors();
    add_nav_viz();
    add_displays();
    add_misc();
    add_robot();
  } else if (set == "bench") {
    add_bench();
  } else {
    std::fprintf(stderr, "unknown --set %s\n", set.c_str());
    return 2;
  }
  if (!manifest.empty()) {
    std::ofstream out(manifest);
    for (const auto & f : g_fixtures) {out << f.topic << "," << f.type << "\n";}
  }
  std::printf("fixture_pub ready %zu\n", g_fixtures.size());
  std::fflush(stdout);
  while (rclcpp::ok()) {
    for (const auto & f : g_fixtures) {f.publish();}
    std::this_thread::sleep_for(std::chrono::milliseconds(200));
  }
  rclcpp::shutdown();
  return 0;
}
