// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The words beside a robot that has lost its position: what its laser shows and what Relocalise will do about it.

import type { App } from "../app";
import { text } from "../dom";
import type { Ink } from "./ink";
import { covers, overlap, type Box } from "./place";

export class Callout {
  private at: Box | null = null;

  constructor(
    private readonly el: HTMLElement,
    private readonly app: App,
    private readonly ink: Ink,
  ) {}

  place(): void {
    const { fleet, selected, tool, link } = this.app;
    const r = fleet.robots.get(selected);
    const own = this.ink.bodies.get(selected);
    const show = !!r && !!own && fleet.stateOf(r) === "fault" && r.sigma > 0.3 && !tool && link.state === "open";
    this.el.hidden = !show;
    if (!show) {
      this.at = this.ink.callout = null;
      return;
    }
    const turning = r.action === "";
    text(
      this.el,
      turning
        ? `AMR ${r.no} is turning on the spot and comparing its laser (blue) with the racks. When they line up it drives on.`
        : `Blue points are what AMR ${r.no}'s laser sees. They should lie along the racks. They don't, so the robot is not where it is drawn. Relocalise turns it on the spot for about 7 s until they match.`,
    );
    const w = this.el.offsetWidth;
    const h = this.el.offsetHeight;
    const { w: W, h: H } = this.ink.frame();
    // On a narrow map the words stand under it (styles.css), not on it.
    if (W < 600) {
      this.ink.callout = null;
      this.el.style.transform = "";
      return;
    }
    const bodies = [...this.ink.bodies.values()];
    const plates = [...this.ink.plateBoxes.values()];
    const clear = (b: Box): boolean => !bodies.some((c) => covers(b, { ...c, r: c.r + 8 })) && !plates.some((p) => overlap(b, p) > 0);
    if (!this.at || this.at.w !== w || this.at.h !== h || !clear(this.at)) {
      let least = Infinity;
      for (let x = 8; x + w < W - 8; x += 20)
        for (let y = 8; y + h < H - 8; y += 16) {
          const b = { x, y, w, h };
          const d = Math.hypot(x + w / 2 - own.x, y + h / 2 - own.y);
          if (d < least && d > 150 && clear(b)) [least, this.at] = [d, b];
        }
    }
    this.ink.callout = this.at;
    if (this.at) this.el.style.transform = `translate(${this.at.x}px, ${this.at.y}px)`;
  }
}
