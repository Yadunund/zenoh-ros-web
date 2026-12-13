// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { C, HELD, STOPPED, STRIDE, type Outcome } from "./model";

/** A stretch of one phase, in seconds from the start of the cycle. */
export interface Segment {
  phase: number;
  from: number;
  to: number;
}

/** One cycle: a growing table of `STRIDE` float columns, and how the cycle ended once it has. */
export class Cycle {
  rows: Float32Array = new Float32Array(STRIDE * 1024);
  count = 0;
  segments: Segment[] = [];
  end: number | null = null;
  outcome: Outcome | null = null;
  reason = "";
  attempts = 0;
  slot = 0;
  pallet = "......";
  /** Whether the table is the simulator's own recording of the whole cycle. */
  recorded = false;
  /** How far a recording covers the cycle, seconds; a cycle in a protective stop has one up to the stop. */
  recordedTo = -1;
  /** Counts replacements of the table. */
  revision = 0;

  constructor(
    readonly id: number,
    /** Seconds since the epoch. */
    readonly start: number,
  ) {}

  /** Seconds from the start to the newest row, or to the end of a finished cycle. */
  get length(): number {
    return this.end !== null ? this.end - this.start : this.count > 0 ? this.at(this.count - 1, C.t) : 0;
  }

  at(row: number, column: number): number {
    return this.rows[row * STRIDE + column] ?? 0;
  }

  append(row: Float32Array): void {
    if ((this.count + 1) * STRIDE > this.rows.length) {
      const bigger = new Float32Array(this.rows.length * 2);
      bigger.set(this.rows);
      this.rows = bigger;
    }
    this.rows.set(row, this.count * STRIDE);
    this.count++;
    this.extend(row[C.t] ?? 0, row[C.phase] ?? 0);
  }

  /** Takes a recorded table in place of the live rows it covers, and keeps the live rows after it. */
  replace(rows: Float32Array): void {
    const to = rows[rows.length - STRIDE + C.t] ?? -1;
    if (to <= this.recordedTo) return;
    const later = this.rows.slice((this.rowAt(to) + 1) * STRIDE, this.count * STRIDE);
    this.rows = rows;
    this.count = Math.floor(rows.length / STRIDE);
    this.segments = [];
    for (let i = 0; i < this.count; i++) this.extend(this.at(i, C.t), this.at(i, C.phase));
    for (let i = 0; i < later.length; i += STRIDE) this.append(later.subarray(i, i + STRIDE));
    this.recordedTo = to;
    this.revision++;
    this.settle();
  }

  /** Marks the cycle as fully recorded once its end is known and the recording reaches it. */
  settle(): void {
    this.recorded = this.end !== null && this.recordedTo > this.end - this.start - 0.2;
  }

  private extend(t: number, phase: number): void {
    const last = this.segments[this.segments.length - 1];
    if (last) last.to = t;
    if (!last || last.phase !== phase) this.segments.push({ phase, from: t, to: t });
  }

  /** Whether the data between a row and the one before it is missing. */
  gapBefore(row: number): boolean {
    return row > 0 && this.at(row, C.t) - this.at(row - 1, C.t) > 1.5;
  }

  /** The newest row at or before `t` seconds into the cycle; -1 before the first. */
  rowAt(t: number): number {
    let lo = 0;
    let hi = this.count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.at(mid, C.t) <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  /** The sample at `t` seconds into the cycle, interpolated between neighbouring rows, into `out`. False without rows. */
  sample(t: number, out: Float32Array): boolean {
    if (this.count === 0) return false;
    const i = Math.max(0, this.rowAt(t));
    const a = i * STRIDE;
    out.set(this.rows.subarray(a, a + STRIDE));
    if (i + 1 >= this.count) return true;
    const t0 = this.at(i, C.t);
    const t1 = this.at(i + 1, C.t);
    // Across a gap in the data the older sample holds: nothing is known in between.
    const sparse = out[C.phase] === HELD || out[C.phase] === STOPPED;
    if (t1 - t0 > (sparse ? 1.5 : 0.12)) return true;
    const k = Math.min(1, Math.max(0, (t - t0) / (t1 - t0 || 1)));
    for (let c = C.rate; c < STRIDE; c++) out[c] = (out[c] ?? 0) + ((this.rows[a + STRIDE + c] ?? 0) - (out[c] ?? 0)) * k;
    return true;
  }
}

/** How a finished cycle ended, from `/workcell/cycles`. */
export interface Report {
  id: number;
  start: number;
  end: number;
  outcome: Outcome;
  reason: string;
  attempts: number;
  slot: number;
  pallet: string;
}

/** At twelve seconds a cycle, 90 cycles are the last 18 minutes. */
const KEEP_CYCLES = 90;
/** Recordings kept on the simulator's side: the newest ones can be fetched again. */
export const LATCHED = 24;

/** Every cycle the page knows, oldest first. */
export class Store {
  cycles: Cycle[] = [];
  /** The cycle under inspection: it stays however old it is. */
  pinned: Cycle | null = null;
  /** Counts changes of the set of finished cycles. */
  version = 0;
  /** The stamp of the newest live sample, seconds since the epoch; 0 before the first. */
  newest = 0;
  /** Recordings whose report has not arrived, by start stamp in milliseconds. */
  private readonly waiting = new Map<number, Float32Array>();

  /** The running cycle, when the page has received part of it. */
  get current(): Cycle | null {
    const last = this.cycles[this.cycles.length - 1];
    return last && last.end === null ? last : null;
  }

  /** The cycle with this id, created in order when it is new. A known id with another start is a restarted simulator: the buffer starts over. */
  open(id: number, start: number): Cycle {
    const known = this.cycles.find((c) => c.id === id);
    if (known && Math.abs(known.start - start) < 0.5) return known;
    if (known) {
      this.cycles = [];
      this.waiting.clear();
      this.newest = 0;
    }
    const cycle = new Cycle(id, start);
    let i = this.cycles.length;
    while (i > 0 && (this.cycles[i - 1] as Cycle).start > start) i--;
    this.cycles.splice(i, 0, cycle);
    const before = this.cycles[i - 1];
    if (before && before.end === null) before.end = start;
    if (this.cycles.length > KEEP_CYCLES) this.cycles.splice(this.cycles[0] === this.pinned ? 1 : 0, 1);
    for (const [key, rows] of this.waiting) {
      if (Math.abs(key / 1000 - start) > 0.002) continue;
      cycle.replace(rows);
      this.waiting.delete(key);
    }
    this.version++;
    return cycle;
  }

  report(r: Report): void {
    const cycle = this.open(r.id, r.start);
    Object.assign(cycle, { end: r.end, outcome: r.outcome, reason: r.reason, attempts: r.attempts, slot: r.slot, pallet: r.pallet });
    cycle.settle();
    this.version++;
  }

  recording(start: number, rows: Float32Array): void {
    const cycle = this.cycles.find((c) => Math.abs(c.start - start) < 0.002);
    if (cycle) cycle.replace(rows);
    else {
      this.waiting.set(Math.round(start * 1000), rows);
      for (const key of this.waiting.keys()) if (this.waiting.size > LATCHED) this.waiting.delete(key);
    }
    this.version++;
  }

  /** The cycle that contains a time, or the nearest one. */
  cycleAt(t: number): Cycle | null {
    let best: Cycle | null = null;
    for (const c of this.cycles) if (c.start <= t || !best) best = c;
    return best;
  }

  get oldest(): number {
    return this.cycles[0]?.start ?? 0;
  }
}
