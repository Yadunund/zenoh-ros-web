// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The Zenoh REST plugin's SSE stream: zenohd with rmw_zenoh's default router config plus the REST
// plugin; the page opens one EventSource per topic and decodes base64 CDR from JSON.

import path from "node:path";
import type { Arm, ArmSession, ArmStartContext } from "../arm.js";
import { SINK_BIN, envPrefix } from "../paths.js";
import { freePort, waitForLog, waitForPort } from "../proc.js";
import { rosEnv, routerConfigPath } from "./common.js";

const ROS_TYPES = { pointcloud: "sensor_msgs/msg/PointCloud2", image: "sensor_msgs/msg/Image" } as const;

export const sseArm: Arm = {
  name: "sse",
  description: "Zenoh REST plugin SSE stream, base64 CDR in JSON, decoded in the page",
  supports: { transportLatency: true, paintLatency: true, memorySoak: true },
  variants: [{ name: "delay50", delayMs: 50 }],
  async start(ctx: ArmStartContext): Promise<ArmSession> {
    const prefix = envPrefix();
    const routerPort = await freePort();
    const restPort = await freePort();
    ctx.processes.spawn(
      "router",
      path.join(prefix, "bin/zenohd"),
      [
        "-c",
        routerConfigPath(),
        "-l",
        `tcp/127.0.0.1:${routerPort}`,
        "--rest-http-port",
        `127.0.0.1:${restPort}`,
        "--plugin-search-dir",
        path.join(prefix, "lib"),
      ],
      { logPath: path.join(ctx.runDir, "router.log") },
    );
    await waitForPort(routerPort, 15000);
    await waitForPort(restPort, 15000);
    // rmw_zenoh publishes messages with array fields only while a ROS subscription exists; the REST
    // plugin is not a ROS node, so a sink subscription stands in for the presence of any ROS reader.
    const sinkTopics = ctx.streams.flatMap((s) => (s.type === "joint_state" ? [] : [`${s.topic},${ROS_TYPES[s.type]}`]));
    if (sinkTopics.length > 0) {
      const sink = ctx.processes.spawn("sink", SINK_BIN, sinkTopics, {
        env: rosEnv(routerPort),
        logPath: path.join(ctx.runDir, "sink.log"),
      });
      await waitForLog(sink, /bench_sink ready/, 30000);
    }
    const streams = ctx.streams.map((s) => `${s.topic}:${s.type}`).join(",");
    const q = new URLSearchParams({
      rest: `http://127.0.0.1:${restPort}`,
      streams,
      mode: ctx.mode,
      delay: String(ctx.variant?.delayMs ?? 0),
    });
    return {
      rosEnv: rosEnv(routerPort),
      pageUrl: `${ctx.pagesOrigin}/sse.html?${q.toString()}`,
      instrumented: true,
      stages: ["callback", "decoded", "drawn"],
      targets: [],
      parameters: { sink: "a ROS subscriber on array-field topics (rmw_zenoh publishes those only while a ROS subscription exists)", router: "zenohd with rmw_zenoh default router config and the REST plugin", delayMs: ctx.variant?.delayMs ?? 0 },
      warmupS: 3,
    };
  },
};
