// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// rerun_ros_bridge with the Rerun web viewer. The bridge runs with its documented defaults
// (including server_memory_limit 64MiB and image_rate_hz 5.0) except what the run requires: the
// application id, the loopback gRPC bind and port, the topic lists, and a blueprint that shows
// the streams. The viewer page cannot be instrumented, so it is measured from the screen.

import { writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "playwright";
import type { Arm, ArmSession, ArmStartContext } from "../arm.js";
import { BLUEPRINT_DIR, BRIDGE_INSTALL, envPrefix } from "../paths.js";
import { freePort, sleep, waitForPort } from "../proc.js";
import { rosEnv, startRmwZenohd } from "./common.js";

export const APPLICATION_ID = "bench";

export function bridgeParams(grpcPort: number, topics: Set<string>, blueprint: string, extra: Record<string, number | string> = {}): string {
  const lines = [
    "/**:",
    "  ros__parameters:",
    `    application_id: ${APPLICATION_ID}`,
    "    grpc_bind: 127.0.0.1",
    `    grpc_port: ${grpcPort}`,
    `    blueprint_file: ${blueprint}`,
  ];
  if (topics.has("bench/image")) {
    lines.push('    image_topics: ["/bench/image"]', '    image_entities: ["image"]');
  }
  if (topics.has("bench/joint_states")) {
    lines.push("    joint_states_topic: /bench/joint_states", "    joint_states_entity: joints");
  }
  if (topics.has("bench/pointcloud")) {
    lines.push('    spatial_topics: ["/bench/pointcloud"]', '    spatial_entities: ["world/pointcloud"]');
  }
  for (const [k, v] of Object.entries(extra)) {
    lines.push(`    ${k}: ${typeof v === "string" ? JSON.stringify(v) : Number.isInteger(v) ? v.toFixed(1) : v}`);
  }
  return lines.join("\n") + "\n";
}

// RERUN_FLUSH_TICK_SECS (the Rerun SDK's batch flush period) passes through from the harness
// environment to the bridge, where it takes precedence over the bridge's flush_period parameter.
function flushTickEnv(): Record<string, string> {
  const tick = process.env["RERUN_FLUSH_TICK_SECS"];
  return tick ? { RERUN_FLUSH_TICK_SECS: tick } : {};
}

const RATE_31 = { image_rate_hz: 31, pointcloud_rate_hz: 10 };

export const rerunArm: Arm = {
  name: "rerun",
  description: "rerun_ros_bridge with the Rerun web viewer (screen-measured)",
  supports: { transportLatency: false, paintLatency: true, memorySoak: true },
  // The bridge limits how often it logs images and point clouds (image_rate_hz, pointcloud_rate_hz;
  // joint states are unlimited by default); the rate=31 variants set those limits to the publisher
  // rates. mode=live logs the latest frame of each sensor entity as static data, so the viewer keeps
  // one frame per entity instead of a timeline; limit=0 also sets the bridge's server_memory_limit
  // to 0. Variant names avoid commas because --arms is a comma-separated list.
  variants: [
    { name: "rate=31", delayMs: 0, bridgeParams: RATE_31 },
    { name: "mode=live", delayMs: 0, bridgeParams: { mode: "live" } },
    { name: "mode=live+limit=0", delayMs: 0, bridgeParams: { mode: "live", server_memory_limit: "0" } },
    { name: "mode=live+rate=31", delayMs: 0, bridgeParams: { mode: "live", ...RATE_31 } },
  ],
  async start(ctx: ArmStartContext): Promise<ArmSession> {
    const { port: routerPort } = await startRmwZenohd(ctx);
    const grpcPort = await freePort();
    const webPort = await freePort();
    const grpcUrl = `rerun+http://127.0.0.1:${grpcPort}/proxy`;
    const blueprint = path.join(BLUEPRINT_DIR, ctx.paint ? "paint.rbl" : "soak.rbl");
    const paramsFile = path.join(ctx.runDir, "bridge.yaml");
    writeFileSync(paramsFile, bridgeParams(grpcPort, new Set(ctx.streams.map((s) => s.topic)), blueprint, ctx.variant?.bridgeParams));
    ctx.processes.spawn(
      "bridge",
      "bash",
      [
        "-c",
        `source "${BRIDGE_INSTALL}/setup.bash" && exec "${BRIDGE_INSTALL}/rerun_ros_bridge/lib/rerun_ros_bridge/rerun_bridge" --ros-args --params-file "${paramsFile}"`,
      ],
      { env: { ...rosEnv(routerPort), ...flushTickEnv() }, logPath: path.join(ctx.runDir, "bridge.log") },
    );
    await waitForPort(grpcPort, 30000);
    ctx.processes.spawn(
      "viewer-server",
      path.join(envPrefix(), "bin/rerun"),
      ["--serve-web", grpcUrl, "--web-viewer-port", String(webPort), "--bind", "127.0.0.1"],
      { logPath: path.join(ctx.runDir, "viewer.log") },
    );
    await waitForPort(webPort, 30000);
    return {
      rosEnv: rosEnv(routerPort),
      pageUrl: `http://127.0.0.1:${webPort}?url=${encodeURIComponent(grpcUrl)}`,
      instrumented: false,
      stages: [],
      targets: [],
      parameters: {
        bridgeParametersFile: "application_id, grpc_bind, grpc_port, blueprint_file, topic lists and the variant's parameters; every other parameter at its default",
        mode: ctx.variant?.bridgeParams?.["mode"] ?? "record (default)",
        server_memory_limit: ctx.variant?.bridgeParams?.["server_memory_limit"] ?? "64MiB (default)",
        image_rate_hz: ctx.variant?.bridgeParams?.["image_rate_hz"] ?? "5.0 (default)",
        pointcloud_rate_hz: ctx.variant?.bridgeParams?.["pointcloud_rate_hz"] ?? "5.0 (default)",
        blueprint: path.basename(blueprint),
        RERUN_FLUSH_TICK_SECS: process.env["RERUN_FLUSH_TICK_SECS"] ?? "unset (the bridge's flush_period applies)",
        bridgeInstall: BRIDGE_INSTALL,
      },
      warmupS: 8,
      waitReady: async (page: Page) => {
        await page.waitForLoadState("load");
        await sleep(3000);
      },
    };
  },
};
