// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { BufferGeometry, LineBasicMaterial, LineSegments } from "three";
import { ObjectDisplay } from "../object-display.js";
import { setAttribute } from "../gpu.js";

/** Options of the `axes` display. */
export interface AxesOptions {
  /** Length of each axis in metres. Default 1. */
  length?: number;
  /** Opacity from 0 to 1. Default 1. */
  alpha?: number;
  /** The frame whose origin the axes are drawn at; default the fixed frame. */
  frame?: string | null;
}

const COLORS = new Float32Array([1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1]);

/** RGB axes (x red, y green, z blue) at the origin of a frame. */
export class AxesDisplay extends ObjectDisplay {
  private length: number;
  private readonly geometry = new BufferGeometry();
  private readonly material = new LineBasicMaterial({ vertexColors: true });
  private readonly lines = new LineSegments(this.geometry, this.material);

  /** Creates an axes display. */
  constructor(options: AxesOptions = {}) {
    super("axes");
    this.length = options.length ?? 1;
    this.setAlpha(options.alpha ?? 1);
    this.frameOverride = options.frame ?? null;
    this.lines.frustumCulled = false;
    setAttribute(this.geometry, "color", COLORS, 3);
    this.build();
    this.setObject(this.lines);
  }

  /** Applies a new `length` or `alpha`; `frame` is changed with `setFrame`. */
  setOptions(options: Record<string, unknown>): void {
    const o = options as AxesOptions;
    if (o.alpha !== undefined) this.setAlpha(o.alpha);
    if (o.length !== undefined && o.length !== this.length) {
      this.length = o.length;
      this.build();
    }
    if ("frame" in o) this.setFrame(o.frame ?? null);
    this.context?.requestRender();
  }

  private setAlpha(alpha: number): void {
    this.material.opacity = alpha;
    this.material.transparent = alpha < 1;
  }

  private build(): void {
    const l = this.length;
    setAttribute(this.geometry, "position", new Float32Array([0, 0, 0, l, 0, 0, 0, 0, 0, 0, l, 0, 0, 0, 0, 0, 0, l]), 3);
  }
}
