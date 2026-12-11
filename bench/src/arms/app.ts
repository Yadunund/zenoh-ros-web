// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The default visualizer (apps/viz): the app's own page, built from the repository's sources by
// `buildPages` (bench/src/pages.ts) and configured by a file of bench/pages/app-configs. It shows the
// displays of the Nav2-like scene with the same displays and view as the viz arm's `nav2` scene
// (`memory-soak --scene nav2`), or, for `paint-latency`, those displays behind the image stream in
// the app's image panel at the centre of the page. The viewer runs in a Worker (variant `worker`,
// the default) or on the main thread (`main`); the panel draws on the main thread. Latency is
// measured from the screen.

import { existsSync } from "node:fs";
import path from "node:path";
import type { Page } from "playwright";
import type { Arm, ArmSession, ArmStartContext } from "../arm.js";
import { PAGES_OUT } from "../paths.js";
import { startRmwZenohd, rosEnv } from "./common.js";

/** The part of the app's probe (`window.__vizApp`, apps/viz/src/app.ts) the arm reads. */
interface AppProbe {
  ready: boolean;
  error: string | null;
  viewerMode: string | null;
  stats(): Promise<unknown>;
  panelStats(): Promise<unknown>;
  workerHeapBytes(): Promise<number | null>;
  errors(): string[];
}

declare global {
  interface Window {
    __vizApp?: AppProbe;
  }
}

export const APP_PAGE = "app/index.html";

export const appArm: Arm = {
  name: "app",
  description: "the default visualizer (apps/viz) on a direct Zenoh session (screen-measured); variants worker (default) and main",
  supports: { transportLatency: false, paintLatency: true, memorySoak: true },
  variants: [
    { name: "worker", delayMs: 0 },
    { name: "main", delayMs: 0 },
  ],
  async start(ctx: ArmStartContext): Promise<ArmSession> {
    if (!existsSync(path.join(PAGES_OUT, "app", "index.html"))) throw new Error("the app arm needs the app's npm packages: run `npm ci` in apps/viz (bench-setup does), then run the benchmark again");
    const mode = ctx.variant?.name ?? "worker";
    const nav2Soak = ctx.scene === "nav2";
    const paint = ctx.paint && ctx.backgroundScene === "nav2" && ctx.streams.length === 1 && ctx.streams[0]?.type === "image";
    if (!nav2Soak && !paint) throw new Error("the app arm runs memory-soak --scene nav2 and paint-latency --scene nav2");
    const { port: routerPort, wsPort } = await startRmwZenohd(ctx, { ws: true });
    const q = new URLSearchParams({ config: paint ? "../app-configs/paint.json" : "../app-configs/nav2-scene.json", router: `ws://127.0.0.1:${wsPort}`, mode });
    return {
      rosEnv: rosEnv(routerPort),
      pageUrl: `${ctx.pagesOrigin}/${APP_PAGE}?${q.toString()}`,
      instrumented: false,
      stages: [],
      targets: [],
      parameters: {
        mode,
        variant: ctx.variant?.name ?? "worker",
        router: "rmw_zenohd with rmw_zenoh default router config, tcp and ws locators only",
        scene: ctx.scene ?? "image",
        backgroundScene: ctx.backgroundScene ?? "none",
        displays: paint
          ? "the Nav2-like scene's displays of the viz arm's nav2 scene, with the image stream in the app's image panel at the centre of the page"
          : "the library's map (map, global costmap, local costmap), laser-scan, path, polygon, marker-array and tf displays on Nav2's topics, as in the viz arm's nav2 scene",
        app: "apps/viz built from the repository's sources; its own session and ROS node on the main thread for the graph, the buttons and the image panel; the viewer's own session in its Worker",
      },
      warmupS: 5,
      async extraHeapBytes(page: Page): Promise<number | null> {
        return page.evaluate(() => window.__vizApp?.workerHeapBytes() ?? null);
      },
      async waitReady(page: Page): Promise<void> {
        await page.waitForFunction(() => window.__vizApp?.ready === true || window.__vizApp?.error != null, undefined, { timeout: 60000 });
        const err = await page.evaluate(() => window.__vizApp?.error ?? null);
        if (err) throw new Error(`page error: ${err}`);
        const got = await page.evaluate(() => window.__vizApp?.viewerMode ?? null);
        if (got !== mode) throw new Error(`wanted ${mode} mode but the app's viewer is in ${got} mode`);
      },
      async collect(page: Page): Promise<Record<string, unknown>> {
        return page.evaluate(async () => ({ viewer: await window.__vizApp?.stats(), panel: await window.__vizApp?.panelStats(), errors: window.__vizApp?.errors() }));
      },
    };
  },
};
