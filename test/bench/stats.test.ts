// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { expect, test } from "vitest";
import { percentile, slopePerMinute, summarize, summarizeSeries } from "../../bench/src/stats.js";

test("percentile interpolates between ranks", () => {
  const v = [1, 2, 3, 4, 5];
  expect(percentile(v, 0)).toBe(1);
  expect(percentile(v, 50)).toBe(3);
  expect(percentile(v, 100)).toBe(5);
  expect(percentile(v, 25)).toBe(2);
  expect(percentile([10, 20], 50)).toBe(15);
  expect(percentile([], 50)).toBeNull();
});

test("summarize sorts its input and reports count and extremes", () => {
  const s = summarize([5, 1, 3, 2, 4]);
  expect(s).toMatchObject({ n: 5, min: 1, p50: 3, max: 5, mean: 3 });
  expect(summarize([])).toMatchObject({ n: 0, p50: null, mean: null });
});

test("p99 of 101 values is the 99th-percentile interpolation", () => {
  const v = Array.from({ length: 101 }, (_, i) => i);
  expect(summarize(v).p99).toBeCloseTo(99);
  expect(summarize(v).p95).toBeCloseTo(95);
});

test("slope is in units per minute", () => {
  expect(slopePerMinute([0, 1, 2, 3], [0, 2, 4, 6])).toBeCloseTo(120);
  expect(slopePerMinute([0, 1, 2], [5, 5, 5])).toBeCloseTo(0);
  expect(slopePerMinute([1], [1])).toBeNull();
  expect(slopePerMinute([1, 1], [1, 2])).toBeNull();
});

test("series summary gives start, end, max, mean and slope", () => {
  const s = summarizeSeries([0, 1, 2], [10, 30, 20]);
  expect(s).toMatchObject({ n: 3, start: 10, end: 20, max: 30, mean: 20 });
  expect(s.slopePerMin).toBeCloseTo(300);
  expect(summarizeSeries([], [])).toMatchObject({ n: 0, start: null });
});
