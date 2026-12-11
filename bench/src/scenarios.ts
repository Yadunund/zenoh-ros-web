// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Scenario definitions: which arms and streams run, and how a run is configured.

import { mkdirSync, appendFileSync } from "node:fs";
import path from "node:path";
import type { Arm, ArmVariant } from "./arm.js";
import { armByName } from "./arms/index.js";
import { RESULTS_DIR } from "./paths.js";
import type { PageServer } from "./pages.js";
import { executeRun } from "./runner.js";
import { toJsonl, type RunRecord, type StreamSpec } from "./record.js";
import { ALL_STREAMS, IMAGE } from "./streams.js";
import { runLayerScenario } from "./layer-bench.js";
import { appendSustained, executeSustained, SUSTAINED_RATES } from "./sustained.js";
import { appendStress, executeStress, STRESS_CASES, stressLine } from "./stress.js";

export interface ScenarioOptions {
  arms: string[] | null;
  durationS: number | null;
  allowSoftware: boolean;
  pages: PageServer;
  /** A scene the scene publisher publishes (`nav2`); `memory-soak` and `sustained-rate` take it, and `paint-latency` publishes it behind the image stream. */
  scene?: string | null;
  /** `sustained-rate`: the rates to run at, Hz. */
  rates?: number[] | null;
  /** `sustained-rate`: seconds a display settles before it is measured. */
  settleS?: number | null;
  /** `sustained-rate`: only the rows of these names (the group a named row belongs to runs whole); `stress`: the cases to run. */
  rows?: string[] | null;
  /** `stress`: record a Chromium trace with the V8 sampling profiler during each window. */
  profile?: boolean;
}

/** An arm with an optional variant, written `arm` or `arm:variant` on the command line. */
export interface ArmSelection {
  arm: Arm;
  variant: ArmVariant | null;
}

export interface Scenario {
  name: string;
  description: string;
  defaultDurationS: number;
  defaultArms: string[];
  // In-page scenarios: no arms, no router, no publisher.
  codec?: boolean;
  run(opts: ScenarioOptions, duration: number, arms: ArmSelection[]): Promise<RunRecord[]>;
}

let runCounter = 0;

function runId(scenario: string, arm: string, tag: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${stamp}-${scenario}-${arm}${tag ? "-" + tag : ""}-${++runCounter}`;
}

export function appendRecord(record: RunRecord): void {
  mkdirSync(RESULTS_DIR, { recursive: true });
  appendFileSync(path.join(RESULTS_DIR, `${record.scenario}.jsonl`), toJsonl(record));
}

function announce(record: RunRecord): void {
  const topics = Object.keys(record.latency).join(", ") || record.streams.map((s) => s.topic).join(", ");
  console.log(`recorded ${record.scenario} ${record.arm}${record.variant ? "[" + record.variant + "]" : ""}: ${topics}`);
}

async function recordRun(rec: RunRecord): Promise<RunRecord> {
  appendRecord(rec);
  announce(rec);
  return rec;
}

const transportLatency: Scenario = {
  name: "transport-latency",
  description: "Publish to in-page callback and decode, per stream",
  defaultDurationS: 30,
  defaultArms: ["sse", "foxglove", "zenoh:ts", "zenoh:ts-token", "zenoh:ros"],
  async run(opts, duration, arms) {
    const out: RunRecord[] = [];
    for (const { arm, variant } of arms) {
      if (!arm.supports.transportLatency) throw new Error(`arm ${arm.name} cannot observe transport latency`);
      for (const stream of ALL_STREAMS) {
        out.push(
          await recordRun(
            await executeRun({
              scenario: "transport-latency",
              arm,
              variant,
              streams: [stream],
              mode: "latency",
              paint: false,
              durationS: duration,
              allowSoftware: opts.allowSoftware,
              requiresGpu: false,
              pages: opts.pages,
              runId: runId("transport-latency", arm.name, stream.type),
            }),
          ),
        );
      }
    }
    return out;
  },
};

const paintLatency: Scenario = {
  name: "paint-latency",
  description: "Publish to first screen frame showing the image, measured by screencast",
  defaultDurationS: 30,
  defaultArms: ["sse", "rerun", "rerun:rate=31", "lichtblick", "viz:main", "viz:worker"],
  async run(opts, duration, arms) {
    const out: RunRecord[] = [];
    for (const { arm, variant } of arms) {
      if (!arm.supports.paintLatency) throw new Error(`arm ${arm.name} cannot be measured for paint latency`);
      if (opts.scene && arm.name !== "viz" && arm.name !== "app") throw new Error(`the scene ${opts.scene} is shown by the viz and app arms only, not ${arm.name}`);
      out.push(
        await recordRun(
          await executeRun({
            scenario: "paint-latency",
            arm,
            variant,
            streams: [IMAGE],
            ...(opts.scene ? { backgroundScene: opts.scene } : {}),
            mode: "latency",
            paint: true,
            durationS: duration,
            allowSoftware: opts.allowSoftware,
            requiresGpu: true,
            pages: opts.pages,
            runId: runId("paint-latency", arm.name, variant?.name ?? ""),
          }),
        ),
      );
    }
    return out;
  },
};

const uiContention: Scenario = {
  name: "ui-contention",
  description: "Publish to first screen frame showing the image while the page's main thread does heavy synthetic work, per viewer mode",
  defaultDurationS: 30,
  defaultArms: ["viz:main", "viz:worker"],
  async run(opts, duration, arms) {
    const out: RunRecord[] = [];
    for (const { arm, variant } of arms) {
      if (!arm.supports.uiContention) throw new Error(`arm ${arm.name} cannot put work on the main thread of its page`);
      out.push(
        await recordRun(
          await executeRun({
            scenario: "ui-contention",
            arm,
            variant,
            streams: [IMAGE],
            mode: "latency",
            paint: true,
            durationS: duration,
            allowSoftware: opts.allowSoftware,
            requiresGpu: true,
            contention: true,
            pages: opts.pages,
            runId: runId("ui-contention", arm.name, variant?.name ?? ""),
          }),
        ),
      );
    }
    return out;
  },
};

const memorySoak: Scenario = {
  name: "memory-soak",
  description: "Resident set of every process and the page JS heap while all three streams run",
  defaultDurationS: 120,
  defaultArms: ["sse", "foxglove", "rerun", "rerun:rate=31", "lichtblick", "viz:main", "viz:worker"],
  async run(opts, duration, arms) {
    const out: RunRecord[] = [];
    for (const { arm, variant } of arms) {
      if (!arm.supports.memorySoak) throw new Error(`arm ${arm.name} does not support memory-soak`);
      if (opts.scene && arm.name !== "viz" && arm.name !== "app") throw new Error(`the scene ${opts.scene} is shown by the viz and app arms only, not ${arm.name}`);
      out.push(
        await recordRun(
          await executeRun({
            scenario: "memory-soak",
            arm,
            variant,
            streams: opts.scene ? [] : ALL_STREAMS,
            ...(opts.scene ? { scene: opts.scene } : {}),
            mode: "count",
            paint: false,
            durationS: duration,
            allowSoftware: opts.allowSoftware,
            requiresGpu: true,
            pages: opts.pages,
            runId: runId("memory-soak", arm.name, `${variant?.name ?? ""}${opts.scene ?? ""}`),
          }),
        ),
      );
    }
    return out;
  },
};

const sustainedRate: Scenario = {
  name: "sustained-rate",
  description: "Each display against its topic at 10, 30 and 60 Hz: messages dropped and whether the delay from publish to handler grows",
  defaultDurationS: 8,
  defaultArms: ["viz:worker", "viz:main"],
  async run(opts, duration, arms) {
    for (const { arm, variant } of arms) {
      if (arm.name !== "viz" || (variant?.name !== "main" && variant?.name !== "worker")) throw new Error("sustained-rate runs the viz arm, as viz:main or viz:worker");
      const scene = opts.scene === "nav2" ? "nav2" : "sustained";
      for (const rate of scene === "nav2" ? [0] : (opts.rates ?? [...SUSTAINED_RATES])) {
        const record = await executeSustained({
          mode: variant.name,
          rateHz: rate,
          scene,
          windowS: duration,
          settleS: opts.settleS ?? 3,
          ...(opts.rows ? { rows: opts.rows } : {}),
          allowSoftware: opts.allowSoftware,
          pages: opts.pages,
          runId: runId("sustained-rate", `${arm.name}-${variant.name}`, scene === "nav2" ? "nav2" : String(rate)),
        });
        appendSustained(record);
        console.log(`recorded sustained-rate viz[${variant.name}] ${scene === "nav2" ? "nav2" : rate + " Hz"}: ${record.displays.length} displays`);
      }
    }
    return [];
  },
};

const stress: Scenario = {
  name: "stress",
  description: "Scale limits: large clouds, marker arrays, TF trees, maps, images, many displays, idle, and transport throughput; drops, frame and handler time, CPU",
  defaultDurationS: 10,
  defaultArms: ["viz:main", "viz:worker"],
  async run(opts, duration, arms) {
    const cases = opts.rows ? STRESS_CASES.filter((c) => opts.rows?.includes(c.name)) : STRESS_CASES;
    if (opts.rows && cases.length !== opts.rows.length) throw new Error(`unknown stress cases; known: ${STRESS_CASES.map((c) => c.name).join(", ")}`);
    for (const c of cases) {
      for (const { arm, variant } of arms) {
        if (arm.name !== "viz" || (variant?.name !== "main" && variant?.name !== "worker")) throw new Error("stress runs the viz arm, as viz:main or viz:worker");
        const record = await executeStress({
          case: c,
          mode: variant.name,
          windowS: duration,
          allowSoftware: opts.allowSoftware,
          pages: opts.pages,
          runId: runId("stress", `${variant.name}`, c.name),
          profile: opts.profile === true,
          profileDir: process.env["STRESS_PROFILE_DIR"] ?? path.join(RESULTS_DIR, "..", "out", "stress", "profiles"),
        });
        const file = appendStress(record);
        console.log(stressLine(record));
        console.log(`  -> ${file}`);
      }
    }
    return [];
  },
};


export const CANARY_DELAY_MS = 50;
export const CANARY_TRANSPORT_TOLERANCE_MS = 10;
export const CANARY_PAINT_TOLERANCE_MS = 20;

/** Pure check of a canary pair: the shift of each p50 must be the injected delay within tolerance. */
export function checkCanary(
  baseline: RunRecord,
  delayed: RunRecord,
  delayMs: number,
): { ok: boolean; lines: string[] } {
  const lines: string[] = [];
  let ok = true;
  const topic = IMAGE.topic;
  const checks: [string, "callback" | "screen", number][] = [
    ["transport (callback)", "callback", CANARY_TRANSPORT_TOLERANCE_MS],
    ["paint (screen)", "screen", CANARY_PAINT_TOLERANCE_MS],
  ];
  for (const [label, stage, tol] of checks) {
    const a = baseline.latency[topic]?.[stage]?.p50;
    const b = delayed.latency[topic]?.[stage]?.p50;
    if (a === null || a === undefined || b === null || b === undefined) {
      ok = false;
      lines.push(`${label}: missing measurement`);
      continue;
    }
    const shift = b - a;
    const pass = Math.abs(shift - delayMs) <= tol;
    if (!pass) ok = false;
    lines.push(`${label}: p50 ${a.toFixed(1)} -> ${b.toFixed(1)} ms, shift ${shift.toFixed(1)} ms, expected ${delayMs} +/- ${tol}: ${pass ? "ok" : "FAILED"}`);
  }
  return { ok, lines };
}

const canary: Scenario = {
  name: "canary",
  description: "The sse arm with and without a known 50 ms delay; the shift must appear in transport and paint latency",
  defaultDurationS: 20,
  defaultArms: ["sse"],
  async run(opts, duration) {
    const arm = armByName("sse");
    const variant = arm.variants?.find((v) => v.name === "delay50");
    if (!variant) throw new Error("the sse arm has no delay50 variant");
    const make = async (v: typeof variant | null): Promise<RunRecord> =>
      recordRun(
        await executeRun({
          scenario: "canary",
          arm,
          variant: v,
          streams: [IMAGE as StreamSpec],
          mode: "latency",
          paint: true,
          durationS: duration,
          allowSoftware: opts.allowSoftware,
          requiresGpu: true,
          pages: opts.pages,
          runId: runId("canary", arm.name, v?.name ?? "baseline"),
        }),
      );
    const baseline = await make(null);
    const delayed = await make(variant);
    const result = checkCanary(baseline, delayed, variant.delayMs);
    for (const l of result.lines) console.log("canary " + l);
    if (!result.ok) throw new Error("CANARY FAILED: the injected delay did not show up in the measured latency; the harness is not measuring what it claims");
    console.log("canary passed");
    return [baseline, delayed];
  },
};


const layerOverhead: Scenario = {
  name: "layer-overhead",
  description: "CPU time and allocation per message of the transport, ros and codec layers each alone, fixed ROS costs, and bundle size per layer",
  codec: true,
  defaultDurationS: 2,
  defaultArms: [],
  async run(opts, duration) {
    await runLayerScenario({ budgetS: duration, pages: opts.pages });
    return [];
  },
};


export const SCENARIOS: Scenario[] = [transportLatency, paintLatency, uiContention, memorySoak, sustainedRate, stress, canary, layerOverhead];

export function scenarioByName(name: string): Scenario {
  const s = SCENARIOS.find((x) => x.name === name);
  if (!s) throw new Error(`unknown scenario "${name}"; known: ${SCENARIOS.map((x) => x.name).join(", ")}`);
  return s;
}

export function selectArms(scenario: Scenario, requested: string[] | null): ArmSelection[] {
  return (requested ?? scenario.defaultArms).map((spec) => {
    const [name, variantName] = spec.split(":");
    const arm = armByName(name as string);
    if (!variantName) return { arm, variant: null };
    const variant = arm.variants?.find((v) => v.name === variantName);
    if (!variant) throw new Error(`arm ${arm.name} has no variant "${variantName}"`);
    return { arm, variant };
  });
}
