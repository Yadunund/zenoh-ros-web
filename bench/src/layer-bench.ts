// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The layer-overhead scenario: per-layer CPU cost of one message in headless Chromium, in a page
// served cross-origin isolated. No router, publisher or arm is involved.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser, type BrowserSession } from "./browser.js";
import { measureBundle, type BundleSize } from "./bundle.js";
import { allocIterations, sampledAllocBytes } from "./heap-alloc.js";
import type { LayerRecord, LayerRow } from "./layer-record.js";
import { gitCommit, loadAverage, machineInfo } from "./machine.js";
import { CODEC_PAYLOADS, PAGES_OUT, REPO_ROOT, RESULTS_DIR } from "./paths.js";
import type { PageServer } from "./pages.js";
import { ProcessSet } from "./proc.js";
import { cleanupRun } from "./runner.js";
import type { CaseResult } from "../pages/layer-overhead.js";

/** Files of each layer's code, relative to the pages output (see buildPages). */
export const LAYER_BUNDLES: Record<string, string[]> = {
  zenoh: ["transports/ts/zenoh-ts.js"],
  ros: ["layer-bundles/ros.js"],
  cdr: ["layer-bundles/cdr.js"],
  "cdr standard definitions": ["codec-bundles/own-definitions.js"],
  "zenoh + ros + cdr + definitions, one module": ["transports/ros/zenoh-ros.js"],
  "viz (three and the other layers left as imports)": ["layer-bundles/viz.js"],
  "viz TF buffer alone": ["layer-bundles/viz-tf.js"],
  "viz + three + zenoh + ros + cdr + definitions, one module": ["layer-bundles/viz-all.js"],
  // The code of single displays and blocks with its own helpers, three and the other layers left as imports.
  "viz display: robot-model": ["layer-bundles/viz-display-robot-model.js"],
  "viz display: image and compressed-image": ["layer-bundles/viz-display-image.js"],
  "viz display: camera": ["layer-bundles/viz-display-camera.js"],
  "viz block: image panel": ["layer-bundles/viz-display-image-panel.js"],
  "viz display: wrench, twist, accel, imu, range, point-stamped, grid-cells": ["layer-bundles/viz-display-sensors.js"],
  "viz display: scalars (sprite and panel)": ["layer-bundles/viz-display-scalars.js"],
  "viz block: interaction tools": ["layer-bundles/viz-display-tools.js"],
  // Loaders of three (MIT) that are lazy chunks of a page: fetched when a mesh of the format is first loaded.
  "lazy chunk: COLLADA loader": ["layer-bundles/viz-loader-collada.js"],
  "lazy chunk: glTF loader": ["layer-bundles/viz-loader-gltf.js"],
  "lazy chunk: OBJ loader": ["layer-bundles/viz-loader-obj.js"],
};

/** The layers that must never pull three in: their bundles are checked for an import of it. */
export const THREE_FREE_LAYERS = ["zenoh", "ros", "cdr", "cdr standard definitions", "zenoh + ros + cdr + definitions, one module", "viz TF buffer alone"];

/** Whether a minified ES module imports `three` (a static or dynamic import of the package or one of its subpaths). */
export function importsThree(code: string): boolean {
  return /(?:from|import)\s*\(?\s*["']three(?:\/[^"']*)?["']/.test(code);
}

/** Layers in THREE_FREE_LAYERS whose bundle imports three. */
export function threeLeaks(root: string = PAGES_OUT): string[] {
  return THREE_FREE_LAYERS.filter((layer) => (LAYER_BUNDLES[layer] ?? []).some((f) => importsThree(readFileSync(path.join(root, f), "utf8"))));
}

export function measureLayerBundles(root: string = PAGES_OUT): Record<string, BundleSize> {
  return Object.fromEntries(Object.entries(LAYER_BUNDLES).map(([layer, files]) => [layer, measureBundle(files, root)]));
}

export function rowOf(r: CaseResult, alloc: number | null): LayerRow {
  return {
    id: r.id,
    layer: r.layer,
    op: r.op,
    payload: r.payload,
    bytes: r.bytes,
    batch: r.batch,
    batches: r.batches,
    nsP50: r.ns.p50,
    nsP99: r.ns.p99,
    nsMean: r.ns.mean,
    allocBytesPerMsg: alloc,
    detail: r.detail,
    error: r.error ?? null,
  };
}

export function appendLayerRecord(record: LayerRecord): void {
  mkdirSync(RESULTS_DIR, { recursive: true });
  appendFileSync(path.join(RESULTS_DIR, `${record.scenario}.jsonl`), JSON.stringify(record) + "\n");
}

export interface LayerRunOptions {
  /** Time budget per case, in seconds. */
  budgetS: number;
  pages: PageServer;
}

export async function runLayerScenario(opts: LayerRunOptions): Promise<LayerRecord> {
  if (!existsSync(path.join(CODEC_PAYLOADS, "manifest.json"))) {
    throw new Error(`no benchmark payloads in ${CODEC_PAYLOADS}; run: pixi run -e bench capture-fixtures --set bench`);
  }
  const processes = new ProcessSet();
  let session: BrowserSession | null = null;
  const loadBefore = loadAverage();
  const startedAt = new Date().toISOString();
  try {
    session = await launchBrowser();
    const page = await session.context.newPage();
    const log: string[] = [];
    page.on("pageerror", (e) => log.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "warning" || m.type() === "error") log.push(m.text());
    });
    await page.goto(`${opts.pages.origin}/layer-overhead.html`);
    await page.waitForFunction(() => window.__layers?.ready === true || window.__layers?.error != null, undefined, { timeout: 60000 });
    const err = await page.evaluate(() => window.__layers.error);
    if (err) throw new Error(`layer-overhead page error: ${err}`);
    const pageInfo = await page.evaluate(() => window.__layers.info);
    if (!pageInfo) throw new Error("the page reported no clock information");
    const warnings: string[] = threeLeaks().map((layer) => `the bundle of "${layer}" imports three`);
    if (!pageInfo.crossOriginIsolated) warnings.push("the page is not cross-origin isolated; the timer resolution is coarser");
    const cases = await page.evaluate(() => window.__layers.cases());
    const rows: LayerRow[] = [];
    for (const c of cases) {
      const r = await page.evaluate(([id, budget]) => window.__layers.measure(id as string, budget as number), [c.id, opts.budgetS * 1000] as const);
      let alloc: number | null = null;
      if (!r.error) {
        const n = allocIterations(c.bytes);
        alloc = await sampledAllocBytes(
          page,
          () => page.evaluate((id) => window.__layers.spin(id, 20), c.id),
          () => page.evaluate(([id, count]) => window.__layers.spin(id as string, count as number), [c.id, n] as const),
          n,
        );
      }
      rows.push(rowOf(r, alloc));
      console.log(`layer-overhead ${c.layer} ${c.op} ${c.payload}: p50 ${(r.ns.p50 / 1000).toFixed(3)} us${r.error ? " ERROR " + r.error : ""}`);
    }
    const fixed = await page.evaluate(() => window.__layers.fixedCosts());
    const record: LayerRecord = {
      schema: 1,
      kind: "layer",
      scenario: "layer-overhead",
      runId: startedAt,
      startedAt,
      budgetMs: opts.budgetS * 1000,
      rows,
      fixed,
      bundles: measureLayerBundles(),
      page: pageInfo,
      machine: machineInfo(),
      browser: { version: session.version },
      library: gitCommit(REPO_ROOT),
      load: { before: loadBefore, after: loadAverage() },
      warnings: [...warnings, ...log],
    };
    appendLayerRecord(record);
    return record;
  } finally {
    await cleanupRun(processes, session);
  }
}
