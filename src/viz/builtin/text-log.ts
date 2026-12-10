// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The text-log display: the latest lines of a `std_msgs/String` topic as a box of text fixed to a
// corner of the viewport. The lines are drawn with the 2D canvas API (an OffscreenCanvas in a
// Worker) into a texture; a vertex shader places the quad in pixels of the viewport, so the box
// does not move with the camera or TF. A runtime without a 2D canvas keeps the lines (`shown`)
// and draws nothing.

import { CanvasTexture, Mesh, PlaneGeometry, ShaderMaterial, Vector2, type WebGLRenderer } from "three";
import { QoS, type RosSubscription, type StandardMessages } from "../../ros/index.js";
import type { DisplayContext, FrameInfo } from "../display.js";
import { ObjectDisplay } from "../object-display.js";
import { MessageStats, type DisplayStats } from "../stats.js";
import { makeCanvas, type Context2D } from "./text.js";

type StringMessage = StandardMessages["std_msgs/msg/String"];

/** Options of the `text-log` display. */
export interface TextLogOptions {
  /** The `std_msgs/msg/String` topic. */
  topic?: string | null;
  /** How many lines the box holds; the newest is on top. Default 8. */
  lines?: number;
  /** Subscribe transient local, so that the lines a publisher latched arrive when the display starts (the history depth is `lines`). Default false. */
  transientLocal?: boolean;
  /** The corner of the viewport the box sits in. Default `top-left`. */
  corner?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  /** Width of the box in CSS pixels; a longer line is cut with an ellipsis. Default 480. */
  width?: number;
  /** Font size in CSS pixels. Default 13. */
  fontSize?: number;
  /** Distance from the edges of the viewport in CSS pixels. Default 12. */
  margin?: number;
  /** Text colour as 0xRRGGBB. Default 0xffffff. */
  color?: number;
  /** Box colour as 0xRRGGBB. Default 0x000000. */
  background?: number;
  /** Opacity of the box from 0 to 1. Default 0.55. */
  backgroundAlpha?: number;
}

/** The longest line kept; the rest of a longer one is dropped. */
export const MAX_LOG_LINE_CHARS = 512;

/**
 * Puts the lines of `text` (split at line breaks, a trailing break ignored) at the front of `lines`, which holds the newest line
 * first, and keeps at most `max` of them. A message of several lines keeps its own order. Returns `lines`.
 */
export function pushLogText(lines: string[], text: string, max: number): string[] {
  const parts = text.split(/\r?\n/);
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i] as string;
    parts[i] = p.length > MAX_LOG_LINE_CHARS ? p.slice(0, MAX_LOG_LINE_CHARS) : p;
  }
  lines.unshift(...parts);
  if (lines.length > max) lines.length = Math.max(0, max);
  return lines;
}

/** The anchor of a corner in the vertex shader: x is -1 for left and 1 for right, y is 1 for top and -1 for bottom. */
export function cornerAnchor(corner: NonNullable<TextLogOptions["corner"]>): [number, number] {
  return [corner.endsWith("left") ? -1 : 1, corner.startsWith("top") ? 1 : -1];
}

/** Device pixels per CSS pixel the box is drawn at; the quad is minified by the sampler on lower-density screens. */
const SCALE = 2;
const PAD = 6;

const VERTEX = /* glsl */ `
uniform vec2 uViewport;
uniform vec2 uSize;
uniform vec2 uAnchor;
uniform float uMargin;
out vec2 vUv;
void main() {
  vUv = uv;
  vec2 centre = vec2(
    uAnchor.x < 0.0 ? uMargin + uSize.x * 0.5 : uViewport.x - uMargin - uSize.x * 0.5,
    uAnchor.y > 0.0 ? uMargin + uSize.y * 0.5 : uViewport.y - uMargin - uSize.y * 0.5);
  vec2 ndc = vec2(centre.x / uViewport.x * 2.0 - 1.0, 1.0 - centre.y / uViewport.y * 2.0) + position.xy * uSize * 2.0 / uViewport;
  gl_Position = vec4(ndc, 0.0, 1.0);
}`;

const FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
in vec2 vUv;
void main() {
  gl_FragColor = texture2D(uMap, vUv);
}`;

const hex = (v: number): string => `#${v.toString(16).padStart(6, "0")}`;

/**
 * The latest lines of a `std_msgs/String` topic, newest first, in a box fixed to a corner of the viewport. The texture is
 * redrawn once per rendered frame in which a message arrived or an option changed, not once per message.
 */
export class TextLogDisplay extends ObjectDisplay {
  private options: TextLogOptions;
  private readonly mesh: Mesh;
  private readonly material: ShaderMaterial;
  private texture: CanvasTexture | null = null;
  private drawing: { canvas: OffscreenCanvas | HTMLCanvasElement; ctx: Context2D } | null = null;
  private subscription: RosSubscription | null = null;
  private readonly counters = new MessageStats();
  private readonly log: string[] = [];
  private dirty = false;
  private readonly viewport = new Vector2(1, 1);
  /** Textures drawn, for tests and diagnostics. */
  redraws = 0;

  /** Creates the display. */
  constructor(options: TextLogOptions = {}) {
    super("text-log");
    this.options = { ...options };
    this.topic = options.topic ?? null;
    this.material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { uMap: { value: null }, uViewport: { value: this.viewport }, uSize: { value: new Vector2(1, 1) }, uAnchor: { value: new Vector2(-1, 1) }, uMargin: { value: 12 } },
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.mesh = new Mesh(new PlaneGeometry(1, 1), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1000;
    this.mesh.visible = false;
    this.mesh.onBeforeRender = (renderer: WebGLRenderer) => {
      renderer.getSize(this.viewport);
    };
    this.setObject(this.mesh);
    this.layout();
  }

  /** The lines on show, newest first. */
  get shown(): readonly string[] {
    return this.log;
  }

  private get maxLines(): number {
    return Math.max(1, Math.floor(this.options.lines ?? 8));
  }

  private get boxSize(): { w: number; h: number } {
    const font = this.options.fontSize ?? 13;
    return { w: Math.max(40, this.options.width ?? 480), h: Math.ceil(this.maxLines * font * 1.3 + 2 * PAD) };
  }

  protected override onAttach(context: DisplayContext): void {
    if (this.topic) this.subscribe(this.topic, context);
  }

  override setTopic(topic: string | null): void {
    this.topic = topic;
    this.closeSubscription();
    if (topic && this.context) this.subscribe(topic, this.context);
  }

  /** Applies new `lines`, `transientLocal`, `corner`, `width`, `fontSize`, `margin`, `color`, `background` and `backgroundAlpha`. */
  setOptions(options: Record<string, unknown>): void {
    const before = this.options;
    this.options = { ...before, ...(options as TextLogOptions) };
    if (this.log.length > this.maxLines) this.log.length = this.maxLines;
    this.layout();
    this.dirty = true;
    if (options["transientLocal"] !== undefined && options["transientLocal"] !== before.transientLocal && this.topic && this.context) {
      this.closeSubscription();
      this.subscribe(this.topic, this.context);
    }
    this.context?.requestRender();
  }

  private layout(): void {
    const { w, h } = this.boxSize;
    const u = this.material.uniforms as Record<string, { value: Vector2 | number | CanvasTexture | null }>;
    (u["uSize"]!.value as Vector2).set(w, h);
    (u["uAnchor"]!.value as Vector2).fromArray(cornerAnchor(this.options.corner ?? "top-left"));
    u["uMargin"]!.value = this.options.margin ?? 12;
    const pw = w * SCALE;
    const ph = h * SCALE;
    if (!this.drawing || this.drawing.canvas.width !== pw || this.drawing.canvas.height !== ph) {
      this.texture?.dispose();
      this.texture = null;
      this.drawing = makeCanvas(pw, ph);
      if (this.drawing) {
        const texture = new CanvasTexture(this.drawing.canvas as HTMLCanvasElement);
        texture.generateMipmaps = false;
        this.texture = texture;
      }
      u["uMap"]!.value = this.texture;
    }
  }

  private subscribe(topic: string, context: DisplayContext): void {
    const node = context.node;
    if (!node) {
      context.reportError(new Error(`display "text-log" has topic "${topic}" but the host has no ROS node`), this);
      return;
    }
    const qos = this.options.transientLocal ? { ...QoS.transientLocal, depth: this.maxLines } : QoS.default;
    this.subscription = node.createSubscription<StringMessage>(
      topic,
      "std_msgs/msg/String",
      (m, info) => {
        this.counters.begin();
        try {
          this.feed(m);
        } catch (e) {
          context.reportError(e, this);
        }
        this.counters.end(info);
      },
      { qos },
    );
  }

  private closeSubscription(): void {
    this.subscription?.close();
    this.subscription = null;
  }

  /** Adds the lines of a message as if it had arrived on the topic. */
  feed(message: { data: string }): void {
    pushLogText(this.log, message.data, this.maxLines);
    this.dirty = true;
    this.context?.requestRender();
  }

  override update(frame: FrameInfo): void {
    void frame;
    if (!this.dirty) return;
    this.dirty = false;
    this.mesh.visible = this.log.length > 0;
    this.draw();
  }

  private draw(): void {
    const d = this.drawing;
    if (!d || !this.texture) return;
    const { w, h } = this.boxSize;
    const ctx = d.ctx;
    const font = this.options.fontSize ?? 13;
    ctx.clearRect(0, 0, w * SCALE, h * SCALE);
    const bg = this.options.background ?? 0x000000;
    ctx.fillStyle = `rgba(${(bg >> 16) & 255}, ${(bg >> 8) & 255}, ${bg & 255}, ${this.options.backgroundAlpha ?? 0.55})`;
    ctx.fillRect(0, 0, w * SCALE, h * SCALE);
    ctx.font = `${font * SCALE}px monospace`;
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    ctx.fillStyle = hex(this.options.color ?? 0xffffff);
    const room = (w - 2 * PAD) * SCALE;
    for (let i = 0; i < this.log.length; i++) {
      ctx.fillText(fit(ctx, this.log[i] as string, room), PAD * SCALE, (PAD + i * font * 1.3) * SCALE);
    }
    this.texture.needsUpdate = true;
    this.redraws++;
  }

  /** Counts of the messages handled. */
  stats(): DisplayStats {
    return this.counters.snapshot();
  }

  protected override onDispose(): void {
    this.closeSubscription();
    this.texture?.dispose();
    this.texture = null;
    this.material.dispose();
    this.mesh.geometry.dispose();
  }
}

/** `text` cut with an ellipsis so that it is at most `room` pixels wide in the context's font. */
function fit(ctx: Context2D, text: string, room: number): string {
  if (ctx.measureText(text).width <= room) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= room) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo)}…`;
}
