// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { Color, DynamicDrawUsage, InstancedInterleavedBuffer, InterleavedBufferAttribute } from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { C } from "./model";
import type { Cycle } from "./store";

const CAPACITY = 4096;

/** The tool path of a cycle as a thick line. Rows are written once; how far it is drawn is an instance count, so scrubbing uploads nothing. */
export class Trail {
  readonly done: LineSegments2;
  readonly ahead: LineSegments2;
  private readonly points = new Float32Array(CAPACITY * 6);
  private readonly buffer = new InstancedInterleavedBuffer(this.points, 6, 1);
  private cycle: Cycle | null = null;
  private revision = -1;
  private written = 0;

  constructor() {
    this.buffer.setUsage(DynamicDrawUsage);
    this.done = this.make(3, 1);
    this.ahead = this.make(1.5, 0.4);
  }

  private make(width: number, opacity: number): LineSegments2 {
    const geometry = new LineSegmentsGeometry();
    geometry.setAttribute("instanceStart", new InterleavedBufferAttribute(this.buffer, 3, 0));
    geometry.setAttribute("instanceEnd", new InterleavedBufferAttribute(this.buffer, 3, 3));
    geometry.instanceCount = 0;
    const mesh = new LineSegments2(geometry, new LineMaterial({ linewidth: width, transparent: true, opacity }));
    mesh.frustumCulled = false;
    return mesh;
  }

  recolor(done: string, ahead: string): void {
    this.done.material.color = new Color(done);
    this.ahead.material.color = new Color(ahead);
  }

  /** Draws the path up to `t` seconds into the cycle, and the rest of it faintly. */
  show(cycle: Cycle, t: number): void {
    if (cycle !== this.cycle || cycle.revision !== this.revision) {
      this.cycle = cycle;
      this.revision = cycle.revision;
      this.written = 0;
    }
    const segments = Math.min(CAPACITY, cycle.count - 1);
    if (segments > this.written) {
      for (let i = this.written; i < segments; i++) {
        for (let k = 0; k < 3; k++) {
          this.points[i * 6 + k] = cycle.at(i, C.tx + k);
          this.points[i * 6 + 3 + k] = cycle.at(i + 1, C.tx + k);
        }
      }
      this.buffer.addUpdateRange(this.written * 6, (segments - this.written) * 6);
      this.buffer.needsUpdate = true;
      this.written = segments;
    }
    this.done.geometry.instanceCount = Math.max(0, Math.min(segments, cycle.rowAt(t)));
    this.ahead.geometry.instanceCount = Math.max(0, segments);
  }
}
