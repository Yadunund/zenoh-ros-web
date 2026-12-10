// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// RViz's Camera display for the 3D view: an image and its `sensor_msgs/CameraInfo`, drawn as the
// image projected at a distance along the optical axis, as a frustum (the camera's field of view as
// lines from the optical centre to the image corners), or both. The pinhole model (fx, fy, cx, cy of
// K) places the image; lens distortion is not applied.

import { BufferAttribute, BufferGeometry, Group, LineBasicMaterial, LineSegments, Mesh, PlaneGeometry } from "three";
import { QoS, type RosSubscription, type StandardMessages } from "../../../ros/index.js";
import type { DisplayContext } from "../../display.js";
import { ObjectDisplay } from "../../object-display.js";
import { MessageStats, now, type DisplayStats } from "../../stats.js";
import type { MessageInfo } from "../../../ros/index.js";
import { CompressedDecoder, showDecoded, type CompressedImageMessage } from "./compressed.js";
import { ImageSurface, type ImageMessage, type ImageStyle } from "./image-surface.js";

type CameraInfo = StandardMessages["sensor_msgs/msg/CameraInfo"];

/** Options of the `camera` display. */
export interface CameraOptions extends ImageStyle {
  /** The image topic (`Image`, or `CompressedImage` with `compressed`). */
  topic?: string | null;
  /** The `CameraInfo` topic. Default `camera_info` next to the image topic (one level up for a `/compressed` topic). */
  infoTopic?: string | null;
  /** The image topic carries `CompressedImage`. Default false. */
  compressed?: boolean;
  /** Places the display in this frame instead of the message's. */
  frame?: string | null;
  /** `both` (default), `image` or `frustum`. */
  view?: "both" | "image" | "frustum";
  /** How far from the optical centre the image plane is drawn, metres. Default 1. */
  distance?: number;
  /** Frustum line colour as 0xRRGGBB. Default 0xffffff. */
  color?: number;
  /** Opacity of the image and the frustum lines from 0 to 1. Default 1. */
  alpha?: number;
}

/** The `camera_info` topic that belongs to an image topic. */
export function infoTopicOf(imageTopic: string): string {
  const parts = imageTopic.split("/");
  if (parts[parts.length - 1] === "compressed" || parts[parts.length - 1] === "compressedDepth") parts.pop();
  parts.pop();
  parts.push("camera_info");
  return parts.join("/");
}

export class CameraDisplay extends ObjectDisplay {
  private options: CameraOptions;
  private readonly root = new Group();
  private readonly surface: ImageSurface;
  private readonly mesh: Mesh;
  private readonly lines: LineSegments;
  private readonly corners = new Float32Array(8 * 2 * 3);
  private info: { width: number; height: number; fx: number; fy: number; cx: number; cy: number } | null = null;
  private subscriptions: RosSubscription[] = [];
  private decoder: CompressedDecoder<{ info: MessageInfo | null; started: number }> | null = null;
  private readonly imageCounters = new MessageStats();
  private readonly infoCounters = new MessageStats();

  /** Creates a camera display. */
  constructor(options: CameraOptions = {}) {
    super("camera");
    this.options = { ...options };
    this.topic = options.topic ?? null;
    this.frameOverride = options.frame ?? null;
    this.surface = new ImageSurface(options);
    this.mesh = new Mesh(new PlaneGeometry(1, 1), this.surface.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.rotation.x = Math.PI;
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(this.corners, 3));
    this.lines = new LineSegments(geometry, new LineBasicMaterial({ color: options.color ?? 0xffffff, opacity: options.alpha ?? 1, transparent: (options.alpha ?? 1) < 1 }));
    this.lines.frustumCulled = false;
    this.lines.visible = false;
    this.root.add(this.mesh, this.lines);
    this.surface.onResize = () => this.layout();
    this.setObject(this.root);
  }

  /** The surface that draws the image. */
  get imageSurface(): ImageSurface {
    return this.surface;
  }

  private layout(): void {
    const view = this.options.view ?? "both";
    const d = this.options.distance ?? 1;
    const s = this.surface;
    const width = this.info?.width || s.width;
    const height = this.info?.height || s.height;
    if (width === 0 || height === 0) return;
    // Without a CameraInfo, a 60 degree horizontal field of view stands in.
    const fx = this.info?.fx ?? width / (2 * Math.tan(Math.PI / 6));
    const fy = this.info?.fy ?? fx;
    const cx = this.info?.cx ?? width / 2;
    const cy = this.info?.cy ?? height / 2;
    const x0 = ((0 - cx) / fx) * d;
    const x1 = ((width - cx) / fx) * d;
    const y0 = ((0 - cy) / fy) * d;
    const y1 = ((height - cy) / fy) * d;
    this.mesh.scale.set(x1 - x0, y1 - y0, 1);
    this.mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, d);
    this.mesh.visible = s.width > 0 && (view === "both" || view === "image");
    const c = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ] as const;
    const a = this.corners;
    let k = 0;
    const put = (x: number, y: number, z: number): void => {
      a[k++] = x;
      a[k++] = y;
      a[k++] = z;
    };
    for (let i = 0; i < 4; i++) {
      put(0, 0, 0);
      put((c[i] as readonly [number, number])[0], (c[i] as readonly [number, number])[1], d);
    }
    for (let i = 0; i < 4; i++) {
      const p = c[i] as readonly [number, number];
      const q = c[(i + 1) % 4] as readonly [number, number];
      put(p[0], p[1], d);
      put(q[0], q[1], d);
    }
    this.lines.geometry.getAttribute("position").needsUpdate = true;
    this.lines.visible = view === "both" || view === "frustum";
  }

  protected override onAttach(context: DisplayContext): void {
    if (this.options.compressed) {
      this.decoder = new CompressedDecoder(
        (decoded, m, tag) => {
          showDecoded(this.surface, decoded);
          this.afterImage(m.header);
          this.imageCounters.endAt(tag.info, tag.started);
        },
        (e) => context.reportError(e, this),
      );
    }
    if (this.topic) this.subscribe(this.topic, context);
  }

  override setTopic(topic: string | null): void {
    this.topic = topic;
    this.closeSubscriptions();
    if (topic && this.context) this.subscribe(topic, this.context);
  }

  /** Applies new options. */
  setOptions(options: Record<string, unknown>): void {
    const o = options as CameraOptions;
    this.options = { ...this.options, ...o };
    this.surface.setStyle(o);
    const line = this.lines.material as LineBasicMaterial;
    if (o.color !== undefined) line.color.setHex(o.color);
    if (o.alpha !== undefined) {
      line.opacity = o.alpha;
      line.transparent = o.alpha < 1;
    }
    if ("frame" in o) this.setFrame(o.frame ?? null);
    if (o.infoTopic !== undefined && this.topic && this.context) {
      this.closeSubscriptions();
      this.subscribe(this.topic, this.context);
    }
    this.layout();
    this.context?.requestRender();
  }

  private closeSubscriptions(): void {
    for (const s of this.subscriptions.splice(0)) s.close();
  }

  private subscribe(topic: string, context: DisplayContext): void {
    const node = context.node;
    if (!node) {
      context.reportError(new Error(`display "camera" has topic "${topic}" but the host has no ROS node`), this);
      return;
    }
    const guard = (counters: MessageStats, fn: () => void, info: Parameters<MessageStats["end"]>[0]): void => {
      counters.begin();
      try {
        fn();
      } catch (e) {
        context.reportError(e, this);
      }
      counters.end(info);
    };
    const qos = { qos: QoS.sensorData };
    this.subscriptions.push(
      this.options.compressed
        ? node.createSubscription<CompressedImageMessage>(topic, "sensor_msgs/msg/CompressedImage", (m, info) => this.decoder?.push(m, { info, started: now() }), qos)
        : node.createSubscription<ImageMessage>(topic, "sensor_msgs/msg/Image", (m, info) => guard(this.imageCounters, () => this.feed(m), info), qos),
    );
    const infoTopic = this.options.infoTopic === undefined ? infoTopicOf(topic) : this.options.infoTopic;
    if (infoTopic) this.subscriptions.push(node.createSubscription<CameraInfo>(infoTopic, "sensor_msgs/msg/CameraInfo", (m, info) => guard(this.infoCounters, () => this.feedInfo(m), info), qos));
  }

  /** Shows an image as if it had arrived on the topic. */
  feed(message: ImageMessage): void {
    this.surface.feed(message);
    this.afterImage(message.header);
  }

  /** Takes the intrinsics of a `CameraInfo`. */
  feedInfo(message: CameraInfo): void {
    const k = message.k;
    if (k.length < 9 || !(k[0] as number) || !(k[4] as number)) return;
    const next = { width: message.width, height: message.height, fx: k[0] as number, fy: k[4] as number, cx: k[2] as number, cy: k[5] as number };
    const info = this.info;
    if (!info || info.width !== next.width || info.height !== next.height || info.fx !== next.fx || info.fy !== next.fy || info.cx !== next.cx || info.cy !== next.cy) {
      this.info = next;
      this.layout();
      this.context?.requestRender();
    }
  }

  private afterImage(header: { stamp: { sec: number; nanosec: number }; frame_id: string }): void {
    this.contentFrame = header.frame_id;
    this.contentStamp = header.stamp.sec + header.stamp.nanosec * 1e-9;
    this.context?.requestRender();
  }

  /** Counts of the image messages handled. */
  stats(): DisplayStats {
    return this.imageCounters.snapshot();
  }

  /** Counts of the `CameraInfo` messages handled. */
  updateStats(): DisplayStats {
    return this.infoCounters.snapshot();
  }

  protected override onDispose(): void {
    this.closeSubscriptions();
    this.decoder?.dispose();
    this.mesh.geometry.dispose();
    this.lines.geometry.dispose();
    (this.lines.material as LineBasicMaterial).dispose();
    this.surface.dispose();
    this.root.clear();
  }
}
