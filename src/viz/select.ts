// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The select tool: a click picks what is under the cursor, a drag with the left button picks what is in the box,
// Escape or a click on empty space clears. The hits go to the caller as a `SelectToolEvent` and are highlighted
// with a ring at each hit.

import type { Object3D } from "three";
import type { ViewInput } from "./input.js";
import { RingMarkers, ScreenRect } from "./overlay.js";
import type { BoxPickResult, PickHit } from "./pick.js";
import type { SelectToolEvent } from "./tools.js";

/** What the select tool needs from its host. */
export interface SelectParts {
  /** What is under a pixel of the canvas, or null. */
  pick(x: number, y: number): PickHit | null;
  /** What lies in a box of the canvas, at most `limit` hits. */
  pickBox(x0: number, y0: number, x1: number, y1: number, limit: number): BoxPickResult;
  /** The frame the hits are expressed in. */
  fixedFrame(): string;
  /** The group the highlight is added to, in the fixed frame. */
  parent: Object3D;
  /** Asks the host to draw a frame. */
  requestRender(): void;
  /** Receives the result of each selection. */
  onEvent(event: SelectToolEvent): void;
}

/** A press that moves less than this many pixels is a click. */
const CLICK_PIXELS = 4;
/** The default of the `maxHits` option. */
export const DEFAULT_MAX_HITS = 100;
const HIGHLIGHT_COLOR = 0xffc000;
const BOX_COLOR = 0xffc000;

/** Runs the select tool on the host's pointer events. */
export class SelectTool {
  private readonly ring = new RingMarkers({ color: HIGHLIGHT_COLOR, sizePx: 16, capacity: 512 });
  private readonly rect = new ScreenRect(BOX_COLOR);
  private pressed: { x: number; y: number } | null = null;
  private dragging = false;
  private hits: PickHit[] = [];
  private active = false;
  private maxHits = DEFAULT_MAX_HITS;

  /** Creates the tool, inactive. */
  constructor(private readonly parts: SelectParts) {}

  /** The hits of the current selection. */
  get selection(): readonly PickHit[] {
    return this.hits;
  }

  /** Whether a press is in progress. */
  get pressing(): boolean {
    return this.pressed !== null;
  }

  /** Starts handling input; `maxHits` bounds the hits of one selection. */
  activate(maxHits: number | undefined): void {
    this.maxHits = Math.max(1, Math.floor(maxHits ?? DEFAULT_MAX_HITS));
    if (!this.active) {
      this.active = true;
      this.parts.parent.add(this.ring.object, this.rect.object);
    }
  }

  /** Stops handling input, drops the selection and the highlight, without an event. */
  deactivate(): void {
    this.pressed = null;
    this.dragging = false;
    this.hits = [];
    this.ring.set([]);
    this.rect.hide();
    this.ring.object.removeFromParent();
    this.rect.object.removeFromParent();
    this.active = false;
    this.parts.requestRender();
  }

  /** Handles a pointer or key event; true when the tool consumed it. */
  input(event: ViewInput): boolean {
    if (!this.active) return false;
    if (event.type === "keydown") {
      if (event.code !== "Escape") return false;
      const had = this.hits.length > 0 || this.pressed !== null;
      this.pressed = null;
      this.dragging = false;
      this.rect.hide();
      if (had) this.setSelection([], { total: 0, mode: "clear", box: null });
      return had;
    }
    if (event.type !== "pointerdown" && event.type !== "pointermove" && event.type !== "pointerup") return false;
    if (event.type === "pointerdown") {
      if (event.button !== 0 || event.shift || this.pressed) return false;
      this.pressed = { x: event.x, y: event.y };
      this.dragging = false;
      return true;
    }
    const start = this.pressed;
    if (!start) return false;
    if (!this.dragging && Math.hypot(event.x - start.x, event.y - start.y) > CLICK_PIXELS) this.dragging = true;
    if (event.type === "pointermove") {
      if (this.dragging) {
        this.rect.set(start.x, start.y, event.x, event.y);
        this.parts.requestRender();
      }
      return true;
    }
    this.pressed = null;
    this.rect.hide();
    if (this.dragging) {
      this.dragging = false;
      const box = { x0: Math.min(start.x, event.x), y0: Math.min(start.y, event.y), x1: Math.max(start.x, event.x), y1: Math.max(start.y, event.y) };
      const result = this.parts.pickBox(box.x0, box.y0, box.x1, box.y1, this.maxHits);
      this.setSelection(result.hits, { total: result.total, mode: "box", box });
    } else {
      const hit = this.parts.pick(event.x, event.y);
      this.setSelection(hit ? [hit] : [], { total: hit ? 1 : 0, mode: "click", box: null });
    }
    return true;
  }

  private setSelection(hits: PickHit[], info: { total: number; mode: SelectToolEvent["mode"]; box: SelectToolEvent["box"] }): void {
    this.hits = hits;
    this.ring.set(hits);
    this.parts.requestRender();
    this.parts.onEvent({ tool: "select", mode: info.mode, frameId: this.parts.fixedFrame(), box: info.box, hits, total: info.total });
  }

  /** Frees the GPU resources. */
  dispose(): void {
    this.deactivate();
    this.ring.dispose();
    this.rect.dispose();
  }
}
