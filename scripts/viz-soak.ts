// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Long-session probe of the viewer: one page and one long-lived viewer per mode, with every built-in display type
// added and removed over many cycles, and a check after each step that the canvas presents what the viewer drew.
// A marker (a magenta square whose side changes at every check) is drawn by a display that stays on the page; the
// probe screenshots the page and measures the square, so a viewer that renders while nothing reaches the screen fails.
// Per cycle it also records the JS heaps, the GPU resources the renderer holds, the GPU memory in use, the round trip of a
// stats request (a Worker's message backlog), context losses and console messages. A control phase runs the same page
// for the same wall time with the marker changing and no display added or removed, which separates cycling from time.
// The run also fails when the renderer still holds geometries or textures after every display was removed. When the
// machine's GPU has little free memory (`GPU free` in the log), Chromium can stop presenting the canvas after enough
// display content has been uploaded, whatever the library does; the log prints the free memory at a failure.
// Run with `pixi run -e bench viz-soak [--modes worker,main] [--cycles 220] [--phases cycle,control]
// [--cases a,b] [--no-panels] [--burst frames] [--burst-mode both|render|shot] [--headed] [--software]`; the records go to bench/out/soak/<mode>-<phase>.jsonl.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { PNG } from "pngjs";
import type { CDPSession, Page } from "playwright";
import { rosEnv, startRmwZenohd } from "../bench/src/arms/common.js";
import { robotPackageUrls, startRobotStatePublisher } from "../bench/src/robot.js";
import { launchBrowser } from "../bench/src/browser.js";
import { buildPages, servePages } from "../bench/src/pages.js";
import { BENCH_DIR, INTERACTIVE_SERVER_BIN, RESULTS_DIR, SCENE_PUBLISHER_BIN } from "../bench/src/paths.js";
import { startWirePublishers, wireAvailable } from "../bench/src/wire.js";
import { PACKAGE_URLS } from "../bench/src/sustained.js";
import { ProcessSet, sleep, waitForLog } from "../bench/src/proc.js";
import { cleanupRun } from "../bench/src/runner.js";
import type { ArmStartContext } from "../bench/src/arm.js";
import { CASES, VIEWS } from "./viz-cases.js";

const MARKER_COLOUR = 0xff00ff;
/** The marker's side in metres at step `n`: it cycles through 24 sizes, so consecutive checks differ. */
const markerSide = (n: number): number => 2 + (n % 24) * 0.15;

interface Step {
  /** The marker is drawn at its current side where the screenshot shows it. */
  ok: boolean;
  /** Pixels of the screenshot that differ from the previous clean one (a check with displays present only). */
  changed?: number;
  /** The marker's measured side and its expected side in pixels (diagnostics). */
  side?: { measured: number | null; expected: number };
  /** Screenshots it took to see the marker at its size (1 when the first showed it). */
  tries: number;
}

interface Picture {
  width: number;
  height: number;
  data: Uint8Array;
}

const decode = (png: Buffer): Picture => PNG.sync.read(png);

const isMarker = (p: Picture, x: number, y: number): boolean => {
  if (x < 0 || y < 0 || x >= p.width || y >= p.height) return false;
  const i = (y * p.width + x) * 4;
  const r = p.data[i] as number;
  const g = p.data[i + 1] as number;
  const b = p.data[i + 2] as number;
  // Antialiasing blends a one-pixel line into the background, so marker pixels range from dim to full magenta.
  return r - g > 40 && b - g > 40 && Math.abs(r - b) < 30;
};

/** The bounding box of the marker pixels of a picture, or null when there are too few. */
function markerBox(p: Picture): { cx: number; cy: number; side: number } | null {
  let minX = Infinity;
  let maxX = -1;
  let minY = Infinity;
  let maxY = -1;
  let count = 0;
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      if (!isMarker(p, x, y)) continue;
      count++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (count < 20) return null;
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, side: Math.max(maxX - minX, maxY - minY) + 1 };
}

/** Whether a marker pixel lies within `tol` pixels of (x, y) along the row (`horizontal`) or the column. */
function lineAt(p: Picture, x: number, y: number, horizontal: boolean, tol: number): boolean {
  for (let d = -tol; d <= tol; d++) if (horizontal ? isMarker(p, x + d, y) : isMarker(p, x, y + d)) return true;
  return false;
}

/** The marker's four edges are at half its side from its centre and nothing marker-coloured lies just inside them. */
function markerAt(p: Picture, cx: number, cy: number, sidePx: number): boolean {
  const h = sidePx / 2;
  const edges = lineAt(p, Math.round(cx - h), Math.round(cy), true, 3) && lineAt(p, Math.round(cx + h), Math.round(cy), true, 3) && lineAt(p, Math.round(cx), Math.round(cy - h), false, 3) && lineAt(p, Math.round(cx), Math.round(cy + h), false, 3);
  const inner = Math.max(0, h - 10);
  const clear = !lineAt(p, Math.round(cx - inner), Math.round(cy), true, 2) && !lineAt(p, Math.round(cx + inner), Math.round(cy), true, 2);
  return edges && clear;
}

/** Pixels that differ clearly between two pictures of the same size. */
function changedPixels(a: Picture, b: Picture): number {
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (Math.abs((a.data[i] as number) - (b.data[i] as number)) + Math.abs((a.data[i + 1] as number) - (b.data[i + 1] as number)) + Math.abs((a.data[i + 2] as number) - (b.data[i + 2] as number)) > 60) n++;
  }
  return n;
}

interface Gpu {
  geometries: number;
  textures: number;
  programs: number;
}

interface Snapshot {
  renders: number;
  displays: number;
  gpu: Gpu | null;
  contextLosses: number;
  heapBytes: number | null;
  /** Round trip of a stats request in milliseconds. */
  statsRttMs: number;
}

function gpuMemoryMiB(): number | null {
  try {
    return Number(execFileSync("nvidia-smi", ["--query-gpu=memory.used", "--format=csv,noheader,nounits"], { encoding: "utf8" }).trim().split("\n")[0]);
  } catch {
    return null;
  }
}

/** MiB of GPU memory free on the machine's first GPU, or null without `nvidia-smi`. */
function gpuFreeMiB(): number | null {
  try {
    const [used, total] = execFileSync("nvidia-smi", ["--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"], { encoding: "utf8" }).trim().split("\n")[0]!.split(",").map(Number);
    return (total as number) - (used as number);
  } catch {
    return null;
  }
}

async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(async () => {
    const t0 = performance.now();
    const s = (await window.__viz?.stats()) as unknown as { renders: number; displays: number; gpu: Gpu | null; contextLosses: number; heapBytes?: number | null };
    const rtt = performance.now() - t0;
    return { renders: s.renders, displays: s.displays, gpu: s.gpu, contextLosses: s.contextLosses, heapBytes: s.heapBytes ?? null, statsRttMs: rtt };
  });
}

async function pageHeap(cdp: CDPSession): Promise<number> {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return metrics.find((m) => m.name === "JSHeapUsedSize")?.value ?? 0;
}

/** Draws a frame and waits until the browser has had time to put it on screen. */
async function present(page: Page): Promise<void> {
  await page.evaluate(() => window.__viz?.renderNow());
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
  await sleep(100);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      modes: { type: "string", default: "worker,main" },
      cycles: { type: "string", default: "220" },
      phases: { type: "string", default: "cycle,control" },
      cases: { type: "string" },
      "no-panels": { type: "boolean", default: false },
      headed: { type: "boolean", default: false },
      software: { type: "boolean", default: false },
      burst: { type: "string", default: "0" },
      "burst-mode": { type: "string", default: "both" },
      out: { type: "string" },
    },
  });
  const cycles = Number(values.cycles);
  const burst = Number(values.burst);
  const burstMode = values["burst-mode"] as "both" | "render" | "shot";
  const outDir = values.out ?? path.join(BENCH_DIR, "out", "soak");
  mkdirSync(outDir, { recursive: true });
  const only = values.cases ? new Set(values.cases.split(",")) : null;
  const cases = CASES.filter((c) => (only ? only.has(c.name) : c.optIn !== true)).filter((c) => !(values["no-panels"] && c.panel)).filter((c) => c.wire !== true || wireAvailable());
  if (cases.length === 0) throw new Error("no cases selected");

  await buildPages();
  const pages = await servePages();
  const processes = new ProcessSet();
  const failures: string[] = [];
  try {
    const runDir = path.join(RESULTS_DIR, "logs", `viz-soak-${Date.now()}`);
    mkdirSync(runDir, { recursive: true });
    const { port, wsPort } = await startRmwZenohd({ runDir, processes } as unknown as ArmStartContext, { ws: true });
    const publisher = processes.spawn("publisher", SCENE_PUBLISHER_BIN, ["--scene", "displays"], { env: rosEnv(port), logPath: path.join(runDir, "publisher.log") });
    await waitForLog(publisher, /scene_publisher ready/, 60000);
    // The interactive marker server of the interactive-markers case.
    const imServer = processes.spawn("interactive-server", INTERACTIVE_SERVER_BIN, ["--namespace", "/scene/im"], { env: rosEnv(port), logPath: path.join(runDir, "interactive-server.log") });
    await waitForLog(imServer, /interactive_server ready/, 60000);
    if (cases.some((c) => c.wire)) await startWirePublishers(processes, rosEnv(port), runDir);
    await startRobotStatePublisher(processes, rosEnv(port), runDir);
    const origin = pages.origin;
    const options = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === PACKAGE_URLS ? robotPackageUrls(origin) : v]));
    let cycleElapsedMs = 0;

    for (const mode of (values.modes ?? "").split(",") as ("main" | "worker")[]) {
      for (const phase of (values.phases ?? "").split(",") as ("cycle" | "control")[]) {
        const browser = await launchBrowser(values.software ? ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : [], { headless: !values.headed });
        const logs: string[] = [];
        try {
          const page = await browser.context.newPage();
          page.on("console", (m) => {
            if (m.location().url.endsWith("/favicon.ico")) return;
            if (m.type() === "error" || m.type() === "warning" || /context|lost/i.test(m.text())) logs.push(`[console.${m.type()}] ${m.text()}`);
          });
          page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
          await page.goto(`${origin}/viz.html?${new URLSearchParams({ ws: `ws://127.0.0.1:${wsPort}`, mode, scene: "manual" }).toString()}`);
          await page.waitForFunction(() => window.__viz?.ready === true || window.__viz?.error != null, undefined, { timeout: 60000 });
          const err = await page.evaluate(() => window.__viz?.error ?? null);
          if (err) throw new Error(`${mode}: page error: ${err}`);
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Performance.enable");
          await page.evaluate((v) => window.__viz?.setView(v), VIEWS.top as Record<string, unknown>);
          const marker = (await page.evaluate((c) => window.__viz?.addDisplay("grid", { cells: 1, cellSize: 3, color: c, alpha: 1 }) ?? -1, MARKER_COLOUR)) as number;
          let step = 0;
          let calibration: { cx: number; cy: number; pxPerMetre: number } | null = null;
          let clean: Picture | null = null;

          /** Sets the marker to its next size and looks for it in screenshots of the page. */
          const check = async (): Promise<Step> => {
            const side = markerSide(step++);
            await page.evaluate(([id, s]) => window.__viz?.setDisplayOptions(id as number, { cellSize: s }), [marker, side] as const);
            let tries = 0;
            let ok = false;
            let shot: Picture | null = null;
            for (; tries < 3 && !ok; tries++) {
              await present(page);
              shot = decode(await page.screenshot({ type: "png" }));
              if (!calibration) {
                const box = markerBox(shot);
                if (box) calibration = { cx: box.cx, cy: box.cy, pxPerMetre: box.side / side };
              }
              ok = calibration !== null && markerAt(shot, calibration.cx, calibration.cy, side * calibration.pxPerMetre);
              if (!ok) await sleep(300);
            }
            if (shot) clean = shot;
            const cal = calibration as { pxPerMetre: number } | null;
            return { ok, tries, side: { measured: shot ? (markerBox(shot)?.side ?? null) : null, expected: Math.round(side * (cal?.pxPerMetre ?? 0)) } };
          };
          const records: Record<string, unknown>[] = [];
          const started = Date.now();
          const record = async (extra: Record<string, unknown>): Promise<void> => {
            const snap = await snapshot(page);
            records.push({ tMs: Date.now() - started, ...extra, ...snap, pageHeapBytes: await pageHeap(cdp), gpuMiB: gpuMemoryMiB() });
          };
          await check();
          await record({ cycle: 0, name: "start" });
          let firstFail = -1;
          let failed = 0;

          if (phase === "cycle") {
            for (let n = 1; n <= cycles; n++) {
              const c = cases[(n - 1) % cases.length]!;
              let added: number[] = [];
              let panel = -1;
              if (c.panel) {
                panel = (await page.evaluate((o) => window.__viz?.addPanel(o) ?? -1, options(c.panel))) as number;
                await sleep(c.waitMs ?? 500);
              } else {
                await page.evaluate((v) => window.__viz?.setView(v), VIEWS[c.view] as Record<string, unknown>);
                added = (await Promise.all(c.displays.map(([type, o]) => page.evaluate(([t, opts]) => window.__viz?.addDisplay(t as string, opts as Record<string, unknown>) ?? -1, [type, options(o)] as const)))) as number[];
                const deadline = Date.now() + 3000;
                for (;;) {
                  const s = (await page.evaluate(() => window.__viz?.stats())) as unknown as { tf: { messages: number } | null; displayStats: { id: number; stats: { messages: number } }[] };
                  const ready = added.every((id, i) => {
                    const type = (c.displays[i] as [string, unknown])[0];
                    if (type === "grid" || type === "axes") return true;
                    if (type === "tf") return (s.tf?.messages ?? 0) > 0;
                    return (s.displayStats.find((d) => d.id === id)?.stats.messages ?? 0) > 0;
                  });
                  if (ready || Date.now() > deadline) break;
                  await sleep(150);
                }
                await sleep(Math.min(c.waitMs ?? 300, 600));
              }
              const before: Picture | null = clean;
              await present(page);
              const shown = decode(await page.screenshot({ type: "png" }));
              const gpuWithDisplays = (await snapshot(page)).gpu;
              // A burst of frames drawn with `renderNow` and screenshotted at 8 per second, as a recording does.
              for (let i = 0; i < burst; i++) {
                const t0 = Date.now();
                await page.evaluate((v) => window.__viz?.setView(v), { ...(VIEWS[c.view] as Record<string, unknown>), yaw: (VIEWS[c.view].yaw ?? 0) + i * 0.05 });
                if (burstMode !== "shot") await page.evaluate(() => window.__viz?.renderNow());
                if (burstMode !== "render") await page.screenshot({ type: "jpeg", quality: 80 });
                await sleep(Math.max(0, 125 - (Date.now() - t0)));
              }
              const withDisplays: Step = { ok: before === null || changedPixels(before, shown) > 300, changed: before ? changedPixels(before, shown) : 0, tries: 1 };
              for (const id of added) await page.evaluate((i) => window.__viz?.removeDisplay(i), id);
              if (panel >= 0) await page.evaluate((i) => window.__viz?.removePanel(i), panel);
              await page.evaluate((v) => window.__viz?.setView(v), VIEWS.top as Record<string, unknown>);
              await sleep(100);
              const afterRemove = await check();
              const ok = afterRemove.ok;
              if (!ok) {
                failed++;
                if (firstFail < 0) firstFail = n;
                if (failed <= 3) writeFileSync(path.join(outDir, `${mode}-${phase}-fail-${n}.png`), await page.screenshot({ type: "png" }));
              }
              await record({ cycle: n, name: c.name, ok, withDisplays, afterRemove, gpuWithDisplays });
              if (n % 10 === 0 || !ok) console.log(`${mode}/${phase} cycle ${n}/${cycles} (${c.name}): ${ok ? "presented" : `NOT PRESENTED ${JSON.stringify({ withDisplays, afterRemove })}, GPU free ${gpuFreeMiB()} MiB`}`);
            }
            cycleElapsedMs = Date.now() - started;
          } else {
            const budget = cycleElapsedMs > 0 ? cycleElapsedMs : cycles * 3000;
            let n = 0;
            while (Date.now() - started < budget) {
              n++;
              const s = await check();
              if (!s.ok) {
                failed++;
                if (firstFail < 0) firstFail = n;
              }
              await sleep(1500);
              if (n % 5 === 0 || !s.ok) {
                await record({ cycle: n, name: "idle", ok: s.ok, withDisplays: s });
                if (n % 20 === 0 || !s.ok) console.log(`${mode}/${phase} check ${n} (${Math.round((Date.now() - started) / 1000)} s of ${Math.round(budget / 1000)} s): ${s.ok ? "presented" : `NOT PRESENTED ${JSON.stringify(s)}`}`);
              }
            }
          }
          const file = path.join(outDir, `${mode}-${phase}.jsonl`);
          writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
          const last = records[records.length - 1] as Record<string, unknown>;
          const first = records[0] as Record<string, unknown>;
          const stuck = failed > 0;
          if (phase === "cycle") {
            await sleep(500);
            await present(page);
            const end = await snapshot(page);
            const start = first["gpu"] as Gpu | null;
            // Three keeps one shared quad geometry once any sprite has been drawn.
            if (start && end.gpu && (end.gpu.geometries > start.geometries + 1 || end.gpu.textures > start.textures)) failures.push(`${mode}/${phase}: the renderer holds ${JSON.stringify(end.gpu)} after every display was removed (${JSON.stringify(start)} at the start)`);
          }
          console.log(`${mode}/${phase}: ${records.length - 1} records, ${failed} failed checks (first at ${firstFail}), ${Math.round((Date.now() - started) / 1000)} s -> ${file}`);
          console.log(`  gpu ${JSON.stringify(first["gpu"])} -> ${JSON.stringify(last["gpu"])}, heap ${first["heapBytes"] ?? first["pageHeapBytes"]} -> ${last["heapBytes"] ?? last["pageHeapBytes"]}, gpuMiB ${first["gpuMiB"]} -> ${last["gpuMiB"]}, context losses ${last["contextLosses"]}, last stats rtt ${(last["statsRttMs"] as number).toFixed(1)} ms`);
          if (stuck) failures.push(`${mode}/${phase}: ${failed} checks did not present (first at ${firstFail})`);
          if ((last["contextLosses"] as number) > 0) failures.push(`${mode}/${phase}: ${last["contextLosses"]} context losses`);
        } finally {
          for (const l of logs.slice(0, 20)) console.log(`  ${mode}/${phase} ${l}`);
          if (logs.length > 0) failures.push(`${mode}/${phase}: ${logs.length} console messages`);
          await browser.close();
        }
      }
    }
  } finally {
    await pages.close();
    await cleanupRun(processes, null);
  }
  console.log(failures.length === 0 ? "viz soak: ok" : `viz soak: FAILED\n  ${failures.join("\n  ")}`);
  process.exitCode = failures.length === 0 ? 0 : 1;
}

await main();
