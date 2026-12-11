// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// `stress`: where each path of the viewer and the transport stops keeping up. A case publishes one
// load with `stress_publisher` (or the scene publisher) at a size and rate, shows it in the viewer
// (main thread or Worker) or receives it on the transport page, and measures over a window:
// messages handled against published (drops), handler time, frames drawn per second with the CPU
// time of each frame (display updates and the render call) and the GPU time where the timer
// extension exists, the CPU of every process, and the JS heap. `--profile` also records a Chromium
// trace with the V8 sampling profiler for part of the window and stores the per-thread attribution.

import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser, HeapProbe, type BrowserSession } from "./browser.js";
import { gitCommit, loadAverage, machineInfo } from "./machine.js";
import { BENCH_DIR, BUILD_DIR, REPO_ROOT, SCENE_PUBLISHER_BIN, WIRE_PUBLISHER_BIN } from "./paths.js";
import type { PageServer } from "./pages.js";
import { ProcessSet, sleep, waitForLog } from "./proc.js";
import { cleanupRun } from "./runner.js";
import { rosEnv, startRmwZenohd } from "./arms/common.js";
import { Sampler, summarizeSamples, type SeriesSummaries } from "./sampler.js";
import { resultOf, SUSTAINED_DISPLAYS, type DisplayResult, type Reading } from "./sustained.js";
import { summarizeTrace, type ThreadProfile } from "./trace-profile.js";
import type { DisplayStats } from "../../src/viz/stats.js";

export const STRESS_PUBLISHER_BIN = path.join(BUILD_DIR, "publisher", "stress_publisher");
export const STRESS_OUT = path.join(BENCH_DIR, "out", "stress");

type DisplaySpec = [type: string, options: Record<string, unknown>];

export interface StressCase {
  name: string;
  description: string;
  /** `viz`: displays in the viewer page; `transport`: the transport page, one subscription. */
  kind: "viz" | "transport";
  publisher: { bin: "stress" | "scene" | "wire"; args: string[] };
  displays?: DisplaySpec[];
  view?: Record<string, unknown>;
  fixedFrame?: string;
  transport?: { topic: string; type: string; decode: boolean };
  /** Seconds between the publisher's start and the window. */
  settleS?: number;
  /** Points (or pixels) in one message of each display, for the delivered points per second. */
  pointsPerMessage?: number;
}

const top = { mode: "topdown", scale: 40 };
const orbit = { mode: "orbit", distance: 18, pitch: 0.6, yaw: 0.5 };
const cloud = (points: number, rate: number, extra: Record<string, unknown> = {}, name?: string): StressCase => ({
  name: name ?? `cloud-${points >= 1e6 ? points / 1e6 + "M" : points / 1e3 + "k"}-${rate}hz`,
  description: `PointCloud2 of ${points} points (16 B each) at ${rate} Hz, coloured by intensity`,
  kind: "viz",
  publisher: { bin: "stress", args: ["cloud", "--points", String(points), "--rate", String(rate)] },
  displays: [["point-cloud", { topic: "/stress/cloud", colorBy: "intensity", size: 2, ...extra }]],
  view: orbit,
});
const markers = (n: number, rate: number, extra: Record<string, unknown> = {}, suffix = ""): StressCase => ({
  name: `markers-${n >= 1000 ? n / 1000 + "k" : n}-${rate}hz${suffix}`,
  description: `MarkerArray of ${n} markers (cubes, spheres, cylinders, arrows, line strips, 5 % text) at ${rate} Hz`,
  kind: "viz",
  publisher: { bin: "stress", args: ["markers", "--count", String(n), "--rate", String(rate)] },
  displays: [["marker-array", { topic: "/stress/markers", ...extra }]],
  view: top,
});
const tf = (n: number, rate: number, extra: DisplaySpec[] = [], suffix = "", tfOptions: Record<string, unknown> = {}): StressCase => ({
  name: `tf-${n}-${rate}hz${suffix}`,
  description: `TFMessage of ${n} frames (a tree under map) at ${rate} Hz with the TF display${extra.length ? ` and ${extra.length} displays in TF frames` : ""}`,
  kind: "viz",
  publisher: { bin: "stress", args: ["tf", "--count", String(n), "--rate", String(rate)] },
  displays: [["tf", tfOptions], ...extra],
  view: top,
});
const transport = (name: string, args: string[], topic: string, type: string, decode = true): StressCase => ({
  name,
  description: `transport only: ${args.join(" ")} received by one ${decode ? "decoded" : "raw"} subscription`,
  kind: "transport",
  publisher: { bin: "stress", args },
  transport: { topic, type, decode },
});

/** A depth camera's organised cloud (x, y, z, rgb; 16 B a point) raw or through a point_cloud_transport plugin (draco quantised to 14 bits). */
const wireCloud = (width: number, height: number, rate: number, transport: "raw" | "draco" | "zlib" | "zstd"): StressCase => ({
  name: `wire-cloud-${width}x${height}-${rate}hz-${transport}`,
  description: `depth-camera PointCloud2 of ${width} x ${height} points at ${rate} Hz, ${transport === "raw" ? "raw" : `through point_cloud_transport's ${transport} plugin`}`,
  kind: "viz",
  publisher: { bin: "wire", args: ["cloud", "--width", String(width), "--height", String(height), "--rate", String(rate), "--transport", transport, "--frames", "4", ...(transport === "draco" ? ["--draco-bits", "14"] : [])] },
  displays: [["point-cloud", { topic: transport === "raw" ? "/wire/cloud" : `/wire/cloud/${transport}`, colorBy: "rgb", size: 2 }]],
  view: { mode: "orbit", distance: 9, pitch: 0.7, yaw: 3.4, target: { x: 3, y: 0, z: 0.5 } },
  pointsPerMessage: width * height,
  settleS: 4,
});
/** `count` depth images (16UC1) raw or through image_transport's compressedDepth plugin, each on an image quad. */
const wireDepth = (width: number, height: number, rate: number, count: number, format: "raw" | "png" | "rvl"): StressCase => ({
  name: `wire-depth-${count}x${width}x${height}-${rate}hz-${format}`,
  description: `${count} 16UC1 depth images of ${width} x ${height} at ${rate} Hz, ${format === "raw" ? "raw" : `compressedDepth ${format}`}`,
  kind: "viz",
  publisher: { bin: "wire", args: ["depth", "--width", String(width), "--height", String(height), "--rate", String(rate), "--count", String(count), "--format", format, "--frames", "4"] },
  displays: Array.from({ length: count }, (_, k): DisplaySpec => [format === "raw" ? "image" : "compressed-image", { topic: format === "raw" ? `/wire/depth_${k}` : `/wire/depth_${k}/compressedDepth`, frame: "map", minValue: 0.3, maxValue: 8 }]),
  view: top,
  pointsPerMessage: width * height,
  settleS: 4,
});

/** Every display of the sustained scene that subscribes in the viewer (no robot, no panels). */
const MANY: DisplaySpec[] = SUSTAINED_DISPLAYS.flat()
  .filter((d) => d.type && !d.robot && !d.panel && d.source !== "tf")
  .map((d) => [d.type as string, d.options ?? {}] as DisplaySpec)
  .concat([["tf", {}], ["grid", {}]]);

export const STRESS_CASES: StressCase[] = [
  cloud(100_000, 10),
  cloud(300_000, 10),
  cloud(1_000_000, 10),
  cloud(2_000_000, 10),
  cloud(1_000_000, 30),
  cloud(100_000, 10, { decay: 10, maxPoints: 1_000_000 }, "cloud-decay-1M"),
  { ...cloud(1_000_000, 10, { decay: 10, maxPoints: 10_000_000 }, "cloud-decay-10M"), settleS: 13 },
  cloud(1_000_000, 10, { pointBudget: 250_000 }, "cloud-1M-10hz-budget250k"),
  { ...cloud(1_000_000, 10, { decay: 10, maxPoints: 10_000_000, pointBudget: 2_000_000 }, "cloud-decay-10M-budget2M"), settleS: 13 },
  markers(1000, 10),
  markers(10000, 10),
  markers(50000, 10),
  tf(100, 100),
  tf(1000, 100),
  tf(100, 100, Array.from({ length: 20 }, (_, i): DisplaySpec => ["axes", { frame: `f${i * 4 + 3}`, length: 0.3 }]), "-20axes"),
  {
    name: "scan-1080-500hz",
    description: "LaserScan of 1080 beams at 500 Hz, coloured by intensity: a topic far faster than the frame rate",
    kind: "viz",
    publisher: { bin: "stress", args: ["scan", "--beams", "1080", "--rate", "500"] },
    displays: [["laser-scan", { topic: "/stress/scan", colorBy: "intensity" }]],
    view: top,
  },
  {
    name: "poses-1000-500hz",
    description: "PoseArray of 1000 poses at 500 Hz: a topic far faster than the frame rate",
    kind: "viz",
    publisher: { bin: "stress", args: ["poses", "--count", "1000", "--rate", "500"] },
    displays: [["pose-array", { topic: "/stress/poses" }]],
    view: top,
  },
  {
    name: "map-4000",
    description: "4000 x 4000 OccupancyGrid republished at 1 Hz, volatile (a full update every second)",
    kind: "viz",
    publisher: { bin: "stress", args: ["map", "--width", "4000", "--height", "4000", "--rate", "1"] },
    displays: [["map", { topic: "/stress/map", scheme: "map" }]],
    view: { mode: "topdown", scale: 4 },
    settleS: 6,
  },
  {
    name: "costmap-updates-10hz",
    description: "2000 x 2000 costmap latched once with 200 x 200 updates at 10 Hz",
    kind: "viz",
    publisher: { bin: "stress", args: ["map", "--width", "2000", "--height", "2000", "--updates", "200", "--update-rate", "10"] },
    displays: [["map", { topic: "/stress/map", scheme: "costmap" }]],
    view: { mode: "topdown", scale: 4 },
    settleS: 6,
  },
  {
    name: "images-4x1080p30-raw",
    description: "four 1920 x 1080 rgb8 Image streams at 30 Hz, each on an image quad",
    kind: "viz",
    publisher: { bin: "stress", args: ["image", "--width", "1920", "--height", "1080", "--rate", "30", "--count", "4"] },
    displays: [0, 1, 2, 3].map((k): DisplaySpec => ["image", { topic: `/stress/image_${k}`, frame: "map" }]),
    view: top,
  },
  {
    name: "images-4x1080p30-jpeg",
    description: "four 1920 x 1080 JPEG CompressedImage streams at 30 Hz, each on an image quad",
    kind: "viz",
    publisher: { bin: "stress", args: ["image", "--width", "1920", "--height", "1080", "--rate", "30", "--count", "4", "--jpeg"] },
    displays: [0, 1, 2, 3].map((k): DisplaySpec => ["compressed-image", { topic: `/stress/image_${k}/compressed`, frame: "map" }]),
    view: top,
  },
  {
    name: "cameras-4x1080p30-jpeg",
    description: "four 1920 x 1080 JPEG CompressedImage streams at 30 Hz, each on a camera display (no CameraInfo: the default field of view)",
    kind: "viz",
    publisher: { bin: "stress", args: ["image", "--width", "1920", "--height", "1080", "--rate", "30", "--count", "4", "--jpeg"] },
    displays: [0, 1, 2, 3].map((k): DisplaySpec => ["camera", { topic: `/stress/image_${k}/compressed`, compressed: true, frame: "map", distance: 1 + k }]),
    view: top,
  },
  {
    name: "many-displays-30hz",
    description: `the sustained scene at 30 Hz with ${MANY.length} displays at once (maps, clouds, scans, markers, images, sensors, TF)`,
    kind: "viz",
    publisher: { bin: "scene", args: ["--scene", "sustained", "--rate", "30"] },
    displays: MANY,
    view: top,
    settleS: 6,
  },
  {
    name: "idle",
    description: "the viewer with a grid and nothing publishing: CPU of an idle page",
    kind: "viz",
    publisher: { bin: "stress", args: ["small", "--rate", "1"] },
    displays: [["grid", {}]],
    view: top,
  },
  ...(["raw", "zlib", "zstd", "draco"] as const).flatMap((t) => [wireCloud(1280, 720, 10, t), wireCloud(1920, 1080, 10, t)]),
  ...(["raw", "png", "rvl"] as const).map((f) => wireDepth(1280, 720, 30, 4, f)),
  transport("bytes-1MB-100hz", ["bytes", "--size", "1048576", "--rate", "100"], "/stress/bytes", "std_msgs/msg/UInt8MultiArray"),
  transport("bytes-1MB-300hz", ["bytes", "--size", "1048576", "--rate", "300"], "/stress/bytes", "std_msgs/msg/UInt8MultiArray"),
  transport("bytes-16MB-10hz", ["bytes", "--size", "16777216", "--rate", "10"], "/stress/bytes", "std_msgs/msg/UInt8MultiArray"),
  transport("small-1khz", ["small", "--rate", "1000"], "/stress/small", "geometry_msgs/msg/PointStamped"),
  transport("small-10khz", ["small", "--rate", "10000"], "/stress/small", "geometry_msgs/msg/PointStamped"),
  transport("small-10khz-raw", ["small", "--rate", "10000"], "/stress/small", "geometry_msgs/msg/PointStamped", false),
];

interface FrameStats {
  frames: number;
  updateMs: number;
  renderMs: number;
  maxMs: number;
  gpuMs: number;
  gpuFrames: number;
  gpuTimer: boolean;
}

interface PageStats {
  renders: number;
  displayStats: { id: number; type: string; stats: DisplayStats }[];
  tf: Partial<DisplayStats> | null;
  frame?: FrameStats;
}

export interface StressRecord {
  schema: 1;
  scenario: "stress";
  case: string;
  description: string;
  mode: "main" | "worker";
  startedAt: string;
  windowS: number;
  publisherArgs: string[];
  /** Points (or pixels) in one message of each display; null where the case does not say. */
  pointsPerMessage: number | null;
  /** viz cases: per display, as in `sustained-rate`. */
  displays: DisplayResult[];
  /** viz cases: frames drawn per second and the mean CPU and GPU time of a frame. */
  frames: { perS: number; updateMsMean: number; renderMsMean: number; cpuMsMax: number; gpuMsMean: number | null; gpuTimer: boolean } | null;
  /** transport cases. */
  transport: { messagesPerS: number; mbPerS: number; published: number; received: number; droppedShare: number; lagMeanMs: number; handlerMsMean: number; batchesPerS: number; realignedPerS: number; reassembledPerS: number } | null;
  resources: SeriesSummaries;
  profile: { file: string; threads: ThreadProfile[] } | null;
  machine: ReturnType<typeof machineInfo>;
  browser: { version: string; renderer: string; software: boolean };
  gpuMemoryUsedMiB: number | null;
  load: { before: number[]; after: number[] };
  library: { commit: string; dirty: boolean };
  warnings: string[];
}

export interface StressSpec {
  case: StressCase;
  mode: "main" | "worker";
  windowS: number;
  allowSoftware: boolean;
  pages: PageServer;
  runId: string;
  profile: boolean;
  profileDir: string;
}

function gpuMemoryUsedMiB(): number | null {
  try {
    const out = execFileSync("nvidia-smi", ["--query-gpu=memory.used", "--format=csv,noheader,nounits"], { encoding: "utf8" });
    return Number(out.trim().split("\n")[0]);
  } catch {
    return null;
  }
}

const withWork = (s: Partial<DisplayStats>): DisplayStats => ({ workSumMs: 0, workMaxMs: 0, ...s }) as DisplayStats;

export async function executeStress(spec: StressSpec): Promise<StressRecord> {
  const c = spec.case;
  const runDir = path.join(BENCH_DIR, "results", "logs", spec.runId);
  mkdirSync(runDir, { recursive: true });
  const processes = new ProcessSet();
  const warnings: string[] = [];
  let session: BrowserSession | null = null;
  let sampler: Sampler | null = null;
  const loadBefore = loadAverage();
  const startedAt = new Date().toISOString();
  const gpuBefore = gpuMemoryUsedMiB();
  try {
    const ctx = { runDir, processes } as unknown as Parameters<typeof startRmwZenohd>[0];
    const { port, wsPort } = await startRmwZenohd(ctx, { ws: true });
    session = await launchBrowser();
    if (session.software) {
      if (!spec.allowSoftware) throw new Error(`refusing to run stress: the renderer is software (${session.renderer})`);
      warnings.push(`software renderer: ${session.renderer}`);
    }
    const page = await session.context.newPage();
    const pageLog = path.join(runDir, "page.log");
    page.on("console", (m) => appendFileSync(pageLog, `[console.${m.type()}] ${m.text()}\n`));
    page.on("pageerror", (e) => appendFileSync(pageLog, `[pageerror] ${e.message}\n`));
    const heap = new HeapProbe();
    await heap.attach(page);
    const ws = `ws://127.0.0.1:${wsPort}`;
    if (c.kind === "viz") {
      const q = new URLSearchParams({ ws, mode: spec.mode, scene: "manual" });
      await page.goto(`${spec.pages.origin}/viz.html?${q.toString()}`);
      await page.waitForFunction(() => window.__viz?.ready === true || window.__viz?.error != null, undefined, { timeout: 60000 });
      const err = await page.evaluate(() => window.__viz?.error ?? null);
      if (err) throw new Error(`page error: ${err}`);
      if (c.fixedFrame) await page.evaluate((f) => window.__viz?.setFixedFrame(f), c.fixedFrame);
      if (c.view) await page.evaluate((v) => window.__viz?.setView(v), c.view);
    } else {
      const t = c.transport as NonNullable<StressCase["transport"]>;
      const q = new URLSearchParams({ ws, mode: spec.mode, topic: t.topic, type: t.type, decode: t.decode ? "1" : "0" });
      await page.goto(`${spec.pages.origin}/stress-transport.html?${q.toString()}`);
      await page.waitForFunction(() => window.__stress?.ready === true || window.__stress?.error != null, undefined, { timeout: 60000 });
      const err = await page.evaluate(() => window.__stress?.error ?? null);
      if (err) throw new Error(`page error: ${err}`);
    }
    const ids: number[] = [];
    for (const [type, options] of c.displays ?? []) ids.push(await page.evaluate(([t, o]) => window.__viz?.addDisplay(t as string, o as Record<string, unknown>) ?? -1, [type, options] as const));
    const bin = c.publisher.bin === "stress" ? STRESS_PUBLISHER_BIN : c.publisher.bin === "wire" ? WIRE_PUBLISHER_BIN : SCENE_PUBLISHER_BIN;
    const publisher = processes.spawn("publisher", bin, c.publisher.args, { env: rosEnv(port), logPath: path.join(runDir, "publisher.log") });
    // The wire publisher renders and encodes its frames before it publishes.
    await waitForLog(publisher, /(stress|scene|wire)_publisher ready/, c.publisher.bin === "wire" ? 300000 : 60000);
    sampler = new Sampler({
      targets: () => [...processes.list().filter((m) => !m.exited).map((m) => ({ group: m.name, pid: m.pid })), { group: "harness", pid: process.pid }],
      chromiumPid: () => (session ? session.pid : null),
      jsHeapBytes: async () => {
        const own = await heap.heapBytes();
        const extra = c.kind === "viz" ? await page.evaluate(() => window.__viz?.workerHeapBytes() ?? null).catch(() => null) : null;
        return own === null && extra === null ? null : (own ?? 0) + (extra ?? 0);
      },
    });
    await sleep((c.settleS ?? 3) * 1000);
    sampler.start();
    const t0 = Date.now();
    const readViz = async (): Promise<PageStats> => (await page.evaluate(() => window.__viz?.stats() ?? {})) as unknown as PageStats;
    const readTransport = async (): Promise<Record<string, unknown> | null> => (await page.evaluate(() => window.__stress?.counts() ?? null)) as Record<string, unknown> | null;
    const readings = new Map<number, Reading[]>(ids.map((id) => [id, []]));
    const tfReadings: Reading[] = [];
    let firstViz: PageStats | null = null;
    let lastViz: PageStats | null = null;
    let firstT: Record<string, unknown> | null = null;
    let lastT: Record<string, unknown> | null = null;
    let profile: StressRecord["profile"] = null;
    const sample = async (): Promise<void> => {
      const tS = (Date.now() - t0) / 1000;
      if (c.kind === "viz") {
        const s = await readViz();
        firstViz ??= s;
        lastViz = s;
        for (const id of ids) {
          const e = s.displayStats.find((x) => x.id === id);
          if (e) readings.get(id)?.push({ tS, stats: withWork(e.stats), renders: s.renders });
        }
        if (s.tf) tfReadings.push({ tS, stats: withWork(s.tf), renders: s.renders });
      } else {
        const s = await readTransport();
        firstT ??= s;
        lastT = s;
      }
    };
    let tracing = false;
    while (Date.now() - t0 < spec.windowS * 1000) {
      await sample();
      if (spec.profile && !tracing && Date.now() - t0 > 1000) {
        tracing = true;
        await session.browser.startTracing(page, { categories: ["disabled-by-default-v8.cpu_profiler", "toplevel", "v8"] });
        await sleep(Math.min(5000, spec.windowS * 500));
        const buf = await session.browser.stopTracing();
        mkdirSync(spec.profileDir, { recursive: true });
        const file = path.join(spec.profileDir, `${c.name}-${spec.mode}.trace.json`);
        writeFileSync(file, buf);
        const parsed = JSON.parse(buf.toString("utf8")) as { traceEvents?: unknown[] } | unknown[];
        const events = (Array.isArray(parsed) ? parsed : (parsed.traceEvents ?? [])) as Parameters<typeof summarizeTrace>[0];
        profile = { file, threads: summarizeTrace(events) };
        continue;
      }
      await sleep(1000);
    }
    await sample();
    const t1 = Date.now();
    if (c.kind === "viz") {
      mkdirSync(path.join(STRESS_OUT, "media"), { recursive: true });
      await page.screenshot({ path: path.join(STRESS_OUT, "media", `${c.name}-${spec.mode}.png`) }).catch(() => undefined);
    }
    const windowS = (t1 - t0) / 1000;
    const samples = await sampler.stop();
    sampler = null;
    await processes.stop(publisher);
    const displays: DisplayResult[] = [];
    let frames: StressRecord["frames"] = null;
    let transportOut: StressRecord["transport"] = null;
    if (c.kind === "viz" && firstViz && lastViz) {
      const a = firstViz as PageStats;
      const b = lastViz as PageStats;
      (c.displays ?? []).forEach(([type], i) => {
        const r = readings.get(ids[i] as number) ?? [];
        if (r.length >= 2) displays.push(resultOf(`${type}#${i}`, r));
      });
      if (tfReadings.length >= 2) displays.push(resultOf("tf-listener", tfReadings, false));
      const fa = a.frame;
      const fb = b.frame;
      if (fa && fb) {
        const n = fb.frames - fa.frames;
        const g = fb.gpuFrames - fa.gpuFrames;
        frames = {
          perS: n / windowS,
          updateMsMean: n > 0 ? (fb.updateMs - fa.updateMs) / n : 0,
          renderMsMean: n > 0 ? (fb.renderMs - fa.renderMs) / n : 0,
          cpuMsMax: fb.maxMs,
          gpuMsMean: g > 0 ? (fb.gpuMs - fa.gpuMs) / g : null,
          gpuTimer: fb.gpuTimer,
        };
      }
    } else if (firstT && lastT) {
      type Counts = { messages: number; bytes: number; lastSeq: number; lagSumMs: number; handlerMs: number; session: Record<string, number | undefined> };
      const a = firstT as unknown as Counts;
      const b = lastT as unknown as Counts;
      const received = b.messages - a.messages;
      const published = b.lastSeq - a.lastSeq;
      transportOut = {
        messagesPerS: received / windowS,
        mbPerS: (b.bytes - a.bytes) / windowS / 1e6,
        published,
        received,
        droppedShare: published > 0 ? Math.max(0, published - received) / published : 0,
        lagMeanMs: received > 0 ? (b.lagSumMs - a.lagSumMs) / received : 0,
        handlerMsMean: received > 0 ? (b.handlerMs - a.handlerMs) / received : 0,
        batchesPerS: ((b.session["batchesReceived"] ?? 0) - (a.session["batchesReceived"] ?? 0)) / windowS,
        realignedPerS: ((b.session["payloadsRealigned"] ?? 0) - (a.session["payloadsRealigned"] ?? 0)) / windowS,
        reassembledPerS: ((b.session["messagesReassembled"] ?? 0) - (a.session["messagesReassembled"] ?? 0)) / windowS,
      };
    }
    return {
      schema: 1,
      scenario: "stress",
      case: c.name,
      description: c.description,
      mode: spec.mode,
      startedAt,
      windowS,
      publisherArgs: c.publisher.args,
      pointsPerMessage: c.pointsPerMessage ?? null,
      displays,
      frames,
      transport: transportOut,
      resources: summarizeSamples(samples, t0, t1),
      profile,
      machine: machineInfo(),
      browser: { version: session.version, renderer: session.renderer, software: session.software },
      gpuMemoryUsedMiB: gpuBefore,
      load: { before: loadBefore, after: loadAverage() },
      library: gitCommit(REPO_ROOT),
      warnings,
    };
  } finally {
    if (sampler) await sampler.stop().catch(() => undefined);
    await cleanupRun(processes, session);
  }
}

export function appendStress(record: StressRecord): string {
  mkdirSync(STRESS_OUT, { recursive: true });
  const file = path.join(STRESS_OUT, `${record.case}.jsonl`);
  appendFileSync(file, JSON.stringify(record) + "\n");
  return file;
}

const f = (v: number | null | undefined, d = 1): string => (v === null || v === undefined || !Number.isFinite(v) ? "-" : v.toFixed(d));

/** One line per record: the figures the audit compares. */
export function stressLine(r: StressRecord): string {
  const cpu = (g: string): string => f(r.resources.cpuPercent[g]?.mean, 0);
  const head = `${r.case} [${r.mode}]`;
  const res = `renderer ${cpu("chromium-renderer")}% gpu-proc ${cpu("chromium-gpu")}% router ${cpu("router")}% heap ${f(r.resources.jsHeapMb.max)} MB`;
  if (r.transport) {
    const t = r.transport;
    return `${head}: ${f(t.messagesPerS, 0)} msg/s ${f(t.mbPerS)} MB/s dropped ${f(t.droppedShare * 100)}% lag ${f(t.lagMeanMs)} ms handler ${f(t.handlerMsMean, 3)} ms; ${res}`;
  }
  const pts = (x: DisplayResult): string => (r.pointsPerMessage ? ` ${f((x.handled * r.pointsPerMessage) / r.windowS / 1e6, 2)} Mpts/s` : "");
  const d = r.displays.map((x) => `${x.display}: ${x.handled}/${x.published}${pts(x)} drop ${f(x.droppedShare * 100)}% conflated ${f((x.conflatedShare ?? 0) * 100)}% handler ${f(x.workMeanMs, 2)}/${f(x.workMaxMs, 1)} ms lag ${f(x.lagMeanMs)} ms slope ${f(x.lagSlopeMsPerS, 2)}`).join("; ");
  const fr = r.frames ? `frames ${f(r.frames.perS)}/s update ${f(r.frames.updateMsMean, 2)} ms render ${f(r.frames.renderMsMean, 2)} ms max ${f(r.frames.cpuMsMax)} ms gpu ${f(r.frames.gpuMsMean, 2)} ms` : "no frame stats";
  return `${head}: ${fr}; ${res}\n    ${d}`;
}
