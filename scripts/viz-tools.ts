// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Browser-tier test of the three interaction tools: a private router and headless Chromium with the
// viewer, in Worker and in main-thread mode. Simulated mouse presses and drags on the canvas (the
// viewer sees them as `ViewInput`, forwarded to the Worker in Worker mode) must publish the right
// messages on the tools' topics, which a subscription of the page's own receives. The pointer is
// held down while the picture of the drag preview is taken: PNGs go to bench/out/media/<mode>/tool-*.png.
// Run with `pixi run viz-tools`.

import { mkdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { startRmwZenohd } from "../bench/src/arms/common.js";
import { launchBrowser } from "../bench/src/browser.js";
import { buildPages, servePages } from "../bench/src/pages.js";
import { BENCH_DIR, RESULTS_DIR } from "../bench/src/paths.js";
import { ProcessSet, sleep } from "../bench/src/proc.js";
import { cleanupRun } from "../bench/src/runner.js";
import type { ArmStartContext } from "../bench/src/arm.js";
import type { Page } from "playwright";

const SCALE = 60;

interface Pose {
  header: { frame_id: string };
  pose: { position: { x: number; y: number; z: number }; orientation: { x: number; y: number; z: number; w: number } };
}

interface PoseWithCovariance {
  header: { frame_id: string };
  pose: { pose: Pose["pose"]; covariance: number[] };
}

const close = (a: number, b: number, tolerance = 1e-6): boolean => Math.abs(a - b) <= tolerance;

async function received<T>(page: Page, topic: string, count: number): Promise<T[]> {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const list = (await page.evaluate((t) => window.__viz?.received(t) ?? [], topic)) as T[];
    if (list.length >= count) return list;
    await sleep(100);
  }
  return (await page.evaluate((t) => window.__viz?.received(t) ?? [], topic)) as T[];
}

async function runMode(origin: string, ws: string, mode: "main" | "worker", outDir: string): Promise<string[]> {
  const problems: string[] = [];
  const check = (ok: boolean, what: string): void => {
    if (!ok) problems.push(`${mode}: ${what}`);
  };
  const session = await launchBrowser();
  try {
    const page = await session.context.newPage();
    const logs: string[] = [];
    page.on("console", (m) => {
      if (m.location().url.endsWith("/favicon.ico")) return;
      if (m.type() === "error" || m.type() === "warning") logs.push(`[console.${m.type()}] ${m.text()}`);
    });
    page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
    await page.goto(`${origin}/viz.html?${new URLSearchParams({ ws, mode, scene: "manual" }).toString()}`);
    await page.waitForFunction(() => window.__viz?.ready === true || window.__viz?.error != null, undefined, { timeout: 60000 });
    const err = await page.evaluate(() => window.__viz?.error ?? null);
    if (err) return [`${mode}: page error: ${err}`];
    mkdirSync(path.join(outDir, mode), { recursive: true });
    await page.evaluate(() => window.__viz?.addDisplay("grid", { cells: 16, cellSize: 1, color: 0x555555 }));
    await page.evaluate((scale) => window.__viz?.setView({ mode: "topdown", scale, yaw: Math.PI / 2, target: { x: 0, y: 0, z: 0 } }), SCALE);
    await page.evaluate(() => window.__viz?.renderNow());
    const { width, height } = await page.evaluate(() => window.__viz?.canvasSize() ?? { width: 0, height: 0 });
    const cx = width / 2;
    const cy = height / 2;
    // A pixel to the right of the centre is +x metres, a pixel above it +y (the view's yaw is a quarter turn).
    const at = (x: number, y: number): [number, number] => [cx + x * SCALE, cy - y * SCALE];

    for (const [topic, type] of [
      ["/goal_pose", "geometry_msgs/msg/PoseStamped"],
      ["/initialpose", "geometry_msgs/msg/PoseWithCovarianceStamped"],
      ["/clicked_point", "geometry_msgs/msg/PointStamped"],
    ] as const)
      await page.evaluate(([t, ty]) => window.__viz?.subscribe(t, ty), [topic, type] as const);
    await sleep(1500);

    const drag = async (from: [number, number], to: [number, number], shot?: string): Promise<void> => {
      await page.mouse.move(from[0], from[1]);
      await page.mouse.down();
      await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 });
      await page.mouse.move(to[0], to[1], { steps: 4 });
      await sleep(300);
      if (shot) {
        await page.evaluate(() => window.__viz?.renderNow());
        await sleep(150);
        await page.screenshot({ path: path.join(outDir, mode, shot), type: "png" });
      }
      await page.mouse.up();
    };

    // 2D Goal Pose: pressed at (2, 1), dragged straight up (+y): facing +y.
    await page.evaluate(() => window.__viz?.setTool({ type: "goal-pose" }));
    await sleep(500);
    await drag(at(2, 1), at(2, 3), "tool-goal-pose.png");
    const goals = await received<Pose>(page, "/goal_pose", 1);
    check(goals.length === 1, `expected 1 goal pose, got ${goals.length}`);
    const g = goals[0];
    if (g) {
      check(g.header.frame_id === "map", `goal frame ${g.header.frame_id}`);
      check(close(g.pose.position.x, 2, 1e-3) && close(g.pose.position.y, 1, 1e-3) && close(g.pose.position.z, 0), `goal position ${JSON.stringify(g.pose.position)}`);
      check(close(g.pose.orientation.z, Math.SQRT1_2, 1e-3) && close(g.pose.orientation.w, Math.SQRT1_2, 1e-3), `goal orientation ${JSON.stringify(g.pose.orientation)}`);
    }

    // 2D Pose Estimate: pressed at (-3, -2), dragged to the right (+x): yaw 0, with RViz's covariance.
    await page.evaluate(() => window.__viz?.setTool({ type: "pose-estimate" }));
    await sleep(500);
    await drag(at(-3, -2), at(-1, -2), "tool-pose-estimate.png");
    const estimates = await received<PoseWithCovariance>(page, "/initialpose", 1);
    check(estimates.length === 1, `expected 1 initial pose, got ${estimates.length}`);
    const e = estimates[0];
    if (e) {
      check(close(e.pose.pose.position.x, -3, 1e-3) && close(e.pose.pose.position.y, -2, 1e-3), `estimate position ${JSON.stringify(e.pose.pose.position)}`);
      check(close(e.pose.pose.orientation.z, 0, 1e-3) && close(e.pose.pose.orientation.w, 1, 1e-3), `estimate orientation ${JSON.stringify(e.pose.pose.orientation)}`);
      const c = e.pose.covariance;
      check(c.length === 36 && close(c[0] ?? NaN, 0.25) && close(c[7] ?? NaN, 0.25) && close(c[35] ?? NaN, (Math.PI / 12) ** 2), `estimate covariance ${JSON.stringify(c)}`);
    }

    // Publish Point: a click at (1, -1) on the plane z = 0.5.
    await page.evaluate(() => window.__viz?.setTool({ type: "publish-point", groundZ: 0.5 }));
    await sleep(500);
    await drag(at(1, -1), at(1, -1), "tool-publish-point.png");
    const points = await received<{ header: { frame_id: string }; point: { x: number; y: number; z: number } }>(page, "/clicked_point", 1);
    check(points.length === 1, `expected 1 clicked point, got ${points.length}`);
    const p = points[0];
    if (p) check(close(p.point.x, 1, 1e-3) && close(p.point.y, -1, 1e-3) && close(p.point.z, 0.5), `point ${JSON.stringify(p.point)}`);

    // The page's own record of what the tools published, and a custom topic.
    const events = (await page.evaluate(() => window.__viz?.toolEvents() ?? [])) as { tool: string }[];
    check(events.map((x) => x.tool).join() === "goal-pose,pose-estimate,publish-point", `tool events ${events.map((x) => x.tool).join()}`);
    await page.evaluate(() => window.__viz?.subscribe("/robot2/goal", "geometry_msgs/msg/PoseStamped"));
    await sleep(1500);
    await page.evaluate(() => window.__viz?.setTool({ type: "goal-pose", topic: "/robot2/goal" }));
    await sleep(500);
    await drag(at(0, 0), at(-2, 0));
    const custom = await received<Pose>(page, "/robot2/goal", 1);
    check(custom.length === 1 && close(Math.abs(custom[0]?.pose.orientation.z ?? 0), 1, 1e-3), `custom topic message ${JSON.stringify(custom)}`);

    // With no tool selected a left drag moves the camera and publishes nothing.
    await page.evaluate(() => window.__viz?.setTool(null));
    await sleep(300);
    await drag(at(0, 0), at(2, 2));
    await sleep(500);
    check((await received(page, "/goal_pose", 1)).length === 1, "a drag with no tool published a goal pose");
    console.log(`${mode}: goal pose ${JSON.stringify(g?.pose.position)} / estimate ${JSON.stringify(e?.pose.pose.position)} / point ${JSON.stringify(p?.point)}`);
    problems.push(...logs.map((l) => `${mode}: ${l}`));
  } finally {
    await session.close();
  }
  return problems;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { modes: { type: "string", default: "worker,main" }, out: { type: "string" } } });
  const outDir = values.out ?? path.join(BENCH_DIR, "out", "media");
  await buildPages();
  const pages = await servePages();
  const processes = new ProcessSet();
  let failures: string[] = [];
  try {
    const runDir = path.join(RESULTS_DIR, "logs", `viz-tools-${Date.now()}`);
    mkdirSync(runDir, { recursive: true });
    const { wsPort } = await startRmwZenohd({ runDir, processes } as unknown as ArmStartContext, { ws: true });
    for (const mode of values.modes?.split(",") ?? []) {
      const problems = await runMode(pages.origin, `ws://127.0.0.1:${wsPort}`, mode as "main" | "worker", outDir);
      console.log(`viz tools ${mode}: ${problems.length === 0 ? "ok" : "FAILED"}`);
      for (const p of problems) console.log("  " + p);
      failures = failures.concat(problems);
    }
  } finally {
    await pages.close();
    await cleanupRun(processes, null);
  }
  process.exitCode = failures.length === 0 ? 0 : 1;
}

await main();
