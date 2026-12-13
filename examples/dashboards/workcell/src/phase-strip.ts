// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { momentsOf } from "./analysis";
import { HELD, NORMAL_PHASES, PHASES, STOPPED } from "./model";
import type { Segment } from "./store";
import { Timescale } from "./timescale";
import { COLORS, line, onDrag, setFont, Surface, text } from "./surface";
import type { View } from "./view";

const LANE = 26;

/** The typical cycle over this one, in seconds from the start. Lines join the ends of equal phases: they lean where time was lost. */
export class PhaseStrip {
  private readonly surface: Surface;
  private scale = 1;
  private left = 0;
  private time: Timescale | null = null;

  constructor(canvas: HTMLCanvasElement, onSeek: (t: number) => void) {
    this.surface = new Surface(canvas);
    onDrag(canvas, (x) => onSeek(this.time?.actual((x - this.left) / this.scale) ?? 0));
  }

  draw(view: View): void {
    const { w, h } = this.surface;
    const ctx = this.surface.begin();
    const { cycle, typical } = view;
    const narrow = w < 600;
    this.left = narrow ? 0 : 86;
    const time = (this.time = new Timescale(cycle));
    const span = Math.max(typical.total, time.length, 4) * 1.005;
    this.scale = (w - this.left) / span;
    const x = (t: number): number => this.left + t * this.scale;
    const own = (t: number): number => x(time.shown(t));
    const upper = narrow ? 16 : 4;
    const lower = h - LANE - 22;

    const lane = (label: string, total: string, y: number): void => {
      if (narrow) text(ctx, `${label}, ${total}`, 0, y === upper ? 11 : y + LANE + 14, { color: COLORS.ink });
      else {
        text(ctx, label, 0, y + 11, { color: COLORS.ink, weight: 600 });
        text(ctx, total, 0, y + 24);
      }
    };
    lane("Typical", typical.count ? `${typical.total.toFixed(1)} s` : "no good cycle yet", upper);
    lane(`Cycle ${cycle.id}`, `${cycle.length.toFixed(1)} s${cycle.end === null ? " so far" : ""}`, lower);

    const ends = new Map<number, number>();
    let at = 0;
    if (typical.count) {
      for (const p of NORMAL_PHASES) {
        const d = typical.durations[p] ?? 0;
        this.block(x(at), upper, d * this.scale, COLORS.typical, PHASES[p] ?? "", COLORS.ink);
        at += d;
        ends.set(p, at);
      }
    }

    const last = new Map<number, Segment>();
    for (const s of cycle.segments) last.set(s.phase, s);
    const closed = cycle.end !== null;
    for (const [p, end] of ends) {
      const s = last.get(p);
      if (!s || (!closed && s === cycle.segments[cycle.segments.length - 1])) continue;
      const late = s.to - end;
      const color = late > 0.6 ? COLORS.amber : COLORS.soft;
      line(ctx, x(end), upper + LANE + 3, own(s.to), lower - 3, color, late > 0.6 ? 2 : 1);
    }

    const missing = cycle.segments[0]?.from ?? 0;
    if (missing > 0.2) text(ctx, "before this page opened", x(0) + 4, lower + 17);
    for (const s of cycle.segments) {
      const bad = s.phase === STOPPED;
      const color = bad ? COLORS.red : s.phase === HELD ? COLORS.amber : COLORS.blue;
      const width = own(s.to) - own(s.from);
      const d = s.to - s.from;
      const excess = closed && s.phase < HELD && typical.count ? d - (typical.durations[s.phase] ?? 0) : 0;
      const name = PHASES[s.phase] ?? "";
      this.block(own(s.from), lower, width, color, name, s.phase === HELD ? "#18211b" : COLORS.panel, s.from > view.t ? 0.35 : 1);
      setFont(ctx, 11);
      const note = Math.abs(excess) > 0.4 ? `${d.toFixed(1)} s, ${excess > 0 ? "+" : "−"}${Math.abs(excess).toFixed(1)}` : `${d.toFixed(1)} s`;
      if (time.isCut(s.from)) this.cut(own(s.to) - width * 0.3, lower);
      if (!narrow && ctx.measureText(note).width < width - 4) text(ctx, note, own(s.from) + 2, lower + LANE + 15, { color: Math.abs(excess) > 0.4 ? COLORS.ink : COLORS.soft, weight: Math.abs(excess) > 0.4 ? 700 : 500 });
    }
    for (const m of momentsOf(cycle)) this.mark(own(m.t), lower);

    const px = own(view.t);
    line(ctx, px, lower - 8, px, lower + LANE + 4, COLORS.ink, 2);
  }

  private block(x: number, y: number, width: number, color: string, name: string, ink: string, alpha = 1): void {
    const { ctx } = this.surface;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, Math.max(1, width - 2), LANE, 3);
    ctx.fill();
    ctx.globalAlpha = 1;
    setFont(ctx, 12, 600);
    if (ctx.measureText(name).width < width - 14) text(ctx, name, x + 7, y + 17, { size: 12, weight: 600, color: alpha < 1 ? COLORS.ink : ink });
  }

  /** A break in a lane: time left out. */
  private cut(x: number, y: number): void {
    const { ctx } = this.surface;
    for (const dx of [0, 6]) line(ctx, x + dx - 3, y + LANE + 2, x + dx + 3, y - 2, COLORS.panel, 2.5);
  }

  /** A small flag above the lane: a force limit passed, or the part lost. */
  private mark(x: number, y: number): void {
    const { ctx } = this.surface;
    ctx.beginPath();
    ctx.moveTo(x - 5, y - 10);
    ctx.lineTo(x + 5, y - 10);
    ctx.lineTo(x, y - 2);
    ctx.closePath();
    ctx.fillStyle = COLORS.red;
    ctx.strokeStyle = COLORS.panel;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fill();
  }
}
