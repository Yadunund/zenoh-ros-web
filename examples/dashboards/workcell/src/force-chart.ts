// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { depthBin, levelNote, levelOf, momentsOf } from "./analysis";
import { BORE, C, depthOf, INSERT, SEARCH_LIMIT, STOP_LIMIT } from "./model";
import type { Cycle } from "./store";
import { COLORS, dot, line, Surface, text, withAlpha } from "./surface";
import type { View } from "./view";

const TOP_FORCE = 70;
const LEFT_DEPTH = -3;

/** Axial force against insertion depth: this cycle over the band of the good ones. */
export class ForceChart {
  private readonly surface: Surface;
  private level = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.surface = new Surface(canvas);
  }

  draw(view: View): void {
    const { w, h } = this.surface;
    const ctx = this.surface.begin();
    const box = { l: 30, r: w - 1, t: 10, b: h - 24 };
    const x = (d: number): number => box.l + ((d - LEFT_DEPTH) / (BORE + 1 - LEFT_DEPTH)) * (box.r - box.l);
    const y = (f: number): number => box.b - (Math.max(-2, f) / TOP_FORCE) * (box.b - box.t);

    for (const f of [0, 20, 40, 60]) {
      line(ctx, box.l, y(f), box.r, y(f), COLORS.line);
      text(ctx, String(f), box.l - 7, y(f) + 4, { align: "right" });
    }
    for (const d of [0, 10, 20, 30]) text(ctx, d === 30 ? "30 mm deep" : String(d), d === 30 ? box.r : x(d), h - 6, { align: d === 30 ? "right" : "center" });

    const band = view.typical.band;
    if (band) {
      ctx.beginPath();
      band.high.forEach((f, i) => ctx.lineTo(x(depthBin(i)), y(f + 0.6)));
      for (let i = band.low.length - 1; i >= 0; i--) ctx.lineTo(x(depthBin(i)), y((band.low[i] ?? 0) - 0.6));
      ctx.closePath();
      ctx.fillStyle = COLORS.typical;
      ctx.fill();
      text(ctx, `${view.typical.count} good cycles`, x(15), y(band.high[30] ?? 0) - 9, { align: "center" });
    }
    for (const [f, name] of [[SEARCH_LIMIT, "back out and search"], [STOP_LIMIT, "protective stop"]] as const) {
      line(ctx, box.l, y(f), box.r, y(f), COLORS.soft, 1.5, [6, 4]);
      text(ctx, `${f} N ${name}`, box.r, y(f) - 6, { align: "right", color: COLORS.ink });
    }

    const first = view.cycle.segments.find((s) => s.phase === INSERT);
    const started = first !== undefined && view.t >= first.from;
    if (!started && view.live && view.previous) {
      this.level = levelOf(view.previous);
      this.trace(view.previous, Infinity, x, y, COLORS.ink, 1.5);
      text(ctx, `Cycle ${view.previous.id}, the last one. Cycle ${view.cycle.id} ${(view.cycle.segments[0]?.from ?? 0) > 0.2 ? "was joined late" : "has not reached the bore"}.`, box.l + 10, y(50) + 4, { color: COLORS.ink });
      return;
    }
    this.level = levelOf(view.cycle);
    if (!view.live) this.trace(view.cycle, Infinity, x, y, withAlpha(COLORS.blue, 0.35), 1.5);
    this.trace(view.cycle, view.t, x, y, COLORS.blue, 2);
    if (view.sample[C.phase] === INSERT) dot(ctx, x(depthOf(view.sample[C.tz] ?? 0)), y((view.sample[C.fz] ?? 0) - this.level), COLORS.blue);
    else if (!started) text(ctx, `Before the insertion${view.live ? "" : ", shown faint"}`, box.l + 10, y(50) + 4, { color: COLORS.ink });
    if (Math.abs(this.level) > 1.5) text(ctx, levelNote(this.level), box.l + 10, y(50) + 20, { color: COLORS.ink });
    if (view.cycle.end !== null && band && momentsOf(view.cycle).some((m) => m.kind === "lost")) {
      this.absent("no entry bump", x(1.3), y(band.high[3] ?? 0), "left");
      this.absent("no seating push", x(BORE) - 2, y(band.mid[60] ?? 0), "right");
    }
  }

  /** Points at a part of the band that this cycle lacks. */
  private absent(name: string, x: number, y: number, align: "left" | "right"): void {
    const ctx = this.surface.ctx;
    line(ctx, x, y - 3, x, y - 17, COLORS.red, 2);
    text(ctx, name, align === "left" ? x + 6 : x - 6, y - 10, { color: COLORS.ink, weight: 650, align });
  }

  private trace(cycle: Cycle, until: number, x: (d: number) => number, y: (f: number) => number, color: string, width: number): void {
    const ctx = this.surface.ctx;
    ctx.beginPath();
    let pen = false;
    for (let i = 0; i < cycle.count && cycle.at(i, C.t) <= until; i++) {
      if (cycle.at(i, C.phase) !== INSERT) continue;
      const d = Math.max(LEFT_DEPTH, depthOf(cycle.at(i, C.tz)));
      const f = cycle.at(i, C.fz) - this.level;
      if (pen) ctx.lineTo(x(d), y(f));
      else ctx.moveTo(x(d), y(f));
      pen = true;
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }
}
