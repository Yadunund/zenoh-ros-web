// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { C, HELD, NORMAL_PHASES, STRIDE } from "./model";
import type { Cycle } from "./store";

const BINS = 24;
const COLUMNS = [C.tau1, C.tau1 + 1, C.tau1 + 2, C.tau1 + 3, C.tau1 + 4, C.tau1 + 5, C.tau1 + 6, C.finger] as const;

/** How far through its phase each row is: seconds of motion at full speed so far, so a pause or a slow override does not shift it. */
export function progress(cycle: Cycle): Float32Array {
  const out = new Float32Array(cycle.count);
  const done = new Float32Array(16);
  for (let i = 0; i < cycle.count; i++) {
    const phase = cycle.at(i, C.phase);
    const dt = i > 0 && cycle.at(i - 1, C.phase) < HELD ? Math.min(0.1, cycle.at(i, C.t) - cycle.at(i - 1, C.t)) : 0;
    const before = i > 0 ? cycle.at(i - 1, C.phase) : phase;
    if (before === phase) done[phase] = (done[phase] ?? 0) + dt * cycle.at(i, C.rate);
    out[i] = done[phase] ?? 0;
  }
  return out;
}

/** The range of every sample of the good cycles, noise included, for each plotted column, by phase and by progress through it. */
export class Reference {
  private readonly low = new Float32Array(COLUMNS.length * NORMAL_PHASES.length * BINS);
  private readonly high = new Float32Array(this.low.length);

  constructor(
    good: Cycle[],
    /** Median seconds per phase. */
    readonly durations: number[],
  ) {
    this.low.fill(Infinity);
    this.high.fill(-Infinity);
    for (const cycle of good) {
      const own = new Float32Array(NORMAL_PHASES.length);
      for (const s of cycle.segments) if (s.phase < HELD) own[s.phase] = (own[s.phase] ?? 0) + s.to - s.from;
      const at = progress(cycle);
      for (let i = 0; i < cycle.count; i++) {
        const phase = cycle.at(i, C.phase);
        if (phase >= HELD) continue;
        const bin = Math.min(BINS - 1, Math.floor(((at[i] ?? 0) / (own[phase] || 1)) * BINS));
        for (let k = 0; k < COLUMNS.length; k++) {
          const cell = this.cell(k, phase, bin);
          const v = cycle.rows[i * STRIDE + (COLUMNS[k] ?? 0)] ?? 0;
          if (v < (this.low[cell] ?? 0)) this.low[cell] = v;
          if (v > (this.high[cell] ?? 0)) this.high[cell] = v;
        }
      }
    }
  }

  private cell(column: number, phase: number, bin: number): number {
    return (column * NORMAL_PHASES.length + phase) * BINS + bin;
  }

  /** The range of plotted column `k` after `seconds` of motion in `phase`, into `out`. False outside what good cycles do. */
  range(k: number, phase: number, seconds: number, out: { low: number; high: number }): boolean {
    const u = seconds / (this.durations[phase] || Infinity);
    if (phase >= HELD || u > 1.08 || !(this.durations[phase] ?? 0)) return false;
    const x = Math.min(BINS - 1.001, Math.max(0, u * BINS - 0.5));
    const bin = Math.floor(x);
    const a = this.cell(k, phase, bin);
    const mix = x - bin;
    out.low = (this.low[a] ?? NaN) * (1 - mix) + (this.low[a + 1] ?? NaN) * mix;
    out.high = (this.high[a] ?? NaN) * (1 - mix) + (this.high[a + 1] ?? NaN) * mix;
    return Number.isFinite(out.low) && Number.isFinite(out.high);
  }
}
