// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Entry point: `bench run <scenario> [--arms a,b] [--duration s] [--allow-software]` and
// `bench report [--all]`.

import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { RESULTS_DIR } from "./paths.js";
import { interrupt } from "./proc.js";
import { buildPages, servePages } from "./pages.js";
import { leakFailures } from "./runner.js";
import { parseJsonl, type RunRecord } from "./record.js";
import { isLayerRecord, type LayerRecord } from "./layer-record.js";
import { layerOverheadReport } from "./layer-report.js";
import { latestSustained, readSustained, sustainedTable } from "./sustained.js";
import { formatReport, latestPerKey } from "./report.js";
import { SCENARIOS, scenarioByName, selectArms } from "./scenarios.js";

const USAGE = `usage:
  pixi run bench <scenario> [--arms sse,foxglove,rerun] [--duration seconds] [--allow-software]
    memory-soak and sustained-rate also take --scene nav2; sustained-rate takes --rates 10,30,60, --settle seconds and --rows name,name; stress takes --rows case,case and --profile
  pixi run bench-report [--all]
scenarios: ${SCENARIOS.map((s) => s.name).join(", ")}`;

async function run(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      arms: { type: "string" },
      duration: { type: "string" },
      "allow-software": { type: "boolean", default: false },
      scene: { type: "string" },
      rates: { type: "string" },
      settle: { type: "string" },
      rows: { type: "string" },
      profile: { type: "boolean", default: false },
    },
  });
  const name = positionals[0];
  if (!name) {
    console.error(USAGE);
    return 2;
  }
  const scenario = scenarioByName(name);
  const duration = values.duration !== undefined ? Number(values.duration) : scenario.defaultDurationS;
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("--duration must be a positive number of seconds");
  const arms = scenario.codec ? [] : selectArms(scenario, values.arms ? values.arms.split(",") : null);
  await buildPages();
  const pages = await servePages();
  const onSignal = (sig: NodeJS.Signals): void => {
    console.error(`received ${sig}; stopping the run and cleaning up`);
    interrupt.requested = true;
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    await scenario.run(
      {
        arms: values.arms ? values.arms.split(",") : null,
        durationS: duration,
        allowSoftware: values["allow-software"] === true,
        pages,
        scene: values.scene ?? null,
        rates: values.rates ? values.rates.split(",").map(Number) : null,
        settleS: values.settle !== undefined ? Number(values.settle) : null,
        rows: values.rows ? values.rows.split(",") : null,
        profile: values.profile === true,
      },
      duration,
      arms,
    );
    if (leakFailures.length > 0) throw new Error(`leak guard failed: ${leakFailures.join("; ")}`);
    return 0;
  } finally {
    await pages.close();
  }
}

function report(argv: string[]): number {
  const { values } = parseArgs({ args: argv, options: { all: { type: "boolean", default: false } } });
  if (!existsSync(RESULTS_DIR)) {
    console.error(`no results in ${RESULTS_DIR}`);
    return 1;
  }
  const records: RunRecord[] = [];
  const layers: LayerRecord[] = [];
  for (const f of readdirSync(RESULTS_DIR).filter((n) => n.endsWith(".jsonl")).sort()) {
    for (const r of parseJsonl(readFileSync(path.join(RESULTS_DIR, f), "utf8")) as unknown[]) {
      if (isLayerRecord(r)) layers.push(r);
      else records.push(r as RunRecord);
    }
  }
  if (records.length > 0) console.log(formatReport(values.all ? records : latestPerKey(records)));
  const overhead = layerOverheadReport(records, layers, values.all);
  if (overhead) console.log("\n" + overhead);
  const sustained = readSustained();
  if (sustained.length > 0) console.log("\n" + sustainedTable(values.all ? sustained : latestSustained(sustained)));
  return 0;
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === "run") process.exitCode = await run(rest);
  else if (command === "report") process.exitCode = report(rest);
  else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
}
