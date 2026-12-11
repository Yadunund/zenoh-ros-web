// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { rgbToCounter, type Rgb } from "./color.js";

export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Mean colour of a region of an RGBA pixel buffer. */
export function meanRgb(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number, r: Region): Rgb {
  const x0 = Math.max(0, Math.floor(r.x));
  const y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(width, Math.floor(r.x + r.w));
  const y1 = Math.min(height, Math.floor(r.y + r.h));
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      sr += rgba[i] as number;
      sg += rgba[i + 1] as number;
      sb += rgba[i + 2] as number;
      n++;
    }
  }
  if (n === 0) return [0, 0, 0];
  return [sr / n, sg / n, sb / n];
}

/** The region sampled in every frame: a square at the centre of the frame. */
export function centreRegion(width: number, height: number, size = 32): Region {
  return { x: width / 2 - size / 2, y: height / 2 - size / 2, w: size, h: size };
}

export interface DecodedFrame {
  tMs: number;
  counter: number | null;
}

export interface Seen {
  counter: number;
  tMs: number;
}

/** The first frame of each run of identical counters; frames without a decodable counter are skipped. */
export function firstSeen(frames: readonly DecodedFrame[]): Seen[] {
  const out: Seen[] = [];
  let last: number | null = null;
  for (const f of frames) {
    if (f.counter === null) continue;
    if (f.counter !== last) {
      out.push({ counter: f.counter, tMs: f.tMs });
      last = f.counter;
    }
  }
  return out;
}

export interface Published {
  counter: number;
  seq: number;
  tMs: number;
}

export interface Matched {
  seq: number;
  counter: number;
  publishMs: number;
  seenMs: number;
  latencyMs: number;
}

/**
 * Pairs each first-seen counter with the latest publish of that counter at or before the frame
 * time. A counter is ambiguous across wraps, so a pairing older than maxAgeMs is rejected.
 */
export function matchPublished(seen: readonly Seen[], published: readonly Published[], maxAgeMs: number): {
  matched: Matched[];
  unmatched: number;
} {
  const byCounter = new Map<number, Published[]>();
  for (const p of published) {
    const list = byCounter.get(p.counter);
    if (list) list.push(p);
    else byCounter.set(p.counter, [p]);
  }
  for (const list of byCounter.values()) list.sort((a, b) => a.tMs - b.tMs);
  const matched: Matched[] = [];
  let unmatched = 0;
  for (const s of seen) {
    const list = byCounter.get(s.counter);
    let best: Published | undefined;
    if (list) {
      for (const p of list) {
        if (p.tMs <= s.tMs) best = p;
        else break;
      }
    }
    if (!best || s.tMs - best.tMs > maxAgeMs) {
      unmatched++;
      continue;
    }
    matched.push({
      seq: best.seq,
      counter: s.counter,
      publishMs: best.tMs,
      seenMs: s.tMs,
      latencyMs: s.tMs - best.tMs,
    });
  }
  return { matched, unmatched };
}

export function decodeFrameCounter(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): number | null {
  return rgbToCounter(meanRgb(rgba, width, height, centreRegion(width, height)));
}
