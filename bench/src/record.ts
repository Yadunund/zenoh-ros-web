// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { MachineInfo, Versions } from "./machine.js";
import type { SeriesSummaries } from "./sampler.js";
import type { Summary } from "./stats.js";

/**
 * In-page stages. `callback`, `decoded`, `drawn` and the `wire-*` and `reassembled` stages are times
 * since publish; `screen` is measured from outside. The `rx-*` stages are durations between two
 * receive stages of the same sample: first to last link message (`rx-span`), last link message to
 * ready for delivery (`rx-assembly`), ready for delivery to the page callback (`rx-dispatch`), and the
 * callback to the end of decoding (`rx-codec`).
 */
export type Stage = "wire-first" | "wire-last" | "reassembled" | "rx-span" | "rx-assembly" | "rx-dispatch" | "rx-codec" | "callback" | "decoded" | "drawn" | "screen";

export interface StreamSpec {
  topic: string;
  type: "joint_state" | "pointcloud" | "image";
  rateHz: number;
  messageBytes: number;
}

export interface StreamCounts {
  published: number;
  /** Messages the observer saw (page callbacks, or distinct frame counters on screen). */
  observed: number;
  /** Published messages inside the observed window that were not observed. */
  dropped: number;
}

export interface CalibrationResult {
  method: string;
  samples: number;
  /** Screencast frame timestamp minus the page's draw time, in milliseconds. */
  offsetMs: Summary;
  /** Spread of the offset (p99 minus p50), in milliseconds. */
  spreadMs: number | null;
  frameIntervalMs: Summary;
  framesPerSecond: number;
  /** Receive time at the harness minus the frame's metadata timestamp, in milliseconds. */
  receiveDelayMs: Summary;
  withinOneFrame: boolean;
  note: string;
}

export interface ScreenStats {
  framesCaptured: number;
  framesPerSecond: number;
  frameIntervalMs: Summary;
  distinctCountersSeen: number;
  unmatchedCounters: number;
}

export interface RunRecord {
  schema: 1;
  scenario: string;
  arm: string;
  variant: string | null;
  startedAt: string;
  durationS: number;
  warmupS: number;
  streams: StreamSpec[];
  latency: Record<string, Partial<Record<Stage, Summary>>>;
  counts: Record<string, StreamCounts>;
  resources: SeriesSummaries;
  screen: ScreenStats | null;
  calibration: CalibrationResult | null;
  machine: MachineInfo;
  browser: { version: string; renderer: string; software: boolean };
  versions: Versions;
  load: { before: number[]; after: number[] };
  library: { commit: string; dirty: boolean };
  armParameters: Record<string, unknown>;
  warnings: string[];
}

export type RunRecordInput = Omit<RunRecord, "schema">;

export function buildRecord(input: RunRecordInput): RunRecord {
  return { schema: 1, ...input };
}

export function toJsonl(record: RunRecord): string {
  return JSON.stringify(record) + "\n";
}

export function parseJsonl(text: string): RunRecord[] {
  return text
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as RunRecord);
}
