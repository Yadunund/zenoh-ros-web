// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { expect, test } from "vitest";
import { counterToRgb, rgbToCounter, COUNTER_MODULUS, LEVEL_STEP } from "../../bench/src/color.js";
import { centreRegion, decodeFrameCounter, firstSeen, matchPublished, meanRgb } from "../../bench/src/frames.js";

test("every counter round-trips through its colour", () => {
  for (let c = 0; c < COUNTER_MODULUS; c++) expect(rgbToCounter(counterToRgb(c))).toBe(c);
});

test("counters wrap and negative values normalise", () => {
  expect(counterToRgb(COUNTER_MODULUS + 5)).toEqual(counterToRgb(5));
  expect(counterToRgb(-1)).toEqual(counterToRgb(COUNTER_MODULUS - 1));
});

test("decoding tolerates distortion below half a level step and rejects more", () => {
  const [r, g, b] = counterToRgb(300);
  const noise = LEVEL_STEP / 2 - 3;
  expect(rgbToCounter([r + noise, g - noise, b + noise])).toBe(300);
  expect(rgbToCounter([r + LEVEL_STEP / 2, g, b])).toBeNull();
});

test("the publisher mapping is levels 16 + 32 k with the counter's bits split 3/3/3", () => {
  expect(counterToRgb(0)).toEqual([16, 16, 16]);
  expect(counterToRgb(0b111_000_001)).toEqual([240, 16, 48]);
});

function solid(w: number, h: number, rgb: readonly number[]): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) out.set([rgb[0] as number, rgb[1] as number, rgb[2] as number, 255], i * 4);
  return out;
}

test("meanRgb averages a region and clips to the frame", () => {
  const px = solid(10, 10, [10, 20, 30]);
  expect(meanRgb(px, 10, 10, { x: 2, y: 2, w: 4, h: 4 })).toEqual([10, 20, 30]);
  expect(meanRgb(px, 10, 10, { x: 8, y: 8, w: 10, h: 10 })).toEqual([10, 20, 30]);
  expect(meanRgb(px, 10, 10, { x: 20, y: 20, w: 2, h: 2 })).toEqual([0, 0, 0]);
});

test("a frame counter is read from the centre of the frame", () => {
  const w = 64;
  const h = 48;
  const px = solid(w, h, counterToRgb(77));
  const c = centreRegion(w, h, 8);
  expect(c.x + c.w / 2).toBe(w / 2);
  expect(decodeFrameCounter(px, w, h)).toBe(77);
});

test("firstSeen keeps the first frame of each run and skips undecodable frames", () => {
  const frames = [
    { tMs: 0, counter: null },
    { tMs: 10, counter: 1 },
    { tMs: 20, counter: 1 },
    { tMs: 30, counter: null },
    { tMs: 40, counter: 1 },
    { tMs: 50, counter: 2 },
  ];
  expect(firstSeen(frames)).toEqual([
    { counter: 1, tMs: 10 },
    { counter: 2, tMs: 50 },
  ]);
});

test("matchPublished pairs a counter with its latest earlier publish and rejects stale pairings", () => {
  const published = [
    { counter: 5, seq: 5, tMs: 100 },
    { counter: 5, seq: 517, tMs: 17000 },
    { counter: 6, seq: 6, tMs: 133 },
  ];
  const seen = [
    { counter: 5, tMs: 140 },
    { counter: 6, tMs: 120 },
    { counter: 5, tMs: 17050 },
    { counter: 7, tMs: 200 },
  ];
  const { matched, unmatched } = matchPublished(seen, published, 1000);
  expect(matched.map((m) => [m.seq, m.latencyMs])).toEqual([
    [5, 40],
    [517, 50],
  ]);
  expect(unmatched).toBe(2);
});
