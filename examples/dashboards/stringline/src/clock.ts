// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The robot's clock as seen from the page. The smallest (arrival - publication) difference over the last 20 to 40 s is taken as the
// offset between the two clocks, so a page on a machine whose clock is wrong still shows right ages. The fastest transit is counted as zero.

const SPAN_MS = 20_000;

/** The page's monotonic clock in milliseconds since the epoch. */
export const pageNow = (): number => performance.timeOrigin + performance.now();

export class RobotClock {
  private current = Infinity;
  private previous = Infinity;
  private since = 0;

  observe(publishedMs: number): void {
    const now = pageNow();
    if (now - this.since > SPAN_MS) {
      this.previous = this.current;
      this.current = Infinity;
      this.since = now;
    }
    this.current = Math.min(this.current, now - publishedMs);
  }

  get known(): boolean {
    return Math.min(this.current, this.previous) !== Infinity;
  }

  now(): number {
    return pageNow() - Math.min(this.current, this.previous);
  }

  reset(): void {
    this.current = this.previous = Infinity;
    this.since = 0;
  }
}
