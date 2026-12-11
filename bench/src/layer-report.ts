// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The "Per-layer overhead" report: the live stage waterfall of transport-latency, the per-layer
// microbenchmark of layer-overhead, the fixed costs of the ros layer and the bundle size per layer.

import type { LayerRecord, LayerRow } from "./layer-record.js";
import type { RunRecord } from "./record.js";
import type { Summary } from "./stats.js";
import type { PageInfo } from "../pages/common.js";

function table(header: string[], rows: string[][]): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]): string => cells.map((c, i) => c.padEnd(widths[i] as number)).join("  ").trimEnd();
  return [line(header), line(widths.map((w) => "-".repeat(w))), ...rows.map(line)].join("\n");
}

const fmt = (v: number | null | undefined, digits: number): string => (v === null || v === undefined ? "-" : v.toFixed(digits));

/** Microseconds from a summary in milliseconds. */
function us(s: Summary | undefined, pick: "p50" | "p99"): string {
  const v = s?.[pick];
  return v === null || v === undefined ? "-" : (v * 1000).toFixed(1);
}

/** Waterfall stages in the order a sample passes them: name in the table and the record's stage. */
export const WATERFALL = [
  ["wire span", "rx-span"],
  ["transport receive", "rx-assembly"],
  ["ros layer", "rx-dispatch"],
  ["codec", "rx-codec"],
] as const;

/** The newest `runs` records of every (scenario, arm, variant, topics) key, oldest first. */
export function newestPerKey(records: readonly RunRecord[], runs: number | null): RunRecord[] {
  const groups = new Map<string, RunRecord[]>();
  for (const r of records) {
    const key = [r.scenario, r.arm, r.variant ?? "", r.streams.map((s) => s.topic).join("+")].join("|");
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out: RunRecord[] = [];
  for (const g of groups.values()) {
    const sorted = g.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    out.push(...(runs === null ? sorted : sorted.slice(-runs)));
  }
  return out.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

const armLabel = (r: RunRecord): string => r.arm + (r.variant ? `[${r.variant}]` : "");

/** Live waterfall: per arm and stream, p50 and p99 in microseconds of each layer's share of a sample's time since its last link message. */
export function waterfallTable(records: readonly RunRecord[]): string {
  const rows: string[][] = [];
  const counter = new Map<string, number>();
  for (const r of records) {
    for (const [topic, stages] of Object.entries(r.latency)) {
      if (!WATERFALL.some(([, stage]) => stages[stage]?.n)) continue;
      const key = `${armLabel(r)}|${topic}`;
      const run = (counter.get(key) ?? 0) + 1;
      counter.set(key, run);
      const cells = WATERFALL.flatMap(([, stage]) => [us(stages[stage], "p50"), us(stages[stage], "p99")]);
      rows.push([armLabel(r), topic.replace("bench/", ""), String(run), ...cells, String(stages["rx-codec"]?.n ?? stages["rx-dispatch"]?.n ?? 0), r.load.before.map((l) => l.toFixed(2)).join("/")]);
    }
  }
  rows.sort((a, b) => (a[1] as string).localeCompare(b[1] as string) || (a[0] as string).localeCompare(b[0] as string) || Number(a[2]) - Number(b[2]));
  return table(["arm", "stream", "run", ...WATERFALL.flatMap(([name]) => [`${name} p50 us`, "p99"]), "n", "load before"], rows);
}

/** The timer each in-page run could resolve, from the page's own measurement. */
export function timerLines(records: readonly RunRecord[], layers: readonly LayerRecord[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const line = (label: string, p: PageInfo): void => {
    const key = `${label}|${p.timerResolutionUs.toFixed(1)}|${p.crossOriginIsolated}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(`Timer, ${label}: resolution ${p.timerResolutionUs.toFixed(1)} us, cross-origin isolated ${p.crossOriginIsolated ? "yes" : "no"}, one performance.now() read about ${p.clockReadNs.toFixed(0)} ns`);
  };
  for (const r of records) {
    const p = r.armParameters["page"] as PageInfo | undefined;
    if (p) line(armLabel(r), p);
  }
  for (const l of layers) line("layer-overhead page", l.page);
  return out;
}

function fmtNs(ns: number): string {
  return ns.toFixed(0);
}

/** Run number of a layer record among the selected ones: 1 is the oldest. */
function layerRuns(records: readonly LayerRecord[]): Map<string, number> {
  const ids = [...new Set(records.map((r) => r.runId))].sort();
  return new Map(ids.map((id, i) => [id, i + 1]));
}

/** The records of the newest `runs` invocations (all when null). */
export function selectLayerRuns(records: readonly LayerRecord[], runs: number | null): LayerRecord[] {
  const ids = [...new Set(records.map((r) => r.runId))].sort();
  const keep = new Set(runs === null ? ids : ids.slice(-runs));
  return records.filter((r) => keep.has(r.runId));
}

const LAYER_ORDER = ["transport", "ros", "codec", "instrument"];

export function microTable(records: readonly LayerRecord[]): string {
  const nums = layerRuns(records);
  const rows: { key: string[]; cells: string[] }[] = [];
  for (const rec of records) {
    for (const r of rec.rows) {
      rows.push({
        key: [String(LAYER_ORDER.indexOf(r.layer)), r.op, r.payload, String(nums.get(rec.runId))],
        cells: [
          r.layer,
          r.op,
          r.payload,
          r.bytes ? String(r.bytes) : "-",
          String(nums.get(rec.runId)),
          r.error ? "ERROR" : fmtNs(r.nsP50),
          r.error ? r.error.slice(0, 50) : fmtNs(r.nsP99),
          r.allocBytesPerMsg === null ? "-" : String(Math.round(r.allocBytesPerMsg)),
          detailText(r),
        ],
      });
    }
  }
  rows.sort((a, b) => a.key.join("\u0000").localeCompare(b.key.join("\u0000"), undefined, { numeric: true }));
  return table(["layer", "op", "payload", "bytes", "run", "p50 ns/msg", "p99", "alloc B/msg", "detail"], rows.map((r) => r.cells));
}

function detailText(r: LayerRow): string {
  const d = r.detail;
  const parts: string[] = [];
  if (typeof d["linkMessages"] === "number") parts.push(`${d["linkMessages"]} link msg`);
  if (d["realigned"] === true) parts.push("payload realigned");
  return parts.join(", ");
}

const find = (rows: readonly LayerRow[], layer: string, op: string, payload: string): LayerRow | undefined => rows.find((r) => r.layer === layer && r.op === op && r.payload === payload && !r.error);

/** The receive path of one message through the three layers, as the sum of the layers' p50 and the ros layer's share. */
export function receivePathTable(records: readonly LayerRecord[]): string {
  const nums = layerRuns(records);
  const rows: string[][] = [];
  for (const payload of ["bench_joint_state", "bench_point_cloud2_1mb", "bench_image_640x480"]) {
    for (const rec of records) {
      const t = find(rec.rows, "transport", "receive to Sample", payload);
      const codec = find(rec.rows, "codec", "decode", payload);
      for (const [label, op] of [
        ["volatile", "dispatch, volatile"],
        ["transient local", "dispatch, transient local"],
      ] as const) {
        const ros = find(rec.rows, "ros", op, payload);
        if (!t || !ros || !codec) continue;
        const total = t.nsP50 + ros.nsP50 + codec.nsP50;
        rows.push([payload, label, String(nums.get(rec.runId)), fmtNs(t.nsP50), fmtNs(ros.nsP50), fmtNs(codec.nsP50), fmtNs(total), fmt((100 * ros.nsP50) / total, 2)]);
      }
    }
  }
  return table(["payload", "ros qos", "run", "transport ns", "ros ns", "codec ns", "sum ns", "ros share %"], rows);
}

/** What the instrumentation costs per message: the same case with and without it, and the clock reads themselves. */
export function instrumentationTable(records: readonly LayerRecord[]): string {
  const nums = layerRuns(records);
  const rows: string[][] = [];
  for (const rec of records) {
    const run = String(nums.get(rec.runId));
    const pairs: [string, LayerRow | undefined, LayerRow | undefined][] = [
      ["session timing on, JointState", find(rec.rows, "transport", "receive to Sample", "bench_joint_state"), find(rec.rows, "transport", "receive to Sample, timing on", "bench_joint_state")],
      ["session timing on, PointCloud2", find(rec.rows, "transport", "receive to Sample", "bench_point_cloud2_1mb"), find(rec.rows, "transport", "receive to Sample, timing on", "bench_point_cloud2_1mb")],
      ["timing transport, JointState", find(rec.rows, "ros", "dispatch, volatile", "bench_joint_state"), find(rec.rows, "ros", "dispatch, volatile, timing transport", "bench_joint_state")],
      ["timing transport, PointCloud2", find(rec.rows, "ros", "dispatch, volatile", "bench_point_cloud2_1mb"), find(rec.rows, "ros", "dispatch, volatile, timing transport", "bench_point_cloud2_1mb")],
    ];
    for (const [label, off, on] of pairs) if (off && on) rows.push([label, run, fmtNs(off.nsP50), fmtNs(on.nsP50), (on.nsP50 - off.nsP50).toFixed(0)]);
    for (const r of rec.rows.filter((x) => x.layer === "instrument" && !x.error)) rows.push([r.op, run, "-", fmtNs(r.nsP50), "-"]);
  }
  return table(["instrumentation", "run", "without ns/msg", "with ns/msg", "difference ns"], rows);
}

export function fixedCostTable(rec: LayerRecord): string {
  const push = table(
    ["payload", "payload B", "key expression B", "push B, no attachment", "push B, attachment", "attachment adds B", "push B, key by id, attachment"],
    rec.fixed.push.map((p) => [p.payload, String(p.payloadBytes), String(p.keyexprBytes), String(p.withoutAttachment), String(p.withAttachment), String(p.withAttachment - p.withoutAttachment), String(p.mappedKeyWithAttachment)]),
  );
  const tokens = table(
    ["entity", "liveliness tokens", "token key B", "token declare message B", "subscribers declared"],
    rec.fixed.tokens.map((t) => [t.entity, String(t.tokens.length), t.tokens.map((k) => k.keyBytes).join("+") || "-", t.tokens.map((k) => k.declareBytes).join("+") || "-", String(t.subscribers)]),
  );
  return `Attachment: ${rec.fixed.attachmentBytes} bytes per sample\n${push}\n\n${tokens}`;
}

export function layerBundleTable(rec: LayerRecord): string {
  return table(
    ["layer", "files", "raw bytes", "gzip bytes"],
    Object.entries(rec.bundles).map(([layer, b]) => [layer, b.files.map((f) => f.file).join(", "), String(b.rawBytes), String(b.gzipBytes)]),
  );
}

/** The whole "Per-layer overhead" section. `latency` holds the transport-latency records of the foxglove and zenoh[ros] arms. */
export function layerOverheadReport(latency: readonly RunRecord[], layers: readonly LayerRecord[], all: boolean): string {
  const live = newestPerKey(
    latency.filter((r) => r.scenario === "transport-latency" && ((r.arm === "zenoh" && (r.variant === "ros" || r.variant === "ros-shm")) || r.arm === "foxglove") && Object.keys(r.latency).length > 0),
    all ? null : 2,
  );
  const micro = selectLayerRuns(layers, all ? null : 2);
  const parts: string[] = [];
  if (live.length) {
    parts.push(
      "Per-layer overhead, live waterfall (microseconds per sample, from the last link message to the end of decoding; run = invocation order)\n" +
        waterfallTable(live) +
        "\n" +
        timerLines(live, []).join("\n"),
    );
  }
  if (micro.length) {
    parts.push("Per-layer overhead, microbenchmark (nanoseconds per message, each layer alone; run = invocation order)\n" + microTable(micro));
    parts.push("Per-layer overhead, receive path (sum of the layers' p50)\n" + receivePathTable(micro));
    parts.push("Per-layer overhead, instrumentation cost\n" + instrumentationTable(micro) + "\n" + timerLines([], micro).join("\n"));
    const newest = micro[micro.length - 1] as LayerRecord;
    parts.push("Per-layer overhead, fixed costs of the ros layer\n" + fixedCostTable(newest));
    parts.push("Per-layer overhead, bundle size per layer (minified ES module, bytes)\n" + layerBundleTable(newest));
    parts.push(`Layer microbenchmark: ${newest.browser.version}, load before ${newest.load.before.map((l) => l.toFixed(2)).join("/")}, library ${newest.library.commit.slice(0, 8)}${newest.library.dirty ? " (dirty)" : ""}`);
  }
  return parts.join("\n\n");
}
