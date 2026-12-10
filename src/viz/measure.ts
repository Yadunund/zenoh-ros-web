// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The measure tool, as RViz's: a click sets the first point, a second click the second, and a line with
// the distance in metres is drawn between them. A further click starts a new measurement, and Escape clears.
// A point is where the click hits scene geometry, or else the ground plane of the fixed frame.

import { BufferAttribute, BufferGeometry, Line, LineBasicMaterial, type Object3D } from "three";
import type { ViewInput } from "./input.js";
import { TextCache } from "./builtin/text.js";
import { RingMarkers, ScreenLabel } from "./overlay.js";
import type { PickPoint } from "./pick.js";
import type { MeasureToolEvent } from "./tools.js";

/** What the measure tool needs from its host. */
export interface MeasureParts {
  /** The nearest point of scene geometry under a pixel, or null. */
  pick(x: number, y: number): PickPoint | null;
  /** The point of the plane `z = groundZ` under a pixel, or null where the ray misses it. */
  project(x: number, y: number, groundZ: number): PickPoint | null;
  /** The frame the points are expressed in. */
  fixedFrame(): string;
  /** The group the drawing is added to, in the fixed frame. */
  parent: Object3D;
  /** Asks the host to draw a frame. */
  requestRender(): void;
  /** Receives each finished measurement, and the clearing of one. */
  onEvent(event: MeasureToolEvent): void;
}

const CLICK_PIXELS = 4;
const COLOR = 0xffc000;

/** The label's text: the distance in metres. */
export function formatDistance(metres: number): string {
  return `${metres.toFixed(metres < 10 ? 3 : 2)} m`;
}

/** Runs the measure tool on the host's pointer events. */
export class MeasureTool {
  private readonly dots = new RingMarkers({ color: COLOR, sizePx: 10, filled: true, capacity: 2 });
  private readonly positions = new Float32Array(6);
  private readonly lineAttribute = new BufferAttribute(this.positions, 3);
  private readonly line: Line;
  private readonly texts = new TextCache(16);
  private label: ScreenLabel | null = null;
  private pressed: { x: number; y: number } | null = null;
  private groundZ = 0;
  private active = false;
  private start: PickPoint | null = null;
  private end: PickPoint | null = null;

  /** Creates the tool, inactive. */
  constructor(private readonly parts: MeasureParts) {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", this.lineAttribute);
    geometry.setDrawRange(0, 0);
    this.line = new Line(geometry, new LineBasicMaterial({ color: COLOR, depthTest: false, depthWrite: false, transparent: true }));
    this.line.frustumCulled = false;
    this.line.renderOrder = 1000;
    this.line.userData["pickable"] = false;
    this.line.visible = false;
  }

  /** The first point of the current measurement; null before the first click. */
  get first(): PickPoint | null {
    return this.start;
  }

  /** The second point; null until a second click. */
  get second(): PickPoint | null {
    return this.end;
  }

  /** Starts handling input; `groundZ` is the height of the plane clicks fall back to. */
  activate(groundZ: number | undefined): void {
    this.groundZ = groundZ ?? 0;
    if (!this.active) {
      this.active = true;
      this.parts.parent.add(this.line, this.dots.object);
    }
  }

  /** Stops handling input and removes the drawing, without an event. */
  deactivate(): void {
    this.pressed = null;
    this.reset();
    this.line.removeFromParent();
    this.dots.object.removeFromParent();
    this.active = false;
  }

  /** Handles a pointer or key event; true when the tool consumed it. */
  input(event: ViewInput): boolean {
    if (!this.active) return false;
    if (event.type === "keydown") {
      if (event.code !== "Escape") return false;
      const had = this.start !== null || this.pressed !== null;
      this.pressed = null;
      if (this.start) {
        this.reset();
        this.parts.onEvent({ tool: "measure", frameId: this.parts.fixedFrame(), start: null, end: null, distance: null });
      }
      return had;
    }
    if (event.type !== "pointerdown" && event.type !== "pointermove" && event.type !== "pointerup") return false;
    if (event.type === "pointerdown") {
      if (event.button !== 0 || event.shift || this.pressed) return false;
      this.pressed = { x: event.x, y: event.y };
      return true;
    }
    const down = this.pressed;
    if (!down) return false;
    if (event.type === "pointermove") return true;
    this.pressed = null;
    if (Math.hypot(event.x - down.x, event.y - down.y) > CLICK_PIXELS) return true;
    const p = this.parts.pick(event.x, event.y) ?? this.parts.project(event.x, event.y, this.groundZ);
    if (!p) return true;
    this.click({ x: p.x, y: p.y, z: p.z });
    return true;
  }

  private click(p: PickPoint): void {
    if (this.start && !this.end) {
      this.end = p;
      this.draw();
      const start = this.start;
      this.parts.onEvent({ tool: "measure", frameId: this.parts.fixedFrame(), start: { ...start }, end: { ...p }, distance: Math.hypot(p.x - start.x, p.y - start.y, p.z - start.z) });
      return;
    }
    this.reset();
    this.start = p;
    this.draw();
  }

  private reset(): void {
    this.start = null;
    this.end = null;
    this.draw();
  }

  private draw(): void {
    const a = this.start;
    const b = this.end;
    this.dots.set([a, b].filter((p): p is PickPoint => p !== null));
    this.line.visible = a !== null && b !== null;
    this.label?.dispose();
    this.label = null;
    if (a && b) {
      this.positions.set([a.x, a.y, a.z, b.x, b.y, b.z]);
      this.lineAttribute.needsUpdate = true;
      this.line.geometry.setDrawRange(0, 2);
      const text = this.texts.get(formatDistance(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)), COLOR);
      if (text) {
        this.label = new ScreenLabel(text.texture, text.aspect);
        this.label.object.position.set((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
        this.parts.parent.add(this.label.object);
      }
    }
    this.parts.requestRender();
  }

  /** Frees the GPU resources. */
  dispose(): void {
    this.deactivate();
    this.dots.dispose();
    this.line.geometry.dispose();
    (this.line.material as LineBasicMaterial).dispose();
    this.texts.dispose();
  }
}
