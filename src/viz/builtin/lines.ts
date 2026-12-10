// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Displays of lines: Path (`nav_msgs/Path`) and Polygon (`geometry_msgs/PolygonStamped`).

import { Group } from "three";
import type { StandardMessages } from "../../ros/index.js";
import type { Converter } from "../registry.js";
import { PoseGlyphs, type GlyphOptions } from "./pose-glyphs.js";
import { ThickLines } from "./thick-lines.js";

type Path = StandardMessages["nav_msgs/msg/Path"];
type PolygonStamped = StandardMessages["geometry_msgs/msg/PolygonStamped"];

/** Options of the `polygon` display, and the base of the `path` display's. */
export interface LineOptions {
  /** Line colour as 0xRRGGBB. Default 0x19ff00. */
  color?: number;
  /** Line width in metres. Default 0.03. */
  width?: number;
  /** Opacity from 0 to 1. Default 1. */
  alpha?: number;
}

/** Options of the `path` display. */
export interface PathOptions extends LineOptions {
  /** Draw each pose as `axes` or `arrows` along the line. Default `none`. */
  poses?: "none" | "axes" | "arrows";
  /** Length of the pose glyphs in metres. Default 0.2. */
  poseLength?: number;
}

interface PathState {
  lines: ThickLines;
  glyphs: PoseGlyphs;
  options: PathOptions;
  last: Path | null;
}

const pathStates = new WeakMap<Group, PathState>();

function pathGlyphOptions(o: PathOptions): GlyphOptions {
  const l = o.poseLength ?? 0.2;
  return { shape: o.poses === "axes" ? "axes" : "arrow", color: o.color ?? 0x19ff00, alpha: o.alpha ?? 1, shaftLength: l * 0.77, headLength: l * 0.23, shaftDiameter: l * 0.1, headDiameter: l * 0.2, axesLength: l, axesDiameter: l * 0.1 };
}

/** RViz's Path: a line through the poses, with the width in metres, and optionally an arrow or axes at each pose. */
export const pathConverter: Converter<Path, Group, PathOptions> = {
  messageType: "nav_msgs/msg/Path",
  create(options) {
    const lines = new ThickLines({ width: options.width ?? 0.03, color: options.color ?? 0x19ff00, alpha: options.alpha ?? 1 });
    const glyphs = new PoseGlyphs(pathGlyphOptions(options));
    const root = new Group();
    root.add(lines.object, glyphs.root);
    pathStates.set(root, { lines, glyphs, options: { ...options }, last: null });
    return root;
  },
  update(root, msg) {
    const s = pathStates.get(root) as PathState;
    s.last = msg;
    const poses = msg.poses;
    const n = poses.length;
    const array = s.lines.begin(n);
    for (let i = 0; i < n; i++) {
      const p = (poses[i] as Path["poses"][number]).pose.position;
      const o = i * 7;
      array[o] = p.x;
      array[o + 1] = p.y;
      array[o + 2] = p.z;
    }
    s.lines.commit(n, "strip", false);
    const mode = s.options.poses ?? "none";
    if (mode === "none") s.glyphs.commit(0);
    else {
      s.glyphs.ensure(n);
      for (let i = 0; i < n; i++) {
        const p = (poses[i] as Path["poses"][number]).pose;
        s.glyphs.set(i, p.position.x, p.position.y, p.position.z, p.orientation.x, p.orientation.y, p.orientation.z, p.orientation.w);
      }
      s.glyphs.commit(n);
    }
  },
  setOptions(root, options) {
    const s = pathStates.get(root) as PathState;
    s.options = { ...options };
    s.lines.setStyle({ width: options.width ?? 0.03, color: options.color ?? 0x19ff00, alpha: options.alpha ?? 1 });
    s.glyphs.setOptions(pathGlyphOptions(options));
    if (s.last) pathConverter.update(root, s.last, undefined as never);
  },
  dispose(root) {
    const s = pathStates.get(root);
    if (s) {
      s.glyphs.dispose();
      s.last = null;
    }
    pathStates.delete(root);
  },
};

interface PolygonState {
  lines: ThickLines;
  options: LineOptions;
  last: PolygonStamped | null;
}

const polygonStates = new WeakMap<Group, PolygonState>();

/** RViz's Polygon: the outline of a `PolygonStamped`, closed. */
export const polygonConverter: Converter<PolygonStamped, Group, LineOptions> = {
  messageType: "geometry_msgs/msg/PolygonStamped",
  create(options) {
    const lines = new ThickLines({ width: options.width ?? 0.03, color: options.color ?? 0x19ff00, alpha: options.alpha ?? 1 });
    const root = new Group();
    root.add(lines.object);
    polygonStates.set(root, { lines, options: { ...options }, last: null });
    return root;
  },
  update(root, msg) {
    const s = polygonStates.get(root) as PolygonState;
    s.last = msg;
    const pts = msg.polygon.points;
    const n = pts.length;
    if (n < 2) {
      s.lines.commit(0, "strip", false);
      return;
    }
    const total = n + 1;
    const array = s.lines.begin(total);
    for (let i = 0; i < total; i++) {
      const p = pts[i % n] as PolygonStamped["polygon"]["points"][number];
      const o = i * 7;
      array[o] = p.x;
      array[o + 1] = p.y;
      array[o + 2] = p.z;
    }
    s.lines.commit(total, "strip", false);
  },
  setOptions(root, options) {
    const s = polygonStates.get(root) as PolygonState;
    s.options = { ...options };
    s.lines.setStyle({ width: options.width ?? 0.03, color: options.color ?? 0x19ff00, alpha: options.alpha ?? 1 });
    if (s.last) polygonConverter.update(root, s.last, undefined as never);
  },
  dispose(root) {
    const s = polygonStates.get(root);
    if (s) s.last = null;
    polygonStates.delete(root);
  },
};
