// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Follows every frame of one sensor from its stamp to the wheels.
// Row 0 is the sensor's own stamp (header.stamp); row k is station k-1, timed by its publisher's clock.

import type { Station } from "./route.js";

/** `unseen`: the page missed samples where the frame would have gone on, so it cannot say what became of it. */
export type Ending = "running" | "arrived" | "skipped" | "lost" | "unseen";

export interface Trace {
  key: string;
  /** Times in ms on the robot's clock, NaN where the frame was not seen. */
  t: Float64Array;
  /** The last row reached. */
  row: number;
  ending: Ending;
  /** When a newer frame passed this one, 0 if none has. */
  passedAt: number;
}

export interface Arrival {
  at: number;
  stamp: number;
  frame: Trace;
}

/** One frame's time at the wheels. Its age at the end is (arrival - stamp) + (until - arrival): travel plus use. */
export interface Stay {
  frame: Trace;
  /** When the next frame replaced it, or the moment asked about while it is still in use. */
  until: number;
  age: number;
  travel: number;
  held: number;
  ongoing: boolean;
  /** Frames stamped after this one that ended before the wheels, which made its use longer. */
  missed: Trace[];
}

/** A time in which samples of one row did not reach the page. */
export interface Gap {
  row: number;
  from: number;
  to: number;
}

const KEEP_MS = 20_000;
/** How long after a sample was missed at an earlier station its frame may still have reached the wheels unrecognised. */
const REACH_MS = 600;
const LOST_MS = 1500;
/** A frame is called skipped only this long after a newer one passed it, since large samples reach the page later than small ones. */
const GRACE_MS = 120;

export class Line {
  readonly rows: number;
  readonly traces: Trace[] = [];
  private readonly byKey = new Map<string, Trace>();
  /** Where the publishers' sequence numbers show that this page missed something. */
  readonly gaps: Gap[] = [];
  private orphans: { key: string; row: number; at: number }[] = [];
  /** The newest frame that reached the last station. */
  acted: Trace | null = null;
  /** Arrivals at the last station, each a newer frame than the one before. */
  readonly arrivals: Arrival[] = [];

  constructor(readonly stations: Station[]) {
    this.rows = stations.length + 1;
  }

  /** Forgets everything: after a loss of contact the page cannot say what reached the wheels meanwhile. */
  clear(): void {
    this.traces.length = this.arrivals.length = this.orphans.length = this.gaps.length = 0;
    this.byKey.clear();
    this.acted = null;
  }

  /** Records that samples of a station between two moments did not reach the page. */
  miss(station: number, from: number, to: number): void {
    this.gaps.push({ row: station + 1, from, to });
  }

  /** True when the page missed samples that could have changed what it knows about the wheels in a span. */
  blind(from: number, to: number): boolean {
    return this.gaps.some((g) => g.from < to && (g.row === this.rows - 1 ? g.to : g.to + REACH_MS) > from);
  }

  /** True when the sample that would have carried a frame on may be one the page missed. */
  private unseen(tr: Trace, until: number): boolean {
    return this.gaps.some((g) => g.row === tr.row + 1 && g.from < until && g.to > tr.t[tr.row]!);
  }

  /** Records that a frame was published at a station (0-based). */
  observe(station: number, key: string, stampMs: number, atMs: number): void {
    const row = station + 1;
    let trace = this.byKey.get(key);
    if (!trace) {
      if (station !== 0) {
        this.orphans.push({ key, row, at: atMs });
        return;
      }
      trace = { key, t: new Float64Array(this.rows).fill(NaN), row: 0, ending: "running", passedAt: 0 };
      trace.t[0] = stampMs;
      this.byKey.set(key, trace);
      this.traces.push(trace);
      this.mark(trace, row, atMs);
      const mine = this.orphans.filter((o) => o.key === key);
      this.orphans = this.orphans.filter((o) => o.key !== key);
      for (const o of mine) this.mark(trace, o.row, o.at);
      return;
    }
    this.mark(trace, row, atMs);
  }

  private mark(trace: Trace, row: number, at: number): void {
    if (!Number.isNaN(trace.t[row]!)) return;
    trace.t[row] = at;
    if (row < trace.row) return;
    trace.row = row;
    trace.ending = "running";
    for (const other of this.traces) if (other.ending === "running" && other.row < row && other.t[0]! < trace.t[0]!) other.passedAt ||= at;
    if (row !== this.rows - 1) return;
    trace.ending = "arrived";
    if (!this.acted || trace.t[0]! > this.acted.t[0]!) {
      this.acted = trace;
      this.arrivals.push({ at, stamp: trace.t[0]!, frame: trace });
    }
  }

  /** Settles frames that will not arrive, and forgets old ones. */
  settle(now: number): void {
    for (const tr of this.traces) {
      if (tr.ending !== "running") continue;
      if (tr.passedAt && now - tr.passedAt > GRACE_MS) tr.ending = this.unseen(tr, tr.passedAt) ? "unseen" : "skipped";
      else if (now - tr.t[tr.row]! > LOST_MS) tr.ending = this.unseen(tr, now) ? "unseen" : "lost";
    }
    while (this.traces[0] && now - this.traces[0].t[0]! > KEEP_MS) this.byKey.delete(this.traces.shift()!.key);
    while (this.arrivals.length > 1 && now - this.arrivals[1]!.at > KEEP_MS) this.arrivals.shift();
    while (this.gaps[0] && now - this.gaps[0].to > KEEP_MS) this.gaps.shift();
    if (this.orphans.length) this.orphans = this.orphans.filter((o) => now - o.at < 1000);
  }

  /** The stay during which the data at the wheels was oldest, among those that ended in a window or last to its end. Stays the page was blind in are left out. */
  worst(from: number, to: number): Stay | null {
    let best = -1;
    let age = 0;
    const until = (i: number): number => Math.min(this.arrivals[i + 1]?.at ?? to, to);
    for (let i = this.arrivals.length - 1; i >= 0; i--) {
      if (this.arrivals[i]!.at > to) continue;
      if (until(i) < from) break;
      if (this.blind(this.arrivals[i]!.at, until(i))) continue;
      if (until(i) - this.arrivals[i]!.stamp > age) {
        best = i;
        age = until(i) - this.arrivals[i]!.stamp;
      }
    }
    if (best < 0) return null;
    const a = this.arrivals[best]!;
    const next = this.arrivals[best + 1];
    const ongoing = !next || next.at > to;
    const missed = this.traces.filter((tr) => tr.t[0]! > a.stamp && tr.ending !== "arrived" && tr.ending !== "unseen" && (ongoing ? tr.ending !== "running" : tr.t[0]! < next.stamp));
    return { frame: a.frame, until: until(best), age, travel: a.at - a.stamp, held: until(best) - a.at, ongoing, missed };
  }

  /** Median time of each leg over frames that started in a window; leg k ends at row k+1. */
  legs(from: number, to: number): number[] {
    const out: number[] = [];
    for (let row = 1; row < this.rows; row++) {
      const v: number[] = [];
      for (const tr of this.traces) {
        if (tr.t[0]! < from || tr.t[0]! > to) continue;
        const d = tr.t[row]! - tr.t[row - 1]!;
        if (!Number.isNaN(d)) v.push(d);
      }
      v.sort((a, b) => a - b);
      out.push(v.length ? v[v.length >> 1]! : NaN);
    }
    return out;
  }

  /** Frames that ended at each row in a window. */
  ended(from: number): number[] {
    const out = new Array<number>(this.rows).fill(0);
    for (const tr of this.traces) if (tr.t[0]! >= from && (tr.ending === "skipped" || tr.ending === "lost")) out[tr.row]!++;
    return out;
  }
}

/** Counts of one topic, from its samples' attachments. */
export class Traffic {
  /** Publication times of the last seconds, every frame of every sensor. */
  readonly ticks: number[] = [];
  /** Samples the page did not receive, by gaps in the publisher's sequence. */
  unseen = 0;
  /** Publication time of the sample that revealed the last gap. */
  unseenAt = 0;
  private lastAt = 0;
  private sequence = 0n;
  private gid = "";

  /** Takes one sample; returns when the sample before it was published if the sequence shows that some between them never came. */
  add(at: number, sequence: bigint, gid: Uint8Array): number | null {
    const id = gid.join();
    const gap = id === this.gid && sequence > this.sequence + 1n ? this.lastAt : null;
    if (gap !== null) {
      this.unseen += Number(sequence - this.sequence - 1n);
      this.unseenAt = at;
    }
    this.lastAt = at;
    this.gid = id;
    this.sequence = sequence;
    this.ticks.push(at);
    while (this.ticks.length && at - this.ticks[0]! > KEEP_MS) this.ticks.shift();
    return gap;
  }

  rate(now: number): number {
    let n = 0;
    for (let i = this.ticks.length - 1; i >= 0 && now - this.ticks[i]! < 2000; i--) n++;
    return n / 2;
  }
}
