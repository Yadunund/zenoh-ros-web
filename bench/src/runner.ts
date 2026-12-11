// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// One measured run of one arm: private router and arm servers, publisher, browser, sampler,
// optional screencast, then a record.

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Arm, ArmVariant } from "./arm.js";
import { countDrops, emptyRows, parsePublisherLog, seqsInWindow, stageLatencies, toPublished, type PublishEntry } from "./analysis.js";
import { HeapProbe, launchBrowser, Screencast, type BrowserSession } from "./browser.js";
import { calibrate } from "./calibrate.js";
import { gitCommit, loadAverage, machineInfo, packageVersions } from "./machine.js";
import { PUBLISHER_BIN, REPO_ROOT, RERUN_BRIDGE_PIN, RESULTS_DIR, SCENE_PUBLISHER_BIN } from "./paths.js";
import { ProcessSet, descendants, interrupt, isAlive, sleep, waitForLog } from "./proc.js";
import { buildRecord, type CalibrationResult, type RunRecord, type Stage, type ScreenStats, type StreamSpec } from "./record.js";
import { Sampler, summarizeSamples } from "./sampler.js";
import { analyzeFrames } from "./screen.js";
import { summarize, type Summary } from "./stats.js";
import type { Dump } from "../pages/common.js";
import type { PageServer } from "./pages.js";

export interface RunSpec {
  scenario: string;
  arm: Arm;
  variant: ArmVariant | null;
  streams: StreamSpec[];
  mode: "latency" | "count";
  /** Record screen-frame latency for the image stream (and calibrate the method first). */
  paint: boolean;
  durationS: number;
  allowSoftware: boolean;
  /** Refuse to run when the renderer is software (scenarios whose numbers depend on rendering). */
  requiresGpu: boolean;
  /** Heavy synthetic work on the page's main thread for the whole run (`ui-contention`). */
  contention?: boolean;
  /** Publish a scene with `scene_publisher` (for example `nav2`) instead of the benchmark streams. */
  scene?: string;
  /** Publish a scene with `scene_publisher` in addition to the benchmark streams, as load behind the measurement. */
  backgroundScene?: string;
  pages: PageServer;
  runId: string;
}

function readPin(): string | null {
  try {
    return readFileSync(RERUN_BRIDGE_PIN, "utf8").trim();
  } catch {
    return null;
  }
}

/** Survivors found by the leak guard in any run; the CLI exits non-zero when this is not empty. */
export const leakFailures: string[] = [];

export async function executeRun(spec: RunSpec): Promise<RunRecord> {
  const runDir = path.join(RESULTS_DIR, "logs", spec.runId);
  mkdirSync(runDir, { recursive: true });
  const processes = new ProcessSet();
  const warnings: string[] = [];
  let session: BrowserSession | null = null;
  let sampler: Sampler | null = null;
  const loadBefore = loadAverage();
  const startedAt = new Date().toISOString();
  try {
    const armSession = await spec.arm.start({
      runDir,
      processes,
      pagesOrigin: spec.pages.origin,
      streams: spec.streams,
      mode: spec.mode,
      paint: spec.paint,
      variant: spec.variant,
      ...(spec.contention ? { contention: true } : {}),
      ...(spec.scene ? { scene: spec.scene } : {}),
      ...(spec.backgroundScene ? { backgroundScene: spec.backgroundScene } : {}),
    });
    session = await launchBrowser();
    if (session.software) {
      if (spec.requiresGpu && !spec.allowSoftware) {
        throw new Error(
          `refusing to run ${spec.scenario}: the renderer is software (${session.renderer}). Pass --allow-software to record anyway.`,
        );
      }
      warnings.push(`software renderer: ${session.renderer}`);
    }

    let calibration: CalibrationResult | null = null;
    if (spec.paint) calibration = await calibrate(session, spec.pages.origin);

    const page = await session.context.newPage();
    const pageLog = path.join(runDir, "page.log");
    page.on("console", (m) => appendFileSync(pageLog, `[console.${m.type()}] ${m.text()}\n`));
    page.on("pageerror", (e) => appendFileSync(pageLog, `[pageerror] ${e.message}\n`));
    const heap = new HeapProbe();
    await heap.attach(page);
    await page.goto(armSession.pageUrl);
    if (armSession.instrumented) {
      await page.waitForFunction(() => window.__bench?.ready === true || window.__bench?.error != null, undefined, { timeout: 30000 });
      const err = await page.evaluate(() => window.__bench?.error ?? null);
      if (err) throw new Error(`page error: ${err}`);
    }
    if (armSession.waitReady) await armSession.waitReady(page);

    const targets = [
      ...armSession.targets,
      { group: "harness", pid: process.pid },
    ];
    sampler = new Sampler({
      targets: () => [...processes.list().filter((m) => !m.exited).map((m) => ({ group: m.name, pid: m.pid })), ...targets],
      chromiumPid: () => (session ? session.pid : null),
      jsHeapBytes: async () => {
        const own = await heap.heapBytes();
        const extra = armSession.extraHeapBytes ? await armSession.extraHeapBytes(page).catch(() => null) : null;
        return own === null && extra === null ? null : (own ?? 0) + (extra ?? 0);
      },
    });

    const logPath = path.join(runDir, "publisher.csv");
    const publisher = spec.scene
      ? processes.spawn("publisher", SCENE_PUBLISHER_BIN, ["--scene", spec.scene], { env: armSession.rosEnv, logPath: path.join(runDir, "publisher.log") })
      : processes.spawn(
          "publisher",
          PUBLISHER_BIN,
          [...spec.streams.flatMap((s) => ["--pub", `${s.topic},${s.type},${s.rateHz}`]), "--log", logPath],
          { env: armSession.rosEnv, logPath: path.join(runDir, "publisher.log") },
        );
    await waitForLog(publisher, spec.scene ? /scene_publisher ready/ : /bench_publisher ready/, 30000);
    if (spec.backgroundScene) {
      const background = processes.spawn("scene-publisher", SCENE_PUBLISHER_BIN, ["--scene", spec.backgroundScene], { env: armSession.rosEnv, logPath: path.join(runDir, "scene-publisher.log") });
      await waitForLog(background, /scene_publisher ready/, 30000);
    }
    sampler.start();

    const watch = async (ms: number): Promise<void> => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (interrupt.requested) throw new Error("interrupted");
        processes.assertAlive();
        await sleep(Math.min(1000, Math.max(0, end - Date.now())));
      }
    };
    await watch(armSession.warmupS * 1000);
    const cast = new Screencast();
    const t0 = Date.now();
    if (spec.paint) await cast.start(page);
    await watch(spec.durationS * 1000);
    const t1 = Date.now();
    const frames = spec.paint ? await cast.stop() : [];
    saveFrames(frames, runDir);
    const dump: Dump | null = armSession.instrumented ? await page.evaluate(() => window.__bench?.dump() ?? null) : null;
    const collected = armSession.collect ? await armSession.collect(page) : null;
    const samples = await sampler.stop();
    sampler = null;
    await processes.stop(publisher);
    const entries = spec.scene ? [] : parsePublisherLog(readFileSync(logPath, "utf8"));

    // Messages stamped near the end may still be in flight; leave them out of drop counts.
    const win = { fromMs: t0, toMs: t1 - 1000 };
    const latency: RunRecord["latency"] = {};
    const counts: RunRecord["counts"] = {};
    const streams = spec.streams.map((s) => ({ ...s }));
    let screen: ScreenStats | null = null;
    for (const s of streams) {
      const published = entries.filter((e: PublishEntry) => e.topic === s.topic);
      // A stream the page never received a message on is all drops, not missing data.
      const rows = dump ? (dump.rows[s.topic] ?? emptyRows()) : undefined;
      const stages: Partial<Record<Stage, Summary>> = {};
      if (rows) {
        const wanted = armSession.stages.filter((st) => st !== "drawn" || s.type === "image");
        const lat = stageLatencies(rows, win, wanted);
        for (const st of wanted) stages[st] = summarize(lat[st] ?? []);
        counts[s.topic] = countDrops(published, seqsInWindow(rows, win), win);
      }
      const n = dump?.counts[s.topic];
      const bytes = dump?.bytes[s.topic];
      if (n && bytes) s.messageBytes = Math.round(bytes / n);
      if (spec.paint && s.type === "image") {
        const analysis = analyzeFrames(frames, toPublished(published));
        const inWin = analysis.matched.filter((m) => m.publishMs >= win.fromMs && m.publishMs <= win.toMs);
        stages.screen = summarize(inWin.map((m) => m.latencyMs));
        const seen = new Set(inWin.map((m) => m.seq));
        counts[`${s.topic}#screen`] = countDrops(published, seen, win);
        screen = {
          framesCaptured: analysis.framesCaptured,
          framesPerSecond: analysis.framesPerSecond,
          frameIntervalMs: summarize(analysis.frameIntervalsMs),
          distinctCountersSeen: analysis.distinctSeen,
          unmatchedCounters: analysis.unmatched,
        };
        if (analysis.unmatched > 0) warnings.push(`${analysis.unmatched} screen counters could not be paired with a publish`);
        if (analysis.framesCaptured === 0) warnings.push("no screencast frames captured");
      }
      if (Object.keys(stages).length > 0) latency[s.topic] = stages;
    }

    const record = buildRecord({
      scenario: spec.scenario,
      arm: spec.arm.name,
      variant: spec.variant?.name ?? null,
      startedAt,
      durationS: spec.durationS,
      warmupS: armSession.warmupS,
      streams,
      latency,
      counts,
      resources: summarizeSamples(samples, t0, t1),
      screen,
      calibration,
      machine: machineInfo(),
      browser: { version: session.version, renderer: session.renderer, software: session.software },
      versions: packageVersions(readPin(), null),
      load: { before: loadBefore, after: loadAverage() },
      library: gitCommit(REPO_ROOT),
      armParameters: { ...armSession.parameters, ...(dump?.info ? { page: dump.info } : {}), ...(collected ? { collected } : {}) },
      warnings,
    });
    return record;
  } finally {
    if (sampler) await sampler.stop().catch(() => undefined);
    await cleanupRun(processes, session);
  }
}

/**
 * Closes the browser, stops every process of the run and runs the leak guard: nothing the run
 * started may survive. Survivors are killed, reported and recorded in leakFailures.
 */
export async function cleanupRun(processes: ProcessSet, session: BrowserSession | null): Promise<void> {
  const browserPids = session ? [session.pid, ...descendants(session.pid)] : [];
  if (session) await session.close().catch(() => undefined);
  await processes.stopAll();
  await sleep(200);
  const left = [...processes.survivors(), ...browserPids.filter(isAlive).map((p) => `chromium pid ${p}`)];
  for (const entry of left) {
    const pid = /pid (\d+)/.exec(entry)?.[1];
    if (pid) {
      try {
        process.kill(Number(pid), "SIGKILL");
      } catch {
        // gone
      }
    }
  }
  if (left.length > 0) {
    console.error(`LEAK GUARD FAILED: processes started by this run were still alive: ${left.join("; ")}`);
    leakFailures.push(...left);
  } else {
    console.log(`leak guard: clean (${processes.stoppedCount() + browserPids.length} processes stopped, none left)`);
  }
}

/**
 * BENCH_SAVE_FRAMES=<seconds> writes the first seconds of the screencast as JPEG files to
 * <runDir>/frames, with frames.csv holding each file's frame timestamp, so a run can be turned into
 * a clip of what the page showed.
 */
function saveFrames(frames: { tsMs: number; data: string }[], runDir: string): void {
  const seconds = Number(process.env["BENCH_SAVE_FRAMES"] ?? 0);
  if (!(seconds > 0) || frames.length === 0) return;
  const dir = path.join(runDir, "frames");
  mkdirSync(dir, { recursive: true });
  const start = frames[0]!.tsMs;
  const rows = ["file,ts_ms"];
  frames.forEach((f, i) => {
    if (f.tsMs - start > seconds * 1000) return;
    const file = `${String(i).padStart(5, "0")}.jpg`;
    writeFileSync(path.join(dir, file), Buffer.from(f.data, "base64"));
    rows.push(`${file},${f.tsMs - start}`);
  });
  writeFileSync(path.join(dir, "frames.csv"), rows.join("\n") + "\n");
}
