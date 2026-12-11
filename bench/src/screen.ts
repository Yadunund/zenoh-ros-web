// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Screen-frame latency: decode a counter from every screencast frame, find when each counter first
// appeared, and pair it with the publisher's log.

import { frameCounter, type RawFrame } from "./browser.js";
import { firstSeen, matchPublished, type Matched, type Published } from "./frames.js";
import { summarize } from "./stats.js";
import type { CalibrationResult } from "./record.js";

export interface ScreenAnalysis {
  matched: Matched[];
  unmatched: number;
  framesCaptured: number;
  framesPerSecond: number;
  distinctSeen: number;
  frameIntervalsMs: number[];
  receiveDelaysMs: number[];
}

export function analyzeFrames(frames: readonly RawFrame[], published: readonly Published[], maxAgeMs = 3000): ScreenAnalysis {
  const decoded = frames.map((f) => ({ tMs: f.tsMs, counter: frameCounter(f.data) }));
  const seen = firstSeen(decoded);
  const { matched, unmatched } = matchPublished(seen, published, maxAgeMs);
  const intervals: number[] = [];
  for (let i = 1; i < frames.length; i++) intervals.push((frames[i] as RawFrame).tsMs - (frames[i - 1] as RawFrame).tsMs);
  const span = frames.length > 1 ? ((frames[frames.length - 1] as RawFrame).tsMs - (frames[0] as RawFrame).tsMs) / 1000 : 0;
  return {
    matched,
    unmatched,
    framesCaptured: frames.length,
    framesPerSecond: span > 0 ? (frames.length - 1) / span : 0,
    distinctSeen: seen.length,
    frameIntervalsMs: intervals,
    receiveDelaysMs: frames.map((f) => f.recvMs - f.tsMs),
  };
}

const ONE_FRAME_MS = 1000 / 60;

export function calibrationResult(a: ScreenAnalysis): CalibrationResult {
  const offsets = summarize(a.matched.map((m) => m.latencyMs));
  const receive = summarize(a.receiveDelaysMs);
  const spread = offsets.p99 !== null && offsets.p50 !== null ? offsets.p99 - offsets.p50 : null;
  return {
    method: "Page.startScreencast frame metadata timestamp minus page draw time (performance.timeOrigin + performance.now() right after a timer-driven canvas fillRect)",
    samples: a.matched.length,
    offsetMs: offsets,
    spreadMs: spread,
    frameIntervalMs: summarize(a.frameIntervalsMs),
    framesPerSecond: a.framesPerSecond,
    receiveDelayMs: receive,
    withinOneFrame: spread !== null && spread <= ONE_FRAME_MS,
    note: "offset is not subtracted from paint results",
  };
}
