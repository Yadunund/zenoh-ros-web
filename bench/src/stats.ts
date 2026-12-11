// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

export interface Summary {
  n: number;
  min: number | null;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
  mean: number | null;
}

/** Percentile of an ascending-sorted array by linear interpolation; p in [0, 100]. */
export function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * (rank - lo);
}

export function summarize(values: readonly number[]): Summary {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return {
    n,
    min: n ? (sorted[0] as number) : null,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: n ? (sorted[n - 1] as number) : null,
    mean: n ? sorted.reduce((s, v) => s + v, 0) / n : null,
  };
}

export interface SeriesSummary {
  n: number;
  start: number | null;
  end: number | null;
  max: number | null;
  mean: number | null;
  slopePerMin: number | null;
}

/** Least-squares slope of value against time, in value units per minute. */
export function slopePerMinute(tSeconds: readonly number[], values: readonly number[]): number | null {
  const n = Math.min(tSeconds.length, values.length);
  if (n < 2) return null;
  let st = 0;
  let sv = 0;
  for (let i = 0; i < n; i++) {
    st += tSeconds[i] as number;
    sv += values[i] as number;
  }
  const mt = st / n;
  const mv = sv / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dt = (tSeconds[i] as number) - mt;
    num += dt * ((values[i] as number) - mv);
    den += dt * dt;
  }
  return den === 0 ? null : (num / den) * 60;
}

export function summarizeSeries(tSeconds: readonly number[], values: readonly number[]): SeriesSummary {
  const n = values.length;
  if (n === 0) return { n: 0, start: null, end: null, max: null, mean: null, slopePerMin: null };
  let max = -Infinity;
  let sum = 0;
  for (const v of values) {
    if (v > max) max = v;
    sum += v;
  }
  return {
    n,
    start: values[0] as number,
    end: values[n - 1] as number,
    max,
    mean: sum / n,
    slopePerMin: slopePerMinute(tSeconds, values),
  };
}
