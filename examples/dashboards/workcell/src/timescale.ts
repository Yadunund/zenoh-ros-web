// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { HELD, STOPPED } from "./model";
import type { Cycle } from "./store";

/** A stop or a pause is drawn this long at most, seconds; what is left out is marked as a break. */
const LONGEST_STILL = 8;

/** Cycle time as it is drawn: long stops are cut short, so the moving phases keep their width. */
export class Timescale {
  private cuts: { from: number; to: number; removed: number }[] = [];

  constructor(readonly cycle: Cycle) {
    for (const s of cycle.segments) if ((s.phase === HELD || s.phase === STOPPED) && s.to - s.from > LONGEST_STILL) this.cuts.push({ from: s.from, to: s.to, removed: s.to - s.from - LONGEST_STILL });
  }

  get length(): number {
    return this.shown(this.cycle.length);
  }

  /** Drawn seconds for a time in the cycle. Within a cut stretch the drawn time runs slower. */
  shown(t: number): number {
    let out = t;
    for (const c of this.cuts) {
      if (t >= c.to) out -= c.removed;
      else if (t > c.from) out -= c.removed * ((t - c.from) / (c.to - c.from));
    }
    return out;
  }

  /** The time in the cycle for drawn seconds. */
  actual(drawn: number): number {
    let t = drawn;
    for (const c of this.cuts) {
      if (t >= c.from + LONGEST_STILL) t += c.removed;
      else if (t > c.from) return c.from + ((t - c.from) / LONGEST_STILL) * (c.to - c.from);
    }
    return t;
  }

  /** Whether a stretch from `from` was cut. */
  isCut(from: number): boolean {
    return this.cuts.some((c) => c.from === from);
  }
}
