// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Maps the parsed content of an RViz 2 `.rviz` file to what a viewer takes: the fixed frame, the camera view,
// the displays (a type name and options for `ViewerApi.addDisplay`), the tools and an image panel. The
// function takes the parsed YAML as plain objects, so it needs no YAML parser and no three.js. What has no
// counterpart is reported as a warning, never as an error.

import type { ViewOptions } from "./controls.js";
import type { ToolType } from "./tools.js";

/** A display of an imported file. */
export interface RvizDisplay {
  /** The registered display type (`laser-scan`, `map`, ...). */
  type: string;
  /** The display's name in the file. */
  label: string;
  /** Whether the display, and every group it is in, is enabled. */
  enabled: boolean;
  /** The options for `addDisplay`: the topic, colours as 0xRRGGBB numbers, and the display's own. */
  options: Record<string, unknown>;
}

/** An RViz Image display, which RViz draws in a panel of its own. */
export interface RvizImage {
  /** The display's name in the file. */
  label: string;
  /** The image topic. */
  topic: string;
  /** Whether the display, and every group it is in, is enabled. */
  enabled: boolean;
}

/** A panel of nav2_rviz_plugins in the file's `Panels` (the panels of RViz itself are not read). */
export interface RvizPanel {
  /** `nav2` (Navigation 2), `docking`, `selector` or `route-tool`. */
  type: "nav2" | "docking" | "selector" | "route-tool";
  /** The panel's name in the file. */
  label: string;
}

/** What `importRviz` makes of a file. */
export interface RvizImport {
  /** The fixed frame, without a leading slash; null when the file names none. */
  fixedFrame: string | null;
  /** The camera view, with `controls: "rviz"` (the input mapping of RViz); null when the file holds no view. */
  view: ViewOptions | null;
  /** The displays, in file order, with the displays of groups flattened. */
  displays: RvizDisplay[];
  /** The Image displays. */
  images: RvizImage[];
  /** The interaction tools of the file that have a counterpart. */
  tools: ToolType[];
  /** The panels of nav2_rviz_plugins. */
  panels: RvizPanel[];
  /**
   * The tools of nav2_rviz_plugins: `goal` for the Nav2 Goal tool (`GoalTool`, which hands its pose to the Navigation 2
   * panel; it is also listed in `tools` as `goal-pose`), `costmap-cost` for the Costmap Cost tool.
   */
  nav2Tools: ("goal" | "costmap-cost")[];
  /** What was left out or approximated, one sentence each. */
  warnings: string[];
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** The properties of one RViz object, tracking which were read so that the rest can be reported. */
class Props {
  private readonly used = new Set<string>();

  constructor(
    readonly raw: Obj,
    private readonly label: string,
    private readonly warnings: string[],
  ) {}

  has(key: string): boolean {
    return key in this.raw;
  }

  take(key: string): unknown {
    this.used.add(key);
    return this.raw[key];
  }

  /** A nested group of properties, which are tracked on their own. */
  group(key: string): Props | null {
    const v = this.take(key);
    return isObj(v) ? new Props(v, `${this.label} ${key}`, this.warnings) : null;
  }

  /** Marks keys as read without using them. */
  ignore(...keys: string[]): void {
    for (const k of keys) this.used.add(k);
  }

  warn(message: string): void {
    this.warnings.push(`${this.label}: ${message}`);
  }

  /** Reports every property nothing has read. */
  rest(): void {
    for (const k of Object.keys(this.raw)) if (!this.used.has(k)) this.warn(`property "${k}" is not supported`);
  }
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);

/** `"160; 160; 164"` (or with commas, or `#rrggbb`) as 0xRRGGBB. */
function color(v: unknown): number | undefined {
  if (typeof v === "number") return v;
  const s = str(v);
  if (s === undefined) return undefined;
  const hex = /^#([0-9a-f]{6})$/i.exec(s.trim());
  if (hex) return parseInt(hex[1] as string, 16);
  const m = /^\s*(\d+)\s*[;,]\s*(\d+)\s*[;,]\s*(\d+)\s*$/.exec(s);
  if (!m) return undefined;
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => Math.min(255, Number(x)));
  return ((r as number) << 16) | ((g as number) << 8) | (b as number);
}

/** A ROS 2 name as the displays take it: global, with a leading slash. */
function topicName(v: unknown): string | undefined {
  const s = str(v)?.trim();
  if (!s) return undefined;
  return s.startsWith("/") ? s : `/${s}`;
}

/** A frame name without a leading slash; `<Fixed Frame>` and the empty name are no frame. */
function frameName(v: unknown): string | undefined {
  const s = str(v)?.trim();
  if (!s || s === "<Fixed Frame>") return undefined;
  return s.replace(/^\/+/, "");
}

/** The topic of a display: the `Value` of its `Topic` group, which also holds QoS settings the displays choose for themselves. */
function topicOf(p: Props, key = "Topic"): string | undefined {
  const t = p.take(key);
  if (isObj(t)) return topicName(t["Value"]);
  return topicName(t);
}

function set(o: Obj, key: string, v: unknown): void {
  if (v !== undefined) o[key] = v;
}

/** Properties of RViz's display chrome that no viewer needs. */
const CHROME = ["Class", "Name", "Enabled", "Value", "Status", "Expanded"];

/** The `Style` and the sizes of point displays. */
function pointSize(p: Props, o: Obj): void {
  const style = str(p.take("Style"));
  const pixels = num(p.take("Size (Pixels)"));
  const metres = num(p.take("Size (m)"));
  if (style === "Points") set(o, "size", pixels);
  else if (metres !== undefined) {
    o["size"] = metres;
    o["sizeMetres"] = true;
  }
}

/** Colour transformer, channel, bounds and colormap of a point cloud or laser scan. */
function pointColour(p: Props, o: Obj, cloud: boolean): void {
  const transformer = str(p.take("Color Transformer")) ?? "";
  const channel = str(p.take("Channel Name"));
  const flat = color(p.take("Color"));
  const rainbow = bool(p.take("Use rainbow")) !== false;
  const invert = bool(p.take("Invert Rainbow")) === true;
  const minColor = color(p.take("Min Color")) ?? 0x000000;
  const maxColor = color(p.take("Max Color")) ?? 0xffffff;
  const autoIntensity = bool(p.take("Autocompute Intensity Bounds")) !== false;
  const minIntensity = num(p.take("Min Intensity"));
  const maxIntensity = num(p.take("Max Intensity"));
  const valueBounds = p.group("Autocompute Value Bounds");
  const autoValue = valueBounds ? bool(valueBounds.take("Value")) !== false : true;
  const minValue = valueBounds ? num(valueBounds.take("Min Value")) : undefined;
  const maxValue = valueBounds ? num(valueBounds.take("Max Value")) : undefined;
  valueBounds?.rest();
  const axis = str(p.take("Axis"))?.toLowerCase();
  p.ignore("Position Transformer", "Use Fixed Frame", "Selectable", "Filter size");
  let scalar = false;
  switch (transformer) {
    case "Intensity":
      o["colorBy"] = "intensity";
      if (cloud) set(o, "field", channel);
      scalar = true;
      if (!autoIntensity) {
        set(o, "min", minIntensity);
        set(o, "max", maxIntensity);
      }
      break;
    case "FlatColor":
      o["colorBy"] = "flat";
      set(o, "color", flat);
      break;
    case "AxisColor":
      if (cloud) {
        o["colorBy"] = "axis";
        if (axis === "x" || axis === "y" || axis === "z") o["axis"] = axis;
        scalar = true;
        if (!autoValue) {
          set(o, "min", minValue);
          set(o, "max", maxValue);
        }
      } else {
        p.warn('Color Transformer "AxisColor" has no counterpart for laser scans; drawn in a flat colour');
        o["colorBy"] = "flat";
        set(o, "color", flat);
      }
      break;
    case "RGB8":
    case "RGBF32":
      if (cloud) o["colorBy"] = "rgb";
      else {
        p.warn(`Color Transformer "${transformer}" has no counterpart for laser scans; drawn in a flat colour`);
        o["colorBy"] = "flat";
      }
      break;
    case "":
      if (cloud) o["colorBy"] = "auto";
      else {
        o["colorBy"] = "flat";
        set(o, "color", flat);
      }
      break;
    default:
      p.warn(`Color Transformer "${transformer}" is not supported`);
  }
  if (scalar) {
    if (!rainbow) o["colormap"] = { stops: [{ t: 0, color: minColor }, { t: 1, color: maxColor }] };
    else if (invert) p.warn('"Invert Rainbow" is not supported');
  }
}

function vectorColours(p: Props, o: Obj, linear: string, angular: string): void {
  set(o, "linearColor", color(p.take(`${linear} Color`)));
  set(o, "angularColor", color(p.take(`${angular} Color`)));
  set(o, "linearScale", num(p.take(`${linear} Arrow Scale`)));
  set(o, "angularScale", num(p.take(`${angular} Arrow Scale`)));
  set(o, "width", num(p.take("Arrow Width")));
  set(o, "alpha", num(p.take("Alpha")));
  p.ignore("Hide Small Values", "History Length");
}

/** `Shape`, `Color`, `Alpha` and the length of the arrow or axes of a pose display. */
function poseShape(p: Props, o: Obj): void {
  const shape = str(p.take("Shape"));
  if (shape !== undefined) o["shape"] = shape === "Axes" ? "axes" : "arrow";
  set(o, "color", color(p.take("Color")));
  set(o, "alpha", num(p.take("Alpha")));
  const head = num(p.take("Head Length"));
  const shaft = num(p.take("Shaft Length"));
  const arrow = num(p.take("Arrow Length"));
  const maxArrow = num(p.take("Max Arrow Length"));
  const axes = num(p.take("Axes Length"));
  const length = shape === "Axes" ? axes : (arrow ?? maxArrow ?? (head !== undefined && shaft !== undefined ? head + shaft : undefined));
  set(o, "length", length);
  p.ignore("Head Radius", "Shaft Radius", "Axes Radius", "Arrow Width", "Min Arrow Length", "Head Diameter", "Shaft Diameter", "Radius");
}

function covariance(p: Props, o: Obj): void {
  const c = p.group("Covariance");
  if (!c) return;
  const position = c.group("Position");
  const on = bool(c.take("Value")) !== false && (position ? bool(position.take("Value")) !== false : true);
  o["covariance"] = on;
  if (position) {
    set(o, "covarianceColor", color(position.take("Color")));
    set(o, "covarianceAlpha", num(position.take("Alpha")));
    set(o, "covarianceScale", num(position.take("Scale")));
    position.rest();
  }
  const orientation = c.group("Orientation");
  if (orientation && bool(orientation.take("Value")) === true) p.warn("the orientation covariance is not drawn");
  c.rest();
}

function grid(p: Props, o: Obj): void {
  set(o, "cellSize", num(p.take("Cell Size")));
  set(o, "cells", num(p.take("Plane Cell Count")));
  set(o, "color", color(p.take("Color")));
  set(o, "alpha", num(p.take("Alpha")));
  const plane = str(p.take("Plane"));
  if (plane) o["plane"] = plane.toLowerCase();
  set(o, "frame", frameName(p.take("Reference Frame")));
  const offset = p.group("Offset");
  if (offset && (num(offset.take("X")) || num(offset.take("Y")) || num(offset.take("Z")))) p.warn("a grid offset is not supported");
  offset?.ignore("X", "Y", "Z");
  if (num(p.take("Normal Cell Count"))) p.warn("normal cells are not drawn");
  p.group("Line Style")?.ignore("Line Width", "Value");
}

function tf(p: Props, o: Obj): void {
  set(o, "showAxes", bool(p.take("Show Axes")));
  set(o, "showNames", bool(p.take("Show Names")));
  set(o, "showLinks", bool(p.take("Show Arrows")));
  const scale = num(p.take("Marker Scale"));
  if (scale !== undefined) {
    o["axesLength"] = 0.3 * scale;
    o["nameSize"] = 0.1 * scale;
  }
  const frames = p.group("Frames");
  if (frames) {
    const all = bool(frames.take("All Enabled"));
    const names: string[] = [];
    for (const [name, v] of Object.entries(frames.raw)) {
      frames.ignore(name);
      if (name !== "All Enabled" && isObj(v) && v["Value"] !== false) names.push(name);
    }
    if (all === false) o["frames"] = names;
  }
  p.ignore("Filter (blacklist)", "Filter (whitelist)", "Frame Timeout", "Tree", "Update Interval", "Show Axes");
}

function marker(p: Props, o: Obj): void {
  const ns = p.group("Namespaces");
  if (ns) {
    const names = Object.entries(ns.raw);
    for (const [k] of names) ns.ignore(k);
    if (names.some(([, v]) => v === false)) o["namespaces"] = names.filter(([, v]) => v !== false).map(([k]) => k);
  }
  p.ignore("Queue Size");
}

function map(p: Props, o: Obj): void {
  const scheme = str(p.take("Color Scheme"));
  if (scheme === "map" || scheme === "costmap" || scheme === "raw") o["scheme"] = scheme;
  else if (scheme !== undefined) p.warn(`Color Scheme "${scheme}" is not supported`);
  set(o, "alpha", num(p.take("Alpha")));
  const behind = bool(p.take("Draw Behind"));
  if (behind !== undefined) o["layer"] = behind ? -1 : 0;
  const updates = p.has("Update Topic") ? topicOf(p, "Update Topic") : undefined;
  set(o, "updatesTopic", updates);
  if (bool(p.take("Binary representation")) === true) p.warn("the binary representation is not supported");
  p.ignore("Binary threshold", "Use Timestamp");
}

function path(p: Props, o: Obj): void {
  set(o, "color", color(p.take("Color")));
  set(o, "alpha", num(p.take("Alpha")));
  set(o, "width", num(p.take("Line Width")));
  p.ignore("Line Style", "Buffer Length");
  const style = str(p.take("Pose Style"));
  const length = num(p.take("Length"));
  if (style === "Axes" || style === "Arrows") {
    o["poses"] = style === "Axes" ? "axes" : "arrows";
    set(o, "poseLength", length);
    if (p.has("Pose Color")) p.warn('"Pose Color" is not supported');
  }
  p.ignore("Pose Color", "Head Diameter", "Head Length", "Shaft Diameter", "Shaft Length", "Radius");
  const offset = p.group("Offset");
  if (offset && (num(offset.take("X")) || num(offset.take("Y")) || num(offset.take("Z")))) p.warn("a path offset is not supported");
  offset?.ignore("X", "Y", "Z");
}

type Importer = (p: Props, o: Obj) => void;

interface ClassMap {
  type: string;
  /** Whether the display reads a topic named by `Topic`. */
  topic: boolean;
  fill: Importer;
}

const poseLike: Importer = (p, o) => poseShape(p, o);

const CLASSES: Record<string, ClassMap> = {
  "rviz_default_plugins/Grid": { type: "grid", topic: false, fill: grid },
  "rviz_default_plugins/Axes": {
    type: "axes",
    topic: false,
    fill: (p, o) => {
      set(o, "length", num(p.take("Length")));
      set(o, "alpha", num(p.take("Alpha")));
      set(o, "frame", frameName(p.take("Reference Frame")));
      p.ignore("Radius", "Show Trail");
    },
  },
  "rviz_default_plugins/TF": { type: "tf", topic: false, fill: tf },
  "rviz_default_plugins/LaserScan": {
    type: "laser-scan",
    topic: true,
    fill: (p, o) => {
      pointSize(p, o);
      set(o, "alpha", num(p.take("Alpha")));
      set(o, "decay", num(p.take("Decay Time")));
      pointColour(p, o, false);
    },
  },
  "rviz_default_plugins/PointCloud2": {
    type: "point-cloud",
    topic: true,
    fill: (p, o) => {
      pointSize(p, o);
      set(o, "alpha", num(p.take("Alpha")));
      set(o, "decay", num(p.take("Decay Time")));
      pointColour(p, o, true);
    },
  },
  "rviz_default_plugins/Map": { type: "map", topic: true, fill: map },
  "rviz_default_plugins/RobotModel": {
    type: "robot-model",
    topic: false,
    fill: (p, o) => {
      const source = str(p.take("Description Source"));
      if (source === "File") p.warn("a description from a file is not supported; the description topic is used");
      set(o, "topic", topicOf(p, "Description Topic"));
      set(o, "alpha", num(p.take("Alpha")));
      const visual = bool(p.take("Visual Enabled"));
      if (visual === false) o["showModel"] = false;
      if (bool(p.take("Collision Enabled")) === true) p.warn("collision geometry is not drawn");
      const prefix = str(p.take("TF Prefix"));
      if (prefix) o["tfPrefix"] = prefix.endsWith("/") ? prefix : `${prefix}/`;
      p.ignore("Description File", "Links", "Mass Properties", "Update Interval");
    },
  },
  "rviz_default_plugins/Marker": { type: "marker", topic: true, fill: marker },
  "rviz_default_plugins/MarkerArray": { type: "marker-array", topic: true, fill: marker },
  "rviz_default_plugins/Path": { type: "path", topic: true, fill: path },
  "rviz_default_plugins/InteractiveMarkers": {
    type: "interactive-markers",
    topic: false,
    fill: (p, o) => {
      const ns = str(p.take("Interactive Markers Namespace"));
      if (ns) o["namespace"] = ns.startsWith("/") ? ns : `/${ns}`;
      set(o, "showDescriptions", bool(p.take("Show Descriptions")));
      set(o, "showAxes", bool(p.take("Show Axes")));
      set(o, "showVisualAids", bool(p.take("Show Visual Aids")));
      set(o, "enableTransparency", bool(p.take("Enable Transparency")));
    },
  },
  "rviz_default_plugins/Polygon": {
    type: "polygon",
    topic: true,
    fill: (p, o) => {
      set(o, "color", color(p.take("Color")));
      set(o, "alpha", num(p.take("Alpha")));
    },
  },
  "rviz_default_plugins/Pose": { type: "pose", topic: true, fill: poseLike },
  "rviz_default_plugins/PoseArray": { type: "pose-array", topic: true, fill: poseLike },
  "nav2_rviz_plugins/ParticleCloud": {
    type: "particle-cloud",
    topic: true,
    fill: (p, o) => {
      const shape = str(p.take("Shape"));
      if (shape !== undefined) o["shape"] = shape === "Axes" ? "axes" : shape === "Arrow (3D)" ? "arrow-3d" : "arrow-flat";
      set(o, "color", color(p.take("Color")));
      set(o, "alpha", num(p.take("Alpha")));
      set(o, "minLength", num(p.take("Min Arrow Length")));
      set(o, "maxLength", num(p.take("Max Arrow Length")));
    },
  },
  "rviz_default_plugins/PoseWithCovariance": {
    type: "pose-covariance",
    topic: true,
    fill: (p, o) => {
      poseShape(p, o);
      covariance(p, o);
    },
  },
  "rviz_default_plugins/Odometry": {
    type: "odometry",
    topic: true,
    fill: (p, o) => {
      poseShape(p, o);
      covariance(p, o);
      set(o, "keep", num(p.take("Keep")));
      set(o, "positionTolerance", num(p.take("Position Tolerance")));
      set(o, "angleTolerance", num(p.take("Angle Tolerance")));
    },
  },
  "rviz_default_plugins/Camera": {
    type: "camera",
    topic: false,
    fill: (p, o) => {
      set(o, "topic", topicOf(p, "Image Topic"));
      set(o, "alpha", num(p.take("Overlay Alpha")));
      p.ignore("Zoom Factor", "Visibility", "Far Plane Distance", "Near Plane Distance");
    },
  },
  "rviz_default_plugins/Range": {
    type: "range",
    topic: true,
    fill: (p, o) => {
      set(o, "color", color(p.take("Color")));
      set(o, "alpha", num(p.take("Alpha")));
      p.ignore("Buffer Length");
    },
  },
  "rviz_default_plugins/Wrench": { type: "wrench", topic: true, fill: (p, o) => vectorColours(p, o, "Force", "Torque") },
  "rviz_default_plugins/Twist": { type: "twist", topic: true, fill: (p, o) => vectorColours(p, o, "Linear", "Angular") },
  "rviz_default_plugins/Accel": { type: "accel", topic: true, fill: (p, o) => vectorColours(p, o, "Linear", "Angular") },
  "rviz_default_plugins/Imu": {
    type: "imu",
    topic: true,
    fill: (p, o) => {
      const box = p.group("Box");
      if (box && bool(box.take("Enabled")) === true) p.warn("the orientation box is not drawn");
      box?.ignore("Alpha", "Color", "Size");
      const axes = p.group("Axes");
      if (axes && bool(axes.take("Enabled")) !== false) set(o, "axesLength", num(axes.take("Scale")));
      axes?.ignore("Alpha", "Scale");
      const acceleration = p.group("Acceleration");
      if (acceleration && bool(acceleration.take("Enabled")) !== false) {
        set(o, "accelerationColor", color(acceleration.take("Color")));
        set(o, "accelerationScale", num(acceleration.take("Scale")));
        set(o, "alpha", num(acceleration.take("Alpha")));
      }
      acceleration?.ignore("Alpha", "Color", "Scale");
    },
  },
  "rviz_default_plugins/PointStamped": {
    type: "point-stamped",
    topic: true,
    fill: (p, o) => {
      set(o, "color", color(p.take("Color")));
      set(o, "alpha", num(p.take("Alpha")));
      set(o, "radius", num(p.take("Radius")));
      p.ignore("History Length");
    },
  },
  "rviz_default_plugins/GridCells": {
    type: "grid-cells",
    topic: true,
    fill: (p, o) => {
      set(o, "color", color(p.take("Color")));
      set(o, "alpha", num(p.take("Alpha")));
    },
  },
  "rviz_default_plugins/Effort": {
    type: "effort",
    topic: false,
    fill: (p, o) => {
      set(o, "jointStatesTopic", topicOf(p));
      set(o, "alpha", num(p.take("Alpha")));
      p.ignore("Robot Description", "Width", "Scale", "History Length", "tf_prefix");
    },
  },
  "rviz_default_plugins/Temperature": { type: "temperature", topic: true, fill: () => undefined },
  "rviz_default_plugins/Illuminance": { type: "illuminance", topic: true, fill: () => undefined },
  "rviz_default_plugins/FluidPressure": { type: "fluid-pressure", topic: true, fill: () => undefined },
  "rviz_default_plugins/RelativeHumidity": { type: "relative-humidity", topic: true, fill: () => undefined },
};

const SCALAR_NOTES = new Set(["rviz_default_plugins/Temperature", "rviz_default_plugins/Illuminance", "rviz_default_plugins/FluidPressure", "rviz_default_plugins/RelativeHumidity"]);

const TOOLS: Record<string, ToolType> = {
  "rviz_default_plugins/SetInitialPose": "pose-estimate",
  "rviz_default_plugins/SetGoal": "goal-pose",
  "nav2_rviz_plugins/GoalTool": "goal-pose",
  "rviz_default_plugins/PublishPoint": "publish-point",
  "rviz_default_plugins/Select": "select",
  "rviz_default_plugins/Measure": "measure",
};

const NAV2_TOOLS: Record<string, "goal" | "costmap-cost"> = {
  "nav2_rviz_plugins/GoalTool": "goal",
  "nav2_rviz_plugins/CostmapCostTool": "costmap-cost",
};

const NAV2_PANELS: Record<string, RvizPanel["type"]> = {
  "nav2_rviz_plugins/Navigation 2": "nav2",
  "nav2_rviz_plugins/Docking": "docking",
  "nav2_rviz_plugins/Selector": "selector",
  "nav2_rviz_plugins/Route Tool": "route-tool",
};

/** Tools of RViz that the camera controls of a viewer already cover. */
const CAMERA_TOOLS = new Set(["rviz_default_plugins/MoveCamera", "rviz_default_plugins/FocusCamera", "rviz_default_plugins/Interact"]);

function importDisplays(list: unknown, enabled: boolean, out: RvizImport): void {
  if (!Array.isArray(list)) return;
  for (const entry of list) {
    if (!isObj(entry)) continue;
    const cls = str(entry["Class"]) ?? "";
    const label = str(entry["Name"]) ?? cls;
    const on = enabled && entry["Enabled"] !== false;
    const p = new Props(entry, label, out.warnings);
    p.ignore(...CHROME);
    if (cls === "rviz_common/Group") {
      importDisplays(p.take("Displays"), on, out);
      p.rest();
      continue;
    }
    if (cls === "rviz_default_plugins/Image") {
      const topic = topicOf(p);
      if (topic) out.images.push({ label, topic, enabled: on });
      p.ignore("Max Value", "Min Value", "Median window", "Normalize Range");
      p.rest();
      continue;
    }
    const mapped = CLASSES[cls];
    if (!mapped) {
      out.warnings.push(`${label}: the display class "${cls}" is not supported`);
      continue;
    }
    const options: Obj = {};
    if (mapped.topic) set(options, "topic", topicOf(p));
    mapped.fill(p, options);
    if (SCALAR_NOTES.has(cls)) p.ignore("Alpha", "Auto Determine Bounds", "Max Temperature", "Min Temperature", "Max Illuminance", "Min Illuminance", "Max Pressure", "Min Pressure", "Max Humidity", "Min Humidity");
    p.rest();
    out.displays.push({ type: mapped.type, label, enabled: on, options });
  }
}

function importView(current: unknown, warnings: string[]): ViewOptions | null {
  if (!isObj(current)) return null;
  const p = new Props(current, "view", warnings);
  const cls = str(p.take("Class")) ?? "";
  const view: ViewOptions = { controls: "rviz" };
  const focal = p.group("Focal Point");
  const target: { x?: number; y?: number; z?: number } = {};
  const x = focal ? num(focal.take("X")) : undefined;
  const y = focal ? num(focal.take("Y")) : undefined;
  const z = focal ? num(focal.take("Z")) : undefined;
  focal?.rest();
  if (x !== undefined) target.x = x;
  if (y !== undefined) target.y = y;
  if (z !== undefined) target.z = z;
  const follow = frameName(p.take("Target Frame"));
  if (follow) view.follow = { frame: follow };
  switch (cls) {
    case "rviz_default_plugins/Orbit":
    case "rviz_default_plugins/XYOrbit":
    case "rviz_default_plugins/ThirdPersonFollower":
    case "rviz_default_plugins/FPS": {
      view.mode = "orbit";
      if (cls.endsWith("ThirdPersonFollower")) warnings.push("view: the ThirdPersonFollower view is drawn as an orbit view");
      if (cls.endsWith("FPS")) warnings.push("view: the FPS view is drawn as an orbit view");
      set(view as Obj, "distance", num(p.take("Distance")));
      set(view as Obj, "yaw", num(p.take("Yaw")));
      set(view as Obj, "pitch", num(p.take("Pitch")));
      if (Object.keys(target).length > 0) view.target = target;
      break;
    }
    case "rviz_default_plugins/TopDownOrtho": {
      view.mode = "topdown";
      set(view as Obj, "scale", num(p.take("Scale")));
      set(view as Obj, "yaw", num(p.take("Angle")));
      const tx = num(p.take("X"));
      const ty = num(p.take("Y"));
      if (tx !== undefined) target.x = tx;
      if (ty !== undefined) target.y = ty;
      if (Object.keys(target).length > 0) view.target = target;
      p.ignore("Invert Z Axis");
      break;
    }
    default:
      warnings.push(`view: the view class "${cls}" is not supported`);
      p.ignore("Distance", "Yaw", "Pitch", "Scale", "Angle", "X", "Y");
      return view;
  }
  p.ignore("Name", "Value", "Near Clip Distance", "Enable Stereo Rendering");
  p.rest();
  return view;
}

/**
 * Maps the parsed content of an RViz 2 `.rviz` file (the object a YAML parser returns for it) to a fixed
 * frame, a view, displays, an image panel and tools. Display classes map to the display types of this
 * library (`rviz_default_plugins/LaserScan` to `laser-scan`, and so on); topics become global names;
 * colours become 0xRRGGBB numbers. Properties and classes without a counterpart are listed in `warnings`.
 * Never throws: input that is not an RViz file yields an empty result with a warning.
 */
export function importRviz(doc: unknown): RvizImport {
  const out: RvizImport = { fixedFrame: null, view: null, displays: [], images: [], tools: [], panels: [], nav2Tools: [], warnings: [] };
  const manager = isObj(doc) ? doc["Visualization Manager"] : undefined;
  if (!isObj(manager)) {
    out.warnings.push('the file has no "Visualization Manager": it is not an RViz configuration');
    return out;
  }
  const global = manager["Global Options"];
  if (isObj(global)) out.fixedFrame = frameName(global["Fixed Frame"]) ?? null;
  importDisplays(manager["Displays"], manager["Enabled"] !== false, out);
  const tools = manager["Tools"];
  if (Array.isArray(tools)) {
    for (const t of tools) {
      const cls = isObj(t) ? str(t["Class"]) : undefined;
      if (!cls || CAMERA_TOOLS.has(cls)) continue;
      const nav2 = NAV2_TOOLS[cls];
      if (nav2 && !out.nav2Tools.includes(nav2)) out.nav2Tools.push(nav2);
      const mapped = TOOLS[cls];
      if (!mapped && !nav2) out.warnings.push(`the tool class "${cls}" is not supported`);
      else if (mapped && !out.tools.includes(mapped)) out.tools.push(mapped);
    }
  }
  const panels = isObj(doc) ? doc["Panels"] : undefined;
  if (Array.isArray(panels)) {
    for (const p of panels) {
      const cls = isObj(p) ? str(p["Class"]) : undefined;
      const type = cls ? NAV2_PANELS[cls] : undefined;
      if (type) out.panels.push({ type, label: (isObj(p) ? str(p["Name"]) : undefined) ?? cls ?? type });
    }
  }
  const views = manager["Views"];
  if (isObj(views)) out.view = importView(views["Current"], out.warnings);
  return out;
}
