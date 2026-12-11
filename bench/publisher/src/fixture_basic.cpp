// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

#include "fixture_common.hpp"

namespace fixture
{

void add_basic()
{
  std_msgs::msg::String s;
  s.data = "h\xc3\xa9llo w\xc3\xb6rld \xe2\x9c\x93 \xe6\x97\xa5\xe6\x9c\xac\xe8\xaa\x9e \xf0\x9f\x9a\x80";
  add("string_utf8", s);
  add("string_empty", std_msgs::msg::String());
  std_msgs::msg::String lng;
  lng.data = std::string(257, 'a') + "z";
  add("string_long", lng);
  add("header", header("base_link", 12, 999999999));
  std_msgs::msg::Bool b;
  b.data = true;
  add("bool", b);
  std_msgs::msg::Int8 i8;
  i8.data = -128;
  add("int8", i8);
  add("time", stamp(-5, 7));
  builtin_interfaces::msg::Duration d;
  d.sec = 3600;
  d.nanosec = 500;
  add("duration", d);
  rosgraph_msgs::msg::Clock clock;
  clock.clock = stamp(100, 200);
  add("clock", clock);
  std_msgs::msg::ColorRGBA c;
  c.r = 0.25f;
  c.g = 0.5f;
  c.b = 0.75f;
  c.a = 1.0f;
  add("color_rgba", c);

  // Layout labels of odd length put the following arrays at odd offsets.
  std_msgs::msg::Float64MultiArray f64;
  for (auto lbl : {std::string("rows"), std::string("c")}) {
    std_msgs::msg::MultiArrayDimension dim;
    dim.label = lbl;
    dim.size = 2;
    dim.stride = 6;
    f64.layout.dim.push_back(dim);
  }
  f64.layout.data_offset = 1;
  f64.data = {0.1, -2.5, 3.141592653589793, 1e-300, 1e300, -0.0, 7.0};
  add("float64_multi_array", f64);
  std_msgs::msg::Int32MultiArray i32;
  i32.data = {-1, 0, 1, 2147483647, -2147483647 - 1};
  add("int32_multi_array", i32);
  std_msgs::msg::UInt8MultiArray u8;
  for (int i = 0; i < 37; ++i) {u8.data.push_back(static_cast<uint8_t>(i * 7));}
  add("uint8_multi_array", u8);
  std_msgs::msg::ByteMultiArray bytes;
  for (int i = 0; i < 5; ++i) {bytes.data.push_back(static_cast<uint8_t>(250 + i));}
  add("byte_multi_array", bytes);
  example_interfaces::msg::WString ws;
  ws.data = u"wéide 日本";
  add("wstring", ws);
}

}  // namespace fixture
