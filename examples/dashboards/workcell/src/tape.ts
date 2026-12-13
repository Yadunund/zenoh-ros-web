// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { momentsOf, tag } from "./analysis";
import type { Cursor } from "./cursor";
import { C, SEARCH_LIMIT } from "./model";
import type { Cycle, Store } from "./store";
import { COLORS, line, onDrag, setFont, Surface, text, withAlpha } from "./surface";

const FULL_FORCE = 64;
const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

/** The last minutes: a block per cycle over the trace of the contact force. Dragging anywhere on it moves the time cursor. */
export class Tape {
  private readonly surface: Surface;
  private dragX: number | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly store: Store,
    private readonly cursor: Cursor,
  ) {
    this.surface = new Surface(canvas);
    onDrag(
      canvas,
      (x) => {
        this.dragX = x;
        cursor.hold(this.timeAt(x));
      },
      () => (this.dragX = null),
    );
    canvas.addEventListener("wheel", (e) => {
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0;
      if (d === 0) return;
      e.preventDefault();
      if (cursor.live) cursor.hold(cursor.t - 0.01);
      cursor.pan((d / this.surface.w) * cursor.span);
    }, { passive: false });
  }

  private timeAt(x: number): number {
    return this.cursor.windowEnd - this.cursor.span * (1 - x / this.surface.w);
  }

  /** While a drag rests at an end of the tape, the tape slides under it. */
  slide(dt: number): void {
    if (this.dragX === null || this.cursor.live) return;
    const edge = 28;
    const push = this.dragX < edge ? this.dragX - edge : this.dragX > this.surface.w - edge ? this.dragX - this.surface.w + edge : 0;
    if (push === 0) return;
    this.cursor.pan((push / edge) * this.cursor.span * 0.25 * dt);
    this.cursor.hold(this.timeAt(this.dragX));
  }

  draw(selected: Cycle): void {
    const { w, h } = this.surface;
    const { cursor, store } = this;
    cursor.span = w < 600 ? 75 : 190;
    const ctx = this.surface.begin();
    const from = cursor.windowEnd - cursor.span;
    const x = (t: number): number => ((t - from) / cursor.span) * w;
    const lane = { t: 8, b: 30 };
    const plot = { t: 36, b: h - 18 };
    const y = (f: number): number => plot.b - (Math.min(FULL_FORCE, Math.max(0, f)) / FULL_FORCE) * (plot.b - plot.t);

    const step = cursor.span > 100 ? 30 : 15;
    for (let t = Math.ceil(from / step) * step; t < cursor.windowEnd; t += step) {
      line(ctx, x(t), plot.t, x(t), plot.b + 4, COLORS.line);
      if (x(t) > 24 && x(t) < w - 24) text(ctx, clock.format(t * 1000), x(t), h - 3, { align: "center", size: 10.5 });
    }
    line(ctx, 0, plot.b, w, plot.b, COLORS.line);
    line(ctx, 0, y(SEARCH_LIMIT), w, y(SEARCH_LIMIT), withAlpha(COLORS.soft, 0.6), 1, [6, 4]);

    for (const c of store.cycles) {
      const end = c.end ?? store.newest;
      if (end < from || c.start > cursor.windowEnd) continue;
      const x0 = x(c.start);
      const width = Math.max(2, x(end) - x0 - 2);
      const on = c === selected;
      if (on) {
        ctx.fillStyle = withAlpha(COLORS.blue, 0.1);
        ctx.fillRect(x0, lane.t, width, plot.b - lane.t);
      }
      ctx.fillStyle = on ? COLORS.blue : COLORS.typical;
      ctx.beginPath();
      ctx.roundRect(x0, lane.t, width, lane.b - lane.t, 3);
      ctx.fill();
      const problem = tag(c);
      if (problem) {
        ctx.fillStyle = c.outcome === "retry" || problem === "Searched" ? COLORS.amber : COLORS.red;
        ctx.fillRect(x0, lane.b + 1, width, 3);
      }
      if (!on) this.label(c, x0, x(end), lane.t, false);
      this.trace(c, x, y, on ? COLORS.blue : COLORS.soft);
      for (const m of momentsOf(c)) {
        ctx.fillStyle = COLORS.red;
        ctx.beginPath();
        ctx.arc(x(c.start + m.t), y(m.kind === "force" ? m.value : 6), 3, 0, 2 * Math.PI);
        ctx.fill();
      }
    }

    const px = x(cursor.t);
    line(ctx, px, 2, px, plot.b + 4, COLORS.ink, 2);
    this.label(selected, x(selected.start), x(selected.end ?? store.newest), lane.t, true);
    ctx.fillStyle = cursor.live ? COLORS.ink : COLORS.blue;
    ctx.strokeStyle = COLORS.panel;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(px - 6, 0, 12, 12, 3);
    ctx.stroke();
    ctx.fill();
    this.canvas.setAttribute("aria-valuetext", `${clock.format(cursor.t * 1000)}, cycle ${selected.id}`);
    this.canvas.setAttribute("aria-valuenow", (cursor.t - store.newest).toFixed(1));
    this.canvas.setAttribute("aria-valuemin", (store.oldest - store.newest).toFixed(0));
  }

  /** The number of a cycle and what went wrong, as far as they fit its block. The selected one covers the cursor's line. */
  private label(c: Cycle, x0: number, x1: number, top: number, on: boolean): void {
    const { ctx } = this.surface;
    const problem = tag(c);
    setFont(ctx, 11.5, 600);
    const left = Math.max(4, x0 + 6);
    const room = x1 - left - 6;
    const name = `${c.id}`;
    const nameWidth = ctx.measureText(name).width;
    const whole = nameWidth + 6 + ctx.measureText(problem).width;
    if (nameWidth > room) return;
    const full = problem !== "" && whole < room;
    if (on) {
      ctx.fillStyle = COLORS.blue;
      ctx.fillRect(left - 3, top + 4, (full ? whole : nameWidth) + 6, 15);
    }
    const color = on ? COLORS.panel : COLORS.ink;
    text(ctx, name, left, top + 15, { color, weight: 600, size: 11.5 });
    if (full) text(ctx, problem, left + nameWidth + 6, top + 15, { color, size: 11.5 });
  }

  private trace(c: Cycle, x: (t: number) => number, y: (f: number) => number, color: string): void {
    const { ctx } = this.surface;
    ctx.beginPath();
    let column = -1;
    let peak = 0;
    let pen = false;
    for (let i = 0; i < c.count; i++) {
      const px = Math.round(x(c.start + c.at(i, C.t)));
      const f = c.at(i, C.fz);
      if (px === column) {
        peak = Math.max(peak, f);
        continue;
      }
      if (column >= 0) {
        if (pen) ctx.lineTo(column, y(peak));
        else ctx.moveTo(column, y(peak));
        pen = !c.gapBefore(i);
      }
      column = px;
      peak = f;
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }
}
