// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { Rows } from "../pages/common.js";
import type { Published } from "./frames.js";
import type { Stage, StreamCounts } from "./record.js";

export interface PublishEntry {
  topic: string;
  seq: number;
  counter: number;
  tMs: number;
}

/** Parses the publisher's `topic,seq,counter,time_ns` log. Times become epoch milliseconds. */
export function parsePublisherLog(text: string): PublishEntry[] {
  const out: PublishEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const [topic, seq, counter, ns] = line.split(",");
    if (topic === undefined || seq === undefined || counter === undefined || ns === undefined) {
      throw new Error(`bad publisher log line: ${line}`);
    }
    out.push({
      topic,
      seq: Number(seq),
      counter: Number(counter),
      tMs: Number(BigInt(ns) / 1000n) / 1000,
    });
  }
  return out;
}

export function toPublished(entries: readonly PublishEntry[]): Published[] {
  return entries.map((e) => ({ counter: e.counter, seq: e.seq, tMs: e.tMs }));
}

export interface Window {
  fromMs: number;
  toMs: number;
}

/** Per-stage latencies (stage time minus header.stamp) of the rows stamped inside the window. */
export function stageLatencies(rows: Rows, win: Window, stages: readonly Stage[]): Partial<Record<Stage, number[]>> {
  const out: Partial<Record<Stage, number[]>> = {};
  const column: Record<string, number[]> = {
    callback: rows.callbackMs,
    decoded: rows.decodedMs,
    drawn: rows.drawnMs,
  };
  if (rows.wireFirstMs) column["wire-first"] = rows.wireFirstMs;
  if (rows.wireLastMs) column["wire-last"] = rows.wireLastMs;
  if (rows.reassembledMs) column["reassembled"] = rows.reassembledMs;
  // Durations between two receive stages of one sample.
  const between: Record<string, [number[] | undefined, number[] | undefined]> = {
    "rx-span": [rows.wireFirstMs, rows.wireLastMs],
    "rx-assembly": [rows.wireLastMs, rows.reassembledMs],
    "rx-dispatch": [rows.reassembledMs, rows.callbackMs],
    "rx-codec": [rows.callbackMs, rows.decodedMs],
  };
  for (const stage of stages) out[stage] = [];
  rows.stampMs.forEach((stamp, i) => {
    if (stamp < win.fromMs || stamp > win.toMs) return;
    for (const stage of stages) {
      const span = between[stage];
      if (span) {
        const [from, to] = span;
        if (from && to) (out[stage] as number[]).push((to[i] as number) - (from[i] as number));
        continue;
      }
      const col = column[stage];
      if (col) (out[stage] as number[]).push((col[i] as number) - stamp);
    }
  });
  return out;
}

/** Published messages inside the window that the observer never saw. */
export function countDrops(published: readonly PublishEntry[], observedSeqs: ReadonlySet<number>, win: Window): StreamCounts {
  const inWindow = published.filter((p) => p.tMs >= win.fromMs && p.tMs <= win.toMs);
  const seen = inWindow.filter((p) => observedSeqs.has(p.seq)).length;
  return { published: inWindow.length, observed: seen, dropped: inWindow.length - seen };
}

/** Rows of a stream the page never received a message on. */
export function emptyRows(): Rows {
  return { seq: [], stampMs: [], callbackMs: [], decodedMs: [], drawnMs: [] };
}

export function seqsInWindow(rows: Rows, win: Window): Set<number> {
  const s = new Set<number>();
  rows.stampMs.forEach((stamp, i) => {
    if (stamp >= win.fromMs && stamp <= win.toMs) s.add(rows.seq[i] as number);
  });
  return s;
}
