// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Browser-tier test of the interactive-markers display against a real interactive marker server: a private
// router, bench/publisher's interactive_server (interactive_markers' InteractiveMarkerServer with every control
// type and a menu) and headless Chromium with the viewer, in Worker and in main-thread mode. Simulated mouse
// drags (and one touch drag) on the canvas must move markers on the server: the server applies the POSE_UPDATE
// feedback and publishes the new pose on `<ns>/update`, which a subscription of the page's own receives. A click
// on the BUTTON control, a choice in the left-click menu (the library's DOM menu) and one in a submenu of the
// right-click menu must reach the server's feedback callback (its log). The camera must not move during a drag.
// PNGs go to bench/out/media/<mode>/interactive-*.png. Run with `pixi run -e bench viz-interactive`.

import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { Page } from "playwright";
import { rosEnv, startRmwZenohd } from "../bench/src/arms/common.js";
import { launchBrowser } from "../bench/src/browser.js";
import { buildPages, servePages } from "../bench/src/pages.js";
import { BENCH_DIR, INTERACTIVE_SERVER_BIN, RESULTS_DIR } from "../bench/src/paths.js";
import { ProcessSet, sleep, waitForLog } from "../bench/src/proc.js";
import { cleanupRun } from "../bench/src/runner.js";
import type { ArmStartContext } from "../bench/src/arm.js";

const NS = "/scene/im";
const SCALE = 60;
const TARGET = { x: 1.5, y: 0 };

interface Update {
  poses: { name: string; pose: { position: { x: number; y: number; z: number }; orientation: { x: number; y: number; z: number; w: number } } }[];
}

/** The latest pose of `name` the server published, or null. */
async function serverPose(page: Page, name: string): Promise<Update["poses"][number]["pose"] | null> {
  const updates = (await page.evaluate((t) => window.__viz?.received(t) ?? [], `${NS}/update`)) as Update[];
  for (let i = updates.length - 1; i >= 0; i--) {
    const p = updates[i]?.poses.find((x) => x.name === name);
    if (p) return p.pose;
  }
  return null;
}

async function waitPose(page: Page, name: string, ok: (p: Update["poses"][number]["pose"]) => boolean): Promise<Update["poses"][number]["pose"] | null> {
  const deadline = Date.now() + 8000;
  let last: Update["poses"][number]["pose"] | null = null;
  while (Date.now() < deadline) {
    last = await serverPose(page, name);
    if (last && ok(last)) return last;
    await sleep(100);
  }
  return last;
}

async function waitLog(file: string, pattern: RegExp): Promise<string | null> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const line = readFileSync(file, "utf8").split("\n").find((l) => pattern.test(l));
    if (line) return line;
    await sleep(100);
  }
  return null;
}

const yawOf = (q: { z: number; w: number }): number => 2 * Math.atan2(q.z, q.w);

async function runMode(origin: string, ws: string, mode: "main" | "worker", outDir: string, serverLog: string): Promise<string[]> {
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
    await page.evaluate((t) => window.__viz?.subscribe(t, "visualization_msgs/msg/InteractiveMarkerUpdate"), `${NS}/update`);
    await page.evaluate(() => window.__viz?.addDisplay("grid", { cells: 20, cellSize: 1, color: 0x555555 }));
    const id = (await page.evaluate((ns) => window.__viz?.addDisplay("interactive-markers", { namespace: ns }) ?? -1, NS)) as number;
    const top = { mode: "topdown", scale: SCALE, yaw: Math.PI / 2, target: { ...TARGET, z: 0 } };
    await page.evaluate((v) => window.__viz?.setView(v), top);
    const deadline = Date.now() + 15000;
    let messages = 0;
    while (Date.now() < deadline && messages === 0) {
      const s = (await page.evaluate(() => window.__viz?.stats())) as { displayStats: { id: number; stats: { messages: number } }[] };
      messages = s.displayStats.find((d) => d.id === id)?.stats.messages ?? 0;
      if (messages === 0) await sleep(200);
    }
    check(messages > 0, "the display received no markers within 15 s");
    await sleep(800);
    await page.evaluate(() => window.__viz?.renderNow());
    await page.screenshot({ path: path.join(outDir, mode, "interactive-top.png") });
    const { width, height } = await page.evaluate(() => window.__viz?.canvasSize() ?? { width: 0, height: 0 });
    const at = (x: number, y: number): [number, number] => [width / 2 + (x - TARGET.x) * SCALE, height / 2 - (y - TARGET.y) * SCALE];
    const viewBefore = JSON.stringify(await page.evaluate(() => window.__viz?.getView()));

    const drag = async (from: [number, number], to: [number, number], shot?: string): Promise<void> => {
      await page.mouse.move(from[0], from[1]);
      await sleep(100);
      await page.mouse.down();
      await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 6 });
      await page.mouse.move(to[0], to[1], { steps: 6 });
      await sleep(250);
      if (shot) {
        await page.evaluate(() => window.__viz?.renderNow());
        await sleep(150);
        await page.screenshot({ path: path.join(outDir, mode, shot) });
      }
      await page.mouse.up();
      await sleep(300);
    };

    // Hovering an arrow of simple_6dof (at (-3, 3)) sets the move cursor.
    await page.mouse.move(...at(-2.3, 3));
    await sleep(400);
    const cursor = await page.evaluate(() => (document.getElementById("c") as HTMLCanvasElement).style.cursor);
    check(cursor === "move", `hover cursor over a MOVE_AXIS arrow: "${cursor}"`);

    // MOVE_AXIS: the +x arrow of simple_6dof, dragged one metre along x (and off the axis in y, which the axis ignores).
    await drag(at(-2.3, 3), at(-1.3, 3.6), "interactive-move-axis.png");
    const axis = await waitPose(page, "simple_6dof", (p) => Math.abs(p.position.x + 2) < 0.05);
    check(axis !== null && Math.abs(axis.position.x + 2) < 0.05 && Math.abs(axis.position.y - 3) < 1e-3, `MOVE_AXIS: server pose ${JSON.stringify(axis?.position)}, expected x -2, y 3`);
    check(JSON.stringify(await page.evaluate(() => window.__viz?.getView())) === viewBefore, "the camera moved during a marker drag");

    // MOVE_PLANE: the chess piece (at (0, -3)) to (1, -2).
    await drag(at(0, -3), at(1, -2), "interactive-move-plane.png");
    const plane = await waitPose(page, "chess_piece", (p) => Math.abs(p.position.x - 1) < 0.05 && Math.abs(p.position.y + 2) < 0.05);
    check(plane !== null && Math.abs(plane.position.x - 1) < 0.05 && Math.abs(plane.position.y + 2) < 0.05, `MOVE_PLANE: server pose ${JSON.stringify(plane?.position)}, expected (1, -2)`);

    // ROTATE_AXIS: the pan ring of pan_tilt (at (3, -3), FIXED about z), a quarter turn counter-clockwise.
    await drag(at(3.57, -3), at(3, -2.43), "interactive-rotate-axis.png");
    const pan = await waitPose(page, "pan_tilt", (p) => Math.abs(yawOf(p.orientation) - Math.PI / 2) < 0.1);
    check(pan !== null && Math.abs(yawOf(pan.orientation) - Math.PI / 2) < 0.1, `ROTATE_AXIS: server yaw ${pan ? yawOf(pan.orientation).toFixed(3) : "none"}, expected ${(Math.PI / 2).toFixed(3)}`);

    // MOVE_ROTATE: the quadrocopter (at (-3, -3)) ring, grabbed at radius 0.57 and dragged to the far side of the marker.
    await drag(at(-2.43, -3), at(-3, -1.86), "interactive-move-rotate.png");
    const quad = await waitPose(page, "quadrocopter", (p) => Math.abs(yawOf(p.orientation) - Math.PI / 2) < 0.15);
    check(quad !== null && Math.abs(yawOf(quad.orientation) - Math.PI / 2) < 0.15 && Math.abs(quad.position.y + 2.43) < 0.1, `MOVE_ROTATE: server pose ${JSON.stringify(quad)}`);

    // MOVE_3D with touch: a touch drag of the move_3d box (at (-3, 0)) by (+1, -1) in the view plane.
    const cdp = await session.context.newCDPSession(page);
    const touch = async (type: "touchStart" | "touchMove" | "touchEnd", p: [number, number] | null): Promise<void> => {
      await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: p ? [{ x: p[0], y: p[1] }] : [] });
    };
    const t0 = at(-3, 0);
    const t1 = at(-2, -1);
    await touch("touchStart", t0);
    for (let i = 1; i <= 8; i++) await touch("touchMove", [t0[0] + ((t1[0] - t0[0]) * i) / 8, t0[1] + ((t1[1] - t0[1]) * i) / 8]);
    await sleep(200);
    await touch("touchEnd", null);
    const m3 = await waitPose(page, "move_3d", (p) => Math.abs(p.position.x + 2) < 0.05 && Math.abs(p.position.y + 1) < 0.05);
    check(m3 !== null && Math.abs(m3.position.x + 2) < 0.05 && Math.abs(m3.position.y + 1) < 0.05, `MOVE_3D (touch): server pose ${JSON.stringify(m3?.position)}, expected (-2, -1)`);

    // BUTTON: a click on the button box (at (6, 0)).
    await page.mouse.click(...at(6, 0));
    check((await waitLog(serverLog, /feedback BUTTON_CLICK button click /)) !== null, "the BUTTON click did not reach the server");

    // MENU: a left click on context_menu (at (6, 3)) opens the DOM menu; "Second Entry" is entry 2.
    await page.mouse.click(...at(6, 3));
    await page.waitForSelector('[data-zrw-entry="2"]', { timeout: 5000 }).catch(() => undefined);
    await sleep(200);
    await page.screenshot({ path: path.join(outDir, mode, "interactive-menu.png") });
    await page.click('[data-zrw-entry="2"]').catch((e: unknown) => problems.push(`${mode}: menu entry: ${String(e)}`));
    check((await waitLog(serverLog, /feedback MENU_SELECT context_menu menu_only_control .* menu 2 /)) !== null, "the menu choice did not reach the server");

    // Right-click menu of simple_6dof (now at (-2, 3)): Submenu, then "First Sub Entry" (entry 4).
    await page.mouse.click(...at(-2, 3), { button: "right" });
    await page.waitForSelector('[data-zrw-entry="3"]', { timeout: 5000 }).catch(() => undefined);
    await page.hover('[data-zrw-entry="3"]').catch(() => undefined);
    await page.waitForSelector('[data-zrw-entry="4"]', { timeout: 5000 }).catch(() => undefined);
    await page.click('[data-zrw-entry="4"]').catch((e: unknown) => problems.push(`${mode}: submenu entry: ${String(e)}`));
    check((await waitLog(serverLog, /feedback MENU_SELECT simple_6dof .* menu 4 /)) !== null, "the submenu choice did not reach the server");

    // All control types from an orbit view.
    await page.evaluate(() => window.__viz?.setView({ mode: "orbit", distance: 14, pitch: 0.8, yaw: -0.5, target: { x: 0.5, y: 0, z: 0 } }));
    await sleep(500);
    await page.evaluate(() => window.__viz?.renderNow());
    await sleep(150);
    await page.screenshot({ path: path.join(outDir, mode, "interactive-orbit.png") });
    console.log(`${mode}: move-axis ${JSON.stringify(axis?.position)} / plane ${JSON.stringify(plane?.position)} / pan yaw ${pan ? yawOf(pan.orientation).toFixed(3) : "-"} / move-3d ${JSON.stringify(m3?.position)}`);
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
    const runDir = path.join(RESULTS_DIR, "logs", `viz-interactive-${Date.now()}`);
    mkdirSync(runDir, { recursive: true });
    const { port, wsPort } = await startRmwZenohd({ runDir, processes } as unknown as ArmStartContext, { ws: true });
    for (const mode of values.modes?.split(",") ?? []) {
      // A fresh server per mode, so that each mode starts from the markers' initial poses.
      const serverLog = path.join(runDir, `interactive-server-${mode}.log`);
      const server = processes.spawn(`interactive-server-${mode}`, INTERACTIVE_SERVER_BIN, ["--namespace", NS], { env: rosEnv(port), logPath: serverLog });
      await waitForLog(server, /interactive_server ready/, 60000);
      const problems = await runMode(pages.origin, `ws://127.0.0.1:${wsPort}`, mode as "main" | "worker", outDir, serverLog);
      server.child.kill("SIGINT");
      console.log(`viz interactive ${mode}: ${problems.length === 0 ? "ok" : "FAILED"}`);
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
