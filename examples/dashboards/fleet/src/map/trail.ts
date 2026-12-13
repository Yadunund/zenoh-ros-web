// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

/** The breadcrumbs of one robot: one per second while it drives, the newest 45, fading from the tail while it stands. */
export class Trail {
  readonly crumbs: { x: number; y: number }[] = [];
  private at = -Infinity;

  add(now: number, x: number, y: number): void {
    if (now - this.at < 1000) return;
    this.at = now;
    const last = this.crumbs.at(-1);
    const step = last ? Math.hypot(last.x - x, last.y - y) : 1;
    if (step > 4) this.crumbs.length = 0;
    if (step > 0.08) this.crumbs.push({ x, y });
    else if (this.crumbs.length > 1) this.crumbs.shift();
    if (this.crumbs.length > 45) this.crumbs.shift();
  }
}
