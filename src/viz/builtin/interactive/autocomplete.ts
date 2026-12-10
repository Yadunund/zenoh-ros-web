// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// What an interactive marker client fills in before it draws a marker: default scale and orientation,
// the arrows and rings of a control that has no markers, unique control names, and the title control that
// carries the description. A port of interactive_markers/src/tools.cpp (BSD-3-Clause, Willow Garage and
// Open Robotics), which RViz's InteractiveMarkers display runs on every marker it receives.

import type { StandardMessages } from "../../../ros/index.js";
import { emptyMarker } from "../marker/marker-reader.js";
import { MarkerType, type Marker } from "../marker/visuals.js";

/** `visualization_msgs/msg/InteractiveMarker`. */
export type InteractiveMarkerMsg = StandardMessages["visualization_msgs/msg/InteractiveMarker"];
/** `visualization_msgs/msg/InteractiveMarkerControl`. */
export type InteractiveMarkerControlMsg = StandardMessages["visualization_msgs/msg/InteractiveMarkerControl"];
/** `visualization_msgs/msg/MenuEntry`. */
export type MenuEntryMsg = StandardMessages["visualization_msgs/msg/MenuEntry"];

/** The values of `InteractiveMarkerControl.orientation_mode`. */
export const OrientationMode = {
  /** The control turns with the marker. */
  INHERIT: 0,
  /** The control keeps its orientation in the reference frame. */
  FIXED: 1,
  /** The control faces the camera. */
  VIEW_FACING: 2,
} as const;

/** The values of `InteractiveMarkerControl.interaction_mode`. */
export const InteractionMode = {
  /** No interaction: clicks only report MOUSE_DOWN and MOUSE_UP. */
  NONE: 0,
  /** A left click opens the marker's menu. */
  MENU: 1,
  /** A left click reports BUTTON_CLICK. */
  BUTTON: 2,
  /** Moves along the control's x axis. */
  MOVE_AXIS: 3,
  /** Moves in the plane normal to the control's x axis. */
  MOVE_PLANE: 4,
  /** Turns about the control's x axis. */
  ROTATE_AXIS: 5,
  /** Moves in the plane and turns about its normal. */
  MOVE_ROTATE: 6,
  /** Moves in the plane facing the camera; shift or the wheel moves along the view ray. */
  MOVE_3D: 7,
  /** Turns about the camera's axes; shift turns about the view direction. */
  ROTATE_3D: 8,
  /** MOVE_3D, and ROTATE_3D with ctrl. */
  MOVE_ROTATE_3D: 9,
} as const;

type Quat = { x: number; y: number; z: number; w: number };

let nextMarkerId = 0;

/** Sets a zero quaternion to the identity and normalises any other. */
function normalizeQuat(q: Quat): void {
  if (q.x === 0 && q.y === 0 && q.z === 0 && q.w === 0) {
    q.w = 1;
    return;
  }
  const n = Math.hypot(q.x, q.y, q.z, q.w);
  q.x /= n;
  q.y /= n;
  q.z /= n;
  q.w /= n;
}

/** The x axis of a rotation. */
function xAxis(q: Quat): [number, number, number] {
  return [1 - 2 * (q.y * q.y + q.z * q.z), 2 * (q.x * q.y + q.z * q.w), 2 * (q.x * q.z - q.y * q.w)];
}

/**
 * Fills in what a server may leave out, in place, as the client library does: scale 1 when 0, the identity for a zero orientation,
 * normalised quaternions, the arrows (MOVE_AXIS) and rings (MOVE_PLANE, ROTATE_AXIS, MOVE_ROTATE) of a control without markers, a
 * view-facing text button for a MENU control without markers, unit scales of control markers, a unique id per control marker, and
 * names made unique (`<name>_u<n>`). With `transparency` false, translucent control markers become opaque. A marker without controls
 * is left alone. Returns the marker.
 */
export function autoComplete(msg: InteractiveMarkerMsg, transparency = true): InteractiveMarkerMsg {
  if (msg.controls.length === 0) return msg;
  if (msg.scale === 0) msg.scale = 1;
  normalizeQuat(msg.pose.orientation);
  for (const control of msg.controls) autoCompleteControl(msg, control, transparency);
  uniqueifyControlNames(msg);
  return msg;
}

/** Renames controls whose name repeats an earlier one to `<name>_u<n>`, with one counter per marker. */
export function uniqueifyControlNames(msg: InteractiveMarkerMsg): void {
  let n = 0;
  const names = new Set<string>();
  for (const control of msg.controls) {
    let name = control.name;
    while (names.has(name)) name = `${name}_u${n++}`;
    control.name = name;
    names.add(name);
  }
}

/** Completes one control of `msg` (see `autoComplete`). */
export function autoCompleteControl(msg: InteractiveMarkerMsg, control: InteractiveMarkerControlMsg, transparency = true): void {
  normalizeQuat(control.orientation);
  if (control.markers.length === 0) {
    switch (control.interaction_mode) {
      case InteractionMode.MOVE_AXIS:
        makeArrow(msg, control, 1);
        makeArrow(msg, control, -1);
        break;
      case InteractionMode.MOVE_PLANE:
      case InteractionMode.ROTATE_AXIS:
      case InteractionMode.MOVE_ROTATE:
        makeDisc(msg, control);
        break;
      case InteractionMode.MENU:
        makeViewFacingButton(msg, control, control.description);
        break;
      default:
        break;
    }
  }
  for (const marker of control.markers) {
    if (marker.scale.x === 0) marker.scale.x = 1;
    if (marker.scale.y === 0) marker.scale.y = 1;
    if (marker.scale.z === 0) marker.scale.z = 1;
    normalizeQuat(marker.pose.orientation);
    marker.id = nextMarkerId++;
    marker.ns = msg.name;
    if (!transparency && marker.color.a > 0) marker.color.a = 1;
  }
}

/** A new marker with every field at its zero value and an identity orientation. */
function blankMarker(): Marker {
  return emptyMarker();
}

/** The colour of an autocompleted handle: the absolute x axis of the control's orientation, scaled to a maximum of 1, alpha 0.5. */
export function assignDefaultColor(marker: Marker, q: Quat): void {
  const [ax, ay, az] = xAxis(q);
  const x = Math.abs(ax);
  const y = Math.abs(ay);
  const z = Math.abs(az);
  const m = Math.max(x, y, z);
  marker.color = { r: x / m, g: y / m, b: z / m, a: 0.5 };
}

/** One of the two arrows of a MOVE_AXIS control without markers: along the control's x axis, on the side of the sign of `pos`. */
export function makeArrow(msg: InteractiveMarkerMsg, control: InteractiveMarkerControlMsg, pos: number): void {
  const marker = blankMarker();
  marker.pose.orientation = { ...control.orientation };
  marker.type = MarkerType.ARROW;
  marker.scale = { x: msg.scale * 0.15, y: msg.scale * 0.25, z: msg.scale * 0.2 };
  assignDefaultColor(marker, control.orientation);
  const dist = Math.abs(pos);
  const dir = pos > 0 ? 1 : -1;
  const inner = 0.5 * dist;
  const outer = inner + 0.4;
  marker.points = [
    { x: dir * msg.scale * inner, y: 0, z: 0 },
    { x: dir * msg.scale * outer, y: 0, z: 0 },
  ];
  control.markers.push(marker);
}

/**
 * The ring of a MOVE_PLANE, ROTATE_AXIS or MOVE_ROTATE control without markers: a triangle list in the control's y-z plane from radius
 * 0.5 to 0.5 + `width` times the marker's scale, 36 steps. ROTATE_AXIS shades alternate steps, MOVE_ROTATE alternates dark and full steps.
 */
export function makeDisc(msg: InteractiveMarkerMsg, control: InteractiveMarkerControlMsg, width = 0.3): void {
  const marker = blankMarker();
  marker.pose.orientation = { ...control.orientation };
  marker.type = MarkerType.TRIANGLE_LIST;
  marker.scale = { x: msg.scale, y: msg.scale, z: msg.scale };
  assignDefaultColor(marker, control.orientation);
  const steps = 36;
  const c1: { x: number; y: number; z: number }[] = [];
  const c2: { x: number; y: number; z: number }[] = [];
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const y = 0.5 * Math.cos(a);
    const z = 0.5 * Math.sin(a);
    c1.push({ x: 0, y, z });
    c2.push({ x: 0, y: (1 + width) * y, z: (1 + width) * z });
  }
  const points: { x: number; y: number; z: number }[] = new Array(6 * steps);
  const at = (c: typeof c1, i: number): { x: number; y: number; z: number } => ({ ...(c[i % steps] as (typeof c1)[number]) });
  const base = marker.color;
  const scaled = (t: number): Marker["color"] => ({ r: base.r * t, g: base.g * t, b: base.b * t, a: 1 });
  const colors: Marker["color"][] = [];
  switch (control.interaction_mode) {
    case InteractionMode.ROTATE_AXIS:
      for (let i = 0; i < steps; i++) {
        const p = i * 6;
        points[p] = at(c1, i);
        points[p + 1] = at(c2, i + 1);
        points[p + 2] = at(c1, i + 1);
        points[p + 3] = at(c1, i + 1);
        points[p + 4] = at(c2, i + 1);
        points[p + 5] = at(c2, i + 2);
        const color = scaled(0.6 + 0.4 * (i % 2));
        colors[i * 2] = color;
        colors[i * 2 + 1] = { ...color };
      }
      marker.colors = colors;
      break;
    case InteractionMode.MOVE_ROTATE:
      for (let i = 0; i < steps - 1; i += 2) {
        let p = i * 6;
        let c = i * 2;
        points[p] = at(c1, i);
        points[p + 1] = at(c2, i + 1);
        points[p + 2] = at(c1, i + 1);
        points[p + 3] = at(c1, i + 1);
        points[p + 4] = at(c2, i + 1);
        points[p + 5] = at(c1, i + 2);
        const dark = scaled(0.6);
        colors[c] = dark;
        colors[c + 1] = { ...dark };
        p += 6;
        c += 2;
        points[p] = at(c2, i);
        points[p + 1] = at(c2, i + 1);
        points[p + 2] = at(c1, i);
        points[p + 3] = at(c2, i + 1);
        points[p + 4] = at(c2, i + 2);
        points[p + 5] = at(c1, i + 2);
        colors[c] = { ...base };
        colors[c + 1] = { ...base };
      }
      marker.colors = colors;
      break;
    default:
      for (let i = 0; i < steps; i++) {
        const p = i * 6;
        points[p] = at(c1, i);
        points[p + 1] = at(c2, i);
        points[p + 2] = at(c1, i + 1);
        points[p + 3] = at(c2, i);
        points[p + 4] = at(c2, i + 1);
        points[p + 5] = at(c1, i + 1);
      }
      break;
  }
  marker.points = points;
  control.markers.push(marker);
}

/** The text of a MENU control without markers: white, view facing, above the marker. */
export function makeViewFacingButton(msg: InteractiveMarkerMsg, control: InteractiveMarkerControlMsg, text: string): void {
  control.orientation_mode = OrientationMode.VIEW_FACING;
  control.independent_marker_orientation = false;
  const marker = blankMarker();
  const s = 0.25 * msg.scale;
  const z = 1.2 * msg.scale;
  marker.type = MarkerType.TEXT_VIEW_FACING;
  marker.scale = { x: s, y: s, z: s };
  marker.color = { r: 1, g: 1, b: 1, a: 1 };
  marker.pose.position = { x: s * -0.1, y: 0, z: z + s * -0.1 };
  marker.text = text;
  control.markers.push(marker);
}

/** The control that shows the marker's description: a white view-facing text 1.4 scales above the marker, NONE, always visible. */
export function makeTitle(msg: InteractiveMarkerMsg): InteractiveMarkerControlMsg {
  const marker = blankMarker();
  marker.type = MarkerType.TEXT_VIEW_FACING;
  marker.scale = { x: msg.scale * 0.15, y: msg.scale * 0.15, z: msg.scale * 0.15 };
  marker.color = { r: 1, g: 1, b: 1, a: 1 };
  marker.pose.position = { x: 0, y: 0, z: msg.scale * 1.4 };
  marker.text = msg.description;
  const control: InteractiveMarkerControlMsg = {
    name: "",
    orientation: { x: 0, y: 0, z: 0, w: 1 },
    orientation_mode: OrientationMode.VIEW_FACING,
    interaction_mode: InteractionMode.NONE,
    always_visible: true,
    markers: [marker],
    independent_marker_orientation: false,
    description: "",
  };
  autoCompleteControl(msg, control);
  return control;
}
