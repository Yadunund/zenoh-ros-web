// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// `npx tsx bench/src/startup-bench.ts [runs]`: time from navigation to the viewer's first drawn frame
// (the viz page's `ready`, set after `renderNow`) with no connection, per viewer mode, on a fresh page
// each run with a warm HTTP cache. Appends to bench/out/stress/startup.jsonl.

import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { launchBrowser } from "./browser.js";
import { gitCommit, machineInfo } from "./machine.js";
import { buildPages, servePages } from "./pages.js";
import { REPO_ROOT } from "./paths.js";
import { STRESS_OUT } from "./stress.js";

const runs = Number(process.argv[2] ?? "7");
await buildPages();
const pages = await servePages();
const session = await launchBrowser();
const out: Record<string, number[]> = { main: [], worker: [] };
try {
  for (let i = 0; i < runs; i++) {
    for (const mode of ["main", "worker"] as const) {
      const page = await session.context.newPage();
      const t0 = Date.now();
      await page.goto(`${pages.origin}/viz.html?mode=${mode}&scene=manual`);
      await page.waitForFunction(() => window.__viz?.ready === true || window.__viz?.error != null, undefined, { timeout: 60000, polling: 5 });
      const ms = await page.evaluate(() => performance.now());
      void t0;
      out[mode]?.push(ms);
      await page.close();
    }
  }
  const med = (a: number[]): number => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? NaN;
  const record = { scenario: "startup", startedAt: new Date().toISOString(), runs, msToFirstFrame: out, median: { main: med(out["main"] ?? []), worker: med(out["worker"] ?? []) }, browser: { version: session.version, renderer: session.renderer }, machine: machineInfo(), library: gitCommit(REPO_ROOT) };
  mkdirSync(STRESS_OUT, { recursive: true });
  appendFileSync(path.join(STRESS_OUT, "startup.jsonl"), JSON.stringify(record) + "\n");
  console.log(JSON.stringify(record.median), JSON.stringify(out));
} finally {
  await session.close();
  await pages.close();
}
