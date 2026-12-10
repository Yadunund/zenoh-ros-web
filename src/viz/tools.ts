// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// RViz's interaction tools. Three publish: 2D Pose Estimate (PoseWithCovarianceStamped on
// `/initialpose`), 2D Goal Pose (PoseStamped on `/goal_pose`) and Publish Point (PointStamped on
// `/clicked_point`). A press with the left button on the ground plane of the fixed frame places the
// pose or point, a drag turns the pose to face the pointer (the yaw is the direction from the press to
// the pointer), and the release publishes. The controller takes plain `ViewInput` events, so it works
// in a Worker that receives them from the main thread. The message builders are plain functions.
// Select and Measure publish nothing: they report what was picked and what was measured (select.ts, measure.ts).

import { Group, Mesh, type Object3D } from "three";
import type { Node, QosProfile, RosPublisher, RosSubscription, StandardMessages } from "../ros/index.js";
import { QoS } from "../ros/index.js";
import { unitGeometry } from "./builtin/instances.js";
import { PoseGlyphs } from "./builtin/pose-glyphs.js";
import { createShadedMaterial } from "./builtin/shaded-material.js";
import type { ViewInput } from "./input.js";
import { MeasureTool } from "./measure.js";
import type { BoxPickResult, PickHit, PickPoint } from "./pick.js";
import { SelectTool } from "./select.js";

/** The tools that publish: 2D Pose Estimate, 2D Goal Pose and Publish Point. */
export type PublishToolType = "pose-estimate" | "goal-pose" | "publish-point";

/** The tools: the three that publish, `select` (what is under the cursor or in a box) and `measure` (the distance between two clicks). */
export type ToolType = PublishToolType | "select" | "measure";

/** The tool the left mouse button drives, and what it publishes. */
export interface ToolOptions {
  /** Which tool. */
  type: ToolType;
  /** The topic to publish on. Defaults: `/initialpose`, `/goal_pose`, `/clicked_point`. Not used by `select` and `measure`. */
  topic?: string;
  /** The QoS of the publisher. */
  qos?: QosProfile;
  /** The height of the plane the pointer is projected onto, in the fixed frame. Default 0. With `measure`: the plane a click that hits no geometry falls on. */
  groundZ?: number;
  /** `select`: the most hits one selection reports; `total` of the event counts them all. Default 100. */
  maxHits?: number;
  /**
   * The `header.stamp` of the published message: `wall` (default) the browser's wall clock, `zero` the zero time (consumers read it as
   * "the latest transform"), or `clock` the latest `rosgraph_msgs/Clock` message of `clockTopic`, which is the simulation time on a robot that
   * runs on one; it is zero until the first clock message arrives.
   */
  stamp?: "zero" | "wall" | "clock";
  /** With `stamp` `clock`: the clock topic. Default `/clock`. */
  clockTopic?: string;
  /** 2D Pose Estimate: the covariance (6 x 6, row-major) of the message. Default RViz's: 0.25 in x and y, (pi/12)^2 in yaw. */
  covariance?: number[];
  /**
   * The three publishing tools: false reports the pose or point through `onEvent` (with `published` false) and publishes
   * nothing, so the tool needs no node; an application then decides what the click does (a panel's goal, a cost query). Default true.
   */
  publish?: boolean;
}

/** What a tool did, for a caller that wants to show it: `tool` says which. */
export type ToolEvent = PublishToolEvent | SelectToolEvent | MeasureToolEvent;

/** The result of a selection by the `select` tool. */
export interface SelectToolEvent {
  /** Always `select`. */
  tool: "select";
  /** `click` for a click (no hit: an empty selection), `box` for a drag, `clear` for Escape. */
  mode: "click" | "box" | "clear";
  /** The fixed frame the hits' positions are in. */
  frameId: string;
  /** The box of a `box` selection in canvas CSS pixels; null otherwise. */
  box: {
    /** Left edge. */
    x0: number;
    /** Top edge. */
    y0: number;
    /** Right edge. */
    x1: number;
    /** Bottom edge. */
    y1: number;
  } | null;
  /** What was hit, at most `maxHits`. Empty when the selection was cleared. */
  hits: PickHit[];
  /** How many things there were; more than `hits.length` when the box held more than `maxHits`. */
  total: number;
}

/** The result of the `measure` tool: a finished measurement, or its clearing. */
export interface MeasureToolEvent {
  /** Always `measure`. */
  tool: "measure";
  /** The fixed frame the points are in. */
  frameId: string;
  /** The first point; null when the measurement was cleared with Escape. */
  start: PickPoint | null;
  /** The second point; null when cleared. */
  end: PickPoint | null;
  /** The distance in metres; null when cleared. */
  distance: number | null;
}

/** What a publishing tool published. */
export interface PublishToolEvent {
  /** The tool that published. */
  tool: PublishToolType;
  /** The topic published on. */
  topic: string;
  /** The frame of the message. */
  frameId: string;
  /** Metres, in `frameId`. */
  x: number;
  /** Metres, in `frameId`. */
  y: number;
  /** Metres, in `frameId`. */
  z: number;
  /** The yaw of a pose tool; 0 for Publish Point. */
  yaw: number;
  /** False when the tool's `publish` option is false and nothing was published. */
  published: boolean;
}

/** The default topic of each tool. */
export const TOOL_TOPICS: Record<PublishToolType, string> = {
  "pose-estimate": "/initialpose",
  "goal-pose": "/goal_pose",
  "publish-point": "/clicked_point",
};

type Time = { sec: number; nanosec: number };

/** The ROS time of a wall clock reading in milliseconds. */
export function timeOf(ms: number): Time {
  const sec = Math.floor(ms / 1000);
  return { sec, nanosec: Math.round((ms - sec * 1000) * 1e6) };
}

/** The quaternion of a rotation of `yaw` radians about z. */
export function yawQuaternion(yaw: number): {
  /** Always 0. */
  x: number;
  /** Always 0. */
  y: number;
  /** The sine of half the yaw. */
  z: number;
  /** The cosine of half the yaw. */
  w: number;
} {
  return { x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) };
}

/** RViz's covariance for an initial pose: 0.25 m^2 in x and y and (pi/12)^2 rad^2 in yaw. */
export function defaultPoseCovariance(): number[] {
  const c = new Array<number>(36).fill(0);
  c[0] = 0.25;
  c[7] = 0.25;
  c[35] = (Math.PI / 12) ** 2;
  return c;
}

/** The 2D Pose Estimate message for a pose in `frameId` at (`x`, `y`, `z`) facing `yaw`, with `covariance` (6 x 6, row-major). */
export function poseEstimateMessage(frameId: string, x: number, y: number, z: number, yaw: number, stamp: Time, covariance: number[] = defaultPoseCovariance()): StandardMessages["geometry_msgs/msg/PoseWithCovarianceStamped"] {
  return {
    header: { stamp, frame_id: frameId },
    pose: { pose: { position: { x, y, z }, orientation: yawQuaternion(yaw) }, covariance: Float64Array.from(covariance) },
  };
}

/** The 2D Goal Pose message for a pose in `frameId` at (`x`, `y`, `z`) facing `yaw`. */
export function goalPoseMessage(frameId: string, x: number, y: number, z: number, yaw: number, stamp: Time): StandardMessages["geometry_msgs/msg/PoseStamped"] {
  return { header: { stamp, frame_id: frameId }, pose: { position: { x, y, z }, orientation: yawQuaternion(yaw) } };
}

/** The Publish Point message for a point in `frameId`. */
export function pointMessage(frameId: string, x: number, y: number, z: number, stamp: Time): StandardMessages["geometry_msgs/msg/PointStamped"] {
  return { header: { stamp, frame_id: frameId }, point: { x, y, z } };
}

/** What a `ToolController` needs from its host. */
export interface ToolControllerParts {
  /** The node the tools publish through; null publishes nothing. */
  node: Node | null;
  /** The frame the scene is drawn in; the messages carry it as `frame_id`. */
  fixedFrame(): string;
  /** The point of the plane `z = groundZ` (in the fixed frame) under a pixel of the canvas, or null where the ray misses it. */
  project(
    x: number,
    y: number,
    groundZ: number,
  ): {
    /** Metres, in the fixed frame. */
    x: number;
    /** Metres, in the fixed frame. */
    y: number;
    /** Metres, in the fixed frame. */
    z: number;
  } | null;
  /** The group the previews are added to, in the fixed frame. */
  parent: Object3D;
  /** Asks the host to draw a frame. */
  requestRender(): void;
  /** What is under a pixel of the canvas (`select`; `measure` uses it to find geometry). */
  pick?(x: number, y: number): PickHit | null;
  /** What lies in a box of the canvas, at most `limit` hits (`select`). */
  pickBox?(x0: number, y0: number, x1: number, y1: number, limit: number): BoxPickResult;
  /** Called after a tool has published, picked or measured. */
  onEvent?: (event: ToolEvent) => void;
  /** Receives errors raised while publishing. */
  onError?: (error: unknown) => void;
  /** The wall clock in milliseconds; default `Date.now`. */
  now?: () => number;
}

const COLORS: Record<PublishToolType, number> = { "pose-estimate": 0x19b319, "goal-pose": 0xe63319, "publish-point": 0xcc33cc };

type PublishOptions = ToolOptions & { type: PublishToolType };

/** Runs one tool at a time: it consumes the left button's press, drag and release, and publishes (or, for `select` and `measure`, reports) at the release. */
export class ToolController {
  private options: ToolOptions | null = null;
  private publisher: RosPublisher<unknown> | null = null;
  private clockSubscription: RosSubscription | null = null;
  private clock: Time | null = null;
  private readonly preview = new Group();
  private readonly arrow = new PoseGlyphs({ shape: "arrow", color: COLORS["goal-pose"], shaftLength: 0.7, headLength: 0.3, shaftDiameter: 0.08, headDiameter: 0.25 });
  private readonly dot: Mesh;
  private select: SelectTool | null = null;
  private measure: MeasureTool | null = null;
  private pressed: { x: number; y: number; z: number } | null = null;
  private yaw = 0;
  private current: { x: number; y: number; z: number } | null = null;
  /** The number of messages published. */
  published = 0;

  /** Creates the controller on the given host parts. */
  constructor(private readonly parts: ToolControllerParts) {
    this.dot = new Mesh(unitGeometry("sphere"), createShadedMaterial({ color: COLORS["publish-point"] }));
    this.dot.scale.setScalar(0.2);
    this.preview.add(this.arrow.root, this.dot);
    this.preview.visible = false;
    this.preview.userData["pickable"] = false;
  }

  /** The selected tool; null when none is. */
  get tool(): ToolOptions | null {
    return this.options;
  }

  /** Selects a tool, or none. The publisher is created now, so the first click is not the first publication. */
  setTool(options: ToolOptions | null): void {
    this.cancel();
    this.publisher?.close();
    this.publisher = null;
    this.clockSubscription?.close();
    this.clockSubscription = null;
    this.clock = null;
    this.select?.deactivate();
    this.measure?.deactivate();
    this.options = options ? { ...options } : null;
    if (!options) {
      this.preview.removeFromParent();
      return;
    }
    if (options.type === "select" || options.type === "measure") {
      this.preview.removeFromParent();
      if (options.type === "select") this.selectTool().activate(options.maxHits);
      else this.measureTool().activate(options.groundZ);
      return;
    }
    if (!this.preview.parent) this.parts.parent.add(this.preview);
    if (options.publish === false) return;
    const node = this.parts.node;
    if (!node) {
      this.parts.onError?.(new Error(`the ${options.type} tool needs a ROS node to publish through`));
      return;
    }
    const topic = options.topic ?? TOOL_TOPICS[options.type as PublishToolType];
    const qos = { qos: options.qos ?? QoS.default };
    const type = options.type === "pose-estimate" ? "geometry_msgs/msg/PoseWithCovarianceStamped" : options.type === "goal-pose" ? "geometry_msgs/msg/PoseStamped" : "geometry_msgs/msg/PointStamped";
    this.publisher = node.createPublisher<unknown>(topic, type, qos);
    if (options.stamp === "clock") {
      this.clockSubscription = node.createSubscription<StandardMessages["rosgraph_msgs/msg/Clock"]>(options.clockTopic ?? "/clock", "rosgraph_msgs/msg/Clock", (m) => {
        this.clock = { sec: m.clock.sec, nanosec: m.clock.nanosec };
      }, { qos: QoS.sensorData });
    }
  }

  private selectTool(): SelectTool {
    const parts = this.parts;
    this.select ??= new SelectTool({
      pick: (x, y) => parts.pick?.(x, y) ?? null,
      pickBox: (x0, y0, x1, y1, limit) => parts.pickBox?.(x0, y0, x1, y1, limit) ?? { hits: [], total: 0 },
      fixedFrame: () => parts.fixedFrame(),
      parent: parts.parent,
      requestRender: () => parts.requestRender(),
      onEvent: (e) => parts.onEvent?.(e),
    });
    return this.select;
  }

  private measureTool(): MeasureTool {
    const parts = this.parts;
    this.measure ??= new MeasureTool({
      pick: (x, y) => parts.pick?.(x, y) ?? null,
      project: (x, y, z) => parts.project(x, y, z),
      fixedFrame: () => parts.fixedFrame(),
      parent: parts.parent,
      requestRender: () => parts.requestRender(),
      onEvent: (e) => parts.onEvent?.(e),
    });
    return this.measure;
  }

  /** The stamp of a message published now, as the tool's `stamp` option chooses it. */
  private stampNow(options: ToolOptions): Time {
    if (options.stamp === "zero") return { sec: 0, nanosec: 0 };
    if (options.stamp === "clock") return this.clock ?? { sec: 0, nanosec: 0 };
    return timeOf((this.parts.now ?? Date.now)());
  }

  /** Whether a tool is selected. */
  get selected(): boolean {
    return this.options !== null;
  }

  /** Whether a press is in progress. */
  get active(): boolean {
    return this.pressed !== null || (this.select?.pressing ?? false);
  }

  /** Handles a pointer event; true when the tool consumed it (the camera controls must not see it). */
  input(event: ViewInput): boolean {
    const chosen = this.options;
    if (chosen?.type === "select") return this.select?.input(event) ?? false;
    if (chosen?.type === "measure") return this.measure?.input(event) ?? false;
    const options = chosen as PublishOptions | null;
    if (!options || (event.type !== "pointerdown" && event.type !== "pointermove" && event.type !== "pointerup")) return false;
    if (event.type === "pointerdown") {
      if (event.button !== 0 || event.shift || this.pressed) return false;
      const p = this.parts.project(event.x, event.y, options.groundZ ?? 0);
      if (!p) return false;
      this.pressed = p;
      this.current = p;
      this.yaw = 0;
      this.showPreview(options);
      return true;
    }
    if (!this.pressed) return false;
    const p = this.parts.project(event.x, event.y, options.groundZ ?? 0);
    if (p) {
      this.current = p;
      if (options.type !== "publish-point") {
        const dx = p.x - this.pressed.x;
        const dy = p.y - this.pressed.y;
        if (dx !== 0 || dy !== 0) this.yaw = Math.atan2(dy, dx);
      }
    }
    if (event.type === "pointermove") {
      this.showPreview(options);
      return true;
    }
    this.finish(options);
    return true;
  }

  private showPreview(options: PublishOptions): void {
    const at = options.type === "publish-point" ? (this.current ?? this.pressed) : this.pressed;
    if (!at) return;
    this.preview.visible = true;
    this.dot.visible = options.type === "publish-point";
    this.arrow.root.visible = options.type !== "publish-point";
    if (options.type === "publish-point") this.dot.position.set(at.x, at.y, at.z);
    else {
      this.arrow.setOptions({ color: COLORS[options.type] });
      this.arrow.ensure(1);
      this.arrow.set(0, at.x, at.y, at.z, 0, 0, Math.sin(this.yaw / 2), Math.cos(this.yaw / 2));
      this.arrow.commit(1);
    }
    this.parts.requestRender();
  }

  private finish(options: PublishOptions): void {
    const start = this.pressed;
    const end = this.current;
    this.cancel();
    if (!start || !end) return;
    const frame = this.parts.fixedFrame();
    const stamp = this.stampNow(options);
    const topic = options.topic ?? TOOL_TOPICS[options.type];
    const at = options.type === "publish-point" ? end : start;
    const yaw = options.type === "publish-point" ? 0 : this.yaw;
    if (options.publish === false) {
      this.parts.onEvent?.({ tool: options.type, topic, frameId: frame, x: at.x, y: at.y, z: at.z, yaw, published: false });
      return;
    }
    const pub = this.publisher;
    if (!pub) return;
    try {
      if (options.type === "publish-point") pub.publish(pointMessage(frame, end.x, end.y, end.z, stamp));
      else pub.publish(options.type === "pose-estimate" ? poseEstimateMessage(frame, start.x, start.y, start.z, this.yaw, stamp, options.covariance) : goalPoseMessage(frame, start.x, start.y, start.z, this.yaw, stamp));
    } catch (e) {
      this.parts.onError?.(e);
      return;
    }
    this.published++;
    this.parts.onEvent?.({ tool: options.type, topic, frameId: frame, x: at.x, y: at.y, z: at.z, yaw, published: true });
  }

  /** Drops a press in progress without publishing. */
  cancel(): void {
    this.pressed = null;
    this.current = null;
    this.preview.visible = false;
    this.parts.requestRender();
  }

  /** Cancels a gesture in progress and closes the publisher. */
  dispose(): void {
    this.publisher?.close();
    this.publisher = null;
    this.clockSubscription?.close();
    this.clockSubscription = null;
    this.options = null;
    this.select?.dispose();
    this.measure?.dispose();
    this.preview.removeFromParent();
    this.arrow.dispose();
    this.dot.geometry.dispose();
    (this.dot.material as { dispose(): void }).dispose();
  }
}
