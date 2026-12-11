// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Browser-tier test of the displays: a private router, an rclcpp publisher of a scene
// (bench/publisher's scene_publisher, and a second one for a 4000 x 4000 map) and headless Chromium with the viewer, in Worker and in
// main-thread mode. Each display is added in turn, waited for until it has received messages, and
// drawn; one PNG per display and mode goes to bench/out/media/<mode>/<display>.png. The run
// fails on a console error or warning, on a display that received nothing, and on a picture that
// does not differ from the same view with only the grid, and when the two modes' pixel counts of a case differ by more than a factor of 10. Every case runs on a page of
// its own. Run with `pixi run viz-screenshots`; `--gallery` instead records the README's display gallery (scripts/viz-gallery-cases.ts).

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import jpeg from "jpeg-js";
import type { Page } from "playwright";
import type { ToolEvent } from "../src/viz/index.js";
import { rosEnv, startRmwZenohd } from "../bench/src/arms/common.js";
import { robotPackageUrls, startRobotStatePublisher } from "../bench/src/robot.js";
import { launchBrowser } from "../bench/src/browser.js";
import { buildPages, servePages } from "../bench/src/pages.js";
import { BENCH_DIR, INTERACTIVE_SERVER_BIN, RESULTS_DIR, SCENE_PUBLISHER_BIN } from "../bench/src/paths.js";
import { startWirePublishers, wireAvailable } from "../bench/src/wire.js";
import { NAV2_DISPLAYS, PACKAGE_URLS } from "../bench/src/sustained.js";
import { CASES, VIEWS, type Case } from "./viz-cases.js";
import { GALLERY } from "./viz-gallery-cases.js";
import { Session } from "../src/zenoh/index.js";
import { createNode } from "../src/ros/index.js";
import { registerNav2Definitions } from "../src/nav2/index.js";
import { ProcessSet, sleep, waitForLog } from "../bench/src/proc.js";
import { cleanupRun } from "../bench/src/runner.js";
import type { ArmStartContext } from "../bench/src/arm.js";

/** Records `seconds` of the page as frames and encodes them as a GIF at most 800 px wide and 3 MB (ffmpeg on the PATH). */
async function recordGif(page: Page, file: string, seconds: number, orbit: boolean, view: Record<string, unknown>, shoot?: () => Promise<Buffer>): Promise<number> {
  const dir = mkdtempSync(path.join(tmpdir(), "viz-gif-"));
  const fps = 8;
  try {
    const frames = seconds * fps;
    const start = Date.now();
    for (let i = 0; i < frames; i++) {
      if (orbit) await page.evaluate((v) => window.__viz?.setView(v), { ...view, yaw: ((view["yaw"] as number) ?? 0) + (i / frames) * Math.PI * 0.8 });
      await page.evaluate(() => window.__viz?.renderNow());
      writeFileSync(path.join(dir, `f${String(i).padStart(4, "0")}.jpg`), shoot ? await shoot() : await page.screenshot({ type: "jpeg", quality: 80 }));
      const wait = start + ((i + 1) * 1000) / fps - Date.now();
      if (wait > 0) await sleep(wait);
    }
    const real = (Date.now() - start) / 1000;
    for (const width of [800, 640, 480]) {
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(frames / real), "-i", path.join(dir, "f%04d.jpg"), "-vf", `scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`, file]);
      if (statSync(file).size < 3_000_000) break;
    }
    return statSync(file).size;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Pixels of a JPEG screenshot that are not near black. */
function litPixels(a: Buffer): { lit: number; total: number } {
  const x = jpeg.decode(a, { useTArray: true, formatAsRGBA: true });
  let n = 0;
  for (let i = 0; i < x.data.length; i += 4) if ((x.data[i] as number) + (x.data[i + 1] as number) + (x.data[i + 2] as number) > 90) n++;
  return { lit: n, total: x.data.length / 4 };
}

/** Pixels that differ clearly between two JPEG screenshots. */
function changedPixels(a: Buffer, b: Buffer): number {
  const x = jpeg.decode(a, { useTArray: true, formatAsRGBA: true });
  const y = jpeg.decode(b, { useTArray: true, formatAsRGBA: true });
  let n = 0;
  for (let i = 0; i < x.data.length; i += 4) {
    const d = Math.abs((x.data[i] as number) - (y.data[i] as number)) + Math.abs((x.data[i + 1] as number) - (y.data[i + 1] as number)) + Math.abs((x.data[i + 2] as number) - (y.data[i + 2] as number));
    if (d > 60) n++;
  }
  return n;
}

interface Stats {
  panels?: { id: number; stats: { messages: number }; width: number; height: number; uploads: { zeroCopy: number; copied: number; bitmaps: number } }[];
  renders: number;
  displayStats: { id: number; type: string; stats: { messages: number } }[];
  tf: { messages: number } | null;
}

async function stats(page: Page): Promise<Stats> {
  return (await page.evaluate(() => window.__viz?.stats() ?? {})) as unknown as Stats;
}

/** The checks of a case with `follow`: tracking a moving frame, zoom keeping it, a drag dropping it once. */
async function followChecks(page: Page, mode: string, name: string, frame: string): Promise<string[]> {
  const problems: string[] = [];
  const view = async (): Promise<{ target: { x: number; y: number }; follow: { frame: string } | null; scale: number }> => {
    await page.evaluate(() => window.__viz?.renderNow());
    await sleep(200);
    return (await page.evaluate(() => window.__viz?.getView())) as never;
  };
  const origin = async (): Promise<{ x: number; y: number }> => (await page.evaluate((f) => window.__viz?.frameOrigin("map", f), frame)) as { x: number; y: number };
  await page.evaluate((f) => window.__viz?.setView({ follow: { frame: f } }), frame);
  await sleep(1000);
  const a = await view();
  await sleep(3000);
  const b = await view();
  const at = await origin();
  const moved = Math.hypot(b.target.x - a.target.x, b.target.y - a.target.y);
  const off = Math.hypot(b.target.x - at.x, b.target.y - at.y);
  console.log(`${mode}/${name}: the focal point moved ${moved.toFixed(2)} m in 3 s and is ${off.toFixed(2)} m from ${frame}`);
  if (a.follow?.frame !== frame) problems.push(`${mode}/${name}: the view does not report following ${frame}`);
  if (moved < 0.3) problems.push(`${mode}/${name}: the focal point did not follow the moving frame (moved ${moved.toFixed(2)} m)`);
  if (off > 0.4) problems.push(`${mode}/${name}: the focal point is ${off.toFixed(2)} m from ${frame}`);
  const box = (await page.locator("canvas").first().boundingBox()) as { x: number; y: number; width: number; height: number };
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  // Scrolling pans the top-down view; ctrl plus scroll zooms it.
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -120);
  await page.keyboard.up("Control");
  await sleep(500);
  const zoomed = await view();
  if (zoomed.scale <= b.scale || zoomed.follow?.frame !== frame) problems.push(`${mode}/${name}: ctrl plus scroll must zoom and keep following (scale ${b.scale} -> ${zoomed.scale}, follow ${JSON.stringify(zoomed.follow)})`);
  const drops = await page.evaluate(() => window.__viz?.followDrops() ?? -1);
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(cx + 80, cy + 40, { steps: 5 });
  await page.mouse.up({ button: "right" });
  await sleep(500);
  const dropped = await view();
  const events = await page.evaluate(() => window.__viz?.followDrops() ?? -1);
  if (dropped.follow !== null || events !== drops + 1) problems.push(`${mode}/${name}: a drag must drop following once (follow ${JSON.stringify(dropped.follow)}, events ${drops} -> ${events})`);
  const held = await view();
  await sleep(1500);
  const later = await view();
  if (Math.hypot(later.target.x - held.target.x, later.target.y - held.target.y) > 1e-6) problems.push(`${mode}/${name}: the focal point kept moving after the drop`);
  return problems;
}

/** The checks of a case with `tool`: the events of the tool's clicks on the canvas, through the page's real input path. */
async function toolChecks(page: Page, mode: string, name: string, tool: NonNullable<Case["tool"]>): Promise<string[]> {
  const box = (await page.locator("canvas").first().boundingBox()) as { x: number; y: number; width: number; height: number };
  const scale = (VIEWS.top as { scale: number }).scale;
  await page.evaluate((t) => window.__viz?.setTool({ type: t }), tool.type);
  for (const [x, y] of tool.clicks) {
    const px = box.x + box.width / 2 + x * scale;
    const py = box.y + box.height / 2 - y * scale;
    await page.mouse.move(px, py);
    await page.mouse.down();
    await sleep(80);
    await page.mouse.up();
    await sleep(300);
  }
  await sleep(500);
  const events = (await page.evaluate(() => window.__viz?.toolEvents() ?? [])) as ToolEvent[];
  const problem = tool.check(events);
  console.log(`${mode}/${name}: ${events.length} tool events${problem ? `, ${problem}` : ""}`);
  return problem ? [`${mode}/${name}: ${problem}`] : [];
}

/**
 * Draws a frame and waits until the browser has had time to put it on screen: a frame that the canvas has produced reaches a
 * screenshot only after a few of the page's own animation frames, so a screenshot taken sooner can show the frame before.
 */
async function presented(page: Page): Promise<void> {
  await page.evaluate(() => window.__viz?.renderNow());
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
  await sleep(100);
}

/** The number of pages after which the browser is restarted. */
const CASES_PER_BROWSER = 6;

/** Pixels that differ from the grid alone, per `<mode>/<case>`. */
const changedByCase = new Map<string, number>();

/** The largest ratio between the two modes' pixel counts of one case that is not a mismatch (both draw the same scene; timing moves the counts a little). */
const MODE_RATIO_LIMIT = 10;

/** Cases whose two modes' pictures differ far more than timing explains show a stale or wrong picture in one of them. */
function modeMismatches(): string[] {
  const out: string[] = [];
  for (const [key, worker] of changedByCase) {
    if (!key.startsWith("worker/")) continue;
    const name = key.slice("worker/".length);
    const main = changedByCase.get(`main/${name}`);
    if (main === undefined) continue;
    const hi = Math.max(worker, main);
    const lo = Math.max(1, Math.min(worker, main));
    if (hi / lo > MODE_RATIO_LIMIT) out.push(`${name}: the worker picture differs from the grid in ${worker} pixels and the main-thread picture in ${main}`);
  }
  return out;
}

async function runMode(origin: string, ws: string, mode: "main" | "worker", outDir: string, only: Set<string> | null, domain = 0): Promise<string[]> {
  const problems: string[] = [];
  let session = await launchBrowser();
  let pages = 0;
  try {
    const logs: string[] = [];
    // Each case runs on a page of its own: the picture of one case cannot carry state of an earlier one, and a page whose canvas
    // stops presenting frames fails only the case it serves. Long sessions on one page are checked by `viz-soak`.
    const openPage = async (): Promise<{ page: Page; shot: () => Promise<Buffer> } | null> => {
      // Chromium keeps the GPU memory of the content it has drawn. On a GPU with little free memory a browser that has drawn many cases stops
      // presenting its canvases; a new browser every CASES_PER_BROWSER pages starts from an empty GPU process.
      if (pages > 0 && pages % CASES_PER_BROWSER === 0) {
        await session.close();
        session = await launchBrowser();
      }
      pages++;
      const page = await session.context.newPage();
      page.on("console", (m) => {
        if (m.location().url.endsWith("/favicon.ico")) return;
        if (m.type() === "error" || m.type() === "warning") logs.push(`[console.${m.type()}] ${m.text()}`);
      });
      page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
      await page.goto(`${origin}/viz.html?${new URLSearchParams({ ws, mode, scene: "manual", domain: String(domain) }).toString()}`);
      await page.waitForFunction(() => window.__viz?.ready === true || window.__viz?.error != null, undefined, { timeout: 60000 });
      const err = await page.evaluate(() => window.__viz?.error ?? null);
      if (err) {
        problems.push(`${mode}: page error: ${err}`);
        return null;
      }
      const shot = async (): Promise<Buffer> => {
        await presented(page);
        return page.screenshot({ type: "jpeg", quality: 90 });
      };
      await page.evaluate(() => window.__viz?.addDisplay("grid", { cells: 16, cellSize: 1, color: 0x555555 }));
      return { page, shot };
    };
    mkdirSync(path.join(outDir, mode), { recursive: true });
    const options = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === PACKAGE_URLS ? robotPackageUrls(origin) : v]));
    for (const c of CASES.filter((x) => (only === null ? x.optIn !== true : only.has(x.name)) && (x.wire !== true || wireAvailable()))) {
      const opened = await openPage();
      if (!opened) break;
      const { page, shot } = opened;
      try {
        if (c.panel) {
          const id = (await page.evaluate((o) => window.__viz?.addPanel(o) ?? -1, options(c.panel))) as number;
          const limit = Date.now() + 15000;
          let seen = false;
          while (Date.now() < limit && !seen) {
            seen = ((await stats(page)).panels?.find((p) => p.id === id)?.stats.messages ?? 0) > 0;
            if (!seen) await sleep(250);
          }
          if (!seen) problems.push(`${mode}/${c.name}: the panel received no message within 15 s`);
          await sleep(c.waitMs ?? 800);
          const canvas = page.locator("canvas").last();
          const png = path.join(outDir, mode, `${c.name}.png`);
          await canvas.screenshot({ path: png, type: "png" });
          const { lit, total } = litPixels(await canvas.screenshot({ type: "jpeg", quality: 90 }));
          const panel = (await stats(page)).panels?.find((p) => p.id === id);
          console.log(`${mode}/${c.name}: ${lit} of ${total} pixels lit (${panel?.stats.messages} messages, ${panel?.width}x${panel?.height}, uploads ${JSON.stringify(panel?.uploads)}) -> ${png}`);
          if (lit < total * 0.1) problems.push(`${mode}/${c.name}: the panel shows almost nothing (${lit} of ${total} pixels lit)`);
          if (c.gif) {
            const gif = path.join(outDir, mode, `${c.name}.gif`);
            const bytes = await recordGif(page, gif, c.gif.seconds, false, {}, () => canvas.screenshot({ type: "jpeg", quality: 80 }));
            console.log(`${mode}/${c.name}: ${gif} (${(bytes / 1e6).toFixed(2)} MB)`);
          }
          await page.evaluate((i) => window.__viz?.removePanel(i), id);
          continue;
        }
        await page.evaluate((v) => window.__viz?.setView(v), VIEWS[c.view] as Record<string, unknown>);
        // The first screenshot of a page can predate its first frame; the second shows the grid alone.
        await shot();
        const baseline = await shot();
        const ids = await Promise.all(c.displays.map(([type, o]) => page.evaluate(([t, opts]) => window.__viz?.addDisplay(t as string, opts as Record<string, unknown>) ?? -1, [type, options(o)] as const)));
        // Wait until every display that subscribes has handled a message, and the TF tree exists.
        const deadline = Date.now() + 15000;
        let ready = false;
        while (Date.now() < deadline && !ready) {
          const s = await stats(page);
          ready = ids.every((id, i) => {
            const type = (c.displays[i] as [string, unknown])[0];
            if (type === "grid" || type === "axes") return true;
            if (type === "tf") return (s.tf?.messages ?? 0) > 0;
            return (s.displayStats.find((d) => d.id === id)?.stats.messages ?? 0) > 0;
          });
          if (!ready) await sleep(250);
        }
        if (!ready) problems.push(`${mode}/${c.name}: a display received no message within 15 s`);
        if (c.follow) await page.evaluate((f) => window.__viz?.setView({ follow: { frame: f } }), c.follow);
        await sleep(c.waitMs ?? 600);
        if (c.tool) problems.push(...(await toolChecks(page, mode, c.name, c.tool)));
        const png = path.join(outDir, mode, `${c.name}.png`);
        await presented(page);
        await page.screenshot({ path: png, type: "png" });
        // A screenshot taken right after another can show the frame before in Worker mode; the next one shows the canvas. A canvas
        // that stopped presenting shows the old frame in every attempt.
        let after = await page.screenshot({ type: "jpeg", quality: 90 });
        let changed = changedPixels(baseline, after);
        for (let attempt = 0; attempt < 4 && changed < 400; attempt++) {
          await sleep(250);
          await presented(page);
          after = await page.screenshot({ type: "jpeg", quality: 90 });
          changed = changedPixels(baseline, after);
        }
        const counts = (await stats(page)).displayStats.filter((d) => ids.includes(d.id)).map((d) => `${d.type} ${d.stats.messages} messages`);
        console.log(`${mode}/${c.name}: ${changed} pixels differ from the grid alone (${counts.join(", ") || "no topic"}) -> ${png}`);
        changedByCase.set(`${mode}/${c.name}`, changed);
        if (changed < 400) problems.push(`${mode}/${c.name}: the picture shows nothing beyond the grid (${changed} pixels differ)`);
        if (c.gif) {
          const gif = path.join(outDir, mode, `${c.name}.gif`);
          const bytes = await recordGif(page, gif, c.gif.seconds, c.gif.orbit === true, VIEWS[c.view] as Record<string, unknown>);
          console.log(`${mode}/${c.name}: ${gif} (${(bytes / 1e6).toFixed(2)} MB)`);
        }
        if (c.accumulates !== undefined) {
          await page.evaluate((id) => window.__viz?.setDisplayOptions(id, { decay: 0 }), ids[c.accumulates] as number);
          await sleep(1500);
          const latest = changedPixels(baseline, await shot());
          console.log(`${mode}/${c.name}: ${changed} pixels differ from the grid with the decay, ${latest} with the latest scan alone`);
          if (changed < latest * 1.5) problems.push(`${mode}/${c.name}: the decaying display must draw clearly more than the latest message alone (${changed} against ${latest} pixels)`);
        }
        if (c.follow) {
          problems.push(...(await followChecks(page, mode, c.name, c.follow)));
          await page.evaluate((v) => window.__viz?.setView({ ...v, follow: null }), VIEWS[c.view] as Record<string, unknown>);
        }
        for (const id of ids) await page.evaluate((i) => window.__viz?.removeDisplay(i), id);
      } finally {
        // The GL context is released before the page closes; a browser that holds contexts of closed pages runs out of them.
        await page.evaluate(() => window.__viz?.dispose()).catch(() => undefined);
        await page.close();
      }
    }
    problems.push(...logs.map((l) => `${mode}: ${l}`));
  } finally {
    await session.close();
  }
  return problems;
}

/**
 * The displays of the Nav2-like scene together, added at once, a PNG and a GIF of the camera turning around it.
 * Every latched display (the two 2000 x 2000 maps) must receive its message.
 */
async function runNav2(origin: string, ws: string, mode: "main" | "worker", outDir: string): Promise<string[]> {
  const session = await launchBrowser();
  const problems: string[] = [];
  try {
    const page = await session.context.newPage();
    page.on("console", (m) => {
      if (m.location().url.endsWith("/favicon.ico")) return;
      if (m.type() === "error" || m.type() === "warning") problems.push(`${mode}: [console.${m.type()}] ${m.text()}`);
    });
    await page.goto(`${origin}/viz.html?${new URLSearchParams({ ws, mode, scene: "manual" }).toString()}`);
    await page.waitForFunction(() => window.__viz?.ready === true || window.__viz?.error != null, undefined, { timeout: 60000 });
    const latched = new Map<number, string>();
    for (const d of NAV2_DISPLAYS[0] ?? []) {
      if (!d.type) continue;
      const id = (await page.evaluate(([t, o]) => window.__viz?.addDisplay(t as string, o as Record<string, unknown>) ?? -1, [d.type, d.options ?? {}] as const)) as number;
      if (d.latched) latched.set(id, d.name);
    }
    const started = Date.now();
    const arrived = new Map<number, number>();
    while (Date.now() - started < 20000 && arrived.size < latched.size) {
      const s = await stats(page);
      for (const id of latched.keys()) if (!arrived.has(id) && (s.displayStats.find((x) => x.id === id)?.stats.messages ?? 0) > 0) arrived.set(id, Date.now() - started);
      await sleep(100);
    }
    const times = [...latched].map(([id, name]) => `${name} ${arrived.has(id) ? `${arrived.get(id)} ms` : "not received"}`);
    console.log(`${mode}/nav2-scene: latched displays: ${times.join(", ")}`);
    for (const [id, name] of latched) if (!arrived.has(id)) problems.push(`${mode}/nav2-scene: ${name} received no message within 20 s`);
    await sleep(3000);
    const view = { mode: "orbit", distance: 12, pitch: 0.9, yaw: -0.6, target: { x: 0, y: 0, z: 0 } };
    await page.evaluate((v) => window.__viz?.setView(v), view);
    await page.evaluate(() => window.__viz?.renderNow());
    await sleep(200);
    mkdirSync(path.join(outDir, mode), { recursive: true });
    await page.screenshot({ path: path.join(outDir, mode, "nav2-scene.png"), type: "png" });
    const bytes = await recordGif(page, path.join(outDir, mode, "nav2-scene-orbit.gif"), 5, true, view);
    console.log(`${mode}/nav2-scene: png and orbit gif (${(bytes / 1e6).toFixed(2)} MB)`);
  } finally {
    await session.close();
  }
  return problems;
}

/** Frames per clip of the gallery and their playback rate: one turn plays in GALLERY_FRAMES / GALLERY_FPS seconds. */
const GALLERY_FRAMES = 60;
const GALLERY_FPS = 12;

/**
 * Records the README gallery: per entry of GALLERY, a page on the main thread draws the entry's displays and the camera turns once
 * around the content; the frames become a looping animated WebP `<outDir>/<name>.webp` 480 pixels wide, and with `--posters DIR`
 * the first frame is kept as `DIR/<name>.png`.
 */
async function runGallery(origin: string, ws: string, outDir: string, only: Set<string> | null, software: boolean, posters: string | null): Promise<string[]> {
  const problems: string[] = [];
  mkdirSync(outDir, { recursive: true });
  if (posters) mkdirSync(posters, { recursive: true });
  // Frames are drawn one at a time, so a software renderer gives the same pictures as the GPU, only slower.
  const session = await launchBrowser(software ? ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : []);
  try {
    for (const entry of GALLERY.filter((e) => (only === null || only.has(e.name)) && (e.wire !== true || wireAvailable()))) {
      const context = await session.browser.newContext({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const dir = mkdtempSync(path.join(tmpdir(), "viz-gallery-"));
      try {
        await page.goto(`${origin}/viz.html?${new URLSearchParams({ ws, mode: "main", scene: "manual" }).toString()}`);
        await page.waitForFunction(() => window.__viz?.ready === true || window.__viz?.error != null, undefined, { timeout: 60000 });
        const options = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === PACKAGE_URLS ? robotPackageUrls(origin) : v]));
        let shoot: () => Promise<Buffer>;
        if (entry.panel) {
          await page.evaluate((o) => window.__viz?.addPanel(o), options(entry.panel));
          const canvas = page.locator("canvas").last();
          shoot = () => canvas.screenshot({ type: "png" });
        } else {
          if (entry.grid !== false) await page.evaluate(() => window.__viz?.addDisplay("grid", { cells: 20, cellSize: 1, color: 0x3c3c3c }));
          for (const [type, o] of entry.displays) await page.evaluate(([t, opts]) => window.__viz?.addDisplay(t as string, opts as Record<string, unknown>), [type, options(o)] as const);
          shoot = () => page.screenshot({ type: "png" });
        }
        await sleep(entry.waitMs ?? 1500);
        if (entry.follow) await page.evaluate((f) => window.__viz?.setView({ mode: "orbit", follow: { frame: f } }), entry.follow);
        const { x, y, z, distance, pitch } = entry.orbit;
        const yaw0 = entry.orbit.yaw ?? -0.6;
        const turn = entry.turn ?? 1;
        for (let i = 0; i < GALLERY_FRAMES; i++) {
          if (!entry.panel) await page.evaluate((v) => window.__viz?.setView(v), { mode: "orbit", distance, pitch, yaw: yaw0 + (i / GALLERY_FRAMES) * turn * 2 * Math.PI, ...(entry.follow ? {} : { target: { x, y, z } }) });
          await presented(page);
          writeFileSync(path.join(dir, `f${String(i).padStart(4, "0")}.png`), await shoot());
        }
        const clip = path.join(outDir, `${entry.name}.webp`);
        // Animated WebP: full colour at a fraction of a GIF's size for footage where every pixel moves each frame.
        execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(GALLERY_FPS), "-i", path.join(dir, "f%04d.png"), "-vf", "scale=480:-1:flags=lanczos", "-c:v", "libwebp_anim", "-quality", "72", "-compression_level", "6", "-loop", "0", clip]);
        if (posters) execFileSync("cp", [path.join(dir, "f0000.png"), path.join(posters, `${entry.name}.png`)]);
        console.log(`gallery/${entry.name}: ${clip} (${(statSync(clip).size / 1e6).toFixed(2)} MB)`);
      } catch (e) {
        problems.push(`gallery/${entry.name}: ${(e as Error).message}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
        await context.close();
      }
    }
  } finally {
    await session.close();
  }
  return problems;
}

/** Publishes a nav2_msgs/ParticleCloud on /scene/particle_cloud at 10 Hz from Node through the library: a cloud that drifts and converges. */
async function publishParticles(ws: string): Promise<() => Promise<void>> {
  const session = await Session.open(ws);
  const node = createNode(session, { name: "gallery_particles" });
  registerNav2Definitions(node);
  const pub = node.createPublisher("/scene/particle_cloud", "nav2_msgs/msg/ParticleCloud" as never);
  let seed = 7;
  const rand = (): number => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const gauss = (): number => Math.sqrt(-2 * Math.log(rand() + 1e-9)) * Math.cos(2 * Math.PI * rand());
  let t = 0;
  const timer = setInterval(() => {
    t += 0.1;
    const spread = 0.25 + 0.9 * (0.5 + 0.5 * Math.cos(t * 0.6));
    const cx = 0.6 * Math.cos(t * 0.3);
    const cy = 0.6 * Math.sin(t * 0.3);
    const particles = Array.from({ length: 400 }, () => {
      const yaw = t * 0.3 + Math.PI / 2 + gauss() * spread * 0.6;
      const dx = gauss() * spread;
      const dy = gauss() * spread;
      return {
        pose: { position: { x: cx + dx, y: cy + dy, z: 0 }, orientation: { x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) } },
        weight: Math.exp(-(dx * dx + dy * dy) / (2 * spread * spread)),
      };
    });
    const sec = Math.floor(Date.now() / 1000);
    (pub as unknown as { publish(m: unknown): void }).publish({ header: { stamp: { sec, nanosec: 0 }, frame_id: "map" }, particles });
  }, 100);
  return async () => {
    clearInterval(timer);
    await session.close();
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { modes: { type: "string", default: "worker,main" }, out: { type: "string" }, cases: { type: "string" }, nav2: { type: "boolean", default: false }, repeat: { type: "string", default: "1" }, domain: { type: "string", default: "0" }, gallery: { type: "boolean", default: false }, software: { type: "boolean", default: false }, posters: { type: "string" } },
  });
  const repeat = Number(values.repeat);
  const domain = Number(values.domain);
  const outDir = values.out ?? path.join(BENCH_DIR, "out", "media");
  await buildPages();
  const pages = await servePages();
  const processes = new ProcessSet();
  let failures: string[] = [];
  try {
    const runDir = path.join(RESULTS_DIR, "logs", `viz-screenshots-${Date.now()}`);
    mkdirSync(runDir, { recursive: true });
    const { port, wsPort } = await startRmwZenohd({ runDir, processes } as unknown as ArmStartContext, { ws: true });
    if (values.nav2) {
      const nav = processes.spawn("publisher", SCENE_PUBLISHER_BIN, ["--scene", "nav2"], { env: rosEnv(port), logPath: path.join(runDir, "publisher.log") });
      await waitForLog(nav, /scene_publisher ready/, 120000);
      for (const mode of values.modes?.split(",") ?? []) {
        for (let i = 0; i < repeat; i++) {
          const problems = await runNav2(pages.origin, `ws://127.0.0.1:${wsPort}`, mode as "main" | "worker", outDir);
          console.log(`viz nav2 ${mode} run ${i + 1}/${repeat}: ${problems.length === 0 ? "ok" : "FAILED"}`);
          for (const p of problems) console.log("  " + p);
          failures = failures.concat(problems);
        }
      }
      process.exitCode = failures.length === 0 ? 0 : 1;
      return;
    }
    const rosDomainEnv = { ...rosEnv(port), ROS_DOMAIN_ID: String(domain) };
    const publisher = processes.spawn("publisher", SCENE_PUBLISHER_BIN, ["--scene", "displays"], { env: rosDomainEnv, logPath: path.join(runDir, "publisher.log") });
    await waitForLog(publisher, /scene_publisher ready/, 60000);
    // The interactive marker server of the interactive-markers case.
    const imServer = processes.spawn("interactive-server", INTERACTIVE_SERVER_BIN, ["--namespace", "/scene/im"], { env: rosDomainEnv, logPath: path.join(runDir, "interactive-server.log") });
    await waitForLog(imServer, /interactive_server ready/, 60000);
    await startRobotStatePublisher(processes, rosDomainEnv, runDir);
    if (wireAvailable() && (values.gallery || CASES.some((c) => c.wire && (values.cases ? values.cases.split(",").includes(c.name) : !c.optIn)))) await startWirePublishers(processes, rosDomainEnv, runDir);
    if (values.cases?.split(",").includes("map-4000")) {
      const large = processes.spawn("publisher-large-map", SCENE_PUBLISHER_BIN, ["--scene", "large-map"], { env: rosEnv(port), logPath: path.join(runDir, "publisher-large-map.log") });
      await waitForLog(large, /scene_publisher ready/, 120000);
    }
    if (values.gallery) {
      const stop = await publishParticles(`ws://127.0.0.1:${wsPort}`);
      try {
        failures = await runGallery(pages.origin, `ws://127.0.0.1:${wsPort}`, values.out ?? path.join(BENCH_DIR, "..", "docs", "media", "types"), values.cases ? new Set(values.cases.split(",")) : null, values.software, values.posters ?? null);
      } finally {
        await stop();
      }
      for (const p of failures) console.log("  " + p);
      process.exitCode = failures.length === 0 ? 0 : 1;
      return;
    }
    for (const mode of values.modes?.split(",") ?? []) {
      for (let i = 0; i < repeat; i++) {
        const problems = await runMode(pages.origin, `ws://127.0.0.1:${wsPort}`, mode as "main" | "worker", outDir, values.cases ? new Set(values.cases.split(",")) : null, domain);
        console.log(`viz screenshots ${mode} run ${i + 1}/${repeat}: ${problems.length === 0 ? "ok" : "FAILED"}`);
        for (const p of problems) console.log("  " + p);
        failures = failures.concat(problems);
      }
    }
    const mismatches = modeMismatches();
    if (mismatches.length > 0) {
      console.log("viz screenshots: the modes disagree");
      for (const m of mismatches) console.log("  " + m);
      failures = failures.concat(mismatches);
    }
  } finally {
    await pages.close();
    await cleanupRun(processes, null);
  }
  process.exitCode = failures.length === 0 ? 0 : 1;
}

await main();
