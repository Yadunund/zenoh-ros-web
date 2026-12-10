// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// One interactive marker as RViz draws it (rviz_default_plugins' InteractiveMarker and
// InteractiveMarkerControl, BSD-3-Clause): its pose in its reference frame, its controls with their markers
// (drawn through the marker display's visuals, so cubes, arrows and rings of every interactive marker share
// the instanced batches, lines and text of the display), its description, its axes, the line that shows a
// control's axis while it is dragged, its menu, and the state of a drag.

import { Matrix4, Quaternion, Ray, Vector2, Vector3 } from "three";
import type { CameraInfo } from "../../display.js";
import { createTransform, LATEST, type TfBuffer } from "../../tf/index.js";
import type { ContextMenuItem } from "../../menu.js";
import { emptyMarker } from "../marker/marker-reader.js";
import { createVisual, MarkerType, multiplyAffine, type Marker, type MarkerOwner, type Visual, type VisualHost } from "../marker/visuals.js";
import { InteractionMode, makeTitle, OrientationMode, type InteractiveMarkerControlMsg, type InteractiveMarkerMsg, type MenuEntryMsg } from "./autocomplete.js";
import { ControlDragger, type DragView, type PoseQ } from "./control-math.js";

/** The highlight of a control: none, the pointer over it, or pressed (RViz's ambient values). */
export const Highlight = {
  /** Not highlighted. */
  NONE: 0,
  /** The pointer is over the control. */
  HOVER: 0.3,
  /** The control is pressed. */
  ACTIVE: 0.5,
} as const;

/** The values of `MenuEntry.command_type`. */
export const MenuCommand = {
  /** The choice is reported as MENU_SELECT feedback. */
  FEEDBACK: 0,
  /** Runs `ros2 run <command>` (not possible in a browser: shown disabled). */
  ROSRUN: 1,
  /** Runs `ros2 launch <command>` (not possible in a browser: shown disabled). */
  ROSLAUNCH: 2,
} as const;

const ONE = new Vector3(1, 1, 1);
const X = new Vector3(1, 0, 0);
const tmpM = new Matrix4();
const tmpM2 = new Matrix4();
const tmpQ = new Quaternion();
const tmpV = new Vector3();

/** A marker of a control, drawn by a visual of the display. */
interface ControlVisual {
  visual: Visual;
  owner: MarkerOwner;
  /** The marker as it arrived (after completion); restyled for highlights. */
  marker: Marker;
  /** The marker's pose in the frame of the control's markers. */
  local: Matrix4;
  /** The frame of a marker that names its own: its pose is taken relative to the control at the first placement. */
  ownFrame: string | null;
}

/** One control of an interactive marker. */
export class Control {
  readonly name: string;
  readonly description: string;
  readonly mode: number;
  readonly orientationMode: number;
  readonly alwaysVisible: boolean;
  readonly dragger: ControlDragger;
  /** Shown at all (the description control follows `showDescriptions`). */
  visible = true;
  highlight: number = Highlight.NONE;
  readonly visuals: ControlVisual[] = [];

  /** Builds the control and the visuals of its markers. `owners` maps each visual's owner back to it, for picking. */
  constructor(
    msg: InteractiveMarkerControlMsg,
    private readonly host: VisualHost,
    readonly marker: InteractiveMarker,
    owners: Map<MarkerOwner, Control>,
    rotation = 0,
  ) {
    this.name = msg.name;
    this.description = msg.description;
    this.mode = msg.interaction_mode;
    this.orientationMode = msg.orientation_mode;
    this.alwaysVisible = msg.always_visible;
    const o = msg.orientation;
    this.dragger = new ControlDragger({
      mode: msg.interaction_mode,
      orientationMode: msg.orientation_mode,
      orientation: new Quaternion(o.x, o.y, o.z, o.w).normalize(),
      independent: msg.independent_marker_orientation,
    });
    this.dragger.rotation = rotation;
    for (const m of msg.markers) {
      const visual = createVisual(m.type, host);
      if (!visual) {
        host.reportError(new Error(`interactive marker ${marker.name}, control ${msg.name}: unknown marker type ${m.type}`));
        continue;
      }
      const owner: MarkerOwner = { ns: marker.name, id: m.id, type: m.type };
      visual.tag(owner);
      owners.set(owner, this);
      const p = m.pose;
      const local = new Matrix4().compose(tmpV.set(p.position.x, p.position.y, p.position.z), tmpQ.set(p.orientation.x, p.orientation.y, p.orientation.z, p.orientation.w).normalize(), ONE);
      const entry: ControlVisual = { visual, owner, marker: m, local, ownFrame: m.header.frame_id !== "" ? m.header.frame_id : null };
      visual.apply(m);
      this.visuals.push(entry);
    }
  }

  /** Whether the control is an interactive one (anything but NONE takes the pointer to move or to click). */
  get movable(): boolean {
    return this.mode !== InteractionMode.NONE && this.mode !== InteractionMode.BUTTON && this.mode !== InteractionMode.MENU;
  }

  /** Sets the highlight, restyling the markers. */
  setHighlight(h: number): void {
    if (h === this.highlight) return;
    this.highlight = h;
    for (const v of this.visuals) v.visual.apply(h === 0 ? v.marker : brighten(v.marker, h));
  }

  /** Releases the visuals. */
  dispose(owners: Map<MarkerOwner, Control>): void {
    for (const v of this.visuals) {
      owners.delete(v.owner);
      v.visual.dispose();
    }
    this.visuals.length = 0;
  }

  /** Places the markers under the reference matrix `ref` and the marker pose; `shown` false hides them. */
  place(ref: Matrix4, pose: PoseQ, view: Pick<DragView, "direction" | "up"> | null, shown: boolean, tf: TfBuffer, fixed: string): void {
    if (!shown) {
      for (const v of this.visuals) v.visual.setBase(null);
      return;
    }
    const q = this.dragger.markersOrientation(pose.orientation, view, tmpQ);
    const node = multiplyAffine(tmpM, ref, tmpM2.compose(pose.position, q, ONE));
    const base = new Matrix4();
    for (const v of this.visuals) {
      if (v.ownFrame !== null) {
        // A marker with a frame of its own: placed in the fixed frame through it once, then kept relative to the control.
        const t = createTransform();
        if (v.ownFrame === fixed || tf.tryLookup(fixed, v.ownFrame, LATEST, t)) {
          const frameM = v.ownFrame === fixed ? new Matrix4() : new Matrix4().compose(tmpV.set(t.translation.x, t.translation.y, t.translation.z), new Quaternion(t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w), ONE);
          v.local.premultiply(frameM).premultiply(new Matrix4().copy(node).invert());
          v.ownFrame = null;
        } else {
          v.visual.setBase(null);
          continue;
        }
      }
      v.visual.setBase(multiplyAffine(base, node, v.local));
    }
  }
}

/** The marker with `h` added to its colours (RViz adds the highlight as ambient light). */
function brighten(m: Marker, h: number): Marker {
  const add = (c: Marker["color"]): Marker["color"] => ({ r: Math.min(1, c.r + h), g: Math.min(1, c.g + h), b: Math.min(1, c.b + h), a: c.a });
  return { ...m, color: add(m.color), colors: m.colors.map(add) };
}

/** What `InteractiveMarker` needs from the display. */
export interface MarkerParts {
  host: VisualHost;
  owners: Map<MarkerOwner, Control>;
}

/** A menu entry and its children. */
interface MenuNode {
  entry: MenuEntryMsg;
  children: number[];
}

/**
 * The context menu of entries as RViz builds it: entries in message order, a child under the parent named before it (a child named
 * before its parent is dropped), a title starting with `[x]` or `[ ]` shown as a check box. Entries that run commands (`ROSRUN`,
 * `ROSLAUNCH`) cannot run in a browser and are disabled. Returns the top-level items and the ids dropped.
 */
export function menuTree(entries: readonly MenuEntryMsg[]): {
  /** The top-level items. */
  items: ContextMenuItem[];
  /** Ids of entries whose parent was not named before them. */
  dropped: number[];
} {
  const nodes = new Map<number, MenuNode>();
  const top: number[] = [];
  const dropped: number[] = [];
  for (const entry of entries) {
    if (entry.parent_id === 0) {
      nodes.set(entry.id, { entry, children: [] });
      top.push(entry.id);
      continue;
    }
    const parent = nodes.get(entry.parent_id);
    if (!parent) {
      dropped.push(entry.id);
      continue;
    }
    nodes.set(entry.id, { entry, children: [] });
    parent.children.push(entry.id);
  }
  const build = (ids: number[]): ContextMenuItem[] =>
    ids.map((id) => {
      const node = nodes.get(id) as MenuNode;
      const t = node.entry.title;
      const checked = t.startsWith("[x]") ? true : t.startsWith("[ ]") ? false : null;
      const title = checked === null ? t : t.slice(3).replace(/^ /, "");
      return { id, title, checked, enabled: node.children.length > 0 || node.entry.command_type === MenuCommand.FEEDBACK, children: build(node.children) };
    });
  return { items: build(top), dropped };
}

/** One interactive marker. */
export class InteractiveMarker {
  readonly name: string;
  description = "";
  scale = 1;
  /** The frame of the header. */
  referenceFrame = "";
  /** The stamp of the header, seconds; 0 for a frame-locked marker. */
  referenceTime = 0;
  /** A zero stamp: the marker follows its frame as TF changes. */
  frameLocked = true;
  /** The pose in the reference frame. */
  readonly pose: PoseQ = { position: new Vector3(), orientation: new Quaternion() };
  readonly controls = new Map<string, Control>();
  private description_: Control | null = null;
  menu: ContextMenuItem[] = [];
  /** The menu's entries by id. */
  readonly menuEntries = new Map<number, MenuEntryMsg>();
  dragging = false;
  /** The pose changed in a drag since the last POSE_UPDATE. */
  poseChanged = false;
  /** When the last POSE_UPDATE of a drag went out (the display's clock, milliseconds). */
  lastPublishMs = -Infinity;
  /** The control that last moved the marker or was clicked. */
  lastControl = "";
  /** A pose the server sent while the marker was dragged, applied when the drag ends. */
  private requested: PoseQ | null = null;
  /** The reference frame in the fixed frame. */
  readonly ref = new Matrix4();
  /** Whether `ref` is known; a marker whose frame has no transform is hidden. */
  refValid = false;
  private axes: Visual[] = [];
  private readonly axesLocal: Matrix4[] = [];
  private aid: Visual | null = null;
  private aidControl: Control | null = null;
  private readonly parts: MarkerParts;
  private readonly t = createTransform();

  /** Creates an empty marker of a name. */
  constructor(name: string, parts: MarkerParts) {
    this.name = name;
    this.parts = parts;
  }

  /** The description control, when the marker has a description. */
  get descriptionControl(): Control | null {
    return this.description_;
  }

  /** Whether the marker has a menu. */
  get hasMenu(): boolean {
    return this.menu.length > 0;
  }

  /** Takes a full message (already completed by `autoComplete`). Controls are matched by name, so a control keeps its turned angle. */
  process(msg: InteractiveMarkerMsg): void {
    this.description = msg.description;
    this.scale = msg.scale;
    this.setHeader(msg.header);
    const p = msg.pose;
    this.pose.position.set(p.position.x, p.position.y, p.position.z);
    this.pose.orientation.set(p.orientation.x, p.orientation.y, p.orientation.z, p.orientation.w).normalize();
    this.poseChanged = false;
    const old = new Map(this.controls);
    this.controls.clear();
    for (const c of msg.controls) {
      const previous = old.get(c.name);
      old.delete(c.name);
      previous?.dispose(this.parts.owners);
      this.controls.set(c.name, new Control(c, this.parts.host, this, this.parts.owners, previous?.dragger.rotation ?? 0));
    }
    for (const c of old.values()) c.dispose(this.parts.owners);
    this.description_?.dispose(this.parts.owners);
    this.description_ = new Control(makeTitle(msg), this.parts.host, this, this.parts.owners);
    this.menuEntries.clear();
    for (const e of msg.menu_entries) this.menuEntries.set(e.id, e);
    this.menu = menuTree(msg.menu_entries).items;
    this.disposeAid();
  }

  /** Takes a pose of an update: applied at once, or when the current drag ends. */
  processPose(header: InteractiveMarkerMsg["header"], pose: InteractiveMarkerMsg["pose"]): void {
    this.setHeader(header);
    const o = pose.orientation;
    const q = o.x === 0 && o.y === 0 && o.z === 0 && o.w === 0 ? new Quaternion() : new Quaternion(o.x, o.y, o.z, o.w).normalize();
    const next: PoseQ = { position: new Vector3(pose.position.x, pose.position.y, pose.position.z), orientation: q };
    if (this.dragging) this.requested = next;
    else this.setPose(next.position, next.orientation, "");
  }

  private setHeader(header: InteractiveMarkerMsg["header"]): void {
    this.referenceFrame = header.frame_id;
    this.referenceTime = header.stamp.sec + header.stamp.nanosec * 1e-9;
    this.frameLocked = header.stamp.sec === 0 && header.stamp.nanosec === 0;
  }

  /** Moves the marker; `control` names the control that moved it (empty for the server). */
  setPose(position: Vector3, orientation: Quaternion, control: string): void {
    this.pose.position.copy(position);
    this.pose.orientation.copy(orientation);
    this.poseChanged = true;
    this.lastControl = control;
  }

  /** Starts a drag. */
  startDragging(): void {
    this.dragging = true;
    this.poseChanged = false;
  }

  /** Ends a drag and applies a pose the server sent meanwhile. */
  stopDragging(): void {
    this.dragging = false;
    for (const c of this.controls.values()) c.dragger.end();
    this.aidControl = null;
    if (this.requested) {
      const r = this.requested;
      this.requested = null;
      this.setPose(r.position, r.orientation, "");
    }
  }

  /** Shows the axis line of `control` while it is dragged (the `showVisualAids` option). */
  showAid(control: Control): void {
    this.aidControl = control;
  }

  /** Looks the reference frame up: the latest transform for a frame-locked marker, the identity for one in the fixed frame. False when TF lacks it. */
  updateReference(tf: TfBuffer, fixed: string): boolean {
    const frame = this.referenceFrame;
    if (frame === "" || frame === fixed) {
      this.ref.identity();
      this.refValid = true;
      return true;
    }
    const t = this.t;
    const time = this.frameLocked ? LATEST : this.referenceTime;
    if (!tf.tryLookup(fixed, frame, time, t) && !tf.tryLookup(fixed, frame, LATEST, t)) {
      this.refValid = false;
      return false;
    }
    this.ref.compose(tmpV.set(t.translation.x, t.translation.y, t.translation.z), tmpQ.set(t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w), ONE);
    this.refValid = true;
    return true;
  }

  /** The time of the reference transform of a frame-locked marker (the latest common time of its frame and the fixed frame), seconds. */
  referenceStamp(tf: TfBuffer, fixed: string): number {
    if (!this.frameLocked) return this.referenceTime;
    if (this.referenceFrame === "" || this.referenceFrame === fixed) return 0;
    try {
      return tf.latestCommonTime(fixed, this.referenceFrame);
    } catch {
      return 0;
    }
  }

  /** The camera axes turned into the reference frame. */
  viewIn(camera: CameraInfo | null | undefined): Pick<DragView, "direction" | "up" | "right"> | null {
    if (!camera) return null;
    const inv = tmpQ.setFromRotationMatrix(this.ref).invert();
    return { direction: camera.direction.clone().applyQuaternion(inv), up: camera.up.clone().applyQuaternion(inv), right: camera.right.clone().applyQuaternion(inv) };
  }

  /** Places every control, the axes and the visual aid. `interactive` false shows only the controls that are always visible. */
  place(tf: TfBuffer, fixed: string, camera: CameraInfo | null | undefined, interactive: boolean, showAxes: boolean, showDescription: boolean, showAids: boolean): void {
    if (!this.updateReference(tf, fixed)) {
      for (const c of this.controls.values()) c.place(this.ref, this.pose, null, false, tf, fixed);
      this.description_?.place(this.ref, this.pose, null, false, tf, fixed);
      this.placeAxes(false);
      this.placeAid(null);
      return;
    }
    const view = this.viewIn(camera);
    for (const c of this.controls.values()) c.place(this.ref, this.pose, view, c.visible && (c.alwaysVisible || interactive), tf, fixed);
    const d = this.description_;
    if (d) d.place(this.ref, this.pose, view, showDescription && this.description !== "", tf, fixed);
    this.placeAxes(showAxes);
    const aid = this.aidControl;
    this.placeAid(showAids && aid && interactive && aid.orientationMode !== OrientationMode.VIEW_FACING && (aid.mode === InteractionMode.MOVE_AXIS || aid.mode === InteractionMode.ROTATE_AXIS || aid.mode === InteractionMode.MOVE_ROTATE) ? aid : null);
  }

  private placeAxes(show: boolean): void {
    if (!show) {
      for (const a of this.axes) a.setBase(null);
      return;
    }
    if (this.axes.length === 0) {
      const host = this.parts.host;
      const colors = [
        { r: 1, g: 0, b: 0, a: 1 },
        { r: 0, g: 1, b: 0, a: 1 },
        { r: 0, g: 0, b: 1, a: 1 },
      ];
      const turns = [new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2), new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2), new Quaternion()];
      for (let i = 0; i < 3; i++) {
        const v = createVisual(MarkerType.CYLINDER, host) as Visual;
        const m = emptyMarker();
        m.type = MarkerType.CYLINDER;
        m.scale = { x: this.scale * 0.05, y: this.scale * 0.05, z: this.scale };
        m.color = colors[i] as Marker["color"];
        v.apply(m);
        this.axes.push(v);
        const dir = new Vector3(i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0).multiplyScalar(this.scale / 2);
        this.axesLocal.push(new Matrix4().compose(dir, turns[i] as Quaternion, ONE));
      }
    }
    const node = multiplyAffine(tmpM, this.ref, tmpM2.compose(this.pose.position, this.pose.orientation, ONE));
    const base = new Matrix4();
    for (let i = 0; i < this.axes.length; i++) (this.axes[i] as Visual).setBase(multiplyAffine(base, node, this.axesLocal[i] as Matrix4));
  }

  private placeAid(control: Control | null): void {
    if (!control) {
      this.aid?.setBase(null);
      return;
    }
    if (!this.aid) {
      const v = createVisual(MarkerType.LINE_LIST, this.parts.host) as Visual;
      this.aid = v;
    }
    const axis = X.clone().applyQuaternion(control.dragger.spec.orientation).multiplyScalar(1000);
    const m = emptyMarker();
    m.type = MarkerType.LINE_LIST;
    m.scale = { x: Math.max(0.005, this.scale * 0.01), y: 0, z: 0 };
    m.color = { r: 0.8, g: 0.8, b: 0.8, a: 1 };
    m.points = [
      { x: axis.x, y: axis.y, z: axis.z },
      { x: -axis.x, y: -axis.y, z: -axis.z },
    ];
    this.aid.apply(m);
    const frame = control.dragger.frameOrientation(this.pose.orientation, null, new Quaternion());
    this.aid.setBase(multiplyAffine(new Matrix4(), this.ref, new Matrix4().compose(this.pose.position, frame, ONE)));
  }

  private disposeAid(): void {
    this.aid?.dispose();
    this.aid = null;
    this.aidControl = null;
  }

  /** The drag view of this marker: the context's camera and rays turned into the reference frame. */
  dragView(ray: (x: number, y: number, out: Ray) => Ray | null, toScreen: (p: Vector3, out: Vector2) => Vector2 | null, camera: CameraInfo): DragView {
    const ref = this.ref.clone();
    const inv = this.ref.clone().invert();
    const axes = this.viewIn(camera) as Pick<DragView, "direction" | "up" | "right">;
    const world = new Vector3();
    return {
      ...axes,
      ray: (x, y, out) => {
        const r = ray(x, y, out);
        if (!r) return null;
        r.origin.applyMatrix4(inv);
        r.direction.transformDirection(inv);
        return r;
      },
      toScreen: (p, out) => toScreen(world.copy(p).applyMatrix4(ref), out),
    };
  }

  /** Releases every visual. */
  dispose(): void {
    for (const c of this.controls.values()) c.dispose(this.parts.owners);
    this.controls.clear();
    this.description_?.dispose(this.parts.owners);
    this.description_ = null;
    for (const a of this.axes) a.dispose();
    this.axes = [];
    this.axesLocal.length = 0;
    this.disposeAid();
  }
}
