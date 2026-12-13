// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// What each leg usually takes, learned from the moments within budget.

import type { Line } from "./trace.js";

/** Lessons, five a second, before the page names a node as slower than usual. */
const ENOUGH = 25;
const WEIGHT = 0.05;

export class Usual {
  private readonly lines = new Map<Line, { legs: number[]; lessons: number }>();

  learn(line: Line, legs: number[]): void {
    if (legs.some(Number.isNaN)) return;
    const u = this.lines.get(line);
    if (!u) {
      this.lines.set(line, { legs: [...legs], lessons: 1 });
      return;
    }
    // A plain average at first, so a slow first second does not stay in the figures; then a slowly moving one.
    u.lessons++;
    const weight = Math.max(WEIGHT, 1 / u.lessons);
    u.legs = u.legs.map((v, i) => v + (legs[i]! - v) * weight);
  }

  /** The usual legs, or null while there is too little to go by. */
  of(line: Line): number[] | null {
    const u = this.lines.get(line);
    return u && u.lessons >= ENOUGH ? u.legs : null;
  }
}
