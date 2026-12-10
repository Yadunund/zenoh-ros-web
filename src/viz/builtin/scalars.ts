// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The sensor scalars: Temperature, Illuminance, FluidPressure and RelativeHumidity. Each is shown as
// text, either as a sprite at the message's frame in the 3D scene (`ScalarDisplay`, registered as
// `temperature`, `illuminance`, `fluid-pressure` and `relative-humidity`) or as a small 2D readout
// on a canvas of its own with a trace of recent values (`ScalarPanel`).

import { CanvasTexture, Sprite, SpriteMaterial, SRGBColorSpace } from "three";
import { QoS, type Node, type RosSubscription } from "../../ros/index.js";
import type { DisplayContext } from "../display.js";
import { ObjectDisplay } from "../object-display.js";
import { MessageStats, type DisplayStats } from "../stats.js";
import { defaultScheduler, type FrameScheduler } from "../viewer.js";
import { makeCanvas, type Context2D } from "./text.js";

/** The scalar message types: temperature, illuminance, fluid pressure and relative humidity. */
export type ScalarKind = "temperature" | "illuminance" | "fluid-pressure" | "relative-humidity";

interface ScalarSpec {
  messageType: string;
  field: string;
  label: string;
  unit: string;
  /** Factor from the message's value to the displayed one. */
  factor: number;
  precision: number;
}

/** The message type, field, label, unit and display precision of each scalar kind. */
export const SCALARS: Record<ScalarKind, ScalarSpec> = {
  temperature: { messageType: "sensor_msgs/msg/Temperature", field: "temperature", label: "Temperature", unit: "°C", factor: 1, precision: 1 },
  illuminance: { messageType: "sensor_msgs/msg/Illuminance", field: "illuminance", label: "Illuminance", unit: "lx", factor: 1, precision: 0 },
  "fluid-pressure": { messageType: "sensor_msgs/msg/FluidPressure", field: "fluid_pressure", label: "Pressure", unit: "Pa", factor: 1, precision: 0 },
  "relative-humidity": { messageType: "sensor_msgs/msg/RelativeHumidity", field: "relative_humidity", label: "Humidity", unit: "%", factor: 100, precision: 1 },
};

/** The value a scalar message carries, as the message's own number. */
export function scalarValue(kind: ScalarKind, message: object): number {
  return (message as Record<string, number>)[SCALARS[kind].field] as number;
}

/** `23.4 °C`: the value in the display unit with the kind's precision (or `precision`). */
export function formatScalar(kind: ScalarKind, value: number, precision?: number): string {
  const spec = SCALARS[kind];
  if (!Number.isFinite(value)) return `-- ${spec.unit}`;
  return `${(value * spec.factor).toFixed(precision ?? spec.precision)} ${spec.unit}`;
}

interface Stamped {
  header: { stamp: { sec: number; nanosec: number }; frame_id: string };
}

/** Options of the `temperature`, `illuminance`, `fluid-pressure` and `relative-humidity` displays. */
export interface ScalarDisplayOptions {
  /** The topic of the scalar message. */
  topic?: string | null;
  /** Overrides the frame of the message. */
  frame?: string | null;
  /** Height of the text in metres. Default 0.15. */
  size?: number;
  /** Text colour as 0xRRGGBB. Default 0xffffff. */
  color?: number;
  /** Decimal places; the kind's own by default. */
  precision?: number;
  /** Height above the frame's origin, metres. Default 0.15. */
  offset?: number;
}

const TEXT_WIDTH = 384;
const TEXT_HEIGHT = 96;

/** A scalar as a text sprite at the frame of its message. One canvas and texture are redrawn for every message. */
export class ScalarDisplay extends ObjectDisplay {
  private options: ScalarDisplayOptions;
  private readonly sprite: Sprite;
  private readonly texture: CanvasTexture | null;
  private readonly drawing: { canvas: OffscreenCanvas | HTMLCanvasElement; ctx: Context2D } | null;
  private subscription: RosSubscription | null = null;
  private readonly counters = new MessageStats();
  private text = "";
  /** The text on screen, for tests and diagnostics. */
  get shown(): string {
    return this.text;
  }

  /** Creates the display of a scalar kind. */
  constructor(private readonly kind: ScalarKind, options: ScalarDisplayOptions = {}) {
    super(kind);
    this.options = { ...options };
    this.topic = options.topic ?? null;
    this.frameOverride = options.frame ?? null;
    this.drawing = makeCanvas(TEXT_WIDTH, TEXT_HEIGHT);
    this.texture = this.drawing ? new CanvasTexture(this.drawing.canvas as HTMLCanvasElement) : null;
    if (this.texture) {
      this.texture.colorSpace = SRGBColorSpace;
      this.texture.generateMipmaps = false;
    }
    this.sprite = new Sprite(new SpriteMaterial({ map: this.texture, transparent: true, depthWrite: false }));
    this.sprite.visible = false;
    this.applySize();
    this.setObject(this.sprite);
  }

  private applySize(): void {
    const h = this.options.size ?? 0.15;
    this.sprite.scale.set((h * TEXT_WIDTH) / TEXT_HEIGHT, h, 1);
    this.sprite.center.set(0.5, 0);
  }

  protected override onAttach(context: DisplayContext): void {
    if (this.topic) this.subscribe(this.topic, context);
  }

  override setTopic(topic: string | null): void {
    this.topic = topic;
    this.subscription?.close();
    this.subscription = null;
    if (topic && this.context) this.subscribe(topic, this.context);
  }

  /** Applies new `size`, `color`, `precision`, `offset` and `frame`. */
  setOptions(options: Record<string, unknown>): void {
    this.options = { ...this.options, ...(options as ScalarDisplayOptions) };
    if ("frame" in options) this.setFrame((options["frame"] as string | null) ?? null);
    this.applySize();
    if (this.text) this.draw(this.text);
    this.context?.requestRender();
  }

  private subscribe(topic: string, context: DisplayContext): void {
    const node = context.node;
    if (!node) {
      context.reportError(new Error(`display "${this.type}" has topic "${topic}" but the host has no ROS node`), this);
      return;
    }
    this.subscription = node.createSubscription<Stamped>(
      topic,
      SCALARS[this.kind].messageType,
      (m, info) => {
        this.counters.begin();
        try {
          this.feed(m);
        } catch (e) {
          context.reportError(e, this);
        }
        this.counters.end(info);
      },
      { qos: QoS.sensorData },
    );
  }

  /** Shows a message as if it had arrived on the topic. */
  feed(message: Stamped): void {
    this.draw(formatScalar(this.kind, scalarValue(this.kind, message), this.options.precision));
    this.contentFrame = message.header.frame_id;
    this.contentStamp = message.header.stamp.sec + message.header.stamp.nanosec * 1e-9;
    this.context?.requestRender();
  }

  private draw(text: string): void {
    this.text = text;
    this.sprite.position.z = this.options.offset ?? 0.15;
    this.sprite.visible = true;
    const d = this.drawing;
    if (!d || !this.texture) return;
    const ctx = d.ctx;
    ctx.clearRect(0, 0, TEXT_WIDTH, TEXT_HEIGHT);
    ctx.font = "bold 64px sans-serif";
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.fillStyle = `#${(this.options.color ?? 0xffffff).toString(16).padStart(6, "0")}`;
    ctx.fillText(text, TEXT_WIDTH / 2, TEXT_HEIGHT / 2);
    this.texture.needsUpdate = true;
  }

  /** Counts of the messages handled. */
  stats(): DisplayStats {
    return this.counters.snapshot();
  }

  protected override onDispose(): void {
    this.subscription?.close();
    this.subscription = null;
    this.texture?.dispose();
    this.sprite.material.dispose();
  }
}

/** Options of a `ScalarPanel`. */
export interface ScalarPanelOptions {
  /** The topic of the scalar message. */
  topic: string;
  /** Which scalar message the topic carries. */
  kind: ScalarKind;
  /** Decimal places; the kind's own by default. */
  precision?: number;
  /** How many recent values the trace keeps. Default 120. */
  history?: number;
  /** Colours as 0xRRGGBB. */
  background?: number;
  /** Text and trace colour as 0xRRGGBB. Default 0xffffff. */
  color?: number;
}

/**
 * A small 2D readout of a scalar topic on a canvas (an element or an OffscreenCanvas): the label, the
 * latest value and a trace of recent values. It needs no 3D scene; hand it a node and a canvas.
 */
export class ScalarPanel {
  private readonly subscription: RosSubscription;
  private readonly values: Float64Array;
  private count = 0;
  private head = 0;
  private last = Number.NaN;
  private handle = 0;
  private disposed = false;
  private readonly counters = new MessageStats();
  private ctx: Context2D | null;
  private width: number;
  private height: number;

  /** Creates a panel that draws on `canvas` and subscribes to `options.topic` through `node`. */
  constructor(
    private readonly canvas: HTMLCanvasElement | OffscreenCanvas,
    node: Node,
    private readonly options: ScalarPanelOptions,
    private readonly scheduler: FrameScheduler = defaultScheduler(),
  ) {
    this.values = new Float64Array(options.history ?? 120);
    this.ctx = canvas.getContext("2d") as unknown as Context2D | null;
    this.width = canvas.width;
    this.height = canvas.height;
    this.subscription = node.createSubscription<Stamped>(
      options.topic,
      SCALARS[options.kind].messageType,
      (m, info) => {
        this.counters.begin();
        this.feed(scalarValue(options.kind, m));
        this.counters.end(info);
      },
      { qos: QoS.sensorData },
    );
    this.requestDraw();
  }

  /** Adds a value as if a message had arrived. */
  feed(value: number): void {
    this.last = value;
    this.values[this.head] = value * SCALARS[this.options.kind].factor;
    this.head = (this.head + 1) % this.values.length;
    this.count = Math.min(this.count + 1, this.values.length);
    this.requestDraw();
  }

  /** The text of the readout: `Temperature 23.4 °C`. */
  get text(): string {
    return `${SCALARS[this.options.kind].label} ${formatScalar(this.options.kind, this.last, this.options.precision)}`;
  }

  /** Call after the canvas changed size. */
  resize(width: number, height: number): void {
    this.canvas.width = this.width = width;
    this.canvas.height = this.height = height;
    this.requestDraw();
  }

  /** Counts of the messages handled. */
  stats(): DisplayStats {
    return this.counters.snapshot();
  }

  private requestDraw(): void {
    if (this.disposed || this.handle !== 0) return;
    this.handle = this.scheduler.request(() => {
      this.handle = 0;
      this.draw();
    });
  }

  private draw(): void {
    const ctx = this.ctx;
    if (!ctx || this.disposed) return;
    const { width: w, height: h } = this;
    const hex = (v: number): string => `#${v.toString(16).padStart(6, "0")}`;
    ctx.fillStyle = hex(this.options.background ?? 0x202020);
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = hex(this.options.color ?? 0xffffff);
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.font = `${Math.round(h * 0.18)}px sans-serif`;
    ctx.fillText(SCALARS[this.options.kind].label, w * 0.05, h * 0.06);
    ctx.font = `bold ${Math.round(h * 0.34)}px sans-serif`;
    ctx.fillText(formatScalar(this.options.kind, this.last, this.options.precision), w * 0.05, h * 0.26);
    if (this.count > 1) {
      let lo = Infinity;
      let hi = -Infinity;
      const n = this.count;
      const size = this.values.length;
      for (let i = 0; i < n; i++) {
        const v = this.values[(this.head - n + i + size) % size] as number;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      const span = hi - lo || 1;
      const top = h * 0.68;
      const bottom = h * 0.94;
      ctx.strokeStyle = hex(this.options.color ?? 0xffffff);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const v = this.values[(this.head - n + i + size) % size] as number;
        const x = w * 0.05 + (w * 0.9 * i) / (n - 1);
        const y = bottom - ((v - lo) / span) * (bottom - top);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }

  /** Closes the subscription and cancels a pending draw. */
  dispose(): void {
    this.disposed = true;
    this.subscription.close();
    if (this.handle !== 0) this.scheduler.cancel(this.handle);
  }
}
