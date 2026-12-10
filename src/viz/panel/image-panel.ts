// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A 2D panel that shows an Image or CompressedImage topic on a canvas of its own, outside any 3D
// scene: the same pixel pipeline as the 3D displays (see builtin/image/image-surface.ts) on a
// full-canvas quad, so uploads are as direct and every encoding is handled alike. The canvas may be an
// HTMLCanvasElement or an OffscreenCanvas, which is how a panel runs in a Worker (`createImagePanel`).

import { Camera, Color, Mesh, PlaneGeometry, Scene, WebGLRenderer } from "three";
import { QoS, type MessageInfo, type Node, type RosSubscription } from "../../ros/index.js";
import { CompressedDecoder, showDecoded, type CompressedImageMessage } from "../builtin/image/compressed.js";
import { ImageSurface, type ImageMessage, type ImageStyle } from "../builtin/image/image-surface.js";
import { MessageStats, now, type DisplayStats } from "../stats.js";
import { defaultScheduler, type FrameScheduler } from "../viewer.js";

/** Options of an image panel, with the style of the image (encoding range and colour map). */
export interface ImagePanelOptions extends ImageStyle {
  /** The topic to show. */
  topic?: string | null;
  /** The topic carries `CompressedImage`. Default: the topic ends in `/compressed` or `/compressedDepth`. */
  compressed?: boolean;
  /** `contain` (default) keeps the aspect ratio inside the canvas; `stretch` fills it. */
  fit?: "contain" | "stretch";
  /** Background as 0xRRGGBB. Default black. */
  background?: number;
}

/** Counters of an image panel. */
export interface PanelStats {
  /** Where the panel renders. */
  mode: "main" | "worker";
  /** Frames drawn. */
  renders: number;
  /** Counts of the messages handled. */
  stats: DisplayStats;
  /** Images uploaded straight from the received buffer, images copied first, bitmaps and YCbCr planes from compressed images. */
  uploads: {
    /** Images uploaded straight from the received buffer. */
    zeroCopy: number;
    /** Images copied before the upload. */
    copied: number;
    /** Bitmaps uploaded from compressed images. */
    bitmaps: number;
    /** JPEGs uploaded as YCbCr planes. */
    planes: number;
  };
  /** Compressed images decoded, replaced before decoding and failed; null for raw images. */
  decoder: {
    /** Compressed images decoded. */
    decoded: number;
    /** Compressed images replaced by a newer one before decoding. */
    dropped: number;
    /** Compressed images that failed to decode. */
    failed: number;
  } | null;
  /** Width in pixels of the image shown; 0 before the first image. */
  width: number;
  /** Height in pixels of the image shown; 0 before the first image. */
  height: number;
  /** Worker mode: the JS heap in use inside the Worker, bytes. */
  heapBytes?: number | null;
}

export interface ImagePanelParts {
  node?: Node | null;
  renderer?: { render(scene: Scene, camera: Camera): void; setSize(w: number, h: number, updateStyle?: boolean): void; setPixelRatio(r: number): void; setClearColor?(color: Color): void; dispose(): void; forceContextLoss?(): void };
  scheduler?: FrameScheduler;
  onError?: (error: Error) => void;
}

/** A 2D panel that draws an Image or CompressedImage topic on a canvas of its own. The canvas is an element or an OffscreenCanvas. `createImagePanel` creates one in the main thread or in a Worker. */
export class ImagePanel {
  private options: ImagePanelOptions;
  private readonly surface: ImageSurface;
  private readonly scene = new Scene();
  private readonly camera = new Camera();
  private readonly renderer: NonNullable<ImagePanelParts["renderer"]>;
  private readonly scheduler: FrameScheduler;
  private readonly node: Node | null;
  private readonly onError: (error: Error) => void;
  private readonly counters = new MessageStats();
  private readonly geometry = new PlaneGeometry(2, 2);
  private decoder: CompressedDecoder<{ info: MessageInfo | null; started: number }> | null = null;
  private subscription: RosSubscription | null = null;
  private topic: string | null;
  private width = 1;
  private height = 1;
  private handle = 0;
  private dirty = false;
  private renders = 0;
  private disposed = false;

  /** Creates a panel on a canvas; `parts` supplies the node, renderer, scheduler and error handler. */
  constructor(canvas: HTMLCanvasElement | OffscreenCanvas | null, options: ImagePanelOptions = {}, parts: ImagePanelParts = {}) {
    this.options = { ...options };
    this.topic = options.topic ?? null;
    this.node = parts.node ?? null;
    this.scheduler = parts.scheduler ?? defaultScheduler();
    this.onError = parts.onError ?? ((e) => console.error(e));
    this.surface = new ImageSurface({ ...options, panel: true });
    this.surface.onResize = () => this.refit();
    const mesh = new Mesh(this.geometry, this.surface.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    this.scene.background = new Color(options.background ?? 0x000000);
    if (parts.renderer) this.renderer = parts.renderer;
    else {
      if (!canvas) throw new Error("an image panel needs a canvas or a renderer");
      this.renderer = new WebGLRenderer({ canvas: canvas as HTMLCanvasElement, antialias: false, powerPreference: "high-performance" });
    }
    if (this.isCompressed()) this.decoder = this.makeDecoder();
    if (this.topic) this.subscribe(this.topic);
  }

  private isCompressed(): boolean {
    return this.options.compressed ?? ((this.topic?.endsWith("/compressed") || this.topic?.endsWith("/compressedDepth")) ?? false);
  }

  /** A compressed image counts as handled when its decoded image is on the surface, so the counts show images dropped while a decode ran. */
  private makeDecoder(): CompressedDecoder<{ info: MessageInfo | null; started: number }> {
    return new CompressedDecoder(
      (decoded, _m, tag) => {
        showDecoded(this.surface, decoded);
        this.counters.endAt(tag.info, tag.started);
        this.requestRender();
      },
      (e) => this.onError(e),
    );
  }

  /** The surface that draws the image. */
  get imageSurface(): ImageSurface {
    return this.surface;
  }

  /** Subscribes to another topic, or to none for null. */
  setTopic(topic: string | null): void {
    this.subscription?.close();
    this.subscription = null;
    this.topic = topic;
    this.decoder?.dispose();
    this.decoder = this.isCompressed() ? this.makeDecoder() : null;
    if (topic) this.subscribe(topic);
  }

  /** Merges new options: the image style, `fit` and `background`. */
  setOptions(options: Record<string, unknown>): void {
    const o = options as ImagePanelOptions;
    this.options = { ...this.options, ...o };
    this.surface.setStyle(o);
    if (o.background !== undefined) this.scene.background = new Color(o.background);
    if (o.fit !== undefined) this.refit();
    if (o.compressed !== undefined && this.topic) this.setTopic(this.topic);
    this.requestRender();
  }

  /** The size of the canvas in CSS pixels. */
  resize(width: number, height: number, pixelRatio = 1): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(this.width, this.height, false);
    this.refit();
  }

  private refit(): void {
    this.surface.fit(this.width, this.height, (this.options.fit ?? "contain") === "contain");
    this.requestRender();
  }

  private subscribe(topic: string): void {
    const node = this.node;
    if (!node) {
      this.onError(new Error(`the image panel has topic "${topic}" but no ROS node`));
      return;
    }
    const handle = (fn: () => void, info: Parameters<MessageStats["end"]>[0]): void => {
      this.counters.begin();
      try {
        fn();
      } catch (e) {
        this.onError(e instanceof Error ? e : new Error(String(e)));
      }
      this.counters.end(info);
    };
    this.subscription = this.isCompressed()
      ? node.createSubscription<CompressedImageMessage>(topic, "sensor_msgs/msg/CompressedImage", (m, info) => this.decoder?.push(m, { info, started: now() }), { qos: QoS.sensorData })
      : node.createSubscription<ImageMessage>(topic, "sensor_msgs/msg/Image", (m, info) => handle(() => this.feed(m), info), { qos: QoS.sensorData });
  }

  /** Shows an image as if it had arrived on the topic. */
  feed(message: ImageMessage): void {
    this.surface.feed(message);
    this.requestRender();
  }

  /** Marks the panel dirty; one frame is drawn on the next animation frame however often this is called. */
  requestRender(): void {
    if (this.disposed) return;
    this.dirty = true;
    if (this.handle === 0) this.handle = this.scheduler.request(this.frame);
  }

  /** Draws now. */
  renderNow(): void {
    if (!this.disposed) this.draw();
  }

  private readonly frame = (): void => {
    this.handle = 0;
    if (this.dirty && !this.disposed) this.draw();
  };

  private draw(): void {
    this.dirty = false;
    if (this.surface.width > 0) this.renderer.render(this.scene, this.camera);
    this.renders++;
  }

  /** Counts of the messages handled, the uploads and the compressed-image decoder. */
  stats(): PanelStats {
    const d = this.decoder;
    return {
      mode: "main",
      renders: this.renders,
      stats: this.counters.snapshot(),
      uploads: { ...this.surface.counts },
      decoder: d ? { ...d.counts } : null,
      width: this.surface.width,
      height: this.surface.height,
    };
  }

  /** Closes the subscription and frees the GPU resources. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.handle !== 0) this.scheduler.cancel(this.handle);
    this.subscription?.close();
    this.decoder?.dispose();
    this.geometry.dispose();
    this.surface.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss?.();
  }
}
