// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// foxglove_bridge on rmw_zenoh against a private rmw_zenohd, read by the @foxglove/ws-protocol
// client in a transport-level page. The bridge runs with its default parameters except the
// address and port.

import path from "node:path";
import type { Arm, ArmSession, ArmStartContext } from "../arm.js";
import { envPrefix } from "../paths.js";
import { freePort, waitForPort } from "../proc.js";
import { rosEnv, startRmwZenohd } from "./common.js";

/** Starts a private rmw_zenohd and foxglove_bridge; returns the router and WebSocket ports. */
export async function startFoxgloveBridge(ctx: ArmStartContext): Promise<{ routerPort: number; wsPort: number }> {
  const { port: routerPort } = await startRmwZenohd(ctx);
  const wsPort = await freePort();
  ctx.processes.spawn(
    "bridge",
    path.join(envPrefix(), "lib/foxglove_bridge/foxglove_bridge"),
    ["--ros-args", "-p", `port:=${wsPort}`, "-p", "address:=127.0.0.1"],
    { env: rosEnv(routerPort), logPath: path.join(ctx.runDir, "bridge.log") },
  );
  await waitForPort(wsPort, 30000);
  return { routerPort, wsPort };
}

export const foxgloveArm: Arm = {
  name: "foxglove",
  description: "foxglove_bridge on rmw_zenoh, Foxglove WebSocket protocol client page",
  supports: { transportLatency: true, paintLatency: false, memorySoak: true },
  async start(ctx: ArmStartContext): Promise<ArmSession> {
    const { routerPort, wsPort } = await startFoxgloveBridge(ctx);
    const q = new URLSearchParams({
      ws: `ws://127.0.0.1:${wsPort}`,
      streams: ctx.streams.map((s) => `${s.topic}:${s.type}`).join(","),
      mode: ctx.mode,
    });
    return {
      rosEnv: rosEnv(routerPort),
      pageUrl: `${ctx.pagesOrigin}/foxglove.html?${q.toString()}`,
      instrumented: true,
      stages: ["wire-last", "callback", "decoded", "rx-dispatch", "rx-codec"],
      targets: [],
      parameters: { bridgeParameters: "defaults except port and address" },
      warmupS: 5,
    };
  },
};
