// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The station signs: topic, node, the time of the leg that ends there, and the state of the publisher.

import { short } from "./names.js";
import type { Line, Traffic } from "./trace.js";

export class Signs {
  private shown: Line | null = null;
  private rows: { el: HTMLElement; leg: HTMLElement; note: HTMLElement }[] = [];

  constructor(private readonly root: HTMLElement, private readonly onOpen: (station: number, sign: HTMLElement) => void) {}

  private build(line: Line): void {
    this.shown = line;
    this.root.replaceChildren();
    this.rows = [];
    const head = document.createElement("span");
    head.className = "median";
    head.textContent = "median";
    this.root.append(head);
    for (let i = 0; i < line.rows; i++) {
      const s = line.stations[i - 1];
      const el = document.createElement(s ? "button" : "div");
      el.className = "sign";
      const name = document.createElement("b");
      name.textContent = s ? s.topic : "Sensor stamp";
      const note = document.createElement("small");
      note.textContent = s ? "" : "header.stamp";
      const leg = document.createElement("span");
      leg.className = "leg";
      el.append(name, note);
      this.root.append(el);
      if (s) {
        this.root.append(leg);
        el.addEventListener("click", () => this.onOpen(i - 1, el));
      }
      this.rows.push({ el, leg, note });
    }
  }

  paint(line: Line, traffic: Map<string, Traffic>, y: number[], legs: number[], slow: number, closed: boolean[], ended: number[], now: number): void {
    if (this.shown !== line) this.build(line);
    this.rows.forEach((r, i) => {
      r.el.style.top = `${y[i]}px`;
      if (i === 0) return;
      const s = line.stations[i - 1]!;
      const t = traffic.get(s.topic);
      r.leg.style.top = `${(y[i]! + y[i - 1]!) / 2}px`;
      const ms = legs[i - 1]!;
      r.leg.textContent = Number.isNaN(ms) ? "" : ms < 1 ? "< 1 ms" : `${Math.round(ms)} ms`;
      r.leg.classList.toggle("slow", slow === i - 1);
      const gone = closed[i - 1]!;
      r.el.classList.toggle("closed", gone);
      const stops = ended[i]!;
      const next = line.stations[i];
      r.note.textContent = gone
        ? `${short(s.node)} is gone`
        : `${short(s.node)}, ${Math.round(t?.rate(now) ?? 0)} Hz${stops && next ? `, ${stops} stopped` : ""}`;
    });
  }
}
