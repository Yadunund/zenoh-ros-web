// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Frame counters as solid colours. A counter in [0, 512) maps to eight levels per channel, spaced
// far enough apart that scaling, filtering, JPEG compression and colour conversion leave the
// nearest level unchanged. The publisher (bench/publisher/src/main.cpp) uses the same mapping.

export const COUNTER_MODULUS = 512;
export const LEVEL_STEP = 32;
export const LEVEL_BASE = 16;
export const LEVELS = 8;

export type Rgb = readonly [number, number, number];

export function counterToRgb(counter: number): Rgb {
  const c = ((counter % COUNTER_MODULUS) + COUNTER_MODULUS) % COUNTER_MODULUS;
  return [
    LEVEL_BASE + LEVEL_STEP * ((c >> 6) & 7),
    LEVEL_BASE + LEVEL_STEP * ((c >> 3) & 7),
    LEVEL_BASE + LEVEL_STEP * (c & 7),
  ];
}

function nearestLevel(v: number): { level: number; error: number } {
  const level = Math.min(LEVELS - 1, Math.max(0, Math.round((v - LEVEL_BASE) / LEVEL_STEP)));
  return { level, error: Math.abs(v - (LEVEL_BASE + LEVEL_STEP * level)) };
}

/** Decodes a counter from a colour; null when any channel is too far from a level to be trusted. */
export function rgbToCounter(rgb: Rgb, maxError = LEVEL_STEP / 2 - 2): number | null {
  const r = nearestLevel(rgb[0]);
  const g = nearestLevel(rgb[1]);
  const b = nearestLevel(rgb[2]);
  if (Math.max(r.error, g.error, b.error) > maxError) return null;
  return (r.level << 6) | (g.level << 3) | b.level;
}
