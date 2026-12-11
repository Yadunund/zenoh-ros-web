// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The display cases of the Browser-tier scripts (viz-screenshots, viz-soak): which displays a case adds, on which
// topics of the scene publisher, and the camera view it is drawn from.

import { PACKAGE_URLS } from "../bench/src/sustained.js";
import type { ToolEvent } from "../src/viz/index.js";

export interface Case {
  name: string;
  displays: [string, Record<string, unknown>][];
  view: "top" | "orbit" | "wide" | "robot" | "close" | "wide-orbit" | "label";
  /** Milliseconds to let messages accumulate after the first one arrived (a display that keeps a history). */
  waitMs?: number;
  /** Also record an animated GIF; `orbit` turns the camera around the scene while recording. */
  gif?: { seconds: number; orbit?: boolean };
  /**
   * Follow this TF frame: after the picture, the view is set to follow it, the focal point must track the frame
   * as it moves, and ctrl plus scroll zooms and keeps it while a drag with the mouse (through the page's real input path) drops it.
   */
  follow?: string;
  /** Only run when named in `--cases`. */
  optIn?: boolean;
  /** Needs wire_publisher (the depth camera through the compressed transports); skipped where it is not built. */
  wire?: boolean;
  /** An image panel on its own canvas instead of displays in the viewer: the picture is the panel's canvas. */
  panel?: Record<string, unknown>;
  /**
   * Index of a display with a `decay` option: after the picture, the display is set to `decay` 0 and the picture it then makes must
   * differ from the grid in fewer pixels than the picture with the decay did.
   */
  accumulates?: number;
  /** Selects a tool, presses and releases the left button at each point (metres on the ground plane of the top-down view), and checks the tool events. */
  tool?: { type: "measure" | "select"; clicks: [number, number][]; check(events: ToolEvent[]): string | null };
}

const TOP = "top" as const;
const ORBIT = "orbit" as const;
const WIDE = "wide" as const;
const ROBOT = "robot" as const;
const CLOSE = "close" as const;
const WIDE_ORBIT = "wide-orbit" as const;
const LABEL = "label" as const;

/** A custom map palette as a plain number array, which is what crosses the page boundary: transparent free cells, a green to red ramp above. */
const CUSTOM_PALETTE = Array.from({ length: 256 }, (_, cell) => (cell === 0 ? [0, 0, 0, 0] : [Math.min(255, cell * 2), Math.max(0, 255 - cell * 2), 128, 255])).flat();

export const CASES: Case[] = [
  // Every control type of bench/publisher's interactive_server (namespace /scene/im): arrows, rings, boxes, descriptions.
  { name: "interactive-markers", displays: [["interactive-markers", { namespace: "/scene/im" }]], view: ORBIT },
  { name: "grid-axes", displays: [["axes", { length: 1.5 }]], view: TOP },
  { name: "tf", displays: [["tf", { axesLength: 0.5, nameSize: 0.3 }]], view: TOP, gif: { seconds: 4 } },
  { name: "map", displays: [["map", { topic: "/scene/map", scheme: "map", alpha: 1 }]], view: TOP },
  {
    name: "costmap",
    displays: [
      ["map", { topic: "/scene/map", scheme: "map", alpha: 1 }],
      ["map", { topic: "/scene/costmap", scheme: "costmap", alpha: 0.7 }],
    ],
    view: TOP,
    gif: { seconds: 4 },
  },
  {
    name: "text-log",
    displays: [
      ["map", { topic: "/scene/map", scheme: "map", alpha: 1 }],
      ["text-log", { topic: "/scene/log", lines: 6, corner: "top-left", width: 460 }],
      ["text-log", { topic: "/scene/notice", lines: 3, transientLocal: true, corner: "bottom-left", width: 360, color: 0x9be29b }],
    ],
    view: TOP,
    waitMs: 2500,
    gif: { seconds: 4 },
  },
  {
    name: "map-layers",
    displays: [
      ["map", { topic: "/scene/map", scheme: "map", alpha: 1, layer: 0 }],
      ["map", { topic: "/scene/costmap", scheme: "costmap", alpha: 0.7, layer: 1, z: 0.02 }],
      ["map", { topic: "/scene/costmap", scheme: "costmap", alpha: 0.35, layer: 2, z: 0.04 }],
      ["grid", { cells: 20, cellSize: 1 }],
    ],
    view: WIDE_ORBIT,
    gif: { seconds: 4, orbit: true },
  },
  {
    name: "palettes",
    displays: [
      ["map", { topic: "/scene/map", scheme: "map", alpha: 1 }],
      ["map", { topic: "/scene/costmap", scheme: { lut: CUSTOM_PALETTE }, alpha: 0.8, layer: 1 }],
    ],
    view: TOP,
  },
  {
    name: "rerun-costmap",
    displays: [
      ["map", { topic: "/scene/map", scheme: "rerun-map", alpha: 1 }],
      ["map", { topic: "/scene/costmap", scheme: "rerun-costmap", alpha: 0.8, layer: 1 }],
    ],
    view: TOP,
  },
  { name: "colormap-turbo", displays: [["point-cloud", { topic: "/scene/cloud", colorBy: "axis", axis: "z", size: 3, colormap: "turbo" }]], view: ORBIT },
  {
    name: "laser-scan-decay",
    displays: [
      ["laser-scan", { topic: "/scene/scan", size: 0.05, sizeMetres: true, color: 0xff3030, decay: 6 }],
      ["tf", { axesLength: 0.4 }],
    ],
    view: TOP,
    waitMs: 7000,
    accumulates: 0,
    gif: { seconds: 4 },
  },
  {
    name: "point-cloud-decay",
    displays: [
      ["point-cloud", { topic: "/scene/cloud", frame: "base_link", colorBy: "intensity", size: 2, decay: 3 }],
      ["tf", { axesLength: 0.4, frames: ["map", "base_link"] }],
    ],
    view: TOP,
    waitMs: 5000,
    accumulates: 0,
  },
  {
    name: "point-cloud-decay-budget",
    displays: [
      ["point-cloud", { topic: "/scene/cloud", frame: "base_link", colorBy: "intensity", size: 2, decay: 3, pointBudget: 20000 }],
      ["tf", { axesLength: 0.4, frames: ["map", "base_link"] }],
    ],
    view: TOP,
    waitMs: 5000,
  },
  {
    name: "measure",
    displays: [
      ["map", { topic: "/scene/map", scheme: "map", alpha: 1 }],
      ["tf", { axesLength: 0.4 }],
    ],
    view: TOP,
    tool: {
      type: "measure",
      clicks: [
        [-3, -1],
        [3, 2],
      ],
      check(events) {
        const e = events.find((x) => x.tool === "measure");
        if (!e || e.tool !== "measure" || e.distance === null || e.start === null || e.end === null) return "no measurement event arrived";
        const want = Math.hypot(6, 3);
        // The clicks fall on the map, which lies at the height of the ground plane.
        if (Math.abs(e.distance - want) > 0.05) return `the distance is ${e.distance.toFixed(3)} m, expected ${want.toFixed(3)} m`;
        if (Math.abs(e.start.x + 3) > 0.05 || Math.abs(e.end.y - 2) > 0.05) return `the points are (${e.start.x}, ${e.start.y}) and (${e.end.x}, ${e.end.y})`;
        return null;
      },
    },
  },
  { name: "colormap-stops", displays: [["point-cloud", { topic: "/scene/cloud", colorBy: "intensity", size: 3, colormap: { stops: [{ t: 0, color: 0x0000ff }, { t: 0.5, color: [255, 255, 255] }, { t: 1, color: 0xff0000 }] }, outOfRange: "wrap" }]], view: ORBIT },
  { name: "point-cloud", displays: [["point-cloud", { topic: "/scene/cloud", colorBy: "intensity", size: 3 }]], view: ORBIT, gif: { seconds: 4, orbit: true } },
  { name: "point-cloud-rgb", displays: [["point-cloud", { topic: "/scene/cloud_rgb", size: 0.12, sizeMetres: true }]], view: ORBIT },
  { name: "laser-scan", displays: [["laser-scan", { topic: "/scene/scan", size: 0.06, sizeMetres: true, color: 0xff3030 }], ["tf", { axesLength: 0.4 }]], view: TOP, gif: { seconds: 4 } },
  { name: "path", displays: [["path", { topic: "/scene/path", color: 0x19ff00, width: 0.06 }]], view: TOP },
  { name: "pose", displays: [["pose", { topic: "/scene/pose", length: 1.2 }]], view: TOP },
  { name: "pose-array", displays: [["pose-array", { topic: "/scene/pose_array", length: 0.6, color: 0x33aaff }]], view: TOP, gif: { seconds: 4 } },
  { name: "pose-covariance", displays: [["pose-covariance", { topic: "/scene/pose_cov", covarianceScale: 2 }]], view: TOP },
  { name: "odometry", displays: [["odometry", { topic: "/scene/odom", keep: 40, length: 0.5, positionTolerance: 0.15 }]], view: TOP, waitMs: 9000, gif: { seconds: 5 } },
  { name: "polygon", displays: [["polygon", { topic: "/scene/polygon", color: 0xffee00, width: 0.05 }]], view: TOP },
  { name: "marker", displays: [["marker", { topic: "/scene/marker" }]], view: TOP },
  { name: "marker-array", displays: [["marker-array", { topic: "/scene/markers" }]], view: ORBIT, gif: { seconds: 4, orbit: true } },
  // Text and lines seen from close by: label edges must stay sharp when a glyph covers many pixels.
  { name: "marker-text-close", displays: [["marker-array", { topic: "/scene/markers" }]], view: LABEL },
  { name: "tf-names-close", displays: [["tf", { axesLength: 0.3, nameSize: 0.12 }]], view: ROBOT },
  {
    name: "robot-model-tf",
    displays: [["robot-model", { mode: "tf", packageUrls: PACKAGE_URLS }]],
    view: ROBOT,
    waitMs: 8000,
    gif: { seconds: 6 },
  },
  {
    name: "robot-model-fk",
    displays: [["robot-model", { mode: "joint-states", packageUrls: PACKAGE_URLS }]],
    view: ROBOT,
    waitMs: 8000,
    gif: { seconds: 6 },
  },
  {
    name: "effort",
    displays: [
      ["robot-model", { mode: "tf", packageUrls: PACKAGE_URLS, alpha: 0.35 }],
      ["effort", { effortScale: 0.004 }],
    ],
    view: ROBOT,
    waitMs: 8000,
    gif: { seconds: 5 },
  },
  { name: "image", displays: [["image", { topic: "/scene/image", frame: "map", width: 5 }]], view: TOP, gif: { seconds: 4 } },
  { name: "compressed-image", displays: [["compressed-image", { topic: "/scene/image/compressed", frame: "map", width: 5 }]], view: TOP, gif: { seconds: 4 } },
  { name: "image-depth32", displays: [["image", { topic: "/scene/depth", frame: "map", width: 5 }]], view: TOP },
  { name: "image-depth16", displays: [["image", { topic: "/scene/depth16", frame: "map", width: 5 }]], view: TOP },
  { name: "image-depth16-png", displays: [["compressed-image", { topic: "/scene/depth16/compressed", frame: "map", width: 5, minValue: 0.3, maxValue: 5 }]], view: TOP },
  // wire_publisher's depth camera through point_cloud_transport and compressedDepth (bench environment only).
  { name: "wire-cloud-draco", displays: [["point-cloud", { topic: "/wire/cloud/draco", colorBy: "rgb", size: 3 }]], view: WIDE_ORBIT, wire: true },
  { name: "wire-cloud-zstd", displays: [["point-cloud", { topic: "/wire/cloud/zstd", colorBy: "rgb", size: 3 }]], view: WIDE_ORBIT, wire: true },
  { name: "wire-depth-rvl", displays: [["compressed-image", { topic: "/wire/depth_0/compressedDepth", frame: "map", width: 5, minValue: 0.3, maxValue: 8 }]], view: TOP, wire: true },
  { name: "image-depth16-compresseddepth", displays: [["compressed-image", { topic: "/scene/depth16/compressedDepth", frame: "map", width: 5, minValue: 0.3, maxValue: 5 }]], view: TOP },
  {
    name: "camera-depth-png",
    displays: [
      ["camera", { topic: "/scene/depth16/compressed", compressed: true, distance: 2, minValue: 0.3, maxValue: 5 }],
      ["tf", { axesLength: 0.3, nameSize: 0.2, frames: ["map", "base_link", "camera", "camera_optical"] }],
    ],
    view: WIDE_ORBIT,
  },
  {
    name: "camera",
    displays: [
      ["camera", { topic: "/scene/image", distance: 2 }],
      ["tf", { axesLength: 0.3, nameSize: 0.2, frames: ["map", "base_link", "camera", "camera_optical"] }],
    ],
    view: WIDE_ORBIT,
    gif: { seconds: 4 },
  },
  {
    name: "camera-compressed",
    displays: [
      ["camera", { topic: "/scene/image/compressed", compressed: true, distance: 2 }],
      ["tf", { axesLength: 0.3, nameSize: 0.2, frames: ["map", "base_link", "camera", "camera_optical"] }],
    ],
    view: WIDE_ORBIT,
  },
  { name: "image-panel", panel: { topic: "/scene/image", fit: "contain" }, displays: [], view: TOP, gif: { seconds: 4 } },
  { name: "image-panel-compressed", panel: { topic: "/scene/image/compressed", fit: "contain" }, displays: [], view: TOP, gif: { seconds: 4 } },
  { name: "image-panel-depth", panel: { topic: "/scene/depth", fit: "contain" }, displays: [], view: TOP },
  { name: "image-panel-depth-png", panel: { topic: "/scene/depth16/compressed", fit: "contain", minValue: 0.3, maxValue: 5 }, displays: [], view: TOP },
  { name: "point-stamped", displays: [["point-stamped", { topic: "/scene/point_stamped", radius: 0.3 }]], view: TOP, gif: { seconds: 3 } },
  {
    name: "range",
    displays: [
      ["range", { topic: "/scene/range" }],
      ["tf", { axesLength: 0.3, frames: ["map", "base_link", "laser"] }],
    ],
    view: TOP,
    gif: { seconds: 4 },
  },
  { name: "wrench", displays: [["wrench", { topic: "/scene/wrench", linearScale: 0.1, angularScale: 0.05, width: 0.08 }]], view: WIDE_ORBIT, gif: { seconds: 4 } },
  { name: "accel", displays: [["accel", { topic: "/scene/accel", linearScale: 0.5, angularScale: 0.2, width: 0.08 }]], view: WIDE_ORBIT, gif: { seconds: 4 } },
  { name: "twist", displays: [["twist", { topic: "/scene/twist", linearScale: 1.5, angularScale: 1, width: 0.08 }]], view: WIDE_ORBIT, gif: { seconds: 4 } },
  {
    name: "imu",
    displays: [
      ["imu", { topic: "/scene/imu", accelerationScale: 0.15, axesLength: 0.6, width: 0.06 }],
      ["tf", { axesLength: 0.2, frames: ["map", "base_link", "arm_base"] }],
    ],
    view: WIDE_ORBIT,
    gif: { seconds: 4 },
  },
  { name: "grid-cells", displays: [["grid-cells", { topic: "/scene/grid_cells", color: 0x33cc33 }]], view: TOP },
  {
    name: "scalars",
    displays: [
      ["temperature", { topic: "/scene/temperature", size: 0.4 }],
      ["illuminance", { topic: "/scene/illuminance", size: 0.4 }],
      ["fluid-pressure", { topic: "/scene/fluid_pressure", size: 0.4 }],
      ["relative-humidity", { topic: "/scene/relative_humidity", size: 0.4 }],
    ],
    view: CLOSE,
    gif: { seconds: 4 },
  },
  // A 4000 x 4000 grid (200 m square): one 1000 x 4000 texture, with updates of 200 x 200 cells.
  { name: "follow", displays: [["tf", { axesLength: 0.5, nameSize: 0.3 }]], view: TOP, follow: "base_link", gif: { seconds: 4 } },
  { name: "map-4000", displays: [["map", { topic: "/large/map", scheme: "map", alpha: 1 }]], view: WIDE, optIn: true },
];

export const VIEWS = {
  top: { mode: "topdown", scale: 60, yaw: Math.PI / 2, target: { x: 0, y: 0, z: 0 } },
  wide: { mode: "topdown", scale: 3.5, yaw: Math.PI / 2, target: { x: 0, y: 0, z: 0 } },
  orbit: { mode: "orbit", distance: 13, pitch: 0.85, yaw: -0.6, target: { x: 0, y: 0, z: 0 } },
  robot: { mode: "orbit", distance: 1.9, pitch: 0.45, yaw: 0.9, target: { x: 1.5, y: -1.0, z: 0.45 } },
  close: { mode: "topdown", scale: 110, yaw: Math.PI / 2, target: { x: 0, y: 0, z: 0 } },
  "wide-orbit": { mode: "orbit", distance: 9, pitch: 0.7, yaw: -0.6, target: { x: 0, y: 0, z: 0.5 } },
  label: { mode: "orbit", distance: 2.2, pitch: 0.35, yaw: -0.6, target: { x: 3.5, y: -2.0, z: 0.45 } },
};

