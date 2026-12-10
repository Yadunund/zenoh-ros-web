// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The Image and CompressedImage displays as a textured quad in the 3D scene, placed through TF at
// the frame of the image's header. The pixels are drawn by an ImageSurface (see image-surface.ts).

import { Group, Mesh, PlaneGeometry } from "three";
import { QoS, type RosSubscription } from "../../../ros/index.js";
import type { DisplayContext } from "../../display.js";
import { ObjectDisplay } from "../../object-display.js";
import { MessageStats, now, type DisplayStats } from "../../stats.js";
import type { MessageInfo } from "../../../ros/index.js";
import { CompressedDecoder, showDecoded, type CompressedImageMessage } from "./compressed.js";
import { ImageSurface, type ImageMessage, type ImageStyle } from "./image-surface.js";

/** Options of the `image` and `compressed-image` displays. */
export interface ImageDisplayOptions extends ImageStyle {
  /** The topic of the image. */
  topic?: string | null;
  /** Places the image in this frame instead of the message's. */
  frame?: string | null;
  /** Width of the quad in metres; the height follows from the aspect ratio. Default 1. */
  width?: number;
  /** `xy` (default): the image lies in the x-y plane of its frame, its top towards +y. `optical`: the image is `distance` metres ahead along +z of an optical frame (x right, y down), as a camera sees it. */
  plane?: "xy" | "optical";
  /** With `plane` `optical`: how far ahead of the frame's origin the image lies, in metres. Default 1. */
  distance?: number;
  /** The QoS of the subscription; default `QoS.sensorData`. */
  qos?: object;
}

/** Image (`compressed` false) or CompressedImage (`compressed` true) on a quad. */
export class ImageDisplay extends ObjectDisplay {
  private options: ImageDisplayOptions;
  private readonly root = new Group();
  private readonly surface: ImageSurface;
  private readonly mesh: Mesh;
  private subscription: RosSubscription | null = null;
  private decoder: CompressedDecoder<{ info: MessageInfo | null; started: number }> | null = null;
  private readonly counters = new MessageStats();

  /** Creates the display; `compressed` selects `CompressedImage` messages instead of `Image`. */
  constructor(
    private readonly compressed: boolean,
    options: ImageDisplayOptions = {},
  ) {
    super(compressed ? "compressed-image" : "image");
    this.options = { ...options };
    this.topic = options.topic ?? null;
    this.frameOverride = options.frame ?? null;
    this.surface = new ImageSurface(options);
    this.mesh = new Mesh(new PlaneGeometry(1, 1), this.surface.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.root.add(this.mesh);
    this.surface.onResize = () => this.layout();
    this.setObject(this.root);
  }

  /** The surface that draws the image: its counts show how images reached the GPU. */
  get imageSurface(): ImageSurface {
    return this.surface;
  }

  private layout(): void {
    const s = this.surface;
    if (s.width === 0) return;
    const w = this.options.width ?? 1;
    this.mesh.scale.set(w, (w * s.height) / s.width, 1);
    if (this.options.plane === "optical") {
      this.mesh.rotation.x = Math.PI;
      this.mesh.position.set(0, 0, this.options.distance ?? 1);
    } else {
      this.mesh.rotation.x = 0;
      this.mesh.position.set(0, 0, 0);
    }
    this.mesh.visible = true;
  }

  protected override onAttach(context: DisplayContext): void {
    if (this.compressed) {
      // A compressed image counts as handled when its decoded image is on the surface, so the counts show images dropped while a decode ran.
      this.decoder = new CompressedDecoder(
        (decoded, m, tag) => {
          showDecoded(this.surface, decoded);
          this.afterImage(m.header);
          this.counters.endAt(tag.info, tag.started);
        },
        (e) => context.reportError(e, this),
      );
    }
    if (this.topic) this.subscribe(this.topic, context);
  }

  override setTopic(topic: string | null): void {
    this.topic = topic;
    this.subscription?.close();
    this.subscription = null;
    if (topic && this.context) this.subscribe(topic, this.context);
  }

  /** Applies new style, `width`, `plane`, `distance` or `frame` options. */
  setOptions(options: Record<string, unknown>): void {
    const o = options as ImageDisplayOptions;
    this.options = { ...this.options, ...o };
    this.surface.setStyle(o);
    if ("frame" in o) this.setFrame(o.frame ?? null);
    this.layout();
    this.context?.requestRender();
  }

  private subscribe(topic: string, context: DisplayContext): void {
    const node = context.node;
    if (!node) {
      context.reportError(new Error(`display "${this.type}" has topic "${topic}" but the host has no ROS node`), this);
      return;
    }
    const qos = (this.options.qos as object | undefined) ?? QoS.sensorData;
    const handle = (fn: () => void, info: Parameters<MessageStats["end"]>[0]): void => {
      this.counters.begin();
      try {
        fn();
      } catch (e) {
        context.reportError(e, this);
      }
      this.counters.end(info);
    };
    this.subscription = this.compressed
      ? node.createSubscription<CompressedImageMessage>(topic, "sensor_msgs/msg/CompressedImage", (m, info) => this.decoder?.push(m, { info, started: now() }), { qos })
      : node.createSubscription<ImageMessage>(topic, "sensor_msgs/msg/Image", (m, info) => handle(() => this.feed(m), info), { qos });
  }

  /** Shows an image as if it had arrived on the topic. */
  feed(message: ImageMessage): void {
    this.surface.feed(message);
    this.afterImage(message.header);
  }

  private afterImage(header: { stamp: { sec: number; nanosec: number }; frame_id: string }): void {
    this.contentFrame = header.frame_id;
    this.contentStamp = header.stamp.sec + header.stamp.nanosec * 1e-9;
    this.context?.requestRender();
  }

  /** Counts of the messages handled. */
  stats(): DisplayStats {
    return this.counters.snapshot();
  }

  /** Counts of the compressed images decoded, dropped (replaced while a decode ran) and failed. */
  get decoderCounts(): {
    /** Compressed images decoded. */
    decoded: number;
    /** Compressed images replaced by a newer one while a decode ran. */
    dropped: number;
    /** Compressed images that failed to decode. */
    failed: number;
  } | null {
    return this.decoder?.counts ?? null;
  }

  protected override onDispose(): void {
    this.subscription?.close();
    this.subscription = null;
    this.decoder?.dispose();
    this.mesh.geometry.dispose();
    this.surface.dispose();
    this.root.clear();
  }
}
