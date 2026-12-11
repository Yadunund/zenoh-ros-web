// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// `sustained-rate`: whether each display keeps up with its topic at a given rate without a queue
// building up. For each viewer mode and rate one run publishes every display's topic at that rate
// (`scene_publisher --scene sustained`), loads the viewer page, and shows the displays one at a
// time. A display is added, given a settling time, and then measured over a window: the messages it
// handled against the publisher's sequence numbers (what was dropped), the delay from the publisher's
// clock to the display's callback, sampled once a second (a queue building up behind a busy thread
// shows as a delay that keeps growing), and the time spent in its handler.

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser, HeapProbe, type BrowserSession } from "./browser.js";
import { gitCommit, loadAverage, machineInfo } from "./machine.js";
import { REPO_ROOT, RESULTS_DIR, SCENE_PUBLISHER_BIN } from "./paths.js";
import type { PageServer } from "./pages.js";
import { ProcessSet, sleep, waitForLog } from "./proc.js";
import { cleanupRun } from "./runner.js";
import { rosEnv, startRmwZenohd } from "./arms/common.js";
import { robotPackageUrls, startRobotStatePublisher } from "./robot.js";
import { Sampler, summarizeSamples, type SeriesSummaries } from "./sampler.js";
import type { DisplayStats } from "../../src/viz/stats.js";

export const SUSTAINED_RATES = [10, 30, 60] as const;

export interface SustainedDisplay {
  /** The name in the records. */
  name: string;
  /** The display type and options; rows that read another row's second stream (`updates`) have none. */
  type?: string;
  options?: Record<string, unknown>;
  /** What to read the counts from: the display's own, its updates stream, or the TF listener's. */
  source: "display" | "updates" | "tf";
  /** For `updates`: the name of the row whose display it is. */
  via?: string;
  /** The topic is latched and publishes nothing in the window: a window with no message is `idle` instead of a failure. */
  latched?: boolean;
  /** Milliseconds to wait after adding the display before the next one. */
  afterMs?: number;
  /** The display needs robot_state_publisher (the Panda description and TF from /joint_states); it runs while the group is measured. */
  robot?: boolean;
  /** An image panel on a canvas of its own (`window.__viz.addPanel`) instead of a display of the viewer; `options` are the panel's. */
  panel?: boolean;
}

/** An option value that the run replaces with the package-to-URL map of the robot's package. */
export const PACKAGE_URLS = "$package-urls";

/** The scene `sustained`: every display's topic at the rate under test, one display measured at a time. */
export const SUSTAINED_DISPLAYS: SustainedDisplay[][] = [
  [{ name: "tf", type: "tf", options: {}, source: "tf" }],
  [
    { name: "map", type: "map", options: { topic: "/scene/map", scheme: "map" }, source: "display" },
    { name: "map-updates", source: "updates", via: "map" },
  ],
  [
    { name: "costmap", type: "map", options: { topic: "/scene/costmap", scheme: "costmap" }, source: "display" },
    { name: "costmap-updates", source: "updates", via: "costmap" },
  ],
  [{ name: "point-cloud", type: "point-cloud", options: { topic: "/scene/cloud", colorBy: "intensity" }, source: "display" }],
  [{ name: "point-cloud-copy", type: "point-cloud", options: { topic: "/scene/cloud", colorBy: "intensity", copy: true }, source: "display" }],
  [{ name: "laser-scan", type: "laser-scan", options: { topic: "/scene/scan" }, source: "display" }],
  [{ name: "path", type: "path", options: { topic: "/scene/path" }, source: "display" }],
  [{ name: "pose", type: "pose", options: { topic: "/scene/pose" }, source: "display" }],
  [{ name: "pose-array", type: "pose-array", options: { topic: "/scene/pose_array" }, source: "display" }],
  [{ name: "pose-covariance", type: "pose-covariance", options: { topic: "/scene/pose_cov" }, source: "display" }],
  [{ name: "odometry", type: "odometry", options: { topic: "/scene/odom" }, source: "display" }],
  [{ name: "polygon", type: "polygon", options: { topic: "/scene/polygon" }, source: "display" }],
  [{ name: "marker", type: "marker", options: { topic: "/scene/marker" }, source: "display" }],
  [{ name: "marker-array", type: "marker-array", options: { topic: "/scene/markers" }, source: "display" }],
  // The robot: placed from the TF that robot_state_publisher publishes at the rate (the scene publishes TF too, so the TF listener's
  // sequence numbers mix two publishers; `effort` makes the display subscribe the joint states, whose counts are the row's), or
  // from forward kinematics of the joint states at the rate.
  [{ name: "robot-model-tf", type: "robot-model", options: { mode: "tf", effort: true, packageUrls: PACKAGE_URLS }, source: "display", robot: true, afterMs: 8000 }],
  [{ name: "robot-model-fk", type: "robot-model", options: { mode: "joint-states", packageUrls: PACKAGE_URLS }, source: "display", robot: true, afterMs: 8000 }],
  [{ name: "effort", type: "effort", options: { packageUrls: PACKAGE_URLS }, source: "display", robot: true }],
  // Images: 640 x 480 rgb8 and JPEG, a 160 x 120 depth image and the camera display.
  [{ name: "image", type: "image", options: { topic: "/scene/image", frame: "map" }, source: "display" }],
  [{ name: "image-jpeg", type: "compressed-image", options: { topic: "/scene/image/compressed", frame: "map" }, source: "display" }],
  [{ name: "image-depth", type: "image", options: { topic: "/scene/depth", frame: "map" }, source: "display" }],
  [{ name: "camera", type: "camera", options: { topic: "/scene/image" }, source: "display" }],
  [{ name: "point-stamped", type: "point-stamped", options: { topic: "/scene/point_stamped" }, source: "display" }],
  [{ name: "range", type: "range", options: { topic: "/scene/range" }, source: "display" }],
  [{ name: "wrench", type: "wrench", options: { topic: "/scene/wrench" }, source: "display" }],
  [{ name: "accel", type: "accel", options: { topic: "/scene/accel" }, source: "display" }],
  [{ name: "twist", type: "twist", options: { topic: "/scene/twist" }, source: "display" }],
  [{ name: "imu", type: "imu", options: { topic: "/scene/imu" }, source: "display" }],
  [{ name: "grid-cells", type: "grid-cells", options: { topic: "/scene/grid_cells" }, source: "display" }],
  [{ name: "temperature", type: "temperature", options: { topic: "/scene/temperature" }, source: "display" }],
  [{ name: "illuminance", type: "illuminance", options: { topic: "/scene/illuminance" }, source: "display" }],
  [{ name: "fluid-pressure", type: "fluid-pressure", options: { topic: "/scene/fluid_pressure" }, source: "display" }],
  [{ name: "relative-humidity", type: "relative-humidity", options: { topic: "/scene/relative_humidity" }, source: "display" }],
  [{ name: "text-log", type: "text-log", options: { topic: "/scene/log", lines: 12 }, source: "display" }],
  // The 2D panel on rgb8 and JPEG, last: each panel has a session of its own.
  [{ name: "image-panel", options: { topic: "/scene/image" }, source: "display", panel: true }],
  [{ name: "image-panel-jpeg", options: { topic: "/scene/image/compressed" }, source: "display", panel: true }],
];

/** The scene `nav2`: the displays of a Nav2 session together, at Nav2's rates. */
export const NAV2_DISPLAYS: SustainedDisplay[][] = [
  [
    { name: "tf", type: "tf", options: {}, source: "tf" },
    { name: "map", type: "map", options: { topic: "/map", scheme: "map", alpha: 1 }, source: "display", latched: true },
    { name: "map-updates", source: "updates", via: "map" },
    { name: "global-costmap", type: "map", options: { topic: "/global_costmap/costmap", scheme: "costmap" }, source: "display", latched: true },
    { name: "global-costmap-updates", source: "updates", via: "global-costmap" },
    { name: "local-costmap", type: "map", options: { topic: "/local_costmap/costmap", scheme: "costmap" }, source: "display" },
    { name: "local-costmap-updates", source: "updates", via: "local-costmap" },
    { name: "laser-scan", type: "laser-scan", options: { topic: "/scan" }, source: "display" },
    { name: "path", type: "path", options: { topic: "/plan" }, source: "display" },
    { name: "polygon", type: "polygon", options: { topic: "/local_costmap/published_footprint" }, source: "display" },
    { name: "marker-array", type: "marker-array", options: { topic: "/markers" }, source: "display" },
  ],
];

export interface DisplayResult {
  display: string;
  /** Messages the publisher sent during the window (from its sequence numbers) and the display handled. */
  published: number;
  handled: number;
  /** The topic carried no messages in the window (a latched map), so there is nothing to keep up with. */
  idle: boolean;
  /** published - handled, as a share of published. */
  droppedShare: number;
  /** Messages handled but replaced by a newer one before they were converted (conflation), as a share of handled. */
  conflatedShare: number;
  /** Mean delay from publish to callback over the window, the delay at the end, and the slope of the once-a-second samples, in ms per second. */
  lagMeanMs: number | null;
  lagLastMs: number | null;
  lagSlopeMsPerS: number | null;
  /** Mean and largest time in the display's handler, ms. */
  workMeanMs: number | null;
  workMaxMs: number | null;
  rendersPerS: number;
  /** No queue growth: at most 1 % dropped and a delay that does not grow by more than `MAX_LAG_SLOPE_MS_PER_S`. */
  ok: boolean;
}

export interface SustainedRecord {
  schema: 1;
  scenario: "sustained-rate";
  mode: "main" | "worker";
  scene: "sustained" | "nav2";
  /** The rate every topic is published at (`sustained`); 0 for `nav2`, which publishes at Nav2's own rates. */
  rateHz: number;
  startedAt: string;
  settleS: number;
  windowS: number;
  displays: DisplayResult[];
  resources: SeriesSummaries;
  machine: ReturnType<typeof machineInfo>;
  browser: { version: string; renderer: string; software: boolean };
  load: { before: number[]; after: number[] };
  library: { commit: string; dirty: boolean };
  warnings: string[];
}

export const MAX_DROPPED_SHARE = 0.01;
export const MAX_LAG_SLOPE_MS_PER_S = 5;

/** Least-squares slope of `values` over `timesS`; null with fewer than three points. */
export function slope(timesS: readonly number[], values: readonly number[]): number | null {
  const n = values.length;
  if (n < 3) return null;
  const mt = timesS.reduce((a, b) => a + b, 0) / n;
  const mv = values.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += ((timesS[i] as number) - mt) * ((values[i] as number) - mv);
    den += ((timesS[i] as number) - mt) ** 2;
  }
  return den === 0 ? null : num / den;
}

export interface Reading {
  tS: number;
  stats: DisplayStats;
  renders: number;
}

/** Turns the readings of a display over its window (first to last) into its result. */
export function resultOf(display: string, readings: readonly Reading[], hasWork = true, latched = false): DisplayResult {
  const first = readings[0] as Reading;
  const last = readings[readings.length - 1] as Reading;
  const handled = last.stats.messages - first.stats.messages;
  const published = first.stats.lastSequence < 0 || last.stats.lastSequence < 0 ? handled : last.stats.lastSequence - first.stats.lastSequence;
  const droppedShare = published > 0 ? Math.max(0, published - handled) / published : 0;
  const windowS = last.tS - first.tS;
  const lagMean = handled > 0 ? (last.stats.lagSumMs - first.stats.lagSumMs) / handled : null;
  const lagSlope = slope(
    readings.map((r) => r.tS),
    readings.map((r) => r.stats.lastLagMs),
  );
  const idle = latched && published === 0 && handled === 0;
  const ok = idle || (handled > 0 && droppedShare <= MAX_DROPPED_SHARE && (lagSlope === null || lagSlope <= MAX_LAG_SLOPE_MS_PER_S));
  return {
    display,
    idle,
    published,
    handled,
    droppedShare,
    conflatedShare: handled > 0 ? ((last.stats.conflated ?? 0) - (first.stats.conflated ?? 0)) / handled : 0,
    lagMeanMs: lagMean,
    lagLastMs: handled > 0 ? last.stats.lastLagMs : null,
    lagSlopeMsPerS: lagSlope,
    workMeanMs: handled > 0 && hasWork ? (last.stats.workSumMs - first.stats.workSumMs) / handled : null,
    workMaxMs: handled > 0 && hasWork ? last.stats.workMaxMs : null,
    rendersPerS: windowS > 0 ? (last.renders - first.renders) / windowS : 0,
    ok,
  };
}

export const SUSTAINED_DIR = path.join(RESULTS_DIR, "sustained");
export const SUSTAINED_FILE = path.join(SUSTAINED_DIR, "sustained-rate.jsonl");

export function appendSustained(record: SustainedRecord): void {
  mkdirSync(SUSTAINED_DIR, { recursive: true });
  appendFileSync(SUSTAINED_FILE, JSON.stringify(record) + "\n");
}

export function readSustained(): SustainedRecord[] {
  try {
    return readFileSync(SUSTAINED_FILE, "utf8")
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as SustainedRecord);
  } catch {
    return [];
  }
}

export interface SustainedSpec {
  mode: "main" | "worker";
  rateHz: number;
  windowS: number;
  settleS: number;
  allowSoftware: boolean;
  pages: PageServer;
  runId: string;
  /** Groups of displays to measure, one group at a time; the scene's own by default. */
  displays?: SustainedDisplay[][];
  /** Only the groups that hold a row of one of these names. */
  rows?: string[];
  scene?: "sustained" | "nav2";
}

interface PageStats {
  panels?: { id: number; stats: DisplayStats; renders: number }[];
  renders: number;
  displayStats: { id: number; stats: DisplayStats; updates?: DisplayStats }[];
  tf: Partial<DisplayStats> | null;
}

const withWork = (s: Partial<DisplayStats>): DisplayStats => ({ workSumMs: 0, workMaxMs: 0, ...s }) as DisplayStats;

export async function executeSustained(spec: SustainedSpec): Promise<SustainedRecord> {
  const runDir = path.join(RESULTS_DIR, "logs", spec.runId);
  mkdirSync(runDir, { recursive: true });
  const processes = new ProcessSet();
  const warnings: string[] = [];
  let session: BrowserSession | null = null;
  let sampler: Sampler | null = null;
  const loadBefore = loadAverage();
  const startedAt = new Date().toISOString();
  try {
    const ctx = { runDir, processes } as unknown as Parameters<typeof startRmwZenohd>[0];
    const { port, wsPort } = await startRmwZenohd(ctx, { ws: true });
    session = await launchBrowser();
    if (session.software) {
      if (!spec.allowSoftware) throw new Error(`refusing to run sustained-rate: the renderer is software (${session.renderer}). Pass --allow-software to record anyway.`);
      warnings.push(`software renderer: ${session.renderer}`);
    }
    const page = await session.context.newPage();
    const pageLog = path.join(runDir, "page.log");
    page.on("console", (m) => appendFileSync(pageLog, `[console.${m.type()}] ${m.text()}\n`));
    page.on("pageerror", (e) => appendFileSync(pageLog, `[pageerror] ${e.message}\n`));
    const heap = new HeapProbe();
    await heap.attach(page);
    const q = new URLSearchParams({ ws: `ws://127.0.0.1:${wsPort}`, mode: spec.mode, scene: "manual" });
    await page.goto(`${spec.pages.origin}/viz.html?${q.toString()}`);
    await page.waitForFunction(() => window.__viz?.ready === true || window.__viz?.error != null, undefined, { timeout: 60000 });
    const err = await page.evaluate(() => window.__viz?.error ?? null);
    if (err) throw new Error(`page error: ${err}`);
    const scene = spec.scene ?? "sustained";
    const publisher = processes.spawn("publisher", SCENE_PUBLISHER_BIN, scene === "nav2" ? ["--scene", "nav2"] : ["--scene", "sustained", "--rate", String(spec.rateHz)], {
      env: rosEnv(port),
      logPath: path.join(runDir, "publisher.log"),
    });
    await waitForLog(publisher, /scene_publisher ready/, 60000);
    sampler = new Sampler({
      targets: () => [...processes.list().filter((m) => !m.exited).map((m) => ({ group: m.name, pid: m.pid })), { group: "harness", pid: process.pid }],
      chromiumPid: () => (session ? session.pid : null),
      jsHeapBytes: async () => {
        const own = await heap.heapBytes();
        const extra = await page.evaluate(() => window.__viz?.workerHeapBytes() ?? null).catch(() => null);
        return own === null && extra === null ? null : (own ?? 0) + (extra ?? 0);
      },
    });
    sampler.start();
    const t0 = Date.now();
    const read = async (): Promise<PageStats> => (await page.evaluate(() => window.__viz?.stats() ?? {})) as unknown as PageStats;
    const results: DisplayResult[] = [];
    const options = (o: Record<string, unknown> = {}): Record<string, unknown> => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === PACKAGE_URLS ? robotPackageUrls(spec.pages.origin) : v]));
    for (const group of (spec.displays ?? (scene === "nav2" ? NAV2_DISPLAYS : SUSTAINED_DISPLAYS)).filter((g) => !spec.rows || g.some((d) => spec.rows?.includes(d.name)))) {
      const ids = new Map<string, number>();
      const rsp = group.some((d) => d.robot) ? await startRobotStatePublisher(processes, rosEnv(port), runDir) : null;
      for (const d of group) {
        if (d.panel) ids.set(d.name, (await page.evaluate((o) => window.__viz?.addPanel(o) ?? -1, options(d.options))) as number);
        else if (d.type) ids.set(d.name, await page.evaluate(([type, o]) => window.__viz?.addDisplay(type as string, o as Record<string, unknown>) ?? -1, [d.type, options(d.options)] as const));
        if (d.afterMs) await sleep(d.afterMs);
      }
      await sleep(spec.settleS * 1000);
      const readings = new Map<string, Reading[]>(group.map((d) => [d.name, []]));
      const sample = async (start: number): Promise<void> => {
        const s = await read();
        for (const d of group) {
          const via = d.via ?? d.name;
          const entry = s.displayStats.find((x) => x.id === ids.get(via));
          const panel = d.panel ? s.panels?.find((x) => x.id === ids.get(via)) : undefined;
          const stats = d.source === "tf" ? s.tf : d.source === "updates" ? entry?.updates : (panel?.stats ?? entry?.stats);
          if (stats) (readings.get(d.name) as Reading[]).push({ tS: (Date.now() - start) / 1000, stats: withWork(stats), renders: panel ? panel.renders : s.renders });
        }
      };
      const start = Date.now();
      while (Date.now() - start < spec.windowS * 1000) {
        await sample(start);
        await sleep(1000);
      }
      await sample(start);
      for (const d of group) {
        const id = ids.get(d.name);
        if (id === undefined) continue;
        if (d.panel) await page.evaluate((i) => window.__viz?.removePanel(i), id);
        else await page.evaluate((i) => window.__viz?.removeDisplay(i), id);
      }
      if (rsp) await processes.stop(rsp);
      for (const d of group) {
        const r = readings.get(d.name) as Reading[];
        if (r.length < 2) {
          warnings.push(`${d.name}: no readings`);
          results.push({ display: d.name, idle: false, published: 0, handled: 0, droppedShare: 1, conflatedShare: 0, lagMeanMs: null, lagLastMs: null, lagSlopeMsPerS: null, workMeanMs: null, workMaxMs: null, rendersPerS: 0, ok: false });
        } else results.push(resultOf(d.name, r, d.source !== "tf", d.latched === true));
        const last = results[results.length - 1] as DisplayResult;
        console.log(`sustained-rate ${spec.mode} ${scene === "nav2" ? "nav2" : spec.rateHz + " Hz"} ${d.name}: ${last.idle ? "idle" : last.ok ? "ok" : "QUEUE GROWTH OR DROPS"}`);
      }
    }
    const t1 = Date.now();
    const samples = await sampler.stop();
    sampler = null;
    await processes.stop(publisher);
    return {
      schema: 1,
      scenario: "sustained-rate",
      mode: spec.mode,
      scene,
      rateHz: scene === "nav2" ? 0 : spec.rateHz,
      startedAt,
      settleS: spec.settleS,
      windowS: spec.windowS,
      displays: results,
      resources: summarizeSamples(samples, t0, t1),
      machine: machineInfo(),
      browser: { version: session.version, renderer: session.renderer, software: session.software },
      load: { before: loadBefore, after: loadAverage() },
      library: gitCommit(REPO_ROOT),
      warnings,
    };
  } finally {
    if (sampler) await sampler.stop().catch(() => undefined);
    await cleanupRun(processes, session);
  }
}

function fmt(v: number | null, digits = 1): string {
  return v === null ? "-" : v.toFixed(digits);
}

/** One table per mode and rate: a row per display. */
export function sustainedTable(records: readonly SustainedRecord[]): string {
  const out: string[] = [];
  for (const r of records) {
    const header = ["display", "published", "handled", "dropped %", "lag mean ms", "lag last ms", "lag slope ms/s", "handler mean ms", "handler max ms", "renders/s", "no queue growth"];
    const rows = r.displays.map((d) => [d.display, String(d.published), String(d.handled), fmt(d.droppedShare * 100), fmt(d.lagMeanMs), fmt(d.lagLastMs), fmt(d.lagSlopeMsPerS, 2), fmt(d.workMeanMs, 2), fmt(d.workMaxMs), fmt(d.rendersPerS), d.idle ? "idle" : d.ok ? "yes" : "NO"]);
    const widths = header.map((h, i) => Math.max(h.length, ...rows.map((row) => (row[i] ?? "").length)));
    const line = (cells: string[]): string => cells.map((c, i) => c.padEnd(widths[i] as number)).join("  ").trimEnd();
    out.push(`sustained-rate ${r.mode} ${r.scene === "nav2" ? "nav2 scene at Nav2's rates" : r.rateHz + " Hz"} (window ${r.windowS} s after ${r.settleS} s; ${r.browser.renderer}; load ${r.load.before.map((x) => x.toFixed(2)).join(" ")}; ${r.startedAt})`);
    out.push([line(header), line(widths.map((w) => "-".repeat(w))), ...rows.map(line)].join("\n"));
    out.push("");
  }
  return out.join("\n");
}

/** The newest record of each mode and rate. */
export function latestSustained(records: readonly SustainedRecord[]): SustainedRecord[] {
  const byKey = new Map<string, SustainedRecord>();
  for (const r of records) byKey.set(`${r.mode}/${r.scene}/${r.rateHz}`, r);
  return [...byKey.values()].sort((a, b) => (a.mode === b.mode ? (a.scene === b.scene ? a.rateHz - b.rateHz : a.scene.localeCompare(b.scene)) : a.mode.localeCompare(b.mode)));
}
