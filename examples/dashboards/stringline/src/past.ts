// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Draws the history: one bar a second.

import { begin, clockText, inks, span, TEXT } from "./canvas.js";
import { BUDGET_MS } from "./config.js";
import { HISTORY_SECONDS, type History } from "./history.js";

export class Past {
  private pointer = -1;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly title: HTMLElement, private readonly history: History) {
    canvas.addEventListener("pointermove", (e) => (this.pointer = e.offsetX));
    canvas.addEventListener("pointerleave", () => (this.pointer = -1));
  }

  paint(): void {
    const { g, w, h } = begin(this.canvas);
    const bars = this.history.seconds;
    const c = inks();
    const step = w / HISTORY_SECONDS;
    const floor = h - 1;
    const worst = Math.max(BUDGET_MS * 1.6, ...bars.map((b) => b.age || 0));
    const scale = Math.min(worst, BUDGET_MS * 4);
    const y = (age: number): number => (Math.min(age, scale) / scale) * (h - 4);
    g.fillStyle = c.rule;
    g.fillRect(0, floor, w, 1);
    const n = bars.length;
    const at = this.pointer < 0 ? -1 : n - 1 - Math.floor((w - this.pointer) / step);
    bars.forEach((b, i) => {
      const x = w - (n - i) * step;
      const width = Math.max(1, step - (step > 2.5 ? 1 : 0.4));
      if (b.age === null) {
        g.fillStyle = c.stop;
        g.fillRect(x, floor - 2, width, 3);
        return;
      }
      g.fillStyle = i === at ? c.accent : b.age > BUDGET_MS ? c.late : c.muted;
      g.fillRect(x, floor - y(b.age), width, y(b.age));
    });
    const limit = Math.round(floor - y(BUDGET_MS)) + 0.5;
    g.strokeStyle = c.muted;
    g.setLineDash([6, 4]);
    g.beginPath();
    g.moveTo(0, limit);
    g.lineTo(w, limit);
    g.stroke();
    g.setLineDash([]);
    const empty = w - n * step;
    if (empty > 190 && n) {
      g.font = TEXT;
      g.fillStyle = c.muted;
      g.textAlign = "right";
      g.textBaseline = "bottom";
      const text = `watching since ${clockText(bars[0]!.at)}`;
      const tw = g.measureText(text).width;
      g.fillStyle = c.surface;
      g.fillRect(empty - 12 - tw, floor - 19, tw + 8, 16);
      g.fillStyle = c.muted;
      g.fillText(text, empty - 8, floor - 4);
    }
    const b = bars[at];
    this.title.textContent = b ? `${clockText(b.at)}: ${b.age === null ? "no contact" : `up to ${span(b.age)} old`}` : "Oldest data each second, 5 minutes";
  }
}
