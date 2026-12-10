// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { Group, Quaternion, Raycaster, Ray, Vector3, type Intersection, type Object3D } from "three";
import type { Node, Publishable, RosPublisher, RosSubscription, ServiceClient, StandardMessages, StandardServices } from "../../../ros/index.js";
import { QoS } from "../../../ros/index.js";
import type { CameraInfo, DisplayContext, DisplayInputContext, FrameInfo } from "../../display.js";
import type { ViewInput } from "../../input.js";
import { ObjectDisplay } from "../../object-display.js";
import { pickIntersections, type DisplayPick, type PickDetails } from "../../pick.js";
import { MessageStats, type DisplayStats } from "../../stats.js";
import { createTransform, LATEST } from "../../tf/index.js";
import { MergedLines } from "../marker/merged-lines.js";
import { MergedText } from "../marker/merged-text.js";
import { MeshLoader, type Fetch } from "../marker/mesh-loader.js";
import { BatchSet, type MarkerOwner, type VisualHost } from "../marker/visuals.js";
import { autoComplete, InteractionMode, type InteractiveMarkerMsg } from "./autocomplete.js";
import { InteractiveMarkerClient, type InteractiveMarkerClientCounters, type InteractiveMarkerClientState, type GetInteractiveMarkersResponse, type InteractiveMarkerUpdateMsg, type Readiness, type StatusLevel } from "./client.js";
import { Control, Highlight, InteractiveMarker, MenuCommand } from "./interactive-marker.js";

type PointerInput = Extract<ViewInput, { button: number }>;
type Feedback = StandardMessages["visualization_msgs/msg/InteractiveMarkerFeedback"];
type Service = StandardServices["visualization_msgs/srv/GetInteractiveMarkers"];

/** The values of `InteractiveMarkerFeedback.event_type`. */
export const FeedbackType = {
  /** Not sent by this client. */
  KEEP_ALIVE: 0,
  /** The pose of the marker. */
  POSE_UPDATE: 1,
  /** A menu entry was chosen (`menu_entry_id`). */
  MENU_SELECT: 2,
  /** A BUTTON control was clicked. */
  BUTTON_CLICK: 3,
  /** A press on a control. */
  MOUSE_DOWN: 4,
  /** The release after it. */
  MOUSE_UP: 5,
} as const;

/** Options of the `interactive-markers` display. */
export interface InteractiveMarkerOptions {
  /** The namespace of the interactive marker server: `<namespace>/update`, `<namespace>/feedback` and `<namespace>/get_interactive_markers`. */
  namespace?: string | null;
  /** The update topic (`<namespace>/update`), another way to name the namespace. */
  topic?: string | null;
  /** Show each marker's description above it. Default true. */
  showDescriptions?: boolean;
  /** Show each marker's axes. Default false. */
  showAxes?: boolean;
  /** While a MOVE_AXIS, ROTATE_AXIS or MOVE_ROTATE control is dragged, show a line along its axis. Default false. */
  showVisualAids?: boolean;
  /** Keep the transparency of the arrows and rings the client adds to controls without markers. Default true. */
  enableTransparency?: boolean;
  /** The most POSE_UPDATE feedback messages per second while a marker is dragged; the pose at the release is always sent. Default 30. */
  feedbackRate?: number;
  /** Milliseconds without an answer to `get_interactive_markers` before the request is repeated. Default 1000. */
  requestTimeoutMs?: number;
  /** Where `package://pkg/path` and `file://` mesh resources of control markers are served over HTTP. */
  meshBaseUrl?: string | null;
  /** Replaces `fetch` for meshes (main-thread mode only). */
  fetch?: Fetch;
}

/** A status message of the display: the client's state changes and problems with the server's messages. */
export interface InteractiveMarkerStatus {
  /** How serious it is. */
  level: StatusLevel;
  /** What happened. */
  text: string;
}

/** The namespace of an update topic or a namespace: a trailing `/update` (or `/feedback`) is removed. */
export function namespaceOf(topicOrNamespace: string): string {
  return topicOrNamespace.replace(/\/(update|feedback|get_interactive_markers)$/, "").replace(/\/+$/, "");
}

const finite = (...v: number[]): boolean => v.every(Number.isFinite);

/** Whether every float of a marker is finite (RViz refuses the others). */
function validFloats(m: InteractiveMarkerMsg): boolean {
  const p = m.pose;
  if (!finite(p.position.x, p.position.y, p.position.z, p.orientation.x, p.orientation.y, p.orientation.z, p.orientation.w, m.scale)) return false;
  for (const c of m.controls) {
    const o = c.orientation;
    if (!finite(o.x, o.y, o.z, o.w)) return false;
    for (const k of c.markers) {
      const q = k.pose;
      if (!finite(q.position.x, q.position.y, q.position.z, q.orientation.x, q.orientation.y, q.orientation.z, q.orientation.w, k.scale.x, k.scale.y, k.scale.z, k.color.r, k.color.g, k.color.b, k.color.a)) return false;
      for (const pt of k.points) if (!finite(pt.x, pt.y, pt.z)) return false;
    }
  }
  return true;
}

/** A press on a control, until its release. */
interface Press {
  marker: InteractiveMarker;
  control: Control;
  button: number;
  point: Vector3 | null;
}

/** A menu shown, until the choice arrives. */
interface OpenMenu {
  marker: string;
  control: string;
  point: Vector3 | null;
}

const TOUCH_OFFSETS: [number, number][] = [
  [0, 0],
  [12, 0],
  [-12, 0],
  [0, 12],
  [0, -12],
  [9, 9],
  [-9, 9],
  [9, -9],
  [-9, -9],
];

/**
 * RViz's InteractiveMarkers display. It is a client of the interactive marker server of a namespace: it gets the markers from
 * `<ns>/get_interactive_markers`, follows `<ns>/update` (sequence numbers, resets as the client library does, see `client.ts`),
 * draws every control (arrows and rings added where a control has no markers, descriptions, menus) and publishes
 * `<ns>/feedback` (POSE_UPDATE while dragging, at most `feedbackRate` per second, MOUSE_DOWN and MOUSE_UP, BUTTON_CLICK,
 * MENU_SELECT with the mouse point). Dragging takes the pointer through `Display.input`, before the camera controls and only
 * while no interaction tool is selected; a right press on a marker with a menu opens it on release. A marker with a zero stamp
 * follows its frame as TF changes; one with a stamp is placed once, through the transform at that stamp.
 */
export class InteractiveMarkerDisplay extends ObjectDisplay {
  /** True: frame-locked markers follow their frames. */
  readonly followsTf = true;
  private options: InteractiveMarkerOptions;
  private namespace: string | null;
  private readonly root = new Group();
  private readonly host: VisualHost;
  private readonly resolve: { meshBaseUrl: string | null };
  private readonly batches: BatchSet;
  private readonly owners = new Map<MarkerOwner, Control>();
  private readonly markers = new Map<string, InteractiveMarker>();
  private readonly counters = new MessageStats();
  private subscription: RosSubscription | null = null;
  private publisher: RosPublisher<Feedback> | null = null;
  private service: ServiceClient<Service["request"], Service["response"]> | null = null;
  private client: InteractiveMarkerClient | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private fixed = "";
  private press: Press | null = null;
  private hover: Control | null = null;
  private readonly menus = new Map<number, OpenMenu>();
  private readonly raycaster = new Raycaster();
  private readonly statusLog: InteractiveMarkerStatus[] = [];
  private lastFrame: FrameInfo | null = null;
  private interactive = true;
  private readonly transform = createTransform();
  /** The control each pick description this display made names (descriptions are compared by identity: control names can repeat across the title and a control). */
  private readonly picked = new WeakMap<PickDetails, Control>();

  /** Creates the display. `now` is the clock of the feedback throttle, milliseconds. */
  constructor(
    options: InteractiveMarkerOptions = {},
    private readonly now: () => number = () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  ) {
    super("interactive-markers");
    this.options = { ...options };
    const ns = options.namespace ?? options.topic ?? null;
    this.namespace = ns ? namespaceOf(ns) : null;
    this.topic = this.namespace ? `${this.namespace}/update` : null;
    this.batches = new BatchSet(this.root);
    this.resolve = { meshBaseUrl: options.meshBaseUrl ?? null };
    this.host = {
      root: this.root,
      batches: this.batches,
      lines: new MergedLines(this.root),
      text: new MergedText(this.root),
      meshes: new MeshLoader(options.fetch),
      resolve: this.resolve,
      requestRender: () => this.context?.requestRender(),
      reportError: (e) => this.context?.reportError(e, this),
    };
    this.setObject(this.root);
  }

  override get frame(): string | null {
    return null;
  }

  protected override onAttach(context: DisplayContext): void {
    this.fixed = context.fixedFrame;
    this.connect(context);
  }

  /** Connects to the namespace given by a topic (`<ns>/update`) or a namespace; null disconnects. */
  override setTopic(topic: string | null): void {
    this.namespace = topic ? namespaceOf(topic) : null;
    this.topic = this.namespace ? `${this.namespace}/update` : null;
    if (this.context) this.connect(this.context);
  }

  /** Applies new options; a new `namespace` or `topic` reconnects. */
  setOptions(options: Record<string, unknown>): void {
    const next = { ...this.options, ...(options as InteractiveMarkerOptions) };
    const before = this.options;
    this.options = next;
    this.resolve.meshBaseUrl = next.meshBaseUrl ?? null;
    const ns = (options as InteractiveMarkerOptions).namespace ?? (options as InteractiveMarkerOptions).topic;
    if (ns !== undefined) this.setTopic(ns);
    else if ((next.enableTransparency ?? true) !== (before.enableTransparency ?? true)) this.client?.reset();
    this.context?.requestRender();
  }

  /** The client's state: `idle` (no server), `initializing` or `running`. */
  get state(): InteractiveMarkerClientState {
    return this.client?.state ?? "idle";
  }

  /** The client's counters. */
  clientStats(): InteractiveMarkerClientCounters | null {
    return this.client?.stats() ?? null;
  }

  /** The latest status messages, oldest first (at most 20). */
  status(): InteractiveMarkerStatus[] {
    return this.statusLog.slice();
  }

  /** The names of the markers shown. */
  markerNames(): string[] {
    return [...this.markers.keys()];
  }

  /** A marker by name, for tests and tools. */
  marker(name: string): InteractiveMarker | undefined {
    return this.markers.get(name);
  }

  /** Counts of the updates and initial answers handled. */
  stats(): DisplayStats {
    return this.counters.snapshot();
  }

  private log(level: StatusLevel, text: string): void {
    this.statusLog.push({ level, text });
    if (this.statusLog.length > 20) this.statusLog.shift();
  }

  private disconnect(): void {
    this.subscription?.close();
    this.publisher?.close();
    this.service?.close();
    this.client?.close();
    this.subscription = null;
    this.publisher = null;
    this.service = null;
    this.client = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.clearMarkers();
  }

  private connect(context: DisplayContext): void {
    this.disconnect();
    const ns = this.namespace;
    if (!ns) return;
    const node = context.node;
    if (!node) {
      context.reportError(new Error(`display "${this.type}" has namespace "${ns}" but the host has no ROS node`), this);
      return;
    }
    const qos = { ...QoS.default, depth: 100 };
    this.service = node.createClient(`${ns}/get_interactive_markers`, "visualization_msgs/srv/GetInteractiveMarkers");
    this.publisher = node.createPublisher(`${ns}/feedback`, "visualization_msgs/msg/InteractiveMarkerFeedback", { qos });
    const service = this.service;
    this.client = new InteractiveMarkerClient(
      {
        serviceReady: () => service.serviceIsReady(),
        request: () => service.call({}, { timeoutMs: Math.max(5000, this.options.requestTimeoutMs ?? 1000) }),
        readiness: (m) => this.readiness(m),
        onInit: (r) => this.applyInit(r),
        onUpdate: (u) => this.applyUpdate(u),
        onReset: () => this.clearMarkers(),
        onStatus: (level, text) => this.log(level, text),
        now: this.now,
      },
      { requestTimeoutMs: this.options.requestTimeoutMs ?? 1000 },
    );
    const client = this.client;
    this.subscription = node.createSubscription(
      `${ns}/update`,
      "visualization_msgs/msg/InteractiveMarkerUpdate",
      (msg, info) => {
        this.counters.begin();
        try {
          client.handleUpdate(msg);
          client.tick();
        } catch (e) {
          context.reportError(e, this);
        }
        this.counters.end(info);
        context.requestRender();
      },
      { qos },
    );
    // The client waits for the server and repeats requests on its own clock; once running, updates and frames drive it.
    this.timer = setInterval(() => {
      if (!this.client) return;
      const before = this.client.state;
      try {
        this.client.tick();
      } catch (e) {
        context.reportError(e, this);
      }
      if (this.client.state !== before || this.client.queued > 0) context.requestRender();
    }, 100);
  }

  /** Whether the transforms of a message's markers and poses exist (see `Readiness`). */
  private readiness(m: GetInteractiveMarkersResponse | InteractiveMarkerUpdateMsg): Readiness {
    const tf = this.context?.tf;
    if (!tf) return "wait";
    let result: Readiness = "ready";
    const check = (header: InteractiveMarkerMsg["header"]): void => {
      if (result === "error") return;
      const frame = header.frame_id;
      if (frame === "" || frame === this.fixed) return;
      const stamp = header.stamp.sec + header.stamp.nanosec * 1e-9;
      if (stamp === 0) {
        if (!tf.canTransform(this.fixed, frame, LATEST)) result = "wait";
        return;
      }
      if (tf.canTransform(this.fixed, frame, stamp)) return;
      let latest: number;
      try {
        latest = tf.latestCommonTime(this.fixed, frame);
      } catch {
        latest = 0;
      }
      result = latest !== 0 && latest > stamp && tf.canTransform(this.fixed, frame, LATEST) ? "error" : "wait";
    };
    for (const im of m.markers) {
      check(im.header);
      for (const c of im.controls) for (const k of c.markers) if (k.header.frame_id !== "") check(k.header);
    }
    if ("poses" in m) for (const p of m.poses) check(p.header);
    return result;
  }

  /** A pose with a stamp is taken into the fixed frame through the transform at that stamp, as the client library does. */
  private toFixed(header: InteractiveMarkerMsg["header"], pose: InteractiveMarkerMsg["pose"]): void {
    const tf = this.context?.tf;
    const stamp = header.stamp.sec + header.stamp.nanosec * 1e-9;
    if (!tf || stamp === 0 || header.frame_id === "" || header.frame_id === this.fixed) return;
    const t = this.transform;
    if (!tf.tryLookup(this.fixed, header.frame_id, stamp, t) && !tf.tryLookup(this.fixed, header.frame_id, LATEST, t)) return;
    const rot = new Quaternion(t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w);
    const p = new Vector3(pose.position.x, pose.position.y, pose.position.z).applyQuaternion(rot).add(new Vector3(t.translation.x, t.translation.y, t.translation.z));
    const o = new Quaternion(pose.orientation.x, pose.orientation.y, pose.orientation.z, pose.orientation.w).premultiply(rot);
    pose.position = { x: p.x, y: p.y, z: p.z };
    pose.orientation = { x: o.x, y: o.y, z: o.z, w: o.w };
    header.frame_id = this.fixed;
  }

  private applyInit(r: GetInteractiveMarkersResponse): void {
    this.counters.begin();
    this.clearMarkers();
    this.updateMarkers(r.markers);
    this.counters.end(null);
    this.context?.requestRender();
  }

  private applyUpdate(u: InteractiveMarkerUpdateMsg): void {
    this.updateMarkers(u.markers);
    for (const p of u.poses) {
      const marker = this.markers.get(p.name);
      if (!marker) {
        this.log("error", `pose received for the unknown marker "${p.name}"`);
        continue;
      }
      if (!finite(p.pose.position.x, p.pose.position.y, p.pose.position.z, p.pose.orientation.x, p.pose.orientation.y, p.pose.orientation.z, p.pose.orientation.w)) {
        this.log("error", `the pose of "${p.name}" contains invalid floats`);
        continue;
      }
      this.toFixed(p.header, p.pose);
      marker.processPose(p.header, p.pose);
    }
    for (const name of u.erases) this.removeMarker(name);
    this.context?.requestRender();
  }

  private updateMarkers(list: InteractiveMarkerMsg[]): void {
    for (const msg of list) {
      if (!validFloats(msg)) {
        this.log("error", `marker "${msg.name}" contains invalid floats`);
        continue;
      }
      if (msg.controls.length === 0) {
        this.log("info", `marker "${msg.name}" is empty`);
        this.removeMarker(msg.name);
        continue;
      }
      autoComplete(msg, this.options.enableTransparency ?? true);
      this.toFixed(msg.header, msg.pose);
      for (const c of msg.controls) for (const k of c.markers) if (k.header.frame_id !== "") this.toFixed(k.header, k.pose);
      let marker = this.markers.get(msg.name);
      if (!marker) {
        marker = new InteractiveMarker(msg.name, { host: this.host, owners: this.owners });
        this.markers.set(msg.name, marker);
      }
      if (this.press?.marker === marker) this.endPress();
      marker.process(msg);
    }
  }

  private removeMarker(name: string): void {
    const m = this.markers.get(name);
    if (!m) return;
    if (this.press?.marker === m) this.press = null;
    if (this.hover?.marker === m) this.hover = null;
    m.dispose();
    this.markers.delete(name);
  }

  private clearMarkers(): void {
    for (const name of [...this.markers.keys()]) this.removeMarker(name);
    this.press = null;
    this.hover = null;
  }

  override update(frame: FrameInfo): void {
    const context = this.context;
    if (!context) return;
    this.lastFrame = frame;
    if (frame.fixedFrame !== this.fixed) {
      // The poses of markers with stamps were taken into the old fixed frame: the client starts over, as RViz's does.
      this.fixed = frame.fixedFrame;
      this.client?.reset();
    }
    try {
      this.client?.tick();
    } catch (e) {
      context.reportError(e, this);
    }
    const interactive = frame.interactive ?? true;
    if (!interactive && this.interactive) {
      this.hover?.setHighlight(Highlight.NONE);
      this.hover = null;
    }
    this.interactive = interactive;
    const o = this.options;
    for (const m of this.markers.values()) m.place(context.tf, this.fixed, frame.camera, interactive, o.showAxes ?? false, o.showDescriptions ?? true, o.showVisualAids ?? false);
    this.publishPoses();
    this.batches.flush();
    this.host.lines.flush();
    this.host.text.flush();
  }

  /** POSE_UPDATE for each dragged marker whose pose changed, at most `feedbackRate` per second each. */
  private publishPoses(): void {
    const rate = this.options.feedbackRate ?? 30;
    const interval = rate > 0 ? 1000 / rate : 0;
    const now = this.now();
    let due = Infinity;
    for (const m of this.markers.values()) {
      if (!m.dragging || !m.poseChanged) continue;
      const next = m.lastPublishMs + interval;
      if (now >= next) {
        this.publishFeedback(m, FeedbackType.POSE_UPDATE, m.lastControl, null);
        m.poseChanged = false;
        m.lastPublishMs = now;
      } else if (next < due) due = next;
    }
    if (due < Infinity && !this.flushTimer) {
      this.flushTimer = setTimeout(
        () => {
          this.flushTimer = null;
          this.context?.requestRender();
        },
        Math.max(1, due - now),
      );
    }
  }

  /** Publishes one feedback message for `marker`: the pose and the mouse point (fixed frame) in the frame RViz uses. */
  private publishFeedback(marker: InteractiveMarker, eventType: number, control: string, mouse: Vector3 | null, menuEntryId = 0): void {
    const pub = this.publisher;
    const context = this.context;
    if (!pub || !context) return;
    const node = context.node as Node;
    const pose = marker.pose;
    let frameId: string;
    let stamp = { sec: 0, nanosec: 0 };
    let position = pose.position.clone();
    let orientation = pose.orientation.clone();
    let mousePoint = mouse ? mouse.clone() : new Vector3();
    if (marker.frameLocked) {
      frameId = marker.referenceFrame === "" ? this.fixed : marker.referenceFrame;
      const t = marker.referenceStamp(context.tf, this.fixed);
      const sec = Math.floor(t);
      stamp = { sec, nanosec: Math.round((t - sec) * 1e9) };
      if (mouse) mousePoint = mouse.clone().applyMatrix4(marker.ref.clone().invert());
    } else {
      frameId = this.fixed;
      position = position.applyMatrix4(marker.ref);
      orientation = orientation.premultiply(new Quaternion().setFromRotationMatrix(marker.ref));
    }
    const msg: Publishable<Feedback> = {
      header: { stamp, frame_id: frameId },
      client_id: node.fullName,
      marker_name: marker.name,
      control_name: control,
      event_type: eventType,
      pose: { position: { x: position.x, y: position.y, z: position.z }, orientation: { x: orientation.x, y: orientation.y, z: orientation.z, w: orientation.w } },
      menu_entry_id: menuEntryId,
      mouse_point: { x: mousePoint.x, y: mousePoint.y, z: mousePoint.z },
      mouse_point_valid: mouse !== null,
    };
    try {
      pub.publish(msg);
    } catch (e) {
      context.reportError(e, this);
    }
  }

  // ---- picking ----------------------------------------------------------------------------------------

  /** Names the control whose marker was hit. */
  describePick(hit: Intersection): PickDetails | null {
    const control = this.controlOf(hit);
    return control ? this.details(control) : null;
  }

  private details(control: Control): PickDetails {
    const d: PickDetails = { kind: "interactive-marker", marker: control.marker.name, control: control.name, interactionMode: control.mode };
    this.picked.set(d, control);
    return d;
  }

  private controlOf(hit: Intersection): Control | null {
    let owner: MarkerOwner | undefined;
    const batch = hit.instanceId !== undefined ? this.batches.batchOf(hit.object) : undefined;
    if (batch) owner = batch.parts[hit.instanceId as number]?.owner;
    for (let o: Object3D | null = hit.object; o && !owner && o !== this.root; o = o.parent) owner = o.userData["marker"] as MarkerOwner | undefined;
    return owner ? (this.owners.get(owner) ?? null) : null;
  }

  /** Tests the line and text markers of the controls against a ray in the fixed frame. */
  pickRay(ray: Ray, threshold: number): DisplayPick | null {
    const line = this.host.lines.pickRay(ray, threshold);
    const text = this.host.text.pickRay(ray, threshold);
    const lc = line?.member.owner ? this.owners.get(line.member.owner) : undefined;
    const tc = text?.member.owner ? this.owners.get(text.member.owner) : undefined;
    if (line && lc && (!text || !tc || line.distance <= text.distance)) return { distance: line.distance, point: { x: line.x, y: line.y, z: line.z }, details: this.details(lc) };
    if (text && tc) return { distance: text.distance, point: { x: text.point.x, y: text.point.y, z: text.point.z }, details: this.details(tc) };
    return null;
  }

  /** The control under a pixel among this display's own objects (hover), with the point hit. */
  private pickOwn(ctx: DisplayInputContext, x: number, y: number): { control: Control; point: Vector3 } | null {
    const ray = ctx.ray(x, y, new Ray());
    if (!ray) return null;
    this.raycaster.ray.copy(ray);
    this.root.updateMatrixWorld(true);
    let best: { control: Control; point: Vector3; distance: number } | null = null;
    for (const hit of pickIntersections(this.root, this.raycaster)) {
      const control = this.controlOf(hit);
      if (control) {
        best = { control, point: hit.point.clone(), distance: hit.distance };
        break;
      }
    }
    const p = this.pickRay(ray, 0.02);
    const control = p?.details ? this.picked.get(p.details) : undefined;
    if (p && control && (!best || p.distance < best.distance)) best = { control, point: new Vector3(p.point.x, p.point.y, p.point.z), distance: p.distance };
    return best;
  }

  /** The control under a pixel when it is the nearest thing there (a press), with the point hit. Touch tries a few pixels around. */
  private pickPress(ctx: DisplayInputContext, x: number, y: number, touch: boolean): { control: Control; point: Vector3 } | null {
    for (const [dx, dy] of touch ? TOUCH_OFFSETS : TOUCH_OFFSETS.slice(0, 1)) {
      const hit = ctx.pick(x + dx, y + dy);
      if (!hit || hit.displayId !== ctx.displayId || !hit.details) continue;
      const control = this.picked.get(hit.details);
      if (control && this.markers.get(control.marker.name) === control.marker) return { control, point: new Vector3(hit.x, hit.y, hit.z) };
    }
    return null;
  }

  // ---- input --------------------------------------------------------------------------------------------

  /** Takes pointer input before the camera controls: presses on controls grab the pointer (see the class comment). */
  input(event: ViewInput, ctx: DisplayInputContext): boolean {
    if (this.markers.size === 0 && !this.press) return false;
    switch (event.type) {
      case "pointerdown":
        return this.pointerDown(event, ctx);
      case "pointermove":
        if (event.buttons === 0 && !this.press) {
          this.hoverAt(ctx, event.x, event.y);
          return false;
        }
        return this.pointerMove(event, ctx);
      case "pointerup":
        return this.pointerUp(event, ctx);
      case "wheel": {
        const press = this.press;
        if (!press || press.button !== 0 || !press.marker.dragging) return press !== null;
        const view = press.marker.dragView(ctx.ray, ctx.toScreen, ctx.camera);
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
        if (press.control.dragger.wheel(view, event.deltaY * unit)) this.moved(press);
        return true;
      }
      case "blur":
        if (this.press) this.endPress();
        return false;
      default:
        return false;
    }
  }

  private hoverAt(ctx: DisplayInputContext, x: number, y: number): void {
    const hit = this.pickOwn(ctx, x, y);
    const control = hit?.control ?? null;
    if (control === this.hover) return;
    this.hover?.setHighlight(Highlight.NONE);
    this.hover = control;
    control?.setHighlight(Highlight.HOVER);
    ctx.setCursor(control ? cursorOf(control) : "");
    this.context?.requestRender();
  }

  private pointerDown(event: PointerInput, ctx: DisplayInputContext): boolean {
    if (this.press) return true;
    if (event.button !== 0 && event.button !== 2) return false;
    const hit = this.pickPress(ctx, event.x, event.y, event.pointerType === "touch");
    if (!hit) return false;
    const { control } = hit;
    const marker = control.marker;
    if (event.button === 2) {
      if (!marker.hasMenu || marker.dragging) return false;
      this.press = { marker, control, button: 2, point: hit.point };
      return true;
    }
    this.press = { marker, control, button: 0, point: hit.point };
    if (this.hover && this.hover !== control) this.hover.setHighlight(Highlight.NONE);
    this.hover = control;
    control.setHighlight(Highlight.ACTIVE);
    ctx.setCursor(cursorOf(control));
    if (control.movable) {
      marker.startDragging();
      marker.lastControl = control.name;
      const grab = hit.point.clone().applyMatrix4(marker.ref.clone().invert());
      control.dragger.begin(marker.dragView(ctx.ray, ctx.toScreen, ctx.camera), event.x, event.y, grab, marker.pose, { shift: event.shift, ctrl: event.ctrl || event.meta === true });
      marker.showAid(control);
    }
    marker.lastControl = control.name;
    this.publishFeedback(marker, FeedbackType.POSE_UPDATE, control.name, hit.point);
    this.publishFeedback(marker, FeedbackType.MOUSE_DOWN, control.name, hit.point);
    this.context?.requestRender();
    return true;
  }

  private pointerMove(event: PointerInput, ctx: DisplayInputContext): boolean {
    const press = this.press;
    if (!press) return false;
    if (press.button === 0 && press.marker.dragging) {
      const view = press.marker.dragView(ctx.ray, ctx.toScreen, ctx.camera);
      if (press.control.dragger.move(view, event.x, event.y, { shift: event.shift, ctrl: event.ctrl || event.meta === true })) this.moved(press);
    }
    return true;
  }

  private moved(press: Press): void {
    const m = press.marker;
    m.setPose(m.pose.position, m.pose.orientation, press.control.name);
    this.context?.requestRender();
  }

  private pointerUp(event: PointerInput, ctx: DisplayInputContext): boolean {
    const press = this.press;
    if (!press) return false;
    if (event.button !== press.button) return true;
    const { marker, control } = press;
    if (press.button === 2) {
      this.press = null;
      if (event.buttons === 0 && !marker.dragging) this.openMenu(ctx, marker, control, event.x, event.y, press.point);
      return true;
    }
    const at = ctx.pick(event.x, event.y);
    const point = at ? new Vector3(at.x, at.y, at.z) : null;
    if (control.mode === InteractionMode.MENU) this.openMenu(ctx, marker, control, event.x, event.y, point);
    this.publishFeedback(marker, FeedbackType.POSE_UPDATE, control.name, point);
    this.publishFeedback(marker, FeedbackType.MOUSE_UP, control.name, point);
    // Last: the server's feedback subscription keeps only the newest message (interactive_markers' default depth 1), so the click must not be followed by others.
    if (control.mode === InteractionMode.BUTTON) this.publishFeedback(marker, FeedbackType.BUTTON_CLICK, control.name, point);
    marker.poseChanged = false;
    this.press = null;
    marker.stopDragging();
    control.setHighlight(Highlight.HOVER);
    this.context?.requestRender();
    return true;
  }

  /** Ends a press without a release (the marker was replaced, the canvas lost focus). */
  private endPress(): void {
    const press = this.press;
    this.press = null;
    if (!press) return;
    press.marker.stopDragging();
    press.control.setHighlight(Highlight.NONE);
  }

  private openMenu(ctx: DisplayInputContext, marker: InteractiveMarker, control: Control, x: number, y: number, point: Vector3 | null): void {
    if (!marker.hasMenu) return;
    const menuId = ctx.showMenu({ x, y, title: marker.description !== "" ? marker.description : marker.name, items: marker.menu });
    this.menus.set(menuId, { marker: marker.name, control: control.name, point });
    marker.lastControl = control.name;
  }

  /** The choice in a marker's menu: MENU_SELECT with the entry's id, the control the menu was opened on and the mouse point. */
  menuSelect(menuId: number, entryId: number | null): void {
    const open = this.menus.get(menuId);
    this.menus.delete(menuId);
    if (!open || entryId === null) return;
    const marker = this.markers.get(open.marker);
    const entry = marker?.menuEntries.get(entryId);
    if (!marker || !entry || entry.command_type !== MenuCommand.FEEDBACK) return;
    this.publishFeedback(marker, FeedbackType.MENU_SELECT, open.control, open.point, entryId);
  }

  /** The camera of the last frame, for tests. */
  get lastCamera(): CameraInfo | null {
    return this.lastFrame?.camera ?? null;
  }

  protected override onDispose(): void {
    this.disconnect();
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.menus.clear();
    this.batches.dispose();
    this.host.lines.dispose();
    this.host.text.dispose();
    this.host.meshes.dispose();
  }
}

/** The CSS cursor over a control, after RViz's cursors. */
function cursorOf(control: Control): string {
  switch (control.mode) {
    case InteractionMode.MOVE_AXIS:
    case InteractionMode.MOVE_PLANE:
    case InteractionMode.MOVE_3D:
      return "move";
    case InteractionMode.ROTATE_AXIS:
    case InteractionMode.ROTATE_3D:
    case InteractionMode.MOVE_ROTATE:
    case InteractionMode.MOVE_ROTATE_3D:
      return "grab";
    case InteractionMode.BUTTON:
    case InteractionMode.MENU:
      return "pointer";
    default:
      return "";
  }
}
