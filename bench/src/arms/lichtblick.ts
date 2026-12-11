// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Lichtblick (the open-source Foxglove fork), served by its published container image, connected to
// foxglove_bridge over the Foxglove WebSocket. The viewer cannot be instrumented, so it is measured
// from the screen. Its default layout has an Image panel that subscribes to the image topic; the
// run makes that panel fullscreen so the centre of the viewport is the image.

import { execFileSync } from "node:child_process";
import path from "node:path";
import type { Page } from "playwright";
import type { Arm, ArmSession, ArmStartContext } from "../arm.js";
import { freePort, sleep, waitForPort } from "../proc.js";
import { rosEnv } from "./common.js";
import { startFoxgloveBridge } from "./foxglove.js";

/** The published image, pinned by digest (Caddy serving the Lichtblick web build). */
export const LICHTBLICK_IMAGE =
  "ghcr.io/lichtblick-suite/lichtblick@sha256:14455ed327f11a59eaf4cd0626f54c0b63322a81e8b9397a13617f34dbeac2c9";

export const lichtblickArm: Arm = {
  name: "lichtblick",
  description: "Lichtblick web app (published container) on foxglove_bridge (screen-measured)",
  supports: { transportLatency: false, paintLatency: true, memorySoak: true },
  async start(ctx: ArmStartContext): Promise<ArmSession> {
    const { routerPort, wsPort } = await startFoxgloveBridge(ctx);
    const webPort = await freePort();
    const name = `bench-lichtblick-${process.pid}-${Date.now()}`;
    ctx.processes.addContainer(name);
    ctx.processes.spawn(
      "viewer-server",
      "docker",
      ["run", "--rm", "--name", name, "-p", `127.0.0.1:${webPort}:8080`, LICHTBLICK_IMAGE],
      { logPath: path.join(ctx.runDir, "viewer.log") },
    );
    await waitForPort(webPort, 60000);
    const containerPid = Number(execFileSync("docker", ["inspect", "--format", "{{.State.Pid}}", name], { encoding: "utf8" }).trim());
    return {
      rosEnv: rosEnv(routerPort),
      pageUrl: `http://127.0.0.1:${webPort}/?ds=foxglove-websocket&ds.url=${encodeURIComponent(`ws://127.0.0.1:${wsPort}`)}`,
      instrumented: false,
      stages: [],
      targets: [{ group: "viewer-server-container", pid: containerPid, tree: true }],
      parameters: {
        image: LICHTBLICK_IMAGE,
        layout: "default layout with the Image panel in fullscreen and the sidebars hidden; subscribes /bench/image only",
        bridgeParameters: "defaults except port and address",
      },
      warmupS: 8,
      waitReady: async (page: Page) => {
        const fullscreen = page.locator('[title="fullscreen"]');
        await fullscreen.nth(1).waitFor({ timeout: 60000 });
        await page.locator('[data-testid="left-sidebar-button"]').click();
        await fullscreen.nth(1).click({ force: true });
        await sleep(2000);
      },
    };
  },
};
