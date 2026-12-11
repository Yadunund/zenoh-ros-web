// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Batch timing shared by the pages that time a function in a loop (codec.ts, layer-overhead.ts).

let sink: unknown = null;

/** True once a timed function has produced a result, so the loops are not optimised away. */
export function sinkHeld(): boolean {
  return sink !== null;
}

export function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] as number;
}

/** Times `fn` in batches long enough for the timer's resolution, until the budget is spent. */
export function time(fn: () => unknown, budgetMs: number): { batch: number; samples: number[] } {
  // Warm-up: let the JIT see the function.
  const warmEnd = performance.now() + Math.min(300, budgetMs / 3);
  let n = 0;
  while (performance.now() < warmEnd || n < 50) {
    sink = fn();
    n++;
  }
  let batch = 1;
  for (;;) {
    const t0 = performance.now();
    for (let i = 0; i < batch; i++) sink = fn();
    if (performance.now() - t0 >= 3 || batch >= 1 << 20) break;
    batch *= 2;
  }
  const samples: number[] = [];
  const end = performance.now() + budgetMs;
  while (performance.now() < end || samples.length < 30) {
    const t0 = performance.now();
    for (let i = 0; i < batch; i++) sink = fn();
    samples.push(((performance.now() - t0) * 1e6) / batch);
    if (samples.length >= 2000) break;
  }
  return { batch, samples };
}

export interface NsSummary {
  min: number;
  p50: number;
  p99: number;
  mean: number;
}

/** Nanoseconds per call over the timed batches. */
export function summarizeNs(samples: readonly number[]): NsSummary {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    min: sorted[0] as number,
    p50: percentile(sorted, 0.5),
    p99: percentile(sorted, 0.99),
    mean: sorted.reduce((a, b) => a + b, 0) / sorted.length,
  };
}

/** Keeps the result of `fn` alive; for loops that run `fn` without timing. */
export function hold(value: unknown): void {
  sink = value;
}
