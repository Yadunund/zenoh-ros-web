// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The library's viewer (src/viz): the page opens a Zenoh session to the stock rmw_zenohd through the
// ros layer, subscribes through displays, and draws with three.js. The variants run the viewer in the
// main thread (`main`) or with transport, ROS, decoding and rendering in a Worker on an
// OffscreenCanvas (`worker`). The page cannot be timed from inside in Worker mode, so, as for the
// other viewers, latency is measured from the screen. The streams decide what the page shows: the
// image alone (paint-latency, ui-contention), or all three streams (memory-soak: the image, the
// point cloud with the library's PointCloud2 display, and joint states subscribed and decoded); the
// scene `nav2` shows a Nav2 session's displays. The variants `main+image-panel` and
// `worker+image-panel` show the image stream in the library's 2D image panel (src/viz/panel), in the same
// thread layout, instead of the viewer with the benchmark's counter display.

import type { Page } from "playwright";
import type { Arm, ArmSession, ArmStartContext } from "../arm.js";
import { startRmwZenohd, rosEnv } from "./common.js";

export const VIZ_PAGE = "viz";

const DISPLAYS: Record<string, string> = {
  "image-panel": "the library's image panel (src/viz/panel): the image as one full-canvas quad drawn by the same pixel pipeline as the 3D image display, rgb8 rows uploaded as a single-channel texture",
  image: "bench/pages/viz-display.ts: the image as one full-viewport quad, rgb8 rows uploaded as a single-channel texture",
  soak: "the image as above, the 1 MB point cloud with the library's point-cloud display (intensity, 2 px points), and joint states subscribed and decoded by bench/pages/viz-display.ts",
  nav2: "the library's map (map, global costmap, local costmap), laser-scan, path, polygon, marker-array and tf displays on Nav2's topics",
};

/** What the page shows for a run: the Nav2 scene, the image alone, or the image with the point cloud and joint states (the soak streams). */
export function viewerScene(ctx: Pick<ArmStartContext, "scene" | "streams">): "image" | "soak" | "nav2" {
  if (ctx.scene === "nav2") return "nav2";
  if (!ctx.streams.some((s) => s.type === "image")) throw new Error("the viz arm needs the image stream (and may add the point cloud and joint states)");
  return ctx.streams.length === 1 ? "image" : "soak";
}

export const vizArm: Arm = {
  name: "viz",
  description: "zenoh-ros-web viewer on a direct Zenoh session (screen-measured); variants main and worker",
  supports: { transportLatency: false, paintLatency: true, memorySoak: true, uiContention: true },
  variants: [
    { name: "main", delayMs: 0 },
    { name: "worker", delayMs: 0 },
    { name: "main+image-panel", delayMs: 0 },
    { name: "worker+image-panel", delayMs: 0 },
  ],
  async start(ctx: ArmStartContext): Promise<ArmSession> {
    const [mode, option] = (ctx.variant?.name ?? "").split("+");
    if ((mode !== "main" && mode !== "worker") || (option !== undefined && option !== "image-panel")) throw new Error("the viz arm needs a variant: main, worker, main+image-panel or worker+image-panel");
    if (ctx.scene !== undefined && ctx.scene !== "nav2") throw new Error(`the viz arm shows the scene nav2, not ${ctx.scene}`);
    const sceneName = viewerScene(ctx);
    if (ctx.backgroundScene !== undefined && (ctx.backgroundScene !== "nav2" || sceneName !== "image")) throw new Error("the viz arm shows the background scene nav2 behind the image stream of paint-latency");
    const panel = option === "image-panel";
    if (panel && sceneName !== "image") throw new Error("the image panel variants show the image stream alone");
    const { port: routerPort, wsPort } = await startRmwZenohd(ctx, { ws: true });
    const q = new URLSearchParams({
      ws: `ws://127.0.0.1:${wsPort}`,
      streams: ctx.streams.map((s) => `${s.topic}:${s.type}`).join(","),
      mode,
      scene: sceneName,
      ...(panel ? { panel: "1" } : {}),
      ...(ctx.backgroundScene ? { background: ctx.backgroundScene } : {}),
      ...(ctx.contention ? { contention: "1" } : {}),
    });
    return {
      rosEnv: rosEnv(routerPort),
      pageUrl: `${ctx.pagesOrigin}/${VIZ_PAGE}.html?${q.toString()}`,
      instrumented: false,
      stages: [],
      targets: [],
      parameters: {
        mode,
        variant: ctx.variant?.name,
        router: "rmw_zenohd with rmw_zenoh default router config, tcp and ws locators only",
        scene: sceneName,
        backgroundScene: ctx.backgroundScene ?? "none",
        displays: DISPLAYS[panel ? "image-panel" : sceneName],
        subscription: "the display's ros-layer subscription (node, subscription token, subscribers on the key and its _buf_cpu key), no ROS sink",
        contention: ctx.contention ? "the main thread runs a busy loop for 80 ms of every 100 ms" : "none",
      },
      warmupS: 5,
      async extraHeapBytes(page: Page): Promise<number | null> {
        return page.evaluate(() => window.__viz?.workerHeapBytes() ?? null);
      },
      async waitReady(page: Page): Promise<void> {
        await page.waitForFunction(() => window.__viz?.ready === true || window.__viz?.error != null, undefined, { timeout: 60000 });
        const err = await page.evaluate(() => window.__viz?.error ?? null);
        if (err) throw new Error(`page error: ${err}`);
      },
      async collect(page: Page): Promise<Record<string, unknown>> {
        return page.evaluate(() => window.__viz?.stats() ?? {});
      },
    };
  },
};
