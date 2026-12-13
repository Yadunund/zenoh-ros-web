// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { Store } from "./store";

/** Live playback runs this far behind the newest sample, so there is a later one to interpolate towards. */
const DELAY = 0.05;

/** The one time every view shows, and the window of the tape. */
export class Cursor {
  mode: "live" | "held" | "replay" = "live";
  /** Seconds since the epoch, in data time. */
  t = 0;
  /** Time at the right edge of the tape. */
  windowEnd = 0;
  /** Length of the tape, seconds. */
  span = 190;

  constructor(private readonly store: Store) {}

  get live(): boolean {
    return this.mode === "live";
  }

  /** Advances by one frame. `now` is the page's clock in data time. */
  advance(now: number, dt: number): void {
    const newest = this.store.newest;
    if (this.mode === "replay") {
      this.t += dt;
      if (this.t >= newest) this.goLive();
      else this.reveal();
    }
    if (this.mode === "live") {
      this.t = Math.min(newest, Math.max(this.t > newest ? 0 : this.t, now - DELAY));
      this.windowEnd = this.t + this.span * 0.015;
    }
  }

  /** Holds every view at `t`. */
  hold(t: number): void {
    this.t = Math.min(this.store.newest, Math.max(this.store.oldest, t));
    this.mode = this.t >= this.store.newest ? "live" : "held";
  }

  /** Holds at `t` and moves the tape so that it shows. */
  jump(t: number): void {
    this.hold(t);
    this.reveal();
  }

  step(dt: number): void {
    this.jump(this.t + dt);
  }

  togglePlay(): void {
    if (this.mode === "replay") this.mode = "held";
    else if (this.mode === "held") this.mode = "replay";
    else this.jump(this.t - 0.001);
  }

  goLive(): void {
    this.mode = "live";
    this.t = this.store.newest;
  }

  /** Slides the tape by `dt` seconds, within the data. */
  pan(dt: number): void {
    const first = this.store.oldest + this.span * 0.9;
    this.windowEnd = Math.max(Math.min(first, this.store.newest), Math.min(this.store.newest + this.span * 0.015, this.windowEnd + dt));
  }

  private reveal(): void {
    const from = this.windowEnd - this.span;
    if (this.t < from + this.span * 0.04) this.windowEnd = this.t + this.span * 0.6;
    else if (this.t > this.windowEnd) this.windowEnd = this.t + this.span * 0.4;
  }
}
