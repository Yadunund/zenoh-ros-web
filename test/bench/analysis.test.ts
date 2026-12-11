// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { expect, test } from "vitest";
import { countDrops, parsePublisherLog, seqsInWindow, stageLatencies } from "../../bench/src/analysis.js";
import { chromiumGroup } from "../../bench/src/sampler.js";
import { bridgeParams } from "../../bench/src/arms/rerun.js";
import { checkCanary } from "../../bench/src/scenarios.js";
import { buildRecord, parseJsonl, toJsonl, type RunRecord } from "../../bench/src/record.js";
import { formatReport, latestPerKey } from "../../bench/src/report.js";
import { summarize } from "../../bench/src/stats.js";

test("publisher log lines parse with nanosecond times kept to microsecond precision", () => {
  const e = parsePublisherLog("bench/image,3,3,1795669412488736088\nbench/image,4,4,1795669412588732485\n");
  expect(e).toHaveLength(2);
  expect(e[0]).toEqual({ topic: "bench/image", seq: 3, counter: 3, tMs: 1795669412488.736 });
  expect(() => parsePublisherLog("garbage")).toThrow();
});

const rows = {
  seq: [0, 1, 2, 4],
  stampMs: [1000, 1100, 1200, 1400],
  callbackMs: [1001, 1103, 1205, 1410],
  decodedMs: [1002, 1104, 1206, 1411],
  drawnMs: [1003, 1105, 1207, 1412],
};

test("stage latencies are stage time minus stamp, inside the window only", () => {
  const lat = stageLatencies(rows, { fromMs: 1050, toMs: 1300 }, ["callback", "drawn"]);
  expect(lat.callback).toEqual([3, 5]);
  expect(lat.drawn).toEqual([5, 7]);
  expect(lat.decoded).toBeUndefined();
});

test("receive stages are durations between two stages of one sample", () => {
  const r = {
    ...rows,
    wireFirstMs: [1000.5, 1100.5, 1200.5, 1400.5],
    wireLastMs: [1001, 1101, 1201, 1401],
    reassembledMs: [1001.25, 1101.25, 1201.25, 1401.25],
  };
  const lat = stageLatencies(r, { fromMs: 1050, toMs: 1300 }, ["rx-span", "rx-assembly", "rx-dispatch", "rx-codec"]);
  expect(lat["rx-span"]).toEqual([0.5, 0.5]);
  expect(lat["rx-assembly"]).toEqual([0.25, 0.25]);
  expect(lat["rx-dispatch"]?.map((v) => Math.round(v * 100) / 100)).toEqual([1.75, 3.75]);
  expect(lat["rx-codec"]).toEqual([1, 1]);
});

test("drops are published messages in the window that were not observed", () => {
  const published = [0, 1, 2, 3, 4].map((seq) => ({ topic: "t", seq, counter: seq, tMs: 1000 + seq * 100 }));
  const win = { fromMs: 1000, toMs: 1400 };
  expect(countDrops(published, seqsInWindow(rows, win), win)).toEqual({ published: 5, observed: 4, dropped: 1 });
});

test("Chromium processes are grouped by their --type", () => {
  expect(chromiumGroup("chrome --headless")).toBe("chromium-browser");
  expect(chromiumGroup("chrome --type=gpu-process --x")).toBe("chromium-gpu");
  expect(chromiumGroup("chrome --type=renderer")).toBe("chromium-renderer");
  expect(chromiumGroup("chrome --type=zygote")).toBe("chromium-other");
});

test("bridge parameters list only the configured streams and leave other defaults alone", () => {
  const p = bridgeParams(1234, new Set(["bench/image"]), "/x/paint.rbl");
  expect(p).toContain("grpc_port: 1234");
  expect(p).toContain('image_topics: ["/bench/image"]');
  expect(p).not.toContain("joint_states");
  expect(p).not.toContain("server_memory_limit");
  expect(p).not.toContain("image_rate_hz");
  expect(bridgeParams(1, new Set(["bench/pointcloud", "bench/joint_states"]), "b")).toContain("spatial_topics");
});

function record(partial: Partial<RunRecord> = {}): RunRecord {
  const summary = (v: number[]) => summarize(v);
  return buildRecord({
    scenario: "canary",
    arm: "sse",
    variant: null,
    startedAt: "2026-01-01T00:00:00.000Z",
    durationS: 10,
    warmupS: 3,
    streams: [{ topic: "bench/image", type: "image", rateHz: 31, messageBytes: 921600 }],
    latency: { "bench/image": { callback: summary([10, 11, 12]), screen: summary([30, 40, 50]) } },
    counts: { "bench/image": { published: 3, observed: 3, dropped: 0 }, "bench/image#screen": { published: 3, observed: 3, dropped: 0 } },
    resources: {
      rssMb: { router: { n: 2, start: 10, end: 11, max: 11, mean: 10.5, slopePerMin: 60 } },
      cpuPercent: { router: { n: 2, start: 1, end: 3, max: 3, mean: 2, slopePerMin: 0 } },
      jsHeapMb: { n: 0, start: null, end: null, max: null, mean: null, slopePerMin: null },
    },
    screen: null,
    calibration: null,
    machine: { cpuModel: "cpu", cores: 4, ramGb: 8, gpu: "gpu", gpuDriver: "1", kernel: "k" },
    browser: { version: "1", renderer: "ANGLE NVIDIA", software: false },
    versions: {
      zenohd: "1", zenohPluginRest: "1", libzenohc: "1", rmwZenoh: "1", foxgloveBridge: "1",
      rerunSdk: "1", rerunCli: "1", rerunRosBridgeCommit: "abc", lichtblick: null,
    },
    load: { before: [1, 1, 1], after: [1, 1, 1] },
    library: { commit: "deadbeef", dirty: false },
    armParameters: {},
    warnings: [],
    ...partial,
  });
}

test("records survive a JSONL round trip, one line each", () => {
  const text = toJsonl(record()) + toJsonl(record({ arm: "foxglove" }));
  expect(text.split("\n").filter(Boolean)).toHaveLength(2);
  const back = parseJsonl(text);
  expect(back.map((r) => r.arm)).toEqual(["sse", "foxglove"]);
  expect(back[0]?.schema).toBe(1);
});

test("the report names every stage and the renderer", () => {
  const out = formatReport([record()]);
  expect(out).toContain("callback");
  expect(out).toContain("screen");
  expect(out).toContain("ANGLE NVIDIA");
  expect(out).toContain("router");
});

test("latestPerKey keeps the newest record of each scenario, arm, variant and stream set", () => {
  const a = record({ startedAt: "2026-01-01T00:00:00Z" });
  const b = record({ startedAt: "2026-01-02T00:00:00Z" });
  const c = record({ variant: "delay50", startedAt: "2026-01-01T00:00:00Z" });
  expect(latestPerKey([a, b, c]).map((r) => r.startedAt)).toEqual(["2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z"]);
});

test("the canary check passes when both stages shift by the injected delay and fails otherwise", () => {
  const base = record();
  const shifted = (cb: number, sc: number) =>
    record({ variant: "delay50", latency: { "bench/image": { callback: summarize([cb]), screen: summarize([sc]) } } });
  const b = record({ latency: { "bench/image": { callback: summarize([11]), screen: summarize([38]) } } });
  expect(checkCanary(b, shifted(61, 86), 50).ok).toBe(true);
  expect(checkCanary(b, shifted(61, 60), 50).ok).toBe(false);
  expect(checkCanary(b, shifted(30, 86), 50).ok).toBe(false);
  expect(checkCanary(base, record({ latency: {} }), 50).ok).toBe(false);
});
