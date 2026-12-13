// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The history of one robot as a strip. Height carries the meaning as well as colour: work is a thin line, waiting a low bar, trouble fills
// the strip (a fault has a notch), and a stretch without contact is empty.

import type { Fleet, Past, Robot, State } from "../fleet";
import { fresh } from "../dom";
import { palette } from "../theme";


export interface Span {
  from: number;
  to: number;
  state: State;
  place: string;
}

/** The spans of a robot up to now. Silence the page noticed itself replaces whatever the last status said. */
export function spans(fleet: Fleet, r: Robot, since: number): Span[] {
  const now = fleet.now();
  const out: Span[] = [];
  const quiet = fleet.unheard(r) && r.heard > 0 ? now - (performance.now() - r.heard) / 1000 : Infinity;
  for (let i = 0; i < r.past.length; i++) {
    const p = r.past[i] as Past;
    const to = Math.min(r.past[i + 1]?.t ?? now, quiet);
    if (to > since && to > p.t) out.push({ from: Math.max(since, p.t), to, state: p.state, place: p.place });
  }
  if (quiet < now) out.push({ from: Math.max(quiet, since), to: now, state: "silent", place: "" });
  return out;
}

export function drawLane(canvas: HTMLCanvasElement, fleet: Fleet, r: Robot, seconds: number): void {
  const { g, w, h } = fresh(canvas);
  const now = fleet.now();
  const x = (t: number): number => w * (1 - (now - t) / seconds);
  const mid = h / 2;
  // Trouble that is over steps back; only what is happening now is at full strength.
  const strength = (s: Span): void => void (g.globalAlpha = now - s.to < 1.5 || s.state === "driving" || s.state === "handling" || s.state === "charging" ? 1 : s.state === "waiting" ? 0.7 : 0.5);
  const bar = (a: number, b: number, height: number, colour: string): void => {
    g.fillStyle = colour;
    g.fillRect(a, mid - height / 2, Math.max(1.5, b - a - (height > 4 ? 1 : 0)), height);
  };
  for (const s of spans(fleet, r, now - seconds)) {
    const a = x(s.from);
    const b = x(s.to);
    strength(s);
    switch (s.state) {
      case "driving":
        bar(a, b, 3, palette["ink-3"]);
        break;
      case "handling":
        bar(a, b, 3, palette["ink-3"]);
        bar(a, b, 1, palette.canvas);
        break;
      case "charging":
        g.strokeStyle = palette["ink-3"];
        g.lineWidth = 1.5;
        g.strokeRect(a + 0.75, mid - 3.75, Math.max(1, b - a - 2), 7.5);
        break;
      case "waiting":
        bar(a, b, 9, palette.warn);
        break;
      case "paused":
      case "stopped":
        bar(a, b, 9, palette.accent);
        break;
      case "blocked":
        bar(a, b, h - 6, palette.bad);
        break;
      case "fault":
        bar(a, b, h - 6, palette.bad);
        g.fillStyle = palette.canvas;
        g.fillRect(a + 3, mid - 1, Math.max(0, b - a - 7), 2);
        break;
      case "silent":
        g.fillStyle = palette.bad;
        g.fillRect(a, 4, 1.5, h - 8);
        g.fillRect(Math.max(a, b - 2.5), 4, 1.5, h - 8);
        break;
    }
  }
  g.globalAlpha = 1;
}

const HELD: readonly State[] = ["waiting", "blocked", "fault", "silent"];

/** Who was held up at time `t`, and by what. */
export function heldAt(fleet: Fleet, t: number): { r: Robot; s: Span }[] {
  const out: { r: Robot; s: Span }[] = [];
  for (const r of fleet.robots.values()) {
    const s = spans(fleet, r, t - 1).find((q) => q.from <= t && t < q.to);
    if (s && HELD.includes(s.state)) out.push({ r, s });
  }
  return out;
}

export interface Held {
  now: number;
  peak: number;
  /** Robot time of the middle of the peak. */
  peakAt: number;
}

/** How many robots were held up (waiting, blocked, lost, silent) at each moment, as a step curve on a scale of the whole fleet. */
export function drawHeld(canvas: HTMLCanvasElement, fleet: Fleet, seconds: number): Held {
  const { g, w, h } = fresh(canvas);
  const now = fleet.now();
  const n = Math.max(1, Math.floor(w / 2));
  const held = new Uint8Array(n);
  for (const r of fleet.robots.values()) {
    // Two spans of one robot can share a column; it still counts once.
    let counted = 0;
    for (const s of spans(fleet, r, now - seconds)) {
      // Without a router nobody is heard, which holds no robot up.
      if (!HELD.includes(s.state) || (s.state === "silent" && s.to === now && !fleet.silent(r) && r.heard > 0)) continue;
      const b = Math.min(n, Math.ceil(n * (1 - (now - s.to) / seconds)));
      for (let i = Math.max(counted, Math.floor(n * (1 - (now - s.from) / seconds))); i < b; i++) held[i] = (held[i] ?? 0) + 1;
      counted = Math.max(counted, b);
    }
  }
  const top = Math.max(1, fleet.robots.size);
  const y = (v: number): number => 1 + (h - 2) * (1 - v / top);
  g.fillStyle = palette.line;
  for (const v of [0, top / 2, top]) g.fillRect(0, Math.round(y(v)), w, 1);
  let peak = 0;
  held.forEach((v, i) => v > (held[peak] ?? 0) && (peak = i));
  for (let i = 0; i < n; i++) {
    const v = held[i] ?? 0;
    g.fillStyle = v >= 3 ? palette.warn : palette.quiet;
    if (v) g.fillRect((i * w) / n, y(v), w / n + 0.5, y(0) - y(v));
  }
  let end = peak;
  while (end + 1 < n && held[end + 1] === held[peak]) end++;
  return { now: held[n - 1] ?? 0, peak: held[peak] ?? 0, peakAt: now - seconds * (1 - ((peak + end + 1) / 2) / n) };
}
