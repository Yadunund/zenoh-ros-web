// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { C, HELD, INSERT, NORMAL_PHASES, STOPPED, TORQUE_LIMITS } from "./model";
import { progress } from "./reference";
import { Timescale } from "./timescale";
import { COLORS, dot, line, onDrag, signed, Surface, text, withAlpha } from "./surface";
import type { View } from "./view";

interface Cell {
  name: string;
  column: number;
  scale: number;
  limit: number | null;
  unit: string;
}

const CELLS: Cell[] = [
  ...TORQUE_LIMITS.map((limit, i) => ({ name: `Joint ${i + 1}`, column: C.tau1 + i, scale: 1, limit, unit: "N m" })),
  { name: "Gripper", column: C.finger, scale: 2000, limit: null, unit: "mm" },
];
const GAP = { x: 22, y: 12 };
/** The gauge takes this much at the left of each cell, where an axis would be. */
const GAUGE = 10;
/** Room at the right of each plot for the dot of the newest sample. */
const MARGIN = 6;

interface Envelope {
  x: number;
  low: number;
  high: number;
}

/** Seven joint torques and the gripper opening over the cycle, each over the range of the good cycles. The gauge at the left says how much of the limit was used. */
export class TorqueCharts {
  private readonly surface: Surface;
  private time: Timescale | null = null;
  private length = 1;

  constructor(canvas: HTMLCanvasElement, onSeek: (t: number) => void) {
    this.surface = new Surface(canvas);
    onDrag(canvas, (x) => {
      const { cols, cw } = this.grid();
      const c = Math.min(cols - 1, Math.max(0, Math.floor(x / (cw + GAP.x))));
      const share = (x - c * (cw + GAP.x) - GAUGE) / (cw - GAUGE - MARGIN);
      onSeek(this.time?.actual(Math.min(1, Math.max(0, share)) * this.length) ?? 0);
    });
  }

  private grid(): { cols: number; cw: number; ch: number } {
    const cols = this.surface.w > 420 ? 4 : 2;
    const rows = CELLS.length / cols;
    return { cols, cw: (this.surface.w - GAP.x * (cols - 1)) / cols, ch: (this.surface.h - GAP.y * (rows - 1)) / rows };
  }

  draw(view: View): void {
    const ctx = this.surface.begin();
    const { cols, cw, ch } = this.grid();
    const { cycle, typical } = view;
    const time = (this.time = new Timescale(cycle));
    const done = progress(cycle);
    // A running cycle is drawn on the scale of a typical one, so its traces grow instead of shrinking.
    this.length = Math.max(0.5, cycle.end === null ? Math.max(typical.total, time.length) : time.length);
    CELLS.forEach((cell, k) => {
      const ox = (k % cols) * (cw + GAP.x);
      const oy = Math.floor(k / cols) * (ch + GAP.y);
      const plot = { l: ox + GAUGE, r: ox + cw - MARGIN, t: oy + 19, b: oy + ch - 2 };
      const x = (t: number): number => plot.l + (time.shown(t) / this.length) * (plot.r - plot.l);
      const good = this.envelope(view, k, cell.scale, done, time, plot.l, (plot.r - plot.l) / this.length);
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = 0; i < cycle.count; i++) {
        const v = cycle.at(i, cell.column) * cell.scale;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      let [y0, y1] = [lo, hi];
      for (const run of good) for (const e of run) [y0, y1] = [Math.min(y0, e.low), Math.max(y1, e.high)];
      const room = Math.max((y1 - y0) * 0.06, cell.limit ? cell.limit * 0.02 : 3);
      [y0, y1] = [y0 - room, y1 + room];
      const y = (v: number): number => plot.b - ((v - y0) / (y1 - y0)) * (plot.b - plot.t);

      for (const s of cycle.segments) {
        if (s.phase !== HELD && s.phase !== STOPPED) continue;
        ctx.fillStyle = withAlpha(s.phase === HELD ? COLORS.amber : COLORS.red, 0.16);
        ctx.fillRect(x(s.from), plot.t, x(s.to) - x(s.from), plot.b - plot.t);
      }
      ctx.fillStyle = COLORS.typical;
      for (const run of good) {
        ctx.beginPath();
        for (const e of run) ctx.lineTo(e.x, y(e.high) - 1);
        for (let i = run.length - 1; i >= 0; i--) ctx.lineTo(run[i]?.x ?? 0, y(run[i]?.low ?? 0) + 1);
        ctx.closePath();
        ctx.fill();
        // The outline keeps steep and thin stretches in one piece.
        ctx.strokeStyle = COLORS.typical;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      if (!view.live) this.trace(view, cell, Infinity, x, y, withAlpha(COLORS.blue, 0.45), 1);
      this.trace(view, cell, view.live ? Infinity : view.t, x, y, COLORS.blue, 1.5);
      const now = (view.sample[cell.column] ?? 0) * cell.scale;
      line(ctx, x(view.t), plot.t, x(view.t), plot.b, withAlpha(COLORS.ink, 0.5));
      dot(ctx, x(view.t), y(now), COLORS.blue, 3);

      text(ctx, cell.name, ox, oy + 11, { size: 11.5 });
      text(ctx, `${signed(now, cell.limit === 12 ? 1 : 0)} ${cell.unit}`, ox + cw, oy + 11, { align: "right", color: COLORS.ink, weight: 600, size: 11.5 });
      if (cell.limit) this.gauge(ox, plot.t, plot.b, cell.limit, lo, hi, now);
    });
  }

  /**
   * The range of good cycles along this one, in drawn pixels: one run per stretch that good cycles also have. For a running cycle
   * it goes on to the end of a typical one, as what to expect.
   */
  private envelope(view: View, k: number, scale: number, done: Float32Array, time: Timescale, left: number, perSecond: number): Envelope[][] {
    const { cycle, typical } = view;
    const reference = typical.torques(cycle.slot)?.reference;
    const runs: Envelope[][] = [];
    if (!reference) return runs;
    const range = { low: 0, high: 0 };
    let run: Envelope[] | null = null;
    const add = (drawn: number, phase: number, seconds: number): void => {
      if (!reference.range(k, phase, seconds, range)) {
        run = null;
        return;
      }
      if (!run) runs.push((run = []));
      run.push({ x: left + drawn * perSecond, low: range.low * scale, high: range.high * scale });
    };
    for (let i = 0; i < cycle.count; i += 4) add(time.shown(cycle.at(i, C.t)), cycle.at(i, C.phase), done[i] ?? 0);
    const last = cycle.count - 1;
    const phase = cycle.at(last, C.phase);
    if (cycle.end !== null || last < 0 || phase > INSERT + 1) return runs;
    let at = time.length;
    for (const p of NORMAL_PHASES) {
      if (p < phase) continue;
      const whole = typical.durations[p] ?? 0;
      for (let s = p === phase ? (done[last] ?? 0) : 0; s < whole; s += 0.1) {
        add(at, p, s);
        at += 0.1;
      }
    }
    return runs;
  }

  private trace(view: View, cell: Cell, until: number, x: (t: number) => number, y: (v: number) => number, color: string, width: number): void {
    const { ctx } = this.surface;
    const { cycle } = view;
    ctx.beginPath();
    for (let i = 0; i < cycle.count; i++) {
      const t = cycle.at(i, C.t);
      if (t > until) break;
      const v = y(cycle.at(i, cell.column) * cell.scale);
      if (cycle.gapBefore(i)) ctx.moveTo(x(t), v);
      else ctx.lineTo(x(t), v);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  /** The whole range from minus to plus the limit, with the part this cycle used. */
  private gauge(x: number, top: number, bottom: number, limit: number, lo: number, hi: number, now: number): void {
    const { ctx } = this.surface;
    const y = (v: number): number => (top + bottom) / 2 - (v / limit) * ((bottom - top) / 2);
    ctx.fillStyle = COLORS.line;
    ctx.fillRect(x, top, 4, bottom - top);
    const used = Math.max(Math.abs(lo), Math.abs(hi)) / limit;
    ctx.fillStyle = used > 0.9 ? COLORS.red : COLORS.soft;
    ctx.fillRect(x, y(hi), 4, Math.max(2, y(lo) - y(hi)));
    ctx.fillStyle = COLORS.blue;
    ctx.fillRect(x, y(now) - 1, 6, 2.5);
  }
}
