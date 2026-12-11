// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// An interactive marker server (interactive_markers' InteractiveMarkerServer and MenuHandler) with a
// marker for every control type, after the basic_controls tutorial: 6-DOF with inherited and fixed
// orientation, MOVE_3D, ROTATE_3D, MOVE_ROTATE_3D, view-facing MOVE_ROTATE and MOVE_PLANE, a quadrocopter
// (MOVE_ROTATE and MOVE_AXIS), a chess piece (MOVE_PLANE), pan/tilt (ROTATE_AXIS fixed and inherited), a
// BUTTON, a MENU control with a hierarchical menu and a check box, and a marker locked to a frame that
// moves on a circle (the server publishes that frame on /tf). Every feedback message is printed as one
// line: `feedback <event> <marker> <control> pose x y z qx qy qz qw mouse <valid> x y z menu <id> frame <frame>`.
//
//   interactive_server [--namespace /scene/im] [--frame map]

#include <chrono>
#include <cmath>
#include <cstdio>
#include <memory>
#include <string>

#include "interactive_markers/interactive_marker_server.hpp"
#include "interactive_markers/menu_handler.hpp"
#include "rclcpp/rclcpp.hpp"
#include "tf2_msgs/msg/tf_message.hpp"
#include "visualization_msgs/msg/interactive_marker.hpp"
#include "visualization_msgs/msg/interactive_marker_control.hpp"
#include "visualization_msgs/msg/marker.hpp"

using visualization_msgs::msg::InteractiveMarker;
using visualization_msgs::msg::InteractiveMarkerControl;
using visualization_msgs::msg::InteractiveMarkerFeedback;
using visualization_msgs::msg::Marker;

namespace
{

const char * eventName(uint8_t e)
{
  switch (e) {
    case InteractiveMarkerFeedback::KEEP_ALIVE: return "KEEP_ALIVE";
    case InteractiveMarkerFeedback::POSE_UPDATE: return "POSE_UPDATE";
    case InteractiveMarkerFeedback::MENU_SELECT: return "MENU_SELECT";
    case InteractiveMarkerFeedback::BUTTON_CLICK: return "BUTTON_CLICK";
    case InteractiveMarkerFeedback::MOUSE_DOWN: return "MOUSE_DOWN";
    case InteractiveMarkerFeedback::MOUSE_UP: return "MOUSE_UP";
    default: return "UNKNOWN";
  }
}

Marker makeBox(double scale)
{
  Marker m;
  m.type = Marker::CUBE;
  m.scale.x = m.scale.y = m.scale.z = scale * 0.45;
  m.color.r = m.color.g = m.color.b = 0.5f;
  m.color.a = 1.0f;
  return m;
}

InteractiveMarkerControl boxControl(const InteractiveMarker & im)
{
  InteractiveMarkerControl c;
  c.always_visible = true;
  c.markers.push_back(makeBox(im.scale));
  return c;
}

InteractiveMarkerControl axisControl(const char * name, double x, double y, double z, uint8_t mode, uint8_t orientation_mode)
{
  InteractiveMarkerControl c;
  c.name = name;
  c.orientation.w = 1;
  c.orientation.x = x;
  c.orientation.y = y;
  c.orientation.z = z;
  const double n = std::sqrt(1 + x * x + y * y + z * z);
  c.orientation.w /= n;
  c.orientation.x /= n;
  c.orientation.y /= n;
  c.orientation.z /= n;
  c.interaction_mode = mode;
  c.orientation_mode = orientation_mode;
  return c;
}

InteractiveMarker base(const std::string & name, const std::string & frame, double x, double y, const std::string & description)
{
  InteractiveMarker im;
  im.header.frame_id = frame;
  im.name = name;
  im.description = description;
  im.scale = 1.0;
  im.pose.position.x = x;
  im.pose.position.y = y;
  im.pose.orientation.w = 1;
  return im;
}

void add6Dof(InteractiveMarker & im, uint8_t orientation_mode)
{
  im.controls.push_back(boxControl(im));
  im.controls.push_back(axisControl("rotate_x", 1, 0, 0, InteractiveMarkerControl::ROTATE_AXIS, orientation_mode));
  im.controls.push_back(axisControl("move_x", 1, 0, 0, InteractiveMarkerControl::MOVE_AXIS, orientation_mode));
  im.controls.push_back(axisControl("rotate_z", 0, 1, 0, InteractiveMarkerControl::ROTATE_AXIS, orientation_mode));
  im.controls.push_back(axisControl("move_z", 0, 1, 0, InteractiveMarkerControl::MOVE_AXIS, orientation_mode));
  im.controls.push_back(axisControl("rotate_y", 0, 0, 1, InteractiveMarkerControl::ROTATE_AXIS, orientation_mode));
  im.controls.push_back(axisControl("move_y", 0, 0, 1, InteractiveMarkerControl::MOVE_AXIS, orientation_mode));
}

}  // namespace

int main(int argc, char ** argv)
{
  rclcpp::init(argc, argv);
  std::string ns = "/scene/im";
  std::string frame = "map";
  for (int i = 1; i + 1 < argc; ++i) {
    const std::string a = argv[i];
    if (a == "--namespace") {ns = argv[++i];} else if (a == "--frame") {frame = argv[++i];}
  }
  auto node = std::make_shared<rclcpp::Node>("interactive_server");
  auto server = std::make_shared<interactive_markers::InteractiveMarkerServer>(ns, node);
  interactive_markers::MenuHandler menu;

  auto feedback = [server](const InteractiveMarkerFeedback::ConstSharedPtr & f) {
      std::printf(
        "feedback %s %s %s pose %.4f %.4f %.4f %.4f %.4f %.4f %.4f mouse %d %.4f %.4f %.4f menu %u frame %s\n",
        eventName(f->event_type), f->marker_name.c_str(), f->control_name.empty() ? "-" : f->control_name.c_str(),
        f->pose.position.x, f->pose.position.y, f->pose.position.z,
        f->pose.orientation.x, f->pose.orientation.y, f->pose.orientation.z, f->pose.orientation.w,
        f->mouse_point_valid ? 1 : 0, f->mouse_point.x, f->mouse_point.y, f->mouse_point.z,
        f->menu_entry_id, f->header.frame_id.c_str());
      std::fflush(stdout);
      server->applyChanges();
    };

  interactive_markers::MenuHandler::EntryHandle check;
  menu.insert("First Entry", feedback);
  menu.insert("Second Entry", feedback);
  auto sub = menu.insert("Submenu");
  menu.insert(sub, "First Sub Entry", feedback);
  menu.insert(sub, "Second Sub Entry", feedback);
  check = menu.insert("Check", feedback);
  menu.setCheckState(check, interactive_markers::MenuHandler::CHECKED);

  {
    auto im = base("simple_6dof", frame, -3, 3, "Simple 6-DOF Control");
    add6Dof(im, InteractiveMarkerControl::INHERIT);
    server->insert(im, feedback);
    menu.apply(*server, im.name);
  }
  {
    auto im = base("fixed_6dof", frame, 0, 3, "6-DOF\n(fixed orientation)");
    im.pose.orientation.z = std::sin(0.4);
    im.pose.orientation.w = std::cos(0.4);
    add6Dof(im, InteractiveMarkerControl::FIXED);
    server->insert(im, feedback);
  }
  {
    auto im = base("move_3d", frame, -3, 0, "MOVE_3D");
    auto c = boxControl(im);
    c.interaction_mode = InteractiveMarkerControl::MOVE_3D;
    c.name = "move_3d";
    im.controls.push_back(c);
    server->insert(im, feedback);
  }
  {
    auto im = base("rotate_3d", frame, 0, 0, "ROTATE_3D");
    auto c = boxControl(im);
    c.interaction_mode = InteractiveMarkerControl::ROTATE_3D;
    c.name = "rotate_3d";
    im.controls.push_back(c);
    server->insert(im, feedback);
  }
  {
    auto im = base("move_rotate_3d", frame, 3, 0, "MOVE_ROTATE_3D");
    auto c = boxControl(im);
    c.interaction_mode = InteractiveMarkerControl::MOVE_ROTATE_3D;
    c.name = "move_rotate_3d";
    im.controls.push_back(c);
    server->insert(im, feedback);
  }
  {
    auto im = base("view_facing", frame, 3, 3, "View Facing 6-DOF");
    auto ring = axisControl("rotate", 0, 0, 0, InteractiveMarkerControl::ROTATE_AXIS, InteractiveMarkerControl::VIEW_FACING);
    im.controls.push_back(ring);
    auto plane = axisControl("move", 0, 0, 0, InteractiveMarkerControl::MOVE_PLANE, InteractiveMarkerControl::VIEW_FACING);
    plane.independent_marker_orientation = true;
    plane.markers.push_back(makeBox(im.scale));
    plane.always_visible = true;
    im.controls.push_back(plane);
    server->insert(im, feedback);
  }
  {
    auto im = base("quadrocopter", frame, -3, -3, "Quadrocopter");
    im.controls.push_back(boxControl(im));
    im.controls.push_back(axisControl("move_rotate", 0, 1, 0, InteractiveMarkerControl::MOVE_ROTATE, InteractiveMarkerControl::INHERIT));
    im.controls.push_back(axisControl("move_z", 0, 1, 0, InteractiveMarkerControl::MOVE_AXIS, InteractiveMarkerControl::INHERIT));
    server->insert(im, feedback);
  }
  {
    auto im = base("chess_piece", frame, 0, -3, "Chess Piece\n(2D Move)");
    auto c = axisControl("move_plane", 0, 1, 0, InteractiveMarkerControl::MOVE_PLANE, InteractiveMarkerControl::INHERIT);
    Marker cyl = makeBox(im.scale);
    cyl.type = Marker::CYLINDER;
    cyl.scale.z = 0.6;
    cyl.pose.position.z = 0.3;
    c.markers.push_back(cyl);
    c.always_visible = true;
    im.controls.push_back(c);
    // The ring a MOVE_PLANE control without markers gets.
    im.controls.push_back(axisControl("move_plane_ring", 0, 1, 0, InteractiveMarkerControl::MOVE_PLANE, InteractiveMarkerControl::INHERIT));
    server->insert(im, feedback);
  }
  {
    auto im = base("pan_tilt", frame, 3, -3, "Pan / Tilt");
    im.controls.push_back(boxControl(im));
    im.controls.push_back(axisControl("pan", 0, 1, 0, InteractiveMarkerControl::ROTATE_AXIS, InteractiveMarkerControl::FIXED));
    im.controls.push_back(axisControl("tilt", 0, 0, 1, InteractiveMarkerControl::ROTATE_AXIS, InteractiveMarkerControl::INHERIT));
    server->insert(im, feedback);
  }
  {
    auto im = base("button", frame, 6, 0, "Button\n(Left Click)");
    auto c = boxControl(im);
    c.interaction_mode = InteractiveMarkerControl::BUTTON;
    c.name = "click";
    im.controls.push_back(c);
    server->insert(im, feedback);
  }
  {
    auto im = base("context_menu", frame, 6, 3, "Context Menu\n(Left Click)");
    auto c = boxControl(im);
    c.interaction_mode = InteractiveMarkerControl::MENU;
    c.name = "menu_only_control";
    c.description = "Options";
    im.controls.push_back(c);
    server->insert(im, feedback);
    menu.apply(*server, im.name);
  }
  {
    auto im = base("moving", "im_moving", 0, 0, "Marker Attached to a\nMoving Frame");
    im.controls.push_back(axisControl("move_x", 1, 0, 0, InteractiveMarkerControl::MOVE_AXIS, InteractiveMarkerControl::INHERIT));
    auto c = boxControl(im);
    c.interaction_mode = InteractiveMarkerControl::MOVE_PLANE;
    c.orientation = axisControl("", 0, 1, 0, 0, 0).orientation;
    c.name = "move_plane";
    im.controls.push_back(c);
    server->insert(im, feedback);
  }
  server->applyChanges();

  // The moving frame: a circle of radius 1 around (-6, -3) in `frame`, at 20 Hz.
  auto tf_pub = node->create_publisher<tf2_msgs::msg::TFMessage>("/tf", rclcpp::QoS(100));
  const auto start = node->now();
  auto timer = node->create_wall_timer(
    std::chrono::milliseconds(50), [&]() {
      const double t = (node->now() - start).seconds();
      tf2_msgs::msg::TFMessage msg;
      geometry_msgs::msg::TransformStamped tf;
      tf.header.stamp = node->now();
      tf.header.frame_id = frame;
      tf.child_frame_id = "im_moving";
      tf.transform.translation.x = -6 + std::cos(t * 0.5);
      tf.transform.translation.y = -3 + std::sin(t * 0.5);
      tf.transform.rotation.z = std::sin(t * 0.25);
      tf.transform.rotation.w = std::cos(t * 0.25);
      msg.transforms.push_back(tf);
      tf_pub->publish(msg);
    });

  std::printf("interactive_server ready on %s\n", ns.c_str());
  std::fflush(stdout);
  rclcpp::spin(node);
  rclcpp::shutdown();
  return 0;
}
