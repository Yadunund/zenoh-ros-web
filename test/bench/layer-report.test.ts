// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { expect, test } from "vitest";
import { instrumentationTable, layerOverheadReport, microTable, newestPerKey, receivePathTable, selectLayerRuns, waterfallTable } from "../../bench/src/layer-report.js";
import { isLayerRecord, type LayerRecord, type LayerRow } from "../../bench/src/layer-record.js";
import { buildRecord, type RunRecord, type Stage } from "../../bench/src/record.js";
import { summarize } from "../../bench/src/stats.js";

function run(arm: string, variant: string | null, startedAt: string, stagesMs: Partial<Record<Stage, number>>, topic = "bench/joint_states"): RunRecord {
  const latency: RunRecord["latency"] = { [topic]: {} };
  for (const [stage, ms] of Object.entries(stagesMs)) (latency[topic] as Record<string, unknown>)[stage] = summarize([ms, ms, ms]);
  return buildRecord({
    scenario: "transport-latency",
    arm,
    variant,
    startedAt,
    durationS: 1,
    warmupS: 1,
    streams: [{ topic, type: "joint_state", rateHz: 100, messageBytes: 260 }],
    latency,
    counts: {},
    resources: { rssMb: {}, cpuPercent: {}, jsHeapMb: { n: 0, start: null, end: null, max: null, mean: null, slopePerMin: null } },
    screen: null,
    calibration: null,
    machine: { cpuModel: "cpu", cores: 1, ramGb: 1, gpu: "g", kernel: "k" } as RunRecord["machine"],
    browser: { version: "1", renderer: "r", software: false },
    versions: {} as RunRecord["versions"],
    load: { before: [0.5, 0.5, 0.5], after: [0.5, 0.5, 0.5] },
    library: { commit: "abc", dirty: false },
    armParameters: { page: { crossOriginIsolated: true, timerResolutionUs: 5, clockReadNs: 40 } },
    warnings: [],
  });
}

function row(layer: LayerRow["layer"], op: string, payload: string, p50: number): LayerRow {
  return { id: `${layer}/${op}/${payload}`, layer, op, payload, bytes: 100, batch: 1, batches: 1, nsP50: p50, nsP99: p50 * 2, nsMean: p50, allocBytesPerMsg: 10, detail: {}, error: null };
}

function layerRecord(runId: string, scale: number): LayerRecord {
  const p = "bench_joint_state";
  return {
    schema: 1,
    kind: "layer",
    scenario: "layer-overhead",
    runId,
    startedAt: runId,
    budgetMs: 1000,
    rows: [
      row("transport", "receive to Sample", p, 1000 * scale),
      row("transport", "receive to Sample, timing on", p, 1100 * scale),
      row("ros", "dispatch, volatile", p, 300 * scale),
      row("ros", "dispatch, transient local", p, 500 * scale),
      row("ros", "dispatch, volatile, timing transport", p, 310 * scale),
      row("codec", "decode", p, 2700 * scale),
      row("instrument", "performance.now() read", "-", 40),
    ],
    fixed: { attachmentBytes: 33, push: [], tokens: [] },
    bundles: { ros: { files: [{ file: "ros.js", rawBytes: 10, gzipBytes: 5 }], rawBytes: 10, gzipBytes: 5 } },
    page: { crossOriginIsolated: true, timerResolutionUs: 5, clockReadNs: 40 },
    machine: { cpuModel: "cpu", cores: 1, ramGb: 1, gpu: "g", kernel: "k" } as LayerRecord["machine"],
    browser: { version: "1" },
    library: { commit: "abcdef123", dirty: false },
    load: { before: [1, 1, 1], after: [1, 1, 1] },
    warnings: [],
  };
}

test("the waterfall prints each layer's p50 and p99 in microseconds, one row per run", () => {
  const records = [
    run("zenoh", "ros", "2026-01-01", { "rx-span": 0, "rx-assembly": 0.03, "rx-dispatch": 0.005, "rx-codec": 0.02 }),
    run("zenoh", "ros", "2026-01-02", { "rx-span": 0, "rx-assembly": 0.04, "rx-dispatch": 0.01, "rx-codec": 0.03 }),
  ];
  const out = waterfallTable(records).split("\n");
  expect(out[0]).toContain("ros layer p50 us");
  expect(out[2]).toMatch(/zenoh\[ros\]\s+joint_states\s+1\s+0\.0\s+0\.0\s+30\.0\s+30\.0\s+5\.0\s+5\.0\s+20\.0\s+20\.0/);
  expect(out[3]).toMatch(/zenoh\[ros\]\s+joint_states\s+2\s+0\.0\s+0\.0\s+40\.0/);
});

test("only the newest runs of each arm and stream are kept", () => {
  const records = ["2026-01-01", "2026-01-02", "2026-01-03"].map((d) => run("zenoh", "ros", d, { "rx-codec": 1 }));
  expect(newestPerKey(records, 2).map((r) => r.startedAt)).toEqual(["2026-01-02", "2026-01-03"]);
  expect(newestPerKey(records, null)).toHaveLength(3);
  const other = run("zenoh", "ros", "2026-01-04", { "rx-codec": 1 }, "bench/image");
  expect(newestPerKey([...records, other], 1).map((r) => r.startedAt)).toEqual(["2026-01-03", "2026-01-04"]);
});

test("the receive path sums the layers' p50 and gives the ros layer's share", () => {
  const out = receivePathTable([layerRecord("a", 1)]);
  expect(out).toMatch(/bench_joint_state\s+volatile\s+1\s+1000\s+300\s+2700\s+4000\s+7\.50/);
  expect(out).toMatch(/transient local\s+1\s+1000\s+500\s+2700\s+4200\s+11\.90/);
});

test("the instrumentation table is the difference of the same case with and without it", () => {
  const out = instrumentationTable([layerRecord("a", 1)]);
  expect(out).toMatch(/session timing on, JointState\s+1\s+1000\s+1100\s+100/);
  expect(out).toMatch(/timing transport, JointState\s+1\s+300\s+310\s+10/);
  expect(out).toMatch(/performance\.now\(\) read\s+1\s+-\s+40/);
});

test("the microbenchmark table lists layers in path order with run numbers", () => {
  const out = microTable([layerRecord("a", 1), layerRecord("b", 2)]).split("\n");
  const layers = out.slice(2).map((l) => l.split(/\s+/)[0]);
  expect(layers.slice(0, 2)).toEqual(["transport", "transport"]);
  expect(layers.at(-1)).toBe("instrument");
  expect(out.join("\n")).toMatch(/dispatch, volatile\s+bench_joint_state\s+100\s+2\s+600\s+1200/);
});

test("the layer runs selected are the newest two invocations unless all are asked for", () => {
  const recs = [layerRecord("a", 1), layerRecord("b", 1), layerRecord("c", 1)];
  expect(selectLayerRuns(recs, 2).map((r) => r.runId)).toEqual(["b", "c"]);
  expect(selectLayerRuns(recs, null)).toHaveLength(3);
});

test("the section has the waterfall, the microbenchmark, fixed costs and bundles, and names the timer", () => {
  const out = layerOverheadReport([run("foxglove", null, "2026-01-01", { "rx-dispatch": 0.1, "rx-codec": 0.2 })], [layerRecord("a", 1)], false);
  for (const heading of ["live waterfall", "microbenchmark", "receive path", "instrumentation cost", "fixed costs of the ros layer", "bundle size per layer"]) expect(out).toContain(heading);
  expect(out).toContain("Timer, foxglove: resolution 5.0 us, cross-origin isolated yes");
  expect(layerOverheadReport([], [], false)).toBe("");
});

test("layer records are told apart from the other records by their kind", () => {
  expect(isLayerRecord(layerRecord("a", 1))).toBe(true);
  expect(isLayerRecord({ kind: "codec" })).toBe(false);
  expect(isLayerRecord(null)).toBe(false);
});
