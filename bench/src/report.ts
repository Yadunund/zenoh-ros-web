// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { BundleSize } from "./bundle.js";
import type { RunRecord } from "./record.js";
import type { Summary } from "./stats.js";

function fmt(v: number | null | undefined, digits = 1): string {
  return v === null || v === undefined ? "-" : v.toFixed(digits);
}

function table(header: string[], rows: string[][]): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]): string => cells.map((c, i) => c.padEnd(widths[i] as number)).join("  ").trimEnd();
  return [line(header), line(widths.map((w) => "-".repeat(w))), ...rows.map(line)].join("\n");
}

function stat(s: Summary | undefined): string[] {
  return [fmt(s?.p50), fmt(s?.p95), fmt(s?.p99), String(s?.n ?? 0)];
}

/** Latency table: one row per scenario, arm, topic and stage (milliseconds). */
export function latencyTable(records: readonly RunRecord[]): string {
  const rows: string[][] = [];
  for (const r of records) {
    for (const [topic, stages] of Object.entries(r.latency)) {
      for (const [stage, s] of Object.entries(stages)) {
        const c = r.counts[stage === "screen" ? `${topic}#screen` : topic];
        rows.push([
          r.scenario,
          r.arm + (r.variant ? `[${r.variant}]` : ""),
          topic,
          stage,
          ...stat(s),
          String(c?.dropped ?? "-"),
          r.browser.renderer.includes("SwiftShader") || r.browser.software ? "software" : "gpu",
        ]);
      }
    }
  }
  return table(["scenario", "arm", "topic", "stage", "p50 ms", "p95 ms", "p99 ms", "n", "drops", "render"], rows);
}

/** Resource table: resident set per process group and the page heap, per run. */
export function resourceTable(records: readonly RunRecord[]): string {
  const rows: string[][] = [];
  for (const r of records) {
    const label = r.arm + (r.variant ? `[${r.variant}]` : "");
    const add = (name: string, rss: { start: number | null; end: number | null; max: number | null; slopePerMin: number | null; n: number }, cpu: number | null): void => {
      rows.push([r.scenario, label, r.streams.map((x) => x.topic.replace("bench/", "")).join("+"), name, fmt(rss.start), fmt(rss.end), fmt(rss.max), fmt(rss.slopePerMin, 2), fmt(cpu), String(rss.n)]);
    };
    for (const [group, s] of Object.entries(r.resources.rssMb)) {
      add(group, s, r.resources.cpuPercent[group]?.mean ?? null);
    }
    if (r.resources.jsHeapMb.n > 0) add("page JS heap", r.resources.jsHeapMb, null);
  }
  return table(["scenario", "arm", "streams", "group", "start MB", "end MB", "max MB", "MB/min", "cpu% mean", "n"], rows);
}

export function calibrationTable(records: readonly RunRecord[]): string {
  const rows: string[][] = [];
  for (const r of records) {
    const c = r.calibration;
    if (!c) continue;
    rows.push([
      r.scenario,
      r.arm,
      fmt(c.offsetMs.p50),
      fmt(c.offsetMs.p95),
      fmt(c.offsetMs.p99),
      fmt(c.spreadMs),
      fmt(c.frameIntervalMs.p50),
      fmt(c.framesPerSecond),
      String(c.samples),
      c.withinOneFrame ? "yes" : "NO",
    ]);
  }
  return table(
    ["scenario", "arm", "offset p50", "p95", "p99", "spread", "frame ms", "fps", "n", "<=1 frame"],
    rows,
  );
}

export function screenTable(records: readonly RunRecord[]): string {
  const rows: string[][] = [];
  for (const r of records) {
    if (!r.screen) continue;
    const c = r.counts["bench/image#screen"];
    rows.push([
      r.scenario,
      r.arm + (r.variant ? `[${r.variant}]` : ""),
      String(r.screen.framesCaptured),
      fmt(r.screen.framesPerSecond),
      fmt(r.screen.frameIntervalMs.p50),
      fmt(r.screen.frameIntervalMs.p99),
      String(c?.published ?? "-"),
      String(c?.observed ?? "-"),
    ]);
  }
  return table(["scenario", "arm", "frames", "fps", "interval p50", "interval p99", "published", "seen"], rows);
}

/** Transport bundle sizes (bytes) of the runs that record them. */
export function bundleTable(records: readonly RunRecord[]): string {
  const rows: string[][] = [];
  const seen = new Set<string>();
  for (const r of records) {
    const b = r.armParameters["bundle"] as BundleSize | null | undefined;
    const label = r.arm + (r.variant ? `[${r.variant}]` : "");
    if (!b || seen.has(label)) continue;
    seen.add(label);
    for (const f of b.files) rows.push([label, f.file, String(f.rawBytes), String(f.gzipBytes)]);
    rows.push([label, "total", String(b.rawBytes), String(b.gzipBytes)]);
  }
  return table(["arm", "file", "raw bytes", "gzip bytes"], rows);
}


export function latestPerKey(records: RunRecord[]): RunRecord[] {
  const byKey = new Map<string, RunRecord>();
  for (const r of records) {
    const key = [r.scenario, r.arm, r.variant ?? "", r.streams.map((s) => s.topic).join("+")].join("|");
    const prev = byKey.get(key);
    if (!prev || prev.startedAt <= r.startedAt) byKey.set(key, r);
  }
  return [...byKey.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

export function formatReport(records: readonly RunRecord[]): string {
  const parts: string[] = [];
  const lat = records.filter((r) => Object.keys(r.latency).length > 0);
  if (lat.length) parts.push("Latency (milliseconds, publish time to stage)\n" + latencyTable(lat));
  const withCal = records.filter((r) => r.calibration);
  if (withCal.length) parts.push("Screen-frame method calibration (milliseconds)\n" + calibrationTable(withCal));
  const withScreen = records.filter((r) => r.screen);
  if (withScreen.length) parts.push("Screencast frames\n" + screenTable(withScreen));
  if (records.some((r) => r.armParameters["bundle"])) parts.push("Transport bundle sizes\n" + bundleTable(records));
  if (records.length) parts.push("Resources (resident set in MB, CPU in percent of one core)\n" + resourceTable(records));
  const first = records[0];
  if (first) {
    const renderers = [...new Set(records.map((r) => r.browser.renderer))];
    parts.push(
      [
        `Renderer: ${renderers.join(" | ")}`,
        `Browser: ${[...new Set(records.map((r) => r.browser.version))].join(", ")}`,
        `Machine: ${first.machine.cpuModel}, ${first.machine.cores} cores, ${first.machine.ramGb} GB, ${first.machine.gpu}`,
        `Runs: ${records.length}`,
      ].join("\n"),
    );
  }
  return parts.join("\n\n");
}
