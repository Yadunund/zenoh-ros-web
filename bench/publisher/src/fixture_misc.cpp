// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

#include "fixture_common.hpp"

namespace fixture
{

void add_misc()
{
  diagnostic_msgs::msg::DiagnosticArray da;
  da.header = header("diag");
  for (int i = 0; i < 3; ++i) {
    diagnostic_msgs::msg::DiagnosticStatus st;
    st.level = static_cast<uint8_t>(i);
    st.name = "motor_" + std::to_string(i);
    st.message = i == 1 ? "" : "ok";
    st.hardware_id = "hw";
    for (int k = 0; k <= i; ++k) {
      diagnostic_msgs::msg::KeyValue kv;
      kv.key = "temp" + std::to_string(k);
      kv.value = std::to_string(40 + k) + ".5";
      st.values.push_back(kv);
    }
    da.status.push_back(st);
  }
  add("diagnostic_array", da);

  rcl_interfaces::msg::ParameterEvent pe;
  pe.stamp = stamp(5, 6);
  pe.node = "/fixture_node";
  auto param = [](const std::string & name) {
      rcl_interfaces::msg::Parameter p;
      p.name = name;
      return p;
    };
  auto p1 = param("flag");
  p1.value.type = 1;
  p1.value.bool_value = true;
  auto p2 = param("count");
  p2.value.type = 2;
  p2.value.integer_value = -9007199254740993LL;
  auto p3 = param("gain");
  p3.value.type = 3;
  p3.value.double_value = 0.1;
  auto p4 = param("label");
  p4.value.type = 4;
  p4.value.string_value = "caf\xc3\xa9";
  auto p5 = param("bytes");
  p5.value.type = 5;
  p5.value.byte_array_value = {1, 2, 3};
  auto p6 = param("bools");
  p6.value.type = 6;
  p6.value.bool_array_value = {true, false, true};
  auto p7 = param("ints");
  p7.value.type = 7;
  p7.value.integer_array_value = {1, -2, 3000000000LL};
  auto p8 = param("doubles");
  p8.value.type = 8;
  p8.value.double_array_value = {1.5, 2.5};
  auto p9 = param("names");
  p9.value.type = 9;
  p9.value.string_array_value = {"a", "bc", ""};
  pe.new_parameters = {p1, p2, p3, p4, p5};
  pe.changed_parameters = {p6, p7};
  pe.deleted_parameters = {p8, p9};
  add("parameter_event", pe);

  // A bounded sequence (floating_point_range, at most one) and nested ranges.
  rcl_interfaces::msg::ParameterDescriptor pd;
  pd.name = "gain";
  pd.type = 3;
  pd.description = "loop gain";
  pd.additional_constraints = "";
  pd.read_only = false;
  pd.dynamic_typing = true;
  rcl_interfaces::msg::FloatingPointRange fr;
  fr.from_value = 0.0;
  fr.to_value = 10.0;
  fr.step = 0.5;
  pd.floating_point_range.push_back(fr);
  add("parameter_descriptor", pd);
}

}  // namespace fixture
