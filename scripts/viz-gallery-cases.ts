// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The README gallery of `viz-screenshots --gallery`: one looping clip per display type, the camera turning once around the
// display's content. Topics are those of the scene publisher's `displays` scene, the interactive marker server on /scene/im,
// robot_state_publisher, wire_publisher and the particle cloud the gallery publishes itself.

import { PACKAGE_URLS } from "../bench/src/sustained.js";

export interface GalleryEntry {
  /** File name of the clip, without extension. */
  name: string;
  displays: [string, Record<string, unknown>][];
  /** An image panel on its own canvas instead of displays in the viewer; the clip is the panel's canvas. */
  panel?: Record<string, unknown>;
  /** The orbit the camera turns once around: focal point, distance and pitch above the ground plane in radians. */
  orbit: { x: number; y: number; z: number; distance: number; pitch: number; yaw?: number };
  /** Milliseconds to let messages arrive or accumulate before recording. */
  waitMs?: number;
  /** Turn by this fraction of a full circle; 1 loops seamlessly. */
  turn?: number;
  /** Keep this TF frame at the focal point while the camera turns (content that rides on the moving robot). */
  follow?: string;
  /** Draw the ground grid. Default true. */
  grid?: boolean;
  /** Needs wire_publisher. */
  wire?: boolean;
}

const SCENE = { x: 0, y: 0, z: 0, distance: 12, pitch: 0.75 };
const TF_FRAMES = ["map", "base_link", "camera", "camera_optical"];

export const GALLERY: GalleryEntry[] = [
  { name: "grid-axes", displays: [["axes", { length: 1 }]], orbit: { x: 0, y: 0, z: 0.3, distance: 3, pitch: 0.55 } },
  { name: "tf", displays: [["tf", { axesLength: 0.4, nameSize: 0.12 }]], orbit: { x: 0, y: 0, z: 0.3, distance: 5, pitch: 0.6 }, follow: "base_link" },
  { name: "map", displays: [["map", { topic: "/scene/map", scheme: "map", alpha: 1 }]], orbit: { ...SCENE, distance: 14 } },
  {
    name: "costmap",
    displays: [
      ["map", { topic: "/scene/map", scheme: "map", alpha: 1, layer: 0 }],
      ["map", { topic: "/scene/costmap", scheme: "costmap", alpha: 0.7, layer: 1 }],
    ],
    orbit: SCENE,
  },
  {
    name: "map-layers",
    displays: [
      ["map", { topic: "/scene/map", scheme: "map", alpha: 1, layer: 0 }],
      ["map", { topic: "/scene/costmap", scheme: "costmap", alpha: 0.7, layer: 1, z: 0.25 }],
      ["map", { topic: "/scene/costmap", scheme: "rerun-costmap", alpha: 0.5, layer: 2, z: 0.5 }],
    ],
    orbit: { ...SCENE, z: 0.3 },
  },
  { name: "point-cloud", displays: [["point-cloud", { topic: "/scene/cloud", colorBy: "axis", axis: "z", colormap: "turbo", size: 2 }]], orbit: { ...SCENE, distance: 20, pitch: 0.6 } },
  { name: "point-cloud-rgb", displays: [["point-cloud", { topic: "/scene/cloud_rgb", size: 0.08, sizeMetres: true }]], orbit: { ...SCENE, distance: 20, pitch: 0.6 } },
  { name: "point-cloud-compressed", displays: [["point-cloud", { topic: "/wire/cloud/draco", colorBy: "rgb", size: 2 }]], orbit: { x: 4, y: 0, z: 0.4, distance: 10, pitch: 0.6 }, wire: true },
  {
    name: "laser-scan",
    displays: [
      ["laser-scan", { topic: "/scene/scan", size: 0.1, sizeMetres: true, colorBy: "range", colormap: "turbo", decay: 3 }],
      ["tf", { axesLength: 0.4, frames: ["map", "base_link"] }],
    ],
    orbit: { ...SCENE, distance: 10 },
    waitMs: 3000,
  },
  {
    name: "path",
    displays: [
      ["map", { topic: "/scene/map", scheme: "map", alpha: 0.5 }],
      ["path", { topic: "/scene/path", color: 0x19ff00, width: 0.06 }],
    ],
    orbit: SCENE,
  },
  { name: "pose", displays: [["pose", { topic: "/scene/pose", length: 1.2 }]], orbit: { x: 3, y: -1.5, z: 0, distance: 3.5, pitch: 0.6 } },
  { name: "pose-array", displays: [["pose-array", { topic: "/scene/pose_array", length: 0.5, color: 0x33aaff }]], orbit: { x: 0, y: 0, z: 0, distance: 4, pitch: 0.75 }, follow: "base_link" },
  { name: "particle-cloud", displays: [["particle-cloud", { topic: "/scene/particle_cloud", color: 0xff8800, maxLength: 0.35, minLength: 0.08 }]], orbit: { x: 0, y: 0, z: 0, distance: 3.5, pitch: 0.75 }, waitMs: 1500 },
  { name: "pose-covariance", displays: [["pose-covariance", { topic: "/scene/pose_cov", covarianceScale: 2 }]], orbit: { x: 0, y: 0, z: 0, distance: 3.5, pitch: 0.7 }, follow: "base_link" },
  { name: "odometry", displays: [["odometry", { topic: "/scene/odom", keep: 120, length: 0.5, positionTolerance: 0.1 }]], orbit: { ...SCENE, distance: 8 }, waitMs: 35000 },
  { name: "polygon", displays: [["polygon", { topic: "/scene/polygon", color: 0xffee00, width: 0.05 }], ["tf", { axesLength: 0.3, frames: ["map", "base_link"] }]], orbit: { x: 0, y: 0, z: 0, distance: 2.5, pitch: 0.7 }, follow: "base_link" },
  { name: "grid-cells", displays: [["grid-cells", { topic: "/scene/grid_cells", color: 0x33cc33 }]], orbit: { x: -2.5, y: 1.5, z: 0, distance: 6, pitch: 0.8 } },
  { name: "marker", displays: [["marker", { topic: "/scene/marker" }]], orbit: { x: 0, y: 0, z: 0.4, distance: 3, pitch: 0.5 }, follow: "base_link" },
  { name: "marker-array", displays: [["marker-array", { topic: "/scene/markers" }]], orbit: SCENE },
  { name: "interactive-markers", displays: [["interactive-markers", { namespace: "/scene/im" }]], orbit: { x: 1, y: -0.5, z: 0, distance: 11, pitch: 0.65 } },
  { name: "robot-model", displays: [["robot-model", { mode: "joint-states", packageUrls: PACKAGE_URLS }]], orbit: { x: 1.5, y: -1.0, z: 0.45, distance: 1.5, pitch: 0.35 }, waitMs: 8000 },
  {
    name: "effort",
    displays: [
      ["robot-model", { mode: "tf", packageUrls: PACKAGE_URLS, alpha: 0.35 }],
      ["effort", { effortScale: 0.004 }],
    ],
    orbit: { x: 1.5, y: -1.0, z: 0.45, distance: 1.5, pitch: 0.35 },
    waitMs: 8000,
  },
  { name: "image", displays: [["image", { topic: "/scene/image", frame: "map", width: 5 }]], orbit: { x: 0, y: 0, z: 0, distance: 7, pitch: 0.9 } },
  { name: "compressed-image", displays: [["compressed-image", { topic: "/scene/image/compressed", frame: "map", width: 5 }]], orbit: { x: 0, y: 0, z: 0, distance: 7, pitch: 0.9 } },
  { name: "depth-image", displays: [["compressed-image", { topic: "/wire/depth_0/compressedDepth", frame: "map", width: 5, minValue: 0.3, maxValue: 8, colormap: "turbo" }]], orbit: { x: 0, y: 0, z: 0, distance: 7, pitch: 0.9 }, wire: true },
  {
    name: "camera",
    displays: [
      ["camera", { topic: "/scene/image", distance: 2 }],
      ["tf", { axesLength: 0.3, nameSize: 0.15, frames: TF_FRAMES }],
    ],
    orbit: { x: 0, y: 0, z: 0.3, distance: 4.5, pitch: 0.55 }, follow: "base_link",
  },
  { name: "image-panel", panel: { topic: "/scene/image", fit: "contain" }, displays: [], orbit: SCENE },
  { name: "point-stamped", displays: [["point-stamped", { topic: "/scene/point_stamped", radius: 0.3 }]], orbit: { x: 1, y: 1.5, z: 0.3, distance: 4.5, pitch: 0.7 } },
  { name: "range", displays: [["range", { topic: "/scene/range" }], ["tf", { axesLength: 0.3, frames: ["map", "base_link", "laser"] }]], orbit: { x: 0, y: 0, z: 0.2, distance: 2.5, pitch: 0.6 }, follow: "base_link" },
  { name: "wrench", displays: [["wrench", { topic: "/scene/wrench", linearScale: 0.1, angularScale: 0.05, width: 0.08 }]], orbit: { x: 0, y: 0, z: 0.8, distance: 7, pitch: 0.5 }, follow: "base_link" },
  { name: "twist", displays: [["twist", { topic: "/scene/twist", linearScale: 1.5, angularScale: 1, width: 0.08 }]], orbit: { x: 0, y: 0, z: 0.3, distance: 3.5, pitch: 0.5 }, follow: "base_link" },
  { name: "accel", displays: [["accel", { topic: "/scene/accel", linearScale: 0.25, angularScale: 0.2, width: 0.08 }]], orbit: { x: 0, y: 0, z: 0.3, distance: 3.5, pitch: 0.5 }, follow: "base_link" },
  { name: "imu", displays: [["imu", { topic: "/scene/imu", accelerationScale: 0.15, axesLength: 0.6, width: 0.06 }], ["tf", { axesLength: 0.2, frames: ["map", "base_link", "arm_base"] }]], orbit: { x: 0, y: 0, z: 0, distance: 3, pitch: 0.5 }, follow: "arm_base" },
  {
    name: "scalars",
    displays: [
      ["temperature", { topic: "/scene/temperature", size: 0.4 }],
      ["illuminance", { topic: "/scene/illuminance", size: 0.4 }],
      ["fluid-pressure", { topic: "/scene/fluid_pressure", size: 0.4 }],
      ["relative-humidity", { topic: "/scene/relative_humidity", size: 0.4 }],
    ],
    orbit: { x: 0, y: 0, z: 0, distance: 4, pitch: 0.8 },
  },
  {
    name: "text-log",
    displays: [
      ["map", { topic: "/scene/map", scheme: "map", alpha: 1 }],
      ["text-log", { topic: "/scene/log", lines: 6, corner: "top-left", width: 420 }],
    ],
    orbit: SCENE,
    waitMs: 2500,
  },
];
