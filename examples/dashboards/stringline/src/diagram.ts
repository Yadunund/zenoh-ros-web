// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The train graph. Now stands at a fixed place near the right edge and everything before it lies to its left, moving away.

import { begin, clockText, inks, SIGN, span, TEXT, type Inks } from "./canvas.js";
import { BUDGET_MS } from "./config.js";
import { paintExample } from "./example.js";
import type { Arrival, Line, Stay, Trace, Traffic } from "./trace.js";

const TOP = 30;
const AGE = 66;
const AGE_GAP = 40;
const NARROW = 600;

interface Scene {
  line: Line;
  traces: readonly Trace[];
  acted: Trace | null;
  worst: Stay | null;
  arrivals: readonly Arrival[];
  ticks: readonly (readonly number[])[];
  now: number;
}

/** The data at the wheels now: how long it travelled and how long it has been in use, whole ms that add up to its age. */
export interface Current {
  frame: Trace;
  age: number;
  travel: number;
  held: number;
}

export function currentOf(acted: Trace | null, now: number): Current | null {
  if (!acted) return null;
  const age = Math.round(now - acted.t[0]!);
  const travel = Math.round(acted.t[acted.row]! - acted.t[0]!);
  return { frame: acted, age, travel, held: age - travel };
}

type X = (t: number) => number;

export class Diagram {
  private rowsY: number[] = [];
  private scene: Scene | null = null;
  private frozen: Scene | null = null;
  private pointer: { x: number; y: number } | null = null;
  private moved = false;
  /** The string under the pointer. It stays chosen while it scrolls, until the pointer moves. */
  hovered: Trace | null = null;
  /** The station whose card is open, or -1. */
  selected = -1;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly tip: HTMLElement) {
    canvas.addEventListener("pointermove", (e) => {
      this.pointer = { x: e.offsetX, y: e.offsetY };
      this.moved = true;
    });
    canvas.addEventListener("pointerleave", () => (this.pointer = this.hovered = null));
    canvas.addEventListener("click", () => this.freeze());
    addEventListener("keydown", (e) => {
      if (e.code !== "Space" || (e.target as HTMLElement).closest("button, input, dialog")) return;
      e.preventDefault();
      this.freeze();
    });
  }

  get frozenAt(): number | null {
    return this.frozen?.now ?? null;
  }

  thaw(): void {
    this.frozen = null;
  }

  private freeze(): void {
    const s = this.scene;
    this.frozen = this.frozen || !s ? null : { ...s, traces: [...s.traces], arrivals: [...s.arrivals], ticks: s.ticks.map((t) => [...t]) };
  }

  private get narrow(): boolean {
    return this.canvas.clientWidth < NARROW;
  }

  /** Where now stands; on a wide plot the space to its right holds the readout of the current age. */
  private get nowX(): number {
    return this.canvas.clientWidth - (this.narrow ? 10 : 162);
  }

  private get windowMs(): number {
    return this.narrow ? 1200 : 3000;
  }

  /** The y of each row, for the station signs. */
  layout(rows: number): number[] {
    const h = this.canvas.clientHeight - AGE - AGE_GAP - TOP;
    this.rowsY = Array.from({ length: rows }, (_, i) => Math.round(TOP + (h * i) / (rows - 1)) + 0.5);
    return this.rowsY;
  }

  /** What a string is, drawn before there are any. */
  example(): void {
    this.tip.hidden = true;
    paintExample(begin(this.canvas), inks());
  }

  paint(line: Line, traffic: Map<string, Traffic>, closed: boolean[], worst: Stay | null, current: Current | null, now: number, live: boolean): void {
    if (this.frozen && this.frozen.line !== line) this.frozen = null;
    this.scene = { line, traces: line.traces, acted: line.acted, worst, arrivals: line.arrivals, ticks: line.stations.map((st) => traffic.get(st.topic)?.ticks ?? []), now };
    const s = this.frozen ?? this.scene;
    const { g, w, h } = begin(this.canvas);
    const c = inks();
    const end = this.nowX;
    const x: X = (t) => end - ((s.now - t) / this.windowMs) * end;
    this.layout(line.rows);
    if (this.moved) this.hovered = this.pick(s, end);
    this.moved = false;
    if (this.hovered && !s.traces.includes(this.hovered)) this.hovered = null;

    this.stations(g, c, w, closed);
    this.times(g, c, x, s.now, end, h);
    this.ticks(g, c, s, x);
    this.age(g, c, s, x, end, h);
    this.stays(g, c, s, x);
    for (const tr of s.traces) if (tr !== s.acted && tr !== this.hovered && (this.narrow || tr !== s.worst?.frame)) this.string(g, c, tr, x, s.now, 1.5);
    if (s.worst && s.worst.frame !== s.acted && !this.narrow) this.string(g, c, s.worst.frame, x, s.now, 3);
    if (s.acted) this.string(g, c, s.acted, x, s.now, 3.5, true);
    if (this.hovered) this.string(g, c, this.hovered, x, s.now, 3.5, this.hovered === s.acted);
    this.nowLine(g, c, end, h, this.frozen ? "then" : live ? "now" : "last contact");
    this.readout(g, c, this.frozen ? currentOf(s.acted, s.now) : current, end);
    this.ageAxis(g, c, s, w, h);
    this.describe();
  }

  private stations(g: CanvasRenderingContext2D, c: Inks, w: number, closed: boolean[]): void {
    if (this.selected >= 0) {
      const from = this.rowsY[this.selected]!;
      g.fillStyle = c.accent;
      g.globalAlpha = 0.1;
      g.fillRect(0, from, w, this.rowsY[this.selected + 1]! - from);
      g.globalAlpha = 1;
    }
    this.rowsY.forEach((y, i) => {
      const gone = i > 0 && closed[i - 1];
      g.strokeStyle = gone ? c.stop : c.rule;
      g.lineWidth = gone ? 2 : 1;
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(w, y);
      g.stroke();
    });
  }

  private times(g: CanvasRenderingContext2D, c: Inks, x: X, now: number, end: number, h: number): void {
    g.font = TEXT;
    g.textAlign = "left";
    g.textBaseline = "alphabetic";
    g.lineWidth = 1;
    for (let t = Math.ceil((now - this.windowMs) / 200) * 200; t < now; t += 200) {
      const whole = t % 1000 === 0;
      const px = x(t);
      g.strokeStyle = c.rule;
      g.globalAlpha = whole ? 1 : 0.45;
      g.beginPath();
      g.moveTo(px, whole ? 4 : TOP);
      g.lineTo(px, h);
      g.stroke();
      g.globalAlpha = 1;
      g.fillStyle = c.muted;
      if (whole && px < end - (this.narrow ? 90 : 72)) g.fillText(clockText(t), px + 5, 14);
    }
  }

  private ticks(g: CanvasRenderingContext2D, c: Inks, s: Scene, x: X): void {
    g.fillStyle = c.muted;
    g.globalAlpha = 0.5;
    s.ticks.forEach((times, i) => {
      for (const t of times) if (t <= s.now && x(t) >= 0) g.fillRect(x(t) - 0.5, this.rowsY[i + 1]! - 3, 1, 6);
    });
    g.globalAlpha = 1;
  }

  /** How long each frame stayed in use at the wheels: from its arrival to the arrival of the next one, along the last line. */
  private stays(g: CanvasRenderingContext2D, c: Inks, s: Scene, x: X): void {
    const y = this.rowsY[this.rowsY.length - 1]!;
    s.arrivals.forEach((a, i) => {
      const until = Math.min(s.arrivals[i + 1]?.at ?? s.now, s.now);
      if (until <= a.at || x(until) < 0 || s.line.blind(a.at, until)) return;
      const acted = a.frame === s.acted;
      // A phone shows too short a time for the worst stay to be in view, so it is not marked there.
      const worst = !this.narrow && a.frame === s.worst?.frame;
      g.fillStyle = acted ? c.accent : worst && s.worst!.age > BUDGET_MS ? c.late : c.ink;
      g.globalAlpha = acted || worst ? 1 : 0.5;
      const thick = acted || worst ? 4 : 2;
      g.fillRect(x(a.at), y - thick / 2, Math.max(0, x(until) - x(a.at) - 2), thick);
      g.globalAlpha = 1;
      if (!worst || acted) return;
      const text = `worst ${Math.round(s.worst!.age)} ms`;
      g.font = SIGN;
      g.textAlign = "right";
      g.textBaseline = "middle";
      const tw = g.measureText(text).width;
      const px = x(until);
      if (px - tw < 4) return;
      g.fillStyle = c.surface;
      g.fillRect(px - tw - 5, y + 7, tw + 8, 18);
      g.fillStyle = c.ink;
      g.fillText(text, px - 1, y + 16);
    });
  }

  private string(g: CanvasRenderingContext2D, c: Inks, tr: Trace, x: X, now: number, width: number, acted = false): void {
    const age = (tr.ending === "arrived" ? tr.t[tr.row]! : now) - tr.t[0]!;
    const broken = tr.ending === "skipped" || tr.ending === "lost";
    const colour = acted ? c.accent : tr.ending === "unseen" ? c.muted : broken ? c.stop : age > BUDGET_MS ? c.late : c.ink;
    g.strokeStyle = colour;
    g.lineWidth = width;
    g.lineJoin = g.lineCap = "round";
    g.globalAlpha = acted || broken || colour === c.late || width > 2 ? 1 : 0.62;
    g.beginPath();
    let last = 0;
    for (let row = 0; row <= tr.row; row++) {
      const t = tr.t[row]!;
      if (Number.isNaN(t) || t > now) continue;
      last = row;
      if (row === 0) g.moveTo(x(t), this.rowsY[0]!);
      else g.lineTo(x(t), this.rowsY[row]!);
    }
    g.stroke();
    g.globalAlpha = 1;
    const px = x(tr.t[last]!);
    const py = this.rowsY[last]!;
    if (broken) {
      // A buffer stop: the frame went no further than this station.
      g.lineWidth = 2.5;
      g.beginPath();
      g.moveTo(px - 6, py + 5);
      g.lineTo(px + 6, py + 5);
      g.stroke();
      return;
    }
    g.fillStyle = colour;
    g.beginPath();
    g.arc(px, py, acted ? 5 : tr.ending === "running" ? 3.5 : 3, 0, 7);
    g.fill();
  }

  private nowLine(g: CanvasRenderingContext2D, c: Inks, end: number, h: number, label: string): void {
    g.fillStyle = label === "now" ? c.accent : c.muted;
    g.fillRect(Math.round(end), 18, 2, h - 18);
    g.font = SIGN;
    g.textAlign = this.narrow ? "right" : "center";
    g.textBaseline = "alphabetic";
    g.fillStyle = c.ink;
    g.fillText(label, end + 1, 13);
  }

  /** The age of the data in use, split into its travel and its use so far. */
  private readout(g: CanvasRenderingContext2D, c: Inks, v: Current | null, end: number): void {
    if (!v) return;
    const y = this.rowsY[this.rowsY.length - 1]!;
    const total = `${span(v.age)} old`;
    const parts = `${span(v.travel)} travel + ${span(v.held)} use`;
    g.textBaseline = "middle";
    g.fillStyle = c.ink;
    if (this.narrow) {
      g.font = SIGN;
      g.textAlign = "right";
      const text = `${span(v.age)} = ${parts.replaceAll(" ms", "")}`;
      g.fillStyle = c.surface;
      g.fillRect(end - g.measureText(text).width - 4, y + 7, g.measureText(text).width + 4, 18);
      g.fillStyle = c.ink;
      g.fillText(text, end, y + 16);
      return;
    }
    g.textAlign = "left";
    g.font = SIGN;
    g.fillText(total, end + 12, y - 9);
    g.font = TEXT;
    g.fillStyle = c.muted;
    g.fillText(parts.replace(" ms travel", " travel").replace(" ms use", " in use"), end + 12, y + 11);
  }

  private ageScale(s: Scene): number {
    let worst = 0;
    s.arrivals.forEach((a, i) => {
      const until = Math.min(s.arrivals[i + 1]?.at ?? s.now, s.now);
      if (until > s.now - this.windowMs && !s.line.blind(a.at, until)) worst = Math.max(worst, until - a.stamp);
    });
    return Math.max(BUDGET_MS * 1.5, worst * 1.08);
  }

  /** Age at the wheels: rises with time, falls when a newer frame arrives. */
  private age(g: CanvasRenderingContext2D, c: Inks, s: Scene, x: X, end: number, h: number): void {
    const top = h - AGE;
    const scale = this.ageScale(s);
    const y = (age: number): number => h - 1 - (Math.min(age, scale) / scale) * (AGE - 4);
    const t0 = s.now - this.windowMs;
    const a = s.arrivals;
    const outline = (): void => {
      g.beginPath();
      let drawn = false;
      let end = t0;
      for (let i = 0; i < a.length; i++) {
        const from = Math.max(a[i]!.at, t0);
        const to = Math.min(a[i + 1]?.at ?? Infinity, s.now);
        if (to <= from || s.line.blind(a[i]!.at, to)) continue;
        // A stay the page could not follow is a hole in the plot.
        if (drawn && from > end) g.lineTo(x(end), h);
        if (!drawn || from > end) g.moveTo(x(from), h);
        drawn = true;
        end = to;
        g.lineTo(x(from), y(from - a[i]!.stamp));
        g.lineTo(x(to), y(to - a[i]!.stamp));
      }
      if (drawn) g.lineTo(x(end), h);
    };
    const limit = y(BUDGET_MS);
    for (const [from, to, colour, fill] of [[limit, h, c.ink, 0.1], [top, limit, c.late, 0.45]] as const) {
      g.save();
      g.beginPath();
      g.rect(0, from, end, to - from);
      g.clip();
      outline();
      g.fillStyle = colour;
      g.globalAlpha = fill;
      g.fill();
      g.globalAlpha = 1;
      g.strokeStyle = colour;
      g.lineWidth = 1.5;
      g.stroke();
      g.restore();
    }
  }

  private ageAxis(g: CanvasRenderingContext2D, c: Inks, s: Scene, w: number, h: number): void {
    const y = Math.round(h - 1 - (BUDGET_MS / this.ageScale(s)) * (AGE - 4)) + 0.5;
    g.strokeStyle = c.muted;
    g.lineWidth = 1.5;
    g.setLineDash([6, 4]);
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(w, y);
    g.stroke();
    g.setLineDash([]);
    if (this.narrow) return;
    g.font = TEXT;
    g.textAlign = "right";
    g.textBaseline = "bottom";
    g.fillStyle = c.muted;
    g.fillText(`budget ${BUDGET_MS} ms`, w - 4, y - 3);
    g.textAlign = "left";
  }

  private pick(s: Scene, end: number): Trace | null {
    const p = this.pointer;
    if (!p || p.y > this.rowsY[this.rowsY.length - 1]! + 10) return null;
    const perPx = this.windowMs / end;
    const t = s.now - (end - p.x) * perPx;
    const below = this.rowsY.findIndex((y) => y >= p.y);
    const row = Math.max(1, below < 0 ? this.rowsY.length - 1 : below);
    const f = (p.y - this.rowsY[row - 1]!) / (this.rowsY[row]! - this.rowsY[row - 1]!);
    let best: Trace | null = null;
    let near = 18 * perPx;
    for (const tr of s.traces) {
      const a = tr.t[row - 1]!;
      const b = tr.t[row]!;
      const at = Number.isNaN(b) ? a : a + (b - a) * f;
      if (Math.abs(at - t) < near) {
        near = Math.abs(at - t);
        best = tr;
      }
    }
    return best;
  }

  private describe(): void {
    const tr = this.hovered;
    const s = this.frozen ?? this.scene;
    this.tip.hidden = !tr || !s;
    if (!tr || !s || !this.pointer) return;
    const { line } = s;
    const rows = line.stations.slice(0, Math.max(tr.row, 0)).map((st, i) => `<tr><td>${st.topic}</td><td>+${Math.round(tr.t[i + 1]! - tr.t[i]!) || "?"} ms</td></tr>`);
    const i = s.arrivals.findIndex((a) => a.frame === tr);
    if (i >= 0) rows.push(`<tr><td>in use at the wheels</td><td>+${Math.round(Math.min(s.arrivals[i + 1]?.at ?? s.now, s.now) - s.arrivals[i]!.at)} ms</td></tr>`);
    const next = line.stations[tr.row];
    const end = { arrived: `Reached the wheels after ${span(tr.t[tr.row]! - tr.t[0]!)}`, skipped: `Skipped by ${next?.node ?? ""}`, lost: `Never left ${next?.node ?? ""}`, running: "On its way", unseen: "This page missed what came next" }[tr.ending];
    this.tip.innerHTML = `<b>${end}</b><table>${rows.join("")}</table>`;
    const x = this.canvas.offsetLeft + this.pointer.x;
    const flip = this.pointer.x > this.canvas.clientWidth - 250;
    this.tip.style.transform = `translate(${flip ? Math.max(0, x - this.tip.offsetWidth - 18) : x + 18}px, ${Math.max(4, Math.min(this.pointer.y - 40, this.canvas.clientHeight - this.tip.offsetHeight - 4))}px)`;
  }
}
