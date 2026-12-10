// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Browser test of the app against a simulation: headless Chromium opens the built app on a
// configuration while `sim/run.sh` runs the router and the ROS side, and the checks below run
// through the page.
//   nav2  the map, TF and the robot appear; the 2D Pose Estimate tool places the robot and the 2D Goal
//         Pose tool (pointer events on the canvas) sends it to a goal, which it reaches; a service
//         button and an action-goal button run; displays are toggled and added; then the nav2_rviz_plugins
//         panels: a typed NavigateToPose goal, a waypoint route from the Nav2 Goal tool, the Costmap Cost
//         tool, the Selector, a docking goal and the Route Tool; a phone-width layout fits.
//   arm   the robot model follows /joint_states through TF.
// Run with `pixi run -e viz viz-e2e` (`--config arm`, `--media DIR` to keep pictures, `--gpu`).

import { mkdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { chromium, type Browser, type Page } from "playwright";
import { serve } from "../serve.js";
import { sleep, startSim } from "./sim.js";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const SOFTWARE_GL = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
const GPU_GL = ["--use-angle=gl-egl", "--use-gl=angle", "--ignore-gpu-blocklist", "--enable-gpu"];

interface Env {
  page: Page;
  results: { name: string; ok: boolean; detail: string }[];
  media: string | null;
}

const check = (env: Env, name: string, ok: boolean, detail = ""): void => {
  env.results.push({ name, ok, detail });
  console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

async function until<T>(what: string, timeoutMs: number, probe: () => Promise<T | null | false | undefined>): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs / 1000} s waiting for ${what}`);
    await sleep(250);
  }
}

const shot = async (env: Env, name: string): Promise<void> => {
  if (env.media) await env.page.screenshot({ path: path.join(env.media, `${name}.png`) });
};

async function messages(page: Page, type: string, topic?: string): Promise<number> {
  return page.evaluate(
    async ([t, tp]) => {
      const s = await window.__vizApp?.stats();
      const d = s?.displayStats.filter((x) => x.type === t && (tp === undefined || x.topic === tp)) ?? [];
      return d.reduce((n, x) => n + ((x.stats as { messages?: number }).messages ?? 0), 0);
    },
    [type, topic] as const,
  );
}

const lookup = (page: Page, target: string, source: string) => page.evaluate(([t, s]) => window.__vizApp?.lookupTransform(t!, s!) ?? null, [target, source] as const);

/** The pixel of a point of the fixed frame in the top-down view the test sets up. */
class Ground {
  constructor(
    private readonly rect: { x: number; y: number; width: number; height: number },
    private readonly scale: number,
  ) {}
  at(x: number, y: number): [number, number] {
    return [this.rect.x + this.rect.width / 2 + x * this.scale, this.rect.y + this.rect.height / 2 - y * this.scale];
  }
}

async function drag(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 });
  await page.mouse.move(to[0], to[1], { steps: 4 });
  await sleep(200);
  await page.mouse.up();
}

const near = (t: { translation: { x: number; y: number } } | null, x: number, y: number, tol: number): boolean => t !== null && Math.hypot(t.translation.x - x, t.translation.y - y) <= tol;

async function nav2(env: Env, frames: { start(): void; stop(): Promise<void> }): Promise<void> {
  const { page } = env;
  const SCALE = 60;
  await page.evaluate((s) => window.__vizApp?.setView({ mode: "topdown", scale: s, target: { x: 0, y: 0 }, yaw: Math.PI / 2 }), SCALE);
  await page.evaluate(() => window.__vizApp?.renderNow());
  const ground = new Ground(await page.evaluate(() => window.__vizApp!.canvasRect()), SCALE);

  check(env, "the viewer runs in Worker mode", (await page.evaluate(() => window.__vizApp?.viewerMode)) === "worker");
  await until("the map", 60000, async () => (await messages(page, "map", "/map")) > 0);
  check(env, "the map arrives", true);
  await shot(env, "01-map");

  // 2D Pose Estimate: press at (-2, -0.5), drag to the right.
  await page.click('[data-tool="pose-estimate"]');
  await drag(page, ground.at(-2, -0.5), ground.at(-1, -0.5));
  const events = await until("the tool event", 5000, async () => {
    const list = await page.evaluate(() => window.__vizApp?.toolEvents() ?? []);
    return list.length > 0 ? list : null;
  });
  const e = events[0];
  check(env, "the pose estimate tool publishes /initialpose", events.length === 1 && e?.tool === "pose-estimate" && e.topic === "/initialpose" && Math.abs(e.x + 2) < 0.05 && Math.abs(e.y + 0.5) < 0.05 && Math.abs(e.yaw) < 0.05, JSON.stringify(e));

  const start = await until("TF from map to base_link", 60000, async () => lookup(page, "map", "base_link"));
  check(env, "TF places the robot at the estimate", near(start, -2, -0.5, 0.3), `${start.translation.x.toFixed(2)}, ${start.translation.y.toFixed(2)}`);
  await until("the robot model", 30000, async () => (await messages(page, "robot-model")) > 0);
  check(env, "the robot model loads", true);
  await shot(env, "02-robot");

  await until("the navigation action server", 90000, async () => (await page.evaluate(() => window.__vizApp?.graph().actions ?? [])).includes("/navigate_to_pose"));
  check(env, "the action server is in the graph", true);

  // 2D Goal Pose: press at (1.5, 0.5), drag to the right; the robot drives there.
  const goal = { x: 1.5, y: 0.5 };
  await page.click('[data-tool="goal-pose"]');
  frames.start();
  // The action server is in the graph while the stack is still activating, and a goal sent then is
  // rejected; a person sends it again, so the test does too until a plan appears.
  let planned = false;
  for (let attempt = 1; attempt <= 8 && !planned; attempt++) {
    await drag(page, ground.at(goal.x, goal.y), ground.at(goal.x + 1, goal.y));
    for (let i = 0; i < 24 && !planned; i++) {
      planned = (await messages(page, "path", "/plan")) > 0;
      if (!planned) await sleep(250);
    }
  }
  const events2 = await page.evaluate(() => window.__vizApp?.toolEvents() ?? []);
  const g = events2[1];
  check(env, "the goal pose tool publishes /goal_pose", g?.tool === "goal-pose" && g.topic === "/goal_pose" && Math.abs(g.x - goal.x) < 0.05 && Math.abs(g.y - goal.y) < 0.05, JSON.stringify(g));
  check(env, "a plan is drawn", planned);
  await shot(env, "03-planning");
  const arrived = await until("the robot at the goal", 150000, async () => {
    const t = await lookup(page, "map", "base_link");
    return near(t, goal.x, goal.y, 0.3) ? t : null;
  });
  await frames.stop();
  check(env, "the robot arrives at the goal", true, `${arrived.translation.x.toFixed(2)}, ${arrived.translation.y.toFixed(2)}`);
  // The robot is within the tolerance of the goal before Nav2 finishes the goal; a goal sent before
  // then preempts it, and Nav2 can report the new goal as succeeded on the old goal's arrival.
  let settled = arrived;
  await until("the robot to stop", 30000, async () => {
    await sleep(1000);
    const t = await lookup(page, "map", "base_link");
    const still = t !== null && Math.hypot(t.translation.x - settled.translation.x, t.translation.y - settled.translation.y) < 0.005;
    if (t) settled = t;
    return still ? true : null;
  });
  await shot(env, "04-arrived");
  await page.click('[data-tool="camera"]');

  // A service button and an action-goal button.
  const clear = page.locator('[data-testid="button"][data-label="Clear global costmap"]');
  await clear.click();
  const clearRow = page.locator('.button-row[data-kind="service"]');
  await clearRow.and(page.locator('[data-state="ok"]')).waitFor({ timeout: 20000 });
  check(env, "the service button gets its reply", /success true/.test((await clearRow.locator(".result").textContent()) ?? ""), (await clearRow.locator(".result").textContent()) ?? "");

  const wp = page.locator('[data-testid="button"][data-label="Go to waypoint A"]');
  await wp.click();
  const wpRow = page.locator(".button-row", { has: wp });
  await wpRow.and(page.locator('[data-state="ok"], [data-state="failed"]')).waitFor({ timeout: 150000 });
  const wpText = (await wpRow.locator(".result").textContent()) ?? "";
  check(env, "the action-goal button's goal succeeds", /^succeeded/.test(wpText), wpText);
  const end = await lookup(page, "map", "base_link");
  check(env, "the robot is at the waypoint", near(end, 2.0, 0.5, 0.4), end ? `${end.translation.x.toFixed(2)}, ${end.translation.y.toFixed(2)}` : "no TF");
  const spin = page.locator('[data-testid="button"][data-label="Spin a quarter turn"]');
  await spin.click();
  const spinRow = page.locator(".button-row", { has: spin });
  await spinRow.and(page.locator('[data-state="ok"], [data-state="failed"]')).waitFor({ timeout: 60000 });
  const spinText = (await spinRow.locator(".result").textContent()) ?? "";
  check(env, "a second action goal reports its result", /^succeeded/.test(spinText), spinText);
  await shot(env, "05-buttons");

  // The display list.
  const scan = page.locator('.display[data-type="laser-scan"] .switch');
  const before = (await page.evaluate(() => window.__vizApp?.displays() ?? [])).filter((d) => d.enabled).length;
  await scan.click();
  await until("the display to be removed", 5000, async () => (await page.evaluate(() => window.__vizApp?.displays().filter((d) => d.enabled).length)) === before - 1);
  await scan.click();
  await until("the display to be shown again", 5000, async () => (await page.evaluate(() => window.__vizApp?.displays().filter((d) => d.enabled).length)) === before);
  check(env, "a display is toggled off and on", true);
  await until("the laser scan again", 15000, async () => (await messages(page, "laser-scan", "/scan")) > 0);
  await page.selectOption('[data-testid="add-type"]', "odometry");
  await until("/odom in the topic picker", 15000, async () => (await page.locator("#add-topics option[value='/odom']").count()) > 0);
  await page.fill('[data-testid="add-topic"]', "/odom");
  await page.click('[data-testid="add-display"]');
  await until("the odometry display", 15000, async () => (await messages(page, "odometry", "/odom")) > 0);
  check(env, "a display is added from the topic picker", true);
  await page.fill('[data-testid="fixed-frame"]', "odom");
  await page.press('[data-testid="fixed-frame"]', "Enter");
  await page.fill('[data-testid="fixed-frame"]', "map");
  await page.press('[data-testid="fixed-frame"]', "Enter");
  await sleep(500);
  await page.evaluate(() => window.__vizApp?.renderNow());
  check(env, "the fixed frame can be changed", (await lookup(page, "map", "base_link")) !== null);
  await shot(env, "06-displays");
}

/** The panels and tools of nav2_rviz_plugins, after `nav2` left the robot at (2, 0.5) facing about +y. */
async function nav2Panels(env: Env, frames: { start(): void; stop(): Promise<void> }): Promise<void> {
  const { page } = env;
  const SCALE = 60;
  await page.evaluate((s) => window.__vizApp?.setView({ mode: "topdown", scale: s, target: { x: 0, y: 0 }, yaw: Math.PI / 2 }), SCALE);
  await page.evaluate(() => window.__vizApp?.renderNow());
  const ground = new Ground(await page.evaluate(() => window.__vizApp!.canvasRect()), SCALE);
  const nav = page.locator('section[data-panel="nav2"]');
  const state = (): Promise<string | null> => page.evaluate(() => window.__vizApp?.panels().nav2?.state ?? null);
  const waitState = (want: string, ms: number): Promise<true> => until(`the Nav2 panel in ${want}`, ms, async () => (await state()) === want);

  await waitState("idle", 60000);
  const navigation = await nav.locator('[data-testid="nav2-status"] tr[data-label="Navigation"] td').textContent();
  check(env, "the Nav2 panel reads the lifecycle manager: navigation active", navigation === "active", navigation ?? "");

  // The typed NavigateToPose goal.
  const typed = { x: 1.5, y: -0.5 };
  await nav.locator('[data-field="nav-x"]').fill(String(typed.x));
  await nav.locator('[data-field="nav-y"]').fill(String(typed.y));
  await nav.locator('[data-field="nav-yaw"]').fill("0");
  await nav.locator('[data-field="nav-yaw"]').press("Tab");
  await nav.locator('[data-action="nav-to-pose"]').click();
  await waitState("running", 20000);
  const eta = await until("NavigateToPose feedback", 30000, async () => {
    const v = await nav.locator('[data-testid="nav2-feedback"] tr[data-label="Distance remaining"] td').textContent().catch(() => null);
    return v && v !== "0.00 m" ? v : null;
  });
  check(env, "the panel's NavigateToPose goal runs and shows its feedback", true, `distance remaining ${eta}`);
  await shot(env, "07-nav-to-pose");
  await waitState("idle", 150000);
  const atTyped = await lookup(page, "map", "base_link");
  check(env, "the robot reaches the typed goal", near(atTyped, typed.x, typed.y, 0.35), atTyped ? `${atTyped.translation.x.toFixed(2)}, ${atTyped.translation.y.toFixed(2)}` : "no TF");

  // Waypoint mode: the Nav2 Goal tool adds the poses, Start Waypoint Following drives through them.
  const waypoints = [
    { x: 0.55, y: -0.55 },
    { x: -2, y: -0.5 },
  ];
  await nav.locator('[data-action="mode"]').click();
  await waitState("accumulating", 5000);
  await page.click('[data-tool="nav2-goal"]');
  for (const w of waypoints) await drag(page, ground.at(w.x, w.y), ground.at(w.x - 1, w.y));
  await until("the two waypoints in the panel", 5000, async () => (await nav.locator(".nav2-pose").count()) === 2);
  await until("the waypoint markers", 10000, async () => (await messages(page, "marker-array", "/waypoints")) > 0);
  check(env, "the Nav2 Goal tool adds waypoints to the panel and the markers are drawn", true);
  await page.click('[data-tool="camera"]');
  await shot(env, "08-waypoints");
  frames.start();
  await nav.locator('[data-action="mode"]').click();
  await waitState("waypoints", 20000);
  check(env, "Start Waypoint Following sends FollowWaypoints", true);
  await waitState("idle", 300000);
  await frames.stop();
  const atLast = await lookup(page, "map", "base_link");
  const last = waypoints[waypoints.length - 1]!;
  check(env, "the robot follows the waypoints to the last one", near(atLast, last.x, last.y, 0.4), atLast ? `${atLast.translation.x.toFixed(2)}, ${atLast.translation.y.toFixed(2)}` : "no TF");
  await shot(env, "09-waypoints-done");

  // The Costmap Cost tool at the pillar next to the robot, inside both costmaps.
  await page.click('[data-tool="costmap-cost"]');
  const [px, py] = ground.at(-1.1, 0);
  await page.mouse.click(px, py);
  const costs = await until("the costs", 15000, async () => {
    const t = (await page.locator('[data-testid="tool-result"]').textContent()) ?? "";
    return /global costmap (\d|no answer|outside)/.test(t) ? t : null;
  });
  check(env, "the Costmap Cost tool shows both costmaps' costs", /local costmap \d+\.\d, global costmap \d+\.\d/.test(costs), costs);

  // The selector lists the servers' plugins and publishes a choice.
  const controller = page.locator('section[data-panel="selector"] [data-field="controller"]');
  await until("the controller plugins", 30000, async () => (await controller.locator("option").count()) > 1);
  const options = await controller.locator("option").allTextContents();
  await controller.selectOption(options[1]!);
  check(env, "the Selector lists the controller plugins and chooses one", options[0] === "Default" && (await controller.inputValue()) === options[1], options.join(", "));

  // Docking by pose without staging: the loopback simulation has no dock detection, so the server reports why it stopped.
  const dock = page.locator('section[data-panel="docking"]');
  const docking = (): Promise<{ state: string; dockTypes: string[]; result: string; goalStatus: { text: string } } | null> => page.evaluate(() => window.__vizApp?.panels().docking ?? null);
  await until("the Docking panel and its dock types", 60000, async () => {
    const d = await docking();
    return d && d.state === "idle" && d.dockTypes.length > 1;
  });
  await dock.locator('[data-field="use-dock-id"]').uncheck();
  await dock.locator('[data-field="navigate-to-staging"]').uncheck();
  await dock.locator('[data-field="dock-x"]').fill("-2.6");
  await dock.locator('[data-field="dock-y"]').fill("-0.5");
  await dock.locator('[data-field="dock-yaw"]').fill("3.14");
  await dock.locator('[data-field="dock-yaw"]').press("Tab");
  await dock.locator('[data-action="dock"]').click();
  await until("the docking goal", 20000, async () => (await docking())?.state === "docking");
  const docked = await until("the docking result", 90000, async () => {
    const d = await docking();
    return d && d.state === "idle" ? d : null;
  });
  check(env, "DockRobot runs from the panel and its outcome is shown", docked.goalStatus.text !== "inactive", `${docked.goalStatus.text} ${docked.result}`.trim());
  await shot(env, "10-docking");

  // The route tool loads nav2_route's TurtleBot3 graph and publishes its markers.
  const graph = path.join(process.env["CONDA_PREFIX"] ?? "", "share", "nav2_route", "graphs", "turtlebot3_graph.geojson");
  await page.locator('section[data-panel="route-tool"] [data-action="route-load-file"]').setInputFiles(graph);
  const counts = await until("the loaded graph", 10000, async () => {
    const t = (await page.locator('[data-testid="route-counts"]').textContent()) ?? "";
    return /^[1-9]\d* nodes/.test(t) ? t : null;
  });
  await until("the route graph markers", 10000, async () => (await messages(page, "marker-array", "/route_graph")) > 0);
  check(env, "the Route Tool loads a graph and draws it", true, counts);
  await shot(env, "11-route-graph");
}

async function arm(env: Env, frames: { start(): void; stop(): Promise<void> }): Promise<void> {
  const { page } = env;
  check(env, "the viewer runs in Worker mode", (await page.evaluate(() => window.__vizApp?.viewerMode)) === "worker");
  await until("the robot description", 60000, async () => (await messages(page, "robot-model")) > 0);
  check(env, "the robot model loads", true);
  const a = await until("TF of the arm", 60000, async () => lookup(page, "panda_link0", "panda_hand"));
  await shot(env, "01-arm");
  frames.start();
  await sleep(6000);
  await frames.stop();
  const b = await lookup(page, "panda_link0", "panda_hand");
  const moved = b !== null && Math.hypot(a.translation.x - b.translation.x, a.translation.y - b.translation.y, a.translation.z - b.translation.z);
  check(env, "the hand moves with /joint_states", moved !== false && moved > 0.02, moved === false ? "no TF" : `${moved.toFixed(3)} m`);
  await shot(env, "02-arm");
}

async function phone(browser: Browser, url: string, env: Env, config: string): Promise<void> {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.__vizApp?.ready === true, undefined, { timeout: 60000 });
    const fit = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth, canvas: window.__vizApp!.canvasRect().width }));
    check(env, "the layout fits a phone width", fit.scroll <= fit.width && fit.canvas > 300, JSON.stringify(fit));
    if (config === "nav2") {
      // A second page joins later; the map is latched, so it has to come from the publisher's history.
      await until("the map on the second page", 30000, async () => (await messages(page, "map", "/map")) > 0);
      check(env, "a page opened later receives the latched map", true);
      await sleep(1000);
      await page.evaluate(() => window.__vizApp?.renderNow());
    }
    if (env.media) await page.screenshot({ path: path.join(env.media, "phone.png") });
  } finally {
    await page.close();
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { config: { type: "string", default: "nav2" }, media: { type: "string" }, gpu: { type: "boolean", default: false }, mode: { type: "string", default: "worker" } } });
  const config = values.config ?? "nav2";
  const media = values.media ? path.resolve(values.media) : null;
  if (media) mkdirSync(media, { recursive: true });
  const logDir = path.join(HERE, "..", "out");
  mkdirSync(logDir, { recursive: true });
  const sim = await startSim(config, path.join(logDir, `sim-${config}.log`));
  const web = await serve({ port: 0 });
  const browser = await chromium.launch({ channel: "chromium", headless: true, args: values.gpu ? GPU_GL : SOFTWARE_GL });
  const env: Env = { page: await browser.newPage({ viewport: { width: 1280, height: 800 } }), results: [], media };
  const problems: string[] = [];
  env.page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") problems.push(`[console.${m.type()}] ${m.text()}`);
  });
  env.page.on("pageerror", (e) => problems.push(`[pageerror] ${e.message}`));
  // Frames of a drive (JPEG, to keep the disk use small), kept as a short clip when pictures are kept.
  let timer: ReturnType<typeof setInterval> | undefined;
  let taken = 0;
  let shooting: Promise<unknown> = Promise.resolve();
  const frames = {
    start(): void {
      if (!media) return;
      mkdirSync(path.join(media, "frames"), { recursive: true });
      timer = setInterval(() => {
        shooting = shooting.then(() => env.page.screenshot({ path: path.join(media, "frames", `${String(taken++).padStart(4, "0")}.jpg`), type: "jpeg", quality: 80 })).catch(() => undefined);
      }, 400);
    },
    async stop(): Promise<void> {
      clearInterval(timer);
      await shooting;
    },
  };
  const url = `${web.origin}/?${new URLSearchParams({ config, router: sim.routerWs, mode: values.mode ?? "worker" }).toString()}`;
  try {
    await env.page.goto(url);
    await env.page.waitForFunction(() => window.__vizApp?.ready === true || window.__vizApp?.error != null, undefined, { timeout: 60000 });
    const err = await env.page.evaluate(() => window.__vizApp?.error ?? null);
    if (err) throw new Error(`the app did not start: ${err}`);
    check(env, "the app starts and connects", (await env.page.evaluate(() => window.__vizApp?.connection())) === "open");
    if (config === "arm") await arm(env, frames);
    else {
      await nav2(env, frames);
      await nav2Panels(env, frames);
    }
    const appErrors = await env.page.evaluate(() => window.__vizApp?.errors() ?? []);
    check(env, "no errors in the page", problems.length === 0 && appErrors.length === 0, [...problems, ...appErrors].join("; "));
    await phone(browser, url, env, config);
  } catch (e) {
    check(env, "the run completes", false, e instanceof Error ? e.message : String(e));
    await shot(env, "failure").catch(() => undefined);
  } finally {
    await frames.stop();
    await browser.close();
    await web.close();
    const left = await sim.stop();
    if (left.length > 0) console.log(`processes left running and killed: ${left.join(", ")}`);
  }
  if (media && taken > 1) {
    const gif = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", "2.5", "-i", path.join(media, "frames", "%04d.jpg"), "-vf", "scale=800:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse", path.join(media, `${config}-drive.gif`)]);
    if (gif.status !== 0) console.log("no GIF: ffmpeg is not on the PATH or failed");
  }
  const failed = env.results.filter((r) => !r.ok);
  if (failed.length > 0) for (const p of problems) console.log(`page: ${p}`);
  console.log(`${env.results.length - failed.length} of ${env.results.length} checks passed`);
  process.exitCode = failed.length === 0 ? 0 : 1;
}

await main();
