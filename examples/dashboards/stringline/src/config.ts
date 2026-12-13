// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// What the page is told about the robot. The stations between the first topic and the last come from the ROS graph.

export interface RouteConfig {
  id: string;
  /** How the headline names one frame of this sensor. */
  frame: string;
  label: string;
  origin: string;
}

const query = new URLSearchParams(globalThis.location?.search);

export const ROUTER = query.get("router") ?? "ws://127.0.0.1:7612";
export const ROUTES: RouteConfig[] = [
  { id: "camera", frame: "picture", label: "Camera", origin: "/camera/image_raw" },
  { id: "lidar", frame: "lidar sweep", label: "Lidar", origin: "/lidar/points" },
];
export const DESTINATION = "/wheel_commands";
export const BUDGET_MS = Number(query.get("budget") ?? 400);

export const PICTURE = { image: "/camera/image_raw", info: "/camera/camera_info", belief: "/tracks" };
export const MOTION = { odom: "/odom", speedNode: "/controller", speedParam: "max_speed", brakeNode: "/base", brakeParam: "braking", hold: "/base/hold", held: "/base/held" };

/** Switches that upset the simulated robot: a parameter, or a service of the scenario node whose effect is that a node is gone. */
export const DISTURBANCES: { label: string; node?: string; param?: string; on?: number; off?: number; service?: string; gone?: string }[] = [
  { label: "Overload the detector", node: "/detector", param: "contention_ms", on: 240, off: 0 },
  { label: "Slow the planner", node: "/planner", param: "compute_ms", on: 130, off: 26 },
  { label: "Crash the tracker", service: "/scenario/tracker_down", gone: "/tracker" },
];
