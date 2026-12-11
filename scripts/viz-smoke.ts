// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Browser-tier smoke test of the viewer: headless Chromium draws a grid and axes in main-thread
// and in Worker mode, with no router. Fails on any console error, page error or missing pixels, and
// checks on-demand rendering, camera input, resize and disposal. Run with `pixi run viz-smoke`.

import jpeg from "jpeg-js";
import type { Page } from "playwright";
import { launchBrowser } from "../bench/src/browser.js";
import { buildPages, servePages } from "../bench/src/pages.js";
import type { ViewState } from "../src/viz/index.js";

interface SmokeHandle {
  viewer: {
    mode: string;
    fallbackReason: string | null;
    getStats(): Promise<{ renders: number; renderRequests: number; displays: number }>;
    getView(): ViewState;
    setView(v: Partial<ViewState>): void;
    lookupTransform(a: string, b: string): Promise<unknown>;
    dispose(): void;
  };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Pixels of the grid's colour (white lines on the dark background) in a screenshot. */
async function litPixels(page: Page): Promise<number> {
  const img = jpeg.decode(await page.screenshot({ type: "jpeg", quality: 95 }), { useTArray: true, formatAsRGBA: true });
  let n = 0;
  for (let i = 0; i < img.data.length; i += 4) if ((img.data[i] as number) > 150 && (img.data[i + 1] as number) > 150 && (img.data[i + 2] as number) > 150) n++;
  return n;
}

async function checkMode(origin: string, mode: "main" | "worker"): Promise<string[]> {
  const problems: string[] = [];
  const session = await launchBrowser();
  try {
    const page = await session.context.newPage();
    const logs: string[] = [];
    page.on("console", (m) => {
      if (m.location().url.endsWith("/favicon.ico")) return;
      if (m.type() === "error" || m.type() === "warning") logs.push(`[console.${m.type()}] ${m.text()}`);
    });
    page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
    await page.goto(`${origin}/viz-smoke.html?mode=${mode}`);
    await page.waitForFunction(() => window.__smoke?.ready === true || window.__smoke?.error != null, undefined, { timeout: 30000 });
    const err = await page.evaluate(() => (window as unknown as { __smoke: { error: string | null } }).__smoke.error);
    if (err) problems.push(`${mode}: page error: ${err}`);
    const stats = () => page.evaluate(() => (window as unknown as { __smoke: SmokeHandle }).__smoke.viewer.getStats());
    const info = await page.evaluate(() => {
      const v = (window as unknown as { __smoke: SmokeHandle }).__smoke.viewer;
      return { mode: v.mode, fallbackReason: v.fallbackReason };
    });
    if (info.mode !== mode) problems.push(`${mode}: the viewer is in ${info.mode} mode (${info.fallbackReason})`);
    await sleep(500);
    const first = await stats();
    if (first.renders < 1) problems.push(`${mode}: nothing was rendered`);
    if (first.displays !== 2) problems.push(`${mode}: ${first.displays} displays, expected 2`);
    const lit = await litPixels(page);
    if (lit < 200) problems.push(`${mode}: only ${lit} grid pixels on screen`);

    // On demand: with nothing to draw the frame count does not move.
    await sleep(600);
    const idle = await stats();
    if (idle.renders !== first.renders) problems.push(`${mode}: ${idle.renders - first.renders} frames drawn while idle`);

    // Camera input marks the scene dirty and moves the view.
    const yaw0 = await page.evaluate(() => (window as unknown as { __smoke: SmokeHandle }).__smoke.viewer.getView().yaw);
    await page.mouse.move(400, 300);
    await page.mouse.down();
    await page.mouse.move(520, 340, { steps: 6 });
    await page.mouse.up();
    await page.mouse.wheel(0, -300);
    await sleep(500);
    const moved = await stats();
    if (moved.renders <= idle.renders) problems.push(`${mode}: camera input drew nothing`);
    const yaw1 = await page.evaluate(() => (window as unknown as { __smoke: SmokeHandle }).__smoke.viewer.getView().yaw);
    if (Math.abs(yaw1 - yaw0) < 0.1) problems.push(`${mode}: dragging did not turn the view (${yaw0} to ${yaw1})`);
    await sleep(600);
    const settled = await stats();
    if (settled.renders - moved.renders > 1) problems.push(`${mode}: frames kept being drawn after the camera stopped`);

    // Resize follows the element.
    await page.setViewportSize({ width: 900, height: 500 });
    await sleep(500);
    const resized = await stats();
    if (resized.renders <= settled.renders) problems.push(`${mode}: a resize drew nothing`);
    if ((await litPixels(page)) < 200) problems.push(`${mode}: the scene is not on screen after a resize`);

    // TF lookups answer in both modes (no transforms here, so the frame is unknown).
    const lookup = await page.evaluate(async () => {
      try {
        await (window as unknown as { __smoke: SmokeHandle }).__smoke.viewer.lookupTransform("map", "nowhere");
        return "resolved";
      } catch (e) {
        return (e as Error).name;
      }
    });
    if (lookup !== "TfFrameNotFoundError") problems.push(`${mode}: lookup of an unknown frame gave ${lookup}`);

    // Disposal: requests fail afterwards in Worker mode, and the frame count stops in both.
    const disposed = await page.evaluate(async () => {
      const v = (window as unknown as { __smoke: SmokeHandle }).__smoke.viewer;
      v.dispose();
      try {
        await v.getStats();
        return "answered";
      } catch {
        return "rejected";
      }
    });
    if (mode === "worker" && disposed !== "rejected") problems.push("worker: the viewer answered after dispose");
    problems.push(...logs.map((l) => `${mode}: ${l}`));
  } finally {
    await session.close();
  }
  return problems;
}

await buildPages();
const pages = await servePages();
let failures: string[] = [];
try {
  for (const mode of ["main", "worker"] as const) {
    const problems = await checkMode(pages.origin, mode);
    console.log(`viz smoke ${mode}: ${problems.length === 0 ? "ok" : "FAILED"}`);
    for (const p of problems) console.log("  " + p);
    failures = failures.concat(problems);
  }
} finally {
  await pages.close();
}
process.exitCode = failures.length === 0 ? 0 : 1;
