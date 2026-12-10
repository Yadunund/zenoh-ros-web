// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { BufferGeometry, LineBasicMaterial, LineSegments } from "three";
import { ObjectDisplay } from "../object-display.js";
import { setAttribute } from "../gpu.js";

/** Options of the `grid` display. */
export interface GridOptions {
  /** Cells along each side. Default 10. */
  cells?: number;
  /** Side of a cell in metres. Default 1. */
  cellSize?: number;
  /** Line colour as 0xRRGGBB. Default 0x888888. */
  color?: number;
  /** Line opacity from 0 to 1. Default 1. */
  alpha?: number;
  /** The plane of the grid: `xy` (the ground in a ROS frame), `xz` or `yz`. Default `xy`. */
  plane?: "xy" | "xz" | "yz";
  /** The frame the grid lies in; default the fixed frame. */
  frame?: string | null;
}

/** A grid of lines centred on the origin of a frame. */
export class GridDisplay extends ObjectDisplay {
  private options: Required<Omit<GridOptions, "frame">>;
  private readonly geometry = new BufferGeometry();
  private readonly material = new LineBasicMaterial();
  private readonly lines = new LineSegments(this.geometry, this.material);

  /** Creates a grid display. */
  constructor(options: GridOptions = {}) {
    super("grid");
    this.options = { cells: options.cells ?? 10, cellSize: options.cellSize ?? 1, color: options.color ?? 0x888888, alpha: options.alpha ?? 1, plane: options.plane ?? "xy" };
    this.frameOverride = options.frame ?? null;
    this.lines.frustumCulled = false;
    this.build();
    this.applyStyle();
    this.setObject(this.lines);
  }

  /** Applies new `cells`, `cellSize`, `color`, `alpha` and `plane`; `frame` is changed with `setFrame`. */
  setOptions(options: Record<string, unknown>): void {
    const o = options as GridOptions;
    const before = this.options;
    this.options = {
      cells: o.cells ?? this.options.cells,
      cellSize: o.cellSize ?? this.options.cellSize,
      color: o.color ?? this.options.color,
      alpha: o.alpha ?? this.options.alpha,
      plane: o.plane ?? this.options.plane,
    };
    if ("frame" in o) this.setFrame(o.frame ?? null);
    const now = this.options;
    if (now.cells !== before.cells || now.cellSize !== before.cellSize || now.plane !== before.plane) this.build();
    this.applyStyle();
    this.context?.requestRender();
  }

  private build(): void {
    const { cells, cellSize, plane } = this.options;
    const n = Math.max(1, Math.floor(cells));
    const half = (n * cellSize) / 2;
    const count = (n + 1) * 2 * 2;
    const positions = new Float32Array(count * 3);
    let k = 0;
    const put = (a: number, b: number): void => {
      if (plane === "xy") {
        positions[k++] = a;
        positions[k++] = b;
        positions[k++] = 0;
      } else if (plane === "xz") {
        positions[k++] = a;
        positions[k++] = 0;
        positions[k++] = b;
      } else {
        positions[k++] = 0;
        positions[k++] = a;
        positions[k++] = b;
      }
    };
    for (let i = 0; i <= n; i++) {
      const v = -half + i * cellSize;
      put(v, -half);
      put(v, half);
      put(-half, v);
      put(half, v);
    }
    setAttribute(this.geometry, "position", positions, 3);
  }

  private applyStyle(): void {
    const { color, alpha } = this.options;
    this.material.color.setHex(color);
    this.material.opacity = alpha;
    this.material.transparent = alpha < 1;
  }
}

