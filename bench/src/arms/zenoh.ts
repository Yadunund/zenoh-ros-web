// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Direct Zenoh sessions from the page to rmw_zenohd's ws listener: the library's TypeScript client on
// its own and with the ros layer, with and without shared memory on the ROS side.
// The router is the stock rmw_zenohd with rmw_zenoh's default
// router config, listening on a private tcp locator (for the ROS publisher) and a ws locator (for
// the page). No bridge process runs.

import path from "node:path";
import type { Arm, ArmSession, ArmStartContext, ArmVariant } from "../arm.js";
import type { Stage } from "../record.js";
import { SINK_BIN } from "../paths.js";
import { waitForLog } from "../proc.js";
import { measureBundle, type BundleSize } from "../bundle.js";
import { rosEnv, SHM_OVERRIDE, startRmwZenohd } from "./common.js";

const ROS_TYPES = { pointcloud: "sensor_msgs/msg/PointCloud2", image: "sensor_msgs/msg/Image" } as const;

/** What differs between the transports. */
export interface TransportVariant {
  /** Page under bench/pages, without extension. */
  page: string;
  description: string;
  /** Files (relative to the pages output) the page loads for transport; sized for the record. */
  bundle: string[];
  /** Extra query parameters for the page. */
  query?: Record<string, string>;
  /** The page declares its own subscription liveliness tokens instead of relying on a ROS sink. */
  declaresSubscriptionTokens?: boolean;
  /** Deployment requirements, recorded with the run. */
  requirements: string[];
  /** The router and the ROS processes enable Zenoh shared memory (the only config outside the locators). */
  shm?: boolean;
  /** In-page stages the page reports; wasm pages hand over header bytes only, so they report the callback. */
  stages: Stage[];
  /** How the transport is built, for the record. */
  toolchain?: () => Record<string, string>;
}


/** The TypeScript client reports where a sample spends its time between the first link message and the callback. */
const TS_STAGES: Stage[] = ["wire-first", "wire-last", "reassembled", "callback", "decoded", "rx-span", "rx-assembly", "rx-dispatch", "rx-codec"];

export const TRANSPORTS: Record<string, TransportVariant> = {
  ts: {
    page: "zenoh-ts",
    description: "own TypeScript client",
    bundle: ["transports/ts/zenoh-ts.js"],
    requirements: ["secure context not required", "no cross-origin isolation", "no WebAssembly"],
    stages: TS_STAGES,
    toolchain: () => ({ source: "src/zenoh", licence: "Apache-2.0 (this repository)" }),
  },
  "ts-deferred": {
    page: "zenoh-ts",
    description: "own TypeScript client assembling a fragmented sample after its last fragment has arrived",
    bundle: ["transports/ts/zenoh-ts.js"],
    query: { reassembly: "deferred" },
    requirements: ["secure context not required", "no cross-origin isolation", "no WebAssembly"],
    stages: TS_STAGES,
    toolchain: () => ({ source: "src/zenoh", licence: "Apache-2.0 (this repository)" }),
  },
  "ts-token": {
    page: "zenoh-ts",
    description: "own TypeScript client; the page declares the ROS subscription liveliness tokens, no ROS sink runs",
    bundle: ["transports/ts/zenoh-ts.js"],
    query: { token: "1" },
    declaresSubscriptionTokens: true,
    requirements: ["secure context not required", "no cross-origin isolation", "no WebAssembly"],
    stages: TS_STAGES,
    toolchain: () => ({ source: "src/zenoh", licence: "Apache-2.0 (this repository)" }),
  },
  ros: {
    page: "zenoh-ros",
    description: "the ros layer (src/ros) on the TypeScript client: a node with raw subscriptions that declare their own liveliness tokens; the payload is decoded by src/cdr",
    bundle: ["transports/ros/zenoh-ros.js"],
    declaresSubscriptionTokens: true,
    requirements: ["secure context not required", "no cross-origin isolation", "no WebAssembly"],
    stages: TS_STAGES,
    toolchain: () => ({ source: "src/zenoh, src/ros and src/cdr", licence: "Apache-2.0 (this repository)" }),
  },
  "ts-token-shm": {
    page: "zenoh-ts",
    description: "as ts-token, with shared memory enabled on the router and the ROS processes",
    bundle: ["transports/ts/zenoh-ts.js"],
    query: { token: "1" },
    declaresSubscriptionTokens: true,
    shm: true,
    requirements: ["secure context not required", "no cross-origin isolation", "no WebAssembly"],
    stages: TS_STAGES,
    toolchain: () => ({ source: "src/zenoh", licence: "Apache-2.0 (this repository)" }),
  },
  "ros-shm": {
    page: "zenoh-ros",
    description: "as ros, with shared memory enabled on the router and the ROS processes",
    bundle: ["transports/ros/zenoh-ros.js"],
    declaresSubscriptionTokens: true,
    shm: true,
    requirements: ["secure context not required", "no cross-origin isolation", "no WebAssembly"],
    stages: TS_STAGES,
    toolchain: () => ({ source: "src/zenoh, src/ros and src/cdr", licence: "Apache-2.0 (this repository)" }),
  },
};

export const ZENOH_VARIANTS: ArmVariant[] = Object.keys(TRANSPORTS).map((name) => ({ name, delayMs: 0 }));

export const zenohArm: Arm = {
  name: "zenoh",
  description: "direct Zenoh session over WebSocket to rmw_zenohd; variants ts, ts-deferred, ts-token, ros, ts-token-shm, ros-shm",
  supports: { transportLatency: true, paintLatency: false, memorySoak: false },
  variants: ZENOH_VARIANTS,
  async start(ctx: ArmStartContext): Promise<ArmSession> {
    const name = ctx.variant?.name;
    const transport = name ? TRANSPORTS[name] : undefined;
    if (!name || !transport) throw new Error(`the zenoh arm needs a variant: ${Object.keys(TRANSPORTS).join(", ")}`);
    const { port: routerPort, wsPort } = await startRmwZenohd(ctx, { ws: true, shm: transport.shm === true, ...(process.env["BENCH_ZENOH_RUST_LOG"] ? { extraEnv: { RUST_LOG: process.env["BENCH_ZENOH_RUST_LOG"] as string } } : {}) });
    // rmw_zenoh publishes messages with array fields only while a ROS subscription exists; the page
    // is not a ROS node unless it declares the tokens itself, so a sink stands in for a ROS reader,
    // exactly as in the sse arm.
    if (!transport.declaresSubscriptionTokens) {
      const sinkTopics = ctx.streams.flatMap((s) => (s.type === "joint_state" ? [] : [`${s.topic},${ROS_TYPES[s.type]}`]));
      if (sinkTopics.length > 0) {
        const sink = ctx.processes.spawn("sink", SINK_BIN, sinkTopics, {
          env: rosEnv(routerPort, { shm: transport.shm === true }),
          logPath: path.join(ctx.runDir, "sink.log"),
        });
        await waitForLog(sink, /bench_sink ready/, 30000);
      }
    }
    const q = new URLSearchParams({
      ws: `ws://127.0.0.1:${wsPort}`,
      streams: ctx.streams.map((s) => `${s.topic}:${s.type}`).join(","),
      mode: ctx.mode,
      ...transport.query,
    });
    let bundle: BundleSize;
    try {
      bundle = measureBundle(transport.bundle);
    } catch {
      throw new Error(`transport files of zenoh:${name} are missing (${transport.bundle.join(", ")}); run pixi run bench-setup`);
    }
    return {
      rosEnv: { ...rosEnv(routerPort, { shm: transport.shm === true }), ...(process.env["BENCH_ZENOH_RUST_LOG"] ? { RUST_LOG: process.env["BENCH_ZENOH_RUST_LOG"] as string } : {}) },
      pageUrl: `${ctx.pagesOrigin}/${transport.page}.html?${q.toString()}`,
      instrumented: true,
      stages: transport.stages,
      targets: [],
      parameters: {
        transport: name,
        description: transport.description,
        router: "rmw_zenohd with rmw_zenoh default router config, tcp and ws locators only",
        subscription: name.startsWith("ros") ? "one ros-layer raw subscription per stream (node, subscription token, subscribers on the key and its _buf_cpu key)" : "one Zenoh subscriber per stream on 0/<topic>/**",
        sink: transport.declaresSubscriptionTokens ? (name.startsWith("ros") ? "none; the ros layer declares the node and subscription liveliness tokens" : "none; the page declares the ROS subscription liveliness tokens") : "a ROS subscriber on array-field topics",
        config: transport.shm
          ? `rmw_zenoh default config plus ${SHM_OVERRIDE} on the router and on the ROS processes (the only config outside the locators); the browser's WebSocket link carries no shared memory`
          : "rmw_zenoh default config, locators only",
        shm: transport.shm === true,
        requirements: transport.requirements,
        bundle,
        toolchain: transport.toolchain?.() ?? null,
      },
      warmupS: 5,
    };
  },
};
